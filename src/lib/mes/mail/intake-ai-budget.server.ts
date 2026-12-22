/**
 * תקרת העלות היומית של ה־AI בקליטה (rules/intake-ai-cap.ts): כמה הוצא היום, רישום ההוצאה של משיכה, ומשימה אחת לבעלים ביום
 * כשהתקרה נחצתה. "היום" לפי שעון ישראל. pullGmail (gmail.server.ts) שואל לפני שהוא קולט מיילים חדשים, ורושם בסוף.
 */
import type { Sql } from "@/lib/db";
import { AI_SPEND_ACTION, intakeAiCap, parseSpend, spendLine } from "@/lib/mes/rules/intake-ai-cap";
import { israelYmd } from "@/lib/mes/rules/dates";

export async function spentToday(sql: Sql, plantId: string, now = new Date()): Promise<number> {
  const today = israelYmd(now);
  const rows = await sql<{ detail: string }>`
    select detail from mail_events
    where plant_id = ${plantId} and action = ${AI_SPEND_ACTION}
      and (created_at at time zone 'Asia/Jerusalem')::date = ${today}::date
  `;
  return rows.reduce((sum, r) => sum + parseSpend(r.detail), 0);
}

/** ההוצאה של משיכה אחת (calls קריאות למודל). 0 — לא נרשם כלום */
export async function recordSpend(sql: Sql, plantId: string, mailboxId: string, calls: number): Promise<void> {
  if (!(calls > 0)) return;
  const { callUsd } = intakeAiCap();
  await sql`
    insert into mail_events (id, plant_id, mailbox_id, action, detail, user_name)
    values (${crypto.randomUUID()}, ${plantId}, ${mailboxId}, ${AI_SPEND_ACTION}, ${spendLine(calls, calls * callUsd)}, 'מערכת')
  `;
}

export type CapState = { over: boolean; spent: number; cap: number };

/** האם התקרה של היום נחצתה. כן — משימה אחת לבעלים ביום (לא שתיים) */
export async function aiCapState(sql: Sql, plantId: string, now = new Date()): Promise<CapState> {
  const { dailyUsd } = intakeAiCap();
  const spent = await spentToday(sql, plantId, now);
  const over = spent >= dailyUsd;
  if (over) {
    const today = israelYmd(now);
    const title = `קליטת המיילים עצרה: תקרת ה־AI היומית (${today})`;
    const open = await sql<{ id: string }>`select id from tasks where plant_id = ${plantId} and title = ${title} limit 1`;
    if (!open[0]) {
      const description =
        `היום הוצאו כ־$${spent.toFixed(2)} על AI בקליטת המיילים (התקרה $${dailyUsd}). מיילים חדשים מחכים בתיבה ולא נקראים עד מחר, ` +
        `ומה שכבר בתור נשאר לבדיקה. להעלות את התקרה: INTAKE_AI_DAILY_USD בהגדרות Vercel. היומן: ניהול ← תיבת ההזמנות.`;
      await sql`
        insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date)
        values (${crypto.randomUUID()}, ${plantId}, ${title}, ${description}, 'todo', 'high', 'owner', ${today}::date, ${today}::date)
      `;
    }
  }
  return { over, spent, cap: dailyUsd };
}
