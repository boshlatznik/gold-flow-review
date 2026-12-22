/**
 * העתקה לפקע: איתור פקעות קודמות (אותו מק״ט / אותו מבלט / אותו לקוח), העתקה מהצעת מחיר ומפקע קיימת,
 * והמרת הכמות לגיליונות כשיש יותר מיח׳ אחת בגיליון. (פוצל מ־open.ts — בלי שינוי התנהגות)
 */
import { quoteJobCenters, quoteJobSpec, quoteJobTraits } from "@/lib/mes/rules/quote-job";
import { PREPRESS_SERIES } from "@/lib/mes/rules/legacy-prepress";
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { endAtShip, isCenterId, parseSpec, type OrderSpec } from "@/lib/mes/catalog";
import { calcQuote, readQuoteInput, type QuoteInput } from "@/lib/mes/quote";
import { parseRules } from "@/lib/mes/quote-rules";
import { activeRoute } from "@/lib/mes/plant-stages";
import { MesError, parseAfter, requireManager, requireMember, settle, str } from "./core";
import type { Result } from "./core";
import { itemMatch, sameItem } from "@/lib/mes/rules/item-key";
import { matchChildren } from "@/lib/mes/rules/child-match";
import { mergeParentTraits } from "./inherit-traits";
import { withoutRunState } from "@/lib/mes/rules/run-state";
import { likePattern } from "@/lib/mes/rules/text";
import { cutIndex, cutPassOf, splitIndex, splitPassOf } from "@/lib/mes/rules/rework";
import { sideOf as jobSide, TWO_SIDED } from "@/lib/mes/rules/two-sided";
import { jobDot, jobDotKeys } from "./dies";
import { keepSpecialsToKey } from "./dot-defaults";
import { dotKey } from "@/lib/mes/rules/dies";
import { SIDE_MARK } from "./side-b";
import { bareDot } from "@/lib/mes/rules/dies";

export type RepeatSource = {
  woId: string;
  jobNo: string;
  customer: string;
  itemCode: string;
  orderNo: string;
  description: string;
  perSheet: number;
  jobType: string;
  route: string[];
  /** פקע קומבינציה (C): הניתוב שלה נגמר בשטאנץ */
  combo: boolean;
  combCode: string;
  /** תאריך האספקה של הפקע */
  dueDate: string;
  /** בהצעה לפני הקלדה: למה היא למעלה — אותו מבלט / מק״ט / לקוח ותיאור / השאר */
  basis?: "dot" | "item" | "text" | "customer" | "other";
  /** למה הוצעה (כל הסיבות): "אותו לקוח · 861498 מהתיאור" */
  why?: string;
  /** מספר המבלט / כלי השטאנץ (DOT) */
  dot: string;
  /** "פרטים" (בישנה LOT) */
  details: string;
  /** "פרטים" של השורה בלבד (orders.lot) — לתצוגה. details למעלה כולל את תקציר ההזמנה, לזיהוי המבלט */
  lot: string;
  /** קומבינציה: המק״טים וה־DOT של החלקים שלה — גם הם "אותו מק״ט / אותו מבלט" (משתמש, 15.10.2026) */
  partItems?: string[];
  partDots?: string[];
};

/** DOT: מאפיין השטאנץ, ואם אין — מספר הכלי במפרט */
/** ה־DOT של הזמנה — אותו קורא כמו מחסן המבלטים */
export const dotOf = jobDot;

export const PRODUCT_SPEC = [
  "productKind",
  "lengthMm",
  "widthMm",
  "heightMm",
  "edition",
  "wastePct",
  "material",
  "gsm",
  "sheetW",
  "sheetL",
  "grain",
  "materialColor",
  "supplier",
  "materialSource",
  "materialNote",
  "colorsFace",
  "colorsBack",
  "pantones",
  "varnish",
  "foil",
  "foilNote",
  "lamination",
  "printNote",
  "die",
  "dieTool",
  "window",
  "windowType",
  "glue",
  "cut",
  "mount",
  "packUnits",
  "packBundles",
  "packType",
  "finishNote",
] as const satisfies readonly (keyof OrderSpec)[];

/** פקעות קודמות עם אותו DOT (כל כתיב, גם בתיאור או כמק״ט ישן). הספרות מצמצמות ב־SQL, ההתאמה המדויקת לפי dotKey */
export async function sameDot(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, key: string, exclude: string, limit: number): Promise<RepeatSource[]> {
  const digits = (key.match(/\d+/g) ?? []).sort((a, b) => b.length - a.length)[0] ?? "";
  if (digits.length < 3) return [];
  const rough = await copyJobs(sql, plantId, { q: "", item: "", dotLike: likePattern(digits), customer: "", exclude }, 300);
  return rough
    .filter((h) => dotKey(h.dot) === key || jobDotKeys({ item_code: h.itemCode, description: h.description, details: h.details }).includes(key) || (h.partDots ?? []).includes(key))
    .slice(0, limit);
}

export const findRepeats = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: orderId, context }): Promise<Result<RepeatSource[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const itemCode = (await sql<{ item_code: string }>`select item_code from orders where id = ${orderId} and plant_id = ${member.plantId}`)[0]?.item_code ?? "";
      // אותו מק״ט גם בכתיב אחר: IM#255016/524509 מהישנה מול 255016-524509 (rules/item-key.ts)
      const same = itemMatch(itemCode);
      const rows = await sql<SourceRow>`
        select w.id as wo_id, w.wo_no as job_no, o.customer, o.item_code, o.order_no, o.description, o.per_sheet, o.job_type,
               w.sheet_ups > 0 as combo, w.comb_code, coalesce(w.due_date, o.due_date) as due_date, coalesce(nullif(o.lot, ''), o.details) as details, coalesce(o.lot, '') as lot, o.center_traits, o.spec,
               (
                 select string_agg(s.center_id, ',' order by s.seq)
                 from route_steps s where s.work_order_id = w.id
               ) as route
        from work_orders w
        join orders o on o.id = w.order_id
        join orders cur on cur.id = ${orderId} and cur.plant_id = w.plant_id
        where w.plant_id = ${member.plantId}
          and (o.item_code = cur.item_code
               or (${same.key} <> '' and regexp_replace(lower(regexp_replace(o.item_code, '(im|pcx)#[[:space:]]*', ' ', 'gi')), '[^a-z0-9א-ת]', '', 'g') = ${same.key})
               or (${same.looseKey} <> '' and regexp_replace(lower(regexp_replace(o.item_code, '(im|pcx)#[[:space:]]*', ' ', 'gi')), '[^a-z0-9א-ת]', '', 'g') ~ ${same.looseKey} and (not ${same.needsIm}::boolean or o.item_code ~* 'im#')))
          and o.id <> cur.id
          and w.status in ('released', 'done', 'held')
          and not exists (select 1 from wo_parts p where p.child_wo_id = w.id)
          and not exists (select 1 from pallets pl where pl.dest_wo_id = w.id and not exists (select 1 from route_steps s where s.work_order_id = w.id))
          and coalesce(o.spec, '') !~ ${LEGACY_PART}
          and (coalesce(w.legacy_no, '') = '' or (
            exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id not in ('prepress', 'ship'))
            and (w.legacy_no !~ ${PREPRESS_SERIES} or exists (select 1 from runs r where r.work_order_id = w.id))
          ))
          -- צד ב׳ של דו־צדדית הוא לא פק״ע עצמאית: לא מעתיקים ממנו ולא מקשרים אליו
          and o.item_code not like ${'%' + SIDE_MARK}
          and not (w.job_type = ${TWO_SIDED} and w.wo_no ~ '[0-9][Dd]$')
        order by w.created_at desc
        limit 8
      `;
      // אותו מק״ט — אין: אותו מבלט (המק״ט החדש שונה מהישן, ה־DOT אותו DOT)
      if (!rows.length) {
        const cur = (await sql<{ item_code: string; description: string; details: string; center_traits: string | null; spec: string | null }>`
          select item_code, description, details, center_traits, spec from orders where id = ${orderId} and plant_id = ${member.plantId}
        `)[0];
        for (const key of cur ? jobDotKeys(cur) : []) {
          const hits = await sameDot(sql, member.plantId, key, orderId, 8);
          if (hits.length) return hits;
        }
        // אותו מק״ט בשורה אחרת שעוד מחכה לפתיחה: ה־DOT שלה מוביל לפקעות שאפשר להעתיק מהן
        const twins = await sql<{ item_code: string; description: string; details: string; center_traits: string | null; spec: string | null }>`
          select o.item_code, o.description, o.details, o.center_traits, o.spec from orders o
          where o.plant_id = ${member.plantId} and o.id <> ${orderId}
            and ((${same.key} <> '' and regexp_replace(lower(regexp_replace(o.item_code, '(im|pcx)#[[:space:]]*', ' ', 'gi')), '[^a-z0-9א-ת]', '', 'g') = ${same.key})
                 or (${same.looseKey} <> '' and regexp_replace(lower(regexp_replace(o.item_code, '(im|pcx)#[[:space:]]*', ' ', 'gi')), '[^a-z0-9א-ת]', '', 'g') ~ ${same.looseKey} and (not ${same.needsIm}::boolean or o.item_code ~* 'im#')))
          limit 8
        `;
        for (const twin of twins) {
          for (const key of jobDotKeys(twin)) {
            const hits = await sameDot(sql, member.plantId, key, orderId, 8);
            if (hits.length) return hits;
          }
        }
      }
      return rows.map(sourceOf);
    });
  });

/** פקע שיובאה מהישנה כסוג E (חלק של גיליון קומבינציה): "סוג פקע: E" בהערה הפנימית מהייבוא */
const LEGACY_PART = "סוג פקע: [Ee]([^A-Za-z0-9]|$)";

export type CopyFilter = { q: string; item: string; dotLike: string; customer: string; exclude: string };

/** הפקעות שאפשר להעתיק מהן ולקשר אליהן, לפי סינון אחד: חיפוש חופשי, מק״ט, DOT (גס — מסונן אחר כך) או לקוח */
export async function copyJobs(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, f: CopyFilter, limit: number): Promise<RepeatSource[]> {
  const like = likePattern(f.q);
  // מק״ט שנכתב בחיפוש, גם בכתיב אחר מזה שבפקע
  const qMatch = itemMatch(f.q);
  const qKey = qMatch.key;
  // אותו מק״ט גם כשבישנה נכתב רק מספר ה־IM: IM#254872 מול IM#254872/524206 (rules/item-key.ts)
  const itemSame = itemMatch(f.item);
  const itemKeyOf = itemSame.key;
  const rows = await sql<SourceRow & { parts: string | null }>`
    select w.id as wo_id, w.wo_no as job_no, o.customer, o.description, o.per_sheet, o.job_type, o.item_code, o.order_no,
           w.sheet_ups > 0 as combo, w.comb_code, coalesce(w.due_date, o.due_date) as due_date, coalesce(nullif(o.lot, ''), o.details) as details, coalesce(o.lot, '') as lot, o.center_traits, o.spec,
           (
             select string_agg(s.center_id, ',' order by s.seq)
             from route_steps s where s.work_order_id = w.id
           ) as route,
           (
             select json_agg(json_build_object('i', p.item_code, 'd', coalesce(po.description, p.description), 'x', po.details, 't', po.center_traits, 's', po.spec))::text
             from wo_parts p left join orders po on po.id = p.order_id where p.parent_wo_id = w.id
           ) as parts
    from work_orders w
    join orders o on o.id = w.order_id
    where w.plant_id = ${plantId}
      and w.status in ('released', 'done', 'held')
      and o.id <> ${f.exclude}
      and not exists (select 1 from wo_parts p where p.child_wo_id = w.id)
      -- תת־פקע (משטח / פיצול: 1003310/1/1/1, 192378/1/1/30) — גם כשיש לה ניתוב משלה (CTO + הבעלים 29.11, "העתק מפקע" X1185): מעתיקים מהפקע הראשית
      and w.wo_no !~ '/[0-9]+$'
      and not exists (select 1 from pallets pl where pl.dest_wo_id = w.id)
      -- פקע מסוג E בישנה (חלק של גיליון קומבינציה) — גם כשהגיליון שלה לא במערכת: לא מעתיקים ממנה
      and coalesce(o.spec, '') !~ ${LEGACY_PART}
      -- פקע קדם ייצור מהישנה (1003256, כמות 1. בעלים 1.11; rules/legacy-prepress.ts): אין ממנה מה להעתיק
      and (coalesce(w.legacy_no, '') = '' or (
        exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id not in ('prepress', 'ship'))
        and (w.legacy_no !~ ${PREPRESS_SERIES} or exists (select 1 from runs r where r.work_order_id = w.id))
      ))
      -- צד ב׳ של דו־צדדית הוא לא פק״ע עצמאית: לא מעתיקים ממנו ולא מקשרים אליו
      and o.item_code not like ${'%' + SIDE_MARK}
      and not (w.job_type = ${TWO_SIDED} and w.wo_no ~ '[0-9][Dd]$')
      -- אותו מק״ט: גם קומבינציה שהמק״ט חלק בה, וגם גיליון מהישנה ("PAC16002-D2C" = גיליון של PAC16002-D2)
      and (${f.item} = '' or o.item_code = ${f.item} or o.item_code = ${f.item + "C"}
           or (${itemKeyOf} <> '' and regexp_replace(lower(regexp_replace(o.item_code, '(im|pcx)#[[:space:]]*', ' ', 'gi')), '[^a-z0-9א-ת]', '', 'g') in (${itemKeyOf}, ${itemKeyOf + "c"}))
           or (${itemSame.looseKey} <> '' and regexp_replace(regexp_replace(lower(regexp_replace(o.item_code, '(im|pcx)#[[:space:]]*', ' ', 'gi')), '[^a-z0-9א-ת]', '', 'g'), 'c$', '') ~ ${itemSame.looseKey} and (not ${itemSame.needsIm}::boolean or o.item_code ~* 'im#'))
           or exists (select 1 from wo_parts p where p.parent_wo_id = w.id and p.item_code = ${f.item}))
      and (${f.customer} = '' or o.customer = ${f.customer})
      and (${f.dotLike} = '' or o.center_traits ilike ${f.dotLike} or o.spec ilike ${f.dotLike} or o.item_code ilike ${f.dotLike} or o.description ilike ${f.dotLike} or o.details ilike ${f.dotLike}
           or exists (select 1 from wo_parts p left join orders po on po.id = p.order_id where p.parent_wo_id = w.id
                      and (p.item_code ilike ${f.dotLike} or p.description ilike ${f.dotLike} or po.center_traits ilike ${f.dotLike} or po.spec ilike ${f.dotLike} or po.details ilike ${f.dotLike})))
      and (
        ${f.q} = ''
        or w.comb_code ilike ${like}
        or w.wo_no ilike ${like}
        or o.customer ilike ${like}
        or o.item_code ilike ${like}
        or (${qKey} <> '' and regexp_replace(lower(regexp_replace(o.item_code, '(im|pcx)#[[:space:]]*', ' ', 'gi')), '[^a-z0-9א-ת]', '', 'g') = ${qKey})
        or o.order_no ilike ${like}
        or o.description ilike ${like}
        or o.details ilike ${like}
        or o.center_traits ilike ${like}
        or o.lot ilike ${like}
        or o.spec ilike ${like}
        or exists (select 1 from wo_parts p where p.parent_wo_id = w.id and (p.item_code ilike ${like} or p.description ilike ${like}))
      )
    -- מה שהקלידו קודם (בעלים 2.11: "היה צריך למצוא קודם את מה שחיפשתי"): מספר הפקע, אותו מק״ט, מק״ט שמכיל, מספר או הזמנה — ורק אז טקסט אחר (תיאור, מאפיינים, מבלט)
    order by case
        when ${f.q} = '' then 0
        when lower(w.wo_no) = lower(${f.q}) then 0
        when ${qKey} <> '' and regexp_replace(lower(regexp_replace(o.item_code, '(im|pcx)#[[:space:]]*', ' ', 'gi')), '[^a-z0-9א-ת]', '', 'g') in (${qKey}, ${qKey + "c"}) then 1
        when ${qMatch.looseKey} <> '' and regexp_replace(regexp_replace(lower(regexp_replace(o.item_code, '(im|pcx)#[[:space:]]*', ' ', 'gi')), '[^a-z0-9א-ת]', '', 'g'), 'c$', '') ~ ${qMatch.looseKey} and (not ${qMatch.needsIm}::boolean or o.item_code ~* 'im#') then 1
        when o.item_code ilike ${like} then 2
        when exists (select 1 from wo_parts p where p.parent_wo_id = w.id and p.item_code ilike ${like}) then 2
        when w.wo_no ilike ${like} or w.comb_code ilike ${like} or o.order_no ilike ${like} then 3
        else 4
      end, w.created_at desc
    limit ${limit}
  `;
  return rows.map((row) => {
    const parts = readParts(row.parts);
    return {
      ...sourceOf(row),
      ...(parts.length
        ? { partItems: parts.map((p) => p.i ?? "").filter(Boolean), partDots: [...new Set(parts.flatMap((p) => jobDotKeys({ item_code: p.i, description: p.d, details: p.x, center_traits: p.t, spec: p.s })))] }
        : {}),
    };
  });
}

/** שורת SQL של פקע מקור (findRepeats, copyJobs) */
type SourceRow = {
  wo_id: string;
  job_no: string;
  customer: string;
  item_code: string;
  order_no: string;
  description: string;
  per_sheet: number;
  job_type: string;
  route: string | null;
  combo: boolean;
  comb_code: string | null;
  due_date: string | null;
  details: string | null;
  lot: string;
  center_traits: string | null;
  spec: string | null;
};

/** שורת SQL ← RepeatSource: מיפוי אחד לשני המקומות */
function sourceOf(row: SourceRow): RepeatSource {
  return {
    woId: row.wo_id,
    jobNo: row.job_no,
    customer: row.customer,
    itemCode: row.item_code,
    orderNo: row.order_no,
    description: row.description,
    perSheet: Number(row.per_sheet),
    jobType: row.job_type,
    route: row.route ? row.route.split(",").filter(Boolean) : [],
    combo: Boolean(row.combo),
    combCode: row.comb_code ?? "",
    dueDate: row.due_date ? String(row.due_date).slice(0, 10) : "",
    dot: dotOf(row.center_traits, row.spec),
    details: row.details ?? "",
    lot: row.lot ?? "",
  };
}

type PartRow = { i?: string | null; d?: string | null; x?: string | null; t?: string | null; s?: string | null };
function readParts(raw: string | null): PartRow[] {
  if (!raw) return [];
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}


/** חיפוש פקע קיימת להעתקה ולקישור. מתאים מספר, לקוח, מק״ט, הזמנה, תיאור או פרטים. */
export const searchCopyJobs = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: query, context }): Promise<Result<RepeatSource[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      return copyJobs(await getSql(), member.plantId, { q: query, item: "", dotLike: "", customer: "", exclude: "" }, 20);
    });
  });

export type CopySuggest = { by: "item" | "dot" | "customer" | "text" | "other" | ""; label: string; hits: RepeatSource[] };

/** מספרים וקודים משמעותיים בטקסט (5+ תווים, לפחות 4 ספרות): "861498" בתיאור "דגניה 861498", "8Z01937001" */
export function strongTokens(...texts: string[]): string[] {
  const out = new Set<string>();
  for (const t of texts)
    for (const m of String(t ?? "").matchAll(/[A-Za-z0-9]*\d[A-Za-z0-9]*/g)) {
      const tok = m[0]!.toUpperCase();
      if (tok.length >= 5 && (tok.match(/\d/g) ?? []).length >= 4 && !/^(19|20)\d{2}$/.test(tok) && tok !== "519000038") out.add(tok);
    }
  return [...out].slice(0, 8);
}

/** תחילית משותפת של שני מק״טים (למשל 8Z019… ו־8Z030… → "8Z0") */
function commonPrefix(a: string, b: string): number {
  let i = 0;
  while (i < a.length && i < b.length && a[i]!.toUpperCase() === b[i]!.toUpperCase()) i++;
  return i;
}

/**
 * "העתק מפקע" לשורה מסומנת, לפני שמקלידים: כל פקע שיש לה קשר לשורה מקבלת ציון, והגבוהות קודם —
 * אותו מק״ט (110, בעלים 2.11: קודם המק״ט, ורק אחריו המבלט), אותו מבלט (100), מספר / קוד מהתיאור או הפרטים שמופיע בה (70, למשל "861498" ↔ "8614981"),
 * אותו לקוח ואותו תיאור (60), אותו לקוח (30), מק״ט דומה (15). ליד כל אחת — למה. אחריהן השאר. אין אף קשר — ריק.
 * קומבינציה נחשבת לפי כל החלקים שלה (מק״ט, DOT), וגיליון מהישנה ("…C") — כמו המק״ט שלו.
 * בתוך כל אחת מההתאמות החזקות (קודם כל אותו מק״ט, אחריו אותו מבלט) — האחרונה קודם, לפי מספר הפקע (משתמש, 15.10.2026: לשורה של
 * YO-PM-02191-00 הוצעה פקע ישנה לבד לפני הקומבינציה 243416 שבה המק״ט יוצר בפעם האחרונה). השאר — לפי הציון.
 */
export const suggestCopyJobs = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: orderId, context }): Promise<Result<CopySuggest>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const cur = (await sql<{ item_code: string; customer: string; description: string; details: string; lot: string | null; center_traits: string | null; spec: string | null }>`
        select item_code, customer, description, details, lot, center_traits, spec from orders where id = ${orderId} and plant_id = ${member.plantId}
      `)[0];
      if (!cur) throw new MesError("ההזמנה לא נמצאה");
      const none = { q: "", item: "", dotLike: "", customer: "", exclude: orderId };
      type Scored = { hit: RepeatSource; score: number; basis: NonNullable<RepeatSource["basis"]>; why: string[]; order: number };
      const pool = new Map<string, Scored>();
      let order = 0;
      const give = (list: RepeatSource[], score: number, basis: NonNullable<RepeatSource["basis"]>, why: string) => {
        for (const h of list) {
          const s = pool.get(h.woId) ?? { hit: h, score: 0, basis, why: [], order: order++ };
          // הסיבה החזקה קובעת את הסוג; כל סיבה נוספת מוסיפה מעט
          if (score > s.score) {
            s.score = score + s.score / 10;
            s.basis = basis;
          } else s.score += score / 10;
          if (!s.why.includes(why)) s.why.push(why);
          pool.set(h.woId, s);
        }
      };
      if (cur.item_code) give(await copyJobs(sql, member.plantId, { ...none, item: cur.item_code }, 60), 110, "item", `אותו מק״ט · ${cur.item_code}`);
      for (const key of jobDotKeys(cur)) give(await sameDot(sql, member.plantId, key, orderId, 60), 100, "dot", `אותו מבלט · ${bareDot(key)}`);
      // מספר / קוד מהתיאור, מהפרטים או מהמק״ט שמופיע בפקע אחרת. קוד שמופיע בהרבה פקעות — לא מזהה
      for (const tok of strongTokens(cur.description, cur.details, cur.lot ?? "", cur.item_code)) {
        if (tok === cur.item_code.toUpperCase()) continue;
        const found = await copyJobs(sql, member.plantId, { ...none, q: tok }, 31);
        if (found.length && found.length <= 30) give(found, 70, "text", `${tok} מהתיאור`);
      }
      if (cur.customer) {
        const sameCustomer = await copyJobs(sql, member.plantId, { ...none, customer: cur.customer }, 60);
        const desc = cur.description.trim().toLowerCase();
        give(desc ? sameCustomer.filter((h) => h.description.trim().toLowerCase() === desc) : [], 60, "customer", "אותו לקוח ותיאור");
        give(sameCustomer, 30, "customer", "אותו לקוח");
        // מק״ט דומה אצל אותו לקוח (תחילית של 4 תווים ומעלה)
        if (cur.item_code) give(sameCustomer.filter((h) => h.itemCode !== cur.item_code && commonPrefix(h.itemCode, cur.item_code) >= 4), 15, "customer", "מק״ט דומה");
      }
      if (!pool.size) return { by: "", label: "", hits: [] };
      // 2 = אותו מק״ט (גם אם גם המבלט אותו מבלט), 1 = רק אותו מבלט
      const strong = (x: Scored) => (x.why.some((w) => w.startsWith("אותו מק״ט")) ? 2 : x.score >= 100 ? 1 : 0);
      const jobNum = (x: Scored) => Number(x.hit.jobNo.replace(/\D.*$/, "")) || 0;
      const ranked = [...pool.values()].sort((a, b) => strong(b) - strong(a) || (strong(a) ? jobNum(b) - jobNum(a) : 0) || b.score - a.score || a.order - b.order).slice(0, 60);
      const hits: RepeatSource[] = ranked.map((s) => ({ ...s.hit, basis: s.basis, why: s.why.join(" · ") }));
      const count = (b: string) => ranked.filter((s) => s.basis === b).length;
      // מבלט / מק״ט — עם המספר עצמו ("אותו מבלט · DGLW6583")
      const first = (b: string, prefix: string) => ranked.find((s) => s.basis === b)?.why.find((w) => w.startsWith(prefix)) ?? prefix;
      const labels = (
        [
          ["item", first("item", "אותו מק״ט")],
          ["dot", first("dot", "אותו מבלט")],
          ["text", "מספר / קוד מהתיאור"],
          ["customer", "אותו לקוח"],
        ] as const
      )
        .filter(([b]) => count(b))
        .map(([b, l]) => `${l} (${count(b)})`);
      // השאר אחריהן — הרשימה הכללית
      const seen = new Set(hits.map((h) => h.woId));
      const rest = (await copyJobs(sql, member.plantId, none, 20)).filter((h) => !seen.has(h.woId)).map((h) => ({ ...h, basis: "other" as const }));
      if (rest.length) labels.push(`ואחריהן השאר (${rest.length})`);
      return { by: ranked[0]!.basis, label: labels.join(" · "), hits: [...hits, ...rest] };
    });
  });

/** הצעה שמורה — אותו קורא כמו במסך הצעת המחיר */
export function readQuote(raw: unknown): QuoteInput {
  return readQuoteInput(raw);
}

/** הצעת מחיר: המפרט, התמחור והניתוב שלה (קריאה בלבד — ההצעה לא משתנה) */
export async function loadQuote(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, quoteId: string) {
  const rows = await sql<{ quote_no: string; payload: string }>`
    select quote_no, payload from quotes where id = ${quoteId} and plant_id = ${plantId}
  `;
  const quote = rows[0];
  if (!quote) throw new MesError("הצעת המחיר לא נמצאה");
  let payload: unknown = {};
  try {
    payload = JSON.parse(quote.payload);
  } catch {
    payload = {};
  }
  const input = readQuote(payload);
  // הצעה שנשלחה: המחירון שנשלחה איתו; טיוטה — המחירון הנוכחי
  const frozen = payload && typeof payload === "object" ? (payload as { book?: unknown }).book : null;
  let book = parseRules(null);
  try {
    const saved = frozen && typeof frozen === "object" ? null : await sql<{ payload: string }>`select payload from quote_rules where plant_id = ${plantId}`;
    book = parseRules(frozen && typeof frozen === "object" ? frozen : saved?.[0] ? JSON.parse(saved[0].payload) : null);
  } catch {
    book = parseRules(null);
  }
  const priced = calcQuote(input, book);
  // המסלול — רק תחנות פעילות במפעל, לפי הקישור של כל תחנת הצעה לתחנה בייצור (מסך התמחור)
  const card = (await sql<{ payment_terms: string }>`select payment_terms from customers where plant_id = ${plantId} and name = ${input.customer} limit 1`)[0];
  return { quoteNo: quote.quote_no, input, priced, book, cardTerms: card?.payment_terms ?? "", route: await quoteRoute(sql, plantId, priced.route) };
}

/**
 * מסלול הפקע מהצעה — אחד להפיכה ולהעתקה: התחנות של ההצעה (quoteJobCenters) ורק שלבים שקיימים ופעילים במפעל
 */
export async function quoteRoute(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, calcRoute: string[]): Promise<string[]> {
  return (await activeRoute(plantId, quoteJobCenters(calcRoute), sql)).filter((center) => isCenterId(center));
}

/** מאפייני התחנות מההצעה נכנסים רק לשדות ריקים — מה שכבר נרשם בפקע נשאר */
function mergeTraits(raw: string | null, add: Record<string, Record<string, string>>): string {
  let cur: Record<string, Record<string, unknown>> = {};
  try {
    const parsed = JSON.parse(raw || "{}") as unknown;
    if (parsed && typeof parsed === "object") cur = parsed as Record<string, Record<string, unknown>>;
  } catch {
    cur = {};
  }
  for (const [center, values] of Object.entries(add)) {
    const into = { ...(cur[center] ?? {}) };
    for (const [key, value] of Object.entries(values)) if (!String(into[key] ?? "").trim()) into[key] = value;
    cur[center] = into;
  }
  return JSON.stringify(cur);
}

/** מפרט ההזמנה מתמלא מההצעה: חומר, גיליון, צבעים ותהליך. מה שכבר מולא נשאר. אותו מיפוי כמו בהפיכת הצעה להזמנה (rules/quote-job) */
export function applyQuoteSpec(spec: OrderSpec, quote: Awaited<ReturnType<typeof loadQuote>>) {
  const next = quoteJobSpec(spec, quote.input, quote.book, { cardTerms: quote.cardTerms, unitPrice: quote.priced.unit });
  const note = `ניתוב ומאפיינים מהצעת מחיר ${quote.quoteNo}`;
  next.internalNote = next.internalNote.includes(quote.quoteNo) ? next.internalNote : [next.internalNote, note].filter(Boolean).join(" · ");
  return next;
}

/** link: ההצעה נרשמת כמקור ההזמנה (בהעתקה לצד באיחוד — לא, ההצעה נשארת כמו שהיא) */
export async function copyFromQuote(
  sql: Awaited<ReturnType<typeof getSql>>,
  plantId: string,
  orderId: string,
  woId: string,
  quoteId: string,
  link = true,
) {
  const quote = await loadQuote(sql, plantId, quoteId);
  const current = await sql<{ spec: string; center_traits: string | null }>`
    select spec, center_traits from orders where id = ${orderId} and plant_id = ${plantId}
  `;
  const order = current[0];
  if (!order) throw new MesError("ההזמנה לא נמצאה");
  const spec = applyQuoteSpec(parseSpec(order.spec), quote);
  const route = quote.route;
  await sql`
    update orders
    set spec = ${JSON.stringify(spec)},
        center_traits = ${mergeTraits(order.center_traits, quoteJobTraits(quote.input, quote.book))},
        per_sheet = ${quote.input.ups || 1},
        quote_id = ${link ? quoteId : null}
    where id = ${orderId} and plant_id = ${plantId}
  `;
  if (link) await sql`update quotes set order_id = ${orderId} where id = ${quoteId} and plant_id = ${plantId} and (order_id is null or order_id = '')`;
  await sql`delete from route_steps where work_order_id = ${woId} and work_order_id in (select id from work_orders where plant_id = ${plantId})`;
  for (let i = 0; i < route.length; i++) {
    const center = route[i];
    if (!center || !isCenterId(center)) continue;
    await sql`
      insert into route_steps (id, work_order_id, seq, center_id, status)
      values (${crypto.randomUUID()}, ${woId}, ${i + 1}, ${center}, ${i === 0 ? "active" : "pending"})
    `;
  }
}

/**
 * אחרי העתקה (מפקע / מהצעה): יחידות במבלט שהועתקו — הכמות בפקע עוברת לגיליונות מיד, באותו כלל של מסך השחרור
 * (⌈הוזמן ÷ יח׳ במבלט⌉, הברוטו באותו יחס פחת). קודם נשארה ביחידות (19,800 במקום 9,900) עד ששינו או שמרו במסך השחרור.
 */
export async function alignSheets(sql: Awaited<ReturnType<typeof getSql>>, woId: string, orderId: string) {
  const row = (await sql<{ qty: number; gross_qty: number; qty_in_sheets: boolean; qty_ordered: number; per_sheet: number }>`
    select w.qty, w.gross_qty, w.qty_in_sheets, o.qty_ordered, o.per_sheet
    from work_orders w join orders o on o.id = w.order_id where w.id = ${woId}
  `)[0];
  if (!row) return;
  const ups = Math.max(1, Math.round(Number(row.per_sheet)) || 1);
  // רק מיד אחרי שהכמות נקבעה ביחידות (פתיחת הטיוטה); יח׳ אחת בגיליון — אין מה להמיר
  if (ups <= 1 || row.qty_in_sheets) return;
  const qty = Math.max(1, Math.ceil(Number(row.qty) / ups));
  const ratio = Number(row.qty) > 0 && Number(row.gross_qty) > Number(row.qty) ? Number(row.gross_qty) / Number(row.qty) : 1;
  const gross = Math.max(qty, Math.round(qty * ratio));
  await sql`update work_orders set qty = ${qty}, gross_qty = ${gross}, qty_in_sheets = ${ups > 1} where id = ${woId}`;
  await sql`update orders set qty_for_wo = ${qty}, gross_qty = ${gross} where id = ${orderId}`;
}

/**
 * טיוטות שנפתחו לפני התיקון (או שיח׳ במבלט הגיעו מהקריאה): פקע רגילה עם יותר מיח׳ אחת בגיליון שהכמות בה עוד ביחידות —
 * עוברת לגיליונות כשמסך השחרור נטען. לא קומבינציה (אב / בן) — שם הגיליון מחושב מהחלקים.
 */
export async function alignDraftSheets(sql: Awaited<ReturnType<typeof getSql>>, plantId: string) {
  const rows = await sql<{ id: string; order_id: string }>`
    select w.id, w.order_id from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and w.status = 'draft' and o.per_sheet > 1 and not coalesce(w.qty_in_sheets, false)
      and coalesce(w.sheet_ups, 0) = 0
      and not exists (select 1 from wo_parts p where p.parent_wo_id = w.id or p.child_wo_id = w.id)
  `;
  for (const row of rows) await alignSheets(sql, row.id, row.order_id);
}

// "פרטים" (בישנה LOT) שייכים להזמנה עצמה — העתקה מפקע / מהצעה לא דורסת אותם בסיכום המפרט
// (משתמש, 18.10.2026: 245493 קיבלה "זניט 215 גרם · ממסך פתיחת הפקע בישנה…" בפרטים, ובישנה לא רשום כלום)
export async function copyExistingJob(
  sql: Awaited<ReturnType<typeof getSql>>,
  plantId: string,
  orderId: string,
  woId: string,
  sourceWoId: string,
) {
  const sources = await sql<{
    spec: string;
    per_sheet: number;
    job_type: string;
    units_per_hour: number;
    center_traits: string | null;
    station_notes: string | null;
    order_id: string;
    wo_no: string;
    comb_code: string | null;
    sheet_ups: number;
    after_route: string | null;
    legacy_no: string | null;
  }>`
    select o.spec, o.per_sheet, o.job_type, o.units_per_hour, o.center_traits, o.station_notes, o.id as order_id,
           w.wo_no, w.comb_code, coalesce(w.sheet_ups, 0) as sheet_ups, w.after_route, w.legacy_no
    from work_orders w
    join orders o on o.id = w.order_id
    where w.id = ${sourceWoId} and w.plant_id = ${plantId}
      and w.status in ('released', 'done', 'held')
  `;
  const found = sources[0];
  if (!found) throw new MesError("הפקע להעתקה לא נמצאה");
  await refuseComboChild(sql, plantId, sourceWoId);
  const current = await sql<{ spec: string; job_type: string; item_code: string; description: string; details: string }>`
    select spec, coalesce(job_type, '') as job_type, coalesce(item_code, '') as item_code, coalesce(description, '') as description,
           coalesce(nullif(lot, ''), details, '') as details
    from orders where id = ${orderId} and plant_id = ${plantId}
  `;
  const order = current[0];
  if (!order) throw new MesError("ההזמנה לא נמצאה");
  // מקומבינציה לפקע רגילה (QA F1): הקומבינציה יושבת על ההזמנה של החלק הראשון והניתוב שלה נגמר בשטאנץ.
  // לוקחים את החלק שהוא המק״ט של הפקע — המפרט, המאפיינים ויח׳ במבלט שלו — והניתוב: עד השטאנץ + מה שאחריו לאותו חלק.
  // צד ב׳ של קומבינציה הוא הגיליון כולו, וקומבינציה מהמערכת הישנה — הכל על האב (SKILL §4) — נשארים כמו קודם
  const fromParts = Number(found.sheet_ups) > 0 && !(found.legacy_no ?? "").trim() && !order.item_code.includes(SIDE_MARK);
  const part = fromParts ? await comboPartFor(sql, plantId, { ...found, id: sourceWoId }, order) : null;
  const source = part ? { ...found, ...part.order } : found;
  const spec = parseSpec(order.spec);
  const from = parseSpec(source.spec);
  for (const key of PRODUCT_SPEC) spec[key] = from[key];
  const jobType = typeAfterCopy(order.job_type, source.job_type);
  await sql`
    update orders
    set spec = ${JSON.stringify(spec)},
        per_sheet = ${Number(source.per_sheet) || 1},
        job_type = ${jobType},
        units_per_hour = ${Number(source.units_per_hour) || 0},
        center_traits = ${withoutRunState(source.center_traits)},
        station_notes = ${source.station_notes || "[]"}
    where id = ${orderId} and plant_id = ${plantId}
  `;
  // תווית / שילוט מיוחדים ואריזה למק״ט — לפי לקוח + מק״ט + פרטים של הפקע, לא מהמקור (בעלים 16.11)
  await keepSpecialsToKey(sql, plantId, orderId, source.order_id);
  const steps = await sql<{ center_id: string; seq: number; split: boolean; cut_mult: boolean }>`
    select center_id, seq, split, cut_mult from route_steps where work_order_id = ${sourceWoId} and work_order_id in (select id from work_orders where plant_id = ${plantId}) order by seq
  `;
  const copied = endAtShip([...steps.map((step) => step.center_id), ...(part?.after ?? [])]);
  // ההכפלה בחיתוך והפיצול בשטאנץ — באותו מעבר כמו במקור (בעלים 2.11.2026); בלי סימון — המעבר הראשון
  const marks = steps.map((step) => ({ centerId: step.center_id, seq: Number(step.seq), split: Boolean(step.split), cutMult: Boolean(step.cut_mult) }));
  const splitPass = splitPassOf(marks);
  const cutPass = cutPassOf(marks);
  const splitAt = splitPass > 1 ? splitIndex(copied, splitPass) : -1;
  const cutAt = cutPass > 1 ? cutIndex(copied, cutPass) : -1;
  await sql`delete from route_steps where work_order_id = ${woId} and work_order_id in (select id from work_orders where plant_id = ${plantId})`;
  for (let i = 0; i < copied.length; i++) {
    await sql`
      insert into route_steps (id, work_order_id, seq, center_id, status, split, cut_mult)
      values (${crypto.randomUUID()}, ${woId}, ${i + 1}, ${copied[i]}, ${i === 0 ? "active" : "pending"}, ${i === splitAt}, ${i === cutAt})
    `;
  }
  // חיתוך הגיליון — כמו במקור (יח׳ במבלט עוברות עם ההזמנה, per_sheet)
  const cut = Math.max(1, Number((await sql<{ sheet_cut: number | null }>`select sheet_cut from work_orders where id = ${sourceWoId} and plant_id = ${plantId}`)[0]?.sheet_cut) || 1);
  await sql`
    update work_orders set job_type = ${typeAfterCopy((await sql<{ t: string }>`select coalesce(job_type, '') as t from work_orders where id = ${woId} and plant_id = ${plantId}`)[0]?.t ?? "", source.job_type)}, sheet_cut = ${cut} where id = ${woId} and plant_id = ${plantId}
  `;
}

/** פריטי הגיליון (עד השטאנץ) שחלק בקומבינציה בלי ערך משלו מקבל מהקומבינציה. מידות, הדבקה ואריזה — רק של החלק */
const SHEET_SPEC = new Set<string>([
  "wastePct",
  "material",
  "gsm",
  "sheetW",
  "sheetL",
  "grain",
  "materialColor",
  "supplier",
  "materialSource",
  "materialNote",
  "colorsFace",
  "colorsBack",
  "pantones",
  "varnish",
  "foil",
  "foilNote",
  "lamination",
  "printNote",
  "die",
  "dieTool",
]);

type ComboHead = { id: string; spec: string; center_traits: string | null; wo_no: string; comb_code: string | null; sheet_ups: number; after_route: string | null };
type TargetLine = { item_code: string; description: string; details: string };

/**
 * מקור קומבינציה לפקע רגילה (QA F1): החלק בקומבינציה שהוא המק״ט של הפקע החדשה (sameItem, כל כתיב).
 * כמה חלקים באותו מק״ט שונים זה מזה — לפי התפקיד (rules/child-match); לא ברור או לא נמצא — נחסם, לא חלק 1.
 * מחזיר את מה שמועתק מההזמנה של החלק (המאפיינים — שלו, ומה שחסר בתחנות הגיליון — מהקומבינציה, כמו בתצוגת הבן)
 * ואת הניתוב אחרי השטאנץ (של החלק, ואם אין — של הקומבינציה), כמו בפיצול (combo-split).
 */
async function comboPartFor(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, head: ComboHead, target: TargetLine) {
  const parts = await sql<{
    id: string;
    item_code: string;
    description: string;
    details: string;
    ups: number;
    after_route: string | null;
    spec: string;
    per_sheet: number;
    units_per_hour: number;
    center_traits: string | null;
    station_notes: string | null;
    order_id: string;
  }>`
    select p.id, p.item_code, coalesce(nullif(o.description, ''), p.description, '') as description, coalesce(nullif(o.lot, ''), o.details, '') as details,
           coalesce(p.ups, 0) as ups, p.after_route, o.spec, o.per_sheet, o.units_per_hour, o.center_traits, o.station_notes, o.id as order_id
    from wo_parts p join work_orders w on w.id = p.parent_wo_id join orders o on o.id = p.order_id
    where p.parent_wo_id = ${head.id} and w.plant_id = ${plantId} and p.plant_id = ${plantId} and o.plant_id = ${plantId}
    order by o.job_no
  `;
  const label = head.comb_code ? `${head.wo_no} (${head.comb_code})` : head.wo_no;
  if (!parts.length) throw new MesError(`לקומבינציה ${label} אין חלקים להעתיק מהם. מעתיקים מפקע רגילה, או מהקומבינציה לתוך קומבינציה`);
  // החלקים במק״ט של השורה; אין כאלה (אותו מבלט, מק״ט אחר) — כל החלקים, ובוחרים כמו בהעתקה לקומבינציה
  const same = parts.filter((p) => sameItem(p.item_code, target.item_code));
  const pool = same.length ? same : parts;
  const alike = (a: (typeof pool)[number], b: (typeof pool)[number]) =>
    (a.center_traits || "{}") === (b.center_traits || "{}") && (a.after_route || "") === (b.after_route || "") && a.spec === b.spec;
  let pick = pool[0]!;
  // חלקים זהים — כל אחד מהם; שונים — לפי התפקיד (rules/child-match); לא ברור — נחסם
  if (pool.length > 1 && !pool.every((p) => alike(p, pool[0]!))) {
    const asText = (p: { id: string; item_code: string; description: string; details: string }) => ({ id: p.id, itemCode: p.item_code, description: p.description, details: p.details });
    const chosen = matchChildren(pool.map(asText), [asText({ id: "target", ...target })]).get("target");
    const hit = pool.find((p) => p.id === chosen);
    if (!hit) {
      throw new MesError(
        same.length
          ? `בקומבינציה ${label} כמה חלקים במק״ט ${target.item_code} ולא ברור מאיזה מהם להעתיק. מעתיקים מפקע של החלק עצמו`
          : `בקומבינציה ${label} אין חלק במק״ט ${target.item_code || "של השורה"}, והחלקים שלה שונים זה מזה. מעתיקים מפקע של המק״ט הזה, או מהקומבינציה לתוך קומבינציה`,
      );
    }
    pick = hit;
  }
  const own = parseSpec(pick.spec);
  const sheet = parseSpec(head.spec);
  const spec = { ...own };
  for (const key of PRODUCT_SPEC) if (SHEET_SPEC.has(key) && !String(own[key] ?? "").trim()) spec[key] = sheet[key];
  // יח׳ במבלט: המקומות של החלק; גיליון של פריט אחד (מקומות 0 לחלק) — מקומות הגיליון
  const oneItem = parts.length > 0 && parts.every((p) => sameItem(p.item_code, pick.item_code)) && parts.every((p) => !(Number(p.ups) > 0));
  const perSheet = Number(pick.ups) > 0 ? Number(pick.ups) : oneItem ? Number(head.sheet_ups) : Number(pick.per_sheet) || 1;
  const after = parseAfter(pick.after_route ?? "");
  return {
    order: {
      spec: JSON.stringify(spec),
      per_sheet: perSheet,
      units_per_hour: pick.units_per_hour,
      center_traits: mergeParentTraits(pick.center_traits, head.center_traits),
      station_notes: pick.station_notes,
      order_id: pick.order_id,
    },
    after: after.length ? after : parseAfter(head.after_route ?? ""),
  };
}

/**
 * סוג הפקע אחרי העתקה: דו־צדדית נשארת דו־צדדית; פקע שלא נבחר לה "דו צדדי" לא הופכת לדו־צדדית בגלל המקור
 * (בעלים 16.11, 1003490: "קישור של פקע חדשה לפקע קיימת אפילו אם דו צדדי (אבל לא נבחר סוג דו צדדי) תיהיה סוג רגיל"). אחרת — של המקור
 */
export function typeAfterCopy(mine: string, theirs: string): string {
  if (mine === TWO_SIDED) return TWO_SIDED;
  if (theirs === TWO_SIDED) return mine && mine !== TWO_SIDED ? mine : "רגיל";
  return theirs || "רגיל";
}

/** פקע בן של קומבינציה (E) לא משמשת מקור להעתקה: אין לה ניתוב מלא משלה */
export async function refuseComboChild(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, woId: string) {
  // תת־פקע (משטח או פיצול, "1003310/1/1/1"): אין לה תהליך משלה להעתקה — מהפקע הראשית
  const sub = (await sql<{ wo_no: string }>`
    select w.wo_no from work_orders w
    where w.id = ${woId} and w.plant_id = ${plantId} and (w.wo_no ~ '/[0-9]+$' or exists (select 1 from pallets pl where pl.dest_wo_id = w.id and pl.plant_id = ${plantId}))
  `)[0];
  if (sub) throw new MesError(`${sub.wo_no} היא תת־פקע (משטח / פיצול). מעתיקים מהפקע הראשית ${sub.wo_no.replace(/(\/[0-9]+)+$/, "")}`);
  const rows = await sql<{ wo_no: string }>`
    select w.wo_no from wo_parts p join work_orders w on w.id = p.parent_wo_id where p.child_wo_id = ${woId} and p.plant_id = ${plantId} and w.plant_id = ${plantId} limit 1
  `;
  if (rows[0]) throw new MesError(`זו פקע בן של הקומבינציה ${rows[0].wo_no}. מעתיקים מהקומבינציה עצמה או מפקע רגילה`);
  const part = (await sql<{ wo_no: string }>`select w.wo_no from work_orders w join orders o on o.id = w.order_id where w.id = ${woId} and w.plant_id = ${plantId} and o.plant_id = ${plantId} and coalesce(o.spec, '') ~ ${LEGACY_PART}`)[0];
  if (part) throw new MesError(`${part.wo_no} היא פקע מסוג E בישנה (חלק של גיליון קומבינציה). מעתיקים מהקומבינציה עצמה או מפקע רגילה`);
  await refuseSideB(sql, woId, plantId);
  const prepressOnly = (await sql<{ wo_no: string }>`
    select w.wo_no from work_orders w where w.id = ${woId} and w.plant_id = ${plantId} and coalesce(w.legacy_no, '') <> ''
      and (
        not exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id not in ('prepress', 'ship'))
        or (w.legacy_no ~ ${PREPRESS_SERIES} and not exists (select 1 from runs r where r.work_order_id = w.id and r.plant_id = ${plantId}))
      )
  `)[0];
  if (prepressOnly) throw new MesError(`${prepressOnly.wo_no} היא פקע קדם ייצור מהישנה. מעתיקים מפקע רגילה או מקומבינציה`);
}

/** צד ב׳ של פק״ע דו־צדדית: לא מעתיקים ממנו ולא מקשרים אליו. הקישור היחיד שלו — לצד א׳ */
type SideBRow = { wo_no: string; job_type: string; item_code: string; description: string; linked: string };

/** a side B job can't be the source of a copy or a link: the job is read in the caller's plant only (another plant's id is "not found") */
export async function refuseSideB(sql: Awaited<ReturnType<typeof getSql>>, woId: string, plantId: string) {
  const row = (
    await sql<SideBRow>`
    select w.wo_no, w.job_type, o.item_code, o.description, w.linked from work_orders w join orders o on o.id = w.order_id
    where w.id = ${woId} and w.plant_id = ${plantId} and o.plant_id = ${plantId}
  `
  )[0];
  if (row && jobSide({ woNo: row.wo_no, itemCode: row.item_code, description: row.description, jobType: row.job_type }) === "b") {
    throw new MesError(`${row.wo_no} הוא צד ב׳ של ${row.linked || "פק״ע דו־צדדית"}. מעתיקים ומקשרים רק לצד א׳`);
  }
}

/** מאפייני המוצר (מפרט, מאפייני תחנות, הערות לתחנות, קצב) מהזמנה להזמנה. הכמות והזמנת הלקוח לא משתנות */
export async function copyOrderAttrs(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, toOrderId: string, fromOrderId: string) {
  const rows = await sql<{ spec: string; units_per_hour: number; center_traits: string | null; station_notes: string | null }>`
    select spec, units_per_hour, center_traits, station_notes from orders where id = ${fromOrderId} and plant_id = ${plantId}
  `;
  const from = rows[0];
  const current = await sql<{ spec: string }>`select spec from orders where id = ${toOrderId} and plant_id = ${plantId}`;
  if (!from || !current[0]) return;
  const spec = parseSpec(current[0].spec);
  const source = parseSpec(from.spec);
  for (const key of PRODUCT_SPEC) spec[key] = source[key];
  await sql`
    update orders
    set spec = ${JSON.stringify(spec)},
        units_per_hour = ${Number(from.units_per_hour) || 0},
        center_traits = ${withoutRunState(from.center_traits)},
        station_notes = ${from.station_notes || "[]"}
    where id = ${toOrderId}
  `;
  await keepSpecialsToKey(sql, plantId, toOrderId, fromOrderId);
}
