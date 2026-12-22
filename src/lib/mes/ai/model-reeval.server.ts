/**
 * Re-evaluation for the choice of the cheapest good model (design §5: "on stored examples only, when the owner asks or once a week,
 * capped by a number of model calls"). A format is compared in several models only once, the first time it is seen, so no model ever
 * reaches ten saved orders by itself. Here stored mail orders that were already saved by the office are read again in the models that
 * have not read them, and each read is scored against what was saved.
 *
 * What it reads: order files of mails whose proposal was approved (a person opened the order from it) in the last REEVAL_DAYS days,
 * newest first. Nothing on the read path: it runs from the nightly job once a week, or when the owner presses the button.
 * What it never does: a file that is read without a model (a template, the text layer) is not sent to any model; the reads do not move
 * today's choice (their batch is marked, compare.server.ts REEVAL_BATCH); nothing is sent anywhere but to the models; no order, proposal
 * or mail is changed. The cap is a number of model calls (AI_REEVAL_MAX_CALLS, 24 a run) and a time budget.
 * Off — nothing runs. Without the Gateway there is one model only, and nothing to compare.
 */
import { getSql } from "@/lib/db";
import { aiRoute, modelId } from "@/lib/mes/ai/client";
import { compareFile, compareModelList, MODEL_TIMEOUT_MS, REEVAL_BATCH } from "@/lib/mes/ai/compare.server";
import { choiceSettings, decideFormat } from "@/lib/mes/ai/model-choice.server";
import { truthScore } from "@/lib/mes/ai/order-score";
import { parseSpec } from "@/lib/mes/catalog";
import { sameCustomer } from "@/lib/mes/mail/order-update.server";
import type { PulledOrder } from "@/lib/mes/po-read";

export const REEVAL_DAYS = 60;
export const REEVAL_MAX_CALLS = 24;
const MAX_EXAMPLES = 80;

export type ReevalResult = { ran: boolean; why: string; examples: number; calls: number; formats: string[] };

const maxCalls = () => {
  const n = Math.round(Number(process.env.AI_REEVAL_MAX_CALLS));
  return Number.isFinite(n) && n > 0 ? n : REEVAL_MAX_CALLS;
};

/** the nightly job runs it once a week: the night after Saturday (Israel), when no mail waits to be read */
export function reevalNight(now = new Date()): boolean {
  return new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", weekday: "short" }).format(now) === "Sat";
}

export async function reevaluateFormats(plantId: string, opts: { maxCalls?: number; budgetMs?: number } = {}): Promise<ReevalResult> {
  const out: ReevalResult = { ran: false, why: "", examples: 0, calls: 0, formats: [] };
  try {
    const settings = await choiceSettings(plantId);
    if (settings.mode === "off") return { ...out, why: "off" };
    const models = compareModelList().map(modelId);
    if (aiRoute() !== "gateway" || models.length < 2) return { ...out, why: "one model" };
    const cap = Math.min(opts.maxCalls ?? maxCalls(), maxCalls());
    const deadline = Date.now() + (opts.budgetMs ?? 90_000);
    const sql = await getSql();
    const proposals = await sql<{ id: string; payload: string; message_id: string }>`
      select p.id, p.payload, p.message_id from mail_proposals p
      where p.plant_id = ${plantId} and p.kind = 'new_order' and p.status = 'approved' and p.created_at > now() - make_interval(days => ${REEVAL_DAYS})
      order by p.created_at desc
      limit ${MAX_EXAMPLES}
    `;
    const touched = new Set<string>();
    for (const p of proposals) {
      if (out.calls >= cap || Date.now() >= deadline) break;
      let stored: { order?: PulledOrder | null; file?: string } = {};
      try {
        stored = JSON.parse(p.payload || "{}") as typeof stored;
      } catch {
        continue;
      }
      const order = stored.order;
      const orderNo = String(order?.orderNo ?? "").trim();
      if (!order || !orderNo || !stored.file || !String(order.customer ?? "").trim()) continue;
      // the truth: the order as the office saved it
      const saved = await sql<{ customer: string; item_code: string; description: string; qty_ordered: number; spec: string; tax_id: string | null }>`
        select o.customer, o.item_code, o.description, o.qty_ordered, o.spec, c.tax_id
        from orders o left join customers c on c.plant_id = o.plant_id and c.name = o.customer
        where o.plant_id = ${plantId} and lower(trim(o.order_no)) = lower(${orderNo}) and o.cancelled_at is null and not o.aux
        order by o.job_no limit 200
      `;
      const mine = saved.filter((r) => sameCustomer(r.customer, order.customer));
      if (!mine.length) continue;
      const have = await sql<{ model: string }>`
        select distinct model from order_model_reads
        where plant_id = ${plantId} and lower(trim(order_no)) = lower(${orderNo}) and output is not null and output <> 'null'::jsonb
      `;
      const missing = models.filter((m) => !have.some((h) => h.model === m));
      if (!missing.length) continue;
      if (out.calls + missing.length > cap) break;
      const files = await sql<{ name: string; mime: string; data: string }>`select name, mime, data from mail_files where message_id = ${p.message_id} and plant_id = ${plantId}`;
      const wanted = String(stored.file);
      const file = files.find((f) => f.name === wanted) ?? files.find((f) => wanted.split(" + ").includes(f.name));
      if (!file) continue;
      const { loadMailFile } = await import("@/lib/mes/files/mail-file-store.server");
      const bytes = await loadMailFile(file.data);
      if (!bytes) continue;
      const remaining = deadline - Date.now();
      if (remaining < 15_000) break;
      const started = new Date();
      const res = await compareFile(plantId, { bytes, mime: file.mime, name: file.name }, { models: missing, source: "mail", reeval: { timeoutMs: Math.min(MODEL_TIMEOUT_MS, remaining) } });
      // read from the file itself (a template or the text layer), or not an order: no model was called
      if (!res.formatKey || res.path === "quick" || res.path === "not-order") continue;
      out.calls += missing.length;
      out.examples += 1;
      const truth = {
        orderNo,
        customer: mine[0]!.customer,
        taxId: String(mine[0]!.tax_id ?? ""),
        lines: mine.map((r) => ({ itemCode: r.item_code, description: r.description, qty: String(r.qty_ordered), unitPrice: String((parseSpec(r.spec) as { unitPrice?: string }).unitPrice ?? "") })),
      };
      // the new reads, scored against the saved order. The order number of the row becomes the real one, so "saved orders" counts
      // an order once even when a model read its number wrong (its truth score already says so)
      const fresh = await sql<{ id: string; output: PulledOrder | null }>`
        select id, output from order_model_reads
        where plant_id = ${plantId} and format_key = ${res.formatKey} and batch_id like ${`${REEVAL_BATCH}%`} and truth is null and created_at >= ${started.toISOString()}
          and output is not null and output <> 'null'::jsonb
      `;
      for (const r of fresh) await sql`update order_model_reads set truth = ${truthScore(r.output, truth)}, order_no = ${orderNo} where id = ${r.id} and plant_id = ${plantId}`;
      touched.add(res.formatKey);
    }
    for (const key of touched) await decideFormat(plantId, key, settings);
    return { ran: true, why: "", examples: out.examples, calls: out.calls, formats: [...touched] };
  } catch (error) {
    console.error(`model re-evaluation failed: ${error instanceof Error ? error.message : String(error)}`);
    return { ...out, why: "failed" };
  }
}

/** The weekly step of the nightly job: every regular plant whose switch is not off, inside one time budget. Never throws */
export async function nightlyReeval(plantIds: string[], now = new Date(), budgetMs = 90_000): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  if (!reevalNight(now)) return out;
  const deadline = Date.now() + budgetMs;
  for (const id of plantIds) {
    const left = deadline - Date.now();
    if (left < 15_000) break;
    const res = await reevaluateFormats(id, { budgetMs: left });
    if (res.ran) out[id] = `${res.examples} examples · ${res.calls} calls`;
  }
  return out;
}
