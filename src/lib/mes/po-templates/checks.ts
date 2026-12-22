/**
 * הבדיקות של הזמנה שנקראה (P2): יש שורות, לכל שורה כמות, יש מספר הזמנה, יש לקוח (שם או ח.פ.), וסכום השורות תואם למסמך.
 * מהן נגזרת הוודאות (confidence) — לא ממה שהמודל אמר על עצמו — והן שקובעות אם קריאה של תבנית מתקבלת.
 * טהור.
 */
import type { PulledOrder } from "@/lib/mes/po-read";
import type { ReadCheck } from "./types";

const qtyOf = (v: string) => Number(String(v ?? "").replace(/[^\d.]/g, "")) || 0;

export function readChecks(order: Pick<PulledOrder, "lines" | "orderNo" | "customer" | "taxId" | "totalsCheck">): ReadCheck[] {
  const lines = order.lines ?? [];
  const noQty = lines.filter((l) => qtyOf(l.qty) <= 0).length;
  const totals = order.totalsCheck;
  return [
    { id: "lines", ok: lines.length > 0, note: lines.length ? "" : "לא נקראו שורות" },
    { id: "qty", ok: lines.length ? noQty === 0 : null, note: noQty ? `${noQty} שורות בלי כמות` : "" },
    { id: "orderNo", ok: Boolean(order.orderNo?.trim()), note: order.orderNo?.trim() ? "" : "אין מספר הזמנה" },
    { id: "customer", ok: Boolean(order.customer?.trim() || order.taxId?.trim()), note: order.customer?.trim() || order.taxId?.trim() ? "" : "לא זוהה לקוח" },
    // סכום שלא נבדק (אין סכום במסמך, או בסיס המחיר לא ברור) לא מעלה ולא מוריד
    { id: "totals", ok: !totals || totals.skipped || totals.docTotal === null ? null : totals.ok, note: totals && !totals.ok ? totals.note : "" },
  ];
}

/** החלק של הבדיקות שעברו, מתוך אלה שנבדקו. בלי שורות — 0 */
export function confidenceOf(checks: ReadCheck[]): number {
  if (checks.find((c) => c.id === "lines")?.ok === false) return 0;
  const counted = checks.filter((c) => c.ok !== null);
  if (!counted.length) return 0;
  return Math.round((counted.filter((c) => c.ok).length / counted.length) * 100) / 100;
}

/** קריאה של תבנית מתקבלת רק כשיש שורות, לכולן כמות, יש מספר הזמנה, והסכום לא סותר את המסמך. אחרת — הקריאה הרגילה */
export function templateReadOk(checks: ReadCheck[]): boolean {
  const of = (id: ReadCheck["id"]) => checks.find((c) => c.id === id)?.ok;
  return of("lines") === true && of("qty") === true && of("orderNo") === true && of("totals") !== false;
}
