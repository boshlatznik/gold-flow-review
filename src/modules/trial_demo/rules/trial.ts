/**
 * מפעלי ניסיון (Trial plants) — כללים טהורים, משותפים לדפדפן ולשרת.
 *
 * • משתמש ניסיון מזוהה לפי המזהה "trial-…" (startTrial יוצר אותו, עם plant_id חדש). השרת דוחה אותו בכל פעולה שלא נפתחה לניסיון.
 * • גיליון: נשמר בס״מ — נוסחת הנייר ב־quote.ts בנויה על 72×102 בס״מ. חצי גיליון 50×70, גיליון מלא 70×100; על המסך 500×700 / 700×1000 מ״מ.
 * • המכונות: כרטיס אחד דלוק מראש (קרטון, גיליון מלא, בלי שם). אפשר לשנות לחצי גיליון, לתת שם, להוסיף עד 4.
 * • 8 קריאות (צילום אריזה / מסמך הזמנה) — קריאה, לא פקע, ורק אחרי אימות המייל. אחרי 30 יום — קריאה בלבד; 60 יום אחר כך — נמחק.
 * • openingQuote: הדוגמה שנפתחת אחרי הקריאה, גם כשהקריאה נכשלה. המספר — calcQuote עם המחירון של המפעל (במפעל ניסיון: תעריפי הפתיחה).
 * • hotLead: ליד חם רק כשהקובץ שלו, וגם שמר הצעה אחרי שינוי או אישר הזמנה.
 *
 * לא עושה: לא ניגש למסד (api/trial.ts) ולא מציג (routes/trial.*).
 */
import { applyLayout, calcQuote, emptyQuote, paperOf, requiredSteps, salesFromMargin, STEPS, type PriceBook, type QuoteCalc, type QuoteInput, type StepId } from "@/lib/mes/quote";
import type { PulledOrder } from "@/lib/mes/po-read";
import { GLUE_BY_STYLE, styleShort, type DieMetrics, type GenParams, type QuoteLayout } from "@/lib/mes/rules/die-layout";
import { packLayout } from "@/lib/mes/rules/pack";
import { CHOICE_EN, COUNTRIES, EXAMPLE_NAMES, STYLE_EN, type TrialLang } from "./trial-text";
import { FINISH_CHOICES } from "@/lib/mes/quote-rules";

/** משתמש ניסיון: המזהה שנוצר ב־startTrial ("trial-…") */
export { TRIAL_USER_PREFIX, isTrialUserId, trialLocked } from "@/lib/auth/trial-user";

export const TRIAL_DAYS = 30;
export const TRIAL_READINGS = 8;
/** שמירה מפני ניצול: פתיחות מאותה כתובת ביום, פתיחות בכל האתר ביום, קריאות בכל האתר ביום */
export const TRIAL_SIGNUPS_PER_IP_DAY = 3;
export const TRIAL_SIGNUPS_PER_DAY = 100;
export const TRIAL_READINGS_PER_DAY = 300;
export const TRIAL_MAX_MACHINES = 4;
export const TRIAL_MAX_QUOTES = 60;
export const TRIAL_MAX_ORDERS = 20;
/** אימות מייל: הקישור תקף 48 שעות; "שלחו שוב" — לא יותר מפעם בדקה, ועד 5 קישורים לניסיון */
export const TRIAL_VERIFY_HOURS = 48;
export const TRIAL_VERIFY_GAP_SECONDS = 60;
export const TRIAL_VERIFY_MAX_SENDS = 5;
/** מחיקה: 60 יום אחרי הנעילה (בעלים, 20.10.2026: "60 יום אחרי הנעילה — בסדר"). תזכורת 3 ימים לפני הנעילה ו־7 ימים לפני המחיקה (רק למייל שאומת) */
export const TRIAL_DELETE_AFTER_DAYS = 60;
export const TRIAL_LOCK_MAIL_DAYS = 3;
export const TRIAL_DELETE_MAIL_DAYS = 7;
/** גרסת הודעת הפרטיות ותנאי הניסיון (rules/trial-privacy.ts) — נשמרת למפעל עם רגע הפתיחה */
export const TRIAL_PRIVACY_VERSION = "2026-10-20";

export type SheetId = "half" | "full";
/** גודל הגיליון בס״מ (לחישוב) ובמ״מ (למסך) */
export const SHEETS: Record<SheetId, { w: number; l: number; mm: string }> = {
  half: { w: 50, l: 70, mm: "500×700" },
  full: { w: 70, l: 100, mm: "700×1000" },
};
/** יחידות במבלט בדוגמה — עד שהקונה מתקן */
const EXAMPLE_UPS: Record<SheetId, number> = { half: 3, full: 6 };
export function exampleUps(sheet: SheetId): number {
  return EXAMPLE_UPS[sheet];
}

export type TrialMachine = { id: string; name: string; sheet: SheetId; on: boolean };

/** כרטיס אחד דלוק מראש: קרטון, גיליון מלא, בלי שם */
export function defaultMachines(): TrialMachine[] {
  return [{ id: "m1", name: "", sheet: "full", on: true }];
}

/** המכונות מה־JSON השמור / מהדפדפן: עד 4, שם עד 40 תווים, תמיד לפחות אחת דלוקה */
export function readMachines(raw: unknown): TrialMachine[] {
  let list: unknown = raw;
  if (typeof raw === "string") {
    try {
      list = JSON.parse(raw);
    } catch {
      list = [];
    }
  }
  if (!Array.isArray(list)) return defaultMachines();
  const out: TrialMachine[] = [];
  for (const item of list.slice(0, TRIAL_MAX_MACHINES)) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    out.push({
      id: `m${out.length + 1}`,
      name: typeof row.name === "string" ? row.name.trim().slice(0, 40) : "",
      sheet: row.sheet === "half" ? "half" : "full",
      on: row.on !== false,
    });
  }
  if (!out.length) return defaultMachines();
  if (!out.some((m) => m.on)) out[0] = { ...out[0]!, on: true };
  return out;
}

/* ───────────── התחנות של המפעל (מה שיש לו ברצפה) ───────────── */

/**
 * התחנות שהקונה מסמן במסך המכונות. מפעל קרטון כבר דלוק: דפוס, שטאנץ, הדבקה, אריזה; מוסיפים רק אם יש: פויל, UV, למינציה,
 * חלון, חיתוך. Prepress, נייר ו־Ready to ship קיימים תמיד ולא מוצגים. בלי דפוס ובלי שטאנץ — אי אפשר להמשיך.
 * תחנה כבויה לא נכנסת למחיר; מה שנראה במארז ואין לו תחנה — "Seen on the pack. Not on your floor." בלי סכום.
 */
export const TRIAL_STATIONS = [
  { id: "print", core: true },
  { id: "die", core: true },
  { id: "glue", core: true },
  { id: "pack", core: true },
  { id: "foil", core: false },
  { id: "uv", core: false },
  { id: "lam", core: false },
  { id: "window", core: false },
  { id: "cut", core: false },
] as const;

export type StationId = (typeof TRIAL_STATIONS)[number]["id"];
export type TrialStations = Record<StationId, boolean>;

export function defaultStations(): TrialStations {
  return Object.fromEntries(TRIAL_STATIONS.map((s) => [s.id, s.core])) as TrialStations;
}

/** התחנות מה־JSON השמור / מהדפדפן; ריק / פגום — ברירת המחדל (מפעל קרטון) */
export function readStations(raw: unknown): TrialStations {
  let o: unknown = raw;
  if (typeof raw === "string") {
    if (!raw.trim()) return defaultStations();
    try {
      o = JSON.parse(raw);
    } catch {
      return defaultStations();
    }
  }
  if (!o || typeof o !== "object" || Array.isArray(o)) return defaultStations();
  const row = o as Record<string, unknown>;
  const out = defaultStations();
  for (const s of TRIAL_STATIONS) if (typeof row[s.id] === "boolean") out[s.id] = row[s.id] as boolean;
  return out;
}

/** אפשר להמשיך רק עם דפוס או שטאנץ */
export function stationsOk(stations: TrialStations): boolean {
  return stations.print || stations.die;
}

/** כל שלב במחיר — התחנה שהוא צריך. שלב בלי תחנה כאן (הצמדה, משלוח) לא מתומחר בניסיון */
const STEP_STATION: Partial<Record<StepId, StationId>> = {
  print: "print",
  varnish: "print",
  plates: "print",
  lam: "lam",
  foil: "foil",
  emboss: "foil",
  uv: "uv",
  die: "die",
  dieTool: "die",
  window: "window",
  cut: "cut",
  glue: "glue",
  handle: "pack",
  strip: "pack",
  pack: "pack",
};

export function stepOnFloor(step: StepId, stations: TrialStations): boolean {
  const station = STEP_STATION[step];
  return Boolean(station && stations[station]);
}

/**
 * המחיר על הרצפה של הקונה: כל שלב שהתחנה שלו כבויה יוצא מהחישוב. off — מה שנראה / נבחר ואין לו תחנה
 * (מוצג "Seen on the pack. Not on your floor." בלי סכום). פלטות ומבלט חדש הולכים עם הדפוס והשטאנץ, ולא מוצגים לבד.
 */
export function floorQuote(input: QuoteInput, stations: TrialStations): { input: QuoteInput; off: StepId[] } {
  const steps = { ...input.steps };
  const off: StepId[] = [];
  for (const step of STEPS) {
    if (!steps[step.id] || stepOnFloor(step.id, stations)) continue;
    steps[step.id] = false;
    if (step.id !== "plates" && step.id !== "dieTool" && STEP_STATION[step.id]) off.push(step.id);
  }
  return { input: { ...input, steps }, off };
}

/** הניתוב של פקע במפעל הניסיון: Prepress → נייר → התחנות הדלוקות לפי סדר הרצפה → Ready to ship. הדפוס בשם המכונה */
export const ROUTE_ORDER: StationId[] = ["print", "foil", "uv", "lam", "window", "die", "cut", "glue", "pack"];

export function trialRoute(stations: TrialStations, pressName: string, names: { prepress: string; paper: string; ship: string; station: (id: StationId) => string }): string[] {
  return [names.prepress, names.paper, ...ROUTE_ORDER.filter((id) => stations[id]).map((id) => (id === "print" && pressName.trim() ? pressName.trim() : names.station(id))), names.ship];
}

/* ───────────── צילום המארז (GOLD-NEST) ───────────── */

/**
 * מה שזוהה בצילום המארז (זיהוי הקופסה של GOLD-NEST, אותו מודל ו־SKILL שאות הזהב בחרה): הסגנון והמידות, ההדבקה שלו,
 * ויחידות במבלט מסידור אמיתי על הגיליון של המכונה. style "photoBlank" — קופסה שאינה אחד הסגנונות (קו סכין מהתמונה).
 * layouts (24.10, אלגוריתם אחד עם דף הסוכן — pack-pricing.server): סידור אמיתי על הגיליון של כל מכונה דלוקה, עם מדדי הסכין —
 * ממנו רמת השטאנץ ומחיר המבלט החדש לפי מטר סכין, כמו בהצעה באתר; params — פרמטרי המחולל של הקופסה.
 */
export type TrialLayout = { sheet: SheetId; ups: number; metrics: DieMetrics };
export type TrialPack = { style: string; L: number; W: number; D: number; size: string; ups: number; sheet: SheetId; glue: string; layouts?: TrialLayout[]; params?: GenParams };

/** הסידור של המארז על גיליון של מכונה, כסידור של הצעה; אין סידור על הגיליון הזה — null */
export function packLayoutOn(pack: TrialPack | null | undefined, sheet: SheetId): QuoteLayout | null {
  const got = pack?.layouts?.find((l) => l.sheet === sheet);
  if (!pack || !got || !(got.ups > 0)) return null;
  return packLayout(SHEETS[sheet], { ups: got.ups, metrics: got.metrics }, { by: "trial", style: pack.style, params: pack.params ?? {}, at: "" });
}

function readLayouts(raw: unknown): TrialLayout[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .slice(0, 4)
    .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === "object" && Boolean((x as Record<string, unknown>).metrics) && typeof (x as Record<string, unknown>).metrics === "object")
    .map((x) => ({ sheet: x.sheet === "half" ? ("half" as const) : ("full" as const), ups: Math.max(0, Math.round(Number(x.ups) || 0)), metrics: x.metrics as DieMetrics }))
    .filter((x) => x.ups > 0);
}

function readPack(raw: unknown): TrialPack | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const o = raw as Record<string, unknown>;
  const n = (v: unknown) => (Number.isFinite(Number(v)) ? Math.max(0, Math.round(Number(v))) : 0);
  const style = String(o.style ?? "").slice(0, 40);
  if (!style) return undefined;
  const params = o.params && typeof o.params === "object" && !Array.isArray(o.params) ? (o.params as GenParams) : undefined;
  return { style, L: n(o.L), W: n(o.W), D: n(o.D), size: String(o.size ?? "").slice(0, 40), ups: n(o.ups), sheet: o.sheet === "half" ? "half" : "full", glue: String(o.glue ?? "").slice(0, 20), layouts: readLayouts(o.layouts), ...(params ? { params } : {}) };
}

/** המכונה של הצעה / פקע שנשמרו: שם ("" — מכונה N) וגיליון. נשמר כ־JSON ומוצג במסך (הגודל בכיוון LTR, גם בעברית) */
export type MachineTag = { name: string; sheet: SheetId };

export function machineTag(machines: TrialMachine[], machine: TrialMachine): string {
  return JSON.stringify({ name: machine.name, n: machines.indexOf(machine) + 1, sheet: machine.sheet });
}

export function readMachineTag(raw: unknown): (MachineTag & { n: number }) | null {
  try {
    const o = (typeof raw === "string" ? JSON.parse(raw) : raw) as Record<string, unknown>;
    if (!o || typeof o !== "object") return null;
    return { name: typeof o.name === "string" ? o.name.slice(0, 40) : "", n: Math.max(1, Math.round(Number(o.n) || 1)), sheet: o.sheet === "half" ? "half" : "full" };
  } catch {
    return null;
  }
}

/** המכונה שהדוגמה נפתחת עליה: מה שנבחר אם דלוק, אחרת הראשונה הדלוקה */
export function pickMachine(machines: TrialMachine[], id = ""): TrialMachine {
  const on = machines.filter((m) => m.on);
  return on.find((m) => m.id === id) ?? on[0] ?? defaultMachines()[0]!;
}

/** הגיליון של גודל בס״מ (ההצעה שומרת ס״מ) */
export function sheetOfSize(w: number, l: number): SheetId | null {
  for (const id of Object.keys(SHEETS) as SheetId[]) {
    const s = SHEETS[id];
    if ((s.w === w && s.l === l) || (s.w === l && s.l === w)) return id;
  }
  return null;
}

/** מה שנקרא מהקובץ, בקיצור: נשמר בשרת לקריאה (trial_files.summary) ומשמש לפתיחת הדוגמה */
export type TrialRead = {
  customer: string;
  orderNo: string;
  lines: { itemCode: string; description: string; qty: number; due: string }[];
  /** צילום מארז: מה ש־GOLD-NEST זיהה (בקריאה של הזמנה — חסר) */
  pack?: TrialPack;
};

const qtyOf = (text: string) => {
  const n = Number(String(text ?? "").replace(/[,\s]/g, "").match(/\d+(?:\.\d+)?/)?.[0] ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
};

export function summarizePulled(pulled: PulledOrder | null | undefined): TrialRead | null {
  if (!pulled) return null;
  const lines = (pulled.lines ?? [])
    .slice(0, 12)
    .map((l) => ({ itemCode: String(l.itemCode ?? "").slice(0, 60), description: String(l.description ?? "").slice(0, 200), qty: qtyOf(l.qty), due: String(l.due ?? "").slice(0, 20) }))
    .filter((l) => l.itemCode || l.description || l.qty > 0);
  const read: TrialRead = { customer: String(pulled.customer ?? "").slice(0, 120), orderNo: String(pulled.orderNo ?? "").slice(0, 80), lines };
  return read.customer || read.orderNo || read.lines.length ? read : null;
}

/** קריאה שמורה (JSON) → TrialRead; פגום / ריק — null */
export function readSummary(raw: unknown): TrialRead | null {
  if (!raw) return null;
  try {
    const o = (typeof raw === "string" ? JSON.parse(raw) : raw) as Record<string, unknown>;
    if (!o || typeof o !== "object") return null;
    const lines = Array.isArray(o.lines)
      ? (o.lines as Record<string, unknown>[]).slice(0, 12).map((l) => ({ itemCode: String(l?.itemCode ?? ""), description: String(l?.description ?? ""), qty: Math.max(0, Math.round(Number(l?.qty) || 0)), due: String(l?.due ?? "") }))
      : [];
    const pack = readPack(o.pack);
    return { customer: String(o.customer ?? ""), orderNo: String(o.orderNo ?? ""), lines, ...(pack ? { pack } : {}) };
  } catch {
    return null;
  }
}

/** התחנות שהקונה יכול להדליק בדוגמה — רק אלה שיש לו ברצפה (הדפסה ופלטות תמיד; מבלט חדש — מתג נפרד) */
export const TRIAL_STEPS: StepId[] = ["varnish", "lam", "foil", "uv", "window", "die", "cut", "glue"];

/** כמויות לבחירה בלחיצה (Price a pack); כמויות אחרות — בחלון הכמויות, כמו בדף הסוכן */
export const TRIAL_TIERS = [1000, 5000, 10000];
/** עד כך כמויות בהצעה של מפעל הניסיון (כרטיס מחיר לכל אחת) */
export const TRIAL_MAX_TIERS = 3;

/**
 * הבחירות של גימור מהמחירון של המפעל (UV רגיל / מוגבה, סוגי למינציה …) — אותן בחירות כמו בדף הסוכן, בשפת המסך. בחירה
 * שבאה עם המחירון ושמה לא שונה — באנגלית מ־CHOICE_EN; בחירה של המפעל — כמו שהיא.
 */
export function finishChoices(book: Pick<PriceBook, "stations"> | null | undefined, step: StepId, lang: TrialLang): { id: string; name: string }[] {
  const options = book?.stations.find((s) => s.stepId === step)?.options ?? [];
  return options
    .filter((o) => o.name.trim())
    .map((o) => {
      const stock = FINISH_CHOICES[step]?.find((c) => c.id === o.id && c.name === o.name.trim());
      return { id: o.id, name: lang === "en" && stock ? (CHOICE_EN[step]?.[o.id] ?? o.name) : o.name.trim() };
    });
}

/** גימור עם בחירה (choice), או בלי הגימור (null) — התחנה והבחירה בהצעה, כמו בדף הסוכן (picks) */
export function pickFinish(input: QuoteInput, step: StepId, choice: string | null): QuoteInput {
  const picks = { ...input.picks };
  if (choice === null) {
    delete picks[step];
    return { ...input, steps: { ...input.steps, [step]: false }, picks };
  }
  if (choice) picks[step] = choice;
  else delete picks[step];
  return { ...input, steps: { ...input.steps, [step]: true }, picks };
}
/** יחידות במבלט לבחירה בלחיצה (בנוסף למה שהסידור האמיתי נתן) */
export const TRIAL_UPS = [2, 4, 6, 8];

/** names.pack — שם המארז שזוהה בצילום (הסגנון והמידות, בשפת המסך) */
export type ExampleNames = { customer: string; description: string; pack?: string };

/**
 * הדוגמה של "Price a pack": מארז מתקפל על המכונה שנבחרה. מה שנקרא נכנס: מצילום מארז — הסגנון והמידות (בתיאור), ההדבקה
 * שלו ויחידות במבלט מהסידור האמיתי על הגיליון של המכונה; מקובץ הזמנה — לקוח, מק״ט, תיאור, כמות.
 * כשהקריאה נכשלה — הדוגמה כמו שהיא: דופלקס 350 גר׳ ("example stock"), 4 צבעים, לכה, שטאנץ, הדבקה ישרה, מרווח 25%,
 * 1,000 / 5,000 / 10,000, והמבלט קיים (המתג New die מוסיף את עלות המבלט שבמחירון).
 */
export function openingQuote(machine: TrialMachine, read: TrialRead | null, names: ExampleNames): QuoteInput {
  const base = emptyQuote();
  const sheet = SHEETS[machine.sheet];
  const first = read?.lines.find((l) => l.qty > 0) ?? read?.lines[0];
  const qty = first?.qty ?? 0;
  const tiers = qty > 0 ? [qty] : [...TRIAL_TIERS];
  const pack = read?.pack;
  const steps = {} as Record<StepId, boolean>;
  for (const step of STEPS) steps[step.id] = step.id === "print" || step.id === "plates" || step.id === "varnish" || step.id === "die" || step.id === "glue";
  // הדבקה: לפי הסגנון שזוהה (שרוול / מגש בלי הדבקה — בלי)
  if (pack) steps.glue = Boolean(pack.glue);
  // פירוק עם השטאנץ ואריזה — כמו כל הצעה (requiredSteps); בלי התחנה ברצפה של הקונה — יוצאים (floorQuote)
  Object.assign(steps, requiredSteps(steps));
  const paper = paperOf("duplex-white");
  const opening: QuoteInput = {
    ...base,
    customer: read?.customer || names.customer,
    itemCode: first?.itemCode ?? "",
    description: first?.description || (pack && names.pack) || names.description,
    qty: tiers[0]!,
    tiers,
    sale: [],
    // יחידות במבלט: מהסידור האמיתי, אם נעשה על הגיליון של המכונה הזו
    ups: pack && pack.ups > 0 && pack.sheet === machine.sheet ? pack.ups : EXAMPLE_UPS[machine.sheet],
    newDie: false,
    sheetW: sheet.w,
    sheetL: sheet.l,
    gsm: 350,
    paperId: paper.id,
    ton: paper.ton,
    tonManual: false,
    colors: 4,
    process: true,
    steps,
    glueType: pack?.glue || "straight",
    machines: { print: machine.id },
    marginPct: 25,
  };
  // הסידור האמיתי על הגיליון של המכונה — יחידות במבלט, רמת השטאנץ ומחיר המבלט החדש ממנו (כמו בדף הסוכן ובאתר)
  const layout = packLayoutOn(pack, machine.sheet);
  return layout ? applyLayout(opening, layout) : opening;
}

/** מה שהקונה שומר: כל הקלט, עם המכונה (ס״מ) ומחירי המכירה מהמרווח */
export type TrialPrice = { calc: QuoteCalc; sale: number[] };

/** המספר: calcQuote עם המחירון, ומחיר מכירה = עלות × (1 + מרווח) לכל כמות */
export function priceTrial(input: QuoteInput, book: PriceBook | null): TrialPrice {
  const calc = calcQuote({ ...input, sale: [] }, book, null);
  const sale = salesFromMargin(calc, input.marginPct);
  return { calc: calcQuote({ ...input, sale }, book, null), sale };
}

/** הקונה שינה משהו מהדוגמה שנפתחה (תמחור, לקוח, תיאור או מבלט חדש). שם הדוגמה או המארז שזוהה בשפה אחרת — לא שינוי */
export function quoteChanged(opening: QuoteInput, saved: QuoteInput, sameNames: string[] = []): boolean {
  const text = (v: string) => (EXAMPLE_NAMES.includes(v.trim()) || sameNames.includes(v.trim()) ? "" : v.trim());
  const key = (q: QuoteInput) =>
    JSON.stringify([
      text(q.customer),
      text(q.itemCode),
      text(q.description),
      q.tiers,
      q.ups,
      q.sheetW,
      q.sheetL,
      q.gsm,
      q.paperId,
      q.colors,
      q.process,
      q.ink,
      q.twoSided,
      STEPS.map((s) => Boolean(q.steps[s.id])),
      q.glueType,
      q.picks.glue ?? "",
      q.marginPct,
      Boolean(q.newDie),
    ]);
  return key(opening) !== key(saved);
}

export type TrialEvent = { kind: "quote" | "order"; ownFile: boolean; changed: boolean };

/**
 * ליד חם: הקובץ שלו, וגם שמר הצעה אחרי שינוי או אישר הזמנה (על אותו קובץ).
 * callRequested — לחץ "Request a call" (בעלים 24.10): חם מכל אלה, גם בלי קובץ — הוא ביקש שיחה.
 */
export function hotLead(events: TrialEvent[], callRequested = false): { hot: boolean; why: string } {
  const quote = events.some((e) => e.kind === "quote" && e.ownFile && e.changed);
  const order = events.some((e) => e.kind === "order" && e.ownFile);
  if (callRequested) {
    const also = quote && order ? " · הקובץ שלו: הצעה אחרי שינוי והזמנה" : quote ? " · הקובץ שלו: הצעה אחרי שינוי" : order ? " · הקובץ שלו: הזמנה" : "";
    return { hot: true, why: `ביקש שיחה${also}` };
  }
  if (quote && order) return { hot: true, why: "הקובץ שלו: שמר הצעה אחרי שינוי וגם אישר הזמנה" };
  if (quote) return { hot: true, why: "הקובץ שלו: שמר הצעה אחרי שינוי" };
  if (order) return { hot: true, why: "הקובץ שלו: אישר הזמנה" };
  if (events.some((e) => e.kind === "quote" && e.changed)) return { hot: false, why: "שמר הצעה אחרי שינוי — על הדוגמה, לא על קובץ שלו" };
  if (events.some((e) => e.kind === "order")) return { hot: false, why: "אישר הזמנה — על הדוגמה, לא על קובץ שלו" };
  if (events.some((e) => e.kind === "quote")) return { hot: false, why: "שמר הצעה בלי שינוי" };
  return { hot: false, why: "" };
}

/** ימים שנותרו (מעוגל למעלה; 0 = נעול) */
export function trialDaysLeft(locksAt: string | Date, now = new Date()): number {
  const end = locksAt instanceof Date ? locksAt : new Date(locksAt);
  const ms = end.getTime() - now.getTime();
  return Number.isFinite(ms) && ms > 0 ? Math.ceil(ms / 86_400_000) : 0;
}

/** מתי המפעל נמחק כולו: 60 יום אחרי הנעילה */
export function trialDeletesAt(locksAt: string | Date): Date {
  const end = locksAt instanceof Date ? locksAt : new Date(locksAt);
  return new Date(end.getTime() + TRIAL_DELETE_AFTER_DAYS * 86_400_000);
}

/** אזור הזמן של המדינה (רשימת המדינות בדלת, בשתי השפות; מדינה אחרת — UTC) */
const COUNTRY_TZ: Record<string, string> = {
  Israel: "Asia/Jerusalem",
  "United States": "America/New_York",
  "United Kingdom": "Europe/London",
  Germany: "Europe/Berlin",
  France: "Europe/Paris",
  Italy: "Europe/Rome",
  Spain: "Europe/Madrid",
  Netherlands: "Europe/Amsterdam",
  Belgium: "Europe/Brussels",
  Poland: "Europe/Warsaw",
  Greece: "Europe/Athens",
  Cyprus: "Asia/Nicosia",
  Turkey: "Europe/Istanbul",
  "United Arab Emirates": "Asia/Dubai",
  India: "Asia/Kolkata",
  China: "Asia/Shanghai",
  Canada: "America/Toronto",
  Australia: "Australia/Sydney",
  Brazil: "America/Sao_Paulo",
  Mexico: "America/Mexico_City",
  "South Africa": "Africa/Johannesburg",
};

export function trialTimeZone(country: string): string {
  const name = country.trim().toLowerCase();
  const i = Math.max(
    COUNTRIES.en.findIndex((c) => c.toLowerCase() === name),
    COUNTRIES.he.findIndex((c) => c === country.trim()),
  );
  return (i >= 0 && COUNTRY_TZ[COUNTRIES.en[i]!]) || "UTC";
}

/** היום (YYYY-MM-DD) באזור הזמן של הקונה — תאריך האספקה של פקע בלי תאריך */
export function trialToday(tz: string, now = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** תאריך בשפת הקונה, באזור הזמן של המדינה שלו (במיילים ובמסך) */
export function trialDay(at: string | Date, lang: "en" | "he", tz = "Asia/Jerusalem"): string {
  const d = at instanceof Date ? at : new Date(at);
  return new Intl.DateTimeFormat(lang === "he" ? "he-IL" : "en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: tz }).format(d);
}

/** ההזמנה לדוגמה של "Open an order" — כשאין קובץ, או כשהקריאה לא מצאה שורות */
export function exampleOrder(names: { customer: string; item: string }, due: string): TrialRead {
  return { customer: names.customer, orderNo: "EX-1001", lines: [{ itemCode: "BOX-120", description: names.item, qty: 5000, due }] };
}

/** מה מהקריאה נכנס לפקע: שורות עם כמות; בלי — הדוגמה */
export function orderFromRead(read: TrialRead | null, example: TrialRead): TrialRead {
  const lines = (read?.lines ?? []).filter((l) => l.qty > 0 && (l.itemCode || l.description));
  if (!read || !lines.length) return { ...example, customer: read?.customer || example.customer, orderNo: read?.orderNo || example.orderNo };
  return { customer: read.customer || example.customer, orderNo: read.orderNo || example.orderNo, lines };
}

/* ───────────── הפס אחרי ההצלחה הראשונה ───────────── */

/** ארבע שאלות, אחרי שהקונה שמר הצעה או אישר הזמנה — אפשר לסגור, ולא שואלים שוב. הערכים באנגלית (גם במסך בעברית) */
export const PROFILE_OPTIONS = {
  segment: ["Folding carton", "Labels", "Flexible packaging", "Corrugated", "Other"],
  size: ["1–15", "16–40", "41–80", "80+"],
  system: ["Excel or paper", "Old system", "CERM", "ESKO", "Other"],
  role: ["Owner", "Operations", "Sales", "Other"],
} as const;

export type ProfileKey = keyof typeof PROFILE_OPTIONS;
export type TrialProfile = Record<ProfileKey, string>;

/** הפס מהדפדפן / מה־JSON השמור: רק ערכים מהרשימה; בלי אף ערך — null */
export function readProfile(raw: unknown): TrialProfile | null {
  let o: unknown = raw;
  if (typeof raw === "string") {
    if (!raw.trim()) return null;
    try {
      o = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!o || typeof o !== "object") return null;
  const row = o as Record<string, unknown>;
  const out = {} as TrialProfile;
  for (const key of Object.keys(PROFILE_OPTIONS) as ProfileKey[]) {
    const v = typeof row[key] === "string" ? (row[key] as string) : "";
    out[key] = (PROFILE_OPTIONS[key] as readonly string[]).includes(v) ? v : "";
  }
  return Object.values(out).some(Boolean) ? out : null;
}

/** שם המארז שזוהה בצילום, בשפת המסך: הסגנון והמידות (מ״מ) — התיאור בדוגמה */
export function packName(pack: TrialPack, lang: "en" | "he"): string {
  const name = lang === "he" ? styleShort({ id: pack.style }) : (STYLE_EN[pack.style] ?? pack.style);
  const size = pack.L && pack.W ? [pack.L, pack.W, pack.D].filter((n) => n > 0).join("×") : pack.size;
  return size ? `${name} ${size} ${lang === "he" ? "מ״מ" : "mm"}` : name;
}

/** ההדבקה של הסגנון (GLUE_BY_STYLE): "" — סגנון בלי הדבקה */
export function packGlue(style: string): string {
  return GLUE_BY_STYLE[style] ?? "";
}

/** אספקה של פקע בלי תאריך: 20 ימי עבודה (שני–שישי) מהיום באזור הזמן של הקונה — לא לוח ישראל */
export function trialDue(tz: string, now = new Date()): string {
  const [y, m, d] = trialToday(tz, now).split("-").map(Number);
  const cursor = new Date(Date.UTC(y ?? 2026, (m ?? 1) - 1, d ?? 1));
  let left = 20;
  while (left > 0) {
    cursor.setUTCDate(cursor.getUTCDate() + 1);
    const day = cursor.getUTCDay();
    if (day !== 0 && day !== 6) left -= 1;
  }
  return `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, "0")}-${String(cursor.getUTCDate()).padStart(2, "0")}`;
}

/* ───────────── תעודת ההדגמה ("Show it on the floor") ───────────── */

export type DemoNoteInput = { plant: string; customer: string; jobNo: string; itemCode: string; description: string; qty: number; machine: string; date: string };
export type DemoNoteDoc = { title: string; badge: string; rows: [string, string][]; footer: string };

/**
 * תעודת משלוח להדגמה (בעלים 24.10, סעיף 5): נראית כמסמך — לקוח, כמות, מכונה — ומסומנת "Demo. Not a tax document."
 * הכמות היא מה שדווח ברצפה (לא כל מה שנפתח). בדפדפן בלבד: לא נשמרת, לא נשלחת, לא מודפסת.
 */
export function demoNoteDoc(input: DemoNoteInput, lang: "en" | "he"): DemoNoteDoc {
  const he = lang === "he";
  const n = input.qty.toLocaleString(he ? "he-IL" : "en-US");
  return {
    title: he ? "תעודת משלוח" : "Delivery note",
    badge: he ? "הדגמה" : "DEMO",
    rows: [
      [he ? "מאת" : "From", input.plant],
      [he ? "לכבוד" : "To", input.customer],
      [he ? "פקע" : "Job ticket", input.jobNo],
      [he ? "פריט" : "Item", [input.itemCode, input.description].filter(Boolean).join(" · ")],
      [he ? "כמות" : "Quantity", n],
      [he ? "מכונה" : "Machine", input.machine],
      [he ? "תאריך" : "Date", input.date],
    ],
    footer: he ? "הדגמה. לא מסמך מס. לא נשלחה ולא הודפסה." : "Demo. Not a tax document. Not sent, not printed.",
  };
}

/* ───────────── הרצפה (api/trial-floor.ts) ───────────── */

/** תחנה במסך המכונות → מזהה התחנה במנוע (plant_stages / route_steps) */
export const STATION_CENTER: Record<StationId, string> = { print: "print", die: "die", glue: "glue", pack: "pack", foil: "foil", uv: "uv", lam: "lam", window: "windows", cut: "cut" };

/** הניתוב של פקע במפעל הניסיון, במזהי המנוע: קדם דפוס → נייר → התחנות הדלוקות לפי סדר הרצפה → מוכן למשלוח */
export function trialCenters(stations: TrialStations): string[] {
  return ["prepress", "paper", ...ROUTE_ORDER.filter((id) => stations[id]).map((id) => STATION_CENTER[id]), "ship"];
}
