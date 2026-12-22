/**
 * משיכות מהסופרמרקט (שלב ב׳, בעלים 22.11.2026): יצירה (FIFO), ליקוט (תת־פקע שנחתכה נרשמת בשורת המשיכה), סטטוס לפי התעודה, וכמות שנאספה.
 * הטבלאות ב־0270: stock_calloffs, stock_calloff_lines (wo_ids = המשטחים שנאספו למשיכה; הם ה"בשטח היום־יומי" לפי DAY_TO_DAY_SQL).
 * שרת בלבד: מיובא תמיד מתוך handler (import דינמי), אחרת הבנייה ל־production נכשלת (import protection).
 */
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { MesError } from "@/lib/mes/api/core";
import { allocateFifo, withinCarton, type FreePallet } from "@/lib/mes/rules/stock-mode";

/** כמה כבר יצא למשיכה (שורה cl) בתעודות שלא בוטלו: המשטחים שבשורה (wo_ids) ובתעודה. תנאי SQL, לשימוש עם sql.query */
const SHIPPED_OF_LINE = `coalesce((select sum(dp.qty) from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where d.status <> 'cancelled' and dp.wo_id in (select jsonb_array_elements_text(cl.wo_ids))), 0)`;

export type CalloffInput = {
  customer: string;
  itemCode: string;
  qty: number;
  needBy: string;
  customerRef: string;
  source?: "office" | "mail" | "bot" | "note" | "order";
  orderId?: string;
  idempotencyKey?: string;
  /** הזמנת הלקוח שהמשיכה מספקת (0304): המספר שלה עולה בתעודה ובחשבשבת, לא של הזמנת המלאי */
  forOrderId?: string;
  forOrderNo?: string;
};

/** בדיקת קלט אחת למסך ולבוט (/api/bot): אותה פעולה, אותם כללים */
export function calloffInput(raw: Record<string, unknown>): CalloffInput {
  const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);
  const needBy = text(raw.needBy ?? raw.need_by, 10);
  if (needBy && !/^\d{4}-\d{2}-\d{2}$/.test(needBy)) throw new MesError("need_by must be YYYY-MM-DD");
  return { customer: text(raw.customer, 200), itemCode: text(raw.itemCode ?? raw.item, 120), qty: Math.trunc(Number(raw.qty) || 0), needBy, customerRef: text(raw.customerRef ?? raw.ref, 200), idempotencyKey: text(raw.idempotency_key ?? raw.idempotencyKey, 120) };
}

/** משטחים של הזמנות סופרמרקט שבממתין למשלוח ועוד לא נאספו לשום משיכה, הוותיק קודם */
export async function freePallets(sql: Sql, plantId: string, customer: string, itemCode: string, orderId = ""): Promise<FreePallet[]> {
  const rows = await sql<{ id: string; order_id: string; qty: number }>`
    select w.id, w.order_id, (w.qty + coalesce(w.boxed_here, 0))::int as qty
    from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and o.supply_mode = 'stock' and o.customer = ${customer} and o.item_code = ${itemCode} and (${orderId} = '' or o.id = ${orderId})
      and w.status = 'released' and w.sheet_ups = 0 and (w.qty + coalesce(w.boxed_here, 0)) > 0
      and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'ship' and s.status = 'active')
      and not exists (select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = w.id and d.status <> 'cancelled')
      and not exists (select 1 from ship_scan_pallets sp where sp.wo_id = w.id)
      and not exists (select 1 from stock_calloff_lines cl join stock_calloffs c on c.id = cl.calloff_id where c.plant_id = ${plantId} and cl.plant_id = ${plantId} and c.status in ('open', 'noted') and w.id = any(array(select jsonb_array_elements_text(cl.wo_ids))))
    order by w.created_at, w.wo_no
  `;
  return rows.map((r) => ({ woId: r.id, orderId: r.order_id, qty: Number(r.qty) }));
}

/**
 * מה שבסופרמרקט ללקוח+מק״ט ועוד לא הובטח: כל המשטחים שבממתין, פחות מה שמשיכות פתוחות (open) ותעודה שהונפקה ועוד לא נחתמה (noted) חייבות עדיין.
 * חייבות עדיין = כמות השורה פחות מה שכבר יצא בתעודות שלא בוטלו (shipped בטבלת הקישור, לפי המשטחים שבשורה)
 */
export async function freeQty(sql: Sql, plantId: string, customer: string, itemCode: string): Promise<{ onHand: number; committed: number; free: number }> {
  const onHand = Number(
    (
      await sql<{ q: number }>`
        select coalesce(sum(w.qty + coalesce(w.boxed_here, 0)), 0)::int as q
        from work_orders w join orders o on o.id = w.order_id
        where w.plant_id = ${plantId} and o.supply_mode = 'stock' and o.customer = ${customer} and o.item_code = ${itemCode}
          and w.status = 'released' and w.sheet_ups = 0 and (w.qty + coalesce(w.boxed_here, 0)) > 0
          and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'ship' and s.status = 'active')
          and not exists (select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = w.id and d.status <> 'cancelled')
          and not exists (select 1 from ship_scan_pallets sp where sp.wo_id = w.id)
      `
    )[0]?.q ?? 0,
  );
  const committed = Number(
    (
      await sql.query<{ q: number }>(
        `select coalesce(sum(greatest(0, cl.qty - ${SHIPPED_OF_LINE})), 0)::int as q
         from stock_calloff_lines cl join stock_calloffs c on c.id = cl.calloff_id
         where c.plant_id = $1 and c.status in ('open', 'noted') and c.customer = $2 and c.item_code = $3`,
        [plantId, customer, itemCode],
      )
    )[0]?.q ?? 0,
  );
  return { onHand, committed, free: Math.max(0, onHand - committed) };
}

/** סיכום משיכה קיימת (למקרה של בקשה חוזרת): הסטטוס שלה (גם "cancelled"), כמה נאסף בפועל וכמה עוד ייחתך */
async function calloffSummary(sql: Sql, id: string): Promise<{ id: string; status: string; collected: number; toCut: number }> {
  const r = (
    await sql.query<{ qty: number; status: string; collected: number }>(
      `select c.qty, c.status, coalesce((select sum(w.qty + coalesce(w.boxed_here, 0)) from stock_calloff_lines cl join work_orders w on w.id in (select jsonb_array_elements_text(cl.wo_ids)) where cl.calloff_id = c.id and w.status <> 'cancelled'), 0)::int as collected
       from stock_calloffs c where c.id = $1`,
      [id],
    )
  )[0];
  const collected = Math.min(Number(r?.collected ?? 0), Number(r?.qty ?? 0));
  return { id, status: r?.status ?? "", collected, toCut: Math.max(0, Number(r?.qty ?? 0) - collected) };
}

/**
 * בקשה חוזרת מהבוט: אותו idempotency_key (ייחודי למפעל), בכל סטטוס, גם אחרי שהמשיכה בוטלה (מחזירים את הקיימת עם הסטטוס שלה, לא יוצרים חדשה).
 * בלי מפתח: רק כשיש אסמכתה (customer_ref לא ריק), משיכה פתוחה מ־24 השעות האחרונות עם אותו לקוח, מק״ט, אסמכתה וכמות. בלי אסמכתה אין דרך לדעת שזו אותה בקשה: נוצרת חדשה.
 */
async function existingBotCalloff(sql: Sql, plantId: string, input: CalloffInput): Promise<string | null> {
  if (input.idempotencyKey) {
    const hit = (await sql<{ id: string }>`select id from stock_calloffs where plant_id = ${plantId} and idempotency_key = ${input.idempotencyKey}`)[0];
    if (hit) return hit.id;
  }
  if (input.source === "bot" && input.customerRef) {
    const hit = (
      await sql<{ id: string }>`
        select id from stock_calloffs
        where plant_id = ${plantId} and customer = ${input.customer} and item_code = ${input.itemCode} and customer_ref = ${input.customerRef} and qty = ${input.qty}
          and status = 'open' and created_at > now() - interval '24 hours' order by created_at desc limit 1
      `
    )[0];
    if (hit) return hit.id;
  }
  return null;
}

export async function createCalloffCore(member: { plantId: string; displayName: string }, input: CalloffInput): Promise<{ id: string; collected: number; toCut: number; status?: string; repeated?: boolean }> {
  if (!input.customer || !input.itemCode) throw new MesError("חסר לקוח או מק״ט");
  if (!(input.qty > 0)) throw new MesError("הכמות צריכה להיות גדולה מאפס");
  const sqlNow = await getSql();
  const again = await existingBotCalloff(sqlNow, member.plantId, input);
  if (again) return { ...(await calloffSummary(sqlNow, again)), repeated: true };
  // תעודה ישירה שננטשה (מעל שעתיים, בלי תעודה) על אותו לקוח ומק״ט מתבטלת עכשיו, כדי שלא תחזיק משטחים מהמשיכה החדשה
  await expireAutoCalloffs(sqlNow, member.plantId, { hours: STALE_AUTO_HOURS, customer: input.customer, itemCode: input.itemCode });
  try {
    return { ...(await createCalloffTx(member, input)), status: "open" };
  } catch (e) {
    // שתי בקשות עם אותו מפתח באותו רגע: השנייה נפגעת באינדקס הייחודי ומקבלת את הקיימת
    if ((e as { code?: string }).code === "23505" && input.idempotencyKey) {
      const hit = await existingBotCalloff(await getSql(), member.plantId, input);
      if (hit) return { ...(await calloffSummary(await getSql(), hit)), repeated: true };
    }
    throw e;
  }
}

export async function createCalloffTx(member: { plantId: string; displayName: string }, input: CalloffInput, within?: Sql): Promise<{ id: string; collected: number; toCut: number }> {
  const run = async (tx: Sql) => {
    // נעילת הזמנות הסופרמרקט של הלקוח+מק״ט: שתי משיכות באותו רגע לא מחלקות את אותו משטח פעמיים
    await tx`select id from orders where plant_id = ${member.plantId} and supply_mode = 'stock' and customer = ${input.customer} and item_code = ${input.itemCode} order by id for update`;
    const { free, onHand } = await freeQty(tx, member.plantId, input.customer, input.itemCode);
    if (input.qty > free) throw new MesError(onHand ? `בסופרמרקט של ${input.customer} (${input.itemCode}) אפשר למשוך עד ${free.toLocaleString("he-IL")} יח׳ (במחסן ${onHand.toLocaleString("he-IL")}, חלקן כבר הובטחו למשיכות פתוחות)` : `אין מלאי סופרמרקט ל${input.customer} (${input.itemCode})`);
    const alloc = allocateFifo(await freePallets(tx, member.plantId, input.customer, input.itemCode, input.orderId ?? ""), input.qty);
    // אין משיכה חסרה בשקט: אם ההקצאה לא מכסה את כל הכמות, לא נוצרת משיכה כלל
    if (alloc.short > 0) throw new MesError(`אין מספיק משטחים פנויים בסופרמרקט לכמות הזו (חסרים ${alloc.short.toLocaleString("he-IL")} יח׳)`);
    const id = crypto.randomUUID();
    await tx`
      insert into stock_calloffs (id, plant_id, customer, item_code, qty, need_by, customer_ref, source, created_by_name, idempotency_key)
      values (${id}, ${member.plantId}, ${input.customer}, ${input.itemCode}, ${input.qty}, ${input.needBy || null}::date, ${input.customerRef}, ${input.source ?? "office"}, ${member.displayName}, ${input.idempotencyKey || null})
    `;
    if (input.forOrderId) await tx`update stock_calloffs set order_id = ${input.forOrderId}, order_no = ${input.forOrderNo ?? ""} where id = ${id}`;
    for (const l of alloc.lines) {
      await tx`
        insert into stock_calloff_lines (id, calloff_id, plant_id, order_id, qty, wo_ids)
        values (${crypto.randomUUID()}, ${id}, ${member.plantId}, ${l.orderId}, ${l.qty}, ${JSON.stringify(l.woIds)}::jsonb)
      `;
    }
    return { id, collected: alloc.collected, toCut: input.qty - alloc.collected };
  };
  return within ? run(within) : withTransaction(run);
}

export async function cancelCalloffCore(member: { plantId: string; displayName: string }, id: string, reason: string): Promise<void> {
  const rows = await (await import("@/lib/db")).getSql().then(
    (sql) => sql<{ id: string }>`
      update stock_calloffs set status = 'cancelled', cancelled_at = now(), cancelled_by_name = ${member.displayName}, cancel_reason = ${reason}
      where id = ${id} and plant_id = ${member.plantId} and status = 'open' returning id
    `,
  );
  if (!rows[0]) throw new MesError("אפשר לבטל רק משיכה פתוחה. משיכה שהונפקה עליה תעודה: מבטלים את התעודה");
}

/**
 * תקרת התעודה להזמנת סופרמרקט: לכל שורת משיכה פתוחה, הקטן מבין (מה שנאסף ועוד בממתין) ו־(כמות השורה פחות מה שכבר יצא). לכן חיתוכים לא מגדילים אותה מעבר לכמות המשיכה.
 * ownDeliveryId: המשטחים של התעודה הזו נספרים כממתינים, והיא לא נספרת כיצאה.
 */
export async function collectedByOrder(sql: Sql, plantId: string, orderIds: string[] | null, ownDeliveryId = ""): Promise<Map<string, number>> {
  const rows = await sql.query<{ order_id: string; q: number }>(
    `select cl.order_id, sum(greatest(0, least(cl.qty - x.shipped + least(greatest(x.per_carton - 1, 0), x.over), x.waiting)))::int as q
     from stock_calloff_lines cl
     join stock_calloffs c on c.id = cl.calloff_id and c.status = 'open'
     cross join lateral (
       select coalesce((select sum(w.qty + coalesce(w.boxed_here, 0)) from work_orders w
                        where w.id in (select jsonb_array_elements_text(cl.wo_ids)) and w.status = 'released'
                          and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'ship' and s.status = 'active')
                          and not exists (select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = w.id and d.status <> 'cancelled' and d.id <> $3)), 0) as waiting,
              coalesce((select sum(dp.qty) from delivery_pallets dp join deliveries d on d.id = dp.delivery_id
                        where d.status <> 'cancelled' and d.id <> $3 and dp.wo_id in (select jsonb_array_elements_text(cl.wo_ids))), 0) as shipped,
              coalesce((select b.units_per_box from box_labels b join work_orders bw on bw.id = b.work_order_id where bw.order_id = cl.order_id and not b.extra order by b.created_at desc limit 1), 0) as per_carton,
              greatest(0, (select o.qty_ordered from orders o where o.id = cl.order_id)
                          - coalesce((select sum(m.qty) from delivery_stock_moves m where m.order_id = cl.order_id), 0)
                          - coalesce((select sum(l2.qty) from stock_calloff_lines l2 join stock_calloffs c2 on c2.id = l2.calloff_id where l2.order_id = cl.order_id and c2.status = 'open'), 0)) as over
     ) x
     where cl.plant_id = $1 and ($2::jsonb is null or cl.order_id in (select jsonb_array_elements_text($2::jsonb)))
     group by cl.order_id`,
    [plantId, orderIds === null ? null : JSON.stringify(orderIds), ownDeliveryId],
  );
  return new Map(rows.map((r) => [r.order_id, Number(r.q)]));
}

/**
 * יתרה לסריקת קרטונים בהזמנה: כמות שורות המשיכה הפתוחות, פחות כל מה שכבר נאסף להן (משטחים שלמים ותתי־פקעות, גם אלה שבתעודה), פחות קרטונים בטיוטות.
 * (אותה כמות לא נספרת פעמיים: משטח שנאסף כבר הוריד מהיתרה). open = אותה יתרה לפני הקרטונים שבטיוטות: 0 = אין משיכה פתוחה שמחכה לאיסוף, והמחסנאי מושך בעצמו
 */
export async function openCalloffRoom(sql: Sql, plantId: string, orderId: string): Promise<{ room: number; open: number; overshoot: number }> {
  const r = (
    await sql.query<{ open: number; boxes: number }>(
      `select coalesce(sum(greatest(0, cl.qty - coalesce((select sum(w.qty + coalesce(w.boxed_here, 0)) from work_orders w
                                                         where w.id in (select jsonb_array_elements_text(cl.wo_ids)) and w.status <> 'cancelled'), 0))), 0)::int as open,
              coalesce((select sum(sb.qty) from ship_scan_boxes sb join work_orders bw on bw.id = sb.wo_id where bw.order_id = $2), 0)::int as boxes
       from stock_calloff_lines cl join stock_calloffs c on c.id = cl.calloff_id
       where cl.plant_id = $1 and cl.order_id = $2 and c.status = 'open'`,
      [plantId, orderId],
    )
  )[0];
  const open = Math.max(0, Number(r?.open ?? 0));
  return { room: Math.max(0, open - Number(r?.boxes ?? 0)), open, overshoot: await orderOvershoot(sql, plantId, orderId) };
}

/**
 * כמה יחידות מותר לעגל לקרטון מעבר לכמות המשיכה (§7.7), ברמת ההזמנה: מה שנשאר מהכמות שהוזמנה (qty_ordered פחות מה שכבר יצא) פחות מה שכבר הובטח בכל המשיכות הפתוחות שלה.
 * כך כמה משיכות על אותה הזמנה לא יכולות יחד לעבור את הכמות שהוזמנה.
 */
export async function orderOvershoot(sql: Sql, plantId: string, orderId: string): Promise<number> {
  const r = (
    await sql.query<{ q: number }>(
      `select (o.qty_ordered
               - coalesce((select sum(m.qty) from delivery_stock_moves m where m.plant_id = o.plant_id and m.order_id = o.id), 0)
               - coalesce((select sum(cl.qty) from stock_calloff_lines cl join stock_calloffs c on c.id = cl.calloff_id where cl.order_id = o.id and c.status = 'open'), 0))::int as q
       from orders o where o.id = $2 and o.plant_id = $1`,
      [plantId, orderId],
    )
  )[0];
  return Math.max(0, Number(r?.q ?? 0));
}

/**
 * חיתוך קרטונים ממשטח סופרמרקט: התת־פקע החדשה (cutQty יח׳) נרשמת בשורת המשיכה הפתוחה הוותיקה של ההזמנה שיש בה יתרה לכמות הזו (עם עיגול לקרטון).
 * אין שורה כזו (LOGIX-PARTIAL, הבעלים 30.11: "גם מתוך מלאי סופרמרקט, גם למחסנאים"): המחסנאי שסרק את הקרטונים מושך בעצמו, כמו סריקת משטח (pullForScan),
 * באותה טרנזקציה של ההנפקה. לפני כן זו הייתה שגיאה ("יוצרים משיכה במסך מחסן סופרמרקט").
 */
export async function addCutToCalloff(tx: Sql, member: { plantId: string; userId: string; displayName: string }, orderId: string, cut: { woId: string; woNo: string; qty: number }): Promise<void> {
  const plantId = member.plantId;
  const cutQty = cut.qty;
  const lines = await tx<{ id: string; room: number; per_carton: number }>`
    select cl.id,
           (cl.qty - coalesce((select sum(w.qty + coalesce(w.boxed_here, 0)) from work_orders w where w.plant_id = ${plantId} and w.id in (select jsonb_array_elements_text(cl.wo_ids)) and w.status <> 'cancelled'), 0))::int as room,
           coalesce((select b.units_per_box from box_labels b join work_orders bw on bw.id = b.work_order_id where bw.plant_id = ${plantId} and bw.order_id = cl.order_id and not b.extra order by b.created_at desc limit 1), 0)::int as per_carton
    from stock_calloff_lines cl join stock_calloffs c on c.id = cl.calloff_id
    where cl.plant_id = ${plantId} and cl.order_id = ${orderId} and c.status = 'open'
    order by c.created_at, cl.id
    for update of cl
  `;
  // עד קרטון אחד מעבר ליתרה (עיגול לקרטון, §7.7), ולא יותר ממה שנשאר מהכמות שהוזמנה בהזמנה (orderOvershoot)
  const overshoot = await orderOvershoot(tx, plantId, orderId);
  const line = lines.find((l) => Number(l.room) >= cutQty || (Number(l.room) > 0 && cutQty - Number(l.room) < Math.max(1, Number(l.per_carton)) && cutQty - Number(l.room) <= overshoot));
  if (line) {
    await tx`update stock_calloff_lines set wo_ids = wo_ids || to_jsonb(${cut.woId}::text) where id = ${line.id}`;
    return;
  }
  await pullForScan(tx, member, { woId: cut.woId, woNo: cut.woNo, orderId, qty: cutQty });
}

/**
 * תעודה הונפקה: לכל משיכה שהמשטחים שלה בתעודה נרשם קישור (stock_calloff_notes) עם הכמות, ו־shipped_qty = סכום הקישורים של תעודות שלא בוטלו.
 * המשיכה נשארת פתוחה עד שיצא מה שביקשו (בטווח קרטון אחד, withinCarton); רק אז היא "noted" ומחכה לחתימה. תעודה חלקית לא תוקעת אותה.
 */
export async function recordCalloffNote(sql: Sql, plantId: string, deliveryId: string): Promise<void> {
  const hit = await sql.query<{ id: string; qty: number; here: number; per_carton: number }>(
    `select c.id, c.qty,
            (select coalesce(sum(dp.qty), 0) from delivery_pallets dp where dp.delivery_id = $2 and dp.wo_id in (select jsonb_array_elements_text(cl.wo_ids)))::int as here,
            coalesce((select b.units_per_box from box_labels b join work_orders bw on bw.id = b.work_order_id where bw.order_id = cl.order_id and not b.extra order by b.created_at desc limit 1), 0)::int as per_carton
     from stock_calloffs c join stock_calloff_lines cl on cl.calloff_id = c.id
     where c.plant_id = $1 and c.status = 'open'
       and exists (select 1 from delivery_pallets dp where dp.delivery_id = $2 and dp.wo_id in (select jsonb_array_elements_text(cl.wo_ids)))`,
    [plantId, deliveryId],
  );
  const perCall = new Map<string, { qty: number; here: number; perCarton: number }>();
  for (const h of hit) {
    const cur = perCall.get(h.id) ?? { qty: Number(h.qty), here: 0, perCarton: 0 };
    cur.here += Number(h.here);
    cur.perCarton = Math.max(cur.perCarton, Number(h.per_carton));
    perCall.set(h.id, cur);
  }
  for (const [id, c] of perCall) {
    await sql`
      insert into stock_calloff_notes (calloff_id, delivery_id, plant_id, qty) values (${id}, ${deliveryId}, ${plantId}, ${c.here})
      on conflict (calloff_id, delivery_id) do update set qty = excluded.qty
    `;
    const shipped = Number((await sql<{ q: number }>`select coalesce(sum(n.qty), 0)::int as q from stock_calloff_notes n join deliveries d on d.id = n.delivery_id where n.calloff_id = ${id} and d.status <> 'cancelled'`)[0]?.q ?? 0);
    const done = shipped >= c.qty || withinCarton(shipped, c.qty, c.perCarton);
    await sql`update stock_calloffs set shipped_qty = ${shipped}, status = ${done ? "noted" : "open"}, delivery_id = ${deliveryId} where id = ${id}`;
  }
}

/** תעודה בוטלה: הקישורים שלה נמחקים, ההתקדמות של כל משיכה נספרת מחדש, והמשיכה חוזרת לפתוחה (שהמשטחים והחלק שנחתך חוזרים לממתין ובשורה) */
export async function reopenCalloffs(sql: Sql, plantId: string, deliveryIds: string[]): Promise<void> {
  if (!deliveryIds.length) return;
  const affected = await sql<{ calloff_id: string }>`delete from stock_calloff_notes where plant_id = ${plantId} and delivery_id = any(${deliveryIds}::text[]) returning calloff_id`;
  for (const id of new Set(affected.map((a) => a.calloff_id))) {
    await sql`
      update stock_calloffs c set
        shipped_qty = coalesce((select sum(n.qty) from stock_calloff_notes n join deliveries d on d.id = n.delivery_id where n.calloff_id = c.id and d.status <> 'cancelled'), 0),
        delivery_id = (select n.delivery_id from stock_calloff_notes n where n.calloff_id = c.id order by n.created_at desc limit 1),
        status = case when c.status in ('noted', 'shipped') then 'open' else c.status end
      where c.id = ${id}
    `;
  }
}

/** משיכה שכל התעודות שלה נחתמו (נשלחו): "shipped". נקרא ממסלולי הסגירה של תעודה (חתימה, נהג, סגירה במשרד), לא מקריאת המסך */
export async function syncShippedCalloffs(sql: Sql, plantId: string): Promise<void> {
  await sql`
    update stock_calloffs c set status = 'shipped'
    where c.plant_id = ${plantId} and c.status = 'noted'
      and exists (select 1 from stock_calloff_notes n where n.calloff_id = c.id)
      and not exists (select 1 from stock_calloff_notes n join deliveries d on d.id = n.delivery_id where n.calloff_id = c.id and d.status <> 'shipped')
  `;
}

/** תעודה ישירה שננטשה: אחרי כמה שעות בלי תעודה היא מתבטלת בפעולה הבאה על אותה הזמנה (משיכה חדשה או תעודה), ובכל מקרה בלילה אחרי 24 */
export const STALE_AUTO_HOURS = 2;

/**
 * תעודה ישירה שנפתחה ולא הונפקה (§7.6): המשיכה האוטומטית (source 'note') שאף תעודה לא נרשמה עליה אחרי `hours` שעות מתבטלת, והמשטחים חוזרים לסופרמרקט.
 * המסך מבטל מיד כשסוגרים את החלון בלי להמשיך; כאן רשת ביטחון לדפדפן שנסגר או לטלפון שנכבה. hours ברירת מחדל 24 (הלילה); orderId או customer+itemCode מצמצמים להזמנה.
 */
export async function expireAutoCalloffs(sql: Sql, plantId: string, opts: { hours?: number; orderId?: string; customer?: string; itemCode?: string } = {}): Promise<number> {
  const rows = await sql.query<{ id: string }>(
    `update stock_calloffs c set status = 'cancelled', cancelled_at = now(), cancelled_by_name = 'מערכת', cancel_reason = 'תעודה ישירה שלא הונפקה'
     where c.plant_id = $1 and c.source = 'note' and c.status = 'open' and c.created_at < now() - ($2::int * interval '1 hour')
       and ($3 = '' or exists (select 1 from stock_calloff_lines cl where cl.calloff_id = c.id and cl.order_id = $3))
       and ($4 = '' or (c.customer = $4 and c.item_code = $5))
       and not exists (select 1 from stock_calloff_notes n where n.calloff_id = c.id)
     returning c.id`,
    [plantId, opts.hours ?? 24, opts.orderId ?? "", opts.customer ?? "", opts.itemCode ?? ""],
  );
  return rows.length;
}

/* ───────────── משיכה מהסריקה (בעלים 29.11.2026: "לאפשר למחסנאים לספק") ───────────── */

export type ScanPull = { calloffId: string; created: boolean; older: string[] };

/**
 * מחסנאי סורק משטח של הזמנת סופרמרקט שלא בשום משיכה פתוחה: המערכת רושמת את המשיכה בעצמה, באותה טרנזקציה של הסריקה (הקורא מכניס את המשטח לטיוטה ב־tx).
 * המשטח נכנס לשורה של משיכה פתוחה של אותה הזמנה שיש בה יתרה לכמות שלו (הוותיקה קודם, כמו addCutToCalloff); אין — נפתחת משיכה source 'scan'
 * בכמות המשטח, created_by_name = מי שסרק. כל משיכה כזו נרשמת ב־delivery_actions ('scanPull'), כדי שהסרה מהטיוטה תחזיר רק מה שהסריקה הוסיפה.
 * older: משטחים שלמים ותיקים יותר של אותה הזמנה שעוד בסופרמרקט (FIFO — הערה בלבד, לא חוסם). כבר במשיכה פתוחה: כלום (null).
 */
export async function pullForScan(
  tx: Sql,
  member: { plantId: string; userId: string; displayName: string },
  p: { woId: string; woNo: string; orderId: string; qty: number; /** 'pick' = המשרד בחר את המשטח לתעודה (LOGIX-PARTIAL, 30.11); ברירת מחדל סריקה */ source?: "scan" | "pick" },
): Promise<ScanPull | null> {
  const order = (await tx<{ customer: string; item_code: string }>`select customer, item_code from orders where id = ${p.orderId} and plant_id = ${member.plantId} and supply_mode = 'stock'`)[0];
  if (!order) return null;
  // אותה נעילה כמו משיכה מהמשרד (createCalloffTx): לקוח+מק״ט, כך ששתי סריקות / סריקה ומשיכה לא מחלקות את אותו משטח פעמיים
  await tx`select id from orders where plant_id = ${member.plantId} and supply_mode = 'stock' and customer = ${order.customer} and item_code = ${order.item_code} order by id for update`;
  const inside = await tx<{ x: number }>`
    select 1 as x from stock_calloff_lines cl join stock_calloffs c on c.id = cl.calloff_id
    where cl.plant_id = ${member.plantId} and c.status in ('open', 'noted') and ${p.woId} = any(array(select jsonb_array_elements_text(cl.wo_ids))) limit 1
  `;
  if (inside[0]) return null;
  const free = await freePallets(tx, member.plantId, order.customer, order.item_code, p.orderId);
  const at = free.findIndex((f) => f.woId === p.woId);
  const olderIds = (at < 0 ? free : free.slice(0, at)).filter((f) => f.woId !== p.woId).map((f) => f.woId);
  const older = olderIds.length ? (await tx<{ wo_no: string }>`select wo_no from work_orders where plant_id = ${member.plantId} and id in (select jsonb_array_elements_text(${JSON.stringify(olderIds)}::jsonb)) order by created_at, wo_no limit 3`).map((r) => r.wo_no) : [];
  const lines = await tx<{ id: string; calloff_id: string; room: number }>`
    select cl.id, cl.calloff_id,
           (cl.qty - coalesce((select sum(w.qty + coalesce(w.boxed_here, 0)) from work_orders w where w.id in (select jsonb_array_elements_text(cl.wo_ids)) and w.status <> 'cancelled'), 0))::int as room
    from stock_calloff_lines cl join stock_calloffs c on c.id = cl.calloff_id
    where cl.plant_id = ${member.plantId} and cl.order_id = ${p.orderId} and c.status = 'open'
    order by c.created_at, cl.id
    for update of cl
  `;
  const line = lines.find((l) => Number(l.room) >= p.qty);
  let calloffId: string;
  let lineId: string;
  if (line) {
    await tx`update stock_calloff_lines set wo_ids = wo_ids || to_jsonb(${p.woId}::text) where id = ${line.id}`;
    calloffId = line.calloff_id;
    lineId = line.id;
  } else {
    calloffId = crypto.randomUUID();
    lineId = crypto.randomUUID();
    await tx`
      insert into stock_calloffs (id, plant_id, customer, item_code, qty, customer_ref, source, created_by_name)
      values (${calloffId}, ${member.plantId}, ${order.customer}, ${order.item_code}, ${p.qty}, ${`${p.source === "pick" ? "בחירת משטח" : "סריקת משטח"} ${p.woNo}`.slice(0, 200)}, ${p.source ?? "scan"}, ${member.displayName})
    `;
    await tx`insert into stock_calloff_lines (id, calloff_id, plant_id, order_id, qty, wo_ids) values (${lineId}, ${calloffId}, ${member.plantId}, ${p.orderId}, ${p.qty}, ${JSON.stringify([p.woId])}::jsonb)`;
  }
  await tx`
    insert into delivery_actions (id, plant_id, actor_kind, actor_id, actor_name, action, method, input, ids)
    values (${crypto.randomUUID()}, ${member.plantId}, 'user', ${member.userId}, ${member.displayName}, 'scanPull', 'POST',
            ${JSON.stringify({ woId: p.woId, woNo: p.woNo, calloffId, lineId, created: !line, qty: p.qty })}::jsonb, ${JSON.stringify([calloffId, p.woId])}::jsonb)
  `;
  return { calloffId, created: !line, older };
}

/**
 * משטחים שיצאו מטיוטת סריקה בלי תעודה (הסרה, ביטול טיוטה, הסרה מהמשרד, הנהג): מה שהסריקה הוסיפה למשיכה (scanPull אחרון בלי scanRelease אחריו) יוצא ממנה,
 * ומשיכה שהסריקה פתחה ונשארה ריקה (בלי תעודה) נמחקת. משיכה ושורות שהמשרד יצר לא משתנות. משטח שעדיין בטיוטה או בתעודה — לא נוגעים.
 */
export async function releaseScanPulls(sql: Sql, plantId: string, woIds: string[]): Promise<number> {
  let released = 0;
  for (const woId of [...new Set(woIds)]) {
    const last = (await sql<{ action: string; input: { calloffId?: string; lineId?: string; woNo?: string } }>`
      select action, input from delivery_actions where plant_id = ${plantId} and action in ('scanPull', 'scanRelease') and input->>'woId' = ${woId} order by at desc, action desc limit 1
    `)[0];
    if (!last || last.action !== "scanPull") continue;
    const held = await sql<{ x: number }>`
      select 1 as x from ship_scan_pallets where wo_id = ${woId}
      union all select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id where dp.wo_id = ${woId} and d.status <> 'cancelled'
      limit 1
    `;
    if (held[0]) continue;
    const lineId = last.input.lineId ?? "";
    await sql`update stock_calloff_lines set wo_ids = wo_ids - ${woId}::text where id = ${lineId} and plant_id = ${plantId}`;
    const calloffId = last.input.calloffId ?? "";
    // משיכה שהסריקה פתחה: נמחקת כשאין בה עוד משטח ואף תעודה לא נרשמה עליה
    await sql`
      delete from stock_calloffs c where c.id = ${calloffId} and c.plant_id = ${plantId} and c.source in ('scan', 'pick') and c.status = 'open'
        and not exists (select 1 from stock_calloff_notes n where n.calloff_id = c.id)
        and not exists (select 1 from stock_calloff_lines cl where cl.calloff_id = c.id and jsonb_array_length(cl.wo_ids) > 0)
    `;
    await sql`
      insert into delivery_actions (id, plant_id, actor_kind, actor_id, actor_name, action, method, input, ids)
      values (${crypto.randomUUID()}, ${plantId}, 'user', '', 'מערכת', 'scanRelease', 'POST', ${JSON.stringify({ woId, calloffId, lineId })}::jsonb, ${JSON.stringify([calloffId, woId])}::jsonb)
    `;
    released += 1;
  }
  return released;
}
