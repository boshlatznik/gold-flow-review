/**
 * רכש, חלק 1 (בעלים 16.11.2026): סטטוס לבקשת חומר עזר מתוך הזמנות הרכש בחשבשבת. כללים טהורים בלבד (גם לבדיקות).
 *
 * הסוכן בשרת קורא שורות של הזמנות רכש (DocumentsDefV6 קוד 34 → מסמך 17 בחברה) ומה שנקלט עליהן ב־ת.מ. רכש (קוד 23 → 14),
 * דרך BaseMoveID. היתרה לאספקה היא SupplyQuantity של השורה (נבדק 15-16.11 על הזמנה 26900021: קבלה 1 מתוך 2 → 1, קבלה על השאר → 0,
 * ביטול קבלה עם "פתיחת מסמך בסיס" → חזרה ל־2). קבלה מעבר לשורה שהתקבלה כולה נדחית בחשבשבת עצמה.
 *
 * שיוך לבקשה הוא תמיד של אדם: GOLD FLOW רק מציע (אותו מק"ט, הזמנה סביב הבקשה או אחריה, או הזמנה פתוחה מלפניה).
 * מהשיוך והלאה הסטטוס מתעדכן לבד מכל קריאה של הסוכן. ספק ומחיר — רק לבעלים ולאדמיניסטרציה (לא נשמרים על הבקשה).
 */
import { addDaysYmd } from "@/lib/mes/rules/dates";

/** שורה בהזמנת רכש, כפי שהסוכן מחזיר (rules/hash-query.ts shapeHashAnswer "purchasing") */
export type PurchaseLine = {
  /** StockMoves.ID של השורה — מה שנקלט עליה מצביע אליה (BaseMoveID) */
  lineId: number;
  docId: number;
  number: number;
  date: string | null;
  accountKey: string;
  accountName: string;
  line: number;
  itemKey: string;
  itemName: string;
  details: string;
  qty: number;
  /** היתרה לאספקה (SupplyQuantity) */
  open: number;
  /** כמות שנסגרה בלי אספקה (CancelBalQuant) */
  closed: number;
  /** סכום ת.מ. רכש שלא בוטלו, על השורה */
  received: number;
  receivedAt: string | null;
  /** "ת. אספקה" (ExpireDate), רק כשהוא באמת תאריך אספקה */
  due: string | null;
  price: number;
  currency: string;
  /** המסמך נסגר בחשבשבת (CloseType) */
  docClosed: boolean;
};

/** שורה ב־ת.מ. רכש (חלק 5): לאימות קבלה של GOLD FLOW שנקלטה. baseId = השורה בהזמנה */
export type ReceiptLineRead = {
  lineId: number;
  docId: number;
  number: number;
  date: string | null;
  accountKey: string;
  baseId: number;
  itemKey: string;
  qty: number;
  /** מסוכן 1.14.0: מספר השורה במסמך (שורה 55 כשחשבונית מקושרת אליה), שם, מחיר ומטבע */
  line?: number;
  itemName?: string;
  price?: number;
  currency?: string;
};
/** שורת חשבונית רכש בחשבשבת (קוד 7, סוכן 1.14.0) — אותו מבנה */
export type InvoiceLineRead = ReceiptLineRead;

export const REQUEST_STATUSES = ["open", "ordered", "already", "partial", "arrived", "short", "not_needed"] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];

export const isRequestStatus = (v: unknown): v is RequestStatus => typeof v === "string" && (REQUEST_STATUSES as readonly string[]).includes(v);

/** בקשה שהסטטוס שלה כבר לא משתנה מהזמנה (הגיע הכל, נסגר בחוסר, לא צריך) */
export const FINAL_STATUSES: RequestStatus[] = ["arrived", "short", "not_needed"];
/** בקשה שמחכה לסחורה מהזמנה ששויכה */
export const WAITING_STATUSES: RequestStatus[] = ["ordered", "already", "partial"];

/** הטקסט בעברית (מסך "רכש היום" והיומן). במסך התחנה הטקסט מגיע מהספרים, בשפת העובד */
export const STATUS_HE: Record<RequestStatus, string> = {
  open: "ממתינה להזמנה",
  ordered: "הוזמן",
  already: "כבר הוזמן",
  partial: "הגיע חלקית",
  arrived: "הגיע",
  short: "הגיע פחות מההזמנה",
  not_needed: "לא צריך",
};

const EPS = 1e-6;

export type LineState = "ordered" | "partial" | "arrived" | "short";

/**
 * מצב השורה בהזמנה:
 * - arrived: נקלט הכל (גם יותר).
 * - partial: נקלט חלק והשאר עוד פתוח.
 * - short: אין יותר יתרה לאספקה, ונקלט פחות ממה שהוזמן (היתרה נסגרה או שהמסמך נסגר).
 * - ordered: עוד לא נקלט כלום. גם שורה בלי יתרה ובלי שום סימן לסגירה — לא "חסר": לא ממציאים חוסר שלא ראינו.
 */
export function lineState(l: Pick<PurchaseLine, "qty" | "open" | "closed" | "received" | "docClosed">): LineState {
  const qty = Math.max(0, l.qty);
  const received = Math.max(0, l.received);
  if (qty > 0 && received >= qty - EPS) return "arrived";
  const left = Math.max(0, l.open);
  if (left > EPS) return received > EPS ? "partial" : "ordered";
  if (received > EPS || l.closed > EPS || l.docClosed) return "short";
  return "ordered";
}

/** הסטטוס של בקשה ששויכה לשורה. הזמנה מלפני הבקשה שעוד לא הגיעה — "כבר הוזמן" */
export function statusFromLine(l: PurchaseLine, requestDay: string): RequestStatus {
  const s = lineState(l);
  if (s !== "ordered") return s;
  return l.date && l.date < requestDay ? "already" : "ordered";
}

/** כמה חסר כרגע מול ההזמנה (לא שלילי) */
export const missingQty = (l: Pick<PurchaseLine, "qty" | "received">) => Math.max(0, Math.max(0, l.qty) - Math.max(0, l.received));

/** חסר באספקה (בעלים 16.11: "אם הגיע פחות משהוזמן התראה לאדמיניסטרציה ולבעלים - ולמסך העובד שהזמין") */
export const isShortfall = (s: RequestStatus) => s === "partial" || s === "short";

export const sameKey = (a: string | null | undefined, b: string | null | undefined) => {
  const x = (a ?? "").trim().toUpperCase();
  return Boolean(x) && x === (b ?? "").trim().toUpperCase();
};

const dayOf = (iso: string) => iso.slice(0, 10);
const addDays = addDaysYmd;

/** הזמנה שנפתחה עד כמה ימים לפני הבקשה עדיין נחשבת "בגללה" (המשרד הזמין בטלפון, העובד ביקש אחרי) */
export const ORDER_BEFORE_DAYS = 3;

export type OpenRequestRef = { id: string; itemKey: string | null; createdAt: string };

/**
 * הצעת שיוך לבקשה פתוחה: אותו מק"ט בלבד (מק"ט שנמצא לבקשה, ושורה בהזמנה). קודם הזמנה מהימים שסביב הבקשה או אחריה —
 * המוקדמת שבהן; אם אין — הזמנה פתוחה מלפני הבקשה (עוד לא הגיעה), האחרונה שבהן. שורה ש"לא קשורה" לבקשה הזו לא מוצעת שוב.
 */
export function suggestLine(req: OpenRequestRef, lines: PurchaseLine[], dismissed: (lineId: number) => boolean): PurchaseLine | null {
  if (!req.itemKey) return null;
  const day = dayOf(req.createdAt);
  const near = addDays(day, -ORDER_BEFORE_DAYS);
  const mine = lines.filter((l) => sameKey(l.itemKey, req.itemKey) && !dismissed(l.lineId));
  const after = mine.filter((l) => (l.date ?? "") >= near).sort((a, b) => (a.date ?? "").localeCompare(b.date ?? "") || a.lineId - b.lineId);
  if (after[0]) return after[0];
  const before = mine
    .filter((l) => (l.date ?? "") < near && lineState(l) !== "arrived" && lineState(l) !== "short" && l.open > EPS)
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || b.lineId - a.lineId);
  return before[0] ?? null;
}

/** "נמצא בחשבשבת בלי בקשה": שורות מהימים האחרונים שלא שויכו לשום בקשה ולא סומנו "לא קשור" */
export const UNLINKED_DAYS = 14;

export function unlinkedLines(lines: PurchaseLine[], linked: Set<number>, hidden: Set<number>, today: string, days = UNLINKED_DAYS): PurchaseLine[] {
  const from = addDays(today, -days);
  return lines
    .filter((l) => (l.date ?? "") >= from && !linked.has(l.lineId) && !hidden.has(l.lineId))
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || b.lineId - a.lineId);
}

/**
 * התאריך שמודדים מולו איחור של ספק (החלטת מנהל הפיתוח, 22.11.2026): תאריך שהספק אישר — זו ההתחייבות שלו — ואחרת התאריך המבוקש
 * בהזמנה. המבוקש נשאר מוצג לידו. המקום היחיד שמחליט; גם "רכש היום" וגם מסך התחנה עוברים כאן.
 */
export const lateDue = (requested: string | null | undefined, confirmed?: string | null): string | null => {
  const c = confirmed ? String(confirmed).slice(0, 10) : "";
  return c || requested || null;
};

/** באיחור: עוד מחכים לסחורה, והתאריך שמודדים מולו (שאישר הספק, אחרת המבוקש) עבר */
export const isLate = (status: RequestStatus, due: string | null, today: string, confirmed?: string | null) => {
  const when = lateDue(due, confirmed);
  return WAITING_STATUSES.includes(status) && Boolean(when) && (when as string) < today;
};

/** מה שמסך התחנה מקבל: סטטוס, מספר הזמנה, צפי וכמויות. בלי ספק ובלי מחיר */
export type StationPurchase = {
  status: RequestStatus;
  number: number | null;
  due: string | null;
  qty: number | null;
  received: number | null;
  late: boolean;
  /** תאריך שאישר הספק, כשיש (האיחור נמדד מולו; due נשאר המבוקש) */
  confirmed?: string;
};

export function stationPurchase(
  r: { status: string; po_number: number | string | null; po_due: string | null; po_qty: number | string | null; po_received: number | string | null; supplier_date?: string | null },
  today: string,
): StationPurchase {
  const status: RequestStatus = isRequestStatus(r.status) ? r.status : "open";
  const n = (v: number | string | null) => (v === null || v === undefined || v === "" ? null : Number(v));
  const due = r.po_due ? String(r.po_due).slice(0, 10) : null;
  const confirmed = r.supplier_date ? String(r.supplier_date).slice(0, 10) : "";
  return { status, number: n(r.po_number), due, qty: n(r.po_qty), received: n(r.po_received), late: isLate(status, due, today, confirmed), ...(confirmed ? { confirmed } : {}) };
}
