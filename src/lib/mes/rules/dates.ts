/**
 * תאריכים ושעות — מקור אחד לכל המערכת, בדפדפן ובשרת.
 *
 * אחריות:
 * • "היום" לפי שעון ישראל (israelYmd), גם כשהשרת רץ ב־UTC.
 * • תצוגה בפורמט אחד: 04/10/2026, ועם שעה 04/10/2026 10:05 — תעודות, פקעות, התראות, תוויות ו־CSV. שעה תמיד 24 שעות.
 *   פורמט התאריך הוא הגדרה של המפעל (plants.date_format, מיגרציה 0378; rules/plant-locale.ts dateFormatOf): ריק = לפי המדינה,
 *   ישראל = DD/MM/YYYY (הבעלים 16.12: "בישראל קוראים תאריך יום/חודש/שנה"). בדפדפן המסך קובע אותו פעם אחת כשהמשתמש נטען
 *   (setDateFormat); בשרת — ברירת המחדל. לעולם לא לפי השפה או האזור של הדפדפן: Chrome באנגלית הציג MM/DD.
 * • קלט של אדם (parseShownDate / parseTime24): יום/חודש/שנה לפי הפורמט, וגם YYYY-MM-DD.
 * • קריאת מחרוזת זמן מהמסד בלי לסמוך על הדפדפן (toInstant).
 *
 * לא עושה: לא מחשב ימי עבודה (business-days.ts), ולא כותב את פורמט התאריך של קובץ חשבשבת (hashavshevet.ts).
 */

const TZ = "Asia/Jerusalem";

/** פורמטי התאריך שמפעל יכול לבחור (אשף /start). הראשון — ברירת המחדל */
export const DATE_FORMATS = ["dd/mm/yyyy", "dd.mm.yyyy", "mm/dd/yyyy", "yyyy-mm-dd"] as const;
export type DateFormat = (typeof DATE_FORMATS)[number];
export const DEFAULT_DATE_FORMAT: DateFormat = "dd/mm/yyyy";
export const isDateFormat = (v: unknown): v is DateFormat => (DATE_FORMATS as readonly unknown[]).includes(v);

let shownFormat: DateFormat = DEFAULT_DATE_FORMAT;
/** המסך קובע את פורמט המפעל (פעם אחת, כשהמשתמש נטען). ערך לא מוכר — ברירת המחדל */
export function setDateFormat(format: unknown): void {
  shownFormat = isDateFormat(format) ? format : DEFAULT_DATE_FORMAT;
}
export const getDateFormat = (): DateFormat => shownFormat;

/** יום, חודש ושנה כטקסט → התאריך בפורמט (16/12/2026). year "" = בלי שנה (16/12) */
export function joinDate(day: string, month: string, year: string, format: DateFormat = shownFormat): string {
  const sep = format === "dd.mm.yyyy" ? "." : format === "yyyy-mm-dd" ? "-" : "/";
  if (format === "yyyy-mm-dd") return year ? `${year}-${month}-${day}` : `${month}-${day}`;
  const dm = format === "mm/dd/yyyy" ? `${month}${sep}${day}` : `${day}${sep}${month}`;
  return year ? `${dm}${sep}${year}` : dm;
}

/** YYYY-MM-DD → התאריך בפורמט, בלי אזור זמן. לא תאריך — ריק */
export function ymdShown(ymd: string | null | undefined, format: DateFormat = shownFormat): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd ?? "").trim());
  return m ? joinDate(m[3]!, m[2]!, m[1]!, format) : "";
}

/** יום וחודש בלבד (16/12), לטבלאות צפופות */
export function ymdShort(ymd: string | null | undefined, format: DateFormat = shownFormat): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(ymd ?? "").trim());
  return m ? joinDate(m[3]!, m[2]!, "", format) : "";
}

/** מה שהמשתמש מקליד בדיוק כמו התבנית — DD/MM/YYYY וכו׳ — לרמז בשדה */
export const datePattern = (format: DateFormat = shownFormat): string => format.toUpperCase();

/**
 * מה שאדם הקליד → YYYY-MM-DD, או "" כשזה לא תאריך אמיתי.
 * מקבל YYYY-MM-DD תמיד, ואחרת לפי סדר הפורמט: 16/12/2026, 16.12.2026, 16-12-26, 16122026. שנה בשתי ספרות = 20YY.
 */
export function parseShownDate(text: string | null | undefined, format: DateFormat = shownFormat): string {
  const t = String(text ?? "").trim();
  if (!t) return "";
  let y = "", mo = "", d = "";
  const iso = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(t);
  const parts = /^(\d{1,2})[-/. ](\d{1,2})[-/. ](\d{2}|\d{4})$/.exec(t);
  const packed = /^(\d{2})(\d{2})(\d{4}|\d{2})$/.exec(t);
  if (iso) [y, mo, d] = [iso[1]!, iso[2]!, iso[3]!];
  else if (parts || packed) {
    const [, a, b, c] = (parts ?? packed)!;
    [d, mo] = format === "mm/dd/yyyy" ? [b!, a!] : [a!, b!];
    y = c!.length === 2 ? `20${c}` : c!;
  } else return "";
  const ymd = `${y}-${mo.padStart(2, "0")}-${d.padStart(2, "0")}`;
  return isValidYmd(ymd) ? ymd : "";
}

/** שעה שאדם הקליד → HH:MM (24 שעות), או "" כשזו לא שעה. 8:5 / 0805 / 08.05 / 8 */
export function parseTime24(text: string | null | undefined): string {
  const t = String(text ?? "").trim();
  if (!t) return "";
  const m = /^(\d{1,2})(?:[:.]?(\d{2}))?$/.exec(t) ?? /^(\d{1,2})[:.](\d{1})$/.exec(t);
  if (!m) return "";
  const h = Number(m[1]), min = Number(m[2] ?? 0);
  if (h > 23 || min > 59) return "";
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/** התאריך בישראל (YYYY-MM-DD) של רגע נתון. בין חצות לשלוש לפנות בוקר זה יום אחד אחרי UTC. */
export function israelYmd(at: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
}

/** רגע אמיתי של שעה בישראל (דקות מתחילת היום), גם בשעון קיץ */
export function israelInstant(ymd: string, minute: number): Date {
  const naive = Date.parse(`${ymd}T00:00:00Z`) + minute * 60_000;
  const local = (at: number) => {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" }).formatToParts(new Date(at)).map((x) => [x.type, Number(x.value)]));
    return Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!);
  };
  // פעמיים, כי ההיסט שמחושב ליד מעבר לשעון קיץ יכול להשתנות
  const first = naive - (local(naive) - naive);
  return new Date(naive - (local(first) - first));
}

/** השעה בישראל, בדקות מתחילת היום */
export function minuteInIsrael(at: Date = new Date()): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: TZ, hourCycle: "h23", hour: "numeric", minute: "numeric" }).formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return p.hour! * 60 + p.minute!;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** כמה ימים בלוח מ־a עד b (שניהם YYYY-MM-DD). שלילי כש־b לפני a */
export function daysBetweenYmd(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

/**
 * מחרוזת זמן → רגע בזמן.
 * Postgres מחזיר "2026-10-04 07:05:00.123456+00": רווח במקום T, אזור זמן בלי דקות ומיקרו־שניות.
 * Safari לא קורא את זה. לכן קודם מביאים לפורמט התקני (2026-10-04T07:05:00.123+00:00), שכל דפדפן חייב לקרוא.
 * תאריך בלבד (YYYY-MM-DD) הוא יום בלוח, בלי אזור זמן.
 */
export function toInstant(value: Date | string | null | undefined): Date | null {
  if (value == null || value === "") return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;
  const text = value.trim();
  if (DATE_ONLY.test(text)) return new Date(`${text}T00:00:00Z`);
  const iso = text
    .replace(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2})?)/, "$1T$2")
    .replace(/(\.\d{3})\d+/, "$1")
    .replace(/([+-]\d{2})(\d{2})$/, "$1:$2")
    .replace(/([+-]\d{2})$/, "$1:00");
  const at = new Date(/(Z|[+-]\d{2}:\d{2})$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(at.getTime()) ? null : at;
}

function parts(at: Date, timeZone: string, withTime: boolean): Record<string, string> {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    ...(withTime ? { hour: "2-digit", minute: "2-digit", hourCycle: "h23" as const } : {}),
  });
  return Object.fromEntries(fmt.formatToParts(at).map((p) => [p.type, p.value]));
}

/** 04/10/2026 (פורמט המפעל). תאריך בלבד מוצג כמו שהוא; חותמת זמן — לפי היום בישראל */
export function fmtDate(value: Date | string | null | undefined): string {
  const at = toInstant(value);
  if (!at) return typeof value === "string" ? value : "";
  const p = parts(at, typeof value === "string" && DATE_ONLY.test(value.trim()) ? "UTC" : TZ, false);
  return joinDate(p.day!, p.month!, p.year!);
}

/** תאריך לשם קובץ: כמו fmtDate, אבל בלי "/" (שאסור בשם קובץ) — 04.10.2026 */
export function fileDate(value: Date | string | null | undefined): string {
  return fmtDate(value).replace(/\//g, ".");
}

/** 04/10/2026 10:05 לפי שעון ישראל (פורמט המפעל, 24 שעות) */
export function fmtDateTime(value: Date | string | null | undefined): string {
  const at = toInstant(value);
  if (!at) return typeof value === "string" ? value : "";
  if (typeof value === "string" && DATE_ONLY.test(value.trim())) return fmtDate(value);
  const p = parts(at, TZ, true);
  return `${joinDate(p.day!, p.month!, p.year!)} ${p.hour}:${p.minute}`;
}

/** 10:05 לפי שעון ישראל */
export function fmtTime(value: Date | string | null | undefined): string {
  const at = toInstant(value);
  if (!at) return "";
  const p = parts(at, TZ, true);
  return `${p.hour}:${p.minute}`;
}

/** תאריך מקובץ הזמנה של ה־ERP: יום/חודש/שנה (23/11/2023) או ISO. לא תקין — ריק */
export const fileDay = (raw: string | null | undefined): string => {
  const t = String(raw ?? "").trim();
  const dmy = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})/.exec(t);
  const iso = dmy ? `${dmy[3]}-${dmy[2]!.padStart(2, "0")}-${dmy[1]!.padStart(2, "0")}` : /^\d{4}-\d{2}-\d{2}/.test(t) ? t.slice(0, 10) : "";
  if (!iso) return "";
  const d = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso ? "" : iso;
};

/** יום קלנדרי ועוד n ימים: YYYY-MM-DD, בלי שעון ובלי אזור זמן */
export function addDaysYmd(day: string, n: number): string {
  const [y, m, d2] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d2 + n)).toISOString().slice(0, 10);
}

/**
 * יום קלנדרי אמיתי בפורמט YYYY-MM-DD. ביטוי רגולרי לא מספיק: 2026-02-30 ו־2026-13-45 עוברים אותו, ו־Postgres זורק עליהם
 * "date/time field value out of range" (Sentry 6) — כשל 500 שמגיע ל־Sentry, במקום 400 עם הסבר. בלי שעון ובלי אזור זמן.
 */
export function isValidYmd(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  if (y < 1900 || y > 2200) return false;
  const at = new Date(Date.UTC(y, m - 1, d));
  return at.getUTCFullYear() === y && at.getUTCMonth() === m - 1 && at.getUTCDate() === d;
}

/** Postgres סירב לתאריך / שעה (22007 פורמט, 22008 מחוץ לטווח, 22P02 קלט לא תקין בטקסט שנראה כתאריך): קלט של אדם, לא תקלה */
export function isBadDateError(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown } | null;
  const code = typeof e?.code === "string" ? e.code : "";
  if (code === "22007" || code === "22008") return true;
  return /invalid input syntax for type (?:date|timestamp)|date\/time field value out of range/i.test(typeof e?.message === "string" ? e.message : "");
}
