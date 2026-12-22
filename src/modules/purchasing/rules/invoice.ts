/**
 * מודול הרכש, חלק 6: חשבונית ספק — כללים טהורים. בעלים 12.11: "חשבונית ספק מקושרת אצלי לתעודת משלוח ספק או רק חשבונית לבד".
 * notes — כל שורה על שורת ת.מ. רכש בחשבשבת (הסחורה כבר נכנסה במלאי; שורה לא מקושרת הייתה מכניסה אותה שוב).
 * order — חשבונית לבד: השורות על שורות ההזמנה (בחשבשבת היא גם מכניסה למלאי ומורידה את היתרה בהזמנה).
 * בחשבשבת המסמך (קוד 7) נקלט במספר החשבונית של הספק — שם חשבשבת פוסלת כפילות. המספר שלנו (26/I00001) למעקב בלבד.
 * ⚠ קוד 7 עוד לא נוסה בחשבשבת האמיתית (17.11): קובץ ראשון למאגר הזמני, חשבונית אמיתית רק במילה של הבעלים.
 */
import { BOI_CODE, SHEKEL, type PoFileOrder } from "./po-file";
import { docNo } from "./doc-read";

export const INVOICE_BLOCK = 400_000;

export function invoiceNumber(year: number, seq: number): number {
  if (!Number.isInteger(seq) || seq < 1 || seq > 99_999) throw new Error("נגמרו מספרי החשבוניות לשנה");
  return (year % 100) * 1_000_000 + INVOICE_BLOCK + seq;
}

/** 26400001 → "26/I00001" */
export function invoiceNumberText(n: number | null | undefined): string {
  if (!n) return "";
  const rest = n % 1_000_000;
  if (n >= 10_000_000 && n < 100_000_000 && rest > INVOICE_BLOCK && rest < INVOICE_BLOCK + 100_000)
    return `${String(Math.floor(n / 1_000_000)).padStart(2, "0")}/I${String(rest - INVOICE_BLOCK).padStart(5, "0")}`;
  return String(n);
}

export type InvoiceKind = "notes" | "order";
export type BaseKind = "" | "receipt" | "order";

export type InvoiceHead = {
  kind: InvoiceKind;
  supplierKey: string;
  supplierName: string;
  invoiceNumber: string;
  invoiceDate: string;
  allocation: string;
  currency: string;
  subtotal: number;
  vat: number;
  total: number;
};

export type InvoiceLine = {
  itemKey: string;
  itemName: string;
  readText: string;
  qty: number;
  price: number;
  unit: string;
  baseKind: BaseKind;
  baseLineId: number | null;
  baseLineNo: number | null;
  baseDocNumber: number | null;
  /** בתעודה: כמה התקבל בשורה; בהזמנה: כמה נשאר לספק */
  baseQty: number | null;
  /** המחיר בהזמנה (להשוואה) */
  basePrice: number | null;
  baseCurrency: string;
};

/** מספר הקצאה (רפורמת החשבוניות): חובה בחשבונית מעל הסף, לפני מע"מ. 2026 מ־1.6: 5,000 ₪ — אזהרה בלבד, הבדיקה של רשות המסים */
export const ALLOCATION_FROM = 5_000;
export const VAT_RATE = 0.18;
const EPS = 1;
const money = (n: number) => n.toLocaleString("he-IL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const qtyText = (n: number) => n.toLocaleString("he-IL", { maximumFractionDigits: 3 });

export type InvoiceCheck = { stop: string[]; warn: string[] };

/**
 * לפני אישור ולפני הקובץ. duplicate — אותו ספק ואותו מספר חשבונית כבר אצלנו (לא מבוטלת) או בחשבשבת.
 */
export function checkInvoice(head: InvoiceHead, lines: InvoiceLine[], ctx: { duplicate: string; today: string; /** מע״מ המפעל (plants.vat_rate); חסר — VAT_RATE */ vatRate?: number }): InvoiceCheck {
  const stop: string[] = [];
  const warn: string[] = [];
  if (!head.supplierKey.trim()) stop.push("חסר הספק בחשבשבת (מפתח חשבון)");
  else if (head.supplierKey.trim().length > 15) stop.push("מפתח הספק ארוך מ־15 תווים");
  const no = docNo(head.invoiceNumber);
  if (!no) stop.push("חסר מספר חשבונית");
  else if (no.length > 9) stop.push("מספר החשבונית ארוך מ־9 ספרות — חשבשבת לא תקבל אותו כמספר מסמך");
  else if (head.invoiceNumber.replace(/\D/g, "").length !== head.invoiceNumber.replace(/[\s/-]/g, "").length) warn.push(`מספר החשבונית נשמר כספרות בלבד: ${no}`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(head.invoiceDate)) stop.push("חסר תאריך חשבונית");
  else if (head.invoiceDate > ctx.today) warn.push("תאריך החשבונית אחרי היום");
  if (ctx.duplicate) stop.push(ctx.duplicate);
  if (head.currency !== SHEKEL && !BOI_CODE[head.currency]) stop.push(`מטבע לא נתמך בקובץ: ${head.currency || "ריק"}`);
  if (!lines.length) stop.push("אין שורות");
  let sum = 0;
  lines.forEach((l, i) => {
    const at = `שורה ${i + 1}${l.itemKey ? ` (${l.itemKey})` : ""}`;
    if (!l.itemKey.trim()) stop.push(`${at}: חסר מק"ט`);
    else if (l.itemKey.trim().length > 20) stop.push(`${at}: מק"ט ארוך מ־20 תווים`);
    if (!(l.qty > 0)) stop.push(`${at}: כמות לא תקינה`);
    if (!(l.price >= 0)) stop.push(`${at}: מחיר לא תקין`);
    sum += l.qty * l.price;
    if (!l.baseKind || !l.baseLineId) {
      if (head.kind === "notes") stop.push(`${at}: לא מקושרת לשורה בתעודה — בחשבונית על תעודות כל שורה מקושרת (אחרת הסחורה תיכנס למלאי פעמיים)`);
      else warn.push(`${at}: לא מקושרת להזמנה — תיכנס לחשבשבת בלי להוריד יתרה`);
      return;
    }
    if (head.kind === "notes" && l.baseKind !== "receipt") stop.push(`${at}: בחשבונית על תעודות השורה מקושרת לתעודה, לא להזמנה`);
    if (head.kind === "order" && l.baseKind !== "order") stop.push(`${at}: בחשבונית לבד השורה מקושרת להזמנה`);
    if (l.baseQty !== null) {
      if (head.kind === "notes" && Math.abs(l.qty - l.baseQty) > 1e-6) warn.push(`${at}: ${qtyText(l.qty)} בחשבונית, ${qtyText(l.baseQty)} בתעודה`);
      if (head.kind === "order" && l.qty > l.baseQty + 1e-6) warn.push(`${at}: ${qtyText(l.qty)} בחשבונית, נשארו בהזמנה ${qtyText(l.baseQty)}`);
    }
    if (l.basePrice !== null && l.basePrice > 0 && (!l.baseCurrency || l.baseCurrency === head.currency) && l.price > l.basePrice * 1.005)
      warn.push(`${at}: מחיר ${money(l.price)} גבוה מההזמנה (${money(l.basePrice)})`);
    if (l.basePrice !== null && l.baseCurrency && l.baseCurrency !== head.currency) warn.push(`${at}: מטבע החשבונית (${head.currency}) שונה מההזמנה (${l.baseCurrency})`);
  });
  if (head.subtotal > 0 && Math.abs(sum - head.subtotal) > EPS) warn.push(`סכום השורות ${money(sum)} שונה מהסכום לפני מע"מ בחשבונית (${money(head.subtotal)})`);
  const base = head.subtotal > 0 ? head.subtotal : sum;
  const vatRate = ctx.vatRate ?? VAT_RATE;
  if (head.vat > 0 && Math.abs(head.vat - base * vatRate) > EPS) warn.push(`מע"מ ${money(head.vat)} — לא ${Math.round(vatRate * 10000) / 100}% מ־${money(base)}`);
  if (head.total > 0 && head.subtotal > 0 && Math.abs(head.total - head.subtotal - head.vat) > EPS) warn.push(`הסה"כ ${money(head.total)} לא שווה לפני מע"מ + מע"מ`);
  if (!head.allocation && head.currency === SHEKEL && base >= ALLOCATION_FROM) warn.push(`חסר מספר הקצאה (חשבונית מעל ${money(ALLOCATION_FROM)} ₪ לפני מע"מ)`);
  return { stop, warn };
}

/** הקובץ לחשבשבת: חשבונית רכש, קוד 7. מספר המסמך = מספר החשבונית של הספק; שורה 87 = מספר ההקצאה */
export function invoiceFileOrder(head: InvoiceHead, lines: InvoiceLine[], ours: string, rates: Record<string, number>): PoFileOrder {
  return {
    code: 7,
    supplierKey: head.supplierKey.trim(),
    number: Number(docNo(head.invoiceNumber)),
    docDate: head.invoiceDate,
    details: `חשבונית ספק ${head.invoiceNumber} · ${ours} · GOLD FLOW`,
    due: head.invoiceDate,
    allocation: head.allocation,
    rates,
    lines: lines.map((l) => ({
      itemKey: l.itemKey.trim(),
      itemName: l.itemName,
      qty: l.qty,
      price: l.price,
      currency: head.currency,
      unit: l.unit,
      due: null,
      baseLineId: l.baseLineId ?? undefined,
      baseLineNo: l.baseLineNo ?? undefined,
    })),
  };
}
