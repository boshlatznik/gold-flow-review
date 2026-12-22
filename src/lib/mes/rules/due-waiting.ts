/**
 * "ממתין ללא תאריך" (בעלים 29.10.2026: "תוסיף אפשרות - ממתין ללא תאריך") — ההזמנה מחכה לתאריך אספקה מהלקוח.
 * orders.due_waiting (מיגרציה 0128). התאריך האחרון נשאר ב־due_date (למקור ולסדר), אבל לא מוצג ולא נחשב:
 * בלי התראות איחור, בלי סיכון, ובכל מסך "ממתין ללא תאריך". פקע עם תאריך משלה (work_orders.due_date) לא ממתינה.
 * ב־SQL (אותו ביטוי בכל השאילתות):
 *   ממתינה:        (w.due_date is null and o.due_waiting)
 *   תאריך הפקע:    case when w.due_date is null and o.due_waiting then null else coalesce(w.due_date, o.due_date) end
 */
import { fmtDate } from "./dates";

export const DUE_WAITING_TEXT = "ממתין ללא תאריך";

/** תאריך אספקה כטקסט: התאריך, או "ממתין ללא תאריך" */
export function dueLabel(date: string, waiting: boolean): string {
  return waiting ? DUE_WAITING_TEXT : fmtDate(date);
}
