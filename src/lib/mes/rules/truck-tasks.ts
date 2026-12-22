/**
 * DISPATCH-V2 — משימות לנהג (the owner 1.12, דרך ה־CTO): תחנה שאינה משלוח ("לאסוף X מ־Y", "להחזיר צ׳ק"), עם הוראות, כתובת ואיש קשר לבחירה,
 * ותוצאה (בוצע / לא בוצע, הערה ותמונה). נגררת כמו כל תחנה; בסידור היא "task:<id>".
 * משימה עתידית: ליום מסוים, או "בפעם הבאה שאנחנו אצל הלקוח Z" / "באזור A" — נכנסת למאגר של אותו יום לבד, עם תג שאומר למה.
 * טהור: לשרת, למסך ולבדיקות.
 */

export const TASK_PREFIX = "task:";

export type TaskStatus = "open" | "done" | "failed" | "cancelled";
export type TaskInput = {
  title: string;
  instructions: string;
  customer: string;
  address: string;
  contact: string;
  phone: string;
  minutes: number;
  day: string | null;
  whenCustomer: string;
  whenArea: string;
};

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.trim().slice(0, max) : "");

/** קלט של משימה: כותרת חובה; לכל היותר אחד מ"מתי" (יום / אצל לקוח / באזור) */
export function readTaskInput(raw: unknown): TaskInput | { error: string } {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const title = clean(o.title, 200);
  if (!title) return { error: "חסרה כותרת למשימה" };
  const day = typeof o.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(o.day) ? o.day : null;
  const whenCustomer = clean(o.whenCustomer, 200);
  const whenArea = clean(o.whenArea, 120);
  if ([day, whenCustomer, whenArea].filter(Boolean).length > 1) return { error: "בוחרים מתי: יום, או בפעם הבאה אצל לקוח, או באזור" };
  const minutes = Number(o.minutes ?? 10);
  return {
    title,
    instructions: clean(o.instructions, 2000),
    customer: clean(o.customer, 200) || whenCustomer,
    address: clean(o.address, 300),
    contact: clean(o.contact, 120),
    phone: clean(o.phone, 40),
    minutes: Number.isInteger(minutes) && minutes >= 1 && minutes <= 600 ? minutes : 10,
    day,
    whenCustomer,
    whenArea,
  };
}

export type PoolTask = {
  id: string;
  title: string;
  customer: string;
  address: string;
  day: string | null;
  whenCustomer: string;
  whenArea: string;
  assignedDay: string | null;
  deviceId: string | null;
  status: TaskStatus;
};
/** למה המשימה במאגר של היום: day = ליום הזה; customer = הלקוח בסידור היום; area = האזור בסידור היום; any = בלי מועד; late = יום שעבר */
export type TaskReason = "day" | "late" | "customer" | "area" | "any";

const norm = (s: string) => s.trim().replace(/\s+/g, " ").toLowerCase();
/** העיר של כתובת: אחרי הפסיק האחרון */
const cityOf = (address: string) => {
  const parts = address.split(",").map((p) => p.trim()).filter(Boolean);
  return parts.length > 1 ? parts.at(-1)! : "";
};

/**
 * המשימות שבמאגר של יום: פתוחות, לא משובצות (או שובצו ליום אחר שעבר ולא בוצעו), ושהגיע זמנן —
 * יום שהגיע (או עבר), לקוח שיש לו תחנה ביום, אזור שיש בו תחנה ביום, או בלי מועד בכלל.
 */
export function tasksForDay(tasks: PoolTask[], day: string, ctx: { customers: string[]; addresses: string[] }): { task: PoolTask; reason: TaskReason }[] {
  const customers = new Set(ctx.customers.map(norm));
  const areas = new Set(ctx.addresses.flatMap((a) => [norm(cityOf(a)), norm(a)]).filter(Boolean));
  const out: { task: PoolTask; reason: TaskReason }[] = [];
  for (const t of tasks) {
    if (t.status !== "open") continue;
    if (t.deviceId && t.assignedDay && t.assignedDay >= day) continue;
    let reason: TaskReason | null = null;
    if (t.day) reason = t.day === day ? "day" : t.day < day ? "late" : null;
    else if (t.whenCustomer) reason = customers.has(norm(t.whenCustomer)) ? "customer" : null;
    else if (t.whenArea) reason = [...areas].some((a) => a.includes(norm(t.whenArea))) ? "area" : null;
    else reason = "any";
    if (reason) out.push({ task: t, reason });
  }
  const rank: Record<TaskReason, number> = { late: 0, day: 1, customer: 2, area: 3, any: 4 };
  return out.sort((a, b) => rank[a.reason] - rank[b.reason] || a.task.title.localeCompare(b.task.title, "he"));
}

/** תוצאה מהנהג: בוצע / לא בוצע, עם הערה (חובה כשלא בוצע) */
export function readTaskResult(raw: unknown): { status: "done" | "failed"; note: string } | { error: string } {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const status = o.result === "done" ? "done" : o.result === "failed" ? "failed" : null;
  if (!status) return { error: "בוחרים: בוצע או לא בוצע" };
  const note = clean(o.note, 1000);
  if (status === "failed" && !note) return { error: "כותבים למה לא בוצע" };
  return { status, note };
}
