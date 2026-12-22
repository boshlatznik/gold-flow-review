/**
 * GOLD FLOW Server, the attendance export role (module `adkanit`, integration 10.12.2026; spec docs/specs/gold-flow-server.md §5,
 * "The replacement table"): GET /api/server/attendance-exports — the adclock.dat batches the managers already made on /hours, read only.
 *
 * • The token already passed serverMayCall (a plant computer with the `adkanit` module); here only its own plant, and only while the
 *   plant's attendance module is on. A supplier computer never reaches this (the same rule twice).
 * • `?since=<ISO>` lists up to 50 batches made after that moment, oldest first, each with the sha256 of its file; `?id=<batch>` returns
 *   one batch's file as it is stored (ASCII, CRLF). Nothing is written: the batch is made by a person on /hours, as before; the program
 *   only carries the same bytes to Adkanit's folder (rules in app/src/adkanit.mjs: watch / parity / live).
 */
import { createHash } from "node:crypto";
import type { Sql } from "@/lib/db";
import { plantHasModule } from "@/lib/mes/api/core";

export const ADKANIT_LIST_MAX = 50;
const BATCH_ID = /^[A-Za-z0-9_-]{1,64}$/;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

/** the sha256 the program checks: of the file's bytes as stored (adclock.dat is ASCII, so UTF-8 bytes are the same bytes) */
export const adkanitSha256 = (file: string) => createHash("sha256").update(Buffer.from(file, "utf8")).digest("hex");

export type AdkanitBatch = { id: string; from: string; to: string; lines: number; again: boolean; at: string; sha256: string };

export async function handleServerAdkanit(sql: Sql, claims: { pid: string; kind: string }, url: URL): Promise<Response> {
  if (claims.kind !== "plant" || !claims.pid) return json({ ok: false, error: "forbidden" }, 403);
  if (!(await plantHasModule(claims.pid, "attendance", sql))) return json({ ok: false, error: "attendance module off" }, 409);
  const id = url.searchParams.get("id");
  if (id !== null) {
    if (!BATCH_ID.test(id)) return json({ ok: false, error: "id" }, 400);
    const r = await sql<{ file: string }>`select file from attendance_exports where id = ${id} and plant_id = ${claims.pid}`;
    if (!r[0]) return json({ ok: false, error: "not found" }, 404);
    return json({ ok: true, id, file: r[0].file, sha256: adkanitSha256(r[0].file) });
  }
  const sinceRaw = url.searchParams.get("since") ?? "";
  const since = sinceRaw && Number.isFinite(Date.parse(sinceRaw)) ? new Date(sinceRaw).toISOString() : "1970-01-01T00:00:00.000Z";
  return json({ ok: true, batches: await adkanitBatches(sql, claims.pid, since) });
}

export async function adkanitBatches(sql: Sql, plantId: string, since: string): Promise<AdkanitBatch[]> {
  const rows = await sql<{ id: string; date_from: string; date_to: string; lines: number; again: boolean; at: string; file: string }>`
    select id, to_char(date_from, 'YYYY-MM-DD') as date_from, to_char(date_to, 'YYYY-MM-DD') as date_to, lines, again,
      to_json(created_at)#>>'{}' as at, file
    from attendance_exports
    where plant_id = ${plantId} and created_at > ${since}::timestamptz
    order by created_at, id
    limit ${ADKANIT_LIST_MAX}
  `;
  return rows.map((r) => ({ id: r.id, from: r.date_from, to: r.date_to, lines: Number(r.lines), again: Boolean(r.again), at: new Date(r.at).toISOString(), sha256: adkanitSha256(r.file) }));
}
