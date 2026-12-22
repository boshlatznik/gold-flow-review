/**
 * ניהול שדות המאפיינים לכל שלב (ניהול → שלבים → שדות מאפיינים), ומי רשאי לשנות מה.
 *
 * • plantTraitFields: השדות של המפעל לכל שלב — מה שנערך במסך (trait_fields), ולשאר ברירת המחדל מהקוד (traits.ts).
 * • traitAccess: מנהל וקדם־דפוס משנים הכל; עובד — רק בשלבים שיש לו בהם מכונה, ורק שדות "עובד יכול לשנות".
 * • listTraitFields / saveTraitFields / resetTraitFields: המסך — הוספה, הסרה, עריכה, סדר; חזרה לברירת המחדל.
 *   עריכה שמורה למנהל ייצור / אדמין / קדם דפוס (בעלים — תמיד; קדם דפוס מ־2.11.2026, לשונית השלבים). שדה שהוסר לא מוחק ערכים שכבר נשמרו בפקעות.
 * • traitStoreOptions: בחירה ממחסן הצבע (פנטונים) וממחסן המבלטים (DOT) — לכל מי שממלא הוראות.
 *
 * לא עושה: לא שומר ערכים של פקע (traits-api.ts).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { SPEC_FIELDS, type SpecKey } from "@/lib/mes/catalog";
import { plantStages } from "@/lib/mes/plant-stages";
import { bareDot, DIE_STATUS, dotKey, isDieStatus } from "@/lib/mes/rules/dies";
import { dieRecordFor } from "./die-fill";
import { pantoneLabel, parsePantones } from "@/lib/mes/rules/pantone";
import { hasRole } from "@/lib/mes/rules/roles";
import { CENTER_TRAITS, defaultFields, fieldsFor, type TraitControl, type TraitField, type TraitFieldMap, type TraitStore } from "@/lib/mes/traits";
import { MesError, obj, requireMember, requireRole, settle, str, type Member, type Result } from "./core";

const CONTROLS: TraitControl[] = ["text", "number", "combo", "store"];
const STORES: TraitStore[] = ["pantone", "die", "place"];
const MAX_FIELDS = 60;

type FieldRow = { center_id: string; key: string; label: string; control: string; options: string; store: string; worker_edit: boolean; spec: string };

function toField(r: FieldRow): TraitField {
  let options: string[] = [];
  try {
    const parsed = JSON.parse(r.options || "[]") as unknown;
    if (Array.isArray(parsed)) options = parsed.filter((o): o is string => typeof o === "string");
  } catch {
    options = [];
  }
  const control = (CONTROLS as string[]).includes(r.control) ? (r.control as TraitControl) : "text";
  return {
    key: r.key,
    label: r.label,
    control,
    ...(options.length ? { options } : {}),
    ...(r.spec && (SPEC_FIELDS as readonly string[]).includes(r.spec) ? { spec: r.spec as SpecKey } : {}),
    ...(control === "store" && (STORES as string[]).includes(r.store) ? { store: r.store as TraitStore } : {}),
    workerEdit: Boolean(r.worker_edit),
  };
}

/** השדות של המפעל לכל השלבים (כולל שלבים שנוספו במפעל — בלי ברירת מחדל, ריקים עד שמוסיפים) */
export async function plantTraitFields(sql: Sql, plantId: string): Promise<TraitFieldMap> {
  const layouts = await sql<{ center_id: string }>`select center_id from trait_layouts where plant_id = ${plantId}`;
  const rows = await sql<FieldRow>`
    select center_id, key, label, control, options, store, worker_edit, spec
    from trait_fields where plant_id = ${plantId} order by center_id, position, key
  `;
  const custom: TraitFieldMap = {};
  for (const l of layouts) custom[l.center_id] = [];
  for (const r of rows) if (custom[r.center_id]) custom[r.center_id]!.push(toField(r));
  const stages = (await plantStages(plantId)).map((s) => s.id);
  return fieldsFor(custom, stages);
}

export type TraitAccess = { all: boolean; centers: Set<string> };

/** מנהל — הכל; עובד עם מכונה בקדם־דפוס — הכל (רואה ועורך את כל הוראות העבודה); עובד — השלבים של המכונות שלו */
export function traitAccess(member: Member): TraitAccess {
  const centers = new Set(member.machines.map((m) => m.centerId));
  return { all: member.role === "manager" || centers.has("prepress"), centers };
}

export type TraitFieldsCenter = { centerId: string; name: string; custom: boolean; fields: TraitField[] };

export const listTraitFields = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<TraitFieldsCenter[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      // קדם דפוס — בלשונית השלבים (בעלים 2.11.2026)
      requireRole(member, "admin", "production", "prepress");
      const sql = await getSql();
      const map = await plantTraitFields(sql, member.plantId);
      const custom = new Set((await sql<{ center_id: string }>`select center_id from trait_layouts where plant_id = ${member.plantId}`).map((r) => r.center_id));
      const stages = await plantStages(member.plantId);
      return stages
        .filter((s) => s.active || custom.has(s.id))
        .map((s) => ({ centerId: s.id, name: s.name, custom: custom.has(s.id), fields: map[s.id] ?? [] }));
    });
  });

/** שדה מהמסך: תווית, סוג, אפשרויות (combo), מחסן (store), הרשאת עובד. מפתח קיים נשמר; שדה חדש מקבל מפתח */
function cleanFields(centerId: string, raw: unknown): TraitField[] {
  if (!Array.isArray(raw)) throw new MesError("רשימת השדות חסרה");
  if (raw.length > MAX_FIELDS) throw new MesError(`עד ${MAX_FIELDS} שדות לשלב`);
  const builtin = new Map((CENTER_TRAITS[centerId] ?? []).map((f) => [f.key, f]));
  const seenKeys = new Set<string>();
  const seenLabels = new Set<string>();
  return raw.map((item) => {
    const o = obj(item);
    const label = str(o.label, 60).replace(/\s+/g, " ");
    if (!label) throw new MesError("לכל שדה צריך שם");
    if (seenLabels.has(label)) throw new MesError(`השם "${label}" מופיע פעמיים`);
    seenLabels.add(label);
    const control = (CONTROLS as string[]).includes(String(o.control)) ? (o.control as TraitControl) : "text";
    const options = Array.isArray(o.options)
      ? [...new Set(o.options.map((x) => str(x, 80)).filter(Boolean))].slice(0, 80)
      : [];
    if (control === "combo" && !options.length) throw new MesError(`ל"${label}" (רשימה) צריך לפחות אפשרות אחת`);
    const store = (STORES as string[]).includes(String(o.store)) ? (o.store as TraitStore) : undefined;
    if (control === "store" && !store) throw new MesError(`ל"${label}" צריך לבחור מחסן`);
    let key = str(o.key, 40).replace(/[^\w:-]/g, "");
    if (!key || key.startsWith("legacy:")) key = `f_${crypto.randomUUID().replace(/-/g, "").slice(0, 8)}`;
    if (seenKeys.has(key)) throw new MesError(`השדה "${label}" מופיע פעמיים`);
    seenKeys.add(key);
    const spec = builtin.get(key)?.spec;
    return {
      key,
      label,
      control,
      ...(control === "combo" || options.length ? { options } : {}),
      ...(spec ? { spec } : {}),
      ...(control === "store" ? { store } : {}),
      workerEdit: o.workerEdit === true,
    };
  });
}

export const saveTraitFields = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { centerId: str(o.centerId, 40), fields: o.fields };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<TraitField[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin", "production", "prepress");
      if (!(await plantStages(member.plantId)).some((s) => s.id === data.centerId)) throw new MesError("השלב לא נמצא");
      const fields = cleanFields(data.centerId, data.fields);
      await withTransaction(async (tx) => {
        await tx`
          insert into trait_layouts (plant_id, center_id, updated_by) values (${member.plantId}, ${data.centerId}, ${member.userId})
          on conflict (plant_id, center_id) do update set updated_at = now(), updated_by = excluded.updated_by
        `;
        await tx`delete from trait_fields where plant_id = ${member.plantId} and center_id = ${data.centerId}`;
        let position = 0;
        for (const f of fields) {
          await tx`
            insert into trait_fields (plant_id, center_id, key, label, control, options, store, worker_edit, spec, position)
            values (${member.plantId}, ${data.centerId}, ${f.key}, ${f.label}, ${f.control}, ${JSON.stringify(f.options ?? [])},
                    ${f.store ?? ""}, ${Boolean(f.workerEdit)}, ${f.spec ?? ""}, ${position++})
          `;
        }
      });
      return fields;
    });
  });

/** חזרה לשדות של הקוד (ברירת המחדל). ערכים שנשמרו בפקעות לא נמחקים */
export const resetTraitFields = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ centerId: str(obj(input).centerId, 40) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<TraitField[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin", "production", "prepress");
      const sql = await getSql();
      await sql`delete from trait_fields where plant_id = ${member.plantId} and center_id = ${data.centerId}`;
      await sql`delete from trait_layouts where plant_id = ${member.plantId} and center_id = ${data.centerId}`;
      return defaultFields(data.centerId);
    });
  });

/** value — מה שנכנס לשדה; hint — מצב / יתרה / מיקום; place — מבלט: המיקום שלו במחסן (ממלא את "מיקום המבלט") */
export type StoreOption = { value: string; hint: string; place?: string };

/** מה שכבר בשדה: מה לא נמצא במחסן (missing), ולמה שנמצא — המצב והמיקום (known), להצגה בשורה אחת עם המספר */
async function checkInStore(sql: Sql, plantId: string, store: TraitStore, check: string[]): Promise<{ missing: string[]; known: Record<string, string>; located: string[] }> {
  if (!check.length || store === "place") return { missing: [], known: {}, located: [] };
  if (store === "pantone") {
    const rows = await sql<{ code: string; coated: string; balance_kg: number | null }>`select code, coated, balance_kg from pantones where plant_id = ${plantId}`;
    const have = new Map(rows.map((r) => [pantoneLabel(r), r.balance_kg === null ? "" : `${Number(r.balance_kg).toLocaleString("he-IL")} ק״ג במחסן`]));
    const known: Record<string, string> = {};
    const missing = check.filter((v) => {
      const label = parsePantones(v)[0]?.label;
      if (label && have.has(label)) known[v] = have.get(label)!;
      return !label || !have.has(label);
    });
    return { missing, known, located: [] };
  }
  // אותו מבלט גם בכתיב אחר (MY171593 ↔ 171593 מהקובץ): המצב והמיקום מהרשומה שיש בה מיקום
  const known: Record<string, string> = {};
  const missing: string[] = [];
  // נמצא ויש לו מיקום: אין מה לחפש (TraitInput)
  const located: string[] = [];
  for (const v of check) {
    const rec = await dieRecordFor(sql, plantId, dotKey(v));
    if (rec) {
      known[v] = dieHint(rec.status, rec.location);
      if (rec.location.trim()) located.push(v);
    } else missing.push(v);
  }
  return { missing, known, located };
}

/** "במלאי · O · אולם הדבקה" */
function dieHint(status: string, location: string): string {
  return [isDieStatus(status) ? DIE_STATUS[status] : status, location].filter(Boolean).join(" · ");
}

/**
 * חיפוש במחסן לשדה "בחירה ממחסן": פנטונים (קוד, יתרה בקילו), מבלטים (המספר כמו שהוא — בלי "DOT" שנכתב לפניו —
 * עם מצב ומיקום; לא כולל שנזרקו), או מיקומי מבלטים (האזורים מהמחסן / מהקובץ).
 * check: ערכים שכבר בשדה — מה מהם לא במחסן, ומה מצבם.
 */
export const traitStoreOptions = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      store: (STORES as string[]).includes(String(o.store)) ? (o.store as TraitStore) : ("pantone" as TraitStore),
      q: str(o.q, 40),
      check: Array.isArray(o.check) ? o.check.map((v) => str(v, 40)).filter(Boolean).slice(0, 20) : [],
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ options: StoreOption[]; missing: string[]; known: Record<string, string>; located: string[]; canAddInk: boolean; canAddDie: boolean }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const sql = await getSql();
      // מי שמוסיף למחסן הצבע: אותו כלל של savePantone (הוספה מעריכת ההוראות, בעלים 9.11)
      const canAddInk = data.store === "pantone" && member.role === "manager" && hasRole(member, "print", "prepress");
      // קליטת מבלט מהוראות העבודה (בעלים 10.11): אותו כלל של addDie
      const canAddDie = data.store === "die" && member.role === "manager" && hasRole(member, "production", "prepress");
      return { options: await storeSearch(sql, member.plantId, data.store, data.q), ...(await checkInStore(sql, member.plantId, data.store, data.check)), canAddInk, canAddDie };
    });
  });

async function storeSearch(sql: Sql, plantId: string, store: TraitStore, raw: string): Promise<StoreOption[]> {
  if (store === "place") return placeOptions(sql, plantId, raw);
  // כמו המפתח במחסן: אותיות גדולות, בלי רווחים ובלי "DOT" / "PMS" בהתחלה
  const q = store === "die" ? dotKey(raw) : raw.toUpperCase().replace(/^(PMS|PANTONE|P(?=\s*\d))\s*/, "").replace(/\s+/g, "");
  if (store === "pantone") {
    const rows = await sql<{ code: string; coated: string; balance_kg: number | null }>`
      select code, coated, balance_kg from pantones
      where plant_id = ${plantId} and (${q} = '' or upper(code || coated) like '%' || ${q} || '%')
      order by last_used_at desc nulls last, code limit 30
    `;
    return rows.map((r) => ({
      value: pantoneLabel({ code: r.code, coated: r.coated }),
      hint: r.balance_kg === null ? "" : `${Number(r.balance_kg).toLocaleString("he-IL")} ק״ג במחסן`,
    }));
  }
  const rows = await sql<{ dot: string; status: string; location: string }>`
    select dot, status, location from dies
    where plant_id = ${plantId} and status <> 'scrapped' and (${q} = '' or dot_key like '%' || ${q} || '%')
    order by dot limit 30
  `;
  const out: StoreOption[] = [];
  for (const r of rows) {
    // בלי מיקום ברשומה — אולי הוא רשום בכתיב אחר (171593 בקובץ ל־MY171593)
    const rec = r.location ? null : await dieRecordFor(sql, plantId, dotKey(r.dot));
    const location = r.location || rec?.location || "";
    out.push({ value: bareDot(r.dot), hint: dieHint(rec?.status ?? r.status, location), place: location });
  }
  return out;
}

/**
 * מיקומי מבלטים: האזורים ("אולם הדבקה", "ליד מיכאל", "מחסן חצים"...) והמיקומים המלאים ("O · אולם הדבקה") שבמחסן —
 * כל מה שנטען מקובץ המבלטים. אפשר גם להקליד מיקום חדש.
 */
async function placeOptions(sql: Sql, plantId: string, raw: string): Promise<StoreOption[]> {
  const rows = await sql<{ location: string; n: number }>`
    select location, count(*)::int as n from dies where plant_id = ${plantId} and status <> 'scrapped' and location <> '' group by location
  `;
  const areas = new Map<string, number>();
  for (const r of rows) {
    const area = r.location.split("·").pop()!.trim();
    if (area) areas.set(area, (areas.get(area) ?? 0) + Number(r.n));
  }
  const q = raw.trim().toLowerCase();
  const fits = (v: string) => !q || v.toLowerCase().includes(q);
  const out: StoreOption[] = [...areas]
    .filter(([area]) => fits(area))
    .sort((a, b) => b[1] - a[1])
    .map(([area, n]) => ({ value: area, hint: `${n.toLocaleString("he-IL")} מבלטים` }));
  if (q) {
    for (const r of rows) if (fits(r.location) && !areas.has(r.location)) out.push({ value: r.location, hint: `${Number(r.n).toLocaleString("he-IL")} מבלטים` });
  }
  return out.slice(0, 30);
}
