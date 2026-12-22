/**
 * כמה יוצר בפקע, מהמסד: מה ש־jobOutput (rules/hash-balance.ts) צריך, בקריאה אחת לכל סוג נתון ולא לכל פקע.
 * משותף למלאי במסך המשלוחים (api/stock.ts) ולדוח יתרה לאספקה (hash-balance.server.ts).
 */
import type { Sql } from "@/lib/db";
import { jobOutput, type JobOutput } from "@/lib/mes/rules/hash-balance";

export type JobForOutput = {
  id: string;
  legacy_no: string | null;
  status: string;
  qty: number;
  qty_in_sheets: boolean;
  sheet_cut: number | null;
  per_sheet: number;
  parts: number;
};

export type JobOutputRow = { output: JobOutput; stations: string[] };

export async function jobOutputs(sql: Sql, jobs: JobForOutput[]): Promise<Map<string, JobOutputRow>> {
  if (!jobs.length) return new Map();
  const ids = JSON.stringify(jobs.map((j) => j.id));
  const steps = await sql<{ id: string; work_order_id: string; seq: number; center_id: string; status: string; split: boolean; cut_mult: boolean }>`
    select id, work_order_id, seq, center_id, status, split, cut_mult from route_steps
    where work_order_id in (select jsonb_array_elements_text(${ids}::jsonb))
  `;
  const runs = await sql<{ id: string; work_order_id: string; step_id: string; good_qty: number; scrap_qty: number }>`
    select id, work_order_id, step_id, good_qty, scrap_qty from runs
    where work_order_id in (select jsonb_array_elements_text(${ids}::jsonb))
  `;
  const moves = await sql<{ work_order_id: string; summary: string }>`
    select work_order_id, summary from movements
    where work_order_id in (select jsonb_array_elements_text(${ids}::jsonb)) and kind = 'legacy' and undone_at is null and summary like 'העברה:%'
  `;
  const pallets = await sql<{ source_wo_id: string; qty: number; from_stock: number }>`
    select source_wo_id, coalesce(sum(qty) filter (where from_stock = 0 and own_qty is distinct from 0), 0)::int as qty, coalesce(sum(from_stock), 0)::int as from_stock from pallets
    where source_wo_id in (select jsonb_array_elements_text(${ids}::jsonb)) and dest_wo_id is not null
    group by source_wo_id
  `;
  return new Map(
    jobs.map((j) => {
      const mine = steps
        .filter((s) => s.work_order_id === j.id)
        .map((s) => ({ id: s.id, seq: Number(s.seq), centerId: s.center_id, status: s.status, split: Boolean(s.split), cutMult: Boolean(s.cut_mult) }))
        .sort((a, b) => a.seq - b.seq);
      const out = pallets.find((p) => p.source_wo_id === j.id);
      const output = jobOutput({
        status: j.status,
        qty: Number(j.qty),
        perSheet: Number(j.per_sheet) || 1,
        sheetCut: Number(j.sheet_cut) || 1,
        qtyInSheets: Boolean(j.qty_in_sheets),
        parts: Number(j.parts) || 0,
        legacy: Boolean((j.legacy_no ?? "").trim()),
        steps: mine,
        runs: runs.filter((r) => r.work_order_id === j.id).map((r) => ({ stepId: r.step_id, good: Number(r.good_qty), scrap: Number(r.scrap_qty), old: r.id.startsWith("lgr-") })),
        moves: moves.filter((m) => m.work_order_id === j.id).map((m) => m.summary),
        palletsOut: Number(out?.qty ?? 0),
        palletsFromStock: Number(out?.from_stock ?? 0),
      });
      return [j.id, { output, stations: mine.filter((s) => s.status === "active").map((s) => s.centerId) }];
    }),
  );
}
