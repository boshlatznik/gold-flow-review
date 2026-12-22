/**
 * "איפה הכל עכשיו" בראש השאילתא (הבעלים 7.12, פקע 1003353: "זו אותה פקע. אני רוצה לראות איפה הכל עכשיו").
 *
 * כאן הכללים בלבד: מכל חבר במשפחה של הפקע (הראשית, התת־פקעות והמשטחים, האיחוד והחלקים שלו — מה ש־buildJobFlow כבר אוסף)
 * מחליטים אם הוא חי ואיפה הוא: בתחנה, ממתין למשלוח, אצל ספק, בתעודה. מה שהסתיים, התאפס או נמסר מתקפל לשורה אחת.
 * השרת (api/where-now.ts) אוסף את העובדות; הציור: components/where-now.tsx. לא ניגש למסד ולא משנה כלום.
 */
import type { FlowNote } from "./job-flow";
import { byWoNo, noteSigned } from "./job-flow";

export type WhereUnit = "sheets" | "units";

/** חבר במשפחה, כמו שהשרת אוסף אותו */
export type WhereMember = {
  id: string;
  woNo: string;
  /** הכמות שבפקע עכשיו (qty + boxed_here); במשטח — הכמות שלו */
  qty: number;
  status: string;
  /** התחנה הפעילה ("ship" = ממתין למשלוח); ריק כשאין */
  station: string;
  unit: WhereUnit;
  note: FlowNote | null;
  /** אצל ספק: שם הספק והכמות שעוד שם. null = לא */
  ext: { partner: string; qty: number } | null;
  since: string;
  by: string;
};

export type WherePlace = "station" | "ship" | "supplier" | "note" | "release";

export type WherePiece = {
  id: string;
  woNo: string;
  place: WherePlace;
  /** התחנה (place = station) */
  center: string;
  /** התעודה (place = note) */
  docNo: string;
  /** הספק (place = supplier) */
  partner: string;
  qty: number;
  unit: WhereUnit;
  since: string;
  by: string;
};

export type WhereDone = { id: string; woNo: string; how: "done" | "zero" | "signed"; docNo: string };

export type WhereTotals = {
  ordered: number;
  produced: number;
  /** בתחנות, לפי יחידה: גיליונות ויחידות לא מחברים */
  atStations: { sheets: number; units: number };
  waiting: number;
  atSupplier: number;
  inNotes: number;
  shipped: number;
};

export type WhereNow = { live: WherePiece[]; done: WhereDone[]; totals: WhereTotals };

/** איפה חבר אחד: חי (ומקומו) או הסתיים (ואיך) */
export function memberPlace(m: WhereMember): { live: WherePiece } | { done: WhereDone } | null {
  if (m.status === "cancelled") return null;
  const base = { id: m.id, woNo: m.woNo, center: "", docNo: "", partner: "", qty: m.qty, unit: m.unit, since: m.since, by: m.by };
  if (m.note && noteSigned(m.note)) return { done: { id: m.id, woNo: m.woNo, how: "signed", docNo: m.note.docNo } };
  if (m.ext && m.ext.qty > 0) return { live: { ...base, place: "supplier", partner: m.ext.partner, qty: m.ext.qty, unit: "units" } };
  if (m.note && m.note.status !== "draft") return { live: { ...base, place: "note", docNo: m.note.docNo, unit: "units" } };
  if (m.qty <= 0) return { done: { id: m.id, woNo: m.woNo, how: m.status === "done" ? "done" : "zero", docNo: "" } };
  if (m.status === "draft") return { live: { ...base, place: "release" } };
  if (m.station === "ship") return { live: { ...base, place: "ship", unit: "units" } };
  if (m.station) return { live: { ...base, place: "station", center: m.station } };
  return { done: { id: m.id, woNo: m.woNo, how: m.status === "done" ? "done" : "zero", docNo: "" } };
}

/**
 * המשפחה כולה: החלקים החיים (לפי המקום — תחנות, ממתין למשלוח, אצל ספק, בתעודה — ובתוך כל אחד לפי המספר), מה שהסתיים, והסיכום.
 * אותה תשובה מכל חבר שפותחים: הכלל לא יודע מי נפתח.
 */
export function whereNow(members: WhereMember[], facts: { ordered: number; produced: number; shipped: number }): WhereNow {
  const order: Record<WherePlace, number> = { release: 0, station: 1, supplier: 2, ship: 3, note: 4 };
  const live: WherePiece[] = [];
  const done: WhereDone[] = [];
  const seen = new Set<string>();
  for (const m of members) {
    if (seen.has(m.id)) continue;
    seen.add(m.id);
    const p = memberPlace(m);
    if (!p) continue;
    if ("live" in p) live.push(p.live);
    else done.push(p.done);
  }
  live.sort((a, b) => order[a.place] - order[b.place] || byWoNo(a.woNo, b.woNo));
  done.sort((a, b) => byWoNo(a.woNo, b.woNo));
  const sum = (xs: WherePiece[]) => xs.reduce((n, p) => n + p.qty, 0);
  const atStations = live.filter((p) => p.place === "station" || p.place === "release");
  return {
    live,
    done,
    totals: {
      ordered: facts.ordered,
      produced: facts.produced,
      atStations: { sheets: sum(atStations.filter((p) => p.unit === "sheets")), units: sum(atStations.filter((p) => p.unit === "units")) },
      waiting: sum(live.filter((p) => p.place === "ship")),
      atSupplier: sum(live.filter((p) => p.place === "supplier")),
      inNotes: sum(live.filter((p) => p.place === "note")),
      shipped: facts.shipped,
    },
  };
}
