/**
 * התראה בפעמון: תיבת ההזמנות לא נמשכה בהצלחה יותר מ־MAIL_STALE_HOURS שעות בשעות העבודה (rules/mail-stale.ts).
 * כמו טלפון משאית שהפסיק לדווח (truck-alerts.server.ts): הבדיקה רצה כשהפעמון נטען (taskBadge, לכל היותר פעם ב־5 דקות)
 * ומה־cron של משיכת המיילים. משימה אחת לבעלים לכל תיבה ביום; נסגרת לבד כשהמשיכה חוזרת (closeMailStaleTask).
 */
import { withTransaction, type Sql } from "@/lib/db";
import { fmtDateTime, israelYmd } from "@/lib/mes/rules/dates";
import { MAIL_STALE_HOURS, mailPullHealthy, mailPullStale } from "@/lib/mes/rules/mail-stale";

const lastCheck = new Map<string, number>();
const EVERY_MS = 5 * 60_000;

type Box = { id: string; address: string; last_ok_pull_at: string | null; connected_at: string | null; stale_alert_day: string | null; stale_task_id: string | null; last_error: string };

/** פותחת / סוגרת את משימות ההתראה של המפעל. מחזירה כמה נפתחו */
export async function checkStaleMailboxes(sql: Sql, plantId: string, opts: { force?: boolean; now?: Date } = {}): Promise<number> {
  const now = opts.now ?? new Date();
  if (!opts.force && now.getTime() - (lastCheck.get(plantId) ?? 0) < EVERY_MS) return 0;
  lastCheck.set(plantId, now.getTime());
  const boxes = await sql<Box>`
    select id, address, last_ok_pull_at::text as last_ok_pull_at, greatest(created_at, last_test_at)::text as connected_at,
           stale_alert_day::text as stale_alert_day, stale_task_id, last_error
    from mailboxes
    where plant_id = ${plantId} and source = 'gmail' and status = 'connected' and secret_enc <> ''
  `;
  const today = israelYmd(now);
  let raised = 0;
  for (const b of boxes) {
    const lastOk = b.last_ok_pull_at ? new Date(b.last_ok_pull_at) : null;
    if (mailPullHealthy(now, lastOk)) {
      if (b.stale_task_id) await closeMailStaleTask(sql, plantId, b.id);
      continue;
    }
    if (!mailPullStale(now, lastOk, b.connected_at ? new Date(b.connected_at) : null)) continue;
    if (b.stale_alert_day === today) continue;
    // the day's mark and the owner's task are one transaction (audit 10.12 #26): until 13.12 the mark landed first, so a failed task
    // insert left the day marked "alerted" with no task, and nobody heard of the stuck mailbox until the next day
    const opened = await withTransaction(async (tx) => {
      const claimed = await tx`
        update mailboxes set stale_alert_day = ${today}::date where id = ${b.id} and stale_alert_day is distinct from ${today}::date returning id
      `;
      if (!claimed[0]) return false;
      const taskId = crypto.randomUUID();
      const since = lastOk ? `המשיכה המוצלחת האחרונה: ${fmtDateTime(lastOk)}.` : "עוד לא הייתה משיכה מוצלחת.";
      const error = b.last_error ? ` השגיאה האחרונה: ${b.last_error.slice(0, 200)}.` : "";
      const description =
        `${since}${error} יותר מ־${MAIL_STALE_HOURS} שעות בלי משיכה, הזמנות מהמייל לא נכנסות ל"ממתין לאישור". ` +
        `בודקים בניהול ← תיבת ההזמנות ("משוך עכשיו" ומה שהשגיאה אומרת). שגיאת התחברות מגוגל: סיסמת אפליקציה חדשה ב"החלפת סיסמה / תיבה". ` +
        `המשימה נסגרת לבד כשהמשיכה חוזרת.`;
      await tx`
        insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date)
        values (${taskId}, ${plantId}, ${`תיבת ההזמנות ${b.address} לא נמשכת`}, ${description}, 'todo', 'high', 'owner', ${today}::date, ${today}::date)
      `;
      // משימה פתוחה מיום קודם — נסגרת, שלא יהיו שתיים על אותה תקלה
      if (b.stale_task_id) await tx`update tasks set status = 'done', done_at = now(), updated_at = now() where id = ${b.stale_task_id} and status <> 'done'`;
      await tx`update mailboxes set stale_task_id = ${taskId} where id = ${b.id}`;
      return true;
    });
    if (!opened) continue;
    raised++;
  }
  return raised;
}

/** המשיכה חזרה: משימת ההתראה של התיבה נסגרת */
export async function closeMailStaleTask(sql: Sql, plantId: string, mailboxId: string): Promise<void> {
  const box = (await sql<{ stale_task_id: string | null }>`select stale_task_id from mailboxes where id = ${mailboxId} and plant_id = ${plantId}`)[0];
  if (!box?.stale_task_id) return;
  await sql`update tasks set status = 'done', done_at = now(), updated_at = now() where id = ${box.stale_task_id} and plant_id = ${plantId} and status <> 'done'`;
  await sql`update mailboxes set stale_task_id = null where id = ${mailboxId} and plant_id = ${plantId}`;
}
