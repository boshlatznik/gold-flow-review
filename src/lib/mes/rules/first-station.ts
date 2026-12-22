/**
 * התחנה הראשונה: התחנה שיוצרת את הכמות ואת המשטחים. נייר וקדם־דפוס לא נספרים, גם אם הם לפניה בדרך,
 * ולא יוצרים משטח.
 *
 * בתחנה הראשונה הכמות שנפתחה בפק״ע והועברה לתחנה היא התקרה: דיווח עד 10% מעליה מתקבל בלי שאלה,
 * מעל 10% — העובד בתחנה מאשר, ועד 18.11.2026 מנהל (rules/over-report). דחייה משאירה את הדיווח עד הכמות שנפתחה (עד 18.11 רק במה שיש בתחנה).
 * זה נפרד מאיחוד משטחים (pallet-merge.ts), שחל בתחנות שאחריה.
 *
 * לא עושה: לא ניגש למסד.
 */

/** תחנות שלא מייצרות כמות ולא יוצרות משטח */
export const NOT_PRODUCING: readonly string[] = ["paper", "prepress"];

/** מעל הכמות שנפתחה, בלי שאלה */
export const FREE_OVERRUN = 0.1;

/** השלב הראשון שמייצר כמות (לפי סדר הניתוב) */
export function firstProducingStep<T extends { centerId: string; seq: number }>(steps: T[]): T | undefined {
  return [...steps].sort((a, b) => a.seq - b.seq).find((s) => !NOT_PRODUCING.includes(s.centerId));
}

/**
 * דיווח משטח בתחנה הראשונה: opened = הכמות שנפתחה והועברה לתחנה, before = מה שכבר דווח במשטחים, qty = המשטח הזה.
 * free = עד כמה המשטח יכול להגיע בלי שאלה; ask = צריך אישור (rules/over-report); capped = המשטח בלי אישור: עד הכמות שנפתחה, בלי מה שכבר נפסל (scrap).
 */
export function overrunCheck(opened: number, before: number, qty: number, scrap = 0) {
  const limit = Math.floor(opened * (1 + FREE_OVERRUN));
  const total = before + qty;
  const free = Math.max(0, limit - before);
  const over = total - opened;
  return {
    limit,
    free,
    ask: total > limit,
    over: Math.max(0, over),
    pct: opened > 0 ? Math.round((over / opened) * 1000) / 10 : 0,
    capped: Math.max(0, Math.min(qty, opened - before - scrap)),
  };
}

/** משטח חלקי: כל כמות חיובית. מעל מה שבתחנה — החלטה של overrunCheck (first-station) והשרת, לא של הדיאלוג */
export const lastQtyOk = (qty: number) => qty >= 1;

/**
 * משטח חלקי שהוקלד (הבאג של 6.12, 1003459/19: 38,860 הוקלדו, 32,168 נרשמו): מה שנרשם הוא מה שהעובד אישר, לא מה שבתחנה.
 * here = מה שבתחנה, boxed = מה שכבר קיבל מדבקות מיכל, answer = true: "כן, לאשר", false: "לא, משטח של capped".
 * labelQty = מדבקות מיכל חדשות: מה שנרשם פחות מה שכבר קיבל מדבקה, גם מעל מה שבתחנה (הכמות שאושרה היא מה שארוז בפועל).
 */
/**
 * What the print confirmation shows for the pallet (6.12, 1003460/19: 37,690 typed, the dialog showed 32,168, so it looked like the
 * typed quantity "went back"): a typed partial quantity is shown as typed; the over-report question comes after "אישור והדפסה".
 * No typed quantity: a full pallet, or what is left in the station.
 */
export const previewTake = (typed: number | undefined, perPallet: number, here: number) => (typed !== undefined && typed >= 1 ? typed : Math.min(perPallet, here));

export function partialTake(qty: number, here: number, boxed: number, over: { ask: boolean; capped: number } | null, answer: boolean) {
  const take = qty <= here || !over ? Math.min(qty, here) : !over.ask || answer ? qty : over.capped;
  return { take, labelQty: Math.max(0, take - boxed), reject: Boolean(over?.ask) && !answer && qty > here };
}
