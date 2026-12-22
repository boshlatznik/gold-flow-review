/**
 * הזמנה מהמייל שהמספר שלה כבר קיים: טעינת מה שיש במערכת, וההכרעה (mail/order-update.ts) — "כבר נפתחה" או עדכון עם ההבדלים.
 *
 * מה נחשב "ההזמנה הקיימת":
 *   • אותו מספר (normOrderNo, בלי סימן שנדבק אליו: "1734- חוזר" = 1734) אצל אותו לקוח. לקוח לא זוהה במסמך — רק כשהמספר שייך ללקוח אחד.
 *     אותו מספר אצל לקוח אחר אינו אותה הזמנה (בעלים 12.11: "רק אצל אותו לקוח").
 *   • שורות חיות בלבד: שורה מבוטלת אינה שורה, וחומר עזר (SH02) אינו שורת ייצור. גם פקעות מהמערכת הישנה — הן שורות ב־orders.
 *   • מסמכים קודמים של אותה הזמנה שהגיעו במייל (mail_proposals): מסמך זהה למה שכבר התקבל הוא שליחה חוזרת, גם אם מאז שינו אצלנו.
 *
 * לא עושה: לא כותב כלום — לא להזמנה ולא לתור. מי שקורא (gmail.server.ts, ingest.ts, api/mail.ts) שומר את ההצעה.
 * null — אין הזמנה כזו, או שאין מה להשוות: ממשיכים במסלול הרגיל (הזמנה חדשה / חשד לכפילות).
 */
import { withoutHistory } from "@/lib/mes/rules/intake-item-memory";
import { getSql } from "@/lib/db";
import { itemCardFor } from "@/lib/mes/api/aux-items";
import { parseSpec } from "@/lib/mes/catalog";
import type { PulledOrder } from "@/lib/mes/po-read";
import { baseOrderNo, decideUpdate, docLines, updateMarkers, type CmpLine, type KnownJob, type OrderUpdate } from "./order-update";

const same = (v: string) => String(v ?? "").toLowerCase().replace(/["״'׳.,\s-]+/g, " ").trim();
/** אותו לקוח, גם כשהשם נכתב חלקית ("לקוח ד" = "לקוח ד בע״מ") — כמו בבדיקת הכפילות */
export function sameCustomer(a: string, b: string): boolean {
  const x = same(a);
  const y = same(b);
  return Boolean(x) && Boolean(y) && (x === y || x.includes(y) || y.includes(x));
}

type Row = {
  job_no: string;
  order_no: string;
  customer: string;
  item_code: string;
  description: string;
  qty_ordered: number;
  due_date: string;
  original_due_date: string | null;
  due_waiting: boolean;
  opened_on: string;
  spec: string;
  floor: number;
  draft: number;
  any_wo: number;
  wo_total: number;
};

export async function knownOrder(
  plantId: string,
  order: PulledOrder | null,
  mail: { subject?: string; file?: string; skipProposalId?: string } = {},
): Promise<OrderUpdate | null> {
  if (!order) return null;
  const no = baseOrderNo(order.orderNo);
  // מספר קצר מדי ("1") תופס הזמנות לא קשורות
  if (no.length < 3) return null;
  const sql = await getSql();
  const found = await sql<Row>`
    select o.job_no, o.order_no, o.customer, o.item_code, o.description, o.qty_ordered, o.due_date::text as due_date,
           o.original_due_date::text as original_due_date, o.due_waiting,
           (o.created_at at time zone 'Asia/Jerusalem')::date::text as opened_on, o.spec,
           (select count(*) from work_orders w where w.order_id = o.id and w.status in ('released', 'held'))::int as floor,
           (select count(*) from work_orders w where w.order_id = o.id and w.status = 'draft')::int as draft,
           (select count(*) from work_orders w where w.order_id = o.id and w.status <> 'cancelled')::int as any_wo,
           (select count(*) from work_orders w where w.order_id = o.id)::int as wo_total
    from orders o
    where o.plant_id = ${plantId} and o.cancelled_at is null and not o.aux
      and regexp_replace(lower(o.order_no), '[^a-z0-9א-ת]', '', 'g') like ${`${no}%`}
    order by o.created_at, o.job_no
    limit 300
  `;
  // שורה שיש לה פקעות וכולן בוטלו אינה הזמנה קיימת (22.11, Custr 0154333)
  let rows = found.filter((r) => baseOrderNo(r.order_no) === no && !(Number(r.wo_total) > 0 && Number(r.any_wo) === 0));
  if (!rows.length) return null;
  if (order.customer.trim()) {
    rows = rows.filter((r) => sameCustomer(r.customer, order.customer));
    if (!rows.length) return null;
  } else if (new Set(rows.map((r) => same(r.customer))).size > 1) {
    // המספר קיים אצל כמה לקוחות והמסמך לא אומר של מי: לא מנחשים
    return null;
  }
  const customer = rows[0]!.customer;
  rows = rows.filter((r) => r.customer === customer);

  const lines: CmpLine[] = rows.map((r) => {
    const spec = parseSpec(r.spec);
    return {
      jobNo: r.job_no,
      itemCode: r.item_code,
      description: r.description,
      qty: Number(r.qty_ordered),
      dues: [...new Set([String(r.due_date ?? "").slice(0, 10), String(r.original_due_date ?? "").slice(0, 10), String(spec.requestedDate ?? "").slice(0, 10)].filter(Boolean))],
      unitPrice: spec.unitPrice ?? "",
      barcode: spec.barcode ?? "",
      openedOn: String(r.opened_on ?? "").slice(0, 10),
      waiting: Boolean(r.due_waiting),
      mergedFrom: spec.mergedFrom ?? "",
    };
  });
  const jobs: KnownJob[] = rows.map((r) => ({
    jobNo: r.job_no,
    screen: Number(r.floor) ? "floor" : Number(r.draft) ? "release" : Number(r.any_wo) === 0 ? "open" : "done",
    itemCode: r.item_code,
    qty: Number(r.qty_ordered),
  }));

  // what the document says: a die / price the index filled from history is not a change the customer asked for (INTAKE-E step 3)
  const incoming = docLines(await withoutAux(plantId, withoutHistory(order).lines), order.dueDate ?? "");

  return decideUpdate(
    { orderNo: rows[0]!.order_no, customer, state: jobs.every((j) => j.screen === "done") ? "finished" : "open", jobs, lines, earlier: await earlierDocs(plantId, no, customer, mail.skipProposalId ?? "") },
    incoming,
    updateMarkers(mail.subject ?? "", order.orderNo, mail.file ?? ""),
  );
}

/**
 * מייל המשך בלי שורות (אישור קבלה, "RE: …", מייל שמפנה להזמנה — מה שהבוט סגר ככפילות): ההזמנה במספר הזה של אותו לקוח כבר נפתחה.
 * בלי השוואת שורות — ולכן רק כשהלקוח ידוע, המספר 4 תווים לפחות, ויש פקע שלא בוטלה. סימן עדכון / ביטול / חוזר בנושא — "update"
 * (לבדיקה, לא נסגר). null — אין הזמנה כזו, או שהמספר אצל לקוח אחר.
 */
export async function openedByNumber(plantId: string, orderNo: string, customer: string, mail: { subject?: string; file?: string } = {}): Promise<OrderUpdate | null> {
  const no = baseOrderNo(orderNo);
  if (no.length < 4 || !customer.trim()) return null;
  const sql = await getSql();
  const found = await sql<{ job_no: string; order_no: string; customer: string; item_code: string; qty_ordered: number; floor: number; draft: number; any_wo: number; wo_total: number }>`
    select o.job_no, o.order_no, o.customer, o.item_code, o.qty_ordered,
           (select count(*) from work_orders w where w.order_id = o.id and w.status in ('released', 'held'))::int as floor,
           (select count(*) from work_orders w where w.order_id = o.id and w.status = 'draft')::int as draft,
           (select count(*) from work_orders w where w.order_id = o.id and w.status <> 'cancelled')::int as any_wo,
           (select count(*) from work_orders w where w.order_id = o.id)::int as wo_total
    from orders o
    where o.plant_id = ${plantId} and o.cancelled_at is null and not o.aux
      and regexp_replace(lower(o.order_no), '[^a-z0-9א-ת]', '', 'g') like ${`${no}%`}
    order by o.created_at, o.job_no
    limit 300
  `;
  const rows = found.filter((r) => baseOrderNo(r.order_no) === no && sameCustomer(r.customer, customer) && !(Number(r.wo_total) > 0 && Number(r.any_wo) === 0));
  if (!rows.length) return null;
  const jobs: KnownJob[] = rows.map((r) => ({
    jobNo: r.job_no,
    screen: Number(r.floor) ? "floor" : Number(r.draft) ? "release" : Number(r.any_wo) === 0 ? "open" : "done",
    itemCode: r.item_code,
    qty: Number(r.qty_ordered),
  }));
  const markers = updateMarkers(mail.subject ?? "", orderNo, mail.file ?? "");
  const state = jobs.every((j) => j.screen === "done") ? "finished" : "open";
  const jobsText = ` · ${jobs.length === 1 ? "פקע" : "פקעות"} ${jobs.map((j) => j.jobNo).slice(0, 8).join(", ")}`;
  return {
    kind: markers.length ? "update" : "already_open",
    orderNo: rows[0]!.order_no,
    customer: rows[0]!.customer,
    state,
    jobs,
    diffs: [],
    markers,
    basis: "order",
    summary: `כבר נפתחה: הזמנה ${rows[0]!.order_no} של ${rows[0]!.customer}${jobsText}`.slice(0, 600),
    text: "מייל המשך בלי שורות: ההזמנה במספר הזה של אותו לקוח כבר נפתחה",
  };
}

/** חומר עזר במסמך (חיוב מבלט, SH02) אינו שורת ייצור: לא נספר כ"שורה חדשה" */
export async function withoutAux(plantId: string, lines: PulledOrder["lines"]): Promise<PulledOrder["lines"]> {
  const sql = await getSql();
  const out: PulledOrder["lines"] = [];
  for (const line of lines) {
    if (!(await itemCardFor(sql, plantId, String(line?.itemCode ?? "")))?.aux) out.push(line);
  }
  return out;
}

/** מסמכים קודמים של אותה הזמנה שכבר הגיעו במייל (החדש ראשון). כשל בקריאה — בלי מסמכים קודמים: משווים לשורות ההזמנה */
async function earlierDocs(plantId: string, no: string, customer: string, skipId: string): Promise<{ lines: CmpLine[]; pendingUpdate: boolean }[]> {
  const sql = await getSql();
  let rows: { kind: string; status: string; payload: string }[] = [];
  try {
    rows = await sql<{ kind: string; status: string; payload: string }>`
      select p.kind, p.status, p.payload from mail_proposals p
      where p.plant_id = ${plantId} and p.id <> ${skipId} and p.kind in ('new_order', 'update', 'already_open')
        and regexp_replace(lower(coalesce((p.payload::jsonb) -> 'order' ->> 'orderNo', '')), '[^a-z0-9א-ת]', '', 'g') like ${`${no}%`}
      order by p.created_at desc
      limit 30
    `;
  } catch {
    return [];
  }
  const out: { lines: CmpLine[]; pendingUpdate: boolean }[] = [];
  for (const r of rows) {
    let doc: Partial<PulledOrder> | null = null;
    try {
      doc = (JSON.parse(r.payload || "{}") as { order?: Partial<PulledOrder> | null }).order ?? null;
    } catch {
      doc = null;
    }
    if (!doc || !Array.isArray(doc.lines) || !doc.lines.length) continue;
    if (baseOrderNo(String(doc.orderNo ?? "")) !== no) continue;
    if (doc.customer && !sameCustomer(doc.customer, customer)) continue;
    out.push({ lines: docLines(await withoutAux(plantId, doc.lines), String(doc.dueDate ?? "")), pendingUpdate: r.kind === "update" && r.status === "pending" });
  }
  return out;
}
