/**
 * תמחור הצעת מחיר: עלות מלאה לכל מדרגת כמות, שורה לכל תחנה, קושי לכל תחנה (אוטומטי + ידני), ומרווח מול מחיר המכירה.
 * המודל נבדק מול 357 הצעות האקסל של המפעל — docs/quote-pricing-model.md.
 *
 * לא עושה: לא שומר הצעות (quote-api.ts) ולא קובע תעריפים — הם במחירון (quote-rules.ts), שנערך במסך התמחור.
 */

import { boardFromQuote, dieLevelFromLayout, glueFromLayout, newDieCost, readLayout, type DieLayoutRules, type QuoteBoard, type QuoteLayout } from "@/lib/mes/rules/die-layout";
/** סוגי הנייר. מחיר לטון כאן הוא רק ערך פתיחה למחירון; החישוב קורא את המחירון השמור */
export const PAPERS = [
  { id: "bristol", name: "בריסטול אמריקאי", ton: 6500 },
  { id: "bristol-2", name: "בריסטול אמריקאי דו״צ", ton: 7500 },
  { id: "duplex-white", name: "דופלקס גב לבן / מנילה", ton: 4300 },
  { id: "duplex-grey", name: "דופלקס גב אפור", ton: 3200 },
  { id: "duplex-kraft", name: "דופלקס גב קראפט", ton: 4800 },
] as const;

export const DIFFICULTIES = [
  { id: "easy", name: "קלה" },
  { id: "normal", name: "רגילה" },
  { id: "hard", name: "קשה" },
] as const;

export type DifficultyId = (typeof DIFFICULTIES)[number]["id"];

export const STEPS = [
  { id: "print", label: "הדפסה", centerId: "print" },
  { id: "varnish", label: "לכה מים", centerId: "print" },
  { id: "lam", label: "למינציה", centerId: "lam" },
  { id: "foil", label: "הטבעה / פויל", centerId: "foil" },
  { id: "emboss", label: "הבלטה", centerId: "foil" },
  { id: "uv", label: "UV משי", centerId: "uv" },
  { id: "mount", label: "הצמדה", centerId: "mount" },
  { id: "die", label: "שטאנץ", centerId: "die" },
  // חלון אחד: הדבקת חלון היא אותה עבודה (הצעות ישנות עם "הדבקת חלון" נקראות כחלון)
  { id: "window", label: "חלון", centerId: "windows" },
  { id: "cut", label: "חיתוך", centerId: "cut" },
  { id: "glue", label: "הדבקה", centerId: "glue" },
  // הקמה ידנית של קופסה (בעלים 2.12: "חסר הקמה ידנית"): ליחידה + הכנה, תעריף מהמחירון (פתיחה 0 — "לא הוגדר מחיר")
  { id: "assemble", label: "הקמה ידנית", centerId: "pack" },
  { id: "handle", label: "ידית", centerId: "pack" },
  { id: "strip", label: "פירוק", centerId: "pack" },
  { id: "pack", label: "אריזה", centerId: "pack" },
  { id: "plates", label: "פלטות", centerId: "" },
  { id: "dieTool", label: "מבלט חדש", centerId: "" },
  // גלופות להטבעה / פויל ולהבלטה (בעלים 26.10.2026: "גלופות נדרשות כשמדובר בעבודה עם תחנת פויל אם יש הטבעה או הבלטה")
  { id: "cliche", label: "גלופות", centerId: "" },
  { id: "ship", label: "משלוח", centerId: "ship" },
] as const;

export type StepId = (typeof STEPS)[number]["id"];

/**
 * איך כל תחנה מתומחרת:
 * over — (ספירה − כלולים בהכנה) × ריצה + הכנה (הדפסה, לכה, שטאנץ, חיתוך: 1000 הגיליונות הראשונים בהכנה)
 * run — ספירה × (ריצה + מ״ר × תעריף מ״ר) + הכנה; ספירה = גיליונות או יחידות לפי המחירון
 * pallet — גיליונות ÷ גיליונות במשטח × תעריף (פירוק)
 * carton — ⌈כמות ÷ יח׳ בקרטון⌉ × מחיר לקרטון (אריזה)
 * fixed — סכום קבוע לפי רמה (פלטות, מבלט חדש, גלופה — לכל גלופה)
 * ship — לפי אזור ומשטחים
 */
export type Basis = "over" | "run" | "pallet" | "carton" | "fixed" | "ship";
export const BASIS: Record<StepId, Basis> = {
  print: "over",
  varnish: "over",
  die: "over",
  cut: "over",
  lam: "run",
  foil: "run",
  emboss: "run",
  uv: "run",
  mount: "run",
  window: "run",
  glue: "run",
  assemble: "run",
  handle: "run",
  strip: "pallet",
  pack: "carton",
  plates: "fixed",
  dieTool: "fixed",
  cliche: "fixed",
  ship: "ship",
};

/** תחנות שאין להן מתג במסך: פלטות נכנסות תמיד כשיש הדפסה, מבלט — כשהמבלט חדש, גלופות — כשיש הטבעה / פויל או הבלטה */
export const AUTO_STEPS = new Set<string>(["plates", "dieTool", "cliche"]);

/** כלים שהלקוח משלם עליהם פעם אחת — מבלט חדש וגלופות; לכל אחד מרווח משלו (בעלים 26.10.2026) */
export const TOOLING = ["dieTool", "cliche"] as const;
const toolOf = (lineId: string) => lineId.replace(/^b:/, "");
export const isTooling = (lineId: string): boolean => (TOOLING as readonly string[]).includes(toolOf(lineId));

export const MAX_TIERS = 6;

/**
 * סוג דיו בהדפסה: תוספת על מחיר ההדפסה (הכנה + לגיליון מעל הכלולים). מטאלי < הדפסת UV.
 * צבע חמישי הוא צבע, לא דיו (משתמש, 19.10.2026) — נספר ב"צבעים" (5), והצעה ישנה עם "צבע חמישי" נקראת כ־5 צבעים
 */
export const INKS = [
  { id: "metallic", name: "מטאלי", setup: 300, run: 0.1 },
  { id: "uv", name: "הדפסת UV", setup: 600, run: 0.35 },
] as const;
export type InkId = "" | (typeof INKS)[number]["id"];
const isInk = (v: unknown): v is InkId => v === "" || INKS.some((ink) => ink.id === v);

/**
 * סוגי הצמדה (משתמש, 19.10.2026). המחיר לגיליון: ריצה + מ״ר × תעריף מ״ר (נערך במחירון, תחנת הצמדה → בחירות).
 * • לח״צ — גיליון מודפס אחד על קרטון חד־צדדי (ח״צ). 0.78 + 1.15 למ״ר (האקסל).
 * • דו״צ עם ח״צ — שני גיליונות מודפסים והח״צ ביניהם: נייר והדפסה לכל צד. ההצמדה = לח״צ + הדבקת הצד השני
 *   (כמו גב אל גב) — 1.11 + 1.93 למ״ר (הנחה: סכום השניים; לכיול).
 * • דו״צ גב אל גב — שני גיליונות מודבקים גב אל גב, בלי גלי: 0.6–0.9 לגיליון לפי הגודל (משתמש, 19.10.2026):
 *   0.33 + 0.78 למ״ר → 50×70 ≈ 0.60, 72×102 ≈ 0.90.
 * בשני הדו״צ צד B מנוהל בעצמו: נייר, הדפסה וגימורים (sideB).
 * סוג הגל של הח״צ (משתמש, 19.10.2026): E (ברירת מחדל) או B — B יקר ב־0.20 ₪ למ״ר (במחירון, fluteBArea).
 */
export const MOUNT_TYPES = [
  { id: "flute", name: "הצמדה לח״צ", setup: 0, run: 0.78, area: 1.15, twoSided: false },
  { id: "duplex", name: "דו״צ עם ח״צ", setup: 0, run: 1.11, area: 1.93, twoSided: true },
  { id: "b2b", name: "דו״צ גב אל גב", setup: 0, run: 0.33, area: 0.78, twoSided: true },
] as const;
export type MountId = (typeof MOUNT_TYPES)[number]["id"];

/** סוג הגל של הח״צ */
export const FLUTES = [
  { id: "E", name: "גל E" },
  { id: "B", name: "גל B" },
] as const;
export type FluteId = (typeof FLUTES)[number]["id"];
/** גל B: תוספת ₪ למ״ר על ההצמדה (ברירת מחדל; נערך במחירון) */
export const FLUTE_B_AREA = 0.2;

/** סוג ההצמדה שנבחר: מהבחירה בהצעה, אחרת לפי דו־צדדי (דו״צ עם ח״צ) / רגיל (לח״צ) */
export function mountType(input: Pick<QuoteInput, "picks" | "twoSided">): MountId {
  const pick = input.picks.mount;
  if (MOUNT_TYPES.some((row) => row.id === pick)) return pick as MountId;
  return input.twoSided ? "duplex" : "flute";
}

/** סוג הגל (E / B). בגב אל גב אין גל */
export function fluteOf(input: Pick<QuoteInput, "picks" | "twoSided">): FluteId | "" {
  if (mountType(input) === "b2b") return "";
  return input.picks.flute === "B" ? "B" : "E";
}

/** יש צד B משלו: הצמדה + דו־צדדי — נייר נוסף, הדפסה ותהליכים לצד השני */
export function sideBActive(input: Pick<QuoteInput, "steps" | "twoSided">): boolean {
  return Boolean(input.steps.mount && input.twoSided);
}

/** התחנות של צד B — מה שנעשה לכל גיליון לפני ההצמדה */
export const SIDE_B_STEPS = ["print", "varnish", "lam", "foil", "emboss", "uv"] as const;
export type SideBStep = (typeof SIDE_B_STEPS)[number];

export type SideB = {
  paperId: string;
  gsm: number;
  ton: number;
  tonManual: boolean;
  colors: number;
  /** צבעי פנטון (ספוט) של צד B */
  pantones: number;
  process: boolean;
  ink: InkId;
  steps: Record<SideBStep, boolean>;
  levels: Record<string, DifficultyId>;
  prices: Record<string, number>;
};

/** צד B חדש: אותו נייר והדפסה כמו צד A, בלי גימורים */
export function defaultSideB(input: Pick<QuoteInput, "paperId" | "gsm" | "ton" | "tonManual" | "colors" | "pantones" | "process" | "ink">): SideB {
  const steps = {} as Record<SideBStep, boolean>;
  for (const id of SIDE_B_STEPS) steps[id] = id === "print";
  return { paperId: input.paperId, gsm: input.gsm, ton: input.ton, tonManual: input.tonManual, colors: input.colors, pantones: input.pantones ?? 0, process: input.process, ink: input.ink, steps, levels: {}, prices: {} };
}

/** צד B כהצעה בפני עצמה (רק תחנות ההדפסה והגימור, בלי הצמדה ובלי משלוח) — לתמחור ולרמות */
export function sideBInput(input: QuoteInput): QuoteInput {
  const b = input.sideB ?? defaultSideB(input);
  const steps = {} as Record<StepId, boolean>;
  for (const step of STEPS) steps[step.id] = (SIDE_B_STEPS as readonly string[]).includes(step.id) ? b.steps[step.id as SideBStep] : false;
  steps.plates = steps.print;
  return {
    ...input,
    paperId: b.paperId,
    gsm: b.gsm,
    ton: b.ton,
    tonManual: b.tonManual,
    colors: b.colors,
    pantones: b.pantones,
    process: b.process,
    ink: b.ink,
    twoSided: false,
    steps,
    levels: b.levels,
    prices: b.prices,
    picks: {},
    layout: null,
    sideB: null,
    customSteps: [],
  };
}

/** התחנה בייצור שאליה תחנת ההצעה עוברת בפקע: מהמחירון (נערך במסך התמחור), אחרת ברירת המחדל */
export function stageOf(book: PriceBook | null | undefined, step: { id: string; centerId: string }): string {
  const saved = book?.stations.find((row) => row.stepId === step.id)?.stage;
  return saved === undefined ? step.centerId : saved;
}

export type QuoteInput = {
  customer: string;
  itemCode: string;
  description: string;
  /** הכמות הראשונה (תמיד tiers[0]); נשמר בנפרד בשביל ההזמנה וההעתקות */
  qty: number;
  /** 1 עד 6 מדרגות כמות שהמשתמש מקליד */
  tiers: number[];
  /** מחיר מכירה ליחידה לכל מדרגה (0 = עוד לא נקבע). הלקוח רואה רק אותו */
  sale: number[];
  ups: number;
  sheetW: number;
  sheetL: number;
  gsm: number;
  paperId: string;
  /** מחיר לטון: מהמחירון, אלא אם tonManual */
  ton: number;
  tonManual: boolean;
  /** פחת בגיליונות (ברירת מחדל מהמחירון, 250) */
  waste: number;
  colors: number;
  /** צבעי פנטון (ספוט) בנוסף לצבעים: כל אחד — הכנה (ערבוב, שטיפה) וריצה לגיליון מהמחירון, ונספר בפלטות ובקושי */
  pantones: number;
  process: boolean;
  /** דיו מיוחד: "" רגיל, צבע חמישי, מטאלי, הדפסת UV */
  ink: InkId;
  twoSided: boolean;
  /** DOT של המבלט; newDie: null = לפי מחסן המבלטים */
  dot: string;
  newDie: boolean | null;
  /** גיליונות במשטח (פירוק ומשלוח), יח׳ בקרטון וקרטונים במשטח (אריזה ומשלוח). 0 = חסר */
  sheetsPerPallet: number;
  perCarton: number;
  cartonsPerPallet: number;
  /** מאיפה הגיע כל אחד מהם: dot / quote / manual */
  sources: Record<string, string>;
  /** קושי שנבחר ידנית לתחנה (לפי מזהה התחנה); בלי ערך — אוטומטי */
  levels: Record<string, DifficultyId>;
  /** סידור הסכינים על הגיליון (קליטה מקובץ סכין / יחידה ממידות / מתמונה): אאוטים, מורכבות השטאנץ ועלות מבלט חדש. null = אין */
  layout: QuoteLayout | null;
  /** צד B (הצמדה דו־צדדית): נייר, הדפסה וגימורים משלו. null = כמו צד A / אין */
  sideB: SideB | null;
  shipCity: string;
  shipZone: string;
  glueType: string;
  picks: Record<string, string>;
  machines: Record<string, string>;
  /** סכום ידני לתחנה — קבוע לכל המדרגות */
  prices: Record<string, number>;
  steps: Record<StepId, boolean>;
  /** שדות ישנים: נקראים מהצעות קודמות, לא משפיעים על החישוב */
  difficulty: DifficultyId;
  difficulties: Record<string, DifficultyId>;
  marginPct: number;
  /** תנאי תשלום שנבחרו בהצעה; ריק = מכרטיס הלקוח (rules/payment-terms) */
  paymentTerms: string;
  /** עבודה חדשה (בעלים 25.10.2026): בשמירה נפתח פריט חדש GL-xxxxx (חדש · מהצעה) כשעוד אין מק״ט */
  newItem: boolean;
  /** מק״ט הלקוח לפריט החדש (לא חובה) */
  customerCode: string;
  /** הסוכן של ההצעה (בעלים 17.11: "שיוך סוכן להצעה - הוא גם יהיה חתום עליה"): user id של סוכן במפעל. ריק — בלי סוכן, חותם מי שמכין */
  agentId: string;
  /**
   * מרווח לכל מדרגה (בעלים 26.10.2026: "כל מדרגת כמות יהיה שליטה על המרווח עבורה"): מספר — המחיר ליחידה נגזר מהעלות
   * ומשתנה איתה; null — מחיר שהוקלד (sale). באותו סדר כמו tiers
   */
  tierMargins: (number | null)[];
  /** מרווח משלו למבלט חדש / לגלופות (dieTool, cliche). בלי — במרווח המדרגה */
  toolMargins: Record<string, number>;
  /**
   * מבלט חדש בשורה נפרדת (בעלים 12.11.2026: "מבלט חדש יהיה בשורה נפרדת אלא אם בחרתי להכניס"): המבלט יוצא מהעלות
   * ומהמחיר ליחידה, ומופיע במכתב ובהזמנה כחיוב משלו. false — בתוך המחיר ליחידה, כמו קודם (הצעות שנשמרו לפני כן)
   */
  dieApart: boolean;
  /** מחיר המבלט ללקוח כשהוא בשורה נפרדת; null — העלות במרווח של המבלט (toolMargins.dieTool; בלי — העלות) */
  diePrice: number | null;
  /** תוספות מחוץ למחיר היחידה (בעלים 12.11.2026: "לדוגמא לתוספת הטבעה"): שם, מחיר, חד־פעמי או ליחידה */
  extras: QuoteExtra[];
  /** שלבים חופשיים ("+ שלב"): שורות עלות עם שם, בסיס ומחיר. ריק — אין */
  customSteps: CustomStep[];
  /**
   * עוד פריטים באותה הצעה (בעלים 18.11.2026: "2 טאבים נוספים - לצורך תחשיב פריטים נוספים לאותה הצעה"). פריט 1 הוא
   * ההצעה עצמה; כאן פריטים 2–3, כל אחד עם תחשיב משלו. הלקוח, המשלוח, התנאים והסוכן — של ההצעה (SHARED_FIELDS). בפריט עצמו ריק
   */
  more: QuoteInput[];
};

/** פריטים בהצעה אחת, כולל הראשון (לשוניות במסך) */
export const MAX_ITEMS = 3;
/** שדות של ההצעה כולה — אחד לכל הפריטים, נשמר בפריט 1 */
export const SHARED_FIELDS = ["customer", "shipCity", "shipZone", "paymentTerms", "agentId"] as const;

function shared(from: QuoteInput): Pick<QuoteInput, (typeof SHARED_FIELDS)[number]> {
  return { customer: from.customer, shipCity: from.shipCity, shipZone: from.shipZone, paymentTerms: from.paymentTerms, agentId: from.agentId };
}

/** פריט i בהצעה (0 = הראשון, ההצעה עצמה). פריט נוסף — עם הלקוח, המשלוח, התנאים והסוכן של ההצעה */
export function itemAt(input: QuoteInput, i: number): QuoteInput {
  const extra = i > 0 ? input.more[i - 1] : undefined;
  return extra ? { ...extra, ...shared(input), more: [] } : input;
}

/** כל הפריטים בהצעה, הראשון קודם */
export function quoteItems(input: QuoteInput): QuoteInput[] {
  return [input, ...input.more.map((_, i) => itemAt(input, i + 1))];
}

/** ההצעה אחרי שינוי בפריט i: שדה של ההצעה כולה (לקוח, משלוח, תנאים, סוכן) שנערך בפריט נוסף — עובר לכל ההצעה */
export function putItem(input: QuoteInput, i: number, item: QuoteInput): QuoteInput {
  if (i <= 0 || i > input.more.length) return { ...item, more: input.more };
  const more = input.more.map((row, k) => (k === i - 1 ? { ...item, more: [] } : row));
  return { ...input, ...shared(item), more };
}

/** פריט נוסף ריק בהצעה (לשונית חדשה): כמו הצעה חדשה, עם הפחת של ההצעה */
export function addItem(input: QuoteInput): QuoteInput {
  if (input.more.length >= MAX_ITEMS - 1) return input;
  return { ...input, more: [...input.more, { ...newQuoteInput(input.waste), ...shared(input) }] };
}

/** הסרת פריט נוסף i (1 או 2). הראשון לא מוסר */
export function dropItem(input: QuoteInput, i: number): QuoteInput {
  return i > 0 ? { ...input, more: input.more.filter((_, k) => k !== i - 1) } : input;
}

/**
 * שלב חופשי (בעלים 2.12: "תוסיף גם אפשרות הוספת שלב"): שם, בסיס ומחיר — שורת עלות כמו תחנה (בעלות, במחיר ליחידה דרך המרווח,
 * במכתב ובהצעה השמורה). fixed — סכום אחד לכל כמות; sheet — לגיליון (× הגיליונות של המדרגה); k — ל־1000 יחידות
 */
export type CustomStep = { name: string; per: "fixed" | "sheet" | "k"; price: number };
export const MAX_CUSTOM_STEPS = 6;
export const CUSTOM_PREFIX = "custom:";

/** הסכום של שלב חופשי במדרגה: אותה נוסחה למסך, למכתב ולשמירה. שלב בלי שם או בלי מחיר — 0 */
export function customStepAmount(step: CustomStep, qty: number, sheets: number): number {
  if (!step.name.trim() || !(step.price > 0) || !(qty > 0)) return 0;
  const count = step.per === "sheet" ? sheets : step.per === "k" ? qty / 1000 : 1;
  return money(count * step.price);
}

/** תוספת מחוץ למחיר היחידה: once — סכום אחד להזמנה; unit — לכל יחידה (× הכמות) */
export type QuoteExtra = { name: string; price: number; per: "once" | "unit" };
/** תוספות בהצעה אחת: המכתב נשאר בעמוד A4 אחד */
export const MAX_EXTRAS = 4;
/** חיוב מחוץ למחיר היחידה, כמו שהמכתב וההזמנה רואים אותו: המבלט (כשהוא בשורה נפרדת) והתוספות */
export type QuoteCharge = { kind: "die" | "extra"; name: string; price: number; per: "once" | "unit" };

export function stationKey(step: { id: string; centerId: string }): string {
  return step.centerId || step.id;
}

export function grade(id: DifficultyId | undefined) {
  return DIFFICULTIES.find((row) => row.id === id) ?? DIFFICULTIES[1];
}

const isLevel = (v: unknown): v is DifficultyId => v === "easy" || v === "normal" || v === "hard";

export function readDifficulties(raw: unknown, fallback: DifficultyId): Record<string, DifficultyId> {
  const out: Record<string, DifficultyId> = {};
  for (const step of STEPS) out[stationKey(step)] = fallback;
  if (raw && typeof raw === "object") {
    for (const [key, value] of Object.entries(raw as Record<string, unknown>)) if (isLevel(value)) out[key] = value;
  }
  return out;
}

export type QuoteLine = {
  id: string;
  label: string;
  amount: number;
  centerId: string;
  /** הסבר קצר: רמה, תעריף, ספירה */
  grade: string;
  level: DifficultyId | "";
  /** נתון חסר — השורה לא מחושבת עד שממלאים */
  missing?: string;
};

/**
 * תחנות חובה (בעלים 28.10: "בכל התמחורים לא מופיע פירוק ואריזה. חייב להיות פירוק בכל עבודה שעוסקת שטאנץ, ובכל עבודה גם
 * אריזה"): פירוק עם כל שטאנץ, ואריזה בכל עבודה. חלות בכל מקום שבו הצעה נפתחת או נקראת (emptyQuote, readQuoteInput, דף
 * הסוכן, דוגמה במפעל ניסיון) ובמסך ההצעות (נעולות). לא בתוך calcQuote: במפעל ניסיון תחנה שאין לקונה יוצאת מהחישוב.
 */
export function requiredStep(id: StepId, steps: Partial<Record<StepId, boolean>>): boolean {
  return id === "pack" || (id === "strip" && Boolean(steps.die));
}
export function requiredSteps<T extends Partial<Record<StepId, boolean>>>(steps: T): T {
  return { ...steps, strip: Boolean(steps.strip || steps.die), pack: true };
}

export function emptyQuote(): QuoteInput {
  const steps = {} as Record<StepId, boolean>;
  for (const step of STEPS) steps[step.id] = step.id === "print" || step.id === "die" || step.id === "plates";
  Object.assign(steps, requiredSteps(steps));
  return {
    customer: "",
    itemCode: "",
    description: "",
    qty: 5000,
    tiers: [5000],
    sale: [],
    ups: 2,
    sheetW: 72,
    sheetL: 102,
    gsm: 350,
    paperId: "duplex-white",
    ton: 4300,
    tonManual: false,
    waste: 250,
    colors: 4,
    pantones: 0,
    process: true,
    ink: "",
    twoSided: false,
    dot: "",
    newDie: null,
    sheetsPerPallet: 0,
    perCarton: 0,
    cartonsPerPallet: 0,
    sources: {},
    levels: {},
    layout: null,
    sideB: null,
    shipCity: "",
    shipZone: "",
    glueType: "straight",
    picks: {},
    machines: {},
    prices: {},
    steps,
    difficulty: "normal",
    difficulties: readDifficulties(undefined, "normal"),
    marginPct: 0,
    paymentTerms: "",
    newItem: false,
    customerCode: "",
    agentId: "",
    tierMargins: [],
    toolMargins: {},
    dieApart: false,
    diePrice: null,
    extras: [],
    customSteps: [],
    more: [],
  };
}

/** הצעה חדשה במסך ההצעות: פירוק, אריזה ומשלוח בפנים (בעלים 25.10: "לא רואה פירוק - לא רואה אריזה - לא רואה משלוח") */
export function newQuoteInput(waste?: number): QuoteInput {
  const base = emptyQuote();
  // הצעה חדשה במסך ההצעות: המבלט בשורה נפרדת (בעלים 12.11). דף הסוכן ומפעל ניסיון — כמו קודם
  return { ...base, waste: waste ?? base.waste, steps: { ...base.steps, strip: true, pack: true, ship: true }, dieApart: true };
}

/** סוגי הנייר של המפעל: מהמחירון (בעלים 31.10.2026: "חסר הוספה או הסרה של סוגים"); בלי מחירון — סוגי הפתיחה */
export function papersOf(book: PriceBook | null | undefined): { id: string; name: string; ton: number }[] {
  return book?.papers?.length ? book.papers : PAPERS.map((paper) => ({ ...paper }));
}

/** שם סוג הנייר (להזמנה, למכתב): מהמחירון, אחרת מסוגי הפתיחה; לא ידוע — "" */
export function paperName(id: string, book?: PriceBook | null): string {
  return (papersOf(book).find((paper) => paper.id === id) ?? PAPERS.find((paper) => paper.id === id))?.name ?? "";
}

/** סוג נייר לפי המזהה: מהמחירון, אחרת מסוגי הפתיחה (הצעה עם סוג שהוסר), אחרת דופלקס גב לבן */
export function paperOf(id: string, book?: PriceBook | null): { id: string; name: string; ton: number } {
  return papersOf(book).find((paper) => paper.id === id) ?? PAPERS.find((paper) => paper.id === id) ?? PAPERS[2];
}

export function sheetPrice(width: number, length: number, gsm: number, ton: number): number {
  if (width <= 0 || length <= 0 || gsm <= 0 || ton <= 0) return 0;
  return (width * length * gsm * ton) / 10_000_000_000;
}

function money(n: number): number {
  return Math.round(n * 100) / 100;
}

export const ZONES = [
  { id: "north", name: "צפון", first: 450, next: 180, places: ["כרמיאל", "נהריה", "עכו", "צפת", "קריית שמונה", "טבריה", "עפולה", "מעלות", "שלומי", "יקנעם", "מגדל העמק"] },
  { id: "haifa", name: "חיפה והקריות", first: 380, next: 150, places: ["חיפה", "קריית אתא", "קריית ביאליק", "קריית מוצקין", "קריית ים", "קריית חיים", "נשר", "טירת כרמל"] },
  { id: "sharon", name: "שרון", first: 420, next: 160, places: ["נתניה", "חדרה", "כפר סבא", "רעננה", "הרצליה", "הוד השרון", "רמת השרון", "זכרון", "בנימינה", "פרדס חנה", "קיסריה"] },
  { id: "center", name: "מרכז", first: 480, next: 170, places: ["תל אביב", "רמת גן", "גבעתיים", "חולון", "בת ים", "פתח תקווה", "בני ברק", "ראשון", "אור יהודה"] },
  { id: "jerusalem", name: "ירושלים", first: 560, next: 190, places: ["ירושלים", "מעלה אדומים", "בית שמש"] },
  { id: "shfela", name: "שפלה", first: 500, next: 180, places: ["רחובות", "נס ציונה", "לוד", "רמלה", "מודיעין", "יבנה"] },
  { id: "south", name: "דרום", first: 650, next: 220, places: ["אשדוד", "אשקלון", "קריית גת", "באר שבע", "שדרות", "נתיבות", "אופקים", "דימונה"] },
  { id: "eilat", name: "אילת והערבה", first: 1400, next: 400, places: ["אילת", "אילות", "ערבה"] },
] as const;

export type ZoneId = (typeof ZONES)[number]["id"] | "unknown";

export const UNKNOWN_ZONE = { id: "unknown" as const, name: "לא זוהה", first: 520, next: 180 };

export function zoneOf(city: string, forced: string, book?: PriceBook | null) {
  const priced = (zone: { id: string; name: string; first: number; next: number }) => {
    const saved = book?.zones?.find((row) => row.id === zone.id);
    return saved ? { ...zone, first: saved.first, next: saved.next } : zone;
  };
  const picked = ZONES.find((zone) => zone.id === forced);
  if (picked) return priced(picked);
  // «קרית» ו־«קריית» הן אותה עיר; גרשיים לא משנים.
  const text = city.replace(/[״"]/g, "").replace(/קרית/g, "קריית");
  const found = ZONES.find((zone) => zone.places.some((place) => text.includes(place)));
  return priced(found ?? UNKNOWN_ZONE);
}

/** הערכת משטחים לפי משקל — רק כשאין לא גיליונות במשטח ולא אריזת מאסטר */
export function estimatePallets(sheets: number, width: number, length: number, gsm: number): number {
  if (sheets <= 0) return 0;
  const kgEach = (width * length * gsm) / 10_000_000;
  const byWeight = kgEach > 0 ? Math.floor(700 / kgEach) : 2800;
  const byHeight = Math.floor(1100 / Math.max(0.25, gsm / 800));
  const perPallet = Math.max(400, Math.min(byWeight || 2800, byHeight || 2800));
  return Math.max(1, Math.ceil(sheets / perPallet));
}

export const GLUE_TYPES = [
  { id: "straight", name: "הדבקה ישרה", unit: 0.08, setup: 280, level: "easy" },
  { id: "auto", name: "אוטומטית", unit: 0.14, setup: 400, level: "normal" },
  { id: "crash", name: "הקמה", unit: 0.18, setup: 560, level: "normal" },
  { id: "c4", name: "4 פינות", unit: 0.24, setup: 780, level: "hard" },
  { id: "c4crash", name: "4 פינות עם הקמה", unit: 0.28, setup: 960, level: "hard" },
  { id: "c6", name: "6 פינות", unit: 0.36, setup: 1250, level: "hard" },
] as const;

export function glueOf(id: string) {
  return GLUE_TYPES.find((row) => row.id === id) ?? GLUE_TYPES[0];
}

/** קושי השטאנץ לפי האאוטים — נשאר לתאימות (ההערה בהזמנה); הקושי בתמחור — autoLevels */
export function dieFromUps(ups: number): { id: DifficultyId; note: string } {
  const n = Math.max(1, Math.round(ups) || 1);
  const id: DifficultyId = n <= 1 ? "easy" : n <= 3 ? "normal" : "hard";
  return { id, note: `${n} אאוטים` };
}

export type Freight = { pallets: number; zone: string; zoneId: ZoneId | string; first: number; next: number; amount: number; basis: string };

export function palletsOf(input: Pick<QuoteInput, "perCarton" | "cartonsPerPallet" | "sheetsPerPallet" | "sheetW" | "sheetL" | "gsm">, qty: number, sheets: number): { pallets: number; basis: string } {
  if (qty <= 0) return { pallets: 0, basis: "" };
  if (input.perCarton > 0 && input.cartonsPerPallet > 0) {
    return { pallets: Math.max(1, Math.ceil(Math.ceil(qty / input.perCarton) / input.cartonsPerPallet)), basis: "לפי אריזת המאסטר" };
  }
  if (input.sheetsPerPallet > 0) return { pallets: Math.max(1, Math.ceil(sheets / input.sheetsPerPallet)), basis: "לפי גיליונות במשטח" };
  return { pallets: estimatePallets(sheets, input.sheetW, input.sheetL, input.gsm), basis: "הערכה לפי משקל" };
}

export function freightOf(input: QuoteInput, sheets: number, qty = input.qty, book?: PriceBook | null): Freight {
  const zone = zoneOf(input.shipCity, input.shipZone, book);
  const { pallets, basis } = palletsOf(input, qty, sheets);
  const amount = pallets <= 0 ? 0 : money(zone.first + Math.max(0, pallets - 1) * zone.next);
  return { pallets, zone: zone.name, zoneId: zone.id, first: zone.first, next: zone.next, amount, basis };
}

export function readPrices(raw: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== "object") return out;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
    if (key.length <= 40 && Number.isFinite(n) && n >= 0) out[key.slice(0, 40)] = Math.round(n * 100) / 100;
  }
  return out;
}

export type Grades = Record<DifficultyId, number>;

export type PriceBook = {
  stations: {
    stepId: string;
    hasSetup: boolean;
    runUnit?: "sheet" | "unit";
    setup: Grades;
    run?: Grades;
    /** תעריף למ״ר של גיליון (למינציה, הצמדה) — נוסף לריצה */
    area?: Grades;
    /** גיליונות / יחידות שכלולים בהכנה (הדפסה, לכה, שטאנץ: 1000) */
    included?: number;
    /** פלטות: מחיר לפלטה (אם מולא — במקום הסכום הקבוע). אריזה: מחיר לקרטון */
    each?: number;
    /** בחירות (סוג הדבקה, סוג הצמדה): מחליפות את מחיר הרמה. area — תעריף מ״ר משלה (הצמדה) */
    options: { id: string; name: string; setup: number; run: number; area?: number; setupBy?: Grades; runBy?: Grades }[];
    /** התחנה בייצור (plant stage); "" = עלות בלבד, לא נכנסת למסלול */
    stage?: string;
  }[];
  inks?: { id: string; name: string; setup: number; run: number }[];
  /** פנטון: לכל צבע ספוט — הכנה, ולגיליון מעל הכלולים בהכנה */
  pantone?: { setup: number; run: number };
  papers?: { id: string; name: string; ton: number; byGsm: { gsm: number; ton: number }[] }[];
  zones?: { id: string; first: number; next: number }[];
  waste?: number;
  /** מעל הגרמאז׳ הזה (כולל) הדפסה ושטאנץ קשים */
  heavyGsm?: number;
  /** גיליונות במשטח לפי עובי: גובה ערימה (ס״מ), עובי לגרם (מיקרון), תוספת הצמדה (מ״מ) */
  palletHeightCm?: number;
  /** קרטון מאסטר להערכת יח׳ בקרטון כשאין אריזה שמורה (ס״מ, פנים) */
  cartonCm?: { l: number; w: number; h: number };
  /** תוקף ההצעה במכתב (ימים) */
  quoteValidDays?: number;
  micronsPerGsm?: number;
  mountMm?: number;
  /** גל B בהצמדה: תוספת ₪ למ״ר (ברירת מחדל 0.20) */
  fluteBArea?: number;
  /** קרטון גדול (מחיר אריזה קשה): עד כך קרטונים במשטח */
  bigCartonPallet?: number;
  /** סידור סכינים: ספי מורכבות השטאנץ ותעריפי מבלט חדש לפי מטר */
  dieLayout?: DieLayoutRules;
};

/**
 * כמה גיליונות נכנסים למשטח לפי העובי: גובה הערימה ÷ עובי הגיליון. העובי מהמשקל המרחבי (גר׳ × מיקרון לגרם),
 * והצמדה מוסיפה את עובי הגלי — לכן גיליון מוצמד קל יותר תופס הרבה יותר מקום.
 * מכויל מול האקסל: 300–340 גר׳ ≈ 1800, 240–300 ≈ 2000, 340–400 ≈ 1600; הצמדה על 220 גר׳ ≈ 600. מעוגל ל־50 למטה.
 */
export function sheetsPerPalletByThickness(input: Pick<QuoteInput, "gsm" | "steps">, book?: PriceBook | null): number {
  if (!(input.gsm > 0)) return 0;
  const height = (book?.palletHeightCm ?? 75) * 10;
  const micron = book?.micronsPerGsm ?? 1.3;
  const full = input as Partial<QuoteInput>;
  const both = full.picks && full.twoSided !== undefined ? sideBActive(full as QuoteInput) : false;
  const flute = input.steps.mount ? (full.picks ? fluteOf(full as QuoteInput) : "E") : "";
  const sideBGsm = both ? (full.sideB?.gsm ?? input.gsm) : 0;
  // תוספת ההצמדה במחירון מכוילת על גל E (הצמדה על 220 גר׳ ≈ 550 במשטח); גל B — פי שניים
  const fluteMm = flute ? (book?.mountMm ?? 1) * (flute === "B" ? 2 : 1) : 0;
  const caliper = ((input.gsm + sideBGsm) * micron) / 1000 + fluteMm;
  if (!(caliper > 0) || !(height > 0)) return 0;
  return Math.max(50, Math.floor(height / caliper / 50) * 50);
}

/** כמה שכבות וכמה משטח הגיליון תופסת קופסה מודבקת שטוחה, לפי סוג ההדבקה (כויל: 72×102, 2 אאוטים, 300 גר׳, ישרה ≈ 250 בקרטון) */
const FOLD: Record<string, { layers: number; foot: number }> = {
  straight: { layers: 2, foot: 0.5 },
  auto: { layers: 2.2, foot: 0.5 },
  crash: { layers: 3, foot: 0.46 },
  c4: { layers: 4, foot: 0.4 },
  c4crash: { layers: 4.4, foot: 0.38 },
  c6: { layers: 5, foot: 0.34 },
};

export const DEFAULT_CARTON_CM = { l: 56, w: 36, h: 25 };

/**
 * יח׳ בקרטון כשאין אריזה שמורה (בעלים, 25.10.2026: "לא רואה אריזה"): נפח הקרטון × 78% ÷ נפח קופסה שטוחה —
 * שטח היחידה על הגיליון × חלק שהיא תופסת אחרי ההדבקה × עובי × שכבות. בלי הדבקה — גיליון שטוח אחד.
 * הערכה: אריזה שמורה של ה־DOT או ערך שנרשם ביד מנצחים. מעוגל ל־10 למטה (מעל 50).
 */
export function perCartonByVolume(input: QuoteInput, book?: PriceBook | null): number {
  const ups = Math.max(1, Math.round(input.ups) || 1);
  if (!(input.sheetW > 0) || !(input.sheetL > 0) || !(input.gsm > 0)) return 0;
  const perSheet = sheetsPerPalletByThickness(input, book);
  const height = (book?.palletHeightCm ?? 75) * 10;
  const caliperCm = perSheet > 0 ? height / perSheet / 10 : (input.gsm * (book?.micronsPerGsm ?? 1.3)) / 10_000;
  const blank = (input.sheetW * input.sheetL) / ups;
  const fold = input.steps.glue ? (FOLD[glueOf(input.picks.glue || input.glueType).id] ?? FOLD.straight!) : { layers: 1, foot: 1 };
  const carton = book?.cartonCm ?? DEFAULT_CARTON_CM;
  const room = carton.l * carton.w * carton.h * 0.78;
  const each = blank * fold.foot * caliperCm * fold.layers;
  if (!(each > 0) || !(room > 0)) return 0;
  const n = Math.max(4, Math.min(3000, Math.floor(room / each)));
  return n > 50 ? Math.floor(n / 10) * 10 : n;
}

/**
 * חומר הקרטון של ההצעה לכלי הסכינים (בעלים, 22.10.2026): בלי הצמדה — דופלקס בעובי הנייר; הצמדה על גל E / B — הגל.
 * אותו חישוב עובי כמו גובה המשטח (sheetsPerPalletByThickness), כדי שהרמז בכלי יראה את המספר של ההצעה
 */
export function quoteBoard(input: QuoteInput, book?: PriceBook | null): QuoteBoard {
  const flute = input.steps.mount ? fluteOf(input) : "";
  return boardFromQuote({
    mount: Boolean(input.steps.mount),
    flute,
    gsm: input.gsm,
    sideBGsm: sideBActive(input) ? (input.sideB?.gsm ?? input.gsm) : 0,
    micronsPerGsm: book?.micronsPerGsm ?? 1.3,
    mountMm: book?.mountMm ?? 1,
  });
}

/** מחיר לטון מהמחירון: שורה לגרמאז׳ הזה, אחרת המחיר הכללי של הסוג */
export function tonFor(book: PriceBook | null | undefined, paperId: string, gsm: number): number {
  const row = book?.papers?.find((paper) => paper.id === paperId);
  if (!row) return paperOf(paperId).ton;
  return row.byGsm.find((g) => g.gsm === gsm)?.ton ?? row.ton;
}

export function quoteTon(input: Pick<QuoteInput, "tonManual" | "ton" | "paperId" | "gsm">, book?: PriceBook | null): number {
  return input.tonManual && input.ton > 0 ? input.ton : tonFor(book, input.paperId, input.gsm);
}

/** המבלט חדש: מה שנבחר, אחרת — אין DOT במחסן */
export function isNewDie(input: Pick<QuoteInput, "newDie">, inStore: boolean | null): boolean {
  if (input.newDie !== null && input.newDie !== undefined) return input.newDie;
  return inStore === null ? true : !inStore;
}

export type LevelInfo = { stepId: string; auto: DifficultyId; used: DifficultyId; why: string; manual: boolean };

const up = (level: DifficultyId): DifficultyId => (level === "easy" ? "normal" : "hard");

/**
 * קושי לכל תחנה. בסיס רגיל; עבודה חוזרת (המבלט במחסן) בלי פויל ובלי חלון על נייר רגיל — קל.
 * צבעים: 1–2 בלי פרוצס קל, מעל 4 או מטאלי קשה. גרמאז׳ גבוה — הדפסה ושטאנץ קשים. הצמדה — שטאנץ קשה.
 * פויל מעלה את כל העבודה רמה אחת. הדבקה לפי הסוג. ידני — מנצח.
 */
export function autoLevels(input: QuoteInput, book: PriceBook | null | undefined, newDie: boolean): LevelInfo[] {
  const heavy = (book?.heavyGsm ?? 400) > 0 ? (book?.heavyGsm ?? 400) : 400;
  const foil = input.steps.foil;
  const windowed = input.steps.window;
  const thick = input.gsm >= heavy;
  const repeat = Boolean(input.dot.trim()) && !newDie && !foil && !windowed && !thick;
  const base: DifficultyId = repeat ? "easy" : "normal";
  const baseWhy = repeat ? "עבודה חוזרת" : "";
  const out: LevelInfo[] = [];
  const pantones = Math.max(0, input.pantones ?? 0);
  const inks = Math.max(0, input.colors) + pantones;
  const inkWhy = pantones ? `${input.colors} צבעים + ${pantones} פנטון` : `${input.colors} צבעים`;
  for (const step of STEPS) {
    if (step.id === "ship") continue;
    if (step.id === "pack") {
      // מחיר האריזה לפי גודל הקרטון: מעט קרטונים במשטח = קרטון גדול
      // הסף כבוי כברירת מחדל (0): פריט נפחי לא נמדד במספר קרטונים — בוחרים "קשה" בהצעה לקרטון גדול
      const big = book?.bigCartonPallet ?? 0;
      const large = big > 0 && input.cartonsPerPallet > 0 && input.cartonsPerPallet <= big;
      const manual = isLevel(input.levels.pack) ? input.levels.pack : null;
      const auto: DifficultyId = large ? "hard" : "normal";
      const why = large ? `${input.cartonsPerPallet} קרטונים במשטח · קרטון גדול` : "קרטון רגיל — לקרטון גדול: קשה";
      out.push({ stepId: "pack", auto, used: manual ?? auto, why, manual: Boolean(manual) });
      continue;
    }
    let level: DifficultyId = base;
    const why: string[] = baseWhy ? [baseWhy] : [];
    if (step.id === "print") {
      // צבעים + פנטונים: 5 ומעלה — קשה; עד 2 בלי פרוצס — קל
      if (inks > 4) {
        level = "hard";
        why.push(inkWhy);
      } else if (inks > 0 && inks <= 2 && !input.process) {
        level = "easy";
        why.push(inkWhy);
      }
      if (thick) {
        level = "hard";
        why.push(`${input.gsm} גר׳`);
      }
    }
    if (step.id === "die") {
      // סידור מקובץ הסכין: הרמה מהסידור עצמו (סכין לגיליון, אאוטים, חיתוכים פנימיים, רדיוסים, פרפורציה)
      if (input.layout) {
        const fromLayout = dieLevelFromLayout(input.layout.metrics, book?.dieLayout);
        level = fromLayout.level;
        why.splice(0, why.length, fromLayout.why);
      }
      if (thick) {
        level = "hard";
        why.push(`${input.gsm} גר׳`);
      }
      if (input.steps.mount) {
        level = "hard";
        why.push("הצמדה");
      }
    }
    if (step.id === "plates" && (input.ink || inks > 4)) {
      level = "hard";
      why.push(input.ink ? (INKS.find((ink) => ink.id === input.ink)?.name ?? "") : inkWhy);
    }
    if (step.id === "glue") {
      const kind = glueOf(input.picks.glue || input.glueType);
      level = kind.level;
      why.splice(0, why.length, kind.name);
    }
    // גלופות קיימות בגלל הפויל — הפויל לא מעלה אותן רמה (כמו מבלט חדש)
    if (step.id === "foil" || step.id === "strip" || step.id === "dieTool" || step.id === "cliche") {
      level = "normal";
      why.length = 0;
    }
    if (foil && step.id !== "foil" && step.id !== "strip" && step.id !== "dieTool" && step.id !== "cliche") {
      level = up(level);
      why.push("פויל");
    }
    const manual = isLevel(input.levels[step.id]) ? input.levels[step.id] : null;
    out.push({ stepId: step.id, auto: level, used: manual ?? level, why: why.join(" · "), manual: Boolean(manual) });
  }
  return out;
}

/** תחנות שתעריף הפתיחה שלהן 0: בלי מחיר במחירון השורה מסומנת "לא הוגדר מחיר" (חסר — לא נשלח ללקוח במחיר שגוי) */
export const UNPRICED_WARN = new Set<string>(["assemble"]);
export const UNPRICED = "לא הוגדר מחיר — ניהול → מחירון → תחנות ובחירות";

export type TierCalc = {
  qty: number;
  sheets: number;
  lines: QuoteLine[];
  cost: number;
  unitCost: number;
  sale: number;
  saleTotal: number;
  /** מרווח באחוזים: מחיר מכירה ÷ עלות ליחידה − 1. null = אין מחיר מכירה */
  margin: number | null;
  freight: Freight;
  missing: string[];
  /** שורות שיצאו מהעלות ומהמחיר ליחידה: המבלט החדש כשהוא בשורה נפרדת (dieApart) */
  apart: QuoteLine[];
};

export function quoteTiers(input: Pick<QuoteInput, "tiers" | "qty">): number[] {
  const list = (input.tiers ?? []).map((n) => Math.max(0, Math.round(Number(n) || 0))).filter((n) => n > 0).slice(0, MAX_TIERS);
  if (list.length) return list;
  return input.qty > 0 ? [Math.round(input.qty)] : [];
}

function rate(grades: Grades | undefined, level: DifficultyId): number {
  return grades?.[level] ?? 0;
}

function fmtRate(n: number): string {
  return String(Math.round(n * 10000) / 10000);
}

/** עלות מלאה למדרגה אחת */
function tierCost(input: QuoteInput, book: PriceBook | null | undefined, qty: number, sale: number, levels: LevelInfo[], newDie: boolean, sheetCost: number, palletGuess = false, levelsB: LevelInfo[] = [], cartonGuess = false): TierCalc {
  const ups = Math.max(1, Math.round(input.ups) || 1);
  const waste = Number.isFinite(input.waste) && input.waste >= 0 ? Math.round(input.waste) : (book?.waste ?? 250);
  const sheets = qty > 0 ? Math.ceil(qty / ups) + waste : 0;
  const area = input.sheetW > 0 && input.sheetL > 0 ? (input.sheetW * input.sheetL) / 10_000 : 0;
  // דו־צדדי בלי הצמדה: אותו גיליון מודפס משני הצדדים. עם הצמדה: לצד B גיליון משלו (שורות "צד B" למטה)
  const withSideB = sideBActive(input);
  const sides = input.twoSided && !withSideB ? 2 : 1;
  const colors = Math.max(0, input.colors);
  const pantones = Math.max(0, input.pantones ?? 0);
  const freight = freightOf(input, sheets, qty, book);
  const lines: QuoteLine[] = [
    { id: "paper", label: "נייר", amount: money(sheets * sheetCost), centerId: "paper", grade: `${sheets.toLocaleString("he-IL")} גיליונות × ${fmtRate(money(sheetCost * 1000) / 1000)}`, level: "" },
  ];
  const missing: string[] = [];
  for (const step of STEPS) {
    const on =
      step.id === "plates" ? input.steps.print : step.id === "dieTool" ? input.steps.die && newDie : step.id === "cliche" ? input.steps.foil || input.steps.emboss : input.steps[step.id];
    if (!on) continue;
    const rule = book?.stations.find((row) => row.stepId === step.id);
    const levelInfo = levels.find((row) => row.stepId === step.id);
    const level: DifficultyId = levelInfo?.used ?? "normal";
    const basis = BASIS[step.id];
    const unit = rule?.runUnit === "unit" ? "unit" : "sheet";
    const count = unit === "unit" ? qty : sheets;
    const levelName = grade(level).name;
    let amount = 0;
    let note = "";
    let lack = "";
    if (basis === "over" || basis === "run") {
      const pick = input.picks[step.id] || (step.id === "glue" ? input.glueType : step.id === "mount" ? mountType(input) : "");
      // סוג שנבחר מהרשימה: עם מחיר לכל רמה (בעלים 31.10) — העמודה של הרמה של העבודה, גם כשנקבעה ידנית.
      // בחירה שנשמרה עם מחיר אחד — המחיר שלה, אלא אם הרמה שונתה ידנית (כמו קודם)
      const found = rule?.options.find((row) => row.id === pick);
      const choice = found && (found.setupBy || !levelInfo?.manual) ? found : undefined;
      const choiceSetup = choice ? (choice.setupBy ? rate(choice.setupBy, level) : choice.setup) : 0;
      const choiceRun = choice ? (choice.runBy ? rate(choice.runBy, level) : choice.run) : 0;
      // 0 בהכנה או בריצה — המחיר של התחנה באותה רמה
      const setup = rule?.hasSetup ? (choiceSetup > 0 ? choiceSetup : rate(rule.setup, level)) : 0;
      const runRate = choiceRun > 0 ? choiceRun : rate(rule?.run, level);
      // גל B בהצמדה: תוספת למ״ר על המחיר (לפי הסוג או הרמה)
      const fluteB = step.id === "mount" && fluteOf(input) === "B" ? (book?.fluteBArea ?? FLUTE_B_AREA) : 0;
      const areaRate = unit === "sheet" ? (choice && choice.area != null ? choice.area : rate(rule?.area, level)) + fluteB : 0;
      const included = basis === "over" ? Math.max(0, rule?.included ?? 1000) : Math.max(0, rule?.included ?? 0);
      const counted = Math.max(0, count - included);
      const passes = step.id === "print" ? sides : 1;
      const perEach = runRate + areaRate * area;
      amount = (counted * perEach + setup) * passes;
      const ink = step.id === "print" && input.ink ? (book?.inks ?? INKS).find((row) => row.id === input.ink) : undefined;
      if (ink) amount += (counted * ink.run + ink.setup) * passes;
      // פנטון: לכל צבע ספוט הכנה וריצה לגיליון (מהמחירון)
      const spot = step.id === "print" && pantones > 0 ? (book?.pantone ?? { setup: 0, run: 0 }) : null;
      if (spot) amount += (counted * spot.run + spot.setup) * pantones * passes;
      const parts = [choice ? choice.name : levelName];
      if (spot) parts.push(`${pantones} פנטון × (+${spot.setup}${spot.run ? ` +${fmtRate(spot.run)} לגיליון` : ""})`);
      if (step.id === "mount" && fluteOf(input)) parts.push(`גל ${fluteOf(input)}${fluteB ? ` +${fmtRate(fluteB)} למ״ר` : ""}`);
      if (ink) parts.push(`${ink.name} +${fmtRate(ink.run)} +${ink.setup}`);
      if (perEach > 0) parts.push(`${fmtRate(perEach)} ${unit === "unit" ? "ליחידה" : "לגיליון"}${included > 0 ? ` מעל ${included.toLocaleString("he-IL")}` : ""}`);
      if (setup > 0) parts.push(`הכנה ${setup}`);
      if (passes > 1) parts.push("דו־צדדי");
      note = parts.join(" · ");
    } else if (basis === "pallet") {
      const per = rate(rule?.run, level);
      if (input.sheetsPerPallet > 0) {
        amount = (sheets / input.sheetsPerPallet) * per;
        note = `${levelName} · ${fmtRate(sheets / input.sheetsPerPallet)} משטחים × ${per}${palletGuess ? " · משטח לפי עובי" : ""}`;
      } else lack = "חסרה כמות במשטח (גיליונות) — חסר משקל נייר";
    } else if (basis === "carton") {
      // מחיר לקרטון שנשמר במחירון ישן (each) מנצח; אחרת לפי רמה — גודל הקרטון
      const each = (rule?.each ?? 0) > 0 ? rule!.each! : rate(rule?.run, level);
      if (input.perCarton > 0) {
        const cartons = Math.ceil(qty / input.perCarton);
        amount = cartons * each;
        note = `${levelName} · ${cartons.toLocaleString("he-IL")} קרטונים × ${each}${cartonGuess ? ` · ${input.perCarton} בקרטון לפי הערכה` : ""}`;
      } else lack = "חסרות יח׳ בקרטון";
    } else if (basis === "fixed") {
      const each = step.id === "plates" ? (rule?.each ?? 0) : 0;
      if (step.id === "cliche") {
        // גלופה לכל עבודה בתחנת הפויל: הטבעה / פויל אחת, הבלטה אחת
        const count = (input.steps.foil ? 1 : 0) + (input.steps.emboss ? 1 : 0);
        const each = rate(rule?.setup, level);
        amount = each * count;
        note = `${levelName} · ${count === 1 ? "גלופה אחת" : `${count} גלופות`} × ${each}`;
      } else if (step.id === "dieTool" && input.layout) {
        // מבלט חדש לפי אורך הסכינים בסידור
        const est = newDieCost(input.layout.metrics, book?.dieLayout);
        amount = est.amount;
        note = est.note;
      } else if (each > 0) {
        amount = each * Math.max(1, colors + pantones) * sides;
        note = `${Math.max(1, colors + pantones) * sides} פלטות × ${each}`;
      } else {
        amount = rate(rule?.setup, level) * (step.id === "plates" ? sides : 1);
        note = `${levelName} · קבוע${step.id === "plates" && sides > 1 ? " · דו־צדדי" : ""}`;
      }
    } else if (basis === "ship") {
      amount = freight.amount;
      note = `${freight.pallets} משטחים · ${freight.zone} · ${freight.basis}`;
    }
    // תחנה שהמחירון לא תמחר (הקמה ידנית, פתיחה 0): לא מציעים מחיר שגוי בשקט — "לא הוגדר מחיר" עד שממלאים במחירון או ידנית
    if (UNPRICED_WARN.has(step.id) && !(amount > 0)) lack = UNPRICED;
    if (input.prices[step.id] != null) {
      amount = input.prices[step.id]!;
      note = "ידני · קבוע לכל הכמויות";
      lack = "";
    }
    if (lack) missing.push(`${step.label}: ${lack}`);
    lines.push({ id: step.id, label: step.label, amount: money(amount), centerId: step.centerId, grade: note, level: basis === "ship" ? "" : level, ...(lack ? { missing: lack } : {}) });
  }
  // שלבים חופשיים: אחרי התחנות, לפני צד B
  (input.customSteps ?? []).slice(0, MAX_CUSTOM_STEPS).forEach((custom, i) => {
    if (!custom.name.trim() || !(custom.price > 0)) return;
    const basis = custom.per === "sheet" ? `${sheets.toLocaleString("he-IL")} גיליונות × ${fmtRate(custom.price)}` : custom.per === "k" ? `${fmtRate(qty / 1000)} × 1000 יח׳ × ${fmtRate(custom.price)}` : "סכום קבוע";
    lines.push({ id: `${CUSTOM_PREFIX}${i}`, label: custom.name.trim(), amount: customStepAmount(custom, qty, sheets), centerId: "", grade: `שלב נוסף · ${basis}`, level: "" });
  });
  // צד B: נייר, הדפסה, פלטות וגימורים משלו — אותן נוסחאות, עם הנתונים של צד B
  if (withSideB) {
    const b = sideBInput(input);
    const bCost = sheetPrice(b.sheetW, b.sheetL, b.gsm, quoteTon(b, book));
    const bTier = tierCost(b, book, qty, 0, levelsB.length ? levelsB : autoLevels(b, book, false), false, bCost);
    for (const line of bTier.lines) lines.push({ ...line, id: `b:${line.id}`, label: `${line.label} · צד B` });
    for (const lack of bTier.missing) missing.push(`צד B · ${lack}`);
  }
  // מבלט בשורה נפרדת: לא בעלות ולא במחיר ליחידה — חיוב משלו (charges)
  const apart = input.dieApart ? lines.filter((line) => line.id === "dieTool") : [];
  const kept = apart.length ? lines.filter((line) => line.id !== "dieTool") : lines;
  const cost = money(kept.reduce((sum, line) => sum + line.amount, 0));
  const unitCost = qty > 0 ? Math.round((cost / qty) * 10000) / 10000 : 0;
  const cleanSale = Number.isFinite(sale) && sale > 0 ? Math.round(sale * 10000) / 10000 : 0;
  const margin = cleanSale > 0 && unitCost > 0 ? Math.round((cleanSale / unitCost - 1) * 1000) / 10 : null;
  return { qty, sheets, lines: kept, cost, unitCost, sale: cleanSale, saleTotal: money(cleanSale * qty), margin, freight, missing, apart };
}

export type QuoteCalc = {
  /** המדרגה הראשונה — לתאימות: גיליונות, שורות, עלות */
  sheets: number;
  sheetCost: number;
  ton: number;
  lines: QuoteLine[];
  cost: number;
  /** מחיר המכירה של המדרגה הראשונה: סך הכול וליחידה (מה שהלקוח רואה) */
  total: number;
  unit: number;
  route: string[];
  freight: Freight;
  tiers: TierCalc[];
  levels: LevelInfo[];
  /** רמות צד B (הצמדה דו־צדדית); ריק — אין צד B */
  levelsB: LevelInfo[];
  newDie: boolean;
  missing: string[];
  /** גיליונות במשטח שהחישוב השתמש בהם, ואם הם הערכה לפי עובי */
  sheetsPerPallet: number;
  palletGuess: boolean;
  /** יח׳ בקרטון שהחישוב השתמש בהם, ואם הם הערכה לפי נפח */
  perCarton: number;
  cartonGuess: boolean;
  /** עלות המבלט החדש כשהוא בשורה נפרדת (0 — אין, או בתוך המחיר ליחידה) */
  dieCost: number;
  /** החיובים מחוץ למחיר היחידה: המבלט (כשהוא בשורה נפרדת) והתוספות עם שם ומחיר */
  charges: QuoteCharge[];
};

/** מחיר המבלט ללקוח בשורה נפרדת: מה שהוקלד, אחרת העלות במרווח של המבלט, אחרת במרווח הנעול של הכמות הראשונה */
export function diePriceOf(input: Pick<QuoteInput, "diePrice" | "toolMargins" | "tierMargins">, dieCost: number): number {
  if (input.diePrice != null && Number.isFinite(input.diePrice) && input.diePrice >= 0) return money(input.diePrice);
  const margin = input.toolMargins.dieTool ?? input.tierMargins[0] ?? 0;
  return dieCost > 0 ? Math.round(dieCost * (1 + margin / 100)) : 0;
}

/** החיובים מחוץ למחיר היחידה: המבלט (חד־פעמי) ואחריו התוספות. תוספת בלי שם או בלי מחיר לא נכנסת */
export function quoteCharges(input: Pick<QuoteInput, "extras" | "diePrice" | "toolMargins" | "tierMargins">, dieCost: number): QuoteCharge[] {
  const out: QuoteCharge[] = [];
  const die = diePriceOf(input, dieCost);
  if (dieCost > 0 && die > 0) out.push({ kind: "die", name: "מבלט (סכין) חדש", price: die, per: "once" });
  for (const extra of (input.extras ?? []).slice(0, MAX_EXTRAS)) {
    if (extra.name.trim() && extra.price > 0) out.push({ kind: "extra", name: extra.name.trim(), price: money(extra.price), per: extra.per === "unit" ? "unit" : "once" });
  }
  return out;
}

/** סכום החיובים הנוספים לכמות: חד־פעמי פעם אחת, ליחידה × הכמות */
export function chargesTotal(charges: QuoteCharge[], qty: number): number {
  return money(charges.reduce((sum, row) => sum + (row.per === "unit" ? row.price * qty : row.price), 0));
}

/**
 * חישוב ההצעה: כל מדרגה בנפרד. dieInStore — האם ה־DOT במחסן המבלטים (null = לא ידוע / אין DOT).
 */
export function calcQuote(given: QuoteInput, book?: PriceBook | null, dieInStore: boolean | null = null): QuoteCalc {
  // גיליונות במשטח: מה שנרשם (אריזה שמורה / ידני), אחרת לפי עובי הגיליון
  const palletGuess = !(given.sheetsPerPallet > 0);
  const withPallet = palletGuess ? { ...given, sheetsPerPallet: sheetsPerPalletByThickness(given, book) } : given;
  // יח׳ בקרטון: מה שנרשם (אריזת המאסטר / ידני), אחרת הערכה לפי נפח הקופסה השטוחה
  const cartonGuess = !(given.perCarton > 0);
  const input = cartonGuess ? { ...withPallet, perCarton: perCartonByVolume(withPallet, book) } : withPallet;
  const ton = quoteTon(input, book);
  const sheetCost = sheetPrice(input.sheetW, input.sheetL, input.gsm, ton);
  const newDie = isNewDie(input, dieInStore);
  const levels = autoLevels(input, book, newDie);
  const levelsB = sideBActive(input) ? autoLevels(sideBInput(input), book, false) : [];
  // מחיר המכירה צמוד לכמות שלו גם כשמדרגה באמצע ריקה (בזמן הקלדה)
  const tiers = (input.tiers ?? [])
    .slice(0, MAX_TIERS)
    .map((qty, i) => ({ qty: Math.max(0, Math.round(Number(qty) || 0)), sale: customerUnit(Number(input.sale?.[i]) || 0) }))
    .filter((row) => row.qty > 0)
    .map((row) => tierCost(input, book, row.qty, row.sale, levels, newDie, sheetCost, palletGuess, levelsB, cartonGuess));
  if (!tiers.length && input.qty > 0) tiers.push(tierCost(input, book, Math.round(input.qty), customerUnit(Number(input.sale?.[0]) || 0), levels, newDie, sheetCost, palletGuess, levelsB, cartonGuess));
  const first = tiers[0] ?? tierCost(input, book, 0, 0, levels, newDie, sheetCost, palletGuess, levelsB, cartonGuess);
  const order = ["paper", "prepress", "print", "lam", "foil", "uv", "mount", "die", "windows", "cut", "glue", "pack", "ship"];
  // המסלול נבנה מהתחנות שנבחרו, לא מהשורות שיש להן מחיר: תחנה בלי מחיר עדיין נמצאת במסלול
  // תחנה שמקושרת במחירון לשלב של המפעל שאין לו מקום ברשימה (שלב שהמפעל הוסיף, s-…) — במקום של תחנת ההצעה עצמה,
  // לא בראש המסלול (indexOf = −1 שם אותה לפני הנייר)
  const rank = new Map<string, number>();
  for (const step of STEPS) {
    if (!input.steps[step.id]) continue;
    const stage = stageOf(book, step);
    if (!stage || rank.has(stage)) continue;
    const known = order.indexOf(stage);
    rank.set(stage, known >= 0 ? known : order.indexOf(step.centerId) + 0.5);
  }
  rank.set("paper", 0);
  const route = [...rank.keys()].sort((a, b) => rank.get(a)! - rank.get(b)!);
  const missing = [...new Set(tiers.flatMap((tier) => tier.missing))];
  // המבלט קבוע לכל הכמויות: העלות מהכמות הראשונה
  const dieCost = money(first.apart.reduce((sum, line) => sum + line.amount, 0));
  return {
    dieCost,
    charges: quoteCharges(input, dieCost),
    sheets: first.sheets,
    sheetCost,
    ton,
    lines: first.lines,
    cost: first.cost,
    total: first.saleTotal,
    unit: first.sale,
    route,
    freight: first.freight,
    tiers,
    levels,
    levelsB,
    newDie,
    missing,
    sheetsPerPallet: input.sheetsPerPallet,
    palletGuess,
    perCarton: input.perCarton,
    cartonGuess,
  };
}

/**
 * הוראות לפקע מההצעה (משתמש, 22.10.2026: "הצעת המחיר יש בה את התהליך שהפקע צריכה לעבור לחלק מן ההוראות"):
 * הבחירה בתחנה (מהמחירון — למשל למינציה "סופט טאץ׳", UV "מוגבה", פויל "לוגו עד 5×5") נכנסת להוראה, לא רק "כן".
 * spec — שדות המפרט; traits — מאפייני התחנה בפקע (orders.center_traits[תחנה][שדה]), כמו שמסכי התחנות מציגים.
 * בלי בחירה — "כן" כמו קודם.
 */
export function quoteInstructions(input: QuoteInput, book: PriceBook | null | undefined): { spec: Record<string, string>; traits: Record<string, Record<string, string>> } {
  const pickName = (stepId: string) => {
    const pick = input.picks[stepId];
    if (!pick) return "";
    return book?.stations.find((row) => row.stepId === stepId)?.options.find((row) => row.id === pick)?.name ?? "";
  };
  const spec: Record<string, string> = {};
  const traits: Record<string, Record<string, string>> = {};
  if (input.steps.lam) {
    const name = pickName("lam");
    spec.lamination = name || "כן";
    if (name) traits.lam = { type: name };
  }
  if (input.steps.uv) {
    const name = pickName("uv");
    // סוג ה־UV בתחנה: ספוט / מלא / מט אם השם אומר; מוגבה = מתנפח
    const kind = ["ספוט", "מלא", "מט"].find((word) => name.includes(word));
    traits.uv = { type: kind ?? (name || "כן"), raised: /מוגבה|מתנפח/.test(name) ? "מתנפח" : "רגיל" };
  }
  if (input.steps.foil || input.steps.emboss) {
    const foil: Record<string, string> = {};
    if (input.steps.foil) {
      const name = pickName("foil");
      spec.foil = name || "כן";
      if (name) foil.block = name;
    }
    foil.press = input.steps.emboss ? "הבלטה" : "הטבעה";
    const embossName = input.steps.emboss ? pickName("emboss") : "";
    if (embossName && !foil.block) foil.block = embossName;
    traits.foil = foil;
  }
  if (input.steps.window) {
    spec.window = "כן";
    const name = pickName("window");
    if (name) spec.windowType = name;
  }
  return { spec, traits };
}

/** מה חסר כדי לתת את ההצעה ללקוח (הדפסה / שליחה): כמות, נתון לתמחור, מחיר מכירה לכל מדרגה. ריק = מוכן */
export function customerBlock(calc: Pick<QuoteCalc, "tiers" | "missing">): string {
  if (!calc.tiers.length) return "חסרה כמות";
  if (calc.missing.length) return `חסר נתון לתמחור: ${calc.missing.join(" · ")}`;
  const bare = calc.tiers.filter((tier) => tier.sale <= 0).map((tier) => tier.qty.toLocaleString("he-IL"));
  if (bare.length) return `חסר מחיר מכירה לכמות ${bare.join(", ")}`;
  return "";
}

/**
 * שורות המכתב: כמות ומחיר מכירה בלבד — בלי עלות, בלי מרווח ובלי תעריפים. הסה״כ כולל את החיובים הנוספים (מבלט בשורה
 * נפרדת, תוספות), כך שהסכום לפני מע״מ ואחריו הוא מה שהלקוח משלם בכמות הזו
 */
/**
 * מחיר ליחידה ללקוח מעוגל ל־0.05 הקרוב (בעלים 23.11: "יעוגל או לחצי או לשלם" — לא לספרה אחת): 3.95 נשאר 3.95, 3.75 נשאר 3.75,
 * 3.92 → 3.90, 3.93 → 3.95. החישוב בסנטים שלמים (בלי שגיאות נקודה צפה); חצי נקודה עולה (3.925 → 3.95). מחיר חיובי לא יורד
 * ל־0: הכי נמוך 0.05. החישוב (סה״כ, מרווח, מכתב, הזמנה) כולו על המעוגל
 */
export function customerUnit(n: number): number {
  if (!(n > 0)) return 0;
  const cents = Math.round(n * 100 + 1e-7);
  const nickels = Math.max(1, Math.floor((cents + 2) / 5));
  return (nickels * 5) / 100;
}

/**
 * שורות המכתב. total = כמות × מחיר ליחידה בלבד (בעלים 18.11: "סיכום הסכומים לא נכון!" — 90,000 × 0.32 הוצג 32,300 עם המבלט).
 * החיובים הנוספים (מבלט בשורה נפרדת, תוספות) לא נכנסים לשורות בכלל — רק בטבלה שלהם (בעלים 18.11: "חיובים נוספים לא נכנסים
 * למחיר היחידה. נשארים בשורה נפרדת!!")
 */
export function letterRows(input: QuoteInput): { qty: number; unit: number; total: number }[] {
  return input.tiers
    .map((qty, i) => ({ qty, unit: customerUnit(Number(input.sale[i]) || 0) }))
    .filter((row) => row.qty > 0)
    .map((row) => ({ ...row, total: money(Math.round(row.qty * row.unit * 100) / 100) }));
}

/** מחירי מכירה מאחוז מרווח: עלות ליחידה × (1 + מרווח), מעוגל ל־3 ספרות */
/**
 * מחיר ליחידה למדרגה לפי המרווח שלה. מבלט חדש / גלופות עם מרווח משלהם (toolMargins) — במרווח שלהם; בלי — במרווח המדרגה.
 * בלי מרווחים לכלים — אותו מחיר כמו salesFromMargin
 */
export function tierSaleFromMargin(tier: Pick<TierCalc, "qty" | "lines">, marginPct: number, toolMargins: Record<string, number> = {}): number {
  if (!(tier.qty > 0)) return 0;
  const total = tier.lines.reduce((sum, line) => sum + line.amount * (1 + ((isTooling(line.id) ? toolMargins[toolOf(line.id)] : undefined) ?? marginPct) / 100), 0);
  return total > 0 ? customerUnit(total / tier.qty) : 0;
}

/** המרווח של המדרגה (על העבודה) ממחיר ליחידה: הכלים עם מרווח משלהם יורדים במחיר שלהם. null — אין מחיר או עלות */
export function tierMarginOf(tier: Pick<TierCalc, "qty" | "lines">, sale: number, toolMargins: Record<string, number> = {}): number | null {
  if (!(sale > 0) || !(tier.qty > 0)) return null;
  let tools = 0;
  let work = 0;
  for (const line of tier.lines) {
    const own = isTooling(line.id) ? toolMargins[toolOf(line.id)] : undefined;
    if (own != null) tools += line.amount * (1 + own / 100);
    else work += line.amount;
  }
  return work > 0 ? Math.round(((sale * tier.qty - tools) / work - 1) * 1000) / 10 : null;
}

export function salesFromMargin(calc: Pick<QuoteCalc, "tiers">, marginPct: number): number[] {
  return calc.tiers.map((tier) => (tier.unitCost > 0 ? customerUnit(tier.unitCost * (1 + marginPct / 100)) : 0));
}

/**
 * מסלול עבודה מהצעה: נייר ראשון, וקדם דפוס מיד אחריו כשיש הדפסה. בלי «משלוח» (endAtShip מוסיף).
 * אותה פונקציה משמשת הפיכת הצעה להזמנה והעתקת תהליך מהצעה, כדי שהמסלול יהיה זהה.
 */
export function workRoute(centers: string[]): string[] {
  const list = [...new Set(centers.filter(Boolean))].filter((id) => id !== "ship");
  const rest = list.filter((id) => id !== "paper" && id !== "prepress");
  const prepress = rest.includes("print") || list.includes("prepress");
  return ["paper", ...(prepress ? ["prepress"] : []), ...rest];
}

/* ───────────── קריאת הצעה שמורה ───────────── */

function str(v: unknown, max = 160): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

function num(v: unknown, fallback = 0): number {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

function strMap(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value === "string" && key.length <= 40) out[key.slice(0, 40)] = value.trim().slice(0, 40);
  }
  return out;
}

/**
 * הצעה מה־JSON השמור (או מהמסך). הצעות ישנות: כמות אחת → מדרגה אחת; מחיר לטון שאינו של המחירון → ידני;
 * קושי ידני לפי תחנה (difficulties) → levels.
 */
export function readQuoteInput(raw: unknown): QuoteInput {
  const input = readOne(raw);
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  // פריטים נוספים: רק אובייקטים, לכל היותר MAX_ITEMS − 1, בלי פריטים בתוך פריט
  const more = (Array.isArray(o.more) ? o.more : [])
    .filter((row) => row && typeof row === "object")
    .slice(0, MAX_ITEMS - 1)
    .map((row) => ({ ...readOne(row), ...shared(input), more: [] }));
  return { ...input, more };
}

function readOne(raw: unknown): QuoteInput {
  const base = emptyQuote();
  if (!raw || typeof raw !== "object") return base;
  const o = raw as Record<string, unknown>;
  const steps = { ...base.steps };
  if (o.steps && typeof o.steps === "object") {
    for (const step of STEPS) steps[step.id] = Boolean((o.steps as Record<string, unknown>)[step.id]);
    if ((o.steps as Record<string, unknown>).windowGlue) steps.window = true;
  }
  Object.assign(steps, requiredSteps(steps));
  // סוג נייר שנוסף במחירון — המזהה שלו נשמר כמו שהוא (המחיר והשם מהמחירון)
  const paperId = str(o.paperId, 40);
  const paper = PAPERS.find((row) => row.id === paperId);
  const difficulty = isLevel(o.difficulty) ? o.difficulty : "normal";
  const difficulties = readDifficulties(o.difficulties, difficulty);
  const qty = Math.max(0, Math.round(num(o.qty)));
  const rawSale = Array.isArray(o.sale) ? o.sale.map((n) => Math.max(0, num(n))) : [];
  const pairs = (Array.isArray(o.tiers) ? o.tiers : [])
    .map((n, i) => ({ qty: Math.max(0, Math.round(num(n))), sale: rawSale[i] ?? 0 }))
    .filter((row) => row.qty > 0)
    .slice(0, MAX_TIERS);
  // מי ששינה רק את qty (קוד ישן, API) — הכמות הראשונה זזה איתו
  if (qty > 0 && pairs[0] && pairs[0].qty !== qty) pairs[0].qty = qty;
  const tiers = pairs.map((row) => row.qty);
  const sale = pairs.length ? pairs.map((row) => row.sale) : rawSale.slice(0, 1);
  const levels: Record<string, DifficultyId> = {};
  if (o.levels && typeof o.levels === "object") {
    for (const [key, value] of Object.entries(o.levels as Record<string, unknown>)) if (isLevel(value) && key.length <= 40) levels[key] = value;
  } else if (o.difficulties && typeof o.difficulties === "object") {
    // הצעה ישנה: רק קושי שנבחר במפורש (לא ברירת המחדל) הופך לבחירה ידנית
    for (const step of STEPS) {
      const value = (o.difficulties as Record<string, unknown>)[stationKey(step)];
      if (isLevel(value) && value !== "normal") levels[step.id] = value;
    }
  }
  const ton = num(o.ton, paper?.ton ?? base.ton);
  const tonManual = typeof o.tonManual === "boolean" ? o.tonManual : ton !== (paper?.ton ?? base.ton);
  const sources: Record<string, string> = {};
  for (const [key, value] of Object.entries(strMap(o.sources))) sources[key] = value;
  const newDie = o.newDie === true ? true : o.newDie === false ? false : null;
  const list = tiers.length ? tiers : qty > 0 ? [qty] : [];
  // "צבע חמישי" היה בעבר סוג דיו — הוא צבע: 5 צבעים, דיו רגיל
  const fifth = o.ink === "fifth";
  const colors = Math.max(0, Math.round(num(o.colors)));
  return {
    customer: str(o.customer, 120),
    itemCode: str(o.itemCode, 60),
    description: str(o.description, 200),
    qty: list[0] ?? qty,
    tiers: list,
    sale,
    ups: Math.max(1, Math.round(num(o.ups, 1))),
    sheetW: num(o.sheetW),
    sheetL: num(o.sheetL),
    gsm: num(o.gsm),
    paperId: paperId || base.paperId,
    ton,
    tonManual,
    waste: Math.max(0, Math.round(num(o.waste, 250))),
    colors: fifth ? Math.max(colors, 5) : colors,
    pantones: Math.min(12, Math.max(0, Math.round(num(o.pantones)))),
    process: o.process !== false,
    ink: fifth ? "" : isInk(o.ink) ? o.ink : o.metallic === true ? "metallic" : "",
    twoSided: o.twoSided === true,
    dot: str(o.dot, 40),
    newDie,
    sheetsPerPallet: Math.max(0, Math.round(num(o.sheetsPerPallet))),
    perCarton: Math.max(0, Math.round(num(o.perCarton))),
    cartonsPerPallet: Math.max(0, Math.round(num(o.cartonsPerPallet))),
    sources,
    levels,
    layout: readLayout(o.layout),
    sideB: readSideB(o.sideB),
    shipCity: str(o.shipCity, 40),
    shipZone: str(o.shipZone, 20),
    glueType: str(o.glueType, 20) || "straight",
    picks: strMap(o.picks),
    machines: strMap(o.machines),
    prices: readPrices(o.prices),
    steps,
    difficulty,
    difficulties,
    marginPct: num(o.marginPct, 0),
    paymentTerms: str(o.paymentTerms, 60),
    newItem: o.newItem === true,
    customerCode: str(o.customerCode, 40),
    agentId: str(o.agentId, 80),
    tierMargins: (Array.isArray(o.tierMargins) ? o.tierMargins : []).slice(0, MAX_TIERS).map((v) => (v == null || v === "" || !Number.isFinite(Number(v)) ? null : Math.max(-99, Math.min(1000, Number(v))))),
    toolMargins: Object.fromEntries(
      TOOLING.flatMap((id) => {
        const v = (o.toolMargins as Record<string, unknown> | undefined)?.[id];
        return v == null || v === "" || !Number.isFinite(Number(v)) ? [] : [[id, Math.max(-99, Math.min(1000, Number(v)))]];
      }),
    ),
    // הצעה שנשמרה לפני 12.11 — המבלט נשאר בתוך המחיר ליחידה, כמו שנשלח ללקוח
    dieApart: o.dieApart === true,
    diePrice: o.diePrice == null || o.diePrice === "" || !(num(o.diePrice, -1) >= 0) ? null : Math.round(num(o.diePrice) * 100) / 100,
    extras: readExtras(o.extras),
    customSteps: readCustomSteps(o.customSteps),
    more: [],
  };
}

/** שלבים חופשיים מה־JSON השמור: שם עד 60 תווים, בסיס fixed / sheet / k, מחיר לא שלילי. לכל היותר MAX_CUSTOM_STEPS */
export function readCustomSteps(raw: unknown): CustomStep[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object")
    .slice(0, MAX_CUSTOM_STEPS)
    .map((row) => ({ name: str(row.name, 60), per: row.per === "sheet" ? ("sheet" as const) : row.per === "k" ? ("k" as const) : ("fixed" as const), price: Math.max(0, Math.round(num(row.price) * 10000) / 10000) }));
}

/** תוספות מה־JSON השמור: שם עד 60 תווים, מחיר לא שלילי, חד־פעמי / ליחידה. לכל היותר MAX_EXTRAS */
export function readExtras(raw: unknown): QuoteExtra[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object")
    .slice(0, MAX_EXTRAS)
    .map((row) => ({ name: str(row.name, 60), price: Math.max(0, Math.round(num(row.price) * 100) / 100), per: row.per === "unit" ? ("unit" as const) : ("once" as const) }));
}

/** צד B מה־JSON השמור (null — אין; ייבנה מצד A כשצריך) */
function readSideB(raw: unknown): SideB | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const paperId = str(o.paperId, 40);
  const paper = PAPERS.find((row) => row.id === paperId);
  const stepsRaw = o.steps && typeof o.steps === "object" ? (o.steps as Record<string, unknown>) : {};
  const steps = {} as Record<SideBStep, boolean>;
  for (const id of SIDE_B_STEPS) steps[id] = stepsRaw[id] === true;
  const levels: Record<string, DifficultyId> = {};
  if (o.levels && typeof o.levels === "object") {
    for (const [key, value] of Object.entries(o.levels as Record<string, unknown>)) if (isLevel(value) && key.length <= 40) levels[key] = value;
  }
  const fifth = o.ink === "fifth";
  const colors = Math.max(0, Math.round(num(o.colors)));
  return {
    paperId: paperId || PAPERS[0]!.id,
    gsm: Math.max(0, num(o.gsm)),
    ton: Math.max(0, num(o.ton, paper?.ton ?? 0)),
    tonManual: o.tonManual === true,
    colors: fifth ? Math.max(colors, 5) : colors,
    pantones: Math.min(12, Math.max(0, Math.round(num(o.pantones)))),
    process: o.process !== false,
    ink: fifth ? "" : isInk(o.ink) ? o.ink : "",
    steps,
    levels,
    prices: readPrices(o.prices),
  };
}

/**
 * סידור חדש להצעה: האאוטים מהסידור (מקור "file"), והסידור נשמר עם ההצעה. הסידור הוא פעולה מפורשת של המשתמש,
 * ולכן הוא קובע את האאוטים גם אם הוקלדו ביד קודם; תיקון ידני אחריו — המקור חוזר ל־"manual".
 */
export function applyLayout(input: QuoteInput, layout: QuoteLayout): QuoteInput {
  // סגנון מהמחולל: סוג ההדבקה שלו ושלב ההדבקה (סוג שנבחר ידנית ברשימה — picks — עדיין גובר בתמחור)
  const glue = glueFromLayout(layout);
  return {
    ...input,
    ups: Math.max(1, layout.ups),
    sources: { ...input.sources, ups: "file" },
    layout,
    ...(glue ? { glueType: glue, steps: { ...input.steps, glue: true } } : {}),
  };
}

/** הסידור חושב על גיליון אחר מזה שבהצעה עכשיו (ס״מ בהצעה, מ״מ בסידור) */
export function layoutSheetChanged(input: Pick<QuoteInput, "sheetW" | "sheetL" | "layout">): boolean {
  const m = input.layout?.metrics;
  if (!m) return false;
  const near = (a: number, b: number) => Math.abs(a - b) < 1;
  const w = input.sheetW * 10;
  const l = input.sheetL * 10;
  return !((near(w, m.sheetW) && near(l, m.sheetH)) || (near(w, m.sheetH) && near(l, m.sheetW)));
}

/** יח׳ במבלט בזמן הקלדה: text = מה שמוצג (ספרות בלבד, אפשר ריק), ups = הערך שנשמר (לפחות 1) או null כשעוד אין מספר תקין */
export function upsFromTyping(raw: string): { text: string; ups: number | null } {
  const text = raw.replace(/\D/g, "");
  const n = Number(text);
  return { text, ups: n >= 1 ? n : null };
}
