/**
 * The quantity typed on an order line (QA F14, 13.12.2026: a line typed "-500", "0.4" or "1,000" was silently dropped on save, and the
 * order opened without it). The screen (rules/order-missing) and the server (openPurchaseOrder) read it the same way:
 * • "1,000" / "12,500,000" — thousands separators, the way the customer's document writes it (as rules/die-line reads a pulled line);
 * • blank — no quantity (a line with no quantity is not saved, as before);
 * • negative, a fraction ("0.4", "1,5") or not a number ("abc") — refused with a clear message, never dropped.
 */

/** The number in the typed quantity. Blank = 0; not a number = NaN (so it is refused, not read as 0) */
export function orderQtyValue(v: unknown): number {
  if (typeof v === "number") return v;
  if (v === null || v === undefined) return 0;
  const text = String(v).trim();
  if (!text) return 0;
  // 1,000 · 12,500,000: a comma before each group of three digits is a thousands separator
  if (/^[+-]?\d{1,3}(,\d{3})+$/.test(text)) return Number(text.replace(/,/g, ""));
  // any other comma is a decimal point (1,5), as in prices — a fraction, refused below
  const s = text.replace(",", ".");
  if (!/^[+-]?(\d+\.?\d*|\.\d+)$/.test(s)) return NaN;
  return Number(s);
}

export type OrderQtyIssue = "nan" | "negative" | "fraction";

/** What is wrong with the quantity, or null when it is a whole number of zero or more */
export function orderQtyIssue(qty: number): OrderQtyIssue | null {
  if (!Number.isFinite(qty)) return "nan";
  if (qty < 0) return "negative";
  if (!Number.isInteger(qty)) return "fraction";
  return null;
}

/** The server's refusal (and the screen's, in Hebrew), naming the line and what was typed */
export function orderQtyRefusal(lineNo: number, typed: string): string {
  return `שורה ${lineNo}: הכמות "${typed}" לא תקינה — מקלידים מספר שלם חיובי (למשל 1000 או 1,000)`;
}
