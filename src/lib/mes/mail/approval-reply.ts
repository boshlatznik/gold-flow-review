/**
 * תגובה בשרשור שהיא אישור (גרפיקה / הדפסה), ולא הזמנה חדשה — והשוואה של שם מוצר מול עבודות קיימות.
 * המקרה (18.11.2026, פריט 3c6a8295 בתור): "Re: שקית נייר עם ידיות משרוך בד - עמרם אברהם", בגוף "השקית של עמרם אברהם מאושרת
 * להדפסה, רכש מס׳ 1814", עם PDF שאינו הזמנה — נכנס לתור כ"הזמנה חדשה", כשהעבודה כבר הייתה פתוחה (פקע 192494, מבלט DOT156043).
 *
 * • replyOwnText — מה שהשולח כתב עכשיו, בלי השרשור המצוטט.
 * • approvalLanguage — לשון אישור: "מאושר/ת להדפסה", "אישור גרפיקה", approved for print. "מאושר" / approved לבדו רק בתגובה קצרה
 *   בלי כמות ובלי "הזמנה" / "הצעה" — "ההצעה מאושרת, נא לייצר 5,000" היא הזמנה, לא אישור גרפיקה.
 * • sharedWords — מילים משותפות לשני שמות מוצר, גם בהטיה ("ידיות" / "ידית", "משרוך" / "שרוך").
 *
 * טהור: לא ניגש למסד. החיפוש של העבודה הקיימת ב־thread-jobs.server.ts.
 */

const BIDI = /[‎‏‪-‮⁦-⁩]/g;
const QUOTE_START = [
  /^>/,
  /^-{2,}\s*(?:original message|forwarded message|הודעה מקורית|הודעה שהועברה)/i,
  /^_{5,}$/,
  /^(?:from|sent|to|מאת|נשלח|אל)\s*:/i,
  /^on\b.+\bwrote:$/i,
  // Gmail בעברית: "בתאריך יום ג׳, 20 באוק׳ 2026 ב-11:02 מאת a worker <…>:" (\b לא עובד בעברית)
  /^בתאריך\s.+:$/,
  /כתב(?:ה)?\s*:$/,
];

/** מה שנכתב בתגובה עצמה: עד השורה שבה מתחיל הציטוט של המייל הקודם */
export function replyOwnText(body: string | null | undefined): string {
  const own: string[] = [];
  for (const raw of String(body ?? "").split(/\r?\n/)) {
    const line = raw.replace(BIDI, "").trim();
    if (QUOTE_START.some((re) => re.test(line))) break;
    own.push(line);
  }
  return own.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

const PRINT_APPROVAL =
  /מאושר(?:ת|ים|ות)?\s+ל(?:הדפסה|דפוס|יי?צור|ביצוע)|אישור\s+(?:גרפיקה|גרפי|סקיצה|הגהה|להדפסה)|מאשר(?:ת|ים|ות)?\s+(?:את\s+)?ה?(?:גרפיקה|סקיצה|הגהה|קובץ|עיצוב)|approved\s+(?:for|to)\s+print(?:ing)?|ok\s+(?:for|to)\s+print|good\s+to\s+print|(?:artwork|proof|graphics?)\s+(?:is\s+|are\s+)?approved/i;
const BARE_APPROVAL = /(?<![א-ת])מאושר(?:ת)?(?![א-ת])|(?<![a-z])approved(?![a-z])/i;
/** כמות, או מילה שאומרת שמאשרים הזמנה / הצעה: אז "מאושר" לבדו אינו אישור גרפיקה */
const ORDER_TALK = /\d[\d,.]*\s*(?:יח['׳]?|יחידות|גיל['׳]?|גיליונות|קרטונים|pcs|pieces|units|sheets)|כמות|הזמנ|הצע(?:ה|ת)|(?<![a-z])(?:order|quote|quotation|qty|quantity)(?![a-z])/i;

/** לשון אישור בטקסט של התגובה: "print" — אישור להדפסה / גרפיקה במפורש · "bare" — "מאושר" לבדו בתגובה קצרה · "" — לא */
export function approvalLanguage(own: string | null | undefined): "print" | "bare" | "" {
  const text = String(own ?? "").replace(BIDI, "");
  if (PRINT_APPROVAL.test(text)) return "print";
  if (text.length <= 240 && BARE_APPROVAL.test(text) && !ORDER_TALK.test(text)) return "bare";
  return "";
}

/** יש בתגובה כמות של הזמנה ("5,000 יח׳", "כמות") — לא סוגרים אותה כתגובה בשרשור רק בגלל מבלט מוכר */
export function ordersQuantity(own: string | null | undefined): boolean {
  return /\d[\d,.]*\s*(?:יח['׳]?|יחידות|גיל['׳]?|גיליונות|קרטונים|pcs|pieces|units|sheets)|כמות|(?<![a-z])(?:qty|quantity)(?![a-z])/i.test(String(own ?? ""));
}

const STOP = new Set(["של", "עם", "על", "את", "לא", "גם", "או", "אל", "כל", "זה", "the", "and", "for", "with", "מארז", "הזמנה", "הזמנת", "רכש", "טובין", "בעמ", "re", "fw", "fwd"]);
const PREFIX = /^[הובלמשכ]/;

/** סוף מילה בהטיה: ידיות / ידית → ידי, שקיות / שקית → שקי */
function stem(word: string): string {
  for (const end of ["יות", "ים", "ות", "ית", "ה", "ת"]) {
    if (word.endsWith(end) && word.length - end.length >= 3) return word.slice(0, -end.length);
  }
  return word;
}

/** המילים של שם מוצר / נושא: בלי סימנים, בלי מילות קישור, 3 אותיות ומעלה */
export function nameWords(text: string | null | undefined): string[] {
  const words = String(text ?? "")
    .replace(BIDI, "")
    .toLowerCase()
    .replace(/^\s*((fwd?|fw|re|הועבר|השב|תשובה)\s*:\s*)+/i, "")
    .replace(/["״'׳]/g, "")
    .split(/[^a-z0-9א-ת]+/)
    .filter((w) => w.length >= 3 && !STOP.has(w) && !/^\d+$/.test(w));
  return [...new Set(words)];
}

function sameWord(a: string, b: string): boolean {
  if (stem(a) === stem(b)) return true;
  // אות שימוש בתחילת המילה: "משרוך" / "שרוך", "לשקית" / "שקית"
  if (PREFIX.test(a) && a.length >= 4 && stem(a.slice(1)) === stem(b)) return true;
  if (PREFIX.test(b) && b.length >= 4 && stem(b.slice(1)) === stem(a)) return true;
  return false;
}

/** המילים המשותפות לשני שמות (כמו שנכתבו בשם השני). שתיים ומעלה — אותו מוצר כנראה */
export function sharedWords(a: string | null | undefined, b: string | null | undefined): string[] {
  const left = nameWords(a);
  return nameWords(b).filter((w) => left.some((x) => sameWord(x, w)));
}
