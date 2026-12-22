/**
 * המודל לזיהוי קופסה מתמונה (בעלים): תמונות בדיקה — כל אחת עם קובץ הסכין של היצרן (PDF / CF2, חובה להשוואה), השוואת
 * המודלים (שלב 1: מודל אחד לכל בקשה — תשובות מהתמונות בלבד; שלב 2: הבדיקה מול הקבצים, המנצח וה־SKILL של כל מודל),
 * ובחירה ידנית. הלוגיקה ב־ai/photo-bench.server.ts; פעם בחודש — המשימה הלילית.
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { aiRoute } from "@/lib/mes/ai/client";
import type { AnswerSummary, PhotoModelChoice, PhotoRun, RefTruth } from "@/lib/mes/ai/photo-bench.server";
import { MesError, obj, requireManager, requireMember, requireRole, settle, str, type Result } from "./core";

const bench = () => import("@/lib/mes/ai/photo-bench.server");
const nest = () => import("@/lib/nest/nest.server");

/** קובץ סכין עד כ־3MB (כמו בכלי הסידור) */
const MAX_DIE = 3_200_000;

async function owner(userId: string) {
  const member = await requireMember(userId);
  requireManager(member);
  requireRole(member, "owner");
  return member;
}

/** תפקידי צבעים: צבע (#rrggbb) → cut / crease / … (כשהצבעים בקובץ לא הרגילים) */
function rolesOf(v: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(obj(v))) if (/^#[0-9a-f]{6}$/i.test(k) && ["cut", "crease", "rcrease", "perf", "partial", "ignore"].includes(String(x))) out[k.toLowerCase()] = String(x);
  return out;
}

/** קובץ הסכין שהועלה (base64) — PDF או CF2 בלבד */
async function dieUpload(plantId: string, name: string, data: string): Promise<{ ref: string; name: string; bytes: Buffer }> {
  const bytes = Buffer.from(data, "base64");
  if (!bytes.length) throw new MesError("קובץ הסכין ריק");
  if (bytes.length > MAX_DIE) throw new MesError("קובץ הסכין גדול מדי (עד כ־3MB). שומרים PDF של קו הסכין בלבד, בלי הגרפיקה");
  const n = await nest();
  if (!n.isPdf(bytes) && !n.isCf2File(bytes)) throw new MesError("קובץ הסכין: PDF או CF2 של יצרן הסכינים");
  const { saveDataUrl } = await import("@/lib/mes/files/blob.server");
  const ref = await saveDataUrl(plantId, "ai-photo-dies", `data:${n.isPdf(bytes) ? "application/pdf" : "application/octet-stream"};base64,${data}`);
  return { ref, name: name || (n.isPdf(bytes) ? "die.pdf" : "die.cf2"), bytes };
}

export type PhotoRefView = {
  id: string;
  url: string;
  expectStyle: string;
  note: string;
  /** "חסר PDF" כשאין */
  dieName: string;
  dieUrl: string;
  dieRoles: Record<string, string>;
  truth: RefTruth | null;
};

/** מה ה־SKILL של מודל אומר (למסך) */
export type SkillView = { model: string; learnedAt: string; summary: string[]; notes: string[]; repeats: number; timeoutMs: number | null };

export const photoBenchState = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ route: string; models: string[]; current: PhotoModelChoice; refs: PhotoRefView[]; runs: PhotoRun[]; skills: SkillView[]; styles: { id: string; name: string }[] }>> => {
    return settle(async () => {
      const m = await owner(context.userId);
      const b = await bench();
      const { viewUrl } = await import("@/lib/mes/files/blob.server");
      const refs = await b.listRefs(m.plantId);
      const styles = ((await nest()).styles() as { id: string; name: string }[]).map((s) => ({ id: s.id, name: s.name }));
      return {
        route: aiRoute(),
        models: b.photoBenchModels(),
        current: await b.currentPhotoModel(m.plantId),
        refs: refs.map((r) => ({ id: r.id, url: viewUrl(r.image), expectStyle: r.expectStyle, note: r.note, dieName: r.dieFile ? r.dieName : "", dieUrl: r.dieFile ? viewUrl(r.dieFile) : "", dieRoles: r.dieRoles, truth: r.dieFile ? r.truth : null })),
        runs: await b.latestRuns(m.plantId, 3),
        skills: (await b.listSkills(m.plantId)).map((s) => ({ model: s.model, learnedAt: s.learnedAt, summary: s.summary ?? [], notes: s.notes ?? [], repeats: s.repeats, timeoutMs: s.timeoutMs })),
        styles,
      };
    });
  });

/**
 * תמונת בדיקה: התמונה (base64, עד כ־3MB), מה שהבעלים יודע עליה (סגנון, או none — רמז; האמת מהקובץ), וקובץ הסכין של היצרן —
 * חובה להשוואה; אפשר לצרף אותו גם אחר כך (attachPhotoRefDie). מחזיר את האמת מהקובץ (וסתירה, אם יש).
 */
export const addPhotoRef = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const die = obj(o.die);
    return {
      data: str(o.data, 4_400_000),
      type: str(o.type, 40) || "image/jpeg",
      expectStyle: str(o.expectStyle, 40),
      note: str(o.note, 300),
      die: str(die.data, 4_400_000) ? { name: str(die.name, 160), data: str(die.data, 4_400_000) } : null,
      roles: rolesOf(o.roles),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string; truth: RefTruth | null }>> => {
    return settle(async () => {
      const m = await owner(context.userId);
      const b = await bench();
      if (!/^image\/(jpeg|png|webp)$/.test(data.type)) throw new MesError("תמונה: JPEG / PNG / WebP");
      if (!data.data) throw new MesError("לא נבחרה תמונה");
      const known = ((await nest()).styles() as { id: string }[]).some((s) => s.id === data.expectStyle);
      if (data.expectStyle !== "none" && !known) throw new MesError("בוחרים את הסגנון הנכון, או ״לא אחד הסגנונות״");
      if ((await b.listRefs(m.plantId)).length >= b.MAX_REFS) throw new MesError(`עד ${b.MAX_REFS} תמונות בדיקה — מוחקים אחת קודם`);
      const die = data.die ? await dieUpload(m.plantId, data.die.name, data.die.data) : null;
      const { saveDataUrl } = await import("@/lib/mes/files/blob.server");
      const image = await saveDataUrl(m.plantId, "ai-photo-refs", `data:${data.type};base64,${data.data}`);
      const { createHash } = await import("node:crypto");
      const hash = createHash("sha1").update(Buffer.from(data.data, "base64")).digest("hex");
      const id = crypto.randomUUID();
      const sql = await getSql();
      await sql`
        insert into ai_photo_refs (id, plant_id, image, media_type, expect_style, note, created_by, image_hash)
        values (${id}, ${m.plantId}, ${image}, ${data.type}, ${data.expectStyle}, ${data.note}, ${m.displayName}, ${hash})
      `;
      if (!die) return { id, truth: null };
      try {
        return { id, truth: await b.setRefDie(m.plantId, id, die, data.roles) };
      } catch (e) {
        throw new MesError(`התמונה נשמרה, אבל קובץ הסכין לא נקרא: ${e instanceof Error ? e.message : "שגיאה"}`);
      }
    });
  });

/** קובץ הסכין לתמונת בדיקה קיימת (או בדיקה מחדש של הקובץ שכבר יש, עם תפקידי צבעים אחרים) */
export const attachPhotoRefDie = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), name: str(o.name, 160), data: str(o.data, 4_400_000), roles: rolesOf(o.roles) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<RefTruth>> => {
    return settle(async () => {
      const m = await owner(context.userId);
      const b = await bench();
      const die = data.data ? await dieUpload(m.plantId, data.name, data.data) : null;
      try {
        return await b.setRefDie(m.plantId, data.id, die, data.roles);
      } catch (e) {
        throw new MesError(e instanceof Error ? e.message : "קובץ הסכין לא נקרא");
      }
    });
  });

export const removePhotoRef = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ removed: boolean }>> => {
    return settle(async () => {
      const m = await owner(context.userId);
      const sql = await getSql();
      const rows = await sql<{ id: string }>`delete from ai_photo_refs where id = ${data.id} and plant_id = ${m.plantId} returning id`;
      return { removed: rows.length > 0 };
    });
  });

export const startPhotoBench = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ runId: string; models: string[] }>> => {
    return settle(async () => {
      const m = await owner(context.userId);
      const b = await bench();
      try {
        const run = await b.startRun(m.plantId, "manual");
        return { runId: run.id, models: run.models };
      } catch (e) {
        throw new MesError(e instanceof Error ? e.message : "ההשוואה לא התחילה");
      }
    });
  });

/** שלב 1 — מודל אחד עונה על תמונות הבדיקה (עד כדקה וחצי), בלי ציון */
export const runPhotoBenchModel = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { runId: str(o.runId, 80), model: str(o.model, 120) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<AnswerSummary>> => {
    return settle(async () => {
      const m = await owner(context.userId);
      try {
        return await (await bench()).runModel(m.plantId, data.runId, data.model);
      } catch (e) {
        throw new MesError(e instanceof Error ? e.message : "המודל לא רץ");
      }
    });
  });

/** שלב 2 — הבדיקה מול קבצי הסכין, המנצח, ה־SKILL של כל מודל וההחלטה */
export const finishPhotoBench = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ runId: str(obj(input).runId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PhotoRun>> => {
    return settle(async () => {
      const m = await owner(context.userId);
      try {
        return await (await bench()).finishRun(m.plantId, data.runId);
      } catch (e) {
        throw new MesError(e instanceof Error ? e.message : "הבדיקה מול קבצי הסכין נכשלה");
      }
    });
  });

/** בחירה ידנית של מודל לתמונות (model ריק — חזרה לבחירה האוטומטית של ההשוואה החודשית) */
export const setPhotoModelManual = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ model: str(obj(input).model, 120) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PhotoModelChoice>> => {
    return settle(async () => {
      const m = await owner(context.userId);
      const b = await bench();
      if (!data.model) await b.clearManualPhotoModel(m.plantId);
      else {
        if (!b.photoBenchModels().includes(data.model)) throw new MesError("מודל לא מוכר");
        await b.setPhotoModel(m.plantId, data.model, "manual");
      }
      return b.currentPhotoModel(m.plantId);
    });
  });
