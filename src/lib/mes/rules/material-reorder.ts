/**
 * הזמנה חוזרת של העובד מרשימת התחנה (בעלים 30.11: "לעובד צריך להיות דף הזמנה חוזרת נוח, משופר"):
 * מה שהוא עצמו ביקש לאחרונה קודם, אחר כך מה שהתחנה ביקשה, ובסוף השאר לפי שם. חיפוש לפי שם או מק"ט, בכל כתיב.
 * בלי מסד: הרשימה כבר בדפדפן, והסינון בה (עקרונות הביצועים, 7.11).
 */
export type ReorderRow = { name: string; itemKey: string; lastAt: string; mineAt: string };

/** שלי לאחרונה → של התחנה לאחרונה → השאר לפי שם */
export function workerOrder<T extends ReorderRow>(rows: T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      Number(!a.mineAt) - Number(!b.mineAt) ||
      b.mineAt.localeCompare(a.mineAt) ||
      Number(!a.lastAt) - Number(!b.lastAt) ||
      b.lastAt.localeCompare(a.lastAt) ||
      a.name.localeCompare(b.name, "he"),
  );
}

/** אותיות וספרות בלבד, בלי ניקוד, גרשיים ורווחים: "מק״ט MIT-429" = "מקטmit429" */
const flat = (s: string) =>
  String(s ?? "")
    .normalize("NFKD")
    .replace(/[֑-ׇ]/g, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");

/** כל מילה בחיפוש נמצאת בשם או במק"ט. חיפוש ריק: הכול */
export function searchRows<T extends ReorderRow>(rows: T[], query: string): T[] {
  const words = String(query ?? "")
    .split(/\s+/)
    .map(flat)
    .filter(Boolean);
  if (!words.length) return rows;
  return rows.filter((r) => {
    const hay = `${flat(r.name)} ${flat(r.itemKey)}`;
    return words.every((w) => hay.includes(w));
  });
}
