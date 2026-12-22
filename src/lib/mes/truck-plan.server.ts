/**
 * סידור יום, החלק שרץ רק בשרת: מיקום פעם אחת למקום, גבול החודש והחישוב מול גוגל.
 * גם המשרד (api/truck-plan) וגם "חשב מחדש" בטלפון (driver-app.server) משתמשים בו.
 */
import { plannedPallets } from "@/lib/mes/rules/plan-vs-scan";
import { doneKeys, dropFromLive, isLivePlan } from "@/lib/mes/rules/live-plan";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { geocodeAddress, GoogleError, googleRouteReady, optimizeTours } from "@/lib/mes/google-route.server";
import { israelInstant, israelYmd, minuteInIsrael } from "@/lib/mes/rules/dates";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { splitShipInfo } from "@/lib/mes/rules/delivery-pack";
import { buildRouteRequest, buildStops, dayLeftProblem, departureMinute, estimateOrder, splitPinned, storedPins, MAX_GEOCODES_MONTH, MAX_STOPS_MONTH, readRouteResponse, type GoogleRoute, type PlanNote, type PlanSettings, type PlanStop } from "@/lib/mes/rules/route-plan";
import { MesError } from "@/lib/mes/api/core";
import { fitService, observeVisit, serviceMinutes, travelFactor } from "@/lib/mes/rules/stop-learning";
import { applyConfirmation } from "@/lib/mes/rules/stop-confirm";
import { confirmationsOfDay, type StopConfirmState } from "@/lib/mes/api/stop-confirm";
import type { TruckSettings } from "@/lib/mes/api/truck-plan";
import { shipmentNotes } from "@/lib/mes/api/ext-shipments";
import { addressOneLine } from "@/lib/mes/rules/delivery-pack";

const DEFAULTS: TruckSettings = { depotAddress: "", depotLat: null, depotLng: null, startMinute: 450, endMinute: 1020, unloadMinutes: 20, extraNoteMinutes: 5, officePhone: "" };
const num = (v: unknown): number | null => (v === null || v === undefined ? null : Number(v));
const monthOf = () => israelYmd().slice(0, 7);
const inIsrael = (lat: number, lng: number) => lat >= 29 && lat <= 34 && lng >= 34 && lng <= 36.5;

const GEOHASH = "0123456789bcdefghjkmnpqrstuvwxyz";
/** קישור שיתוף של וייז: waze.com/ul/h<geohash> */
function fromGeohash(hash: string): { lat: number; lng: number } | null {
  const lat = [-90, 90];
  const lng = [-180, 180];
  let even = true;
  for (const ch of hash.toLowerCase()) {
    const v = GEOHASH.indexOf(ch);
    if (v < 0) return null;
    for (let b = 4; b >= 0; b--) {
      const r = even ? lng : lat;
      const mid = (r[0]! + r[1]!) / 2;
      if ((v >> b) & 1) r[0] = mid;
      else r[1] = mid;
      even = !even;
    }
  }
  return { lat: (lat[0]! + lat[1]!) / 2, lng: (lng[0]! + lng[1]!) / 2 };
}

/**
 * מיקום שהודבק: "32.1, 34.8", קישור מוויז (מהאתר או "שיתוף" באפליקציה) או קישור מגוגל מפות
 * (בעלים 18.11: "תחפש כתובות דרך וייז"). רק מקום בישראל.
 */
export function readLatLng(text: string): { lat: number; lng: number } | null {
  let t = text.trim();
  try {
    t = decodeURIComponent(t);
  } catch {
    /* נשאר כמו שהוא */
  }
  const ok = (p: { lat: number; lng: number } | null) =>
    p && inIsrael(p.lat, p.lng) ? { lat: Math.round(p.lat * 1e6) / 1e6, lng: Math.round(p.lng * 1e6) / 1e6 } : null;
  const plain = /^(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)$/.exec(t);
  if (plain) return ok({ lat: Number(plain[1]), lng: Number(plain[2]) });
  if (!/^(https?:\/\/)?([a-z.]*\.)?(waze\.com|google\.[a-z.]+|goo\.gl)\//i.test(t)) return null;
  const gh = /waze\.com\/(?:[a-z-]+\/)?ul\/h([0-9b-hjkmnp-z]{5,12})(?:[/?#]|$)/i.exec(t);
  if (gh) return ok(fromGeohash(gh[1]!));
  // גוגל: !3d32.1!4d34.8 (המקום עצמו, לפני מרכז המפה)
  const d3 = /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/.exec(t);
  if (d3) return ok({ lat: Number(d3[1]), lng: Number(d3[2]) });
  // וייז ll=32.1,34.8 · to=ll.32.1,34.8 · גוגל @32.1,34.8 · q=32.1,34.8
  const pair = /(?:ll[=.]|latlng=|@|[?&](?:q|query|daddr|destination)=)(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/.exec(t);
  return pair ? ok({ lat: Number(pair[1]), lng: Number(pair[2]) }) : null;
}

export async function truckSettings(sql: Sql, plantId: string): Promise<TruckSettings> {
  const r = (await sql<{ depot_address: string; depot_lat: number | null; depot_lng: number | null; start_minute: number; end_minute: number; unload_minutes: number; extra_note_minutes: number; office_phone: string }>`
    select depot_address, depot_lat, depot_lng, start_minute, end_minute, unload_minutes, extra_note_minutes, office_phone from truck_settings where plant_id = ${plantId}
  `)[0];
  if (!r) return DEFAULTS;
  return { depotAddress: r.depot_address, depotLat: num(r.depot_lat), depotLng: num(r.depot_lng), startMinute: Number(r.start_minute), endMinute: Number(r.end_minute), unloadMinutes: Number(r.unload_minutes), extraNoteMinutes: Number(r.extra_note_minutes), officePhone: r.office_phone ?? "" };
}

/** סופר לפני הקריאה. עבר את הגבול: לא נקרא לגוגל בכלל */
export async function reserve(sql: Sql, plantId: string, kind: "stops" | "geocodes", n: number): Promise<boolean> {
  const month = monthOf();
  await sql`insert into route_usage (plant_id, month) values (${plantId}, ${month}) on conflict do nothing`;
  const rows =
    kind === "stops"
      ? await sql`update route_usage set stops = stops + ${n} where plant_id = ${plantId} and month = ${month} and stops + ${n} <= ${MAX_STOPS_MONTH} returning stops`
      : await sql`update route_usage set geocodes = geocodes + ${n} where plant_id = ${plantId} and month = ${month} and geocodes + ${n} <= ${MAX_GEOCODES_MONTH} returning geocodes`;
  return Boolean(rows[0]);
}

export async function usedStops(sql: Sql, plantId: string): Promise<number> {
  return Number((await sql<{ stops: number }>`select stops from route_usage where plant_id = ${plantId} and month = ${monthOf()}`)[0]?.stops ?? 0);
}

/** גוגל נכשל או לא מחובר: משפט למשרד, והפרטים ליומן */
export function googleProblem(e: unknown): never {
  if (e instanceof GoogleError) {
    console.error("[truck-plan]", e.message);
    throw new MesError("החישוב בגוגל נכשל. אפשר לנסות שוב, או לסדר ביד.");
  }
  throw e;
}

type NoteRow = { pallets?: number; id: string; doc_no: string; customer: string; ship_address: string; ship_info: string; ship_location_id: string | null; ship_lat: number | null; ship_lng: number | null; ship_geo_quality: string };

/** המיקום של תעודה: שמור בה, מהמקום בכרטיס, מתעודה קודמת לאותה כתובת, ורק אז מגוגל */
async function placeOf(sql: Sql, plantId: string, n: NoteRow): Promise<PlanNote> {
  const info = splitShipInfo(n.ship_info ?? "");
  const loc = n.ship_location_id
    ? (await sql<{ id: string; lat: number | null; lng: number | null; geo_quality: string; hours: string; needs_coord: boolean; coord_hours: number | null; unload_minutes: number | null; gate_lat: number | null; gate_lng: number | null }>`
        select id, lat, lng, geo_quality, hours, needs_coord, coord_hours, unload_minutes, gate_lat, gate_lng from customer_ship_locations where id = ${n.ship_location_id} and plant_id = ${plantId}
      `)[0]
    : undefined;
  const base = {
    id: n.id,
    docNo: docLabel(n.doc_no),
    customer: n.customer,
    pallets: Number(n.pallets ?? 0),
    address: addressOneLine(n.ship_address),
    hours: loc?.hours?.trim() || info.hours,
    needsCoord: loc ? Boolean(loc.needs_coord) : /תיאום/.test(info.extra),
    coordHours: loc ? Number(loc.coord_hours ?? 0) : Number(/תיאום (\d+) שעות/.exec(info.extra)?.[1] ?? 0),
    unloadMinutes: loc?.unload_minutes ?? null,
  };
  const save = async (lat: number, lng: number, quality: string) => {
    await sql`update deliveries set ship_lat = ${lat}, ship_lng = ${lng}, ship_geo_quality = ${quality} where id = ${n.id} and plant_id = ${plantId}`;
    return { ...base, lat, lng, quality };
  };
  // the unloading gate of the place (0335, decision 4): where the truck really goes, ahead of the printed address and its point
  if (loc && loc.gate_lat !== null && loc.gate_lng !== null) return { ...base, lat: Number(loc.gate_lat), lng: Number(loc.gate_lng), quality: "gate" };
  if (n.ship_lat !== null) return { ...base, lat: Number(n.ship_lat), lng: Number(n.ship_lng), quality: n.ship_geo_quality };
  if (loc && loc.lat !== null) return save(Number(loc.lat), Number(loc.lng), loc.geo_quality);
  const earlier = (await sql<{ ship_lat: number; ship_lng: number; ship_geo_quality: string }>`
    select ship_lat, ship_lng, ship_geo_quality from deliveries
    where plant_id = ${plantId} and customer = ${n.customer} and ship_address = ${n.ship_address} and ship_lat is not null limit 1
  `)[0];
  if (earlier) return save(Number(earlier.ship_lat), Number(earlier.ship_lng), earlier.ship_geo_quality);
  if (!n.ship_address.trim() || !googleRouteReady() || !(await reserve(sql, plantId, "geocodes", 1))) return { ...base, lat: null, lng: null, quality: "" };
  const found = await geocodeAddress(n.ship_address).catch(googleProblem);
  if (!found) return { ...base, lat: null, lng: null, quality: "" };
  if (loc) await sql`update customer_ship_locations set lat = ${found.lat}, lng = ${found.lng}, geo_quality = ${found.quality} where id = ${loc.id} and plant_id = ${plantId}`;
  return save(found.lat, found.lng, found.quality);
}

/** מקום לתעודה שמחכה, למפה של לוח הסידור (גם לפני שובצה). אותו סדר כמו בחישוב: שמור, כרטיס, תעודה קודמת, גוגל */
export async function locateNote(sql: Sql, plantId: string, id: string): Promise<{ lat: number; lng: number } | null> {
  const n = (await sql<NoteRow>`
    select id, doc_no, customer, ship_address, ship_info, ship_location_id, ship_lat, ship_lng, ship_geo_quality from deliveries where id = ${id} and plant_id = ${plantId}
  `)[0];
  if (!n) return null;
  const p = await placeOf(sql, plantId, n);
  return p.lat === null || p.lng === null ? null : { lat: p.lat, lng: p.lng };
}

export async function plannedNotes(sql: Sql, plantId: string, day: string, deviceId: string): Promise<PlanNote[]> {
  const all = await sql<NoteRow>`
    select d.id, d.doc_no, d.customer, d.ship_address, d.ship_info, d.ship_location_id, d.ship_lat, d.ship_lng, d.ship_geo_quality,
           (select coalesce(sum(l.pallets), 0)::int from delivery_lines l where l.delivery_id = d.id) as pallets
    from truck_assignments a join deliveries d on d.id = a.delivery_id
    where a.plant_id = ${plantId} and a.day = ${day} and a.device_id = ${deviceId} and d.status = 'issued' and d.pod_name = '' and d.delivery_method <> 'pickup'
    order by d.doc_no
  `;
  // physical pallets (the owner 15.12, M00478: lines on a shared "משטח מספר" are one pallet; rules/note-pallets.ts)
  await (await import("@/lib/mes/note-pallets.server")).withNotePallets(sql, plantId, all as (NoteRow & { pallets: number })[]);
  // LOGIX 0 באג 1: כשהמתג block דלוק, תעודה "לא ידוע, ממתינה לאישור מסירה" לא נכנסת למסלול עד "הסחורה כאן"
  const nd = await import("@/lib/mes/note-day.server");
  const unknown = nd.UNCONFIRMED_NOTES.block ? await nd.unconfirmedNotes(sql, plantId, all.map((r) => r.id)) : new Map();
  const rows = all.filter((r) => !unknown.has(r.id));
  const confirms = await confirmationsOfDay(sql, plantId, day);
  const ordersOf = new Map<string, string[]>();
  if (rows.length > 0) {
    const lines = await sql<{ delivery_id: string; order_id: string }>`select distinct l.delivery_id, l.order_id from delivery_lines l join deliveries d on d.id = l.delivery_id where d.plant_id = ${plantId} and l.delivery_id in (select jsonb_array_elements_text(${JSON.stringify(rows.map((r) => r.id))}::jsonb))`;
    for (const l of lines) ordersOf.set(l.delivery_id, [...(ordersOf.get(l.delivery_id) ?? []), l.order_id]);
  }
  const confirmOf = (kind: "delivery" | "order", id: string) =>
    confirms.find((c) => c.kind === kind && c.id === id) ?? (kind === "delivery" ? confirms.find((c) => c.kind === "order" && (ordersOf.get(id) ?? []).includes(c.id)) : undefined) ?? null;
  const out: PlanNote[] = [];
  for (const r of rows) out.push(await withConfirmation(sql, plantId, r, confirmOf("delivery", r.id)));
  // הזמנות ששובצו לפני שיש להן תעודה: הכתובת והשעות מההזמנה, או מהכרטיס
  // spec הוא טקסט, ולכן נקרא כאן ולא ב־SQL: הזמנה ישנה עם spec ריק לא מפילה את החישוב
  const jobs = await sql<{ id: string; job_no: string; customer: string; spec: string; card_address: string; card_city: string; customer_id: string | null; part: number; wo_ids: string[]; ship_location_id: string | null; ship_address: string; loc_address: string | null; plan_pallets: number | null; plan_qty: number | null }>`
    select o.id, o.job_no, o.customer, o.spec, coalesce(c.address, '') as card_address, coalesce(c.city, '') as card_city, c.id as customer_id,
           p.part, p.wo_ids, p.ship_location_id, p.ship_address, l.address as loc_address, p.plan_pallets, p.plan_qty
    from truck_planned_jobs p join orders o on o.id = p.order_id
    left join customer_ship_locations l on l.id = p.ship_location_id
    left join customers c on c.plant_id = o.plant_id and c.name = o.customer
    where p.plant_id = ${plantId} and p.day = ${day} and p.device_id = ${deviceId}
    order by o.job_no, p.part
  `;
  for (const j of jobs) {
    const spec = (() => {
      try {
        return JSON.parse(j.spec || "{}") as Record<string, string>;
      } catch {
        return {} as Record<string, string>;
      }
    })();
    // מקום שנבחר לחלק בלוח הסידור קודם לכתובת שבהזמנה
    const own = j.loc_address ?? j.ship_address ?? "";
    const address = own.trim() ? own : [spec.shipAddress || j.card_address, spec.shipAddress ? spec.shipToCity : j.card_city].filter((x) => x && String(x).trim()).join(", ");
    const locationId = j.ship_location_id ? j.ship_location_id : own.trim() ? null : j.customer_id
      ? ((await sql<{ id: string }>`
          select id from customer_ship_locations where customer_id = ${j.customer_id}
            and lower(regexp_replace(trim(address), '[[:space:]]+', ' ', 'g')) = lower(regexp_replace(trim(${spec.shipAddress || j.card_address || ""}), '[[:space:]]+', ' ', 'g'))
          order by seq limit 1
        `)[0]?.id ?? null)
      : null;
    const note = await withConfirmation(sql, plantId, {
      id: Number(j.part) === 1 ? `order:${j.id}` : `order:${j.id}:${j.part}`,
      doc_no: `פקע ${j.job_no}${Number(j.part) > 1 ? ` (חלק ${j.part})` : ""}`,
      customer: j.customer,
      ship_address: address,
      ship_info: spec.shipHours ? `שעות קבלה ${spec.shipHours}` : "",
      ship_location_id: locationId,
      ship_lat: null,
      ship_lng: null,
      ship_geo_quality: "",
      // משטחים: הכמות שתוכננה (DISPATCH-V2), אחרת מה שנבחר לחלק, אחרת מה שבממתין למשלוח ולא בחלק אחר (פקע בייצור: 0)
      pallets: await (async () => {
        const plan = { planPallets: j.plan_pallets === null ? null : Number(j.plan_pallets), planQty: j.plan_qty === null ? null : Number(j.plan_qty) };
        if (plan.planPallets !== null) return plan.planPallets;
        if (!plan.planQty && (j.wo_ids ?? []).length) return j.wo_ids.length;
        const w = (
          await sql<{ n: number; per: number | null }>`
            select count(*)::int as n, avg(w.qty)::float as per from work_orders w
            where w.order_id = ${j.id} and w.qty > 0 and coalesce(w.sheet_ups, 0) = 0
              and (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1) = 'ship'
              and not exists (select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = w.id and d.status <> 'cancelled')
              and not exists (select 1 from truck_planned_jobs o2 where o2.order_id = ${j.id} and o2.part <> ${j.part} and o2.wo_ids ? w.id)
          `
        )[0];
        return plannedPallets({ ...plan, woIds: j.wo_ids ?? [], waiting: Number(w?.n ?? 0), perPallet: Number(w?.per ?? 0) });
      })(),
    }, confirmOf("order", j.id));
    out.push(note);
  }
  // ספק חיצוני (P4): משלוחי ספק של המשאית והיום הם עצירות אמיתיות באותו חישוב (ext:<id>), לפני 0303 — כלום
  out.push(...(await shipmentNotes(sql, plantId, day, deviceId)));
  // DISPATCH-V2: משימות לנהג (task:<id>) — תחנות אמיתיות בחישוב, עם זמן העצירה שלהן
  out.push(...(await (await import("@/lib/mes/truck-tasks.server")).taskNotes(sql, plantId, day, deviceId)));
  return out;
}

export async function deviceName(sql: Sql, plantId: string, deviceId: string): Promise<string> {
  const row = (await sql<{ name: string }>`select name from driver_devices where id = ${deviceId} and plant_id = ${plantId} and revoked_at is null`)[0];
  if (!row) throw new MesError("המשאית לא נמצאה");
  return row.name;
}

/**
 * חישוב למשאית אחת. גם מהמשרד וגם מ"חשב מחדש" בטלפון (from = המיקום הנוכחי).
 * נשלחות רק תחנות שאפשר להגיע אליהן, ורק הן נספרות במכסה.
 */
/** שעת יציאה שהמנהל קבע למשאית ביום הזה, או null */
export async function departOverride(sql: Sql, deviceId: string, day: string): Promise<number | null> {
  const v = (await sql<{ depart_minute: number | null }>`select depart_minute from truck_day_plans where device_id = ${deviceId} and day = ${day}::date`)[0]?.depart_minute;
  return v === null || v === undefined ? null : Number(v);
}

/**
 * guard (LOGIX-1): בדיקת הסידור הנעול של המשרד/הבוט (guardLockedChange). כשהיא ניתנת, היא והכתיבה של הסידור רצות בטרנזקציה אחת,
 * אחרי הקריאה לגוגל (לא מחזיקים נעילה בזמן קריאה החוצה). בלי guard (נהג, afterNoteRemoved) — כמו תמיד.
 */
/**
 * pins (DISPATCH-V2): מפתחות התחנות הנעוצות בראש המסלול. לא נשלח = הנעוצות שכבר בסידור נשמרות; [] = בלי נעיצה.
 * עם from (הנהג מחשב "מכאן") אין נעיצה: מסדרים מהמקום שבו הוא עומד.
 */
export async function computePlan(sql: Sql, plantId: string, deviceId: string, day: string, from?: { lat: number; lng: number }, guard?: (tx: Sql) => Promise<unknown>, pins?: string[]): Promise<PlanStop[]> {
  const write = async (fn: (w: Sql) => Promise<unknown>): Promise<void> => {
    if (!guard) return void (await fn(sql));
    await withTransaction(async (tx) => {
      await guard(tx);
      await fn(tx);
    });
  };
  const name = await deviceName(sql, plantId, deviceId);
  const s = await truckSettings(sql, plantId);
  if (s.depotLat === null || s.depotLng === null) throw new MesError("קודם ממלאים את כתובת המפעל בהגדרות למטה");
  if (!googleRouteReady()) throw new MesError("החישוב עוד לא מחובר לגוגל. אפשר לסדר ביד.");
  const settings: PlanSettings = { ...s, depotLat: s.depotLat, depotLng: s.depotLng, startMinute: departureMinute(day, s.startMinute, await departOverride(sql, deviceId, day), Date.now()) };
  const late = dayLeftProblem(day, settings, Date.now());
  if (late) throw new MesError(late);
  const notes = await plannedNotes(sql, plantId, day, deviceId);
  // DISPATCH-V2: סידור חי — התחנות שהסתיימו נשארות בראש, השאר מסודר מהמקום שבו המשאית עכשיו, והסידור נשאר מאושר (הנהג מקבל מיד)
  const prevRow = (await sql<{ stops: PlanStop[]; status: string; received_at: string | null }>`select stops, status, received_at::text as received_at from truck_day_plans where plant_id = ${plantId} and device_id = ${deviceId} and day = ${day}::date`)[0];
  const live = !from && prevRow ? isLivePlan(prevRow) : false;
  const doneHead = live && prevRow ? (() => [] as PlanStop[])() : [];
  if (live && prevRow) {
    const closed = await closedStopIds(sql, plantId, prevRow.stops);
    const keys = new Set(doneKeys(prevRow.stops, closed));
    doneHead.push(...prevRow.stops.filter((st) => keys.has(st.key)));
    const here = (await sql<{ lat: number; lng: number; at: string }>`select lat, lng, at::text as at from truck_points where device_id = ${deviceId} order by at desc limit 1`)[0];
    const lastDone = doneHead.at(-1);
    if (here && Date.now() - Date.parse(here.at) < 30 * 60_000) from = { lat: Number(here.lat), lng: Number(here.lng) };
    else if (lastDone && lastDone.lat !== null && lastDone.lng !== null) from = { lat: lastDone.lat, lng: lastDone.lng };
  }
  if (notes.length === 0 && doneHead.length) {
    // סידור חי שכל מה שנשאר בו הסתיים: נשארות התחנות שהסתיימו, מאושר
    await write((w) => w`update truck_day_plans set stops = ${JSON.stringify(doneHead)}::jsonb, polyline = '', stale = false, revision = revision + 1, revised_at = now() where plant_id = ${plantId} and device_id = ${deviceId} and day = ${day}::date`);
    return doneHead;
  }
  if (notes.length === 0) {
    // נשאר סידור ישן בלי תעודות (הוצאו כולן): מנקים במקום להיכשל
    if ((await sql`select 1 from truck_day_plans where plant_id = ${plantId} and device_id = ${deviceId} and day = ${day}::date and jsonb_array_length(stops) > 0`).length > 0) {
      await write((w) => clearPlan(w, plantId, deviceId, day));
      return [];
    }
    throw new MesError("אין תעודות למשאית הזו ביום הזה");
  }
  await learnFromHistory(sql, plantId);
  const model = await learnedModel(sql, plantId, s);
  const all = buildStops(notes, settings, day, model.service);
  // נעיצה בראש המסלול: הנעוצות לפי ההערכה המקומית (בלי גוגל), והשאר מהיציאה מהנעוצה האחרונה
  const keys = from && !live ? [] : (pins ?? storedPins((await sql<{ stops: PlanStop[] }>`select stops from truck_day_plans where plant_id = ${plantId} and device_id = ${deviceId} and day = ${day}::date`)[0]?.stops ?? []));
  const { head: pinnedStops, rest: stops } = splitPinned(all, keys);
  const head = pinnedStops.length ? estimateOrder(pinnedStops, settings, day).map((s) => ({ ...s, pinned: true })) : [];
  const last = head.at(-1);
  const leaveMs = last ? Date.parse(last.eta) + last.minutes * 60_000 : 0;
  const restSettings = last ? { ...settings, startMinute: Math.min(settings.endMinute - 1, minuteInIsrael(new Date(leaveMs))) } : settings;
  const restFrom = last && last.lat !== null && last.lng !== null ? { lat: last.lat, lng: last.lng } : from;
  const built = buildRouteRequest({ ymd: day, settings: restSettings, stops, nowMs: last ? Math.max(Date.now(), leaveMs) : Date.now(), from: restFrom, vehicle: name, travelFactor: model.factor });
  let res: GoogleRoute = {};
  if (built.sent.length > 0) {
    if (!(await reserve(sql, plantId, "stops", built.sent.length))) throw new MesError(`הגענו לגבול של ${MAX_STOPS_MONTH.toLocaleString("he-IL")} תחנות החודש, כדי לא לשלם לגוגל. אפשר לסדר ביד.`);
    res = await optimizeTours<GoogleRoute>(built.body).catch(googleProblem);
  }
  const routed = readRouteResponse({ ymd: day, all: stops, sent: built.sent, late: built.late }, res);
  const result = last
    ? {
        ...routed,
        ordered: [...head, ...routed.ordered],
        // היציאה מהמפעל לפני הנעוצה הראשונה; בלי תחנות אחריה — הסיום ביציאה מהאחרונה
        startAt: israelInstant(day, settings.startMinute).toISOString(),
        endAt: routed.endAt || new Date(leaveMs).toISOString(),
      }
    : routed;
  if (doneHead.length) {
    const doneIds = new Set(doneHead.flatMap((st) => st.noteIds));
    result.ordered = [...doneHead, ...result.ordered.filter((st) => !st.noteIds.some((id) => doneIds.has(id)))];
  }
  await write((w) => w`
    insert into truck_day_plans (plant_id, device_id, day, status, stale, manual, traffic_warning, stops, polyline, start_at, end_at, computed_at)
    values (${plantId}, ${deviceId}, ${day}, 'draft', false, false, ${result.trafficWarning}, ${JSON.stringify(result.ordered)}::jsonb, ${result.polyline}, ${result.startAt || null}::timestamptz, ${result.endAt || null}::timestamptz, now())
    on conflict (device_id, day) do update set status = ${live ? "approved" : "draft"}, stale = false, manual = false, traffic_warning = excluded.traffic_warning, stops = excluded.stops, polyline = excluded.polyline,
      start_at = case when ${live} then truck_day_plans.start_at else excluded.start_at end, end_at = excluded.end_at, computed_at = now(),
      approved_at = case when ${live} then truck_day_plans.approved_at else null end, approved_by_name = case when ${live} then truck_day_plans.approved_by_name else '' end,
      revision = truck_day_plans.revision + case when ${live} then 1 else 0 end, revised_at = case when ${live} then now() else truck_day_plans.revised_at end
      where truck_day_plans.plant_id = excluded.plant_id
  `);
  return result.ordered;
}

/** DISPATCH-V2: מזהי תחנות שהסתיימו — תעודה שנמסרה, משימה שנסגרה, משלוח לספק שנמסר */
export async function closedStopIds(sql: Sql, plantId: string, stops: Pick<PlanStop, "noteIds">[]): Promise<Set<string>> {
  const ids = [...new Set(stops.flatMap((s) => s.noteIds))];
  const notes = ids.filter((id) => !/^(order|ext|task):/.test(id));
  const tasks = ids.filter((id) => id.startsWith("task:")).map((id) => id.slice(5));
  const exts = ids.filter((id) => id.startsWith("ext:")).map((id) => id.slice(4));
  const out = new Set<string>();
  if (notes.length) for (const r of await sql<{ id: string }>`select id from deliveries where plant_id = ${plantId} and status = 'shipped' and id = any(${notes}::text[])`) out.add(r.id);
  if (tasks.length) for (const r of await sql<{ id: string }>`select id from truck_tasks where plant_id = ${plantId} and status <> 'open' and id = any(${tasks}::text[])`) out.add(`task:${r.id}`);
  if (exts.length) {
    const rows = await sql<{ id: string }>`select id from ext_shipments where plant_id = ${plantId} and status = 'delivered' and id = any(${exts}::text[])`.catch(() => [] as { id: string }[]);
    for (const r of rows) out.add(`ext:${r.id}`);
  }
  return out;
}

/**
 * תעודה שהוצאה מהמשאית יוצאת מהסידור מיד (בעלים 17.11: "אפשר להסיר ויוסר באותו רגע, יחשב מחדש את הסידור").
 * נשארו תעודות: מחשבים שוב. החישוב לא הצליח (גוגל, מכסה, שעה): התחנה יורדת מהסידור הקיים והוא מסומן לחישוב.
 * לא נשארו: הסידור מתרוקן.
 */
/** אין יותר תעודות למשאית ביום הזה: הסידור מתרוקן */
async function clearPlan(sql: Sql, plantId: string, deviceId: string, day: string): Promise<void> {
  await sql`
    update truck_day_plans set stops = '[]'::jsonb, polyline = '', start_at = null, end_at = null, stale = false, status = 'draft', manual = false,
      traffic_warning = false, approved_at = null, approved_by_name = ''
    where plant_id = ${plantId} and device_id = ${deviceId} and day = ${day}::date
  `;
}

export async function afterNoteRemoved(sql: Sql, plantId: string, deviceId: string, day: string): Promise<void> {
  const plan = (await sql<{ stops: PlanStop[]; status: string; received_at: string | null }>`select stops, status, received_at::text as received_at from truck_day_plans where plant_id = ${plantId} and device_id = ${deviceId} and day = ${day}::date`)[0];
  if (!plan || plan.stops.length === 0) return;
  const notes = await plannedNotes(sql, plantId, day, deviceId);
  // DISPATCH-V2: סידור חי (הנהג כבר קיבל) — התחנה יוצאת מהרשימה בלי חישוב מחדש ובלי לחזור לטיוטה; תחנות שהסתיימו נשארות. הנהג רואה "המסלול עודכן"
  if (isLivePlan(plan)) {
    const done = doneKeys(plan.stops, await closedStopIds(sql, plantId, plan.stops));
    const stops = dropFromLive(plan.stops, new Set(notes.map((n) => n.id)), done);
    await sql`
      update truck_day_plans set stops = ${JSON.stringify(stops)}::jsonb, polyline = '', revision = revision + 1, revised_at = now()
      where plant_id = ${plantId} and device_id = ${deviceId} and day = ${day}::date
    `;
    return;
  }
  if (notes.length === 0) return clearPlan(sql, plantId, deviceId, day);
  try {
    await computePlan(sql, plantId, deviceId, day);
  } catch {
    const keep = new Set(notes.map((n) => n.id));
    const stops = plan.stops.map((st) => ({ ...st, noteIds: st.noteIds.filter((id) => keep.has(id)) })).filter((st) => st.noteIds.length > 0);
    await sql`
      update truck_day_plans set stops = ${JSON.stringify(stops)}::jsonb, polyline = '', stale = true, status = 'draft', approved_at = null, approved_by_name = ''
      where plant_id = ${plantId} and device_id = ${deviceId} and day = ${day}::date
    `;
  }
}


const LEARN_DAYS = 90;
const MODEL_DAYS = 180;

/**
 * לומד מימים שעברו (בעלים 10.11: "המערכת תדע לשפר את הערכת הזמנים מפעם לפעם"): לכל תחנה שנחתמה בסידור מאושר,
 * כמה זמן המשאית עמדה שם וכמה זמן לקחה הנסיעה אליה, מול מה שתוכנן. כל תחנה נבדקת פעם אחת, גם כשלא היה מה ללמוד ממנה.
 */
export async function learnFromHistory(sql: Sql, plantId: string): Promise<number> {
  const today = israelYmd();
  const plans = await sql<{ device_id: string; day: string; stops: PlanStop[] }>`
    select device_id, day::text as day, stops from truck_day_plans
    where plant_id = ${plantId} and status = 'approved' and day < ${today}::date and day >= ${today}::date - make_interval(days => ${LEARN_DAYS})
  `;
  if (plans.length === 0) return 0;
  const seen = new Set((await sql<{ delivery_id: string }>`select delivery_id from stop_observations where plant_id = ${plantId}`).map((r) => r.delivery_id));
  let added = 0;
  for (const plan of plans) {
    const route = plan.stops.filter((st) => !st.blocked && !st.skipped && st.lat !== null && st.lng !== null && st.noteIds.length > 0);
    if (route.every((st) => seen.has(st.noteIds[0]!))) continue;
    const ids = route.flatMap((st) => st.noteIds);
    const notes = await sql<{ id: string; signed: string | null; pallets: number }>`
      select d.id, d.pod_signed_at::text as signed, (select coalesce(sum(l.pallets), 0)::int from delivery_lines l where l.delivery_id = d.id) as pallets
      from deliveries d where d.plant_id = ${plantId} and d.id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb)) and d.status = 'shipped'
    `;
    await (await import("@/lib/mes/note-pallets.server")).withNotePallets(sql, plantId, notes);
    const byId = new Map(notes.map((n) => [n.id, n]));
    const points = (await sql<{ at: string; lat: number; lng: number }>`
      select at::text as at, lat, lng from truck_points where device_id = ${plan.device_id} and at >= ${plan.day}::date - interval '1 day' and at < ${plan.day}::date + interval '2 days' order by at
    `).map((p) => ({ at: Date.parse(p.at), lat: Number(p.lat), lng: Number(p.lng) }));
    let prev: { leaveMs: number; plannedLeave: number } | null = null;
    for (const st of route) {
      const key = st.noteIds[0]!;
      const signs = st.noteIds.map((id) => byId.get(id)?.signed).filter((x): x is string => Boolean(x)).map((x) => Date.parse(x));
      if (signs.length === 0) {
        prev = null;
        continue;
      }
      const visit = observeVisit(points, { lat: st.lat!, lng: st.lng! }, Math.min(...signs));
      const pallets = st.noteIds.reduce((n, id) => n + Number(byId.get(id)?.pallets ?? 0), 0);
      const eta = st.eta ? Date.parse(st.eta) : NaN;
      const legPlanned = prev && Number.isFinite(eta) ? Math.round((eta - prev.plannedLeave) / 60_000) : null;
      const legActual = prev && visit ? Math.round((visit.arriveMs - prev.leaveMs) / 60_000) : null;
      if (!seen.has(key)) {
        await sql`
          insert into stop_observations (delivery_id, plant_id, device_id, day, place, pallets, minutes, planned_eta, arrived_at, left_at, leg_planned, leg_actual)
          values (${key}, ${plantId}, ${plan.device_id}, ${plan.day}::date, ${st.key}, ${pallets}, ${visit?.minutes ?? null}, ${st.eta || null}::timestamptz,
                  ${visit ? new Date(visit.arriveMs).toISOString() : null}::timestamptz, ${visit ? new Date(visit.leaveMs).toISOString() : null}::timestamptz, ${legPlanned}, ${legActual})
          on conflict (delivery_id) do nothing
        `;
        seen.add(key);
        added++;
      }
      prev = visit && Number.isFinite(eta) ? { leaveMs: visit.leaveMs, plannedLeave: eta + st.minutes * 60_000 } : null;
    }
  }
  return added;
}

export type LearnedModel = { samples: number; base: number; perPallet: number; factor: number; legs: number; service: (key: string, pallets: number) => number | null };

/** מה שנלמד עד עכשיו. פחות מ־5 ביקורים: הפריקה לפי ההגדרות */
export async function learnedModel(sql: Sql, plantId: string, settings: Pick<TruckSettings, "unloadMinutes">): Promise<LearnedModel> {
  const rows = await sql<{ place: string; pallets: number; minutes: number | null; leg_planned: number | null; leg_actual: number | null }>`
    select place, pallets, minutes, leg_planned, leg_actual from stop_observations
    where plant_id = ${plantId} and day >= current_date - make_interval(days => ${MODEL_DAYS})
  `;
  const visits = rows.filter((r) => r.minutes !== null).map((r) => ({ place: r.place, pallets: Number(r.pallets), minutes: Number(r.minutes) }));
  const legs = rows.filter((r) => r.leg_planned !== null && r.leg_actual !== null).map((r) => ({ planned: Number(r.leg_planned), actual: Number(r.leg_actual) }));
  const model = fitService(visits, { base: settings.unloadMinutes, perPallet: 0 });
  const enough = visits.length >= 5;
  return {
    samples: visits.length,
    base: Math.round(model.base * 10) / 10,
    perPallet: Math.round(model.perPallet * 10) / 10,
    factor: travelFactor(legs),
    legs: legs.length,
    service: (key, pallets) => (enough ? serviceMinutes(model, key, pallets) : null),
  };
}

/** תשובת הלקוח לפני איתור המקום: שעות ליום הזה, כתובת חדשה (מאותרת מחדש), ואזהרה למשרד */
async function withConfirmation(sql: Sql, plantId: string, row: NoteRow, c: StopConfirmState | null): Promise<PlanNote> {
  const info = splitShipInfo(row.ship_info ?? "");
  const applied = applyConfirmation(
    c ? { answer: c.answer as "" | "confirm" | "change" | "decline", address: c.address, contact: c.contact, phone: c.phone, fromMinute: c.fromMinute, toMinute: c.toMinute, note: c.note } : null,
    { address: row.ship_address, hours: info.hours },
  );
  const moved = applied.address !== row.ship_address;
  const next: NoteRow = {
    ...row,
    ship_address: applied.address,
    ship_info: [applied.hours ? `שעות קבלה ${applied.hours}` : "", info.extra].filter(Boolean).join(" · "),
    ...(moved ? { ship_location_id: null, ship_lat: null, ship_lng: null, ship_geo_quality: "" } : {}),
  };
  const note = await placeOf(sql, plantId, next);
  return { ...note, confirmWarning: applied.warning, declined: applied.declined, contact: c?.contact ?? "", phone: c?.phone ?? "" };
}
