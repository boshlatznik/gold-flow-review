/**
 * התראה על הזמנה שנפתחה בלי מחיר (CTO 24.11.2026, תוכנית B; הבעלים 12:42: "every line with no price goes to Hashavshevet at price 0").
 * משימה אחת להזמנה (tasks.rule_id = order-price:<מספר ההזמנה>), לתפקיד אדמיניסטרציה — רק שם משנים מחיר ("שינוי הזמנה"). היא נפתחת כששורת ייצור
 * נשמרת בלי מחיר, מתעדכנת כשהשורות משתנות, ונסגרת מעצמה כשאין עוד שורה כזו (מחיר הוקלד, 0 הוקלד, או השורה בוטלה). תעודה שיצאה לחשבשבת עם שורה
 * כזו במחיר 0 (markSentAtZero, מ־hash-sync / ההורדה הידנית) משאירה את המשימה פתוחה עד שמתקנים בחשבשבת וסוגרים ביד.
 * הזמנה מהמערכת הישנה (בלי order_code) לא נכנסת: המחיר שלה בא מההזמנה בחשבשבת. הכללים הטהורים: rules/price-missing.ts.
 * התראה לא עוצרת שמירה: syncPriceTaskSafe לא זורקת.
 */
import type { Sql } from "@/lib/db";
import { parseSpec } from "@/lib/mes/catalog";
import { israelYmd } from "@/lib/mes/rules/dates";
import {
  PRICE_TASK_KIND,
  PRICE_TASK_SENT_KIND,
  priceMissing,
  priceTaskRule,
  priceTaskText,
  priceTaskTitle,
  sentLine,
  sentLines,
} from "@/lib/mes/rules/price-missing";

type OrderRow = {
  job_no: string;
  item_code: string;
  description: string;
  qty_ordered: number;
  spec: string;
  aux: boolean;
  cancelled: boolean;
  customer: string;
  due_date: string;
  opened_by: string | null;
  agent: string | null;
};

type OpenTask = { id: string; kind: string; description: string; title: string; due: string };

const openTaskOf = async (sql: Sql, plantId: string, orderCode: string) =>
  (
    await sql<OpenTask>`
      select id, kind, description, title, coalesce(to_char(due_date, 'YYYY-MM-DD'), '') as due from tasks
      where plant_id = ${plantId} and rule_id = ${priceTaskRule(orderCode)} and status <> 'done'
      order by created_at desc limit 1
    `
  )[0];

/** המשימה של ההזמנה לפי מה שבהזמנה עכשיו: נפתחת, מתעדכנת, או נסגרת */
export async function syncPriceTask(sql: Sql, plantId: string, orderCode: string): Promise<"opened" | "updated" | "closed" | "none"> {
  if (!orderCode) return "none";
  const rows = await sql<OrderRow>`
    select o.job_no, o.item_code, o.description, o.qty_ordered, o.spec, o.aux, (o.cancelled_at is not null) as cancelled, o.customer,
           o.due_date::text as due_date,
           (select m.display_name from members m where m.plant_id = o.plant_id and m.user_id = o.created_by limit 1) as opened_by,
           (select m.display_name from customers c join members m on m.plant_id = c.plant_id and m.user_id = c.agent_user_id
             where c.plant_id = o.plant_id and c.name = o.customer limit 1) as agent
    from orders o
    where o.plant_id = ${plantId} and o.order_code = ${orderCode}
    order by o.job_no
  `;
  const missing = rows.filter((r) =>
    priceMissing({ itemCode: r.item_code, unitPrice: parseSpec(r.spec).unitPrice, aux: Boolean(r.aux), cancelled: Boolean(r.cancelled) }),
  );
  const open = await openTaskOf(sql, plantId, orderCode);
  const first = rows.find((r) => !r.aux) ?? rows[0];
  const customer = first?.customer ?? "";
  if (missing.length) {
    const today = israelYmd();
    // לפני המשלוח: היעד הוא תאריך האספקה הקרוב של השורות החסרות, ולא לפני היום
    const due = missing.map((r) => String(r.due_date ?? "").slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort()[0] ?? today;
    const text = priceTaskText({
      missing: missing.map((r) => ({ jobNo: r.job_no, itemCode: r.item_code, description: r.description, qty: Number(r.qty_ordered) })),
      openedBy: first?.opened_by ?? "",
      agent: first?.agent ?? "",
      sent: sentLines(open?.description ?? ""),
    });
    const title = priceTaskTitle(orderCode, customer);
    const dueDate = due < today ? today : due;
    if (open) {
      // the bell sweeps every open price task on each screen (sweepPriceTasks): an unchanged task is not written again (code review 13.12)
      if (open.title === title && open.description === text && open.due === dueDate) return "none";
      await sql`update tasks set title = ${title}, description = ${text}, due_date = ${dueDate}::date, updated_at = now() where id = ${open.id}`;
      return "updated";
    }
    await sql`
      insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, rule_id, kind, customer)
      values (${crypto.randomUUID()}, ${plantId}, ${title}, ${text}, 'todo', 'normal', 'admin', ${today}::date, ${dueDate}::date,
              ${priceTaskRule(orderCode)}, ${PRICE_TASK_KIND}, ${customer})
    `;
    return "opened";
  }
  if (!open) return "none";
  if (open.kind === PRICE_TASK_SENT_KIND) {
    // המחיר הושלם, אבל התעודה כבר בחשבשבת ב־0: נשארת פתוחה, עם מה שנשאר לעשות
    const text = priceTaskText({ missing: [], openedBy: first?.opened_by ?? "", agent: first?.agent ?? "", sent: sentLines(open.description) });
    if (text !== open.description) await sql`update tasks set description = ${text}, updated_at = now() where id = ${open.id}`;
    return text !== open.description ? "updated" : "none";
  }
  await sql`update tasks set status = 'done', done_at = now(), updated_at = now() where id = ${open.id}`;
  return "closed";
}

/** כמו syncPriceTask, בלי לזרוק: התראה שנכשלה לא מפילה שמירה של הזמנה. הסיבה ביומן השרת, בלי נתוני ההזמנה */
export async function syncPriceTaskSafe(sql: Sql, plantId: string, orderCode: string): Promise<void> {
  try {
    await syncPriceTask(sql, plantId, orderCode);
  } catch (error) {
    console.error("[price-task] sync failed:", error instanceof Error ? error.message.slice(0, 200) : "unknown");
  }
}

/**
 * תעודה שיצאה לחשבשבת עם שורות במחיר 0 (jobNos — הפקעות של השורות האלה): במשימה הפתוחה של ההזמנה נרשם מה יצא ובאיזו תעודה, והיא
 * כבר לא נסגרת מעצמה. בלי משימה פתוחה (0 שהוקלד בכוונה, הזמנה מהמערכת הישנה) — כלום
 */
export async function markSentAtZero(sql: Sql, plantId: string, deliveryId: string, docNo: string, jobNos: string[]): Promise<number> {
  const jobs = [...new Set(jobNos.map((j) => j.trim()).filter(Boolean))];
  if (!jobs.length) return 0;
  const rows = await sql<{ order_code: string; job_no: string }>`
    select distinct o.order_code, l.job_no
    from delivery_lines l join orders o on o.id = l.order_id
    where l.delivery_id = ${deliveryId} and o.plant_id = ${plantId} and o.order_code is not null
      and l.job_no in (select jsonb_array_elements_text(${JSON.stringify(jobs)}::jsonb))
  `;
  let n = 0;
  for (const code of [...new Set(rows.map((r) => r.order_code))]) {
    const open = await openTaskOf(sql, plantId, code);
    if (!open) continue;
    const line = sentLine(docNo, rows.filter((r) => r.order_code === code).map((r) => r.job_no));
    const text = open.description.includes(line) ? open.description : [open.description, line].filter(Boolean).join("\n");
    await sql`update tasks set kind = ${PRICE_TASK_SENT_KIND}, description = ${text}, priority = 'high', updated_at = now() where id = ${open.id}`;
    n++;
  }
  return n;
}

/**
 * מהפעמון (taskBadge): כל משימת מחיר פתוחה נבדקת שוב מול ההזמנה, כך שמחיר שהגיע בדרך אחרת (העתקה מהצעה, איחוד) סוגר אותה בלי שכל
 * מסלול יקרא לכאן. מעט שורות: רק משימות פתוחות מהסוג הזה
 */
export async function sweepPriceTasks(sql: Sql, plantId: string): Promise<number> {
  const open = await sql<{ rule_id: string }>`
    select distinct rule_id from tasks
    where plant_id = ${plantId} and status <> 'done' and kind in (${PRICE_TASK_KIND}, ${PRICE_TASK_SENT_KIND}) and rule_id like 'order-price:%'
    limit 50
  `;
  let n = 0;
  for (const t of open) {
    const status = await syncPriceTask(sql, plantId, t.rule_id.slice("order-price:".length));
    if (status !== "none") n++;
  }
  return n;
}
