/**
 * "הזמנה חדשה מאותם פרטים" (מסך ההזמנה, copyOrder): אילו שורות של הזמנה שנפתחה עוברות לטופס החדש.
 * רק שורות פעילות: לא שורה שבוטלה, ולא צד B (" - B צד", נוצר מצד A כשפותחים אותו כדו צדדי — בהזמנה החדשה הוא ייווצר שוב כשתיפתח הפקע).
 * שורה כזו בטופס הייתה נשמרת כשורת ייצור רגילה עם מחיר, שלא מגיעה למסך הפתיחה (QA F3).
 *
 * לא עושה: לא ניגש למסד ולא בונה את שורות הטופס.
 */
import { SIDE_B_MARK } from "./two-sided.ts";

/** צד B מזוהה במק״ט, כמו במסך הפתיחה (listOpenOrders: item_code not like '%- B צד') */
export function copyableOrderLines<T extends { itemCode: string; cancelled: boolean }>(items: T[]): T[] {
  return items.filter((item) => !item.cancelled && !item.itemCode.includes(SIDE_B_MARK));
}
