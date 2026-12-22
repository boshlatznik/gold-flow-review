/**
 * ברירות מחדל לפי DOT (המבלט הפיזי — אותה צורה):
 *
 * • סוג קרטון ויח׳ בקרטון — אחד לכל DOT (בלי קשר לנייר). הערך הראשון שנרשם הופך לברירת המחדל (ואם חסר —
 *   אריזה אחת בהיסטוריה של ה־DOT היא ברירת המחדל). שינוי שואל:
 *     – לכל ה־DOT: ברירת המחדל משתנה, וגם הפק״עות הפתוחות עם ה־DOT (פק״עות סגורות נשארות כמו שנארזו);
 *     – רק לפקע הזו: לקוח + מק״ט + פרטים של הפקע (rules/special-key.ts) מקבלים אריזה משלהם, ובפעמים הבאות נארזים כך בלי לשאול.
 *       מק״ט זהה עם לקוח אחר או פרטים אחרים — לפי ה־DOT (בעלים 16.11).
 *   אריזות שונות בהיסטוריה ואין ברירת מחדל: פקע חדשה בלי הוראות שואלת ממי להעתיק (מהאחרונה / מהרוב) — packCopyAsk.
 *   ההיסטוריה לא משתנה אחורה: פק״עות סגורות לא מקבלות אריזה ולא מחליפות אותה.
 * • מידה סכין — אחת לכל DOT. משלימים מההיסטוריה; ערכים שונים בהיסטוריה — שאלה פתוחה (במחסן המבלטים, בתחנת השטאנץ
 *   ובמאפייני השטאנץ) עד שעונים. ערך שנרשם בפק״ע, בתחנה או במחסן חל על כל הפק״עות עם ה־DOT.
 *
 * לא עושה: אריזת המאסטר לפי DOT ונייר (קרטונים במשטח, סימון) — master-pack.ts.
 */
import type { Sql } from "@/lib/db";
import { dotKey } from "@/lib/mes/rules/dies";
import { jobDot, jobDotKeys } from "./die-common";
import { dieRecordFor, planDieFill } from "./die-fill";
import { diesInMail } from "@/lib/mes/rules/dies";
import { absorbStationNotes } from "@/lib/mes/rules/station-notes";
import { parseStationNotes } from "@/lib/mes/note-ai";
import { dotText } from "@/lib/mes/rules/dies";
import { CENTER_TRAITS } from "@/lib/mes/traits";
import { specialKeyLabel, specialKeyOf, specialKeyText, type SpecialKey } from "@/lib/mes/rules/special-key";
import { keySign } from "./special-sign";

type Traits = Record<string, Record<string, unknown>>;
const parse = (raw: string | null): Traits => {
  try {
    const v = JSON.parse(raw || "{}") as unknown;
    return v && typeof v === "object" ? (v as Traits) : {};
  } catch {
    return {};
  }
};
const clean = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ");
/** יח׳ בקרטון משווים כמספר ("200 יח׳" = "200") */
const sameValue = (a: string, b: string, numeric: boolean) =>
  numeric ? a.replace(/[^\d.]/g, "") === b.replace(/[^\d.]/g, "") : a.toLowerCase() === b.toLowerCase();

/**
 * נתוני אריזה וסידור על משטח שהם נתוני המבלט, כמו סוג קרטון ויח׳ בקרטון — אלא אם נשמרו למק״ט (בעלים 16.11:
 * "נתוני אירוז וסידור על משטח הם חלק מנתוני המבלט - אלא אם נשמרו למקט ספציפי!"). נשמרים ב־dies.pack_layout
 * (ולמק״ט — item_pack.layout). קרטונים במשטח וסימון — לפי DOT ונייר, master-pack.ts.
 */
export const DIE_PACK_KEYS = ["perLayer", "layers", "units", "bundles", "type", "bundling", "pallet", "palletHeight"] as const;
const NUMERIC_KEYS = new Set(["perLayer", "layers", "units", "bundles"]);
const layoutLabel = (key: string) => CENTER_TRAITS.pack?.find((field) => field.key === key)?.label ?? key;
export type PackLayout = Record<string, string>;
/** נתוני המשטח של פקע (רק מה שמולא) */
export function layoutOfTraits(t: Traits): PackLayout {
  const out: PackLayout = {};
  for (const key of DIE_PACK_KEYS) {
    const v = clean(t.pack?.[key]);
    if (v) out[key] = v;
  }
  return out;
}
function parseLayout(raw: string | null | undefined): PackLayout {
  try {
    const v = JSON.parse(raw || "{}") as unknown;
    return v && typeof v === "object" ? layoutOfTraits({ pack: v as Record<string, unknown> }) : {};
  } catch {
    return {};
  }
}
/** השדות שמולאו בשניהם ושונים */
const layoutChanges = (next: PackLayout = {}, base: PackLayout = {}) =>
  DIE_PACK_KEYS.filter((key) => next[key] && base[key] && !sameValue(next[key]!, base[key]!, NUMERIC_KEYS.has(key)));

export type DotPack = { carton: string; perCarton: string; layout?: PackLayout };
export type PackSource = "item" | "dot" | "none";
/**
 * שינוי באריזה שצריך החלטה: לכל ה־DOT או רק לפקע הזו (חריג ללקוח + מק״ט + פרטים).
 * diff: השינויים בנתוני המשטח ("קרטונים בקומה: 8 → 10"); ריק כשהשתנו רק סוג הקרטון / יח׳ בקרטון
 */
export type PackAsk = { dot: string; itemCode: string; from: DotPack; to: DotPack; source: PackSource; diff: string; /** לקוח + מק״ט + פרטים — "רק לפקע הזו" נשמר להם */ itemLabel: string };
export type PackScope = "dot" | "job";

/** הספרות הארוכות במספר — לצמצום ב־SQL; ההתאמה המדויקת לפי dotKey */
function digitsOf(key: string): string {
  return (key.match(/\d+/g) ?? []).sort((a, b) => b.length - a.length)[0] ?? "";
}

type DieRecord = {
  id: string;
  dot: string;
  knife: string;
  knife_question: string | null;
  pack_carton: string;
  pack_per_carton: string;
  pack_auto: boolean;
  pack_layout: string | null;
};

async function dieByKey(sql: Sql, plantId: string, key: string): Promise<DieRecord | undefined> {
  return (await sql<DieRecord>`
    select id, dot, knife, knife_question, pack_carton, pack_per_carton, pack_auto, pack_layout from dies where plant_id = ${plantId} and dot_key = ${key}
  `)[0];
}

// ───────────────────────── אריזות שונות בהיסטוריה: פקע חדשה שואלת ממי להעתיק

/** אפשרות אריזה בהיסטוריה של DOT: כמה פקעות נארזו כך, והאחרונה שבהן */
export type PackOption = { carton: string; perCarton: string; jobs: { orderId: string; woNo: string; itemCode: string }[]; count: number; last: string; lastWoNo: string };
/**
 * הוראת אריזה של פקע: יח׳ בקרטון רק כשיש בו מספר, וסוג קרטון לא "לא" / "—".
 * טקסט ממלא מקום מהמערכת הישנה ("להכניס נתונים") — כמו בלי הוראות.
 */
const EMPTY_CARTON = new Set(["לא", "אין", "-", "—", "0"]);
export function packOfTraits(t: Traits): DotPack {
  const carton = clean(t.pack?.carton);
  const perCarton = clean(t.pack?.perCarton);
  return { carton: EMPTY_CARTON.has(carton) ? "" : carton, perCarton: /[0-9]/.test(perCarton) ? perCarton : "" };
}
const packKey = (p: DotPack) => `${p.carton.toLowerCase()}|${p.perCarton.replace(/[^\d.]/g, "")}`;
type PackJob = { id: string; item_code: string; customer: string; details: string; center_traits: string | null; wo_no: string | null; at: string | null; open?: boolean };
/** האריזות השונות בפקעות של DOT (בלי לקוח + מק״ט + פרטים עם אריזה משלהם ובלי פקעות בלי הוראות), מהחדשה לישנה */
function packOptions(jobs: PackJob[], exceptions: Set<string>): PackOption[] {
  const by = new Map<string, PackOption>();
  for (const j of jobs) {
    if (exceptions.has(specialKeyText(specialKeyOf(j)))) continue;
    const t = parse(j.center_traits);
    const pack = packOfTraits(t);
    if (!pack.carton && !pack.perCarton) continue;
    const k = packKey(pack);
    const o = by.get(k) ?? { ...pack, jobs: [], count: 0, last: "", lastWoNo: "" };
    o.count += 1;
    if (o.jobs.length < 500) o.jobs.push({ orderId: j.id, woNo: j.wo_no ?? "", itemCode: j.item_code });
    const at = j.at ?? "";
    if (at > o.last) {
      o.last = at;
      o.lastWoNo = j.wo_no ?? "";
    }
    by.set(k, o);
  }
  return [...by.values()].sort((a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : b.count - a.count)).map((o) => ({ ...o, last: o.last.slice(0, 10) }));
}
/** לקוח + מק״ט + פרטים שנשמרה להם אריזה משלהם ("רק לפקע הזו") — rules/special-key.ts */
async function itemExceptions(sql: Sql, plantId: string): Promise<Set<string>> {
  return new Set((await sql<{ customer: string; item_code: string; details: string }>`select customer, item_code, details from item_pack where plant_id = ${plantId}`).map((r) => specialKeyText(specialKeyOf(r))));
}
/** המפתח של ההזמנה: לקוח + מק״ט + פרטים */
async function orderKey(sql: Sql, plantId: string, orderId: string): Promise<SpecialKey> {
  const row = (await sql<{ customer: string; item_code: string; details: string }>`select customer, item_code, details from orders where id = ${orderId} and plant_id = ${plantId}`)[0];
  return specialKeyOf(row ?? {});
}
async function ownPack(sql: Sql, plantId: string, key: SpecialKey) {
  return (await sql<{ carton: string; per_carton: string; layout: string }>`
    select carton, per_carton, layout from item_pack where plant_id = ${plantId} and customer = ${key.customer} and item_code = ${key.itemCode} and details = ${key.details}
  `)[0];
}

async function ensureDie(sql: Sql, plantId: string, dot: string, key: string): Promise<DieRecord> {
  const found = await dieByKey(sql, plantId, key);
  if (found) return found;
  await sql`insert into dies (id, plant_id, dot, dot_key) values (${crypto.randomUUID()}, ${plantId}, ${dot}, ${key}) on conflict (plant_id, dot_key) do nothing`;
  return (await dieByKey(sql, plantId, key))!;
}

/** הפק״עות (ההזמנות) עם ה־DOT הזה: כל כתיב של אותו מבלט */
async function ordersOfKey(sql: Sql, plantId: string, key: string) {
  const digits = digitsOf(key);
  const like = `%${(digits.length >= 3 ? digits : key).replace(/[%_\\]/g, "")}%`;
  const rows = await sql<{ id: string; item_code: string; customer: string; details: string; center_traits: string | null; spec: string | null; open: boolean; at: string | null; wo_no: string | null }>`
    select o.id, o.item_code, o.customer, o.details, o.center_traits, o.spec,
           (select w.wo_no from work_orders w where w.order_id = o.id order by w.created_at desc limit 1) as wo_no,
           exists (select 1 from work_orders w where w.order_id = o.id and w.status in ('draft', 'released', 'held')) as open,
           (select max(w.created_at)::text from work_orders w where w.order_id = o.id) as at
    from orders o
    where o.plant_id = ${plantId} and (o.center_traits ilike ${like} or o.spec ilike ${like})
  `;
  return rows.filter((r) => dotKey(jobDot(r.center_traits, r.spec)) === key);
}

async function updateTraits(sql: Sql, plantId: string, changed: { id: string; traits: string }[]) {
  for (let i = 0; i < changed.length; i += 500) {
    await sql`
      update orders o set center_traits = x.traits
      from jsonb_to_recordset(${JSON.stringify(changed.slice(i, i + 500))}::jsonb) as x(id text, traits text)
      where o.id = x.id and o.plant_id = ${plantId}
    `;
  }
}

// ───────────────────────── סוג קרטון ויח׳ בקרטון

/** ברירת המחדל לפק״ע: חריג המק״ט, אחרת ה־DOT (ואם ל־DOT עוד אין — מהפק״ע האחרונה עם ה־DOT, ונשמר על ה־DOT) */
export async function dotPackDefault(sql: Sql, plantId: string, job: { dot: string; itemCode: string; orderId: string }): Promise<{ pack: DotPack; source: PackSource }> {
  const own = await ownPack(sql, plantId, await orderKey(sql, plantId, job.orderId));
  const key = dotKey(job.dot);
  const die = key ? await dieByKey(sql, plantId, key) : undefined;
  // נתוני המשטח: של המבלט, ומה שנשמר למק״ט גובר
  const layout = { ...(key ? await dieLayout(sql, plantId, { dot: job.dot, orderId: job.orderId }, key, die) : {}), ...(own ? parseLayout(own.layout) : {}) };
  if (own) return { pack: { carton: own.carton, perCarton: own.per_carton, layout }, source: "item" };
  if (!key) return { pack: { carton: "", perCarton: "", layout }, source: "none" };
  if (die && (die.pack_carton || die.pack_per_carton)) return { pack: { carton: die.pack_carton, perCarton: die.pack_per_carton, layout }, source: "dot" };
  // השלמה מההיסטוריה (בלי לקוח + מק״ט + פרטים עם אריזה משלהם): אריזה אחת — ברירת המחדל; כמה שונות — לא בוחרים לבד:
  // פקע חדשה שואלת ממי להעתיק (packCopyAsk)
  const options = await historyOptions(sql, plantId, key, job.orderId);
  if (options.length !== 1) return { pack: { carton: "", perCarton: "", layout }, source: "none" };
  const rec = await ensureDie(sql, plantId, job.dot, key);
  const pack = { carton: options[0]!.carton, perCarton: options[0]!.perCarton };
  await sql`update dies set pack_carton = ${pack.carton}, pack_per_carton = ${pack.perCarton}, pack_auto = true, updated_at = now() where id = ${rec.id} and plant_id = ${plantId}`;
  return { pack: { ...pack, layout }, source: "dot" };
}

/**
 * נתוני המשטח של המבלט. מבלט שעוד לא הושלם (pack_layout ריק) — פעם אחת מההיסטוריה: שדה שבפקעות האחרות עם ה־DOT
 * (בלי לקוח + מק״ט + פרטים עם אריזה משלהם) יש לו ערך אחד נשמר על המבלט; כמה ערכים שונים — נשאר ריק עד שמקלידים
 */
async function dieLayout(sql: Sql, plantId: string, job: { dot: string; orderId: string }, key: string, die: DieRecord | undefined): Promise<PackLayout> {
  if (die && die.pack_layout !== null) return parseLayout(die.pack_layout);
  const exceptions = await itemExceptions(sql, plantId);
  const seen = new Map<string, Map<string, string>>();
  for (const r of await ordersOfKey(sql, plantId, key)) {
    if (r.id === job.orderId || exceptions.has(specialKeyText(specialKeyOf(r)))) continue;
    for (const [field, v] of Object.entries(layoutOfTraits(parse(r.center_traits)))) {
      const values = seen.get(field) ?? new Map<string, string>();
      values.set(NUMERIC_KEYS.has(field) ? v.replace(/[^\d.]/g, "") : v.toLowerCase(), v);
      seen.set(field, values);
    }
  }
  const layout: PackLayout = {};
  for (const [field, values] of seen) if (values.size === 1) layout[field] = [...values.values()][0]!;
  // אין רשומת מבלט ואין מה לשמור: לא פותחים מבלט בשביל זה
  if (!die && !Object.keys(layout).length) return layout;
  const rec = die ?? (await ensureDie(sql, plantId, job.dot, key));
  await sql`update dies set pack_layout = ${JSON.stringify(layout)}, updated_at = now() where id = ${rec.id} and plant_id = ${plantId}`;
  return layout;
}

/** האריזות השונות בפקעות האחרות עם ה־DOT (בלי לקוח + מק״ט + פרטים עם אריזה משלהם) */
async function historyOptions(sql: Sql, plantId: string, key: string, orderId: string): Promise<PackOption[]> {
  return packOptions(
    (await ordersOfKey(sql, plantId, key)).filter((r) => r.id !== orderId),
    await itemExceptions(sql, plantId),
  );
}

/** אפשרות להעתקה: sameItem — המק״ט של הפקע כבר נארז כך (רמז חזק) */
export type PackCopyOption = PackOption & { sameItem: boolean };
/** פקע בלי הוראות אריזה, ובהיסטוריה של ה־DOT אריזות שונות: ממי להעתיק — מהאחרונה, מהרוב, או אחרת */
export type PackCopyAsk = { dot: string; itemCode: string; latest: PackCopyOption; majority: PackCopyOption; options: PackCopyOption[] };

/**
 * שאלת ההעתקה לפקע: רק כשאין לה סוג קרטון ויח׳ בקרטון, למק״ט אין אריזה משלו, ל־DOT אין ברירת מחדל,
 * ובפקעות האחרות עם ה־DOT יש יותר מאריזה אחת. לא כותב כלום — ההיסטוריה נשארת כמו שהיא.
 */
export async function packCopyAsk(sql: Sql, plantId: string, job: { dot: string; itemCode: string; orderId: string }, have: DotPack): Promise<PackCopyAsk | null> {
  if (have.carton || have.perCarton) return null;
  const key = dotKey(job.dot);
  if (!key) return null;
  if (await ownPack(sql, plantId, await orderKey(sql, plantId, job.orderId))) return null;
  const die = await dieByKey(sql, plantId, key);
  if (die && (die.pack_carton || die.pack_per_carton)) return null;
  const all = await historyOptions(sql, plantId, key, job.orderId);
  if (all.length < 2) return null;
  const options = all.map((o) => ({ ...o, sameItem: o.jobs.some((j) => j.itemCode === job.itemCode), jobs: o.jobs.slice(0, 6) }));
  const majority = [...options].sort((a, b) => b.count - a.count || (a.last < b.last ? 1 : -1))[0]!;
  return { dot: job.dot, itemCode: job.itemCode, latest: options[0]!, majority, options };
}

const cartonDiffers = (next: DotPack, base: DotPack) =>
  (Boolean(next.carton) && Boolean(base.carton) && !sameValue(next.carton, base.carton, false)) ||
  (Boolean(next.perCarton) && Boolean(base.perCarton) && !sameValue(next.perCarton, base.perCarton, true));
const differs = (next: DotPack, base: DotPack) => cartonDiffers(next, base) || layoutChanges(next.layout, base.layout).length > 0;

/**
 * שינוי שצריך החלטה (לכל ה־DOT / רק לפקע הזו), או null כשאין מה לשאול.
 * next.layout — רק שדות המשטח ששונו עכשיו: ערך ישן בפקע ששונה מהמבלט לא עוצר (גם לא בשער ההדבקה / האריזה)
 */
export async function packAsk(sql: Sql, plantId: string, job: { dot: string; itemCode: string; orderId: string }, next: DotPack): Promise<PackAsk | null> {
  if (!dotKey(job.dot) && !next.carton && !next.perCarton && !Object.keys(next.layout ?? {}).length) return null;
  const def = await dotPackDefault(sql, plantId, job);
  if (!differs(next, def.pack)) return null;
  const from = def.pack.layout ?? {};
  const diff = layoutChanges(next.layout, from).map((key) => `${layoutLabel(key)}: ${from[key]} → ${next.layout![key]}`).join(" · ");
  return {
    dot: job.dot,
    itemCode: job.itemCode,
    from: def.pack,
    to: { carton: next.carton || def.pack.carton, perCarton: next.perCarton || def.pack.perCarton, layout: { ...from, ...(next.layout ?? {}) } },
    source: def.source === "item" ? "item" : "dot",
    diff,
    itemLabel: specialKeyLabel(await orderKey(sql, plantId, job.orderId)),
  };
}

/**
 * רישום אריזת פק״ע ברמת ה־DOT: סוג קרטון / יח׳ בקרטון ונתוני המשטח (next.layout — רק מה ששונה). הפק״ע עצמה נשמרת אצל מי שקורא.
 * בלי ברירת מחדל — הערך הופך לברירת המחדל של ה־DOT (שדה משטח שאין למבלט — נשמר עליו). שינוי: scope="dot" — ל־DOT ולפק״עות הפתוחות;
 * "job" — חריג ללקוח + מק״ט + פרטים. מחזיר תיאור קצר לתנועה.
 */
export async function applyPack(
  sql: Sql,
  plantId: string,
  job: { dot: string; itemCode: string; orderId: string; woNo: string },
  next: DotPack,
  scope: PackScope | null,
): Promise<string> {
  const key = dotKey(job.dot);
  const nextLayout = layoutOfTraits({ pack: next.layout ?? {} });
  if (!next.carton && !next.perCarton && !Object.keys(nextLayout).length) return "";
  const def = await dotPackDefault(sql, plantId, job);
  const merged = { carton: next.carton || def.pack.carton, perCarton: next.perCarton || def.pack.perCarton };
  if (!differs({ ...next, layout: nextLayout }, def.pack)) {
    let note = "";
    // אריזות שונות בהיסטוריה: הפקע נשמרת עם האריזה שלה, ה־DOT נשאר בלי ברירת מחדל (פקע חדשה תשאל שוב ממי להעתיק)
    if (def.source === "none" && key && (next.carton || next.perCarton) && (await historyOptions(sql, plantId, key, job.orderId)).length <= 1) {
      const rec = await ensureDie(sql, plantId, job.dot, key);
      await sql`update dies set pack_carton = ${merged.carton}, pack_per_carton = ${merged.perCarton}, pack_auto = false, updated_at = now() where id = ${rec.id} and plant_id = ${plantId}`;
      note += ` · נקבע כאריזת ${dotText(job.dot)}`;
    }
    // נתוני משטח שאין עדיין למבלט (ולא למק״ט): נשמרים על המבלט — מק״ט אחר עם אותו DOT יקבל אותם
    const fresh = Object.keys(nextLayout).filter((field) => !def.pack.layout?.[field]);
    if (key && fresh.length) {
      const rec = await ensureDie(sql, plantId, job.dot, key);
      const own = parseLayout(rec.pack_layout);
      for (const field of fresh) own[field] = nextLayout[field]!;
      await sql`update dies set pack_layout = ${JSON.stringify(own)}, updated_at = now() where id = ${rec.id} and plant_id = ${plantId}`;
      note += ` · ${fresh.map(layoutLabel).join(", ")} נשמרו על ${dotText(job.dot)}`;
    }
    return note;
  }
  if (!scope) throw new Error("packScope required");
  const own = await orderKey(sql, plantId, job.orderId);
  if (scope === "job") {
    await sql`
      insert into item_pack (plant_id, customer, item_code, details, carton, per_carton, wo_no, layout)
      values (${plantId}, ${own.customer}, ${own.itemCode}, ${own.details}, ${merged.carton}, ${merged.perCarton}, ${job.woNo}, ${JSON.stringify(nextLayout)})
      on conflict (plant_id, customer, item_code, details) do update set carton = excluded.carton, per_carton = excluded.per_carton, wo_no = excluded.wo_no,
        layout = (coalesce(nullif(item_pack.layout, ''), '{}')::jsonb || excluded.layout::jsonb)::text, set_at = now()
    `;
    return ` · רק לפקע הזו: ${specialKeyLabel(own)} — נארז כך גם בפעמים הבאות (אריזת ${dotText(job.dot || "—")} לא השתנתה)`;
  }
  // לכל ה־DOT: ברירת המחדל + הפק״עות הפתוחות (בלי לקוח + מק״ט + פרטים עם אריזה משלהם). המפתח של הפקע הזו חוזר לאריזת ה־DOT
  if (!key) return "";
  const rec = await ensureDie(sql, plantId, job.dot, key);
  const dieOwn = { ...parseLayout(rec.pack_layout), ...nextLayout };
  await sql`update dies set pack_carton = ${merged.carton}, pack_per_carton = ${merged.perCarton}, pack_layout = ${JSON.stringify(dieOwn)}, pack_auto = false, updated_at = now() where id = ${rec.id} and plant_id = ${plantId}`;
  await sql`delete from item_pack where plant_id = ${plantId} and customer = ${own.customer} and item_code = ${own.itemCode} and details = ${own.details}`;
  const exceptions = await itemExceptions(sql, plantId);
  const changed: { id: string; traits: string }[] = [];
  for (const r of await ordersOfKey(sql, plantId, key)) {
    if (r.id === job.orderId || !r.open || exceptions.has(specialKeyText(specialKeyOf(r)))) continue;
    const t = parse(r.center_traits);
    const pack = { ...(t.pack ?? {}), ...(merged.carton || merged.perCarton ? { carton: merged.carton, perCarton: merged.perCarton } : {}), ...nextLayout };
    const out = JSON.stringify({ ...t, pack });
    if (out !== r.center_traits) changed.push({ id: r.id, traits: out });
  }
  await updateTraits(sql, plantId, changed);
  return ` · לכל ${dotText(job.dot)}: ברירת המחדל${changed.length ? ` ו־${changed.length} פקעות פתוחות` : ""} עודכנו`;
}

// ───────────────────────── מידה סכין

export type KnifeQuestion = { value: string; jobs: string[]; last: string }[];
export function parseKnifeQuestion(raw: string | null): KnifeQuestion | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    return Array.isArray(v) && v.length > 1 ? (v as KnifeQuestion) : null;
  } catch {
    return null;
  }
}

/**
 * שאלת מידה סכין ל־DOT של פקע (תחנת השטאנץ, מאפייני השטאנץ): למבלט אין מידה, ובפקעות עם ה־DOT יש כמה ערכים שונים.
 * ערך אחד בהיסטוריה — נשמר על המבלט (כמו במחסן) ואין שאלה. לא משנה פקעות.
 */
export async function dotKnifeAsk(sql: Sql, plantId: string, dot: string): Promise<KnifeQuestion | null> {
  const key = dotKey(dot);
  if (!key) return null;
  const die = await dieByKey(sql, plantId, key);
  if (die && clean(die.knife)) return null;
  const values = new Map<string, { value: string; jobs: string[]; last: string }>();
  for (const r of await ordersOfKey(sql, plantId, key)) {
    const knife = clean(parse(r.center_traits).die?.knife);
    if (!knife) continue;
    const v = values.get(knife.toLowerCase()) ?? { value: knife, jobs: [], last: "" };
    if (r.wo_no && v.jobs.length < 5) v.jobs.push(r.wo_no);
    const at = (r.at ?? "").slice(0, 10);
    if (at > v.last) v.last = at;
    values.set(knife.toLowerCase(), v);
  }
  if (!values.size) return null;
  const rec = await ensureDie(sql, plantId, dot, key);
  if (values.size === 1) {
    await sql`update dies set knife = ${[...values.values()][0]!.value}, knife_question = null, updated_at = now() where id = ${rec.id} and plant_id = ${plantId}`;
    return null;
  }
  const question = [...values.values()].sort((a, b) => (a.last < b.last ? 1 : -1));
  if (JSON.stringify(question) !== rec.knife_question) await sql`update dies set knife_question = ${JSON.stringify(question)}, updated_at = now() where id = ${rec.id} and plant_id = ${plantId}`;
  return question;
}

/** מידה סכין חדשה ל־DOT: ערך אחד לפקע, בנייר ובשטאנץ (בעלים 16.11: "מידה סכין הוא פרמטר זהה מתחנת הנייר") */
function withKnife(t: Traits, knife: string): Traits {
  return { ...t, die: { ...(t.die ?? {}), knife }, paper: { ...(t.paper ?? {}), knife } };
}

/** מידה סכין ל־DOT: נשמרת על המבלט, השאלה נסגרת, וכל הפק״עות עם ה־DOT מקבלות אותה */
export async function setDotKnife(sql: Sql, plantId: string, dot: string, value: string): Promise<number> {
  const key = dotKey(dot);
  const knife = clean(value);
  if (!key || !knife) return 0;
  const rec = await ensureDie(sql, plantId, dot, key);
  await sql`update dies set knife = ${knife}, knife_question = null, updated_at = now() where id = ${rec.id} and plant_id = ${plantId}`;
  const changed: { id: string; traits: string }[] = [];
  for (const r of await ordersOfKey(sql, plantId, key)) {
    const t = parse(r.center_traits);
    if (clean(t.die?.knife) === knife) continue;
    changed.push({ id: r.id, traits: JSON.stringify(withKnife(t, knife)) });
  }
  await updateTraits(sql, plantId, changed);
  return changed.length;
}

/**
 * השלמת מידה סכין מכל ההיסטוריה (מחסן המבלטים): ערך אחד — נשמר על המבלט ועובר לכל הפק״עות;
 * כמה ערכים שונים — שאלה פתוחה עד שעונים. מבלט עם מידה — פק״עות חסרות / שונות מקבלות אותה.
 */
export async function syncDieKnives(sql: Sql, plantId: string): Promise<void> {
  const dies = await sql<{ id: string; dot: string; dot_key: string; knife: string; knife_question: string | null }>`
    select id, dot, dot_key, knife, knife_question from dies where plant_id = ${plantId}
  `;
  const byKey = new Map(dies.map((d) => [d.dot_key, d]));
  const orders = await sql<{ id: string; center_traits: string | null; spec: string | null; wo_no: string | null; at: string | null }>`
    select o.id, o.center_traits, o.spec,
           (select w.wo_no from work_orders w where w.order_id = o.id order by w.created_at desc limit 1) as wo_no,
           (select max(w.created_at)::text from work_orders w where w.order_id = o.id) as at
    from orders o where o.plant_id = ${plantId} and coalesce(o.center_traits, '') like '%"die"%'
  `;
  const groups = new Map<string, { id: string; t: Traits; raw: string | null; knife: string; woNo: string; at: string }[]>();
  for (const o of orders) {
    const key = dotKey(jobDot(o.center_traits, o.spec));
    if (!key || !byKey.has(key)) continue;
    const t = parse(o.center_traits);
    const list = groups.get(key) ?? [];
    list.push({ id: o.id, t, raw: o.center_traits, knife: clean(t.die?.knife), woNo: o.wo_no ?? "", at: (o.at ?? "").slice(0, 10) });
    groups.set(key, list);
  }
  const changed: { id: string; traits: string }[] = [];
  for (const [key, list] of groups) {
    const die = byKey.get(key)!;
    let knife = clean(die.knife);
    if (!knife) {
      const values = new Map<string, { value: string; jobs: string[]; last: string }>();
      for (const j of list) {
        if (!j.knife) continue;
        const v = values.get(j.knife.toLowerCase()) ?? { value: j.knife, jobs: [], last: "" };
        if (j.woNo && v.jobs.length < 5) v.jobs.push(j.woNo);
        if (j.at > v.last) v.last = j.at;
        values.set(j.knife.toLowerCase(), v);
      }
      if (values.size === 1) {
        knife = [...values.values()][0]!.value;
        await sql`update dies set knife = ${knife}, knife_question = null, updated_at = now() where id = ${die.id}`;
      } else if (values.size > 1) {
        const question = JSON.stringify([...values.values()].sort((a, b) => (a.last < b.last ? 1 : -1)));
        if (question !== die.knife_question) await sql`update dies set knife_question = ${question}, updated_at = now() where id = ${die.id}`;
        continue;
      }
    }
    if (!knife) continue;
    for (const j of list) {
      if (j.knife === knife) continue;
      changed.push({ id: j.id, traits: JSON.stringify(withKnife(j.t, knife)) });
    }
  }
  await updateTraits(sql, plantId, changed);
}

/** פק״ע בלי מידה סכין / סוג קרטון / יח׳ בקרטון — מקבלת את מה שידוע ל־DOT (או למק״ט). בכניסה לתחנה ולמאפיינים */
export async function fillJobDefaults(sql: Sql, plantId: string, woId: string): Promise<void> {
  const row = (await sql<{ order_id: string; item_code: string; customer: string; description: string; details: string | null; center_traits: string | null; spec: string | null; station_notes: string | null; sign_hide: string; linked: string | null; has_die: boolean }>`
    select w.order_id, o.item_code, o.customer, o.description, o.details, o.center_traits, o.spec, o.station_notes, o.sign_hide, w.linked,
           exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'die') as has_die
    from work_orders w join orders o on o.id = w.order_id where w.id = ${woId} and w.plant_id = ${plantId}
  `)[0];
  if (!row) return;
  let dot = jobDot(row.center_traits, row.spec);
  let key = dotKey(dot);
  const t = parse(row.center_traits);
  let dirty = false;
  // אין DOT בהוראות, ויש שטאנץ: המבלט מהמק״ט / מהתיאור / מהפרטים ("מחיצה ל-12 סופגניות למגש - W9012") — רק כשבמחסן
  // נמצא מבלט אחד בדיוק (משתמש, 18.10.2026: "חיפוש המבלט צריך להיות אוטומטי בזמן ההעתקה מפעם קודמת")
  if (!key && row.has_die) {
    const found = new Map<string, Awaited<ReturnType<typeof dieRecordFor>>>();
    // גם אות + 4 ספרות (W9012, X3260 — מבלט) — כאן בטוח, כי מקבלים רק מבלט שקיים במחסן
    const loose = diesInMail(`${row.description ?? ""}
${row.details ?? ""}`, true).map(dotKey);
    for (const k of new Set([...jobDotKeys({ item_code: row.item_code, description: row.description, details: row.details }), ...loose])) {
      const rec = await dieRecordFor(sql, plantId, k);
      if (rec) found.set(rec.key, rec);
    }
    const only = found.size === 1 ? [...found.values()][0] : null;
    if (only) {
      dot = only.dot;
      key = only.key;
      t.die = { ...(t.die ?? {}), dot: only.dot };
      dirty = true;
    }
  }
  if (key && !clean(t.die?.knife)) {
    const die = await dieByKey(sql, plantId, key);
    if (die?.knife) {
      t.die = { ...(t.die ?? {}), knife: die.knife };
      dirty = true;
    }
  }
  // שטאנץ: מיקום המבלט / פירוק מהמחסן (גם בכתיב אחר של אותו מבלט), ומהפקע המקשרת / הקודמת עם אותו מבלט — רק שדות ריקים
  if (key && row.has_die) {
    const plan = await planDieFill(sql, plantId, woId, t.die ?? {}, key, row.linked ?? "");
    if (Object.keys(plan.set).length) {
      t.die = { ...(t.die ?? {}), ...plan.set };
      dirty = true;
    }
  }
  // תחנת הנייר: אותה מידה סכין (בעלים 5.11, פקע 1003327: "מידה סכין לא עבר בפקעות מהמערכת הישנה ... זה גם מגיע ממחסן המבלטים")
  if (!clean(t.paper?.knife) && clean(t.die?.knife)) {
    t.paper = { ...(t.paper ?? {}), knife: clean(t.die?.knife) };
    dirty = true;
  }
  // אריזה וסידור על משטח: שדות ריקים מקבלים את של המק״ט (אם נשמרו לו) או של המבלט (בעלים 16.11)
  const have = packOfTraits(t);
  const haveLayout = layoutOfTraits(t);
  if (!have.carton || !have.perCarton || DIE_PACK_KEYS.some((field) => !haveLayout[field])) {
    const def = await dotPackDefault(sql, plantId, { dot, itemCode: row.item_code, orderId: row.order_id });
    const pack = { ...(t.pack ?? {}) };
    if (def.source !== "none") {
      if (!have.carton && def.pack.carton) pack.carton = def.pack.carton;
      if (!have.perCarton && def.pack.perCarton) pack.perCarton = def.pack.perCarton;
    }
    for (const [field, v] of Object.entries(def.pack.layout ?? {})) if (!haveLayout[field]) pack[field] = v;
    if (JSON.stringify(pack) !== JSON.stringify(t.pack ?? {})) {
      t.pack = pack;
      dirty = true;
    }
  }
  // שילוט משטח מיוחד — של לקוח + מק״ט + פרטים (api/special-sign.ts): הזמנה חדשה עם מפתח שכבר נשמר לו שילוט מקבלת אותו
  const hide = await keySign(sql, plantId, specialKeyOf(row));
  if (hide !== (row.sign_hide ?? "")) await sql`update orders set sign_hide = ${hide} where id = ${row.order_id}`;
  // הערות לתחנה → "הערות מיוחדות" של אותה תחנה (rules/station-notes), והפס מתרוקן
  const notes = parseStationNotes(row.station_notes);
  if (notes.length) {
    const absorbed = absorbStationNotes(t as Record<string, Record<string, string>>, notes);
    await sql`update orders set center_traits = ${JSON.stringify(absorbed.changed ? absorbed.traits : t)}, station_notes = '[]' where id = ${row.order_id}`;
    return;
  }
  if (dirty) await sql`update orders set center_traits = ${JSON.stringify(t)} where id = ${row.order_id}`;
}


/**
 * אחרי העתקה מפקע (copy.ts): מה שמיוחד ללקוח + מק״ט + פרטים לא עובר לפקע עם מפתח אחר (בעלים 16.11: "כל שאר העבודות זה רק עבור דוט").
 * אריזה: למקור נשמרה אריזה משלו והמפתח של היעד שונה — סוג קרטון, יח׳ בקרטון ונתוני המשטח מתרוקנים, ובפתיחה מתמלאים
 * מהמפתח של היעד או מהמבלט (fillJobDefaults). שילוט: לפי המפתח של היעד. תווית המיכל ממילא נקראת לפי המפתח (box-api).
 */
export async function keepSpecialsToKey(sql: Sql, plantId: string, toOrderId: string, fromOrderId: string): Promise<void> {
  const to = await orderKey(sql, plantId, toOrderId);
  const from = await orderKey(sql, plantId, fromOrderId);
  if (specialKeyText(to) !== specialKeyText(from) && (await ownPack(sql, plantId, from))) {
    const row = (await sql<{ center_traits: string | null }>`select center_traits from orders where id = ${toOrderId} and plant_id = ${plantId}`)[0];
    const t = parse(row?.center_traits ?? null);
    const pack = { ...(t.pack ?? {}) };
    for (const field of ["carton", "perCarton", ...DIE_PACK_KEYS]) delete pack[field];
    await sql`update orders set center_traits = ${JSON.stringify({ ...t, pack })} where id = ${toOrderId} and plant_id = ${plantId}`;
  }
  await sql`update orders set sign_hide = ${await keySign(sql, plantId, to)} where id = ${toOrderId} and plant_id = ${plantId}`;
}

// ───────────────────────── אריזת DOT: מחסן המבלטים

/** פקעות פתוחות בלי הוראות אריזה (ולא מק״ט עם אריזה משלו) מקבלות את אריזת ה־DOT. פק״עות סגורות — לא נוגעים */
function fillOpenWithout(jobs: PackJob[], exceptions: Set<string>, def: DotPack, out: { id: string; traits: string }[]) {
  for (const j of jobs) {
    if (!j.open || exceptions.has(specialKeyText(specialKeyOf(j)))) continue;
    const t = parse(j.center_traits);
    const has = packOfTraits(t);
    if (has.carton || has.perCarton) continue;
    out.push({ id: j.id, traits: JSON.stringify({ ...t, pack: { ...(t.pack ?? {}), carton: def.carton, perCarton: def.perCarton } }) });
  }
}

/**
 * מחסן המבלטים: אריזת ה־DOT מול ההיסטוריה, בלי לשנות אף פקע. החלטה של אדם — נשארת.
 * בלי החלטה: אריזה אחת בהיסטוריה — ברירת המחדל; כמה שונות — אין ברירת מחדל (ברירת מחדל שהושלמה לבד נמחקת),
 * ופקע חדשה שואלת ממי להעתיק.
 */
export async function syncDiePacks(sql: Sql, plantId: string): Promise<void> {
  const dies = await sql<{ id: string; dot_key: string; pack_carton: string; pack_per_carton: string; pack_auto: boolean }>`
    select id, dot_key, pack_carton, pack_per_carton, pack_auto from dies where plant_id = ${plantId}
  `;
  const byKey = new Map(dies.map((d) => [d.dot_key, d]));
  const orders = await sql<{ id: string; item_code: string; customer: string; details: string; center_traits: string | null; spec: string | null; wo_no: string | null; at: string | null }>`
    select o.id, o.item_code, o.customer, o.details, o.center_traits, o.spec,
           (select w.wo_no from work_orders w where w.order_id = o.id order by w.created_at desc limit 1) as wo_no,
           (select max(w.created_at)::text from work_orders w where w.order_id = o.id) as at
    from orders o where o.plant_id = ${plantId} and coalesce(o.center_traits, '') like '%"die"%'
  `;
  const groups = new Map<string, PackJob[]>();
  for (const o of orders) {
    const key = dotKey(jobDot(o.center_traits, o.spec));
    if (!key || !byKey.has(key)) continue;
    const list = groups.get(key) ?? [];
    list.push(o);
    groups.set(key, list);
  }
  const exceptions = await itemExceptions(sql, plantId);
  for (const [key, jobs] of groups) {
    const die = byKey.get(key)!;
    const hasDefault = Boolean(die.pack_carton || die.pack_per_carton);
    if (hasDefault && !die.pack_auto) continue;
    const options = packOptions(jobs, exceptions);
    if (options.length > 1 && hasDefault) {
      await sql`update dies set pack_carton = '', pack_per_carton = '', pack_auto = false, updated_at = now() where id = ${die.id}`;
    } else if (options.length === 1) {
      const def = { carton: options[0]!.carton, perCarton: options[0]!.perCarton };
      if (die.pack_carton !== def.carton || die.pack_per_carton !== def.perCarton) {
        await sql`update dies set pack_carton = ${def.carton}, pack_per_carton = ${def.perCarton}, pack_auto = true, updated_at = now() where id = ${die.id}`;
      }
    }
  }
}

/** קביעה ידנית של אריזת ה־DOT (מחסן המבלטים): החלטה, ומשלימה פקעות פתוחות בלי הוראות. ההיסטוריה לא משתנה */
export async function setDotPack(sql: Sql, plantId: string, dieId: string, def: DotPack): Promise<void> {
  const die = (await sql<{ dot_key: string }>`select dot_key from dies where id = ${dieId} and plant_id = ${plantId}`)[0];
  if (!die) return;
  await sql`update dies set pack_carton = ${def.carton}, pack_per_carton = ${def.perCarton}, pack_auto = false, updated_at = now() where id = ${dieId}`;
  if (!def.carton && !def.perCarton) return;
  const changed: { id: string; traits: string }[] = [];
  fillOpenWithout(await ordersOfKey(sql, plantId, die.dot_key), await itemExceptions(sql, plantId), def, changed);
  await updateTraits(sql, plantId, changed);
}
