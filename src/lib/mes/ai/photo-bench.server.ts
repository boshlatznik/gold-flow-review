/**
 * המודל לזיהוי קופסה מתמונה (בעלים, 20.10.2026: "תבדוק מי הכי כשיר למשימה, הכי מהיר ומדויק, ואיתו תעבוד. פעם בחודש תעשה
 * בדיקה ואם יש מישהו טוב יותר תחליף").
 *
 * הבדיקה ההפוכה (בעלים, 20.10.2026: "קודם ניתוח התמונה והמידות, איסוף תשובות וסטטיסטיקה מכל המודלים, לאחר מכן בדיקה מול
 * קובץ ה־PDF — מי שהיה הכי קרוב בזמן הכי טוב הוא המנצח… המודלים האחרים יקבלו הוראות ב־SKILL… לא עושים השוואה בלי ה־PDF"):
 * • לכל תמונת בדיקה — קובץ הסכין של היצרן (PDF / CF2). ממנו האמת (GOLD-NEST truth.mjs): הסגנון והמידות שבונים אותו מחדש,
 *   או none. תמונה בלי קובץ — "חסר PDF", ולא נכנסת להשוואה.
 * • שלב 1 (runModel, מודל אחד לכל בקשה — בתוך 120 השניות של הפונקציה): כל מודל עונה מהתמונות בלבד, כל תמונה REPEATS
 *   פעמים (או פעם אחת כשה־SKILL שלו אומר שהוא יציב); התשובה נשמרת כמו שהגיעה, עם השעה והזמן. בלי ציון.
 * • שלב 2 (finishRun, אחרי שכל המודלים ענו): קבצי הסכין נפתחים, וכל תשובה נבדקת מול האמת (calibration.mjs): 70 על סגנון
 *   נכון, עד 30 על הקרבה לקובץ; הכי קרוב — ובשוויון המהיר — מנצח; ולכל מודל נלמד SKILL מהפספוסים שלו (הערות לפרומפט,
 *   תיקון החטאה קבועה במידות, חזרות וזמן המתנה). ה־SKILL נשלח עם המודל — באתר ובהשוואה הבאה.
 * • מחליפים מודל רק כשהמנצח טוב בבירור (SWITCH_MARGIN), ולא כשהבעלים בחר מודל ידנית (אז ההשוואה רק ממליצה).
 * • אותו מודל, אותה תמונה, אותו פרומפט ואותו SKILL — לא שואלים שוב (ai_photo_answers).
 * פעם בחודש — המשימה הלילית: מה־1 בחודש, מודל אחד בכל לילה, ואחרי האחרון — הבדיקה מול הקבצים וההחלטה.
 */
import { createHash } from "node:crypto";
import { getSql } from "@/lib/db";
import { aiRoute } from "@/lib/mes/ai/client";
import { readStored } from "@/lib/mes/files/blob.server";
import { israelYmd } from "@/lib/mes/rules/dates";
import type { BenchAnswer, BenchLine, DieTruth, PhotoSkill } from "@/lib/nest/nest.server";

const nest = () => import("@/lib/nest/nest.server");

export const REPEATS = 2;
export const MAX_REFS = 8;
/** כמה מחכים לכל תשובה בהשוואה (כל התמונות של מודל רצות במקביל — כך מודל אחד נגמר בתוך זמן הפונקציה) */
export const BENCH_TIMEOUT_MS = 80_000;
/** המנצח מחליף את המודל הנוכחי רק אם הוא טוב ממנו לפחות בכך (נקודות מתוך 100) */
export const SWITCH_MARGIN = 3;

/** המודלים להשוואה: AI_PHOTO_MODELS, אחרת — דרך ה־Gateway כל הספקים עם ראייה; ישירות ל־xAI — רק grok */
export function photoBenchModels(): string[] {
  const env = process.env.AI_PHOTO_MODELS?.trim();
  if (env) return env.split(",").map((m) => m.trim()).filter(Boolean);
  if (aiRoute() !== "gateway") return ["grok-4-1-fast-non-reasoning"];
  return ["anthropic/claude-opus-5.5", "anthropic/claude-sonnet-5.5", "openai/gpt-6.1-sol", "google/gemini-3.5-flash", "spacexai/grok-4.1-fast-non-reasoning"];
}

/** האמת מהקובץ כפי שנשמרה עם התמונה, והצבעים שבקובץ (לתיקון תפקידים) */
export type RefTruth = DieTruth & { colors: { color: string; role: string; length: number }[] };

export type PhotoRef = {
  id: string;
  image: string;
  mediaType: string;
  /** מה שהבעלים סימן (רמז לבדיקה, וסתירה מול הקובץ מוצגת) */
  expectStyle: string;
  expectL: number | null;
  expectW: number | null;
  expectD: number | null;
  note: string;
  /** קובץ הסכין של היצרן (הפניה לאחסון); ריק — "חסר PDF" */
  dieFile: string;
  dieName: string;
  dieRoles: Record<string, string>;
  truth: RefTruth | null;
  imageHash: string;
};

/** תמונה שנכנסת להשוואה: יש לה קובץ סכין והאמת ממנו */
export const hasDie = (r: Pick<PhotoRef, "dieFile" | "truth">) => Boolean(r.dieFile && r.truth);

/** ניסיון אחד של מודל על תמונה (שלב 1): התשובה כמו שהגיעה, או שגיאה */
export type BenchTry = { refId: string; repeat: number; at: string; ms: number; cached: boolean; answer: BenchAnswer | { error: string } };

/** התשובות של מודל אחד בהרצה (שלב 1); answeredAt ריק — המודל התחיל ולא סיים (הפונקציה נקטעה) */
export type ModelAnswers = { model: string; startedAt: string; answeredAt: string | null; repeats: number; timeoutMs: number; skillAt: string | null; tries: BenchTry[] };

/** הבדיקה מול קבצי הסכין (שלב 2) */
export type RunCheck = {
  at: string;
  ms: number;
  /** הדירוג: הציון הגבוה קודם; בהפרש קטן — המהיר */
  lines: (BenchLine & { p90Ms: number | null; stable: string; highOk: string })[];
  winner: string;
  /** לכל מודל: הציון של כל ניסיון מול הקובץ */
  scores: Record<string, { refId: string; repeat: number; said: string; styleOk: boolean; score: number; dieMean: number | null; sizeErr: number | null; error: string }[]>;
  /** לכל מודל: מה ה־SKILL שלו למד — בעברית למסך, וההוראות שנכנסות לפרומפט שלו */
  skills: Record<string, { summary: string[]; notes: string[]; repeats: number; timeoutMs: number | null; size: string }>;
  /** האמת של כל קובץ */
  truths: Record<string, { style: string; size: [number, number]; mean: number | null }>;
};

const sha1 = (s: string | Buffer) => createHash("sha1").update(s).digest("hex");
const json = <T>(v: unknown, d: T): T => (typeof v === "string" ? (JSON.parse(v) as T) : ((v as T) ?? d));

/* ───────────── תמונות הבדיקה ───────────── */

type RefRow = { id: string; image: string; media_type: string; expect_style: string; expect_l: string | null; expect_w: string | null; expect_d: string | null; note: string; die_file: string; die_name: string; die_roles: unknown; truth: unknown; image_hash: string };
const num = (v: string | number | null) => (v == null ? null : Number(v));
const toRef = (r: RefRow): PhotoRef => ({
  id: r.id,
  image: r.image,
  mediaType: r.media_type,
  expectStyle: r.expect_style,
  expectL: num(r.expect_l),
  expectW: num(r.expect_w),
  expectD: num(r.expect_d),
  note: r.note,
  dieFile: r.die_file ?? "",
  dieName: r.die_name ?? "",
  dieRoles: json<Record<string, string>>(r.die_roles, {}),
  truth: json<RefTruth | null>(r.truth, null),
  imageHash: r.image_hash ?? "",
});

export async function listRefs(plantId: string): Promise<PhotoRef[]> {
  const sql = await getSql();
  const rows = await sql<RefRow>`select id, image, media_type, expect_style, expect_l, expect_w, expect_d, note, die_file, die_name, die_roles, truth, image_hash from ai_photo_refs where plant_id = ${plantId} order by created_at limit ${MAX_REFS}`;
  return rows.map(toRef);
}

/** קובץ הסכין של תמונת בדיקה: נשמר, והאמת ממנו (dieTruth; עם הסגנון שסומן — מהר, וסתירה מוצגת) */
export async function setRefDie(plantId: string, refId: string, file: { ref: string; name: string; bytes: Buffer } | null, roles: Record<string, string>): Promise<RefTruth> {
  const sql = await getSql();
  const ref = (await listRefs(plantId)).find((r) => r.id === refId);
  if (!ref) throw new Error("תמונת הבדיקה לא נמצאה");
  let bytes = file?.bytes ?? null;
  if (!bytes) {
    const stored = ref.dieFile ? await readStored(ref.dieFile) : null;
    if (!stored) throw new Error("חסר קובץ הסכין של היצרן (PDF / CF2)");
    bytes = stored.bytes;
  }
  const { truth, colors } = await (await nest()).dieFileTruth(bytes, ref.expectStyle, roles);
  const full: RefTruth = { ...truth, colors };
  await sql`
    update ai_photo_refs set die_file = ${file?.ref ?? ref.dieFile}, die_name = ${file?.name ?? ref.dieName}, die_roles = ${JSON.stringify(roles)}::jsonb, truth = ${JSON.stringify(full)}::jsonb
    where id = ${refId} and plant_id = ${plantId}
  `;
  return full;
}

/* ───────────── המודל שהאתר עובד איתו ───────────── */

export type PhotoModelChoice = { model: string; how: "auto" | "manual" | "default"; chosenAt: string | null };

/** המודל שהאתר עובד איתו לתמונות (בלי בחירה — ברירת המחדל של nest.server) */
export async function currentPhotoModel(plantId: string): Promise<PhotoModelChoice> {
  const sql = await getSql();
  const row = (await sql<{ model: string; how: string; chosen_at: Date }>`select model, how, chosen_at from ai_photo_model where plant_id = ${plantId}`)[0];
  if (row) return { model: row.model, how: row.how === "manual" ? "manual" : "auto", chosenAt: new Date(row.chosen_at).toISOString() };
  return { model: (await nest()).photoModel(), how: "default", chosenAt: null };
}

export async function setPhotoModel(plantId: string, model: string, how: "auto" | "manual", runId: string | null = null): Promise<void> {
  const sql = await getSql();
  await sql`
    insert into ai_photo_model (plant_id, model, how, chosen_at, run_id) values (${plantId}, ${model}, ${how}, now(), ${runId})
    on conflict (plant_id) do update set model = excluded.model, how = excluded.how, chosen_at = excluded.chosen_at, run_id = excluded.run_id
  `;
}

/** חזרה לבחירה האוטומטית (הבדיקה החודשית שוב רשאית להחליף) */
export async function clearManualPhotoModel(plantId: string): Promise<void> {
  const sql = await getSql();
  await sql`update ai_photo_model set how = 'auto' where plant_id = ${plantId}`;
}

/* ───────────── ה־SKILL של כל מודל ───────────── */

export async function getSkill(plantId: string, model: string): Promise<PhotoSkill | null> {
  const sql = await getSql();
  const row = (await sql<{ skill: unknown }>`select skill from ai_photo_skills where plant_id = ${plantId} and model = ${model}`)[0];
  return row ? json<PhotoSkill | null>(row.skill, null) : null;
}

export async function listSkills(plantId: string): Promise<PhotoSkill[]> {
  const sql = await getSql();
  return (await sql<{ skill: unknown }>`select skill from ai_photo_skills where plant_id = ${plantId} order by model`).map((r) => json<PhotoSkill>(r.skill, {} as PhotoSkill));
}

async function saveSkill(plantId: string, model: string, skill: PhotoSkill, runId: string): Promise<void> {
  const sql = await getSql();
  await sql`
    insert into ai_photo_skills (plant_id, model, skill, learned_at, run_id) values (${plantId}, ${model}, ${JSON.stringify(skill)}::jsonb, now(), ${runId})
    on conflict (plant_id, model) do update set skill = excluded.skill, learned_at = excluded.learned_at, run_id = excluded.run_id
  `;
}

/**
 * מה מה־SKILL משנה את התשובה: ההוראות בפרומפט ותיקון המידות עצמו (שינוי בהם — שואלים שוב). SKILL בלי הוראות ובלי תיקון —
 * כמו בלי SKILL (המספרים שמאחוריו — כמה קופסאות, הסטייה — משתנים בכל הרצה ולא משנים את השאלה).
 */
const skillKey = (skill: PhotoSkill | null) => {
  const notes = (skill?.notes ?? []).map((x) => String(x).trim()).filter(Boolean);
  const s = skill?.size;
  const size = s && s.kind !== "none" ? { kind: s.kind, factor: s.factor ?? null, factors: s.factors ?? null, offsets: s.offsets ?? null } : null;
  return notes.length || size ? sha1(JSON.stringify({ notes, size })).slice(0, 12) : "";
};

/** כמה פעמים ואיך לחכות למודל — מה־SKILL שלו (יציב — פעם אחת; זמן המתנה מ־90% מהתשובות שלו), אחרת ברירת המחדל */
function pace(skill: PhotoSkill | null): { repeats: number; timeoutMs: number } {
  const repeats = skill?.repeats === 1 ? 1 : REPEATS;
  const t = Number(skill?.timeoutMs);
  return { repeats, timeoutMs: Number.isFinite(t) && t > 0 ? Math.min(BENCH_TIMEOUT_MS, Math.max(20_000, t)) : BENCH_TIMEOUT_MS };
}

/* ───────────── הרצות ───────────── */

export type PhotoRun = {
  id: string;
  runAt: string;
  trigger: string;
  models: string[];
  refIds: string[];
  /** שלב 1: התשובות של כל מודל */
  results: Record<string, ModelAnswers>;
  /** שלב 2: הבדיקה מול קבצי הסכין */
  checked: RunCheck | null;
  checkedAt: string | null;
  /** הרצה מלפני הבדיקה מול קובץ הסכין (בלי קבצים) — מוצגת, לא נספרת */
  legacy: boolean;
  finishedAt: string | null;
  best: string;
  chosen: string;
  switched: boolean;
  note: string;
};
type RunRow = { id: string; run_at: Date; trigger: string; models: unknown; ref_ids: unknown; results: unknown; checked: unknown; checked_at: Date | null; finished_at: Date | null; best_model: string; chosen_model: string; switched: boolean; note: string };
const toRun = (r: RunRow): PhotoRun => {
  const results = json<Record<string, ModelAnswers>>(r.results, {});
  const legacy = Object.values(results).some((x) => !Array.isArray((x as { tries?: unknown }).tries));
  return {
    id: r.id,
    runAt: new Date(r.run_at).toISOString(),
    trigger: r.trigger,
    models: json<string[]>(r.models, []),
    refIds: json<string[]>(r.ref_ids, []),
    results: legacy ? {} : results,
    checked: json<RunCheck | null>(r.checked, null),
    checkedAt: r.checked_at ? new Date(r.checked_at).toISOString() : null,
    legacy,
    finishedAt: r.finished_at ? new Date(r.finished_at).toISOString() : null,
    best: r.best_model,
    chosen: r.chosen_model,
    switched: r.switched,
    note: r.note,
  };
};

export async function latestRuns(plantId: string, n = 3): Promise<PhotoRun[]> {
  const sql = await getSql();
  return (await sql<RunRow>`select * from ai_photo_runs where plant_id = ${plantId} order by run_at desc limit ${n}`).map(toRun);
}

async function getRun(plantId: string, runId: string): Promise<PhotoRun | null> {
  const sql = await getSql();
  const row = (await sql<RunRow>`select * from ai_photo_runs where id = ${runId} and plant_id = ${plantId}`)[0];
  return row ? toRun(row) : null;
}

export async function startRun(plantId: string, trigger: "manual" | "monthly", models = photoBenchModels(), at = new Date()): Promise<PhotoRun> {
  if (!models.length) throw new Error("אין מודלים להשוואה (אין חיבור AI)");
  const refs = (await listRefs(plantId)).filter(hasDie);
  if (!refs.length) throw new Error("אין תמונות בדיקה עם קובץ סכין: לכל תמונה מעלים את קובץ ה־PDF / CF2 של יצרן הסכינים — בלי הקובץ אין השוואה");
  const sql = await getSql();
  const id = crypto.randomUUID();
  await sql`insert into ai_photo_runs (id, plant_id, run_at, trigger, models, ref_ids) values (${id}, ${plantId}, ${at.toISOString()}, ${trigger}, ${JSON.stringify(models)}, ${JSON.stringify(refs.map((r) => r.id))}::jsonb)`;
  return (await getRun(plantId, id))!;
}

/** סיכום של שלב 1 למודל אחד (למסך, בזמן ההרצה) */
export type AnswerSummary = { model: string; answers: number; errors: number; cached: number; avgMs: number };

/**
 * שלב 1 — מודל אחד על תמונות הבדיקה: רק תשובות מהתמונות, בלי ציון (קובץ הסכין לא נפתח). כל התמונות במקביל; כל תמונה
 * REPEATS פעמים (או פעם אחת כשה־SKILL אומר שהמודל יציב); תשובה שכבר התקבלה לאותה תמונה, פרומפט ו־SKILL — לא שואלים שוב.
 */
export async function runModel(plantId: string, runId: string, model: string, fetcher?: typeof fetch): Promise<AnswerSummary> {
  const run = await getRun(plantId, runId);
  if (!run) throw new Error("ההרצה לא נמצאה");
  if (!run.models.includes(model)) throw new Error("המודל לא בהרצה הזו");
  if (run.finishedAt) throw new Error("ההרצה כבר הסתיימה");
  const refs = (await listRefs(plantId)).filter((r) => run.refIds.includes(r.id) && hasDie(r));
  const n = await nest();
  const sql = await getSql();
  const skill = await getSkill(plantId, model);
  const { repeats, timeoutMs } = pace(skill);
  const startedAt = new Date().toISOString();
  const head = { model, startedAt, repeats, timeoutMs, skillAt: skill?.learnedAt ?? null };
  // נרשם עוד לפני התשובות (answeredAt ריק): אם הפונקציה נקטעת באמצע (120 השניות), הלילה הבא עובר למודל הבא ולא חוזר עליו כל החודש
  await sql`update ai_photo_runs set results = results || ${JSON.stringify({ [model]: { ...head, answeredAt: null, tries: [] } })}::jsonb where id = ${runId} and plant_id = ${plantId}`;
  const images = await Promise.all(
    refs.map(async (ref) => {
      const stored = await readStored(ref.image);
      let hash = ref.imageHash;
      if (stored && !hash) {
        hash = sha1(stored.bytes);
        await sql`update ai_photo_refs set image_hash = ${hash} where id = ${ref.id} and plant_id = ${plantId}`;
      }
      return { ref, stored, hash };
    }),
  );
  const tries = await Promise.all(
    images.flatMap(({ ref, stored, hash }) =>
      Array.from({ length: repeats }, async (_, i): Promise<BenchTry> => {
        const repeat = i + 1;
        const at = new Date().toISOString();
        if (!stored) return { refId: ref.id, repeat, at, ms: 0, cached: false, answer: { error: "התמונה לא נמצאה" } };
        const key = sha1([model, hash, n.PHOTO_PROMPT_VERSION, skillKey(skill), repeat].join("|"));
        const hit = (await sql<{ answer: unknown; ms: number; at: Date }>`select answer, ms, at from ai_photo_answers where plant_id = ${plantId} and key = ${key}`)[0];
        if (hit) return { refId: ref.id, repeat, at: new Date(hit.at).toISOString(), ms: hit.ms, cached: true, answer: json<BenchAnswer>(hit.answer, {} as BenchAnswer) };
        const t0 = Date.now();
        try {
          const answer = await n.benchAnswer([{ bytes: stored.bytes, mediaType: ref.mediaType }], fetcher, model, timeoutMs, skill);
          const ms = Date.now() - t0;
          await sql`
            insert into ai_photo_answers (plant_id, key, model, answer, ms, at) values (${plantId}, ${key}, ${model}, ${JSON.stringify(answer)}::jsonb, ${ms}, ${at})
            on conflict (plant_id, key) do nothing
          `;
          return { refId: ref.id, repeat, at, ms, cached: false, answer };
        } catch (e) {
          return { refId: ref.id, repeat, at, ms: Date.now() - t0, cached: false, answer: { error: e instanceof Error ? e.message.slice(0, 160) : "שגיאה" } };
        }
      }),
    ),
  );
  const answers: ModelAnswers = { ...head, answeredAt: new Date().toISOString(), tries };
  await sql`update ai_photo_runs set results = results || ${JSON.stringify({ [model]: answers })}::jsonb where id = ${runId} and plant_id = ${plantId} and finished_at is null`;
  const ok = tries.filter((t) => !("error" in t.answer));
  return { model, answers: tries.length, errors: tries.length - ok.length, cached: tries.filter((t) => t.cached).length, avgMs: ok.length ? Math.round(ok.reduce((s, t) => s + t.ms, 0) / ok.length) : 0 };
}

const sizeText = (size: PhotoSkill["size"] | undefined) => {
  if (!size || size.kind === "none") return "";
  if (size.kind === "scale") return `×${size.factor}`;
  const parts = (size.factors ?? size.offsets ?? {}) as Record<string, number>;
  return Object.entries(parts).map(([k, v]) => `${k} ${size.kind === "offset" ? `${v > 0 ? "+" : ""}${v} מ״מ` : `×${v}`}`).join(", ");
};

/**
 * שלב 2 — אחרי שכל המודלים ענו: קבצי הסכין נפתחים, כל תשובה נבדקת מול האמת של הקובץ שלה, המודלים מדורגים (הכי קרוב;
 * בשוויון — המהיר), ה־SKILL של כל מודל נלמד ונשמר, וההחלטה: להחליף רק בפער ברור, ולא על בחירה ידנית.
 */
export async function finishRun(plantId: string, runId: string): Promise<PhotoRun> {
  const run = await getRun(plantId, runId);
  if (!run) throw new Error("ההרצה לא נמצאה");
  if (run.finishedAt) return run;
  const n = await nest();
  const t0 = Date.now();
  const refs = (await listRefs(plantId)).filter((r) => run.refIds.includes(r.id) && hasDie(r));
  const truths: Record<string, DieTruth> = {};
  const dies: Record<string, unknown> = {};
  for (const ref of refs) {
    const stored = await readStored(ref.dieFile);
    if (!stored || !ref.truth) continue;
    dies[ref.id] = await n.loadDieFile(stored.bytes, ref.dieRoles);
    truths[ref.id] = ref.truth;
  }
  const tries = Object.values(run.results).flatMap((ma) => (ma.answeredAt ? ma.tries.filter((t) => dies[t.refId]).map((t) => ({ case: t.refId, model: ma.model, ms: t.ms, repeat: t.repeat, answer: t.answer })) : []));
  const current = await currentPhotoModel(plantId);
  let chosen = current.model;
  let switched = false;
  let record = false;
  let best = "";
  let check: RunCheck | null = null;
  let note: string;
  if (!tries.length) note = "אף מודל לא ענה — אין מה לבדוק מול קבצי הסכין";
  else {
    const out = n.checkPhotoBench(tries, truths, dies);
    for (const [model, skill] of Object.entries(out.skills)) await saveSkill(plantId, model, skill, runId);
    const scored = tries as (typeof tries[number] & { score?: { said: string; styleOk: boolean; score: number; dieMean: number | null; sizeErr: number | null; error: string } })[];
    const scores: RunCheck["scores"] = {};
    for (const t of scored) (scores[t.model] ||= []).push({ refId: t.case, repeat: t.repeat, said: t.score?.said ?? "", styleOk: Boolean(t.score?.styleOk), score: t.score?.score ?? 0, dieMean: t.score?.dieMean ?? null, sizeErr: t.score?.sizeErr ?? null, error: t.score?.error ?? "" });
    const extra = (model: string) => {
      const sk = out.skills[model] as PhotoSkill & { time?: { p90Ms: number | null }; stability?: { repeated: number; stable: number }; confidence?: Record<string, { n: number; ok: number }> };
      return {
        p90Ms: sk?.time?.p90Ms ?? null,
        stable: sk?.stability?.repeated ? `${sk.stability.stable}/${sk.stability.repeated}` : "—",
        highOk: sk?.confidence?.high?.n ? `${sk.confidence.high.ok}/${sk.confidence.high.n}` : "—",
      };
    };
    check = {
      at: new Date(t0).toISOString(),
      ms: 0,
      lines: out.lines.map((l) => ({ ...l, ...extra(l.model) })),
      winner: out.winner,
      scores,
      skills: Object.fromEntries(Object.entries(out.skills).map(([model, sk]) => [model, { summary: sk.summary ?? [], notes: sk.notes ?? [], repeats: sk.repeats, timeoutMs: sk.timeoutMs, size: sizeText(sk.size) }])),
      truths: Object.fromEntries(Object.entries(truths).map(([id, t]) => [id, { style: t.style, size: t.size, mean: t.mean }])),
    };
    const top = out.lines[0]!;
    best = top.model;
    const cur = out.lines.find((l) => l.model === current.model);
    if (top.score === 0) note = "אף מודל לא היה נכון מול קבצי הסכין — המודל לא הוחלף";
    else if (current.how === "manual") note = top.model === current.model ? `המודל שנבחר ידנית (${current.model}) הוא גם הקרוב ביותר לקבצים (${top.score})` : `נבחר ידנית ${current.model}; הקרוב ביותר לקבצי הסכין: ${top.model} (${top.score})`;
    else if (current.how === "default") {
      // ההשוואה הראשונה: המנצח נרשם כנבחר (גם כשהוא ברירת המחדל)
      chosen = top.model;
      record = true;
      switched = top.model !== current.model;
      note = switched ? `נבחר ${top.model} (${top.score}) במקום ברירת המחדל ${current.model}` : `${top.model} — הקרוב ביותר לקבצי הסכין (${top.score}), כמו ברירת המחדל`;
    } else if (top.model === current.model) note = `${top.model} נשאר — הקרוב ביותר לקבצי הסכין (${top.score})`;
    else if (!cur || cur.errors === cur.tries || top.score >= cur.score + SWITCH_MARGIN) {
      chosen = top.model;
      switched = record = true;
      note = `הוחלף ל־${top.model} (${top.score})${cur ? ` במקום ${current.model} (${cur.score})` : ""}`;
    } else note = `${current.model} נשאר (${cur.score}); ${top.model} (${top.score}) לא טוב ממנו בבירור`;
    const unanswered = run.models.filter((m) => !run.results[m]?.answeredAt);
    if (unanswered.length) note += ` · לא ענו: ${unanswered.join(", ")}`;
    check.ms = Date.now() - t0;
  }
  if (record) await setPhotoModel(plantId, chosen, "auto", runId);
  const sql = await getSql();
  await sql`
    update ai_photo_runs set finished_at = now(), checked = ${check ? JSON.stringify(check) : null}::jsonb, checked_at = ${check ? new Date().toISOString() : null},
      best_model = ${best}, chosen_model = ${chosen}, switched = ${switched}, note = ${note}
    where id = ${runId} and plant_id = ${plantId}
  `;
  return (await getRun(plantId, runId))!;
}

/**
 * מהמשימה הלילית: ב־1 בחודש (שעון ישראל) מתחילה השוואה חודשית ורץ המודל הראשון; בכל לילה אחריו — המודל הבא; אחרי האחרון —
 * הבדיקה מול קבצי הסכין וההחלטה. בלי תמונות בדיקה עם קובץ סכין — כלום. מחזיר מה נעשה (ליומן).
 */
export async function nightlyPhotoBench(plantId: string, at = new Date(), fetcher?: typeof fetch): Promise<string> {
  const sql = await getSql();
  const day = israelYmd(at);
  const month = day.slice(0, 7);
  const open = (await sql<RunRow>`select * from ai_photo_runs where plant_id = ${plantId} and trigger = 'monthly' and finished_at is null order by run_at desc limit 1`).map(toRun)[0];
  let run = open && israelYmd(new Date(open.runAt)).slice(0, 7) === month ? open : null;
  if (!run) {
    if (!day.endsWith("-01")) return "";
    const started = (await sql<{ n: number }>`select count(*)::int as n from ai_photo_runs where plant_id = ${plantId} and trigger = 'monthly' and run_at >= ${`${month}-01`}::date - interval '1 day'`)[0]?.n ?? 0;
    if (started) return "";
    if (!(await listRefs(plantId)).some(hasDie)) return "אין תמונות בדיקה עם קובץ סכין";
    run = await startRun(plantId, "monthly", photoBenchModels(), at);
  }
  const next = run.models.find((m) => !run.results[m]);
  if (next) {
    const r = await runModel(plantId, run.id, next, fetcher);
    return `${next}: ${r.answers - r.errors}/${r.answers} תשובות`;
  }
  const done = await finishRun(plantId, run.id);
  return done.note;
}

