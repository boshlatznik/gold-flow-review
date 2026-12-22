/**
 * שורה בעברית לקובץ PDF (meal-pdf.server.ts): pdf-lib מצייר אותיות משמאל לימין, בלי כיווניות.
 * כאן שורה בכיוון ימין־לשמאל מסודרת לסדר שבו היא נראית: קטעים בעברית הפוכים (וסוגריים מתהפכים),
 * ושמות באנגלית, מספרים ותאריכים נשארים משמאל לימין. מספיק לשורות קצרות (שם עובד, מנות, הערה) — לא אלגוריתם Unicode מלא.
 */

const HEBREW = /[֐-׿יִ-ﭏ]/;
const STRONG_LTR = /[\p{L}\p{N}]/u;
const MIRROR: Record<string, string> = { "(": ")", ")": "(", "[": "]", "]": "[", "{": "}", "}": "{", "<": ">", ">": "<" };

const CURRENCY = /[₪$€]/;
const DIGIT = /[0-9]/;
const NUMERIC = /[0-9₪$€]/;

type Kind = "R" | "L" | "N";
const kindOf = (ch: string): Kind => (HEBREW.test(ch) ? "R" : STRONG_LTR.test(ch) ? "L" : "N");

/** הסדר החזותי של שורה שהכיוון הבסיסי שלה ימין־לשמאל */
export function visualRtl(text: string, opts: { numbers?: boolean } = {}): string {
  // בלי עברית בכלל (שם עובד באנגלית, מספר): כמו שהוא
  if (!HEBREW.test(text)) return text;
  const chars = [...text];
  // סימן מטבע צמוד למספר הולך עם המספר (כמו כלל W5 של Unicode): "₪3,186" נשאר שלם, ולא "3,186₪"
  const kinds = chars.map((ch, i) => (CURRENCY.test(ch) && (DIGIT.test(chars[i + 1] ?? "") || DIGIT.test(chars[i - 1] ?? "")) ? "L" : kindOf(ch)));
  // תו ניטרלי (רווח, נקודה, מקף) בין שני תווים משמאל־לימין שייך להם ("12.11.2026", "Mr Smith"); אחרת לכיוון הבסיסי
  const resolved: ("R" | "L")[] = kinds.map((k, i) => {
    if (k !== "N") return k;
    let a = i - 1;
    while (a >= 0 && kinds[a] === "N") a--;
    let b = i + 1;
    while (b < kinds.length && kinds[b] === "N") b++;
    if (!(a >= 0 && b < kinds.length && kinds[a] === "L" && kinds[b] === "L")) return "R";
    // numbers: כמו בדפדפן (Unicode N1 — מספר נחשב ימין־לשמאל לגבי מה שביניהם): "₪18 / ₪21" בתוך עברית מוצג ₪21 / ₪18,
    // אבל מפריד יחיד בתוך מספר (12.11.2026, 3,186) נשאר. רק הדוח החודשי של הארוחות מבקש את זה; שאר המסמכים כמו קודם
    if (opts.numbers && (NUMERIC.test(chars[a]!) || NUMERIC.test(chars[b]!)) && (b - a > 2 || /\s/.test(chars[i]!))) return "R";
    return "L";
  });
  const runs: { dir: "R" | "L"; text: string }[] = [];
  chars.forEach((ch, i) => {
    const last = runs.at(-1);
    if (last && last.dir === resolved[i]) last.text += ch;
    else runs.push({ dir: resolved[i]!, text: ch });
  });
  return runs
    .reverse()
    .map((r) => (r.dir === "L" ? r.text : [...r.text].reverse().map((c) => MIRROR[c] ?? c).join("")))
    .join("");
}

/** חלוקה למילים לשורות ברוחב נתון (המדידה בסדר הלוגי — הרוחב לא תלוי בסדר) */
export function wrapWords(text: string, width: number, measure: (s: string) => number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (!line || measure(next) <= width) {
      line = next;
      continue;
    }
    lines.push(line);
    line = word;
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}
