/**
 * ייצוא CSV: בניית הקובץ ושמו — מקום אחד לשאילתת הפקעות ולתעודות המשלוח.
 *
 * אחריות: עמודות, עטיפת תאים (פסיק / גרש / שורה חדשה), BOM לאקסל ושם הקובץ.
 * לא עושה: לא שולף נתונים (exportJobs / exportDeliveries) ולא מוריד את הקובץ בדפדפן.
 */
import { fileDate, fmtDate } from "./dates";

/** תא CSV: עוטפים בגרשיים כשיש פסיק, גרש או ירידת שורה */
function cell(value: unknown): string {
  const s = String(value ?? "");
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** BOM כדי ש־Excel יפתח עברית נכון */
export function csvText(head: string[], rows: unknown[][]): string {
  return "﻿" + [head, ...rows].map((line) => line.map(cell).join(",")).join("\r\n");
}

/** שם קובץ הייצוא עם תאריך היום בישראל (לא UTC): בין חצות ל־03:00 זה כבר היום החדש */
export function csvFileName(prefix: string, now: Date = new Date()): string {
  return `${prefix}-${fileDate(now)}.csv`;
}

export type JobCsvRow = {
  woNo: string;
  kindLabel: string;
  statusLabel: string;
  stationLabel: string;
  customer: string;
  orderNo: string;
  orderCode: string;
  itemCode: string;
  description: string;
  qty: number;
  dueDate: string;
  createdAt: string;
  createdBy: string;
  linked: string;
};

export const JOBS_CSV_HEAD = ["פקע", "סוג", "סטטוס", "תחנה", "לקוח", "הזמנת לקוח", "הזמנה פנימית", "מק״ט", "תיאור", "כמות", "נדרש", "נפתחה", "נפתחה ע״י", "מקושרת"];

export function jobsCsv(rows: JobCsvRow[]): string {
  return csvText(
    JOBS_CSV_HEAD,
    rows.map((r) => [r.woNo, r.kindLabel, r.statusLabel, r.stationLabel, r.customer, r.orderNo, r.orderCode, r.itemCode, r.description, r.qty, fmtDate(r.dueDate), fmtDate(r.createdAt), r.createdBy, r.linked]),
  );
}

export type DeliveryCsvRow = {
  docNo: string;
  date: string;
  status: string;
  customer: string;
  orderCode: string;
  orderNo: string;
  jobNo: string;
  itemCode: string;
  description: string;
  ordered: number;
  qty: number;
  createdBy: string;
  cancelReason: string;
};

export const DELIVERIES_CSV_HEAD = ["מס׳ תעודה", "תאריך", "סטטוס", "לקוח", "הזמנה פנימית", "הזמנת לקוח", "פקע", "מק״ט", "תיאור", "הוזמן", "סופק", "הפיק", "סיבת ביטול"];

export function deliveriesCsv(rows: DeliveryCsvRow[]): string {
  return csvText(
    DELIVERIES_CSV_HEAD,
    rows.map((r) => [r.docNo, r.date, r.status, r.customer, r.orderCode, r.orderNo, r.jobNo, r.itemCode, r.description, r.ordered, r.qty, r.createdBy, r.cancelReason]),
  );
}
