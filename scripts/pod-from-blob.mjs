#!/usr/bin/env node
/**
 * The reverse of scripts/pod-to-blob.mjs (spec 04 §7): puts the base64 back into deliveries.pod_data for every row in the moved-rows log
 * (pod-moved-<time>.jsonl), reading the object from the private Blob. Only a row that still holds exactly that reference is touched
 * (`where pod_data = <ref>`), nothing is deleted from the Blob, and a row whose object cannot be read is reported and left alone.
 *
 *   DATABASE_URL=… BLOB_READ_WRITE_TOKEN=… node scripts/pod-from-blob.mjs <log.jsonl>            dry run (default): counts
 *   DATABASE_URL=… BLOB_READ_WRITE_TOKEN=… node scripts/pod-from-blob.mjs <log.jsonl> --apply    restores
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * @param {{ rows: { id: string, plant: string, ref: string }[], query: (text: string, params?: unknown[]) => Promise<{ rows: any[] }>, read: (ref: string) => Promise<Buffer | null>, apply?: boolean }} io
 */
export async function restorePod({ rows, query, read, apply = false }) {
  const out = { seen: 0, restored: 0, skipped: 0, failed: [] };
  for (const row of rows) {
    out.seen += 1;
    try {
      const bytes = await read(row.ref);
      if (!bytes) throw new Error("object not found");
      if (!apply) continue;
      const done = await query(`update deliveries set pod_data = $1 where id = $2 and pod_data = $3 returning id`, [bytes.toString("base64"), row.id, row.ref]);
      if (done.rows.length === 0) out.skipped += 1;
      else out.restored += 1;
    } catch (e) {
      out.failed.push({ id: row.id, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file) throw new Error("usage: pod-from-blob.mjs <pod-moved-….jsonl> [--apply]");
  const apply = process.argv.includes("--apply");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) throw new Error("BLOB_READ_WRITE_TOKEN is not set");
  const rows = readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const { default: pg } = await import("pg");
  const { get } = await import("@vercel/blob");
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const result = await restorePod({
      rows,
      query: (text, params) => client.query(text, params),
      read: async (ref) => {
        const res = await get(ref.replace(/^blob:/, ""), { access: "private", token });
        return res && res.statusCode === 200 && res.stream ? Buffer.from(await new Response(res.stream).arrayBuffer()) : null;
      },
      apply,
    });
    console.log(`[pod-from-blob] ${apply ? "APPLIED" : "DRY RUN"}: ${JSON.stringify({ ...result, failed: result.failed.length })}`);
    for (const f of result.failed) console.error(`[pod-from-blob] failed ${f.id}: ${f.error}`);
    process.exitCode = result.failed.length ? 1 : 0;
  } finally {
    await client.end();
  }
}
