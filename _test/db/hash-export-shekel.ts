// תעודת יצוא בקובץ של הקליטה האוטומטית (25.11, אחרי #208): במטבע ההזמנה ובשער בנק ישראל, כמו הקובץ שנבנה לפני 24.11, אבל במחיר 0
// (the owner 24.11 23:31: "ממילא תמיד במחיר 0"). בין 24.11 ל־25.11 הקובץ היה בש"ח ובלי שדות השער — Masofon2 דחתה אותו ב־Stock.023 ("במסמך יבוא או
// יצוא מטבע המסמך לא יכול להיות זהה למטבע המוביל"), וה־Stock.100 שלפניו בא מ־PRM ישן בתיקיית הממשקים. asExportAtZero לוקח קובץ חו"ל כמו שנבנה
// לפני 24.11 ומשנה בו רק את המחיר — כל שדה אחר באותו מקום ובאותם בתים — כדי שהבדיקות יראו שלא השתנה שום דבר אחר.

/** שורות ה־PRM של השער בתעודת יצוא: השער בכותרת (21), השער בשורה (27), מטבע השערוך (73) והשער שלו (78) — כולן בקובץ */
export const EXPORT_RATE_ROWS = [21, 27, 73, 78];
/** המחיר בתעודת יצוא: 0 בפורמט של שורה 24 */
export const EXPORT_PRICE_TEXT = "     0.000";

type File = { doc: string; prm: string };

export function asExportAtZero(file: File): File {
  const prm = file.prm.split("\r\n");
  const [from, to] = prm[23]!.trim().split(/\s+/).map(Number) as [number, number];
  if (!from || to - from + 1 !== EXPORT_PRICE_TEXT.length) throw new Error(`row 24 is ${prm[23]}`);
  const records = file.doc.split("\r\n");
  const doc = records.map((record) => (record ? `${record.slice(0, from - 1)}${EXPORT_PRICE_TEXT}${record.slice(to)}` : record));
  return { doc: doc.join("\r\n"), prm: file.prm };
}

/** שדה לפי שורת ה־PRM ברשומה (null: השורה לא בקובץ) */
export function fieldAt(file: File, row: number, record = 0): string | null {
  const [from, to] = file.prm.split("\r\n")[row - 1]!.trim().split(/\s+/).map(Number) as [number, number];
  return from ? file.doc.split("\r\n")[record]!.slice(from - 1, to) : null;
}
