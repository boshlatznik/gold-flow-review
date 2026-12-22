/**
 * כרטיס "פקעות על אותו גיליון" במסך השחרור (בעלים 14.12.2026: "כל המידע המלא יכול להיות בהמשך וגלוי").
 * התיאור המלא מוצג בגלוי בהמשך השורה של כל פקע — בלי תיבה מקופלת נפרדת.
 * כאן: מה מוצג כשורת תיאור מלא — לא כשהוא ריק, ולא כשהוא חוזר על מה שכבר כתוב בשורה (פרטים / מק״ט).
 */
export type GilionFullInput = {
  description: string;
  details: string;
  itemCode: string;
};

const norm = (text: string) => text.replace(/\s+/g, " ").trim();

/** התיאור המלא להצגה מתחת לשורה, או "" כשאין מה להוסיף */
export function gilionFullText(mate: GilionFullInput): string {
  const full = norm(mate.description);
  if (!full) return "";
  if (full === norm(mate.details) || full === norm(mate.itemCode)) return "";
  return full;
}
