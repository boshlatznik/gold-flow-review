/**
 * סטטוסים של תעודת משלוח: שם, תיאור וצבע אחיד לכל המסכים (רשימה, מגירה, מסמך).
 * draft → issued → shipped הוא המסלול הקיים. cancelled נוסף: ביטול שומר את התעודה לקריאה.
 *
 * לא עושה: לא משנה סטטוס של תעודה — רק שמות, צבעים, תאריכים ומספרי תעודה להצגה.
 */
import { fmtDate, fmtDateTime } from "./dates";
export type DeliveryStatus = "draft" | "issued" | "shipped" | "cancelled";

export const DELIVERY_STATUSES: DeliveryStatus[] = ["draft", "issued", "shipped", "cancelled"];

export const STATUS_LABEL: Record<DeliveryStatus, string> = {
  draft: "טיוטה",
  issued: "הונפקה",
  // בעלים 16.11: "נשלחה" היא תעודה שיצאה ללקוח (במייל); חתומה — "נחתמה"
  shipped: "נחתמה",
  cancelled: "מבוטלת",
};

export const STATUS_HINT: Record<DeliveryStatus, string> = {
  draft: "טיוטה: עדיין לא הונפקה. הכמות יוצאת מהמחסן רק בהנפקה.",
  issued: "יצאה עם הסחורה. ממתינה לתעודה החתומה מהלקוח.",
  shipped: "התעודה החתומה נקלטה. הסחורה נמסרה ללקוח.",
  cancelled: "בוטלה. הכמות חזרה למחסן. נשארת לקריאה בלבד.",
};

/** צבע תג הסטטוס. מבוטלת: אפור עם סמל ✕ בתג וקו חוצה על המספר, לא רק צבע. */
export const STATUS_TONE: Record<DeliveryStatus, string> = {
  draft: "bg-wait text-ink",
  issued: "bg-setup text-ink",
  shipped: "bg-run text-run-ink",
  cancelled: "bg-paper text-muted ring-1 ring-line",
};

/**
 * המצב שמוצג ומסונן ברשימת התעודות (בעלים 16.11: "המבוטלת צריכה להיראות בטיוטות בלבד לא כהונפקה או נשלחה",
 * "כל חיתוכי התפריט לא נכון"). הסטטוס במסד לא משתנה; כאן רק התצוגה:
 * • טיוטה שבוטלה לפני שהונפקה (issued_at ריק) — "טיוטה", ומסומנת "טיוטה מבוטלת".
 * • הונפקה ונשלחה ללקוח במייל — "נשלחה". חזרה חתומה — "נחתמה". בוטלה אחרי הנפקה — "מבוטלת".
 */
export type NoteView = "draft" | "issued" | "mailed" | "shipped" | "cancelled";
export const NOTE_VIEWS: NoteView[] = ["draft", "issued", "mailed", "shipped", "cancelled"];
export const VIEW_LABEL: Record<NoteView, string> = { draft: "טיוטה", issued: "הונפקה", mailed: "נשלחה", shipped: "נחתמה", cancelled: "מבוטלת" };
export const VIEW_HINT: Record<NoteView, string> = {
  draft: STATUS_HINT.draft,
  issued: STATUS_HINT.issued,
  mailed: "נשלחה ללקוח במייל. ממתינה לתעודה החתומה.",
  shipped: STATUS_HINT.shipped,
  cancelled: STATUS_HINT.cancelled,
};
export const VIEW_TONE: Record<NoteView, string> = { ...STATUS_TONE, mailed: "bg-action-tint text-ink ring-1 ring-action" };
export function noteView(status: string, issuedAt: string | null | undefined, mailed: boolean): NoteView {
  if (status === "cancelled" && !issuedAt) return "draft";
  if (status === "issued" && mailed) return "mailed";
  return (NOTE_VIEWS as string[]).includes(status) ? (status as NoteView) : "draft";
}
/** אותו דבר ב־SQL, על deliveries d */
export const VIEW_SQL = `(case when d.status = 'cancelled' and d.issued_at is null then 'draft'
  when d.status = 'issued' and exists (select 1 from delivery_events e where e.delivery_id = d.id and e.action = 'mail') then 'mailed'
  else d.status end)`;

/** אילו עותקים יוצאים בהדפסה: מקור + העתק, הדפסה חוזרת שני העתקים; טיוטה שבוטלה לפני הנפקה — "טיוטה" (בעלים 16.11) */
export function noteMarks(status: string, wasIssued: boolean | undefined, printed: boolean): ("מקור" | "העתק" | "טיוטה")[] {
  if (status === "cancelled" && wasIssued === false) return ["טיוטה"];
  return printed ? ["העתק", "העתק"] : ["מקור", "העתק"];
}

export function asStatus(value: string): DeliveryStatus {
  return (DELIVERY_STATUSES as string[]).includes(value) ? (value as DeliveryStatus) : "draft";
}

/** 04.10.2026 לפי שעון ישראל (rules/dates.ts) */
export function heDate(iso: string): string {
  return fmtDate(iso);
}

/** 04.10.2026 10:05 לפי שעון ישראל */
export function heDateTime(iso: string): string {
  return fmtDateTime(iso);
}

/**
 * מספר התעודה כמו שמציגים אותו: מונה/שנה (M00001/26).
 * במסד ובקובץ חשבשבת הוא נשמר 26/M00001 (לא משנים מספרים קיימים); כאן רק התצוגה.
 */
export function docLabel(docNo: string): string {
  // באנגלית (Packing List): P00001/26. חיוב חומר עזר בלי תעודה: A00001/26
  const m = docNo.match(/^(\d{2})\/([MPA]\d+)$/);
  return m ? `${m[2]}/${m[1]}` : docNo;
}

const HE_MONTHS = ["ינואר", "פברואר", "מרץ", "אפריל", "מאי", "יוני", "יולי", "אוגוסט", "ספטמבר", "אוקטובר", "נובמבר", "דצמבר"];

/** החודש הקודם ל־YYYY-MM-DD: { from, to, name } */
export function previousMonth(today: string): { from: string; to: string; name: string } {
  const [y, m] = today.split("-").map(Number) as [number, number];
  const py = m === 1 ? y - 1 : y;
  const pm = m === 1 ? 12 : m - 1;
  const last = new Date(Date.UTC(py, pm, 0)).getUTCDate();
  const mm = String(pm).padStart(2, "0");
  return { from: `${py}-${mm}-01`, to: `${py}-${mm}-${String(last).padStart(2, "0")}`, name: `${HE_MONTHS[pm - 1]} ${py}` };
}

/**
 * תאריך מסמך מותר: היום, או יום בחודש הקודם (כשהחודש כבר התחלף).
 * לא עתידי, לא מוקדם יותר בחודש הנוכחי, ולא יותר מחודש אחורה. מחזיר "" כשמותר, אחרת הסבר בעברית.
 */
export function docDateProblem(today: string, value: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return "תאריך לא תקין";
  if (value === today) return "";
  if (value > today) return "אי אפשר לקבוע תאריך עתידי";
  const prev = previousMonth(today);
  if (value >= prev.from && value <= prev.to) return "";
  if (value > prev.to) return `אפשר להקדים רק לחודש הקודם (${prev.name}). תאריך מוקדם יותר בחודש הנוכחי לא מותר — השאירו את היום`;
  return `אפשר להקדים עד החודש הקודם בלבד (${prev.name}). יותר מחודש אחורה חסום`;
}

/** YYYY-MM-DD → 04.10.2026 */
export function heDay(ymd: string): string {
  return fmtDate(ymd);
}
