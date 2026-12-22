/**
 * מספרים וקודים בדיבור. תמלול הקול מחזיר מילים: "ארבעים וחמש אלף מאה ושתיים" = 45102, "חמש שלוש אחד אחד שתיים" = 53112, "דאבל יו 1043" = W1043.
 * מספר הופך לספרות רק ליד מילה שמצפה למספר (חשבונית, פקע, מספר, חודש) או בתחילת הבקשה: "שתי הזמנות אחרונות" נשאר מילים.
 * טהור, בלי מסד ובלי רשת. הבקשה עצמה נקראת ב־rules/hash-intent-index.ts.
 */
import { classify, type WordClass } from "./hash-intent-lexicon";

export const MONTHS: Record<string, number> = { ינואר: 1, פברואר: 2, מרץ: 3, מרס: 3, אפריל: 4, מאי: 5, יוני: 6, יולי: 7, אוגוסט: 8, ספטמבר: 9, אוקטובר: 10, נובמבר: 11, דצמבר: 12 };
const IN_MONTH = new RegExp(`^(?:ב(?:${Object.keys(MONTHS).join("|")})|[בל]חודש)$`);

const UNITS = new Map<string, number>([
  ["אחד", 1], ["אחת", 1],
  ["שתיים", 2], ["שתים", 2], ["שניים", 2], ["שנים", 2],
  ["שלוש", 3], ["שלושה", 3], ["שלושת", 3],
  ["ארבע", 4], ["ארבעה", 4], ["ארבעת", 4],
  ["חמש", 5], ["חמישה", 5], ["חמשת", 5],
  ["שש", 6], ["שישה", 6], ["ששת", 6],
  ["שבע", 7], ["שבעה", 7], ["שבעת", 7],
  ["שמונה", 8], ["שמונת", 8],
  ["תשע", 9], ["תשעה", 9], ["תשעת", 9],
  ["עשר", 10], ["עשרה", 10], ["עשרת", 10],
]);
const TENS = new Map<string, number>([["עשרים", 20], ["שלושים", 30], ["ארבעים", 40], ["חמישים", 50], ["שישים", 60], ["שבעים", 70], ["שמונים", 80], ["תשעים", 90]]);
const OTHER = new Set(["אפס", "מאה", "מאתיים", "מאות", "אלף", "אלפיים", "אלפים"]);
const isNumber = (w: string) => UNITS.has(w) || TENS.has(w) || OTHER.has(w);
/** המילה בלי ו החיבור ("ושתיים"), ועשרות בלי ה ("העשרים"); null — לא מספר */
function numberWord(raw: string | undefined): string | null {
  if (!raw) return null;
  if (isNumber(raw)) return raw;
  if (raw.startsWith("ה") && TENS.has(raw.slice(1))) return raw.slice(1);
  return raw.startsWith("ו") && isNumber(raw.slice(1)) ? raw.slice(1) : null;
}

/** יום בחודש בסדר: "מהראשון באוקטובר", "עד השלישי" */
const ORDINAL_DAYS = new Map<string, number>([["ראשון", 1], ["שני", 2], ["שלישי", 3], ["רביעי", 4], ["חמישי", 5], ["שישי", 6], ["שביעי", 7], ["שמיני", 8], ["תשיעי", 9], ["עשירי", 10]]);
function ordinalDay(token: string): { clitic: string; day: number } | null {
  const m = /^([מלב]?)ה(\S+)$/.exec(token);
  const day = m ? ORDINAL_DAYS.get(m[2]!) : undefined;
  return m && day ? { clitic: m[1]!, day } : null;
}

/** מה שמילת הדיבור חתכה: "תעודות מש לוח", "חש בוניות". מחברים רק כשכל חלק לבד הוא לא מילה, והחיבור הוא מילת דוח */
const JOINED_CLASSES = new Set<WordClass>(["debt", "quotes", "credits", "returns", "invoices", "notes", "orders", "ref", "customers"]);
export function joinSplitWords(text: string): string {
  const toks = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < toks.length; i++) {
    const a = toks[i]!;
    const b = toks[i + 1];
    const joined = b && /^[א-ת]+$/.test(a) && /^[א-ת]+$/.test(b) && !classify(a, false) && !classify(b, false) ? classify(a + b, false) : null;
    if (joined && JOINED_CLASSES.has(joined.cls)) {
      out.push(a + b);
      i++;
    } else out.push(a);
  }
  return out.join(" ");
}

/** רצף מילים → ספרות. מה שלא ממשיך את המספר מתחיל מספר חדש שנכתב אחריו: "חמש שלוש" = 53, "ארבעים וחמש מאה ושתיים" = 45102 */
export function readNumber(words: string[]): string {
  let out = "";
  let thousands = 0;
  let below = 0;
  let open = false;
  const flush = () => {
    if (open) out += String(thousands + below);
    thousands = 0;
    below = 0;
    open = false;
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (w === "אפס") {
      flush();
      out += "0";
      continue;
    }
    if (w === "אלף" || w === "אלפים") {
      if (open && below > 0 && thousands === 0) {
        thousands = below * 1000;
        below = 0;
      } else {
        flush();
        thousands = 1000;
        open = true;
      }
      continue;
    }
    if (w === "אלפיים") {
      flush();
      thousands = 2000;
      open = true;
      continue;
    }
    if (w === "מאות") {
      if (below >= 1 && below <= 9) below *= 100;
      continue;
    }
    if (w === "מאה" || w === "מאתיים") {
      if (below !== 0) flush();
      below = w === "מאה" ? 100 : 200;
      open = true;
      continue;
    }
    const tens = TENS.get(w);
    if (tens !== undefined) {
      if (below % 100 !== 0) flush();
      below += tens;
      open = true;
      continue;
    }
    let value = UNITS.get(w)!;
    // "שתים עשרה" = 12
    if (value < 10 && UNITS.get(words[i + 1] ?? "") === 10) {
      value += 10;
      i++;
    }
    if (value < 10 ? below % 10 !== 0 : below % 100 !== 0) flush();
    below += value;
    open = true;
  }
  flush();
  return out;
}

const LETTERS: Record<string, string> = { בי: "B", סי: "C", די: "D", אף: "F", "ג'י": "G", גי: "G", אייץ: "H", "אייץ'": "H", "ג'יי": "J", קיי: "K", אל: "L", אם: "M", אן: "N", או: "O", פי: "P", קיו: "Q", אר: "R", אס: "S", טי: "T", יו: "U", וי: "V", דאבליו: "W", דבליו: "W", איקס: "X", אקס: "X", וואי: "Y", ואי: "Y", זי: "Z", זד: "Z" };
/** מילים שמצפות למספר אחריהן */
const NUMBER_FOLLOWS = new Set<WordClass>(["invoices", "notes", "orders", "quotes", "credits", "returns", "ref", "orderRef", "card", "item"]);
const SLASH = new Set(["סלש", "לוכסן"]);
const SAID_NUMBER = /^(?:מספר|המספר|במספר)$/;
const SPLIT_WORDS = /^(?:פי או|פק ע|ת מ)$/;

function expectsNumber(before: string | undefined, before2: string | undefined): boolean {
  if (!before) return true;
  // "חשבונית של 37426", "הזמנה את": מילת קישור בין המסמך למספר
  if (/^(?:של|את)$/.test(before)) return Boolean(before2 && classify(before2, false) && NUMBER_FOLLOWS.has(classify(before2, false)!.cls));
  if (SAID_NUMBER.test(before) || before === "מקף" || SPLIT_WORDS.test(`${before2 ?? ""} ${before}`)) return true;
  const cls = classify(before, false)?.cls;
  return Boolean((cls && NUMBER_FOLLOWS.has(cls)) || before in LETTERS);
}

/** מספרים שנאמרו במילים → ספרות, כשהמקום מצפה למספר */
export function spokenNumbers(text: string): string {
  const toks = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let i = 0;
  while (i < toks.length) {
    // "מאחד באוקטובר", "לחמישה עשר בנובמבר": אות יחס לפני יום בחודש
    const clitic = /^[מלב]/.exec(toks[i]!)?.[0];
    const first = numberWord(toks[i]) ?? (clitic ? numberWord(toks[i]!.slice(1)) : null);
    // "מהראשון באוקטובר ועד העשרים": סדר ביום בחודש, ליד חודש או בתוך טווח
    const ordinal = first ? null : ordinalDay(toks[i]!);
    if (ordinal && (IN_MONTH.test(toks[i + 1] ?? "") || /^ו?עד$/.test(toks[i + 1] ?? "") || /^ו?עד$/.test(out.at(-1) ?? ""))) {
      out.push(`${ordinal.clitic}${ordinal.day}`);
      i++;
      continue;
    }
    if (!first) {
      out.push(toks[i]!);
      i++;
      continue;
    }
    const bare = numberWord(toks[i]) !== null;
    const words = [first];
    let end = i + 1;
    for (let w = numberWord(toks[end]); w; w = numberWord(toks[end])) {
      words.push(w);
      end++;
    }
    const digits = readNumber(words);
    const next = toks[end];
    const before = out.at(-1);
    const dayInMonth = Number(digits) >= 1 && Number(digits) <= 31 && digits.length <= 2 && (IN_MONTH.test(next ?? "") || (bare && (before === "בין" || /^ו?עד$/.test(before ?? "") && [out.at(-3), out.at(-4)].some((w) => /^\d{1,2}$|^מ\d{1,2}$/.test(w ?? "")))));
    if (dayInMonth) {
      out.push(`${bare ? "" : clitic}${digits}`);
      i = end;
      continue;
    }
    if (!bare) {
      out.push(toks[i]!);
      i++;
      continue;
    }
    // "חודש שבע": חודש, אבל לא "לפני חודש ועשרה ימים"
    if (/^[במל]?חודש$/.test(before ?? "") && Number(digits) >= 1 && Number(digits) <= 12 && !/^(?:ימים|יום|שבועות)$/.test(next ?? "")) {
      out.push(digits);
      i = end;
      continue;
    }
    // "סוכן עשרים ושלוש", "סוכנת מספר עשרים ואחת": מספר של סוכן הוא קצר
    const agentBefore = classify(before ?? "", false)?.cls === "agent" || (SAID_NUMBER.test(before ?? "") && classify(out.at(-2) ?? "", false)?.cls === "agent");
    if (agentBefore && digits.length <= 3) {
      out.push(digits);
      i = end;
      continue;
    }
    const slash = SLASH.has(next ?? "") || SLASH.has(before ?? "");
    const afterLetters = (before ?? "") in LETTERS;
    const longEnough = digits.length >= 3 && words.length >= 2;
    if ((longEnough || slash || (afterLetters && words.length >= 2)) && (slash || expectsNumber(before, out.at(-2)))) {
      out.push(digits);
      i = end;
      continue;
    }
    out.push(toks[i]!);
    i++;
  }
  return out.join(" ").replace(/(\d)\s+(?:סלש|לוכסן)\s+(\d)/g, "$1/$2");
}

/** קוד שנאמר באותיות: "דאבל יו 1043" → W1043, "אם וואי 180127" → MY180127, "ג'י אל מקף 00012" → GL-00012, "בוקס 1640" → BOX1640, "דוט 166067" → DOT166067 */
export function spokenCodes(text: string): string {
  const toks = text.split(/\s+/).filter(Boolean);
  const out: string[] = [];
  let i = 0;
  while (i < toks.length) {
    let letters = "";
    let end = i;
    if (toks[end] === "בוקס" || toks[end] === "דוט") {
      letters = toks[end] === "בוקס" ? "BOX" : "DOT";
      end++;
    } else {
      for (;;) {
        if ((toks[end] === "דאבל" || toks[end] === "דבל") && toks[end + 1] === "יו") {
          letters += "W";
          end += 2;
        } else if (toks[end] !== undefined && toks[end]! in LETTERS) {
          letters += LETTERS[toks[end]!];
          end++;
        } else break;
      }
    }
    const dash = toks[end] === "מקף";
    const digits = toks[end + (dash ? 1 : 0)];
    // אות אחת רק W או X (מבלטים: W9403, X1968). "אל 1043" נשאר כמו שהוא
    if (letters && digits && /^\d{2,}$/.test(digits) && (letters.length >= 2 || letters === "W" || letters === "X")) {
      out.push(`${letters}${dash ? "-" : ""}${digits}`);
      i = end + (dash ? 2 : 1);
      continue;
    }
    out.push(toks[i]!);
    i++;
  }
  return out.join(" ");
}
