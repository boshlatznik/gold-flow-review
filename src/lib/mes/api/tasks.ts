/**
 * משימות ותזכורות לפי תפקיד (בסגנון monday): לוח, רשימה, ציר זמן ו"המשימות שלי".
 *
 * • מי רואה: מנהל — הכל (בלשונית "שלי" — מה שמשויך אליו או לתפקידים שלו). עובד — משימות לתחנות שלו או אליו.
 * • מי יוצר: מנהל. סטטוס משנים — מנהל, או מי שהמשימה שלו.
 * • כללי מערכת (task_rules): כשפקע נכנסת לתחנה — משימה לתפקיד, עם יעד בימי עבודה ותזכורת. נוצרת פעם אחת לכל (כלל, פקע),
 *   בבדיקה שרצה כשנפתחים מסכי המשימות (ולכל היותר פעם בחצי דקה למפעל).
 * • תזכורות in-app: עבר היעד / X ימי עבודה לפני / הפקע בתחנה שנבחרה — בפעמון ובלשונית "שלי".
 *   שינוי סטטוס על ידי אחר — הודעה למי שיצר (טבלת התזכורות הקיימת, מופיעה במסך הבית).
 */
import { createServerFn } from "@tanstack/react-start";
import { remindSupplierNotes } from "./supplier-notes";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { centerName } from "@/lib/mes/catalog";
import { isBusinessDay } from "@/lib/mes/rules/business-days";
import { israelYmd } from "@/lib/mes/rules/dates";
import { hasRole, type ManagerRole } from "@/lib/mes/rules/roles";
import {
  ADMIN_PRODUCTION,
  PRINT_PRODUCTION,
  addWorkdays,
  assigneeLabel,
  isAssignee,
  isTaskPriority,
  isTaskStatus,
  reminderDue,
  ruleTitle,
  statusLabel,
  type TaskPriority,
  type TaskStatus,
} from "@/lib/mes/rules/tasks";
import { MesError, obj, requireManager, requireMember, settle, str, type Member } from "./core";
import type { Result } from "./core";
// .server modules load inside the handlers, never at the top (TanStack Start import protection, CTO review on #84)
const truckAlertsServer = () => import("@/lib/mes/truck-alerts.server");
const pairAlertsServer = () => import("@/lib/mes/pair-alerts.server");
const staleAlertServer = () => import("@/lib/mes/mail/stale-alert.server");
const dispatchServer = () => import("@/lib/mes/dispatch.server");
const priceAlertServer = () => import("@/lib/mes/order-price-alert.server");

export type TaskCard = {
  id: string;
  title: string;
  description: string;
  /** רק לאדמיניסטרציה ולבעלים: מחיר רכש. לכל השאר ריק */
  adminNote: string;
  status: TaskStatus;
  priority: TaskPriority;
  assigneeRole: string;
  assigneeUserId: string;
  assigneeLabel: string;
  startDate: string;
  dueDate: string;
  woId: string;
  woNo: string;
  customer: string;
  /** התחנה שהמשימה עליה */
  centerId: string;
  /** איפה הפקע עכשיו (התחנה הפעילה) */
  woCenter: string;
  dependsOn: string;
  dependsTitle: string;
  fromRule: boolean;
  createdByName: string;
  createdAt: string;
  doneAt: string;
  reminder: { daysBefore: number | null; onEnterStation: string; onStatusChange: boolean } | null;
  remind: { due: boolean; why: string };
};

export type TaskRule = { id: string; centerId: string; title: string; assigneeRole: string; dueWorkdays: number; remindDaysBefore: number; priority: TaskPriority; active: boolean };

type Row = {
  id: string;
  title: string;
  description: string;
  admin_note: string;
  status: string;
  priority: string;
  assignee_role: string;
  assignee_user_id: string | null;
  assignee_name: string | null;
  start_date: string | null;
  due_date: string | null;
  work_order_id: string | null;
  wo_no: string | null;
  customer: string | null;
  center_id: string | null;
  wo_center: string | null;
  depends_on: string | null;
  depends_title: string | null;
  rule_id: string | null;
  created_by_name: string;
  created_at: string;
  done_at: string | null;
  r_days: number | null;
  r_station: string | null;
  r_status: boolean | null;
};

const SELECT = `
  select t.id, t.title, t.description, t.admin_note, t.status, t.priority, t.assignee_role, t.assignee_user_id,
         (select m.display_name from members m where m.user_id = t.assignee_user_id and m.plant_id = t.plant_id) as assignee_name,
         t.start_date::text as start_date, t.due_date::text as due_date, t.work_order_id, w.wo_no, o.customer, t.center_id,
         (select s.center_id from route_steps s where s.work_order_id = t.work_order_id and s.status = 'active' order by s.seq limit 1) as wo_center,
         t.depends_on, (select d.title from tasks d where d.id = t.depends_on) as depends_title, t.rule_id,
         t.created_by_name, t.created_at::text as created_at, t.done_at::text as done_at,
         r.remind_days_before as r_days, r.on_enter_station as r_station, r.on_status_change as r_status
  from tasks t
  left join work_orders w on w.id = t.work_order_id
  left join orders o on o.id = w.order_id
  left join lateral (select * from task_reminders x where x.task_id = t.id order by x.created_at limit 1) r on true
`;

function toCard(r: Row, today: string, seesPrice = false): TaskCard {
  const reminder = r.r_days !== null || r.r_station || r.r_status ? { daysBefore: r.r_days, onEnterStation: r.r_station ?? "", onStatusChange: Boolean(r.r_status) } : null;
  const card: TaskCard = {
    id: r.id,
    title: r.title,
    description: r.description,
    adminNote: seesPrice ? r.admin_note : "",
    status: (isTaskStatus(r.status) ? r.status : "todo") as TaskStatus,
    priority: (isTaskPriority(r.priority) ? r.priority : "normal") as TaskPriority,
    assigneeRole: r.assignee_role,
    assigneeUserId: r.assignee_user_id ?? "",
    assigneeLabel: r.assignee_name || assigneeLabel(r.assignee_role, centerName),
    startDate: r.start_date ?? "",
    dueDate: r.due_date ?? "",
    woId: r.work_order_id ?? "",
    woNo: r.wo_no ?? "",
    customer: r.customer ?? "",
    centerId: r.center_id ?? "",
    woCenter: r.wo_center ?? "",
    dependsOn: r.depends_on ?? "",
    dependsTitle: r.depends_title ?? "",
    fromRule: Boolean(r.rule_id),
    createdByName: r.created_by_name,
    createdAt: r.created_at,
    doneAt: r.done_at ?? "",
    reminder,
    remind: { due: false, why: "" },
  };
  card.remind = reminderDue(card, reminder ? { remindDaysBefore: reminder.daysBefore, onEnterStation: reminder.onEnterStation } : null, today, isBusinessDay);
  return card;
}

/** תנאי "שלי": אליו אישית, לתפקידים שלו, או לתחנות שלו (עובד) */
function mineWhere(member: Member, params: unknown[]): string {
  // בעלים — כמו בכל המערכת, כל התפקידים: הכל שלו
  if (member.role === "manager" && member.roles.includes("owner")) return "true";
  // מנהל — התפקידים שלו (למנהל יש גישה לכל המכונות, אז לא לפי מכונות); עובד — התחנות של המכונות שלו
  const keys: string[] = member.role === "manager" ? [...member.roles] : member.machines.map((m) => `center:${m.centerId}`);
  // משימות קדם דפוס (מבלט חדש ממייל): גם מנהל הייצור ועובדי תחנת קדם הדפוס רואים אותן
  if (keys.includes("production") || keys.includes("center:prepress")) keys.push("prepress");
  // בקשות חומר מהתחנות: אותה משימה לאדמיניסטרציה ולמנהל הייצור
  if (keys.includes("admin") || keys.includes("production")) keys.push(ADMIN_PRODUCTION);
  // להזמין חומר לפקע (PURCHASING-V2): אותה משימה למנהל הדפוס ולמנהל הייצור
  if (keys.includes("print") || keys.includes("production")) keys.push(PRINT_PRODUCTION);
  params.push(member.userId);
  const me = `$${params.length}`;
  params.push([...new Set(keys)]);
  return `(t.assignee_user_id = ${me} or (t.assignee_user_id is null and t.assignee_role = any($${params.length})))`;
}

// ───────────────────────── כללי מערכת: פקע נכנסה לתחנה → משימה

const lastSync = new Map<string, number>();
export async function syncTaskRules(sql: Sql, plantId: string, force = false): Promise<number> {
  const now = Date.now();
  if (!force && now - (lastSync.get(plantId) ?? 0) < 30_000) return 0;
  lastSync.set(plantId, now);
  const due = await sql<{ rule_id: string; title: string; assignee_role: string; due_workdays: number; remind_days_before: number; priority: string; center_id: string; wo_id: string; wo_no: string; customer: string }>`
    select r.id as rule_id, r.title, r.assignee_role, r.due_workdays, r.remind_days_before, r.priority, r.center_id,
           w.id as wo_id, w.wo_no, o.customer
    from task_rules r
    join route_steps s on s.center_id = r.center_id and s.status = 'active'
    join work_orders w on w.id = s.work_order_id and w.plant_id = r.plant_id and w.status = 'released'
    join orders o on o.id = w.order_id
    where r.plant_id = ${plantId} and r.active and r.kind = 'enter_station'
      and not exists (select 1 from tasks t where t.plant_id = r.plant_id and t.rule_id = r.id and t.work_order_id = w.id)
    limit 500
  `;
  const today = israelYmd();
  let made = 0;
  for (const d of due) {
    const id = crypto.randomUUID();
    const added = await sql<{ id: string }>`
      insert into tasks (id, plant_id, title, status, priority, assignee_role, start_date, due_date, work_order_id, center_id, rule_id, created_by_name)
      values (${id}, ${plantId}, ${ruleTitle(d.title, { wo: d.wo_no, customer: d.customer, station: centerName(d.center_id) })}, 'todo', ${d.priority},
              ${d.assignee_role}, ${today}::date, ${addWorkdays(today, Number(d.due_workdays), isBusinessDay)}::date, ${d.wo_id}, ${d.center_id}, ${d.rule_id}, 'כלל מערכת')
      on conflict do nothing returning id
    `;
    if (!added[0]) continue;
    await sql`insert into task_reminders (id, plant_id, task_id, remind_days_before) values (${crypto.randomUUID()}, ${plantId}, ${id}, ${Number(d.remind_days_before)})`;
    made += 1;
  }
  return made;
}

// ───────────────────────── קריאה

export const listTasks = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      scope: o.scope === "mine" ? ("mine" as const) : ("all" as const),
      status: isTaskStatus(o.status) ? o.status : "",
      open: o.open === true,
      woId: str(o.woId, 80),
      centerId: str(o.centerId, 40),
      q: str(o.q, 80),
      from: /^\d{4}-\d{2}-\d{2}$/.test(String(o.from ?? "")) ? String(o.from) : "",
      to: /^\d{4}-\d{2}-\d{2}$/.test(String(o.to ?? "")) ? String(o.to) : "",
      limit: Math.min(500, Math.max(1, Number(o.limit) || 200)),
      offset: Math.max(0, Number(o.offset) || 0),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ rows: TaskCard[]; total: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const sql = await getSql();
      await syncTaskRules(sql, member.plantId);
      const params: unknown[] = [member.plantId];
      const where = ["t.plant_id = $1"];
      // עובד — רק שלו (התחנות שלו / אליו); מנהל — הכל, או "שלי"
      if (data.scope === "mine" || member.role !== "manager") where.push(mineWhere(member, params));
      if (data.status) {
        params.push(data.status);
        where.push(`t.status = $${params.length}`);
      }
      if (data.open) where.push(`t.status <> 'done'`);
      if (data.woId) {
        params.push(data.woId);
        where.push(`t.work_order_id = $${params.length}`);
      }
      if (data.centerId) {
        params.push(data.centerId);
        where.push(`(t.center_id = $${params.length} or t.assignee_role = 'center:' || $${params.length})`);
      }
      if (data.q) {
        params.push(`%${data.q}%`);
        where.push(`(t.title ilike $${params.length} or w.wo_no ilike $${params.length} or o.customer ilike $${params.length})`);
      }
      // ציר זמן: משימות שחופפות לחלון (או בלי תאריכים — לא בציר)
      if (data.from && data.to) {
        params.push(data.from, data.to);
        where.push(`coalesce(t.due_date, t.start_date) is not null and coalesce(t.start_date, t.due_date) <= $${params.length}::date and coalesce(t.due_date, t.start_date) >= $${params.length - 1}::date`);
      }
      const whereSql = where.join(" and ");
      const total = Number((await sql.query<{ n: number }>(`select count(*)::int as n from tasks t left join work_orders w on w.id = t.work_order_id left join orders o on o.id = w.order_id where ${whereSql}`, params))[0]?.n ?? 0);
      params.push(data.limit, data.offset);
      const rows = await sql.query<Row>(
        `${SELECT} where ${whereSql}
         order by (t.status = 'done'), t.due_date nulls last, case t.priority when 'high' then 0 when 'normal' then 1 else 2 end, t.created_at desc
         limit $${params.length - 1} offset $${params.length}`,
        params,
      );
      const today = israelYmd();
      return { rows: rows.map((r) => toCard(r, today, hasRole(member, "admin"))), total };
    });
  });

/** the bell's maintenance sweeps, per plant: at most once in BELL_SWEEP_MS (in memory, like syncTaskRules) */
export const BELL_SWEEP_MS = 60_000;
const lastSweep = new Map<string, number>();
function sweepDue(plantId: string, now = Date.now()): boolean {
  if (now - (lastSweep.get(plantId) ?? 0) < BELL_SWEEP_MS) return false;
  lastSweep.set(plantId, now);
  return true;
}
/** tests: the next bell sweeps again */
export const resetBellSweep = () => lastSweep.clear();

/** הפעמון בהדר: כמה תזכורות פתוחות למשתמש (שלו / לתפקידים / לתחנות שלו) */
export const taskBadge = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<number>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const sql = await getSql();
      await syncTaskRules(sql, member.plantId);
      await (await truckAlertsServer()).checkSilentTrucks(sql, member.plantId);
      // the sweeps below run at most once a minute per plant (code review 13.12): the bell is on every screen, and every navigation ran them
      if (sweepDue(member.plantId)) {
        await (await pairAlertsServer()).raisePairRequests(sql, member.plantId);
        // תיבת ההזמנות לא נמשכה 3 שעות בשעות העבודה: משימה לבעלים, נסגרת כשהמשיכה חוזרת (18.11)
        await (await staleAlertServer()).checkStaleMailboxes(sql, member.plantId).catch(() => 0);
        await (await dispatchServer()).raiseJobReminders(sql, member.plantId);
        // תעודה של ספק שמחכה לאישור יותר מ־30 דקות: תזכורת למשרד (בעלים 10.11)
        await remindSupplierNotes(sql, member.plantId);
        // משימות "חסר מחיר בהזמנה": מחיר שהגיע בדרך אחרת (העתקה מהצעה) סוגר אותן (CTO 24.11)
        await (await priceAlertServer()).sweepPriceTasks(sql, member.plantId).catch(() => 0);
      }
      const params: unknown[] = [member.plantId];
      const mine = mineWhere(member, params);
      const rows = await sql.query<Row>(`${SELECT} where t.plant_id = $1 and t.status <> 'done' and ${mine} limit 500`, params);
      const today = israelYmd();
      return rows.map((r) => toCard(r, today)).filter((c) => c.remind.due).length;
    });
  });

/** משימות פתוחות שעבר תאריך היעד שלהן — של המשתמש (שלו / לתפקידים / לתחנות שלו). לנקודה על «היום» (api/home todayDot) */
export async function overdueTaskCount(member: Member): Promise<number> {
  const sql = await getSql();
  const params: unknown[] = [member.plantId];
  const mine = mineWhere(member, params);
  const today = israelYmd();
  params.push(today);
  const rows = await sql.query<{ n: number }>(
    `select count(*)::int as n from (${SELECT} where t.plant_id = $1 and t.status <> 'done' and ${mine} and t.due_date is not null and t.due_date::text < $${params.length} limit 500) x`,
    params,
  );
  return Number(rows[0]?.n ?? 0);
}

// ───────────────────────── כתיבה

function canWrite(member: Member) {
  requireManager(member);
}

export const saveTask = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const date = (v: unknown) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v ?? "")) ? String(v) : "");
    const days = o.remindDaysBefore === null || o.remindDaysBefore === "" || o.remindDaysBefore === undefined ? null : Math.max(0, Math.min(60, Math.round(Number(o.remindDaysBefore))));
    return {
      id: str(o.id, 80),
      title: str(o.title, 200),
      description: str(o.description, 2000),
      status: isTaskStatus(o.status) ? o.status : ("todo" as TaskStatus),
      priority: isTaskPriority(o.priority) ? o.priority : ("normal" as TaskPriority),
      assigneeRole: str(o.assigneeRole, 60),
      assigneeUserId: str(o.assigneeUserId, 80),
      startDate: date(o.startDate),
      dueDate: date(o.dueDate),
      woNo: str(o.woNo, 40),
      centerId: str(o.centerId, 40),
      dependsOn: str(o.dependsOn, 80),
      remindDaysBefore: Number.isFinite(days) ? days : null,
      onEnterStation: str(o.onEnterStation, 40),
      onStatusChange: o.onStatusChange === true,
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<TaskCard>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      canWrite(member);
      if (!data.title) throw new MesError("כותרת למשימה");
      if (!data.assigneeUserId && !isAssignee(data.assigneeRole)) throw new MesError("בחרו אחראי: תפקיד, עובדי תחנה או אדם");
      if (data.startDate && data.dueDate && data.startDate > data.dueDate) throw new MesError("ההתחלה אחרי היעד");
      return withTransaction(async (sql) => {
        let woId: string | null = null;
        if (data.woNo) {
          woId = (await sql<{ id: string }>`select id from work_orders where plant_id = ${member.plantId} and wo_no = ${data.woNo} order by created_at desc limit 1`)[0]?.id ?? null;
          if (!woId) throw new MesError(`פקע ${data.woNo} לא נמצאה`);
        }
        if (data.assigneeUserId) {
          const ok = (await sql`select 1 from members where plant_id = ${member.plantId} and user_id = ${data.assigneeUserId}`).length;
          if (!ok) throw new MesError("האחראי לא נמצא במפעל");
        }
        if (data.dependsOn && data.dependsOn === data.id) throw new MesError("משימה לא תלויה בעצמה");
        const dependsOn = data.dependsOn ? ((await sql<{ id: string }>`select id from tasks where id = ${data.dependsOn} and plant_id = ${member.plantId}`)[0]?.id ?? null) : null;
        const id = data.id || crypto.randomUUID();
        const fields = {
          title: data.title,
          description: data.description,
          status: data.status,
          priority: data.priority,
          role: data.assigneeUserId ? "" : data.assigneeRole,
          user: data.assigneeUserId || null,
          start: data.startDate || null,
          due: data.dueDate || null,
          center: data.centerId || null,
        };
        if (data.id) {
          const cur = (await sql<{ id: string }>`select id from tasks where id = ${data.id} and plant_id = ${member.plantId}`)[0];
          if (!cur) throw new MesError("המשימה לא נמצאה");
          await sql`
            update tasks set title = ${fields.title}, description = ${fields.description}, status = ${fields.status}, priority = ${fields.priority},
                   assignee_role = ${fields.role}, assignee_user_id = ${fields.user}, start_date = ${fields.start}::date, due_date = ${fields.due}::date,
                   work_order_id = ${woId}, center_id = ${fields.center}, depends_on = ${dependsOn}, updated_at = now(),
                   done_at = case when ${fields.status} = 'done' then coalesce(done_at, now()) else null end
            where id = ${data.id}
          `;
          await sql`delete from task_reminders where task_id = ${data.id}`;
        } else {
          await sql`
            insert into tasks (id, plant_id, title, description, status, priority, assignee_role, assignee_user_id, start_date, due_date, work_order_id, center_id, depends_on, created_by, created_by_name, done_at)
            values (${id}, ${member.plantId}, ${fields.title}, ${fields.description}, ${fields.status}, ${fields.priority}, ${fields.role}, ${fields.user},
                    ${fields.start}::date, ${fields.due}::date, ${woId}, ${fields.center}, ${dependsOn}, ${member.userId}, ${member.displayName},
                    ${fields.status === "done" ? new Date().toISOString() : null})
          `;
        }
        if (data.remindDaysBefore !== null || data.onEnterStation || data.onStatusChange) {
          await sql`
            insert into task_reminders (id, plant_id, task_id, remind_days_before, on_enter_station, on_status_change)
            values (${crypto.randomUUID()}, ${member.plantId}, ${id}, ${data.remindDaysBefore}, ${data.onEnterStation || null}, ${data.onStatusChange})
          `;
        }
        const row = (await sql.query<Row>(`${SELECT} where t.id = $1`, [id]))[0]!;
        return toCard(row, israelYmd(), hasRole(member, "admin"));
      });
    });
  });

/** שינוי סטטוס (גם גרירה בלוח): מנהל, או מי שהמשימה שלו. אחר שמשנה — הודעה למי שיצר, אם ביקש */
export const setTaskStatus = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), status: isTaskStatus(o.status) ? o.status : ("" as const) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<TaskCard>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      if (!data.status) throw new MesError("סטטוס לא מוכר");
      return withTransaction(async (sql) => {
        const params: unknown[] = [member.plantId, data.id];
        const mine = mineWhere(member, params);
        const row = (await sql.query<{ id: string; title: string; status: string; created_by: string; mine: boolean; notify: boolean | null }>(
          `select t.id, t.title, t.status, t.created_by, ${mine} as mine,
                  (select bool_or(x.on_status_change) from task_reminders x where x.task_id = t.id) as notify
           from tasks t where t.plant_id = $1 and t.id = $2`,
          params,
        ))[0];
        if (!row) throw new MesError("המשימה לא נמצאה");
        if (member.role !== "manager" && !row.mine) throw new MesError("המשימה לא שלך");
        if (row.status !== data.status) {
          await sql`update tasks set status = ${data.status}, updated_at = now(), done_at = case when ${data.status} = 'done' then now() else null end where id = ${data.id} and plant_id = ${member.plantId}`;
          if (row.notify && row.created_by && row.created_by !== member.userId) {
            await sql`
              insert into reminders (id, plant_id, user_id, text, source, created_by_name)
              values (${crypto.randomUUID()}, ${member.plantId}, ${row.created_by}, ${`המשימה "${row.title}" עברה ל"${statusLabel(data.status)}"`}, 'משימות', ${member.displayName})
            `;
          }
        }
        return toCard((await sql.query<Row>(`${SELECT} where t.id = $1`, [data.id]))[0]!, israelYmd(), hasRole(member, "admin"));
      });
    });
  });

export const deleteTask = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      canWrite(member);
      const sql = await getSql();
      await sql`update tasks set depends_on = null where depends_on = ${id} and plant_id = ${member.plantId}`;
      const gone = await sql`delete from tasks where id = ${id} and plant_id = ${member.plantId} returning id`;
      return gone.length > 0;
    });
  });

// ───────────────────────── כללים

function ruleAdmin(member: Member) {
  requireManager(member);
  if (!hasRole(member, "production", "admin")) throw new MesError("כללי משימות — לייצור או לאדמיניסטרציה");
}

export const listTaskRules = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<TaskRule[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const rows = await sql<{ id: string; center_id: string; title: string; assignee_role: string; due_workdays: number; remind_days_before: number; priority: string; active: boolean }>`
        select id, center_id, title, assignee_role, due_workdays, remind_days_before, priority, active from task_rules where plant_id = ${member.plantId} order by created_at
      `;
      return rows.map((r) => ({
        id: r.id,
        centerId: r.center_id,
        title: r.title,
        assigneeRole: r.assignee_role,
        dueWorkdays: Number(r.due_workdays),
        remindDaysBefore: Number(r.remind_days_before),
        priority: (isTaskPriority(r.priority) ? r.priority : "normal") as TaskPriority,
        active: r.active,
      }));
    });
  });

export const saveTaskRule = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      id: str(o.id, 80),
      centerId: str(o.centerId, 40),
      title: str(o.title, 200),
      assigneeRole: str(o.assigneeRole, 60),
      dueWorkdays: Math.max(0, Math.min(60, Math.round(Number(o.dueWorkdays) || 0))),
      remindDaysBefore: Math.max(0, Math.min(60, Math.round(Number(o.remindDaysBefore) || 0))),
      priority: isTaskPriority(o.priority) ? o.priority : ("normal" as TaskPriority),
      active: o.active !== false,
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<TaskRule>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      ruleAdmin(member);
      if (!data.centerId || !member.stages.some((s) => s.id === data.centerId)) throw new MesError("בחרו תחנה");
      if (!data.title) throw new MesError("כותרת למשימה שתיווצר");
      if (!isAssignee(data.assigneeRole)) throw new MesError("בחרו תפקיד או עובדי תחנה");
      const sql = await getSql();
      const id = data.id || crypto.randomUUID();
      if (data.id) {
        const done = await sql`
          update task_rules set center_id = ${data.centerId}, title = ${data.title}, assignee_role = ${data.assigneeRole}, due_workdays = ${data.dueWorkdays},
                 remind_days_before = ${data.remindDaysBefore}, priority = ${data.priority}, active = ${data.active}
          where id = ${data.id} and plant_id = ${member.plantId} returning id
        `;
        if (!done.length) throw new MesError("הכלל לא נמצא");
      } else {
        await sql`
          insert into task_rules (id, plant_id, center_id, title, assignee_role, due_workdays, remind_days_before, priority, active, created_by_name)
          values (${id}, ${member.plantId}, ${data.centerId}, ${data.title}, ${data.assigneeRole}, ${data.dueWorkdays}, ${data.remindDaysBefore}, ${data.priority}, ${data.active}, ${member.displayName})
        `;
      }
      lastSync.delete(member.plantId);
      return { ...data, id };
    });
  });

/** לגאנט: כמה משימות פתוחות לכל פקע, ולאילו אחראים */
export async function taskBadges(sql: Sql, plantId: string, woIds: string[]): Promise<Map<string, { open: number; roles: string[] }>> {
  const out = new Map<string, { open: number; roles: string[] }>();
  if (!woIds.length) return out;
  const rows = await sql<{ work_order_id: string; n: number; roles: string[]; names: string[] }>`
    select t.work_order_id, count(*)::int as n, array_agg(distinct t.assignee_role) as roles,
           array_agg(distinct coalesce((select m.display_name from members m where m.user_id = t.assignee_user_id and m.plant_id = t.plant_id), '')) as names
    from tasks t where t.plant_id = ${plantId} and t.status <> 'done' and t.work_order_id = any(${woIds})
    group by t.work_order_id
  `;
  for (const r of rows) {
    const labels = [...(r.roles ?? []).filter(Boolean).map((x) => assigneeLabel(x, centerName)), ...(r.names ?? []).filter(Boolean)];
    out.set(r.work_order_id, { open: Number(r.n), roles: [...new Set(labels)] });
  }
  return out;
}

export type { ManagerRole };
