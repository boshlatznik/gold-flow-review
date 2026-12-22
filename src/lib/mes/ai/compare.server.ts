/**
 * השוואת מודלים על הזמנה אחת: אותו קובץ (או גוף מייל) נקרא בכל מודל, וגם בקריאה המהירה בלי AI.
 * לכל תוצאה: ציון (order-score), זמן, ומה נקרא. במייל — גם מה שנקלט אז מהמייל, ומה שונה בינו לבין קריאה כמו במסך הפתיחה.
 * המנצח נשמר לפורמט (order_formats), וכל התוצאות ב־order_model_reads — כדי ללמוד גם ממה שיישמר בפועל.
 */
import { getSql } from "@/lib/db";
import { aiRoute, modelId } from "@/lib/mes/ai/client";
import { formatKeyFromResult, formatKeyOf, scoreRead, truthScore } from "@/lib/mes/ai/order-score";
import { CHOICE_WATCH_ORDERS } from "@/lib/mes/ai/model-choice";
import { decideFormat } from "@/lib/mes/ai/model-choice.server";
import { costOf } from "@/lib/mes/ai/model-prices.server";
import { carryUsage, usageOf } from "@/lib/mes/ai/usage";
import { quickPull } from "@/lib/mes/ai/order-quick.server";
import { readByTemplate } from "@/lib/mes/po-templates/index";
import { documentTaxIds } from "@/lib/mes/rules/tax-id";
import { descriptionsFromText, docTypeReason, notCustomerOrder, type PulledOrder } from "@/lib/mes/po-read";
import { defaultScanModel, orderContent, pageTextIsThin, readWithModel } from "@/lib/mes/scan-read";

/** המודלים להשוואה: AI_COMPARE_MODELS, אחרת — דרך ה־Gateway גם ספקים אחרים; ישירות ל־xAI — רק Grok */
export function compareModelList(): string[] {
  const env = process.env.AI_COMPARE_MODELS?.trim();
  if (env) return env.split(",").map((m) => m.trim()).filter(Boolean);
  // Grok 4.5 לא בהשוואה: בהרצה החיה (13.10.2026) לא ענה תוך 100 שניות ב־36 מתוך 63 הזמנות
  const grok = ["spacexai/grok-4.1-fast-non-reasoning"];
  if (aiRoute() !== "gateway") return grok;
  return [...grok, "anthropic/claude-sonnet-5.5", "google/gemini-3.5-flash", "openai/gpt-6.1-sol"];
}

/**
 * המודל לקריאה חוזרת כשהשער והקורא לא מסכימים (22.11.2026): AI_STRONG_MODEL, אחרת המודל הראשון ברשימת ההשוואה שאינו
 * המודל שכבר קרא ואינו מאותה משפחה. "" — אין מודל אחר (בלי Gateway יש רק Grok): לא קוראים שוב.
 */
export function strongModel(used: string): string {
  const family = (m: string) => modelId(m).split("/")[0] ?? "";
  const env = process.env.AI_STRONG_MODEL?.trim();
  if (env) return modelId(env) === modelId(used) ? "" : env;
  if (aiRoute() !== "gateway") return "";
  return compareModelList().find((m) => modelId(m) !== modelId(used) && family(m) !== family(used)) ?? "";
}

export type CompareCandidate = {
  /** "בלי AI", מזהה המודל, או "מהמייל (בקליטה)" */
  label: string;
  model: string;
  ms: number;
  score: number;
  checks: string[];
  customer: string;
  taxId: string;
  orderNo: string;
  lines: number;
  /** השורה הראשונה: מק״ט · תיאור · כמות · מחיר */
  first: string;
  error: string;
};

export type CompareResult = {
  title: string;
  source: "file" | "mail" | "mail-body";
  /** מסלול הקריאה במערכת היום: quick / ai-text / ai-scan / not-order */
  path: string;
  formatKey: string;
  candidates: CompareCandidate[];
  /** המודל עם הציון הגבוה (מבין המודלים) */
  best: string;
  /** במייל: מה שונה בין מה שנקלט אז לבין קריאה כמו במסך הפתיחה (אותו מודל של היום) */
  mailVsScreen: string[];
};

const shortLine = (p: PulledOrder | null) => {
  const l = p?.lines?.[0];
  return l ? [l.itemCode, l.description.slice(0, 50), l.qty, l.unitPrice].filter(Boolean).join(" · ") : "";
};

type Candidate = CompareCandidate & { pulled: PulledOrder | null; /** the model did not answer within the full time limit (model-choice.ts: such a model is not a candidate) */ timedOut?: boolean };

function candidate(label: string, model: string, p: PulledOrder | null, ms: number, error = "", timedOut = false): Candidate {
  // המודל אמר שזה לא הזמנה של לקוח — מוצג כך
  error = error || docTypeReason(p?.docType);
  return { label, model, ms, score: 0, checks: [], customer: p?.customer ?? "", taxId: p?.taxId ?? "", orderNo: p?.orderNo ?? "", lines: p?.lines.length ?? 0, first: shortLine(p), error, pulled: p, ...(timedOut ? { timedOut } : {}) };
}

const isTimeout = (e: unknown) => e instanceof Error && e.name === "TimeoutError";
/**
 * batch_id of reads that exist only for the choice of the cheapest good model: the re-evaluation's (model-reeval.server.ts) and the
 * watched reads of a format's own model (rememberLiveRead). Today's choice of a format's model does not count them
 */
export const CHOICE_BATCH = "choice:";
export const REEVAL_BATCH = `${CHOICE_BATCH}reeval:`;

/** כמה מחכים לכל מודל. הפונקציה בשרת מוגבלת ל־120 שניות (vite.config: maxDuration), והמודלים רצים במקביל — מודל איטי לא מפיל את כל ההשוואה */
export const MODEL_TIMEOUT_MS = 100_000;
const modelTimeout = () => Number(process.env.AI_MODEL_TIMEOUT_MS) || MODEL_TIMEOUT_MS;

/** למה מודל נכשל: לא ענה בזמן, או ההודעה (סטטוס ותשובה) */
function failReason(e: unknown): string {
  if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) return `לא ענה תוך ${Math.round(modelTimeout() / 1000)} ש׳`;
  return e instanceof Error ? e.message.slice(0, 120) : "נכשל";
}

/** מה שונה בין שתי קריאות של אותה הזמנה (לקוח, ח.פ., מספר, שורות, הערות) */
export function readDiff(a: PulledOrder | null, b: PulledOrder | null): string[] {
  if (!a || !b) return [a ? "בקריאה כמו במסך — אין תוצאה" : "בקליטה מהמייל — אין תוצאה"];
  const out: string[] = [];
  const same = (x: string, y: string) => String(x ?? "").replace(/\s+/g, " ").trim() === String(y ?? "").replace(/\s+/g, " ").trim();
  if (!same(a.customer, b.customer)) out.push(`לקוח: "${a.customer}" / "${b.customer}"`);
  if (!same(a.taxId, b.taxId)) out.push(`ח.פ.: ${a.taxId || "—"} / ${b.taxId || "—"}`);
  if (!same(a.orderNo, b.orderNo)) out.push(`מספר הזמנה: ${a.orderNo || "—"} / ${b.orderNo || "—"}`);
  if (a.lines.length !== b.lines.length) out.push(`שורות: ${a.lines.length} / ${b.lines.length}`);
  a.lines.forEach((l, i) => {
    const o = b.lines[i];
    if (!o) return;
    if (!same(l.itemCode, o.itemCode) || !same(l.qty, o.qty) || !same(l.description, o.description)) out.push(`שורה ${i + 1}: ${l.itemCode} ${l.qty} "${l.description.slice(0, 30)}" / ${o.itemCode} ${o.qty} "${o.description.slice(0, 30)}"`);
  });
  if (!same(a.notes ?? "", b.notes ?? "")) out.push("הערות שונות (במייל — גם הוראות מגוף המייל)");
  return out;
}

/** השוואה על קובץ: הקריאה המהירה (אם יש), וכל מודל על אותו תוכן כמו בקליטה. intake — מה שנקלט מהמייל */
export async function compareFile(
  plantId: string,
  file: { bytes: Buffer; mime: string; name: string },
  opts: {
    title?: string;
    intake?: PulledOrder | null;
    source?: "file" | "mail";
    models?: string[];
    /** re-evaluation (model-reeval.server.ts): a file that is read without a model is not sent to any model; the reads are kept apart and do not move today's choice; a shorter time limit */
    reeval?: { timeoutMs?: number };
  } = {},
): Promise<CompareResult> {
  const quick = await quickPull(file.bytes, file.mime, file.name);
  const notOrder = notCustomerOrder(quick.body);
  const title = opts.title ?? file.name;
  if (notOrder) {
    return { title, source: opts.source ?? "file", path: "not-order", formatKey: "", candidates: [], best: "", mailVsScreen: [`${notOrder} — לא נקרא באף מודל`] };
  }
  const path = quick.weak ? (quick.scanned ? "ai-scan" : "ai-text") : "quick";
  // A format that is read from the file itself needs no model, so the re-evaluation spends no call on it: the general reader got it
  // (path "quick"), or the customer's template reads it (po-templates: accepted only when it passes its own checks)
  if (opts.reeval && (path === "quick" || (quick.body && readByTemplate({ text: quick.body, taxIds: documentTaxIds(quick.body).labeled, fileName: file.name }))))
    return { title, source: opts.source ?? "file", path: "quick", formatKey: "", candidates: [], best: "", mailVsScreen: [] };
  const limit = Math.min(modelTimeout(), opts.reeval?.timeoutMs ?? modelTimeout());
  const content = await orderContent(file.bytes, file.mime, file.name, quick.scanned || pageTextIsThin(quick.body) ? "" : quick.body);
  const models = opts.models ?? compareModelList();
  const runs = await Promise.all(
    models.map(async (model) => {
      const t0 = Date.now();
      try {
        const p = await readWithModel(content, model, { signal: AbortSignal.timeout(limit) });
        // כמו בקליטה: תיאור שהמודל קיצר — מלא מהקובץ
        const full = p && quick.body ? carryUsage(p, { ...p, lines: descriptionsFromText(p.lines, quick.body) }) : p;
        return candidate(modelId(model), modelId(model), full, Date.now() - t0, p ? "" : "לא החזיר תוצאה");
      } catch (e) {
        // a timeout counts against the model only when it had the full time
        return candidate(modelId(model), modelId(model), null, Date.now() - t0, failReason(e), isTimeout(e) && limit >= modelTimeout());
      }
    }),
  );
  const all = [...(quick.weak ? [] : [candidate("בלי AI (קריאה מהירה)", "quick", quick.pulled, 0)]), ...runs, ...(opts.intake !== undefined ? [candidate("מהמייל (בקליטה)", "intake", opts.intake, 0)] : [])];
  const peers = runs.map((r) => r.pulled);
  for (const c of all) Object.assign(c, scoreRead(c.pulled, { text: quick.scanned ? "" : quick.body, peers }));
  const best = [...runs].sort((a, b) => b.score - a.score || a.ms - b.ms)[0];
  const formatKey = formatKeyOf(quick.scanned ? "" : quick.body, quick.scanned) || formatKeyFromResult(best?.pulled ?? null, quick.scanned);
  // במייל: מה שנקלט אז מול קריאה כמו במסך היום (אותו מודל ברירת המחדל)
  const today = runs.find((r) => r.model === modelId(defaultScanModel())) ?? best;
  const mailVsScreen = opts.intake !== undefined ? readDiff(opts.intake, path === "quick" ? quick.pulled : (today?.pulled ?? null)) : [];
  await remember(plantId, formatKey, all, best?.model ?? "", Boolean(opts.reeval));
  return { title, source: opts.source ?? "file", path, formatKey, candidates: all.map(({ pulled: _p, timedOut: _t, ...c }) => c), best: best?.model ?? "", mailVsScreen };
}

/** השוואה על גוף מייל בלי קובץ */
export async function compareBody(plantId: string, body: string, opts: { title: string; intake?: PulledOrder | null; models?: string[] }): Promise<CompareResult> {
  const content = [{ type: "text", text: body.slice(0, 12000) }];
  const models = opts.models ?? compareModelList();
  const runs = await Promise.all(
    models.map(async (model) => {
      const t0 = Date.now();
      try {
        const p = await readWithModel(content, model, { signal: AbortSignal.timeout(modelTimeout()) });
        return candidate(modelId(model), modelId(model), p, Date.now() - t0, p ? "" : "לא החזיר תוצאה");
      } catch (e) {
        return candidate(modelId(model), modelId(model), null, Date.now() - t0, failReason(e), isTimeout(e));
      }
    }),
  );
  const all = [...runs, ...(opts.intake !== undefined ? [candidate("מהמייל (בקליטה)", "intake", opts.intake, 0)] : [])];
  const peers = runs.map((r) => r.pulled);
  for (const c of all) Object.assign(c, scoreRead(c.pulled, { text: body, peers }));
  const best = [...runs].sort((a, b) => b.score - a.score || a.ms - b.ms)[0];
  const formatKey = formatKeyFromResult(best?.pulled ?? null, false).replace(/\|text$/, "|mail-body");
  await remember(plantId, formatKey, all, best?.model ?? "");
  return { title: opts.title, source: "mail-body", path: "mail-body", formatKey, candidates: all.map(({ pulled: _p, timedOut: _t, ...c }) => c), best: best?.model ?? "", mailVsScreen: [] };
}

/** שומרים: כל התוצאות (order_model_reads) והמודל הטוב לפורמט (order_formats) — רק מבין המודלים */
async function remember(plantId: string, formatKey: string, all: Candidate[], best: string, reeval = false) {
  if (!formatKey) return;
  const sql = await getSql();
  const batch = `${reeval ? REEVAL_BATCH : ""}${crypto.randomUUID()}`;
  for (const c of all) {
    // A model that did not answer in time: kept as a row with no output (checks = 'timeout'), so the choice of the cheapest good model
    // can leave it out (model-choice.ts). Every query of today's choice already skips rows with no output
    if (c.timedOut && c.model !== "intake" && c.model !== "quick") {
      await sql`insert into order_model_reads (id, plant_id, format_key, batch_id, model, output, score, checks, ms, chosen, order_no) values (${crypto.randomUUID()}, ${plantId}, ${formatKey}, ${batch}, ${c.model}, null, 0, 'timeout', ${c.ms}, false, '')`;
      continue;
    }
    // מודל שלא ענה (אין קרדיט / נדחה / שגיאה) — לא ראיה לשום כיוון; לא נשמר
    if (c.model === "intake" || c.error || !c.pulled) continue;
    // טוקנים ועלות (אם המודל דיווח שימוש ויש לו מחיר ב־Gateway); אחרת NULL — לא ידוע, לא אפס
    const usage = usageOf(c.pulled);
    const cost = await costOf(c.model, usage).catch(() => null);
    await sql`
      insert into order_model_reads (id, plant_id, format_key, batch_id, model, output, score, checks, ms, chosen, order_no, prompt_tokens, completion_tokens, cached_tokens, cost_usd)
      values (${crypto.randomUUID()}, ${plantId}, ${formatKey}, ${batch}, ${c.model}, ${JSON.stringify(c.pulled)}::jsonb, ${c.score}, ${c.checks.join(" · ").slice(0, 500)}, ${c.ms}, ${c.model === best}, ${c.orderNo},
              ${usage?.prompt ?? null}, ${usage?.completion ?? null}, ${usage?.cached ?? null}, ${cost})
    `;
  }
  // The re-evaluation only adds evidence for the cheapest-good-model rule: today's choice (best_model) is not touched by it.
  // The format's row must exist for that rule's own columns
  if (reeval) {
    const label = all.find((c) => c.customer)?.customer ?? "";
    await sql`insert into order_formats (plant_id, format_key, label, best_model, decided_by, reads, updated_at) values (${plantId}, ${formatKey}, ${label}, '', '', 0, now()) on conflict (plant_id, format_key) do nothing`;
    return;
  }
  // המודל הטוב לפורמט: הציון הממוצע הגבוה מכל ההשוואות שלו (לא כולל הקריאה המהירה)
  const avg = await sql<{ model: string; s: number; n: number }>`
    select model, avg(coalesce(truth * 100, score))::float as s, count(*)::int as n from order_model_reads
    where plant_id = ${plantId} and format_key = ${formatKey} and model <> 'quick' and output is not null and output <> 'null'::jsonb and batch_id not like ${`${CHOICE_BATCH}%`}
    group by model order by s desc, model
  `;
  const top = avg[0];
  const label = all.find((c) => c.model === best)?.customer ?? "";
  await sql`
    insert into order_formats (plant_id, format_key, label, best_model, decided_by, reads, decided_at, updated_at)
    values (${plantId}, ${formatKey}, ${label}, ${top?.model ?? best}, 'השוואה', 1, now(), now())
    on conflict (plant_id, format_key) do update set best_model = excluded.best_model, decided_by = 'השוואה', reads = order_formats.reads + 1,
      label = case when excluded.label <> '' then excluded.label else order_formats.label end, decided_at = now(), updated_at = now()
  `;
}

/** כמה מודלים שונים צריכים לענות על פורמט עד שהוא נחשב נלמד (פחות — עוד משווים בפעם הבאה) */
export const LEARN_MIN_MODELS = 3;

/** המודל שנלמד לפורמט ("" — עוד לא נלמד: אין החלטה, או שענו עליו פחות מ־LEARN_MIN_MODELS מודלים — למשל רק Grok כשהאחרים לא היו זמינים) */
export async function learnedModel(plantId: string, formatKey: string): Promise<string> {
  if (!formatKey) return "";
  const sql = await getSql();
  let row: { best_model: string; n: number; cheap_model?: string; mode?: string } | undefined;
  try {
    // one query: today's choice, and the cheapest good model with the plant's switch (model-choice.server.ts, migration 0309)
    row = (
      await sql<{ best_model: string; n: number; cheap_model: string; mode: string }>`
        select f.best_model, f.cheap_model, p.intake_model_choice as mode, (select count(distinct r.model)::int from order_model_reads r
          where r.plant_id = f.plant_id and r.format_key = f.format_key and r.model <> 'quick' and r.output is not null and r.output <> 'null'::jsonb and r.batch_id not like ${`${CHOICE_BATCH}%`}) as n
        from order_formats f join plants p on p.id = f.plant_id where f.plant_id = ${plantId} and f.format_key = ${formatKey}
      `
    )[0];
  } catch {
    // before migration 0309 the new columns are not there: today's choice, as it was
    row = (
      await sql<{ best_model: string; n: number }>`
        select f.best_model, (select count(distinct r.model)::int from order_model_reads r
          where r.plant_id = f.plant_id and r.format_key = f.format_key and r.model <> 'quick' and r.output is not null and r.output <> 'null'::jsonb) as n
        from order_formats f where f.plant_id = ${plantId} and f.format_key = ${formatKey}
      `
    )[0];
  }
  // on: the cheapest model that is good enough for this format, once there is one. off and shadow: today's choice
  if (row?.mode === "on" && row.cheap_model) return row.cheap_model;
  return row && row.n >= LEARN_MIN_MODELS ? row.best_model : "";
}

/**
 * A format's own model read a mail (order-read.server.ts, a learned format). While the plant's switch is not off and this model has
 * fewer than CHOICE_WATCH_ORDERS saved orders of the format, the read is kept, so the save can score it and the choice is made again
 * on that save (learnFromSaved → decideFormat). One query and one insert after a model read; no model call; never throws. The row is
 * marked (CHOICE_BATCH) and today's choice does not count it. Cost: the streamed read reports no token usage, so it is unknown (NULL).
 */
export async function rememberLiveRead(plantId: string, formatKey: string, read: { model: string; pulled: PulledOrder | null; ms: number }): Promise<boolean> {
  try {
    if (!formatKey || !read.pulled || !String(read.pulled.orderNo ?? "").trim()) return false;
    const sql = await getSql();
    const row = (
      await sql<{ mode: string; orders: number }>`
        select p.intake_model_choice as mode, (select count(distinct lower(trim(r.order_no)))::int from order_model_reads r
          where r.plant_id = f.plant_id and r.format_key = f.format_key and r.model = ${read.model} and r.truth is not null and trim(r.order_no) <> '') as orders
        from order_formats f join plants p on p.id = f.plant_id where f.plant_id = ${plantId} and f.format_key = ${formatKey}
      `
    )[0];
    if (!row || (row.mode !== "shadow" && row.mode !== "on") || Number(row.orders) >= CHOICE_WATCH_ORDERS) return false;
    const scored = scoreRead(read.pulled, { text: "" });
    await sql`
      insert into order_model_reads (id, plant_id, format_key, batch_id, model, output, score, checks, ms, chosen, order_no)
      values (${crypto.randomUUID()}, ${plantId}, ${formatKey}, ${`${CHOICE_BATCH}live:${crypto.randomUUID()}`}, ${read.model}, ${JSON.stringify(read.pulled)}::jsonb, ${scored.score},
              ${scored.checks.join(" · ").slice(0, 500)}, ${read.ms}, true, ${String(read.pulled.orderNo).trim()})
    `;
    return true;
  } catch {
    // before migration 0309, or any failure: the read goes on as it was
    return false;
  }
}

/** קריאה במודלים נוספים (במקביל) על אותו תוכן — לפורמט חדש */
export async function readInModels(content: Array<Record<string, unknown>>, models: string[], text: string, signal?: AbortSignal): Promise<{ model: string; pulled: PulledOrder | null; ms: number; timedOut?: boolean }[]> {
  return Promise.all(
    models.map(async (model) => {
      const t0 = Date.now();
      const own = AbortSignal.timeout(modelTimeout());
      try {
        const p = await readWithModel(content, model, { signal: signal ? AbortSignal.any([signal, own]) : own });
        return { model: modelId(model), pulled: p && text ? carryUsage(p, { ...p, lines: descriptionsFromText(p.lines, text) }) : p, ms: Date.now() - t0 };
      } catch {
        // its own time limit ran out (not the person who stopped the read): the model timed out
        return { model: modelId(model), pulled: null, ms: Date.now() - t0, ...(own.aborted && !signal?.aborted ? { timedOut: true } : {}) };
      }
    }),
  );
}

/** פורמט חדש בקליטה: ציון לכל קריאה, שמירה, והמנצח */
export async function pickAndRemember(plantId: string, formatKey: string, reads: { model: string; pulled: PulledOrder | null; ms: number; timedOut?: boolean }[], text: string): Promise<{ model: string; score: number; pulled: PulledOrder | null }> {
  const all = reads.map((r) => candidate(r.model, r.model, r.pulled, r.ms, "", Boolean(r.timedOut)));
  const peers = reads.map((r) => r.pulled);
  for (const c of all) Object.assign(c, scoreRead(c.pulled, { text, peers }));
  const best = [...all].sort((a, b) => b.score - a.score || a.ms - b.ms)[0]!;
  await remember(plantId, formatKey, all, best.model);
  return { model: best.model, score: best.score, pulled: best.pulled };
}

/**
 * ההזמנה נשמרה — זו האמת: כל קריאה שנשמרה עם אותו מספר הזמנה (30 יום) נבדקת מולה (truth), והמודל הטוב לפורמט
 * מחושב מחדש לפי הממוצע (אמת כשיש, אחרת הציון). לא זורק — הלמידה לא עוצרת שמירה.
 */
export async function learnFromSaved(plantId: string, saved: { orderNo: string; customer: string; taxId: string; lines: { itemCode: string; description: string; qty: number | string; unitPrice: string }[] }): Promise<number> {
  try {
    const sql = await getSql();
    const reads = await sql<{ id: string; format_key: string; output: PulledOrder | null }>`
      select id, format_key, output from order_model_reads
      where plant_id = ${plantId} and lower(trim(order_no)) = lower(trim(${saved.orderNo})) and created_at > now() - interval '30 days'
    `;
    if (!reads.length) return 0;
    const truth = { orderNo: saved.orderNo, customer: saved.customer, taxId: saved.taxId, lines: saved.lines.map((l) => ({ itemCode: l.itemCode, description: l.description, qty: String(l.qty), unitPrice: l.unitPrice })) };
    for (const r of reads) await sql`update order_model_reads set truth = ${truthScore(r.output, truth)} where id = ${r.id}`;
    for (const key of new Set(reads.map((r) => r.format_key))) {
      const top = (await sql<{ model: string }>`
        select model from order_model_reads where plant_id = ${plantId} and format_key = ${key} and model <> 'quick' and output is not null and output <> 'null'::jsonb and batch_id not like ${`${CHOICE_BATCH}%`}
        group by model order by avg(coalesce(truth * 100, score)) desc, model limit 1
      `)[0];
      if (top) await sql`update order_formats set best_model = ${top.model}, decided_by = 'מה שנשמר', decided_at = now(), updated_at = now() where plant_id = ${plantId} and format_key = ${key}`;
      // the cheapest model that is good enough (off: nothing; shadow: recorded; on: recorded and used). model-choice.server.ts, never throws
      await decideFormat(plantId, key);
    }
    return reads.length;
  } catch {
    return 0;
  }
}
