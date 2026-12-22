/**
 * הצעת שדות לתחנות במפעל חדש (אשף ההקמה, שלב "שדות לכל תחנה"; the owner 9.12).
 * • referencePlantId: מפעל הייחוס (אות הזהב) — GOLD_REFERENCE_PLANT_ID מההגדרות, אחרת הוותיק עם plants.edition = 'internal' כשהעמודה קיימת. אין מזהה בקוד.
 * • proposeStationFields: לכל תחנה שנשארה — השדות בפועל של מפעל הייחוס (trait_fields מעל ברירות המחדל שבקוד): תוויות, סוגים, אפשרויות, "עובד יכול לשנות", סדר.
 *   מעתיקה הגדרות בלבד: לא ערכים בפקעות, לא לקוחות, לא פנטונים / מבלטים. מפעל בלי ייחוס — ברירות המחדל שבקוד.
 * השמירה היא saveTraitFields הקיים, למפעל של המשתמש בלבד.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { plantStages } from "@/lib/mes/plant-stages";
import { definitionOf } from "@/lib/mes/rules/setup-fields";
import { fieldsFor, type TraitField } from "@/lib/mes/traits";
import { obj, requireMember, requireRole, settle, type Result } from "./core";
import { plantTraitFields } from "./trait-fields";

/** מפעל הייחוס: ההגדרה GOLD_REFERENCE_PLANT_ID קודם (מזהה שאינו מפעל = אין ייחוס); אחרת עמודת edition (migration 0343, אם כבר רצה) —
 *  המפעל הוותיק ביותר עם 'internal'; אחרת אין. release-1209: 0343 נותנת 'internal' לכל מפעל קיים, כך שבלי הסדר הזה ההגדרה לא נקראה לעולם. */
export async function referencePlantId(sql: Sql): Promise<string | null> {
  const configured = (process.env.GOLD_REFERENCE_PLANT_ID ?? "").trim();
  if (configured) {
    const found = await sql<{ id: string }>`select id from plants where id = ${configured} limit 1`;
    return found[0]?.id ?? null;
  }
  try {
    const rows = await sql<{ id: string }>`select id from plants where edition = 'internal' order by created_at limit 1`;
    return rows[0]?.id ?? null;
  } catch (e) {
    // העמודה עוד לא קיימת במסד: אין ייחוס
    if ((e as { code?: string })?.code !== "42703" && !/column .*edition.* does not exist/i.test(String((e as Error)?.message))) throw e;
    return null;
  }
}

export type ProposedStation = { centerId: string; name: string; fields: TraitField[] };
export type FieldsProposal = { source: "reference" | "defaults"; stations: ProposedStation[] };

/** ההצעה לתחנות הנתונות (שלבים של המפעל הנוכחי בלבד); לוגיקה בלי הרשאות, לבדיקות */
/** centerIds: null = every active station of the plant; a list = only those (unknown ids ignored) */
export async function proposalFor(sql: Sql, plantId: string, centerIds: string[] | null): Promise<FieldsProposal> {
  const stages = (await plantStages(plantId)).filter((s) => (centerIds ? centerIds.includes(s.id) : s.active));
  const refId = await referencePlantId(sql);
  const useRef = refId !== null && refId !== plantId;
  const map = useRef ? await plantTraitFields(sql, refId!) : fieldsFor({}, stages.map((s) => s.id));
  const defaults = fieldsFor({}, stages.map((s) => s.id));
  return {
    source: useRef ? "reference" : "defaults",
    // תחנה שאין למפעל הייחוס (שלב שנוסף שם בלבד לא רלוונטי כאן): ברירת המחדל שבקוד
    stations: stages.map((s) => ({ centerId: s.id, name: s.name, fields: (map[s.id] ?? defaults[s.id] ?? []).map(definitionOf) })),
  };
}

export const proposeStationFields = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const ids = Array.isArray(o.centerIds) ? o.centerIds.map((v) => String(v).slice(0, 40)).filter(Boolean).slice(0, 60) : null;
    return { centerIds: ids };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<FieldsProposal>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin", "production", "prepress");
      return proposalFor(await getSql(), member.plantId, data.centerIds);
    });
  });
