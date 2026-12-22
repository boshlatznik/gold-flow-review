/**
 * כמות של פקע מהמערכת הישנה אחרי השלבים שכבר נסגרו שם (בעלים 29.10.2026, 245365 — ישנה 191589: "תקלה בהכפלה ... צריך לבדוק
 * האם כל הפקעות לא הוכפלו ביציאה מהשטאנץ - יש גם הכפלה ביציאה מהחיתוך"). בישנה הכמות בגיליונות; בחדשה החיתוך (פ.גיליון > 1)
 * מכפיל ביציאה ממנו, והשטאנץ (שלב הפיצול) הופך גיליונות ליחידות — בסיום השלב (finishStep, api/station.ts). פקע שעברה אותם
 * בישנה לא עברה את הסיום בחדשה, ולכן החשבון נעשה כאן: אותו חשבון, על השלבים שסגורים.
 *
 * לא עושה: לא קורא ולא כותב למסד (src/modules/legacy/server/sync.server.ts — בכל סנכרון; server/units-fix.server.ts — תיקון פקעות שכבר יובאו).
 */
import { convertsToUnits, cutStepOf, splitStepOf } from "@/lib/mes/rules/rework";
import { stepUnit } from "@/lib/mes/rules/qty-unit";

export type UnitsStep = { id: string; centerId: string; seq: number; status: string; split?: boolean; cutMult?: boolean };
export type UnitsJob = {
  qty: number;
  gross: number;
  perSheet: number;
  sheetCut: number;
  /** חלקים בקומבינציה (wo_parts): קומבינציה לא מומרת ליחידות — הבנים כבר ביחידות */
  parts: number;
  qtyInSheets: boolean;
  steps: UnitsStep[];
  /** החיתוך כבר הוכפל (cut_step_id) — לא מכפילים שוב */
  cutApplied?: boolean;
  /** השטאנץ כבר הפך ליחידות בחדשה (תנועת "פיצול ליחידות") — לא מכפילים שוב */
  splitApplied?: boolean;
};
export type UnitsResult = { qty: number; gross: number; cutStepId: string | null; cut: boolean; split: boolean; factor: number };

/** כמה מעל הגיליונות × המקומות עוד נחשב עודף רגיל של העברות (191163: 10,550 מול 10,500) */
export const COMBO_OVER = 1.2;

export type ComboChild = {
  qty: number;
  /** הגיליונות של פקע ה־C */
  sheets: number;
  /** מה שדווח טוב בשטאנץ של ה־C */
  good: number;
  /** המקומות של הבן בגיליון */
  ups: number;
  /** סך המקומות של כל הבנים, ובגיליון עצמו */
  partsUps: number;
  sheetUps: number;
  sheetCut: number;
};

/**
 * בן של גיליון C שהשטאנץ שלו נסגר (בעלים 2.11.2026, 192014C: 5,300 גיליונות, שני תאריכים, ושני הבנים 11,876): מגיליון לא יוצא יותר
 * מהגיליונות × המקומות של הבן. בישנה הכמות של הבן היא סכום ההעברות שלו, אז העברה שגויה אחת (6,600 במקום 600) מנפחת אותה.
 * מחזיר את הכמות הנכונה (הטוב בשטאנץ × המקומות), או null כשאין מה לתקן. לא נוגע כשאי אפשר לדעת: חיתוך, או גיליון עם מקומות שלא שויכו.
 */
export function comboChildUnits(c: ComboChild): number | null {
  if (c.sheetCut > 1 || c.ups < 1 || c.sheets <= 0 || c.partsUps !== c.sheetUps) return null;
  if (c.qty <= Math.round(c.sheets * c.ups * COMBO_OVER)) return null;
  // דיווח חלקי בשטאנץ לא קובע: אז לפי הגיליונות
  const out = c.good >= c.sheets / 2 && c.good <= c.sheets ? c.good : c.sheets;
  return out * c.ups;
}

export function unitsAfterClosed(job: UnitsJob): UnitsResult {
  const perSheet = job.perSheet > 0 ? job.perSheet : 1;
  const sheetCut = Math.max(1, job.sheetCut || 1);
  let qty = job.qty;
  let gross = job.gross || job.qty;
  let perNow = job.cutApplied ? perSheet / sheetCut : perSheet;
  let factor = 1;
  let cutStepId: string | null = null;
  let cut = false;
  const cutStep = cutStepOf(job.steps);
  if (!job.cutApplied && cutStep?.status === "done" && sheetCut > 1 && (job.parts > 0 || stepUnit({ steps: job.steps, perSheet, partCount: job.parts, sheetUps: 0, qtyInSheets: job.qtyInSheets }, cutStep.seq) === "sheets")) {
    qty *= sheetCut;
    gross *= sheetCut;
    factor *= sheetCut;
    perNow = perSheet / sheetCut;
    cutStepId = cutStep.id;
    cut = true;
  }
  let split = false;
  const splitStep = splitStepOf(job.steps);
  if (!job.splitApplied && splitStep?.status === "done" && convertsToUnits(perSheet, job.parts, job.qtyInSheets)) {
    qty = Math.round(qty * perNow);
    gross = Math.round(gross * perNow);
    factor *= perNow;
    split = true;
  }
  return { qty, gross, cutStepId, cut, split, factor };
}
