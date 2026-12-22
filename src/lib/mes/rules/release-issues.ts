/**
 * מה לא בסדר בשורה במסך השחרור — כל בעיה מסומנת על השורה עצמה, עם הפעולה שפותרת אותה (לא רק הודעה קטנה למעלה).
 * חוסם (block): אי אפשר לשחרר / לעבור מסך עד שמטפלים. לידיעה (info): אפשר לשחרר, אבל כדאי לראות.
 * action: save — לשמור את השינוי; route — לקבוע / לתקן תהליך; qty — לתקן כמות / יח׳ במבלט בשורה.
 */
import { comboForUnits, oneItem, type ComboPart } from "./release-qty";
import { CUT_CENTER, SPLIT_CENTER } from "./rework";

export type ReleaseIssueKind = "unsaved" | "noUnits" | "needsSets" | "comboMix" | "noRoute" | "cutNoStation" | "sheetsNoDie" | "notDivisible" | "comboGap";
/** offer oneUnit: יח׳ במבלט בלי שטאנץ — המסך שואל אם להפוך ליחידה אחת בגיליון (הבעלים 15.12, 1003689), לצד "הצג תהליך" להוספת שטאנץ */
export type ReleaseIssue = { kind: ReleaseIssueKind; text: string; action: "save" | "route" | "qty"; level: "block" | "info"; offer?: "oneUnit" };

export type IssueRow = { hasRoute: boolean; centers: string[]; sheetUps: number; parts: ComboPart[]; qtyOrdered: number };
export type IssueEdit = { qty: string; perSheet: string; cut?: string; hint?: string };

const n = (v: number) => v.toLocaleString("he-IL");

export function releaseIssues(row: IssueRow, edit: IssueEdit, unsaved: boolean): ReleaseIssue[] {
  const out: ReleaseIssue[] = [];
  const perSheet = Math.max(0, Math.round(Number(edit.perSheet) || 0));
  const cut = Math.max(1, Math.floor(Number(edit.cut) || 1));
  const combo = row.parts.length > 0;
  if (unsaved) out.push({ kind: "unsaved", text: "לא נשמר — שינוי בכמות / יח׳ במבלט / חיתוך. לוחצים שמור", action: "save", level: "block" });
  // פקע מאוחדת בלי יח׳ במבלט (פריט אחד, איחוד בלי העתקה) — קובעים לפני שחרור
  if (combo && perSheet === 0) out.push({ kind: "noUnits", text: "יח׳ במבלט לא נקבעו — מעתיקים מפקע או מזינים בשדה", action: "qty", level: "block" });
  // כמה סוגים, ולחלקים עוד אין מקומות (הועתקו המקומות של המקור): משבצים לסטים לפני שחרור
  if (combo && !oneItem(row.parts) && row.parts.every((p) => !(p.ups > 0)))
    out.push({ kind: "needsSets", text: `${n(row.parts.length)} פקעות על ${n(perSheet)} מקומות — משבצים לסטים (שיבוץ לפי מקומות)`, action: "qty", level: "block" });
  if (edit.hint) out.push({ kind: "comboMix", text: edit.hint, action: "qty", level: "block" });
  if (!row.hasRoute) {
    out.push({ kind: "noRoute", text: "בלי תהליך — אי אפשר לשחרר. קובעים תהליך", action: "route", level: "block" });
  } else {
    if (cut > 1 && !row.centers.includes(CUT_CENTER)) {
      out.push({ kind: "cutNoStation", text: `חיתוך ×${n(cut)} בלי חיתוך גיליוטינה בתהליך — אי אפשר לשחרר. מוסיפים חיתוך לתהליך`, action: "route", level: "block" });
    }
    if ((combo || perSheet > 1) && !row.centers.includes(SPLIT_CENTER)) {
      out.push({
        kind: "sheetsNoDie",
        text: combo ? "פקע מאוחדת בלי שטאנץ בתהליך — אי אפשר לשחרר. מוסיפים שטאנץ" : `${n(perSheet)} יח׳ במבלט בלי שטאנץ בתהליך — אי אפשר לשחרר. מוסיפים שטאנץ`,
        action: "route",
        level: "block",
        // פקע רגילה בלי חיתוך: בלי שטאנץ הגיליון הוא היחידה — אפשר להפוך ליחידה אחת (releaseOneUnit)
        ...(!combo && row.sheetUps === 0 && cut === 1 && !unsaved ? { offer: "oneUnit" as const } : {}),
      });
    }
  }
  if (combo && !edit.hint && perSheet > 0 && row.parts.some((p) => p.ups > 0)) {
    const r = comboForUnits(row.parts, perSheet, Number(edit.qty) || 0);
    if (r.ok) {
      const gaps = row.parts
        .map((p, i) => ({ label: p.label, excess: r.excess[i]!, leftover: r.leftover[i]! }))
        .filter((g) => g.excess > 0 || g.leftover > 0)
        .map((g) => (g.excess > 0 ? `${g.label} עודף ${n(g.excess)}` : `${g.label} חסר ${n(g.leftover)}`));
      if (gaps.length) out.push({ kind: "comboGap", text: `פער מול ההזמנה: ${gaps.join(" · ")}`, action: "qty", level: "info" });
    }
  } else if (!combo && row.sheetUps === 0 && perSheet > 1 && row.qtyOrdered > 0 && row.qtyOrdered % perSheet !== 0) {
    const excess = Math.ceil(row.qtyOrdered / perSheet) * perSheet - row.qtyOrdered;
    out.push({ kind: "notDivisible", text: `${n(row.qtyOrdered)} לא מתחלק ב־${n(perSheet)} יח׳ במבלט — ייצא עודף ${n(excess)}`, action: "qty", level: "info" });
  }
  return out;
}
