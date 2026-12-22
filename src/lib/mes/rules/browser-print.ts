/**
 * הדפסה בלי תוכנה מותקנת (the owner 9.12: "צריך להקים את המדפסות ... אחת האופציות זה מדפסת מדבקות A4"):
 * מפעל חדש אין לו סוכן הדפסה. שלושה סוגי מדפסת שמדפיסים מחלון ההדפסה של הדפדפן, ליד הסוג הקיים (סוכן / שרת, בלי שינוי):
 *  - browser-a4: כל מדפסת. שלט, תעודה, ותווית אחת לדף.
 *  - a4-label-sheet: גיליון מדבקות A4, N תוויות בדף במיקום מדויק במ״מ, עם "להתחיל מתווית n" לגיליון שחציו נוצל.
 *  - browser-roll: מדפסת מדבקות תרמית שמותקנת ב־Windows: דף אחד לתווית, `@page { size: <w>mm <h>mm; margin: 0 }`.
 * כל החשבון כאן טהור (בלי DOM), כדי שהבדיקות יוכלו למדוד כל תא במ״מ.
 */

/** '' = סוכן ההדפסה / שרת, כמו היום */
export type PrintKindId = "" | "browser-a4" | "a4-label-sheet" | "browser-roll";
export const BROWSER_KINDS = ["browser-a4", "a4-label-sheet", "browser-roll"] as const;
export type BrowserKind = (typeof BROWSER_KINDS)[number];

export function printKindOf(v: unknown): PrintKindId {
  return BROWSER_KINDS.includes(v as BrowserKind) ? (v as BrowserKind) : "";
}
export const isBrowserKind = (kind: string | undefined | null): kind is BrowserKind => BROWSER_KINDS.includes(kind as BrowserKind);

/** גיליון A4: מידות במ״מ */
export const A4 = { w: 210, h: 297 } as const;

export type SheetLayout = {
  /** מזהה התבנית, "custom" = מידות ידניות */
  preset: string;
  cols: number;
  rows: number;
  labelW: number;
  labelH: number;
  /** שוליים עליונים ושמאליים של הגיליון (מקצה הדף לתווית הראשונה) */
  top: number;
  left: number;
  /** רווח בין עמודות / שורות */
  gapX: number;
  gapY: number;
};

/**
 * גליל: גודל הדף כפי שהדפדפן מדפיס אותו, הצד הארוך לרוחב (התווית של היום 120×62 לרוחב, כמו ב־label-raster).
 * continuous = גליל רציף (Brother DK-22205 62 מ״מ): הגובה קבוע, האורך לפי התוכן (תווית 120×62 = דף 120×62).
 */
export type RollLayout = { preset: string; w: number; h: number; continuous?: boolean };

/**
 * כיול לכל מדפסת (the owner 9.12: "אם הדפסת הניסיון לא יוצאת טוב? צריך פתרון"): הזזה במ״מ (ימינה / למטה חיובי), קנה מידה באחוזים (98–102),
 * ובגיליון — תיקון לרווח בין העמודות / השורות. חל על כל הדפסה מהמדפסת: שלטים, מדבקות וגיליונות
 */
export type Calib = { dx: number; dy: number; scale: number; gx: number; gy: number };
export const NO_CALIB: Calib = { dx: 0, dy: 0, scale: 100, gx: 0, gy: 0 };

/** מדפסת שהשרת של המפעל מצא (stage 8). ההדפסה הישירה דרך השרת — בשלב 9; עד אז המדפסת עובדת בסוג דפדפן */
export type ServerRef = { serverId: string; name: string; ip: string };

/** מה שנשמר במדפסת (printers.print_layout) */
export type PrintLayout = { sheet?: SheetLayout; roll?: RollLayout; calib?: Calib; server?: ServerRef };

/** גיליון שבו התוויות ממלאות את הרוחב והגובה עם שוליים שווים, כמו הגיליונות הנפוצים (8 = 2×4 של 105×70) */
function centered(preset: string, cols: number, rows: number, labelW: number, labelH: number): SheetLayout {
  return {
    preset,
    cols,
    rows,
    labelW,
    labelH,
    left: round2((A4.w - cols * labelW) / 2),
    top: round2((A4.h - rows * labelH) / 2),
    gapX: 0,
    gapY: 0,
  };
}

/** התבניות שהבעלים ביקש: 8 / 4 / 12 / 16 / 24 */
export const SHEET_PRESETS: SheetLayout[] = [
  centered("8", 2, 4, 105, 70),
  centered("4", 2, 2, 105, 148),
  centered("12", 2, 6, 105, 48),
  centered("16", 2, 8, 105, 37),
  centered("24", 3, 8, 70, 37),
];

/**
 * גלילים: Brother (QL-800 / 810W / 820NWB / 1100, TD) דרך מנהל ההתקן של Windows — DK-22205 רציף 62 מ״מ (כמו התווית של היום),
 * DK-11202 62×100, DK-11241 102×152 (QL-1100), DK-11201 29×90 — ומדבקות תרמיות נפוצות
 */
export const ROLL_PRESETS: RollLayout[] = [
  { preset: "dk62", w: 120, h: 62, continuous: true },
  { preset: "dk11202", w: 100, h: 62 },
  { preset: "dk11241", w: 152, h: 102 },
  { preset: "dk11201", w: 90, h: 29 },
  { preset: "100x70", w: 100, h: 70 },
  { preset: "100x50", w: 100, h: 50 },
  { preset: "100x150", w: 100, h: 150 },
  { preset: "58x40", w: 58, h: 40 },
];

export const DEFAULT_SHEET = SHEET_PRESETS[0]!;
export const DEFAULT_ROLL = ROLL_PRESETS[0]!;

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function num(v: unknown, min: number, max: number, fallback: number): number {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return round2(Math.min(max, Math.max(min, n)));
}

/**
 * גיליון מהקלט. תבנית מוכרת = המידות שלה (מה שנשלח איתה לא משנה); "custom" = מה שהוקלד, בגבולות סבירים.
 * גיליון שלא נכנס ב־A4 נדחה בבדיקה (sheetProblem), לא מתוקן בשקט.
 */
export function readSheet(v: unknown): SheetLayout {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const known = SHEET_PRESETS.find((p) => p.preset === o.preset);
  if (known) return { ...known };
  if (o.preset !== "custom") return { ...DEFAULT_SHEET };
  return {
    preset: "custom",
    cols: Math.round(num(o.cols, 1, 10, 2)),
    rows: Math.round(num(o.rows, 1, 20, 4)),
    labelW: num(o.labelW, 10, A4.w, 105),
    labelH: num(o.labelH, 10, A4.h, 70),
    top: num(o.top, 0, 100, 0),
    left: num(o.left, 0, 100, 0),
    gapX: num(o.gapX, 0, 50, 0),
    gapY: num(o.gapY, 0, 50, 0),
  };
}

export function readRoll(v: unknown): RollLayout {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const known = ROLL_PRESETS.find((p) => p.preset === o.preset);
  if (known) return { ...known };
  if (o.preset !== "custom") return { ...DEFAULT_ROLL };
  return { preset: "custom", w: num(o.w, 20, 300, 100), h: num(o.h, 15, 400, 70) };
}

export function readCalib(v: unknown): Calib {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const half = (n: number) => Math.round(n * 2) / 2;
  return {
    dx: half(num(o.dx, -20, 20, 0)),
    dy: half(num(o.dy, -20, 20, 0)),
    scale: Math.round(num(o.scale, 98, 102, 100) * 10) / 10,
    gx: half(num(o.gx, -5, 5, 0)),
    gy: half(num(o.gy, -5, 5, 0)),
  };
}

function readServer(v: unknown): ServerRef | undefined {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  if (!o || typeof o.serverId !== "string" || !o.serverId) return undefined;
  const text = (x: unknown, n: number) => (typeof x === "string" ? [...x].filter((ch) => ch.charCodeAt(0) >= 32).join("").slice(0, n) : "");
  return { serverId: text(o.serverId, 80), name: text(o.name, 120), ip: text(o.ip, 15) };
}

/** "הצלב יצא N מ״מ ימינה / למטה מהפינה של המדבקה": ההזזה שמתקנת = ההפך, מצטבר על הכיול הקיים */
export function calibFromMeasure(cur: Calib, right: number, down: number): Calib {
  return readCalib({ ...cur, dx: cur.dx - right, dy: cur.dy - down });
}

/** מקום תא אחרי הכיול: קנה המידה מהפינה של הדף, ואחריו ההזזה */
export function placeCell(cell: { x: number; y: number; w: number; h: number }, c: Calib): { x: number; y: number; w: number; h: number } {
  const k = c.scale / 100;
  return { x: round2(cell.x * k + c.dx), y: round2(cell.y * k + c.dy), w: round2(cell.w * k), h: round2(cell.h * k) };
}

/** הגיליון עם תיקון הרווחים של הכיול */
export function calibratedSheet(s: SheetLayout, c: Calib): SheetLayout {
  return { ...s, gapX: round2(Math.max(0, s.gapX + c.gx)), gapY: round2(Math.max(0, s.gapY + c.gy)) };
}

/** התבנית לפי סוג המדפסת; סוג בלי תבנית (A4 רגיל, סוכן) = ריק */
export function readLayout(kind: PrintKindId, v: unknown): PrintLayout {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const extra: PrintLayout = {};
  const server = readServer(o.server);
  if (server) extra.server = server;
  if (!kind) return extra;
  extra.calib = readCalib(o.calib);
  if (kind === "a4-label-sheet") return { sheet: readSheet(o.sheet), ...extra };
  if (kind === "browser-roll") return { roll: readRoll(o.roll), ...extra };
  return extra;
}

/** גיליון שהתוויות שלו יוצאות מגבולות A4: הסיבה. "" = תקין */
export function sheetProblem(s: SheetLayout): string {
  const right = s.left + s.cols * s.labelW + (s.cols - 1) * s.gapX;
  const bottom = s.top + s.rows * s.labelH + (s.rows - 1) * s.gapY;
  if (right > A4.w + 0.01) return `התוויות רחבות מהגיליון: ${round2(right)} מ״מ מתוך ${A4.w}`;
  if (bottom > A4.h + 0.01) return `התוויות גבוהות מהגיליון: ${round2(bottom)} מ״מ מתוך ${A4.h}`;
  return "";
}

export const perSheet = (s: SheetLayout) => s.cols * s.rows;

/** תא בגיליון: מיקום במ״מ מהפינה השמאלית העליונה של הדף. n = מספר התווית בגיליון, 1 = שמאל למעלה, שורה אחרי שורה */
export type Cell = { n: number; row: number; col: number; x: number; y: number; w: number; h: number };

export function sheetCells(s: SheetLayout): Cell[] {
  const out: Cell[] = [];
  for (let row = 0; row < s.rows; row++) {
    for (let col = 0; col < s.cols; col++) {
      out.push({
        n: row * s.cols + col + 1,
        row,
        col,
        x: round2(s.left + col * (s.labelW + s.gapX)),
        y: round2(s.top + row * (s.labelH + s.gapY)),
        w: s.labelW,
        h: s.labelH,
      });
    }
  }
  return out;
}

/** "להתחיל מתווית n": מספר תקין בגיליון; מחוץ לטווח = 1 */
export function startCell(s: SheetLayout, start: unknown): number {
  const n = Math.round(Number(start));
  return Number.isFinite(n) && n >= 1 && n <= perSheet(s) ? n : 1;
}

/** התוויות מחולקות לדפים: בדף הראשון מתחילים בתא start (התאים שלפניו כבר נוצלו), ומשם ברצף */
export type SheetPage<T> = { cells: { cell: Cell; item: T }[] };

export function paginate<T>(s: SheetLayout, items: T[], start = 1): SheetPage<T>[] {
  const cells = sheetCells(s);
  const first = startCell(s, start) - 1;
  const pages: SheetPage<T>[] = [];
  let i = 0;
  let pos = first;
  while (i < items.length) {
    const page: SheetPage<T> = { cells: [] };
    for (; pos < cells.length && i < items.length; pos++, i++) page.cells.push({ cell: cells[pos]!, item: items[i]! });
    pages.push(page);
    pos = 0;
  }
  return pages;
}

/** איפה להתחיל בפעם הבאה: התא אחרי האחרון שהודפס, ובגיליון מלא — 1 */
export function nextStart(s: SheetLayout, count: number, start = 1): number {
  const per = perSheet(s);
  const used = (startCell(s, start) - 1 + count) % per;
  return used + 1;
}

/**
 * תוכן התווית (BoxLabelSheet 120×62, שלט 62 מ״מ, שלט A4) מוקטן לתא בלי לעוות: היחס הקטן מבין הרוחב והגובה, וממורכז.
 * לא מוגדל מעל המקור (pad = שוליים פנימיים בתא, כדי שלא ייחתך בקצה הגיליון).
 */
export function fitScale(native: { w: number; h: number }, cell: { w: number; h: number }, pad = 1.5): { scale: number; x: number; y: number } {
  const w = Math.max(1, cell.w - pad * 2);
  const h = Math.max(1, cell.h - pad * 2);
  const scale = Math.min(1, w / native.w, h / native.h);
  return { scale: round4(scale), x: round2((cell.w - native.w * scale) / 2), y: round2((cell.h - native.h * scale) / 2) };
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

/** מידות התוכן הקיים, במ״מ (box-label.tsx, pallet-sign.tsx) */
export const NATIVE = {
  boxLabel: { w: 120, h: 62, qrMm: 36 },
  signLabel: { w: 120, h: 62, qrMm: 30 },
  signA4: { w: 210, h: 297, qrMm: 26 },
} as const;

/**
 * גודל מודול QR אחרי ההקטנה, במ״מ. QR גרסה ≤ 8 (box-qr.ts) = עד 49 מודולים + 8 שוליים.
 * סורק ברקוד רגיל קורא מ־0.3 מ״מ למודול בהדפסת לייזר / תרמית 203dpi (2.4 נקודות); מתחת — אזהרה במסך, לא הדפסה עיוורת.
 */
export const QR_MODULES_MAX = 49 + 8;
export const MIN_MODULE_MM = 0.3;

export function qrModuleMm(qrMm: number, scale: number, modules = QR_MODULES_MAX): number {
  return round4((qrMm * scale) / modules);
}

/** התווית בתא הזה עדיין נסרקת? */
export function scannableAt(native: { w: number; h: number; qrMm: number }, cell: { w: number; h: number }, modules = QR_MODULES_MAX): boolean {
  return qrModuleMm(native.qrMm, fitScale(native, cell).scale, modules) >= MIN_MODULE_MM;
}

/** גודל התווית שהמדפסת מדפיסה (לתצוגה ולבדיקה) */
export function labelSize(kind: PrintKindId, layout: PrintLayout, native?: { w: number; h: number }): { w: number; h: number } {
  if (kind === "a4-label-sheet") {
    const s = readSheet(layout.sheet);
    return { w: s.labelW, h: s.labelH };
  }
  if (kind === "browser-roll") {
    const r = readRoll(layout.roll);
    // גליל רציף: האורך לפי התוכן, בגובה הגליל (120×62 נשאר 120×62; שלט A4 בגובה 62 = 44 מ״מ)
    if (r.continuous && native && native.h > 0) return { w: round2(Math.min(1000, Math.max(20, (native.w * r.h) / native.h))), h: r.h };
    return { w: r.w, h: r.h };
  }
  return { w: A4.w, h: A4.h };
}

/** כלל הדף להדפסה: גליל = דף בגודל התווית, השאר A4. תמיד בלי שולי הדפדפן */
export function pageCss(kind: PrintKindId, layout: PrintLayout, native?: { w: number; h: number }): string {
  if (kind === "browser-roll") {
    // התבנית עוברת שוב דרך readRoll: תבנית חלקית ("100x70" בלי מידות) לא מפילה את גודל הדף
    const r = labelSize(kind, layout, native);
    return `@page { size: ${r.w}mm ${r.h}mm; margin: 0; }`;
  }
  return "@page { size: A4; margin: 0; }";
}

/** איזה נייר: A4 רגיל = שלטים ומסמכים; גיליון מדבקות וגליל = מדבקות (גם שלט 62 מ״מ מוקטן לתא) */
export function paperOfKind(kind: PrintKindId): "a4" | "label" | null {
  if (kind === "browser-a4") return "a4";
  if (kind === "a4-label-sheet" || kind === "browser-roll") return "label";
  return null;
}

/** שם התור לסוג דפדפן: אין תור, אין סוכן */
export const BROWSER_QUEUE = "browser";
