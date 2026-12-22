/**
 * מטבע ההזמנה (בעל המפעל, 1.11.2026, PO# 154157): לקוח חו״ל — המחיר במטבע שלו, לא בשקלים.
 *
 * • הזמנה מקומית: תמיד שקלים.
 * • הזמנה מחו״ל: המטבע שנשמר בהזמנה (מהכרטיס, אחרת מהמסמך, או מהבחירה במסך). בלי מטבע — דולר.
 *   כך הזמנות חו״ל ישנות, שנשמרו לפני שהיה שדה מטבע, מוצגות בדולרים.
 */
import { CURRENCIES } from "./delivery-pack";

/** plantCurrency — המטבע של המפעל (plants.currency); ברירת המחדל ILS כמו אות הזהב. לקוח חו״ל — המטבע שנבחר בהזמנה */
export function orderCurrency(spec: { foreign?: string; currency?: string }, plantCurrency = "ILS"): string {
  if (spec.foreign !== "כן") return plantCurrency;
  return (CURRENCIES as readonly string[]).includes(spec.currency ?? "") ? spec.currency! : "USD";
}
