/**
 * משימות ותזכורות — כללים בלי מסד.
 * • סטטוס: todo / doing / waiting / done. עדיפות: low / normal / high.
 * • אחראי: תפקיד ניהול (owner, sales, print, production, admin), אדמיניסטרציה וייצור יחד, עובדי תחנה ("center:<id>"), או אדם מסוים.
 * • תזכורת: X ימי עבודה לפני היעד; כשהפקע של המשימה נמצאת בתחנה מסוימת; ואחרי היעד — תמיד.
 */
import type { ManagerRole } from "./roles";

export type TaskStatus = "todo" | "doing" | "waiting" | "done";
export type TaskPriority = "low" | "normal" | "high";

export const TASK_STATUS: { id: TaskStatus; label: string }[] = [
  { id: "todo", label: "לביצוע" },
  { id: "doing", label: "בעבודה" },
  { id: "waiting", label: "ממתין" },
  { id: "done", label: "בוצע" },
];
export const TASK_PRIORITY: { id: TaskPriority; label: string }[] = [
  { id: "high", label: "גבוהה" },
  { id: "normal", label: "רגילה" },
  { id: "low", label: "נמוכה" },
];
export const isTaskStatus = (v: unknown): v is TaskStatus => v === "todo" || v === "doing" || v === "waiting" || v === "done";
export const isTaskPriority = (v: unknown): v is TaskPriority => v === "low" || v === "normal" || v === "high";
export const statusLabel = (s: string) => TASK_STATUS.find((x) => x.id === s)?.label ?? s;
export const priorityLabel = (p: string) => TASK_PRIORITY.find((x) => x.id === p)?.label ?? p;

export const ROLE_NAMES: Record<ManagerRole, string> = { owner: "בעלים", sales: "מכירות", print: "הדפסה", production: "ייצור", admin: "אדמיניסטרציה", prepress: "קדם דפוס" };
const MANAGER_ROLES = Object.keys(ROLE_NAMES) as ManagerRole[];

/** משימה אחת לשני התפקידים (בעלים 3.11.2026, בקשות חומר מהתחנות): שניהם רואים אותה כשלהם, ומי שסוגר סוגר לכולם */
export const ADMIN_PRODUCTION = "admin_production";
export const ADMIN_PRODUCTION_LABEL = "אדמיניסטרציה וייצור";
/** משימה אחת למנהל הדפוס ולמנהל הייצור (PURCHASING-V2, CTO 1.12: "להזמין חומר לפקע"): שניהם רואים אותה כשלהם, ומי שסוגר סוגר לכולם */
export const PRINT_PRODUCTION = "print_production";
export const PRINT_PRODUCTION_LABEL = "דפוס וייצור";

/** "center:die" → "die"; תפקיד ניהול → "" */
export const assigneeCenter = (role: string) => (role.startsWith("center:") ? role.slice(7) : "");
export const isAssignee = (role: string) => MANAGER_ROLES.includes(role as ManagerRole) || role === ADMIN_PRODUCTION || role === PRINT_PRODUCTION || /^center:[a-z0-9_-]{1,40}$/.test(role);

/** תווית לאחראי: "ייצור", "עובדי שטאנץ" */
export function assigneeLabel(role: string, centerName: (id: string) => string): string {
  if (!role) return "";
  const center = assigneeCenter(role);
  if (center) return `עובדי ${centerName(center)}`;
  if (role === ADMIN_PRODUCTION) return ADMIN_PRODUCTION_LABEL;
  if (role === PRINT_PRODUCTION) return PRINT_PRODUCTION_LABEL;
  return ROLE_NAMES[role as ManagerRole] ?? role;
}

/** כותרת ממשימה של כלל: {wo} {customer} {station} */
export function ruleTitle(template: string, v: { wo: string; customer: string; station: string }): string {
  return template.replaceAll("{wo}", v.wo).replaceAll("{customer}", v.customer).replaceAll("{station}", v.station).trim().slice(0, 200);
}

type WorkdayFn = (d: Date) => boolean;
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
/** n ימי עבודה מ־from (0 = from, ואם הוא לא יום עבודה — יום העבודה הבא) */
export function addWorkdays(from: string, n: number, isWorkday: WorkdayFn): string {
  const d = new Date(`${from}T12:00:00`);
  while (!isWorkday(d)) d.setDate(d.getDate() + 1);
  let left = Math.max(0, n);
  while (left > 0) {
    d.setDate(d.getDate() + 1);
    if (isWorkday(d)) left -= 1;
  }
  return ymd(d);
}
/** n ימי עבודה לפני to */
export function workdaysBefore(to: string, n: number, isWorkday: WorkdayFn): string {
  const d = new Date(`${to}T12:00:00`);
  let left = Math.max(0, n);
  while (left > 0) {
    d.setDate(d.getDate() - 1);
    if (isWorkday(d)) left -= 1;
  }
  return ymd(d);
}

export type ReminderRule = { remindDaysBefore: number | null; onEnterStation: string };
/**
 * האם להזכיר עכשיו: משימה פתוחה שעבר היעד שלה; או שהגיע "X ימי עבודה לפני"; או שהפקע שלה נמצאת עכשיו בתחנה שנבחרה.
 * why — מה להציג.
 */
export function reminderDue(
  task: { status: string; dueDate: string; woCenter: string },
  reminder: ReminderRule | null,
  today: string,
  isWorkday: WorkdayFn,
): { due: boolean; why: string } {
  if (task.status === "done") return { due: false, why: "" };
  if (task.dueDate && task.dueDate < today) return { due: true, why: "עבר היעד" };
  if (reminder?.onEnterStation && task.woCenter === reminder.onEnterStation) return { due: true, why: "הפקע בתחנה" };
  if (task.dueDate && reminder && reminder.remindDaysBefore !== null && workdaysBefore(task.dueDate, reminder.remindDaysBefore, isWorkday) <= today) {
    return { due: true, why: task.dueDate === today ? "היעד היום" : "היעד מתקרב" };
  }
  return { due: false, why: "" };
}
