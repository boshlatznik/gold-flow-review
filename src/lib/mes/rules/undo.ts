/**
 * ביטול תנועות מהקצה: כל ביטול משחזר את מצב הפקע שלפני התנועה, ולכן מבטלים רק את התנועה הפתוחה האחרונה —
 * ואחריה את זו שלפניה, וכן הלאה (שרשרת אחורה).
 *
 * תנועות "שקופות" לא חוסמות ביטול של מה שלפניהן: הן לא משנות את מה שהשחזור מחזיר (תחנה, כמות, ריצות).
 * • undo — תנועת הביטול עצמה: תיעוד בלבד.
 * • reprint — הדפסה חוזרת; מתבטלת בנפרד, בלי סדר.
 * • trait / order / mail / legacy — תיעוד (מאפיין, מספר הזמנה, הוראה מהמייל, ייבוא מהישנה).
 * • setup / start / clear — סטטוס מכונה (בעלים 5.11: "ביטול פעולה לא צריך להיות תלוי אם מכונה בעבודה"): לא מתבטלים ולא חוסמים. מבטלים משטחים ומעברים בין שלבים.
 * שינוי תכנון בגאנט ותאריך אספקה (plan / due) — חוסמים: לא מתבטלים, ולא מדלגים עליהם.
 */
export const MACHINE_STATUS = ["setup", "start", "clear"] as const;
// unmerge — הוצאת משטח מאיחוד (בעלים 15.11): נעשית רק מהקצה, והכמות שלה כבר לא בצילומים שלפניה. לא חוסמת את ביטול האיחוד עצמו
export const UNDO_TRANSPARENT = ["undo", "reprint", "trait", "order", "mail", "legacy", "unmerge", "fix", "stock", ...MACHINE_STATUS] as const;

export function isMachineStatus(kind: string): boolean {
  return (MACHINE_STATUS as readonly string[]).includes(kind);
}

export function blocksUndo(kind: string): boolean {
  return !(UNDO_TRANSPARENT as readonly string[]).includes(kind);
}

/** התנועה הפתוחה האחרונה שחוסמת (קצה השרשרת). list: מכל סדר */
export function chainEnd<T extends { kind: string; undone_at?: string | null; created_at: string }>(list: T[]): T | undefined {
  return [...list]
    .filter((m) => !m.undone_at && blocksUndo(m.kind))
    .sort((a, b) => (a.created_at < b.created_at ? 1 : a.created_at > b.created_at ? -1 : 0))[0];
}

/**
 * המאזן של ביטול משטח: מה יוצא מפקע המשטח ומה חוזר לפקע. לא נסגר — הביטול לא רץ.
 * parentNow / parentBefore: היתרה בפקע עכשיו ולפני המשטח; own: מה שירד מהפקע במשטח (null = משטח בלי פיצול);
 * childQty / palletQty: היתרה בפקע המשטח עכשיו, ומה שיצא על המשטח.
 */
export function palletBalance(p: { parentNow: number; parentBefore: number | null; own: number | null; childQty: number | null; palletQty: number }): string {
  if (p.childQty !== null && p.childQty !== p.palletQty) {
    return `בפקע המשטח יש ${p.childQty.toLocaleString("he-IL")} ולא ${p.palletQty.toLocaleString("he-IL")} כמו שיצא על המשטח`;
  }
  if (p.parentBefore !== null && p.own !== null) {
    const back = p.parentBefore - p.parentNow;
    const expected = Math.min(p.own, p.parentBefore);
    if (back !== expected) {
      return `לפקע חוזרים ${back.toLocaleString("he-IL")}, אבל מהפקע ירדו במשטח ${expected.toLocaleString("he-IL")}`;
    }
  }
  return "";
}
