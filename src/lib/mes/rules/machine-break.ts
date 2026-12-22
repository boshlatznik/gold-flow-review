/**
 * שחרור מכונה בהפסקת צהריים ובסוף יום (בעלים 17.11: "לאחר שעה 5 תקפיץ הודעה לעובד האם לשחרר מכונה. אם לא עונה תוך זמן סביר תשחרר מכונה",
 * "בזמן ארוחת הצהריים (איזור שעה 13:00) העובדים יוצאים להפסקה של 40 דק, בזמן זה שחרר מכונה - ותציג שאלה האם להמשיך (או מתי ארוחת צהריים)
 * אני רוצה לדייק את הזמנים - חשוב לבצע בצורה חכמה").
 *
 * • ריצה פתוחה (SETUP / ייצור) מקבלת שאלה בשעת ההפסקה ובסוף היום. "כן" — המכונה משתחררת עכשיו. "ממשיכים" — בהפסקה: לא שואלים שוב היום;
 *   בסוף יום: שואלים שוב אחרי שעה.
 * • אין תשובה תוך ANSWER_WAIT דקות: המכונה משתחררת לבד, והזמן נרשם עד רגע השאלה (אז העובד כבר לא היה שם) — לא עד רגע השחרור.
 * • שעת ההפסקה נלמדת: חציון של מה שהעובדים ענו ב־14 הימים האחרונים (יציאה להפסקה = רגע התשובה; "ממשיכים" + "ההפסקה שלי ב־" = השעה שכתבו).
 *   פחות מ־3 תשובות — 13:00.
 * • שחרור הוא סטטוס מכונה: לא מתבטל (rules/undo.ts, בעלים 5.11). חוזרים לעבודה ב־SETUP / התחל ייצור.
 * • הפסקה רק בימי עבודה. סוף יום — כל יום (מי שעבד בשישי גם משחרר), וריצה שנפתחה ביום קודם משתחררת בסוף אותו יום.
 *
 * בלי שעון בשרת (Vercel Hobby: משימה אחת ביום): מסך התחנה מחשב את השאלה מהשעון שלו, והשרת משחרר את מה שעבר זמנו כשמסך תחנה או תור נפתח.
 */
import { israelInstant, israelYmd, minuteInIsrael } from "./dates";
import { isHoliday } from "./business-days";

export const EOD_MINUTE = 17 * 60;
export const LUNCH_DEFAULT = 13 * 60;

/**
 * שעות העבודה של המפעל (migration 0353, plant_work_hours). בלי שורה — ברירת המחדל: המפעל המקורי (ראשון–חמישי, הפסקה 13:00, סוף יום 17:00).
 * autoRelease כבוי (מפעל עם משמרת לילה): אין שאלה ואין שחרור אוטומטי בכלל. lunchOn כבוי: רק סוף יום.
 * days: ימי עבודה (0 = ראשון … 6 = שבת). הפסקת צהריים רק בהם, ובלי חגים. סוף יום — כל יום, כמו תמיד.
 */
export type WorkHours = { days: number[]; lunchOn: boolean; lunchMinute: number; eodMinute: number; autoRelease: boolean };
export const DEFAULT_HOURS: WorkHours = { days: [0, 1, 2, 3, 4], lunchOn: true, lunchMinute: LUNCH_DEFAULT, eodMinute: EOD_MINUTE, autoRelease: true };

/** קלט לא מהימן → שעות תקינות (ימים 0–6 בלי כפילות, דקות 0–1439) */
export function cleanHours(raw: Partial<Record<keyof WorkHours, unknown>>): WorkHours {
  const minute = (v: unknown, fallback: number) => (Number.isInteger(Number(v)) && Number(v) >= 0 && Number(v) < 1440 && v !== "" && v !== null ? Number(v) : fallback);
  const days = Array.isArray(raw.days) ? [...new Set(raw.days.map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))].sort() : DEFAULT_HOURS.days;
  return {
    days,
    lunchOn: raw.lunchOn === undefined ? true : Boolean(raw.lunchOn),
    lunchMinute: minute(raw.lunchMinute, DEFAULT_HOURS.lunchMinute),
    eodMinute: minute(raw.eodMinute, DEFAULT_HOURS.eodMinute),
    autoRelease: raw.autoRelease === undefined ? true : Boolean(raw.autoRelease),
  };
}

export const LUNCH_LENGTH = 40;
export const ANSWER_WAIT = 15;
export const EOD_SNOOZE = 60;
/** שעת הפסקה שנלמדת לא יוצאת מהטווח הזה (תשובה מוזרה לא מזיזה את השאלה ל־9 בבוקר) */
const LUNCH_SPAN = 90;
const LEARN_MIN_ANSWERS = 3;

const MIN = 60_000;

export type BreakKind = "lunch" | "eod";
export type BreakAnswer = { kind: BreakKind; answer: "release" | "continue" | "auto"; at: string };
export type BreakAsk = { kind: BreakKind; askAt: number; deadline: number };

/** שעת ההפסקה מהתשובות (דקות מתחילת היום): חציון, מעוגל ל־5 דקות, בתוך 11:30–14:30. מעט מדי תשובות — 13:00 */
export function learnedLunch(minutes: number[], base = LUNCH_DEFAULT): number {
  const ok = minutes.filter((m) => Number.isFinite(m) && m >= base - LUNCH_SPAN && m <= base + LUNCH_SPAN).sort((a, b) => a - b);
  if (ok.length < LEARN_MIN_ANSWERS) return base;
  const mid = Math.floor(ok.length / 2);
  const median = ok.length % 2 ? ok[mid]! : (ok[mid - 1]! + ok[mid]!) / 2;
  return Math.round(median / 5) * 5;
}

/** יום עבודה של המפעל: היום בשבוע ברשימה, ולא חג / חול המועד (בברירת המחדל זה בדיוק isBusinessDay) */
function workYmd(ymd: string, days: number[]): boolean {
  const [y, m, d] = ymd.split("-").map(Number);
  const date = new Date(y ?? 2026, (m ?? 1) - 1, d ?? 1);
  return days.includes(date.getDay()) && !isHoliday(date);
}

/**
 * השאלה שמחכה לריצה הזו עכשיו, או null. askAt: מתי נשאלה (וזה גם רגע הסיום שנרשם אם אין תשובה); deadline: עד מתי מחכים.
 * answers: התשובות שכבר ניתנו לריצה הזו.
 */
export function dueBreak(input: { now: number; startedAt: string; lunchMinute: number; answers: BreakAnswer[]; hours?: WorkHours }): BreakAsk | null {
  const hours = input.hours ?? DEFAULT_HOURS;
  if (!hours.autoRelease) return null;
  const started = Date.parse(input.startedAt);
  if (!Number.isFinite(started)) return null;
  const today = israelYmd(new Date(input.now));
  const startDay = israelYmd(new Date(started));
  const at = (ask: number): BreakAsk => ({ kind: "eod", askAt: ask, deadline: ask + ANSWER_WAIT * MIN });
  const lastEodContinue = input.answers.filter((a) => a.kind === "eod" && a.answer === "continue").map((a) => Date.parse(a.at)).filter(Number.isFinite).sort((a, b) => b - a)[0];

  // סוף היום של יום הפתיחה: ריצה שנפתחה ב־17:30 (שעות נוספות) נשאלת שעה אחרי שנפתחה; "ממשיכים" דוחה בשעה
  const dayEnd = israelInstant(startDay, hours.eodMinute).getTime();
  let eodAsk = Math.max(dayEnd, started >= dayEnd ? started + EOD_SNOOZE * MIN : dayEnd);
  if (lastEodContinue !== undefined) eodAsk = Math.max(eodAsk, lastEodContinue + EOD_SNOOZE * MIN);
  if (input.now >= eodAsk) return at(eodAsk);

  // הפסקה: רק ביום הפתיחה, ביום עבודה, לריצה שהתחילה לפני ההפסקה, ופעם אחת. אחרי 17:00 (שעות נוספות) כבר לא
  if (!hours.lunchOn || startDay !== today || !workYmd(today, hours.days) || input.now >= dayEnd) return null;
  if (input.answers.some((a) => a.kind === "lunch")) return null;
  const lunchAt = israelInstant(today, input.lunchMinute).getTime();
  if (started >= lunchAt || input.now < lunchAt) return null;
  return { kind: "lunch", askAt: lunchAt, deadline: lunchAt + ANSWER_WAIT * MIN };
}

/** "ההפסקה שלי ב־13:20" → דקות מתחילת היום; לא תקין — null */
export function lunchFromText(text: string, base = LUNCH_DEFAULT): number | null {
  const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(text);
  if (!m) return null;
  const minute = Number(m[1]) * 60 + Number(m[2]);
  return minute >= base - LUNCH_SPAN && minute <= base + LUNCH_SPAN ? minute : null;
}

/** הדקה בישראל של רגע תשובה — כך נלמדת שעת ההפסקה */
export function minuteOf(at: number): number {
  return minuteInIsrael(new Date(at));
}

/** אחרי שחרור בהפסקה: מתי העובד חוזר (ברירת המחדל של "ממתי בעבודה") */
export function backFromLunch(releasedAt: number): number {
  return releasedAt + LUNCH_LENGTH * MIN;
}
