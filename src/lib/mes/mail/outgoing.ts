/**
 * מייל יוצא של אות הזהב, והצעת מחיר — לא הזמנה של לקוח (18.11.2026, פריט bffb0286 בתור: user16@example.com, "Re: Customer chocolate",
 * "בהמשך לשיחתנו להלן עלות עבור ייצור מארז 4 פרלינים … 6,000 יח׳, עלות יחידה 1.65 ₪" — תשובה לבקשת הצעת מחיר של הלקוח, שנכנסה
 * לתור כ"הזמנה חדשה" ב־80%).
 *
 * • authoredByUs — מי כתב את המייל: איש צוות שלנו (@plant.example) שעונה או כותב — מייל יוצא. העברה (FW) של מייל של לקוח
 *   אינה מייל יוצא: רוב ההזמנות מגיעות כך (gil@ / office@ מעבירים), ושם קובע השולח המקורי. העברה של מייל שאנחנו כתבנו — כן יוצא.
 * • quoteLanguage — לשון של הצעת מחיר: "הצעת מחיר", "להלן עלות", "עלות יחידה", מחיר ליחידה.
 * • quoteRequest — לקוח מבקש הצעת מחיר ("אבקש הצעת מחיר"): גם זו לא הזמנה.
 * • orderApproval — אישור מפורש של הלקוח להצעה / להזמנה ("מאשרים את ההצעה", "נא לייצר"): רק זה, או הזמנת רכש של הלקוח, הופך
 *   הצעה להזמנה.
 *
 * טהור: לא ניגש למסד.
 */
import { replyOwnText } from "./approval-reply";

const OWN = /@plant\.example\s*>?\s*$/i;
const FORWARD = /^\s*(?:(?:re|השב|תשובה)\s*:\s*)*(?:fwd?|fw|הועבר|העברה)\s*:/i;
const BIDI = /[‎‏‪-‮⁦-⁩]/g;

const isOurs = (address: string) => OWN.test(String(address ?? "").trim());

/** השולח הוא איש צוות שלנו (@plant.example), בלי לשאול מה הועבר: למי שכתב את המילים שמעל הציטוט */
export const sentByUs = (address: string | null | undefined): boolean => isOurs(String(address ?? ""));

/** השולח של ההודעה שהועברה: הכתובת בשורת "From:" / "מאת:" הראשונה בגוף. "" — אין שורה כזו */
function forwardedFrom(body: string): string {
  for (const raw of String(body ?? "").split(/\r?\n/)) {
    const line = raw.replace(BIDI, "").replace(/^[>\s*]+/, "");
    const m = /^(?:from|מאת)\s*:.*?([\w.+-]+@[\w-]+(?:\.[\w-]+)+)/i.exec(line);
    if (m) return m[1]!.toLowerCase();
  }
  return "";
}

/**
 * המייל נכתב על ידי איש צוות שלנו (מייל יוצא)? השולח מהדומיין שלנו, והוא עונה או כותב בעצמו; או שהעביר מייל שנכתב אצלנו.
 * העברה של מייל של מישהו מבחוץ, והעברה בלי כותרות (רק קבצים) — לא: שם נבדק מה שהועבר.
 */
export function authoredByUs(mail: { from: string; subject: string; body: string }): boolean {
  if (!isOurs(mail.from)) return false;
  if (!FORWARD.test(String(mail.subject ?? ""))) return true;
  const original = forwardedFrom(mail.body);
  return Boolean(original) && isOurs(original);
}

const QUOTE_WORDS =
  /הצע(?:ת|ות)\s+(?:ה)?מחיר|להלן\s+(?:ה)?(?:עלות|עלויות|מחיר|מחירים|הצעה)|עלות\s+(?:ל)?יחיד(?:ה|ת)|מחיר\s+(?:ל)?יחיד(?:ה|ת)|עלות\s+עבור|(?<![a-z])quotation(?![a-z])|(?<![a-z])quote(?![a-z])|price\s+per\s+(?:unit|piece)|unit\s+(?:price|cost)|our\s+(?:best\s+)?(?:price|offer)/i;
/** מחיר ליד "ליחידה": "1.65 ₪ ליחידה", "₪1.65 ליח׳", "$0.42 each" */
const UNIT_PRICE = /(?:\d[\d,.]*\s*(?:₪|ש["״']?ח|nis|\$|usd|eur|€)|(?:₪|\$|€)\s*\d[\d,.]*)\s*(?:ל(?:יחידה|יח['׳]?)|per\s+(?:unit|piece)|each|\/\s*(?:unit|pc))/i;

/** לשון של הצעת מחיר */
export function quoteLanguage(text: string | null | undefined): boolean {
  const t = String(text ?? "").replace(BIDI, "");
  return QUOTE_WORDS.test(t) || UNIT_PRICE.test(t);
}

const QUOTE_REQUEST =
  /(?:אבקש|נבקש|מבקש(?:ת|ים|ות)?|אשמח\s+ל?קבל|נשמח\s+ל?קבל|נא\s+(?:לשלוח|להעביר|להכין|לתת)|אודה\s+(?:ל|על)\s*(?:קבלת)?|צריכ?(?:ה|ים)?\s+(?:לקבל\s+)?|לקבל)\s*(?:את\s+|לי\s+|לנו\s+|מכם\s+)*ה?הצע(?:ת|ה)\s*ה?מחיר|בקש(?:ה|ת)\s+ל?הצע(?:ת|ה)\s+מחיר|(?:please|kindly|could\s+you|can\s+you)\b.{0,40}(?<![a-z])quot(?:e|ation)(?![a-z])|request\s+for\s+(?:a\s+)?quot(?:e|ation)|(?<![a-z])RFQ(?![a-z])/i;

/** בקשה להצעת מחיר ("אבקש הצעת מחיר", RFQ) */
export function quoteRequest(text: string | null | undefined): boolean {
  return QUOTE_REQUEST.test(String(text ?? "").replace(BIDI, ""));
}

const ORDER_APPROVAL =
  /מאשר(?:ת|ים|ות)?\s+(?:את\s+)?ה?(?:הצע|הזמנ|מחיר|עסקה)|ה?הצע(?:ה|ת\s+ה?מחיר)\s+מאושרת|נא\s+(?:לייצר|להזמין|להתקדם|לבצע|להתחיל)|אפשר\s+(?:לייצר|להתקדם|להתחיל)|(?<![a-z])(?:approved?|confirm(?:ed)?)\b.{0,40}(?:proceed|go\s+ahead|order|production)|please\s+(?:proceed|go\s+ahead)/i;

/** אישור מפורש של הצעה / הזמנה: "מאשרים את ההצעה", "נא לייצר", approved — please proceed */
export function orderApproval(text: string | null | undefined): boolean {
  return ORDER_APPROVAL.test(String(text ?? "").replace(BIDI, ""));
}

/** החלק המצוטט של תגובה (מה שאחרי מה שנכתב עכשיו) */
export function quotedThread(body: string | null | undefined): string {
  const all = String(body ?? "");
  const own = replyOwnText(all);
  const at = own ? all.indexOf(own.split("\n")[0]!) : -1;
  return at >= 0 ? all.slice(at + own.length) : all;
}
