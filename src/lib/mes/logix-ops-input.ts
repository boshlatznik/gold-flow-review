/**
 * LOGIX שלב 2: קלט הפעולות (בדיקה ונרמול) והשם של המודול. בלי מסד ובלי .server, כדי שקובצי ה־API (שהמסכים מייבאים) יוכלו
 * לייבא אותם בראש הקובץ. logix-ops.server.ts מייצא אותם מחדש.
 */
import { MesError, obj, str } from "@/lib/mes/api/core";

export const LOGIX_MODULE = "logix_ops";
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const dateOrNull = (v: unknown, label: string): string | null => {
  if (v === null || v === undefined || v === "") return null;
  const s = String(v).trim();
  if (!DATE.test(s) || Number.isNaN(Date.parse(`${s}T12:00:00Z`))) throw new MesError(`${label}: תאריך בפורמט YYYY-MM-DD`);
  return s;
};
export const partOf = (v: unknown) => {
  const n = Math.floor(Number(v ?? 1));
  return Number.isFinite(n) && n >= 1 && n <= 50 ? n : 1;
};

export const requestedInput = (input: unknown) => {
  const o = obj(input);
  return { orderId: str(o.orderId, 80), part: partOf(o.part), date: dateOrNull(o.date, "תאריך מבוקש") };
};

export const proposeInput = (input: unknown) => {
  const o = obj(input);
  const kind = o.kind === "note" ? "note" : "promise";
  return {
    kind: kind as "promise" | "note",
    orderId: str(o.orderId, 80),
    part: partOf(o.part),
    date: dateOrNull(o.date, "תאריך"),
    requested: dateOrNull(o.requested, "תאריך מבוקש"),
    source: o.source === "agent" ? ("agent" as const) : undefined,
    subject: str(o.subject, 120),
    text: str(o.text, 1000),
  };
};

export const decideInput = (input: unknown) => {
  const o = obj(input);
  return { id: str(o.id, 80), approve: o.approve === true, reason: str(o.reason, 300) };
};

export const promisedInput = (input: unknown) => {
  const o = obj(input);
  return { orderId: str(o.orderId, 80), part: partOf(o.part), date: dateOrNull(o.date, "תאריך מובטח"), reason: str(o.reason, 300) };
};

export const ackInput = (input: unknown) => ({ id: str(obj(input).id, 80) });
