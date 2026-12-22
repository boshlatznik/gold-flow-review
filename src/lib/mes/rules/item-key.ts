/**
 * אותו מק״ט בכתיב אחר (בעלים 1.11.2026: "אותם מקטים נפתחו בשני מקומות שונים ... תבנה מערכת זיהוי שמבינה שהמקטים הם עבודות חוזרות").
 *
 * custr: בהזמנת הרכש כתוב בתיאור "IM#255016" ובשורה מתחתיו "PCX# 255016-524509". GOLD FLOW שומר 255016-524509 (rules/custr.ts).
 * במערכת הישנה ובחשבשבת אותו פריט הוא IM#255016/524509, ולפעמים רק IM#254994. לכן פקע מהישנה לא זוהתה כעבודה חוזרת.
 *
 * כלל לכל הלקוחות: בלי הקידומת IM# / PCX#, בלי הבדלי אותיות, רווחים, מקפים ולוכסנים (כמו items.code_key).
 * מספר IM בלבד הוא אותו פריט כמו זוג שמתחיל בו. שני זוגות עם אותו מספר ראשון וסיומת שונה — לא: זו גרסה אחרת.
 */

const LABEL = /(?:^|\s)(?:IM|PCX)#\s*/gi;
const PAIR = /^(?:(?:IM|PCX)#\s*)?(\d{5,7})\s*[-/]\s*(\d{5,7})$/i;
const IM_ONLY = /^IM#\s*(\d{5,7})$/i;
/** קצר מזה: רק התאמה מדויקת. "1/2" ו"12" הם לא אותו מק״ט */
const MIN_KEY = 4;

/** המפתח שלפיו משווים: 255016524509 */
export function itemKey(code: string): string {
  return String(code ?? "")
    .replace(LABEL, " ")
    .toLowerCase()
    .replace(/[^a-z0-9א-ת]/g, "");
}

/** אותו פריט? גם כשהמק״טים נכתבו אחרת */
export function sameItem(a: string, b: string): boolean {
  if (a === b) return Boolean(a);
  const ka = itemKey(a);
  const kb = itemKey(b);
  if (ka.length >= MIN_KEY && ka === kb) return true;
  const imA = IM_ONLY.exec(a.trim())?.[1];
  const imB = IM_ONLY.exec(b.trim())?.[1];
  if (imA) return PAIR.exec(b.trim())?.[1] === imA;
  if (imB) return PAIR.exec(a.trim())?.[1] === imB;
  return false;
}

/** חיפוש מהיר ברשימה ארוכה של מק״טים, באותו כלל של sameItem */
export function itemIndex(codes: Iterable<string>): { has: (code: string) => boolean } {
  const exact = new Set<string>();
  const keys = new Set<string>();
  const firstOfPair = new Set<string>();
  const imOnly = new Set<string>();
  for (const code of codes) {
    if (!code) continue;
    const c = code.trim();
    exact.add(c);
    const k = itemKey(c);
    if (k.length >= MIN_KEY) keys.add(k);
    const pair = PAIR.exec(c);
    if (pair) firstOfPair.add(pair[1]!);
    const im = IM_ONLY.exec(c);
    if (im) imOnly.add(im[1]!);
  }
  return {
    has(code: string) {
      const c = String(code ?? "").trim();
      if (!c) return false;
      if (exact.has(c)) return true;
      const k = itemKey(c);
      if (k.length >= MIN_KEY && keys.has(k)) return true;
      const pair = PAIR.exec(c);
      if (pair && imOnly.has(pair[1]!)) return true;
      const im = IM_ONLY.exec(c);
      return Boolean(im && firstOfPair.has(im[1]!));
    },
  };
}

/**
 * אותו כלל בשאילתה. key — להשוואה למפתח של כל שורה. looseKey + needsIm — מספר IM מול זוג:
 * הזמנה 254994-524464 מוצאת שורה IM#254994 (רק עם IM#). הזמנה IM#254994 מוצאת כל זוג שמתחיל בו.
 */
export function itemMatch(code: string): { key: string; looseKey: string; needsIm: boolean } {
  const c = String(code ?? "").trim();
  const k = itemKey(c);
  const pair = PAIR.exec(c);
  if (pair) return { key: k, looseKey: `^${pair[1]}$`, needsIm: true };
  const im = IM_ONLY.exec(c);
  if (im) return { key: k, looseKey: `^${im[1]}[0-9]{5,7}$`, needsIm: false };
  return { key: k.length >= MIN_KEY ? k : "", looseKey: "", needsIm: false };
}
