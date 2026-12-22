/**
 * מקום אחר בסידור המשלוחים (הבעלים 30.11: "הכתובת צריכה להיות עם עיר. הכתובת תכנס לכתובות מוכרות ללקוח").
 * רחוב ומספר + עיר (חובה) הופכים לכתובת אחת, באותו כתיב תמיד, כדי שאותו מקום לא יישמר פעמיים.
 */
export const MISSING_CITY = "חסרה עיר בכתובת";
export const MISSING_STREET = "חסרים רחוב ומספר";

export function newPlaceAddress(street: string, city: string): { address: string; problem: string } {
  const one = (v: string) => v.replace(/\s+/g, " ").trim().replace(/[,\s]+$/, "");
  const st = one(street);
  const ct = one(city);
  if (!ct) return { address: "", problem: MISSING_CITY };
  if (!st) return { address: "", problem: MISSING_STREET };
  return { address: `${st}, ${ct}`, problem: "" };
}
