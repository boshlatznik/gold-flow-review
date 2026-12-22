/**
 * סדר התור בתחנה: לפי תאריך אספקה (מהמוקדם למאוחר), או מקובץ לפי DOT — הקבוצות לפי התאריך המוקדם בהן,
 * ובתוך כל מבלט שוב לפי תאריך. פקע בלי DOT — בסוף. ספירת DOT לגוון המשותף (DOT שחוזר בכמה פקעות).
 */
import { dotKey } from "./dies";

export type QueueSort = "due" | "dot";
type Orderable = { dueDate: string; woNo: string; dot?: string; dueWaiting?: boolean };
export type DueDir = "asc" | "desc";

/** בלי תאריך אספקה: ריק, או "ממתין ללא תאריך" (dueWaiting — ייתכן שנשאר תאריך ישן שמור) */
const undated = (r: Orderable) => !r.dueDate || Boolean(r.dueWaiting);

/** לפי תאריך אספקה; בלי תאריך תמיד בסוף — גם בסדר יורד. שוויון: לפי מספר פקע (תמיד עולה) */
export const byDue = (a: Orderable, b: Orderable, dir: DueDir = "asc") => {
  const ua = undated(a);
  const ub = undated(b);
  if (ua !== ub) return ua ? 1 : -1;
  const d = ua ? 0 : a.dueDate.localeCompare(b.dueDate) * (dir === "desc" ? -1 : 1);
  return d || a.woNo.localeCompare(b.woNo, "he", { numeric: true });
};

export function orderQueue<T extends Orderable>(rows: T[], sort: QueueSort, dir: DueDir = "asc"): T[] {
  const list = [...rows].sort((a, b) => byDue(a, b, dir));
  if (sort === "due") return list;
  const first = new Map<string, string>();
  for (const r of list) {
    const k = dotKey(r.dot ?? "");
    if (k && !first.has(k)) first.set(k, undated(r) ? "9999" : r.dueDate);
  }
  return list.sort((a, b) => {
    const ka = dotKey(a.dot ?? "");
    const kb = dotKey(b.dot ?? "");
    if (!ka !== !kb) return ka ? -1 : 1;
    if (ka !== kb) return (first.get(ka) ?? "").localeCompare(first.get(kb) ?? "") || ka.localeCompare(kb);
    return byDue(a, b);
  });
}

/** כמה פקעות בתור עם כל DOT (כל כתיב של אותו מבלט) */
export function dotCounts(rows: { dot?: string }[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const r of rows) {
    const k = dotKey(r.dot ?? "");
    if (k) m.set(k, (m.get(k) ?? 0) + 1);
  }
  return m;
}
