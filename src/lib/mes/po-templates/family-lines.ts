/**
 * עזרים משותפים לכללי הלקוחות (custb / mes / custe / brody): כמות, מחיר וסכום של שורה שנקראה, והערה למי שפותח את ההזמנה.
 * טהור. לא מחליט כלום — הכללים עצמם בקובץ של כל לקוח.
 */
import type { PulledLine, PulledOrder } from "@/lib/mes/po-read";

const round2 = (n: number) => Math.round(Number((n * 100).toPrecision(12))) / 100;

/** הכמות כמספר. ריק / לא מספר — 0 */
export const qtyOf = (v: string | undefined) => Number(String(v ?? "").replace(/[^\d.]/g, "")) || 0;

/** המחיר כמספר, או NaN כשאין מחיר */
export function priceOf(v: string | undefined): number {
  const text = String(v ?? "").trim().replace(",", ".");
  const n = Number(text);
  return text && Number.isFinite(n) && n >= 0 ? n : NaN;
}

/** מק״ט אמיתי (לא ריק ולא "—") */
export const realCode = (v: string | undefined) => {
  const c = String(v ?? "").trim();
  return c && c !== "—" ? c : "";
};

/**
 * סכום השורה: מה שמודפס במסמך כשיש, אחרת כמות × מחיר (מחיר לאלף — חלקי 1,000), מעוגל לאגורה כמו בהזמנה של הלקוח.
 * בלי מחיר — 0.
 */
export function lineSum(line: Pick<PulledLine, "qty" | "unitPrice" | "priceUnit" | "lineTotal">): number {
  const printed = priceOf(String(line.lineTotal ?? "").replace(/,/g, ""));
  if (printed > 0) return round2(printed);
  const price = priceOf(line.unitPrice);
  const qty = qtyOf(line.qty);
  if (!(price >= 0) || !(qty > 0)) return 0;
  return round2((qty * price) / (line.priceUnit === 1000 ? 1000 : 1));
}

export const linesSum = (lines: Pick<PulledLine, "qty" | "unitPrice" | "priceUnit" | "lineTotal">[]) => round2(lines.reduce((sum, l) => sum + lineSum(l), 0));

/** הערה למי שפותח את ההזמנה (מוצגת בתור האישורים ובמסך ההזמנה). אותה הערה לא נכנסת פעמיים */
export function withNote<T extends Pick<PulledOrder, "layoutNotes">>(order: T, note: string): T {
  const have = order.layoutNotes ?? [];
  return have.includes(note) ? order : { ...order, layoutNotes: [...have, note] };
}

/** טקסט להשוואה: בלי רווחים כפולים וסימני פיסוק */
export const plainText = (v: string | undefined) => String(v ?? "").toLowerCase().replace(/["״'׳.,:;()\s-]+/g, " ").trim();
