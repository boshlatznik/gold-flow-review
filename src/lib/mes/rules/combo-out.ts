/**
 * מה שיוצא מהשטאנץ לכל בן של גיליון (בעלים 4.11: "גיליונות כפול מקומות", "מאשר כמובן זה בדיוק הכוונה"): מה שיש פיזית על המשטח, גם כשזה יותר ממה שהוזמן.
 * • מקומות ברורים (סך המקומות של הבנים = המקומות בגיליון): גיליונות × המקומות של הבן. גם בכמה תאריכים של אותו פריט ("כמו פקע קומבינציה רגילה - לא שונה").
 * • אותו פריט בכמה תאריכים בלי מקומות לשורה: הכלל הזה אין לו על מה לחול. גיליונות × יח׳ במבלט, מתחלק לפי מה שנשאר בכל שורה.
 * • מקומות שלא שויכו: אי אפשר לדעת מהגיליון. לפי היחס בין המשטח למה שבתחנה, בלי עודף.
 * חיתוך לא משנה את הכלל: הוא רק מכפיל את כמות הגיליונות ("מכפיל בצורה עיוורת... לא מפריד פקעות כמו בשטאנץ"). המקומות הם של הגיליון השלם, כמו ביח׳ במבלט של פקע
 * רגילה (rules/hash-balance): אחרי החיתוך כל חלק נושא חלק מהמקומות, ולכן הכמות מחולקת בחיתוך בחזרה לגיליונות שלמים.
 * לא עושה: לא שומר ולא קורא מהמסד. כלל אחד למסך ולשרת.
 */
import { comboShare } from "./pallet-merge";
import { oneItem } from "./release-qty";

export type SheetOut = {
  sheetUps: number;
  sheetCut: number;
  /** הכמות כבר הוכפלה בחיתוך */
  cutDone: boolean;
  /** role: פרטי השורה בהזמנה, ל"אותו פריט" (oneItem) */
  parts: { childQty: number; ups: number; item: string; role?: string }[];
};

function howOf(s: SheetOut): "places" | "oneItem" | "share" {
  if (!(s.sheetUps > 0)) return "share";
  if (s.parts.length > 0 && s.parts.every((p) => p.ups > 0) && s.parts.reduce((n, p) => n + p.ups, 0) === s.sheetUps) return "places";
  return oneItem(s.parts) && s.parts.some((p) => p.childQty > 0) ? "oneItem" : "share";
}

/** כמה יוצא לכל בן מ־sheets גיליונות, כשבתחנה here */
export function unitsOut(s: SheetOut, sheets: number, here: number): number[] {
  const how = howOf(s);
  if (how === "share") return s.parts.map((p) => comboShare(p.childQty, sheets, here));
  const whole = s.cutDone && s.sheetCut > 1 ? sheets / s.sheetCut : sheets;
  if (how === "places") return s.parts.map((p) => Math.round(whole * p.ups));
  const total = Math.round(whole * s.sheetUps);
  const all = s.parts.reduce((n, p) => n + p.childQty, 0);
  const out = s.parts.map((p) => Math.round((total * p.childQty) / all));
  // העיגול לא מאבד יחידות: ההפרש על השורה האחרונה, כמו העודף בתכנון (release-qty)
  out[out.length - 1]! += total - out.reduce((a, b) => a + b, 0);
  return out;
}

/** מה שנשאר בכל בן אחרי משטח של sheets גיליונות, כשבתחנה נשארים left */
export function unitsLeft(s: SheetOut, sheets: number, here: number, left: number): number[] {
  if (howOf(s) === "share") {
    const out = unitsOut(s, sheets, here);
    return s.parts.map((p, i) => Math.max(0, p.childQty - out[i]!));
  }
  return unitsOut(s, left, left);
}
