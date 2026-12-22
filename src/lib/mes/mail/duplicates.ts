/**
 * הזמנה מהמייל שאולי כבר קיימת — בודקים לפני כל העתקה או פתיחה, מול שלושה מקומות:
 *   • מסך פתיחת הפק״ע (הזמנה בלי פקע)   • מסך השחרור (פקע טיוטה)   • הזמנה פתוחה ברצפה (פקע משוחררת / ממתינה לפיצול)
 * התאמה:
 *   • אותו מספר הזמנה — חשד. מספר + אותו לקוח או אותו מק״ט — חשד חזק.
 *   • בלי מספר: אותו לקוח, אותו מק״ט ואותה כמות — חשד.
 * בחשד הפריט נחסם במסך האישור עם מה שנמצא ואיפה; ממשיכים רק בהחלטה מפורשת של מנהל (או דוחים).
 */
import { getSql } from "@/lib/db";
import { itemCardFor } from "@/lib/mes/api/aux-items";
import type { PulledOrder } from "@/lib/mes/po-read";

export type DupScreen = "open" | "release" | "floor";
export type DupHit = {
  screen: DupScreen;
  /** איפה, במילים: "מסך השחרור" */
  where: string;
  jobNo: string;
  orderNo: string;
  customer: string;
  itemCode: string;
  qty: number;
  strength: "strong" | "suspect";
  /** במה זה תאם: מספר / לקוח / מק״ט / כמות */
  matched: string[];
};

export const SCREEN_LABEL: Record<DupScreen, string> = { open: "מסך פתיחת הפק״ע", release: "מסך השחרור", floor: "הזמנה פתוחה ברצפה" };

/** מספר הזמנה להשוואה: בלי רווחים, מקפים ונקודות, בלי תלות באותיות גדולות */
export function normOrderNo(v: string): string {
  return String(v ?? "").toLowerCase().replace(/[^a-z0-9א-ת]/g, "");
}
const normText = (v: string) => String(v ?? "").toLowerCase().replace(/["״'׳.,\s-]+/g, " ").trim();
/** מק״ט להשוואה: בלי רווחים, בלי תלות באותיות. מקפים נשארים (PAC11002-A1) */
const normCode = (v: string) => String(v ?? "").toLowerCase().replace(/\s+/g, "");
const qtyOf = (v: string | number) => Number(String(v ?? "").replace(/[^\d.]/g, "")) || 0;

/** הכלל עצמו, בלי מסד: האם שורה קיימת תואמת להזמנה מהמייל, ובאיזו עוצמה */
export function matchOrder(
  order: Pick<PulledOrder, "orderNo" | "customer" | "lines">,
  row: { orderNo: string; customer: string; itemCode: string; qty: number },
): { strength: "strong" | "suspect"; matched: string[] } | null {
  const sameNo = Boolean(normOrderNo(order.orderNo)) && normOrderNo(order.orderNo) === normOrderNo(row.orderNo);
  const cust = normText(order.customer);
  const sameCustomer = Boolean(cust) && Boolean(normText(row.customer)) && (normText(row.customer) === cust || normText(row.customer).includes(cust) || cust.includes(normText(row.customer)));
  const code = normCode(row.itemCode);
  const line = order.lines.find((l) => normCode(l.itemCode) && normCode(l.itemCode) !== "—" && normCode(l.itemCode) === code);
  const sameItem = Boolean(line);
  const sameQty = Boolean(line) && qtyOf(line!.qty) > 0 && qtyOf(line!.qty) === Number(row.qty);
  const matched = [sameNo ? "מספר הזמנה" : "", sameCustomer ? "לקוח" : "", sameItem ? "מק״ט" : "", sameQty ? "כמות" : ""].filter(Boolean);
  if (sameNo) return { strength: sameCustomer || sameItem ? "strong" : "suspect", matched };
  if (sameCustomer && sameItem && sameQty) return { strength: "suspect", matched };
  return null;
}

/** כל ההזמנות הקיימות שתואמות, עם המקום שבו הן נמצאות */
export async function findOrderDuplicates(plantId: string, order: PulledOrder | null): Promise<DupHit[]> {
  if (!order) return [];
  const no = normOrderNo(order.orderNo);
  const sql = await getSql();
  // חומר עזר (SH02) חוזר בהזמנות רבות ולא נפתחת לו פקע: לא סימן לכפילות
  const lines: PulledOrder["lines"] = [];
  for (const line of order.lines) {
    if (!(await itemCardFor(sql, plantId, line.itemCode))?.aux) lines.push(line);
  }
  const plain = { ...order, lines };
  const codes = lines.map((l) => normCode(l.itemCode)).filter((c) => c && c !== "—");
  if (!no && !codes.length) return [];
  const rows = await sql<{ order_no: string; job_no: string; customer: string; item_code: string; qty_ordered: number; floor: number; draft: number; any_wo: number; wo_total: number }>`
    select o.order_no, o.job_no, o.customer, o.item_code, o.qty_ordered,
           (select count(*) from work_orders w where w.order_id = o.id and w.status in ('released', 'held'))::int as floor,
           (select count(*) from work_orders w where w.order_id = o.id and w.status = 'draft')::int as draft,
           (select count(*) from work_orders w where w.order_id = o.id and w.status <> 'cancelled')::int as any_wo,
           (select count(*) from work_orders w where w.order_id = o.id)::int as wo_total
    from orders o
    where o.plant_id = ${plantId} and not o.aux and o.cancelled_at is null
      and (
        (${no} <> '' and regexp_replace(lower(o.order_no), '[^a-z0-9א-ת]', '', 'g') = ${no})
        or regexp_replace(lower(o.item_code), '\s+', '', 'g') in (select jsonb_array_elements_text(${JSON.stringify(codes)}::jsonb))
      )
    limit 200
  `;
  const hits: DupHit[] = [];
  for (const r of rows) {
    // איפה היא: ברצפה / בשחרור / בפתיחה. הזמנה שכל הפקעות שלה הסתיימו — לא כפילות של הזמנה חדשה
    // הזמנה שיש לה פקעות וכולן בוטלו אינה "במסך הפתיחה": היא לא קיימת (Custr 0154333 מול פקע מבוטלת, 22.11)
    const screen: DupScreen | null = Number(r.floor) ? "floor" : Number(r.draft) ? "release" : Number(r.any_wo) === 0 && Number(r.wo_total) === 0 ? "open" : null;
    if (!screen) continue;
    const m = matchOrder(plain, { orderNo: r.order_no, customer: r.customer, itemCode: r.item_code, qty: Number(r.qty_ordered) });
    if (!m) continue;
    hits.push({ screen, where: SCREEN_LABEL[screen], jobNo: r.job_no, orderNo: r.order_no, customer: r.customer, itemCode: r.item_code, qty: Number(r.qty_ordered), ...m });
  }
  return hits.sort((a, b) => (a.strength === b.strength ? 0 : a.strength === "strong" ? -1 : 1)).slice(0, 10);
}

/** ההתראה במילים, לשורת "לא חד־משמעי" */
export function duplicateText(hits: DupHit[]): string {
  if (!hits.length) return "";
  return `${hits.some((h) => h.strength === "strong") ? "חשד חזק לכפילות" : "חשד לכפילות"}: ${hits
    .map((h) => `ב${h.where} · פקע ${h.jobNo}${h.orderNo ? ` · הזמנה ${h.orderNo}` : ""} · ${h.itemCode} × ${h.qty.toLocaleString("he-IL")} (תאם: ${h.matched.join(", ")})`)
    .join("; ")}`;
}
