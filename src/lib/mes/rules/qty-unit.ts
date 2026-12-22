/**
 * באיזו יחידה כמות של פקע בתחנה: גיליונות או יחידות. המקום היחיד שמחליט (הבעלים 2.12.2026, COMB/0066 בשטאנץ:
 * "כמות לייצור 70,200" ו"יתרה לייצור 70,200 יח׳" בתחנה שבה סופרים גיליונות).
 *
 * עד 2.12 היו שני כללים: כרטיס הפקע (jobQtyUnit) אמר "קומבינציה נשארת בגיליונות", ומסך התחנה, התור וטקסט הפחת
 * עברו דרך reportUnit, שבקומבינציה ענה "יחידות" (הוא נכתב לשאלה "האם הכמות מומרת ליחידות בשטאנץ", וקומבינציה לא מומרת:
 * הבנים יוצאים ביחידות). כל תצוגה של כמות בתחנה עוברת עכשיו דרך stepUnit; בדיקה סטטית (scripts/qty-unit-guard.test.mjs)
 * נכשלת על מסך שמחליט יחידה בעצמו.
 *
 * לא עושה: לא ממיר כמויות (המרה בשטאנץ: convertsToUnits ב־rework.ts, station.ts / pallet-api.ts).
 */
import { routeStartsAfterDie, type QtyUnit } from "./move-row";
import { convertsToUnits, splitStepOf } from "./rework";

export type { QtyUnit };

export type UnitStep = { centerId: string; seq: number; split?: boolean };

/** מה שהכלל צריך לדעת על הפקע */
export type UnitJob = {
  steps: UnitStep[];
  /** יח׳ במבלט (orders.per_sheet) */
  perSheet: number;
  /** כמה חלקים לגיליון (wo_parts של הפקע): יותר מ־0 = קומבינציה, או משטח של קומבינציה לפני השטאנץ */
  partCount: number;
  /** מקומות על הגיליון בקומבינציה של פריט אחד (work_orders.sheet_ups) */
  sheetUps: number;
  /** work_orders.qty_in_sheets */
  qtyInSheets: boolean;
  /** חיתוך הגיליון, ואם כבר בוצע (cut_step_id): אחריו כל גיליון הוא חלק, והמקומות של הגיליון מתחלקים ביניהם */
  sheetCut?: number;
  cutDone?: boolean;
};

/** קומבינציה, או משטח שלה שעוד לא יצא מהשטאנץ: גיליון עם מקומות, שמתפצל לבנים רק בשטאנץ */
export const isSheetCombo = (job: Pick<UnitJob, "partCount" | "sheetUps">) => job.partCount > 0 || job.sheetUps > 0;

/**
 * היחידה של כמות שנמצאת / מדווחת בשלב seq: גיליונות עד שלב הפיצול בשטאנץ (כולל), יחידות אחריו.
 * - קומבינציה (גם של כמה פקעות, גם דו־צדדית): גיליונות עד הפיצול. בניתוב שמתחיל אחרי השטאנץ (בן של גיליון) — יחידות.
 * - פקע רגילה שנשמרה בגיליונות עם יותר מיחידה בגיליון: גיליונות עד הפיצול, יחידות אחריו.
 * - כל השאר (יחידה אחת בגיליון, פקע שנפתחה ביחידות, משטח אחרי השטאנץ): יחידות.
 */
export function stepUnit(job: UnitJob, seq: number): QtyUnit {
  const split = splitStepOf(job.steps);
  if (isSheetCombo(job)) {
    if (split) return seq <= split.seq ? "sheets" : "units";
    return routeStartsAfterDie(job.steps) ? "units" : "sheets";
  }
  if (!convertsToUnits(job.perSheet, 0, job.qtyInSheets)) return "units";
  return split && seq <= split.seq ? "sheets" : "units";
}

/**
 * כמה יחידות בגיליון אחד, לשורה המשנית "≈ N יח׳": מקומות של קומבינציה של פריט אחד, אחרת יח׳ במבלט.
 * הבעלים 2.12: "חיתוך לגיליון מכפיל את מספר הגיליונות בצורה עיוורת ביציאה, שטאנץ מפריד את החלקים ביציאה" — אחרי החיתוך
 * הכמות בחלקים, ובכל חלק המקומות ÷ החיתוך (COMB/0066: 70,200 חלקים × 13 ÷ 13 = 70,200 יח׳, לא 912,600)
 */
export function upsOf(job: Pick<UnitJob, "perSheet" | "sheetUps" | "sheetCut" | "cutDone">): number {
  const whole = job.sheetUps > 0 ? job.sheetUps : Math.max(1, job.perSheet || 1);
  const cut = job.cutDone ? Math.max(1, job.sheetCut || 1) : 1;
  return whole / cut;
}

/**
 * כמות לתצוגה: המספר ביחידה שלו, ובגיליונות גם ≈ יחידות (כמו ברשימת השאילתא, #286: "N גיליון" + "≈ units יח׳").
 * בקומבינציה מעורבת (אין sheetUps אחד) אין "≈": לכל בן מספר יחידות אחר.
 */
export function qtyShown(job: UnitJob, seq: number, qty: number): { unit: QtyUnit; qty: number; approxUnits: number | null } {
  const unit = stepUnit(job, seq);
  if (unit !== "sheets") return { unit, qty, approxUnits: null };
  if (job.partCount > 0 && job.sheetUps <= 0) return { unit, qty, approxUnits: null };
  const ups = upsOf(job);
  return { unit, qty, approxUnits: ups > 1 ? Math.round(qty * ups) : null };
}

/** WoDetail (catalog) → UnitJob */
export function unitJobOf(wo: { steps: UnitStep[]; perSheet: number; parts: unknown[]; sheetUps: number; qtyInSheets: boolean; sheetCut?: number; cutStepId?: string | null }): UnitJob {
  return { steps: wo.steps, perSheet: wo.perSheet, partCount: wo.parts.length, sheetUps: wo.sheetUps, qtyInSheets: wo.qtyInSheets, sheetCut: wo.sheetCut, cutDone: Boolean(wo.cutStepId) };
}

/**
 * בדיקת העקביות (/ops, qty-unit-check.server.ts): כמות בתחנת גיליונות × יחידות בגיליון מעל פי כך מהיחידות שתוכננו
 * היא כנראה יחידות שנכתבו כגיליונות. 1.8 ולא 1.5: עד 50% דיווח מעל ההזמנה מותר בתחנה הראשונה, ועוד הפחת בברוטו,
 * וטעות יחידה מכפילה לפחות פי 2 (שני מקומות על הגיליון).
 */
export const UNIT_TOLERANCE = 1.8;
