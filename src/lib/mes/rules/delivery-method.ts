/**
 * אופן האספקה של הזמנה (23.11.2026, הזמנה 13/019801): משלוח (ברירת מחדל) או איסוף עצמי — הלקוח אוסף במפעל, ולכן ההזמנה
 * נשארת בתור "ממתינות למשלוח" ומקבלת תעודה, אבל אף פעם לא תחנה בסידור המשאיות.
 * טהור: בלי מסד. הטעינה והכתיבה: api/delivery-method.ts.
 */
export type DeliveryMethod = "delivery" | "pickup";

export const DELIVERY_METHODS: readonly DeliveryMethod[] = ["delivery", "pickup"];

/** כל ערך שאינו "pickup" הוא משלוח (טקסט ישן, ריק, או ערך לא מוכר) */
export function deliveryMethodOf(value: unknown): DeliveryMethod {
  return String(value ?? "").trim().toLowerCase() === "pickup" ? "pickup" : "delivery";
}

export const isPickup = (value: unknown): boolean => deliveryMethodOf(value) === "pickup";

/**
 * אופן האספקה של חלק בתוכנית (מיגרציה 0335, תכנון "הזמנה אחת, שני יעדים"): truck_planned_jobs.delivery_method, וריק = של ההזמנה.
 * חלק באיסוף לא תופס מקום במשאית; חלק אחר של אותה הזמנה עדיין יכול לנסוע במשאית.
 */
export function partMethodOf(part: unknown, order: unknown): DeliveryMethod {
  return part === null || part === undefined || String(part).trim() === "" ? deliveryMethodOf(order) : deliveryMethodOf(part);
}

/** ההודעה כשמנסים לשבץ למשאית תעודה / הזמנה של איסוף עצמי (הלקוח אוסף במפעל) */
export const PICKUP_NO_TRUCK = "איסוף עצמי — לא משובץ למשאית (הלקוח אוסף במפעל)";

/**
 * המסמך (גוף המייל, ההזמנה) אומר שהלקוח אוסף בעצמו: "איסוף עצמי", "יאסף" / "יאספו" (גם "ויאסף", "שיאספו"), "איסוף מהמפעל",
 * "will be collected / picked up", "customer pickup", "self pickup", "pickup by the customer", "delivery: pickup".
 * "אספקה ל…" לבדה (13/019801: "אספקה לדגניה פארק אדיסון") היא יעד, לא איסוף — לא מסיקים ממנה. "pickup" לבדה, בלי הקשר של אספקה,
 * לא נחשבת (שם מוצר, "pickup truck", שם קובץ). הכלל מכוון: true רק כשיש ביטוי ברור; המנהל יכול לשנות בלחיצה.
 */
const HE =
  /איסוף\s+עצמי|איסוף\s+ע["״']צ|איסוף\s+מ(?:ה)?(?:מפעל|מחסן)|אסיפה\s+עצמית|(?<![א-ת])[וש]?[ית]י?אס(?:ף|פו)(?![א-ת])|(?<![א-ת])[וש]?י(?:בוא|גיע|גיעו|באו)\s+לאסוף(?![א-ת])/;
const EN =
  /\b(?:customer|self|client|buyer)[\s-]+(?:pick[\s-]?up|collection)\b|\bwill\s+be\s+(?:picked\s+up|collected)\b|\bpick[\s-]?up\s+by\s+(?:the\s+)?(?:customer|client|buyer)\b|\bcollection\s+by\s+(?:the\s+)?(?:customer|client|buyer)\b|\b(?:delivery|shipping|shipment)(?:\s+method|\s+term)?\s*[:-]\s*(?:customer\s+)?pick[\s-]?up\b|\bpick[\s-]?up\s+at\s+(?:our|the|your)\s+(?:plant|factory|premises|warehouse)\b/i;

export function pickupFromText(...texts: (string | null | undefined)[]): boolean {
  const text = texts.filter(Boolean).join("\n");
  if (!text.trim()) return false;
  return HE.test(text) || EN.test(text);
}

/** מה שכבר נבחר (מהקריאה, או ביד) או מה שהמסמך אומר: איסוף שנבחר לא נדרס בקריאה מחדש */
export function methodFromRead(read: unknown, ...texts: (string | null | undefined)[]): DeliveryMethod {
  return isPickup(read) || pickupFromText(...texts) ? "pickup" : "delivery";
}

/** הערות המסמך (וגוף המייל, שנכנס להערות) אומרים איסוף עצמי: הטיוטה נפתחת כאיסוף. "אספקה ל…" לבדה אינה איסוף */
export function withDeliveryMethod<T extends { notes?: string; docTitle?: string; deliveryMethod?: DeliveryMethod }>(order: T): T {
  if (order.deliveryMethod === "pickup" || !pickupFromText(order.notes, order.docTitle)) return order;
  return { ...order, deliveryMethod: "pickup" };
}

/**
 * ברירת המחדל של הלקוח (customers.default_delivery_method, 30.11.2026): הזמנה חדשה של לקוח שברירת המחדל שלו איסוף נפתחת כאיסוף.
 * איסוף שהמסמך / הטופס אמרו במפורש נשאר איסוף; אחרת — האופן שנבחר.
 */
export function inheritDeliveryMethod(chosen: unknown, customerDefault: unknown): DeliveryMethod {
  return isPickup(chosen) || isPickup(customerDefault) ? "pickup" : "delivery";
}
