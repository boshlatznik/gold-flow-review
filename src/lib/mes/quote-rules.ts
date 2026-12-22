/**
 * מחירון כללי להצעות מחיר: לכל תחנה הכנה וריצה בשלוש רמות קושי, מחירון נייר (סוג, גרמאז׳, מחיר לטון),
 * משלוח לפי אזור, פחת וסף גרמאז׳ גבוה. נערך במסך התמחור; החישוב קורא רק מכאן.
 * תעריפי הפתיחה נבדקו מול 357 הצעות האקסל — docs/quote-pricing-model.md.
 *
 * לא עושה: לא שומר הצעות ולא פותח הזמנות.
 */
import { QUOTE_VALID_DAYS } from "@/lib/mes/rules/quote-doc";
import { readDieLayoutRules, DEFAULT_DIE_LAYOUT, type DieLayoutRules } from "@/lib/mes/rules/die-layout";
import { DEFAULT_CARTON_CM, FLUTE_B_AREA, GLUE_TYPES, INKS, MOUNT_TYPES, PAPERS, STEPS, UNKNOWN_ZONE, ZONES, type DifficultyId, type Grades, type PriceBook } from "@/lib/mes/quote";

export type RunUnit = "sheet" | "unit";

export type RuleOption = {
  id: string;
  name: string;
  /** המחיר ברמה הרגילה (גם למי שקורא מחיר אחד) */
  setup: number;
  run: number;
  /**
   * מחיר לכל רמת קושי (בעלים 31.10.2026: "לכל אחד מהסעיפים יש דרגות קושי — תוסיף הכל בשורה אחד"): הרמה של העבודה —
   * גם כשנקבעה ידנית — בוחרת את העמודה; 0 = המחיר של התחנה באותה רמה. בלי — בחירה שנשמרה עם מחיר אחד, כמו קודם.
   */
  setupBy?: Grades;
  runBy?: Grades;
  /** תעריף מ״ר משלה (סוג הצמדה); בלי — לפי הרמה */
  area?: number;
};

/** סוגי ההצמדה כבחירות במחירון (עם תעריף מ״ר) */
const mountOptions = (): RuleOption[] => MOUNT_TYPES.map((row) => ({ id: row.id, name: row.name, setup: row.setup, run: row.run, area: row.area }));

/** הצמדה: שלושת הסוגים תמיד ברשימה — מחירון שנשמר לפניהם מקבל את תעריפי הפתיחה שלהם */
function withMountTypes(options: RuleOption[]): RuleOption[] {
  const missing = mountOptions().filter((row) => !options.some((option) => option.id === row.id));
  return [...options, ...missing];
}

export type StationRule = {
  stepId: string;
  hasSetup: boolean;
  runUnit: RunUnit;
  setup: Grades;
  run: Grades;
  /** תעריף למ״ר של הגיליון, נוסף לריצה לגיליון (למינציה, הצמדה) */
  area: Grades;
  /** כלולים בהכנה: הריצה נספרת רק מעליהם (הדפסה, לכה, שטאנץ, חיתוך — 1000) */
  included: number;
  options: RuleOption[];
  /** פלטות: מחיר לפלטה (0 = סכום קבוע לפי רמה). אריזה: מחיר לקרטון */
  each: number;
  /** התחנה בייצור שאליה התחנה עוברת בפקע ("" = עלות בלבד) */
  stage: string;
};

export type InkRule = { id: string; name: string; setup: number; run: number };

export type PaperRule = { id: string; name: string; ton: number; byGsm: { gsm: number; ton: number }[] };
export type ZoneRule = { id: string; name: string; first: number; next: number };

export type QuoteRuleView = {
  version: number;
  stations: StationRule[];
  /** תוספת להדפסה לפי סוג הדיו */
  inks: InkRule[];
  /** פנטון, לכל צבע ספוט: הכנה (ערבוב, שטיפה) וריצה לגיליון מעל הכלולים. המספרים של המפעל — פתיחה 0 */
  pantone: { setup: number; run: number };
  papers: PaperRule[];
  zones: ZoneRule[];
  waste: number;
  heavyGsm: number;
  /** גיליונות במשטח לפי עובי (quote.ts sheetsPerPalletByThickness) */
  palletHeightCm: number;
  /** קרטון מאסטר (ס״מ, פנים) להערכת יח׳ בקרטון כשאין אריזה שמורה */
  cartonCm: { l: number; w: number; h: number };
  /** תוקף הצעת המחיר במכתב (ימים; מכתב המפעל — 14) */
  quoteValidDays: number;
  micronsPerGsm: number;
  mountMm: number;
  /** גל B בהצמדה: תוספת ₪ למ״ר על מחיר ההצמדה */
  fluteBArea: number;
  /** עד כך קרטונים במשטח — קרטון גדול, אריזה במחיר הקשה */
  bigCartonPallet: number;
  /** סידור סכינים: ספי מורכבות השטאנץ ותעריפי מבלט חדש לפי מטר */
  dieLayout: DieLayoutRules;
  /** בחירות הגימורים (FINISH_CHOICES) כבר ניתנו למחירון — מכאן רשימה שהבעלים רוקן נשארת ריקה */
  finishChoices: number;
  /** סוגי הנייר הם הרשימה השמורה, עם סוגים שנוספו ובלי שהוסרו (בעלים 31.10). מחירון בלי — סוגי הפתיחה עם המחירים שנשמרו */
  papersList: boolean;
};

export const RULES_VERSION = 2;

/**
 * הבחירות של כל גימור (בעלים, 24.10: "לחיצה על כל אחד תפתח אפשרות בחירה, לדוגמא: UV מוגבה, או רגיל. למינציה: מט/מבריק
 * או סופט/אנטי סקראצ'"). גימור בלי בחירות במחירון מקבל אותן במחיר הגימור עצמו — הכנה של הרמה הרגילה, ריצה ומ״ר לפי
 * הרמה — והבעלים מתמחר כל אחת במחירון (ניהול → מחירון → בחירות).
 */
export const FINISH_CHOICES: Record<string, { id: string; name: string }[]> = {
  lam: [
    { id: "matte", name: "מט" },
    { id: "gloss", name: "מבריק" },
    { id: "soft", name: "סופט טאץ׳" },
    { id: "scratch", name: "אנטי סקראץ׳" },
  ],
  uv: [
    { id: "regular", name: "רגיל" },
    { id: "raised", name: "מוגבה" },
  ],
  foil: [
    { id: "gold", name: "זהב" },
    { id: "silver", name: "כסף" },
    { id: "holo", name: "הולוגרמה" },
    { id: "color", name: "צבע אחר" },
  ],
  emboss: [
    { id: "raised", name: "בולט" },
    { id: "sunken", name: "שקוע" },
  ],
  varnish: [
    { id: "matte", name: "מט" },
    { id: "gloss", name: "מבריק" },
  ],
  window: [
    { id: "clear", name: "ניילון שקוף" },
    { id: "frosted", name: "ניילון חלבי" },
  ],
  handle: [
    { id: "plastic", name: "פלסטיק" },
    { id: "rope", name: "חבל" },
    { id: "ribbon", name: "סרט" },
  ],
};
export const FINISH_CHOICES_VERSION = 1;

function withFinishChoices(station: StationRule): StationRule {
  const names = FINISH_CHOICES[station.stepId];
  if (!names || station.options.length) return station;
  return { ...station, options: names.map((c) => ({ ...c, setup: station.hasSetup ? station.setup.normal : 0, run: 0 })) };
}

const g = (easy: number, normal: number, hard: number): Grades => ({ easy, normal, hard });
const ZERO = g(0, 0, 0);

/** תעריפי פתיחה, מהאקסל (הנפוץ בכל תחנה). setup בפלטות ובמבלט = הסכום הקבוע */
const OPENING: Record<string, Omit<StationRule, "stepId" | "options" | "stage">> = {
  print: { hasSetup: true, runUnit: "sheet", setup: g(400, 600, 900), run: g(0.12, 0.15, 0.25), area: ZERO, included: 1000, each: 0 },
  varnish: { hasSetup: true, runUnit: "sheet", setup: g(150, 200, 250), run: g(0.03, 0.04, 0.05), area: g(0.07, 0.08, 0.1), included: 1000, each: 0 },
  die: { hasSetup: true, runUnit: "sheet", setup: g(500, 700, 900), run: g(0.1, 0.15, 0.2), area: ZERO, included: 1000, each: 0 },
  cut: { hasSetup: true, runUnit: "sheet", setup: g(150, 200, 250), run: g(0.06, 0.08, 0.1), area: ZERO, included: 1000, each: 0 },
  lam: { hasSetup: false, runUnit: "sheet", setup: ZERO, run: ZERO, area: g(0.9, 1, 1.25), included: 0, each: 0 },
  foil: { hasSetup: true, runUnit: "sheet", setup: g(400, 600, 700), run: g(0.4, 0.5, 0.7), area: ZERO, included: 0, each: 0 },
  emboss: { hasSetup: true, runUnit: "sheet", setup: g(500, 600, 700), run: g(0.4, 0.5, 0.6), area: ZERO, included: 0, each: 0 },
  uv: { hasSetup: true, runUnit: "sheet", setup: g(400, 400, 500), run: g(0.5, 0.7, 0.8), area: ZERO, included: 0, each: 0 },
  mount: { hasSetup: false, runUnit: "sheet", setup: ZERO, run: g(0.6, 0.78, 1), area: g(1, 1.15, 1.4), included: 0, each: 0 },
  window: { hasSetup: true, runUnit: "unit", setup: g(300, 400, 500), run: g(0.3, 0.5, 0.7), area: ZERO, included: 0, each: 0 },
  glue: { hasSetup: true, runUnit: "unit", setup: g(400, 400, 600), run: g(0.06, 0.12, 0.2), area: ZERO, included: 0, each: 0 },
  // הקמה ידנית (בעלים 2.12): ליחידה + הכנה. אין תעריף מהמפעל — 0, וההצעה מסמנת "לא הוגדר מחיר" עד שממלאים כאן
  assemble: { hasSetup: true, runUnit: "unit", setup: ZERO, run: ZERO, area: ZERO, included: 0, each: 0 },
  handle: { hasSetup: false, runUnit: "unit", setup: ZERO, run: g(0.2, 0.3, 0.4), area: ZERO, included: 0, each: 0 },
  strip: { hasSetup: false, runUnit: "sheet", setup: ZERO, run: g(100, 150, 200), area: ZERO, included: 0, each: 0 },
  pack: { hasSetup: false, runUnit: "unit", setup: ZERO, run: g(5, 7, 10), area: ZERO, included: 0, each: 0 },
  plates: { hasSetup: false, runUnit: "sheet", setup: g(250, 300, 400), run: ZERO, area: ZERO, included: 0, each: 0 },
  dieTool: { hasSetup: false, runUnit: "sheet", setup: g(1200, 1500, 2000), run: ZERO, area: ZERO, included: 0, each: 0 },
  // גלופה (להטבעה / פויל או להבלטה) — לכל גלופה. תעריף פתיחה; המפעל מעדכן במחירון (26.10.2026)
  cliche: { hasSetup: false, runUnit: "sheet", setup: g(300, 450, 700), run: ZERO, area: ZERO, included: 0, each: 0 },
  ship: { hasSetup: false, runUnit: "sheet", setup: ZERO, run: ZERO, area: ZERO, included: 0, each: 0 },
};

export function runUnitOf(stepId: string): RunUnit {
  return OPENING[stepId]?.runUnit ?? "sheet";
}

function openingStation(stepId: string): StationRule {
  const base = OPENING[stepId] ?? OPENING.ship!;
  return {
    stepId,
    ...base,
    setup: { ...base.setup },
    run: { ...base.run },
    area: { ...base.area },
    stage: STEPS.find((step) => step.id === stepId)?.centerId ?? "",
    options: stepId === "glue" ? GLUE_TYPES.map((row) => ({ id: row.id, name: row.name, setup: row.setup, run: row.unit })) : stepId === "mount" ? mountOptions() : [],
  };
}

/** תחנת פתיחה עם בחירות הגימור */
function openingWithChoices(stepId: string): StationRule {
  return withFinishChoices(openingStation(stepId));
}

export function defaultRules(): QuoteRuleView {
  return {
    version: RULES_VERSION,
    stations: STEPS.map((step) => openingWithChoices(step.id)),
    inks: INKS.map((ink) => ({ ...ink })),
    pantone: { setup: 0, run: 0 },
    papers: PAPERS.map((paper) => ({ id: paper.id, name: paper.name, ton: paper.ton, byGsm: [] })),
    papersList: true,
    zones: [...ZONES, UNKNOWN_ZONE].map((zone) => ({ id: zone.id, name: zone.name, first: zone.first, next: zone.next })),
    waste: 250,
    heavyGsm: 400,
    palletHeightCm: 75,
    cartonCm: { ...DEFAULT_CARTON_CM },
    quoteValidDays: QUOTE_VALID_DAYS,
    micronsPerGsm: 1.3,
    mountMm: 1,
    fluteBArea: FLUTE_B_AREA,
    bigCartonPallet: 0,
    dieLayout: { ...DEFAULT_DIE_LAYOUT },
    finishChoices: FINISH_CHOICES_VERSION,
  };
}

function dec(value: unknown): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 10000) / 10000;
}

function parseGrades(raw: unknown, base: Grades): Grades {
  if (!raw || typeof raw !== "object") return { ...base };
  const row = raw as Record<string, unknown>;
  return {
    easy: dec(row.easy ?? base.easy),
    normal: dec(row.normal ?? base.normal),
    hard: dec(row.hard ?? base.hard),
  };
}

function parseOptions(raw: unknown): RuleOption[] {
  if (!Array.isArray(raw)) return [];
  const options: RuleOption[] = [];
  for (const item of raw.slice(0, 30)) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const name = typeof row.name === "string" ? row.name.trim().slice(0, 40) : "";
    if (!name) continue;
    const id = typeof row.id === "string" && row.id.trim() ? row.id.trim().slice(0, 40) : name;
    const run = row.run != null ? dec(row.run) : 0;
    const byLevel = row.setupBy && typeof row.setupBy === "object" && row.runBy && typeof row.runBy === "object";
    const setupBy = byLevel ? parseGrades(row.setupBy, ZERO) : undefined;
    const runBy = byLevel ? parseGrades(row.runBy, ZERO) : undefined;
    options.push({
      id,
      name,
      setup: setupBy ? setupBy.normal : dec(row.setup),
      run: runBy ? runBy.normal : run,
      ...(setupBy && runBy ? { setupBy, runBy } : {}),
      ...(row.area != null && Number.isFinite(Number(row.area)) ? { area: dec(row.area) } : {}),
    });
  }
  return options;
}

/* ───── מחירון שנשמר לפני גרסה 2 ───── */

/** ברירות המחדל של הקוד הקודם — תחנה ששמורה בדיוק כך לא נערכה אף פעם, ומקבלת את תעריפי הפתיחה החדשים */
const OLD_SETUP_STEPS = new Set(["print", "die", "foil", "uv", "glue", "windowGlue"]);
const OLD_RUN: Record<string, number> = { print: 0.15, varnish: 0.1, lam: 0.4, foil: 0.8, uv: 0.7, mount: 0.35, die: 0.15, window: 0.45, cut: 0.08, strip: 0.11, glue: 0.2, windowGlue: 0.5 };
const r4 = (n: number) => Math.round(n * 10000) / 10000;

function oldDefault(stepId: string) {
  const base = OLD_RUN[stepId] ?? 0;
  return {
    hasSetup: OLD_SETUP_STEPS.has(stepId),
    runUnit: stepId === "glue" || stepId === "windowGlue" ? "unit" : "sheet",
    setup: g(200, 250, 350),
    run: g(r4(base * 0.85), r4(base), r4(base * 1.5)),
    each: stepId === "plates" ? 150 : stepId === "pack" ? 10 : 0,
  };
}

const sameGrades = (a: Grades, b: Grades) => a.easy === b.easy && a.normal === b.normal && a.hard === b.hard;

/**
 * תחנה ממחירון ישן: אם היא עדיין ברירת המחדל הישנה — תעריפי הפתיחה החדשים.
 * אם נערכה — המחיר השמור מנצח, באותה משמעות כמו קודם (ריצה על כל הגיליונות, בלי תעריף מ״ר).
 */
function fromOldStation(stepId: string, found: Record<string, unknown>): StationRule {
  const opening = openingStation(stepId);
  const old = oldDefault(stepId);
  const options = parseOptions(found.options).map((option) => {
    if (found.run != null || stepId !== "glue" || option.run > 0) return option;
    const known = GLUE_TYPES.find((row) => row.id === option.id);
    return known ? { ...option, run: known.unit } : option;
  });
  const keepOptions = stepId === "glue" && options.length ? options : stepId === "mount" ? withMountTypes(options) : opening.options;
  if (stepId === "plates" || stepId === "pack") {
    const each = dec(found.each ?? old.each);
    if (each === old.each) return { ...opening, options: [] };
    return { ...opening, each };
  }
  const setup = parseGrades(found.setup, old.setup);
  const run = parseGrades(found.run, old.run);
  const hasSetup = found.hasSetup === true;
  const runUnit: RunUnit = found.runUnit === "unit" || found.runUnit === "sheet" ? found.runUnit : (old.runUnit as RunUnit);
  const untouched = hasSetup === old.hasSetup && runUnit === old.runUnit && sameGrades(run, old.run) && (!hasSetup || sameGrades(setup, old.setup));
  // פירוק היה לגיליון ועכשיו למשטח — אין המרה נאמנה, ולכן תמיד תעריף הפתיחה
  if (untouched || stepId === "strip" || !(stepId in OLD_RUN)) return { ...opening, options: keepOptions };
  return { stepId, hasSetup, runUnit, setup, run, area: { ...ZERO }, included: 0, options: keepOptions, each: 0, stage: opening.stage };
}

export function parseRules(raw: unknown): QuoteRuleView {
  const base = defaultRules();
  if (!raw || typeof raw !== "object") return base;
  const body = raw as Record<string, unknown>;
  const current = Number(body.version) >= RULES_VERSION;
  const stations = Array.isArray(body.stations) ? (body.stations as unknown[]) : [];
  let parsedStations = STEPS.map((step) => {
    const found = stations.find((item) => item && typeof item === "object" && (item as { stepId?: string }).stepId === step.id) as Record<string, unknown> | undefined;
    const opening = openingStation(step.id);
    if (!found) return opening;
    if (!current) return fromOldStation(step.id, found);
    return {
      stepId: step.id,
      hasSetup: found.hasSetup === true,
      runUnit: found.runUnit === "unit" || found.runUnit === "sheet" ? found.runUnit : opening.runUnit,
      setup: parseGrades(found.setup, opening.setup),
      run: parseGrades(found.run, opening.run),
      area: parseGrades(found.area, opening.area),
      included: Math.round(dec(found.included ?? opening.included)),
      each: dec(found.each ?? opening.each),
      options:
        step.id === "plates" || step.id === "pack" || step.id === "dieTool" || step.id === "cliche"
          ? []
          : step.id === "mount"
            ? withMountTypes(found.options != null ? parseOptions(found.options) : [])
            : found.options != null
              ? parseOptions(found.options)
              : opening.options,
      stage: typeof found.stage === "string" ? found.stage.trim().slice(0, 40) : opening.stage,
    } satisfies StationRule;
  });
  // מחירון שנשמר לפני בחירות הגימורים (24.10): גימור בלי בחירות מקבל אותן, במחיר התחנה שלו. אחרי שמירה — רשימה שרוקנה נשארת ריקה
  if (!(Number(body.finishChoices) >= FINISH_CHOICES_VERSION)) parsedStations = parsedStations.map(withFinishChoices);
  // סוגי הנייר (בעלים 31.10.2026: "חסר הוספה או הסרה של סוגים"): מחירון שנשמר עם הרשימה — הרשימה שלו כמו שהיא.
  // מחירון ישן — סוגי הפתיחה, עם המחירים שנשמרו להם
  const papers =
    body.papersList === true && Array.isArray(body.papers)
      ? readPaperList(body.papers)
      : base.papers.map((paper) => {
          const saved = Array.isArray(body.papers) ? (body.papers as Record<string, unknown>[]).find((row) => row && row.id === paper.id) : undefined;
          return saved ? { ...paper, ton: dec(saved.ton) || paper.ton, byGsm: readByGsm(saved.byGsm) } : paper;
        });
  const zones = base.zones.map((zone) => {
    const saved = Array.isArray(body.zones) ? (body.zones as Record<string, unknown>[]).find((row) => row && row.id === zone.id) : undefined;
    return saved ? { ...zone, first: dec(saved.first), next: dec(saved.next) } : zone;
  });
  const waste = body.waste != null && Number.isFinite(Number(body.waste)) ? Math.round(dec(body.waste)) : base.waste;
  const heavyGsm = Math.round(dec(body.heavyGsm)) || base.heavyGsm;
  const pos = (v: unknown, fallback: number) => dec(v) || fallback;
  return {
    version: RULES_VERSION,
    stations: parsedStations,
    pantone:
      body.pantone && typeof body.pantone === "object"
        ? { setup: dec((body.pantone as Record<string, unknown>).setup), run: dec((body.pantone as Record<string, unknown>).run) }
        : base.pantone,
    inks: base.inks.map((ink) => {
      const saved = Array.isArray(body.inks) ? (body.inks as Record<string, unknown>[]).find((row) => row && row.id === ink.id) : undefined;
      return saved ? { ...ink, setup: dec(saved.setup), run: dec(saved.run) } : ink;
    }),
    papers,
    zones,
    waste,
    heavyGsm,
    palletHeightCm: pos(body.palletHeightCm, base.palletHeightCm),
    quoteValidDays: Math.round(pos(body.quoteValidDays, base.quoteValidDays)),
    cartonCm: (() => {
      const c = body.cartonCm && typeof body.cartonCm === "object" ? (body.cartonCm as Record<string, unknown>) : {};
      return { l: pos(c.l, base.cartonCm.l), w: pos(c.w, base.cartonCm.w), h: pos(c.h, base.cartonCm.h) };
    })(),
    micronsPerGsm: pos(body.micronsPerGsm, base.micronsPerGsm),
    mountMm: body.mountMm != null && Number.isFinite(Number(body.mountMm)) ? dec(body.mountMm) : base.mountMm,
    fluteBArea: body.fluteBArea != null && Number.isFinite(Number(body.fluteBArea)) ? dec(body.fluteBArea) : base.fluteBArea,
    bigCartonPallet: body.bigCartonPallet != null && Number.isFinite(Number(body.bigCartonPallet)) ? Math.round(dec(body.bigCartonPallet)) : base.bigCartonPallet,
    dieLayout: readDieLayoutRules(body.dieLayout),
    finishChoices: FINISH_CHOICES_VERSION,
    papersList: true,
  };
}

function readByGsm(raw: unknown): { gsm: number; ton: number }[] {
  if (!Array.isArray(raw)) return [];
  return (raw as Record<string, unknown>[])
    .map((row) => ({ gsm: Math.round(dec(row?.gsm)), ton: dec(row?.ton) }))
    .filter((row) => row.gsm > 0 && row.ton > 0)
    .slice(0, 40);
}

/** רשימת סוגי הנייר כמו שנשמרה: לכל סוג שם (חובה), מזהה קבוע, מחיר לטון ומחירים לגרמאז׳. בלי שם — לא נכנס */
function readPaperList(raw: unknown[]): PaperRule[] {
  const out: PaperRule[] = [];
  for (const item of raw.slice(0, 40)) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const name = typeof row.name === "string" ? row.name.trim().slice(0, 60) : "";
    if (!name) continue;
    const id = typeof row.id === "string" && row.id.trim() ? row.id.trim().slice(0, 40) : name;
    if (out.some((paper) => paper.id === id)) continue;
    out.push({ id, name, ton: dec(row.ton), byGsm: readByGsm(row.byGsm) });
  }
  return out;
}

export function stationRule(book: QuoteRuleView, stepId: string): StationRule | undefined {
  return book.stations.find((row) => row.stepId === stepId);
}

export type { DifficultyId, PriceBook };
