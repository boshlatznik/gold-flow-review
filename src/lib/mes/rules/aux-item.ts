/**
 * מספר פנימי לשורת חומר עזר (בעלים 2.11.2026, SH02): orders.job_no חובה וייחודי, אבל שורה כזו לא פקע ולא תופסת מספר פקע.
 * A + ספרות ההזמנה + מקום: 26/00022 → A2600022-1. לא מוצג: במקום מספר הפקע מוצג "—".
 */
export function auxJobNo(orderCode: string, n: number): string {
  return `A${orderCode.replace(/\D/g, "")}-${n}`;
}

/**
 * המק״ט שחיובי ההצעה מחוץ למחיר היחידה (מבלט בשורה נפרדת, תוספות; בעלים 12.11.2026) נכנסים איתו להזמנה כחומר עזר.
 * SH02 = "ORIGINATION cost" בחשבשבת: המבלט שמחויב עם העבודה, ושם לכל שורה תיאור ומחיר משלה (868 שורות הזמנה, 3.11).
 * התיאור בשורה הוא שם החיוב ("מבלט (סכין) חדש", "תוספת הטבעה")
 */
export const QUOTE_CHARGE_ITEM = "SH02";

/** כמות ומחיר של חיוב מההצעה בשורת ההזמנה: חד־פעמי — 1 × המחיר; ליחידה — כמות ההזמנה × המחיר */
export function chargeLine(charge: { price: number; per: "once" | "unit" }, orderQty: number): { qty: number; unitPrice: number } {
  return charge.per === "unit" ? { qty: Math.max(1, Math.round(orderQty)), unitPrice: charge.price } : { qty: 1, unitPrice: charge.price };
}

export function isAuxJobNo(jobNo: string): boolean {
  return /^A\d+-\d+$/.test(jobNo);
}

/** "1,250": 1,250 שקל או 1.25? לא מנחשים: טעות כאן היא פי אלף בכסף. 0,125 ברור, ולכן לא נכלל */
export function unclearPrice(raw: unknown): boolean {
  return /^[1-9]\d{0,2},\d{3}$/.test(String(raw ?? "").trim());
}

/** מחיר שהוקלד: פסיק כנקודה (כמו שהמסכים מציגים אותו), וטקסט שאינו מספר לא נשמר. כמו בפתיחת הזמנה */
export function typedPrice(raw: string): string {
  if (unclearPrice(raw)) return "";
  const price = raw.trim().replace(",", ".");
  const unit = Number(price);
  return price && Number.isFinite(unit) && unit >= 0 ? price : "";
}

/** המחיר לחיוב. 0 — אין מחיר, ולא מחייבים: שורה שכל מטרתה חיוב לא יוצאת בחינם, והיא גם ננעלת אחרי החיוב */
export function auxPrice(unitPrice: unknown): number {
  if (unclearPrice(unitPrice)) return 0;
  const unit = Number(String(unitPrice ?? "").trim().replace(",", "."));
  return Number.isFinite(unit) && unit > 0 ? unit : 0;
}

/** הטקסט במצב של שורה בחלון ההזמנה */
export function auxStatusText(chargedDoc: string, unitPrice: unknown, openLines: number): string {
  if (chargedDoc) return `חומר עזר · חויב ב־${chargedDoc}`;
  if (!(auxPrice(unitPrice) > 0)) return "חומר עזר · בלי מחיר: לא יחויב עד שיוקלד מחיר";
  if (!openLines) return "חומר עזר · לא תצא תעודה: חיוב בלי תעודה בלשונית חשבשבת";
  return "חומר עזר · יחויב עם התעודה הראשונה";
}
