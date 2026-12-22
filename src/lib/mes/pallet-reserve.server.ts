/**
 * LOGIX שלב 1, מצב צל (audit/LOGIX-plan-for-GPT.md, צעדים ב/ג): טבלת השריון נכתבת במקביל לישן (truck_planned_jobs.wo_ids,
 * delivery_pallets). אף מסך עוד לא קורא ממנה.
 *
 * - מתג לכל מפעל ב־plant_modules (src/modules/registry.ts, SWITCHES): logix.shadow = כתיבה, logix.report = הדוחות. אין שורה = כבוי.
 *   כבוי = אפס שינוי: claimPallets חוזרת מיד אחרי קריאה אחת של המתג, ולא כותבת כלום.
 * - דולק: תביעה פעילה אחת לכל משטח (מפתח ייחודי חלקי). תביעה שנייה נדחית בהודעה בעברית, כל הפעולה מתבטלת (אותה טרנזקציה),
 *   ושורה נכנסת ל־duplicate_review (אחרי הביטול, בחיבור נפרד — withReserveReview). אין בחירה אוטומטית.
 * - הנפקת תעודה מעבירה את התביעה מחלק לתעודה באותה טרנזקציה של ההנפקה.
 * - תעודה שנסגרה כנמסרה (חתימה בכל דרך, "סמן נמסר", קישור, נייר — כולן עוברות ב־afterSigned) משחררת את תביעת התעודה באותה
 *   טרנזקציה: המשטח יצא, אין מה לשריין. ביטול הקבלה (undoSignature) מחזיר תביעה פעילה לתעודה.
 * - שיבוץ מותנה של פקע שעוד בייצור (אין לה משטחים בממתין) נשאר כוונה: לא נכתבת תביעה.
 */
import { getSql, type Sql } from "@/lib/db";
import { MesError } from "@/lib/mes/api/core";
import { israelYmd } from "@/lib/mes/rules/dates";
import { classifyClaims, type PalletFact, type PlannedPart } from "@/lib/mes/rules/pallet-claims";
import type { SwitchId } from "@/modules/registry";

export async function switchOn(sql: Sql, plantId: string, id: SwitchId): Promise<boolean> {
  const r = await sql<{ on: boolean }>`select exists (select 1 from plant_modules where plant_id = ${plantId} and module_id = ${id} and enabled) as on`;
  return Boolean(r[0]?.on);
}

export type ReviewEntry = { plantId: string; kind: "pallet" | "note_days"; subjectId: string; details: Record<string, unknown> };

/** תביעה שנייה על משטח: ההודעה למשתמש, והשורות לתור הכפילויות (נכתבות אחרי שהטרנזקציה בוטלה) */
export class ReserveConflict extends MesError {
  reviews: ReviewEntry[];
  constructor(message: string, reviews: ReviewEntry[]) {
    super(message);
    this.reviews = reviews;
  }
}

/** שורה פתוחה אחת לכל נושא: ניסיון נוסף מעדכן את הפרטים */
export async function recordReviews(sql: Sql, reviews: ReviewEntry[]): Promise<void> {
  for (const r of reviews) {
    await sql`
      insert into duplicate_review (id, plant_id, kind, subject_id, details)
      values (${crypto.randomUUID()}, ${r.plantId}, ${r.kind}, ${r.subjectId}, ${JSON.stringify(r.details)}::jsonb)
      on conflict (plant_id, kind, subject_id) where decided_at is null do update set details = excluded.details, created_at = now()
    `;
  }
}

/** עוטף פעולה (עם הטרנזקציה שלה): תביעה כפולה נרשמת בתור אחרי הביטול, וההודעה עוברת למשתמש */
export async function withReserveReview<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ReserveConflict) await recordReviews(await getSql(), e.reviews).catch((err) => console.error("duplicate_review", err));
    throw e;
  }
}

type FactRow = { id: string; wo_no: string; order_id: string; at_ship: boolean; note_id: string | null; in_scan: boolean };

/** המשטחים של הזמנות (וכל משטח שנבחר בחלק), עם "בממתין למשלוח" כמו waitingJobs */
export async function palletFacts(sql: Sql, plantId: string, orderIds: string[], woIds: string[] = []): Promise<(PalletFact & { woNo: string })[]> {
  if (!orderIds.length && !woIds.length) return [];
  const rows = await sql<FactRow>`
    select w.id, w.wo_no, w.order_id,
      (w.qty > 0 and coalesce(w.sheet_ups, 0) = 0
        and (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1) = 'ship') as at_ship,
      (select dp.delivery_id from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = w.id and d.status <> 'cancelled' limit 1) as note_id,
      exists (select 1 from ship_scan_pallets sp where sp.wo_id = w.id) as in_scan
    from work_orders w
    where w.plant_id = ${plantId} and (w.order_id = any(${orderIds}::text[]) or w.id = any(${woIds}::text[]))
  `;
  return rows.map((r) => ({ woId: r.id, woNo: r.wo_no, orderId: r.order_id, noteId: r.note_id, inScan: Boolean(r.in_scan), waiting: Boolean(r.at_ship) && !r.note_id && !r.in_scan }));
}

export async function plannedParts(sql: Sql, plantId: string, orderIds?: string[]): Promise<PlannedPart[]> {
  const rows = orderIds
    ? await sql<{ order_id: string; part: number; wo_ids: string[]; device_id: string | null; day: string; by_qty: boolean }>`
        select order_id, part, wo_ids, device_id, day::text as day, (plan_pallets is not null or plan_qty is not null) as by_qty
        from truck_planned_jobs where plant_id = ${plantId} and order_id = any(${orderIds}::text[]) order by order_id, part
      `
    : await sql<{ order_id: string; part: number; wo_ids: string[]; device_id: string | null; day: string; by_qty: boolean }>`
        select order_id, part, wo_ids, device_id, day::text as day, (plan_pallets is not null or plan_qty is not null) as by_qty
        from truck_planned_jobs where plant_id = ${plantId} order by order_id, part
      `;
  return rows.map((r) => ({ orderId: r.order_id, part: Number(r.part), woIds: Array.isArray(r.wo_ids) ? r.wo_ids : [], deviceId: r.device_id, day: r.day, byQty: Boolean(r.by_qty) }));
}

type Active = { id: string; pallet_id: string; order_id: string; part: number | null; day: string | null; device_id: string | null; delivery_id: string | null; kind: "part" | "note" };

const activeOf = (sql: Sql, plantId: string, woIds: string[]) => sql<Active>`
  select id, pallet_id, order_id, part, day::text as day, device_id, delivery_id, kind from pallet_reservations
  where plant_id = ${plantId} and pallet_id = any(${woIds}::text[]) and released_at is null for update
`;

const holder = (a: Active) => (a.kind === "note" ? `תעודה ${a.delivery_id ?? ""}` : `חלק ${a.part ?? 1} של ההזמנה`);

async function release(sql: Sql, plantId: string, ids: string[], by: string, reason: string) {
  if (!ids.length) return;
  await sql`update pallet_reservations set released_at = now(), released_by = ${by}, release_reason = ${reason} where plant_id = ${plantId} and id = any(${ids}::text[]) and released_at is null`;
}

async function insertClaim(sql: Sql, c: { plantId: string; woId: string; orderId: string; part: number | null; day: string | null; deviceId: string | null; deliveryId: string | null; kind: "part" | "note"; by: string }) {
  try {
    await sql`
      insert into pallet_reservations (id, plant_id, pallet_id, order_id, part, day, device_id, delivery_id, kind, created_by)
      values (${crypto.randomUUID()}, ${c.plantId}, ${c.woId}, ${c.orderId}, ${c.part}, ${c.day}::date, ${c.deviceId}, ${c.deliveryId}, ${c.kind}, ${c.by})
    `;
  } catch (e) {
    // מישהו אחר שריין את המשטח באותו רגע
    if (String((e as { code?: string })?.code) === "23505" || /pallet_reservations_one_active/.test(String(e))) {
      throw new ReserveConflict(`אי אפשר לשריין: המשטח כבר משוריין בפעולה אחרת שנעשתה עכשיו. רעננו את המסך. נרשם בתור הכפילויות לבדיקת מנהל`, [
        { plantId: c.plantId, kind: "pallet", subjectId: c.woId, details: { attempted: c, why: "race" } },
      ]);
    }
    throw e;
  }
}

function conflictError(plantId: string, items: { woId: string; woNo: string; held: string; attempted: Record<string, unknown>; claims?: unknown }[]): ReserveConflict {
  const names = items.map((i) => `${i.woNo || i.woId} (${i.held})`).join(", ");
  return new ReserveConflict(`אי אפשר לשריין: ${items.length > 1 ? "המשטחים" : "המשטח"} ${names} כבר ${items.length > 1 ? "משוריינים" : "משוריין"}. לא נבחר אף צד; נרשם בתור הכפילויות לבדיקת מנהל`, items.map((i) => ({
    plantId,
    kind: "pallet" as const,
    subjectId: i.woId,
    details: { woNo: i.woNo, held: i.held, attempted: i.attempted, ...(i.claims ? { claims: i.claims } : {}) },
  })));
}

/** התביעות של חלקי הזמנה אחת מתיישרות לפי truck_planned_jobs (אחרי שהפעולה הישנה כתבה) */
async function syncOrder(sql: Sql, plantId: string, orderId: string, by: string): Promise<void> {
  const today = israelYmd();
  const parts = await plannedParts(sql, plantId, [orderId]);
  const facts = await palletFacts(sql, plantId, [orderId], parts.flatMap((p) => p.woIds));
  const no = new Map(facts.map((f) => [f.woId, f.woNo]));
  const { rows, duplicates } = classifyClaims(parts, facts, today);
  const mine = duplicates.filter((d) => d.claims.some((c) => c.orderId === orderId));
  if (mine.length) {
    throw conflictError(plantId, mine.map((d) => ({ woId: d.woId, woNo: no.get(d.woId) ?? "", held: d.claims.map((c) => `חלק ${c.part}`).join(" וגם "), attempted: { orderId, by }, claims: d.claims })));
  }
  const want = rows.filter((r) => r.cls !== "intent" && r.cls !== "conflicting" && r.day >= today).flatMap((r) => r.pallets.map((w) => ({ woId: w, part: r.part, day: r.day, deviceId: r.deviceId })));
  const active = await sql<Active>`
    select id, pallet_id, order_id, part, day::text as day, device_id, delivery_id, kind from pallet_reservations
    where plant_id = ${plantId} and order_id = ${orderId} and kind = 'part' and released_at is null for update
  `;
  const same = (a: Active, w: (typeof want)[number]) => a.pallet_id === w.woId && Number(a.part) === w.part && a.day === w.day && (a.device_id ?? null) === (w.deviceId ?? null);
  await release(sql, plantId, active.filter((a) => !want.some((w) => same(a, w))).map((a) => a.id), by, "שינוי בלוח הסידור");
  const missing = want.filter((w) => !active.some((a) => same(a, w)));
  if (!missing.length) return;
  const others = (await activeOf(sql, plantId, missing.map((m) => m.woId))).filter((a) => !(a.kind === "part" && a.order_id === orderId));
  if (others.length) {
    throw conflictError(plantId, others.map((a) => ({ woId: a.pallet_id, woNo: no.get(a.pallet_id) ?? "", held: holder(a), attempted: { orderId, part: missing.find((m) => m.woId === a.pallet_id)?.part ?? null, by } })));
  }
  for (const m of missing) await insertClaim(sql, { plantId, woId: m.woId, orderId, part: m.part, day: m.day, deviceId: m.deviceId, deliveryId: null, kind: "part", by });
}

/**
 * אחרי פעולה ישנה שלא רצה בטרנזקציה (איחוד, מקום אספקה): היא כבר נשמרה, ולכן כפילות לא מבטלת אותה — נרשמת בתור בלבד.
 */
export async function claimPalletsAfter(sql: Sql, plantId: string, input: ClaimInput, by: string): Promise<void> {
  try {
    await claimPallets(sql, plantId, input, by);
  } catch (e) {
    if (!(e instanceof ReserveConflict)) throw e;
    await recordReviews(sql, e.reviews).catch((err) => console.error("duplicate_review", err));
  }
}

export type ClaimInput = { kind: "part"; orderId: string } | { kind: "note"; deliveryId: string } | { kind: "cancel"; deliveryIds: string[] } | { kind: "delivered"; deliveryIds: string[] };

/**
 * כתיבת הצל, בתוך הטרנזקציה של הפעולה הקיימת (שיבוץ, פיצול, לוח השבוע, הנפקה, ביטול). מתג כבוי — לא עושה כלום.
 * part: מיישר את תביעות החלקים של ההזמנה. note: המשטחים של התעודה עוברים מחלק לתעודה, ואז החלקים של ההזמנות שלה מתיישרים.
 * cancel: תביעות התעודות שבוטלו משתחררות. delivered: תביעות התעודות שנסגרו כנמסרו משתחררות (ביטול הקבלה = note מחדש).
 */
export async function claimPallets(sql: Sql, plantId: string, input: ClaimInput, by: string): Promise<{ skipped: boolean }> {
  if (!(await switchOn(sql, plantId, "logix.shadow"))) return { skipped: true };
  if (input.kind === "part") {
    await syncOrder(sql, plantId, input.orderId, by);
    await syncQtyHolds(sql, plantId, input.orderId, by);
    return { skipped: false };
  }
  if (input.kind === "cancel") {
    if (!input.deliveryIds.length) return { skipped: false };
    const ids = (await sql<{ id: string }>`select id from pallet_reservations where plant_id = ${plantId} and kind = 'note' and delivery_id = any(${input.deliveryIds}::text[]) and released_at is null`).map((r) => r.id);
    await release(sql, plantId, ids, by, "התעודה בוטלה");
    return { skipped: false };
  }
  if (input.kind === "delivered") {
    if (!input.deliveryIds.length) return { skipped: false };
    // רק תעודה שבאמת סגורה כנמסרה (status = 'shipped'): קריאה מוקדמת או כפולה לא משחררת תביעה של תעודה פתוחה
    await sql`
      update pallet_reservations r set released_at = now(), released_by = ${by}, release_reason = 'התעודה נמסרה'
      from deliveries d
      where d.id = r.delivery_id and d.plant_id = ${plantId} and d.status = 'shipped'
        and r.plant_id = ${plantId} and r.kind = 'note' and r.delivery_id = any(${input.deliveryIds}::text[]) and r.released_at is null
    `;
    return { skipped: false };
  }
  const pallets = await sql<{ wo_id: string; wo_no: string; order_id: string }>`select wo_id, wo_no, order_id from delivery_pallets where delivery_id = ${input.deliveryId} and plant_id = ${plantId}`;
  const truck = (await sql<{ day: string; device_id: string }>`select day::text as day, device_id from truck_assignments where delivery_id = ${input.deliveryId} order by day desc limit 1`)[0];
  if (pallets.length) {
    const active = await activeOf(sql, plantId, pallets.map((p) => p.wo_id));
    const clash = active.filter((a) => a.kind === "note" && a.delivery_id !== input.deliveryId);
    if (clash.length) {
      throw conflictError(plantId, clash.map((a) => ({ woId: a.pallet_id, woNo: pallets.find((p) => p.wo_id === a.pallet_id)?.wo_no ?? "", held: holder(a), attempted: { deliveryId: input.deliveryId, by } })));
    }
    await release(sql, plantId, active.filter((a) => a.kind === "part").map((a) => a.id), by, "הונפקה תעודה");
    for (const p of pallets) {
      if (active.some((a) => a.kind === "note" && a.pallet_id === p.wo_id)) continue;
      await insertClaim(sql, { plantId, woId: p.wo_id, orderId: p.order_id, part: null, day: truck?.day ?? null, deviceId: truck?.device_id ?? null, deliveryId: input.deliveryId, kind: "note", by });
    }
  }
  // החלק שהתעודה לקחה נמחק (takePlannedPart): גם הזמנות בלי משטחים בתעודה מתיישרות
  const lines = (await sql<{ order_id: string }>`select distinct order_id from delivery_lines where delivery_id = ${input.deliveryId}`).map((r) => r.order_id);
  for (const orderId of [...new Set([...pallets.map((p) => p.order_id), ...lines])]) {
    await syncOrder(sql, plantId, orderId, by);
    await syncQtyHolds(sql, plantId, orderId, by);
  }
  return { skipped: false };
}

/**
 * DISPATCH-V2 (the owner 1.12, דרך ה־CTO): שריון לפי כמות. חלק משובץ לפי כמות (plan_pallets / plan_qty) שומר N משטחים / יחידות של הפקע למשאית
 * ביום (qty_reservations), בלי מספר משטח. הסריקה בהעמסה צורכת: כל משטח של הפקע שעלה על המשאית נספר (planScanOfDay). משתחרר כשהשיבוץ
 * משתנה, כשהחלק יוצא מהסידור (הוצא, או נלקח לתעודה בהנפקה — סוף המסלול שלו), או כשהיום עבר. נקרא מאותם מקומות כמו תביעות החלקים
 * (claimPallets kind part / note), באותה טרנזקציה, ומאחורי אותו מתג logix.shadow.
 */
export async function syncQtyHolds(sql: Sql, plantId: string, orderId: string, by: string): Promise<void> {
  const { holdsDiff, wantedHolds } = await import("@/lib/mes/rules/plan-vs-scan");
  const today = israelYmd();
  const parts = await sql<{ part: number; day: string; device_id: string | null; plan_pallets: number | null; plan_qty: number | null }>`
    select part, day::text as day, device_id, plan_pallets, plan_qty from truck_planned_jobs where plant_id = ${plantId} and order_id = ${orderId}
  `;
  const active = await sql<{ id: string; part: number; day: string; device_id: string | null; pallets: number | null; qty: number | null }>`
    select id, part, day::text as day, device_id, pallets, qty from qty_reservations
    where plant_id = ${plantId} and order_id = ${orderId} and released_at is null for update
  `;
  const num = (v: number | null) => (v === null ? null : Number(v));
  const { release: gone, insert } = holdsDiff(
    active.map((a) => ({ id: a.id, part: Number(a.part), day: a.day, deviceId: a.device_id, pallets: num(a.pallets), qty: num(a.qty) })),
    wantedHolds(parts.map((p) => ({ part: Number(p.part), day: p.day, deviceId: p.device_id, planPallets: num(p.plan_pallets), planQty: num(p.plan_qty) })), today),
    today,
  );
  for (const g of gone) {
    await sql`update qty_reservations set released_at = now(), released_by = ${by}, release_reason = ${g.reason} where id = ${g.id} and released_at is null`;
  }
  for (const h of insert) {
    await sql`
      insert into qty_reservations (id, plant_id, order_id, part, day, device_id, pallets, qty, created_by)
      values (${crypto.randomUUID()}, ${plantId}, ${orderId}, ${h.part}, ${h.day}::date, ${h.deviceId}, ${h.pallets}, ${h.qty}, ${by})
    `;
  }
}

/** שריון שהיום שלו עבר — משתחרר (נקרא מהדוח). מחזיר כמה שוחררו */
export async function sweepQtyHolds(sql: Sql, plantId: string, by = "מערכת"): Promise<number> {
  const rows = await sql<{ id: string }>`
    update qty_reservations set released_at = now(), released_by = ${by}, release_reason = 'היום עבר'
    where plant_id = ${plantId} and released_at is null and day < ${israelYmd()}::date returning id
  `;
  return rows.length;
}

/** "שמור לסידור": השריונות הפעילים לפי כמות, עם מה שכבר נסרק על המשאית באותו יום ומה שנשאר שמור */
export type QtyHoldView = { orderId: string; jobNo: string; customer: string; part: number; day: string; deviceId: string | null; truck: string; unit: "pallets" | "qty"; reserved: number; scanned: number; left: number };
export async function qtyHoldsView(sql: Sql, plantId: string, orderIds?: string[]): Promise<QtyHoldView[]> {
  const rows = await sql<{ order_id: string; job_no: string; customer: string; part: number; day: string; device_id: string | null; truck: string | null; pallets: number | null; qty: number | null; scanned_pallets: number; scanned_qty: number }>`
    select r.order_id, o.job_no, o.customer, r.part, r.day::text as day, r.device_id, d.name as truck, r.pallets, r.qty,
           (select count(*) from pallet_loads l join work_orders w on w.id = l.wo_id where l.plant_id = r.plant_id and l.day = r.day and l.device_id = r.device_id and w.order_id = r.order_id)::int as scanned_pallets,
           (select coalesce(sum(w.qty), 0) from pallet_loads l join work_orders w on w.id = l.wo_id where l.plant_id = r.plant_id and l.day = r.day and l.device_id = r.device_id and w.order_id = r.order_id)::int as scanned_qty
    from qty_reservations r join orders o on o.id = r.order_id left join driver_devices d on d.id = r.device_id
    where r.plant_id = ${plantId} and r.released_at is null and (${orderIds ? JSON.stringify(orderIds) : null}::jsonb is null or r.order_id in (select jsonb_array_elements_text(${orderIds ? JSON.stringify(orderIds) : null}::jsonb)))
    order by r.day, o.job_no, r.part
  `;
  return rows.map((r) => {
    const unit = r.qty !== null ? ("qty" as const) : ("pallets" as const);
    const reserved = Number(unit === "qty" ? r.qty : r.pallets);
    const scanned = Number(unit === "qty" ? r.scanned_qty : r.scanned_pallets);
    return { orderId: r.order_id, jobNo: r.job_no, customer: r.customer, part: Number(r.part), day: r.day, deviceId: r.device_id, truck: r.truck ?? "", unit, reserved, scanned, left: Math.max(0, reserved - scanned) };
  });
}
