/**
 * האינדקס המילולי של בקשת חומר עזר (בעלים 3.11.2026, "חצ חום ארוך 615/715": "ליצור אינדקס שיעזור לך בחיפוש מהיר",
 * "בהזמנת חצ הפורמט דיי קבוע", "להשתמש פחות ופחות ב AI"). שם של פריט בחשבשבת ומה שהעובד כתב נקראים באותם כללים למאפיינים:
 * מידות, כיוון גל, צבע, גימור, גל, משפחה, רוחב וקודים. "חצ חום ארוך 615/715" ו־'ח"צ איפלוט חום - במידה: 61.5x71.5 - כיוון: ארוך' נפגשים במאפיינים,
 * כך שההתאמה הזו עובדת בלי AI ובלי מסד. פרוטוקול השיפור: docs/gold-app/material-lookup-protocol.md.
 *
 * שלוש רמות, כי תשובה "בטוחה" ושגויה יוצאת במייל בלי שאף אחד מסתכל:
 * sure: ראיה סגורה (שם מלא, קוד שלם, מידה מלאה, רוחב), כל מה שנכתב נמצא בפריט, וכל מאפיין של הפריט נכתב. מילים לבדן לא: שם של פריט לא אומר מה עוד קיים בעולם.
 * lead: הצעה לבדיקה, בלי AI. אדם מאשר פעם אחת, וזה נעול.
 * strong: יש ראיה אבל כמה מוצרים מתאימים, ו־AI לא יכריע: ארוך או קצר רק העובד יודע.
 */
import type { MaterialMatch, PurchasedItem } from "./material-match";

/** כמה נשאר ל־AI: 30 הימים האחרונים. בקשה נספרת פעם אחת, לפי האיתור האחרון שלה */
/** accurate: האיתור הראשון אמר "זוהה" ואדם לא תיקן (בעלים 30.11: מספר הדיוק במסך המנהל) */
export type LookupStats = { days: number; total: number; noAi: number; withAi: number; missed: number; corrected: number; accurate: number };

export type MaterialSpec = {
  /** מידות במ"מ, ממוינות: אותו גיליון בכל כתיב ובכל סדר */
  sizes: number[][];
  /** בהקלדה, צלע אחת של גיליון במ"מ: "חצ חום 41.5" */
  sides: number[];
  /** הצלע נכתבה כמספר שלם: אולי כמות ("חצ חום 825"), ולכן לא יותר מהצעה */
  softSide: boolean;
  /** רוחב גליל במ"מ: "710 ממ", "715X", TMB331-710K, 710x2000. בפריט רק מה שהוא באמת גליל */
  widths: number[];
  direction: string;
  colors: string[];
  finish: string[];
  flute: string;
  /** נכתבו שני גלים: "E או B" */
  bothFlutes: boolean;
  family: string;
  /** מה שנכתב אחרי "לא": "לא ה-B", "לא למינטור" */
  not: string[];
  /** ספק של מי שכתב ("לא יודע", "או", "במקום"), מספר בקשות בשורה, או מה שלא הצלחנו להסביר: לעולם לא "בטוח" */
  hedged: boolean;
  /** קודים: 4 תווים ומעלה עם ספרה. בהקלדה הקוד כולו: TMD345-650K הוא לא TMD345-480K */
  codes: string[];
  /** קוד שחייב להיות על הפריט: יש בו אות. W-0625 הוא לא A-0625 */
  required: string[];
  /** בפריט, חלקי הקוד: TMB329-710K הוא גם TMB329. זו הצעה, לא תשובה */
  parts: string[];
  /** מילים, אחרי איחוד כתיב */
  words: string[];
  /** בהקלדה, מילים מהסיפור שבסוף הטקסט: רק מחזקות הצעה ("בלנקט של וולקן זניט") */
  story: string[];
  /** מספרים קצרים, אותיות בודדות ומספרים עם יחידה: "פיצה 36", "348 גרם", "3X". ראיה חלשה */
  nums: string[];
  /** מספר עם יחידה לפי סוג: weight:350, dim:400. 300 גרם הוא לא הפריט של 350 גרם */
  units: string[];
  /** בהקלדה, מה שנכתב בלי יחידה וחייב להיות בפריט: "דו צדדי 25", "0.3", "A0", "C" */
  plain: string[];
};

const NUM = String.raw`\d+(?:[.,]\d+)?`;

/**
 * ח"צ, ח״צ, ק"ג: גרש וגרשיים בתוך מילה בעברית לא מפרידים. הכל באותיות גדולות. "מגע רך" ו"סופט טאץ" הם אותו דבר, ובשמות של פריטים יש את שניהם. "אות הזהב" בשם של קרטון הוא אנחנו, לא צבע, וגם "הדפסה בצבע שחור" לא צבע הקרטון.
 * "61.5 ס"מ על 101.5 ס"מ": היחידה בין המספרים יוצאת. "3X 190/330/510": סוג הקרטון, לא צלע. "אורך 60 רוחב 50 גובה 52" הוא מידה. "תוך זמן קצר" הוא לא כיוון. "ב300 גרם", "ה-B", ".3": אותיות וסימנים שמודבקים למספר.
 */
function clean(text: string): string {
  return String(text ?? "")
    .normalize("NFKC")
    .replace(/(\p{Script=Hebrew})["״'׳`’”“„]+(?=\p{Script=Hebrew})/gu, "$1")
    .replace(/ח\.צ(?!\p{L})/gu, "חצ")
    .replace(/חד[\s-]+צדדי/g, "חצ")
    .replace(/אי[\s-]+פלוט/g, "איפלוט")
    .replace(/בי[\s-]+פלוט/g, "ביפלוט")
    .replace(/מגע\s+רך/g, "סופט טאץ")
    .replace(/אות\s+הזהב/g, " ")
    .replace(/רוז[\s-]*גולד/g, "רוזגולד")
    .replace(/(?:ב|ל|תוך\s+|בתוך\s+|בעוד\s+)?זמן\s+(?:קצר|ארוך)/g, " ")
    .replace(/מלאי\s+קצר|קצר\s+במלאי/g, " ")
    .replace(/(הדפסה\s+ב?צבע(?:\s+\d+)?)\s+[^\s\d]+/g, "$1 ")
    .replace(/(גל|כיוון)\s*:?\s*[בל]?רוחב/g, "$1 קצר")
    .replace(/(גל|כיוון)\s*:?\s*[בל]?אורך/g, "$1 ארוך")
    .replace(/(?<![\p{L}\p{N}])[בלמהו](?=\d)/gu, "")
    .replace(/(?<![\p{L}\p{N}])[הלמוש]-(?=\S)/gu, "")
    .replace(/(?<![\p{L}\p{N}.,])[.,](?=\d)/gu, "0.")
    .toUpperCase()
    .replace(/(\d)\s*(?:סמ|ממ|CM|MM)(?=\s*(?:[X×*/\\+]|על|כפול)\s*\d)/gu, "$1")
    .replace(/(?<![\d.,A-Z])\dX(?=\s+\d)/g, "$&,")
    .replace(/(\d)X\s*(?=מטר|ממ|MM)/g, "$1 ")
    .replace(new RegExp(String.raw`אורך\s+(${NUM})\s+רוחב\s+(${NUM})(?:\s+גובה\s+(${NUM}))?`, "g"), (_, a: string, b: string, h?: string) => [a, b, h].filter(Boolean).join("X"))
    .replace(new RegExp(String.raw`רוחב\s+(${NUM})\s+אורך\s+(${NUM})`, "g"), "$1X$2");
}

/** מילים וקודים. W-0725 ו"W 0725" הם גם קוד שלם, כי 0725 לבדו נמצא גם ב־A-0725. כך גם 9/42, שאין לו משמעות כשני מספרים */
const JOINED = /(?<![A-Z0-9])([A-Z]{1,3})[-\s]+(\d+)/g;
const tokensOf = (text: string): string[] => [
  ...text.split(/[^\p{L}\p{N}]+/u).filter(Boolean),
  ...[...text.matchAll(JOINED)].map((m) => `${m[1]}${m[2]}`),
  ...[...text.matchAll(/(?<![\d/.,])(\d{1,3})\/(\d{1,3})(?![\d/])/g)].map((m) => `${m[1]}/${m[2]}`),
];

const REGULAR: Record<string, string> = { ך: "כ", ם: "מ", ן: "נ", ף: "פ", ץ: "צ" };
/** סמרטוטי / סמרטוטים, משטחי / משטחים, סכין / סכינים: אותה מילה בלי הסיומת, ובלי אות סופית */
const stem = (w: string): string => {
  if (!/^\p{Script=Hebrew}+$/u.test(w)) return w;
  const cut = w.replace(/(ים|ות|י|ה)$/u, "");
  return (cut.length >= 3 ? cut : w).replace(/[ךםןףץ]/g, (ch) => REGULAR[ch]!);
};

/** אותה מילה בכתיב אחר */
const SAME: Record<string, string> = {
  לבנה: "לבן",
  לבנים: "לבן",
  WHITE: "לבן",
  חומה: "חום",
  חומים: "חום",
  BROWN: "חום",
  שחורה: "שחור",
  שחורים: "שחור",
  BLACK: "שחור",
  כחולה: "כחול",
  כחולים: "כחול",
  BLUE: "כחול",
  אדומה: "אדום",
  אדומים: "אדום",
  RED: "אדום",
  ירוקה: "ירוק",
  ירוקים: "ירוק",
  GREEN: "ירוק",
  צהובה: "צהוב",
  צהובים: "צהוב",
  YELLOW: "צהוב",
  ורודה: "ורוד",
  PINK: "ורוד",
  כתומה: "כהבעלים",
  ORANGE: "כהבעלים",
  סגולה: "סגול",
  VIOLET: "סגול",
  PURPLE: "סגול",
  אפורה: "אפור",
  GRAY: "אפור",
  GREY: "אפור",
  MAGENTA: "מגנטה",
  CYAN: "ציאן",
  SILVER: "כסף",
  GOLD: "זהב",
  מבריקה: "מבריק",
  מבריקים: "מבריק",
  גלוס: "מבריק",
  GLOSS: "מבריק",
  GLOSSY: "מבריק",
  מאט: "מט",
  MATT: "מט",
  MAT: "מט",
  למינ: "למינציה",
  ללמינציה: "למינציה",
  סטמפינג: "פויל",
  הטבעה: "פויל",
  רדידים: "פויל",
  לוחות: "לוח",
  פלטות: "פלטה",
  גלילי: "גליל",
  קרטונים: "קרטון",
  בלנקטים: "בלנקט",
  ארוכה: "ארוך",
  לאורך: "ארוך",
  קצרה: "קצר",
  לרוחב: "קצר",
  אפלוט: "איפלוט",
  איפלט: "איפלוט",
  אפלט: "איפלוט",
  בפלוט: "ביפלוט",
  ביפלט: "ביפלוט",
  בפלט: "ביפלוט",
  בי: "ביפלוט",
  ללא: "בלי",
  שקופה: "שקוף",
  שקופים: "שקוף",
  // צבעים בתעתיק. בשם של פריט הם כבר בעברית, אז הצליל לא יפגוש אותם
  פינק: "ורוד",
  בלו: "כחול",
  בלאק: "שחור",
  וייט: "לבן",
  וויט: "לבן",
  ווייט: "לבן",
  גרין: "ירוק",
  יילו: "צהוב",
  סילבר: "כסף",
  גולד: "זהב",
  מאגנטה: "מגנטה",
  סיאן: "ציאן",
  LIGHT: "לייט",
};

const COLORS = new Set(["חום", "לבן", "שחור", "כחול", "אדום", "ירוק", "צהוב", "ורוד", "כהבעלים", "סגול", "אפור", "מגנטה", "ציאן", "כסף", "זהב"]);
const FINISH = new Set(["מט", "מבריק", "שקוף", "סופט"]);
const FLUTE: Record<string, string> = { איפלוט: "E", E: "E", EF: "E", ביפלוט: "B", B: "B" };
const isHebrew = (w: string) => /\p{Script=Hebrew}/u.test(w);
/** מילה שאומרת מה החומר: "הלבן" הוא לבן, "בלבן" גם, ו"לא ה-B" שולל */
const isFeature = (t: string) => COLORS.has(t) || FINISH.has(t) || Boolean(FLUTE[t]) || t === "ארוך" || t === "קצר" || t === "חצ" || t === "לוח";
const canon = (t: string): string => {
  const same = SAME[t] ?? t;
  if (isFeature(same)) return same;
  const first = t[0];
  if (first === "ה" || first === "ב" || first === "ו") {
    const rest = SAME[t.slice(1)] ?? t.slice(1);
    // "הקצר" הוא כיוון. "בקצר" ו"לקצר" לא
    if (isFeature(rest) && (first === "ה" || COLORS.has(rest))) return rest;
  }
  return same;
};
/** מה שאומר שזה גיליון. "לוח" לבדו לא: יש לוחות דפוס. "B" לבד לא: יש "פוליאסטר B" */
const sheetLike = (kept: string[]) =>
  kept.includes("חצ") || kept.some((t) => FLUTE[t] && isHebrew(t)) || ((kept.includes("לוח") || kept.includes("ארוך") || kept.includes("קצר")) && kept.some((t) => COLORS.has(t) || FLUTE[t]));

/** מילים שלא מבדילות בין פריטים, ומילות שיחה של מי שמבקש */
const NOISE = new Set([
  ..."במידה מידה כיוון גל של לפקע פקע בפקע עבור עוד שעוד נפתחה יח ממ סמ מטר גר גרם גרמים ק קג קילו ליטר מיקרון מיק".split(" "),
  ..."נגמר נגמרו צריך צריכים חסר חסרים חסרה יש מישהו מי הזמין הזמנו שהזמנו להזמין תזמינו תביאו תביא דחוף בבקשה אנא אותו אותה זה זו אני לי לנו את ראה ראיתי הדבר הלקוח ביקש איזה".split(" "),
  ..."כמה מה נשאר נשארו מלאי במלאי מחסן במחסן רוחב ברוחב מיד מיידי היום מחר עכשיו תודה כמות".split(" "),
  ..."מרובע מרובעת מרובעים ריבוע ריבועי ריבועים המרובע".split(" "),
]);
/** ספק: מי שכתב לא החליט, או שיש כאן יותר מדבר אחד */
const HEDGE = new Set("אלא במקום תחליף תואם מקביל חלופי כדוגמת בדומה כדומה מלבד למעט חוץ או אולי בערך דומה כמו משהו גם וגם אחר אחרת אפשר אין שווה".split(" "));
const DOUBT = new Set(["יודע", "יודעת", "יודעים", "זוכר", "זוכרת", "זוכרים", "בטוח", "בטוחה", "ברור"]);
/** מה שבא בין "לא" לבין מה שהוא שולל */
const FILLER = new Set(["את", "ה", "גל", "צריך", "צריכים", "בצבע", "צבע"]);

const SEP = String.raw`\s*(?:[X×*/\\+]|על|כפול|ב-|ב(?=\s))\s*`;
/** הצלע השלישית רק בסימן, ולא לפני יחידה: "72x102 ב-300 גרם" הוא משקל, ו"70x100 על 5 משטחים" כמות */
const SIZE_OF = (third: boolean) =>
  new RegExp(
    String.raw`(?<![A-Z0-9.,])H?(${NUM})H?${SEP}H?(${NUM})H?${third ? String.raw`(?:\s*[X×*/\\]\s*H?(${NUM})H?(?!\s*(?:גר|גרם|גרמים|קג|ק|קילו|משטח|משטחים)(?!\p{L})))?` : ""}(?:\s*(?:CM|MM))?(?![A-Z0-9]|[.,]\d)`,
    "gu",
  );
const SIZE = SIZE_OF(true);
/** בגיליון שני מספרים הם המידה. השלישי הוא כמות: "615/715 × 1000" */
const SIZE_TWO = SIZE_OF(false);
/** בהקלדה בלבד: "615 715", "615-715", "615,715". בשם של פריט זה קוד (42636-1005) */
const LOOSE = /(?<![A-Z0-9.,-])(\d{3,4}|\d{2,3}[.,]\d)(?:\s*[\s-]\s*|,\s*)(\d{3,4}|\d{2,3}[.,]\d)(?![A-Z0-9.,-])/g;
/** בהקלדה: שלוש מידות בלי סימן ("510 360 270"), או שתיים עם נקודה ("41.5-81.5"). אלה לא קודים */
const BOX = /(?<![A-Z0-9.,-])(\d{3,4})\s+(\d{3,4})\s+(\d{3,4})(?![A-Z0-9.,-])/g;
const HALVES = /(?<![A-Z0-9.,-])(\d{2,3}[.,]\d)(?:\s*[\s-]\s*|,\s*)(\d{2,3}[.,]\d)(?![A-Z0-9.,-])/g;
const WIDTH = /(?<![\d.,])(\d{3,4})\s*X?\s*(?:ממ|MM)(?![\p{L}])/gu;
/** הרוחב בקוד של גליל: TMB331-710K, BPTM025S0710, PGCL100R0350. מספר אחר בקוד (T7-220, RI-670) הוא לא רוחב */
const WIDTH_IN_CODE = [/-(\d{3,4})K(?![A-Z0-9])/g, /[A-Z]\d{3,4}S0?(\d{3,4})(?=[A-Z]|(?![A-Z0-9]))/g, /[A-Z]\d{3}R0?(\d{3,4})(?![A-Z0-9])/g];
/** פריט שהוא גליל. "1420 מ"מ" של חגורה, "היקף 600 מ"מ" של רצועה או "אורך 1065 ממ" של ציפוי הם לא רוחב */
const ROLL_NAME = /למינ|פוליפרופילן|פוליאסטר|פויל|הטבעה|סטמפינג|רדיד|POLYNEX|ROLL|FILM/;
const NOT_WIDTH = /(?:קוטר|אורך|היקף)\s+\d+\s*(?:ממ|MM)/g;
/** בהקלדה, מספר אחד בגיליון: "חצ 82.5 חום", "חצ לבן 745" */
const ONE = /(?<![\p{L}\p{N}.,/-])(\d{2,4}(?:[.,]\d)?)(?![\p{L}\p{N}/-]|[.,]\d)/gu;
/** בהקלדה, מספר עם נקודה בגליל הוא רוחב בס"מ: "למינציה מט 63.5" */
const WIDTH_CM = /(?<![\p{L}\p{N}.,/-])(\d{2,3}[.,]\d)(?![\p{L}\p{N}/-]|[.,]\d)/gu;
/** בהקלדה, עובי בלי יחידה: "PP שחור 0.3 50x70" */
const THIN = /(?<![\p{L}\p{N}.,/-])(\d[.,]\d+)(?![\p{L}\p{N}/-]|[.,]\d)/gu;
/** מידה קטנה שאינה גיליון: "מגב 50X9.5" */
const SMALL = /(?<![A-Z0-9.,-])(\d+(?:[.,]\d+)?)X(\d+(?:[.,]\d+)?)(?![A-Z0-9])/g;
/** גרמז' כשהיחידה לא צמודה: "חום 441 C/F גר'", "קרטון חום C/F גר' 410", "גרם 300" */
const WEIGHT_APART = /(\d{2,4})\s+C[\\/]F\s+גר|(?:גר|גרם)'?\s+(\d{2,4})(?!\d)/g;
/**
 * 2000 מ', 1280 מ"מ, 31 ק"ג, 3K, 9 משטחים: מידה או כמות, לא קוד ולא רוחב. "דבק 2000" הוא לא הפריט שאורכו 2000 מטר.
 * K רק אחרי מספר קצר: 710K בסוף קוד הוא רוחב
 */
const MEASURE =
  /(?<![\p{L}\p{N}.,])(?:(\d+(?:[.,]\d+)?)\s*(מ|ממ|מטר|סמ|קג|ק|קילו|ג|גר|גרם|גרמים|ליטר|מק|מיק|מיקרון|KG|GR|G|L|LT|ML|UM|MM|CM|M|PCS|יח|יחידות|משטח|משטחים|גיליון|גיליונות|גליון|גליונות|דף|דפים|קרטונים|גלילים|גלילי|גלונים|חביות|דליים|שקים|חבילות)|(\d{1,2})(K))(?![\p{L}\p{N}])/gu;
/** מה שנמדד באותו דבר, מומר לאותה יחידה: 300 גרם ו־350 גרם הם שני פריטים, 2 מטר ו־150 ס"מ גם. כמויות (9 משטחים) לא כאן */
const UNIT_OF: Record<string, [string, number]> = {
  ג: ["weight", 1],
  גר: ["weight", 1],
  גרם: ["weight", 1],
  גרמים: ["weight", 1],
  GR: ["weight", 1],
  G: ["weight", 1],
  קג: ["weight", 1000],
  ק: ["weight", 1000],
  קילו: ["weight", 1000],
  KG: ["weight", 1000],
  K: ["weight", 1000],
  ליטר: ["vol", 1000],
  L: ["vol", 1000],
  LT: ["vol", 1000],
  ML: ["vol", 1],
  מק: ["dim", 0.001],
  מיק: ["dim", 0.001],
  מיקרון: ["dim", 0.001],
  UM: ["dim", 0.001],
  ממ: ["dim", 1],
  MM: ["dim", 1],
  סמ: ["dim", 10],
  CM: ["dim", 10],
  // מטר: אורך של גליל, אלא אם המספר קטן ("פינות קרטון 2 מטר")
  מ: ["run", 1],
  מטר: ["run", 1],
  M: ["run", 1],
};
const unitKey = (n: number, unit: string): string | null => {
  const of = UNIT_OF[unit];
  if (!of) return null;
  const [kind, factor] = of;
  if (kind === "run" && n < 10) return `dim:${Math.round(n * 1000)}`;
  return `${kind}:${Math.round(n * factor * 1000) / 1000}`;
};
/** עבודה: "לפקע 190443", "עבודה 245402" יוצא בכל מקום, גם בתחילת הטקסט */
const JOB = /(?:לפקע|בפקע|פקע|לעבודה|עבודה)\s*[:-]?\s*\d\S*/g;
/** מספר אחרי מילה של כמות: "נשארו 825", "צריך עוד 535", "כמות 350". לא "צריך 615/715" */
const COUNT = /(?:כמות|נשארו|נשאר|חסרים|חסר|צריך|צריכים|עוד|להזמין|תזמינו|תביאו)\s*:?\s*\d+(?:[.,]\d+)?(?![\d.,])(?!\s*(?:[X×*/\\+]|על|כפול|ב-|ב\s)\s*\d)(?!\s+\d)/g;
/** סיפור: מ"לפקע", "עבור", "ללקוח" עד סוף הפסוקית, בלי מספר בדרך: "ארוך 615/715 לפקע של בקבוקי זהב שעוד לא נפתחה". באמצע הטקסט זה לא סיפור אלא מילים שלא נמצאות בפריט. "של" לבדו לא: "של הלבן", "של פלסטיק" הם החומר */
const STORY = /(\S)\s+(?:לפקע|עבור|בשביל|ללקוח|להזמנה|לעבודה)(?=\s|$)[^,.?!\d]*(?=[,.?!]|$)/gu;
/** מה שאומר שזה החומר עצמו, ולא סיפור: "עבור מגשים חצ לבן", "עם הדפסה" */
const IN_STORY = /(?:^|\s)(?:חצ|לוח|לוחות|איפלוט|ביפלוט|קרטון|עם|בלי|ללא)(?=\s|$)/u;

function splitStory(text: string): { said: string; story: string } {
  const parts: string[] = [];
  const said = text
    .replace(JOB, " ")
    .replace(COUNT, " ")
    .replace(STORY, (whole, pre: string) => {
      const tail = whole.slice(pre.length);
      if (IN_STORY.test(tail)) return whole;
      parts.push(tail);
      return `${pre} `;
    });
  return { said, story: parts.join(" ") };
}

const num = (s: string) => Number(s.replace(",", "."));
const value = (s: string): number | null => (/^0\d/.test(s) ? null : num(s));

/** 15/11, 10/10/26, 15.11: תאריך, גם כשהמספרים היו יכולים להיות ס"מ או קוד */
const isDate = (whole: string) => {
  const t = whole.trim();
  const m = /^(\d{1,2})\/(\d{1,2})(?:\/\d{2,4})?$/.exec(t) ?? /^(\d{1,2})\.(\d{2})(?:\.\d{2,4})?$/.exec(t) ?? /^(\d{1,2})\.(\d{1,2})\.\d{2,4}$/.exec(t);
  return Boolean(m) && ((Number(m![1]) <= 31 && Number(m![2]) <= 12) || (Number(m![1]) <= 12 && Number(m![2]) <= 31));
};

/** למ"מ: הכל מתחת ל־200 = ס"מ ("61.5x71.5", "70x100"). "615 על 74.5": יחידות מעורבות. צלע מתחת ל־10 היא עובי, כמו שנכתב. מה שלא נראה כמו גיליון (3/11, 190443/2) לא מידה */
function sizeOf(parts: (number | null)[]): number[] | null {
  if (parts.some((n) => n === null || !Number.isFinite(n) || n <= 0)) return null;
  const nums = parts as number[];
  const big = nums.filter((n) => n >= 10);
  const mm = big.every((n) => n < 200) ? nums.map((n) => (n < 10 ? n : Math.round(n * 10))) : nums.map((n) => (n >= 30 && n < 200 && !Number.isInteger(n) ? n * 10 : Math.round(n * 100) / 100));
  const sides = mm.filter((n) => n >= 100);
  if (sides.length < 2 || mm.some((n) => n > 4000)) return null;
  return [...mm].sort((a, b) => a - b);
}

/** 710x2000, 0.715x2000, 360x1.280: רוחב ואורך של גליל, לא גיליון */
function rollOf(parts: (number | null)[]): { width: number; run: number } | null {
  if (parts.length !== 2 || parts.some((n) => n === null)) return null;
  const [a, b] = parts as [number, number];
  const thin = a < 2 ? a : b < 2 ? b : 0;
  const other = thin === a ? b : a;
  if (thin && other >= 100) return { width: Math.round(thin * 1000), run: other };
  const big = Math.max(a, b);
  const small = Math.min(a, b);
  return small >= 200 && big >= 2000 ? { width: small, run: big } : null;
}

/** המידות מהטקסט, וכל השאר בלעדיהן: "61.5x71.5" לא קוד, ו־615 ממנו לא רוחב. מה שלא נראה כמו גיליון נשאר (9/42) */
function pullSizes(text: string, re: RegExp, rolls: { width: number; run: number }[]): { rest: string; sizes: number[][] } {
  const sizes: number[][] = [];
  const rest = text.replace(re, (whole, ...groups: (string | number | undefined)[]) => {
    if (isDate(whole)) return whole;
    const parts = groups.slice(0, 3).filter((x): x is string => typeof x === "string").map(value);
    // "240/240 ס"מ": היחידה כתובה, אז לא מנחשים
    const offset = groups[groups.length - 2] as number;
    if (/^\s*סמ(?!\p{L})/u.test(text.slice(offset + whole.length)) && parts.some((n) => (n ?? 0) >= 200)) parts.forEach((n, i) => (parts[i] = n === null ? null : n * 10));
    const roll = rollOf(parts);
    if (roll) {
      rolls.push(roll);
      return " ";
    }
    const size = sizeOf(parts);
    if (!size) return whole;
    sizes.push(size);
    return " ";
  });
  return { rest, sizes };
}

/** המילים אחרי איחוד. "לא ה-B", "ולא למינטור", "בלי B" בנפרד. "לא יודע", "או", "במקום": ספק */
function readTokens(text: string): { kept: string[]; not: string[]; doubt: boolean } {
  const tokens = tokensOf(text).map(canon);
  const kept: string[] = [];
  const not: string[] = [];
  let doubt = false;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t === "בלי" && tokens[i + 1]) {
      // "בלי B" שולל. "בלי לוגו" הוא דבר אחד: "לוגו" לבדו הוא לא הפריט של "בלי לוגו"
      const n = tokens[++i]!;
      if (isFeature(n)) not.push(FLUTE[n] ?? n);
      else kept.push(`בלי ${stem(n)}`);
    } else if (t === "לא" || t === "ולא") {
      // "לא ה-B", "לא גל B", "לא צריך ארוך", "לא בצבע לבן". כל דבר אחר: "לא נשאר קצר" הוא לא "לא קצר"
      let next = i + 1;
      while (FILLER.has(tokens[next] ?? "")) next++;
      const n = tokens[next] ?? "";
      if (isFeature(n)) not.push(FLUTE[n] ?? n);
      else {
        // "לא יודע", וגם "לא למינטור": הפריט הזה יוצא, אבל מי שכתב עוד לא אמר מה כן
        doubt = true;
        if (!n || /\p{N}/u.test(n) || NOISE.has(n)) continue;
        if (!DOUBT.has(n)) not.push(stem(n));
      }
      i = next;
    } else if (HEDGE.has(t)) doubt = true;
    else kept.push(t);
  }
  return { kept, not, doubt };
}

const compact = (t: string) => t.replace(/[^A-Z0-9/]/g, "");
/** 715X, 480K, 2000X: מספר של רוחב או אורך, לא קוד */
const isMeasureToken = (t: string) => /^\d+[XK]$/.test(t);
/** הקודים שבטקסט: כל קוד כמו שנכתב. W-0725 הוא W0725. בפריט גם החלקים שלו (parts): TMB329-710K הוא גם TMB329 */
function codeTokens(text: string, typed: boolean): { codes: string[]; required: string[]; parts: string[]; joinedDigits: string[] } {
  const chunks = text
    .split(/\s+/)
    .map((t) => t.replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/g, ""))
    .filter((t) => /^[A-Z0-9][A-Z0-9\-_./]*$/.test(t) && /\d/.test(t) && !isDate(t) && !isMeasureToken(t));
  const whole = chunks.map(compact).filter((c) => c.length >= 4);
  const tokens = tokensOf(text).filter((t) => /\d/.test(t) && /^[A-Z0-9/]+$/.test(t) && !isDate(t) && !isMeasureToken(t));
  // "W 0625": הקוד השלם, והספרות לבדן לא קוד. "UV 540": המספר קצר, והוא נשאר מספר
  const joined = [...text.matchAll(JOINED)].filter((m) => m[2]!.length >= 4);
  const joinedCodes = joined.map((m) => `${m[1]}${m[2]}`);
  const slash = tokens.filter((t) => t.includes("/") && t.length >= 4);
  const codes = [...new Set([...whole.filter((c) => !joinedCodes.some((j) => j.endsWith(c))), ...joinedCodes, ...slash])];
  if (!typed) return { codes, required: [], parts: [...new Set(tokens.filter((t) => t.length >= 4))], joinedDigits: [] };
  return { codes, required: codes.filter((c) => /[A-Z]/.test(c)), parts: [], joinedDigits: joined.map((m) => m[2]!) };
}

const wordsOf = (list: string[]) => [...new Set(list.filter((t) => !/\p{N}/u.test(t) && t.length >= 2 && !NOISE.has(t)).map(stem))];

/** מה ששם של פריט, או מה שעובד כתב (typed), אומר על החומר */
export function readSpec(text: string, typed = false): MaterialSpec {
  const base = clean(text);
  const { said, story } = typed ? splitStory(base) : { said: base, story: "" };
  const sheetText = typed && sheetLike(readTokens(said).kept);
  const rolls: { width: number; run: number }[] = [];
  let c = said;
  let sizes: number[][] = [];
  for (const re of !typed ? [SIZE] : sheetText ? [SIZE_TWO, HALVES, LOOSE] : [SIZE, BOX, HALVES]) {
    if (sizes.length || rolls.length) break;
    ({ rest: c, sizes } = pullSizes(c, re, rolls));
  }
  const { kept, not, doubt } = readTokens(c);
  // גל שנכתב באות, גם אם הוא לא ברשימה: "גל C", "גל-C", "חצ C", "ב׳"
  const letters = kept.filter((t) => t.length === 1);
  const fluteLetter = /(?<!לא\s)(?<!\p{L})ה?גל(?:[\s:]+|-)([A-Zא-ת])['׳]?(?![\p{L}\p{N}])/u.exec(c)?.[1];
  const fluteMarks = [...(fluteLetter ? [fluteLetter] : []), ...(sheetText ? letters.filter((t) => /[A-Zב]/.test(t)) : [])].map((t) => (t === "ב" ? "B" : t === "א" ? "E" : t));
  const flutes = [...new Set([...kept.map((t) => FLUTE[t]).filter(Boolean), ...fluteMarks])];
  // "מה שלא הצלחנו להסביר": אות עברית בודדת, מילה צמודה למספר
  const unexplained = typed && (letters.some((t) => isHebrew(t) && t !== "ב") || kept.some((t) => isHebrew(t) && /\p{N}/u.test(t)));
  // סימן שאלה על מאפיין: "ארוך?"
  const asked = typed && [...said.matchAll(/(\S+)\s*\?/gu)].some((m) => isFeature(canon(m[1]!)));
  // "~635": בערך
  const approx = typed && /[~≈]/.test(said);
  const squareWord = kept.some((t) => /^ה?(מרובע|מרובעת|מרובעים|ריבוע|ריבועי|ריבועים)$/u.test(t));
  const notSquare = squareWord && sizes.some((s) => sheetOf(s)[0] !== sheetOf(s).at(-1));
  const bothWays = kept.includes("ארוך") && kept.includes("קצר");
  // "לאורך ה-61.5": הכיוון נאמר ביחס לצלע, ו"ארוך" בשם של פריט הוא משהו אחר
  const relative = /ל(?:אורך|רוחב)\s*-?\s*\d/.test(said);
  const widths = new Set<number>(rolls.map((r) => r.width));
  const roll = !typed && (ROLL_NAME.test(base) || rolls.length > 0 || WIDTH_IN_CODE.some((re) => new RegExp(re.source).test(base)));
  if (typed || roll) for (const m of c.replace(NOT_WIDTH, " ").matchAll(WIDTH)) widths.add(Number(m[1]));
  if (!typed) for (const re of WIDTH_IN_CODE) for (const m of c.matchAll(re)) widths.add(Number(m[1]));
  const units = new Set<string>(rolls.map((r) => `run:${r.run}`));
  const counted: string[] = [];
  let bare = c.replace(WEIGHT_APART, (_, a?: string, b?: string) => {
    const n = (a ?? b)!;
    units.add(`weight:${Number(n)}`);
    counted.push(String(Number(n)));
    return " ";
  });
  // היחידה לפני המספר: "קילו 350", "מיקרון 30"
  bare = bare.replace(/(?<![\p{L}\p{N}])(קילו|ליטר|מיקרון|מיק)\s+(\d+(?:[.,]\d+)?)(?![\p{L}\p{N}.,])/gu, (_, unit: string, n: string) => {
    units.add(unitKey(num(n), unit)!);
    counted.push(String(num(n)));
    return " ";
  });
  for (const m of bare.matchAll(MEASURE)) {
    const n = num((m[1] ?? m[3])!);
    const key = unitKey(n, (m[2] ?? m[4])!);
    if (key) {
      units.add(key);
      counted.push(String(n));
    }
  }
  bare = bare.replace(MEASURE, " ");
  // עובי שנכתב כחלק מהמידה הוא גם יחידה: 1.96*860*1060
  for (const s of sizes) {
    for (const t of s.filter((n) => n < 10)) {
      units.add(`dim:${t}`);
      counted.push(String(t));
    }
  }
  const plain = new Set<string>();
  for (const m of bare.matchAll(SMALL)) {
    const pair = `${num(m[1]!)}x${num(m[2]!)}`;
    counted.push(pair);
    if (typed) plain.add(pair);
  }
  bare = bare.replace(SMALL, " ");
  const sides = new Set<number>();
  let softSide = false;
  if (typed && sheetText) {
    // בגיליון מספר הוא צלע, לא רוחב. עם יחידה ("615 ממ") אין ספק שזו צלע
    if (!sizes.length && !rolls.length) {
      for (const u of [...units]) {
        const v = u.startsWith("dim:") ? Number(u.slice(4)) : 0;
        if (v >= 100) {
          sides.add(v);
          units.delete(u);
        }
      }
      bare = bare.replace(ONE, (whole, n: string) => {
        const v = num(n);
        const mm = v < 200 ? Math.round(v * 10) : v;
        if (mm < 300 || mm > 1300) return whole;
        sides.add(mm);
        if (!/[.,]/.test(n)) softSide = true;
        return " ";
      });
      // שתי צלעות הן מידה: "615 ו 745", "61.5 כפול 74.5". לבד אף אחת מהן לא מספיקה
      if (sides.size >= 2) {
        sizes = [[...sides].sort((a, b) => a - b)];
        sides.clear();
        softSide = false;
      } else if (sides.size === 1 && squareWord) {
        // "מרובע 71.5": שתי הצלעות
        const [s] = sides;
        sizes = [[s!, s!]];
        sides.clear();
        softSide = false;
      }
    }
  } else if (typed) {
    // "62 ס"מ", מספר עם נקודה: רוחב בס"מ. "רוחב 25": לא גליל, אבל גם לא הפריט של 19 מ"מ
    for (const u of units) if (u.startsWith("dim:") && Number(u.slice(4)) >= 100) widths.add(Number(u.slice(4)));
    bare = bare.replace(THIN, (_, n: string) => {
      plain.add(String(num(n)));
      return " ";
    });
    bare = bare.replace(WIDTH_CM, (whole, n: string) => {
      const mm = Math.round(num(n) * 10);
      if (mm < 100 || mm > 2000) return whole;
      widths.add(mm);
      return " ";
    });
    for (const m of bare.matchAll(/רוחב\s*(\d{1,2})(?!\d)/gu)) units.add(`dim:${Number(m[1])}`);
    // מספר של 3–4 ספרות לבדו יכול להיות רוחב ("למינציה מט 710"). 2000 ומעלה הוא אורך
    for (const t of tokensOf(bare)) if (/^[1-9]\d{2,3}$/.test(t) && Number(t) < 1700) widths.add(Number(t));
  }
  if (typed) {
    // עובי בכל דבר אחר: "PP שחור 0.3 50x70"
    bare = bare.replace(THIN, (_, n: string) => {
      plain.add(String(num(n)));
      return " ";
    });
  }
  const left = readTokens(bare).kept;
  const words = wordsOf(left);
  const { codes, required, parts, joinedDigits } = codeTokens(bare, typed);
  if (typed) {
    // "RH 1000": 1000 הוא חלק מהקוד
    for (const n of joinedDigits) widths.delete(Number(n));
    for (const t of left) {
      if (joinedDigits.includes(t)) continue;
      if (/^[1-9]\d{0,3}$/.test(t) || /^0\d{3}$/.test(t)) plain.add(t);
      // קוד קצר (A0, F3) ואות בודדת (C): גם הם צריכים להיות על הפריט. E ו־B הם גל
      else if ((/^[A-Z0-9]{2,3}$/.test(t) && /\d/.test(t) && /[A-Z]/.test(t)) || (/^[A-Z]$/.test(t) && !FLUTE[t])) plain.add(t);
    }
  }
  // מאפיין שנכתב רק בסיפור: אולי הוא החומר ("של גל קצר", "של הלבן"). הוא נקרא, ולא "בטוח"
  const tale = readTokens(story);
  const colors = [...new Set(kept.filter((t) => COLORS.has(t)))];
  const finish = [...new Set(kept.filter((t) => FINISH.has(t)))];
  const taleColors = colors.length ? [] : [...new Set(tale.kept.filter((t) => COLORS.has(t)))];
  const taleFinish = finish.length ? [] : [...new Set(tale.kept.filter((t) => FINISH.has(t)))];
  const taleFlutes = flutes.length ? [] : [...new Set(tale.kept.map((t) => FLUTE[t]).filter(Boolean))];
  const hasWay = kept.includes("ארוך") || kept.includes("קצר");
  const taleWay = hasWay ? [] : ["ארוך", "קצר"].filter((d) => tale.kept.includes(d));
  const taleNot = tale.not.filter((n) => isFeature(n));
  const promoted = taleColors.length + taleFinish.length + taleFlutes.length + taleWay.length + taleNot.length > 0;
  const allFlutes = [...flutes, ...taleFlutes];
  // פוליפרופילן "סופט טאץ' ... מט" הוא סופט טאץ, לא מט
  const allFinish = [...finish, ...taleFinish];
  return {
    sizes,
    sides: [...sides],
    softSide,
    widths: [...widths],
    direction: bothWays || relative ? "" : kept.includes("ארוך") ? "ארוך" : kept.includes("קצר") ? "קצר" : taleWay.length === 1 ? taleWay[0]! : not.includes("קצר") && !not.includes("ארוך") ? "ארוך" : not.includes("ארוך") && !not.includes("קצר") ? "קצר" : "",
    colors: [...colors, ...taleColors],
    finish: allFinish.includes("סופט") ? ["סופט"] : allFinish,
    flute: allFlutes.length === 1 ? allFlutes[0]! : !allFlutes.length && not.includes("E") ? "B" : "",
    bothFlutes: allFlutes.length > 1,
    family: kept.includes("חצ") ? "חצ" : kept.includes("לוח") && flutes.length ? "לוח" : "",
    not: [...new Set([...not, ...taleNot])],
    hedged: doubt || bothWays || relative || flutes.length > 1 || sizes.length > 1 || promoted || unexplained || asked || notSquare || approx,
    codes,
    required,
    parts,
    words,
    story: typed ? wordsOf(tale.kept).filter((w) => !words.includes(w)) : [],
    nums: [...new Set([...counted, ...left.filter((t) => (t.length <= 3 && /\p{N}/u.test(t)) || /^[A-Z]$/.test(t))])],
    units: [...units],
    plain: [...plain],
  };
}

/** צלע דקה (1.96, עובי של גומי) לא חלק מהגיליון: "860 על 1060" הוא גם 1.96*860*1060. עובי שנכתב נבדק בנפרד */
const sheetOf = (s: number[]) => s.filter((n) => n >= 10);
const sameSize = (a: number[], b: number[]) => {
  const [x, y] = [sheetOf(a), sheetOf(b)];
  return x.length === y.length && x.every((n, i) => n === y[i]);
};
/** גיליון קרוב, עד 10 מ"מ בכל צלע: אפשרות לבדיקה, אף פעם לא "זה הפריט" */
const nearSize = (a: number[], b: number[]) => {
  const [x, y] = [sheetOf(a), sheetOf(b)];
  return x.length === y.length && x.every((n, i) => Math.abs(n - y[i]!) <= 10);
};
const disjoint = (a: string[], b: string[]) => a.length > 0 && b.length > 0 && !a.some((x) => b.includes(x));

/** שני דברים שונים: חום מול לבן, ארוך מול קצר, ומה שנכתב "לא". מה שלא כתוב באחד מהם לא סותר */
function conflict(q: MaterialSpec, f: MaterialSpec): boolean {
  if (q.direction && f.direction && q.direction !== f.direction) return true;
  if (q.flute && f.flute && q.flute !== f.flute) return true;
  // בעלים 4.11: "E ברירת המחדל אלא אם אמרתי b". גיליון B לא עונה למי שלא כתב B. נכתבו שניהם: אדם מכריע
  if (!q.flute && !q.bothFlutes && f.family && f.flute === "B") return true;
  // כתוב ח"צ: מה שאינו ח"צ או לוח, גם אם המידה שלו זהה, הוא דבר אחר (PP במידה 50x70)
  if (q.family && q.family !== f.family) return true;
  if (q.not.some((n) => n === f.flute || n === f.direction || n === f.family || f.colors.includes(n) || f.finish.includes(n) || f.words.includes(n))) return true;
  return disjoint(q.colors, f.colors) || disjoint(q.finish, f.finish);
}

const nameKey = (name: string) => tokensOf(clean(name)).join(" ");
/** מק"ט או קוד שהוא באמת קוד. מק"ט שהוא מילה ("הדבקה", "ציפוי גליל") או קוד קצר (UV, PP, 294) לא: "לכה UV" הוא לא הפריט שהקוד שלו UV */
const codeLike = (k: string) => /\d/.test(k) && k.length >= 4;
/**
 * אותו מוצר בכמה מק"טים: 4 פעמים 'ח"צ איפלוט חום 71.5x101.5 קצר', או 101.5x59.5 ו־59.5x101.5 באותו כיוון. האחרון שהוזמן הוא התשובה.
 * עובי, גרמז', מספר נוסף או קוד אחר הם מוצר אחר.
 */
export const sameProduct = (name: string): string => {
  const s = readSpec(name);
  const codes = s.codes.map((c) => c.replace(/^\d{2}(?=[A-Z])/, "")).sort();
  if (s.sizes.length) return `${s.family}|${s.flute}|${s.direction}|${s.colors.join("+")}|${s.finish.join("+")}|${s.sizes.map((x) => sheetOf(x).join("x")).join("+")}|${s.words.join("+")}|${[...s.units].sort().join("+")}|${codes.join("+")}|${[...s.nums].sort().join("+")}`;
  // 06TMB329-720K ו־TMB329-720K באותו רוחב: אותו מוצר שנפתח פעמיים. קוטר 75 וקוטר 80 של אותו קוד לא
  const code = clean(name)
    .split(/\s+/)
    .find((t) => /[A-Z]/.test(t) && /\d/.test(t) && t.length >= 6);
  if (!code || !s.widths.length) return nameKey(name);
  const others = s.nums.filter((n) => /^\d{1,3}$/.test(n) && !s.widths.includes(Number(n)));
  return `code:${compact(code).replace(/^\d+/, "")}|${s.widths.join("+")}|${s.finish.join("+")}|${others.join("+")}`;
};
/** מילים שמופיעות ביותר פריטים מזה לא מכריעות */
const RARE = 3;

/** שם של פריט נקרא פעם אחת: אותם מאות שמות בכל איתור */
const itemSpecs = new Map<string, { f: MaterialSpec; product: string }>();
function readItem(name: string): { f: MaterialSpec; product: string } {
  const known = itemSpecs.get(name);
  if (known) return known;
  if (itemSpecs.size >= 5000) itemSpecs.clear();
  const read = { f: readSpec(name), product: sameProduct(name) };
  itemSpecs.set(name, read);
  return read;
}

/** אות בעברית לצליל שלה. א ה ו י ע הן תנועות */
const HEBREW_SOUND: Record<string, string> = { ב: "B", ג: "G", ד: "D", ז: "S", ח: "K", ט: "T", כ: "K", ך: "K", ל: "L", מ: "M", ם: "M", נ: "N", ן: "N", ס: "S", פ: "P", ף: "P", צ: "S", ץ: "S", ק: "K", ר: "R", ש: "S", ת: "T" };
/** השלד של מילה בלי התנועות: אוקלין = EUKALIN (KLN), דיאמונד = DIAMOND (DMND), טרווט = TERRAWET (TRT). כך מילה בעברית פוגשת שם בלועזית בלי מילון */
function sound(w: string): string {
  const raw = isHebrew(w)
    ? [...w].map((ch) => HEBREW_SOUND[ch] ?? "").join("")
    : w
        .replace(/GH/g, "")
        .replace(/PH/g, "P")
        .replace(/SH/g, "S")
        .replace(/TH/g, "T")
        .replace(/CH/g, "K")
        .replace(/C(?=[EIY])/g, "S")
        .replace(/[CQ]/g, "K")
        .replace(/X/g, "KS")
        .replace(/J/g, "G")
        .replace(/Z/g, "S")
        .replace(/F/g, "P")
        .replace(/[AEIOUYHWV]/g, "");
  return raw.replace(/(.)\1+/g, "$1");
}
/** "המסיר", "לפיצה": אותיות השימוש, אחרי שהמילה כבר בלי סיומת */
const bareOf = (w: string) => (/^[הלבמשו]\p{Script=Hebrew}{3,}$/u.test(w) ? w.slice(1) : "");
/** המילה כתובה בשם של הפריט. "רוזגולד" הוא גם "רוז-גולד" */
const literalIn = (words: string[], w: string) => words.includes(w) || words.includes(bareOf(w)) || words.some((x, i) => x + words[i + 1] === w);
/** המילה בשם של הפריט, או בצליל שלה: מעברית ללועזית ובחזרה, ובמילה ארוכה גם שגיאת כתיב ("למנציה", "פוליאיסטר"). צליל מספיק להצעה, לא ל"בטוח" */
function wordIn(words: string[], w: string): boolean {
  if (literalIn(words, w)) return true;
  return [w, bareOf(w)].some((v) => {
    const heard = v ? sound(v) : "";
    return heard.length >= 3 && words.some((x) => sound(x) === heard && (isHebrew(x) !== isHebrew(v) || heard.length >= 4));
  });
}

/** מה שלא שם של ספק: "אריזות", "בע"מ". בכיסוי של מה שנכתב הוא כן נספר */
const SUPPLIER_NOISE = new Set(["בעמ", "אריז", "תעשי", "גרופ", "ובניו", "ספק", "חבר", "LTD"]);

/** המילים של הספק, בלי לקרוא שם של ספק כמו שם של חומר */
const supplierWords = (name: string) => tokensOf(clean(name)).filter((t) => !/\p{N}/u.test(t)).map(stem);

export type TextMatch = { spec: MaterialSpec; best: MaterialMatch | null; sure: boolean; lead: boolean; strong: boolean; candidates: MaterialMatch[]; siblings: PurchasedItem[] };

/**
 * מה שהעובד כתב מול הפריטים, בלי AI. ראו בראש הקובץ: sure, lead, strong.
 * "בטוח" בוחן את כל מי שבמידה או ברוחב שנכתבו, לא רק את בעל הניקוד הגבוה: אם נשאר ביניהם יותר ממוצר אחד, או שהם נבדלים במשהו שלא נכתב, אדם מכריע.
 */
export function matchText(text: string, items: PurchasedItem[]): TextMatch {
  const q = readSpec(text, true);
  const whole = nameKey(text);
  const strip = (i: PurchasedItem, score: number, hits: string[]): MaterialMatch => ({ item: i, score, hits });
  const latest = <T extends { item: PurchasedItem }>(a: T, b: T) => (b.item.date ?? "").localeCompare(a.item.date ?? "") || a.item.itemKey.localeCompare(b.item.itemKey);
  // המילה כמו שנכתבה, למייל ("לפי"), ולא בלי הסיומת
  const shown = new Map(tokensOf(clean(text)).map((t) => [stem(canon(t)), canon(t)]));

  const rows = items.map((item) => {
    const { f, product } = readItem(item.itemName);
    // whole: קוד שלם, כמו שהוא כתוב. parts: חלק ממנו. "TMB329" על TMB329-710K הוא הצעה, לא תשובה
    const own = new Set(f.codes);
    const parts = new Set(f.parts);
    for (const k of [item.itemKey, item.alterNum]) {
      const key = clean(k);
      if (!codeLike(compact(key))) continue;
      const read = codeTokens(key, false);
      for (const c of read.codes) own.add(c);
      for (const c of read.parts) parts.add(c);
    }
    const all = supplierWords(item.accountName);
    return { item, f, own, parts, product, supplierAll: all, supplier: all.filter((w) => !SUPPLIER_NOISE.has(w)) };
  });
  type Row = (typeof rows)[number];
  const answer = (pool: (Row & { score?: number; hits?: string[] })[]): TextMatch => {
    const best = [...pool].sort(latest)[0]!;
    const hit = strip(best.item, best.score ?? 100, best.hits ?? [best.item.itemKey]);
    return { spec: q, best: hit, sure: true, lead: false, strong: true, candidates: [hit], siblings: rows.filter((r) => r.item.itemKey !== best.item.itemKey && r.product === best.product).map((r) => r.item) };
  };
  const oneProductIn = (pool: { product: string }[]) => new Set(pool.map((r) => r.product)).size === 1;
  // השם המלא
  const named = whole ? rows.filter((r) => nameKey(r.item.itemName) === whole) : [];
  if (named.length && oneProductIn(named)) return answer(named);

  const found = new Map(q.words.map((w) => [w, rows.filter((r) => wordIn(r.f.words, w))]));
  // שתי מילים שהן מילה אחת בשם: "רוז גולד" = רוזגולד, "פוד סייף" = FOODSAFE
  const joinedHit = new Map<string, Set<string>>();
  q.words.forEach((a, i) => {
    const b = q.words[i + 1];
    if (!b) return;
    const heard = isHebrew(a) && isHebrew(b) ? sound(a) + sound(b) : "";
    for (const r of rows) {
      const literal = r.f.words.includes(a + b);
      if (!literal && !(heard.length >= 4 && r.f.words.some((x) => !isHebrew(x) && sound(x) === heard))) continue;
      for (const w of [a, b]) {
        if (!found.get(w)!.includes(r)) found.get(w)!.push(r);
        if (literal) joinedHit.set(r.item.itemKey, (joinedHit.get(r.item.itemKey) ?? new Set()).add(w));
      }
    }
  });
  const countOf = (w: string) => found.get(w)?.length ?? 0;
  const oneProduct = (w: string) => oneProductIn(found.get(w) ?? []) && countOf(w) > 0;
  const firm = (r: Row, code: string) => r.own.has(code);
  const partly = (r: Row, code: string) => firm(r, code) || r.parts.has(code) || [...r.own].some((c) => c.startsWith(code) && code.length >= 6);
  // עובי שנכתב חייב להיות על הפריט: במידה או ביחידה
  const typedThin = q.sizes.flatMap((s) => s.filter((n) => n < 10));

  const scored = rows
    .filter((r) => !conflict(q, r.f))
    .map((r) => {
      let score = 0;
      const seen = new Set<string>();
      const exact = q.sizes.some((s) => r.f.sizes.some((x) => sameSize(x, s)));
      const near = !exact && q.sizes.some((s) => r.f.sizes.some((x) => nearSize(x, s)));
      const sided = q.sides.length > 0 && q.sides.every((side) => r.f.sizes.some((x) => x.includes(side)));
      for (const s of q.sizes) {
        if (r.f.sizes.some((x) => sameSize(x, s))) {
          score += 20;
          seen.add(s.join("x"));
        } else if (r.f.sizes.some((x) => nearSize(x, s))) {
          score += 4;
          seen.add(`קרוב ל־${s.join("x")}`);
        }
      }
      if (sided) {
        score += 12;
        for (const side of q.sides) seen.add(`צלע ${side}`);
      }
      const onRow = q.codes.filter((c) => partly(r, c));
      for (const code of q.codes) {
        if (firm(r, code)) {
          score += 10;
          seen.add(code);
        } else if (partly(r, code)) {
          score += 6;
          seen.add(code);
        } else if ([...r.own].some((t) => t.includes(code))) {
          // ספרות בתוך קוד ארוך יותר יכולות להיות כמות או תאריך: 2000 בתוך 988722212000
          score += 3;
          seen.add(code);
        }
      }
      // קוד שנכתב ואינו על הפריט: "W-0625" הוא לא A-0625, ו"TMB999 מבריק 710" הוא לא TMB329
      const missingCode = q.required.some((c) => !partly(r, c));
      const words = q.words.filter((w) => found.get(w)?.includes(r));
      const rare = words.filter((w) => countOf(w) <= RARE);
      for (const w of words) {
        score += rare.includes(w) ? 2 : 1;
        seen.add(shown.get(w) ?? w);
      }
      for (const w of q.story) if (wordIn(r.f.words, w)) score += 1;
      const bySupplier = q.words.filter((w) => !words.includes(w) && wordIn(r.supplier, w));
      for (const w of bySupplier) {
        score += 1;
        seen.add(shown.get(w) ?? w);
      }
      const width = q.widths.find((w) => r.f.widths.includes(w));
      const nums = q.nums.filter((n) => r.f.nums.includes(n) && Number(n) !== width);
      for (const n of nums) {
        score += 2;
        seen.add(n);
      }
      if (width) {
        // בלי אף מילה: פריט ברוחב הזה הוא אפשרות, לא תשובה
        score += words.length || onRow.length ? 8 : 2;
        seen.add(String(width));
      }
      // כל מה שנכתב כתוב בפריט או בספק שלו, ממש. צליל מספיק להצעה בלבד
      const allSaid = q.words.every((w) => literalIn(r.f.words, w) || joinedHit.get(r.item.itemKey)?.has(w) || literalIn(r.supplierAll, w));
      const nouns = words.filter((w) => !isFeature(shown.get(w) ?? w));
      // נכתב ואין בפריט: צבע, גימור, כיוון, גל. "ויניל לבן ארוך" הוא לא ויניל בלי כיוון
      const missing = q.colors.some((x) => !r.f.colors.includes(x)) || q.finish.some((x) => !r.f.finish.includes(x)) || Boolean(q.direction && !r.f.direction) || Boolean(q.flute && !r.f.flute);
      // יש בפריט ולא נכתב: אולי התכוונו לאחר, שפשוט לא הוזמן
      const unstated = Boolean(r.f.direction && !q.direction) || (r.f.colors.length > 0 && !q.colors.length) || (r.f.finish.length > 0 && !q.finish.length);
      // לגליל יש רוחב אחר: הוא לא התשובה, גם אם המילים מתאימות
      const otherWidth = q.widths.length > 0 && r.f.widths.length > 0 && !width;
      // נכתב באותה יחידה מספר אחר: 300 גרם מול 350 גרם
      const unitOff = q.units.some((u) => {
        const own = r.f.units.filter((x) => x.startsWith(`${u.split(":")[0]}:`));
        return own.length > 0 && !own.includes(u);
      });
      const thinOff = typedThin.some((t) => !r.f.sizes.some((s) => s.includes(t)) && !r.f.units.includes(`dim:${t}`));
      // מה שנכתב בלי יחידה ואינו בפריט: "קרטון חום 300 72x102", "דו צדדי 25" כשאין 25
      const unitAbsent = q.units.some((u) => !r.f.units.includes(u) && u !== `dim:${width}`);
      const numberOff = unitAbsent || q.plain.some((n) => !r.f.nums.includes(n) && !r.own.has(n) && !r.parts.has(n) && Number(n) !== width);
      // סותר את מה שנכתב: גם לא הצעה. מספר נוסף בלי יחידה אולי כמות, אז הצעה כן
      const against = missing || otherWidth || unitOff || thinOff || missingCode;
      return { ...r, score, hits: [...seen], exact, near, sided, width, onRow, missing, missingCode, otherWidth, against, numberOff, unstated, allSaid, nouns, rare, words: words.length, matched: words.length + nums.length };
    })
    .filter((m) => m.score > 0);

  type Scored = (typeof scored)[number];
  // יש פריט ברוחב שנכתב: מי שברוחב אחר לא אפשרות. כתובה מידה: רק מי שבמידה הזו. אין אף אחד: מי שקרוב אליה (בעלים 3.11: במייל היו 41.5x81.5 ו־71.5x84.5 במקום 61.5x71.5)
  const someWidth = scored.some((m) => m.width);
  const anyExact = scored.some((m) => m.exact || m.sided);
  const pool = scored
    .filter((m) => !someWidth || !m.otherWidth)
    .filter((m) => (!q.sizes.length && !q.sides.length) || (anyExact ? m.exact || m.sided : m.near || m.onRow.length > 0))
    .sort((a, b) => b.score - a.score || latest(a, b));

  // מה שמתחרה על התשובה: כל מי שבמידה או ברוחב שנכתבו, ובלי קוד אחר או מאפיין חסר
  const rivals = pool.filter((m) => !m.missing && !m.missingCode && ((q.sizes.length === 1 && m.exact) || (m.sided && !q.softSide) || m.width));
  const eligible = rivals.filter((m) => m.allSaid && !m.against && !m.numberOff && (!m.unstated || m.onRow.length > 0));
  const differ = (get: (f: MaterialSpec) => string) => new Set(rivals.map((m) => get(m.f))).size > 1 && !get(q);
  // הם נבדלים במשהו שלא נכתב, ורק שתי מילים נדירות מבדילות: "למינציה חמה 710" לא אומר מט או מבריק
  const open = differ((f) => f.flute) || differ((f) => f.direction) || differ((f) => f.colors.join("+")) || differ((f) => f.finish.join("+"));
  const decided = eligible.length > 0 && oneProductIn(eligible) && (!open || eligible[0]!.rare.length >= 2) && eligible.some((m) => m.f.family || m.nouns.length > 0 || m.onRow.length > 0);
  // קוד שלם: של מוצר אחד בלבד, לפני שמסננים לפי צבע ("לייט מגנטה P8000": ל־P8000 יש כמה מוצרים), וכל מה שנכתב נמצא בפריט
  const needed = q.required.length ? q.required : q.codes;
  const hasAllCodes = (r: Row) => needed.length > 0 && needed.every((c) => firm(r, c));
  const carriers = rows.filter(hasAllCodes);
  const coded = pool.filter(hasAllCodes).filter((m) => m.allSaid && !m.against && !m.numberOff && (!q.sizes.length || m.exact));
  if (!q.hedged && carriers.length > 0 && oneProductIn(carriers) && coded.length > 0) return answer(coded);
  if (!q.hedged && decided) return answer(eligible);

  const first: Scored | null = pool[0] ?? null;
  const other = first ? pool.find((m) => m.product !== first.product) : null;
  const clearOfOthers = Boolean(first) && (!other || first!.score > other.score);
  const uniqueWord = Boolean(first) && first!.allSaid && q.words.some((w) => (bareOf(w) || w).length >= 4 && !isFeature(shown.get(w) ?? w) && oneProduct(w));
  // כל מה שנכתב נמצא במוצר אחד בלבד: "מגב לבן"
  const onlyOne = Boolean(first) && first!.allSaid && q.words.length >= 2 && !pool.some((m) => m.allSaid && m.product !== first!.product);
  const keyWord = whole ? rows.find((r) => nameKey(r.item.itemKey) === whole) : undefined;
  const evidence = Boolean(first) && (first!.exact || first!.sided || Boolean(first!.width) || first!.onRow.length > 0 || (first!.rare.length >= 1 && first!.matched >= 2) || first!.rare.length >= 2 || uniqueWord || onlyOne);
  const lead = Boolean(first) && clearOfOthers && !first!.against && evidence && (!q.sizes.length || first!.exact) && (!someWidth || Boolean(first!.width));

  // מוצר אחד פעם אחת, והאחרון שהוזמן ממנו, כי המק"ט הזה הוא מה שאדם יבחר וינעל
  const firstOfEach = <T extends { product: string }>(list: T[]) => {
    const seen = new Set<string>();
    return list.filter((m) => !seen.has(m.product) && seen.add(m.product));
  };
  const candidates = firstOfEach(pool).slice(0, 5).map((m) => strip(m.item, m.score, m.hits));
  const strong = Boolean(first) && (first!.exact || first!.sided || first!.onRow.some((c) => /[A-Z]/.test(c) || c.length >= 5) || (Boolean(first!.width) && (first!.words > 0 || first!.onRow.length > 0)));
  const siblingsOf = (m: Scored) => pool.filter((x) => x !== m && x.product === m.product).map((x) => x.item);
  // מק"ט שהוא מילה: "הקמה". הצעה, כי גם "ציפוי גליל" הוא מק"ט
  if (keyWord && !first) return { spec: q, best: strip(keyWord.item, 100, [keyWord.item.itemKey]), sure: false, lead: true, strong: false, candidates: [strip(keyWord.item, 100, [keyWord.item.itemKey])], siblings: [] };
  if (keyWord && first && !lead) return { spec: q, best: strip(keyWord.item, 100, [keyWord.item.itemKey]), sure: false, lead: true, strong: false, candidates: [strip(keyWord.item, 100, [keyWord.item.itemKey]), ...candidates.filter((c) => c.item !== keyWord.item)].slice(0, 5), siblings: [] };
  // אין מה שביקשו, אבל אותה מידה קיימת בצבע, בכיוון או בגל אחר: אולי נכתב לא מדויק. לעולם לא "בטוח", ואדם רואה
  if (!candidates.length && (q.sizes.length || q.sides.length)) {
    const elsewhere = rows.filter((r) => conflict(q, r.f) && (q.sizes.some((s) => r.f.sizes.some((x) => sameSize(x, s))) || q.sides.some((side) => r.f.sizes.some((x) => x.includes(side)))));
    const sorted = firstOfEach(elsewhere.sort(latest)).slice(0, 5);
    return { spec: q, best: null, sure: false, lead: false, strong: false, candidates: sorted.map((r) => strip(r.item, 0, ["אותה מידה, צבע, כיוון או גל אחר"])), siblings: [] };
  }
  return { spec: q, best: first ? strip(first.item, first.score, first.hits) : null, sure: false, lead, strong, candidates, siblings: first ? siblingsOf(first) : [] };
}

/**
 * המפתח של האינדקס הנעול לפי מה שכתוב: אותו חומר בכל כתיב ובכל תחנה ("חצ חום ארוך 615/715" ו"ח"צ 71.5x61.5 ארוך חום").
 * "" כשאין במה להיתפס (רק מילים), או שמי שכתב לא החליט ("או", "לא יודע"): אז המפתח נשאר לפי התווית או השם בתחנה (materialKey).
 */
export function specKey(spec: MaterialSpec): string {
  if (spec.hedged) return "";
  const sheet = spec.sizes.length > 0 || spec.sides.length > 0;
  if (!sheet && !spec.codes.length && !spec.widths.length) return "";
  const sorted = (list: (string | number)[]) => [...list].map(String).sort().join("+");
  const measure = spec.sizes.map((s) => s.join("x")).join("+");
  const core = [spec.flute, spec.direction, sorted(spec.colors), sorted(spec.finish), measure, sorted(spec.sides), sorted(spec.not), sorted(spec.codes)];
  // ח"צ ולוח: המידה, הכיוון, הצבע והקוד קובעים, והשאר סיפור. כל חומר אחר באותה מידה הוא חומר אחר, אז גם המילים והמספרים (קוטר 75 וקוטר 80, 25 ו־30 מיקרון, עובי 0.3 ו־0.4)
  if (spec.family && sheet) return `spec:${spec.family}|${[spec.flute || "E", ...core.slice(1)].join("|")}`;
  return `spec:|${core.join("|")}|${sorted(spec.widths)}|${sorted(spec.words)}|${sorted(spec.nums)}|${sorted(spec.units)}|${sorted(spec.plain)}`;
}
