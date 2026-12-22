/**
 * The month's automatic export to Adkanit (the owner 15.12.2026, picked "ייצוא סוף חודש אוטומטי"): on the month's last working day the
 * administration gets the days still held back by an open alert; from the 1st of the next month (06:30 on, up to the 10th) the site makes
 * the month's adclock.dat batch by itself once no day is held, else says once a day how many days wait and where to fix them. The batch is
 * the same one a manager makes on /hours (download from "ייצוא לעדכנית"); carrying it into Adkanit's folder stays the server software's
 * `adkanit` module, unchanged. Pure.
 */
import { isWorkday } from "./alerts";

/** the day of the month on which the automatic export stops retrying (after it: by hand on /hours) */
export const MONTH_EXPORT_LAST_TRY_DAY = 10;
/** the time from which the 1st's export runs (Israel), after the night's quiet hours */
export const MONTH_EXPORT_AT = "06:30";
/** who made the batch, in attendance_exports.created_by */
export const MONTH_EXPORT_BY = "auto-month";

const pad = (n: number) => String(n).padStart(2, "0");

/** YYYY-MM → its first and last day */
export function monthBounds(month: string): { from: string; to: string } {
  const [y, m] = month.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${pad(last)}` };
}

export function prevMonth(month: string): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return m === 1 ? `${y - 1}-12` : `${y}-${pad(m - 1)}`;
}

/** the last working day of the month (no Friday, Saturday or holiday) */
export function lastWorkdayOfMonth(month: string): string {
  const { to } = monthBounds(month);
  let d = Number(to.slice(8, 10));
  while (d > 1 && !isWorkday(`${month}-${pad(d)}`)) d -= 1;
  return `${month}-${pad(d)}`;
}

export type MonthStep = { kind: "remind"; month: string; from: string; to: string } | { kind: "export"; month: string; from: string; to: string } | null;

/** what today asks for: the reminder on the last working day (the month so far), the export of the previous month on days 1–10 */
export function monthStep(today: string): MonthStep {
  const month = today.slice(0, 7);
  const day = Number(today.slice(8, 10));
  if (day >= 1 && day <= MONTH_EXPORT_LAST_TRY_DAY) {
    const pm = prevMonth(month);
    return { kind: "export", month: pm, ...monthBounds(pm) };
  }
  if (today === lastWorkdayOfMonth(month)) return { kind: "remind", month, from: `${month}-01`, to: today };
  return null;
}
