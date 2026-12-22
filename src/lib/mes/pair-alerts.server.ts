/**
 * בקשת חיבור מטלפון (בעלים 16.11): משימה בפעמון למשרד, אחת לכל בקשה, כמו טלפון שהפסיק לדווח.
 * לבקשה אין מפעל עד האישור, ולכן רק מפעל אמיתי (לא מפעל ניסיון) מקבל את המשימה.
 */
import type { Sql } from "@/lib/db";
import { israelYmd } from "@/lib/mes/rules/dates";

export async function raisePairRequests(sql: Sql, plantId: string): Promise<number> {
  if ((await sql`select 1 from trial_plants where plant_id = ${plantId}`)[0]) return 0;
  const raised = await sql<{ name: string; phone_model: string }>`
    update driver_pair_requests set task_raised = true
    where task_raised = false and decided_at is null and expires_at > now()
    returning name, phone_model
  `;
  const today = israelYmd();
  for (const r of raised) {
    const about = `${r.phone_model ? `${r.phone_model}. ` : ""}מאשרים או דוחים בניהול ← משאיות. הבקשה פתוחה לשעתיים.`;
    await sql`
      insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date)
      values (${crypto.randomUUID()}, ${plantId}, ${`טלפון מבקש להתחבר: ${r.name}`}, ${about}, 'todo', 'high', 'admin', ${today}::date, ${today}::date)
    `;
  }
  return raised.length;
}
