/**
 * דוח עלות קריאות מודל, לבעלים (בעלים 22.11.2026; docs/intake-learning-loop.md): כמה עולה קריאה בכל מודל ובכל פורמט, מהקריאות
 * שנשמרו ב־order_model_reads עם שימוש בטוקנים (migration 0266). קריאה בלי שימוש או בלי מחיר היא "לא ידוע" ונספרת בנפרד — היא אינה
 * עולה אפס. העלות הערכה: ראו model-prices.server.ts (הנחות על מטמון ומדרגות). לא משנה שום החלטה באיזה מודל משתמשים:
 * בחירת "הזול והמהיר שמספיק טוב" היא השלב הבא, כשיש מספיק קריאות עם עלות.
 */
import { getSql } from "@/lib/db";

export type CostRow = {
  model: string;
  /** "" בסיכום לפי מודל */
  formatKey: string;
  reads: number;
  /** כמה מהקריאות יש להן עלות ידועה */
  priced: number;
  avgPromptTokens: number | null;
  avgCompletionTokens: number | null;
  /** דולרים, ממוצע לקריאה עם עלות ידועה. null — אין אף אחת */
  avgCostUsd: number | null;
  totalCostUsd: number | null;
  avgMs: number;
  /** ממוצע הציון (אמת כשיש, אחרת ציון הקריאה), כדי לראות עלות מול איכות */
  avgScore: number;
};

export type CostReport = { days: number; byModel: CostRow[]; byFormat: CostRow[] };

type Raw = { model: string; format_key: string; reads: number; priced: number; p: number | null; c: number | null; avg_cost: number | null; total_cost: number | null; ms: number; score: number };

const toRow = (r: Raw, withFormat: boolean): CostRow => ({
  model: r.model,
  formatKey: withFormat ? r.format_key : "",
  reads: Number(r.reads),
  priced: Number(r.priced),
  avgPromptTokens: r.p === null ? null : Math.round(Number(r.p)),
  avgCompletionTokens: r.c === null ? null : Math.round(Number(r.c)),
  avgCostUsd: r.avg_cost === null ? null : Number(r.avg_cost),
  totalCostUsd: r.total_cost === null ? null : Number(r.total_cost),
  avgMs: Math.round(Number(r.ms)),
  avgScore: Math.round(Number(r.score) * 10) / 10,
});

export async function costReport(plantId: string, days = 30): Promise<CostReport> {
  const sql = await getSql();
  const span = Math.min(365, Math.max(1, Math.trunc(days) || 30));
  // "quick" היא הקריאה בלי AI: אין לה מחיר
  const byModel = await sql<Raw>`
    select model, '' as format_key, count(*)::int as reads, count(cost_usd)::int as priced, avg(prompt_tokens)::float as p, avg(completion_tokens)::float as c,
           avg(cost_usd)::float as avg_cost, sum(cost_usd)::float as total_cost, avg(ms)::float as ms, avg(coalesce(truth * 100, score))::float as score
    from order_model_reads
    where plant_id = ${plantId} and created_at > now() - make_interval(days => ${span}) and model <> 'quick' and output is not null and output <> 'null'::jsonb
    group by model order by sum(cost_usd) desc nulls last, model
  `;
  const byFormat = await sql<Raw>`
    select model, format_key, count(*)::int as reads, count(cost_usd)::int as priced, avg(prompt_tokens)::float as p, avg(completion_tokens)::float as c,
           avg(cost_usd)::float as avg_cost, sum(cost_usd)::float as total_cost, avg(ms)::float as ms, avg(coalesce(truth * 100, score))::float as score
    from order_model_reads
    where plant_id = ${plantId} and created_at > now() - make_interval(days => ${span}) and model <> 'quick' and output is not null and output <> 'null'::jsonb
    group by format_key, model order by format_key, avg(cost_usd) nulls last, model
    limit 500
  `;
  return { days: span, byModel: byModel.map((r) => toRow(r, false)), byFormat: byFormat.map((r) => toRow(r, true)) };
}
