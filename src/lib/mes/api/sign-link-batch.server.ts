/**
 * יצירת קישור חתימה משותף לכמה תעודות (בעלים 12.11.2026). בקובץ של השרת בלבד: הוא לא createServerFn, ובקובץ רגיל הדפדפן היה טוען אותו
 * יחד עם node:crypto. נקרא מ־api/notes-mail בתוך הטרנזקציה של השליחה; הדף והחתימה עצמם ב־api/sign-link.
 */
import { randomBytes } from "node:crypto";
import type { Sql } from "@/lib/db";
import { hashToken } from "@/lib/mes/print-agent";

/** כמו קישור של תעודה אחת (api/sign-link) */
const LINK_HOURS = 72;

/**
 * קישור משותף לכמה תעודות של אותו לקוח (בעלים 12.11.2026: "לינק לחתימה במייל ללקוח עם התעודות. ניתן לחתום אחת אחת, או על כולן יחד").
 * שורה לכל תעודה (נשרפת בחתימה שלה), כולן עם batch_hash של הקישור. קישור קודם של אותן תעודות מבוטל. נקרא בתוך הטרנזקציה של השליחה.
 * רק תעודה שהונפקה ועוד לא נחתמה; מחזיר את הקוד, או "" כשאין אף אחת כזו.
 */
export async function createBatchLink(sql: Sql, plantId: string, ids: string[], sentTo: string, by: string): Promise<{ token: string; hash: string; ids: string[]; eventIds: string[] }> {
  const open = (await sql<{ id: string }>`select id from deliveries where plant_id = ${plantId} and id = any(${ids}::text[]) and status = 'issued' and pod_name = ''`).map((r) => r.id);
  if (!open.length) return { token: "", hash: "", ids: [], eventIds: [] };
  const token = randomBytes(24).toString("hex");
  const batch = await hashToken(token);
  const eventIds: string[] = [];
  await sql`update delivery_sign_links set revoked_at = now() where delivery_id = any(${open}::text[]) and used_at is null and revoked_at is null`;
  for (const id of open) {
    await sql`
      insert into delivery_sign_links (id, plant_id, delivery_id, token_hash, batch_hash, expires_at, sent_to, created_by_name)
      values (${crypto.randomUUID()}, ${plantId}, ${id}, ${await hashToken(randomBytes(24).toString("hex"))}, ${batch}, now() + make_interval(hours => ${LINK_HOURS}), ${sentTo.slice(0, 200)}, ${by})
    `;
    const eventId = crypto.randomUUID();
    eventIds.push(eventId);
    await sql`
      insert into delivery_events (id, plant_id, delivery_id, action, detail, user_name)
      values (${eventId}, ${plantId}, ${id}, 'note', ${`נוצר קישור חתימה ללקוח${open.length > 1 ? ` (משותף ל־${open.length} תעודות)` : ""}${sentTo ? ` · ${sentTo}` : ""}`.slice(0, 500)}, ${by})
    `;
  }
  return { token, hash: batch, ids: open, eventIds };
}
