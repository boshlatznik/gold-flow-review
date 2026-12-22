/**
 * מלאי מוצר מוגמר להזמנה — המקום היחיד שמחשב "כמה יש במחסן".
 *
 * אחריות:
 * • מוכן (ready): מה שהגיע למחסן בפקעות של ההזמנה שעומדות בשלב המשלוח, או שהסתיימו בלי שלבים פתוחים.
 *   פקע מ־GOLD FLOW: הכמות שבה (פחת ומשטחים כבר ירדו ממנה).
 *   פקע מהמערכת הישנה: כמה באמת יוצר (jobOutput), ולא הכמות שנפתחה (בעלים 2.11, 190814: נפתחה ל־111,000, יוצרו 86,630, והמסך אמר "במחסן 78,130" אחרי שהכל יצא).
 *   פקע שהסתיימה במערכת הישנה (legacy_shipped) כבר נשלחה שם, ולא נספרת.
 *   פקע מהישנה נספרת גם כשנשארה בה כמות 0 (משטחים לקחו הכל, 163491 15.11): בלי זה מה שיצא ממנה בתעודות ירד מהמלאי, ומה שיוצר בה לא נספר.
 *   פקע מאוחדת (sheet_ups > 0) לא נספרת — הבנים שלה הם שמגיעים למחסן.
 * • נלקח (taken): יומן המלאי delivery_stock_moves — ניפוק בתעודה (+) פחות החזרה מביטול (−).
 * • זמין (available): מוכן פחות נלקח, לא פחות מאפס. זה מה שנכתב "במחסן".
 * • מותר להנפיק (limit): זמין, ועוד מה שפקע ישנה מחזיקה בתחנה לפני המשלוח. בישנה מעבירים למשלוח במנות, ולפעמים אחרי שהסחורה כבר יצאה (190392: דווחו 54 מתוך 5,300;
 *   190814: 53,760 יצאו ימים לפני שדווחו). הדיווח מאחר, ולכן הוא לא חוסם תעודה על סחורה שקיימת. פקע שסיימה את התחנות: limit = available.
 *
 * לא עושה: לא כותב תנועות מלאי, לא יוצר תעודות ולא נועל שורות. מי שכותב (createDelivery) נועל לפני שקורא מכאן.
 * לא יודע על תעודה שיצאה רק בחשבשבת: היא נכנסת לכאן דרך התאמת הכמויות (api/hash-reconcile.ts).
 */
import { getSql, type Sql } from "@/lib/db";
import type { JobForOutput } from "@/lib/mes/job-output.server";
// .server modules load inside the handlers, never at the top (TanStack Start import protection, CTO review on #84)
const jobOutputServer = () => import("@/lib/mes/job-output.server");
import { extStockFacts } from "./ext-stock";

/** atSupplier: תוצר בעבודה אצל ספק חיצוני ("אצל ספק") — לא נספר ב־ready / available */
export type OrderStock = { ready: number; upTo: number; taken: number; available: number; limit: number; atSupplier: number };

/** כמה הגיע למחסן מכל פקע (ready), וכמה מותר להנפיק ממנה (upTo). פקע מהישנה לפי מה שיוצר, אחרת הכמות שבה */
export async function readyQtyOf(sql: Sql, jobs: JobForOutput[]): Promise<Map<string, { ready: number; upTo: number }>> {
  const outputs = await (await jobOutputServer()).jobOutputs(sql, jobs.filter((j) => (j.legacy_no ?? "").trim()));
  return new Map(
    jobs.map((j) => {
      const o = outputs.get(j.id)?.output;
      return [j.id, o ? { ready: o.produced, upTo: o.produced + o.inProcess } : { ready: Number(j.qty), upTo: Number(j.qty) }];
    }),
  );
}

/**
 * תור הממתינות למשלוח, ברמת פקע/משטח (w = work_orders): המקור היחיד לשאלה "מה נספר כמלאי מוכן". משמש את stockByOrder, את listShipCandidates ואת הצעות הסופרמרקט הלילה.
 * פקע מהישנה נספרת גם בכמות 0: מה שיוצר בה נמדד בהעברות, והכמות ירדה כשמשטחים לקחו אותה (163491, 15.11: "במחסן 0" עם 7 משטחים במחסן).
 * ליד התנאי הזה אין עותק שני: מי שצריך את אותו תור מייבא אותו מכאן.
 */
export const SHIP_QUEUE_SQL = `((w.qty + w.boxed_here) > 0 or coalesce(trim(w.legacy_no), '') <> '') and w.sheet_ups = 0 and not w.legacy_shipped
       and (
         exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'ship' and s.status = 'active')
         or (w.status = 'done' and not exists (select 1 from route_steps s where s.work_order_id = w.id and s.status in ('active', 'pending')))
       )`;

/**
 * כמה מהכמות של משטחים על תעודה מונפקת או חתומה (delivery_pallets) לא נספרה ב־ready, לכל הזמנה.
 * לכל משטח כזה: הכמות שבתעודה פחות מה שנספר בתור עבורו (הוא עצמו, והתת־פקעות שנחתכו ממנו ואינן על תעודה משלהן). לא פחות מאפס.
 * לא נוגעים (כמו קודם): הזמנה עם פקע מהמערכת הישנה (שם ready לפי ההעברות, לא לפי המשטח), משטח שנסגר בהתאמה לחשבשבת (legacy_shipped),
 * משטח של ספק חיצוני (ext-stock), משטח שאוחד לתוך משטח אחר (הכמות שלו כבר נספרת שם) ומשטח מבוטל.
 */
async function onNoteBack(
  sql: Sql,
  plantId: string,
  orderIds: string[] | null,
  jobs: (JobForOutput & { order_id: string; wo_no: string })[],
  readyOf: Map<string, { ready: number; upTo: number }>,
  excluded: string[],
): Promise<Map<string, number>> {
  const tied = await sql<{ wo_id: string; wo_no: string; order_id: string; qty: number }>`
    select dp.wo_id, w.wo_no, w.order_id, sum(dp.qty)::int as qty
    from delivery_pallets dp
    join deliveries d on d.id = dp.delivery_id
    join work_orders w on w.id = dp.wo_id
    where dp.plant_id = ${plantId} and d.status in ('issued', 'shipped')
      and (${orderIds === null} or w.order_id in (select jsonb_array_elements_text(${JSON.stringify(orderIds ?? [])}::jsonb)))
      and w.status <> 'cancelled' and w.sheet_ups = 0 and not w.legacy_shipped
      and w.id not in (select jsonb_array_elements_text(${JSON.stringify(excluded)}::jsonb))
      and not exists (select 1 from work_orders x where x.order_id = w.order_id and coalesce(trim(x.legacy_no), '') <> '')
      and not exists (select 1 from movements m where m.work_order_id = w.id and m.kind = 'merge' and m.undone_at is null)
    group by dp.wo_id, w.wo_no, w.order_id
  `;
  const back = new Map<string, number>();
  if (!tied.length) return back;
  const tiedIds = new Set(tied.map((t) => t.wo_id));
  for (const t of tied) {
    const counted = jobs
      .filter((j) => j.order_id === t.order_id && (j.id === t.wo_id || (!tiedIds.has(j.id) && j.wo_no.startsWith(`${t.wo_no}/`))))
      .reduce((sum, j) => sum + (readyOf.get(j.id)?.ready ?? 0), 0);
    const missing = Math.max(0, Number(t.qty) - counted);
    if (missing > 0) back.set(t.order_id, (back.get(t.order_id) ?? 0) + missing);
  }
  return back;
}

/** כמה ממה שיצא בתעודות הוא של פקע מהישנה שכבר לא בתור (לכל הזמנה מעורבת). 0: אין פקע כזו, או שכל פקע ישנה נספרת בתור */
async function legacyShippedBack(sql: Sql, plantId: string, orderIds: string[], jobs: { id: string; order_id: string }[], takenOf: Map<string, number>, readyOf: Map<string, number>): Promise<Map<string, number>> {
  const back = new Map<string, number>();
  const ids = orderIds.filter((id) => (takenOf.get(id) ?? 0) > 0);
  if (!ids.length) return back;
  const inQueue = JSON.stringify(jobs.map((j) => j.id));
  const rows = await sql<{ order_id: string; ordered: number; on_notes: number }>`
    select w.order_id, (select o.qty_ordered from orders o where o.id = w.order_id)::int as ordered,
           coalesce((select sum(dp.qty) from delivery_pallets dp join deliveries d on d.id = dp.delivery_id join work_orders n on n.id = dp.wo_id
                     where n.order_id = w.order_id and d.status in ('issued', 'shipped') and coalesce(trim(n.legacy_no), '') = '' and not n.legacy_shipped
                       -- only notes whose stock move is already in taken: the note being issued right now is 'issued' before its move is written (192380, 6.12: 546 instead of 1,512)
                       and exists (select 1 from delivery_stock_moves sm where sm.delivery_id = d.id)), 0)::int as on_notes
    from work_orders w
    where w.plant_id = ${plantId} and w.order_id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
      and coalesce(trim(w.legacy_no), '') <> '' and w.status <> 'cancelled' and w.sheet_ups = 0
    group by w.order_id
    having bool_and(w.id not in (select jsonb_array_elements_text(${inQueue}::jsonb)))
       and exists (select 1 from work_orders x where x.order_id = w.order_id and coalesce(trim(x.legacy_no), '') = '' and x.id in (select jsonb_array_elements_text(${inQueue}::jsonb)))
  `;
  for (const r of rows) {
    // לא יותר ממה שנשאר מהכמות שהוזמנה: משטחים חדשים שבאו במקום מה שכבר יצא בתעודות (191598) לא מקבלים אותו שוב
    const extra = Math.min(Math.max(0, (takenOf.get(r.order_id) ?? 0) - Number(r.on_notes)), Math.max(0, Number(r.ordered) - (readyOf.get(r.order_id) ?? 0)));
    if (extra > 0) back.set(r.order_id, extra);
  }
  return back;
}

/**
 * מלאי לכל הזמנה. orderIds = null: כל ההזמנות במפעל שיש להן משהו מוכן.
 * tx: כשקוראים מתוך withTransaction (למשל אחרי נעילת ההזמנות ביצירת תעודה).
 */
export async function stockByOrder(plantId: string, orderIds: string[] | null, tx?: Sql): Promise<Map<string, OrderStock>> {
  const sql = tx ?? (await getSql());
  if (orderIds && orderIds.length === 0) return new Map();
  const all = orderIds === null;
  const ids = JSON.stringify(orderIds ?? []);
  // ספק חיצוני: משטח שעדיין אצל הספק (או "ישר ללקוח") הוא "אצל ספק", לא מלאי מוגמר
  const ext = await extStockFacts(sql, plantId, orderIds);
  const jobs = await sql.query<JobForOutput & { order_id: string; wo_no: string }>(
    `select w.id, w.order_id, w.wo_no, w.legacy_no, w.status, (w.qty + w.boxed_here) as qty, w.qty_in_sheets, w.sheet_cut, o.per_sheet,
            (select count(*)::int from wo_parts p where p.parent_wo_id = w.id) as parts
     from work_orders w join orders o on o.id = w.order_id
     where w.plant_id = $1
       and ($2 or w.order_id in (select jsonb_array_elements_text($3::jsonb)))
       and w.id not in (select jsonb_array_elements_text($4::jsonb))
       and ${SHIP_QUEUE_SQL}`,
    [plantId, all, ids, JSON.stringify(ext.excluded)],
  );
  const readyOf = await readyQtyOf(sql, jobs);
  const ready = new Map<string, number>();
  const upTo = new Map<string, number>();
  for (const j of jobs) {
    const q = readyOf.get(j.id);
    ready.set(j.order_id, (ready.get(j.order_id) ?? 0) + (q?.ready ?? 0));
    upTo.set(j.order_id, (upTo.get(j.order_id) ?? 0) + (q?.upTo ?? 0));
  }
  // משטח על תעודה (פתוחה או חתומה) נספר פעם אחת (הבעלים 3.12, 1003392: M00305 עם 1003392/1/1 של 1,120, והכמות של המשטח ירדה ל־0):
  // התנועה של התעודה כבר מורידה את הכמות שלו מ־taken. מה שהמשטח עצמו כבר לא מחזיק (ירד ל־0 או יצא מהתור) חוזר ל־ready,
  // אחרת הוא יורד פעמיים, והסריקה של המשטח הבא סורבה "הכמות של ההזמנה כבר יצאה" (אפשר היה רק 3,020 במקום 4,140).
  for (const [orderId, back] of await onNoteBack(sql, plantId, orderIds, jobs, readyOf, ext.excluded)) {
    ready.set(orderId, (ready.get(orderId) ?? 0) + back);
    upTo.set(orderId, (upTo.get(orderId) ?? 0) + back);
  }
  const keys = [...new Set([...(orderIds ?? []), ...ready.keys()])];
  const taken = await sql<{ order_id: string; qty: number }>`
    select m.order_id, sum(m.qty)::int as qty
    from delivery_stock_moves m
    where m.plant_id = ${plantId}
      and m.order_id in (select jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb))
    group by m.order_id
  `;
  const takenOf = new Map(taken.map((t) => [t.order_id, Number(t.qty)]));
  // תיקון מלאי להזמנה (stock_fixes, בעלים 22.11, 192561): כמות שנספרה פעמיים חוזרת למה שבמחסן. מבוטל — לא נספר
  const fixes = await sql<{ order_id: string; qty: number }>`
    select order_id, sum(qty)::int as qty from stock_fixes
    where plant_id = ${plantId} and undone_at is null
      and order_id in (select jsonb_array_elements_text(${JSON.stringify(keys)}::jsonb))
    group by order_id
  `;
  const fixOf = new Map(fixes.map((f) => [f.order_id, Number(f.qty)]));
  // הזמנה מעורבת (192380, הבעלים 6.12): פקע מהישנה שיצאה מהתור ("ממתין למשלוח" כבר לא שלה) והתעודה שלה (H192380, 966) עוד בניפוקים,
  // בזמן שהמשטחים החדשים בממתין. הניפוק ירד מהם, והסריקה של משטח 3 סורבה "הכמות של ההזמנה כבר יצאה". מה שיצא בתעודות ולא ממשטח חדש
  // (ניפוק פחות משטחים חדשים שעל תעודות) שייך לפקע הישנה: הוא חוזר ל־ready, רק כשאין פקע ישנה שנספרת בתור (שם ready לפי ההעברות כבר כולל אותו)
  for (const [orderId, back] of await legacyShippedBack(sql, plantId, keys, jobs, takenOf, ready)) {
    ready.set(orderId, (ready.get(orderId) ?? 0) + back);
    upTo.set(orderId, (upTo.get(orderId) ?? 0) + back);
  }
  return new Map(
    keys.map((id) => {
      const fix = fixOf.get(id) ?? 0;
      const r = (ready.get(id) ?? 0) + fix;
      const t = takenOf.get(id) ?? 0;
      const u = (upTo.get(id) ?? 0) + fix;
      return [id, { ready: r, upTo: u, taken: t, available: Math.max(0, r - t), limit: Math.max(0, u - t), atSupplier: ext.atSupplier.get(id) ?? 0 }];
    }),
  );
}
