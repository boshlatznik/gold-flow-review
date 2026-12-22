#!/usr/bin/env node
/**
 * Moves deliveries.pod_data (signature / signed note, base64 in Postgres) to the private Vercel Blob (spec 04, POD part).
 * Same mechanics as the mail-files backfill: batches of 20, resumable (keyset on id), a random, unguessable path (plants/<plant>/pod/<id>/<uuid>.<ext>; the
 * row is only touched after the upload, so a crash leaves an orphan object, never a wrong row), a VERIFIED upload (read back, same size) before the row is touched, and an optimistic update (`where pod_data = <old>`), so a
 * concurrent change is skipped, never overwritten. Nothing is deleted anywhere; a failed row stays base64 and is reported.
 *
 *   DATABASE_URL=… BLOB_READ_WRITE_TOKEN=… node scripts/pod-to-blob.mjs              dry run (the default): counts only
 *   DATABASE_URL=… BLOB_READ_WRITE_TOKEN=… node scripts/pod-to-blob.mjs --apply      moves
 *
 * Precondition for --apply, CHECKED by the script: the deployed site must say it reads references (GET $SITE_URL/api/health → caps includes "pod-ref"); without that it refuses to run.
 *   SITE_URL=https://… DATABASE_URL=… BLOB_READ_WRITE_TOKEN=… node --experimental-strip-types scripts/pod-to-blob.mjs --apply
 * Every moved row is written to a log (pod-moved-<time>.jsonl: id, plant, ref, mime, bytes) that scripts/pod-from-blob.mjs reads to put the base64 back (spec 04 §7).
 * Only a real PNG / JPEG / WEBP / HEIC / PDF (by its bytes) is moved; anything else stays base64 and is listed as unsupported.
 */
import { randomUUID } from "node:crypto";
import { sniffFileType } from "../src/lib/mes/files/file-type.ts";
import { fileURLToPath } from "node:url";

export const BATCH = 20;

/**
 * @param {{ query: (text: string, params?: unknown[]) => Promise<{ rows: any[] }>, store: { put: (path: string, bytes: Buffer, mime: string) => Promise<void>, size: (path: string) => Promise<number | null> }, apply?: boolean, limit?: number, pauseMs?: number, log?: (line: string) => void }} o
 */
export async function backfillPod({ query, store, apply = false, limit = Infinity, pauseMs = 0, log = () => {}, onMoved = () => {} }) {
  const out = { seen: 0, moved: 0, bytes: 0, failed: [], skipped: 0, unsupported: [] };
  let last = "";
  while (out.seen < limit) {
    const { rows } = await query(
      `select id, plant_id, pod_mime, pod_data from deliveries where pod_data <> '' and pod_data not like 'blob:%' and id > $1 order by id limit $2`,
      [last, Math.min(BATCH, limit - out.seen)],
    );
    if (rows.length === 0) break;
    for (const row of rows) {
      last = row.id;
      out.seen += 1;
      const bytes = Buffer.from(row.pod_data, "base64");
      if (!apply) {
        out.bytes += bytes.length;
        continue;
      }
      // רק קובץ תקין לפי התוכן עולה; אחר נשאר base64 ומדווח (לא מועלה כסוג שאפשר להריץ)
      const type = sniffFileType(bytes);
      if (!type) {
        out.unsupported.push(row.id);
        continue;
      }
      // מזהה תעודה שאינו מזהה פשוט (נקודות, לוכסנים…) לא הופך לתיקייה: נשאר base64 ומדווח, כמו storePod
      if (!/^[A-Za-z0-9_-]{1,80}$/.test(String(row.id))) {
        out.unsupported.push(row.id);
        continue;
      }
      // נתיב אקראי, לא ניתן לניחוש (plants/<מפעל>/pod/<תעודה>/<uuid>): ההרשאה בשרת לפי התעודה, והנתיב לא נגזר ממנה
      const path = `plants/${row.plant_id}/pod/${row.id}/${randomUUID()}.${type.ext}`;
      try {
        await store.put(path, bytes, type.mime);
        const size = await store.size(path);
        if (size !== bytes.length) throw new Error(`verify: uploaded ${size}, expected ${bytes.length}`);
        const done = await query(`update deliveries set pod_data = $1 where id = $2 and pod_data = $3 returning id`, [`blob:${path}`, row.id, row.pod_data]);
        if (done.rows.length === 0) out.skipped += 1;
        else {
          out.moved += 1;
          out.bytes += bytes.length;
          onMoved({ id: row.id, plant: row.plant_id, ref: `blob:${path}`, mime: type.mime, bytes: bytes.length, at: new Date().toISOString() });
        }
      } catch (e) {
        out.failed.push({ id: row.id, error: e instanceof Error ? e.message : String(e) });
      }
    }
    log(`[pod-to-blob] seen ${out.seen}, moved ${out.moved}, skipped ${out.skipped}, unsupported ${out.unsupported.length}, failed ${out.failed.length}`);
    if (pauseMs) await new Promise((r) => setTimeout(r, pauseMs));
  }
  return out;
}

/** האתר הפרוס אומר שהוא יודע לקרוא הפניות (caps ב־/api/health). בלי זה אסור להעביר: שורה שהועברה לא תוצג */
export async function readerDeployed(fetchJson, siteUrl) {
  if (!siteUrl) return { ok: false, why: "SITE_URL is not set" };
  try {
    const body = await fetchJson(`${siteUrl.replace(/\/$/, "")}/api/health`);
    return Array.isArray(body?.caps) && body.caps.includes("pod-ref") ? { ok: true } : { ok: false, why: "the deployed site does not report the pod-ref capability yet" };
  } catch (e) {
    return { ok: false, why: `could not read ${siteUrl}/api/health: ${e instanceof Error ? e.message : String(e)}` };
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const apply = process.argv.includes("--apply");
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  if (apply && !process.env.BLOB_READ_WRITE_TOKEN) throw new Error("BLOB_READ_WRITE_TOKEN is not set");
  if (apply) {
    const ready = await readerDeployed(async (u) => (await fetch(u)).json(), process.env.SITE_URL ?? "");
    if (!ready.ok) throw new Error(`refusing to move: ${ready.why}`);
  }
  const { appendFileSync } = await import("node:fs");
  const logFile = `pod-moved-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`;
  const { default: pg } = await import("pg");
  const { put, head } = await import("@vercel/blob");
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    const result = await backfillPod({
      query: (text, params) => client.query(text, params),
      store: {
        put: async (path, bytes, mime) => {
          await put(path, bytes, { access: "private", contentType: mime, addRandomSuffix: false, allowOverwrite: true });
        },
        size: async (path) => (await head(path).catch(() => null))?.size ?? null,
      },
      apply,
      pauseMs: 1000,
      log: console.log,
      onMoved: (row) => appendFileSync(logFile, `${JSON.stringify(row)}\n`),
    });
    console.log(`[pod-to-blob] ${apply ? "APPLIED" : "DRY RUN"}: ${JSON.stringify({ ...result, failed: result.failed.length })}`);
    if (apply) console.log(`[pod-to-blob] moved rows are logged in ${logFile}`);
    for (const f of result.failed) console.error(`[pod-to-blob] failed ${f.id}: ${f.error}`);
    process.exitCode = result.failed.length ? 1 : 0;
  } finally {
    await client.end();
  }
}
