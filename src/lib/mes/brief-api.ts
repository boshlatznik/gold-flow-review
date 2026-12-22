/**
 * התראות אספקה: אילו פקעות פתוחות עלולות לאחר, וטיוטת הודעה יומית.
 *
 * • openJobs: הפקעות הפתוחות עם כל מה שצריך לחישוב הסיכון (ראו brief.ts → scoreJob).
 * • alertSnapshot / dailyBrief / sendDailyBrief: מסך ההתראות והמייל היומי.
 *
 * לא עושה: לא משנה תאריך אספקה (due-date-api.ts) ולא מחשב את הסיכון עצמו (brief.ts).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { scoreJob, localSummary, type AlertJob, type OpenJob } from "@/lib/mes/brief";
import { writeBrief } from "@/lib/mes/brief-ai";
import { isBusinessDay, isoDate } from "@/lib/mes/rules/business-days";
import { israelYmd } from "@/lib/mes/rules/dates";
import { MesError, settle as settleWith, type Result } from "@/lib/mes/api/core";

export class BriefError extends MesError {}

export const settle = <T>(fn: () => Promise<T>) => settleWith(fn, "לא הצלחתי לטעון את ההתראות");

export async function managerPlant(userId: string) {
  const sql = await getSql();
  const rows = await sql<{ plant_id: string; role: string }>`
    select plant_id, role from members where user_id = ${userId}
  `;
  const row = rows[0];
  if (!row) throw new BriefError("אין מפעל לחשבון");
  if (row.role !== "manager") throw new BriefError("הפעולה שמורה למנהל");
  return row.plant_id;
}

export function iso(value: unknown): string {
  // רכיבים מקומיים, לא toISOString: ב־UTC+3 חצות מקומית היא היום הקודם ב־UTC.
  if (value instanceof Date) return isoDate(value);
  return String(value ?? "").slice(0, 10);
}

/** התאריך של היום במפעל (Asia/Jerusalem), לא לפי UTC של השרת. */
export function plantDay(): string {
  return israelYmd();
}

export async function openJobs(plantId: string): Promise<OpenJob[]> {
  const sql = await getSql();
  const rows = await sql<{
    wo_id: string;
    wo_no: string;
    customer: string;
    description: string;
    due_date: unknown;
    due_waiting: boolean;
    original_due_date: unknown;
    qty: number;
    units_per_hour: number;
    status: string;
    steps_left: number;
    route_steps: number;
    station_id: string | null;
    spec: string;
    per_sheet: number;
    quote_payload: string | null;
    print_ahead: boolean;
  }>`
    select w.id as wo_id, w.wo_no, o.customer, o.description, coalesce(w.due_date, o.due_date) as due_date, o.original_due_date, w.qty, o.units_per_hour, w.status,
           (w.due_date is null and o.due_waiting) as due_waiting,
           o.spec, o.per_sheet,
           (
             select count(*)::int from route_steps s
             where s.work_order_id = w.id and s.status <> 'done'
           ) as steps_left,
           (
             select count(*)::int from route_steps s
             where s.work_order_id = w.id
           ) as route_steps,
           (
             select s.center_id from route_steps s
             where s.work_order_id = w.id and s.status = 'active'
             order by s.seq limit 1
           ) as station_id,
           (select q.payload from quotes q where q.id = o.quote_id) as quote_payload,
           (
             w.status = 'draft'
             or exists (
               select 1 from route_steps s
               where s.work_order_id = w.id and s.center_id = 'print' and s.status <> 'done'
             )
           ) as print_ahead
    from work_orders w
    join orders o on o.id = w.order_id
    where w.plant_id = ${plantId}
      and w.status in ('draft', 'released', 'held')
    order by coalesce(w.due_date, o.due_date), w.wo_no
  `;
  const slips = await slipByOrder(sql, plantId);
  return rows.map((row) => {
    const slip = slips.get(row.wo_id);
    return {
      woId: row.wo_id,
      woNo: row.wo_no,
      customer: row.customer,
      description: row.description,
      dueDate: iso(row.due_date),
      originalDueDate: iso(row.original_due_date) || iso(row.due_date),
      qty: Number(row.qty),
      unitsPerHour: Number(row.units_per_hour) || 0,
      status: row.status,
      stepsLeft: Number(row.steps_left) || 0,
      stationId: row.station_id ?? "",
      routeSteps: Number(row.route_steps) || 0,
      hard: jobIsHard(row.spec, row.quote_payload, Number(row.per_sheet) || 0),
      printAhead: Boolean(row.print_ahead),
      slipDate: slip?.date ?? "",
      slipReason: slip?.reason ?? "",
      dueWaiting: Boolean(row.due_waiting),
    };
  });
}

/** עבודה קשה: הרבה יחידות במבלט, "קשה" במפרט, או קושי/צבעים בהצעת המחיר */
export function jobIsHard(spec: string, payload: string | null, ups: number): boolean {
  if (ups > 3) return true;
  if (spec.includes("קשה")) return true;
  if (!payload) return false;
  try {
    const body = JSON.parse(payload) as { difficulty?: unknown; colors?: unknown; difficulties?: unknown };
    if (body.difficulty === "hard") return true;
    if (typeof body.colors === "number" && body.colors > 4) return true;
    if (body.difficulties && typeof body.difficulties === "object") {
      return Object.values(body.difficulties as Record<string, unknown>).includes("hard");
    }
  } catch {
    return false;
  }
  return false;
}

async function slipByOrder(sql: Awaited<ReturnType<typeof getSql>>, plantId: string) {
  const found = new Map<string, { date: string; reason: string }>();
  try {
    const rows = await sql<{ wo_id: string; to_date: unknown; to_waiting: boolean; reason: string }>`
      select distinct on (work_order_id) work_order_id as wo_id, to_date, to_waiting, reason
      from delivery_slips
      where plant_id = ${plantId}
      order by work_order_id, created_at desc
    `;
    for (const row of rows) found.set(row.wo_id, { date: row.to_waiting ? "" : iso(row.to_date), reason: row.reason });
  } catch {
    return found;
  }
  return found;
}

function ranked(jobs: OpenJob[]): AlertJob[] {
  return jobs
    .map((job) => scoreJob(job, new Date(), isBusinessDay))
    .filter((job): job is AlertJob => Boolean(job))
    .sort((a, b) => a.daysLeft - b.daysLeft || a.woNo.localeCompare(b.woNo));
}

export type AlertSnapshot = { late: number; risk: number; watch: number };

export const alertSnapshot = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<AlertSnapshot>> => {
    return settle(async () => {
      const plantId = await managerPlant(context.userId);
      const jobs = ranked(await openJobs(plantId));
      return {
        late: jobs.filter((job) => job.level === "late").length,
        risk: jobs.filter((job) => job.level === "risk").length,
        watch: jobs.filter((job) => job.level === "watch").length,
      };
    });
  });

export type DailyBrief = {
  summary: string;
  source: "ai" | "rules";
  jobs: AlertJob[];
  openCount: number;
  mailedTo: string;
};

export const dailyBrief = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<DailyBrief>> => {
    return settle(async () => {
      const plantId = await managerPlant(context.userId);
      const opened = await openJobs(plantId);
      const jobs = ranked(opened);
      const sql = await getSql();
      const today = plantDay();
      const sent = await sql<{ mailed_to: string }>`
        select mailed_to from daily_briefs
        where plant_id = ${plantId} and brief_date = ${today} and mailed_to <> ''
        order by created_at desc limit 1
      `;
      return {
        summary: localSummary(jobs, opened.length),
        source: "rules" as const,
        jobs,
        openCount: opened.length,
        mailedTo: sent[0]?.mailed_to ?? "",
      };
    });
  });

/** an outbound call to the mail service stops after this long */
const OUTBOUND_TIMEOUT_MS = 15_000;

async function deliver(to: string[], subject: string, text: string): Promise<string> {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.MAIL_FROM;
  if (!key || !from) throw new BriefError("אין שרת דואר מחובר. הסקירה נשמרת במערכת, ואפשר להעתיק אותה למייל.");
  // 15 s at most (audit 10.12 #20): a mail server that does not answer is an error the manager sees, not a hung screen
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    signal: AbortSignal.timeout(OUTBOUND_TIMEOUT_MS),
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to, subject, text }),
  }).catch(() => null);
  if (!res) throw new BriefError("שרת הדואר לא ענה. נסו שוב בעוד כמה דקות.");
  if (!res.ok) throw new BriefError("שרת הדואר לא קיבל את העדכון");
  return to.join(", ");
}

export const sendDailyBrief = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ to: string }>> => {
    return settle(async () => {
      const plantId = await managerPlant(context.userId);
      const opened = await openJobs(plantId);
      const written = await writeBrief(ranked(opened), opened.length);
      const sql = await getSql();
      const managers = await sql<{ email: string }>`
        select u.email from members m
        join "user" u on u.id = m.user_id
        where m.plant_id = ${plantId} and m.role = 'manager' and u.email <> ''
      `;
      const to = [...new Set(managers.map((row) => row.email.trim()).filter(Boolean))];
      if (!to.length) throw new BriefError("אין כתובת מייל למנהל");
      const lines = written.jobs.map(
        (job) => `${job.level === "late" ? "איחור" : job.level === "risk" ? "סיכון" : "מעקב"} · פקע ${job.woNo} · ${job.customer} · אספקה ${job.dueDate} · ${job.why}`,
      );
      const text = `${written.summary}\n\n${lines.join("\n") || "אין התראות."}`;
      const mailed = await deliver(to, "GOLD FLOW · סקירת אספקות יומית", text);
      await sql`
        insert into daily_briefs (id, plant_id, brief_date, summary, payload, mailed_to)
        values (
          ${crypto.randomUUID()}, ${plantId}, ${plantDay()},
          ${written.summary}, ${JSON.stringify(written.jobs)}, ${mailed}
        )
      `;
      return { to: mailed };
    });
  });
