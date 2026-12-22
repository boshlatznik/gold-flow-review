/**
 * ספק חיצוני, P4 (בעלים 23.11): משלוח לספק על המשאית — "ספק × יום × משאית", בלי תעודת משלוח ללקוח ובלי חתימה.
 *
 * • planShipmentCore: מנהל ייצור משבץ יעדים של ספק (ממתינים בסריקה או שנסרקו) למשאית ויום. אותו ספק ויום ומשאית — אותו משלוח.
 * • העצירה היא עצירה אמיתית בסידור היום: shipmentNotes מחזיר אותה כ־PlanNote ("ext:<id>") ל־plannedNotes (truck-plan.server), אז היא נכנסת ל־
 *   truck_day_plans.stops, למסלול של גוגל (polyline / startAt / endAt), ללוח הסידור ולאפליקציית הנהג. שיבוץ / ביטול / מסירה מסמנים את הסידור לחישוב מחדש.
 * • setShipmentStatusCore: "הועמס" (מצב של המשלוח בלבד), "נמסר לספק" (אישור העצירה בלי חתימה: היעדים → at_supplier), או ביטול (היעדים חוזרים לא משובצים).
 * • החלטה (CTO 23.11): סריקת המחסן (P2, extScanOut) היא הדבר היחיד שמעביר יעד ל־shipped_to_supplier. "הועמס" לא משנה את סטטוס היעדים,
 *   ואי אפשר להעמיס או למסור לפני שכל המשטחים נסרקו: «סרוק יציאה לספק קודם».
 * • setPartnerShipCore: כתובת הספק לעצירה; מאתרת אותה (אותו מאתר של הלקוחות) ושומרת lat/lng. כתובת שלא השתנתה לא מנקה מיקום.
 * • לפני מיגרציה 0303 (ext_shipments, partners.ship_*): הכל מדלג — הסידור, ‎/ship והלקוחות עובדים כרגיל.
 * לא עושה: לא נוגע ב־deliveries ולא כותב לחשבשבת. תעודת המשלוח ללקוח והחשבונית מופקות במשרד מתעודת הספק, כמו היום.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { MesError, obj, requireManager, requireMember, requireRole, settle, str, type Member, type Result } from "./core";
import { hasRole } from "@/lib/mes/rules/roles";
import { extPoNumber } from "@/lib/mes/purchase-ext-hook";
import type { PlanNote } from "@/lib/mes/rules/route-plan";
import { cleanCoord } from "@/lib/mes/rules/place-search";

/** מיגרציה 0303 קיימת? בדיקה דרך information_schema (לא שגיאה, בטוחה בתוך טרנזקציה). "כן" נשמר; "לא" נבדק שוב אחרי חצי דקה */
let shipOk = false;
let shipCheckedAt = 0;
export async function shipSchemaReady(sql: Sql): Promise<boolean> {
  if (shipOk) return true;
  if (shipCheckedAt && Date.now() - shipCheckedAt < 30_000) return false;
  shipCheckedAt = Date.now();
  const r = await sql<{ n: number }>`
    select count(*)::int as n from information_schema.columns
    where table_schema = current_schema() and ((table_name = 'ext_shipments' and column_name = 'device_id') or (table_name = 'partners' and column_name in ('ship_address', 'lat')) or (table_name = 'ext_allocations' and column_name = 'shipment_id'))
  `;
  shipOk = Number(r[0]?.n ?? 0) >= 4;
  return shipOk;
}
export function resetShipSchemaCache(): void {
  shipOk = false;
  shipCheckedAt = 0;
}

export type ExtShipmentStatus = "planned" | "loaded" | "delivered" | "cancelled";
export type ExtShipmentView = {
  id: string;
  partnerId: string;
  partnerName: string;
  address: string;
  city: string;
  day: string;
  deviceId: string;
  deviceName: string;
  status: ExtShipmentStatus;
  pallets: number;
  qty: number;
  poId: string;
  allocationIds: string[];
  /** כל היעדים נסרקו במחסן — אפשר "הועמס" */
  allScanned: boolean;
};

const YMD = /^\d{4}-\d{2}-\d{2}$/;
const day = (v: unknown) => {
  const d = typeof v === "string" ? v : "";
  if (!YMD.test(d)) throw new MesError("תאריך לא תקין");
  return d;
};

async function ev(sql: Sql, member: Pick<Member, "plantId" | "userId" | "displayName">, routeId: string | null, allocationId: string | null, action: string, detail: Record<string, unknown>) {
  await sql`insert into ext_events (plant_id, route_id, allocation_id, by_id, by_name, action, detail) values (${member.plantId}, ${routeId}, ${allocationId}, ${member.userId}, ${member.displayName}, ${action}, ${JSON.stringify(detail)}::jsonb)`;
}

/** הסידור של המשאית והיום מסומן לחישוב מחדש (העצירה נוספה / הוסרה / נמסרה) — כמו שיבוץ תעודה למשאית */
async function markStale(sql: Sql, plantId: string, d: string, deviceId: string) {
  await sql`update truck_day_plans set stale = true, status = 'draft', approved_at = null, approved_by_name = '' where plant_id = ${plantId} and day = ${d}::date and device_id = ${deviceId}`;
}

/**
 * העצירות של משלוחי ספק למשאית וליום, כ־PlanNote לסידור: "ספק חיצוני — הזמנת רכש 26/R…", שם הספק, כתובתו, מיקומו ומספר המשטחים.
 * רק משלוחים שעוד בדרך (planned / loaded); אחרי המסירה העצירה יוצאת כמו תעודה שנחתמה. לספק בלי מיקום: מאתרים עכשיו (פעם אחת, ונשמר), ואם אי אפשר — העצירה
 * נשארת בלי מיקום עם אזהרה "הכתובת לא נמצאה על המפה", כמו לקוח.
 */
export async function shipmentNotes(sql: Sql, plantId: string, d: string, deviceId: string): Promise<PlanNote[]> {
  if (!(await shipSchemaReady(sql))) return [];
  const rows = await sql<{ id: string; partner_id: string; partner_name: string | null; ship_address: string | null; ship_city: string | null; lat: number | null; lng: number | null; po_id: string | null }>`
    select s.id, s.partner_id, p.name as partner_name, p.ship_address, p.ship_city, p.lat, p.lng, s.po_id
    from ext_shipments s left join partners p on p.id = s.partner_id and p.plant_id = s.plant_id
    where s.plant_id = ${plantId} and s.day = ${d}::date and s.device_id = ${deviceId} and s.status in ('planned', 'loaded')
    order by p.name, s.created_at
  `;
  const out: PlanNote[] = [];
  for (const r of rows) {
    const address = [r.ship_address ?? "", r.ship_city ?? ""].map((x) => x.trim()).filter(Boolean).join(", ");
    let lat = r.lat === null ? null : Number(r.lat);
    let lng = r.lng === null ? null : Number(r.lng);
    if ((lat === null || lng === null) && address) {
      const found = await geocodePartner(sql, plantId, r.partner_id, address);
      if (found) ({ lat, lng } = found);
    }
    const count = (await sql<{ n: number; po: string | null }>`select count(*)::int as n, max(po_id) as po from ext_allocations where shipment_id = ${r.id} and status <> 'cancelled'`)[0];
    // משלוח שכל המשטחים שלו בוטלו / הוצאו הוא לא עצירה: לא נשלח לגוגל ולא לנהג
    if (!Number(count?.n ?? 0)) continue;
    out.push({
      id: `ext:${r.id}`,
      docNo: await poLabel(sql, plantId, r.po_id ?? count?.po ?? null),
      customer: r.partner_name ?? "ספק",
      address,
      lat,
      lng,
      quality: "",
      hours: "",
      needsCoord: false,
      coordHours: 0,
      pallets: Number(count?.n ?? 0),
    });
  }
  return out;
}

/** "ספק חיצוני — הזמנת רכש 26/R…" (טיוטה: בלי מספר עד שהמשרד מאשר) */
async function poLabel(sql: Sql, plantId: string, poId: string | null): Promise<string> {
  if (!poId) return "ספק חיצוני";
  try {
    // ההזמנה היא של מודול הרכש: דרך השקע. מודול כבוי או הזמנה שלא נמצאה = null, ואז העצירה בלי הזמנה
    const po = await extPoNumber(sql, plantId, poId);
    if (!po) return "ספק חיצוני";
    return po.text ? `ספק חיצוני — הזמנת רכש ${po.text}` : "ספק חיצוני — הזמנת רכש (טיוטה)";
  } catch {
    return "ספק חיצוני";
  }
}

/** איתור כתובת הספק, באותו מאתר ובאותה מכסה כמו כתובות של לקוחות. נשמר ב־partners.lat/lng. null = לא נמצא / אין גוגל / עבר המכסה */
async function geocodePartner(sql: Sql, plantId: string, partnerId: string, address: string): Promise<{ lat: number; lng: number } | null> {
  const g = await import("@/lib/mes/google-route.server");
  if (!address.trim() || !g.googleRouteReady()) return null;
  const { reserve } = await import("@/lib/mes/truck-plan.server");
  if (!(await reserve(sql, plantId, "geocodes", 1))) return null;
  const found = await g.geocodeAddress(address).catch(() => null);
  if (!found) return null;
  await sql`update partners set lat = ${found.lat}, lng = ${found.lng} where id = ${partnerId} and plant_id = ${plantId}`;
  return { lat: found.lat, lng: found.lng };
}

/** מזהי עצירות ("ext:<id>") של משלוחי ספק שנמסרו ביום הזה — "נמסר" בלוח הסידור, כמו תעודה שנחתמה */
export async function deliveredExtNoteIds(sql: Sql, plantId: string, d: string): Promise<string[]> {
  if (!(await shipSchemaReady(sql))) return [];
  return (await sql<{ id: string }>`select id from ext_shipments where plant_id = ${plantId} and day = ${d}::date and status = 'delivered'`).map((r) => `ext:${r.id}`);
}

export async function extShipmentsFor(sql: Sql, plantId: string, d: string, deviceId?: string): Promise<ExtShipmentView[]> {
  if (!(await shipSchemaReady(sql))) return [];
  const rows = await sql<{ id: string; partner_id: string; partner_name: string | null; ship_address: string | null; ship_city: string | null; day: string; device_id: string; device_name: string | null; status: ExtShipmentStatus; po_id: string | null }>`
    select s.id, s.partner_id, p.name as partner_name, p.ship_address, p.ship_city, s.day::text as day, s.device_id, dd.name as device_name, s.status, s.po_id
    from ext_shipments s left join partners p on p.id = s.partner_id and p.plant_id = s.plant_id left join driver_devices dd on dd.id = s.device_id
    where s.plant_id = ${plantId} and s.day = ${d}::date and s.status <> 'cancelled' and (${deviceId ?? ""} = '' or s.device_id = ${deviceId ?? ""})
    order by p.name, s.created_at
  `;
  if (!rows.length) return [];
  const allocs = await sql<{ id: string; shipment_id: string; qty: number; status: string }>`
    select id, shipment_id, qty, status from ext_allocations where plant_id = ${plantId} and shipment_id in (select jsonb_array_elements_text(${JSON.stringify(rows.map((r) => r.id))}::jsonb)) and status <> 'cancelled'
  `;
  return rows.map((r) => {
    const mine = allocs.filter((a) => a.shipment_id === r.id);
    return {
      id: r.id,
      partnerId: r.partner_id,
      partnerName: r.partner_name ?? "",
      address: r.ship_address ?? "",
      city: r.ship_city ?? "",
      day: r.day,
      deviceId: r.device_id,
      deviceName: r.device_name ?? "",
      status: r.status,
      pallets: mine.length,
      qty: mine.reduce((n, a) => n + Number(a.qty), 0),
      poId: r.po_id ?? "",
      allocationIds: mine.map((a) => a.id),
      allScanned: mine.length > 0 && mine.every((a) => a.status !== "routed"),
    };
  });
}

export type PlanShipmentInput = { partnerId: string; day: string; deviceId: string; allocationIds: string[] };

export async function planShipmentCore(member: Member, data: PlanShipmentInput): Promise<{ shipmentId: string; added: number }> {
  requireRole(member, "production");
  if (!data.allocationIds.length) throw new MesError("לא נבחרו משטחים למשלוח");
  if (!(await shipSchemaReady(await getSql()))) throw new MesError("שיבוץ לספק על המשאית עוד לא זמין");
  const planned = await withTransaction(async (sql) => {
    const device = (await sql<{ id: string }>`select id from driver_devices where id = ${data.deviceId} and plant_id = ${member.plantId} and revoked_at is null`)[0];
    if (!device) throw new MesError("המשאית לא נמצאה");
    const partner = (await sql<{ id: string }>`select id from partners where id = ${data.partnerId} and plant_id = ${member.plantId}`)[0];
    if (!partner) throw new MesError("הספק לא נמצא");
    const allocs = await sql<{ id: string; route_id: string; status: string; shipment_id: string | null; po_id: string | null }>`
      select id, route_id, status, shipment_id, po_id from ext_allocations
      where plant_id = ${member.plantId} and partner_id = ${data.partnerId} and id in (select jsonb_array_elements_text(${JSON.stringify(data.allocationIds)}::jsonb)) for update
    `;
    if (allocs.length !== new Set(data.allocationIds).size) throw new MesError("יעד לא שייך לספק הזה");
    for (const a of allocs) {
      if (!["routed", "shipped_to_supplier"].includes(a.status)) throw new MesError("אפשר לשבץ רק משטח שנותב לספק ועוד לא הגיע אליו");
      if (a.shipment_id) throw new MesError("אחד המשטחים כבר משובץ למשלוח");
    }
    let shipment = (await sql<{ id: string }>`select id from ext_shipments where plant_id = ${member.plantId} and partner_id = ${data.partnerId} and day = ${data.day}::date and device_id = ${data.deviceId} and status in ('planned', 'loaded')`)[0];
    if (!shipment) {
      const id = crypto.randomUUID();
      await sql`insert into ext_shipments (id, plant_id, partner_id, day, device_id, po_id, created_by_name) values (${id}, ${member.plantId}, ${data.partnerId}, ${data.day}::date, ${data.deviceId}, ${allocs.find((a) => a.po_id)?.po_id ?? null}, ${member.displayName})`;
      shipment = { id };
    }
    await sql`update ext_allocations set shipment_id = ${shipment.id}, updated_at = now() where id in (select jsonb_array_elements_text(${JSON.stringify(allocs.map((a) => a.id))}::jsonb))`;
    for (const a of allocs) await ev(sql, member, a.route_id, a.id, "plan", { shipment: shipment.id, day: data.day, device: data.deviceId });
    await markStale(sql, member.plantId, data.day, data.deviceId);
    return { shipmentId: shipment.id, added: allocs.length };
  });
  return planned;
}

export async function setShipmentStatusCore(member: Pick<Member, "plantId" | "userId" | "displayName">, data: { id: string; status: ExtShipmentStatus }): Promise<ExtShipmentStatus> {
  return withTransaction(async (sql) => {
    const s = (await sql<{ id: string; status: ExtShipmentStatus; day: string; device_id: string }>`select id, status, day::text as day, device_id from ext_shipments where id = ${data.id} and plant_id = ${member.plantId} for update`)[0];
    if (!s) throw new MesError("המשלוח לא נמצא");
    if (s.status === data.status) return s.status;
    if (s.status === "delivered" || s.status === "cancelled") throw new MesError("המשלוח כבר נסגר");
    const allocs = await sql<{ id: string; route_id: string; status: string }>`select id, route_id, status from ext_allocations where shipment_id = ${s.id} and status <> 'cancelled' for update`;
    if (data.status === "cancelled") {
      await sql`update ext_allocations set shipment_id = null, updated_at = now() where shipment_id = ${s.id}`;
    } else {
      // טעינה ומסירה לספק — רק על משלוח שיש בו משטחים, ורק אחרי שכל אחד מהם נסרק במחסן (הסריקה היא ההעברה לספק).
      // משלוח בלי משטחים (כולם בוטלו / הוצאו) לא "נמסר": זו הייתה השלמה מזויפת. planned → delivered בלי "הועמס" מותר: "הועמס" הוא סימון של המשרד בלבד
      if (!allocs.length) throw new MesError("אין משטחים במשלוח: אי אפשר לסמן אותו כהועמס או נמסר");
      if (allocs.some((a) => a.status === "routed")) throw new MesError("סרוק יציאה לספק קודם: יש משטחים שעוד לא נסרקו במחסן");
      if (allocs.some((a) => a.status !== "shipped_to_supplier" && a.status !== "at_supplier")) throw new MesError("יש משטח במשלוח שכבר לא אצל הספק או בדרך אליו — בדקו את המשלוח");
      if (data.status === "delivered") {
        for (const a of allocs.filter((x) => x.status === "shipped_to_supplier")) {
          await sql`update ext_allocations set status = 'at_supplier', updated_at = now() where id = ${a.id}`;
          await ev(sql, member, a.route_id, a.id, "arrive", { by: "truck", shipment: s.id });
        }
      }
    }
    await sql`update ext_shipments set status = ${data.status}, updated_at = now() where id = ${s.id}`;
    // מסירה: העצירה נסגרת בסידור המאושר (בלי חישוב מחדש); ביטול / העמסה: הסידור מסומן לחישוב מחדש
    if (data.status === "cancelled") await markStale(sql, member.plantId, s.day, s.device_id);
    for (const a of allocs) await ev(sql, member, a.route_id, a.id, `shipment_${data.status}`, { shipment: s.id });
    return data.status;
  });
}

export async function setPartnerShipCore(member: Member, data: { partnerId: string; address: string; city: string; /** מקום שנבחר בחיפוש מקום (הבעלים 3.12): המיקום נשמר, בלי איתור נוסף */ lat?: number | null; lng?: number | null }): Promise<{ located: boolean }> {
  requireManager(member);
  if (!hasRole(member, "production", "admin")) throw new MesError("הפעולה הזו לא בתפקיד שלך");
  const sql = await getSql();
  if (!(await shipSchemaReady(sql))) throw new MesError("כתובת ספק לעצירה עוד לא זמינה");
  const cur = (await sql<{ ship_address: string; ship_city: string; lat: number | null; lng: number | null }>`select ship_address, ship_city, lat, lng from partners where id = ${data.partnerId} and plant_id = ${member.plantId}`)[0];
  if (!cur) throw new MesError("הספק לא נמצא");
  const address = data.address.trim();
  const city = data.city.trim();
  const same = cur.ship_address === address && cur.ship_city === city;
  // כתובת שלא השתנתה — המיקום נשאר. כתובת חדשה — המיקום הישן יוצא ומאתרים מחדש
  await sql`update partners set ship_address = ${address}, ship_city = ${city}, lat = ${same ? cur.lat : null}, lng = ${same ? cur.lng : null} where id = ${data.partnerId} and plant_id = ${member.plantId}`;
  if (same && cur.lat !== null) return { located: true };
  const at = cleanCoord(data.lat ?? null, data.lng ?? null);
  if (at && address) {
    await sql`update partners set lat = ${at.lat}, lng = ${at.lng} where id = ${data.partnerId} and plant_id = ${member.plantId}`;
    return { located: true };
  }
  const found = address ? await geocodePartner(sql, member.plantId, data.partnerId, [address, city].filter(Boolean).join(", ")) : null;
  return { located: Boolean(found) };
}

export const listExtShipments = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ day: day(obj(input).day) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ shipments: ExtShipmentView[]; trucks: { id: string; name: string }[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      if (!hasRole(member, "production", "admin")) throw new MesError("הפעולה הזו לא בתפקיד שלך");
      const sql = await getSql();
      const trucks = await sql<{ id: string; name: string }>`select id, name from driver_devices where plant_id = ${member.plantId} and revoked_at is null order by name`;
      // לפני 0303: רשימה ריקה, לא שגיאה (extShipmentsFor מדלגת)
      return { shipments: await extShipmentsFor(sql, member.plantId, data.day), trucks };
    });
  });

export const planExtShipment = createServerFn({ method: "POST" })
  .validator((input: unknown): PlanShipmentInput => {
    const o = obj(input);
    return { partnerId: str(o.partnerId, 80), day: day(o.day), deviceId: str(o.deviceId, 80), allocationIds: (Array.isArray(o.allocationIds) ? o.allocationIds : []).map((x) => str(x, 80)).filter(Boolean).slice(0, 100) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ shipmentId: string; added: number }>> => {
    return settle(async () => planShipmentCore(await requireMember(context.userId), data));
  });

export const setExtShipmentStatus = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const status = str(o.status, 20);
    if (!["loaded", "delivered", "cancelled"].includes(status)) throw new MesError("מצב לא מוכר");
    return { id: str(o.id, 80), status: status as ExtShipmentStatus };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ExtShipmentStatus>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "production");
      return setShipmentStatusCore(member, data);
    });
  });

export const setPartnerShip = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ partnerId: str(obj(input).partnerId, 80), address: str(obj(input).address, 200), city: str(obj(input).city, 80), ...(cleanCoord(obj(input).lat, obj(input).lng) ?? {}) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ located: boolean }>> => {
    return settle(async () => setPartnerShipCore(await requireMember(context.userId), data));
  });
