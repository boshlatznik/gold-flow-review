/**
 * שורה בחלון התנועות של פקע (בעלים 1.11.2026: "30000 גיליונות — גל׳, לא יח׳"; "כל תנועה תופסת הרבה מקום"): טקסט התנועה
 * מתפרק לחלקים שהחלון מציג בעמודות — מה קרה, בין אילו תחנות, כמה ובאיזו יחידה.
 *
 * לא עושה: לא ניגש למסד ולא מחליט מה מותר לבטל (rules/undo, api/inquiry.ts).
 */
import { splitStepOf } from "./rework";

export type QtyUnit = "sheets" | "units";

/** תחנות שעובדות על גיליונות שלמים. קובע רק כשאין שטאנץ בניתוב, או כשהתחנה לא בניתוב */
const SHEET_CENTERS = new Set(["prepress", "paper", "print", "foil", "uv", "lam", "cut", "die"]);

/** ניתוב בלי שום תחנה של גיליונות (הדבקה, אריזה, משלוח): הפקע מתחילה אחרי השטאנץ, בן של גיליון או משטח */
export const routeStartsAfterDie = (steps: { centerId: string }[]) => steps.length > 0 && !steps.some((s) => SHEET_CENTERS.has(s.centerId));

/**
 * מה נספר בכמות בתחנה: עד השטאנץ (כולל) — גיליונות, גם כשיש יחידה אחת בגיליון; אחריו — יחידות.
 * בלי שטאנץ בניתוב (בן של קומבינציה: הדבקה ואריזה; עבודה בלי חיתוך צורה) — לפי התחנה עצמה.
 */
export function qtyUnitAt<T extends { centerId: string; seq: number; split?: boolean }>(centerId: string, steps: T[]): QtyUnit {
  const die = splitStepOf(steps);
  const step = steps.find((s) => s.centerId === centerId);
  if (die && step) return step.seq <= die.seq ? "sheets" : "units";
  return SHEET_CENTERS.has(centerId) ? "sheets" : "units";
}

/**
 * מה שיצא מהשטאנץ בישנה נספר בגיליונות (190814: 18,500 פחות 2,600 פחת = 15,900 יצאו, ו־15,900 × 6 פחות הפחת בהדבקה = מה שהגיע למשלוח).
 * סך שגדול מכל מה שנפתח הוא לא גיליונות: שם הספירה כבר ביחידות.
 */
export function dieOutInSheets(total: number, perSheet: number, plannedUnits: number): boolean {
  return perSheet > 1 && total * perSheet <= plannedUnits * 1.2;
}

/**
 * היחידה של העברה מהישנה: של התחנה שממנה יצאה הכמות. "פתיחה" היא לא תחנה בניתוב: של התחנה שאליה הגיעה.
 * שטאנץ שאינו בניתוב (בן של קומבינציה), או פקע שלא עוברת ליחידות: כבר יחידות. dieInSheets — dieOutInSheets של הפקע.
 */
export function transferUnit<T extends { centerId: string; seq: number; split?: boolean }>(from: string, to: string, steps: T[], dieInSheets: boolean): QtyUnit {
  if (!from || !steps.some((s) => s.centerId === from)) return qtyUnitAt(to || from, steps);
  if (from === splitStepOf(steps)?.centerId) return dieInSheets ? "sheets" : qtyUnitAt(to || from, steps);
  return qtyUnitAt(from, steps);
}

export type LegacyRow = { what: string; detail: string; from: string; to: string; qty: number | null };

const QTY_PART = /^([\d.,]+)\s*יח׳$/;
const TAG = /^(?:(.+?):\s*)?(סיבת פער|אישור QA):\s*([\s\S]*)$/;

function qtyOf(raw: string | undefined): number | null {
  const n = Number(String(raw ?? "").replace(/,/g, ""));
  return raw && Number.isFinite(n) && n > 0 ? n : null;
}

/** "A → B" או תחנה אחת */
function stationsOf(text: string): { from: string; to: string } {
  const [from = "", to = ""] = text.split("→").map((s) => s.trim());
  return { from, to };
}

/**
 * תנועה מהמערכת הישנה נשמרה כטקסט אחד (src/modules/legacy/server/sync.server.ts). היחידה שבטקסט לא נקראת: הייבוא כותב "יח׳" גם על גיליונות, והטקסט השמור נשאר כך (rules/legacy-moves.ts קורא אותו).
 * "העברה: קדם דפוס → הדפסה · 30000 יח׳" · "בוטל בישנה: פחת · הדפסה · 200 יח׳" · "הדפסה: סיבת פער: 12" · "תחילת ייצור"
 */
export function legacyRow(summary: string): LegacyRow {
  const text = summary.trim();
  const plain: LegacyRow = { what: text, detail: "", from: "", to: "", qty: null };
  const moved = /^העברה:\s*([\s\S]*)$/.exec(text);
  const undone = /^בוטל בישנה:\s*([\s\S]*)$/.exec(text);
  if (moved || undone) {
    const parts = (moved ?? undone)![1]!.split(" · ").map((s) => s.trim());
    const qty = QTY_PART.exec(parts[parts.length - 1] ?? "");
    if (qty) parts.pop();
    if (moved) return { ...plain, what: "העברה", ...stationsOf(parts[0] ?? ""), qty: qtyOf(qty?.[1]) };
    return { ...plain, what: "בוטל בישנה", detail: parts[0] ?? "", ...stationsOf(parts[1] ?? ""), qty: qtyOf(qty?.[1]) };
  }
  const tag = TAG.exec(text);
  if (tag) return { ...plain, what: tag[2]!, detail: tag[3]!.trim(), from: (tag[1] ?? "").trim() };
  return plain;
}

/**
 * תנועה של המערכת: מה שהטקסט מוסיף על שם הסוג, בלי לחזור עליו.
 * "דיווח כמות: טוב 500" → "טוב 500" · "משטח 3 · דווח…" → extra "3", ו"דווח…" · "תחילת ייצור" → כלום.
 */
export function moveDetail(label: string, summary: string): { extra: string; detail: string } {
  const text = summary.trim();
  if (text === label) return { extra: "", detail: "" };
  const rest = text.startsWith(label) ? text.slice(label.length) : "";
  if (!/^[\s:·—–-]/.test(rest)) return { extra: "", detail: text };
  const numbered = /^\s+(\d+)(?:\s+·\s+([\s\S]*))?$/.exec(rest);
  // תוויות מיכל: המספר הוא כמה מדבקות, ואחריו מיד הכמות — ליד השם הם נקראו כמספר אחד ("תוויות מיכל 209000 יח׳").
  // בעלים 16.11: "אמור להראות 20 מדבקות שזה 9000 יח'"
  if (numbered && label === "תוויות מיכל") {
    const more = (numbered[2] ?? "").replace(/^(\d+) יח׳/, (_, q: string) => `${Number(q).toLocaleString("he-IL")} יח׳`);
    return { extra: "", detail: [`${numbered[1]} מדבקות`, more].filter(Boolean).join(" · ") };
  }
  if (numbered) return { extra: numbered[1]!, detail: numbered[2] ?? "" };
  return { extra: "", detail: rest.replace(/^[\s:·—–-]+/, "") };
}

/** טקסט של תנועה לתצוגה, עם היחידה הנכונה: הייבוא מהישנה ומשטחים שנרשמו לפני 1.11.2026 כתבו "יח׳" גם על גיליונות */
export function summaryUnit(summary: string, unit: QtyUnit): string {
  return unit === "sheets" ? summary.replace(/(\d[\d.,]*) יח׳/, "$1 גל׳") : summary;
}
