/**
 * לקוח יג (עוסק 519000079, "הזמנת טובין NNNN") — תוכנית הקליטה P2, 18.11.2026. כללים על הזמנה שכבר נקראה (normalize בלבד:
 * קובצי ה־PDF לא היו בפיתוח).
 *
 * • "1734- חוזר" — הזמנה חוזרת של 1734: הערה למי שפותח את ההזמנה, עם מספר ההזמנה הקודמת (ההעתקה מהפקע הקודמת היא פעולה של
 *   אדם, "העתק מפקע"). המספר עצמו נשאר כמו שהלקוח כתב אותו: אותו מספר בדיוק אצל אותו לקוח נדחה בשמירה (בעלים 12.11), וההזמנה
 *   הקודמת שמורה כ־1734 — "1734- חוזר" הוא מספר אחר, ונשמר בלי להוסיף סיומת. ההשוואה מול ההזמנה הקודמת (order-update
 *   baseOrderNo) ממילא מתעלמת מהסימן.
 * • שורות המפרט שמתחת לפריט ("דופלקס לבן 300 גר'", "פרוצס + למינציה מבריקה", "מבלט 126190") שייכות לפריט שמעליהן:
 *   שורה בלי כמות, בלי מחיר ובלי מק״ט, שבאה אחרי שורת פריט, עוברת לפרטים שלו (שורה מודפסת = שורה בפרטים). משם קורא
 *   rules/po-spec את המפרט כמו מכל פרטים — אין כאן קריאת מפרט נוספת.
 *
 * סך השורות לא משתנה (שורה בלי כמות ומחיר לא נספרת). לא עושה: לא נוגע בלקוח אחר, לא פותח מבלטים, ופעולה חוזרת לא משנה שוב.
 */
import type { PulledLine, PulledOrder } from "@/lib/mes/po-read";
import { priceOf, qtyOf, realCode, withNote } from "./family-lines";
import type { PoTemplate } from "./types";

export const BRODY_TAX_ID = "519000079";

const REPEAT = /^(.*?\d\S*?)[\s\-–—_/(]*חוזר(?:ת)?\s*\)?\s*$/;

/** ההזמנה הקודמת של הזמנה חוזרת ("1734- חוזר" → "1734"), או "" כשאין סימן */
export function repeatOf(orderNo: string): string {
  return REPEAT.exec(String(orderNo ?? "").trim())?.[1]?.trim() ?? "";
}

export const brodyRepeatNote = (orderNo: string, previous: string) => `לקוח יג: הזמנה חוזרת (${orderNo.trim()}) של הזמנה ${previous} — להעתיק מהפקע הקודמת (העתק מפקע)`;

/** שורת מפרט: בלי כמות, בלי מחיר ובלי מק״ט */
const specRow = (line: PulledLine) => !(qtyOf(line.qty) > 0) && Number.isNaN(priceOf(line.unitPrice)) && !realCode(line.itemCode) && Boolean(`${line.description}${line.details}`.trim());

function specUnderItem(order: PulledOrder): PulledOrder {
  const lines: PulledLine[] = [];
  for (const line of order.lines) {
    const above = lines.at(-1);
    if (!above || !specRow(line)) {
      lines.push(line);
      continue;
    }
    const text = [line.description.trim(), line.details.trim()].filter(Boolean).join("\n");
    const have = above.details.split("\n").map((row) => row.trim());
    const fresh = text.split("\n").map((row) => row.trim()).filter((row) => row && !have.includes(row));
    lines[lines.length - 1] = { ...above, details: [above.details.trim(), ...fresh].filter(Boolean).join("\n") };
  }
  return lines.length === order.lines.length ? order : { ...order, lines };
}

export function normalizeBrody(input: PulledOrder): PulledOrder {
  const order = specUnderItem(input);
  const previous = repeatOf(order.orderNo);
  return previous ? withNote(order, brodyRepeatNote(order.orderNo, previous)) : order;
}

export const brodyTemplate: PoTemplate = { id: "brody", name: "לקוח יג", taxIds: [BRODY_TAX_ID], normalize: (order) => normalizeBrody(order) };
