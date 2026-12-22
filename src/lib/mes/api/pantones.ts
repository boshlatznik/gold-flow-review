/**
 * מחסן צבע פנטונים.
 *
 * • הפנטונים של פקע: מהמאפיין "פנטונים" בתחנת ההדפסה (center_traits.print.pantones, ואם אין — spec.pantones). לא לכל פקע יש.
 * • פנטון במחסן: פורמולה רשמית (לעיון, ידנית או מצילום הספר — לא מהרשת), פורמולה שלנו (מה שהדפס הגיע אליו — מוצעת בפעם הבאה;
 *   שונה מהרשמית נשמרת כתיקון ולא דורסת אותה), יתרה בקילו (חצאים), שימוש אחרון ולאיזו פק״ע.
 * • בתחנת ההדפסה: שתי הפורמולות והיתרה; פקע אחרת בתחנה עם אותו פנטון — מסומנת בשתיהן; צילום פורמולה בכתב יד נקרא ומוצג לאישור;
 *   בסיום — כמה קילו חזר. החזרה רק לאותו פנטון (אותו מספר ואותו C/U) — לא מערבבים.
 * • מהמערכת הישנה: הפנטונים בפקעות של שלוש השנים האחרונות (המאפיין "צבעים", בדרך כלל "P186") — רשימה לכל פנטון,
 *   בלי לייבא את הפקעות (syncLegacyPantoneUses). פנטון שעוד אין לו כרטיס — נפתח; השימוש האחרון מתעדכן אם הישנה מאוחרת יותר.
 */
import { aiFetch, aiKeyPresent } from "@/lib/mes/ai/client";
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { parseSpec } from "@/lib/mes/catalog";
import { formulaProblem, isHalfKg, parsePantones, pantoneLabel, partsToPct, readFormula, readUsage, sameFormula, writeUsage, type FormulaLine, type FormulaParts, type PantoneRef } from "@/lib/mes/rules/pantone";
import { captureSnap, writeMovement } from "./movements";
import { MesError, obj, requireMember, settle, str, type Member, requireRole } from "./core";
import type { Result } from "./core";

export type PantoneCard = {
  id: string;
  code: string;
  coated: string;
  label: string;
  official: FormulaLine[];
  ours: FormulaLine[];
  /** הפורמולה שלנו שונה מהרשמית (תיקון) */
  corrected: boolean;
  oursAt: string;
  oursBy: string;
  oursWoNo: string;
  balanceKg: number;
  lastUsedAt: string;
  lastWoNo: string;
  /** פקעות במערכת הישנה עם הפנטון הזה (שלוש השנים האחרונות) */
  legacyJobs: number;
};

/** פקע במערכת הישנה עם הפנטון: מספר, לקוח, מק״ט, תאריך, והטקסט כמו שנכתב */
export type PantoneLegacyUse = { woNo: string; customer: string; itemCode: string; usedOn: string; qty: number; colors: string };

export type PantoneMove = { id: string; kind: string; woNo: string; kg: number | null; balanceAfter: number | null; note: string; byName: string; at: string };

/** פנטון של הפקע, עם הכרטיס במחסן (אם יש) ופקעות אחרות שנמצאות עכשיו בתחנת ההדפסה עם אותו פנטון */
export type JobPantone = PantoneRef & { card: PantoneCard | null; sharedWith: { woId: string; woNo: string }[]; /** הערכת הדפס: ק״ג ל־1000 גיליון (null — עוד לא נשאל) */ kgPer1000: number | null };

type Row = {
  id: string;
  code: string;
  coated: string;
  official: string;
  ours: string;
  ours_at: string | null;
  ours_by: string;
  ours_wo_no: string;
  balance_kg: number;
  last_used_at: string | null;
  last_wo_no: string;
  legacy_jobs: number;
};

const COLS = `id, code, coated, official, ours, ours_at::text as ours_at, ours_by, ours_wo_no, balance_kg, last_used_at::text as last_used_at, last_wo_no,
  (select count(*) from pantone_legacy_uses u where u.plant_id = pantones.plant_id and u.code = pantones.code and u.coated = pantones.coated)::int as legacy_jobs`;

function toCard(r: Row): PantoneCard {
  const official = readFormula(r.official);
  const ours = readFormula(r.ours);
  return {
    id: r.id,
    code: r.code,
    coated: r.coated,
    label: pantoneLabel(r),
    official,
    ours,
    corrected: official.length > 0 && ours.length > 0 && !sameFormula(official, ours),
    oursAt: r.ours_at ?? "",
    oursBy: r.ours_by,
    oursWoNo: r.ours_wo_no,
    balanceKg: Number(r.balance_kg),
    lastUsedAt: r.last_used_at ?? "",
    lastWoNo: r.last_wo_no,
    legacyJobs: Number(r.legacy_jobs ?? 0),
  };
}

function managerOnly(member: Member) {
  if (member.role !== "manager") throw new MesError("הפעולה שמורה למנהל");
}

/** הטקסט של המאפיין "פנטונים" בפקע: מה שנשמר בתחנת ההדפסה, ואם אין — מהמפרט */
export function pantoneText(centerTraits: string | null, spec: string | null): string {
  try {
    const t = centerTraits ? (JSON.parse(centerTraits) as Record<string, Record<string, string>>) : {};
    const v = t.print?.pantones;
    if (typeof v === "string") return v;
  } catch {
    // מאפיינים פגומים — מהמפרט
  }
  return parseSpec(spec ?? "").pantones ?? "";
}

async function jobRefs(sql: Sql, plantId: string, woId: string): Promise<{ woNo: string; refs: PantoneRef[]; usage: Record<string, number> }> {
  const row = (await sql<{ wo_no: string; center_traits: string | null; spec: string | null }>`
    select w.wo_no, o.center_traits, o.spec from work_orders w join orders o on o.id = w.order_id where w.id = ${woId} and w.plant_id = ${plantId}
  `)[0];
  if (!row) throw new MesError("הפקע לא נמצאה");
  return { woNo: row.wo_no, refs: parsePantones(pantoneText(row.center_traits, row.spec)), usage: readUsage(printTrait(row.center_traits, "pantoneKg")) };
}

function printTrait(centerTraits: string | null, key: string): string {
  try {
    const v = (centerTraits ? (JSON.parse(centerTraits) as Record<string, Record<string, unknown>>) : {}).print?.[key];
    return typeof v === "string" ? v : "";
  } catch {
    return "";
  }
}

/** פקעות שעכשיו בתחנת ההדפסה (שלב פעיל), עם הפנטונים שלהן */
async function atPrint(sql: Sql, plantId: string): Promise<{ woId: string; woNo: string; refs: PantoneRef[] }[]> {
  const rows = await sql<{ id: string; wo_no: string; center_traits: string | null; spec: string | null }>`
    select w.id, w.wo_no, o.center_traits, o.spec
    from work_orders w join orders o on o.id = w.order_id
    where w.plant_id = ${plantId} and w.status = 'released'
      and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'print' and s.status = 'active')
  `;
  return rows.map((r) => ({ woId: r.id, woNo: r.wo_no, refs: parsePantones(pantoneText(r.center_traits, r.spec)) })).filter((r) => r.refs.length);
}

const same = (a: { code: string; coated: string }, b: { code: string; coated: string }) => a.code === b.code && a.coated === b.coated;

async function cardOf(sql: Sql, plantId: string, ref: { code: string; coated: string }): Promise<PantoneCard | null> {
  const row = (await sql.query<Row>(`select ${COLS} from pantones where plant_id = $1 and code = $2 and coated = $3`, [plantId, ref.code, ref.coated]))[0];
  return row ? toCard(row) : null;
}

/** פנטון במחסן — נפתח בפעם הראשונה שצריך אותו */
async function ensurePantone(sql: Sql, plantId: string, ref: { code: string; coated: string }): Promise<string> {
  await sql`
    insert into pantones (id, plant_id, code, coated) values (${crypto.randomUUID()}, ${plantId}, ${ref.code}, ${ref.coated})
    on conflict (plant_id, code, coated) do nothing
  `;
  return (await sql<{ id: string }>`select id from pantones where plant_id = ${plantId} and code = ${ref.code} and coated = ${ref.coated}`)[0]!.id;
}

export async function pantonesForJob(plantId: string, woId: string): Promise<JobPantone[]> {
  const sql = await getSql();
  const { refs, usage } = await jobRefs(sql, plantId, woId);
  if (!refs.length) return [];
  const here = await atPrint(sql, plantId);
  const out: JobPantone[] = [];
  for (const ref of refs) {
    out.push({
      ...ref,
      card: await cardOf(sql, plantId, ref),
      sharedWith: here.filter((h) => h.woId !== woId && h.refs.some((r) => same(r, ref))).map((h) => ({ woId: h.woId, woNo: h.woNo })),
      kgPer1000: usage[ref.label] ?? null,
    });
  }
  return out;
}

export const jobPantones = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: woId, context }): Promise<Result<JobPantone[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      return pantonesForJob(member.plantId, woId);
    });
  });

/** לתור של תחנת ההדפסה: לכל פקע — הפנטונים שיש גם לפקע אחרת בתחנה */
/**
 * הערכת הדפס לצריכת הפנטון: כמה קילו ל־1000 גיליון. נשמרת בהוראות ההדפסה של הפקע (print.pantoneKg) ומוצגת לו,
 * ונרשמת בתנועות. רק לפנטון שבהוראות הפקע.
 */
export const savePantoneUsage = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const kg = Number(o.kgPer1000);
    return { woId: str(o.woId, 80), label: str(o.label, 40), kgPer1000: Number.isFinite(kg) ? Math.round(kg * 100) / 100 : -1 };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ kgPer1000: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      if (!(data.kgPer1000 > 0) || data.kgPer1000 > 100) throw new MesError("כמה קילו ל־1000 גיליון — מספר גדול מאפס");
      return withTransaction(async (sql) => {
        const { refs } = await jobRefs(sql, member.plantId, data.woId);
        const want = parsePantones(data.label)[0];
        const ref = want && refs.find((r) => same(r, want));
        if (!ref) throw new MesError(`פנטון ${data.label || "—"} לא מופיע בפקע הזו`);
        const row = (await sql<{ order_id: string; center_traits: string | null }>`
          select w.order_id, o.center_traits from work_orders w join orders o on o.id = w.order_id where w.id = ${data.woId} and w.plant_id = ${member.plantId}
        `)[0]!;
        let traits: Record<string, Record<string, unknown>> = {};
        try {
          traits = JSON.parse(row.center_traits || "{}") as typeof traits;
        } catch {
          traits = {};
        }
        const usage = readUsage(typeof traits.print?.pantoneKg === "string" ? traits.print.pantoneKg : "");
        const before = usage[ref.label];
        usage[ref.label] = data.kgPer1000;
        traits.print = { ...(traits.print ?? {}), pantoneKg: writeUsage(usage) };
        const snap = await captureSnap(member.plantId, data.woId, sql);
        await sql`update orders set center_traits = ${JSON.stringify(traits)} where id = ${row.order_id}`;
        await writeMovement(member.plantId, data.woId, member.userId, "trait", `הערכת צריכת פנטון ${ref.label}: ${before !== undefined ? `${before} → ` : ""}${data.kgPer1000} ק״ג ל־1000 גיליון`, snap, sql);
        return { kgPer1000: data.kgPer1000 };
      });
    });
  });

export const pantoneShares = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<Record<string, { label: string; others: string[] }[]>>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const here = await atPrint(await getSql(), member.plantId);
      const out: Record<string, { label: string; others: string[] }[]> = {};
      for (const job of here) {
        for (const ref of job.refs) {
          const others = here.filter((h) => h.woId !== job.woId && h.refs.some((r) => same(r, ref))).map((h) => h.woNo);
          if (others.length) (out[job.woId] ??= []).push({ label: ref.label, others });
        }
      }
      return out;
    });
  });

/** המחסן: חיפוש לפי מספר; צמצום לפי שימוש אחרון (ימים: עד / יותר מ־) */
export const listPantones = createServerFn({ method: "GET" })
  .validator((input: unknown) => {
    const o = obj(input);
    const used = str(o.used, 10);
    return { q: str(o.q, 40), used: ["30", "90", "365", "older", "never"].includes(used) ? used : "" };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PantoneCard[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "print", "prepress");
      const sql = await getSql();
      const q = data.q.toUpperCase().replace(/^(PMS|PANTONE)\s*/, "").replace(/\s+/g, " ");
      const rows = await sql.query<Row>(
        `select ${COLS} from pantones
         where plant_id = $1
           and ($2 = '' or upper(code || ' ' || coated) like '%' || $2 || '%' or upper(code || coated) like '%' || replace($2, ' ', '') || '%')
           and ($3 = ''
                or ($3 = 'never' and last_used_at is null)
                or ($3 = 'older' and last_used_at < now() - interval '365 days')
                or ($3 in ('30', '90', '365') and last_used_at >= now() - ($3 || ' days')::interval))
         order by last_used_at desc nulls last, code`,
        [member.plantId, q, data.used],
      );
      return rows.map(toCard);
    });
  });

export const getPantone = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<{ card: PantoneCard; moves: PantoneMove[]; legacy: PantoneLegacyUse[] }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "print", "prepress");
      const sql = await getSql();
      const row = (await sql.query<Row>(`select ${COLS} from pantones where id = $1 and plant_id = $2`, [id, member.plantId]))[0];
      if (!row) throw new MesError("הפנטון לא נמצא");
      const moves = await sql<{ id: string; kind: string; wo_no: string; kg: number | null; balance_after: number | null; note: string; by_name: string; created_at: string }>`
        select id, kind, wo_no, kg, balance_after, note, by_name, created_at::text as created_at from pantone_moves
        where pantone_id = ${id} and plant_id = ${member.plantId} order by created_at desc limit 50
      `;
      const legacy = await sql<{ poid: string; customer: string; item_code: string; used_on: string | null; qty: number; colors: string }>`
        select poid, customer, item_code, used_on::text as used_on, qty, colors from pantone_legacy_uses
        where plant_id = ${member.plantId} and code = ${row.code} and coated = ${row.coated}
        order by used_on desc nulls last, poid desc limit 200
      `;
      return {
        card: toCard(row),
        legacy: legacy.map((u) => ({ woNo: u.poid, customer: u.customer, itemCode: u.item_code, usedOn: u.used_on ?? "", qty: Number(u.qty), colors: u.colors })),
        moves: moves.map((m) => ({ id: m.id, kind: m.kind, woNo: m.wo_no, kg: m.kg === null ? null : Number(m.kg), balanceAfter: m.balance_after === null ? null : Number(m.balance_after), note: m.note, byName: m.by_name, at: m.created_at })),
      };
    });
  });

function formulaOf(raw: unknown): FormulaLine[] | null {
  if (raw === null || raw === undefined) return null;
  return readFormula(Array.isArray(raw) ? raw : []);
}

/**
 * עריכה במחסן (מנהל): פנטון חדש, פורמולה רשמית (ידנית), פורמולה שלנו, ספירת יתרה. null = לא משנים.
 */
export const savePantone = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const ref = parsePantones(str(o.label, 40))[0];
    const kg = o.balanceKg === null || o.balanceKg === undefined || o.balanceKg === "" ? null : Number(o.balanceKg);
    return { id: str(o.id, 80), ref: ref ?? null, official: formulaOf(o.official), ours: formulaOf(o.ours), balanceKg: kg };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PantoneCard>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "print", "prepress");
      managerOnly(member);
      for (const f of [data.official, data.ours]) {
        if (f && f.length) {
          const bad = formulaProblem(f);
          if (bad) throw new MesError(bad);
        }
      }
      if (data.balanceKg !== null && !isHalfKg(data.balanceKg)) throw new MesError("יתרה בקילו, בקפיצות של חצי (0.5, 1, 1.5...)");
      return withTransaction(async (sql) => {
        let id = data.id;
        if (!id) {
          if (!data.ref) throw new MesError("מספר פנטון לא מזוהה (למשל 186 C)");
          id = await ensurePantone(sql, member.plantId, data.ref);
        }
        const cur = (await sql.query<Row>(`select ${COLS} from pantones where id = $1 and plant_id = $2`, [id, member.plantId]))[0];
        if (!cur) throw new MesError("הפנטון לא נמצא");
        if (data.official) {
          await sql`update pantones set official = ${data.official.length ? JSON.stringify(data.official) : ""} where id = ${id} and plant_id = ${member.plantId}`;
          await sql`insert into pantone_moves (id, plant_id, pantone_id, kind, note, by_name) values (${crypto.randomUUID()}, ${member.plantId}, ${id}, 'official', ${"פורמולה רשמית עודכנה"}, ${member.displayName})`;
        }
        if (data.ours) {
          await sql`update pantones set ours = ${data.ours.length ? JSON.stringify(data.ours) : ""}, ours_at = now(), ours_by = ${member.displayName} where id = ${id} and plant_id = ${member.plantId}`;
          await sql`insert into pantone_moves (id, plant_id, pantone_id, kind, note, by_name) values (${crypto.randomUUID()}, ${member.plantId}, ${id}, 'ours', ${"פורמולה שלנו עודכנה במחסן"}, ${member.displayName})`;
        }
        if (data.balanceKg !== null && data.balanceKg !== Number(cur.balance_kg)) {
          await sql`update pantones set balance_kg = ${data.balanceKg} where id = ${id} and plant_id = ${member.plantId}`;
          await sql`
            insert into pantone_moves (id, plant_id, pantone_id, kind, kg, balance_after, note, by_name)
            values (${crypto.randomUUID()}, ${member.plantId}, ${id}, 'count', ${data.balanceKg - Number(cur.balance_kg)}, ${data.balanceKg}, ${`ספירה: ${Number(cur.balance_kg)} → ${data.balanceKg} ק״ג`}, ${member.displayName})
          `;
        }
        return toCard((await sql.query<Row>(`select ${COLS} from pantones where id = $1 and plant_id = $2`, [id, member.plantId]))[0]!);
      });
    });
  });

/**
 * הפורמולה שלנו מהתחנה (אחרי אישור — הקלדה או צילום שנקרא): לפנטון של הפקע בלבד.
 * לא דורסת את הרשמית. נרשם מי, מתי ובאיזו פק״ע.
 */
export const setOurFormula = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    // kind: ours — מה שהדפס הגיע אליו (מניסיון); official — מהספר (לעיון, לא דורסת את שלנו)
    return { woId: str(o.woId, 80), label: str(o.label, 40), bases: readFormula(Array.isArray(o.bases) ? o.bases : []), kind: o.kind === "official" ? ("official" as const) : ("ours" as const) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PantoneCard>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const bad = formulaProblem(data.bases);
      if (bad) throw new MesError(bad);
      const sql0 = await getSql();
      const { woNo, refs } = await jobRefs(sql0, member.plantId, data.woId);
      const want = parsePantones(data.label)[0];
      const ref = want && refs.find((r) => same(r, want));
      if (!ref) throw new MesError(`פנטון ${data.label || "—"} לא מופיע בפקע הזו (${refs.map((r) => r.label).join(", ") || "אין פנטונים"}). פורמולה נשמרת רק לאותו מספר`);
      return withTransaction(async (sql) => {
        const id = await ensurePantone(sql, member.plantId, ref);
        if (data.kind === "official") await sql`update pantones set official = ${JSON.stringify(data.bases)} where id = ${id} and plant_id = ${member.plantId}`;
        else await sql`update pantones set ours = ${JSON.stringify(data.bases)}, ours_at = now(), ours_by = ${member.displayName}, ours_wo_no = ${woNo} where id = ${id} and plant_id = ${member.plantId}`;
        await sql`
          insert into pantone_moves (id, plant_id, pantone_id, wo_id, wo_no, kind, note, by_name)
          values (${crypto.randomUUID()}, ${member.plantId}, ${id}, ${data.woId}, ${woNo}, ${data.kind}, ${data.bases.map((b) => `${b.base} ${b.pct}%`).join(" · ").slice(0, 400)}, ${member.displayName})
        `;
        return toCard((await sql.query<Row>(`select ${COLS} from pantones where id = $1 and plant_id = $2`, [id, member.plantId]))[0]!);
      });
    });
  });

/**
 * סיום עבודה עם פנטון: כמה קילו חזר למחסן (חצאים). took = נלקחה היתרה שהייתה במחסן לעבודה — היתרה החדשה היא מה שחזר;
 * לא נלקחה — מה שחזר מתווסף ליתרה. רק לפנטונים של הפקע (אותו מספר ואותו C/U).
 */
export const returnPantones = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const items = Array.isArray(o.items)
      ? o.items.slice(0, 12).map((it) => {
          const r = obj(it);
          return { label: str(r.label, 40), kg: Number(r.kg), took: Boolean(r.took) };
        })
      : [];
    return { woId: str(o.woId, 80), items };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PantoneCard[]>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      const { woNo, refs } = await jobRefs(await getSql(), member.plantId, data.woId);
      for (const it of data.items) {
        if (!isHalfKg(it.kg)) throw new MesError(`${it.label}: כמה קילו חזר — בקפיצות של חצי (0, 0.5, 1...)`);
        const want = parsePantones(it.label)[0];
        if (!want || !refs.some((r) => same(r, want))) throw new MesError(`פנטון ${it.label} לא שייך לפקע הזו — מחזירים רק לאותו פנטון`);
      }
      return withTransaction(async (sql) => {
        const out: PantoneCard[] = [];
        for (const it of data.items) {
          const ref = refs.find((r) => same(r, parsePantones(it.label)[0]!))!;
          const id = await ensurePantone(sql, member.plantId, ref);
          const prev = Number((await sql<{ b: number }>`select balance_kg as b from pantones where id = ${id} and plant_id = ${member.plantId} for update`)[0]?.b ?? 0);
          const next = (it.took ? 0 : prev) + it.kg;
          await sql`update pantones set balance_kg = ${next}, last_used_at = now(), last_wo_id = ${data.woId}, last_wo_no = ${woNo} where id = ${id} and plant_id = ${member.plantId}`;
          await sql`
            insert into pantone_moves (id, plant_id, pantone_id, wo_id, wo_no, kind, kg, balance_after, note, by_name)
            values (${crypto.randomUUID()}, ${member.plantId}, ${id}, ${data.woId}, ${woNo}, 'return', ${it.kg}, ${next},
                    ${it.took ? `נלקחה היתרה (${prev} ק״ג), חזרו ${it.kg} ק״ג` : `חזרו ${it.kg} ק״ג (היתרה ${prev} ק״ג נשארה במחסן)`}, ${member.displayName})
          `;
          out.push(toCard((await sql.query<Row>(`select ${COLS} from pantones where id = $1 and plant_id = $2`, [id, member.plantId]))[0]!));
        }
        return out;
      });
    });
  });

/** ההוראה ל־AI בקריאת פורמולה מצילום (כתב יד, בכל כיוון; חלקים כמו שכתובים — ההמרה לאחוזים אצלנו) */
export const PANTONE_PHOTO_PROMPT =
  "You read a handwritten ink formula from a photo. The photo may be rotated, upside down, or at 90 degrees. Read it in any orientation.\n\n" +
  "Return only what is written. Do not guess a standard Pantone formula. Do not invent bases that are not on the page.\n\n" +
  "The numbers are parts, not percentages. Do not convert. Do not force the total to 100. A large number next to שקוף or transparent is the base, not a color.\n\n" +
  "Hebrew names stay as written: צהוב פרוצס, שחור P, שקוף. English names stay as written.\n\n" +
  'Reply with JSON only: {"pantone":"7527","bases":[{"base":"צהוב פרוצס","parts":10},{"base":"שחור P","parts":20},{"base":"שקוף","parts":1000}]}';

/**
 * צילום של פורמולה בכתב יד: xAI קורא את מספר הפנטון והבסיסים בחלקים, כמו שכתובים (בלי לנחש פורמולה סטנדרטית).
 * החלקים מומרים כאן לאחוזים (partsToPct). לא נשמר — מוצג לאישור, ורק אחרי אישור (setOurFormula).
 */
export const readPantonePhoto = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { image: typeof o.image === "string" ? o.image.slice(0, 8_000_000) : "", mime: str(o.mime, 40) || "image/jpeg" };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ label: string; bases: FormulaLine[]; parts: FormulaParts[]; problem: string }>> => {
    return settle(async () => {
      await requireMember(context.userId);
      if (!data.image) throw new MesError("אין תמונה");
      const key = aiKeyPresent();
      if (!key) throw new MesError("קריאת צילום לא זמינה (אין מפתח AI בשרת). אפשר להקליד את הפורמולה");
      const res = await aiFetch(
        {
          model: "grok-4.5",
          temperature: 0,
          max_tokens: 600,
          messages: [
            {
              role: "system",
              content: PANTONE_PHOTO_PROMPT,
            },
            { role: "user", content: [{ type: "image_url", image_url: { url: `data:${data.mime};base64,${data.image}`, detail: "high" } }] },
          ],
        },
        { signal: AbortSignal.timeout(60000) },
      );
      if (!res.ok) throw new MesError(`קריאת הצילום נכשלה (${res.status}). אפשר להקליד את הפורמולה`);
      const body = (await res.json()) as { choices?: { message?: { content?: string } }[] };
      const text = body.choices?.[0]?.message?.content ?? "";
      const json = text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1);
      let parsed: { pantone?: unknown; bases?: unknown } = {};
      try {
        parsed = JSON.parse(json) as typeof parsed;
      } catch {
        throw new MesError("לא הצלחתי לקרוא פורמולה מהצילום. אפשר להקליד אותה");
      }
      const ref = parsePantones(String(parsed.pantone ?? ""))[0];
      // חלקים כמו שכתובים (parts; תשובה ישנה עם pct — אותו יחס) → אחוזים לשמירה
      const parts: FormulaParts[] = (Array.isArray(parsed.bases) ? parsed.bases : []).slice(0, 20).map((b) => {
        const row = obj(b);
        return { base: str(row.base, 60), parts: Number(row.parts ?? row.pct) };
      }).filter((b) => b.base && b.parts > 0 && Number.isFinite(b.parts));
      const bases = partsToPct(parts);
      return { label: ref?.label ?? String(parsed.pantone ?? "").slice(0, 30), bases, parts, problem: formulaProblem(bases) };
    });
  });

/** שורה מהסוכן: פקע ישנה והטקסט של "צבעים" (PR_CLR) */
export type LegacyPantoneUse = { POID: string; Colors: string; CustomerName?: string | null; CatalogID?: string | null; UsedAt?: string | null; Qty?: number | null };

/**
 * הפנטונים בפקעות הישנות (מהסוכן, באצוות) — בלי ליצור פקעות. reset: האצווה הראשונה מחליפה את כל הרשימה.
 * טקסט בלי פנטון ("שחור", "4 צבעים") לא נשמר. לכל פנטון שנמצא נפתח כרטיס אם אין; השימוש האחרון מתעדכן רק קדימה.
 */
export async function syncLegacyPantoneUses(sql: Sql, plantId: string, list: LegacyPantoneUse[], reset: boolean): Promise<{ rows: number; pantones: number }> {
  if (reset) await sql`delete from pantone_legacy_uses where plant_id = ${plantId}`;
  const rows = new Map<string, { poid: string; code: string; coated: string; colors: string; customer: string; item: string; used: string | null; qty: number }>();
  for (const u of list) {
    const poid = String(u.POID ?? "").trim().slice(0, 40);
    const colors = String(u.Colors ?? "").trim().slice(0, 300);
    if (!poid || !colors) continue;
    for (const ref of parsePantones(colors)) {
      rows.set(`${poid}|${ref.code}|${ref.coated}`, {
        poid,
        code: ref.code,
        coated: ref.coated,
        colors,
        customer: String(u.CustomerName ?? "").trim().slice(0, 200),
        item: String(u.CatalogID ?? "").trim().slice(0, 80),
        used: String(u.UsedAt ?? "").slice(0, 10) || null,
        qty: Math.max(0, Math.round(Number(u.Qty) || 0)),
      });
    }
  }
  const all = [...rows.values()];
  for (let i = 0; i < all.length; i += 2000) {
    await sql`
      insert into pantone_legacy_uses (plant_id, poid, code, coated, colors, customer, item_code, used_on, qty)
      select ${plantId}, x.poid, x.code, x.coated, x.colors, x.customer, x.item, x.used::date, x.qty
      from jsonb_to_recordset(${JSON.stringify(all.slice(i, i + 2000))}::jsonb)
        as x(poid text, code text, coated text, colors text, customer text, item text, used text, qty bigint)
      on conflict (plant_id, poid, code, coated) do update set
        colors = excluded.colors, customer = excluded.customer, item_code = excluded.item_code, used_on = excluded.used_on, qty = excluded.qty
    `;
  }
  // כרטיס לכל פנטון שנמצא, והשימוש האחרון (רק אם הישנה מאוחרת יותר)
  const refs = [...new Map(all.map((r) => [`${r.code}|${r.coated}`, { code: r.code, coated: r.coated }])).values()];
  for (let i = 0; i < refs.length; i += 2000) {
    await sql`
      insert into pantones (id, plant_id, code, coated)
      select md5(${plantId} || x.code || '|' || x.coated || random()::text), ${plantId}, x.code, x.coated
      from jsonb_to_recordset(${JSON.stringify(refs.slice(i, i + 2000))}::jsonb) as x(code text, coated text)
      on conflict (plant_id, code, coated) do nothing
    `;
  }
  await sql`
    update pantones p set last_used_at = (l.used_on + time '12:00') at time zone 'Asia/Jerusalem', last_wo_no = l.poid
    from (
      select distinct on (lu.code, lu.coated) lu.code, lu.coated, lu.used_on, lu.poid from pantone_legacy_uses lu
      where lu.plant_id = ${plantId} and lu.used_on is not null order by lu.code, lu.coated, lu.used_on desc, lu.poid desc
    ) l
    where p.plant_id = ${plantId} and p.code = l.code and p.coated = l.coated
      and (p.last_used_at is null or p.last_used_at < (l.used_on + time '12:00') at time zone 'Asia/Jerusalem')
  `;
  return { rows: all.length, pantones: refs.length };
}
