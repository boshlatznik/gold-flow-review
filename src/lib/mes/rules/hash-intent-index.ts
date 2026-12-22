/**
 * אינדקס הדוחות המוכרים (בעלים 1.11.2026: "תבנה אינדקס של דוחות מוכרים בכדי לקצר בעתיד את הבקשות החופשיות ... הדוחות יהיו
 * מודולריים כמובן לא ספציפיים לתאריך או לקוח או פריט - המטרה ליעל תהליך - למקסם את מהירות הצגת הדוח - להשתמש בכמה שפחות
 * כח מחשוב וקרדיט AI"; "מערכת כללים שתיהיה עם גישה מהירה ביותר ותשלוף ברגע את הכלל הנכון - אולי למיין לקטגוריות").
 *
 * מנתח קשוח לפני AI (כמו Snips: קודם כללים מדויקים, ורק כשהם לא מוצאים כלום — המודל):
 * 1. לקוח מהרשימה (buildGazetteer): הקטע הארוך ביותר. לפני הכל, כי "טעם החודש" ו"נוגה מוצרים" הם שמות.
 * 2. תאריך, קוד, מספר (scanRequest).
 * 3. כל מילה אחרת → קטגוריה (hash-intent-lexicon.ts), שליפה ב־Map.
 * 4. טבלת החלטה: קטגוריה + לקוח + תקופה + מספר → דוח (parseRequest).
 * עולם סגור: מילה בלי הסבר שלא נראית כשם — לא מנחשים, וה־AI (ai/hash-intent.server.ts) מחליט. תשובתו נשמרת כתבנית (hash_intent_index),
 * כשהתאריך, הלקוח והפריט בה משתנים, כך שכל צורה חדשה עולה קרדיט פעם אחת.
 *
 * הבדיקות: 20 מטרות של סוכן שטח בכמה סגנונות דיבור (_test/db/hash-intent-index.test.ts). כאן: כללים טהורים, בלי מסד ובלי רשת.
 */
import { addDaysYmd, israelYmd } from "./dates";
import { cleanIntent, intentTarget, looksLikeAccountKey, monthStart, wantsCustomer, type HashIntent, type IntentReport, type IntentTab, type IntentTarget } from "./hash-intent";
import { classify, isExactWord, isFiller, isQuestion, oneEdit, phraseAt, stems, type WordClass } from "./hash-intent-lexicon";
import { joinSplitWords, MONTHS, spokenCodes, spokenNumbers } from "./hash-intent-speech";
import { DOC_GROUP_IDS, DOC_GROUPS, type DocGroup } from "./hash-query";

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const lastDay = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
const addDays = addDaysYmd;
function addMonths(y: number, m: number, n: number): [number, number] {
  const at = new Date(Date.UTC(y, m - 1 + n, 1));
  return [at.getUTCFullYear(), at.getUTCMonth() + 1];
}
const fullYear = (y: string) => (y.length === 2 ? 2000 + Number(y) : Number(y));

const MONTH_NAMES = Object.keys(MONTHS).join("|");

export type Period = { from: string; to: string };
type PeriodRule = {
  re: RegExp;
  at: (m: RegExpExecArray, today: string) => Period;
  /** שם חודש בלי ב/ל/מ, בלי שנה ובלי המילה חודש */
  bare?: (m: RegExpExecArray) => boolean;
};

/** מילה שלמה, אפשר עם אות יחס לפניה (בחודש, מהחודש) */
const whole = (words: string) => new RegExp(`(^|\\s)[במל]?(?:${words})(?=\\s|$)`);

function lastMonths(today: string, n: number): Period {
  const [y, m] = today.split("-").map(Number) as [number, number];
  const [fy, fm] = addMonths(y, m, -n);
  const [ty, tm] = addMonths(y, m, -1);
  return { from: ymd(fy, fm, 1), to: ymd(ty, tm, lastDay(ty, tm)) };
}
function weekStart(today: string): string {
  const [y, m, d] = today.split("-").map(Number) as [number, number, number];
  return addDays(today, -new Date(Date.UTC(y, m - 1, d)).getUTCDay());
}
function realDate(day: string): boolean {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  const at = new Date(Date.UTC(y, m - 1, d));
  return at.getUTCMonth() === m - 1 && at.getUTCDate() === d;
}
/** חודש בלי שנה: הפעם האחרונה עד היום */
function monthYear(month: number, year: string | undefined, today: string): number {
  if (year) return fullYear(year);
  const nowY = Number(today.slice(0, 4));
  return month > Number(today.slice(5, 7)) ? nowY - 1 : nowY;
}

/** "בחודש שעבר", "לחודש", "בחודש הזה", אחרי יום בחודש */
const REL_MONTH = "[בל]?(?:ה)?חודש(?:\\s+(הזה|הנוכחי|שעבר|קודם|הקודם))?";
function relMonth(word: string | undefined, today: string): [number, number] {
  const [y, m] = today.split("-").map(Number) as [number, number];
  return word && word !== "הזה" && word !== "הנוכחי" ? addMonths(y, m, -1) : [y, m];
}

const PERIODS: PeriodRule[] = [
  // טווח תאריכים: מ 1.10.26 עד 15.10.26 · בין 1.10 ל 15.10
  {
    re: /(^|\s)(?:מתאריך\s+|מ\s*|בין\s+)?(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?\s*(?:עד|ועד|ל|-|–)\s*(\d{1,2})[./](\d{1,2})(?:[./](\d{2,4}))?(?=\s|$)/,
    at: (m, today) => {
      const year = Number(today.slice(0, 4));
      return { from: ymd(m[4] ? fullYear(m[4]) : year, Number(m[3]), Number(m[2])), to: ymd(m[7] ? fullYear(m[7]) : year, Number(m[6]), Number(m[5])) };
    },
  },
  // ימים בחודש: בין 3 ל-10 בנובמבר · מ 1 באוקטובר עד 15 באוקטובר
  {
    re: new RegExp(`(^|\\s)(?:בין\\s+|מ\\s*)?(\\d{1,2})(?:\\s+ב(${MONTH_NAMES}))?\\s+(?:עד\\s+|ועד\\s+|ל\\s*|ו)?(\\d{1,2})\\s+ב(${MONTH_NAMES})(?:\\s+(20\\d\\d))?(?=\\s|$)`),
    at: (m, today) => {
      const b = MONTHS[m[5]!]!;
      const a = m[3] ? MONTHS[m[3]]! : b;
      const toYear = monthYear(b, m[6], today);
      return { from: ymd(a > b ? toYear - 1 : toYear, a, Number(m[2])), to: ymd(toYear, b, Number(m[4])) };
    },
  },
  // החודש רק אחרי היום הראשון: מ 1 באוקטובר ועד 20
  {
    re: new RegExp(`(^|\\s)(?:בין\\s+|מ\\s*)?(\\d{1,2})\\s+ב(${MONTH_NAMES})\\s+(?:עד|ועד|ל)\\s*(\\d{1,2})(?=\\s|$)`),
    at: (m, today) => {
      const month = MONTHS[m[3]!]!;
      const year = monthYear(month, undefined, today);
      return { from: ymd(year, month, Number(m[2])), to: ymd(year, month, Number(m[4])) };
    },
  },
  // ברבעון הראשון, הרבעון השלישי 2025: רבעון של השנה. רבעון שעוד לא התחיל השנה — של השנה שעברה
  {
    re: /(^|\s)[במל]?(?:ה)?רבעון\s+(?:ה)?(ראשון|שני|שלישי|רביעי)(?:\s+(20\d\d))?(?=\s|$)/,
    at: (m, t) => {
      const q = ["ראשון", "שני", "שלישי", "רביעי"].indexOf(m[2]!);
      const start = q * 3 + 1;
      const y = m[3] ? Number(m[3]) : start > Number(t.slice(5, 7)) ? Number(t.slice(0, 4)) - 1 : Number(t.slice(0, 4));
      return { from: ymd(y, start, 1), to: ymd(y, start + 2, lastDay(y, start + 2)) };
    },
  },
  // מתחילת השנה עד היום, מתחילת החודש: מאז, עד היום. בלי הכלל "עד היום" נשאר, ונחשב למילה שמשנה את התקופה
  {
    re: /(^|\s)מתחילת\s+ה(שנה|חודש|שבוע)(?!\s+(?:שעבר|שעברה|קודם|קודמת|הקודם|הקודמת|הבא|הבאה))(?:\s+(?:הזאת|הזה|הנוכחי|הנוכחית))?(?:\s+ו?עד\s+ל?היום)?(?=\s|$)/,
    at: (m, t) => ({ from: m[2] === "שנה" ? `${t.slice(0, 4)}-01-01` : m[2] === "חודש" ? monthStart(t) : weekStart(t), to: t }),
  },
  // מ 1 לינואר עד היום · מ-1 בינואר ועד היום · מ 5 למרץ 2025: מאז, עד היום. בלי הכלל "היום" לבד תפס את התקופה
  {
    re: new RegExp(`(^|\\s)מ\\s*(\\d{1,2})\\s+[בל](${MONTH_NAMES})(?:\\s+(20\\d\\d))?(?:\\s+ו?עד\\s+ל?היום)?(?=\\s|$)`),
    at: (m, today) => {
      const month = MONTHS[m[3]!]!;
      return { from: ymd(monthYear(month, m[4], today), month, Number(m[2])), to: today };
    },
  },
  // החודש הבא, ינואר הבא: עוד לא התחיל. בלי הכלל "הבא" היה נופל כמילת פתיחה, ונפתח החודש הזה
  {
    re: /(^|\s)[במל]?(?:ה)?(?:(חודש|שבוע)\s+הבא|שנה\s+הבאה)(?=\s|$)/,
    at: (m, t) => {
      if (m[2] === "שבוע") return { from: addDays(weekStart(t), 7), to: addDays(weekStart(t), 13) };
      const [y, mo] = t.split("-").map(Number) as [number, number];
      if (!m[2]) return { from: `${y + 1}-01-01`, to: `${y + 1}-12-31` };
      const [ny, nm] = addMonths(y, mo, 1);
      return { from: ymd(ny, nm, 1), to: ymd(ny, nm, lastDay(ny, nm)) };
    },
  },
  {
    re: new RegExp(`(^|\\s)(?:של\\s+|[במל])?(${MONTH_NAMES})\\s+הבא(?=\\s|$)`),
    at: (m, t) => {
      const month = MONTHS[m[2]!]!;
      const y = Number(t.slice(0, 4));
      const year = month > Number(t.slice(5, 7)) ? y : y + 1;
      return { from: ymd(year, month, 1), to: ymd(year, month, lastDay(year, month)) };
    },
  },
  // שנה אחורה, 3 חודשים אחורה, 30 יום אחורה
  {
    re: /(^|\s)[במל]?(?:(\d{1,3})\s+)?(יום|ימים|שבוע|שבועות|שבועיים|חודש|חודשים|חודשיים|שנה|שנים|שנתיים)\s+אחורה(?=\s|$)/,
    at: (m, t) => {
      const unit: Record<string, number> = { יום: 1, ימים: 1, שבוע: 7, שבועות: 7, שבועיים: 14, חודש: 30, חודשים: 30, חודשיים: 60, שנה: 365, שנים: 365, שנתיים: 730 };
      return { from: addDays(t, -(Number(m[2] ?? 1) * unit[m[3]!]!)), to: t };
    },
  },
  // ספטמבר ואוקטובר · בין ספטמבר לאוקטובר · מספטמבר לאוקטובר
  {
    re: new RegExp(`(^|\\s)(?:בין\\s+|מ|ב|של\\s+)?(${MONTH_NAMES})(?:\\s+(20\\d\\d|\\d\\d))?\\s+(?:וגם\\s+)?(?:וב|ו|ל)?(${MONTH_NAMES})(?:\\s+(20\\d\\d|\\d\\d))?(?=\\s|$)`),
    at: (m, t) => {
      const a = MONTHS[m[2]!]!;
      const b = MONTHS[m[4]!]!;
      const y = monthYear(b, m[5], t);
      return { from: ymd(monthYear(a, m[3], t), a, 1), to: ymd(y, b, lastDay(y, b)) };
    },
  },
  // מתחילת החודש שעבר, מאז השנה שעברה, החל מהשבוע שעבר: עד היום. "החודש שעבר" לבד הוא רק החודש ההוא
  {
    re: /(^|\s)(?:מתחילת|מאז(?:\s+תחילת)?|החל\s+מ)\s*(?:ה)?(חודש|שבוע|שנה)\s+(?:שעבר|שעברה|קודם|קודמת|הקודם|הקודמת)(?=\s|$)/,
    at: (m, t) => ({ from: m[2] === "חודש" ? lastMonths(t, 1).from : m[2] === "שבוע" ? addDays(weekStart(t), -7) : `${Number(t.slice(0, 4)) - 1}-01-01`, to: t }),
  },
  // ימים בחודש הזה או בקודם: בין 5 ל 20 בחודש שעבר
  {
    re: new RegExp(`(^|\\s)(?:בין\\s+|מ\\s*)?(\\d{1,2})\\s+(?:עד\\s+|ועד\\s+|ל\\s*)(\\d{1,2})\\s+${REL_MONTH}(?!\\s+\\d)(?=\\s|$)`),
    at: (m, t) => {
      const [y, mo] = relMonth(m[4], t);
      return { from: ymd(y, mo, Number(m[2])), to: ymd(y, mo, Number(m[3])) };
    },
  },
  // 5 בחודש שעבר · מ 5 בחודש שעבר (מאז, עד היום) · מ 5 בחודש שעבר עד 20
  {
    re: new RegExp(`(^|\\s)(מ\\s*|של\\s+|[בל]\\s*)?(\\d{1,2})\\s+${REL_MONTH}(?:\\s+(?:עד|ועד|ל)\\s*(\\d{1,2}))?(?!\\s+\\d)(?=\\s|$)`),
    at: (m, t) => {
      const [y, mo] = relMonth(m[4], t);
      const from = ymd(y, mo, Number(m[3]));
      return { from, to: m[5] ? ymd(y, mo, Number(m[5])) : m[2]?.startsWith("מ") ? t : from };
    },
  },
  // ביום ראשון · מיום ראשון (מאז, עד היום). "מיום ראשון" ביום ראשון: הפעם הקודמת
  {
    re: /(^|\s)([במ])יום\s+(ראשון|שני|שלישי|רביעי|חמישי|שישי|שבת)(?=\s|$)/,
    at: (m, today) => {
      const [y, mo, d] = today.split("-").map(Number) as [number, number, number];
      const now = new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
      const want = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"].indexOf(m[3]!);
      const since = m[2] === "מ";
      const back = (now - want + 7) % 7 || (since ? 7 : 0);
      const day = addDays(today, -back);
      return { from: day, to: since ? today : day };
    },
  },
  // יום בחודש: 5 בנובמבר · מ5 בנובמבר (מאז, עד היום)
  {
    re: new RegExp(`(^|\\s)([בלמ]?)(\\d{1,2})\\s+ב(${MONTH_NAMES})(?:\\s+(20\\d\\d))?(?=\\s|$)`),
    at: (m, today) => {
      const month = MONTHS[m[4]!]!;
      const day = ymd(monthYear(month, m[5], today), month, Number(m[3]));
      return { from: day, to: m[2] === "מ" ? today : day };
    },
  },
  // מלפני שבוע ועד היום
  {
    re: /(^|\s)מלפני\s+(שבוע|שבועיים|חודש|חודשיים|שנה|(\d{1,3})\s+ימים)(?:\s+ו?עד\s+היום)?(?=\s|$)/,
    at: (m, today) => {
      const days = m[3] ? Number(m[3]) : { שבוע: 7, שבועיים: 14, חודש: 30, חודשיים: 60, שנה: 365 }[m[2]!]!;
      return { from: addDays(today, -days), to: today };
    },
  },
  // חודש במספר: לחודש 02/26 · חודש שבע (מילת המספר כבר הפכה לספרה)
  {
    re: /(^|\s)[במל]?חודש\s+(\d{1,2})(?:[./](\d{2,4}))?(?=\s|$)/,
    at: (m, today) => {
      const month = Number(m[2]);
      const year = monthYear(month, m[3], today);
      return { from: ymd(year, month, 1), to: ymd(year, month, month >= 1 && month <= 12 ? lastDay(year, month) : 1) };
    },
  },
  // טווח חודשים: מינואר עד מרץ · מאוגוסט 2025 עד היום
  {
    re: new RegExp(`(^|\\s)מ?(?:חודש\\s+)?(${MONTH_NAMES})(?:\\s+(20\\d\\d|\\d\\d))?\\s+(?:עד|ועד)\\s+ל?(?:חודש\\s+)?(?:(${MONTH_NAMES})(?:\\s+(20\\d\\d|\\d\\d))?|היום)(?=\\s|$)`),
    at: (m, today) => {
      const a = MONTHS[m[2]!]!;
      const from = ymd(monthYear(a, m[3], today), a, 1);
      if (!m[4]) return { from, to: today };
      const b = MONTHS[m[4]]!;
      const y = monthYear(b, m[5], today);
      return { from, to: ymd(y, b, lastDay(y, b)) };
    },
  },
  // מחודש ינואר 2026: מאז, עד היום (בעלים 5.11). "מינואר" לבד נשאר החודש ההוא, כמו "מהחודש שעבר"
  {
    re: new RegExp(`(^|\\s)מחודש\\s+(${MONTH_NAMES})(?:\\s+(20\\d\\d|\\d\\d))?(?=\\s|$)`),
    at: (m, today) => {
      const month = MONTHS[m[2]!]!;
      return { from: ymd(monthYear(month, m[3], today), month, 1), to: today };
    },
  },
  // מתחילת ספטמבר, מאז ינואר, החל מאוקטובר: עד היום
  {
    re: new RegExp(`(^|\\s)(?:מתחילת|מאז(?:\\s+תחילת)?|החל\\s+מ)\\s*(?:חודש\\s+)?(${MONTH_NAMES})(?:\\s+(20\\d\\d|\\d\\d))?(?=\\s|$)`),
    at: (m, today) => {
      const month = MONTHS[m[2]!]!;
      return { from: ymd(monthYear(month, m[3], today), month, 1), to: today };
    },
  },
  // מתחילת 2026 עד היום
  {
    re: /(^|\s)(?:מתחילת\s+|מאז\s+|החל\s+מ|מ)(20\d\d)(?:\s+(?:עד|ועד)\s+היום)?(?=\s|$)/,
    at: (m, today) => ({ from: `${m[2]}-01-01`, to: today }),
  },
  // מ־1.9.26: מאז, עד היום
  {
    re: /(^|\s)(?:מתאריך\s+|מיום\s+|החל\s+מ(?:תאריך\s+|יום\s+|\s*)|מאז\s+|מ\s*)(\d{1,2})[./](\d{1,2})[./](\d{2,4})(?=\s|$)/,
    at: (m, today) => ({ from: ymd(fullYear(m[4]!), Number(m[3]), Number(m[2])), to: today }),
  },
  // מ-1.11, בלי שנה: מאז הפעם האחרונה שהתאריך הזה היה
  {
    re: /(^|\s)מ(\d{1,2})[./](\d{1,2})(?=\s|$)/,
    at: (m, today) => {
      const month = Number(m[3]);
      return { from: ymd(monthYear(month, undefined, today), month, Number(m[2])), to: today };
    },
  },
  // תאריך מלא אחד (6.10 לבד נשאר טקסט: "דנה מייל 6.10" היא הזמנת לקוח)
  {
    re: /(^|\s)[בל]?(\d{1,2})[./](\d{1,2})[./](\d{2,4})(?=\s|$)/,
    at: (m) => {
      const day = ymd(fullYear(m[4]!), Number(m[3]), Number(m[2]));
      return { from: day, to: day };
    },
  },
  { re: /(^|\s)[במל]?(\d{1,3})\s+(?:ה)?(?:ימים|יום)\s+(?:ה)?(?:אחרונים|אחרון)(?=\s|$)/, at: (m, t) => ({ from: addDays(t, -Number(m[2])), to: t }) },
  { re: /(^|\s)[במל]?(\d{1,2})\s+(?:ה)?שבועות\s+(?:ה)?אחרונים(?=\s|$)/, at: (m, t) => ({ from: addDays(t, -7 * Number(m[2])), to: t }) },
  { re: whole("(?:ה)?שבוע(?:ה)?\\s+(?:שעבר|קודם|הקודם)"), at: (_, t) => ({ from: addDays(weekStart(t), -7), to: addDays(weekStart(t), -1) }) },
  { re: whole("(?:ה)?שבוע\\s+(?:ה)?אחרון"), at: (_, t) => ({ from: addDays(t, -7), to: t }) },
  { re: whole("(?:ה)?חודש\\s+(?:שעבר|קודם|הקודם)"), at: (_, t) => lastMonths(t, 1) },
  { re: whole("(?:ה)?חודש\\s+(?:ה)?אחרון"), at: (_, t) => ({ from: addDays(t, -30), to: t }) },
  { re: whole("(?:ה)?שנה\\s+(?:שעברה|קודמת|הקודמת)"), at: (_, t) => ({ from: `${Number(t.slice(0, 4)) - 1}-01-01`, to: `${Number(t.slice(0, 4)) - 1}-12-31` }) },
  { re: whole("(?:ה)?חצי\\s+(?:ה)?שנה\\s+(?:ה)?אחרונה|(?:6|שישה|ששת)\\s+(?:ה)?חודשים\\s+(?:ה)?אחרונים"), at: (_, t) => lastMonths(t, 6) },
  { re: whole("(?:ה)?שנה\\s+(?:ה)?אחרונה"), at: (_, t) => ({ from: addDays(t, -365), to: t }) },
  { re: whole("(?:ה)?רבעון\\s+(?:ה)?אחרון|(?:3|שלושה|שלושת)\\s+(?:ה)?חודשים\\s+(?:ה)?אחרונים"), at: (_, t) => lastMonths(t, 3) },
  { re: whole("(?:ה)?חודשיים\\s+(?:ה)?אחרונים"), at: (_, t) => lastMonths(t, 2) },
  { re: whole("(?:ה)?שבועיים\\s+(?:ה)?אחרונים"), at: (_, t) => ({ from: addDays(t, -14), to: t }) },
  { re: whole("(?:ה)?יומיים\\s+(?:ה)?אחרונים"), at: (_, t) => ({ from: addDays(t, -2), to: t }) },
  { re: whole("(?:ה)?שנתיים\\s+(?:ה)?אחרונות"), at: (_, t) => ({ from: addDays(t, -730), to: t }) },
  { re: whole("שלשום"), at: (_, t) => ({ from: addDays(t, -2), to: addDays(t, -2) }) },
  { re: /(^|\s)[במל]?(\d{1,2})\s+(?:ה)?חודשים\s+(?:ה)?אחרונים(?=\s|$)/, at: (m, t) => lastMonths(t, Number(m[2])) },
  { re: /(^|\s)[במל]?שנת\s+(20\d\d)(?=\s|$)/, at: (m) => ({ from: `${m[2]}-01-01`, to: `${m[2]}-12-31` }) },
  { re: whole("היום"), at: (_, t) => ({ from: t, to: t }) },
  { re: whole("אתמול"), at: (_, t) => ({ from: addDays(t, -1), to: addDays(t, -1) }) },
  { re: whole("השבוע(?:\\s+הזה)?"), at: (_, t) => ({ from: weekStart(t), to: t }) },
  { re: whole("החודש(?:\\s+הזה)?"), at: (_, t) => ({ from: monthStart(t), to: t }) },
  { re: whole("השנה(?:\\s+הזאת)?"), at: (_, t) => ({ from: `${t.slice(0, 4)}-01-01`, to: t }) },
  {
    re: new RegExp(`(^|\\s)(חודש\\s+)?(של|[במל]?)(${MONTH_NAMES})(?:\\s+(20\\d\\d|\\d\\d))?(?=\\s|$)`),
    at: (m, today) => {
      const month = MONTHS[m[4]!]!;
      const year = monthYear(month, m[5], today);
      return { from: ymd(year, month, 1), to: ymd(year, month, lastDay(year, month)) };
    },
    bare: (m) => !m[2] && !m[3] && !m[5],
  },
];

/** מילת יחס בתחילת שם: "אל על" הוא לקוח; "על BOX1640" — לא */
const PREP = new Set(["אל", "על", "עם"]);
/** עוד ביטוי זמן שלא זוהה ("בשבועיים", "מינואר") — לא שם של לקוח */
const TIME_WORD = new RegExp(`^[ובמלשה]*(?:חודש|חודשים|חודשיים|שבוע|שבועות|שבועיים|שנה|שנים|שנתיים|יום|היום|ימים|יומיים|אתמול|שלשום|מחר|תאריך|רבעון|קיץ|חורף|בוקר|צהריים|${MONTH_NAMES})$`);

const CODE = /^[בלמ]?([A-Za-z][A-Za-z0-9#/_.-]*\d[A-Za-z0-9#/_.-]*|\d+[A-Za-z][A-Za-z0-9#/_.-]*)$/;
/** מספר עם לוכסן, או מספר־מקף־מספר של הזמנת לקוח ("4510-77"), לא שנה */
const REF = /^\d[\d/-]*\/[\d/-]*\d$|^(?!20\d\d-)\d{3,}-\d{1,4}$/;
/** נשאר, נותר: מה שעוד לא סופק */
const LEFT_WORD = /^[ושכמה]*(?:נשאר|נשארו|נשארה|נותר|נותרו|נותרה)$/;
const ORDER_REF = /^(?:PO|UDO)|\//i;
/** אורך סביר לשם לקוח: יותר מזה — משפט, וה־AI יחליט */
const MAX_NAME_WORDS = 5;
/** צורת רבים של מסמך: "הזמנות 2025" היא שנה, "הזמנה 2025" היא מספר */
const PLURAL_DOCS = /(?:^|\s)[בלמשו]?ה?(?:הזמנות|חשבוניות|תעודות|משלוחים|אספקות|החזרות|זיכויים|הצעות)(?=\s|$)/;
const MARKERS = new Set(["של", "אצל", "עבור", "לקוח", "הלקוח", "ללקוח", "מהלקוח", "ללקוחה", "הלקוחה"]);
const REPORT_CLASSES = new Set<WordClass>(["debt", "paid", "quotes", "credits", "returns", "invoices", "notes", "orders", "shipped", "buys", "item", "balance", "ref", "orderRef", "customers", "card", "open"]);
/** מסמך ביחיד בלי לקוח, מספר ותאריך: "מה עם המשלוח" — איזה? */
const SINGLE_DOC = /(?:^|\s)[ובלמש]*ה?(?:הזמנה|חשבונית|תעודה|תעודת|משלוח|אספקה|הצעה|הצעת|זיכוי|החזרה)(?=\s|$)/;
/** פועל + מסמך אחד בלי מספר: "תוציא חשבונית ל־X", "תפתח הזמנה" — ליצור, לא להציג */
const CREATE_DOC = /(?:^|\s)(?:תוציא|הוצא|תפיק|הפק|תעשה|תכין|הכן|תרשום|רשום|תפתח|פתח|תכניס|הכנס|תוציאי|תפתחי|תכיני)(?:\s+(?:לי|לנו|את))*\s+[ובלמש]*ה?(?:הזמנה|חשבונית|תעודה|תעודת|הצעה|הצעת|זיכוי)(?=\s|$)/;
/** חודש במספרים: 10/26, 09/2026. עם מילת מסמך זה תאריך ולא מספר */
const MONTH_NUMBER = /^(0?[1-9]|1[0-2])\/(20\d\d|[2-9]\d)$/;
/** מילה לפני תאריך שמשנה אותו, בלי כלל שמחשב אותה: "עד אוקטובר", "לפני ינואר" */
const PERIOD_MODIFIER = /(?:^|\s)(?:(?:עד|לפני|מלפני|מאז|החל|סוף|בסוף|מסוף|אמצע|באמצע|מאמצע|תחילת|בתחילת)\s+\{(?:period|num)\}|[במל]?\d{1,2}\s+\{period\}|[מלב]?ה(?:ראשון|שני|שלישי|רביעי|חמישי|שישי|שביעי|שמיני|תשיעי|עשירי|עשרים|שלושים)\s+\{period\}|\{period\}\s+ו?עד(?=\s|$))/;
/** מספר לקוח אחרי המילה הזאת: "לקוח 10611", "לקוח מספר 3200", "כרטיס חשבון 20418" */
const CUSTOMER_WORD = /^(?:לקוח|ללקוח|הלקוח|חשבון|כרטיס|הכרטיס)$/;

export type Scan = {
  /** הבקשה בלי מילות פתיחה, כשהתאריך, הקוד והמספר משתנים — ממנה נבנית התבנית */
  shape: string;
  /** מה שנשאר אחרי התאריך; הקוד והמספר במקומם, כי הם יכולים להיות חלק משם הלקוח */
  words: string;
  period: Period | null;
  code: string | null;
  num: string | null;
  /** המספר סומן כלקוח: "של 10611", "לקוח 10611" */
  numIsCustomer: boolean;
  /** הסימן היה רק "של": יכול להיות גם מסמך ("חשבונית של 52006") */
  numAfterOf: boolean;
};

/**
 * תיקון באמצע משפט: "חשבוניות של החודש, לא רגע, של החודש שעבר", "כל החובות, לא רגע, רשימת הלקוחות".
 * מה שנאמר אחרי התיקון גובר: התקופה שלפניו יורדת אם נאמרה תקופה אחרת, ומילות הדוח שלפניו יורדות אם נאמר דוח אחר.
 * תיקון של משהו אחר (שם, קוד): נשאר כמו שהוא, וה־AI קורא. "לא" במשפט עוצר את הכללים.
 */
const CORRECTION = /(?:^|[\s,])(?:לא רגע|רגע לא|לא לא|לא סליחה|סליחה לא|לא טעיתי|טעיתי|התכוונתי ל?|לא התכוונתי|בעצם לא|לא בעצם)[\s,.]+/;
function selfCorrected(text: string): string {
  const m = CORRECTION.exec(text);
  if (!m || !m.index) return text;
  const before = text.slice(0, m.index);
  const after = text.slice(m.index + m[0].length);
  const said = (t: string) => t.replace(/[?!,;:()]/g, " ").replace(/\s+/g, " ").trim();
  // קריאה רק של התקופה ומילות הדוח, בלי לחזור לכאן
  const period = (t: string) => PERIODS.some((rule) => rule.re.test(said(t)) && !rule.bare);
  const reportWords = (t: string) => readWords(said(t).split(" ")).some((m) => m && m !== "slot" && REPORT_CLASSES.has(m));
  const newPeriod = period(after);
  const newReport = reportWords(after);
  if (!newPeriod && !newReport) return text;
  let head = said(before);
  if (newPeriod) {
    for (const rule of PERIODS) head = head.replace(rule.bare ? /$^/ : rule.re, "$1");
  }
  if (newReport) {
    const toks = head.split(" ");
    const marks = readWords(toks);
    head = toks.filter((_, i) => !(marks[i] && marks[i] !== "slot" && REPORT_CLASSES.has(marks[i] as WordClass))).join(" ");
  }
  return `${head} ${said(after)}`.replace(/\s+/g, " ").trim();
}

function normalize(text: string): string {
  const words = selfCorrected(text)
    .replace(/״/g, '"')
    .replace(/׳/g, "'")
    .replace(/\.{2,}|…/g, " ") // הפסקה בדיבור: "הזמנות של... X"
    .replace(/[?!,;:()]/g, " ")
    .replace(/(^|\s)מה?[-־](?=\d{1,2}(?:[./]\d|\s+ב))/g, "$1מ") // "מ-1.9.26" הוא מאז, לא היום הזה בלבד
    .replace(/(^|\s)(?:ב|ל|מ|ה|מה|בה|לה)[-־](?=\S)/g, "$1") // "ל-Ultra"
    .replace(/(^|\s)(?:אני|אנחנו)\s+(?:חייב|חייבת|חייבים)(?=\s|$)/g, "$1") // "אני חייב דוח משלוחים" — לא חוב
    .replace(/(^|\s)נכון\s+(?:להיום|לעכשיו|לכרגע|לרגע\s+זה)(?=\s|$)/g, "$1"); // "כמה חייב נכון להיום": לא תקופה
  return joinSplitWords(words)
    .replace(/\s+/g, " ")
    .replace(/[.]+$/g, "")
    .trim();
}

/** מספרים וקודים שנאמרו בדיבור. רץ אחרי שהשם הוסתר: "הכוכב השביעי בפברואר" הוא לקוח וחודש, לא 7 בפברואר */
function readSpoken(words: string): string {
  return spokenCodes(spokenNumbers(words).replace(/(^|\s)(?:po|p\.o\.?|ה?פי\s?או|ה?פו)[\s-]*(\d{3,})(?=\s|$)/gi, "$1$2")) // הזמנת לקוח: בחשבשבת נשמרות הספרות
    .replace(/(^|\s)([A-Za-z]{2,})\s+(\d{2,})(?=\s|$)/g, (all: string, lead: string, letters: string, digits: string) => (isExactWord(letters.toLowerCase()) ? all : `${lead}${letters.toUpperCase()}${digits}`)) // בדיבור הקוד נחתך: "box 1640"
    .replace(/\s+/g, " ")
    .trim();
}

export function scanRequest(text: string, today: string): Scan {
  let s = readSpoken(normalize(text));
  let period: Period | null = null;
  for (const rule of PERIODS) {
    const m = rule.re.exec(s);
    if (!m) continue;
    const next = s.slice(m.index + m[0].length).trim().split(" ")[0] ?? "";
    // "הזמנות מאי קוסמטיקה": שם חודש בתחילת שם של לקוח
    if (rule.bare?.(m) && next && !next.startsWith("{") && !classify(next)) continue;
    const found = rule.at(m, today);
    // 40.10.26 הוא לא תאריך: נשאר טקסט, וה־AI יחליט
    if (!realDate(found.from) || !realDate(found.to)) continue;
    period = found;
    s = s.replace(rule.re, "$1{period}");
    break;
  }
  let code: string | null = null;
  let num: string | null = null;
  let numIsCustomer = false;
  let numAfterOf = false;
  const tokens = s.split(" ").map((tok, i, all) => {
    if (tok.startsWith("{") || code || num) return tok;
    if (REF.test(tok)) {
      num = tok;
      return "{num}";
    }
    const c = CODE.exec(tok);
    if (c) {
      code = c[1]!;
      return "{item}";
    }
    if (/^\d{3,10}$/.test(tok)) {
      num = tok;
      numAfterOf = all[i - 1] === "של";
      numIsCustomer = numAfterOf || CUSTOMER_WORD.test(all[i - 1] ?? "") || (all[i - 1] === "מספר" && CUSTOMER_WORD.test(all[i - 2] ?? ""));
      return "{num}";
    }
    return tok;
  });
  return {
    shape: tokens.filter((t) => !isFiller(t)).join(" ").toLowerCase(),
    words: ` ${tokens.filter((t) => t !== "{period}").join(" ")} `,
    period,
    code,
    num,
    numIsCustomer,
    numAfterOf,
  };
}

const TAB_OF: Partial<Record<DocGroup, IntentTab>> = { orders: "orders", notes: "notes", invoices: "invoices" };

function dm(day: string): string {
  return `${Number(day.slice(8, 10))}.${Number(day.slice(5, 7))}.${day.slice(2, 4)}`;
}

/** משפט קצר למה שנפתח — בלי AI */
export function explainIntent(i: HashIntent, today: string): string {
  const who = i.customer ? ` של ${i.customer}` : "";
  switch (i.report) {
    case "docs": {
      const from = i.from ?? monthStart(today);
      const to = i.to ?? today;
      return `${DOC_GROUPS[i.group ?? "notes"].label}${who} · ${from === to ? dm(from) : `${dm(from)}–${dm(to)}`}`;
    }
    case "customer":
      return { debt: `החוב${who}`, orders: `ההזמנות${who}`, notes: `תעודות המשלוח${who}`, invoices: `החשבוניות${who}`, items: `הפריטים והמחירים${who}` }[i.tab ?? "orders"];
    case "item":
      return `ההזמנות של פריט ${i.item ?? ""}`.trim();
    case "balance":
      return `יתרה לאספקה של ${i.item ?? ""}${who}`.trim();
    case "supply":
      return `הוזמן מול סופק${who}`;
    case "debts":
      return "יתרות החוב של הלקוחות";
    case "customers":
      return "רשימת הלקוחות";
    case "search":
      return `חיפוש: ${i.query ?? ""}`.trim();
    case "agent":
      return i.customer ? `${DOC_GROUPS[i.group ?? "invoices"].label} של הסוכן ${i.customer}` : "דוח לפי סוכן: בחרו סוכן";
    default:
      return i.explanation;
  }
}

function make(fields: Partial<HashIntent> & { report: IntentReport }, today: string): HashIntent {
  const intent = cleanIntent({ group: null, from: null, to: null, customer: null, item: null, query: null, tab: null, explanation: "", ...fields }, today);
  return { ...intent, explanation: explainIntent(intent, today) };
}

// ───────────── רשימת הלקוחות (גזטיר): מזהים שם לפני כל השאר ─────────────

export type GazAccount = { key: string; name: string; city: string; /** מסמך אחרון בחשבשבת */ last?: string | null };
export type Gazetteer = { accounts: GazAccount[]; names: string[][]; byWord: Map<string, number[]>; byWhole?: Map<string, number[]> };

/** פיסוק בתוך מילה לא משנה: "קיצ'ן", "ח.ש.", "לקוח לח" */
const collapse = (w: string) => w.toLowerCase().replace(/["'׳״.–-]/g, "");
const nameWords = (s: string) =>
  s
    .replace(/(^|[\s(])בע["״'׳]?מ(?=[\s.)]|$)/g, "$1 ")
    .split(/[\s,()/\\*]+/)
    .map(collapse)
    .filter(Boolean);
/** מילה עם מקף גם בחלקיה: בדיבור "פיל טונה" */
const wordParts = (s: string) => s.split(/[\s,()/\\*]+/).flatMap((w) => (/[-–'׳]/.test(w) ? w.split(/[-–'׳]+/).map(collapse).filter((p) => p.length > 1) : []));

/** מילה בשם → הלקוחות שיש להם אותה (גם בלי ה/ו: "כרמל" ב"הכרמל"). שליפה ב־Map, בלי לעבור על כל הלקוחות */
export function buildGazetteer(accounts: GazAccount[]): Gazetteer {
  const names = accounts.map((a) => nameWords(a.name));
  const byWord = new Map<string, number[]>();
  names.forEach((words, i) => {
    const all = [...words, ...wordParts(accounts[i]!.name)];
    for (const w of new Set(all.flatMap((x) => (/^[הו]\S{2,}/.test(x) ? [x, x.slice(1)] : [x])))) {
      const list = byWord.get(w);
      if (list) list.push(i);
      else byWord.set(w, [i]);
    }
  });
  // השם כולו, בלי רווחים ומקפים: "נו גרופ" שנאמר הוא "נו-גרופ", ולא "נעמן גרופ (נ.ו.)"
  const byWhole = new Map<string, number[]>();
  names.forEach((words, i) => byWhole.set(words.join(""), [...(byWhole.get(words.join("")) ?? []), i]));
  return { accounts, names, byWord, byWhole };
}

/** שם שמתחיל באות ונקודה, אחרי אות שימוש: "לי. ברוש" הוא ל + "י. ברוש". האות קצרה מדי בשביל stems */
function initialAfterClitic(token: string): string[] {
  const m = /^[ובלמשהכ]{1,2}([א-ת])[.'"]$/.exec(token);
  return m ? [m[1]!] : [];
}

type Span = { at: number; end: number; used: number; hits: number[]; whole: boolean; said: string; marked?: boolean };

/**
 * הקטע הארוך ביותר בבקשה ששייך ללקוח. בא לפני התאריך ומילות המפתח: "טעם החודש" ו"נוגה מוצרים" הם שמות.
 * מילה בודדת לא מספיקה לבד: מילה רגילה ("בזמן", "טוב") נחשבת רק עם סימן שהיא לקוח, או כשהיא כל שם הלקוח.
 */
function findCustomerSpan(tokens: string[], gaz: Gazetteer): Span | null {
  let best: Span | null = null;
  /** המילה בשם שמתחילה כאן, וכמה מילים דוברות היא: בדיבור ביח"ר נשמע "ביח ר" */
  const wordsAt = (i: number): { w: string; length: number }[] => {
    const w = collapse(tokens[i]!);
    const next = collapse(tokens[i + 1] ?? "");
    return next.length === 1 && w ? [{ w: w + next, length: 2 }, { w, length: 1 }] : w ? [{ w, length: 1 }] : [];
  };
  tokens.forEach((_, at) => {
    for (const start of wordsAt(at))
    // מילה שבמילון כמו שהיא ("למי", "מה") לא מתפרקת לאות שימוש ושם, אלא אם השם ממשיך במילה נוספת ("למה - נפלא", "לאשר לבנון")
    for (const first of [start.w, ...stems(start.w), ...initialAfterClitic(tokens[at]!)]) {
      let hits: number[] = gaz.byWord.get(first) ?? [];
      if (!hits.length) continue;
      const prefix = start.w.slice(0, start.w.length - first.length);
      let end = at + start.length;
      let used = 1;
      const spoken = [first];
      for (let next = end; next < tokens.length; next++) {
        if (!collapse(tokens[next]!)) continue;
        if (collapse(tokens[next]!) === "בעמ") {
          end = next + 1;
          break;
        }
        let step = 0;
        for (const { w, length } of wordsAt(next)) {
          // "טעם החודש החודש": המילה השנייה היא התאריך. רק אם היא פעמיים בשם ("גל & גל")
          const times = spoken.filter((x) => x === w).length + 1;
          const more = gaz.byWord.get(w);
          const inter: number[] = more ? hits.filter((i) => more.includes(i) && gaz.names[i]!.filter((x) => x === w).length >= times) : [];
          if (!inter.length) continue;
          hits = inter;
          used++;
          spoken.push(w);
          step = length;
          break;
        }
        if (!step) break;
        next += step - 1;
        end = next + 1;
      }
      const joined = spoken.join("");
      const exact = gaz.byWhole?.get(joined);
      // רק כשהמילים לא הגיעו אליו. "שחף סוכנויות" ו"שחף סוכנויות צפון" נשארים בחירה
      if (exact?.length && !hits.some((i) => exact.includes(i))) hits = exact;
      const whole = hits.filter((i) => gaz.names[i]!.join("") === joined);
      const span: Span = { at, end, used, hits, whole: whole.length > 0, said: tokens.slice(at, end).join(" ").slice(prefix.length) };
      // "היי של" הוא לא "יי של" של "היי-טקס מיסודה של": אחרי מילה מהמילון צריך גם מילה שאינה במילון
      if (first !== start.w && isExactWord(start.w) && !tokens.slice(at + 1, end).some((w) => collapse(w) && !classify(w, false))) continue;
      if (!acceptSpan(span, tokens, prefix, first, gaz)) continue;
      if (!best || used > best.used || (used === best.used && span.whole && !best.whole)) best = span;
    }
  });
  return best;
}

function acceptSpan(span: Span, tokens: string[], prefix: string, first: string, gaz: Gazetteer): boolean {
  const marked = MARKERS.has(tokens[span.at - 1] ?? "") || prefix.startsWith("ל");
  span.marked = marked;
  // "ערב טוב" הוא ברכה, גם אם יש לקוח "ערב הקיץ"; "איש ה־IT לשעבר חובות" הוא מונח, גם אם יש לקוח "איש ה־IT לשעבר גרופ"
  if (!marked && !span.whole && phraseAt(tokens, span.at)) return false;
  // "בוקס 1640" הוא הקוד BOX1640, גם כשיש לקוח "איקו בוקס"
  if (!span.whole && span.used === 1 && tokens[span.at] === "בוקס" && /^\d{2,}$/.test(tokens[span.end] ?? "")) return false;
  // "כל הלקוחות": לא לקוח אחד, גם אם מילה בבקשה היא תחילת שם
  if (!marked && !span.whole && span.used === 1 && tokens.some((t) => classify(t, false)?.cls === "customers")) return false;
  const words = [first, ...tokens.slice(span.at + 1, span.end)];
  const known = words.map((w) => classify(w, false));
  // "כל המשלוחים של החודש" גם אם יש לקוח "טעם החודש"; "הזמנה 2000" גם אם יש "דפוס 3000": מילת זמן או מספר לבד הם לא שם, אלא אם זה כל השם ויש סימן
  if (span.used === 1 && (TIME_WORD.test(tokens[span.at]!) || /^\d+$/.test(first)) && !(span.whole && marked)) return false;
  if (span.used >= 2) return span.whole || marked || known.some((c) => !c);
  if (known[0]) {
    // חלק משם שהוא מילה מוכרת ("הלקוחות" של "לקוחות שונים") — המילה. כל השם ("נשלחו"): עם סימן שהוא לקוח, או מילת דוח אחרת לידו
    if (!span.whole) return false;
    return marked || tokens.some((t, i) => i !== span.at && REPORT_CLASSES.has(classify(t)?.cls as WordClass));
  }
  if (first.length < 3 && !span.whole) return false;
  if (marked || span.whole) return true;
  // מילה אחת בלי סימן: רק כשכך מתחיל השם ("נוגה" של "נוגה מוצרים"), ובלי ב/מ/ש/ה לפניה: "בזמן" הוא לא הלקוח "זמן הדפוס"
  return !prefix && span.hits.some((i) => gaz.names[i]![0]!.startsWith(first));
}

// ───────────── מילים → קטגוריות → דוח ─────────────

const SLOT = /^\{(?:period|item|num|customer|query)\}$/;
type Mark = WordClass | "slot" | null;

/** לכל מילה הקטגוריה שלה; null — לא במילון */
function readWords(tokens: string[]): Mark[] {
  const marks: Mark[] = new Array(tokens.length).fill(null);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (SLOT.test(t)) {
      marks[i] = "slot";
      continue;
    }
    const phrase = phraseAt(tokens, i);
    if (phrase) {
      for (let j = i; j < i + phrase.length; j++) marks[j] = phrase.cls;
      i += phrase.length - 1;
      continue;
    }
    marks[i] = classify(t)?.cls ?? null;
  }
  return marks;
}

const SOFT_EDGE = new Set<Mark>(["filler", "soft", "question", "open"]);
const ASKED_ME = /^(?:ביקש|ביקשה) ש[אנת]\S+/;

/** marked — השם בא אחרי סימן שהוא לקוח ("של X", "לקוח X"): אם הוא לא ברשימה, מחפשים בחשבשבת בלי AI */
export type ParsedRequest = { intent: HashIntent; accounts: GazAccount[] | null; marked?: boolean };

/**
 * הבקשה → דוח, בלי AI. עולם סגור: כל מילה חייבת הסבר (קטגוריה, תאריך, מספר, קוד או שם). מה שלא מוסבר ולא נראה כשם — null, וה־AI יחליט.
 * הלקוח נשאר כמו שנאמר; בלי רשימת לקוחות (gaz) הוא רק מועמד, והשרת בודק אותו. accounts — הלקוחות שהרשימה מצאה.
 */
const LATE = /(?:^|\s)[ובלמשה]*(?:איחור|מאחר|מאחרים|מאחרת|מאחרות)(?=\s|$)/;
const DEBT_NOUN = /(?:^|\s)[ובלמשה]*(?:חוב|חובות|יתרה|יתרת|יתרות|כרטסת|חייב|חייבת|חייבים|גיול|תשלום|תשלומים|לשלם|כסף)(?=\s|$)/;
/** "הזמנות באיחור", "מי מאחר באספקה": איחור באספקה, ולא בתשלום. נפתח כאן דוח חובות */
function lateDelivery(marks: Mark[], words: string): boolean {
  return LATE.test(words) && !DEBT_NOUN.test(words) && (marks.includes("orders") || marks.includes("notes") || marks.includes("shipped"));
}

export function parseRequest(text: string, today: string, gaz?: Gazetteer | null): ParsedRequest | null {
  const clean = normalize(text);
  const said = clean.split(" ");
  const span = gaz ? findCustomerSpan(said, gaz) : null;
  const scan = scanRequest(span ? [...said.slice(0, span.at), "{customer}", ...said.slice(span.end)].join(" ") : clean, today);
  const toks = scan.words.trim().split(/\s+/).filter(Boolean);
  let marks = readWords(toks);
  if (lateDelivery(marks, scan.words)) return null;
  let nameToks: string[] = [];

  // אחרי "של" בא השם, גם אם יש בו מילה מוכרת. מילות מפתח נספרות רק לפניו
  const of = span ? -1 : toks.indexOf("של");
  let named = false;
  if (of > 0) {
    const head = readWords(toks.slice(0, of));
    if (head.some((m) => m && m !== "slot" && REPORT_CLASSES.has(m))) {
      let tail = toks.slice(of + 1);
      while (tail.length && (SOFT_EDGE.has(classify(tail[0]!)?.cls ?? null) || classify(tail[0]!)?.cls === "card")) tail = tail.slice(1);
      while (tail.length && SOFT_EDGE.has(classify(tail.at(-1)!)?.cls ?? null)) tail = tail.slice(0, -1);
      if (readWords(tail).includes(null)) {
        // "הזמנות מבוטלות של X": מילה לפני "של" שלא הבנו משנה את המשמעות
        if (head.some((m, i) => m === null && !PREP.has(toks[i]!))) return null;
        named = true;
        nameToks = tail;
        marks = head;
      }
    }
  }
  const words = named ? toks.slice(0, of) : toks;
  if (marks.includes("stop") || marks.includes("rank") || marks.includes("agent") || words.some((t, i) => marks[i] === null && TIME_WORD.test(t))) return null;
  // "של החודש והחודש שעבר", "של הבוקר": לא שם. לא מחכים לחשבשבת על מילת זמן
  if (named && nameToks.some((t) => TIME_WORD.test(t) && !MONTHS[t])) return null;
  // הסוכן בתוך השם: "ההזמנות של הסוכן משה לוי" — אין דוח כזה, גם כשהשאר נראה כמו שם
  if (named && nameToks.some((t) => classify(t, false)?.cls === "agent")) return null;

  // "דנה ביקשה שאבדוק לה את רשימת הלקוחות המלאה": הרשימה בשמה, ומה שלפניה הוא הקשר. מילה אחריה ("בצפון") מצמצמת — לא כאן
  // "רשימת לקוחות", "הרשימה של הלקוחות"
  const ofList = (i: number) => (toks[i + 1] === "של" ? 1 : 0);
  const listAt = toks.findIndex((t, i) => (/^ה?רשימ[הת]$/.test(t) && classify(toks[i + 1 + ofList(i)] ?? "", false)?.cls === "customers") || phraseAt(toks, i)?.cls === "customers");
  const listEnd = listAt >= 0 ? listAt + (phraseAt(toks, listAt)?.length ?? 2 + ofList(listAt)) : 0;
  if (listAt >= 0 && !span && !scan.period && !scan.code && !scan.num && !marks.slice(listEnd).includes(null) && !marks.some((m, i) => (i < listAt || i >= listEnd) && m && m !== "slot" && REPORT_CLASSES.has(m))) {
    return { intent: make({ report: "customers" }, today), accounts: null };
  }

  // "דנה ביקשה שאבדוק": מי שביקש, לא הלקוח. לקוח שביקש כבר נתפס מהרשימה, ו"X ביקשו" נשאר שם
  if (marks[0] === null && ASKED_ME.test(`${toks[1] ?? ""} ${toks[2] ?? ""}`)) marks[0] = "filler";

  let marked = named;
  if (!named) {
    const unknown = marks.flatMap((m, i) => (m === null ? [i] : []));
    // עולם סגור: שם מהרשימה ועוד מילה שלא הבנו ("המתחרים של X") — לא מנחשים
    if (span && unknown.some((i) => !PREP.has(toks[i]!))) return null;
    if (unknown.length && !span) {
      let a = unknown[0]!;
      let b = unknown.at(-1)!;
      for (let i = a; i <= b; i++) if (marks[i] !== null && marks[i] !== "filler" && marks[i] !== "slot" && marks[i] !== "soft" && marks[i] !== "open") return null;
      // מספר, קוד או מילה כמו "סטטוס" צמודים לשם: חלק ממנו ("דפוס 3000", "סטטוס פרסום")
      const glued = (t: string | undefined, m: Mark) => t === "{num}" || t === "{item}" || (m === "target" && !scan.code && !scan.num);
      if (a > 0 && glued(toks[a - 1], marks[a - 1]!)) a--;
      if (b < toks.length - 1 && glued(toks[b + 1], marks[b + 1]!)) b++;
      nameToks = toks.slice(a, b + 1);
      marked = MARKERS.has(toks[a - 1] ?? "");
      for (let i = a; i <= b; i++) marks[i] = "slot";
    }
  }
  // "הזמנות של אל טוב" כשהלקוח לא ברשימה: "טוב" נפל מהקצה ונשארה מילת יחס. שם שלא הבנו — לא פותחים דוח בלעדיו
  if (named && nameToks.length === 1 && PREP.has(nameToks[0]!)) return null;
  // רק מילות יחס ומספר: זה לא שם ("על BOX1640")
  const slotWord = (t: string) => t === "{num}" || t === "{item}";
  if (nameToks.every((t) => PREP.has(t) || slotWord(t)) && (nameToks.length < 2 || nameToks.some(slotWord))) nameToks = [];
  if (PERIOD_MODIFIER.test(scan.shape)) return null;
  if (!scan.code && !scan.num && CREATE_DOC.test(scan.words)) return null;
  let num = scan.num;
  let period = scan.period;
  const has = (c: WordClass) => marks.includes(c);
  const groups = (["quotes", "credits", "returns", "invoices", "notes", "orders"] as const).filter(has);
  // "הזמנות 2025": שנה, לא מספר מסמך
  if (!period && num && /^20\d\d$/.test(num) && PLURAL_DOCS.test(scan.words) && !nameToks.includes("{num}")) {
    period = { from: `${num}-01-01`, to: `${num}-12-31` };
    num = null;
  }
  // "חשבוניות 10/26": חודש. "חשבונית מספר 10/26" נשאר מספר
  const monthNumber = num ? MONTH_NUMBER.exec(num) : null;
  if (!period && monthNumber && groups.length && !toks.includes("מספר")) {
    const year = fullYear(monthNumber[2]!);
    const month = Number(monthNumber[1]);
    period = { from: ymd(year, month, 1), to: ymd(year, month, lastDay(year, month)) };
    num = null;
  }
  // "של" + מספר: לקוח רק אם המספר ברשימה ("חשבונית של 52006" היא חיפוש). בלי רשימה — השרת יחליט
  let numIsCustomer = scan.numIsCustomer;
  if (num && numIsCustomer && scan.numAfterOf && !marks.includes("debt") && !toks.some((t) => t === "כרטיס" || t === "הכרטיס")) {
    if (!gaz) return null;
    numIsCustomer = gaz.accounts.some((a) => a.key === num);
  }
  const dates = period ? { from: period.from, to: period.to } : {};
  const fillSlots = (t: string) => (t === "{num}" ? scan.num! : t === "{item}" ? scan.code! : t);
  const name = span ? span.said : nameToks.map(fillSlots).join(" ");
  if (!span && nameToks.length > MAX_NAME_WORDS) return null;
  // מילה אחת קצרה שנשארה: בדרך כלל לא לקוח, והיא תתאים למישהו בטעות
  if (!span && nameToks.length === 1 && !/\d/.test(name) && name.replace(/^[למב]/, "").length < 3) return null;

  const lookup = scan.code ?? num;
  // "כמה כסף יש לנו אצל X", "מה המצב של X מבחינת כסף": החוב שלו, ולא הכרטיס הכללי
  const money = Boolean(name) && !lookup && MONEY.test(` ${toks.join(" ")} `);
  const hasReport = money || marks.some((m) => m && m !== "slot" && REPORT_CLASSES.has(m));
  // שאלה בלי אף מילה מוכרת — לא מנחשים ("מה קורה עם X")
  if ((has("question") || has("target")) && !hasReport && !lookup && !span?.whole) return null;
  if (has("target") && !lookup && !name && !has("debt")) return null;

  const customer = name || (num && numIsCustomer ? num : "");
  const groupOf: DocGroup | null = has("quotes") ? "quotes" : has("credits") ? "credits" : has("returns") ? "returns" : has("invoices") ? "invoices" : has("notes") ? "notes" : has("orders") ? "orders" : has("shipped") ? "notes" : null;
  const accounts = span ? span.hits.map((i) => gaz!.accounts[i]!) : null;
  // "כמה חייב X", "מה קונים X", "X, תפתח לי כרטיס": רק לקוח חייב, קונה ויש לו כרטיס
  if (has("debt") || has("paid") || has("buys") || has("card") || money) marked = true;
  const done = (fields: Partial<HashIntent> & { report: IntentReport }): ParsedRequest => ({ intent: make(fields, today), accounts, ...(marked ? { marked } : {}) });

  // מה עוד לספק ללקוח, בלי פריט (סבב Grok 7.11: "מה נשאר לספק לX", "הזמנות פתוחות של X", "אספקה פתוחה של X"): הוזמן מול סופק שלו, לכל ההזמנות הפתוחות
  const debtSaid = has("debt") || has("paid") || money;
  const left = toks.some((t) => LEFT_WORD.test(t));
  // "הזמנות פתוחות של X", "מה פתוח אצל X" נשארים הכרטיס שלו, עם המצב של כל הזמנה (הכלל מ־1.11). "אספקה פתוחה" — מה שעוד לא סופק
  const openSupply = has("open") && groups.length === 1 && groups[0] === "notes";
  if (customer && !lookup && !period && !debtSaid && (has("balance") || left || openSupply) && groups.every((g) => g === "orders" || g === "notes")) return done({ report: "supply", customer });
  // "יתרה לאספקה X", "כמה נשאר מ־X": ההזמנה האחרונה של הפריט. בלי מק״ט, או עם תקופה — לא מנחשים. "הזמנה 22392" היא מסמך, והיא פותחת את המסמך
  if (has("balance") || (scan.code && !ORDER_REF.test(scan.code) && (left || (has("debt") && toks.some((t) => /^[ובלמשה]*יתר[הת]$/.test(t)))))) {
    if (!lookup || period) {
      if (!debtSaid) return null;
    } else {
      const docWord = !scan.code && /^[ובלמש]*ה?(?:הזמנה|הזמנת|תעודה|תעודת|חשבונית|מסמך|פקע|מספר)$/.test(toks[toks.indexOf("{num}") - 1] ?? "");
      return docWord ? done({ report: "search", query: lookup }) : done({ report: "balance", item: lookup, customer: name || null });
    }
  }
  // לקוח בשמו המלא, וכל השאר מילות שאלה ("מה עם X"): הכרטיס שלו, בלי AI
  if ((has("question") || has("target")) && !hasReport && !lookup) return period ? null : done({ report: "customer", customer: name, tab: "orders" });

  // טבלת ההחלטה: מהחזק לחלש
  if (has("debt") || has("paid") || money) {
    if (scan.code) return null;
    // אין דוח חוב לפי תקופה: בלי לדלג עליה בשקט
    if (period) return null;
    const who = name || num;
    if (!who && !has("debt")) return null;
    // "כמה חייב נשלחו": בלי שם, ועם פועל שלא קשור לחוב — אולי זה הלקוח
    if (!who && (has("shipped") || has("buys") || has("item") || has("ref"))) return null;
    return who ? done({ report: "customer", customer: who, tab: "debt" }) : done({ report: "debts" });
  }
  if ((has("orderRef") || has("ref")) && lookup && !name) return done({ report: "search", query: lookup });
  if (has("ref") || has("orderRef")) return null;
  if (span && !span.whole && lookup && toks.some((t, i) => t === "{customer}" && (toks[i + 1] === "{num}" || toks[i + 1] === "{item}" || toks[i - 1] === "{num}" || toks[i - 1] === "{item}"))) return null;
  // "הזמנות של BOX1640 של X": דוח הפריט, שמראה גם את הלקוחות. אין דוח פריט של לקוח אחד
  if (span && scan.code && !ORDER_REF.test(scan.code) && !numIsCustomer && (groupOf === "orders" || has("item")) && groups.length <= 1 && !period) return done({ report: "item", item: scan.code });
  if (span && lookup && !numIsCustomer) return num && !/^20\d\d$/.test(num) ? done({ report: "search", query: num }) : null;
  // דוח הפריט הוא ההזמנות שלו. "תעודות משלוח של פריט X" — אין כזה: ה־AI יחליט
  // "כמה עולה ל־X הפריט": המחירים שלו, בלי קוד. קוד הולך לדוח הפריט
  if (has("item") && (lookup || !has("buys") || !customer)) return lookup && !name && (!groupOf || groupOf === "orders") ? done({ report: "item", item: lookup }) : null;
  // דוח הפריט בלי תקופה: קוד עם תקופה אולי שם של לקוח ("הזמנות של Tech21 בספטמבר"). ה־AI יחליט
  if (scan.code && !name && !ORDER_REF.test(scan.code) && (has("buys") || groupOf === "orders")) return period ? null : done({ report: "item", item: scan.code });
  if (lookup && !customer) return period && !groups.length ? null : done({ report: "search", query: lookup });
  if (!named && !lookup && (groups.length > 1 || (has("buys") && groups.length > 0))) return null;
  if (has("buys")) {
    if (!customer) return null;
    // "מה קנו X השנה": בתקופה — ההזמנות שלו. בלי תקופה — הפריטים והמחירים
    return period ? done({ report: "docs", group: "orders", customer, ...dates }) : done({ report: "customer", customer, tab: "items" });
  }
  // "הזמנות פתוחות": הזמנה ישנה יכולה להיות פתוחה — שנה אחורה, ורק הפתוחות. בכרטיס לקוח רואים את המצב
  if (has("open") && (groupOf === "orders" || !groupOf) && !(customer && !period)) {
    const open = period ? dates : { from: addDays(today, -365), to: today };
    const parsed = done({ report: "docs", group: "orders", customer: customer || null, ...open });
    if (parsed.intent.report !== "docs") return parsed;
    return { ...parsed, intent: { ...parsed.intent, openOnly: true, explanation: `הזמנות פתוחות${customer ? ` של ${customer}` : ""}` } };
  }
  if (has("open") && groupOf && groupOf !== "orders" && !customer) return null;
  if (has("open") && !groupOf) return done({ report: "customer", customer, tab: "orders" });
  // "מה עם המשלוח": איזה? ה־AI ישאל
  if (!customer && !lookup && !period && SINGLE_DOC.test(scan.words) && !PLURAL_DOCS.test(scan.words)) return null;
  if (groupOf) {
    if (customer && !period) {
      const tab = TAB_OF[groupOf];
      if (tab) return done({ report: "customer", customer, tab });
      return done({ report: "docs", group: groupOf, customer, from: `${today.slice(0, 4)}-01-01`, to: today });
    }
    return done({ report: "docs", group: groupOf, customer: customer || null, ...dates });
  }
  if (has("customers") && !customer) return period ? null : done({ report: "customers" });
  if (has("card")) return customer && !period ? done({ report: "customer", customer, tab: "orders" }) : null;
  // רק שם או טקסט קצר, בלי מילת דוח: חיפוש מוצא לקוח, מסמך, הזמנת לקוח או פריט. "הלקוחות של אורן" — לא
  // לקוח מהרשימה הוא לקוח: הכרטיס שלו
  if (customer && !period && !hasReport) return span ? done({ report: "customer", customer, tab: "orders" }) : done({ report: "search", query: customer });
  return null;
}

export function localIntent(text: string, today: string, gaz?: Gazetteer | null): HashIntent | null {
  return parseRequest(text, today, gaz)?.intent ?? null;
}

/** חיפוש טקסט ולא מספר או קוד: רק אם זה לקוח. אחרת ה־AI מחליט ("ספר לי בדיחה", "מה יש ב־12345" לא פותחים חיפוש של כל המשפט) */
export function plainSearch(intent: HashIntent): boolean {
  return intent.report === "search" && !/^\S*\d\S*$/.test(intent.query ?? "");
}

/**
 * מהרשימה: לקוח אחד — נפתח; כמה — בוחרים. גם כשיש שם מדויק ועוד לקוח ששמו מתחיל כך: "שיא" ו"שיא צפון".
 * לחיצה אחת עדיפה על לקוח לא נכון שנפתח בשקט.
 */
export function pickListed<T extends { key: string; name?: string; last?: string | null }>(accounts: T[]): { key: string } | { choices: T[] } {
  // שם אחד בכמה חשבונות — הפעיל (בעלים 1.11: "תציג לקוח פעיל"), שבא ראשון ברשימה. לא שאלה "איזה" בין שני שמות זהים
  const seen = new Set<string>();
  const unique = accounts.filter((a) => {
    const name = a.name === undefined ? a.key : nameWords(a.name).join("");
    if (seen.has(name)) return false;
    seen.add(name);
    return true;
  });
  if (unique.length === 1) return { key: unique[0]!.key };
  // כמה חשבונות, ורק אחד מזמין לאחרונה (בעלים 1.11: "תציג לקוח פעיל - שים לב שרק אחד מהם מזמין לאחרונה"): הוא. השאר לא פעילים כבר שנתיים לפחות
  const since = (days: number) => addDaysYmd(israelYmd(), -days);
  const recent = unique.filter((a) => a.last && a.last >= since(365));
  const dormant = unique.filter((a) => !a.last || a.last < since(730));
  if (recent.length === 1 && recent.length + dormant.length === unique.length) return { key: recent[0]!.key };
  return { choices: unique.slice(0, 8) };
}

export type QuickAnswer =
  | { kind: "open"; target: Record<string, string>; explanation: string }
  | { kind: "choose"; choices: GazAccount[]; intent: HashIntent; today: string; explanation: string };

/** תשובה בלי רשת ובלי AI, אם אפשר: רץ בדפדפן עם רשימת הלקוחות של המשתמש. null — צריך את השרת */
export function quickAnswer(text: string, today: string, gaz?: Gazetteer | null): QuickAnswer | null {
  const parsed = parseRequest(text, today, gaz);
  if (!parsed) return null;
  const { intent, accounts } = parsed;
  if (plainSearch(intent) && !accounts?.length) return null;
  const customer = intent.customer?.trim() ?? "";
  let key: string | null = null;
  let explanation = intent.explanation;
  if (wantsCustomer(intent)) {
    if (looksLikeAccountKey(customer)) key = customer;
    else {
      if (!accounts?.length) return null;
      const pick = pickListed(accounts);
      if ("choices" in pick) return { kind: "choose", choices: pick.choices, intent, today, explanation };
      key = pick.key;
      const name = accounts.find((a) => a.key === key)?.name;
      if (name) explanation = explainIntent({ ...intent, customer: name }, today);
    }
  }
  const target = intentTarget(intent, today, key);
  return "search" in target ? { kind: "open", target: target.search, explanation } : null;
}

// ───────────── בקשה בלי דוח: תשובה קבועה, בלי AI ─────────────

/** מה עונים כשאין דוח. קבוע, מיד, בלי קרדיט */
export const NO_REPORT = {
  write: "מכאן רק מציגים דוחות: לא שולחים, לא יוצרים, לא משנים ולא מוחקים. אפשר לבקש את המסמך כדי לראות אותו.",
  rank: "אין דוח דירוג או השוואה. אפשר לפתוח רשימת לקוחות, חובות, או דוח של לקוח מסוים.",
  agent: "דוח לפי סוכן פתוח לבעלים בלבד. כל סוכן רואה כאן את הלקוחות שלו, ואפשר לפתוח דוח של לקוח מסוים.",
  why: "דוח מציג מה קרה, ולא למה. אפשר לבקש את ההזמנות, התעודות, החשבוניות או החוב של הלקוח.",
  none: "לא זיהיתי בבקשה לקוח, דוח או מספר. אפשר לבקש הזמנות, תעודות משלוח, חשבוניות, החזרות, זיכויים, הצעות מחיר, חוב, פריט או מספר מסמך.",
  number: "לא הבנתי את המספר. כתבו אותו בספרות.",
  stock: "אין כאן דוח מלאי. אפשר לבקש את ההזמנות של פריט.",
  late: "אין דוח של הזמנות או משלוחים באיחור. אפשר לבקש הזמנות פתוחות, או את ההזמנות של לקוח מסוים.",
  supplier: "כאן רק דוחות לקוחות, בלי ספקים. אפשר לבקש הזמנות, תעודות משלוח או חשבוניות של לקוח.",
  balance: "יתרה לאספקה מחושבת לפי פריט. כתבו גם את המק״ט, למשל: יתרה לאספקה BOX1640.",
} as const;

/** פועל של שינוי בלי קריאה אחרת. "תעביר לי" ו"מה נשאר לשלוח" יכולים להיות בקשה לדוח: נשארים ל־AI */
const WRITE_VERB = /(?:^|\s)(?:תעדכן|תעדכני|לעדכן|תמחק|תמחקי|למחוק|תבטל|תבטלי|לבטל|תוסיף|תוסיפי|להוסיף|תשנה|תשני|לשנות|תערוך|תערכי|לערוך|תאשר|תאשרי|לאשר|תסגור|תסגרי|תיצור|ליצור|תכתוב|לכתוב|תתקשר|תדפיס|תדפיסי|להדפיס|תשלח|תשלחי|להזמין|תזמין|נזמין|אזמין|לחייב|תחייב|נחייב|לזכות|תזכה|נזכה)(?=\s|$)/;
const SEND_DOC = /(?:^|\s)לשלוח(?:\s+(?:לי|לו|לה|להם|את))*\s+[ובלמש]*ה?(?:הזמנה|הזמנות|חשבונית|חשבוניות|תעודה|תעודות|תעודת|הצעה|הצעת)(?=\s|$)|(?:^|\s)לשלוח\s.*\s(?:במייל|במסרון|בוואטסאפ|בווטסאפ|בפקס)(?=\s|$)/;
const NEW_CUSTOMER = /(?:^|\s)(?:פתח|תפתח|תפתחי|לפתוח|הקם|תקים|להקים)(?:\s+(?:לי|לנו|את))*\s+לקוח\s+חדש(?=\s|$)/;
const WHY = /(?:^|\s)(?:למה|מדוע)(?=\s|$)(?!\s+-)/;
const STOCK = /(?:^|\s)[בלה]?מלאי(?=\s|$)|(?:^|\s)stock(?=\s|$)/i;
/** הסוכן כנושא של פועל של בקשה: הקשר, לא מסנן */
const AGENT_CONTEXT = /^(?:ביקש|ביקשה|שאל|שאלה|אמר|אמרה|רוצה|צריך|צריכה|מבקש|מבקשת|התקשר|התקשרה|שלח|שלחה|סיפר|סיפרה)$/;
function agentFilter(toks: string[], at: number): boolean {
  if (/^(?:של|לפי)$/.test(toks[at - 1] ?? "")) return true;
  const next = toks[at + 1];
  return !next || !AGENT_CONTEXT.test(next);
}
const NAME_SIGN = new Set(["את", "עם", "על", "אצל", "של", "עבור", "לקוח", "הלקוח", "ללקוח"]);
/** שגיאה במילת זמן ("הייום"): הכלל לא מחשב אותה, אז התאריכים של ה־AI */
const TIME_TYPO = ["היום", "אתמול", "השבוע", "החודש", "השנה"];
/** "החזרות" הוא שם של מסמך. "חזר" יכול להיות גם הנהג שחזר מהסיבוב */
const RETURN_NOUN = /(?:^|\s)[ובלמשה]*(?:החזרה|החזרות|החזרת|return|returns)(?=\s|$)/;
/** מילים של כסף שהמילון לא מחשיב כחוב כשהן לבד */
const MONEY = /(?:^|\s)[ובלמשה]*(?:כסף|תשלום|תשלומים|לשלם|פירעון|לגבות)(?=\s|$)/;

type ReadRequest = { span: Span | null; scan: Scan; toks: string[]; marks: Mark[]; head: string };

/** הבקשה כשהשם מוסתר: מילים בתוכו הן לא תאריך ולא מילת דוח. name — השם שה־AI מצא, כשהוא לא מהרשימה */
function readRequest(text: string, today: string, gaz?: Gazetteer | null, name?: string | null): ReadRequest {
  const said = normalize(text).split(" ");
  const span = gaz ? findCustomerSpan(said, gaz) : null;
  const whole = said.join(" ");
  const asSaid = name && !looksLikeAccountKey(name) ? normalize(name) : "";
  // השם הארוך מביניהם: "דפוס היום" של ה־AI, כשברשימה נמצא רק "דפוס" של לקוח אחר
  const useName = asSaid && whole.includes(asSaid) && asSaid.length >= (span?.said.length ?? 0);
  const masked = useName ? whole.replace(asSaid, "{customer}") : span ? [...said.slice(0, span.at), "{customer}", ...said.slice(span.end)].join(" ") : whole;
  const scan = scanRequest(masked, today);
  const toks = scan.words.trim().split(/\s+/).filter(Boolean);
  const of = span ? -1 : toks.indexOf("של");
  return { span, scan, toks, marks: readWords(toks), head: ` ${(of > 0 ? toks.slice(0, of) : toks).join(" ")} ` };
}

/**
 * בקשה שאין לה דוח, ושום AI לא יעזור בה: הודעה קבועה מיד. null — ממשיכים. רצה רק כשהכללים לא פתרו.
 * unexplained — גם הכללים לא מצאו מועמד: בלי לקוח, מספר, ומילת דוח אין ל־AI על מה להישען ("כמה ימי חופש נשארו לי").
 */
/** "לספק" הוא פועל, ו"הזמנת רכש 88127" היא מספר של לקוח */
const SUPPLIER = /(?:^|\s)(?:[ובלמשה]*ספקים|ה?ספק|הזמנות\s+רכש)(?=\s|$)/;

export function refuseRequest(text: string, today: string, gaz: Gazetteer | null | undefined, unexplained: boolean, agentAllowed = false): string | null {
  const { span, scan, toks, marks, head } = readRequest(text, today, gaz);
  if (WRITE_VERB.test(head) || SEND_DOC.test(head) || NEW_CUSTOMER.test(head) || (!scan.code && !scan.num && CREATE_DOC.test(head))) return NO_REPORT.write;
  if (WHY.test(head)) return NO_REPORT.why;
  if (STOCK.test(head)) return NO_REPORT.stock;
  if (lateDelivery(marks, head)) return NO_REPORT.late;
  if (SUPPLIER.test(head)) return NO_REPORT.supplier;
  // סוכן כמסנן: "של הסוכן", "הסוכן ניב". "הסוכן ביקש ממני את החשבוניות" הוא הקשר, וה־AI קורא
  // לבעלים (agentAllowed) זו לא תשובה: agentReport כבר בדק, ומה שלא בקשה לדוח של סוכן ממשיך הלאה
  if (!agentAllowed && marks.some((m, i) => m === "agent" && agentFilter(toks, i))) return NO_REPORT.agent;
  if (marks.includes("rank") && !marks.includes("debt") && !MONEY.test(head)) return NO_REPORT.rank;
  if (!unexplained) return null;
  // מילה אחת מתוך שם, בלי מילת דוח ("גליונות נייר" כשיש לקוח "נייר דרום"): לא לקוח
  const named = span && (span.whole || span.used >= 2 || span.marked);
  // לקוח שלא ברשימה: מילה שלא הובנה אחרי סימן של שם ("מה עם X", "תראו לי את X", "מה יש לX"), או בקשה שהיא רק שם. ה־AI יקרא, וחשבשבת תחפש
  // מילה אחת שהיא גם חלק משם של לקוח אחר ("{customer}") נספרת כאן כמילה שלא הובנה
  const unexplainedWord = (m: Mark) => m === null || m === "slot";
  const afterSign = marks.some((m, i) => unexplainedWord(m) && (NAME_SIGN.has(toks[i - 1] ?? "") || (toks[i - 1] === "יש" && /^ל/.test(toks[i]!))));
  const onlyName = !scan.period && marks.some(unexplainedWord) && marks.every((m) => unexplainedWord(m) || m === "filler" || m === "soft" || m === "stop");
  if (!named && !afterSign && !onlyName && !scan.code && !scan.num && !MONEY.test(head) && !marks.some((m) => m && m !== "slot" && REPORT_CLASSES.has(m))) return NO_REPORT.none;
  return null;
}

/** מכירות של סוכן הן החשבוניות שלו. לא במילון: "מכירות" בלי סוכן נשארת ל־AI, כמו היום */
const SALES_WORD = /^[ובלמשה]*(?:מכירות|מכירה|מכר|מכרה|מכרו|מכרנו|מוכר|מוכרת|מוכרים)$/;
/** איזה מסמך נאמר: כמו בטבלת ההחלטה. בלי מילה — החשבוניות */
const AGENT_GROUPS = ["quotes", "credits", "returns", "invoices", "notes", "orders"] as const;
/** מילים שמותר להן להיות סביב דוח של סוכן. כל השאר (חוב, לקוח, דירוג, פריט) הוא בקשה אחרת */
const AGENT_LINK = new Set(["לפי", "דרך", "+", "&", "בנפרד", "-בנפרד", "יחד", "ביחד", 'ע"י', "ע.י", "עי", "ידי", "מסמכים", "המסמכים", "מסמך"]);
/** מה הסוכן עשה במסמכים (בעלים 6.11: "כל ההזמנות שבוצעו ע"י סוכנת"): לא שם, ובלי סוכן — לא כאן */
const AGENT_DID = /^ש?(?:בוצעו|בוצע|בוצעה|נעשו|נעשה|עשה|עשתה|עשו|הוציא|הוציאה|הוציאו|סגר|סגרה|סגרו|נסגר|נסגרו|נסגרה|הכניס|הכניסה|הביא|הביאה|פתח|פתחה|רשם|רשמה|נתונים|הנתונים)$/;
/** "על" לפני ידי, או לפני תקופה ומספר של סוכן ("על החודש הקודם", "זיכויים שיצאו על סוכן 24") */
const linkAt = (toks: string[], i: number) => AGENT_LINK.has(toks[i]!) || AGENT_DID.test(toks[i]!) || toks[i] === "על";
const AGENT_QUIET = new Set<Mark>(["filler", "soft", "question", "shipped", ...AGENT_GROUPS]);
const SAID_REPORT = /(?:^|\s)[ובלמשה]*(?:דוח|דו"ח)(?=\s|$)/;

/** מילת מכירות, בלי המילה סוכן: רק אז שווה לחכות לרשימת הסוכנים */
export function mentionsSales(text: string): boolean {
  const toks = normalize(text).split(" ");
  // מכירות, או "ע"י X": בקשה רגילה של לקוח ("על", "שהוציא") לא מחכה לרשימה
  return toks.some((t, i) => SALES_WORD.test(t) || t === 'ע"י' || t === "ע.י" || (t === "על" && toks[i + 1] === "ידי")) && !toks.some((t) => classify(t, false)?.cls === "agent");
}

/** שם שהוא גם סוכן וגם לקוח, בלי המילה סוכן (בעלים 6.11: לשאול, לא לנחש): שתי אפשרויות, וכל אחת נפתחת בלחיצה */
export type AgentChoice = { ask: string; options: { label: string; search: Record<string, string>; explanation: string }[] };

/** בדפדפן של הבעלים: הבקשה מזכירה סוכן, במילה או בשם מהאינדקס. אז היא הולכת לשרת, שיודע לשאול סוכן או לקוח */
export function namesAgent(text: string, agents: Gazetteer | null): boolean {
  const said = normalize(text).split(" ");
  return said.some((t) => classify(t, false)?.cls === "agent") || Boolean(agents && findCustomerSpan(said, agents));
}

/** אינדקס שמות הסוכנים: אותו מנגנון של רשימת הלקוחות (אותיות שימוש, כמה מילים, שם חלקי) */
export function agentGazetteer(agents: { no: number | null; name: string }[]): Gazetteer {
  // סוכן בלי מספר בחשבשבת (סומן רק במסך העובדים): המפתח הוא השם, והמסך מוצא אותו ברשימה
  return buildGazetteer(agents.map((a) => ({ key: a.no ? String(a.no) : `?${a.name}`, name: a.name, city: "" })));
}

/**
 * "הפקת דוח חשבוניות של סוכנת X - מ 1 לינואר עד היום" (בעלים 5.11.2026: "תייצר דוח מכירות לסוכן"). לבעלים בלבד, ורק השרת קורא לזה אחרי שבדק. null — זו לא בקשה לדוח של סוכן.
 * עולם סגור, כמו בטבלת ההחלטה: "הסוכן שלנו התקשר, תפתח את הכרטיס של X" הוא הקשר, ודוח של סוכן נפתח שם בטעות בסבב על בקשות ישנות. מילה שלא מוסברת, או מילה של דוח אחר — null, וה־AI קורא.
 * שתי דרכים: המילה "סוכן" (agents לא נדרש, שם שלא נמצא הוא בחירה במסך), או שם מאינדקס הסוכנים עם מילת מכירות או מסמך ("כמה מכרה X השנה"). בלי המילה, לקוח באותו שם גובר.
 * תקופה בלי מילים: מ־1 בינואר. תקופה שהכללים לא מחשבים ("עד אוקטובר"): בלי תאריכים, והמסך מחכה לבחירה. בלי סיבוב לחשבשבת.
 */
export function agentReport(text: string, today: string, agents?: Gazetteer | null, customers?: Gazetteer | null): IntentTarget | { message: string } | AgentChoice | null {
  // מספר הסוכן מוסתר לפני קריאת התקופה: "סוכן 22 בספטמבר" הוא סוכן 22 בספטמבר, ולא ה־22 בספטמבר; "סוכן 25 בשלושת החודשים" לא משנה את התקופה
  const masked = readSpoken(normalize(text)).replace(/(^|\s)(\S*סוכ[ןנ]\S*\s+(?:מספר\s+)?)(\d{1,3})(?=\s|$)/, "$1$2מס$3");
  const { span, scan, toks: raw, marks } = readRequest(masked, today, agents);
  const toks = raw.map((t) => t.replace(/^מס(\d{1,3})$/, "$1"));
  const at = marks.findIndex((m, i) => m === "agent" && agentFilter(toks, i));
  const yearNum = scan.num && /^20\d\d$/.test(scan.num) ? scan.num : null;
  // כמה מסמכים ("דוח חשבוניות + דוח הזמנות"): הראשון שנאמר, והשאר בכפתור שמעל הדוח. דוח אחד בכל פעם
  const docs = marks.filter((m, i) => (AGENT_GROUPS as readonly unknown[]).includes(m) && marks.indexOf(m) === i) as (typeof AGENT_GROUPS)[number][];
  // "מסמכים של X" כמו מכירות: הדוח נפתח על החשבוניות, ומעליו שאר המסמכים
  const sales = toks.some((t) => SALES_WORD.test(t) || /^ה?מסמכים$/.test(t));
  // לקוח באותו שם — רק כשהוא נאמר במלואו כמו הסוכן: "עמית רוזן" הוא הסוכן גם כשיש לקוח "עמית פלסט"; "עמית" לבד — שאלה
  const clientSpan = at < 0 && customers ? readRequest(text, today, customers).span : null;
  const asCustomer = clientSpan && span && clientSpan.used >= span.used ? clientSpan : null;
  // סוכן, שם ותקופה ולא יותר ("סוכן 23 מאוגוסט", "עמית רוזן 2025"): גם זה דוח, החשבוניות
  const dated = Boolean(scan.period || yearNum);
  if (at < 0 && (!span || (!sales && !docs.length && !dated))) return null;
  if (at >= 0 && !sales && !docs.length && !dated && !marks.includes("shipped") && !SAID_REPORT.test(` ${toks.join(" ")} `) && !toks.includes("לפי")) return null;

  const nameAt = new Set<number>();
  const words: string[] = [];
  if (at >= 0 && !span) {
    for (let i = at + 1; i < toks.length && words.length < 3; i++) {
      const t = toks[i]!;
      // "סוכנת מספר 21"
      if (/^ה?מספר$/.test(t) && /^\d{1,3}$/.test(toks[i + 1] ?? "") && !words.length) continue;
      if (t === "{num}" && !yearNum) {
        words.push(scan.num!);
        nameAt.add(i);
      }
      if (t.startsWith("{") || marks[i] !== null || SALES_WORD.test(t) || linkAt(toks, i)) break;
      words.push(t);
      nameAt.add(i);
    }
    // "מכירות דנה הסוכנת": השם צמוד לפני המילה
    const before = at > 0 ? toks[at - 1]! : "";
    if (!words.length && marks[at - 1] === null && !linkAt(toks, at - 1) && !SALES_WORD.test(before)) {
      words.push(before);
      nameAt.add(at - 1);
    }
  }
  const explained = (t: string, i: number) => i === at || nameAt.has(i) || t === "{customer}" || (t === "{num}" && yearNum) || SALES_WORD.test(t) || linkAt(toks, i) || AGENT_QUIET.has(marks[i] ?? null);
  if (!toks.every(explained)) return null;

  const one = span?.hits.length === 1 ? agents?.accounts[span.hits[0]!] : null;
  const name = span ? (one?.name ?? span.said) : words.join(" ");
  const group = docs[0] ?? (marks.includes("shipped") ? "notes" : "invoices");
  const said = PERIOD_MODIFIER.test(scan.shape) ? null : (scan.period ?? (yearNum ? { from: `${yearNum}-01-01`, to: `${yearNum}-12-31` } : { from: `${today.slice(0, 4)}-01-01`, to: today }));
  const period = said ? cleanIntent({ report: "docs", ...said }, today) : null;
  if (period?.report === "unclear") return { message: period.explanation };
  const dates = period?.from && period.to ? { from: period.from, to: period.to } : null;
  const when = dates ? ` · ${dm(dates.from)}–${dm(dates.to)}` : "";
  const others = docs.slice(1).map((g) => DOC_GROUPS[g].label).join(" ו");
  const report = {
    search: { v: "agentSales", ...(one && !one.key.startsWith("?") ? { agent: one.key } : name ? { name } : {}), group, ...(dates ?? {}) },
    explanation: `${name ? `${DOC_GROUPS[group].label} של הסוכן ${name}` : "דוח לפי סוכן: בחרו סוכן"}${when}${others ? ` · ${others} בכפתור שמעל הדוח` : ""}`,
  };
  if (!asCustomer || !customers) return report;
  // אותו שם גם ברשימת הלקוחות: שואלים. ללקוח — אותם מסמכים ואותה תקופה, בדוח לפי תאריכים שלו
  const client = asCustomer.hits.length === 1 ? customers.accounts[asCustomer.hits[0]!]! : null;
  const customerSide: AgentChoice["options"][number] = client
    ? { label: `הלקוח ${client.name}`, search: { v: "reports", group, from: dates?.from ?? `${today.slice(0, 4)}-01-01`, to: dates?.to ?? today, key: client.key }, explanation: `${DOC_GROUPS[group].label} של ${client.name}${when}` }
    : { label: `לקוחות בשם ${asCustomer.said}`, search: { v: "search", q: asCustomer.said, all: "1" }, explanation: `חיפוש: ${asCustomer.said}` };
  return { ask: `"${span!.said}" הוא גם סוכן וגם לקוח. למי התכוונתם?`, options: [{ label: `הסוכן ${name}`, ...report }, customerSide] };
}

/** הסוכנים שמתאימים למה שנאמר: מילים שלמות כמו אצל לקוח, או מספר הסוכן */
export function matchAgents<T extends { no: number; name: string }>(said: string, agents: T[]): T[] {
  const s = said.trim();
  return /^\d+$/.test(s) ? agents.filter((a) => a.no === Number(s)) : matchingAccounts(s, agents);
}

/** כל מילה בערך נאמרה, גם עם אות שימוש, מילה שנחתכה ("דנ א") או שגיאה אחת: ה־AI לא משלים ולא ממציא */
function saidIn(value: string, text: string): boolean {
  const said = normalize(text);
  const all = collapse(said.replace(/\s+/g, ""));
  const wanted = nameWords(normalize(value));
  // מילה שכבר נאמרה לא מכסה עוד מילה בשגיאה: "קולה" לא מספיק ל"קוקה קולה"
  const toks = said.split(" ").map(collapse).filter((t) => !wanted.includes(t));
  return wanted.length > 0 && wanted.every((w) => all.includes(w) || (w.length >= 4 && toks.some((t) => oneEdit(t, w))));
}

const TAB_WORDS: Partial<Record<IntentTab, WordClass[]>> = { debt: ["debt", "paid"], items: ["buys", "item"], notes: ["notes", "shipped"], invoices: ["invoices"] };

/**
 * תשובה של AI (או תבנית שנלמדה ממנו) היא הצעה: כל שדה נבדק מול המילים שנאמרו. הבדיקה בקוד, כי מודל טועה לפעמים בכל מה שאפשר לחשב.
 * לקוח וערך חיפוש חייבים להיאמר; תקופה — מה שהמילים אומרות, ובלי מילים אין תקופה; דוח — רק אם יש מילה שמבקשת אותו. מה שלא עובר: הודעה, ולא דוח לא נכון.
 */
export function vetAnswer(answer: HashIntent, text: string, today: string, gaz?: Gazetteer | null): HashIntent {
  if (answer.report === "unclear") return answer;
  const { span, scan, toks, marks } = readRequest(text, today, gaz, answer.customer);
  const said = (classes: WordClass[]) => classes.some((c) => marks.includes(c));
  const refuse = (message: string) => make({ report: "unclear", explanation: message }, today);
  const search = (query: string) => make({ report: "search", query }, today);
  const lookup = scan.code ?? scan.num;
  // לקוח מהרשימה נאמר, וה־AI פתח דוח של כולם: הדוח של הלקוח הזה
  const named = span && (span.whole || span.used >= 2) ? span.said : null;
  const customer = answer.customer?.trim() || (answer.report === "docs" || answer.report === "debts" ? named : null);
  const tokens = new Set(readSpoken(normalize(text)).split(" "));

  if (customer && looksLikeAccountKey(customer)) {
    // מספר הוא לקוח רק אם הוא ברשימה, או שנאמר שהוא לקוח. אחרת: "מה יש בחשבו נית 40655" פתח כרטיס ריק
    const isAccount = gaz?.accounts.some((a) => a.key === customer) || (scan.num === customer && ((scan.numIsCustomer && !scan.numAfterOf) || marks.includes("debt")));
    if (!isAccount) return tokens.has(customer) ? search(customer) : refuse(NO_REPORT.number);
  } else if (customer && !saidIn(customer, text)) {
    return refuse(NO_REPORT.none);
  }

  // הוזמן מול סופק: לקוח שנאמר, בלי פריט, ומילה של מה שנשאר או פתוח. "יתרה לאספקה של X" בלי מק״ט הוא זה, גם אם ה־AI בחר אחר
  const left = toks.some((t) => LEFT_WORD.test(t)) || marks.includes("balance") || marks.includes("open");
  if (answer.report === "supply" || (marks.includes("balance") && !lookup && customer)) {
    const debt = marks.includes("debt") || marks.includes("paid") || MONEY.test(` ${toks.join(" ")} `);
    return customer && !lookup && left && !debt ? make({ report: "supply", customer }, today) : refuse(NO_REPORT.none);
  }
  // "יתרה לאספקה" במילים: הדוח הזה, גם אם ה־AI בחר אחר. בלי מק״ט אין על מה לחשב
  if (marks.includes("balance") || answer.report === "balance") {
    const asked = answer.item?.trim();
    const item = asked && (saidIn(asked, text) || saidIn(asked, readSpoken(normalize(text)))) ? asked : lookup;
    return item ? make({ report: "balance", item, customer: customer || null }, today) : refuse(NO_REPORT.balance);
  }
  switch (answer.report) {
    case "item": {
      const asked = answer.item?.trim();
      const item = asked && (saidIn(asked, text) || saidIn(asked, readSpoken(normalize(text)))) ? asked : lookup;
      if (!item) return refuse(NO_REPORT.number);
      // דוח הפריט הוא ההזמנות שלו. "תעודות של פריט X" — אין כזה: מחפשים את הקוד
      return said(["notes", "shipped", "invoices", "credits", "returns", "quotes"]) ? search(item) : make({ report: "item", item }, today);
    }
    case "search": {
      const query = (answer.query ?? customer ?? answer.item ?? "").trim();
      if (/\d/.test(query) && tokens.has(query)) return search(query);
      if (lookup) return search(lookup);
      if (/\d/.test(query)) return refuse(NO_REPORT.number);
      const queryWords = query.split(" ");
      if (!query || queryWords.length > MAX_NAME_WORDS || !saidIn(query, text) || readWords(queryWords).some((m) => m && m !== "slot" && REPORT_CLASSES.has(m))) return refuse(NO_REPORT.none);
      return search(query);
    }
    case "debts":
      if (customer) break;
      return marks.includes("debt") || MONEY.test(` ${toks.join(" ")} `) ? make({ report: "debts" }, today) : refuse(NO_REPORT.none);
    case "customers": {
      if (named) return refuse(NO_REPORT.none);
      // "מי הלקוחות בפיגור": כמו בטבלת ההחלטה, חוב קודם
      if (marks.includes("debt")) return make({ report: "debts" }, today);
      // "הלקוחות של ניב", "לקוחות בצפון": מילה אחרי הלקוחות שמצמצמת אותם — אין דוח כזה
      const at = marks.indexOf("customers");
      if (at < 0 || marks.slice(at + 1).includes(null)) return refuse(NO_REPORT.none);
      return make({ report: "customers" }, today);
    }
    default:
      break;
  }

  // docs או customer. התקופה: מה שהמילים אומרות. מילה שמשנה תאריך ("עד אוקטובר", "סוף ספטמבר"), או מילת זמן בלי כלל: רק אז התאריכים של ה־AI
  const reworded = PERIOD_MODIFIER.test(scan.shape) || toks.some((t, i) => marks[i] === null && (TIME_WORD.test(t) || TIME_TYPO.some((w) => oneEdit(t, w))));
  const monthNumber = scan.num && !toks.includes("מספר") ? MONTH_NUMBER.exec(scan.num) : null;
  const numberPeriod: Period | null =
    scan.num && /^20\d\d$/.test(scan.num) && PLURAL_DOCS.test(scan.words) ? { from: `${scan.num}-01-01`, to: `${scan.num}-12-31` }
    : monthNumber ? { from: ymd(fullYear(monthNumber[2]!), Number(monthNumber[1]), 1), to: ymd(fullYear(monthNumber[2]!), Number(monthNumber[1]), lastDay(fullYear(monthNumber[2]!), Number(monthNumber[1]))) }
    : null;
  const period = reworded ? (answer.from || answer.to ? { from: answer.from, to: answer.to } : null) : (scan.period ?? numberPeriod);
  // דוח של סוכן: הצעה של ה־AI, כמו כל דוח. צריך שייאמרו המילה סוכן או שם, ושום דוח אחר. המסך מריץ רק סוכן שקיים ברשימה, והשרת בודק שזה הבעלים
  if (answer.report === "agent") {
    const otherAsk = marks.some((m) => m === "rank" || m === "debt" || m === "paid" || m === "item" || m === "balance" || m === "ref" || m === "customers" || m === "card");
    if (marks.includes("rank")) return refuse(NO_REPORT.rank);
    const listedCustomer = span && (span.whole || span.used >= 2 || span.marked);
    if (otherAsk || lookup || (!marks.includes("agent") && (!customer || listedCustomer))) return refuse(NO_REPORT.none);
    const docs = DOC_GROUP_IDS.filter((g) => marks.includes(g));
    return make({ report: "agent", group: docs.length === 1 ? docs[0]! : "invoices", customer: customer || null, ...(period ?? {}) }, today);
  }
  // אין דוח חוב לפי תקופה: אומרים את זה, ולא מדלגים בשקט
  const debtCard = () => {
    const card = make({ report: "customer", customer, tab: "debt" }, today);
    return period ? { ...card, explanation: `${card.explanation}. חוב הוא תמיד המצב היום, בלי תקופה` } : card;
  };
  // כמו בטבלת ההחלטה: חוב של לקוח קודם לכל מסמך
  if (customer && (marks.includes("debt") || marks.includes("paid") || MONEY.test(` ${toks.join(" ")} `))) return debtCard();
  // מסמך אחד בשמו במילים: הוא קובע, גם אם ה־AI בחר אחר. "חשבוניות שיצאו" הן חשבוניות. בלי שם של מסמך: "מה הם קונים" ו"מה פתוח" הן ההזמנות; "כמה מכרנו החודש" — אין דוח כזה
  const nounReturn = RETURN_NOUN.test(` ${toks.join(" ")} `);
  const docsSaid = DOC_GROUP_IDS.filter((g) => marks.includes(g) && (g !== "returns" || nounReturn));
  const verbs: DocGroup[] = docsSaid.length ? [] : [...(marks.includes("shipped") ? (["notes"] as const) : []), ...(marks.includes("returns") ? (["returns"] as const) : [])];
  const only: DocGroup | null = docsSaid.length === 1 ? docsSaid[0]! : verbs.length === 1 ? verbs[0]! : null;
  let group: DocGroup | null = answer.report === "docs" ? (answer.group ?? "notes") : null;

  if (answer.report === "customer") {
    let tab = answer.tab ?? "orders";
    // הכרטיס הכללי, כשהמילים מבקשות משהו מסוים
    if (tab === "orders" && only && only !== "orders") {
      if (TAB_OF[only]) tab = TAB_OF[only]!;
      else group = only;
    } else if (tab === "orders" && !only && !marks.includes("open") && marks.includes("buys")) tab = "items";
    if (!group) {
      const needs = TAB_WORDS[tab];
      if (needs && !said(needs) && !(tab === "debt" && MONEY.test(` ${toks.join(" ")} `))) return refuse(NO_REPORT.none);
      if (tab === "debt") return debtCard();
      if (!period) return make({ report: "customer", customer, tab }, today);
      group = tab === "notes" || tab === "invoices" ? tab : "orders";
    }
  }
  // "הזמנות מבוטלות", "תעודות לאילת": מילה שלא הובנה מיד אחרי המסמך מצמצמת אותו, ואין דוח כזה. מילת קישור ("ואני כבר בדרך") היא משפט חדש
  if (!customer && marks.some((m, i) => (docsSaid.includes(m as DocGroup) || m === "shipped" || /^ש?נכנס(?:ו|ה)?$/.test(toks[i]!)) && marks[i + 1] === null && !/^ו/.test(toks[i + 1]!) && !/^[מלב]ה/.test(toks[i + 1]!) && !TIME_WORD.test(toks[i + 1]!))) return refuse(NO_REPORT.none);
  if (only) group = only;
  else if (docsSaid.length || verbs.length ? !group || ![...docsSaid, ...verbs].includes(group) : group !== "orders" || !(marks.includes("open") || (customer && marks.includes("buys")))) return refuse(NO_REPORT.none);
  if (!group) return refuse(NO_REPORT.none);
  if (customer && !period) {
    const tab = group === "orders" && !marks.includes("orders") && !marks.includes("open") && marks.includes("buys") ? "items" : TAB_OF[group];
    return tab ? make({ report: "customer", customer, tab }, today) : make({ report: "docs", group, customer, from: `${today.slice(0, 4)}-01-01`, to: today }, today);
  }
  const wide = group === "orders" && marks.includes("open");
  const docs = make({ report: "docs", group, customer, ...(period ?? (wide ? { from: addDays(today, -365), to: today } : {})) }, today);
  return wide && docs.report === "docs" ? { ...docs, openOnly: true, explanation: `הזמנות פתוחות${customer ? ` של ${customer}` : ""}` } : docs;
}

/** רק דוח שנפתח ישר, בלי לבחור לקוח */
export function quickTarget(text: string, today: string, gaz?: Gazetteer | null): IntentTarget | null {
  const answer = quickAnswer(text, today, gaz);
  return answer?.kind === "open" ? { search: answer.target, explanation: answer.explanation } : null;
}

/**
 * מי מהלקוחות באמת מתאים לשם שנאמר. החיפוש ב־SQL ובחשבשבת הוא תת־מחרוזת: "שמע" תופס את "שמעון", "אחי" את "אחים" — ולקוח לא נכון
 * נפתח בלי לשאול. כאן: כל מילה שנאמרה מתחילה מילה בשם (גם אחרי ה/ו/ב/ל, "כרמל" ב"הכרמל"), ומילה קצרה — רק מילה שלמה.
 */
export function matchingAccounts<T extends { name: string }>(said: string, accounts: T[]): T[] {
  const split = (s: string) => s.toLowerCase().split(/[\s"'׳״.,()/\\–-]+/).filter(Boolean);
  const wanted = split(said);
  if (!wanted.length) return [];
  return accounts.filter((a) => {
    const parts = split(a.name).flatMap((w) => (/^[הובל]\S{2,}/.test(w) ? [w, w.slice(1)] : [w]));
    return wanted.every((w) => parts.some((p) => p === w || (w.length >= 4 && p.startsWith(w))));
  });
}

/** שם הלקוח כמו שנאמר, ובלי מילת יחס בתחילתו ("למאפיית הכרמל", "על אריזות הגליל"). כמו שנאמר — קודם: "לירן", "אל על". ב/מ רק בשם של כמה מילים */
export function customerVariants(name: string): string[] {
  const n = name.trim();
  const first = n.split(/\s+/)[0]!;
  // בדיבור ראשי תיבות נחתכים: "דנ א - השרון" הוא רמב"ם. חשבשבת מחפשת רצף תווים מדויק
  const acronym = n.replace(/(^|\s)(\S{2,})\s(\S)(?=\s|$)/, '$1$2"$3');
  if (acronym !== n) return [n, acronym];
  if (PREP.has(first) && first !== n) return [n, n.slice(first.length).trim()];
  if (/^ל\S{3,}/.test(n) || /^[במ]\S{3,}\s/.test(n)) return [n, n.slice(1)];
  return [n];
}

export type IntentTemplate = { template: string; report: IntentReport; group: DocGroup | null; tab: IntentTab | null };

const MAX_TEMPLATE_WORDS = 7;
const NUMBER_WORD = /^[במל]?(?:אחד|אחת|שתיים|שניים|שלוש|שלושה|ארבע|ארבעה|חמש|חמישה|שש|שישה|שבע|שבעה|שמונה|תשע|תשעה|עשר|עשרה|עשרים|שלושים|אלף|מאה)$/;
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** תבנית צריכה לפחות מילה קבועה אחת שאינה מילת שאלה — אחרת "מה {customer}" היה תופס כל משפט */
const hasFixedWord = (template: string) => template.split(" ").some((t) => !SLOT.test(t) && !isQuestion(t) && t.length > 1);

/**
 * אחרי תשובה של AI: התבנית מהבקשה, כשהתאריך, הלקוח, הפריט והמספר הם משתנים. null — אי אפשר ללמוד ממנה בבטחה
 * (ה־AI הבין טווח שאחר כך לא נחשב אותו דבר, תיקן שם לקוח, או לא הבין את הבקשה), וה־AI יישאל שוב בפעם הבאה.
 */
export function learnTemplate(text: string, intent: HashIntent, today: string, gaz?: Gazetteer | null): IntentTemplate | null {
  // דוח של סוכן לא נלמד: תבנית לא תפתח אותו, והשם בתוכה הוא של אדם
  if (intent.report === "unclear" || intent.report === "agent") return null;
  // תיקון באמצע משפט הוא משפט חד־פעמי
  if (CORRECTION.test(text)) return null;
  const scan = scanRequest(text, today);
  if (PERIOD_MODIFIER.test(scan.shape)) return null;
  // דוח תאריכים של לקוח בלי תקופה במילים: תבנית כזאת הייתה פותחת את החודש הנוכחי בלבד לכל לקוח
  if (intent.report === "docs" && intent.customer && !scan.period) return null;
  if (intent.from || intent.to) {
    const want = cleanIntent(scan.period ?? { from: monthStart(today), to: today }, today);
    if (intent.from !== want.from || intent.to !== want.to) return null;
  }
  const code = scan.code?.toLowerCase() ?? "";
  const num = scan.num ?? "";
  if (intent.item && intent.item.toLowerCase() !== code && intent.item !== num) return null;
  // הערכים האמיתיים חוזרים לטקסט, כי שם לקוח יכול להכיל מספר או קוד; מה שלא נתפס חוזר להיות משתנה
  let shape = scan.shape.replace("{item}", code).replace("{num}", num);
  const slot = (value: string, name: string): boolean => {
    const at = new RegExp(`(^|\\s)[בלמ]?${escapeRe(normalize(value).toLowerCase())}(?=\\s|$)`);
    if (!at.test(shape)) return false;
    shape = shape.replace(at, `$1{${name}}`);
    return true;
  };
  if (intent.customer && !slot(intent.customer, "customer")) return null;
  if (intent.query && intent.query.toLowerCase() !== code && intent.query !== num && !slot(intent.query, "query")) return null;
  const template = shape
    .split(" ")
    .map((t) => (code && t === code ? "{item}" : num && t === num ? "{num}" : t))
    .join(" ");
  // משפט ארוך חד־פעמי לא יחזור על עצמו: לא שומרים אותו
  const fixedWords = template.split(" ").filter((t) => !SLOT.test(t));
  // שלילה שנשארה בתבנית ("החזרות {customer} לא {period}") היא בדרך כלל חתיכה משם, או משנה את המשמעות
  if (fixedWords.length > MAX_TEMPLATE_WORDS || fixedWords.some((t) => /\d/.test(t) || TIME_WORD.test(t) || NUMBER_WORD.test(t) || /^(?:לא|אין|ללא|בלי)$/.test(t))) return null;
  // אף פעם לא שם של לקוח בתבנית: מילה עם מקף, או מילה מהרשימה שאינה במילון
  if (fixedWords.some((t) => /[-–]/.test(t.replace(/^-+$/, "")) || (!classify(t, false) && [t, ...stems(t)].some((w) => gaz?.byWord.has(collapse(w)))))) return null;
  return hasFixedWord(template) ? { template, report: intent.report, group: intent.group, tab: intent.tab } : null;
}

/** בקשה בצורה שכבר נלמדה. הכי ספציפית קודם (הכי הרבה טקסט קבוע) */
export function matchTemplates(text: string, today: string, templates: IntentTemplate[], gaz?: Gazetteer | null): { intent: HashIntent; template: string; accounts: GazAccount[] | null } | null {
  // גם כאן הלקוח מהרשימה קודם: שם שלם, גם כשיש בו מילת קישור ("צבעים של בוקר", "כל פקק")
  const said = normalize(text).split(" ");
  const span = gaz ? findCustomerSpan(said, gaz) : null;
  const scan = scanRequest(span ? [...said.slice(0, span.at), "{customer}", ...said.slice(span.end)].join(" ") : text, today);
  // מילה שמשנה את התאריך: תבנית נותנת רק את התקופה עצמה ("מהראשון בחודש שעבר ועד העשרים" הפך לכל החודש)
  if (PERIOD_MODIFIER.test(scan.shape)) return null;
  const fixed = (t: IntentTemplate) => t.template.split(" ").filter((w) => !SLOT.test(w)).join("").length;
  for (const t of [...templates].sort((a, b) => fixed(b) - fixed(a))) {
    const names: string[] = [];
    const pattern = t.template
      .split(/(\{customer\}|\{query\})/)
      .map((part) => {
        if (part !== "{customer}" && part !== "{query}") return escapeRe(part);
        names.push(part.slice(1, -1));
        return "(.+?)";
      })
      .join("");
    const m = new RegExp(`^${pattern}$`).exec(scan.shape);
    if (!m) continue;
    const got = (name: string) => {
      const at = names.indexOf(name);
      return at < 0 ? null : m[at + 1]!;
    };
    const captured = [got("customer"), got("query")].filter((v): v is string => v !== null);
    // תאריך שנתפס בתוך שם הלקוח: הצורה אחרת ("מה פתוח אצל X החודש" מול "מה פתוח אצל X")
    if (captured.some((v) => v.includes("{period}"))) continue;
    const value = (v: string | null) => (v === null ? null : v.replace("{customer}", span?.said ?? "").replace("{num}", scan.num ?? "").replace("{item}", scan.code ?? ""));
    const lookup = scan.code ?? scan.num;
    const intent = make(
      {
        report: t.report,
        group: t.group,
        tab: t.tab,
        customer: value(got("customer")),
        item: t.report === "item" || t.report === "balance" ? lookup : null,
        query: t.report === "search" ? (value(got("query")) ?? lookup) : null,
        from: scan.period?.from ?? null,
        to: scan.period?.to ?? null,
      },
      today,
    );
    // לקוח מהרשימה רק כשהוא כל מה שהמשבצת תפסה. "ההזמנות {customer}" על "ההזמנות הישנות של X" — השם כולו ייבדק, ואם אין כזה: AI
    return { intent, template: t.template, accounts: span && got("customer") === "{customer}" ? span.hits.map((i) => gaz!.accounts[i]!) : null };
  }
  return null;
}
