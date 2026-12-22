/**
 * קדם דפוס כמנוי של קטלוג הדואר: אישור גרפיקה מלקוח ("מאושרת להדפסה", GRAPHIC APPROVAL) נפתח כמשימה לקדם דפוס —
 * מי אישר, על מה, ואיזו פקע (כשנמצאה לפי השרשור או המבלט). המייל עצמו לא נכנס לתור ההזמנות.
 *
 * רק אישורים (הכלל הקשיח של השער), לא כל מייל שסווג "גרפיקה" (קובצי גרפיקה שנשלחו לעבודה נשארים כמו שהיו).
 * משימה אחת לכל מייל: אותו Message-ID שוב (משיכה חוזרת, אותו מייל מתיבה אחרת) לא פותח שנייה.
 */
import { getSql } from "@/lib/db";
import { israelYmd } from "@/lib/mes/rules/dates";
import type { CatalogEntry } from "@/lib/mes/mail/catalog/catalog.server";
import { PREPRESS_FILES_REASON } from "@/lib/mes/mail/prepress-files";

export async function graphicsApprovalTask(entry: CatalogEntry): Promise<boolean> {
  if ((entry.corrected || entry.category) !== "graphics" || entry.rule !== "gate-pre-rule") return false;
  // קובצי קדם דפוס שהגיעו במייל (prepress-files.ts) אינם אישור של לקוח: נרשמים בקטלוג כ"גרפיקה", בלי משימה
  if (entry.reason.startsWith(PREPRESS_FILES_REASON)) return false;
  const sql = await getSql();
  const id = `mail-graphics-${entry.plantId}-${entry.messageKey}`.slice(0, 200);
  const title = `אישור גרפיקה מהלקוח: ${entry.subject.replace(/^\s*((fwd?|fw|re|הועבר|השב|תשובה)\s*:\s*)+/i, "").trim() || "(בלי נושא)"}`;
  const who = entry.facts.sender || entry.from;
  const description = [`מאת ${who}${entry.partner ? ` · ${entry.partner.name}` : ""}`, entry.reason, "המייל לא נכנס לתור ההזמנות."].filter(Boolean).join("\n");
  const today = israelYmd();
  const made = await sql<{ id: string }>`
    insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, created_by_name)
    values (${id}, ${entry.plantId}, ${title.slice(0, 200)}, ${description.slice(0, 2000)}, 'todo', 'high', 'prepress', ${today}::date, ${today}::date, 'מייל')
    on conflict (id) do nothing
    returning id
  `;
  return Boolean(made[0]);
}
