/**
 * מודול הרכש, חלק 2: הזמנת רכש ב־GOLD FLOW — כללים טהורים (גם לדפדפן ולבדיקות).
 *
 * החלטות הבעלים:
 * - 3.11: טווח מספרים משלנו (כן). 26200001 = שנה + 2 + מונה, מוצג 26/R00001.
 * - 12.11: "בהתחלה הכל באישורי או אדמיניסטרציה" — כל הזמנה, בכל סכום, באישור בעלים או אדמיניסטרציה (אחד מספיק).
 * - 12.11: "לא מאשר אוטומטית" — מחיר גבוה מהרכש האחרון מסומן לאישור, אף פעם לא עובר לבד. "שנינו" — כל אחד מהשניים מאשר.
 * - 4.11 (תכנית): קודם חשבשבת, ורק אחר כך הספק. שינוי אחרי אישור — אישור מחדש. מטבע לשורה, הכותרת בשקלים.
 * הגבולות של הקובץ לחשבשבת (rules/hash-guard.ts): מק"ט עד 20, חשבון ספק עד 15, כמות ומחיר עד 999,999.999.
 */
import { isTempKey } from "@/modules/purchasing/rules/board";

export const ORDER_STATUSES =["draft", "approved", "cancelled"] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ORDER_STATUS_HE: Record<OrderStatus, string> = {
  draft: "טיוטה",
  approved: "אושרה",
  cancelled: "בוטלה",
};

/** הטווח שלנו בתוך שנה: YY 2 NNNNN */
export const NUMBER_BLOCK = 200_000;

/** המספר של ההזמנה ה־seq בשנה: 2026, 1 → 26200001 */
export function poNumber(year: number, seq: number): number {
  if (!Number.isInteger(seq) || seq < 1 || seq > 99_999) throw new Error("נגמרו המספרים לשנה");
  return (year % 100) * 1_000_000 + NUMBER_BLOCK + seq;
}

/** 26200001 → "26/R00001". מספר שלא בטווח שלנו (הזמנה שהוקלדה בחשבשבת) — כמו שהוא */
export function poNumberText(n: number | null | undefined): string {
  if (!n) return "";
  const yy = Math.floor(n / 1_000_000);
  const rest = n % 1_000_000;
  if (n >= 10_000_000 && n < 100_000_000 && rest > NUMBER_BLOCK && rest < NUMBER_BLOCK + 100_000) return `${String(yy).padStart(2, "0")}/R${String(rest - NUMBER_BLOCK).padStart(5, "0")}`;
  return String(n);
}

export const isOurNumber = (n: number | null | undefined) => poNumberText(n).includes("/R");

/** המטבעות של חשבשבת (שורות 20 / 25 בקובץ), כמו שהם מופיעים שם */
export const CURRENCIES = ['ש"ח', "דולר", "אירו", "ליש"] as const;
export const isCurrency = (v: string) => (CURRENCIES as readonly string[]).includes(v);

export type OrderLineInput = {
  itemKey: string;
  itemName: string;
  details: string;
  qty: number;
  unit: string;
  price: number;
  currency: string;
  due: string | null;
  jobNo: string;
  requestId: string | null;
  lastPrice: number | null;
  lastCurrency: string | null;
  lastNumber: number | null;
  lastDate: string | null;
};

export type OrderHeaderInput = {
  supplierKey: string;
  supplierName: string;
  due: string | null;
  note: string;
  internalNote: string;
  /** רמת דחיפות (בעלים 22.11): מודפסת בהזמנה, והספק מתבקש לאשר תאריך אספקה לפיה */
  urgency: Urgency;
};

/** רמות הדחיפות של הזמנת רכש (בעלים 22.11): רגיל (ברירת המחדל) ודחוף. אין רמה שלישית */
export const URGENCIES = ["regular", "urgent"] as const;
export type Urgency = (typeof URGENCIES)[number];
export const URGENCY_HE: Record<Urgency, string> = { regular: "רגיל", urgent: "דחוף" };

/**
 * תאריך שאישר הספק (רישום בלבד): ריק = מבטלים. אחרת YYYY-MM-DD אמיתי, לא לפני תאריך ההזמנה. מחזיר את התאריך (או "") או זורק.
 * לא נוגע בתאריך האספקה של ההזמנה, ולא בקובץ לחשבשבת.
 */
export function parseSupplierDate(v: unknown, orderDate: string | null): string {
  if (v === undefined || v === null || v === "") return "";
  const s = String(v).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) throw new Error("תאריך לא תקין — YYYY-MM-DD");
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCFullYear() !== Number(m[1]) || d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) throw new Error("תאריך לא קיים");
  if (orderDate && s < orderDate.slice(0, 10)) throw new Error("התאריך שאישר הספק לא יכול להיות לפני תאריך ההזמנה");
  return s;
}

/** הספק אישר תאריך מאוחר מהתאריך המבוקש (אדום ברשימה ובהזמנה). בלי אחד מהם — לא */
export function supplierDateLate(confirmed: string | null | undefined, requested: string | null | undefined): boolean {
  return Boolean(confirmed && requested && String(confirmed).slice(0, 10) > String(requested).slice(0, 10));
}

/** ערך מהמסך / מהמסד → רמה. ריק או חסר: רגיל. ערך לא מוכר: שגיאה (לא מנחשים) */
export function parseUrgency(v: unknown): Urgency {
  if (v === undefined || v === null || v === "") return "regular";
  const found = URGENCIES.find((u) => u === v);
  if (!found) throw new Error("רמת דחיפות לא מוכרת");
  return found;
}

/**
 * השורה שבהזמנה לספק (ב־PDF ובמייל): הרמה, ובקשה לאשר תאריך אספקה לפיה. בדחוף — הבקשה מפורשת יותר.
 * התאריך עצמו נשאר חובה בהזמנה: הדחיפות לא מחליפה אותו.
 */
export function urgencyLine(u: Urgency): string {
  return u === "urgent" ? "דחיפות: דחוף — נא לאשר תאריך אספקה לפי הדחיפות" : "דחיפות: רגיל — נא לאשר תאריך אספקה";
}

/** גוף המייל לספק. הדחיפות והבקשה לאשר תאריך — לפני בקשת האישור הרגילה, ובדחוף גם בנושא (subjectPrefix) */
export function orderMailText(o: { no: string; company: string; confirmText: string; urgency: Urgency; sender: string }): string {
  return [`שלום,`, ``, `מצורפת הזמנת רכש מס׳ ${o.no} מ${o.company}.`, urgencyLine(o.urgency), o.confirmText, ``, `תודה,`, o.sender, o.company].join("\n");
}
export const mailSubject = (no: string, company: string, u: Urgency) => `${u === "urgent" ? "דחוף · " : ""}הזמנת רכש ${no} · ${company}`;

/** ה"פרטים" של ההזמנה בקובץ לחשבשבת (שורה 13): בדחוף מתחיל ב"דחוף". ברגיל — בדיוק כמו שהיה, בית אחר בית */
export function fileDetails(note: string, numberText: string, u: Urgency): string {
  const base = note || `הזמנת רכש ${numberText} · GOLD FLOW`;
  return u === "urgent" ? `דחוף · ${base}` : base;
}

/** פריט שכבר בהזמנה פתוחה אחרת (שלנו או בחשבשבת) */
export type OpenElsewhere = { itemKey: string; where: string };

export type OrderCheck = { stop: string[]; warn: string[] };

const MAX_NUM = 999_999.999;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** כמה עלה המחיר מול הרכש האחרון (באחוזים), באותו מטבע בלבד. null — אין למה להשוות */
export function priceRise(line: Pick<OrderLineInput, "price" | "currency" | "lastPrice" | "lastCurrency">): number | null {
  if (!line.lastPrice || line.lastPrice <= 0 || !line.price) return null;
  if ((line.lastCurrency ?? line.currency) !== line.currency) return null;
  const pct = ((line.price - line.lastPrice) / line.lastPrice) * 100;
  return Math.round(pct * 10) / 10;
}

const fmt = (n: number) => n.toLocaleString("he-IL", { maximumFractionDigits: 3 });

/**
 * מה עוצר אישור (stop) ומה רק מסומן לאישור (warn). stop — מה שחשבשבת תדחה או תחתוך בשקט, או הזמנה לא שלמה.
 * warn — מחיר גבוה מהקודם (אף פעם לא מאושר לבד), בלי מחיר, פריט שכבר בהזמנה פתוחה, טקסט שיחתך.
 */
export function checkOrder(head: OrderHeaderInput, lines: OrderLineInput[], elsewhere: OpenElsewhere[] = []): OrderCheck {
  const stop: string[] = [];
  const warn: string[] = [];
  if (!head.supplierKey.trim()) stop.push("חסר ספק (מפתח החשבון בחשבשבת)");
  else if (head.supplierKey.trim().length > 15) stop.push("מפתח הספק ארוך מ־15 תווים");
  if (head.due && !DATE.test(head.due)) stop.push("תאריך אספקה לא תקין");
  if (!lines.length) stop.push("אין שורות בהזמנה");
  const seen = new Map<string, number>();
  lines.forEach((l, i) => {
    const n = i + 1;
    const key = l.itemKey.trim();
    if (!key) stop.push(`שורה ${n}: חסר מק"ט`);
    else if (key.length > 20) stop.push(`שורה ${n}: מק"ט ארוך מ־20 תווים`);
    // PURCHASING-V2: פריט שנפתח ב־GOLD FLOW ועוד לא בחשבשבת — המשרד פותח אותו שם ומחבר, ורק אז מאשרים
    else if (isTempKey(key)) stop.push(`שורה ${n}: מק"ט זמני ${key} — לפתוח את הפריט בחשבשבת ולחבר את המק"ט`);
    if (!(l.qty > 0)) stop.push(`שורה ${n}: כמות חייבת להיות גדולה מאפס`);
    else if (l.qty > MAX_NUM) stop.push(`שורה ${n}: כמות גדולה מדי`);
    if (l.price < 0) stop.push(`שורה ${n}: מחיר שלילי`);
    else if (l.price > MAX_NUM) stop.push(`שורה ${n}: מחיר גדול מדי`);
    if (!isCurrency(l.currency)) stop.push(`שורה ${n}: מטבע לא מוכר (${l.currency || "ריק"})`);
    if (l.due && !DATE.test(l.due)) stop.push(`שורה ${n}: תאריך אספקה לא תקין`);
    if (l.jobNo.length > 20) stop.push(`שורה ${n}: מספר פקע ארוך מ־20 תווים`);
    if (!l.price) warn.push(`שורה ${n}: בלי מחיר`);
    const rise = priceRise(l);
    if (rise !== null && rise > 0.05)
      warn.push(`שורה ${n}: מחיר גבוה מהרכש האחרון ב־${fmt(rise)}% (${fmt(l.lastPrice!)} → ${fmt(l.price)} ${l.currency}) — לאישור`);
    if (l.itemName.length > 100) warn.push(`שורה ${n}: שם הפריט ייחתך ל־100 תווים`);
    if (l.details.length > 250) warn.push(`שורה ${n}: הפרטים ייחתכו ל־250 תווים`);
    if (key) {
      const up = key.toUpperCase();
      const first = seen.get(up);
      if (first) warn.push(`שורה ${n}: אותו מק"ט כמו בשורה ${first}`);
      else seen.set(up, n);
      const other = elsewhere.find((e) => e.itemKey.trim().toUpperCase() === up);
      if (other) warn.push(`שורה ${n}: ${key} כבר בהזמנה פתוחה (${other.where})`);
    }
  });
  if (head.note.length > 250) warn.push("ההערה לספק תיחתך ל־250 תווים");
  return { stop, warn };
}

/**
 * עיגול לאגורה, חצי כלפי מעלה (מהאפס), אחרי ניקוי שגיאת הנקודה הצפה: 1.25 × 18% = 0.22499999999999998 בנקודה צפה —
 * עד 1.12 זה ירד ל־0.22 במקום 0.23, ו־1 × 1.005 ל־1.00 במקום 1.01. toPrecision(12) מחזיר את הערך שהתכוונו אליו לפני העיגול.
 */
export function cents(n: number): number {
  if (!Number.isFinite(n)) return 0;
  const a = Math.round(Number((Math.abs(n) * 100).toPrecision(12)));
  return (Math.sign(n) * a) / 100 || 0;
}

/** סכומים לפי מטבע (בלי המרה: השער נקבע בחשבשבת ביום המסמך). כל שורה מעוגלת לאגורה ואז נסכמת — כמו ב־PDF (po-doc.ts) */
export function totalsByCurrency(lines: Pick<OrderLineInput, "qty" | "price" | "currency">[]): { currency: string; total: number }[] {
  const by = new Map<string, number>();
  for (const l of lines) by.set(l.currency, cents((by.get(l.currency) ?? 0) + cents(l.qty * l.price)));
  return [...by.entries()].map(([currency, total]) => ({ currency, total }));
}

/** מטבע של הרכש האחרון כפי שחשבשבת מחזירה ("$", "אירו", "€") → המטבע בהזמנה */
export function currencyOf(v: string | null | undefined): string {
  const s = (v ?? "").trim();
  if (!s || s === "₪" || s === 'ש"ח' || s === "שח") return 'ש"ח';
  if (s === "$" || /דולר|usd/i.test(s)) return "דולר";
  if (s === "€" || /אירו|eur/i.test(s)) return "אירו";
  if (s === "£" || /ליש|gbp/i.test(s)) return "ליש";
  return s;
}
