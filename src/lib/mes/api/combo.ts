/**
 * פקע קומבינציה: העתקה לקומבינציה (מפקע / מהצעה), איחוד הזמנות, יציאה מאיחוד, פירוק, תכנון לפי משבצות.
 * (פוצל מ־open.ts — בלי שינוי התנהגות)
 */
import { createServerFn } from "@tanstack/react-start";
import { sideBFromSource } from "./side-b-copy";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction } from "@/lib/db";
import { endAtShip, parseSpec } from "@/lib/mes/catalog";
import {
  MesError,
  num,
  obj,
  parseAfter,
  requireManager,
  requireRole,
  requireMember,
  settle,
  str,
  type Member,
} from "./core";
import { captureSnap, writeMovement } from "./movements";
import { carriedCut, finalCutSplit, MAX_CUT, passes, splitIndex, SPLIT_CENTER } from "@/lib/mes/rules/rework";
import { matchChildren } from "@/lib/mes/rules/child-match";
import { withoutRunState } from "@/lib/mes/rules/run-state";
import { auxFollowCard } from "./aux-items";
import type { Result } from "./core";
import { ensureCounter, freeMergedNo, takeCombCode } from "./numbering";
import { combName } from "@/lib/mes/rules/comb-name";
import {
  addSlots,
  planBySlots,
  planFromGroups,
  setLayoutSheets,
  type SlotPlan,
} from "@/lib/mes/rules/slot-plan";
import {
  loadQuote,
  applyQuoteSpec,
  copyFromQuote,
  copyExistingJob,
  refuseComboChild,
  copyOrderAttrs,
} from "./copy";
import { dropSideB, SIDE_MARK, syncSideB } from "./side-b";
import { applyComboUnits } from "./combo-units";
import { oneItem } from "@/lib/mes/rules/release-qty";
import { jobDot } from "./dies";
import { israelYmd } from "@/lib/mes/rules/dates";

/** תאריך כ־YYYY-MM-DD (מהמסד מגיע כ־Date או כטקסט) */
const dayOf = (v: unknown) =>
  v instanceof Date ? israelYmd(v) : String(v ?? "").slice(0, 10);

/**
 * פקע קומבינציה (C) חדשה מקבלת ניתוב ומאפיינים מפקע קיימת.
 * • מקומבינציה: הניתוב עד הפיצול (כולל מעבר שני וסימון הפיצול) ומה שאחריו. כל בן מקבל מהבן באותו מק״ט
 *   את המאפיינים ואת הניתוב שלו אחרי השטאנץ; בן בלי מקביל ממשיך בניתוב הכללי שאחרי השטאנץ, עם המאפיינים שלו.
 * • מפקע רגילה: כל הניתוב שלה. עד השטאנץ בקומבינציה, ומה שאחריו עובר לכל הבנים. הבנים שומרים את המאפיינים שלהם.
 */
/**
 * לפני העתקה מקומבינציה של המערכת החדשה: אילו בנים חדשים לא זוהו מול בן במקור (rules/child-match), ומה אפשר לבחור.
 * ריק — אין מה לשאול (מקור מהישנה, בנים זהים, או שהכל זוהה).
 */
export async function childQuestions(
  sql: Awaited<ReturnType<typeof getSql>>,
  plantId: string,
  sourceWoId: string,
  targetOrderIds: string[],
): Promise<{ unclear: { orderId: string; label: string }[]; sources: { id: string; label: string }[] }> {
  const none = { unclear: [], sources: [] };
  const src = (await sql<{ sheet_ups: number; legacy_no: string | null }>`select sheet_ups, legacy_no from work_orders where id = ${sourceWoId} and plant_id = ${plantId}`)[0];
  if (!src || !(Number(src.sheet_ups) > 0) || (src.legacy_no ?? "").trim()) return none;
  const from = await sql<{ id: string; job_no: string; item_code: string; description: string; details: string | null; center_traits: string | null; after_route: string }>`
    select p.id, o.job_no, p.item_code, o.description, coalesce(nullif(o.lot, ''), o.details) as details, o.center_traits, p.after_route
    from wo_parts p join orders o on o.id = p.order_id where p.parent_wo_id = ${sourceWoId} order by o.job_no
  `;
  if (!from.length || from.every((k) => (k.center_traits || "{}") === (from[0]!.center_traits || "{}") && (k.after_route || "") === (from[0]!.after_route || ""))) return none;
  const to = await sql<{ id: string; job_no: string; item_code: string; description: string; details: string | null }>`
    select id, job_no, item_code, description, coalesce(nullif(lot, ''), details) as details from orders where plant_id = ${plantId} and id = any(${targetOrderIds})
  `;
  const pairs = matchChildren(
    from.map((k) => ({ id: k.id, itemCode: k.item_code, description: k.description, details: k.details ?? "" })),
    to.map((k) => ({ id: k.id, itemCode: k.item_code, description: k.description, details: k.details ?? "" })),
  );
  const label = (k: { job_no: string; item_code: string; description: string; details: string | null }) =>
    [k.job_no, k.item_code, k.description, k.details].filter((x) => x && x.trim()).join(" · ");
  return {
    unclear: to.filter((t) => !pairs.get(t.id)).map((t) => ({ orderId: t.id, label: label(t) })),
    sources: from.map((k) => ({ id: k.id, label: label(k) })),
  };
}

export const comboCopyQuestions = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = obj(input);
    return {
      sourceWoId: str(o.sourceWoId, 80),
      parentId: str(o.parentId, 80),
      orderIds: Array.isArray(o.orderIds) ? o.orderIds.slice(0, 60).map((v) => str(v, 80)).filter(Boolean) : [],
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ unclear: { orderId: string; label: string }[]; sources: { id: string; label: string }[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const orderIds = data.parentId
        ? (await sql<{ order_id: string }>`select order_id from wo_parts where parent_wo_id = ${data.parentId} and plant_id = ${member.plantId}`).map((r) => r.order_id)
        : data.orderIds;
      return childQuestions(sql, member.plantId, data.sourceWoId, orderIds);
    });
  });

/** בחירה במסך לבן שלא זוהה: מספר ההזמנה של הבן החדש → הבן במקור (wo_parts), או "" — הולך אחרי האב */
export type ChildChoice = Record<string, string>;

export async function copyIntoCombo(
  sql: Awaited<ReturnType<typeof getSql>>,
  plantId: string,
  parentId: string,
  sourceWoId: string,
  choice: ChildChoice = {},
): Promise<{ sourceNo: string; note: string }> {
  const done = await copyRouteIntoCombo(sql, plantId, parentId, sourceWoId, choice);
  return {
    ...done,
    note: done.note + (await carrySheet(sql, plantId, parentId, sourceWoId)),
  };
}

/**
 * יח׳ במבלט וחיתוך — כמו במקור: בקומבינציה סך המקומות (sheet_ups), בפקע רגילה יח׳ במבלט של ההזמנה; החיתוך מהפקע.
 * מתחלקים בין החלקים לפי ההרכב (אותו חישוב כמו בשורת השחרור). מספר שלא מתחלק בהרכב — לא נכפה; נאמר, ונקבע במתכנן.
 */
async function carrySheet(
  sql: Awaited<ReturnType<typeof getSql>>,
  plantId: string,
  parentId: string,
  sourceWoId: string,
): Promise<string> {
  const src = (
    await sql<{
      sheet_ups: number;
      sheet_cut: number | null;
      per_sheet: number;
    }>`
    select w.sheet_ups, w.sheet_cut, o.per_sheet from work_orders w join orders o on o.id = w.order_id where w.id = ${sourceWoId} and w.plant_id = ${plantId} and o.plant_id = ${plantId}
  `
  )[0];
  if (!src) return "";
  const units =
    Number(src.sheet_ups) > 0
      ? Number(src.sheet_ups)
      : Math.max(1, Number(src.per_sheet) || 1);
  // חיתוך רק כשבמקור הוא לפני השטאנץ (CTO + הבעלים 2.12, 183414C → COMB/0066: שטאנץ ואז חיתוך 13)
  const srcCut = Math.max(1, Number(src.sheet_cut) || 1);
  const srcSteps = await sql<{ center_id: string; seq: number; split: boolean; cut_mult: boolean }>`select center_id, seq, split, cut_mult from route_steps where work_order_id = ${sourceWoId} and work_order_id in (select id from work_orders where plant_id = ${plantId})`;
  const cut = carriedCut(srcSteps.map((s) => ({ centerId: s.center_id, seq: Number(s.seq), split: Boolean(s.split), cutMult: Boolean(s.cut_mult) })), srcCut);
  const what = `${units} יח׳ במבלט${cut > 1 ? `, חיתוך ${cut}` : ", בלי חיתוך"}${srcCut > cut ? ` (במקור חיתוך ${srcCut} אחרי השטאנץ: לא חיתוך גיליון)` : ""}`;
  // מה שהמשתמש כבר קבע (מקומות לחלק, שיבוץ) — לא נדרס
  const head = (
    await sql<{ planned: boolean; sum: number; changed: boolean }>`
    select coalesce(w.sheet_plan, '') like '%"applied":true%' as planned,
           case when (select count(*) > 1 and count(distinct upper(trim(p.item_code))) = 1 from wo_parts p where p.parent_wo_id = w.id) then w.sheet_ups
                else (select coalesce(sum(p.ups), 0)::int from wo_parts p where p.parent_wo_id = w.id) end as sum,
           case when (select count(*) > 1 and count(distinct upper(trim(p.item_code))) = 1 from wo_parts p where p.parent_wo_id = w.id)
                -- פריט אחד: נקבע = יח׳ במבלט נקבעו (לא units_open) והשורות בלי מקומות. מקום אחד לכל שורה = מספר השורות, לא נקבע
                then not w.units_open and not exists (select 1 from wo_parts p where p.parent_wo_id = w.id and p.ups <> 0)
                else exists (select 1 from wo_parts p where p.parent_wo_id = w.id and p.ups <> 1) end as changed
    from work_orders w where w.id = ${parentId} and w.plant_id = ${plantId}
  `
  )[0];
  if (head?.planned || head?.changed)
    return ` · יח׳ במבלט נשארו כפי שנקבעו (${head.sum}); במקור ${what}`;
  await sql`update work_orders set sheet_cut = ${cut} where id = ${parentId} and plant_id = ${plantId}`;
  try {
    await applyComboUnits(sql, parentId, units, 0);
    return ` · ${what} — כמו במקור`;
  } catch (e) {
    // מקום אחד במקור (ברירת המחדל, לא מידע על המבלט) — לא נכפה על איחוד
    if (units < 2) return ` · במקור ${what}: ${e instanceof Error ? e.message : "לא מתחלק בהרכב"} — קובעים בשורת השחרור או במתכנן הגיליון`;
    // כמה סוגים שלא נכנסים בהרכב שווה (243606: 4 מקומות, 9 פקעות): הגיליון מקבל את המקומות של המקור,
    // לחלקים אין עדיין מקומות (0) — משבצים לסטים ב"שיבוץ לפי מקומות" בשורת השחרור. לא מספר השורות
    const n = (await sql<{ n: number }>`select count(*)::int as n from wo_parts where parent_wo_id = ${parentId} and plant_id = ${plantId}`)[0]?.n ?? 0;
    await sql`update wo_parts set ups = 0 where parent_wo_id = ${parentId} and plant_id = ${plantId}`;
    // הגיליונות עד השיבוץ: כל ההזמנה על המקומות של המקור (COMB/0050: 56,000 על 8 → 7,000, לא 14,000)
    const total = Number((await sql<{ q: number }>`select coalesce(sum(qty), 0)::int as q from wo_parts where parent_wo_id = ${parentId} and plant_id = ${plantId}`)[0]?.q ?? 0);
    const sheets = Math.max(1, Math.ceil(total / units));
    await sql`update work_orders set sheet_ups = ${units}, sheet_plan = '', units_open = false, qty = ${sheets}, gross_qty = ${sheets} where id = ${parentId} and plant_id = ${plantId}`;
    return ` · ${what} — כמו במקור; ${n} פקעות על ${units} מקומות: משבצים לסטים בשורת השחרור`;
  }
}

/**
 * מאפייני הגיליון של האיחוד (התחנות עד הפיצול — נייר, הדפסה, פויל, למינציה, UV, שטאנץ) מהמקור. לאיחוד אין הזמנה
 * משלו — הוא על ההזמנה של החלק הראשון, ושם נשמרים. התחנות אחרי הפיצול (הדבקה, אריזה) — של כל חלק, לא נוגעים.
 * בלי זה רק החלקים קיבלו מאפיינים, והאיחוד (COMB/0012–0014 מ־243606) נשאר "לא הוזנו מאפיינים".
 */
async function sheetTraitsOf(sql: Awaited<ReturnType<typeof getSql>>, plantId: string, woId: string): Promise<string> {
  return (await sql<{ center_traits: string | null }>`select o.center_traits from work_orders w join orders o on o.id = w.order_id where w.id = ${woId} and w.plant_id = ${plantId} and o.plant_id = ${plantId}`)[0]?.center_traits ?? "";
}

/** sourceTraits — center_traits של המקור, כמו שהיו לפני שינוי (בשיבוץ האיחוד יכול לעבור להזמנה של חלק אחר) */
async function carrySheetTraits(
  sql: Awaited<ReturnType<typeof getSql>>,
  plantId: string,
  parentId: string,
  sourceTraits: string,
  centers: string[] | "all",
  /** שאר התחנות: ממלאים רק מה שחסר (כשהאב עובר להזמנה של בן אחר — מה שלבן משלו נשאר) */
  fillRest = false,
) {
  const rows = (await sql<{ target: string | null; target_traits: string | null }>`
    select o.id as target, o.center_traits as target_traits from work_orders w join orders o on o.id = w.order_id where w.id = ${parentId} and w.plant_id = ${plantId} and o.plant_id = ${plantId}
  `)[0];
  if (!rows?.target) return;
  const read = (raw: string | null) => {
    try {
      return JSON.parse(raw || "{}") as Record<string, unknown>;
    } catch {
      return {};
    }
  };
  const target = read(rows.target_traits);
  // מצבי ההרצה של המקור (אישור גרפי, גלופות / ראש הקמה שהוזמנו) לא עוברים (QA F5)
  const source = read(withoutRunState(sourceTraits));
  let changed = false;
  const override = new Set(centers === "all" ? Object.keys(source) : centers);
  const has = (v: unknown) => Boolean(v) && typeof v === "object" && Object.values(v as object).some((x) => (typeof x === "string" ? x.trim() !== "" : x != null));
  for (const [c, values] of Object.entries(source)) {
    if (!has(values)) continue;
    if (override.has(c) || (fillRest && !has(target[c]))) {
      target[c] = values;
      changed = true;
    }
  }
  if (changed) await sql`update orders set center_traits = ${JSON.stringify(target)} where id = ${rows.target} and plant_id = ${plantId}`;
}

async function copyRouteIntoCombo(
  sql: Awaited<ReturnType<typeof getSql>>,
  plantId: string,
  parentId: string,
  sourceWoId: string,
  choice: ChildChoice = {},
): Promise<{ sourceNo: string; note: string }> {
  const sources = await sql<{
    wo_no: string;
    sheet_ups: number;
    after_route: string | null;
    comb_code: string | null;
    legacy_no: string | null;
  }>`
    select wo_no, sheet_ups, after_route, comb_code, legacy_no from work_orders
    where id = ${sourceWoId} and plant_id = ${plantId} and status in ('released', 'done', 'held')
  `;
  const source = sources[0];
  if (!source) throw new MesError("הפקע להעתקה לא נמצאה");
  await refuseComboChild(sql, plantId, sourceWoId);
  const steps = await sql<{ center_id: string; split: boolean; cut_mult: boolean }>`
    select center_id, split, cut_mult from route_steps where work_order_id = ${sourceWoId} order by seq
  `;
  const parts = await sql<{ id: string; item_code: string; order_id: string }>`
    select id, item_code, order_id from wo_parts where parent_wo_id = ${parentId} and plant_id = ${plantId}
  `;
  const writeHead = async (head: { center_id: string; split: boolean; cut_mult: boolean }[]) => {
    await sql`delete from route_steps where work_order_id = ${parentId} and work_order_id in (select id from work_orders where plant_id = ${plantId})`;
    const marked = passes(head.map((step) => step.center_id));
    for (let i = 0; i < head.length; i++) {
      await sql`
        insert into route_steps (id, work_order_id, seq, center_id, status, rework, split, cut_mult)
        values (${crypto.randomUUID()}, ${parentId}, ${i + 1}, ${head[i]!.center_id}, ${i === 0 ? "active" : "pending"}, ${marked[i]!.rework}, ${head[i]!.split}, ${head[i]!.cut_mult})
      `;
    }
  };
  const label = source.comb_code
    ? `${source.wo_no} (${source.comb_code})`
    : source.wo_no;

  if (Number(source.sheet_ups) > 0) {
    const tail = parseAfter(source.after_route ?? "");
    // גיליון מהמערכת הישנה עם חיתוך אחרון אחרי השטאנץ (183414C): החיתוך מפריד את הסוגים, השטאנץ ×1 (הבעלים 2.12)
    const finalCut = (source.legacy_no ?? "").trim() ? finalCutSplit(steps.map((s) => s.center_id)) : -1;
    await writeHead(
      steps.map((step, i) => ({
        center_id: step.center_id,
        split: finalCut >= 0 ? i === finalCut : Boolean(step.split),
        cut_mult: finalCut >= 0 && i === finalCut ? false : Boolean(step.cut_mult),
      })),
    );
    await sql`update work_orders set after_route = ${JSON.stringify(tail)} where id = ${parentId} and plant_id = ${plantId}`;
    // מהמערכת הישנה: אין שם מאפיינים או ניתוב נפרדים לבנים — הכל לאב (הקומבינציה), והבנים הולכים אחריו
    if ((source.legacy_no ?? "").trim()) {
      await sql`update wo_parts set after_route = ${JSON.stringify(tail)} where parent_wo_id = ${parentId} and plant_id = ${plantId}`;
      await carrySheetTraits(sql, plantId, parentId, await sheetTraitsOf(sql, plantId, sourceWoId), "all");
      return {
        sourceNo: source.wo_no,
        note: `הועתקה מהקומבינציה ${label} (מהמערכת הישנה): כל הניתוב וכל המאפיינים לקומבינציה; הבנים הולכים אחריה${finalCut >= 0 ? " · החיתוך האחרון מפריד את הסוגים (השטאנץ על כל הגיליון)" : ""}`,
      };
    }
    // מהמערכת החדשה. האב — מאפייני הגיליון של האב במקור. הבנים:
    // כל הבנים במקור זהים (אותם מאפיינים ואותו המשך) — כל בן חדש מקבל את זה;
    // שונים — כל בן חדש מהבן במקור באותו תפקיד (מכסה / תחתית / במה עליונה, שם מבדיל בפרטים) — rules/child-match;
    // לא ברור — הולך אחרי האב, ונרשם בתנועה
    const kids = async (comboId: string) =>
      sql<{ id: string; order_id: string; after_route: string; item_code: string; description: string; details: string | null; center_traits: string | null }>`
        select p.id, p.order_id, p.after_route, p.item_code, o.description, coalesce(nullif(o.lot, ''), o.details) as details, o.center_traits
        from wo_parts p join orders o on o.id = p.order_id where p.parent_wo_id = ${comboId} and p.plant_id = ${plantId} and o.plant_id = ${plantId}
      `;
    const from = await kids(sourceWoId);
    // קומבינציה במקור בלי בנים (כל השורות הוצאו ממנה; COMB/0095 → COMB/0104, 16.12.2026 — "לא הצלחתי להשלים את הפעולה"):
    // אין בן מקביל לאף אחד — כמו מהמערכת הישנה: כל המאפיינים לאב, והבנים הולכים אחריו
    if (!from.length) {
      await sql`update wo_parts set after_route = ${JSON.stringify(tail)} where parent_wo_id = ${parentId} and plant_id = ${plantId}`;
      await carrySheetTraits(sql, plantId, parentId, await sheetTraitsOf(sql, plantId, sourceWoId), "all");
      return {
        sourceNo: source.wo_no,
        note: `הועתקה מהקומבינציה ${label}: כל הניתוב וכל המאפיינים לקומבינציה; במקור לא נשארו בנים, אז הבנים הולכים אחריה`,
      };
    }
    const to = await kids(parentId);
    const sameKids = from.length > 0 && from.every((k) => (k.center_traits || "{}") === (from[0]!.center_traits || "{}") && (k.after_route || "") === (from[0]!.after_route || ""));
    const pairs = sameKids
      ? new Map(to.map((t) => [t.id, from[0]!.id] as [string, string | null]))
      : matchChildren(
          from.map((k) => ({ id: k.id, itemCode: k.item_code, description: k.description, details: k.details ?? "" })),
          to.map((k) => ({ id: k.id, itemCode: k.item_code, description: k.description, details: k.details ?? "" })),
        );
    // מה שנבחר במסך גובר
    for (const part of to) if (part.order_id in choice) pairs.set(part.id, choice[part.order_id] || null);
    const unclear: string[] = [];
    for (const part of to) {
      const twin = from.find((k) => k.id === pairs.get(part.id));
      if (twin) await copyOrderAttrs(sql, plantId, part.order_id, twin.order_id);
      else unclear.push(part.item_code);
      const own = twin ? parseAfter(twin.after_route) : [];
      await sql`update wo_parts set after_route = ${JSON.stringify(own.length ? own : tail)} where id = ${part.id} and plant_id = ${plantId}`;
    }
    // האב (יושב על ההזמנה של הבן הראשון): הגיליון מהאב במקור; אחרי הפיצול — מה שהבן קיבל נשאר, ומה שחסר — מהאב
    await carrySheetTraits(sql, plantId, parentId, await sheetTraitsOf(sql, plantId, sourceWoId), steps.map((step) => step.center_id), true);
    return {
      sourceNo: source.wo_no,
      note:
        `הועתקה מהקומבינציה ${label}: לאב — הניתוב והמאפיינים שלו; ${sameKids ? "הבנים במקור זהים — כל בן מקבל את שלהם" : "לכל בן — מהבן באותו תפקיד במקור (תיאור / פרטים)"}` +
        (unclear.length ? ` · לא זוהה בן מקביל (הולכים אחרי האב): ${unclear.join(", ")}` : ""),
    };
  }

  const centers = steps.map((step) => step.center_id);
  const marked = steps.findIndex(
    (step) => step.split && step.center_id === SPLIT_CENTER,
  );
  const at = marked >= 0 ? marked : splitIndex(centers);
  if (at < 0) {
    throw new MesError(
      `בניתוב של פקע ${source.wo_no} אין שטאנץ. בקומבינציה החלקים נפרדים בשטאנץ, אז אי אפשר להעתיק ממנה ניתוב`,
    );
  }
  const splitPass = centers
    .slice(0, at + 1)
    .filter((id) => id === SPLIT_CENTER).length;
  const head = steps
    .slice(0, at + 1)
    .map((step, i) => ({
      center_id: step.center_id,
      split: splitPass > 1 && i === at,
      // סימון אחרי הפיצול נשאר בחוץ: הקומבינציה נגמרת בשטאנץ
      cut_mult: Boolean(step.cut_mult),
    }))
    .filter((step) => step.center_id !== "ship");
  const tail = centers.slice(at + 1);
  await writeHead(head);
  await sql`update work_orders set after_route = ${JSON.stringify(tail)} where id = ${parentId} and plant_id = ${plantId}`;
  await sql`update wo_parts set after_route = ${JSON.stringify(tail)} where parent_wo_id = ${parentId} and plant_id = ${plantId}`;
  await carrySheetTraits(sql, plantId, parentId, await sheetTraitsOf(sql, plantId, sourceWoId), "all");
  return {
    sourceNo: source.wo_no,
    note: `הועתקה מפקע ${label}: כל הניתוב. עד השטאנץ בקומבינציה, ואחריו לכל החלקים`,
  };
}

/** איחוד שמועתק מהצעת מחיר: כמו מפקע רגילה — עד השטאנץ בגיליון, ומה שאחריו לכל החלקים. ההצעה עצמה לא משתנה */
export async function copyQuoteIntoCombo(
  sql: Awaited<ReturnType<typeof getSql>>,
  plantId: string,
  parentId: string,
  quoteId: string,
): Promise<{ sourceNo: string; note: string }> {
  const quote = await loadQuote(sql, plantId, quoteId);
  const centers = quote.route;
  const at = splitIndex(centers);
  if (at < 0)
    throw new MesError(
      `בהצעה ${quote.quoteNo} אין שטאנץ. באיחוד החלקים נפרדים בשטאנץ, אז אי אפשר להעתיק ממנה ניתוב`,
    );
  const head = centers.slice(0, at + 1).filter((id) => id !== "ship");
  const marked = passes(head);
  await sql`delete from route_steps where work_order_id = ${parentId} and work_order_id in (select id from work_orders where plant_id = ${plantId})`;
  for (let i = 0; i < head.length; i++) {
    await sql`
      insert into route_steps (id, work_order_id, seq, center_id, status, rework, split)
      values (${crypto.randomUUID()}, ${parentId}, ${i + 1}, ${head[i]!}, ${i === 0 ? "active" : "pending"}, ${marked[i]!.rework}, false)
    `;
  }
  const tail = centers.slice(at + 1);
  await sql`update work_orders set after_route = ${JSON.stringify(tail)} where id = ${parentId} and plant_id = ${plantId}`;
  await sql`update wo_parts set after_route = ${JSON.stringify(tail)} where parent_wo_id = ${parentId} and plant_id = ${plantId}`;
  const parts = await sql<{
    order_id: string;
  }>`select order_id from wo_parts where parent_wo_id = ${parentId} and plant_id = ${plantId}`;
  for (const part of parts) {
    const current = await sql<{
      spec: string;
    }>`select spec from orders where id = ${part.order_id} and plant_id = ${plantId}`;
    if (!current[0]) continue;
    const spec = applyQuoteSpec(parseSpec(current[0].spec), quote);
    await sql`update orders set spec = ${JSON.stringify(spec)} where id = ${part.order_id} and plant_id = ${plantId}`;
  }
  return {
    sourceNo: quote.quoteNo,
    note: `הועתקה מהצעת מחיר ${quote.quoteNo}: עד השטאנץ בגיליון, ואחריו לכל החלקים. ההצעה לא השתנתה`,
  };
}

/** איחוד שעוד לא שוחרר (טיוטה) שהשורה חברה בו. שורה כזו לא מצטרפת בשקט לאיחוד אחר */
export async function draftComboOf(
  sql: Awaited<ReturnType<typeof getSql>>,
  plantId: string,
  orderId: string,
) {
  const rows = await sql<{
    parent_id: string;
    wo_no: string;
    comb_code: string | null;
    legacy_no: string | null;
  }>`
    select w.id as parent_id, w.wo_no, w.comb_code, w.legacy_no
    from wo_parts p join work_orders w on w.id = p.parent_wo_id
    where p.plant_id = ${plantId} and p.order_id = ${orderId} and w.status = 'draft'
    limit 1
  `;
  return rows[0] ?? null;
}

/** אחרי שחבר יוצא: יח׳ במבלט, גיליונות, מספר והשם הקצר מחושבים מחדש. המק״ט (COMB) נשאר */
export async function recomputeCombo(
  sql: Awaited<ReturnType<typeof getSql>>,
  plantId: string,
  parentId: string,
) {
  const head = (
    await sql<{
      comb_code: string | null;
      order_id: string;
      wo_no: string;
      sheet_ups: number;
      comb_auto_name: string;
    }>`select comb_code, order_id, wo_no, sheet_ups, comb_auto_name from work_orders where id = ${parentId} and plant_id = ${plantId}`
  )[0];
  const rows = await sql<{
    order_id: string;
    job_no: string;
    item_code: string;
    details: string;
    lot: string;
    qty: number;
    ups: number;
    description: string;
    due_date: unknown;
    spec: string | null;
    center_traits: string | null;
  }>`
    select p.order_id, o.job_no, p.item_code, o.details, coalesce(o.lot, '') as lot, p.qty, p.ups, o.description, o.due_date, o.spec, o.center_traits from wo_parts p join orders o on o.id = p.order_id
    where p.parent_wo_id = ${parentId} and p.plant_id = ${plantId} and o.plant_id = ${plantId}
  `;
  // הסדר של האיחוד המקורי נשמר (כפי שנבחרו), לא לפי מספר
  const was = (head?.wo_no ?? "").split("+");
  const rank = (jobNo: string) =>
    was.indexOf(jobNo) < 0 ? 1e9 : was.indexOf(jobNo);
  const parts = [...rows].sort(
    (a, b) =>
      rank(a.job_no) - rank(b.job_no) || a.job_no.localeCompare(b.job_no),
  );
  // פריט אחד (אותו מק״ט): יח׳ במבלט של הגיליון, גיליונות = כמות כוללת ÷ יח׳
  const single = oneItem(parts.map((part) => ({ item: part.item_code, role: part.lot })));
  const total = parts.reduce((sum, part) => sum + Number(part.qty), 0);
  // חלקים שעוד אין להם מקומות (משבצים לסטים): המקומות של המבלט נשארים, אחרת הגיליון נהיה 0 והשיבוץ מסרב לו
  const placed = parts.some((part) => Number(part.ups) > 0);
  const ups = single || !placed
    ? Math.max(1, Number(head?.sheet_ups) || 1)
    : parts.reduce((sum, part) => sum + Number(part.ups), 0);
  // לפני שיבוץ (לחלקים אין מקומות): כל ההזמנה על מקומות הגיליון — הכי מעט גיליונות שאפשר. לא החלק הגדול על מקום אחד
  // (בעלים 15.11, COMB/0050: 7 פקעות על 8 מקומות, 56,000 יח׳ → 7,000 גיליונות נטו; נרשם 14,000)
  const sheets = single || !placed
    ? Math.max(1, Math.ceil(total / ups))
    : Math.max(
        1,
        ...parts.map((part) =>
          Math.ceil(Number(part.qty) / Math.max(1, Number(part.ups))),
        ),
      );
  const sideOf = (await sql<{ id: string }>`select id from work_orders where plant_id = ${plantId} and wo_no = (select wo_no || 'D' from work_orders where id = ${parentId} and plant_id = ${plantId})`).map((r) => r.id);
  const parentNo = await freeMergedNo(sql, plantId, parts.map((part) => part.job_no), [parentId, ...sideOf]);
  const autoName = combName(
    parts.map((part) => ({
      itemCode: part.item_code,
      jobNo: part.job_no,
      description: part.description,
      dueDate: dayOf(part.due_date),
      dot: jobDot(part.center_traits, part.spec),
    })),
    head?.comb_code ?? "",
  );
  // שם שהוקלד (בעלים 2.11, COMB/0026: "שיניתי שם אך השם לא נקלט") נשאר. רק שם שהוא עדיין האוטומטי הקודם מתעדכן לפי החלקים
  const current = head?.comb_code ? ((await sql<{ description: string }>`select description from items where plant_id = ${plantId} and item_code = ${head.comb_code}`)[0]?.description ?? "") : "";
  const typedName = Boolean(current) && current !== (head?.comb_auto_name ?? "");
  const name = typedName ? current : autoName;
  const nextOrder = parts[0]?.order_id ?? head?.order_id ?? "";
  // האיחוד יושב על ההזמנה של החלק הראשון. עובר לחלק אחר (שיבוץ, שורה שיצאה) — מאפייני הגיליון שלו עוברים איתו,
  // אחרת הם נשארים על ההזמנה הקודמת והאיחוד מופיע "לא הוזנו מאפיינים"
  const movedFrom = head?.order_id && nextOrder && head.order_id !== nextOrder ? (await sql<{ center_traits: string | null }>`select center_traits from orders where id = ${head.order_id} and plant_id = ${plantId}`)[0]?.center_traits ?? "" : "";
  await sql`
    update work_orders set sheet_ups = ${ups}, qty = ${sheets}, gross_qty = ${sheets}, wo_no = ${parentNo},
           order_id = ${nextOrder}, comb_auto_name = ${autoName}
    where id = ${parentId} and plant_id = ${plantId}
  `;
  if (movedFrom) {
    const route = await sql<{ center_id: string }>`select center_id from route_steps where work_order_id = ${parentId} and work_order_id in (select id from work_orders where plant_id = ${plantId}) order by seq`;
    await carrySheetTraits(sql, plantId, parentId, movedFrom, route.map((r) => r.center_id), true);
  }
  await sql`update work_orders set linked = ${parentNo} where plant_id = ${plantId} and id in (select child_wo_id from wo_parts where parent_wo_id = ${parentId} and plant_id = ${plantId})`;
  if (head?.comb_code && !typedName)
    await sql`update items set description = ${name} where plant_id = ${plantId} and item_code = ${head.comb_code}`;
  // צד ב׳ (דו צדדי) הולך עם האיחוד: מספר ושם חדשים
  if (head) {
    const side = (
      await sql<{ id: string; order_id: string }>`
      select id, order_id from work_orders where plant_id = ${plantId} and wo_no = ${`${head.wo_no}D`} and status = 'draft' limit 1
    `
    )[0];
    if (side) {
      await sql`update work_orders set wo_no = ${`${parentNo}D`}, linked = ${parentNo}, qty = ${sheets}, gross_qty = ${sheets} where id = ${side.id} and plant_id = ${plantId}`;
      await sql`update orders set job_no = ${`${parentNo}D`}, description = ${`${name}${SIDE_MARK}`}, qty_for_wo = ${sheets}, gross_qty = ${sheets} where id = ${side.order_id} and plant_id = ${plantId}`;
      // החלק הראשון יצא: צד ב׳ עובר איתו ללקוח ולהזמנה של החלק הבא
      if (head.order_id !== nextOrder)
        await sql`update orders sb set customer = h.customer, order_no = h.order_no, internal_no = h.internal_no, order_code = h.order_code, qty_ordered = h.qty_ordered, details = h.details, lot = h.lot, due_date = h.due_date, due_waiting = h.due_waiting from orders h where sb.id = ${side.order_id} and sb.plant_id = ${plantId} and h.id = ${nextOrder} and h.plant_id = ${plantId}`;
    }
  }
  return { name, count: parts.length };
}

/** האיחוד מתבטל: הפקע המאוחדת נשארת בהיסטוריה (מבוטלת, עם ה־COMB), החברים חוזרים לשורות עצמאיות */
export async function cancelCombo(
  sql: Awaited<ReturnType<typeof getSql>>,
  plantId: string,
  userId: string,
  parentId: string,
  /** הטקסט בהיסטוריה. פונקציה: רצה אחרי שהחלקים יצאו, למי שהטקסט שלו תלוי במה שקרה להם */
  why: string | (() => Promise<string>),
) {
  const parts = await sql<{
    id: string;
    child_wo_id: string | null;
  }>`select id, child_wo_id from wo_parts where parent_wo_id = ${parentId} and plant_id = ${plantId}`;
  for (const part of parts) {
    if (part.child_wo_id)
      await sql`delete from work_orders where id = ${part.child_wo_id} and plant_id = ${plantId} and status in ('held', 'draft')`;
  }
  // הקישור לחברים נשמר בהיסטוריה (בתנועה); השורות עצמן חופשיות לפתיחה
  await sql`delete from wo_parts where parent_wo_id = ${parentId} and plant_id = ${plantId}`;
  const head = (
    await sql<{
      wo_no: string;
    }>`select wo_no from work_orders where id = ${parentId} and plant_id = ${plantId}`
  )[0];
  await sql`update work_orders set status = 'cancelled' where id = ${parentId} and plant_id = ${plantId} and status = 'draft'`;
  if (head)
    await sql`update work_orders set status = 'cancelled' where plant_id = ${plantId} and wo_no = ${`${head.wo_no}D`} and status = 'draft'`;
  await writeMovement(
    plantId,
    parentId,
    userId,
    "combo",
    typeof why === "string" ? why : await why(),
    await captureSnap(plantId, parentId, sql),
    sql,
  );
}

export type CombSide = { woId: string; quoteId: string };
export const sideOf = (raw: unknown): CombSide => {
  const o = obj(raw);
  return { woId: str(o.woId, 80), quoteId: str(o.quoteId, 80) };
};

export type MergeResult = {
  id: string;
  sheets: number;
  ups: number;
  code: string;
  name: string;
  woNo: string;
  members: { jobNo: string; itemCode: string; ups: number }[];
  /** דו צדדי: צד א׳ הוא הפקע המאוחדת, צד ב׳ נפתח עם D */
  sides: { a: string; b: string } | null;
  copied: string[];
};

/** איחוד כמה שורות לפקע אחת על אותו גיליון (COMB). אפשר דו צדדי, וכל צד יכול להעתיק מפקע או מהצעה */
export const mergeOrders = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const parts = Array.isArray(o.parts)
      ? o.parts.map((item) => {
          const row = obj(item);
          return {
            orderId: str(row.orderId, 80),
            qty: num(row.qty),
            ups: num(row.ups),
          };
        })
      : [];
    const sideA = sideOf(o.sideA);
    if (!sideA.woId && !sideA.quoteId) sideA.woId = str(o.sourceWoId, 80);
    return {
      parts: parts.filter((part) => part.orderId),
      name: str(o.name, 300),
      childChoice: Object.fromEntries(Object.entries(obj(o.childChoice)).slice(0, 60).map(([k, v]) => [str(k, 80), str(v, 80)])),
      sideA,
      twoSided: o.twoSided === true,
      sideB: sideOf(o.sideB),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MergeResult>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "production", "admin", "prepress");
      return createCombo(member, data);
    });
  });

export type MergeInput = {
  parts: { orderId: string; qty: number; ups: number }[];
  name: string;
  /** בנים שלא זוהו מול המקור — מה שנבחר במסך */
  childChoice?: ChildChoice;
  sideA: CombSide;
  twoSided: boolean;
  sideB: CombSide;
};

/** יצירת איחוד (COMB): משמש את "איחוד פקעות" ואת פיצול האיחוד לפי פריסות */
export async function createCombo(
  member: Member,
  data: MergeInput,
): Promise<MergeResult> {
  if (data.parts.length < 2) throw new MesError("סמנו לפחות שתי שורות לאיחוד");
  if (data.parts.some((part) => part.qty <= 0)) throw new MesError("לכל חלק צריך כמות");
  const sql = await getSql();
  const orders: {
    id: string;
    job_no: string;
    item_code: string;
    details: string;
    lot: string;
    description: string;
    due_date: unknown;
    spec: string | null;
    center_traits: string | null;
  }[] = [];
  for (const part of data.parts) {
    const rows = await sql<{
      id: string;
      job_no: string;
      item_code: string;
      details: string;
      lot: string;
      description: string;
      due_date: unknown;
      spec: string | null;
      center_traits: string | null;
      aux: boolean;
    }>`
      select id, job_no, item_code, details, coalesce(lot, '') as lot, description, due_date, spec, center_traits, aux from orders
      where plant_id = ${member.plantId} and id = ${part.orderId}
    `;
    const order = rows[0];
    if (!order) throw new MesError("אחד החלקים לא נמצא");
    if (order.aux) throw new MesError(`${order.item_code} הוא חומר עזר: לא נכנס לייצור, מחויב עם האספקה`);
    const busy = await sql<{ wo_no: string }>`
      select wo_no from work_orders
      where plant_id = ${member.plantId} and order_id = ${order.id} and status in ('released', 'done')
      limit 1
    `;
    if (busy[0]) throw new MesError(`פקע ${busy[0].wo_no} כבר ברצפה`);
    // חלק באיחוד שכבר ברצפה: הפקע הבן שלו (ממתינה לפיצול) הייתה נמחקת כאן
    const onFloor = (
      await sql<{ code: string }>`
      select coalesce(nullif(w.comb_code, ''), w.wo_no) as code from wo_parts p join work_orders w on w.id = p.parent_wo_id
      where p.plant_id = ${member.plantId} and p.order_id = ${order.id} and w.status in ('released', 'done') limit 1
    `
    )[0];
    if (onFloor)
      throw new MesError(
        `פקע ${order.job_no} כבר חלק מהאיחוד ${onFloor.code} שברצפה`,
      );
    const inCombo = await draftComboOf(sql, member.plantId, order.id);
    if (inCombo) {
      throw new MesError(
        `פקע ${order.job_no} כבר באיחוד ${inCombo.comb_code || inCombo.wo_no}. מוציאים אותה משם קודם, ואז מאחדים מחדש`,
      );
    }
    orders.push(order);
  }
  // אותו מק״ט בכל השורות (כמה תאריכים): פריט אחד על הגיליון — יח׳ במבלט של המבלט, לא מספר השורות.
  // פתוח (units_open, השדה ריק) עד שמעתיקים מפקע או מזינים בשורת השחרור; אין מקומות לשורות (ups 0)
  const single = oneItem(orders.map((o) => ({ item: o.item_code, role: o.lot })));
  if (!single && data.parts.some((part) => part.ups <= 0)) {
    throw new MesError("לכל חלק צריך כמות וכמה עותקים על הגיליון");
  }
  const ups = single ? 1 : data.parts.reduce((sum, part) => sum + part.ups, 0);
  if (!single && ups < 2) throw new MesError("על הגיליון צריכים להיות לפחות שני חלקים");
  // השם: מה שנכתב, ואם לא — הכלל הקצר (מק״ט → מספר פקע; אותו פריט פעם אחת; "מעורב" רק לפריטים שונים)
  // השם: מה שנכתב; אחרת לפי הכלל (מק״ט הקומבינציה · מבלט · תאריכים / מעורב) — אחרי שהמק״ט נקבע
  const autoNameOf = (code: string) =>
    combName(
      orders.map((o) => ({
        itemCode: o.item_code,
        jobNo: o.job_no,
        description: o.description,
        dueDate: dayOf(o.due_date),
        dot: jobDot(o.center_traits, o.spec),
      })),
      code,
    );
  // מחיקת הטיוטות ויצירת האיחוד בטרנזקציה אחת: כישלון באמצע לא מוחק את הפקעות המקוריות
  return withTransaction(async (sql) => {
    for (const order of orders) {
      await sql`
        delete from work_orders
        where plant_id = ${member.plantId} and order_id = ${order.id} and status in ('draft', 'held')
      `;
      // החלק נפתח קודם כדו צדדי: צד B שלו (טיוטה) יורד איתו. לאיחוד דו צדדי נפתח צד B משלו (QA F4)
      await dropSideB(sql, member.plantId, order.job_no);
    }
    const byId = new Map(orders.map((order) => [order.id, order]));
    const sheets = single
      ? data.parts.reduce((sum, part) => sum + part.qty, 0)
      : Math.max(...data.parts.map((part) => Math.ceil(part.qty / part.ups)));
    const first = byId.get(data.parts[0]?.orderId ?? "");
    if (!first) throw new MesError("החלק הראשון לא נמצא");
    // מספרים שלמים בלבד; תפוס (איחוד קודם של אותן שורות שבוטל) — מספר פנוי עם סיומת
    const parentNo = await freeMergedNo(sql, member.plantId, data.parts.map((part) => byId.get(part.orderId)?.job_no ?? ""));
    const parentId = crypto.randomUUID();
    const combCode = await takeCombCode(sql, member.plantId);
    const autoName = autoNameOf(combCode);
    const name = data.name || autoName;
    await sql`
      insert into items (id, plant_id, item_code, description)
      values (${crypto.randomUUID()}, ${member.plantId}, ${combCode}, ${name})
      on conflict (plant_id, item_code) do update set description = excluded.description
    `;
    await sql`
      insert into work_orders (
        id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by, sheet_ups, comb_code, units_open, comb_auto_name
      ) values (
        ${parentId}, ${member.plantId}, ${parentNo}, ${first.id}, ${sheets}, ${sheets},
        ${data.twoSided ? "דו צדדי" : "רגיל"}, ${""}, ${"draft"}, ${member.userId}, ${ups}, ${combCode}, ${single}, ${autoName}
      )
    `;
    for (const part of data.parts) {
      const order = byId.get(part.orderId);
      if (!order) continue;
      const childId = crypto.randomUUID();
      await sql`
        insert into work_orders (
          id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by
        ) values (
          ${childId}, ${member.plantId}, ${order.job_no}, ${order.id}, ${part.qty}, ${part.qty},
          ${"רגיל"}, ${parentNo}, ${"held"}, ${member.userId}
        )
      `;
      await sql`
        insert into wo_parts (
          id, plant_id, parent_wo_id, order_id, child_wo_id, item_code, description, qty, ups
        ) values (
          ${crypto.randomUUID()}, ${member.plantId}, ${parentId}, ${order.id}, ${childId},
          ${order.item_code}, ${order.description}, ${part.qty}, ${single ? 0 : part.ups}
        )
      `;
    }
    const copied: string[] = [];
    // צד א׳ (הפקע המאוחדת): מפקע קיימת (גם סגורה) או מהצעה. המקור לא משתנה
    if (data.sideA.quoteId || data.sideA.woId) {
      const done = data.sideA.quoteId
        ? await copyQuoteIntoCombo(
            sql,
            member.plantId,
            parentId,
            data.sideA.quoteId,
          )
        : await copyIntoCombo(sql, member.plantId, parentId, data.sideA.woId, data.childChoice ?? {});
      await sql`update work_orders set linked = ${done.sourceNo} where id = ${parentId} and plant_id = ${member.plantId}`;
      await writeMovement(
        member.plantId,
        parentId,
        member.userId,
        "route",
        done.note,
        await captureSnap(member.plantId, parentId, sql),
        sql,
      );
      copied.push(`צד א׳ מ־${done.sourceNo}`);
    }
    let sideB = "";
    if (data.twoSided) {
      await syncSideB(sql, member.plantId, member.userId, parentId);
      const side = (
        await sql<{ id: string; order_id: string; wo_no: string }>`
        select id, order_id, wo_no from work_orders where plant_id = ${member.plantId} and wo_no = ${`${parentNo}D`} and status = 'draft' limit 1
      `
      )[0];
      if (!side) throw new MesError("צד ב׳ לא נפתח");
      sideB = side.wo_no;
      // בלי מקור משלו: מהמקור של צד א׳ — מקור דו צדדי: מצד ב׳ שלו; חד צדדי / הצעה: הכל כמו צד א׳
      if (!data.sideB.quoteId && !data.sideB.woId && (data.sideA.woId || data.sideA.quoteId)) {
        const note = await sideBFromSource(sql, member.plantId, parentId, data.sideA.woId);
        if (note) copied.push(note.replace(/^ · /, ""));
      }
      // צד ב׳ יכול לקחת פקע אחרת או הצעה אחרת משל עצמו
      if (data.sideB.quoteId) {
        await copyFromQuote(
          sql,
          member.plantId,
          side.order_id,
          side.id,
          data.sideB.quoteId,
          false,
        );
        const q = (
          await sql<{
            quote_no: string;
          }>`select quote_no from quotes where id = ${data.sideB.quoteId} and plant_id = ${member.plantId}`
        )[0];
        await sql`update work_orders set linked = ${q?.quote_no ?? parentNo} where id = ${side.id} and plant_id = ${member.plantId}`;
        copied.push(`צד ב׳ מ־${q?.quote_no ?? "הצעה"}`);
      } else if (data.sideB.woId) {
        await copyExistingJob(
          sql,
          member.plantId,
          side.order_id,
          side.id,
          data.sideB.woId,
        );
        await sql`update work_orders set job_type = 'דו צדדי' where id = ${side.id} and plant_id = ${member.plantId}`;
        const src = (
          await sql<{
            wo_no: string;
          }>`select wo_no from work_orders where id = ${data.sideB.woId} and plant_id = ${member.plantId}`
        )[0];
        await sql`update work_orders set linked = ${src?.wo_no ?? parentNo} where id = ${side.id} and plant_id = ${member.plantId}`;
        copied.push(`צד ב׳ מ־${src?.wo_no ?? "פקע"}`);
      }
    }
    await writeMovement(
      member.plantId,
      parentId,
      member.userId,
      "combo",
      `נפתח איחוד ${combCode} «${name}»: ${orders.map((order) => order.job_no).join(", ")}${data.twoSided ? ` · דו צדדי, צד ב׳ ${sideB}` : ""}`,
      await captureSnap(member.plantId, parentId, sql),
      sql,
    );
    // אחרי ההעתקה: יח׳ במבלט וגיליונות כמו שנשמרו (פריט אחד בלי העתקה — עוד לא נקבעו: 0)
    const saved = (
      await sql<{ qty: number; sheet_ups: number; units_open: boolean }>`select qty, sheet_ups, units_open from work_orders where id = ${parentId} and plant_id = ${member.plantId}`
    )[0];
    return {
      id: parentId,
      sheets: saved?.units_open ? 0 : Number(saved?.qty ?? sheets),
      ups: saved?.units_open ? 0 : Number(saved?.sheet_ups ?? ups),
      code: combCode,
      name,
      woNo: parentNo,
      members: data.parts.map((part) => ({
        jobNo: byId.get(part.orderId)?.job_no ?? "",
        itemCode: byId.get(part.orderId)?.item_code ?? "",
        ups: single ? 0 : part.ups,
      })),
      sides: data.twoSided ? { a: parentNo, b: sideB } : null,
      copied,
    };
  });
}

/**
 * אחרי שחלק יצא: הכמויות מחושבות מההזמנות, לא ממה שנשאר מהחישוב הקודם. אחרי שמירה כל חלק מחזיק את מה שהגיליון מוציא,
 * אז חלק גדול שיצא היה משאיר את הגיליונות שלו. שיבוץ שהוחל לא תקף להרכב החדש: הוא יורד, המקומות של המבלט נשארים, וחלון השיבוץ נפתח שוב.
 * צד ב׳ מקבל רק את כמות הגיליונות. לא syncSideB: הוא היה דורס תהליך של צד ב׳ שבא מהצעה או מעריכה, ופותח צד ב׳ שני כשהאמיתי כבר ברצפה.
 */
async function settleAfterLeave(
  sql: Awaited<ReturnType<typeof getSql>>,
  plantId: string,
  parentId: string,
  before: { sheet_ups: number; sheet_plan: string },
) {
  const wo = (await sql<{ units_open: boolean }>`select units_open from work_orders where id = ${parentId} and plant_id = ${plantId}`)[0];
  if (wo?.units_open) return;
  const parts = await sql<{ ups: number; item_code: string; lot: string }>`select p.ups, p.item_code, coalesce(o.lot, '') as lot from wo_parts p left join orders o on o.id = p.order_id and o.plant_id = ${plantId} where p.parent_wo_id = ${parentId} and p.plant_id = ${plantId}`;
  const places = Math.max(1, Number(before.sheet_ups) || 1);
  let sheets = 0;
  if (oneItem(parts.map((part) => ({ item: part.item_code, role: part.lot })))) {
    // נשאר פריט אחד: יח׳ במבלט של המבלט, והשורות בלי מקומות משלהן
    await sql`update work_orders set sheet_plan = '' where id = ${parentId} and plant_id = ${plantId}`;
    sheets = (await applyComboUnits(sql, parentId, places, 0)).sheets;
  } else if (parts.every((part) => Number(part.ups) > 0)) {
    const used = parts.reduce((sum, part) => sum + Number(part.ups), 0);
    // היה תכנון למבלט: המקומות שהתפנו נשארים ריקים בגיליון, גם אחרי שמירה הבאה. בלי "applied", אז חלון השיבוץ נפתח שוב
    const empty = before.sheet_plan && places > used ? places - used : 0;
    await sql`update work_orders set sheet_plan = ${empty ? JSON.stringify({ slots: places, empty, layout: [] }) : ""} where id = ${parentId} and plant_id = ${plantId}`;
    sheets = (await applyComboUnits(sql, parentId, used, 0)).sheets;
  } else {
    await sql`update work_orders set sheet_plan = '' where id = ${parentId} and plant_id = ${plantId}`;
    return;
  }
  const side = (await sql<{ id: string; order_id: string }>`
    select s.id, s.order_id from work_orders s join work_orders p on s.wo_no = p.wo_no || 'D' and s.plant_id = p.plant_id
    where p.id = ${parentId} and p.plant_id = ${plantId} and s.status = 'draft' limit 1
  `)[0];
  if (side) {
    await sql`update work_orders set qty = ${sheets}, gross_qty = ${sheets} where id = ${side.id} and plant_id = ${plantId}`;
    await sql`update orders set qty_for_wo = ${sheets}, gross_qty = ${sheets} where id = ${side.order_id} and plant_id = ${plantId}`;
  }
}

/** הוצאת שורה מאיחוד (מסך השחרור): רק היא יוצאת, השאר נשאר והשם מחושב מחדש. נשארה אחת — האיחוד מתבטל (ה־COMB נשאר בהיסטוריה) */
export const leaveCombo = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(
    async ({
      data: orderId,
      context,
    }): Promise<
      Result<{ code: string; name: string; left: number; cancelled: boolean; back: string[]; toAux: string[] }>
    > => {
      return settle(async () => {
        const member = await requireMember(context.userId);
        requireRole(member, "production", "admin", "prepress");
        return withTransaction(async (sql) => {
          const combo = await draftComboOf(sql, member.plantId, orderId);
          if (!combo) throw new MesError("השורה לא באיחוד פתוח");
          if (combo.legacy_no) throw new MesError(`${combo.comb_code || combo.wo_no} הוא גיליון מהמערכת הישנה, ולא מוציאים ממנו פקע כאן`);
          const before = (await sql<{ sheet_ups: number; sheet_plan: string }>`select sheet_ups, coalesce(sheet_plan, '') as sheet_plan from work_orders where id = ${combo.parent_id} and plant_id = ${member.plantId}`)[0]!;
          // מה שבאמת חוזר למסך הפתיחה: לא שורה שבוטלה בהזמנה או בארכיון, ולא שורה שעוברת לחומר עזר לפי הכרטיס
          const freed = async (orderIds: string[]) => {
            const moved = await auxFollowCard(sql, member.plantId, orderIds);
            const lines = await sql<{ id: string; job_no: string; gone: boolean }>`
              select id, job_no, (cancelled_at is not null or archived_at is not null) as gone from orders where plant_id = ${member.plantId} and id in (select jsonb_array_elements_text(${JSON.stringify(orderIds)}::jsonb))
            `;
            return {
              back: lines.filter((l) => !l.gone && !moved.includes(l.id)).map((l) => l.job_no).sort(),
              toAux: lines.filter((l) => moved.includes(l.id)).map((l) => l.job_no).sort(),
            };
          };
          const part = (
            await sql<{
              id: string;
              child_wo_id: string | null;
              job_no: string;
            }>`
          select p.id, p.child_wo_id, o.job_no from wo_parts p join orders o on o.id = p.order_id
          where p.parent_wo_id = ${combo.parent_id} and p.plant_id = ${member.plantId} and o.plant_id = ${member.plantId} and p.order_id = ${orderId} limit 1
        `
          )[0];
          if (!part) throw new MesError("השורה לא באיחוד פתוח");
          if (part.child_wo_id)
            await sql`delete from work_orders where id = ${part.child_wo_id} and plant_id = ${member.plantId} and status in ('held', 'draft')`;
          await sql`delete from wo_parts where id = ${part.id} and plant_id = ${member.plantId}`;
          const left =
            Number(
              (
                await sql<{
                  n: number;
                }>`select count(*)::int as n from wo_parts where parent_wo_id = ${combo.parent_id} and plant_id = ${member.plantId}`
              )[0]?.n,
            ) || 0;
          const code = combo.comb_code || combo.wo_no;
          if (left < 2) {
            const rest = await sql<{ order_id: string }>`select order_id from wo_parts where parent_wo_id = ${combo.parent_id} and plant_id = ${member.plantId}`;
            let out: Awaited<ReturnType<typeof freed>> = { back: [], toAux: [] };
            await cancelCombo(sql, member.plantId, member.userId, combo.parent_id, async () => {
              out = await freed([orderId, ...rest.map((r) => r.order_id)]);
              return `פקע ${part.job_no} יצאה מהאיחוד ${code}. נשארה שורה אחת, אז האיחוד בוטל. ${out.back.length ? `חזרו לפתיחה: ${out.back.join(", ")}` : "לא חזרה שורה לפתיחה"}`;
            });
            return { code, name: "", left, cancelled: true, ...out };
          }
          const next = await recomputeCombo(
            sql,
            member.plantId,
            combo.parent_id,
          );
          await settleAfterLeave(sql, member.plantId, combo.parent_id, before);
          const out = await freed([orderId]);
          await writeMovement(
            member.plantId,
            combo.parent_id,
            member.userId,
            "combo",
            `פקע ${part.job_no} יצאה מהאיחוד ${code}. השם עכשיו «${next.name}»`,
            await captureSnap(member.plantId, combo.parent_id, sql),
            sql,
          );
          return { code, name: next.name, left, cancelled: false, ...out };
        });
      });
    },
  );

/** שינוי שם של פקע מאוחדת אחרי שנוצרה (מסך השחרור). ריק — חזרה לשם האוטומטי. נרשם בתנועות, וצד ב׳ הולך איתה */
export const renameCombo = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { woId: str(o.woId, 80), name: str(o.name, 300).trim() };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ name: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "production", "admin", "prepress");
      return withTransaction(async (sql) => {
        const wo = (await sql<{ id: string; wo_no: string; comb_code: string | null; comb_auto_name: string }>`
          select id, wo_no, comb_code, comb_auto_name from work_orders
          where id = ${data.woId} and plant_id = ${member.plantId} and coalesce(comb_code, '') <> '' and status <> 'cancelled'
        `)[0];
        if (!wo?.comb_code) throw new MesError("רק לפקע מאוחדת משנים כאן שם");
        const before = (await sql<{ description: string }>`select description from items where plant_id = ${member.plantId} and item_code = ${wo.comb_code}`)[0]?.description ?? "";
        const name = data.name || wo.comb_auto_name || before;
        if (name === before) return { name };
        await sql`update items set description = ${name} where plant_id = ${member.plantId} and item_code = ${wo.comb_code}`;
        await sql`
          update orders set description = ${`${name}${SIDE_MARK}`}
          where id in (select order_id from work_orders where plant_id = ${member.plantId} and wo_no = ${`${wo.wo_no}D`} and status <> 'cancelled')
        `;
        await writeMovement(member.plantId, wo.id, member.userId, "combo", `שם הפקע: «${before}» ← «${name}»`, await captureSnap(member.plantId, wo.id, sql), sql);
        return { name };
      });
    });
  });

/** פירוק מלא של איחוד שעוד לא שוחרר. כל השורות חוזרות לפתיחה; ה־COMB נשאר בהיסטוריה כמבוטל */
export const dissolveCombo = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(
    async ({
      data: parentId,
      context,
    }): Promise<Result<{ code: string; freed: number }>> => {
      return settle(async () => {
        const member = await requireMember(context.userId);
        requireRole(member, "production", "admin", "prepress");
        return withTransaction(async (sql) => {
          const head = (
            await sql<{
              wo_no: string;
              comb_code: string | null;
              status: string;
            }>`
          select wo_no, comb_code, status from work_orders where id = ${parentId} and plant_id = ${member.plantId} and sheet_ups > 0
        `
          )[0];
          if (!head) throw new MesError("האיחוד לא נמצא");
          if (head.status !== "draft")
            throw new MesError(
              "האיחוד כבר שוחרר לרצפה. מפרקים רק איחוד שעוד לא שוחרר",
            );
          const code = head.comb_code || head.wo_no;
          const freedOrders = await sql<{ order_id: string; cancelled: boolean }>`
            select p.order_id, o.cancelled_at is not null as cancelled from wo_parts p join orders o on o.id = p.order_id where p.parent_wo_id = ${parentId}
          `;
          // מה שבאמת חוזר למסך הפתיחה: לא שורה שבוטלה בהזמנה, ולא שורה שעוברת לחומר עזר לפי הכרטיס
          let freed = 0;
          await cancelCombo(sql, member.plantId, member.userId, parentId, async () => {
            const toAux = await auxFollowCard(sql, member.plantId, freedOrders.map((r) => r.order_id));
            freed = freedOrders.filter((r) => !r.cancelled && !toAux.includes(r.order_id)).length;
            return `האיחוד ${code} פורק. ${freed} שורות חזרו לפתיחה`;
          });
          return { code, freed };
        });
      });
    },
  );

export const peekCombCode = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<string>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const sql = await getSql();
      await ensureCounter(sql, member.plantId);
      const rows = await sql<{ n: number }>`
        select next_comb as n from plant_counters where plant_id = ${member.plantId}
      `;
      const n = Number(rows[0]?.n) || 1;
      return `COMB/${String(n).padStart(4, "0")}`;
    });
  });

/**
 * שיבוץ איחוד לפי מקומות בגיליון (slot-plan.ts): לכל פקע מקומות לפי היחס בין הכמויות, על הכי מעט גיליונות.
 * פריסה אחת — האיחוד מתעדכן. כמה פריסות — כל פריסה היא הרצה נפרדת (לוחות משלה), ולכן איחוד נפרד: הראשונה נשארת
 * באיחוד הזה, וכל פריסה נוספת נפתחת כאיחוד חדש. כמות ההזמנה לא משתנה; מה שיוצא ועודף נרשמים לכל פקע.
 * איחוד חדש מקבל מהאיחוד המקורי את הניתוב (עד הפיצול, ולכל חלק — הניתוב שלו אחריו) ואת מאפייני הגיליון
 * (נייר, הדפסה, מבלט…) — כמו שהועתקו אליו (COMB/0013, COMB/0014 שפוצלו מ־COMB/0012 נשארו "בלי תהליך").
 * רק לאיחוד שעוד לא שוחרר.
 */
export const applySlotPlan = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const extra: Record<string, number> = {};
    for (const [k, v] of Object.entries(obj(o.extra)))
      if (Math.trunc(Number(v)))
        extra[str(k, 40)] = Math.max(
          -1000,
          Math.min(1000, Math.trunc(Number(v))),
        );
    // גיליונות לפריסה (סט) שהמשתמש שינה: { מספר פריסה: גיליונות }
    const sheets: Record<string, number> = {};
    for (const [k, v] of Object.entries(obj(o.sheets)))
      if (Math.trunc(Number(v)) > 0 && /^[1-9]$/.test(k))
        sheets[k] = Math.min(1_000_000, Math.trunc(Number(v)));
    // האפשרות לסטים שנבחרה במסך: לכל סט — מספרי הפקעות
    const groups = Array.isArray(o.groups)
      ? o.groups.slice(0, 12).map((g) => (Array.isArray(g) ? g.slice(0, 40).map((x) => str(x, 40)).filter(Boolean) : [])).filter((g) => g.length)
      : [];
    return {
      woId: str(o.woId, 80),
      slots: num(o.slots),
      oneLayout: o.oneLayout === true,
      cut: Math.max(1, Math.min(MAX_CUT, Math.floor(num(o.cut)) || 1)),
      extra,
      sheets,
      groups,
      // שיבוץ שהמסך עשה לבד, בלי שמישהו ביקש: לא דורס שיבוץ שנעשה בינתיים ממסך אחר
      auto: o.auto === true,
    };
  })
  .middleware([authMiddleware])
  .handler(
    async ({
      data,
      context,
    }): Promise<Result<{ plan: SlotPlan; combos: string[] }>> => {
      return settle(async () => {
        const member = await requireMember(context.userId);
        requireRole(member, "production", "admin", "prepress");
        if (!Number.isInteger(data.slots) || data.slots < 2)
          throw new MesError("מספר המקומות בגיליון צריך להיות לפחות 2");
        const sql = await getSql();
        const head = (
          await sql<{
            id: string;
            status: string;
            comb_code: string | null;
            wo_no: string;
            sheet_plan: string | null;
            legacy_no: string | null;
          }>`
        select id, status, comb_code, wo_no, sheet_plan, legacy_no from work_orders where id = ${data.woId} and plant_id = ${member.plantId} and sheet_ups > 0
      `
        )[0];
        if (!head) throw new MesError("האיחוד לא נמצא");
        if (head.status !== "draft")
          throw new MesError("האיחוד כבר שוחרר לרצפה. משבצים רק לפני שחרור");
        if (data.auto && (head.legacy_no ?? "") !== "")
          throw new MesError(`${head.wo_no} מהמערכת הישנה: משבצים במסך השיבוץ`);
        if (data.auto && (head.sheet_plan ?? "") !== "")
          throw new MesError(`${head.comb_code || head.wo_no} כבר שובץ או תוכנן במסך אחר`);
        const parts = await sql<{
          id: string;
          order_id: string;
          child_wo_id: string | null;
          job_no: string;
          ordered: number;
          qty: number;
          item_code: string;
          lot: string;
          cancelled: boolean;
        }>`
        select p.id, p.order_id, p.child_wo_id, o.job_no, o.qty_ordered as ordered, p.qty, p.item_code, coalesce(o.lot, '') as lot, o.cancelled_at is not null as cancelled
        from wo_parts p join orders o on o.id = p.order_id where p.parent_wo_id = ${head.id} and p.plant_id = ${member.plantId} and o.plant_id = ${member.plantId} order by o.job_no
      `;
        // שורה שבוטלה בהזמנה: לא משבצים לבד מקומות לפקע שלא תיוצר
        const gone = parts.find((p) => p.cancelled);
        if (data.auto && gone) throw new MesError(`פקע ${gone.job_no} בוטלה בהזמנה: משבצים במסך השיבוץ`);
        // פריט אחד (אותו מק״ט בכל השורות): אין חלוקת מקומות — רק יח׳ במבלט בשורת השחרור
        if (oneItem(parts.map((p) => ({ item: p.item_code, role: p.lot }))))
          throw new MesError("כל השורות באותו מק״ט: אין שיבוץ מקומות — קובעים יח׳ במבלט בשורת השחרור");
        const slotParts = parts.map((p) => ({
          label: p.job_no,
          qty: Number(p.ordered) > 0 ? Number(p.ordered) : Number(p.qty),
        }));
        // האפשרות שנבחרה במסך; בלי — הכי מעט גיליונות
        const base = data.groups.length
          ? planFromGroups(slotParts, data.slots, data.groups)
          : planBySlots(slotParts, data.slots, data.oneLayout ? 1 : 3);
        if (!base)
          throw new MesError(
            `אי אפשר לשבץ: ${parts.length} פקעות ו־${data.slots} מקומות בלבד`,
          );
        // תיקון ידני של המקומות לפקע (+ מקום ריק, − מקום): מה שיוצא ממנה משתנה, עודף או חסר מוצגים
        const slotted = addSlots(base, data.extra);
        if (typeof slotted === "string") throw new MesError(slotted);
        // גיליונות שנקבעו לפריסה אחת — רק היא משתנה, השאר כמו שחושבו
        const plan = setLayoutSheets(slotted, data.sheets);
        if (typeof plan === "string") throw new MesError(plan);
        const code = head.comb_code || head.wo_no;
        // מה שהאיחוד המקורי קיבל (העתקה / ניתוב): עובר לכל איחוד חדש של פריסה — לפני שהחלקים יוצאים ממנו
        const headRoute = await sql<{ center_id: string; split: boolean; cut_mult: boolean }>`
          select center_id, split, cut_mult from route_steps where work_order_id = ${head.id} order by seq
        `;
        const headWo = (await sql<{ order_id: string; after_route: string | null; job_type: string; linked: string | null }>`
          select order_id, after_route, job_type, linked from work_orders where id = ${head.id} and plant_id = ${member.plantId}
        `)[0]!;
        // מאפייני הגיליון של האיחוד לפני השיבוץ (אחריו הוא יכול לשבת על ההזמנה של חלק אחר)
        const headTraits = await sheetTraitsOf(sql, member.plantId, head.id);
        const partAfter = new Map(
          (await sql<{ order_id: string; after_route: string | null }>`select order_id, after_route from wo_parts where parent_wo_id = ${head.id} and plant_id = ${member.plantId}`).map((r) => [r.order_id, r.after_route ?? ""]),
        );
        const carryFromHead = async (comboId: string) => {
          const marked = passes(headRoute.map((step) => step.center_id));
          await sql`delete from route_steps where work_order_id = ${comboId} and work_order_id in (select id from work_orders where plant_id = ${member.plantId})`;
          for (let i = 0; i < headRoute.length; i++) {
            await sql`
              insert into route_steps (id, work_order_id, seq, center_id, status, rework, split, cut_mult)
              values (${crypto.randomUUID()}, ${comboId}, ${i + 1}, ${headRoute[i]!.center_id}, ${i === 0 ? "active" : "pending"}, ${marked[i]!.rework}, ${Boolean(headRoute[i]!.split)}, ${Boolean(headRoute[i]!.cut_mult)})
            `;
          }
          await sql`update work_orders set after_route = ${headWo.after_route ?? ""}, job_type = ${headWo.job_type || "רגיל"} where id = ${comboId} and plant_id = ${member.plantId}`;
          // מאפייני הגיליון (עד הפיצול) מהאיחוד המקורי; מה שאחרי הפיצול — של כל חלק, נשאר שלו
          await carrySheetTraits(sql, member.plantId, comboId, headTraits, headRoute.map((step) => step.center_id), true);
          const parts = await sql<{ id: string; order_id: string }>`select id, order_id from wo_parts where parent_wo_id = ${comboId} and plant_id = ${member.plantId}`;
          for (const p of parts) {
            const after = partAfter.get(p.order_id);
            if (after) await sql`update wo_parts set after_route = ${after} where id = ${p.id} and plant_id = ${member.plantId}`;
          }
        };
        // פריסה של פקע אחת: פקע רגילה במסך השחרור, עם מה שהאיחוד כבר קיבל. התהליך: עד הפיצול של האיחוד, ואחריו מה שנקבע לפקע
        const draftForLayout = async (orderId: string, jobNo: string, slots: number, sheets: number) => {
          const twoSided = headWo.job_type === "דו צדדי";
          const id = crypto.randomUUID();
          await sql`
            insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, qty_in_sheets, job_type, linked, sheet_cut, status, created_by)
            values (${id}, ${member.plantId}, ${jobNo}, ${orderId}, ${sheets}, ${sheets}, ${slots > 1}, ${twoSided ? "דו צדדי" : "רגיל"}, ${headWo.linked ?? ""}, ${data.cut}, 'draft', ${member.userId})
          `;
          if (headRoute.length) {
            const tail = parseAfter(partAfter.get(orderId) || headWo.after_route || "");
            const centers = endAtShip([...headRoute.map((step) => step.center_id), ...tail]);
            const marked = passes(centers);
            for (let i = 0; i < centers.length; i++) {
              await sql`
                insert into route_steps (id, work_order_id, seq, center_id, status, rework, split, cut_mult)
                values (${crypto.randomUUID()}, ${id}, ${i + 1}, ${centers[i]!}, ${i === 0 ? "active" : "pending"}, ${marked[i]!.rework}, ${Boolean(headRoute[i]?.split)}, ${Boolean(headRoute[i]?.cut_mult)})
              `;
            }
            await carrySheetTraits(sql, member.plantId, id, headTraits, headRoute.map((step) => step.center_id), true);
          }
          if (twoSided) await syncSideB(sql, member.plantId, member.userId, id);
          await writeMovement(member.plantId, id, member.userId, "combo", `נפתחה משיבוץ ${code}: ${slots} בגיליון × ${sheets} גיליונות`, await captureSnap(member.plantId, id, sql), sql);
        };
        const sizeOf = (layout: number) =>
          plan.rows.filter((r) => r.layout === layout).length;
        // נשארת באיחוד הזה: הפריסה הראשונה שיש בה לפחות שתי פקעות. פריסה של פקע אחת — גיליון שלם שלה, פקע רגילה
        const stay = plan.layouts.findIndex((_, i) => sizeOf(i + 1) > 1) + 1;
        const moving = parts
          .map((p, i) => ({ p, row: plan.rows[i]! }))
          .filter((x) => x.row.layout !== stay);
        for (const { p } of moving) {
          if (p.child_wo_id)
            await sql`delete from work_orders where id = ${p.child_wo_id} and plant_id = ${member.plantId} and status in ('held', 'draft')`;
          await sql`delete from wo_parts where id = ${p.id} and plant_id = ${member.plantId}`;
        }
        // הפריסה הראשונה: מקומות לכל פקע, ומה שייצא ממנה
        for (let i = 0; i < parts.length; i++) {
          const row = plan.rows[i]!;
          if (row.layout !== stay) continue;
          await sql`update wo_parts set ups = ${row.slots}, qty = ${row.produced} where id = ${parts[i]!.id} and plant_id = ${member.plantId}`;
          if (parts[i]!.child_wo_id)
            await sql`update work_orders set qty = ${row.produced}, gross_qty = ${row.produced} where id = ${parts[i]!.child_wo_id} and plant_id = ${member.plantId} and status in ('held', 'draft')`;
        }
        const combos: string[] = [];
        // הגיליון: כל המקומות (גם ריקים), ותכנון — כדי שהמסך יראה 40 מקומות ולא רק את סכום התפוסים
        const keepSlots = async (parentId: string, layout: number) => {
          const lay = plan.layouts[layout - 1]!;
          await sql`
          update work_orders set sheet_ups = ${data.slots}, sheet_cut = ${data.cut},
                 sheet_plan = ${JSON.stringify({ slots: data.slots, empty: lay.empty, sheets: lay.sheets, layout: [], applied: true })}
          where id = ${parentId} and plant_id = ${member.plantId}
        `;
        };
        if (stay) {
          await recomputeCombo(sql, member.plantId, head.id);
          await keepSlots(head.id, stay);
          combos.push(code);
        } else {
          await cancelCombo(
            sql,
            member.plantId,
            member.userId,
            head.id,
            `האיחוד ${code} פוצל לפי שיבוץ: כל פקע על גיליון משלה`,
          );
        }
        for (let li = 1; li <= plan.layouts.length; li++) {
          if (li === stay) continue;
          const group = moving.filter((x) => x.row.layout === li);
          if (!group.length) continue;
          if (group.length === 1) {
            // פריסה של פקע אחת: גיליון שלם שלה — פקע רגילה עם יחידות במבלט, לא איחוד. נשארת במסך השחרור (בעלים 4.11: "שובץ ומיד נעלם")
            const only = group[0]!;
            await sql`update orders set per_sheet = ${only.row.slots}, qty_for_wo = ${only.row.sheets}, gross_qty = ${only.row.sheets} where id = ${only.p.order_id} and plant_id = ${member.plantId}`;
            const toAux = await auxFollowCard(sql, member.plantId, [only.p.order_id]);
            const cancelled = (await sql<{ cancelled: boolean }>`select cancelled_at is not null as cancelled from orders where id = ${only.p.order_id} and plant_id = ${member.plantId}`)[0]?.cancelled;
            if (!toAux.length && !cancelled) await draftForLayout(only.p.order_id, only.p.job_no, only.row.slots, only.row.sheets);
            combos.push(
              toAux.length
                ? `פקע ${only.p.job_no} עברה לחומר עזר לפי כרטיס הפריט`
                : cancelled
                  ? `פקע ${only.p.job_no} בוטלה בהזמנה: יצאה מהאיחוד ולא חוזרת למסך הפתיחה`
                  : `פקע ${only.p.job_no} (${only.row.slots} בגיליון × ${only.row.sheets} גיליונות)`,
            );
            continue;
          }
          const made = await createCombo(member, {
            parts: group.map((x) => ({
              orderId: x.p.order_id,
              qty: x.row.produced,
              ups: x.row.slots,
            })),
            name: "",
            sideA: { woId: "", quoteId: "" },
            twoSided: false,
            sideB: { woId: "", quoteId: "" },
          });
          if (headRoute.length) await carryFromHead(made.id);
          await keepSlots(made.id, li);
          combos.push(made.code);
        }
        const summary = plan.rows
          .map(
            (r) =>
              `${r.label}: ${r.slots} מקומות × ${r.sheets} גיליונות = ${r.produced}${r.excess ? ` (+${r.excess})` : ""}`,
          )
          .join(" · ");
        await writeMovement(
          member.plantId,
          head.id,
          member.userId,
          "combo",
          `שיבוץ לפי ${data.slots} מקומות: ${plan.totalSheets} גיליונות${plan.layouts.length > 1 ? ` ב־${plan.layouts.length} פריסות (${combos.join(", ")})` : ""} · ${summary}`.slice(
            0,
            900,
          ),
          await captureSnap(member.plantId, head.id, sql),
          sql,
        );
        return { plan, combos };
      });
    },
  );
