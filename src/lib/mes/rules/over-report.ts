/**
 * דיווח מעל מה שיש בתחנה (תווית מיכל, משטח).
 * הכלל: רק במשטח בתחנה הראשונה, עד 10% בלי שאלה, ומעל זה העובד מאשר. בשאר המקרים אי אפשר מעל מה שיש בתחנה (אלא באיחוד משטחים).
 * (בעלים 3.11, 11.11, 16.11: חלון "מנהל מאשר מעל" עד 30.11 הסתיים, וקוד החלון נמחק 1.12.)
 */

/**
 * תקרה (בעלים 16.11: "כולם יכולים לדווח יותר כרגע. 50 אחוז מקסימום"): מעל 50% ממה שיש בתחנה — בתחנה הראשונה, מהכמות שנפתחה —
 * אף אחד לא מאשר. שומר גם מטעות הקלדה (אפס מיותר)
 */
// בעלים 1.12 (1003576, 1,900 + 1,900 על 2,500): "אני צריך 1900 לא 1850 - תאפשר 55% מעל במקום 50%"
export const OVER_MAX_PCT = 55;
export const overMax = (base: number) => Math.floor(Math.max(0, base) * (1 + OVER_MAX_PCT / 100));
export const overMaxText = (base: number) =>
  `יותר מ־${OVER_MAX_PCT}% מעל ${Math.max(0, base).toLocaleString("he-IL")}: אפשר לכל היותר ${overMax(base).toLocaleString("he-IL")}`;

/**
 * התחנה הראשונה (בעלים 1.12, 1003576: ההודעה אמרה "מעל 600: לכל היותר 900" על פקע של 2,500): התקרה היא על כל מה שיוצא
 * מהכמות שנפתחה, וההודעה אומרת אותה ואת מה שנשאר ממנה למשטח הזה
 */
export const overOpenedText = (opened: number, before: number) => {
  const n = (x: number) => Math.max(0, x).toLocaleString("he-IL");
  const max = overMax(opened);
  const head = `יותר מ־${OVER_MAX_PCT}% מעל ${n(opened)} שנפתחו: אפשר לכל היותר ${n(max)}`;
  return before > 0 ? `${head} בסך הכול. כבר יצאו ${n(before)} במשטחים, אז במשטח הזה עד ${n(max - before)}` : head;
};
