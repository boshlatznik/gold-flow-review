/**
 * הצעות מחיר כמנוי של קטלוג הדואר (18.11.2026, פריט bffb0286): מה שסווג "הצעת מחיר ללקוח" לא נכנס לתור ההזמנות.
 * • לקוח מבקש הצעת מחיר ("אבקש הצעת מחיר") — משימה למכירות, אחת לכל מייל.
 * • הצעה שאיש צוות שלנו שלח (מייל יוצא) — רק נרשמת בקטלוג: מי ששלח יודע, ומשימה על כל הצעה שיוצאת היא רעש.
 * הצעה הופכת להזמנה רק באישור מפורש של הלקוח או בהזמנת רכש שלו — והם נכנסים לתור ההזמנות כמו כל מייל.
 */
import { getSql } from "@/lib/db";
import { israelYmd } from "@/lib/mes/rules/dates";
import type { CatalogEntry } from "@/lib/mes/mail/catalog/catalog.server";

export async function quoteRequestTask(entry: CatalogEntry): Promise<boolean> {
  if ((entry.corrected || entry.category) !== "customer_quote" || entry.facts.outgoing) return false;
  const sql = await getSql();
  const id = `mail-quote-${entry.plantId}-${entry.messageKey}`.slice(0, 200);
  const title = `בקשה להצעת מחיר: ${entry.subject.replace(/^\s*((fwd?|fw|re|הועבר|השב|תשובה)\s*:\s*)+/i, "").trim() || "(בלי נושא)"}`;
  const who = entry.facts.sender || entry.from;
  const description = [`מאת ${who}${entry.partner ? ` · ${entry.partner.name}` : ""}`, entry.reason, "המייל לא נכנס לתור ההזמנות."].filter(Boolean).join("\n");
  const today = israelYmd();
  const made = await sql<{ id: string }>`
    insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, created_by_name)
    values (${id}, ${entry.plantId}, ${title.slice(0, 200)}, ${description.slice(0, 2000)}, 'todo', 'normal', 'sales', ${today}::date, ${today}::date, 'מייל')
    on conflict (id) do nothing
    returning id
  `;
  return Boolean(made[0]);
}
