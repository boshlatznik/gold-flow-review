/**
 * ה־AI של שער ההזמנות לא זמין (אין קרדיט, מפתח, תקלה אצל הספק): התראה לבעלים, והמיילים מחכים — לא הופכים ל"לא הזמנה".
 *
 * עד 18.11.2026 מייל שהשער לא החליט עליו נכשל, ואחרי 3 משיכות נרשם "לא נבדק — לבדיקה ידנית" ברשימת מה שסונן, והמשיכה
 * המשיכה הלאה. כשה־AI עצמו לא זמין זה קרה לכל מייל: כל ההזמנות שהגיעו ירדו בשקט ל"סוננו", ושום דבר לא הופיע ב"ממתין לאישור".
 * (ההשערה למה לא נקלט כלום מ־5.11 בערב בזמן שהמשיכות עוד רצו עד 7.11 — נבדקת מול היומן באתר החי.)
 *
 * עכשיו (gmail.server.ts): מייל כזה לא נספר ולא מסומן, המשיכה עוצרת לפניו ותחזור אליו. כאן נספרות המשיכות ברצף שבהן
 * ה־AI לא ענה (שורה אחת ב־mail_failures, message_key = AI_DOWN_KEY — בלי טבלה חדשה), ואחרי AI_DOWN_ALERT_AFTER כאלה:
 * משימה אחת לבעלים (מזהה קבוע לתיבה, נפתחת מחדש בתקלה הבאה) ושורה ביומן המייל action='alert'. כשה־AI עונה שוב — נסגרת לבד.
 */
import type { Sql } from "@/lib/db";
import { fmtDateTime, israelYmd } from "@/lib/mes/rules/dates";

/** אחרי כמה משיכות ברצף בלי AI נפתחת ההתראה */
export const AI_DOWN_ALERT_AFTER = 3;
/** המפתח של שורת המצב ב־mail_failures (לא מייל) */
export const AI_DOWN_KEY = "ai-down";

export type AiDownState = { pulls: number; since: string; detail: string };
type Box = { id: string; plant_id: string; address: string };

const taskId = (mailboxId: string) => `mail-ai-down-${mailboxId}`;

/** last_error של שורת המצב: "<מאז ISO>|<מה ה־AI ענה>" */
function parse(lastError: string): { since: string; detail: string } {
  const at = lastError.indexOf("|");
  return at > 0 ? { since: lastError.slice(0, at), detail: lastError.slice(at + 1) } : { since: "", detail: lastError };
}

/** מצב ה־AI של התיבה; null — עונה */
export async function aiDownState(sql: Sql, mailboxId: string): Promise<AiDownState | null> {
  const row = (await sql<{ attempts: number; last_error: string }>`select attempts, last_error from mail_failures where mailbox_id = ${mailboxId} and message_key = ${AI_DOWN_KEY}`)[0];
  if (!row || !Number(row.attempts)) return null;
  return { pulls: Number(row.attempts), ...parse(row.last_error) };
}

/** משיכה שבה ה־AI לא ענה. מחזירה כמה כאלה ברצף; בפעם ה־AI_DOWN_ALERT_AFTER נפתחת ההתראה (פעם אחת) */
export async function noteAiDown(sql: Sql, box: Box, detail: string, waiting: number, now = new Date()): Promise<number> {
  const before = await aiDownState(sql, box.id);
  const since = before?.since || now.toISOString();
  const row = (await sql<{ attempts: number }>`
    insert into mail_failures (plant_id, mailbox_id, message_key, attempts, last_error)
    values (${box.plant_id}, ${box.id}, ${AI_DOWN_KEY}, 1, ${`${since}|${detail}`.slice(0, 300)})
    on conflict (mailbox_id, message_key) do update set attempts = mail_failures.attempts + 1, last_error = excluded.last_error, updated_at = now()
    returning attempts
  `)[0];
  const pulls = Number(row?.attempts ?? 1);
  if (pulls !== AI_DOWN_ALERT_AFTER) return pulls;
  const today = israelYmd(now);
  const title = `ה־AI של תיבת ההזמנות לא זמין — מיילים מחכים (${box.address})`;
  const description = [
    `מאז ${fmtDateTime(since)} שער ההזמנות לא מקבל תשובה מה־AI: ${detail}.`,
    `המיילים שהגיעו מאז נשארים בתיבה ומחכים (לפחות ${waiting}); הם לא נקלטים ל"ממתין לאישור" ולא מסומנים "לא הזמנה", וייקראו לבד כשה־AI יחזור.`,
    "מה בודקים: יתרה / קרדיט אצל ספק ה־AI (xAI, או Vercel → AI Gateway → Credits), והמפתח בהגדרות האתר ב־Vercel.",
    "בינתיים הזמנה דחופה נפתחת ידנית במסך פתיחת ההזמנה. המשימה נסגרת לבד כשה־AI עונה שוב.",
  ].join("\n");
  await sql`
    insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, created_by_name)
    values (${taskId(box.id)}, ${box.plant_id}, ${title}, ${description}, 'todo', 'high', 'owner', ${today}::date, ${today}::date, 'GOLD FLOW')
    on conflict (id) do update set title = excluded.title, description = excluded.description, status = 'todo', done_at = null,
      start_date = excluded.start_date, due_date = excluded.due_date, updated_at = now()
  `;
  await sql`
    insert into mail_events (id, plant_id, mailbox_id, action, detail, user_name)
    values (${crypto.randomUUID()}, ${box.plant_id}, ${box.id}, 'alert', ${`ה־AI של שער ההזמנות לא זמין ${AI_DOWN_ALERT_AFTER} משיכות ברצף (${detail}) — המיילים מחכים בתיבה, נפתחה משימה לבעלים`.slice(0, 900)}, '')
  `;
  return pulls;
}

/** ה־AI ענה: הספירה מתאפסת, והמשימה (אם נפתחה) נסגרת */
export async function noteAiUp(sql: Sql, box: Box): Promise<void> {
  const gone = await sql<{ attempts: number }>`delete from mail_failures where plant_id = ${box.plant_id} and mailbox_id = ${box.id} and message_key = ${AI_DOWN_KEY} returning attempts`;
  if (!gone[0] || Number(gone[0].attempts) < AI_DOWN_ALERT_AFTER) return;
  const closed = await sql`update tasks set status = 'done', done_at = now(), updated_at = now() where id = ${taskId(box.id)} and plant_id = ${box.plant_id} and status <> 'done' returning id`;
  if (!closed[0]) return;
  await sql`
    insert into mail_events (id, plant_id, mailbox_id, action, detail, user_name)
    values (${crypto.randomUUID()}, ${box.plant_id}, ${box.id}, 'alert', 'ה־AI של שער ההזמנות חזר לענות — המיילים שחיכו נקראים, המשימה נסגרה', '')
  `;
}
