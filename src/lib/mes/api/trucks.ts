/**
 * ניהול → משאיות (בעלים 4.11): טלפונים מחוברים, מיקום אחרון, נסיעות, ק"מ וזמן על הכביש. לפי משאית, לא לפי נהג.
 * "ביטול קבלה": חתימה שנקלטה בטעות חוזרת ל"הונפקה", והפקעות שהיא סגרה נפתחות שוב.
 */
import { createServerFn } from "@tanstack/react-start";
import { randomBytes } from "node:crypto";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { captureSnap, writeMovement } from "./movements";
import { canUndoDelivery, hasRole, UNDO_DELIVERY_REFUSED } from "@/lib/mes/rules/roles";
import { MesError, obj, requireManager, requireMember, settle, str, type Result } from "./core";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { israelYmd } from "@/lib/mes/rules/dates";
import { dayTotals, splitTrips, type TruckDay, type TruckTrip } from "@/lib/mes/rules/truck-trips";
import { hashToken } from "@/lib/mes/print-agent";
import type { PlanStop } from "@/lib/mes/rules/route-plan";

export type TruckRow = {
  id: string;
  name: string;
  /** טלפון של עבודה: מעקב לבד בשעות העבודה. אישי: בלחיצה (בעלים 17.11) */
  phoneKind: "personal" | "work" | "vehicle";
  /** משטחים במשאית, ועוד כמה עם נגרר (0 = אין נגרר) */
  capacity: number;
  trailer: number;
  /** רכב או טלפון (18.11), מספר רישוי, פעיל, הטלפון הקבוע של הרכב */
  kind: "vehicle" | "phone" | "carrier";
  plate: string;
  active: boolean;
  defaultPhoneId: string;
  paired: boolean;
  pairCode: string;
  /** עד מתי הקוד בתוקף (ריק כשאין קוד) */
  pairExpires: string;
  /** גרסת אפליקציית הנהג שהטלפון דיווח (מ־1.0.17). ריק: 1.0.16 או ישנה יותר */
  appVersion: string;
  lastSeen: string;
  last: { at: string; lat: number; lng: number; battery: number | null } | null;
  today: { km: number; minutes: number };
  week: { km: number; minutes: number };
  month: { km: number; minutes: number };
  days: TruckDay[];
  trips: TruckTrip[];
  route: [number, number][];
  /** המסלול של היום: הקו של גוגל, והתחנות */
  plan: { status: string; polyline: string; stops: PlanStop[] } | null;
  shares: { id: string; expiresAt: string }[];
  signed: { id: string; docNo: string; customer: string; signer: string; at: string; lat: number | null; lng: number | null }[];
};

const dayOf = (at: number) => israelYmd(new Date(at));
const sum = (days: TruckDay[]) => ({ km: days.reduce((n, d) => n + d.km, 0), minutes: days.reduce((n, d) => n + d.minutes, 0) });
const PAIR_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const trucksView = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<TruckRow[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const devices = await sql<{ id: string; name: string; phone_kind: string; capacity_pallets: number; trailer_pallets: number; kind: string; plate: string; active: boolean; default_phone_id: string | null; token_hash: string | null; app_version: string | null; pair_code: string | null; pair_expires: string | null; last_seen: string | null }>`
        select id, name, phone_kind, capacity_pallets, trailer_pallets, kind, plate, active, default_phone_id, token_hash, app_version, pair_code, pair_expires::text as pair_expires, last_seen::text as last_seen
        from driver_devices where plant_id = ${member.plantId} and revoked_at is null order by created_at
      `;
      const today = dayOf(Date.now());
      const out: TruckRow[] = [];
      // four reads for all the trucks, not four per truck (audit 2026-12, PR-6: this screen refreshes every 30 s). Same rows and limits
      // as the per-truck reads: points of 31 days, the last 20 notes signed on the truck in 7 days, today's plan, 5 live share links
      const ids = devices.map((d) => d.id);
      type Point = { device_id: string; at: string; lat: number; lng: number; battery: number | null };
      type Signed = { device_id: string; id: string; doc_no: string; customer: string; pod_signer: string; pod_signed_at: string; pod_lat: number | null; pod_lng: number | null };
      type Plan = { device_id: string; status: string; polyline: string; stops: PlanStop[] };
      type Share = { device_id: string; id: string; expires_at: string };
      const allPoints = ids.length
        ? await sql<Point>`select device_id, at::text as at, lat, lng, battery from truck_points where device_id = any(${ids}::text[]) and at > now() - interval '31 days' order by device_id, at`
        : [];
      const allSigned = ids.length
        ? await sql<Signed>`
            select device_id, id, doc_no, customer, pod_signer, pod_signed_at, pod_lat, pod_lng from (
              select pod_device_id as device_id, id, doc_no, customer, pod_signer, pod_signed_at::text as pod_signed_at, pod_lat, pod_lng,
                     row_number() over (partition by pod_device_id order by pod_signed_at desc) as n
              from deliveries
              where plant_id = ${member.plantId} and pod_device_id = any(${ids}::text[]) and pod_signed_at > now() - interval '7 days'
            ) x where n <= 20 order by device_id, pod_signed_at desc`
        : [];
      const allPlans = ids.length
        ? await sql<Plan>`select device_id, status, polyline, stops from truck_day_plans where device_id = any(${ids}::text[]) and day = ${today}::date and plant_id = ${member.plantId}`
        : [];
      const allShares = ids.length
        ? await sql<Share>`
            select device_id, id, expires_at from (
              select device_id, id, expires_at::text as expires_at, row_number() over (partition by device_id order by expires_at desc) as n
              from truck_shares where device_id = any(${ids}::text[]) and revoked_at is null and expires_at > now()
            ) x where n <= 5 order by device_id, expires_at desc`
        : [];
      const byDevice = <T extends { device_id: string }>(rows: T[]) => {
        const m = new Map<string, T[]>();
        for (const r of rows) m.set(r.device_id, [...(m.get(r.device_id) ?? []), r]);
        return m;
      };
      const pointsOf = byDevice(allPoints);
      const signedOf = byDevice(allSigned);
      const sharesOf = byDevice(allShares);
      for (const d of devices) {
        const rows = pointsOf.get(d.id) ?? [];
        const points = rows.map((r) => ({ at: Date.parse(r.at), lat: Number(r.lat), lng: Number(r.lng) }));
        const days = dayTotals(points, dayOf);
        const weekFrom = dayOf(Date.now() - 6 * 86_400_000);
        const todays = points.filter((p) => dayOf(p.at) === today);
        const signed = signedOf.get(d.id) ?? [];
        const lastRow = rows.at(-1);
        const planRow = allPlans.find((p) => p.device_id === d.id);
        const shares = sharesOf.get(d.id) ?? [];
        out.push({
          id: d.id,
          name: d.name,
          phoneKind: d.phone_kind === "work" ? "work" : d.phone_kind === "vehicle" ? "vehicle" : "personal",
          capacity: Number(d.capacity_pallets ?? 15),
          trailer: Number(d.trailer_pallets ?? 0),
          kind: d.kind === "phone" ? "phone" : d.kind === "carrier" ? "carrier" : "vehicle",
          plate: d.plate ?? "",
          active: d.active !== false,
          defaultPhoneId: d.default_phone_id ?? "",
          paired: Boolean(d.token_hash),
          // גם למשאית מחוברת: קוד חדש מחבר טלפון חלופי (בעלים 19.11: "לא מוצא איפה הקוד")
          pairCode: d.pair_code && d.pair_expires && Date.parse(d.pair_expires) > Date.now() ? d.pair_code : "",
          pairExpires: d.pair_code && d.pair_expires && Date.parse(d.pair_expires) > Date.now() ? d.pair_expires : "",
          appVersion: d.app_version ?? "",
          lastSeen: d.last_seen ?? "",
          last: lastRow ? { at: lastRow.at, lat: Number(lastRow.lat), lng: Number(lastRow.lng), battery: lastRow.battery === null ? null : Number(lastRow.battery) } : null,
          today: sum(days.filter((x) => x.day === today)),
          week: sum(days.filter((x) => x.day >= weekFrom)),
          month: sum(days),
          days: days.slice(-7),
          trips: splitTrips(points).slice(-5).reverse(),
          route: (todays.length > 0 ? todays : points.slice(-48)).map((p) => [p.lng, p.lat]),
          plan: planRow ? { status: planRow.status, polyline: planRow.polyline, stops: planRow.stops } : null,
          shares: shares.map((s) => ({ id: s.id, expiresAt: s.expires_at })),
          signed: signed.map((s) => ({ id: s.id, docNo: docLabel(s.doc_no), customer: s.customer, signer: s.pod_signer, at: s.pod_signed_at, lat: s.pod_lat === null ? null : Number(s.pod_lat), lng: s.pod_lng === null ? null : Number(s.pod_lng) })),
        });
      }
      return out;
    });
  });

/** קישור שיתוף: במסד רק ה־hash, אז אי אפשר להציג אותו שוב. פג לבד, ומנהל יכול לבטל */
export const createTruckShare = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const hours = Math.trunc(Number(o.hours));
    return { deviceId: str(o.deviceId, 80), hours: [2, 8, 24].includes(hours) ? hours : 2 };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ token: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      // devices, pairing and shares: the owner (the owner 9.12: the dispatcher only reads positions)
      if (!hasRole(member)) throw new MesError("ניהול מכשירי הנהגים שמור לבעלים");
      const sql = await getSql();
      const device = (await sql`select id from driver_devices where id = ${data.deviceId} and plant_id = ${member.plantId} and revoked_at is null`)[0];
      if (!device) throw new MesError("המשאית לא נמצאה");
      const token = randomBytes(18).toString("hex");
      await sql`
        insert into truck_shares (id, plant_id, device_id, token_hash, expires_at, created_by_name)
        values (${crypto.randomUUID()}, ${member.plantId}, ${data.deviceId}, ${await hashToken(token)}, now() + make_interval(hours => ${data.hours}), ${member.displayName})
      `;
      return { token };
    });
  });

export const revokeTruckShare = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      // devices, pairing and shares: the owner (the owner 9.12: the dispatcher only reads positions)
      if (!hasRole(member)) throw new MesError("ניהול מכשירי הנהגים שמור לבעלים");
      const sql = await getSql();
      await sql`update truck_shares set revoked_at = now() where id = ${data.id} and plant_id = ${member.plantId}`;
      return true;
    });
  });

export type TruckShareView = { name: string; expiresAt: string; last: { at: string; lat: number; lng: number } | null };

/** הדף הציבורי של הקישור: שם המשאית והמיקום האחרון בלבד, בלי לקוחות ובלי מסלול */
export const truckShareView = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ token: str(obj(input).token, 80) }))
  .handler(async ({ data }): Promise<Result<TruckShareView | null>> => {
    return settle(async () => {
      if (!/^[0-9a-f]{36}$/.test(data.token)) return null;
      const sql = await getSql();
      const share = (await sql<{ device_id: string; expires_at: string; name: string }>`
        select s.device_id, s.expires_at::text as expires_at, d.name from truck_shares s join driver_devices d on d.id = s.device_id
        where s.token_hash = ${await hashToken(data.token)} and s.revoked_at is null and s.expires_at > now() and d.revoked_at is null
      `)[0];
      if (!share) return null;
      const p = (await sql<{ at: string; lat: number; lng: number }>`select at::text as at, lat, lng from truck_points where device_id = ${share.device_id} order by at desc limit 1`)[0];
      return { name: share.name, expiresAt: share.expires_at, last: p ? { at: p.at, lat: Number(p.lat), lng: Number(p.lng) } : null };
    });
  });

/** 6 ספרות שאין לאף טלפון אחר (בעלים 17.11: "קוד שהמשרד מציג באתר, והנהג סורק או מקליד, תיבה לכל ספרה") */
async function freshPairCode(sql: Awaited<ReturnType<typeof getSql>>): Promise<string> {
  for (let tries = 0; tries < 20; tries++) {
    const c = String(randomBytes(4).readUInt32BE(0) % 1_000_000).padStart(6, "0");
    if (!(await sql`select 1 from driver_devices where pair_code = ${c}`)[0]) return c;
  }
  throw new MesError("לא הצלחתי ליצור קוד. מנסים שוב");
}

/**
 * קוד חיבור חדש למשאית קיימת, ל־30 דקות (בעלים 19.11: באפליקציה "הקוד מהמשרד", ובמשרד לא היה איפה לראות אותו).
 * משאית מחוברת: הטלפון הנוכחי ממשיך לעבוד עד שטלפון אחר מתחבר בקוד, ואז הוא מתנתק.
 */
export const newPairCode = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ deviceId: str(obj(input).deviceId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ pairCode: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      // devices, pairing and shares: the owner (the owner 9.12: the dispatcher only reads positions)
      if (!hasRole(member)) throw new MesError("ניהול מכשירי הנהגים שמור לבעלים");
      const sql = await getSql();
      const pairCode = await freshPairCode(sql);
      const rows = await sql`
        update driver_devices set pair_code = ${pairCode}, pair_expires = now() + interval '30 minutes'
        where id = ${data.deviceId} and plant_id = ${member.plantId} and revoked_at is null returning id
      `;
      if (!rows[0]) throw new MesError("המשאית לא נמצאה");
      return { pairCode };
    });
  });

export const addDriverDevice = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ name: str(obj(input).name, 60) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ pairCode: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      // devices, pairing and shares: the owner (the owner 9.12: the dispatcher only reads positions)
      if (!hasRole(member)) throw new MesError("ניהול מכשירי הנהגים שמור לבעלים");
      if (!data.name) throw new MesError("כותבים שם, למשל משאית 1");
      const sql = await getSql();
      const pairCode = await freshPairCode(sql);
      await sql`
        insert into driver_devices (id, plant_id, name, pair_code, pair_expires, created_by, created_by_name)
        values (${crypto.randomUUID()}, ${member.plantId}, ${data.name}, ${pairCode}, now() + interval '30 minutes', ${member.userId}, ${member.displayName})
      `;
      return { pairCode };
    });
  });

export const revokeDriverDevice = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      // devices, pairing and shares: the owner (the owner 9.12: the dispatcher only reads positions)
      if (!hasRole(member)) throw new MesError("ניהול מכשירי הנהגים שמור לבעלים");
      const sql = await getSql();
      const rows = await sql`update driver_devices set revoked_at = now(), token_hash = null, pair_code = null where id = ${data.id} and plant_id = ${member.plantId} and revoked_at is null returning id`;
      if (!rows[0]) throw new MesError("הטלפון לא נמצא");
      return true;
    });
  });

export const undoSignature = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), reason: str(o.reason, 300) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ reopened: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      // not a device action (P00010/26, 16.12): the owner and the admin manager, the same rule the note screen uses for the button
      if (!canUndoDelivery(member)) throw new MesError(UNDO_DELIVERY_REFUSED);
      if (!data.reason) throw new MesError("כותבים למה מחזירים ל״הונפקה״ ואז לוחצים שוב");
      return withTransaction(async (sql) => {
        const rows = await sql<{ doc_no: string; pod_closed_wos: string[]; pod_signer: string; pod_method: string; pod_name: string }>`
          select doc_no, pod_closed_wos, pod_signer, pod_method, pod_name from deliveries
          where id = ${data.id} and plant_id = ${member.plantId} and status = 'shipped' and (pod_device_id is not null or pod_method in ('link', 'whatsapp', 'warehouse', 'manual', 'hash', 'paper')) for update
        `;
        const doc = rows[0];
        // POD-UNDO: גם תעודה שסומנה "נמסרה" בלי חתימה (ביד או לפי חשבשבת) ותעודה שצילום הנייר שלה אושר. קובץ חתום שהועלה מהמשרד — לא מכאן
        if (!doc) throw new MesError("אפשר להחזיר ל״הונפקה״ רק תעודה שנחתמה בטלפון או בקישור, שסומנה כנמסרה בלי חתימה, או שצילום הנייר שלה אושר");
        const { UNSHIP_EVENT, UNSHIP_DETAIL } = await import("@/lib/mes/note-hash-check.server");
        const unmarked = doc.pod_method === "manual" || doc.pod_method === "hash";
        let reopened = 0;
        for (const woId of doc.pod_closed_wos ?? []) {
          const done = await sql`update work_orders set status = 'released' where id = ${woId} and plant_id = ${member.plantId} and status = 'done' returning id`;
          if (!done[0]) continue;
          await sql`update route_steps set status = 'active' where work_order_id = ${woId} and center_id = 'ship' and status = 'done'`;
          await writeMovement(member.plantId, woId, member.userId, "reopen", `ביטול קבלה · ${docLabel(doc.doc_no)} · ${data.reason}`, await captureSnap(member.plantId, woId, sql), sql);
          reopened++;
        }
        // מסירה חלקית (LOGIX שלב 3): ההחזרה למלאי מתבטלת והרישום של הנהג נמחק. בלי מסירה חלקית — לא נוגע בכלום
        await (await import("@/lib/mes/logix-partial.server")).undoPartial(sql, member.plantId, member.userId, data.id);
        await sql`
          update deliveries set status = 'issued', shipped_at = null, shipped_by_name = '', pod_name = '', pod_mime = '', pod_data = '', pod_signer = '', pod_signed_at = null,
                 pod_lat = null, pod_lng = null, pod_accuracy = null, pod_method = '', pod_device_id = null, pod_closed_wos = '[]'::jsonb, pod_gaps = '[]'::jsonb
          where id = ${data.id}
        `;
        await sql`
          insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
          values (${crypto.randomUUID()}, ${member.plantId}, ${data.id}, ${UNSHIP_EVENT}, ${`${UNSHIP_DETAIL} ${unmarked ? `הסימון "נמסרה" בלי חתימה בוטל (${doc.pod_name.replace(/^סומנה כנמסרה · /, "")}), התעודה חזרה ל"הונפקה"` : `החתימה של ${doc.pod_signer} הוסרה`}. סיבה: ${data.reason}`.slice(0, 500)}, ${member.displayName})
        `;
        // LOGIX שלב 1, צל: התעודה חזרה ל"הונפקה", ותביעת התעודה על המשטחים שלה חוזרת. מתג כבוי: קריאה אחת של המתג ותו לא.
        // כפילות לא עוצרת ביטול קבלה (אין מה להגן עליו כאן): נרשמת בתור הכפילויות בלבד
        await (await import("@/lib/mes/pallet-reserve.server")).claimPalletsAfter(sql, member.plantId, { kind: "note", deliveryId: data.id }, member.displayName);
        return { reopened };
      });
    });
  });

// ───────────────────────── בקשות חיבור מהטלפון (בעלים 16.11)

export type PairRequestRow = { id: string; name: string; model: string; createdAt: string; match: string };

/** לבקשה אין מפעל עד האישור, ולכן מפעל ניסיון לא רואה אותן ולא מאשר */
async function realPlant(plantId: string): Promise<boolean> {
  const sql = await getSql();
  return !(await sql`select 1 from trial_plants where plant_id = ${plantId}`)[0];
}

export const pairRequestsView = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<PairRequestRow[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      // devices, pairing and shares: the owner (the owner 9.12: the dispatcher only reads positions)
      if (!hasRole(member)) throw new MesError("ניהול מכשירי הנהגים שמור לבעלים");
      if (!(await realPlant(member.plantId))) return [];
      const sql = await getSql();
      const rows = await sql<{ id: string; name: string; phone_model: string; created_at: string; match_code: string }>`
        select id, name, phone_model, created_at::text as created_at, match_code from driver_pair_requests
        where decided_at is null and expires_at > now() order by created_at desc limit 20
      `;
      return rows.map((r) => ({ id: r.id, name: r.name, model: r.phone_model, createdAt: r.created_at, match: r.match_code }));
    });
  });

/**
 * אישור או דחייה. באישור: משאית חדשה בשם שבבקשה (או בשם שהמנהל תיקן), או משאית קיימת — אז הטלפון הקודם שלה מתנתק,
 * וההיסטוריה של המשאית (נסיעות, חתימות, סידורים) נשארת. הטלפון מקבל את המפתח בבדיקה הבאה שלו.
 */
export const decidePairRequest = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), approve: o.approve === true, deviceId: str(o.deviceId, 80), name: str(o.name, 60) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      // devices, pairing and shares: the owner (the owner 9.12: the dispatcher only reads positions)
      if (!hasRole(member)) throw new MesError("ניהול מכשירי הנהגים שמור לבעלים");
      if (!(await realPlant(member.plantId))) throw new MesError("הבקשה לא נמצאה");
      return withTransaction(async (tx) => {
        const req = (await tx<{ id: string; name: string }>`
          select id, name from driver_pair_requests where id = ${data.id} and decided_at is null and expires_at > now() for update
        `)[0];
        if (!req) throw new MesError("הבקשה כבר טופלה או שפג תוקפה. הטלפון שולח בקשה חדשה");
        if (!data.approve) {
          await tx`update driver_pair_requests set decided_at = now(), decided_by_name = ${member.displayName}, rejected = true where id = ${req.id}`;
          return true;
        }
        let deviceId = data.deviceId;
        if (deviceId) {
          const old = await tx`
            update driver_devices set token_hash = null, pair_code = null, pair_expires = null
            where id = ${deviceId} and plant_id = ${member.plantId} and revoked_at is null returning id
          `;
          if (!old[0]) throw new MesError("המשאית לא נמצאה");
        } else {
          deviceId = crypto.randomUUID();
          await tx`
            insert into driver_devices (id, plant_id, name, created_by, created_by_name)
            values (${deviceId}, ${member.plantId}, ${data.name || req.name}, ${member.userId}, ${member.displayName})
          `;
        }
        await tx`
          update driver_pair_requests set decided_at = now(), decided_by_name = ${member.displayName}, plant_id = ${member.plantId}, device_id = ${deviceId}
          where id = ${req.id}
        `;
        return true;
      });
    });
  });
