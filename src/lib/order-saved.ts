/**
 * "ההזמנה נשמרה" במסך הפתיחה: פעם אחת, מיד אחרי השמירה. אותה כתובת בחץ החזרה או ברענון לא אומרת שנשמר עכשיו משהו.
 * בזיכרון של הדף ולא בכתובת: הכתובת נשארת (order בה הוא כפתור ההדפסה), ורענון מוחק את הסימון.
 */
let saved = "";

export function markOrderSaved(orderCode: string): void {
  saved = orderCode;
}

export function takeOrderSaved(orderCode: string): boolean {
  const yes = Boolean(orderCode) && saved === orderCode;
  saved = "";
  return yes;
}
