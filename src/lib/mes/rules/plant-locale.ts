/**
 * מדינה, מע״מ, מטבע ואזור זמן של מפעל (CTO 9.12, "country settings": מפעל חדש לא יורש את ההתנהגות הקבועה של אות הזהב).
 * plants.vat_rate / currency / time_zone / country (מיגרציות 0343 ו־0354). אות הזהב ומפעלי הניסיון: 0.18 / ILS / Asia/Jerusalem — בדיוק כמו קודם.
 *
 * • localeOf: שורת מפעל (או חלקה, לפני שהמיגרציה רצה) → PlantLocale. ערך חסר, ריק או לא תקין = ברירת המחדל של אות הזהב, אף פעם לא מפעל "בלי מע״מ".
 * • vatRateFor: לקוח חו״ל — 0 (כמו היום); אחרת שיעור המע״מ של המפעל.
 * • SELECTABLE_COUNTRIES: המדינות שאפשר לבחור באשף /start כרגע. רק ישראל: אזור הזמן נשמר ל"בהמשך", ו־~45 קבצים עדיין
 *   קוראים Asia/Jerusalem ישירות (ראו דוח ה־PR). כל מדינה אחרת — "בקרוב".
 * • currencyLabel / currencyCodeOf: המטבע של המפעל (קוד ISO) ↔ שם המטבע בהזמנות רכש (rules של הרכש: 'ש"ח', "דולר", "אירו", "ליש").
 *
 * • dateFormat: פורמט התאריך של המפעל (plants.date_format, מיגרציה 0378; הבעלים 16.12). ריק = לפי המדינה (ישראל DD/MM/YYYY, ארה״ב MM/DD/YYYY).
 *
 * לא עושה: לא קורא מהמסד (plant-locale.server.ts).
 */
import { DEFAULT_DATE_FORMAT, isDateFormat, type DateFormat } from "./dates.ts";

export const REFERENCE_VAT_RATE = 0.18;
export const REFERENCE_CURRENCY = "ILS";
export const REFERENCE_TIME_ZONE = "Asia/Jerusalem";
export const REFERENCE_COUNTRY = "IL";

export type PlantLocale = { country: string; vatRate: number; currency: string; timeZone: string; dateFormat: DateFormat };

export const REFERENCE_LOCALE: PlantLocale = { country: REFERENCE_COUNTRY, vatRate: REFERENCE_VAT_RATE, currency: REFERENCE_CURRENCY, timeZone: REFERENCE_TIME_ZONE, dateFormat: DEFAULT_DATE_FORMAT };

/** פורמט התאריך שנהוג במדינה — מה שמפעל מקבל כשלא בחר (ולא לפי הדפדפן: Chrome באנגלית מציג MM/DD גם בישראל) */
const COUNTRY_DATE_FORMAT: Record<string, DateFormat> = { US: "mm/dd/yyyy" };
export const dateFormatOfCountry = (country: string): DateFormat => COUNTRY_DATE_FORMAT[country] ?? DEFAULT_DATE_FORMAT;

/** הערך שנשמר במפעל → הפורמט. ריק / לא מוכר — לפי המדינה */
export const dateFormatOf = (saved: unknown, country: string): DateFormat => (isDateFormat(saved) ? saved : dateFormatOfCountry(country));

/** מע״מ סביר: 0 עד 50%. "0.1800" ממסד (numeric) מגיע כמחרוזת */
export function vatRateOf(v: unknown, fallback = REFERENCE_VAT_RATE): number {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return Number.isFinite(n) && n >= 0 && n <= 0.5 ? Math.round(n * 10_000) / 10_000 : fallback;
}

export type LocaleRow = { country?: unknown; vat_rate?: unknown; currency?: unknown; time_zone?: unknown; date_format?: unknown };

/** שורת plants → הגדרות. ריק / חסר → אות הזהב (מפעלים שנוצרו לפני 0354 ובדיקות) */
export function localeOf(row: LocaleRow | null | undefined): PlantLocale {
  const text = (v: unknown, fallback: string) => (typeof v === "string" && v.trim() ? v.trim() : fallback);
  const country = text(row?.country, REFERENCE_COUNTRY);
  return {
    country,
    vatRate: vatRateOf(row?.vat_rate),
    currency: text(row?.currency, REFERENCE_CURRENCY),
    timeZone: text(row?.time_zone, REFERENCE_TIME_ZONE),
    dateFormat: dateFormatOf(row?.date_format, country),
  };
}

/** לקוח חו״ל (חשבונית בלי מע״מ) — 0; אחרת מע״מ המפעל */
export const vatRateFor = (locale: Pick<PlantLocale, "vatRate">, foreign: boolean): number => (foreign ? 0 : locale.vatRate);

/** המדינות שאפשר לבחור באשף כרגע (ראו למעלה). כל מדינה ב־START_COUNTRIES שאינה כאן — מוצגת "בקרוב" ונדחית בשרת */
export const SELECTABLE_COUNTRIES: readonly string[] = ["IL"];
export const countrySelectable = (id: string): boolean => SELECTABLE_COUNTRIES.includes(id);

/** מע״מ מקובל לפי מדינה — מה שנשמר כשהמדינה נפתחת לבחירה (היום רק IL נבחרת) */
export const COUNTRY_VAT: Record<string, number> = { IL: 0.18, US: 0, GB: 0.2, DE: 0.19, CY: 0.19, GR: 0.24, TH: 0.07, IN: 0.18 };
export const vatOfCountry = (id: string): number => COUNTRY_VAT[id] ?? REFERENCE_VAT_RATE;

/** קוד מטבע של המפעל → השם בהזמנות רכש ובמסמכים (CURRENCIES ב־purchasing/rules/order.ts). מטבע בלי שם כזה — הקוד עצמו */
const LABEL: Record<string, string> = { ILS: 'ש"ח', USD: "דולר", EUR: "אירו", GBP: "ליש" };
export const currencyLabel = (code: string): string => LABEL[code] ?? code;

/** הסימן ליד הסכום במסמכים (₪ / $ / € / £; מטבע אחר — הקוד עצמו). חסר — ₪, כמו אות הזהב */
const SYMBOL: Record<string, string> = { ILS: "₪", USD: "$", EUR: "€", GBP: "£" };
export const currencySymbolOf = (code: string | undefined): string => (code ? (SYMBOL[code] ?? `${code} `) : "₪");

/** "המחירים בשקלים" במכתב ההצעה: מילת המטבע בעברית. מטבע לא מוכר — הקוד עצמו */
const WORD_HE: Record<string, string> = { ILS: "בשקלים", USD: "בדולרים", EUR: "באירו", GBP: "בלירות שטרלינג" };
export const currencyWordHe = (code: string): string => WORD_HE[code] ?? `ב־${code}`;
