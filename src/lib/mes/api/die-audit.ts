/**
 * בדיקת הוראות שטאנץ בכל הפקעות (מחסן המבלטים → "בדיקת פקעות"): לכל פקע עם שטאנץ ומבלט —
 * האם המבלט במחסן (גם בכתיב אחר), האם מיקום המבלט בהוראות, ואילו מאפיינים חסרים מול הפקע המקשרת / הקודמת עם אותו מבלט
 * (ישן מול חדש). ופרמטרים מהמערכת הישנה שאין להם שדה בחדשה (legacy:…) — לא מנחשים לאן, רק מראים ושואלים.
 * קריאה בלבד: ההשלמה עצמה קורית כשפותחים את ההוראות (fillJobDefaults), או בכפתור השלמה.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { centerName } from "@/lib/mes/catalog";
import { dieDigits, dotKey, sameDie } from "@/lib/mes/rules/dies";
import { DIE_COPY, DIE_COPY_LABEL, dieStatusLabel } from "./die-fill";
import { jobDot, requireDieWrite, samePlace } from "./dies";
import { fillJobDefaults } from "./dot-defaults";
import { MesError, obj, parseCenterTraits, requireManager, requireMember, settle, type Result } from "./core";

export type DieAuditRow = {
  woId: string;
  woNo: string;
  status: string;
  legacy: boolean;
  dot: string;
  /** במחסן: exact / alias (בכתיב אחר) / none */
  store: "exact" | "alias" | "none";
  storeStatus: string;
  storePlace: string;
  jobPlace: string;
  /** ok — מיקום בהוראות כמו במחסן; fill — ריק, יושלם מהמחסן; differs — שונה מהמחסן; none — אין מיקום במחסן */
  place: "ok" | "fill" | "differs" | "none";
  /** מאפיינים שיש למקור ואין לפקע */
  missing: string[];
  sourceWoNo: string;
  sourceWhy: "linked" | "same-die" | "";
  sourceLegacy: boolean;
};

export type DieAudit = {
  scope: "release" | "all";
  total: number;
  counts: { inStore: number; alias: number; notInStore: number; placeOk: number; placeFill: number; placeDiffers: number; missingTraits: number };
  rows: DieAuditRow[];
  /** פרמטרים מהישנה בלי שדה בחדשה: התחנה, שם הפרמטר, בכמה פקעות, ודוגמה */
  unmapped: { center: string; label: string; jobs: number; example: string }[];
};

export const dieAudit = createServerFn({ method: "GET" })
  .validator((input: unknown) => ({ scope: obj(input).scope === "all" ? ("all" as const) : ("release" as const) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<DieAudit>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireManager(member);
      const sql = await getSql();
      const dies = await sql<{ dot: string; dot_key: string; status: string; location: string }>`
        select dot, dot_key, status, location from dies where plant_id = ${member.plantId} and status <> 'scrapped'
      `;
      const byKey = new Map(dies.map((d) => [d.dot_key, d]));
      const byDigits = new Map<string, typeof dies>();
      for (const d of dies) {
        const g = dieDigits(d.dot_key);
        if (g) byDigits.set(g, [...(byDigits.get(g) ?? []), d]);
      }
      const jobs = await sql<{ id: string; wo_no: string; status: string; legacy_no: string | null; linked: string | null; center_traits: string | null; spec: string | null; created_at: string }>`
        select w.id, w.wo_no, w.status, w.legacy_no, w.linked, o.center_traits, o.spec, w.created_at::text as created_at
        from work_orders w join orders o on o.id = w.order_id
        where w.plant_id = ${member.plantId} and w.status <> 'cancelled'
          and exists (select 1 from route_steps s where s.work_order_id = w.id and s.center_id = 'die')
        order by w.created_at desc
      `;
      const parsed = jobs.map((j) => {
        const traits = parseCenterTraits(j.center_traits);
        return { ...j, traits, die: traits.die ?? {}, key: dotKey(jobDot(j.center_traits, j.spec)) };
      });
      const byWoNo = new Map(parsed.map((j) => [j.wo_no, j]));
      // פקעות לפי מבלט (המספר המשותף לכתיבים) — כדי לא להשוות כל פקע לכל פקע
      const byDie = new Map<string, typeof parsed>();
      for (const o of parsed) {
        const g = o.key ? dieDigits(o.key) || o.key : "";
        if (g) byDie.set(g, [...(byDie.get(g) ?? []), o]);
      }
      const has = (v: unknown) => typeof v === "string" && v.trim() !== "";
      const copyOf = (die: Record<string, unknown>) => DIE_COPY.filter((f) => has(die[f]));
      const rows: DieAuditRow[] = [];
      const unmapped = new Map<string, { center: string; label: string; jobs: number; example: string }>();
      for (const j of parsed) {
        // פרמטרים מהישנה בלי שדה (legacy:<תווית>) — בכל התחנות
        for (const [center, values] of Object.entries(j.traits)) {
          for (const [k, v] of Object.entries(values ?? {})) {
            if (!k.startsWith("legacy:") || !has(v)) continue;
            const id = `${center}|${k}`;
            const cur = unmapped.get(id) ?? { center: centerName(center), label: k.slice("legacy:".length), jobs: 0, example: `${j.wo_no}: ${String(v)}` };
            cur.jobs += 1;
            unmapped.set(id, cur);
          }
        }
        if (data.scope === "release" && j.status !== "draft") continue;
        if (!j.key) continue;
        const exact = byKey.get(j.key);
        const alias = (byDigits.get(dieDigits(j.key)) ?? []).filter((d) => d.dot_key !== j.key && sameDie(d.dot_key, j.key));
        const withPlace = [exact, ...alias].find((d) => d && has(d.location));
        const storePlace = withPlace?.location ?? "";
        const jobPlace = String(j.die.diePlace ?? "").trim();
        const place: DieAuditRow["place"] = !storePlace ? "none" : !jobPlace ? "fill" : samePlace(jobPlace, storePlace) ? "ok" : "differs";
        // המקור: הפקע המקשרת עם הוראות שטאנץ, אחרת האחרונה שנפתחה לפניה עם אותו מבלט (לא פקע חדשה יותר —
        // אחרת אחרי השלמה של פקעות פתוחות, פקעות ישנות "חסרות" את מה שהושלם בחדשות)
        const linked = j.linked ? byWoNo.get(j.linked.trim()) : undefined;
        const source = linked && copyOf(linked.die).length ? { job: linked, why: "linked" as const } : (() => {
          const prev = (byDie.get(dieDigits(j.key) || j.key) ?? []).find((o) => o.id !== j.id && o.created_at < j.created_at && sameDie(o.key, j.key) && copyOf(o.die).length);
          return prev ? { job: prev, why: "same-die" as const } : null;
        })();
        const missing = source ? DIE_COPY.filter((f) => !has(j.die[f]) && has(source.job.die[f])).map((f) => DIE_COPY_LABEL[f]) : [];
        rows.push({
          woId: j.id,
          woNo: j.wo_no,
          status: j.status,
          legacy: Boolean(j.legacy_no),
          dot: String(j.die.dot ?? j.key),
          store: exact ? (has(exact.location) || !alias.length ? "exact" : "alias") : alias.length ? "alias" : "none",
          storeStatus: (withPlace ?? exact ?? alias[0]) ? dieStatusLabel((withPlace ?? exact ?? alias[0])!.status) : "",
          storePlace,
          jobPlace,
          place,
          missing,
          sourceWoNo: source?.job.wo_no ?? "",
          sourceWhy: source?.why ?? "",
          sourceLegacy: Boolean(source?.job.legacy_no),
        });
      }
      const counts = {
        inStore: rows.filter((r) => r.store !== "none").length,
        alias: rows.filter((r) => r.store === "alias").length,
        notInStore: rows.filter((r) => r.store === "none").length,
        placeOk: rows.filter((r) => r.place === "ok").length,
        placeFill: rows.filter((r) => r.place === "fill").length,
        placeDiffers: rows.filter((r) => r.place === "differs").length,
        missingTraits: rows.filter((r) => r.missing.length).length,
      };
      return {
        scope: data.scope,
        total: rows.length,
        counts,
        // הבעייתיות קודם
        rows: rows.sort((a, b) => score(b) - score(a)).slice(0, 500),
        unmapped: [...unmapped.values()].sort((a, b) => b.jobs - a.jobs),
      };
    });
  });

function score(r: DieAuditRow): number {
  return (r.store === "none" ? 8 : 0) + (r.place === "differs" ? 4 : 0) + (r.place === "fill" ? 2 : 0) + (r.missing.length ? 1 : 0);
}

/** השלמה לפקעות פתוחות (טיוטה / ברצפה / ממתינה): מה שהיה קורה בפתיחת ההוראות — רק שדות ריקים */
export const fillDieTraits = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const ids = Array.isArray(obj(input).woIds) ? (obj(input).woIds as unknown[]).map(String).slice(0, 500) : [];
    return { woIds: ids };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ jobs: number }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireDieWrite(member);
      if (!data.woIds.length) throw new MesError("לא נבחרו פקעות");
      const sql = await getSql();
      const open = await sql<{ id: string }>`
        select id from work_orders where plant_id = ${member.plantId} and status in ('draft', 'released', 'held')
          and id in (select jsonb_array_elements_text(${JSON.stringify(data.woIds)}::jsonb))
      `;
      for (const w of open) await fillJobDefaults(sql, member.plantId, w.id);
      return { jobs: open.length };
    });
  });
