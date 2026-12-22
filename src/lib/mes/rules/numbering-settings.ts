/**
 * מספור לפי מפעל (CTO 9.12.2026): הסדרות שמפעל יכול להתחיל ממספר שלו, התחילית של המק״ט, התצוגה המקדימה ("התעודה הבאה: 26/M00412")
 * והבדיקות שמונה אף פעם לא יורד מתחת למה שכבר קיים. טהור: בלי מסד, בלי קלט/פלט (api/numbering-settings.ts קורא ומחשב את הרצפות).
 *
 * לא עושה: לא משנה את התחילית של תעודות המשלוח (M / P / A) — היא נקראת בקוד שמזהה תעודות ובמספר האסמכתא בחשבשבת.
 */
import { CURRENT_FORMAT, formatNumber, type NumberFormat } from "./numbering-format";

export const NUMBERING_SERIES = ["order", "job", "note", "noteEn", "noteAux", "item"] as const;
export type NumberingSeries = (typeof NUMBERING_SERIES)[number];

export function isNumberingSeries(v: unknown): v is NumberingSeries {
  return typeof v === "string" && (NUMBERING_SERIES as readonly string[]).includes(v);
}

/** התחילית הקבועה של תעודות המשלוח לכל סדרה */
export const NOTE_LETTER: Record<"note" | "noteEn" | "noteAux", "M" | "P" | "A"> = { note: "M", noteEn: "P", noteAux: "A" };

/** הערך הגבוה ביותר שמותר לכל סדרה: חמש ספרות במספר שמודפס, תשע לפקע */
export const SERIES_MAX: Record<NumberingSeries, number> = { order: 99999, job: 999_999_999, note: 99999, noteEn: 99999, noteAux: 99999, item: 99999 };


/** המספר המבוקש מול הרצפה (הגבוה שקיים + 1) ומול התקרה. "" אם תקין */
export function numberProblem(series: NumberingSeries, next: number, floor: number): "" | "whole" | "below" | "above" {
  if (!Number.isInteger(next) || next < 1) return "whole";
  if (next < floor) return "below";
  if (next > SERIES_MAX[series]) return "above";
  return "";
}

const yy = (year: number) => String(year % 100).padStart(2, "0");

/** מה יהיה המספר הבא, כמו שהוא נשמר: 26/00012 · 245353 · 26/M00412 · GL-00012 */
export function previewNumber(series: NumberingSeries, next: number, year: number, fmt?: NumberFormat): string {
  const n = Math.max(1, Math.trunc(next));
  switch (series) {
    case "order":
      return `${yy(year)}/${String(n).padStart(5, "0")}`;
    case "job":
      return String(n);
    case "item":
      return formatNumber(fmt ?? CURRENT_FORMAT.item, n, year);
    default:
      return `${yy(year)}/${NOTE_LETTER[series]}${String(n).padStart(5, "0")}`;
  }
}

/** כמו שהתעודה מוצגת על המסך: M00412/26 */
export function previewShown(stored: string): string {
  const m = /^(\d{2})\/([A-Z]\d+)$/.exec(stored);
  return m ? `${m[2]}/${m[1]}` : stored;
}

/**
 * מספר מוצע מנתוני חשבשבת שנקלטו (מספרי תעודה של מסמכי H): אסמכתא בחשבשבת היא שנה + מונה (2600412 = 26 ואז 412).
 * לוקחים את הגבוה בשנה הנוכחית ומציעים את הבא אחריו. בלי מספרים בשנה הנוכחית — אין הצעה.
 */
export function suggestNoteFromHash(hashNos: string[], year: number): number | null {
  const prefix = yy(year);
  let top = 0;
  for (const raw of hashNos) {
    const digits = String(raw ?? "").replace(/\D/g, "");
    if (digits.length < 6 || digits.length > 9 || !digits.startsWith(prefix)) continue;
    const rest = digits.slice(2);
    // 26 + 1 + 00012 = Packing List, 26 + 2 + … = חיוב עזר: לא סדרה M
    if (rest.length >= 6 && /^[12]/.test(rest)) continue;
    top = Math.max(top, Number(rest));
  }
  return top > 0 ? top + 1 : null;
}
