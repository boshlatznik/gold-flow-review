/**
 * מה שהזמנת הרכש מדפיסה (CTO + הבעלים 29.11, 26/R00002): אותה תבנית כמו תעודת המשלוח והצעת המחיר — המטבע בתוך התאים (בלי עמודת מטבע),
 * ת. אספקה רק כשיש, סכומים מתחת לעמודת הסה״כ (לפני מע״מ, מע״מ 18%, סה״כ לתשלום), ובלי שם הלקוח שלנו על הזמנה לספק.
 * לא עושה: לא מצייר (po-pdf.server.ts) ולא קורא מהמסד.
 */
import { cents, currencyOf } from "./order";

export const VAT_RATE = 0.18;

export type PoDocLineIn = { itemKey: string; itemName: string; details: string; qty: number; unit: string; price: number; currency: string; due: string | null };

export type PoDocRow = { n: number; key: string; name: string; details: string; qty: string; price: string; total: string; due: string };
export type PoDocTotal = { currency: string; net: string; vat: string; gross: string };
export type PoDoc = { rows: PoDocRow[]; showDue: boolean; totals: PoDocTotal[] };

const SYMBOL: Record<string, string> = { 'ש"ח': "₪", דולר: "$", אירו: "€", ליש: "£" };
export const currencySymbol = (c: string) => SYMBOL[currencyOf(c)] ?? currencyOf(c);

const money = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const priceNum = (n: number) => n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 4 });
const qtyNum = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 3 });

/**
 * הפרטים של שורה בלי שם הלקוח שלנו (CTO 29.11: "Never print our end customer's name anywhere on a supplier PO").
 * שורות ישנות נשמרו "פקע 1003374 · לקוח ד בע״מ": הקטע ששווה לשם לקוח (בלי הבדל רווחים / גרשיים) יורד.
 */
export function withoutCustomer(details: string, customers: string[]): string {
  const norm = (s: string) => s.replace(/["'״׳`]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
  const names = new Set(customers.map(norm).filter((n) => n.length >= 2));
  if (!names.size) return details;
  return details
    .split(" · ")
    .filter((part) => !names.has(norm(part)))
    .join(" · ");
}

/** dates: תאריך לשורה (YYYY-MM-DD) → טקסט להדפסה */
/** vatRate — מע״מ המפעל (plants.vat_rate); ברירת המחדל VAT_RATE = אות הזהב */
export function poDoc(lines: PoDocLineIn[], fmtDay: (ymd: string) => string, vatRate = VAT_RATE): PoDoc {
  const totals = new Map<string, number>();
  const rows = lines.map((l, i) => {
    const cur = currencyOf(l.currency);
    const sym = currencySymbol(cur);
    const total = cents(l.qty * l.price);
    totals.set(cur, cents((totals.get(cur) ?? 0) + total));
    return {
      n: i + 1,
      key: l.itemKey,
      name: l.itemName,
      details: l.details,
      qty: `${qtyNum(l.qty)}${l.unit ? ` ${l.unit}` : ""}`,
      price: `${sym} ${priceNum(l.price)}`,
      total: `${sym} ${money(total)}`,
      due: l.due ? fmtDay(l.due) : "",
    };
  });
  return {
    rows,
    showDue: rows.some((r) => r.due),
    totals: [...totals].map(([cur, net]) => {
      const sym = currencySymbol(cur);
      const vat = cents(net * vatRate);
      return { currency: cur, net: `${sym} ${money(net)}`, vat: `${sym} ${money(vat)}`, gross: `${sym} ${money(cents(net + vat))}` };
    }),
  };
}
