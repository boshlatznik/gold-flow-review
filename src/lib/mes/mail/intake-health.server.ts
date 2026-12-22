/**
 * מצב קליטת ההזמנות מהמייל, למסך "ממתין לאישור" ולתיבת ההזמנות בניהול: מי שמאשר הזמנות רואה במקום שבו הוא עובד
 * שהתור ריק כי הקליטה נעצרה, ולא כי אין הזמנות (5–18.11.2026: שום מייל לא נכנס, והמסך נראה רגיל).
 *
 * • stale — תיבה מחוברת בלי משיכה מוצלחת יותר מ־MAIL_STALE_HOURS שעות בשעות העבודה (אותו כלל של המשימה לבעלים, rules/mail-stale.ts).
 * • aiDown — ה־AI של שער ההזמנות לא ענה במשיכות האחרונות (ai-down-alert.server.ts): המיילים מחכים בתיבה.
 * • agentLastSeen — כשהמשיכה נעצרה והסוכן ב־GOLD-SERVER לא פנה בזמן: מתי פנה לאחרונה (הוא אחד משני הדופקים של המשיכה).
 *
 * לא עושה: לא פותח משימות ולא מושך. קריאה בלבד — שלוש שאילתות קטנות.
 */
import type { Sql } from "@/lib/db";
import { LEGACY_STANDALONE } from "@/lib/mes/legacy/mapping";
import { aiDownState, type AiDownState } from "@/lib/mes/mail/ai-down-alert.server";
import { legacyAgentOverdue } from "@/lib/mes/rules/legacy-next";
import { mailPullStale } from "@/lib/mes/rules/mail-stale";

export type IntakeHealth = {
  stale: boolean;
  lastOkPullAt: string | null;
  lastError: string;
  aiDown: AiDownState | null;
  /** מתי הסוכן ב־GOLD-SERVER פנה לאחרונה — רק כשהמשיכה נעצרה והוא מאחר; אחרת "" */
  agentLastSeen: string;
};

/** null — אין תיבת הזמנות מחוברת (אין מה להתריע עליו) */
export async function intakeHealth(sql: Sql, plantId: string, now = new Date()): Promise<IntakeHealth | null> {
  const box = (await sql<{ id: string; last_ok_pull_at: string | null; connected_at: string | null; last_error: string }>`
    select id, last_ok_pull_at::text as last_ok_pull_at, greatest(created_at, last_test_at)::text as connected_at, last_error
    from mailboxes
    where plant_id = ${plantId} and source = 'gmail' and status = 'connected' and secret_enc <> ''
    order by created_at limit 1
  `)[0];
  if (!box) return null;
  const stale = mailPullStale(now, box.last_ok_pull_at ? new Date(box.last_ok_pull_at) : null, box.connected_at ? new Date(box.connected_at) : null);
  const aiDown = await aiDownState(sql, box.id);
  let agentLastSeen = "";
  if (stale) {
    const agent = (await sql<{ mode: string; seen_at: Date | null }>`select mode, last_seen as seen_at from legacy_sync where plant_id = ${plantId}`)[0];
    const seen = agent?.seen_at ? new Date(agent.seen_at) : null;
    if (agent?.mode === LEGACY_STANDALONE && seen && legacyAgentOverdue(seen, now)) agentLastSeen = seen.toISOString();
  }
  return { stale, lastOkPullAt: box.last_ok_pull_at, lastError: stale ? box.last_error : "", aiDown, agentLastSeen };
}
