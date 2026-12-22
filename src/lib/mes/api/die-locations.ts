/**
 * מיקומי מבלטים מקובץ הבדיקה הפיזית (Excel), ושאלות על מבלטים שרשומים ביותר ממקום אחד.
 *
 * • previewDieLocations: קורא את הקובץ ומראה מה ישתנה — בלי לכתוב.
 * • applyDieLocations: כותב: מיקום המבלט (המקום שנבדק אחרון), מיקום מערכת הפירוק, "יש פירוק", זריקה למה שהושמד,
 *   הערות (לא נמצא / ברשימת השמדה), ושאלה פתוחה כשיש כמה מקומות. מבלט שאין לו רשומה — נפתח.
 * • answerDieLocation: תשובה לשאלה — המקום נקבע, והשאלה נסגרת.
 * בכל שינוי מיקום: "מיקום המבלט" ו"מיקום מערכת הפירוק" במאפייני השטאנץ של כל הפקעות עם אותו DOT מתעדכנים.
 *
 * לא עושה: לא מוחק מבלטים ולא משנה היסטוריה.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, withTransaction, type Sql } from "@/lib/db";
import { MesError, obj, requireManager, requireMember, settle, str } from "./core";
import type { Result } from "./core";
import { planDieLocations, type DieLocationPlan, type LocPlace } from "@/lib/mes/rules/die-locations";
import { dieDigits, dotKey } from "@/lib/mes/rules/dies";
import { jobDot, parseQuestion, requireDieWrite } from "./die-common";
// .server modules load inside the handlers, never at the top (TanStack Start import protection, CTO review on #84)
const xlsxServer = () => import("@/lib/mes/xlsx.server");

/** "מיקום המבלט" / "מיקום מערכת הפירוק" / "פירוק" במאפייני השטאנץ — בכל ההזמנות עם ה־DOT (בבת אחת) */
export async function syncDieTraits(sql: Sql, plantId: string, updates: { key: string; diePlace?: string; stripPlace?: string; strip?: boolean }[]) {
  if (!updates.length) return 0;
  const byKey = new Map(updates.map((u) => [u.key, u]));
  const orders = await sql<{ id: string; center_traits: string | null; spec: string | null }>`
    select id, center_traits, spec from orders where plant_id = ${plantId} and coalesce(center_traits, '') <> ''
  `;
  const changed: { id: string; traits: string }[] = [];
  for (const o of orders) {
    const u = byKey.get(dotKey(jobDot(o.center_traits, o.spec)));
    if (!u) continue;
    let traits: Record<string, Record<string, unknown>> = {};
    try {
      traits = JSON.parse(o.center_traits || "{}") as typeof traits;
    } catch {
      continue;
    }
    const die = { ...(traits.die ?? {}) };
    if (u.diePlace !== undefined) die.diePlace = u.diePlace;
    if (u.stripPlace !== undefined) die.stripPlace = u.stripPlace;
    if (u.strip) die.strip = "כן";
    const next = JSON.stringify({ ...traits, die });
    if (next !== o.center_traits) changed.push({ id: o.id, traits: next });
  }
  for (let i = 0; i < changed.length; i += 500) {
    await sql`
      update orders o set center_traits = x.traits
      from jsonb_to_recordset(${JSON.stringify(changed.slice(i, i + 500))}::jsonb) as x(id text, traits text)
      where o.id = x.id and o.plant_id = ${plantId}
    `;
  }
  return changed.length;
}

export type LocationPreview = {
  dies: number;
  withLocation: number;
  withStrip: number;
  stripElsewhere: number;
  questions: number;
  scrap: number;
  notes: number;
  /** כמה מהמבלטים בקובץ כבר במחסן (לפי ה־DOT), וכמה ייפתחו חדשים */
  known: number;
  fresh: number;
  /** נמצאו במחסן לפי הספרות (בעלים 25.10: "150922" בקובץ = MY150922 במחסן) */
  byDigits: number;
  /** כמה מבלטים במחסן עם אותן ספרות — לא מנחשים; לבחור ידנית */
  ambiguous: string[];
  /** מבלטים כפולים שכבר במחסן (אותן ספרות, שני כתיבים) */
  doubles: string[];
  skipped: string[];
  sample: { dot: string; location: string; stripLocation: string; question: number; scrap: string; notes: string }[];
};

function fileBuffer(b64: string): Buffer {
  const buf = Buffer.from(b64.replace(/^data:[^,]*,/, ""), "base64");
  if (buf.length < 100) throw new MesError("הקובץ ריק");
  if (buf.length > 8_000_000) throw new MesError("הקובץ גדול מדי");
  return buf;
}

async function planFor(sql: Sql, plantId: string, b64: string) {
  let book;
  try {
    book = (await xlsxServer()).readXlsx(fileBuffer(b64));
  } catch (e) {
    throw new MesError(e instanceof Error && e.message ? e.message : "לא הצלחתי לקרוא את הקובץ");
  }
  if (!book["רשימת מבלטים"]) throw new MesError('בקובץ אין גיליון "רשימת מבלטים"');
  const planned = planDieLocations(book);
  const dies = await sql<{ id: string; dot_key: string; dot: string; status: string; note: string }>`select id, dot_key, dot, status, note from dies where plant_id = ${plantId}`;
  const existing = new Map(dies.map((d) => [d.dot_key, d]));
  // אותו מבלט בכתיב אחר (בעלים 25.10: "המבלט נמצא ב S - משום מה לא נראה באפליקציה עם מיקום!" — בקובץ 150922, במחסן
  // MY150922): בלי התאמה מדויקת — לפי הספרות, רק כשבמחסן מבלט אחד בדיוק עם הספרות האלה. כמה — לא מנחשים
  const byDigits = new Map<string, typeof dies>();
  for (const d of dies) {
    const digits = dieDigits(d.dot_key);
    if (digits) byDigits.set(digits, [...(byDigits.get(digits) ?? []), d]);
  }
  const ambiguous: string[] = [];
  let matched = 0;
  const plans: (DieLocationPlan & { fileKey: string })[] = [];
  for (const p of planned.plans) {
    if (existing.has(p.key)) {
      plans.push({ ...p, fileKey: p.key });
      continue;
    }
    const same = byDigits.get(dieDigits(p.key)) ?? [];
    if (same.length === 1) {
      matched += 1;
      plans.push({ ...p, key: same[0]!.dot_key, fileKey: p.key });
    } else if (same.length > 1) {
      ambiguous.push(`${p.dot}: ${same.map((d) => d.dot || d.dot_key).join(" / ")}`);
    } else plans.push({ ...p, fileKey: p.key });
  }
  const doubles = [...byDigits.values()].filter((list) => list.length > 1).map((list) => list.map((d) => d.dot || d.dot_key).join(" / "));
  return { ...planned, plans, existing, matched, ambiguous, doubles };
}

const fmt = (p: DieLocationPlan) => ({
  dot: p.dot,
  location: p.location,
  stripLocation: p.stripLocation,
  question: p.dieQuestion.length + p.stripQuestion.length,
  scrap: p.scrap,
  notes: p.notes.join(" · "),
});

export const previewDieLocations = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(obj(input).file, 12_000_000))
  .middleware([authMiddleware])
  .handler(async ({ data: file, context }): Promise<Result<LocationPreview>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const { plans, skipped, existing, matched, ambiguous, doubles } = await planFor(sql, member.plantId, file);
      return {
        dies: plans.length,
        withLocation: plans.filter((p) => p.location).length,
        withStrip: plans.filter((p) => p.hasStrip).length,
        stripElsewhere: plans.filter((p) => p.hasStrip && p.stripLocation && p.stripLocation !== p.location).length,
        questions: plans.filter((p) => p.dieQuestion.length || p.stripQuestion.length).length,
        scrap: plans.filter((p) => p.scrap).length,
        notes: plans.filter((p) => p.notes.length).length,
        known: plans.filter((p) => existing.has(p.key)).length,
        fresh: plans.filter((p) => !existing.has(p.key)).length,
        byDigits: matched,
        ambiguous,
        doubles,
        skipped,
        sample: [...plans.filter((p) => p.dieQuestion.length).slice(0, 4), ...plans.filter((p) => p.hasStrip && p.stripLocation !== p.location).slice(0, 4), ...plans.filter((p) => p.scrap).slice(0, 3)].map(fmt),
      };
    });
  });

export const applyDieLocations = createServerFn({ method: "POST" })
  .validator((input: unknown) => str(obj(input).file, 12_000_000))
  .middleware([authMiddleware])
  .handler(async ({ data: file, context }): Promise<Result<{ updated: number; created: number; scrapped: number; questions: number; jobs: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireDieWrite(member);
      const sql = await getSql();
      const { plans, existing } = await planFor(sql, member.plantId, file);
      return withTransaction(async (tx) => {
        const rows = plans.map((p) => {
          const cur = existing.get(p.key);
          const question = p.dieQuestion.length || p.stripQuestion.length ? JSON.stringify({ die: p.dieQuestion, strip: p.stripQuestion }) : null;
          const notes = p.notes.filter((n) => !(cur?.note ?? "").includes(n));
          return {
            id: cur?.id ?? crypto.randomUUID(),
            fresh: !cur,
            dot: p.dot,
            key: p.key,
            location: p.location,
            strip_location: p.stripLocation,
            strip: p.hasStrip ? "כן" : "",
            checked: p.checked || null,
            question,
            note: [cur?.note ?? "", ...notes].filter(Boolean).join(" · ").slice(0, 500),
            scrap: Boolean(p.scrap) && cur?.status !== "scrapped" && cur?.status !== "machine",
            scrapNote: p.scrap,
          };
        });
        for (let i = 0; i < rows.length; i += 500) {
          await tx`
            insert into dies (id, plant_id, dot, dot_key, status, location, strip_location, strip, location_checked, location_question, note)
            select x.id, ${member.plantId}, x.dot, x.key, case when x.scrap then 'scrapped' else 'stock' end,
                   x.location, x.strip_location, x.strip, x.checked::date, x.question, x.note
            from jsonb_to_recordset(${JSON.stringify(rows.slice(i, i + 500))}::jsonb)
              as x(id text, dot text, key text, location text, strip_location text, strip text, checked text, question text, note text, scrap boolean)
            on conflict (plant_id, dot_key) do update set
              location = case when excluded.location <> '' then excluded.location else dies.location end,
              strip_location = case when excluded.strip_location <> '' then excluded.strip_location else dies.strip_location end,
              strip = case when excluded.strip <> '' then excluded.strip else dies.strip end,
              location_checked = coalesce(excluded.location_checked, dies.location_checked),
              location_question = excluded.location_question,
              note = excluded.note,
              status = case when excluded.status = 'scrapped' then 'scrapped' else dies.status end,
              updated_at = now()
          `;
        }
        // היסטוריה לכל מבלט שהשתנה
        const events = rows.map((r) => ({
          id: crypto.randomUUID(),
          die: r.id,
          kind: r.scrap ? "scrap" : "location",
          note: r.scrap
            ? r.scrapNote
            : `מיקום מקובץ הבדיקה: ${r.location || "—"}${r.strip_location ? ` · פירוק: ${r.strip_location}` : ""}${r.question ? " · רשום ביותר ממקום אחד — שאלה פתוחה" : ""}`,
        }));
        for (let i = 0; i < events.length; i += 500) {
          await tx`
            insert into die_events (id, plant_id, die_id, kind, note, actor_id)
            select x.id, ${member.plantId}, x.die, x.kind, x.note, ${member.userId}
            from jsonb_to_recordset(${JSON.stringify(events.slice(i, i + 500))}::jsonb) as x(id text, die text, kind text, note text)
            where exists (select 1 from dies d where d.id = x.die)
          `;
        }
        const jobs = await syncDieTraits(
          tx,
          member.plantId,
          // הפקעות — בשני הכתיבים (המבלט במחסן, ומה שבקובץ)
          plans
            .filter((p) => p.location || p.stripLocation)
            .flatMap((p) => [...new Set([p.key, p.fileKey])].map((key) => ({ key, diePlace: p.location || undefined, stripPlace: p.stripLocation || undefined, strip: p.hasStrip }))),
        );
        return {
          updated: rows.filter((r) => !r.fresh).length,
          created: rows.filter((r) => r.fresh).length,
          scrapped: rows.filter((r) => r.scrap).length,
          questions: rows.filter((r) => r.question).length,
          jobs,
        };
      });
    });
  });

/** תשובה לשאלת מיקום: המקום הנכון של המבלט (או של מערכת הפירוק). נכתב גם בכל הפקעות עם ה־DOT */
export const answerDieLocation = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), kind: o.kind === "strip" ? ("strip" as const) : ("die" as const), place: str(o.place, 120) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ jobs: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireDieWrite(member);
      if (!data.place) throw new MesError("בחרו או כתבו מקום");
      return withTransaction(async (sql) => {
        const die = (await sql<{ dot_key: string; location_question: string | null }>`
          select dot_key, location_question from dies where id = ${data.id} and plant_id = ${member.plantId}
        `)[0];
        if (!die) throw new MesError("המבלט לא נמצא");
        const q = parseQuestion(die.location_question) ?? { die: [], strip: [] };
        const rest = { die: data.kind === "die" ? [] : q.die, strip: data.kind === "strip" ? [] : q.strip };
        const next = rest.die.length || rest.strip.length ? JSON.stringify(rest) : null;
        if (data.kind === "die") await sql`update dies set location = ${data.place}, location_question = ${next}, updated_at = now() where id = ${data.id}`;
        else await sql`update dies set strip_location = ${data.place}, strip = 'כן', location_question = ${next}, updated_at = now() where id = ${data.id}`;
        await sql`
          insert into die_events (id, plant_id, die_id, kind, note, actor_id)
          values (${crypto.randomUUID()}, ${member.plantId}, ${data.id}, 'location', ${`${data.kind === "die" ? "מיקום המבלט" : "מיקום מערכת הפירוק"} נקבע: ${data.place} (תשובה לשאלה)`}, ${member.userId})
        `;
        const jobs = await syncDieTraits(sql, member.plantId, [data.kind === "die" ? { key: die.dot_key, diePlace: data.place } : { key: die.dot_key, stripPlace: data.place, strip: true }]);
        return { jobs };
      });
    });
  });

export type { LocPlace };
