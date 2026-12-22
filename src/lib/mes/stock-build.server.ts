/**
 * מחסן סופרמרקט, ייצור למלאי בלי הזמנת לקוח (הבעלים 24.11: "חלק מהסופרמרקט הוא ייצור למלאי ללא מספר הזמנה ולאחר מכן מקבלים הזמנה ומספקים על
 * מספר ההזמנה מהמלאי"). migration 0304.
 *
 * • createStockBuildCore: הזמנה פנימית (orders.kind='stock_build', supply_mode='stock') ללקוח+מק״ט שיש לו תכנית מלאי פעילה (stock_programs).
 *   שורה אמיתית ב־orders — לא פקע בלי הזמנה — כך שכל החיבורים, הרצפה, הגאנט והדוחות עובדים כרגיל. אין לה מספר הזמנה של לקוח.
 *   המוצר (תיאור, מאפיינים, מפרט) מההזמנה האחרונה של אותו לקוח ומק״ט, בלי האסמכתה שלה.
 * • calloffForOrderCore: הזמנת לקוח אמיתית (מספר הזמנה) מושכת מהמלאי של הלקוח+מק״ט, FIFO לפי משטח. חלקית מותרת. מה שחסר במלאי נשאר בהזמנה
 *   עצמה כהזמנת ייצור רגילה (qty_for_wo = היתרה); הזמנה שכוסתה כולה יוצאת ממסך פתיחת הפקע. המשיכה זוכרת את ההזמנה ואת מספרה (0304).
 * • applyCalloffNumbers: בהנפקת תעודה (issueDeliveryCore — כל הדרכים עוברות שם) — שורה של הזמנת מלאי מקבלת את מספר ההזמנה של המשיכה, ואף פעם לא
 *   את של הזמנת המלאי. כך גם קובץ חשבשבת (שנבנה מהשורות). מלאי בלי הזמנה בלי משיכה עם מספר — לא מונפק. שתי הזמנות לקוח בשורה אחת — לא מונפק.
 * • stockBalance: יתרה ללקוח+מק״ט: יוצר למלאי, נמשך, נשאר.
 * שרת בלבד: מיובא מתוך handler (import דינמי).
 */
import { withTransaction, type Sql } from "@/lib/db";
import { MesError } from "@/lib/mes/api/core";
import { createCalloffTx, freeQty } from "@/lib/mes/stock-calloff.server";

type Who = { plantId: string; userId: string; displayName: string };

export type StockBuildInput = { customer: string; itemCode: string; qty: number; dueDate: string; note?: string };

export async function createStockBuildCore(member: Who, input: StockBuildInput): Promise<{ id: string; jobNo: string; orderCode: string }> {
  if (!input.customer || !input.itemCode) throw new MesError("חסר לקוח או מק״ט");
  if (!(Number.isInteger(input.qty) && input.qty > 0)) throw new MesError("הכמות צריכה להיות מספר שלם גדול מאפס");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.dueDate)) throw new MesError("תאריך יעד לא תקין");
  return withTransaction(async (sql) => {
    const program = (await sql<{ id: string; active: boolean }>`
      select id, active from stock_programs where plant_id = ${member.plantId} and customer = ${input.customer} and item_code = ${input.itemCode}
    `)[0];
    if (!program?.active) throw new MesError(`אין תכנית מלאי פעילה ל${input.customer} (${input.itemCode}). קודם פותחים תכנית במסך המחסן`);
    const tpl = (await sql<{ description: string; details: string; lot: string | null; per_sheet: number; job_type: string; units_per_hour: number; spec: string; center_traits: string | null; station_notes: string | null }>`
      select description, details, lot, per_sheet, job_type, units_per_hour, spec, center_traits, station_notes from orders
      where plant_id = ${member.plantId} and customer = ${input.customer} and item_code = ${input.itemCode}
      order by created_at desc limit 1
    `)[0];
    if (!tpl) throw new MesError(`אין הזמנה קודמת של ${input.customer} עם המק״ט ${input.itemCode}: לא ידוע מה לייצר`);
    // בלי אסמכתה / מספר הזמנה של הלקוח הקודם: להזמנת מלאי אין מספר הזמנה
    const spec = (() => {
      try {
        const o = JSON.parse(tpl.spec || "{}") as Record<string, unknown>;
        delete o.poRef;
        return JSON.stringify(o);
      } catch {
        return "{}";
      }
    })();
    const { takeJobNos, takeOrderNo } = await import("@/lib/mes/api/numbering");
    const jobNo = String((await takeJobNos(sql, member.plantId, 1))[0]);
    const issued = await takeOrderNo(sql, member.plantId);
    const id = crypto.randomUUID();
    await sql`
      insert into orders (
        id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details, lot,
        qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type, units_per_hour, created_by, spec, center_traits, station_notes,
        kind, supply_mode, supply_mode_source, supply_mode_by_name, supply_mode_at
      ) values (
        ${id}, ${member.plantId}, ${jobNo}, '', ${issued.seq}, ${issued.code}, ${input.customer}, ${input.itemCode}, ${tpl.description}, ${tpl.details}, ${tpl.lot},
        ${input.qty}, ${tpl.per_sheet}, ${input.qty}, ${input.qty}, ${input.dueDate}, ${tpl.job_type}, ${tpl.units_per_hour}, ${member.userId}, ${spec}, ${tpl.center_traits}, ${tpl.station_notes},
        'stock_build', 'stock', 'program', ${member.displayName}, now()
      )
    `;
    const { logUserAction } = await import("@/lib/mes/delivery-actions.server");
    await logUserAction(sql, member, "createStockBuild", { orderId: id, jobNo, customer: input.customer, itemCode: input.itemCode, qty: input.qty, note: input.note ?? "" }, [id]);
    return { id, jobNo, orderCode: issued.code };
  });
}

/**
 * הזמנת לקוח (מספר הזמנה) נלקחת מהמלאי: מה שיש (FIFO לפי משטח, עד הכמות שהוזמנה) הופך למשיכה עם מספר ההזמנה; מה שחסר נשאר בהזמנה לייצור רגיל.
 * רק הזמנה שעוד מחכה לפתיחה (אין לה פקע): הזמנה שכבר בייצור — מחליטים עליה ידנית.
 */
export async function calloffForOrderCore(member: Who, orderId: string, qty?: number): Promise<{ calloffId: string; fromStock: number; toProduce: number; collected: number; toCut: number }> {
  return withTransaction(async (sql) => {
    const o = (await sql<{ id: string; kind: string; supply_mode: string; customer: string; item_code: string; order_no: string; job_no: string; qty_ordered: number; from_stock_qty: number; cancelled_at: string | null }>`
      select id, kind, supply_mode, customer, item_code, order_no, job_no, qty_ordered, from_stock_qty, cancelled_at from orders where id = ${orderId} and plant_id = ${member.plantId} for update
    `)[0];
    if (!o || o.cancelled_at) throw new MesError("ההזמנה לא נמצאה");
    if (o.kind !== "order" || o.supply_mode !== "mto") throw new MesError("רק הזמנת לקוח רגילה נמשכת מהמלאי");
    if (!o.order_no.trim()) throw new MesError("להזמנה אין מספר הזמנה של הלקוח: אין מה לרשום בתעודה");
    const started = (await sql<{ x: number }>`select 1 as x from work_orders where order_id = ${o.id} and status <> 'cancelled' limit 1`)[0];
    if (started) throw new MesError(`להזמנה ${o.job_no} כבר נפתחה פקע. משיכה מהמלאי רק להזמנה שעוד מחכה לפתיחה`);
    const want = Math.max(0, Math.min(Number(qty ?? o.qty_ordered), Number(o.qty_ordered) - Number(o.from_stock_qty)));
    if (!want) throw new MesError("אין כמות למשוך");
    // נעילת הזמנות המלאי של הלקוח+מק״ט (כמו createCalloffTx) לפני הספירה
    await sql`select id from orders where plant_id = ${member.plantId} and supply_mode = 'stock' and customer = ${o.customer} and item_code = ${o.item_code} order by id for update`;
    const { free } = await freeQty(sql, member.plantId, o.customer, o.item_code);
    const take = Math.min(want, free);
    if (!take) throw new MesError(`אין מלאי פנוי ל${o.customer} (${o.item_code}) — ההזמנה נשארת לייצור רגיל`);
    const made = await createCalloffTx(
      member,
      { customer: o.customer, itemCode: o.item_code, qty: take, needBy: "", customerRef: o.order_no, source: "order", forOrderId: o.id, forOrderNo: o.order_no },
      sql,
    );
    const covered = Number(o.from_stock_qty) + take;
    const toProduce = Math.max(0, Number(o.qty_ordered) - covered);
    // מה שלא כוסה מהמלאי: הזמנת ייצור רגילה לאותה כמות. כוסתה כולה: יוצאת ממסך פתיחת הפקע (listOpenOrders)
    await sql`update orders set from_stock_qty = ${covered}, qty_for_wo = ${toProduce}, gross_qty = greatest(${toProduce}, gross_qty - ${take}) where id = ${o.id}`;
    const { logUserAction } = await import("@/lib/mes/delivery-actions.server");
    await logUserAction(sql, member, "calloffForOrder", { orderId: o.id, jobNo: o.job_no, orderNo: o.order_no, fromStock: take, toProduce, calloffId: made.id }, [o.id, made.id]);
    return { calloffId: made.id, fromStock: take, toProduce, collected: made.collected, toCut: made.toCut };
  });
}

/**
 * בהנפקה: כל שורה של הזמנת מלאי (supply_mode='stock') מקבלת את מספר ההזמנה של המשיכה שהמשטחים שלה בתעודה (ואם אין משטחים בתעודה — המשיכות הפתוחות
 * של ההזמנה). מספר = stock_calloffs.order_no (הזמנת הלקוח), ולהזמנת מלאי בלי הזמנה גם האסמכתה של המשיכה. פקע: של הזמנת הלקוח כשיש.
 * הזמנה רגילה שעברה למלאי (יש לה מספר משלה) ומשיכה בלי מספר — נשארת עם המספר שלה, כמו היום. זורק (והתעודה נשארת טיוטה) כשאין מספר או כשיש שניים.
 */
export async function applyCalloffNumbers(sql: Sql, plantId: string, deliveryId: string): Promise<void> {
  const lines = await sql<{ id: string; order_id: string; kind: string; supply_mode: string; job_no: string }>`
    select l.id, l.order_id, o.kind, o.supply_mode, o.job_no from delivery_lines l join orders o on o.id = l.order_id and o.plant_id = ${plantId} where l.delivery_id = ${deliveryId}
  `;
  for (const l of lines.filter((x) => x.supply_mode === "stock")) {
    const viaPallets = await sql<{ order_no: string; customer_ref: string; demand_job: string | null }>`
      select distinct c.order_no, c.customer_ref, d.job_no as demand_job
      from stock_calloff_lines cl join stock_calloffs c on c.id = cl.calloff_id and c.plant_id = ${plantId} left join orders d on d.id = c.order_id and d.plant_id = ${plantId}
      where cl.order_id = ${l.order_id} and cl.plant_id = ${plantId} and c.status in ('open', 'noted')
        and exists (select 1 from delivery_pallets dp where dp.delivery_id = ${deliveryId} and dp.plant_id = ${plantId} and dp.wo_id in (select jsonb_array_elements_text(cl.wo_ids)))
    `;
    const rows = viaPallets.length
      ? viaPallets
      : await sql<{ order_no: string; customer_ref: string; demand_job: string | null }>`
          select distinct c.order_no, c.customer_ref, d.job_no as demand_job
          from stock_calloff_lines cl join stock_calloffs c on c.id = cl.calloff_id and c.plant_id = ${plantId} left join orders d on d.id = c.order_id and d.plant_id = ${plantId}
          where cl.order_id = ${l.order_id} and cl.plant_id = ${plantId} and c.status in ('open', 'noted')
        `;
    const numberOf = (r: { order_no: string; customer_ref: string }) => r.order_no.trim() || (l.kind === "stock_build" ? r.customer_ref.trim() : "");
    const numbers = [...new Set(rows.map(numberOf).filter(Boolean))];
    if (numbers.length > 1) throw new MesError(`בתעודה אחת משטחים של שתי הזמנות לקוח (${numbers.join(", ")}). מפיקים תעודה לכל הזמנה`);
    if (!numbers.length) {
      if (l.kind === "stock_build") throw new MesError(`פקע ${l.job_no} היא ייצור למלאי בלי הזמנה: אין מספר הזמנה של הלקוח במשיכה. מושכים מהזמנת הלקוח ואז מפיקים`);
      continue;
    }
    const demandJob = rows.find((r) => numberOf(r) === numbers[0] && r.demand_job)?.demand_job ?? "";
    await sql`update delivery_lines set order_no = ${numbers[0]!}, job_no = ${demandJob || l.job_no} where id = ${l.id} and delivery_id = ${deliveryId}`;
  }
}

export type StockBalanceRow = { customer: string; itemCode: string; description: string; built: number; calledOff: number; remaining: number; committed: number; free: number; buildOrders: number };

/**
 * יתרה ללקוח+מק״ט (תכניות מלאי, והזמנות מלאי בלי תכנית): יוצר למלאי = מה שהגיע למחסן בהזמנות המלאי (גם מה שכבר יצא),
 * נמשך = מה שיצא בתעודות שלא בוטלו מהמשטחים של הזמנות המלאי, נשאר = מה שעוד במחסן (onHand), מתוכו מובטח למשיכות פתוחות ופנוי.
 */
export async function stockBalance(sql: Sql, plantId: string): Promise<StockBalanceRow[]> {
  const keys = await sql<{ customer: string; item_code: string; n: number }>`
    select b.customer, b.item_code, count(*) filter (where b.kind = 'stock_build')::int as n from orders b
    where b.plant_id = ${plantId} and b.supply_mode = 'stock' and b.cancelled_at is null group by b.customer, b.item_code
    union
    select p.customer, p.item_code, 0 from stock_programs p where p.plant_id = ${plantId} and p.active
      and not exists (select 1 from orders o where o.plant_id = p.plant_id and o.supply_mode = 'stock' and o.customer = p.customer and o.item_code = p.item_code and o.cancelled_at is null)
  `;
  // תיאור הפריט: מההזמנה האחרונה של הלקוח והמק״ט (אותו מקור כמו שורת מחסן הסופרמרקט)
  const descs = keys.length
    ? await sql<{ customer: string; item_code: string; description: string }>`
        select distinct on (customer, item_code) customer, item_code, description from orders
        where plant_id = ${plantId} and (customer || '|' || item_code) in (select jsonb_array_elements_text(${JSON.stringify(keys.map((k) => `${k.customer}|${k.item_code}`))}::jsonb))
        order by customer, item_code, (description <> '') desc, created_at desc
      `
    : [];
  const out: StockBalanceRow[] = [];
  for (const k of keys) {
    const called = Number(
      (
        await sql<{ q: number }>`
          select coalesce(sum(dp.qty), 0)::int as q from delivery_pallets dp join deliveries d on d.id = dp.delivery_id join work_orders w on w.id = dp.wo_id join orders o on o.id = w.order_id
          where d.plant_id = ${plantId} and d.status <> 'cancelled' and o.supply_mode = 'stock' and o.customer = ${k.customer} and o.item_code = ${k.item_code}
        `
      )[0]?.q ?? 0,
    );
    const { onHand, committed, free } = await freeQty(sql, plantId, k.customer, k.item_code);
    out.push({ customer: k.customer, itemCode: k.item_code, description: descs.find((d) => d.customer === k.customer && d.item_code === k.item_code)?.description ?? "", built: onHand + called, calledOff: called, remaining: onHand, committed, free, buildOrders: Number(k.n) });
  }
  return out.sort((a, b) => a.customer.localeCompare(b.customer, "he") || a.itemCode.localeCompare(b.itemCode));
}

