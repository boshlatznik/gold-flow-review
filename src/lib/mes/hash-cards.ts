/**
 * כרטיסים חדשים לחשבשבת (בעלים 30.10.2026: "שים לב שהחשבשבת צריכה לקלוט לקוחות חדשים \ פריטים חדשים"):
 * • HESHIN.DAT + HESHIN.PRM — כרטיסי חשבון (לקוחות). מפתח בטווח 10000–19999, ממשיך מהמספר האחרון בחשבשבת (בעלים 30.10).
 * • ITEMIN.DAT + ITEMIN.PRM — פריטים. מפתח הפריט = המק״ט בהזמנה; המבלט עובר בתנועה כמפתח חליפי (IMOVEIN שורה 31).
 * המפרט של H-ERP: "כרטיסי חשבון - יבוא מקובץ טקסט" (heshin) ו"פריטים - יבוא מקובץ טקסט" (itemin). כמו ב־IMOVEIN: שורה 1 ב־PRM
 * היא אורך הרשומה, ושאר השורות — מיקום התחלה ומיקום סוף של כל שדה (שדה שלא נשלח: "0  0"). קידוד Windows-1255 בהורדה.
 */

import { fit, num } from "./hashavshevet";
import { HESHIN as H, ITEMIN as I } from "./rules/hash-limits";
import { validIsraeliId } from "./rules/customer-intake";

type Slot = { row: number; len: number; text: string };

/**
 * מספר שורות ה־PRM לפי התבניות הרשמיות של H-ERP (downloads.h-erp.co.il/files/prm): ITEMIN 77, HESHIN 85 (84 שורות CRLF + שורה 85 "סוג תוכנת אשראי", מהדורה 2022, בלי CRLF בסוף — wc -l מראה 84), IMOVEIN 87 (86 CRLF). עד 23.11 שלחנו 66 ו־69 —
 * קצרות מהתבנית, ו־Masofon2 לא קלטה אף כרטיס (רק IMOVEIN, ששלנו בן 87 שורות כמו התבנית, עבד): "Itemin.prm קובץ לא קיים 4" ברשומה, בכל ריצה.
 * שורה שאין לנו שדה בשבילה: "0  0".
 */
export const ITEMIN_PRM_ROWS = 77;
export const HESHIN_PRM_ROWS = 85;

/**
 * קובץ ממשק בגודל קבוע. ה־PRM נבנה ממבנה קבוע (layout: אותם שדות באותו סדר, אורכים קבועים), לא מהרשומה הראשונה — כך גם רשימה ריקה (יום בלי לקוח או
 * פריט חדש) מקבלת את אורך הרשומה ואת מיקומי השדות, ושורה 1 היא לעולם לא "0" ("Heshin.prm 25", וההתראה הכוזבת על PRM חסר). כמו buildHashMove([]).
 * אורך הרשומה בשורה 1 לא כולל CRLF — כמו ב־IMOVEIN, שעובד.
 */
export function fixedFile(records: Slot[][], prmRows: number, layout: Slot[]): { dat: string; prm: string } {
  const prm = Array.from({ length: prmRows }, () => "0  0");
  let pos = 1;
  for (const field of layout) {
    prm[field.row - 1] = `${pos} ${pos + field.len - 1}`;
    pos += field.len;
  }
  prm[0] = String(pos - 1);
  const dat = records.map((slots) => slots.map((s) => s.text).join(""));
  return { dat: dat.length ? `${dat.join("\r\n")}\r\n` : "", prm: `${prm.join("\r\n")}\r\n` };
}

export type HashAccountCard = {
  key: string;
  name: string;
  /** קוד מיון: 100 = לקוחות */
  sortCode: number;
  phone: string;
  address: string;
  city: string;
  /** מספר הסוכן בחשבשבת; 0 = בלי */
  agent: number;
  /** ח.פ. / עוסק מורשה — ספרות בלבד */
  taxId: string;
  email: string;
};

const BLANK_ACCOUNT: HashAccountCard = { key: "", name: "", sortCode: 0, phone: "", address: "", city: "", agent: 0, taxId: "", email: "" };

/** HESHIN (85 שורות): שורות 2 מפתח, 3 שם, 4 קוד מיון, 6 טלפון, 7 כתובת, 9 עיר, 27 סוכן, 30 עוסק מורשה, 38 דוא״ל, 64 ת.ז./ח.פ. */
export function buildHashAccounts(cards: HashAccountCard[]): { dat: string; prm: string } {
  const slots = (c: HashAccountCard): Slot[] => {
    const tax = c.taxId.replace(/\D/g, "");
    return [
      { ...H.key, text: fit(c.key, H.key.len, "left") },
      { ...H.name, text: fit(c.name, H.name.len, "left") },
      { ...H.sortCode, text: num(c.sortCode, H.sortCode.len) },
      { ...H.phone, text: fit(c.phone, H.phone.len, "left") },
      { ...H.address, text: fit(c.address, H.address.len, "left") },
      { ...H.city, text: fit(c.city, H.city.len, "left") },
      { ...H.agent, text: num(c.agent, H.agent.len) },
      // עוסק מורשה: רק מספר זהות ישראלי (9 ספרות, ספרת ביקורת). ח.פ. ארוך יותר, מספר מע"מ זר — רק בשדה ת.ז./ח.פ. (CTO 24.11; hash-fit מעיר)
      { ...H.vatNo, text: tax.length === 9 && validIsraeliId(tax) ? tax : num(0, H.vatNo.len) },
      { ...H.email, text: fit(c.email, H.email.len, "left") },
      // ת.ז./ח.פ.: עד 11 ספרות. ארוך יותר לא נחתך לחצי מספר: ריק (hash-fit מעיר)
      { ...H.taxId, text: fit(tax.length <= H.taxId.len ? tax : "", H.taxId.len, "left") },
    ];
  };
  return fixedFile(cards.map(slots), HESHIN_PRM_ROWS, slots(BLANK_ACCOUNT));
}

export type HashItemCard = {
  key: string;
  name: string;
  /** קוד מיון הפריט בחשבשבת */
  sortCode: number;
  unit: string;
};

const BLANK_ITEM: HashItemCard = { key: "", name: "", sortCode: 0, unit: "" };

/** ITEMIN (77 שורות): שורות 2 מפתח פריט, 3 שם פריט, 5 קוד מיון, 7 יחידת מידה */
export function buildHashItems(items: HashItemCard[]): { dat: string; prm: string } {
  const slots = (i: HashItemCard): Slot[] => [
    { ...I.key, text: fit(i.key, I.key.len, "left") },
    { ...I.name, text: fit(i.name, I.name.len, "left") },
    { ...I.sortCode, text: num(i.sortCode, I.sortCode.len) },
    { ...I.unit, text: fit(i.unit, I.unit.len, "left") },
  ];
  return fixedFile(items.map(slots), ITEMIN_PRM_ROWS, slots(BLANK_ITEM));
}

/**
 * המפתח הבא ללקוח חדש (בעלים 30.10: "לקוחות בין 10000-19999 — תבדוק מספר אחרון בחשבשבת ותוסיף"; the owner 14.12: ממשיכים את הרצף של
 * המשרד): אחרי סוף הרצף הגבוה ביותר בטווח (בחשבשבת או בכרטיס כאן), בלי לחזור על מספר שכבר בשימוש. null — הטווח מלא.
 */
export function nextAccountKeys(used: Iterable<string>, count: number, from = 10000, to = 19999): string[] | null {
  const taken = new Set<number>();
  let max = from - 1;
  for (const k of used) {
    const n = Number(String(k).trim());
    if (Number.isInteger(n) && n >= from && n <= to) {
      taken.add(n);
      if (n > max) max = n;
    }
  }
  const after = (start: number) => {
    const out: string[] = [];
    for (let n = start; n <= to && out.length < count; n++) if (!taken.has(n)) out.push(String(n));
    return out;
  };
  // the owner 14.12 (כרטיס: "הבא אחרי הלקוח האחרון (12237)"): ממשיכים את הרצף של המשרד — סוף הרצף הגבוה ביותר (שלושה מספרים תפוסים ברציפות
  // לפחות) שהמספר שאחריו פנוי. מספר בודד גבוה (16000, 19999, 15000 ב־OT2016) לא קובע; בלי רצף כזה — הכלל הקודם
  const runEnds = [...taken].filter((n) => taken.has(n - 1) && taken.has(n - 2) && n + 1 <= to && !taken.has(n + 1)).sort((a, b) => b - a);
  for (const end of runEnds) {
    const next = after(end + 1);
    if (next.length === count) return next;
  }
  const out = after(max + 1);
  if (out.length === count) return out;
  // סוף הטווח תפוס (the owner 13.12, M00441: מפתח שמור בסוף הטווח, למשל 19999, והשרת נפל בכל ריצה): המספר הבא אחרי האחרון ברצף —
  // המפתח הגבוה ביותר שהמספר שאחריו פנוי, וממנו והלאה בלי לחזור על מספר תפוס. null רק כשבאמת אין מספיק מספרים פנויים בטווח
  const tops = [...taken].sort((a, b) => b - a);
  for (const top of tops) {
    if (top + 1 > to || taken.has(top + 1)) continue;
    const next = after(top + 1);
    if (next.length === count) return next;
  }
  const any = after(from);
  return any.length === count ? any : null;
}
