/**
 * תוקף הצעת מחיר (CTO 1.12, "quotes and supplier PO sending"): המכתב אומר "ההצעה בתוקף N יום" (book.quoteValidDays, ברירת מחדל 14).
 * הספירה מהיום שבו נשלחה ללקוח (היום בישראל). בתוקף עד היום ה־N כולל; ממחרת — "פג תוקף".
 * פג תוקף הוא מצב מחושב בלבד: לא נשמר, ולא משנה את הסטטוס. רק הצעה שנשלחה ללקוח ועוד לא הפכה להזמנה יכולה לפוג.
 * שליחה חוזרת ללקוח מתחילה את הספירה מחדש (sent_at מתעדכן).
 */
import { addDaysYmd, israelYmd, toInstant } from "@/lib/mes/rules/dates";
import { QUOTE_VALID_DAYS } from "@/lib/mes/rules/quote-doc";

/** היום האחרון שההצעה בתוקף (YYYY-MM-DD), או "" כשלא נשלחה */
export function quoteValidUntil(sentAt: string, validDays: number | null | undefined): string {
  const at = toInstant(sentAt);
  if (!at) return "";
  const days = Math.max(1, Math.round(Number(validDays)) || QUOTE_VALID_DAYS);
  return addDaysYmd(israelYmd(at), days);
}

/** נשלחה ללקוח, לא הפכה להזמנה, והיום כבר אחרי היום האחרון */
export function quoteExpired(q: { status: string; sentAt: string; validDays: number | null | undefined }, today: string): boolean {
  if (q.status !== "sent") return false;
  const until = quoteValidUntil(q.sentAt, q.validDays);
  return until !== "" && today > until;
}

export const EXPIRED_MSG = "תוקף ההצעה פג — מאשרים במסך כדי להפוך אותה בכל זאת להזמנה";
