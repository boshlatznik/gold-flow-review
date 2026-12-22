/**
 * מה תגובה מאוחרת בשרשור אומרת על ההזמנה (18.11.2026, פריט cf11fa10 בתור): לקוח ג שלחה את PO262710, ובאותו שרשור — אחרי כמה ימים —
 * "מבקשת אישור לביטול הזמנה זו", איש ה־IT לשעבר אישר, ו"תודה איש ה־IT לשעבר / ההזמנה בוטלה". הקליטה לא הסתכלה על התגובות, והפריט נשאר "הזמנה חדשה".
 *
 * threadSignal קורא רק את מה שנכתב בתגובה עצמה (בלי השרשור המצוטט):
 * • cancelled — ההזמנה בוטלה: "בוטלה" / "מבוטלת", "נא לבטל", cancelled, "לא רלוונטי"; או איש צוות שלנו שמאשר ביטול שהלקוח ביקש.
 * • cancel_requested — הלקוח מבקש אישור לבטל ("מבקשת אישור לביטול"). עוד לא בוטלה.
 * • hold — לעצור / להמתין / לדחות. • change — שינוי / עדכון / תיקון. • approved — אישור של ההזמנה / ההצעה.
 * שינוי ודחייה אינם ביטול: הזמנה שהלקוח ביקש לשנות או לדחות עדיין קיימת, ולכן הפריט נחסם עם הערה ולא נדחה.
 *
 * טהור: לא ניגש למסד. העדכון של הפריט בתור: thread-state.server.ts.
 */
import { orderApproval } from "./outgoing";

export type ThreadSignal = "cancelled" | "cancel_requested" | "hold" | "change" | "approved" | "";

const BIDI = /[‎‏‪-‮⁦-⁩]/g;
// "ביטול שליחה" (Recall של Outlook) מבטל את המייל, לא את ההזמנה
const RECALL = /ביטול\s+שליחה|ביטול\s+הודעה|recall\s+the\s+message/gi;

const CANCEL_ASK = /(?:מבקש(?:ת|ים|ות)?|אבקש|נבקש|ביקש(?:ה|נו|תי)?)\s+(?:את\s+)?(?:אישור(?:כם|ך)?\s+)?ל(?:ביטול|בטל)|אישור(?:כם|ך)?\s+לביטול|האם\s+(?:אפשר|ניתן)\s+לבטל|(?:request|ask(?:ing)?)\b.{0,30}cancel|can\s+we\s+cancel/i;
const CANCEL_DONE =
  /(?<![א-ת])(?:בוטל(?:ה|ו)|מבוטל(?:ת|ות|ים)?)(?![א-ת])|נא\s+לבטל|יש\s+לבטל|לבטל\s+את\s+ה?הזמנ|מבטל(?:ת|ים|ות)?\s+את\s+ה?הזמנ|ביטול\s+ה?הזמנ|לא\s+רלוונטי(?:ת)?|(?:has|have|is|was)\s+(?:been\s+)?cancel(?:l)?ed|(?:order|po)\s+(?:is\s+)?cancel(?:l)?ed|please\s+cancel|cancel\s+(?:the|this|our)\s+(?:order|po)/i;
/** איש צוות שלנו מאשר ביטול שהתבקש */
const CANCEL_APPROVED = /מאשר(?:ת|ים)?\s+(?:את\s+)?ה?ביטול|אפשר\s+לבטל|ניתן\s+לבטל|approve.{0,20}cancel|ok\s+to\s+cancel/i;
const HOLD = /on\s+hold|put\s+(?:it\s+)?on\s+hold|hold\s+(?:the|this)\s+order|בהמתנה|להמתין\s+עם|לעצור|עצרו|להקפיא|מוקפא(?:ת)?|דחי(?:י)?ה|נדח(?:ה|תה|ית)|לדחות|postpone/i;
const CHANGE = /(?<![א-ת])שינוי|לשנות|(?<![א-ת])עדכון|לעדכן|(?<![א-ת])תיקון|לתקן|(?<![a-z])(?:change|update|revise|amend)(?:d|s)?(?![a-z])/i;

export function threadSignal(own: string | null | undefined, byUs: boolean): ThreadSignal {
  const text = String(own ?? "").replace(BIDI, "").replace(RECALL, " ");
  if (!text.trim()) return "";
  // בקשה לאישור ביטול מכילה גם "ביטול": נבדקת ראשונה
  if (CANCEL_ASK.test(text) && !/(?<![א-ת])בוטל(?:ה|ו)(?![א-ת])/.test(text)) return "cancel_requested";
  if (CANCEL_DONE.test(text) || (byUs && CANCEL_APPROVED.test(text))) return "cancelled";
  if (HOLD.test(text)) return "hold";
  if (CHANGE.test(text)) return "change";
  if (orderApproval(text)) return "approved";
  return "";
}

export const SIGNAL_LABEL: Record<Exclude<ThreadSignal, "">, string> = {
  cancelled: "ההזמנה בוטלה",
  cancel_requested: "בקשה לביטול ההזמנה",
  hold: "בקשה לעצור / לדחות",
  change: "בקשה לשינוי",
  approved: "אישור",
};

/** מה שנכתב בתגובה, בשורה אחת, ליומן ולהערה */
export function quoteOf(own: string, max = 160): string {
  return String(own ?? "").replace(BIDI, "").replace(/\s+/g, " ").trim().slice(0, max);
}

/** "19.10.2026" מתאריך המייל, בשעון ישראל */
export function dayOf(at: Date | null | undefined): string {
  if (!at) return "";
  return new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", day: "numeric", month: "numeric", year: "numeric" }).format(at);
}

/** הסיבה של דחייה אוטומטית אחרי ביטול */
export function cancelReason(who: string, at: Date | null | undefined, subject: string): string {
  return `לא רלוונטי – בוטלה (${[who, dayOf(at), subject ? `בשרשור ${subject}` : ""].filter(Boolean).join(", ")})`.slice(0, 300);
}
