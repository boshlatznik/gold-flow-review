/**
 * The plant's emergency WhatsApp, one place for every module (the owner 13.12.2026: "תייצר מקום אוניברסלי ... עם מספר חירום - זה יתפקד לכל
 * המודולים להתראות"). Set in ניהול → פרטי המפעל (plant_profile.recipients.alerts_whatsapp, rules/plant-profile.ts ALERT_WA).
 * Set at https://gold-mes.vercel.app/manage?tab=identity. A module that alerts the owner asks here first; its own older field (meals' owner chat) and the owner's member phone are only fallbacks.
 * Never a number in code.
 */
import type { Sql } from "@/lib/db";
import { ALERT_WA } from "@/lib/mes/rules/plant-profile";

/** the plant's emergency WhatsApp chats ("9725…@c.us"), in the order set; [] = none set */
export async function emergencyChats(sql: Sql, plantId: string): Promise<string[]> {
  const { loadPlantProfile } = await import("@/lib/mes/plant-profile.server");
  const p = await loadPlantProfile(sql, plantId);
  return (p.recipients[ALERT_WA] ?? []).map((n) => `${n}@c.us`);
}
