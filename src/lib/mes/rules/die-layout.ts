/**
 * סידור סכינים בהצעת מחיר (GOLD-NEST, שלב 1 — 19.10.2026): קובץ סכין / יחידה ממידות → סידור על גיליון ההצעה →
 * ההצעה מתעדכנת: אאוטים, מורכבות השטאנץ (אוטומטית, עם "למה"; ידני מנצח), ועלות מבלט חדש מאורך הסכינים.
 *
 * הסידור נשמר עם ההצעה בגרסאות: "estimate" — מה שחושב כאן; "final" — הפריסה של הסכינאי (שלב 2: CF2 + כרטיס "-T"
 * מהמייל של הסכינאי, מושווה להערכה). המבנה כבר תומך בשתיהן.
 */

export type DieLevel = "easy" | "normal" | "hard";

/** מדדי הסידור: לגיליון (סכין אחרי איחוד קווים משותפים) וליחידה */
export type DieMetrics = {
  ups: number;
  /** גיליון ההצעה במ״מ (רוחב × אורך) */
  sheetW: number;
  sheetH: number;
  /** מסכין לסכין (הסידור עצמו) במ״מ */
  k2kW: number;
  k2kH: number;
  /** ניצול הגיליון 0–1 */
  utilization: number;
  /** מטרים לגיליון לפי סוג: חיתוך, ביג (כולל ביג הפוך), פרפורציה, ריץ */
  cutM: number;
  creaseM: number;
  perfM: number;
  partialM: number;
  /** ליחידה: חורים / חלונות / חריצים בתוך היחידה, ופינות ברדיוס קטן בחיתוך */
  interior: number;
  smallRadii: number;
  /** חיתוך משותף (רווח 0 באחד הצירים) */
  commonCut: boolean;
  gapX: number;
  gapY: number;
};

/** ספים ותעריפים (במחירון, נערכים במסך התמחור) */
export type DieLayoutRules = {
  /** עד כך מטר סכין לגיליון — קל; מעל — קשה */
  easyKnifeM: number;
  hardKnifeM: number;
  /** עד כך אאוטים — קל; מכאן — קשה */
  easyUps: number;
  hardUps: number;
  /** חורים / חלונות / חריצים ביחידה — מכאן קשה */
  hardInterior: number;
  /** פינות ברדיוס קטן ביחידה — מכאן קשה */
  hardSmallRadii: number;
  /** מבלט חדש: בסיס + מחיר למטר לכל סוג סכין */
  dieBase: number;
  cutPerM: number;
  creasePerM: number;
  perfPerM: number;
  partialPerM: number;
};

/** ברירות מחדל — הנחות פתיחה לכיול מול חשבוניות הסכינאי */
export const DEFAULT_DIE_LAYOUT: DieLayoutRules = {
  easyKnifeM: 15,
  hardKnifeM: 40,
  easyUps: 4,
  hardUps: 16,
  hardInterior: 3,
  hardSmallRadii: 8,
  dieBase: 400,
  cutPerM: 60,
  creasePerM: 45,
  perfPerM: 70,
  partialPerM: 60,
};

export function readDieLayoutRules(raw: unknown): DieLayoutRules {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out = { ...DEFAULT_DIE_LAYOUT };
  for (const key of Object.keys(out) as (keyof DieLayoutRules)[]) {
    const n = Number(o[key]);
    if (Number.isFinite(n) && n >= 0) out[key] = Math.round(n * 100) / 100;
  }
  return out;
}

export const knifeTotal = (m: Pick<DieMetrics, "cutM" | "creaseM" | "perfM" | "partialM">) => m.cutM + m.creaseM + m.perfM + m.partialM;

const r1 = (n: number) => Math.round(n * 10) / 10;

/**
 * מורכבות השטאנץ מהסידור: קשה — הרבה סכין לגיליון, הרבה אאוטים, חורים / חלונות / חריצים, הרבה רדיוסים קטנים,
 * או פרפורציה / ריץ. קל — מעט סכין, מעט אאוטים, בלי חיתוכים פנימיים ובלי פרפורציה. אחרת רגיל.
 */
export function dieLevelFromLayout(m: DieMetrics, rules: DieLayoutRules = DEFAULT_DIE_LAYOUT): { level: DieLevel; why: string } {
  const knife = knifeTotal(m);
  const hard: string[] = [];
  if (rules.hardKnifeM > 0 && knife > rules.hardKnifeM) hard.push(`${r1(knife)} מ׳ סכין לגיליון`);
  if (rules.hardUps > 0 && m.ups >= rules.hardUps) hard.push(`${m.ups} אאוטים`);
  if (rules.hardInterior > 0 && m.interior >= rules.hardInterior) hard.push(`${m.interior} חיתוכים פנימיים ליחידה`);
  if (rules.hardSmallRadii > 0 && m.smallRadii >= rules.hardSmallRadii) hard.push(`${m.smallRadii} רדיוסים קטנים ליחידה`);
  if (m.perfM > 0) hard.push("פרפורציה");
  if (m.partialM > 0) hard.push("ריץ");
  const base = `סידור: ${m.ups} אאוטים · ${r1(knife)} מ׳ סכין (חיתוך ${r1(m.cutM)}, ביג ${r1(m.creaseM)})${m.commonCut ? " · חיתוך משותף" : ""}`;
  if (hard.length) return { level: "hard", why: `${base} · קשה: ${hard.join(", ")}` };
  const easy = knife <= rules.easyKnifeM && m.ups <= rules.easyUps && m.interior === 0;
  if (easy) return { level: "easy", why: `${base} · קל: מעט סכין ואאוטים, בלי חיתוכים פנימיים` };
  return { level: "normal", why: base };
}

/** עלות מבלט חדש מאורך הסכינים: בסיס + מטרים × מחיר למטר לכל סוג */
export function newDieCost(m: DieMetrics, rules: DieLayoutRules = DEFAULT_DIE_LAYOUT): { amount: number; note: string } {
  const parts: [string, number, number][] = [
    ["חיתוך", m.cutM, rules.cutPerM],
    ["ביג", m.creaseM, rules.creasePerM],
    ["פרפורציה", m.perfM, rules.perfPerM],
    ["ריץ", m.partialM, rules.partialPerM],
  ];
  const amount = Math.round((rules.dieBase + parts.reduce((s, [, meters, per]) => s + meters * per, 0)) * 100) / 100;
  const note = [`לפי הסידור: בסיס ${rules.dieBase}`, ...parts.filter(([, meters]) => meters > 0).map(([name, meters, per]) => `${name} ${r1(meters)} מ׳ × ${per}`)].join(" + ");
  return { amount, note };
}

/**
 * קו סכין מתמונה של קופסה שאינה אחד הסגנונות (GOLD-NEST 1.5, בעלים 20.10.2026): תיאור הפריסה שהמודל החזיר — רשת של
 * פאנלים, כנפיים, אוזניים, חורים וחריצים. הסגנון המוסתר photoBlank בונה ממנו את הסכין, ונבנה ממנו מחדש מההצעה.
 */
export type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type BlankDescription = { [key: string]: JsonValue };
/**
 * הפרמטרים של יחידה מהמחולל: מידות (מספרים); בחירה (material — 'duplex' / 'E' / 'B'); בקו סכין מתמונה — description,
 * תיאור הפריסה
 */
/**
 * החורים שנקראו מהתמונה של קופסה מוכרת (GOLD-NEST 1.9.7 photoHoles; בעלים, 26.10: "תוסיף לסכין של סגנון שזוהה מתמונה את
 * החורים וחצי הירח שנקראו מהתמונה, כדי שמחיר המבלט יכלול אותם"): במ״מ, במסגרת הסכין שעליה נקראו; המחולל מתאים אותם
 * למידות ובודק אותם (normalizePhotoHoles).
 */
export type PhotoHoles = { size: [number, number]; holes: { shape: string; cx: number; cy: number; w: number; h: number; angle: number; r?: number }[] };
export type GenParams = Record<string, number | string | BlankDescription | PhotoHoles>;
/** תיאור פריסה עד כ־100KB (16 עמודות, 48 פאנלים, 80 חורים ו־80 קווים — כמה עשרות KB) */
export const MAX_BLANK_JSON = 100_000;
/** ערך של פרמטר בחירה (choice) במחולל: מזהה קצר באנגלית ('duplex', 'E', 'B') */
const CHOICE_VALUE = /^[A-Za-z][A-Za-z0-9_-]{0,19}$/;

/** מספרים לפי שם; ערכי בחירה (מזהה קצר); description — רק אובייקט (לא מערך) עד MAX_BLANK_JSON */
export function readGenParams(v: unknown): GenParams {
  const out: GenParams = {};
  if (!v || typeof v !== "object") return out;
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
    if (k.length > 40) continue;
    if (k === "description") {
      if (x && typeof x === "object" && !Array.isArray(x) && JSON.stringify(x).length <= MAX_BLANK_JSON) out[k] = x as BlankDescription;
    } else if (k === "photoHoles") {
      if (x && typeof x === "object" && !Array.isArray(x) && JSON.stringify(x).length <= MAX_BLANK_JSON) out[k] = x as PhotoHoles;
    } else if (typeof x === "string" && CHOICE_VALUE.test(x)) out[k] = x;
    else if (x !== "" && x != null && Number.isFinite(Number(x))) out[k] = Number(x);
  }
  return out;
}

/**
 * חומר הקרטון של הסכין (בעלים, 22.10.2026: "ההבדל בין מארזי קרטון גלי e או b לבין מארזים מדופלקס… שינוי בחומר הגלם
 * ישנה את הפריסה"): דופלקס, או גיליון מודפס שמוצמד על גל E / B (תחנת הצמדה). החומר קובע במחולל (GOLD-NEST materials.mjs)
 * את העובי ואת כל התוספות — פאנלים, לשונית הדבקה, חריצים, קיפולי 180°, מרווח המכסה.
 */
export type BoardMaterial = "duplex" | "E" | "B";
export type QuoteBoard = {
  material: BoardMaterial;
  /** העובי לסכין: בדופלקס — עובי הנייר מהגרמאז׳; בגל — ריק (ברירת המחדל של החומר במחולל) */
  caliper: number | null;
  /** עובי הגיליון כמו שההצעה מחשבת אותו (גובה משטח) — לתצוגה בלבד */
  quoteCaliper: number;
};

/**
 * החומר מההצעה: בלי הצמדה (או גב אל גב — שני גיליונות בלי גל) — דופלקס בעובי הנייר; הצמדה על גל E / B — הגל. העובי
 * שההצעה מחשבת לגל (תוספת ההצמדה במחירון, לגובה המשטח: E 1, B 2 מ״מ) דק מגיליון מוצמד אמיתי — לכן בגל העובי לסכין הוא
 * ברירת המחדל של החומר (E 1.6, B 3.0), והמספר מההצעה מוצג כרמז בלבד.
 */
export function boardFromQuote(q: { mount: boolean; flute: "E" | "B" | ""; gsm: number; sideBGsm: number; micronsPerGsm: number; mountMm: number }): QuoteBoard {
  const paper = ((Math.max(0, q.gsm) + Math.max(0, q.sideBGsm)) * q.micronsPerGsm) / 1000;
  const flute = q.mount ? q.flute : "";
  const quoteCaliper = Math.round((paper + (flute ? q.mountMm * (flute === "B" ? 2 : 1) : 0)) * 100) / 100;
  if (flute) return { material: flute, caliper: null, quoteCaliper };
  return { material: "duplex", caliper: paper > 0 ? Math.round(paper * 100) / 100 : null, quoteCaliper };
}

/** חומר לפי עובי (תשובת התמונה נותנת עובי בלבד): מ־2.4 מ״מ גל B, מ־1.1 גל E, אחרת דופלקס (הטווחים של materials.mjs) */
export function materialForCaliper(caliper: number): BoardMaterial {
  if (caliper >= 2.4) return "B";
  if (caliper >= 1.1) return "E";
  return "duplex";
}

/**
 * שם קצר לסגנון (בעלים, 22.10: "בחירה צריכה שמות מקוצרים, ותמונות של הפריסה"): השם המלא של GOLD-NEST ארוך לבחירה
 * בטלפון ("טאק ישר (Straight Tuck End)", "BIO — מגש / קופסת טייק אווי עם מכסה"). השמות כאן — המילים של המפעל; סגנון
 * חדש בלי שם כאן — השם שלו עד המקף / הסוגריים. short מ־GOLD-NEST, אם יגיע, קודם.
 */
const STYLE_SHORT: Record<string, string> = {
  ste: "טאק ישר",
  rte: "טאק הפוך",
  crash: "תחתית אוטומטית",
  // "זה לא מארז אוזניים" (בעלים, 23.10): מארז אוזניים הוא סוג אחר — בסיס עם דפנות מגולגלות ומכסה מחובר עם אוזניים
  mailer: "קופסת משלוח",
  tray: "מגש דופן כפולה",
  // GOLD-NEST 1.8: האוזניים נדבקות או ננעלות (חלון נעילה, earWindow)
  trayEars: "מגש אוזניים",
  pillow: "כרית",
  bio: "BIO",
  gussetTray: "מגש פינות מקופלות",
  rolledTray: "מגש דופן מגולגלת",
  // מארז אוזניים (בעלים 23.10: AKK160468 השלם) — המגש המגולגל עם מכסה מחובר; לא קופסת המשלוח
  earBox: "מארז אוזניים",
  // GOLD-NEST 1.9.2 (בעלים 25.10: "שני אלה הם אותו דבר, שניהם 4 פינות"): מוסתר מהרשימה — 4 פינות, סכין 2. נשאר לעבודות שנשמרו ולתשובה מתמונה
  lidTray: "4 פינות · משולשי גוסט",
  hollowTray: "מגש לשוניות נעילה",
  snapLock: "תחתית 1-2-3",
  sealEnd: "סגירה בהדבקה",
  tort: "טורט",
  sleeve: "שרוול",
  corners4: "4 פינות",
  corners6: "6 פינות",
  photoBlank: "מהתמונה",
};
export function styleShort(s: { id: string; name?: string; short?: string }): string {
  if (s.short) return s.short;
  if (STYLE_SHORT[s.id]) return STYLE_SHORT[s.id];
  const name = String(s.name ?? s.id);
  return name.split(/\s+[—–-]\s+|\s*\(/)[0].trim() || name;
}

/**
 * בחירת הסכין של סגנון (variant): GOLD-NEST כותב את האפשרויות בתווית — "סכין: 1 פינות מודבקות (המפעל) · 2 משולשי גוסט עם
 * לשוניות (AKK156106)". במסך — רשימה בשמות, לא מספר (בעלים 25.10: 4 פינות ומגש מכסה מחובר הם אותו דבר — אריח אחד, והסכין
 * נבחרת אחריו). null — פרמטר אחר, או תווית בלי אפשרויות
 */
export function variantChoices(p: { key: string; label: string }): { title: string; options: { value: string; label: string }[] } | null {
  if (p.key !== "variant") return null;
  const m = p.label.match(/^([^:]+):\s*(.+)$/);
  if (!m) return null;
  const options = m[2]!
    .split(/\s*·\s*/)
    .map((part) => part.match(/^(\d+)\s+(.+)$/))
    .filter((x): x is RegExpMatchArray => Boolean(x))
    .map((x) => ({ value: x[1]!, label: x[2]!.trim() }));
  return options.length >= 2 ? { title: m[1]!.trim(), options } : null;
}

/** תשובה מתמונה בשם סגנון שהוסתר מהרשימה — הסגנון והסכין שבמסך (GOLD-NEST 1.9.2: lidTray = 4 פינות, סכין 2; נבנה אותו דבר) */
const PHOTO_ALIAS: Record<string, { style: string; params: Record<string, string> }> = { lidTray: { style: "corners4", params: { variant: "2" } } };
export function photoStyle(style: string): { style: string; params: Record<string, string> } {
  return PHOTO_ALIAS[style] ?? { style, params: {} };
}

/** הגדרות הסידור (לפתיחה מחדש ולתיעוד): גיליון, שוליים, רווחים, סיבובים, סגנון; ממידות — הסגנון והמידות; קובץ — תפקידי הצבעים */
export type LayoutSettings = {
  sheetW: number;
  sheetH: number;
  gripper: string;
  gripperMm: number;
  antiGripperMm: number;
  sideMm: number;
  gapX: number;
  gapY: number;
  rotations: number[];
  style: string;
  genStyle: string;
  genParams: GenParams;
  /**
   * מכסה תואם (בעלים, 22.10.2026: "הכנסת מידות בסיס יתן אוטומטית מכסה לפי העובי"): הבסיס והמכסה שלו כסט אחד בסידור;
   * המכסה מחושב במחולל (lidFor) מהבסיס, מהעובי ומהמרווח של החומר. genLidDepth — גובה המכסה (0 = גובה הבסיס + 2)
   */
  genLid: boolean;
  genLidDepth: number;
  roles: Record<string, string>;
};

export function readSettings(raw: unknown): LayoutSettings {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const strs = (v: unknown): Record<string, string> => {
    const out: Record<string, string> = {};
    if (v && typeof v === "object") for (const [k, x] of Object.entries(v as Record<string, unknown>)) if (typeof x === "string" && k.length <= 40) out[k] = x.slice(0, 20);
    return out;
  };
  return {
    sheetW: num(o.sheetW),
    sheetH: num(o.sheetH),
    gripper: ["bottom", "top", "left", "right"].includes(String(o.gripper)) ? String(o.gripper) : "bottom",
    gripperMm: num(o.gripperMm),
    antiGripperMm: num(o.antiGripperMm),
    sideMm: num(o.sideMm),
    gapX: Math.max(0, num(o.gapX)),
    gapY: Math.max(0, num(o.gapY)),
    rotations: Array.isArray(o.rotations) ? o.rotations.map(Number).filter((n) => [0, 90, 180, 270].includes(n)) : [0, 180],
    style: o.style === "grid" ? "grid" : "max",
    genStyle: text(o.genStyle, 40),
    genParams: readGenParams(o.genParams),
    genLid: o.genLid === true,
    genLidDepth: Math.max(0, num(o.genLidDepth)),
    roles: strs(o.roles),
  };
}

export type LayoutFiles = {
  /** הקובץ שהועלה (PDF / CF2); ביחידה ממידות — ריק */
  source: string;
  sourceName: string;
  /** PDF הסידור, CF2 לסכינאי, ותצוגת הגיליון (SVG) — הפניות לאחסון (blob:… או data URL) */
  pdf: string;
  cf2: string;
  preview: string;
  /** קו הסכין של יחידה אחת במידות שנבחרו (SVG) — לשרטוט במכתב ההצעה (rules/quote-doc.ts, safeSvg) */
  die?: string;
};

/** הסידור שנשמר עם ההצעה (payload.layout) */
export type QuoteLayout = {
  version: "estimate" | "final";
  at: string;
  by: string;
  /** מאיפה היחידה: קובץ סכין, CF2, ממידות (מחולל) או מתמונה */
  from: "pdf" | "cf2" | "generator" | "photo";
  settings: LayoutSettings;
  ups: number;
  metrics: DieMetrics;
  files: LayoutFiles;
};

const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const text = (v: unknown, max = 2_000_000) => (typeof v === "string" ? v.slice(0, max) : "");

export function readMetrics(raw: unknown): DieMetrics {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    ups: Math.max(0, Math.round(num(o.ups))),
    sheetW: num(o.sheetW),
    sheetH: num(o.sheetH),
    k2kW: num(o.k2kW),
    k2kH: num(o.k2kH),
    utilization: Math.min(1, Math.max(0, num(o.utilization))),
    cutM: Math.max(0, num(o.cutM)),
    creaseM: Math.max(0, num(o.creaseM)),
    perfM: Math.max(0, num(o.perfM)),
    partialM: Math.max(0, num(o.partialM)),
    interior: Math.max(0, Math.round(num(o.interior))),
    smallRadii: Math.max(0, Math.round(num(o.smallRadii))),
    commonCut: o.commonCut === true,
    gapX: Math.max(0, num(o.gapX)),
    gapY: Math.max(0, num(o.gapY)),
  };
}

/** הסידור מתוך ה־payload (הצעה ישנה — null) */
export function readLayout(raw: unknown): QuoteLayout | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const metrics = readMetrics(o.metrics);
  if (!(metrics.ups > 0)) return null;
  const f = o.files && typeof o.files === "object" ? (o.files as Record<string, unknown>) : {};
  const from = o.from === "cf2" || o.from === "generator" || o.from === "photo" ? o.from : "pdf";
  return {
    version: o.version === "final" ? "final" : "estimate",
    at: text(o.at, 40),
    by: text(o.by, 80),
    from,
    settings: readSettings(o.settings),
    // סטים בגיליון (קובץ עם כמה חלקים — סט = חלק אחד מכל סוג); הצעה ישנה בלי ups — החלקים
    ups: Math.max(1, Math.round(num(o.ups)) || metrics.ups),
    metrics,
    files: { source: text(f.source), sourceName: text(f.sourceName, 200), pdf: text(f.pdf), cf2: text(f.cf2), preview: text(f.preview), ...(text(f.die, 400_000) ? { die: text(f.die, 400_000) } : {}) },
  };
}

/** הצבעים של תצוגת הסידור (כמו בכלי הסכינים): חיתוך, ביג, פרפורציה, הגיליון והגריפר */
const SHEET_SVG_CSS =
  ".r-cut,.r-crease,.r-rcrease,.r-perf,.r-partial{fill:none;stroke-width:.6;vector-effect:non-scaling-stroke}.r-cut{stroke:#d6006e}.r-crease{stroke:#1f6fd1}.r-rcrease{stroke:#2f9e6b}" +
  ".r-perf{stroke:#e8892b;stroke-dasharray:3 2}.r-partial{stroke:#7a3fb0;stroke-dasharray:6 2 1 2}.sheet-bg{fill:#fff}" +
  ".sheet-usable{fill:none;stroke:#9aa3b5;stroke-width:.5;stroke-dasharray:4 3;vector-effect:non-scaling-stroke}.gripper{fill:#d9ad4b;fill-opacity:.25}";

/**
 * תצוגת הסידור כקובץ שעומד בפני עצמו: הצבעים בתוך ה־SVG. בלי זה, כתמונה (<img> — בהצעה ובמכתב ללקוח) הגיליון יוצא
 * מלבן שחור, כי הקווים מצוירים לפי מחלקות CSS של הכלי
 */
export function standaloneSheetSvg(svg: string): string {
  if (!/^\s*<svg[\s>]/i.test(svg) || svg.includes("data-sheet-style")) return svg;
  return svg.replace(/<svg\b[^>]*>/i, (open) => `${open}<style data-sheet-style="1">${SHEET_SVG_CSS}</style>`);
}

/** קובץ שנשמר עם הסידור → כתובת להורדה: Blob — דרך האתר (/api/files, רק למפעל), אחרת ה־data URL (כמו viewUrl בשרת) */
export function layoutFileUrl(stored: string): string {
  if (!stored.startsWith("blob:")) return stored;
  return `/api/files/${stored.slice(5).split("/").map(encodeURIComponent).join("/")}`;
}

/** מאיפה הסידור — לתצוגה */
export const LAYOUT_FROM: Record<QuoteLayout["from"], string> = { pdf: "קובץ PDF", cf2: "קובץ CF2", generator: "ממידות", photo: "מתמונה" };

/**
 * סוג ההדבקה בהצעה לפי סגנון המחולל (בעלים, 20.10.2026): 4 פינות ו־6 פינות כשמן (הסכינים של המפעל), BIO = "4 פינות
 * עם הקמה" (GOLD-NEST 1.6: שורה אחת "bio" שבוחרת את הסכין הקרובה; שלוש הסכינים נשארות מוסתרות להצעות שנשמרו לפני), תחתית קריסה = "הקמה", טאק ישר / הפוך, שרוול וכרית = הדבקה ישרה. סגנון שלא ברשימה (משלוח, מגשים מקופלים
 * ובראנץ׳) — סוג ההדבקה בהצעה לא משתנה.
 */
export const GLUE_BY_STYLE: Record<string, string> = {
  corners4: "c4",
  corners6: "c6",
  bio: "c4crash",
  bioShnitzel: "c4crash",
  bio3: "c4crash",
  bioPack: "c4crash",
  // "תחתית אוטומטית זה לא הקמה" (בעלים, 23.10): הדבקת תחתית אוטומטית — "אוטומטית" במחירון; "הקמה" היא הדבקה אחרת
  crash: "auto",
  ste: "straight",
  rte: "straight",
  // תחתית 1-2-3: מודבק רק בתפר הצד (קו ישר), התחתית ננעלת בקיפול
  snapLock: "straight",
  // נסגרת בהדבקה בשני הקצוות אצל הלקוח; אצלנו — תפר הצד
  sealEnd: "straight",
  sleeve: "straight",
  pillow: "straight",
};

/** סידור מהמחולל (ממידות או מתמונה) → סוג ההדבקה של הסגנון; סידור מקובץ סכין — "" (לא יודעים) */
export function glueFromLayout(layout: Pick<QuoteLayout, "from" | "settings">): string {
  if (layout.from !== "generator" && layout.from !== "photo") return "";
  return GLUE_BY_STYLE[layout.settings.genStyle] ?? "";
}

/** סגנון ברשימת המחולל, כפי שהמסך מקבל אותו */
export type GenStyleInfo = { id: string; template?: boolean; params: { key: string; main?: boolean }[] };

/**
 * החלפת סגנון במחולל. סגנון שנבנה מסכין של סכינאי (template: BIO) חוזר לברירות המחדל שלו — המידות של סגנון אחר (טאק
 * 80×40×120) לא מתאימות לו. סגנון אחר שומר רק את המידות הראשיות (L, W, D, עובי); שאר השדות נמחקים, כי לשני סגנונות
 * יכול להיות שדה באותו שם במשמעות אחרת ("ear": גובה אוזן במגש, רוחב אוזן ב־4 פינות).
 */
export function paramsOnStyleChange(next: GenStyleInfo | undefined, cur: Record<string, string>): Record<string, string> {
  if (!next || next.template) return {};
  const main = new Set(next.params.filter((p) => p.main).map((p) => p.key));
  return Object.fromEntries(Object.entries(cur).filter(([k]) => main.has(k)));
}
