/**
 * גאנט הייצור: כללים טהורים — מצב הפס (בזמן / בסיכון / באיחור / לא שוחרר), פער בימים, ציר ימי העבודה,
 * ומה מותר בהזזה (עבר נעול, התחלה נעולה אחרי כניסה לתחנה, סיבה חובה).
 *
 * לא עושה: לא קורא למסד (gantt-api.ts) ולא מתזמן: אין קיבולת, אין אופטימיזציה ואין תזמון לשעה.
 * הצמדה: יום עבודה אחד = משמרת אחת (אין במערכת הגדרת משמרות).
 */
import { isoDate } from "./business-days";

export type PlanState = "ok" | "risk" | "late" | "pending";

export const PLAN_STATE_LABEL: Record<PlanState, string> = {
  ok: "בזמן",
  risk: "בסיכון",
  late: "באיחור",
  pending: "לא שוחרר",
};

export type GanttRange = "week" | "14" | "month";

/** כמה ימים קלנדריים קדימה בכל תצוגה. אחורה תמיד שבוע */
export const RANGE_AHEAD: Record<GanttRange, number> = { week: 7, "14": 14, month: 30 };
export const RANGE_BACK = 7;

export type WorkdayFn = (date: Date) => boolean;

function parse(ymd: string): Date {
  const [y, m, d] = ymd.slice(0, 10).split("-").map(Number);
  return new Date(y ?? 2026, (m ?? 1) - 1, d ?? 1);
}

/** ימים קלנדריים מ־from עד to (חיובי = to מאוחר) */
export function calDays(from: string, to: string): number {
  if (!from || !to) return 0;
  return Math.round((parse(to).getTime() - parse(from).getTime()) / 86_400_000);
}

/** ימי העבודה שעל הציר: שבוע אחורה ועד סוף התצוגה קדימה. סופי שבוע וחגים מקופלים (לא מופיעים) */
export function windowDays(today: string, range: GanttRange, isWorkday: WorkdayFn): string[] {
  const days: string[] = [];
  const cursor = parse(today);
  cursor.setDate(cursor.getDate() - RANGE_BACK);
  const end = parse(today);
  end.setDate(end.getDate() + RANGE_AHEAD[range]);
  while (cursor <= end) {
    if (isWorkday(cursor)) days.push(isoDate(cursor));
    cursor.setDate(cursor.getDate() + 1);
  }
  return days;
}

/** יום עבודה: התאריך עצמו אם הוא יום עבודה, אחרת הבא אחריו (dir=1) או שלפניו (dir=-1) */
export function snapWorkday(ymd: string, isWorkday: WorkdayFn, dir: 1 | -1 = 1): string {
  const cursor = parse(ymd);
  for (let i = 0; i < 40 && !isWorkday(cursor); i++) cursor.setDate(cursor.getDate() + dir);
  return isoDate(cursor);
}

/** הזזה ב־n ימי עבודה (שלילי = אחורה) */
export function shiftWorkdays(ymd: string, n: number, isWorkday: WorkdayFn): string {
  const cursor = parse(snapWorkday(ymd, isWorkday, n < 0 ? -1 : 1));
  let left = Math.abs(n);
  const step = n < 0 ? -1 : 1;
  while (left > 0) {
    cursor.setDate(cursor.getDate() + step);
    if (isWorkday(cursor)) left -= 1;
  }
  return isoDate(cursor);
}

/** כמה ימי עבודה בין שני תאריכים (חיובי = to מאוחר). אותו יום = 0 */
export function workdayGap(from: string, to: string, isWorkday: WorkdayFn): number {
  if (!from || !to || from === to) return 0;
  const sign = to > from ? 1 : -1;
  const a = parse(sign > 0 ? from : to);
  const b = parse(sign > 0 ? to : from);
  let count = 0;
  const cursor = new Date(a);
  while (cursor < b) {
    cursor.setDate(cursor.getDate() + 1);
    if (isWorkday(cursor)) count += 1;
  }
  return sign * count;
}

/**
 * מצב הפס והפער בימים מול הנדרש ללקוח.
 * • לא שוחרר: אפור, בלי פער.
 * • הסתיימה: באיחור אם הסיום בפועל (או המתוכנן) אחרי הנדרש.
 * • פתוחה: באיחור כשהנדרש כבר עבר; בסיכון כשהסיום המתוכנן אחרי הנדרש; אחרת בזמן.
 */
export function planState(input: { status: string; due: string; planEnd: string; actualEnd?: string; today: string }): { state: PlanState; gap: number } {
  const { status, due, planEnd, actualEnd, today } = input;
  if (status === "draft") return { state: "pending", gap: 0 };
  if (!due) return { state: "ok", gap: 0 };
  if (status === "done") {
    const end = actualEnd || planEnd;
    const gap = calDays(due, end);
    return gap > 0 ? { state: "late", gap } : { state: "ok", gap: 0 };
  }
  if (today > due) return { state: "late", gap: calDays(due, planEnd > today ? planEnd : today) };
  if (planEnd > due) return { state: "risk", gap: calDays(due, planEnd) };
  return { state: "ok", gap: 0 };
}

/** פער לכתיבה על הפס: "+2" */
export function gapText(gap: number): string {
  return gap > 0 ? `+${gap}` : "";
}

export type PlanEdit = {
  status: string;
  /** הפקע כבר נכנסה לתחנה (יש ריצה): ההתחלה נעולה */
  startLocked: boolean;
  /** בן של קומבינציה שעוד לא התפצל: זז רק עם הקומבינציה */
  heldChild: boolean;
  oldStart: string;
  oldEnd: string;
  start: string;
  end: string;
  due: string;
  today: string;
};

/** הזזה חוקית? מחזיר הסבר כשלא */
export function planEditError(edit: PlanEdit, isWorkday: WorkdayFn): string {
  if (edit.status === "draft") return "הפקע עוד לא שוחררה. משחררים אותה קודם (פעולת השחרור הקיימת)";
  if (edit.status === "done" || edit.status === "cancelled") return "הפקע סגורה. העבר נשאר כמו שהיה";
  if (edit.heldChild) return "פקע בן שחולקת גיליון זזה רק עם הקומבינציה";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(edit.start) || !/^\d{4}-\d{2}-\d{2}$/.test(edit.end)) return "חסר תאריך התחלה או סיום";
  if (edit.end < edit.start) return "הסיום לפני ההתחלה";
  if (!isWorkday(parse(edit.start)) || !isWorkday(parse(edit.end))) return "התאריכים נצמדים לימי עבודה (משמרת), לא לסוף שבוע או חג";
  if (edit.start !== edit.oldStart) {
    if (edit.startLocked) return "הפקע כבר נכנסה לתחנה: ההתחלה נעולה, זז רק הסיום";
    if (edit.start < edit.today || edit.oldStart < edit.today) return "עבר שלא שונה נשאר נעול: ההתחלה לא זזה אל העבר או ממנו";
  }
  if (edit.end !== edit.oldEnd && edit.end < edit.today) return "הסיום לא זז אל העבר";
  if (edit.start === edit.oldStart && edit.end === edit.oldEnd) return "לא השתנה דבר";
  return "";
}

/** סיבת דחייה חובה רק כשהסיום עובר את הנדרש, או שההזזה יותר מיום עבודה */
export function planNeedsReason(edit: Pick<PlanEdit, "oldStart" | "oldEnd" | "start" | "end" | "due">, isWorkday: WorkdayFn): boolean {
  if (edit.due && edit.end > edit.due) return true;
  return Math.abs(workdayGap(edit.oldStart, edit.start, isWorkday)) > 1 || Math.abs(workdayGap(edit.oldEnd, edit.end, isWorkday)) > 1;
}

/** מי עוד באותה תחנה מתחיל בתוך הטווח החדש, ולכן עלול להידחף. מידע בלבד: שום פקע לא זזה לבד */
export function pushedBy<T extends { woId: string; planStart: string }>(others: T[], moved: { woId: string; start: string; end: string }): T[] {
  return others.filter((o) => o.woId !== moved.woId && o.planStart >= moved.start && o.planStart <= moved.end);
}
