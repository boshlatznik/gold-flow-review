/**
 * The cheapest model that is good enough for a format, server side (the rule is ai/model-choice.ts; design §5, spec §5).
 *
 * - choiceSettings / setChoiceSettings: the plant's switch (plants.intake_model_choice: off / shadow / on, off by default) and target.
 * - formatStats: one grouped query on order_model_reads — per model: saved orders it was scored against, average truth, average
 *   known cost (prices are computed once, when a read is saved: ai/model-prices.server.ts), average time, and recent timeouts.
 * - decideFormat: off — nothing. shadow and on — the choice is written on the format's row (order_formats.cheap_*), with the model
 *   that read the format until now and its cost, so shadow shows what would change and what it would cost. Only `on` makes
 *   learnedModel (compare.server.ts) use it.
 *
 * No model is called here. Nothing throws: a missing column (before migration 0309) reads as "off".
 */
import { getSql } from "@/lib/db";
import { asChoiceMode, asTarget, CHOICE_MIN_ORDERS, CHOICE_TARGET, CHOICE_TIMEOUT_WINDOW, cheapestGood, type ChoiceMode, type ModelStat } from "@/lib/mes/ai/model-choice";

export type ChoiceSettings = { mode: ChoiceMode; target: number };

export async function choiceSettings(plantId: string): Promise<ChoiceSettings> {
  try {
    const sql = await getSql();
    const row = (await sql<{ mode: string; target: number }>`select intake_model_choice as mode, intake_model_target as target from plants where id = ${plantId}`)[0];
    return { mode: asChoiceMode(row?.mode), target: asTarget(row?.target) };
  } catch {
    return { mode: "off", target: CHOICE_TARGET };
  }
}

export async function setChoiceSettings(plantId: string, next: { mode?: ChoiceMode; target?: number }): Promise<ChoiceSettings> {
  const sql = await getSql();
  if (next.mode) await sql`update plants set intake_model_choice = ${next.mode} where id = ${plantId}`;
  if (next.target !== undefined) await sql`update plants set intake_model_target = ${asTarget(next.target)} where id = ${plantId}`;
  return choiceSettings(plantId);
}

/** Per model of the format: what the rule needs. The quick read (no model) is not a model */
export async function formatStats(plantId: string, formatKey: string): Promise<ModelStat[]> {
  const sql = await getSql();
  const rows = await sql<{ model: string; orders: number; truth: number | null; cost: number | null; ms: number | null; timeouts: number }>`
    with r as (
      select model, order_no, truth, cost_usd, ms, checks, (output is not null and output <> 'null'::jsonb) as answered,
             row_number() over (partition by model order by created_at desc, id) as rn
      from order_model_reads
      where plant_id = ${plantId} and format_key = ${formatKey} and model <> 'quick'
    )
    select model,
           count(distinct lower(trim(order_no))) filter (where answered and truth is not null and trim(order_no) <> '')::int as orders,
           (avg(truth) filter (where answered and truth is not null) * 100)::float as truth,
           (avg(cost_usd) filter (where answered))::float as cost,
           (avg(ms) filter (where answered))::float as ms,
           count(*) filter (where rn <= ${CHOICE_TIMEOUT_WINDOW} and not answered and checks = 'timeout')::int as timeouts
    from r group by model order by model
  `;
  return rows.map((r) => ({ model: r.model, orders: Number(r.orders), avgTruth: r.truth === null ? 0 : Number(r.truth), avgCostUsd: r.cost === null ? null : Number(r.cost), avgMs: r.ms === null ? 0 : Math.round(Number(r.ms)), timeouts: Number(r.timeouts) }));
}

export type FormatChoice = { formatKey: string; mode: ChoiceMode; model: string; orders: number; costUsd: number | null; ms: number; wasModel: string; wasCostUsd: number | null };

/**
 * The choice for one format, written on its row. null — the switch is off, the format has no row, or a failure. `model` is "" while
 * no model is good enough: today's choice stays.
 */
export async function decideFormat(plantId: string, formatKey: string, known?: ChoiceSettings): Promise<FormatChoice | null> {
  try {
    if (!formatKey) return null;
    const settings = known ?? (await choiceSettings(plantId));
    if (settings.mode === "off") return null;
    const sql = await getSql();
    const format = (await sql<{ best_model: string }>`select best_model from order_formats where plant_id = ${plantId} and format_key = ${formatKey}`)[0];
    if (!format) return null;
    const stats = await formatStats(plantId, formatKey);
    const pick = cheapestGood(stats, { target: settings.target, minOrders: CHOICE_MIN_ORDERS });
    const was = stats.find((s) => s.model === format.best_model);
    const choice: FormatChoice = { formatKey, mode: settings.mode, model: pick?.model ?? "", orders: pick?.orders ?? 0, costUsd: pick?.avgCostUsd ?? null, ms: pick?.avgMs ?? 0, wasModel: format.best_model, wasCostUsd: was?.avgCostUsd ?? null };
    await sql`
      update order_formats set cheap_model = ${choice.model}, cheap_orders = ${choice.orders}, cheap_cost_usd = ${choice.costUsd}, cheap_ms = ${pick ? choice.ms : null},
             cheap_was_model = ${choice.wasModel}, cheap_was_cost_usd = ${choice.wasCostUsd}, cheap_at = now()
      where plant_id = ${plantId} and format_key = ${formatKey}
    `;
    return choice;
  } catch (error) {
    console.error(`model choice failed: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}

export type FormatChoiceRow = { formatKey: string; label: string; todayModel: string; model: string; orders: number; costUsd: number | null; ms: number | null; wasCostUsd: number | null; at: string };

/** For the owner: what the rule chose per format (newest first), beside the model that reads the format today */
export async function choiceReport(plantId: string, limit = 50): Promise<FormatChoiceRow[]> {
  try {
    const sql = await getSql();
    const rows = await sql<{ format_key: string; label: string; best_model: string; cheap_model: string; cheap_orders: number; cheap_cost_usd: number | null; cheap_ms: number | null; cheap_was_cost_usd: number | null; cheap_at: Date | string }>`
      select format_key, label, best_model, cheap_model, cheap_orders, cheap_cost_usd, cheap_ms, cheap_was_cost_usd, cheap_at from order_formats
      where plant_id = ${plantId} and cheap_at is not null order by (cheap_model <> '') desc, cheap_at desc limit ${Math.min(Math.max(limit, 1), 200)}
    `;
    return rows.map((r) => ({ formatKey: r.format_key, label: r.label, todayModel: r.best_model, model: r.cheap_model, orders: Number(r.cheap_orders), costUsd: r.cheap_cost_usd === null ? null : Number(r.cheap_cost_usd), ms: r.cheap_ms === null ? null : Number(r.cheap_ms), wasCostUsd: r.cheap_was_cost_usd === null ? null : Number(r.cheap_was_cost_usd), at: new Date(r.cheap_at).toISOString() }));
  } catch {
    return [];
  }
}
