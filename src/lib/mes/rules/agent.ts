/**
 * דף התמחור לסוכן שטח (בעלים, 22.10.2026: "כלי שמחובר לserver והוא מתמחר אוטומטית לאחר תמונה ובחירת חומר גלם לרשימת
 * גימורים וכמויות… דף שאינו מוביל לשאר המערכת. למי שיש לינק יכול לתמחר לעצמו") — כללים טהורים, לדפדפן ולשרת.
 *
 * • הזרימה (סקיצה א׳ — צעד אחר צעד): צילום → חומר וגימורים → מחיר לכל כמות.
 * • "כל המנגנון נשען על ניהול המחירים שיש באתר": המחיר = calcQuote עם המחירון של המפעל (ניהול → מחירון) + המרווח של
 *   הקישור ("מוצג עם +10% כרגע"). הגימורים עם "בחירות" במחירון (סוגי למינציה, UV רגיל / מוגבה, גודל ההטבעה) מוצגים
 *   כבחירה — בדיוק מה שהוגדר שם; בלי בחירות — מתג אחד במחיר התחנה.
 * • ההדבקה וסוגה — מהצילום (הסגנון → GLUE_BY_STYLE), לא שאלה לסוכן.
 * • מספר צבעים; פנטונים יקרים יותר — כשהמנוע יתמחר פנטון (pantones), עד אז השדה סגור.
 * • מהשרת לסוכן יוצאים רק כמות, מחיר ליחידה וסה״כ — לא עלויות, לא מחירון, לא מרווח.
 */
import { calcQuote, emptyQuote, requiredSteps, salesFromMargin, STEPS, type PriceBook, type QuoteInput, type StepId } from "@/lib/mes/quote";
import { isAddonStep } from "./quote-doc";
import { GLUE_BY_STYLE, type BlankDescription, type BoardMaterial, type GenParams } from "./die-layout";
import { escapeHtml } from "@/lib/html-escape";

/** הגבלה יומית לכל קישור: זיהוי מתמונה עולה כסף בכל קריאה; חישובי מחיר — זולים; בקשות להצעה — מעט */
export const AGENT_LIMITS = { photo: 40, price: 600, request: 20 } as const;
export type AgentUse = keyof typeof AGENT_LIMITS;
/** מרווח ברירת המחדל לקישור חדש (בעלים, 22.10: "מוצג עם +10% כרגע") */
export const AGENT_DEFAULT_MARGIN = 10;
/**
 * הגיליונות לבחירה האוטומטית (ס״מ; בעלים, 22.10.2026: "60/90 45/60 · 72/102 36/102 51/72 36/51 · 60/102 60/51 ·
 * 72/90 36/90 72/45"). לכל כמות נבחר הגיליון הזול ליחידה מבין אלה שנותנים לפחות MIN_RUN_SHEETS גיליונות בריצה
 * ("שלא יהיה פחות מ 1000 ריצות"); אף אחד לא מגיע — זה שנותן הכי הרבה גיליונות.
 */
export const AGENT_SHEETS: readonly { w: number; l: number }[] = [
  { w: 60, l: 90 },
  { w: 45, l: 60 },
  { w: 72, l: 102 },
  { w: 36, l: 102 },
  { w: 51, l: 72 },
  { w: 36, l: 51 },
  { w: 60, l: 102 },
  { w: 51, l: 60 },
  { w: 72, l: 90 },
  { w: 36, l: 90 },
  { w: 45, l: 72 },
];
export const MIN_RUN_SHEETS = 1000;
/** השוליים והרווחים בסידור (מ״מ) — כמו ברירת המחדל של כלי הסכינים */
export const AGENT_MARGINS = { gripperMm: 12, antiGripperMm: 10, sideMm: 10, gap: 4 } as const;

/**
 * הערכה מהירה: כמה יחידות (מלבן התוחם, w × h מ״מ) נכנסות בגיליון בסידור ישר, בשני הכיוונים — לבחירת המועמדים לפני
 * הסידור האמיתי (שנותן לפחות כך, כי הוא גם משלב צורות)
 */
export function gridUps(unit: { w: number; h: number }, sheet: { w: number; l: number }): number {
  const W = sheet.w * 10 - 2 * AGENT_MARGINS.sideMm;
  const H = sheet.l * 10 - AGENT_MARGINS.gripperMm - AGENT_MARGINS.antiGripperMm;
  const fit = (uw: number, uh: number) => (uw > 0 && uh > 0 ? Math.max(0, Math.floor((W + AGENT_MARGINS.gap) / (uw + AGENT_MARGINS.gap))) * Math.max(0, Math.floor((H + AGENT_MARGINS.gap) / (uh + AGENT_MARGINS.gap))) : 0);
  return Math.max(fit(unit.w, unit.h), fit(unit.h, unit.w));
}

/** גיליונות בריצה לכמות (בלי פחת) */
export const runSheets = (qty: number, ups: number) => (ups > 0 ? Math.ceil(qty / ups) : 0);

/**
 * הגיליון לכמות: מבין האפשרויות (גיליון, יחידות במבלט, עלות ליחידה) — הזולה מבין אלה עם MIN_RUN_SHEETS גיליונות
 * לפחות; אין כזו — זו עם הכי הרבה גיליונות (ובשוויון — הזולה)
 */
export function pickSheet<T extends { ups: number; unitCost: number }>(options: T[], qty: number): T | null {
  const ok = options.filter((o) => o.ups > 0 && o.unitCost > 0);
  const full = ok.filter((o) => runSheets(qty, o.ups) >= MIN_RUN_SHEETS);
  if (full.length) return full.reduce((a, b) => (b.unitCost < a.unitCost ? b : a));
  return ok.reduce<T | null>((a, b) => (!a || runSheets(qty, b.ups) > runSheets(qty, a.ups) || (runSheets(qty, b.ups) === runSheets(qty, a.ups) && b.unitCost < a.unitCost) ? b : a), null);
}
export const AGENT_TIERS = [1000, 3000, 5000, 10000];
export const AGENT_MAX_TIERS = 6;
/** הכמויות שמוצעות בחלון הכמויות (בעלים, 24.10: "בחירת כמויות אחרות"); כמות אחרת — מוקלדת */
export const AGENT_QTY_PRESETS = [500, 1000, 2000, 3000, 5000, 10000, 20000, 50000];
export const AGENT_MAX_COLORS = 6;
export const AGENT_MAX_PANTONES = 4;

/** החומר: דופלקס מודפס, או גיליון מודפס שמוצמד על גל E / B (תחנת הצמדה) — עם המשקלים שמוצעים לכל אחד. העובי של הגל כמו במנוע (בעלים, 24.10) */
export const AGENT_MATERIALS: { id: BoardMaterial; name: string; hint: string; gsms: number[]; gsm: number }[] = [
  { id: "duplex", name: "דופלקס", hint: "קרטון מודפס", gsms: [300, 350, 400], gsm: 350 },
  { id: "E", name: "גל E", hint: "מוצמד, קשיח ודק · 1.6 מ״מ", gsms: [220, 250, 300], gsm: 250 },
  { id: "B", name: "גל B", hint: "מוצמד, למשלוח · 3 מ״מ", gsms: [220, 250, 300], gsm: 250 },
];

/** הגימורים בדף (תחנות ההצעה). הדפסה — דרך מספר הצבעים; הדבקה — מהצילום; פירוק, אריזה ומשלוח — לא בדף */
export const AGENT_FINISHES: { id: StepId; label: string }[] = [
  { id: "lam", label: "למינציה" },
  { id: "uv", label: "UV" },
  { id: "foil", label: "הטבעה חמה" },
  { id: "emboss", label: "הבלטה (ריקוע)" },
  { id: "varnish", label: "לכה" },
  { id: "window", label: "חלון" },
  { id: "handle", label: "ידית" },
];

export type AgentChoice = { id: string; name: string };
export type AgentFinish = { id: StepId; label: string; choices: AgentChoice[] };

/** הגימורים והבחירות שלהם מהמחירון — שמות בלבד, בלי מחירים */
export function agentFinishes(book: Pick<PriceBook, "stations"> | null | undefined): AgentFinish[] {
  return AGENT_FINISHES.map((f) => {
    const rule = book?.stations?.find((s) => s.stepId === f.id);
    return { ...f, choices: (rule?.options ?? []).filter((o) => o.name.trim()).map((o) => ({ id: o.id, name: o.name.trim() })) };
  });
}

/** ההדבקה וסוגה לפי הסגנון שזוהה בצילום ("" = בלי הדבקה / לא ידוע) */
export function agentGlue(style: string): string {
  return GLUE_BY_STYLE[style] ?? "";
}

/** מה שהסוכן בחר: הקופסה (סגנון ומידות, או קו סכין מתמונה), החומר, הצבעים, הגימורים והכמויות */
export type AgentSpec = {
  style: string;
  styleName: string;
  params: GenParams;
  material: BoardMaterial;
  gsm: number;
  colors: number;
  pantones: number;
  /** גימור דלוק → מזהה הבחירה מהמחירון ("" = בלי בחירה); גימור כבוי — לא ברשימה */
  finishes: Record<string, string>;
  /** סוג ההדבקה (מהצילום); "" — בלי */
  glue: string;
  tiers: number[];
};

const MATERIAL_IDS = new Set<string>(["duplex", "E", "B"]);
const int = (v: unknown, lo: number, hi: number, d: number) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d;
};
const text = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** קריאת הבחירות מהדפדפן: הכל נבדק ונחתך; params — כמו במחולל (readGenParams בשרת) */
export function readAgentSpec(raw: unknown, readParams: (v: unknown) => GenParams): AgentSpec {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const material = (MATERIAL_IDS.has(String(o.material)) ? String(o.material) : "duplex") as BoardMaterial;
  const mat = AGENT_MATERIALS.find((m) => m.id === material)!;
  const finishes: Record<string, string> = {};
  if (o.finishes && typeof o.finishes === "object")
    for (const [k, v] of Object.entries(o.finishes as Record<string, unknown>)) if (AGENT_FINISHES.some((f) => f.id === k) && typeof v === "string") finishes[k] = v.slice(0, 60);
  const tiers = (Array.isArray(o.tiers) ? o.tiers : [])
    .map((q) => Math.round(Number(q)))
    .filter((q) => Number.isFinite(q) && q >= 100 && q <= 5_000_000)
    .slice(0, AGENT_MAX_TIERS);
  const glue = text(o.glue, 20);
  return {
    style: text(o.style, 40),
    styleName: text(o.styleName, 80),
    params: readParams(o.params),
    material,
    gsm: mat.gsms.includes(Number(o.gsm)) ? Number(o.gsm) : mat.gsm,
    colors: int(o.colors, 0, AGENT_MAX_COLORS, 4),
    pantones: int(o.pantones, 0, AGENT_MAX_PANTONES, 0),
    finishes,
    glue: Object.values(GLUE_BY_STYLE).includes(glue) ? glue : "",
    tiers: [...new Set(tiers)].sort((a, b) => a - b),
  };
}

/**
 * ההצעה שהמנוע מתמחר: גיליון, יחידות במבלט, נייר, צבעים, התחנות והבחירות. מבלט — תמיד חדש (אין מספר מבלט בדף).
 * נפתחת כמו הצעה חדשה במסך ההצעות באתר — emptyQuote והפחת מהמחירון (בעלים, 24.10: "ההכנות וכל בסיס התמחור זהה")
 */
export function agentQuoteInput(spec: AgentSpec, ups: number, sheet: { w: number; l: number }, book?: Pick<PriceBook, "waste"> | null): QuoteInput {
  const base = { ...emptyQuote(), waste: book?.waste ?? 250 };
  const steps = Object.fromEntries(STEPS.map((s) => [s.id, false])) as Record<StepId, boolean>;
  steps.print = spec.colors + spec.pantones > 0;
  steps.die = true;
  steps.mount = spec.material !== "duplex";
  steps.glue = Boolean(spec.glue);
  const picks: Record<string, string> = {};
  for (const [id, choice] of Object.entries(spec.finishes)) {
    steps[id as StepId] = true;
    if (choice) picks[id] = choice;
  }
  Object.assign(steps, requiredSteps(steps));
  if (spec.glue) picks.glue = spec.glue;
  if (spec.material !== "duplex") {
    picks.mount = "flute";
    picks.flute = spec.material;
  }
  const tiers = spec.tiers.length ? spec.tiers : AGENT_TIERS;
  return {
    ...base,
    description: describeAgentSpec(spec),
    tiers,
    qty: tiers[0]!,
    sale: [],
    ups: Math.max(1, ups),
    sheetW: sheet.w,
    sheetL: sheet.l,
    gsm: spec.gsm,
    paperId: "duplex-white",
    colors: spec.colors + spec.pantones,
    process: spec.colors >= 3,
    newDie: true,
    dot: "",
    glueType: spec.glue || base.glueType,
    picks,
    steps,
  };
}

export type AgentRow = { qty: number; unit: number; total: number };

/** המחיר לסוכן: עלות מהמחירון + המרווח של הקישור — רק כמות, ליחידה וסה״כ. missing — מה שחסר במחירון לחישוב */
export function agentRows(input: QuoteInput, book: PriceBook | null, marginPct: number): { rows: AgentRow[]; unitCostMid: number; missing: string[] } {
  const calc = calcQuote({ ...input, sale: [] }, book, null);
  const sale = salesFromMargin(calc, marginPct);
  const rows = calc.tiers.map((t, i) => ({ qty: t.qty, unit: sale[i] ?? 0, total: Math.round((sale[i] ?? 0) * t.qty * 100) / 100 }));
  const mid = calc.tiers[Math.floor((calc.tiers.length - 1) / 2)];
  return { rows, unitCostMid: mid?.unitCost ?? 0, missing: [...new Set([...calc.missing, ...calc.tiers.flatMap((t) => t.missing ?? [])])] };
}

const MATERIAL_NAME: Record<BoardMaterial, string> = { duplex: "דופלקס", E: "גל E", B: "גל B" };
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? String(Math.round(v * 10) / 10) : "");

/** שורה אחת למכתב / לסיכום: "תיבה רגילה 80×40×120 · דופלקס 350 גר׳ · 4 צבעים" */
export function describeAgentSpec(spec: Pick<AgentSpec, "styleName" | "params" | "material" | "gsm" | "colors" | "pantones">): string {
  const p = spec.params as Record<string, unknown>;
  const dims = [num(p.L), num(p.W), num(p.D)].filter(Boolean).join("×");
  const colors = spec.colors + spec.pantones > 0 ? `${spec.colors} צבעים${spec.pantones ? ` + ${spec.pantones} פנטון` : ""}` : "בלי הדפסה";
  return [spec.styleName ? `${spec.styleName}${dims ? ` ${dims}` : ""}` : dims, `${MATERIAL_NAME[spec.material]} ${spec.gsm} גר׳`, colors].filter(Boolean).join(" · ");
}

/** שמות הבחירות: "למינציה מט", "ידית" — לפי המחירון */
function pickedNames(spec: Pick<AgentSpec, "finishes">, finishes: AgentFinish[], addons: boolean): string[] {
  return Object.entries(spec.finishes)
    .filter(([id]) => isAddonStep(id) === addons)
    .map(([id, choice]) => {
      const f = finishes.find((x) => x.id === id);
      const c = f?.choices.find((x) => x.id === choice);
      return [f?.label ?? id, c?.name].filter(Boolean).join(" ");
    });
}

/** הגימורים שנבחרו, בשמות: "למינציה מט · הטבעה חמה עד 5×5". ידית ושאר התוספות — ב־describeAddons */
export function describeFinishes(spec: Pick<AgentSpec, "finishes">, finishes: AgentFinish[], glueName: string): string {
  const parts = pickedNames(spec, finishes, false);
  if (glueName) parts.push(glueName);
  return parts.join(" · ");
}

/** התוספות שנבחרו (ידית): בסעיף "תוספות", לא בגימורים (בעלים 3.12) */
export function describeAddons(spec: Pick<AgentSpec, "finishes">, finishes: AgentFinish[]): string {
  return pickedNames(spec, finishes, true).join(" · ");
}

/** תיאור קו סכין מתמונה (קופסה שאינה אחד הסגנונות) נשמר כמו במחולל */
export type AgentBlank = BlankDescription;

/**
 * התחשיב בסגנון האקסל של המפעל (בעלים, 24.10: "תשלח לי את זה בטבלה בסגנון הצעות המחיר שסרקת ממני בקבצי ה אקסל"):
 * גיליון 2 בהצעות (357 קבצים) — עמודה לכל כמות, השמות מימין, תחנה לכל שורה בסדר של התבנית; תחנה שלא בשימוש — השם
 * ותא ריק. מזהה השורה במנוע התמחור → השם באקסל. UV וחיתוך אינם בתבנית — מופיעים רק כשיש להם סכום.
 */
export const CALC_ROWS: [string, string][] = [
  ["paper", "נייר"],
  ["print", "הדפסה"],
  ["varnish", "לכת מים"],
  ["foil", "הטבעה"],
  ["lam", "למינציה"],
  ["uv", "UV"],
  ["die", "שטאנץ גיליון"],
  ["window", "חלון"],
  ["mount", "הצמדה"],
  ["cut", "חיתוך"],
  ["glue", "הדבקה"],
  ["strip", "פירוק"],
  ["emboss", "הבלטה"],
  ["pack", "אריזה"],
  ["handle", "ידית"],
  ["plates", "פלטות"],
  ["dieTool", "מבלט"],
  ["ship", "משלוח"],
];
const CALC_OPTIONAL = new Set(["uv", "cut"]);

export type CalcTier = {
  qty: number;
  sheetName: string;
  ups: number;
  sheets: number;
  sheetCost: number;
  lines: { id: string; label: string; amount: number }[];
  cost: number;
  unitCost: number;
  unit: number;
  total: number;
};
export type CalcRow = { label: string; kind: "price" | "count" | "text" | "money" | "total" | "pct"; cells: (number | string | null)[] };

/** שורות התחשיב: מחיר ליחידה, כמות, גיליון, גיליונות; התחנות; עלות, מחיר, עלות ליחידה, מרווח, יח׳ במבלט */
export function calcSheet(tiers: CalcTier[]): CalcRow[] {
  const sumOf = (t: CalcTier, id: string) => {
    const hits = t.lines.filter((l) => l.id === id);
    return hits.length ? Math.round(hits.reduce((s, l) => s + l.amount, 0) * 100) / 100 : null;
  };
  const known = new Set(CALC_ROWS.map(([id]) => id));
  const stations: CalcRow[] = CALC_ROWS.map(([id, label]) => ({ label, kind: "money" as const, cells: tiers.map((t) => sumOf(t, id)) })).filter(
    (r, i) => !CALC_OPTIONAL.has(CALC_ROWS[i]![0]) || r.cells.some((c) => c != null),
  );
  const extra = [...new Map(tiers.flatMap((t) => t.lines.filter((l) => !known.has(l.id)).map((l) => [l.id, l.label] as const))).entries()];
  for (const [id, label] of extra) stations.push({ label, kind: "money", cells: tiers.map((t) => sumOf(t, id)) });
  return [
    { label: "מחיר ליחידה", kind: "price", cells: tiers.map((t) => t.unit) },
    { label: "כמות", kind: "count", cells: tiers.map((t) => t.qty) },
    { label: "גודל הנייר", kind: "text", cells: tiers.map((t) => t.sheetName) },
    { label: "מחיר גיליון", kind: "money", cells: tiers.map((t) => Math.round(t.sheetCost * 1000) / 1000) },
    { label: "גיליונות", kind: "count", cells: tiers.map((t) => t.sheets) },
    ...stations,
    { label: "עלות", kind: "total", cells: tiers.map((t) => Math.round(t.cost * 100) / 100) },
    { label: "מחיר", kind: "total", cells: tiers.map((t) => t.total) },
    { label: "עלות ליחידה", kind: "price", cells: tiers.map((t) => t.unitCost) },
    { label: "מרווח", kind: "pct", cells: tiers.map((t) => (t.unitCost > 0 ? Math.round((t.unit / t.unitCost - 1) * 1000) / 10 : null)) },
    { label: "יח׳ במבלט", kind: "count", cells: tiers.map((t) => t.ups) },
  ];
}

const calcCell = (kind: CalcRow["kind"], v: number | string | null): string => {
  if (v == null || v === "") return "";
  if (typeof v === "string") return v;
  if (kind === "count") return v.toLocaleString("he-IL");
  if (kind === "pct") return `${v}%`;
  return `₪${v.toLocaleString("he-IL", { maximumFractionDigits: Math.abs(v) < 10 ? 3 : 2 })}`;
};

/** הטבלה למייל (HTML, מימין לשמאל, סגנונות בשורה — כמו שתוכנות דואר קוראות), ולצידה הפרמטרים של הנייר */
export function calcSheetHtml(rows: CalcRow[], params: [string, string][], title: string): string {
  const td = "border:1px solid #cfcfcf;padding:4px 10px;text-align:left;white-space:nowrap";
  const th = "border:1px solid #cfcfcf;padding:4px 10px;text-align:right;background:#f6f3ec;font-weight:600;white-space:nowrap";
  const body = rows
    .map((r) => {
      const strong = r.kind === "total" || (r.kind === "price" && r.label === "מחיר ליחידה");
      const style = strong ? `${td};font-weight:700;background:${r.label === "מחיר ליחידה" ? "#fbf3df" : "#f1f1f1"}` : td;
      return `<tr><th style="${th}">${escapeHtml(r.label)}</th>${r.cells.map((c) => `<td style="${style}">${escapeHtml(calcCell(r.kind, c))}</td>`).join("")}</tr>`;
    })
    .join("");
  const side = params.map(([k, v]) => `<tr><th style="${th}">${escapeHtml(k)}</th><td style="${td}">${escapeHtml(v)}</td></tr>`).join("");
  return `<div dir="rtl" style="font-family:Arial,sans-serif;font-size:13px;color:#1f2328"><p style="font-weight:700;font-size:15px;margin:0 0 8px">${escapeHtml(title)}</p><table dir="rtl" style="border-collapse:collapse;display:inline-table;vertical-align:top;margin:0 0 12px 16px">${body}</table><table dir="rtl" style="border-collapse:collapse;display:inline-table;vertical-align:top">${side}</table></div>`;
}

/** אותה טבלה כקובץ שנפתח באקסל (CSV, UTF-8 עם BOM — שהעברית תיפתח נכון): שורה לכל תחנה, עמודה לכל כמות */
export function calcSheetCsv(rows: CalcRow[], params: [string, string][]): string {
  const q = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const raw = (v: number | string | null) => (v == null ? "" : String(v));
  return "﻿" + [...rows.map((r) => [r.label, ...r.cells.map(raw)].map(q).join(",")), "", ...params.map(([k, v]) => [k, v].map(q).join(","))].join("\r\n") + "\r\n";
}
