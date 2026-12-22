/**
 * התראה בפעמון על טלפון משאית שהפסיק לדווח. אין משימה מתוזמנת: הבדיקה רצה כשהפעמון במשרד נטען, פעם ב־5 דקות לכל היותר.
 * משימה אחת לטלפון ביום. אפליקציה ישנה שלא שולחת "אני חי" לא נספרת, אחרת היא תתריע כל פעם שהמשאית עומדת.
 */
import type { Sql } from "@/lib/db";
import { israelYmd, minuteInIsrael } from "@/lib/mes/rules/dates";
import { weekdayOf } from "@/lib/mes/rules/route-plan";
import { isSilent } from "@/lib/mes/rules/truck-trips";
import { truckSettings } from "@/lib/mes/truck-plan.server";

const lastCheck = new Map<string, number>();
const EVERY_MS = 5 * 60_000;

export async function checkSilentTrucks(sql: Sql, plantId: string, force = false): Promise<number> {
  const now = Date.now();
  if (!force && now - (lastCheck.get(plantId) ?? 0) < EVERY_MS) return 0;
  lastCheck.set(plantId, now);
  const today = israelYmd();
  const devices = await sql<{ id: string; name: string; report: string }>`
    select d.id, d.name, greatest(d.last_seen, d.heartbeat_at)::text as report from driver_devices d
    where d.plant_id = ${plantId} and d.revoked_at is null and d.token_hash is not null and d.heartbeat_at is not null
      and d.silent_alert_day is distinct from ${today}::date
      and (d.heartbeat_at >= ${today}::date or exists (select 1 from truck_day_plans p where p.device_id = d.id and p.day = ${today}::date and p.status = 'approved'))
  `;
  if (devices.length === 0) return 0;
  const s = await truckSettings(sql, plantId);
  let raised = 0;
  for (const d of devices) {
    if (!isSilent({ lastReportMs: Date.parse(d.report), nowMs: now, weekday: weekdayOf(today), minuteOfDay: minuteInIsrael(new Date(now)), startMinute: s.startMinute, endMinute: s.endMinute })) continue;
    const claimed = await sql`update driver_devices set silent_alert_day = ${today}::date where id = ${d.id} and silent_alert_day is distinct from ${today}::date returning id`;
    if (!claimed[0]) continue;
    await sql`
      insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date)
      values (${crypto.randomUUID()}, ${plantId}, ${`הטלפון ב${d.name} לא מדווח`}, ${"יותר מ־35 דקות בלי דיווח בשעות העבודה. בודקים שהטלפון דולק ומחובר למטען."}, 'todo', 'high', 'admin', ${today}::date, ${today}::date)
    `;
    raised++;
  }
  return raised;
}
