/**
 * חישוב אם פקע תספיק להגיע לפני תאריך האספקה לפי התחנות שנשארו.
 *
 * לא עושה: לא קורא לבסיס הנתונים (brief-api.ts) ולא משנה תאריך אספקה (due-date-api.ts).
 */
import { centerName } from "@/lib/mes/catalog";
import { israelYmd } from "@/lib/mes/rules/dates";

export type AlertLevel = "late" | "risk" | "watch";

export type AlertJob = {
  woId: string;
  woNo: string;
  customer: string;
  description: string;
  dueDate: string;
  /** התאריך שנקבע בפתיחה (ננעל). שונה מ־dueDate אם התאריך עודכן */
  originalDueDate: string;
  daysLeft: number;
  status: string;
  station: string;
  stepsLeft: number;
  daysNeeded: number;
  workdays: number;
  level: AlertLevel;
  why: string;
  slipDate: string;
  slipReason: string;
};

export type OpenJob = {
  woId: string;
  woNo: string;
  customer: string;
  description: string;
  dueDate: string;
  originalDueDate?: string;
  qty: number;
  unitsPerHour: number;
  status: string;
  stepsLeft: number;
  stationId: string;
  routeSteps: number;
  hard: boolean;
  /** האם עוד נשאר שלב הדפסה במסלול. ברירת מחדל: כן. */
  printAhead?: boolean;
  slipDate: string;
  slipReason: string;
  /** "ממתין ללא תאריך" (orders.due_waiting, בלי תאריך משלה לפקע): אין התראת איחור. ברירת מחדל: לא */
  dueWaiting?: boolean;
};

/** יום עבודה? ברירת מחדל: א׳–ה׳. השרת מעביר גם חגים (business-days.ts). */
export type WorkdayFn = (date: Date) => boolean;

const sunToThu: WorkdayFn = (date) => date.getDay() !== 5 && date.getDay() !== 6;

/** סיבות לשינוי תאריך אספקה (הדיאלוג). "אחר" דורש פירוט. */
export const DUE_REASONS = ["בקשת לקוח", "עיכוב ייצור", "חומר חסר", "תחנה תפוסה", "אחר"] as const;

/** סיבות איחור מפורטות (נתמכות גם הן, מנתונים ישנים). */
export const DELAY_REASONS = [
  "אישור גרפיקה או קבצים מהלקוח",
  "תיקון לוחות או קלישאות",
  "חוסר נייר או קרטון",
  "איחור ספק חומר גלם",
  "המתנה לדיו, פנטון או לכה",
  "תקלת מכונת דפוס",
  "תקלת מבלט או שטנץ",
  "תקלה בהדבקה, חלון או למינציה",
  "תור עמוס בתחנה",
  "פסילה והדפסה חוזרת",
  "שינוי הזמנה על ידי הלקוח",
  "המתנה לאישור דוגמה",
  "חג או חוסר כוח אדם",
  "בקשת הלקוח לדחיית אספקה",
  "אחר",
] as const;

const RANK: Record<AlertLevel, number> = { watch: 1, risk: 2, late: 3 };

export function daysUntil(due: string, today = new Date()): number {
  const end = new Date(`${due.slice(0, 10)}T00:00:00`);
  const start = new Date(today);
  start.setHours(0, 0, 0, 0);
  return Math.round((end.getTime() - start.getTime()) / 86_400_000);
}

function plantToday(now = new Date()): Date {
  return new Date(`${israelYmd(now)}T00:00:00`);
}

/** יש יום שאינו יום עבודה (סוף שבוע או חג) בין היום לבין האספקה, לא כולל את יום האספקה. */
function weekendBetween(from: Date, due: string, isWorkday: WorkdayFn = sunToThu): boolean {
  const cursor = new Date(from);
  cursor.setDate(cursor.getDate() + 1);
  const end = new Date(`${due.slice(0, 10)}T00:00:00`);
  while (cursor < end) {
    if (!isWorkday(cursor)) return true;
    cursor.setDate(cursor.getDate() + 1);
  }
  return false;
}

/** ימי עבודה שנותרו עד האספקה. שישי, שבת וחגים לא נספרים. */
export function workdaysUntil(due: string, today: Date, isWorkday: WorkdayFn = sunToThu): number {
  let count = 0;
  const cursor = new Date(today);
  cursor.setDate(cursor.getDate() + 1);
  const end = new Date(`${due.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(end.getTime())) return 0;
  while (cursor <= end) {
    if (isWorkday(cursor)) count += 1;
    cursor.setDate(cursor.getDate() + 1);
  }
  return count;
}

/** ימי עבודה שנשארו לפקע לפי התחנות שנשארו, הקושי וקצב ההדפסה (ההערכה של מסך ההתראות) */
export function estimateDays(job: OpenJob): number {
  if (job.stationId === "ship") return 0;
  const production = Math.max(0, job.stepsLeft - 1);
  const perStep = job.hard ? 1.5 : 1;
  let days = production * perStep;
  if (job.status === "draft") days += 1;
  // קצב השעה הוא קצב ההדפסה. אם ההדפסה כבר מאחורינו הוא לא אומר כלום על מה שנשאר.
  if (job.printAhead !== false && job.unitsPerHour > 0 && job.qty > 0) {
    days = Math.max(days, job.qty / job.unitsPerHour / 8);
  }
  if (job.stationId !== "ship" && job.stepsLeft > 0) days = Math.max(days, job.hard ? 1.5 : 1);
  return Math.ceil(days);
}

function shipIsSoon(daysLeft: number, weekend: boolean): boolean {
  return daysLeft <= (weekend ? 4 : 3);
}

export function scoreJob(job: OpenJob, now = new Date(), isWorkday: WorkdayFn = sunToThu): AlertJob | null {
  // ממתין ללא תאריך: הלקוח עוד לא נתן תאריך — אין איחור ואין מעקב
  if (job.dueWaiting) return null;
  const today = plantToday(now);
  const daysLeft = daysUntil(job.dueDate, today);
  const stepsLeft = Math.max(0, job.stepsLeft);
  const station = job.stationId ? centerName(job.stationId) : job.status === "draft" ? "עדיין לא שוחררה" : "בלי תחנה פעילה";
  const base = {
    woId: job.woId,
    woNo: job.woNo,
    customer: job.customer,
    description: job.description,
    dueDate: job.dueDate.slice(0, 10),
    originalDueDate: (job.originalDueDate || job.dueDate).slice(0, 10),
    status: job.status,
    station,
    stepsLeft,
    slipDate: job.slipDate,
    slipReason: job.slipReason,
  };
  if (!Number.isFinite(daysLeft)) {
    return { ...base, daysLeft: 0, daysNeeded: 0, workdays: 0, level: "watch", why: "אין תאריך אספקה תקין על ההזמנה" };
  }
  const weekend = weekendBetween(today, job.dueDate, isWorkday);
  const workdays = daysLeft < 0 ? 0 : workdaysUntil(job.dueDate, today, isWorkday);
  const daysNeeded = estimateDays(job);
  const atShip = job.stationId === "ship";
  const many = stepsLeft >= 5 || job.routeSteps >= 6;
  const complex = job.hard && many;
  if (atShip && daysLeft >= 0 && !shipIsSoon(daysLeft, weekend)) return null;
  if (!atShip && daysLeft > 10 && (!complex || daysNeeded + 2 < workdays)) return null;
  if (!atShip && job.status !== "draft" && daysLeft >= 0 && daysLeft <= 10 && daysNeeded + 1 < workdays && daysLeft > 2) return null;

  let level: AlertLevel = "watch";
  let why = "";
  if (daysLeft < 0) {
    level = "late";
    why = atShip
      ? `האספקה עברה לפני ${Math.abs(daysLeft)} ימים, והעבודה ממתינה למשלוח`
      : `תאריך האספקה עבר לפני ${Math.abs(daysLeft)} ימים. הערכה: עוד ${daysNeeded} ימי עבודה`;
  } else if (atShip) {
    level = daysLeft <= 1 ? "risk" : "watch";
    why = `ממתין למשלוח. האספקה בעוד ${daysLeft === 0 ? "היום" : `${daysLeft} ימים`}${weekend ? ", ויש סוף שבוע באמצע" : ""}`;
  } else if (daysNeeded > workdays) {
    level = "risk";
    why = `הערכה: ${daysNeeded} ימי עבודה, ונותרו ${workdays} ימי עבודה עד האספקה`;
  } else if (job.status === "draft") {
    level = "risk";
    why = `עדיין לא שוחררה. הערכה: ${daysNeeded} ימי עבודה, ונותרו ${workdays}`;
  } else {
    why = complex
      ? `עבודה ארוכה וקשה. הערכה: ${daysNeeded} ימי עבודה מול ${workdays} ימי עבודה עד האספקה`
      : `האספקה בעוד ${daysLeft} ימים. הערכה: ${daysNeeded} ימי עבודה, נותרו ${workdays}`;
  }
  return { ...base, daysLeft, daysNeeded, workdays, level, why };
}

export function localSummary(jobs: AlertJob[], openCount: number): string {
  const late = jobs.filter((job) => job.level === "late");
  const risk = jobs.filter((job) => job.level === "risk");
  const watch = jobs.filter((job) => job.level === "watch");
  if (!late.length && !risk.length && !watch.length) {
    return `נסקרו ${openCount} עבודות פתוחות. אין כרגע עבודה שצפויה לאחר את תאריך האספקה.`;
  }
  const parts: string[] = [];
  if (late.length) parts.push(`${late.length} באיחור: ${late.map((job) => job.woNo).join(", ")}`);
  if (risk.length) parts.push(`${risk.length} עלולות לא להספיק: ${risk.map((job) => `${job.woNo} (${job.why})`).join("; ")}`);
  if (watch.length) parts.push(`${watch.length} במעקב כי האספקה קרובה`);
  return `סקירה יומית. ${parts.join(". ")}.`;
}

export function applyAiCalls(jobs: AlertJob[], calls: { woNo: string; level: string; why: string }[]): AlertJob[] {
  return jobs.map((job) => {
    const call = calls.find((row) => row.woNo === job.woNo);
    if (!call) return job;
    const level = call.level === "late" || call.level === "risk" || call.level === "watch" ? call.level : job.level;
    const next = RANK[level] > RANK[job.level] ? level : job.level;
    const why = call.why.trim() || job.why;
    return { ...job, level: next, why };
  });
}
