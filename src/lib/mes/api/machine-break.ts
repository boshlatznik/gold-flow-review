/**
 * שחרור מכונה בהפסקה ובסוף יום — הצד של השרת (הכללים: rules/machine-break.ts).
 * • sweepBreaks: ריצות פתוחות במפעל שעבר זמן התשובה שלהן משתחררות, והזמן נרשם עד רגע השאלה. נקרא כשמסך תחנה או תור נפתח, לכל היותר פעם בדקה למפעל.
 * • answerBreak: תשובת העובד במסך התחנה (כן / ממשיכים), או המסך עצמו כשעבר זמן התשובה ואיש לא ענה.
 * • breakPlan: מה שמסך התחנה צריך כדי לשאול בזמן בלי לפנות לשרת כל דקה.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware, trialAuthMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { ANSWER_WAIT, backFromLunch, cleanHours, DEFAULT_HOURS, dueBreak, learnedLunch, lunchFromText, minuteOf, type BreakAnswer, type BreakKind, type WorkHours } from "@/lib/mes/rules/machine-break";
import { fmtTime } from "@/lib/mes/rules/dates";
import { assertPartnerWo, assertTrialOpen, MesError, obj, requireManager, requireMember, requireRole, settle, str } from "./core";
import type { Result } from "./core";
import { captureSnap, writeMovement } from "./movements";
import { dieOnMachine, isDieCenter } from "./dies";

const DAY = 86_400_000;
const LEARN_DAYS = 14;

export type BreakPlan = {
  runId: string;
  startedAt: string;
  lunchMinute: number;
  /** שעות העבודה של המפעל (הפסקה, סוף יום, ימים): המסך שואל לפיהן */
  hours: WorkHours;
  answers: BreakAnswer[];
  /** שוחררה היום בהפסקה (המכונה הזו): "ממתי בעבודה" מתחיל מסוף ההפסקה */
  backFromLunch: number | null;
};

/** שעות העבודה של המפעל (plant_work_hours, migration 0353). אין שורה (או עוד אין טבלה): המפעל המקורי — ראשון–חמישי, 13:00, 17:00 */
export async function plantHours(sql: Sql, plantId: string): Promise<WorkHours> {
  let rows: { days: number[]; lunch_on: boolean; lunch_minute: number; eod_minute: number; auto_release: boolean }[] = [];
  try {
    rows = await sql<{ days: number[]; lunch_on: boolean; lunch_minute: number; eod_minute: number; auto_release: boolean }>`
      select days, lunch_on, lunch_minute, eod_minute, auto_release from plant_work_hours where plant_id = ${plantId}
    `;
  } catch (e) {
    // לפני migration 0353 אין טבלה: ברירת המחדל (בטוח לפני ההעלאה)
    if ((e as { code?: string })?.code !== "42P01" && !/relation .*plant_work_hours.* does not exist/i.test(String((e as Error)?.message))) throw e;
  }
  const r = rows[0];
  if (!r) return DEFAULT_HOURS;
  return cleanHours({ days: r.days.map(Number), lunchOn: r.lunch_on, lunchMinute: Number(r.lunch_minute), eodMinute: Number(r.eod_minute), autoRelease: r.auto_release });
}

/** שעת ההפסקה של המפעל, מהתשובות של 14 הימים האחרונים (מעט תשובות: השעה שהמפעל קבע) */
export async function plantLunch(sql: Sql, plantId: string, now = Date.now(), hours?: WorkHours): Promise<number> {
  const base = (hours ?? (await plantHours(sql, plantId))).lunchMinute;
  const rows = await sql<{ answer: string; at: string; lunch_minute: number | null }>`
    select answer, at::text as at, lunch_minute from machine_breaks
    where plant_id = ${plantId} and kind = 'lunch' and answer <> 'auto' and at > ${new Date(now - LEARN_DAYS * DAY).toISOString()}
  `;
  return learnedLunch(rows.map((r) => (r.answer === "release" ? minuteOf(Date.parse(r.at)) : (r.lunch_minute ?? NaN))), base);
}

async function answersOf(sql: Sql, plantId: string, runIds: string[]): Promise<Map<string, BreakAnswer[]>> {
  const out = new Map<string, BreakAnswer[]>();
  if (!runIds.length) return out;
  const rows = await sql<{ run_id: string; kind: BreakKind; answer: BreakAnswer["answer"]; at: string }>`
    select run_id, kind, answer, at::text as at from machine_breaks where plant_id = ${plantId} and run_id = any(${runIds})
  `;
  for (const r of rows) out.set(r.run_id, [...(out.get(r.run_id) ?? []), { kind: r.kind, answer: r.answer, at: r.at }]);
  return out;
}

/** משחרר ריצה: כמו "שחרור מכונה", עם זמן הסיום שנקבע (רגע השאלה כשאין תשובה), ותנועה שאפשר לבטל */
async function releaseRun(
  plantId: string,
  run: { id: string; work_order_id: string; machine_id: string; center_id: string },
  input: { kind: BreakKind; answer: "release" | "auto"; finishedAt: number; actorId: string; summary: string },
): Promise<boolean> {
  return withTransaction(async (sql) => {
    const open = await sql<{ id: string }>`
      select id from runs where id = ${run.id} and plant_id = ${plantId} and phase in ('setup', 'run') for update
    `;
    if (!open.length) return false;
    const snap = await captureSnap(plantId, run.work_order_id, sql);
    await sql`
      update runs set phase = 'cleared', finished_at = greatest(started_at, ${new Date(input.finishedAt).toISOString()}::timestamptz)
      where id = ${run.id} and plant_id = ${plantId}
    `;
    await writeMovement(plantId, run.work_order_id, input.actorId, "clear", input.summary, snap, sql);
    if (await isDieCenter(sql, plantId, run.center_id)) await dieOnMachine(sql, plantId, run.work_order_id, false);
    await sql`
      insert into machine_breaks (id, plant_id, run_id, machine_id, kind, answer, at, actor_id)
      values (${crypto.randomUUID()}, ${plantId}, ${run.id}, ${run.machine_id}, ${input.kind}, ${input.answer},
              ${new Date(input.answer === "auto" ? input.finishedAt : Date.now()).toISOString()}, ${input.actorId})
    `;
    return true;
  });
}

const KIND_HE: Record<BreakKind, string> = { lunch: "הפסקת צהריים", eod: "סוף יום" };

function autoSummary(kind: BreakKind, askAt: number): string {
  return `שחרור אוטומטי — ${KIND_HE[kind]}, אין תשובה תוך ${ANSWER_WAIT} דק׳ · נרשם עד ${fmtTime(new Date(askAt))}`;
}

type OpenRun = { id: string; work_order_id: string; machine_id: string; center_id: string; started_at: string };

async function openRuns(sql: Sql, plantId: string, runId?: string): Promise<OpenRun[]> {
  return sql<OpenRun>`
    select r.id, r.work_order_id, r.machine_id, s.center_id, r.started_at::text as started_at
    from runs r join route_steps s on s.id = r.step_id
    where r.plant_id = ${plantId} and r.phase in ('setup', 'run') and (${runId ?? null}::text is null or r.id = ${runId ?? null})
  `;
}

const lastSweep = new Map<string, number>();

/** בבדיקות כבוי (MACHINE_BREAKS=off): תלוי בשעה ביום */
const breaksOn = () => process.env.MACHINE_BREAKS !== "off";

/** ריצות שעבר זמן התשובה שלהן — משתחררות. לכל היותר פעם בדקה למפעל (בכל מופע של השרת). מחזיר כמה שוחררו */
export async function sweepBreaks(plantId: string, now = Date.now(), force = false): Promise<number> {
  if (!breaksOn() || (!force && now - (lastSweep.get(plantId) ?? 0) < 60_000)) return 0;
  lastSweep.set(plantId, now);
  const sql = await getSql();
  // מפעל בלי שחרור אוטומטי (משמרת לילה): לא משחררים כלום
  const hours = await plantHours(sql, plantId);
  if (!hours.autoRelease) return 0;
  const runs = await openRuns(sql, plantId);
  if (!runs.length) return 0;
  const [lunchMinute, answers] = await Promise.all([plantLunch(sql, plantId, now, hours), answersOf(sql, plantId, runs.map((r) => r.id))]);
  let released = 0;
  for (const run of runs) {
    const ask = dueBreak({ now, startedAt: run.started_at, lunchMinute, hours, answers: answers.get(run.id) ?? [] });
    if (!ask || now < ask.deadline) continue;
    if (await releaseRun(plantId, run, { kind: ask.kind, answer: "auto", finishedAt: ask.askAt, actorId: "system", summary: autoSummary(ask.kind, ask.askAt) })) released++;
  }
  return released;
}

/** מה שמסך התחנה צריך לריצה הפתוחה של הפקע (null: אין ריצה פתוחה) */
export async function breakPlan(sql: Sql, plantId: string, run: { id: string; machineId: string; startedAt: string } | null, now = Date.now()): Promise<BreakPlan | null> {
  if (!run || !breaksOn()) return null;
  const hours = await plantHours(sql, plantId);
  if (!hours.autoRelease) return null;
  const [lunchMinute, answers] = await Promise.all([plantLunch(sql, plantId, now, hours), answersOf(sql, plantId, [run.id])]);
  return { runId: run.id, startedAt: run.startedAt, lunchMinute, hours, answers: answers.get(run.id) ?? [], backFromLunch: null };
}

/** מכונה מהרשימה שוחררה להפסקה ב־4 השעות האחרונות: מתי חוזרים */
export async function lunchBack(sql: Sql, plantId: string, machineIds: string[], now = Date.now()): Promise<number | null> {
  if (!machineIds.length) return null;
  const rows = await sql<{ at: string }>`
    select at::text as at from machine_breaks
    where plant_id = ${plantId} and machine_id = any(${machineIds}) and kind = 'lunch' and answer in ('release', 'auto') and at > ${new Date(now - 4 * 3_600_000).toISOString()}
    order by at desc limit 1
  `;
  const at = rows[0] ? Date.parse(rows[0].at) : NaN;
  return Number.isFinite(at) ? backFromLunch(at) : null;
}

/**
 * תשובה לשאלה. release: המכונה משתחררת עכשיו. continue: ממשיכים (בהפסקה אפשר "ההפסקה שלי ב־"). auto: המסך שאל ואיש לא ענה —
 * השרת בודק בעצמו שעבר הזמן, ומשחרר עד רגע השאלה.
 */
export const answerBreak = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const answer = str(o.answer, 10);
    if (answer !== "release" && answer !== "continue" && answer !== "auto") throw new MesError("תשובה לא מוכרת");
    return { woId: str(o.woId, 80), runId: str(o.runId, 80), answer, lunchAt: str(o.lunchAt, 10) } as { woId: string; runId: string; answer: "release" | "continue" | "auto"; lunchAt: string };
  })
  .middleware([trialAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ released: boolean; kind: BreakKind | null }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { trial: true, partner: true });
      await assertPartnerWo(member, data.woId);
      await assertTrialOpen(member.plantId);
      const sql = await getSql();
      const run = (await openRuns(sql, member.plantId, data.runId)).find((r) => r.work_order_id === data.woId);
      // כבר שוחררה (ממכשיר אחר, או בסריקה): אין מה לענות
      if (!run) return { released: false, kind: null };
      const now = Date.now();
      const hours = await plantHours(sql, member.plantId);
      const ask = dueBreak({ now, startedAt: run.started_at, lunchMinute: await plantLunch(sql, member.plantId, now, hours), hours, answers: (await answersOf(sql, member.plantId, [run.id])).get(run.id) ?? [] });
      if (!ask) return { released: false, kind: null };
      if (data.answer === "auto") {
        if (now < ask.deadline) throw new MesError("עוד לא עבר זמן התשובה");
        const released = await releaseRun(member.plantId, run, { kind: ask.kind, answer: "auto", finishedAt: ask.askAt, actorId: "system", summary: autoSummary(ask.kind, ask.askAt) });
        return { released, kind: ask.kind };
      }
      if (data.answer === "release") {
        const released = await releaseRun(member.plantId, run, { kind: ask.kind, answer: "release", finishedAt: now, actorId: member.userId, summary: `שחרור מכונה — ${KIND_HE[ask.kind]} (תשובת העובד)` });
        return { released, kind: ask.kind };
      }
      const lunchMinute = ask.kind === "lunch" && data.lunchAt ? lunchFromText(data.lunchAt, hours.lunchMinute) : null;
      if (ask.kind === "lunch" && data.lunchAt && lunchMinute === null) throw new MesError(`שעת ההפסקה לא תקינה (${hhmm(hours.lunchMinute - 90)}–${hhmm(hours.lunchMinute + 90)})`);
      await sql`
        insert into machine_breaks (id, plant_id, run_id, machine_id, kind, answer, lunch_minute, actor_id)
        values (${crypto.randomUUID()}, ${member.plantId}, ${run.id}, ${run.machine_id}, ${ask.kind}, 'continue', ${lunchMinute}, ${member.userId})
      `;
      return { released: false, kind: ask.kind };
    });
  });

const hhmm = (minute: number) => {
  const m = ((Math.round(minute) % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
};

/** שעות העבודה של המפעל: הפסקה, סוף יום, ימים, ושחרור אוטומטי (מסך ניהול → שעות עבודה, ואשף ההקמה) */
export const getWorkHours = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<WorkHours>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      return plantHours(await getSql(), member.plantId);
    });
  });

export const saveWorkHours = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return cleanHours({ days: o.days as unknown, lunchOn: o.lunchOn, lunchMinute: o.lunchMinute, eodMinute: o.eodMinute, autoRelease: o.autoRelease });
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<WorkHours>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      requireRole(member, "owner", "production", "admin");
      if (data.days.length === 0 && data.lunchOn && data.autoRelease) throw new MesError("בחרו לפחות יום עבודה אחד");
      const sql = await getSql();
      await sql`
        insert into plant_work_hours (plant_id, days, lunch_on, lunch_minute, eod_minute, auto_release, updated_at)
        values (${member.plantId}, ${data.days}::smallint[], ${data.lunchOn}, ${data.lunchMinute}, ${data.eodMinute}, ${data.autoRelease}, now())
        on conflict (plant_id) do update set days = excluded.days, lunch_on = excluded.lunch_on, lunch_minute = excluded.lunch_minute,
          eod_minute = excluded.eod_minute, auto_release = excluded.auto_release, updated_at = now()
      `;
      lastSweep.delete(member.plantId);
      return data;
    });
  });
