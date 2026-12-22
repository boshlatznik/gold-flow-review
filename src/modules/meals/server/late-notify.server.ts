/**
 * Confirmation to the meals group after a late meal update (the owner 2.12.2026: "הבוט צריך לענות בוואטסאפ כשהיה עדכון").
 * One short Hebrew text per late add and per late cancel, through the existing WhatsApp queue (meal_wa_jobs, idem ntf:…) and the notify module's
 * switches. Never the restaurant: no PDF, fax or mail, and the target is the meals group (meal_auto_settings.team_chat), not the restaurant chat.
 * Nothing is queued when the notify module is off, the plant switch or the server switch is off, or no group is set; the caller shows a quiet note.
 */
import type { Sql } from "@/lib/db";
import { fmtDate } from "@/lib/mes/rules/dates";
import { loadBook, makeT } from "@/lib/i18n/t";
import { ntfIdem } from "@/modules/notify/rules/notify";
import { notifyServerOn, plantSettings } from "@/modules/notify/server/notify.server";

export type GroupUpdate = "queued" | "no-target" | "off" | "";

/** the day's total, late lines included (one row per meal) */
export async function dayTotal(sql: Sql, plantId: string, day: string): Promise<number> {
  const r = (await sql<{ n: number }>`select count(*)::int as n from meal_orders where plant_id = ${plantId} and day = ${day}::date`)[0];
  return Number(r?.n ?? 0);
}

export async function queueMealsGroupUpdate(
  sql: Sql,
  o: { plantId: string; logId: string; action: "add" | "undo"; name: string; day: string; total: number },
  now = new Date(),
  env: Record<string, string | undefined> = process.env,
): Promise<GroupUpdate> {
  const mod = (await sql<{ enabled: boolean }>`select enabled from plant_modules where plant_id = ${o.plantId} and module_id = 'notify' limit 1`)[0];
  const s = await plantSettings(sql, o.plantId);
  if (!mod?.enabled || !s.enabled || !notifyServerOn(env)) return "off";
  const chat = ((await sql<{ team_chat: string }>`select team_chat from meal_auto_settings where plant_id = ${o.plantId}`)[0]?.team_chat ?? "").trim();
  if (!chat) return "no-target";
  await loadBook("he");
  const { t } = makeT("he");
  const body = t(o.action === "add" ? "ml.msgAdd" : "ml.msgUndo", { name: o.name, day: fmtDate(o.day), n: o.total });
  await sql`
    insert into meal_wa_jobs (id, plant_id, kind, chat, body, idem, dry_run, created_at)
    values (${crypto.randomUUID()}, ${o.plantId}, 'send_text', ${chat}, ${body}, ${ntfIdem(`mealslate:${o.logId}`)}, ${s.dryRun}, ${now.toISOString()}::timestamptz)
    on conflict (plant_id, idem) do nothing
  `;
  return "queued";
}
