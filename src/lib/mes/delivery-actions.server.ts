/**
 * יומן הפעולות של מודול המשלוחים (בעלים 17.11: "same permissions and audit log, with actor = human user or 'בוט לוגיסטיקה'").
 * כל שינוי בסידור — מהמסך (אדם) או מ־/api/bot (הבוט) — נרשם כאן. מוצג ב"סידור משלוחים" → יומן פעולות.
 * ברירת המחדל שומרת על תאימות ישנה: כשל רישום אינו מפיל פעולה; strict מחייב כשל טרנזקציה.
 */
import type { Sql } from "@/lib/db";

/** מי שעושה: חבר במפעל מהמסך, או הבוט (userId "bot:<מפעל>", השם "בוט לוגיסטיקה") */
export type DeliveryActor = { plantId: string; userId: string; displayName: string };
export const botActor = (plantId: string): DeliveryActor => ({ plantId, userId: `bot:${plantId}`, displayName: "בוט לוגיסטיקה" });
export const isBot = (a: { userId: string }) => a.userId.startsWith("bot:");

export async function logDeliveryAction(
  sql: Sql,
  a: { plantId: string; actorKind: "user" | "bot"; actorId?: string; actorName: string; action: string; method?: string; input?: unknown; status?: number; error?: string; ids?: string[]; before?: unknown; after?: unknown; reason?: string },
  options: { strict?: boolean } = {},
): Promise<void> {
  try {
    // LOGIX שלב 2 (0288): ערך קודם / חדש וסיבה — רק כשנשלחו. שורה בלעדיהם נכתבת בדיוק כמו קודם
    if (a.before !== undefined || a.after !== undefined || a.reason !== undefined) {
      await sql`
        insert into delivery_actions (id, plant_id, actor_kind, actor_id, actor_name, action, method, input, ok, status, error, ids, before, after, reason)
        values (${crypto.randomUUID()}, ${a.plantId}, ${a.actorKind}, ${a.actorId ?? ""}, ${a.actorName}, ${a.action.slice(0, 60)}, ${a.method ?? "POST"},
                ${JSON.stringify(a.input ?? {}).slice(0, 4000)}::jsonb, ${(a.status ?? 200) < 400}, ${a.status ?? 200}, ${(a.error ?? "").slice(0, 300)}, ${JSON.stringify(a.ids ?? [])}::jsonb,
                ${a.before === undefined ? null : JSON.stringify(a.before ?? null).slice(0, 4000)}::jsonb, ${a.after === undefined ? null : JSON.stringify(a.after ?? null).slice(0, 4000)}::jsonb,
                ${a.reason === undefined ? null : a.reason.slice(0, 300)})
      `;
      return;
    }
    await sql`
      insert into delivery_actions (id, plant_id, actor_kind, actor_id, actor_name, action, method, input, ok, status, error, ids)
      values (${crypto.randomUUID()}, ${a.plantId}, ${a.actorKind}, ${a.actorId ?? ""}, ${a.actorName}, ${a.action.slice(0, 60)}, ${a.method ?? "POST"},
              ${JSON.stringify(a.input ?? {}).slice(0, 4000)}::jsonb, ${(a.status ?? 200) < 400}, ${a.status ?? 200}, ${(a.error ?? "").slice(0, 300)}, ${JSON.stringify(a.ids ?? [])}::jsonb)
    `;
  } catch (e) {
    // Mutations that require an atomic audit must reject the surrounding transaction.
    if (options.strict) throw e;
    console.warn("[delivery-actions]", e instanceof Error ? e.message : e);
  }
}

/** פעולה של אדם מהמסך */
export function logUserAction(
  sql: Sql,
  member: { plantId: string; userId: string; displayName: string },
  action: string,
  input: unknown,
  ids: string[] = [],
  options: { strict?: boolean; before?: unknown; after?: unknown; reason?: string } = {},
) {
  const { before, after, reason, ...rest } = options;
  return logDeliveryAction(sql, { plantId: member.plantId, actorKind: isBot(member) ? "bot" : "user", actorId: member.userId, actorName: member.displayName, action, input, ids, before, after, reason }, rest);
}

export type DeliveryActionRow = { id: string; at: string; actorKind: string; actorName: string; action: string; method: string; input: string; ok: boolean; error: string };

export async function listDeliveryActions(sql: Sql, plantId: string, day: string, actor: "all" | "user" | "bot", writesOnly: boolean): Promise<DeliveryActionRow[]> {
  const rows = await sql<{ id: string; at: string; actor_kind: string; actor_name: string; action: string; method: string; input: unknown; ok: boolean; error: string }>`
    select id, at::text as at, actor_kind, actor_name, action, method, input, ok, error from delivery_actions
    where plant_id = ${plantId} and (at at time zone 'Asia/Jerusalem')::date = ${day}::date
      and (${actor} = 'all' or actor_kind = ${actor}) and (not ${writesOnly} or method <> 'GET')
      and action not like 'hash.%'
    order by at desc limit 300
  `;
  return rows.map((r) => ({ id: r.id, at: r.at, actorKind: r.actor_kind, actorName: r.actor_name, action: r.action, method: r.method, input: JSON.stringify(r.input ?? {}).slice(0, 400), ok: r.ok, error: r.error }));
}
