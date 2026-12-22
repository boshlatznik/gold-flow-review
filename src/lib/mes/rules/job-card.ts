/**
 * כרטיס הפקע בשאילתא (בעלים 2.11.2026: "יש דברים שלא מוצגים ולא בולטים לעין"): החישובים שמאחורי המספרים שבראש הכרטיס.
 * באיזו יחידה כל מספר, כמה זה ביחידה השנייה, מול ההזמנה, כמה זמן בתחנה ועד מתי צריך לספק.
 *
 * לא עושה: לא ניגש למסד. הכרטיס מקבל הכל מהשרת (api/lookup.ts).
 */
import { sheetCount, type WoDetail } from "@/lib/mes/catalog";
import { daysBetweenYmd } from "./dates";
import { qtyUnitAt, routeStartsAfterDie, type QtyUnit } from "./move-row";
import { splitStepOf } from "./rework";

type UnitWo = Pick<WoDetail, "parts" | "sheetUps" | "qtyInSheets" | "perSheet" | "steps">;
type RowWo = Pick<WoDetail, "qtyInSheets" | "steps">;
type ReportRow = { seq: number; good: number; scrap: number; fromOld?: boolean };

/**
 * באיזו יחידה הכמות של הפקע עכשיו. qtyInSheets נשאר דלוק גם אחרי השטאנץ, אז הוא לבדו לא אומר: בשלב הפיצול הכמות נכתבת ביחידות (api/station.ts).
 * סגירה מהתאמה לחשבשבת או סגירה ישנה מסמנת את השטאנץ בלי להמיר, ולכן "אחרי השטאנץ" רק כשיש בו דיווח.
 * קומבינציה נשארת בגיליונות. יחידה אחת בגיליון (גם אחרי חיתוך): המספר אותו מספר, והמילה לפי המקום — כמו בשורות התחנות.
 */
export function jobQtyUnit(wo: UnitWo, stations: ReportRow[]): QtyUnit {
  if (wo.parts.length > 0 || wo.sheetUps > 0) return "sheets";
  const die = splitStepOf(wo.steps);
  const pastDie = die?.status === "done" && stations.some((s) => s.seq === die.seq && (s.good > 0 || s.scrap > 0 || s.fromOld));
  if (wo.perSheet <= 1) {
    if (die) return pastDie ? "units" : "sheets";
    const at = wo.steps.find((s) => s.status === "active");
    if (at) return qtyUnitAt(at.centerId, wo.steps);
  }
  // בן של גיליון (הדבקה ← משלוח): הכמות שלו כבר ביחידות גם כשהסימון דלוק (בעלים 9.11, 180918: 8,010 יח׳ הוצגו "גל׳ ≈24,030 יח׳")
  if (!wo.qtyInSheets || routeStartsAfterDie(wo.steps)) return "units";
  return pastDie ? "units" : "sheets";
}

/**
 * היחידה בשורה של תחנה: אותו כלל של חלון התנועות — עד השטאנץ (כולל) גיליונות, גם ביחידה אחת בגיליון, ואחריו יחידות.
 * משטח או בן בלי גיליונות: הכל יחידות (הכמות כבר אחרי השטאנץ). בלי שטאנץ בניתוב: מה שנשמר בפקע, ואם לא נשמר — לפי התחנה.
 */
export function stationUnit(seq: number, centerId: string, wo: RowWo, kind: string): QtyUnit {
  if ((kind === "pallet" || kind === "child") && !wo.qtyInSheets) return "units";
  const die = splitStepOf(wo.steps);
  if (die) return seq <= die.seq ? "sheets" : "units";
  return wo.qtyInSheets && !routeStartsAfterDie(wo.steps) ? "sheets" : qtyUnitAt(centerId, wo.steps);
}

/** המספר של הפקע בלי המשטחים: 191506/1/1 ← 191506, COMB/0015/2 ← COMB/0015 */
export function jobBase(woNo: string): string {
  const parts = woNo.split("/");
  return parts.slice(0, parts[0] === "COMB" ? 2 : 1).join("/");
}

/** גיליונות ויחידות של הפקע. בקומבינציה אין מספר יחידות אחד (לכל בן שלו). כפל החיתוך כבר בפנים: הכמות גדלה והיחידות במבלט קטנות */
export function jobYield(wo: Pick<WoDetail, "qty" | "sheetUps" | "perSheet">, unit: QtyUnit): { ups: number; sheets: number; units: number | null } {
  const ups = wo.sheetUps > 0 ? wo.sheetUps : Math.max(1, wo.perSheet || 1);
  const sheets = unit === "sheets" ? wo.qty : sheetCount(wo.qty, ups);
  const units = wo.sheetUps > 0 ? null : unit === "sheets" ? Math.round(wo.qty * ups) : wo.qty;
  return { ups, sheets, units };
}

/**
 * כמה מעל / מתחת להזמנה, בפקע פתוחה. הכמות בפקע היא היתרה: מה שכבר יצא בתוויות מיכל חוזר לחשבון.
 * רק בפקע רגילה בלי אב ובלי בנים: משטח, קומבינציה וחלקים הם רק חלק מההזמנה
 */
export function orderGap(
  card: { kind: string; parent: unknown; children: unknown[]; qty: { ordered: number } },
  units: number | null,
  status: string,
): number | null {
  if (status === "done" || status === "cancelled") return null;
  if (card.kind !== "regular" || card.parent || card.children.length || card.qty.ordered <= 0 || units == null) return null;
  // מה שקיבל תווית מיכל כבר בפנים: הוא נשאר בפקע וממשיך איתה
  return units - card.qty.ordered;
}

/** תנועות שלא מזיזות את הפקע מהתחנה: הדפסה חוזרת, עדכון תאריך, סטאפ או דיווח כמות לא מאפסים "שם 2 שע׳" */
const NOT_A_MOVE = new Set(["box", "slip", "reprint", "order", "trait", "due", "mail", "plan", "setup", "start", "qty", "scrap", "merge", "pallet", "clear"]);

/** מתי הפקע הגיעה למקום שבו היא עכשיו. התנועות מגיעות מהחדשה לישנה */
export function lastMoveAt(moves: { kind: string; at: string; undone: boolean; fromParent?: string }[], fallback: string): string {
  return moves.find((m) => !m.undone && !m.fromParent && !NOT_A_MOVE.has(m.kind))?.at ?? fallback;
}

type StationRow = { seq: number; centerId: string; status: string; good: number; scrap: number };

/** פסול לפי יחידה: גיליון ויחידה לא מתחברים למספר אחד */
export function scrapByUnit(stations: StationRow[], wo: RowWo, kind: string): { sheets: number; units: number } {
  const out = { sheets: 0, units: 0 };
  for (const s of stations) out[stationUnit(s.seq, s.centerId, wo, kind)] += s.scrap;
  return out;
}

/** התחנה שממנה בא המספר "יוצרה": האחרונה שהסתיימה עם כמות, כמו בשרת */
export function lastProduced<T extends StationRow>(stations: T[]): T | null {
  return stations.filter((s) => s.status === "done" && s.good > 0).at(-1) ?? null;
}

export function routeProgress(stations: { centerId: string; status: string }[]): { done: number; all: number; next: string } {
  const done = stations.filter((s) => s.status === "done").length;
  const active = stations.findIndex((s) => s.status === "active");
  const next = active >= 0 ? stations[active + 1] : stations.find((s) => s.status === "pending");
  return { done, all: stations.length, next: next?.centerId ?? "" };
}

export type DueState = { kind: "none" } | { kind: "late"; n: number } | { kind: "today" } | { kind: "tomorrow" } | { kind: "soon"; n: number } | { kind: "later"; n: number };

/** ספירה לאחור בימי לוח, לתצוגה בלבד: לא החישוב של התראות האספקה (brief.ts). בלי תאריך, או אחרי שהפקע נגמרה — כלום */
export function dueState(due: string, waiting: boolean, status: string, today: string): DueState {
  if (waiting || !due || status === "done" || status === "cancelled") return { kind: "none" };
  const n = daysBetweenYmd(today, due);
  if (n < 0) return { kind: "late", n: -n };
  if (n === 0) return { kind: "today" };
  if (n === 1) return { kind: "tomorrow" };
  return n <= 3 ? { kind: "soon", n } : { kind: "later", n };
}

/** פקע אב שכל הכמות שלה יצאה למשטחים: לא נגמרה, היא פוצלה (בעלים 5.11). כמה תת־פקעות עוד פתוחות, 0 כשזו לא פקע כזו */
export function openSplit(status: string, children: { kind: string; status: string }[]): number {
  if (status !== "done") return 0;
  return children.filter((c) => c.kind === "pallet" && c.status !== "done" && c.status !== "cancelled").length;
}

type RelRow = { id: string; qty: number; kind: string; itemCode: string; lot: string };
type RelLists<T> = { parent: T | null; copiedFrom: T | null; children: T[]; siblings: T[]; ownParts: T[]; parentPallets: T[] };
export type RelGroupKey = "parent" | "children" | "ownParts" | "siblings" | "parentPallets" | "copiedFrom";
/** שורה ב"קשרים", ומה מוצג בה מעבר למספר, למצב ולכמות */
export type RelShown<T> = { rel: T; kind: boolean; item: boolean; lot: boolean };

/**
 * מה מופיע ב"קשרים" בכרטיס הפקע (בעלים 15.11, 1003350: "מה זה הבלאגן הזה???? מלא מלל שלא רלוונטי").
 * בכרטיס ההוא אותן פקעות הופיעו בשני מקטעים, ועל כל שורה חזרו ה"פרטים" של הפקע עצמה, שתי שורות צהובות.
 *
 * - כל פקע פעם אחת: שורה שכבר הופיעה במקטע קודם לא חוזרת, והפקע של הכרטיס אינה שורה (הכמות שלה בראש הכרטיס, וב־partsHere).
 * - מפקע קשורה מוצג רק מה שמבדיל אותה: מק״ט ו"פרטים" רק כשהם שונים משל הפקע של הכרטיס.
 *   בכרטיס של קומבינציה אין "שלה": היא יושבת על ההזמנה של הבן הראשון. שם הם מוצגים כשהבנים נבדלים בהם זה מזה, גם לבן הראשון.
 * - סוג הפקע רק כשהוא לא מה שכותרת המקטע כבר אומרת: "פקע משטח" תחת "תת־פקעות / משטחים" מיותר.
 * הסך של כל החלקים נשאר, פעם אחת: partsTotal.
 */
export function relationGroups<T extends RelRow>(
  card: RelLists<T> & { kind: string },
  self: { id: string; itemCode: string; lot: string },
): { groups: { key: RelGroupKey; rows: RelShown<T>[] }[]; partsTotal: number; partsHere: number; count: number } {
  const seen = new Set([self.id]);
  const fresh = (rows: T[]) => rows.filter((r) => (seen.has(r.id) ? false : (seen.add(r.id), true)));
  const text = (v: string) => v.trim();
  const comboParent = card.parent?.kind === "combo";
  // מה שהכותרת של המקטע כבר אומרת על השורות שבו. ריק: אין מה שמובן מאליו, והסוג מוצג
  const natural: Record<RelGroupKey, string> = {
    parent: comboParent ? "combo" : "",
    children: card.kind === "combo" ? "combo-child" : "pallet",
    ownParts: "pallet",
    siblings: comboParent ? "combo-child" : "pallet",
    parentPallets: "combo",
    copiedFrom: "",
  };
  const group = (key: RelGroupKey, list: T[]) => {
    const rows = fresh(list);
    const differ = (of: (r: T) => string) => card.kind === "combo" && new Set(rows.map((r) => text(of(r)))).size > 1;
    const items = differ((r) => r.itemCode);
    const lots = differ((r) => r.lot);
    return {
      key,
      rows: rows.map((rel) => ({
        rel,
        kind: rel.kind !== natural[key],
        item: Boolean(text(rel.itemCode)) && (items || text(rel.itemCode) !== text(self.itemCode)),
        lot: Boolean(text(rel.lot)) && (lots || text(rel.lot) !== text(self.lot)),
      })),
    };
  };
  // הסדר שבו המקטעים מוצגים, והוא גם קובע מי "כבר הופיע"
  const groups = [
    group("parent", card.parent ? [card.parent] : []),
    group("children", card.children),
    group("ownParts", card.ownParts),
    group("siblings", card.siblings),
    group("parentPallets", card.parentPallets),
    group("copiedFrom", card.copiedFrom ? [card.copiedFrom] : []),
  ];
  return {
    groups,
    partsTotal: card.ownParts.reduce((n, r) => n + r.qty, 0),
    partsHere: card.ownParts.find((r) => r.id === self.id)?.qty ?? 0,
    count: groups.reduce((n, g) => n + g.rows.length, 0),
  };
}

/**
 * יח׳ במבלט כפי שמסך השחרור מציג: המקומות על הגיליון ÷ החיתוך (18 מקומות, חיתוך 3 = 6). תצוגה בלבד.
 * אותה נוסחה כמו בשדה של מסך השחרור (routes/_app/release.tsx, שם היא מוטבעת: ייבוא של rules/job-card למסך השחרור מפצל chunk חדש
 * והבדיקה של מספר הקבצים בדפדפן נכשלת). הבדיקה בודקת את שתיהן על אותם מספרים.
 */
export function unitsOnDie(places: number, cut: number): number {
  const c = Math.max(1, Math.floor(Number(cut) || 1));
  return Math.max(1, Math.round((Number(places) || 1) / c));
}

/* ───────────── פריסת הגיליון: צבע ומקרא לכל מק״ט (הבעלים 2.12.2026, COMB/0089) ───────────── */
/*
 * צבע לכל מק״ט / פקע בן בפריסת הגיליון, ומקרא עם כמה מקומות יש לכל אחד (הבעלים 2.12.2026, COMB/0089: "המלבנים יחולקו לפי צבעים
 * כל מקט צבע אחר", "כמה יח על הגיליון מכל מקט"). אין כאן נוסחה: המקומות נספרים מהפריסה השמורה (sheet_plan.layout),
 * והצבע לפי סדר ההופעה הראשונה של הסוג בפריסה — אותו סדר בכרטיס ובמתכנן, לכן אותו צבע לאותו פקע בכל מסך.
 * הצבעים: אותה פלטה של מתכנן השיבוץ (slot-plan-panel), רק במקום אחד.
 */

/** צבע לכל פקע במשבצות המקומות */
export const SHEET_TONES = ["bg-action/25 text-title", "bg-run text-run-ink", "bg-wait text-title", "bg-setup text-title", "bg-hold text-hold-ink", "bg-action-tint text-action-ink"];

export type LayoutCell = { slot: number; typeId: string; label: string; qty: number };

export type LegendRow = { typeId: string; label: string; item: string; count: number; tone: number };

/** סוג → מספר צבע, לפי סדר ההופעה הראשונה בפריסה (משבצת ריקה בלי צבע) */
export function toneOfTypes(layout: LayoutCell[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const c of layout) if (c.typeId && !m.has(c.typeId)) m.set(c.typeId, m.size % SHEET_TONES.length);
  return m;
}

/** מקרא: שורה לכל סוג בפריסה — צבע, פקע, מק״ט וכמה מקומות. itemOf: מספר פקע → מק״ט ("" כשלא ידוע) */
export function sheetLegend(layout: LayoutCell[], itemOf: (woNo: string) => string): LegendRow[] {
  const tones = toneOfTypes(layout);
  const rows = new Map<string, LegendRow>();
  for (const c of layout) {
    if (!c.typeId) continue;
    const r = rows.get(c.typeId);
    if (r) r.count += 1;
    else rows.set(c.typeId, { typeId: c.typeId, label: c.label, item: itemOf(c.label), count: 1, tone: tones.get(c.typeId) ?? 0 });
  }
  return [...rows.values()];
}
