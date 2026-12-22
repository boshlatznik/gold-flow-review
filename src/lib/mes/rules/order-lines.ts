/**
 * שורות ההזמנה במסך פתיחת הזמנה: איפה נכנסת שורה חדשה (משרד, עובדת המשרד 19.11.2026: "אם אני רוצה להוסיף שורה בין שורות קיימות -
 * לא נותן - רק בסוף"). ה־+ שבשורה מוסיף שורה ריקה מיד מתחתיה; הכפתור שמתחת לטבלה מוסיף בסוף.
 * טהור: המפתח (key) של כל שורה נשאר שלה — הסימון של שדה חסר ובחירת השורות לאיחוד הם לפי המפתח, לא לפי המקום.
 */
export function insertBelow<T extends { key: string }>(lines: T[], key: string, fresh: T): T[] {
  // המפתח של השורה החדשה חייב להיות חדש: מפתח כפול שובר את הטבלה
  if (lines.some((line) => line.key === fresh.key)) return lines;
  if (!lines.some((line) => line.key === key)) return [...lines, fresh];
  return lines.flatMap((line) => (line.key === key ? [line, fresh] : [line]));
}

/**
 * העתקת שורה (בעלים 5.11 במסך הפתיחה; 29.11 גם בחלון שינוי ההזמנה): שורה זהה מיד מתחת לשורה שנבחרה, עם מפתח חדש.
 * אותו כלל לשני המסכים. מפתח שלא נמצא: כלום.
 */
export function copyBelow<T extends { key: string }>(lines: T[], key: string, freshKey: string): T[] {
  if (lines.some((line) => line.key === freshKey)) return lines;
  return lines.flatMap((line) => (line.key === key ? [line, { ...line, key: freshKey }] : [line]));
}

/**
 * F3 בתא (בעלים 5.11, סקיצה שאושרה): התוכן של התא שמעל נכנס לתא ודורס מה שכתוב בו. מחזיר את מה שיש בתא שמעל; "" = אין מה להעתיק
 * (אין שורה מעל, או שהתא שם ריק) והתא נשאר כמו שהוא. רק התא הזה: מק״ט שהועתק לא ממלא תיאור ומחיר.
 * skip: שורות שלא נחשבות (בחלון שינוי ההזמנה: שורה מבוטלת / מחוקה בקו). השורה הקרובה שנחשבת היא המקור, גם אם התא שלה ריק.
 */
export function valueFromAbove<T>(rows: readonly T[], index: number, read: (row: T) => string, skip: (row: T) => boolean = () => false): string {
  for (let i = Math.min(index, rows.length) - 1; i >= 0; i--) {
    const row = rows[i]!;
    if (skip(row)) continue;
    return read(row) ?? "";
  }
  return "";
}

/** הערכים של שורה שמועתקים לשורה חדשה בחלון שינוי ההזמנה. רק אלה: בלי מספר פקע, בלי מצב ובלי שום מזהה של שורת המקור */
export type CopiedLine = { itemCode: string; description: string; details: string; qty: string; due: string; unitPrice: string; aux: boolean };

/**
 * שורה חדשה מהערכים של שורה אחרת (קיימת או חדשה), לחלון שינוי ההזמנה. נכנסת לרשימת השורות החדשות, ונשמרת בדיוק כמו שורה
 * שנוספה ב"+ הוספת שורה": פקע חדשה במספר חדש, אותן בדיקות. under = השורה הקיימת שמתחתיה היא מוצגת (ריק: בסוף הטבלה).
 */
export function newLineFrom(source: CopiedLine, key: string, under = ""): CopiedLine & { key: string; under: string } {
  return { key, under, itemCode: source.itemCode, description: source.description, details: source.details, qty: source.qty, due: source.due, unitPrice: source.unitPrice, aux: source.aux };
}
