/**
 * ההודעה לעובדת המשרד על טיוטת הזמנה שנפתחה אוטומטית (מיון הקליטה, CTO 24.11.2026). בוט הוואטסאפ והמכירות שולח אותה לקבוצה
 * "אדמיניסטרציה אות הזהב" (מושך מ־/api/intake-notices, docs/intake-notices-bot.md). השורה אומרת שזו הודעה של בוט,
 * והקישור דורש התחברות ל־GOLD FLOW. טהור.
 */
export type NoticeInput = { customer: string; orderNo: string; lines: number; link: string };

const clean = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);

export function noticeText(n: NoticeInput): string {
  const customer = clean(n.customer, 80) || "לקוח לא ידוע";
  const orderNo = clean(n.orderNo, 40);
  const lines = Math.max(0, Math.floor(Number(n.lines) || 0));
  const parts = [`🤖 הודעה אוטומטית מבוט הקליטה · טיוטת הזמנה: ${customer}`, orderNo ? `הזמנה ${orderNo}` : "בלי מספר הזמנה", `${lines} ${lines === 1 ? "שורה" : "שורות"}`];
  const link = clean(n.link, 300);
  if (link) parts.push(`${link} (הקישור דורש התחברות ל־GOLD FLOW)`);
  return parts.join(" · ");
}
