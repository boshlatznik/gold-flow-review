/**
 * שמירה וקריאה של מאפייני התחנה (הוראות עבודה) על פקע.
 *
 * • loadTraits: מסך המאפיינים (/traits) — מנהל וקדם־דפוס.
 * • jobInstructions: "הוראות לפקע" — כל עובד במפעל רואה את כל השלבים בניתוב (קריאה), ומה מותר לו לשנות.
 * • saveTraits: שמירת שלב. מנהל וקדם־דפוס — כל השדות; עובד שמורשה לתחנה — רק שדות "עובד יכול לשנות";
 *   ניסיון לשנות שדה אחר נחסם עם שם השדה. כל שינוי נרשם בתנועות הפקע (מה היה ← מה נהיה).
 *
 * השדות לכל שלב — של המפעל (api/trait-fields.ts), עם ברירת המחדל מהקוד (traits.ts).
 */
import { createServerFn } from "@tanstack/react-start";
import { traitsWithParent } from "@/lib/mes/api/inherit-traits";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { centerName, parseSpec } from "@/lib/mes/catalog";
import { parseStationNotes } from "@/lib/mes/note-ai";
import { applyTraits, editableKeys, seedTraits, type TraitFieldMap, KNIFE_CENTERS, withJobKnife } from "@/lib/mes/traits";
import { assertPartnerWo, MesError, parseAfter, requireMember, settle as settleWith, type Result } from "@/lib/mes/api/core";
import { applyPack, DIE_PACK_KEYS, dotKnifeAsk, fillJobDefaults, packAsk, packCopyAsk, packOfTraits, setDotKnife, type KnifeQuestion, type PackAsk, type PackCopyAsk, type PackScope } from "@/lib/mes/api/dot-defaults";
import { jobDot } from "@/lib/mes/api/dies";
import { captureSnap, writeMovement } from "@/lib/mes/api/movements";
import { plantTraitFields, traitAccess, type TraitAccess } from "@/lib/mes/api/trait-fields";
import { dotText } from "@/lib/mes/rules/dies";
import { jobPackHost } from "@/lib/mes/api/pack-host";
import { scrapLog } from "@/lib/mes/api/scrap-log";
import type { ScrapEntry } from "@/lib/mes/rules/scrap-log";

class TraitError extends MesError {}

function str(v: unknown, max = 200): string {
  return typeof v === "string" ? v.trim().slice(0, max) : "";
}

const settle = <T>(fn: () => Promise<T>) => settleWith(fn, "לא הצלחתי לטעון מאפיינים");

export type TraitView = {
  woNo: string;
  customer: string;
  itemCode: string;
  description: string;
  steps: { centerId: string; seq: number }[];
  values: Record<string, Record<string, string>>;
  notes: Record<string, string>;
  /** שאלות פתוחות ל־DOT: מידה סכין (ערכים שונים בפקעות) ואריזה (פקע בלי הוראות, אריזות שונות — ממי להעתיק) */
  asks: { knife: KnifeQuestion | null; pack: PackCopyAsk | null };
  /** השדות של המפעל לכל שלב */
  fields: TraitFieldMap;
  /** מה מותר לשנות בכל שלב (מפתחות שדות). ריק — צפייה בלבד */
  editable: Record<string, string[]>;
  /** מנהל / קדם־דפוס: רואה ועורך גם שלבים שלא בניתוב */
  all: boolean;
  /** פקע בלי תחנת אריזה: התחנה האחרונה, שמציגה גם את מאפייני האריזה (rules/pack-host.ts). אחרת "" */
  packHost: string;
  /** יומן הפחת: הפקע והפקעות שממנה הגיעה, מהחדש לישן (api/scrap-log.ts) */
  scraps: ScrapEntry[];
  /** פקע מאוחדת: הבנים שנבחר להם תהליך משלהם, והתחנות שלהם אחרי השטאנץ (בעלים 11.11: "להוסיף מאפיינים לבנים - אם נבחר עבורם תהליך מיוחד") */
  kids: { woId: string; woNo: string; description: string; route: string[] }[];
  /**
   * ערכים מהמערכת הישנה שאין להם שדה בחדשה (legacy:<תווית>) לכל תחנה. כרטיס הפקע מציג אותם, והעתקה מעבירה אותם הלאה —
   * לכן בעריכה הם מוצגים עם מחיקה (בעלים 15.12: "שאין מידע שמגיע בהעתקה ולא ניתן למחיקה")
   */
  legacy: Record<string, LegacyTrait[]>;
};

export type LegacyTrait = { key: string; label: string; value: string };

/** מפתח של ערך מהמערכת הישנה בלי שדה בחדשה (כמו LEGACY_TRAIT בכרטיס הפקע) */
const LEGACY = "legacy:";

/** הערכים מהמערכת הישנה שבכל תחנה (רק עם ערך) */
export function legacyTraits(saved: Record<string, Record<string, unknown>>): Record<string, LegacyTrait[]> {
  const out: Record<string, LegacyTrait[]> = {};
  for (const [centerId, values] of Object.entries(saved)) {
    if (!values || typeof values !== "object") continue;
    const list = Object.entries(values)
      .filter(([key, value]) => key.startsWith(LEGACY) && typeof value === "string" && value.trim())
      .map(([key, value]) => ({ key, label: key.slice(LEGACY.length), value: String(value) }));
    if (list.length) out[centerId] = list;
  }
  return out;
}

/**
 * פקע מאוחדת: השלבים שלה נגמרים בשטאנץ, והמשך התהליך (afterRoute) נשמר לבנים — ממשיכים את המספור כמו במסך התהליך
 * (1–6 באיחוד, 7 הדבקה, 8 ממתין למשלוח). ממתין למשלוח תמיד אחרון.
 */
export function withAfterRoute(steps: { centerId: string; seq: number }[], after: string[]): { centerId: string; seq: number }[] {
  if (!after.length) return steps;
  const own = steps.filter((s) => s.centerId !== "ship");
  const have = new Set(own.map((s) => s.centerId));
  let seq = own.reduce((max, s) => Math.max(max, s.seq), 0);
  const out = [...own];
  for (const centerId of after) {
    if (centerId === "ship" || have.has(centerId)) continue;
    have.add(centerId);
    out.push({ centerId, seq: ++seq });
  }
  out.push({ centerId: "ship", seq: ++seq });
  return out;
}

/** עובד בתחנה שמציגה את מאפייני האריזה: שדות האריזה שמותר לעובד לשנות — גם שלו, כמו בתחנת אריזה */
function withPackAccess(access: TraitAccess, host: string): TraitAccess {
  return host && access.centers.has(host) ? { all: access.all, centers: new Set([...access.centers, "pack"]) } : access;
}

function parseSaved(raw: string | null): Record<string, Record<string, string>> {
  try {
    const parsed = JSON.parse(raw || "{}") as unknown;
    if (parsed && typeof parsed === "object") return parsed as Record<string, Record<string, string>>;
  } catch {
    // מאפיינים פגומים — מתחילים מריק
  }
  return {};
}

async function readView(sql: Sql, plantId: string, woId: string, access: TraitAccess): Promise<TraitView> {
  // מה שידוע ל־DOT (מידה סכין, סוג קרטון, יח׳ בקרטון) ממלא פקע שחסר לה
  await fillJobDefaults(sql, plantId, woId);
  const rows = await sql<{
    wo_no: string;
    order_id: string;
    customer: string;
    item_code: string;
    description: string;
    spec: string;
    center_traits: string | null;
    station_notes: string | null;
    after_route: string | null;
  }>`
    select w.wo_no, w.order_id, w.after_route, o.customer, o.item_code, o.description, o.spec, o.center_traits, o.station_notes
    from work_orders w
    join orders o on o.id = w.order_id
    where w.id = ${woId} and w.plant_id = ${plantId}
  `;
  const wo = rows[0];
  if (!wo) throw new TraitError("הפקע לא נמצאה");
  const steps = await sql<{ center_id: string; seq: number }>`
    select center_id, seq from route_steps where work_order_id = ${woId} order by seq
  `;
  // בן של קומבינציה: מה שאין לו — מהאב
  const saved = parseSaved(await traitsWithParent(sql, woId, wo.center_traits));
  const notes: Record<string, string> = {};
  for (const note of parseStationNotes(wo.station_notes)) {
    notes[note.centerId] = notes[note.centerId] ? `${notes[note.centerId]}\n${note.text}` : note.text;
  }
  const fields = await plantTraitFields(sql, plantId);
  // בן שעוד ממתין לפיצול: אין לו שלבים, והתהליך שלו שמור בחלק של המאוחדת
  const asKid = steps.length
    ? null
    : (await sql<{ after_route: string }>`select after_route from wo_parts where child_wo_id = ${woId} limit 1`)[0];
  const route = withAfterRoute(steps.map((step) => ({ centerId: step.center_id, seq: Number(step.seq) })), parseAfter(asKid?.after_route ?? wo.after_route ?? ""));
  // מאוחדת: בן עם תהליך משלו (שונה מההמשך המשותף) מקבל מאפיינים לתחנות שלו
  const shared = JSON.stringify(parseAfter(wo.after_route ?? ""));
  const kidRows = await sql<{ child_wo_id: string; wo_no: string; description: string; after_route: string }>`
    select p.child_wo_id, k.wo_no, coalesce(nullif(o.description, ''), p.description) as description, p.after_route
    from wo_parts p
    join work_orders k on k.id = p.child_wo_id
    join orders o on o.id = p.order_id
    where p.parent_wo_id = ${woId} and k.status <> 'cancelled'
    order by k.wo_no
  `;
  const kids = kidRows
    .filter((k) => JSON.stringify(parseAfter(k.after_route)) !== shared)
    .map((k) => ({ woId: k.child_wo_id, woNo: k.wo_no, description: k.description, route: parseAfter(k.after_route).filter((id) => id !== "ship") }))
    .filter((k) => k.route.length > 0);
  const host = (await jobPackHost(sql, plantId, woId)).center;
  const editable: Record<string, string[]> = {};
  for (const [centerId, list] of Object.entries(fields)) editable[centerId] = editableKeys(list, centerId === "pack" ? withPackAccess(access, host) : access, centerId);
  const dot = jobDot(wo.center_traits, wo.spec);
  // השאלות — רק למי שיכול לענות עליהן (מידה סכין בשטאנץ, סוג קרטון באריזה)
  const asks = {
    knife: editable.die?.includes("knife") ? await dotKnifeAsk(sql, plantId, dot) : null,
    pack: editable.pack?.includes("carton") ? await packCopyAsk(sql, plantId, { dot, itemCode: wo.item_code, orderId: wo.order_id }, packOfTraits(saved as Record<string, Record<string, unknown>>)) : null,
  };
  return {
    asks,
    woNo: wo.wo_no,
    customer: wo.customer,
    itemCode: wo.item_code,
    description: wo.description,
    steps: route,
    values: seedTraits(parseSpec(wo.spec), saved, fields),
    notes,
    fields,
    editable,
    all: access.all,
    packHost: host,
    scraps: await scrapLog(sql, plantId, woId),
    kids,
    legacy: legacyTraits(saved as Record<string, Record<string, unknown>>),
  };
}

/** מסך המאפיינים (/traits): מנהל — כמו תמיד; וגם עובד קדם־דפוס */
export const loadTraits = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<TraitView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const access = traitAccess(member);
      if (!access.all) throw new TraitError("הפעולה שמורה למנהל או לקדם־דפוס");
      return readView(await getSql(), member.plantId, woId, access);
    });
  });

/** "הוראות לפקע": כל עובד במפעל רואה את כל הניתוב; editable — מה מותר לו לשנות בכל שלב */
export const jobInstructions = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<TraitView>> => {
    return settle(async () => {
      // ספק: רק פקע שעוברת אצלו
      const member = await requireMember(context.userId, { partner: true });
      await assertPartnerWo(member, woId);
      return readView(await getSql(), member.plantId, woId, traitAccess(member));
    });
  });

export const saveTraits = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = input && typeof input === "object" ? (input as Record<string, unknown>) : {};
    const values: Record<string, string> = {};
    if (o.values && typeof o.values === "object") {
      for (const [key, value] of Object.entries(o.values as Record<string, unknown>)) {
        values[key.slice(0, 40)] = str(value, 400);
      }
    }
    const packScope = o.packScope === "dot" || o.packScope === "job" ? (o.packScope as PackScope) : null;
    // ערכים מהמערכת הישנה (legacy:<תווית>) למחיקה — המפתח יכול להיות ארוך מ־40
    const drop = Array.isArray(o.drop) ? [...new Set(o.drop.filter((k): k is string => typeof k === "string" && k.startsWith(LEGACY)).map((k) => k.slice(0, 200)))].slice(0, 50) : [];
    return { woId: str(o.woId, 80), centerId: str(o.centerId, 40), values, packScope, drop };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ ask: PackAsk | null; note: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId, { partner: true });
      await assertPartnerWo(member, data.woId);
      const plantId = member.plantId;
      const sql = await getSql();
      const map = await plantTraitFields(sql, plantId);
      const fields = map[data.centerId] ?? [];
      if (!fields.length) throw new TraitError("אין מאפיינים לתחנה הזו");
      let access = traitAccess(member);
      if (data.centerId === "pack" && !access.all) access = withPackAccess(access, (await jobPackHost(sql, plantId, data.woId)).center);
      const allowed = new Set(editableKeys(fields, access, data.centerId));
      if (!allowed.size) throw new TraitError(`אין לך הרשאה לשנות הוראות ב${centerName(data.centerId)} — צפייה בלבד`);
      const rows = await sql<{ order_id: string; wo_no: string; item_code: string; spec: string; center_traits: string | null }>`
        select o.id as order_id, w.wo_no, o.item_code, o.spec, o.center_traits
        from work_orders w
        join orders o on o.id = w.order_id
        where w.id = ${data.woId} and w.plant_id = ${plantId}
      `;
      const order = rows[0];
      if (!order) throw new TraitError("הפקע לא נמצאה");
      const saved = parseSaved(order.center_traits);
      const current = seedTraits(parseSpec(order.spec), saved, map)[data.centerId] ?? {};
      // שדה שאסור לו לשנות: נשאר כמו שהוא; ניסיון לשנות אותו נחסם עם השם
      const blocked = fields.filter((f) => !allowed.has(f.key) && f.key in data.values && (data.values[f.key] ?? "") !== (current[f.key] ?? ""));
      if (blocked.length) throw new TraitError(`אין לך הרשאה לשנות: ${blocked.map((f) => f.label).join(", ")}`);
      const clean: Record<string, string> = {};
      for (const field of fields) clean[field.key] = allowed.has(field.key) ? (data.values[field.key] ?? current[field.key] ?? "") : (current[field.key] ?? "");
      const job = { dot: jobDot(order.center_traits, order.spec), itemCode: order.item_code, orderId: order.order_id, woNo: order.wo_no };
      // אריזה: סוג קרטון ויח׳ בקרטון לפי DOT — שינוי מול ברירת המחדל שואל (לכל ה־DOT / רק לפקע הזו)
      let note = "";
      if (data.centerId === "pack") {
        const prev = saved.pack ?? {};
        // נתוני המשטח — של המבלט, אלא אם נשמרו למק״ט (בעלים 16.11): רק מה ששונה עכשיו
        const layout = Object.fromEntries(
          DIE_PACK_KEYS.filter((key) => (clean[key] ?? "").trim() && (clean[key] ?? "").trim() !== String(prev[key] ?? "").trim()).map((key) => [key, (clean[key] ?? "").trim()]),
        );
        const next = { carton: (clean.carton ?? "").trim(), perCarton: (clean.perCarton ?? "").trim(), layout };
        const touched = Object.keys(layout).length > 0 || next.carton !== String(prev.carton ?? "").trim() || next.perCarton !== String(prev.perCarton ?? "").trim();
        if (touched && !data.packScope) {
          const ask = await packAsk(sql, plantId, job, next);
          if (ask) return { ask, note: "" };
        }
        if (touched) note = await applyPack(sql, plantId, job, next, data.packScope);
      }
      // ערכים שאין להם שדה בטופס (מהמערכת הישנה — legacy:…, או שדה שהוסר במסך הניהול) נשמרים כמו שהם, חוץ ממה שנמחק במפורש
      const dropped = (legacyTraits(saved as Record<string, Record<string, unknown>>)[data.centerId] ?? []).filter((item) => data.drop.includes(item.key));
      if (dropped.length && !access.all) throw new TraitError(`מחיקת מאפיין מהמערכת הישנה (${dropped.map((item) => item.label).join(", ")}) שמורה למנהל או לקדם־דפוס — מבקשים מהם למחוק`);
      const kept = Object.fromEntries(Object.entries(saved[data.centerId] ?? {}).filter(([key]) => !dropped.some((item) => item.key === key)));
      saved[data.centerId] = { ...kept, ...clean };
      // מידה סכין — ערך אחד בנייר ובשטאנץ (בעלים 16.11): מה שנשמר באחת נכתב בשתיהן
      if ((KNIFE_CENTERS as readonly string[]).includes(data.centerId) && "knife" in clean) Object.assign(saved, withJobKnife(saved, String(clean.knife ?? "").trim()));
      const spec = applyTraits(parseSpec(order.spec), data.centerId, clean, map);
      await sql`
        update orders
        set spec = ${JSON.stringify(spec)}, center_traits = ${JSON.stringify(saved)}
        where id = ${order.order_id}
      `;
      const changed = fields.filter((f) => (clean[f.key] ?? "") !== (current[f.key] ?? ""));
      if (changed.length || dropped.length) {
        const text = [...changed.map((f) => `${f.label}: ${current[f.key] || "—"} ← ${clean[f.key] || "—"}`), ...dropped.map((item) => `${item.label}: ${item.value} ← —`)].join(" · ");
        await writeMovement(plantId, data.woId, member.userId, "trait", `הוראות ${centerName(data.centerId)}: ${text}`.slice(0, 900), await captureSnap(plantId, data.woId, sql), sql);
      }
      // מידה סכין — אחת לכל DOT: ערך שנרשם כאן חל על כל הפקעות עם ה־DOT (ונשמר על המבלט). גם מהנייר — אותו נתון
      // (בעלים 16.11, 192628: "הפרמטר הזה זהה - אם מכניסים במקום אחד יופיע גם בשני - זה נתון שמחובר למאפייני מבלט - ממחסן המבלטים")
      if ((data.centerId === "die" || data.centerId === "paper") && allowed.has("knife") && clean.knife?.trim()) {
        const n = await setDotKnife(sql, plantId, job.dot, clean.knife);
        if (n) note = ` · מידה סכין עודכנה בעוד ${n} פקעות עם ${dotText(job.dot)}`;
      } else if (data.centerId === "die") {
        await fillJobDefaults(sql, plantId, data.woId);
      }
      // עבודה אצל ספקים: ההוראות של שלב "אצל ספק" הן השורה בהזמנה לספק — טיוטה מתעדכנת, אחרי אישור "שינוי בהזמנה"
      if (!member.trial && !member.partnerId) await (await import("@/lib/mes/ext-job-hook")).extJobSync(plantId, data.woId);
      return { ask: null, note };
    });
  });
