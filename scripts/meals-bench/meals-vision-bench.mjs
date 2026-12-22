/**
 * Runs the lunch-menu photo bench (core.mjs). Read only: the database inside BEGIN READ ONLY that always rolls back, one select per query;
 * the photos are read from the private Blob store; the models are called through the AI Gateway. Writes <out>/photos.json,
 * <out>/readings.json, <out>/images/<n>.<ext> and appends the table to $GITHUB_STEP_SUMMARY. No secret is printed.
 *   node meals-vision-bench.mjs <out dir>   env: DATABASE_URL_READONLY | DATABASE_URL, BLOB_READ_WRITE_TOKEN, AI_GATEWAY_API_KEY,
 *                                            PHOTOS (default 15, max 30), MAX_USD (default 7), CONFIGS (comma list of ids, default all)
 */
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { get } from "@vercel/blob";
import { CONFIGS, callCost, prompt, requestBody, summarize, summaryMarkdown } from "./core.mjs";

const GATEWAY_URL = "https://ai-gateway.vercel.sh/v1/chat/completions";
const TIMEOUT_MS = 240_000;
const PARALLEL = 5;

const out = process.argv[2];
if (!out) throw new Error("usage: meals-vision-bench.mjs <out dir>");
const dbUrl = (process.env.DATABASE_URL_READONLY || "").trim() || (process.env.DATABASE_URL || "").trim();
const gatewayKey = (process.env.AI_GATEWAY_API_KEY || "").trim();
if (!dbUrl) throw new Error("no DATABASE_URL_READONLY / DATABASE_URL");
if (!gatewayKey) throw new Error("no AI_GATEWAY_API_KEY");
if (!(process.env.BLOB_READ_WRITE_TOKEN || "").trim()) throw new Error("no BLOB_READ_WRITE_TOKEN");
const photosWanted = Math.min(30, Math.max(1, Number(process.env.PHOTOS) || 15));
const maxUsd = Math.min(15, Math.max(0.5, Number(process.env.MAX_USD) || 7));
const wantIds = (process.env.CONFIGS || "").split(",").map((s) => s.trim()).filter(Boolean);
const configs = wantIds.length ? CONFIGS.filter((c) => wantIds.includes(c.id)) : CONFIGS;

const selectOnly = (t) => {
  const s = t.trim().replace(/;\s*$/, "");
  if (!/^(select|with)\s/i.test(s) || s.includes(";")) throw new Error("only one select");
  return s;
};

async function readDb() {
  const client = new pg.Client({ connectionString: dbUrl });
  await client.connect();
  try {
    await client.query("begin read only");
    const q = async (t, p = []) => (await client.query(selectOnly(t), p)).rows;
    const photos = await q(
      `select m.plant_id, m.msg_id, to_json(m.at)#>>'{}' as at, (m.at at time zone 'Asia/Jerusalem')::date::text as day, m.media_ref, m.handled
         from meal_wa_messages m
        where m.kind = 'image' and not m.from_me and m.media_ref like 'blob:%'
          and (m.handled = 'menu-photo' or m.msg_id in (select photo_msg_id from meal_auto_days where photo_msg_id <> ''))
        order by m.at desc limit $1`,
      [photosWanted],
    );
    const index = await q(`select plant_id, dish, category, variants from meal_handwriting order by dish`);
    return { photos, index };
  } finally {
    await client.query("rollback").catch(() => undefined);
    await client.end().catch(() => undefined);
  }
}

async function readPhoto(ref) {
  const pathname = ref.slice("blob:".length);
  if (!/^[A-Za-z0-9._\/-]+$/.test(pathname) || pathname.includes("..")) return null;
  const res = await get(pathname, { access: "private" }).catch(() => null);
  if (!res || res.statusCode !== 200 || !res.stream) return null;
  return { bytes: Buffer.from(await new Response(res.stream).arrayBuffer()), mime: res.blob.contentType || "image/jpeg" };
}

async function ask(config, system, image) {
  const started = Date.now();
  try {
    const res = await fetch(GATEWAY_URL, {
      method: "POST",
      headers: { authorization: `Bearer ${gatewayKey}`, "content-type": "application/json" },
      body: JSON.stringify(requestBody(config, system, image)),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const ms = Date.now() - started;
    if (!res.ok) return { ms, error: `${res.status} ${(await res.text().catch(() => "")).slice(0, 200)}` };
    const body = await res.json();
    const usage = body.usage ?? null;
    return { ms, usage, finish: body.choices?.[0]?.finish_reason ?? "", text: body.choices?.[0]?.message?.content ?? "", cost: callCost(config.model, usage) };
  } catch (e) {
    return { ms: Date.now() - started, error: e instanceof Error ? e.message.slice(0, 200) : String(e) };
  }
}

const { photos, index } = await readDb();
fs.mkdirSync(path.join(out, "images"), { recursive: true });
const images = [];
for (const [n, p] of photos.entries()) {
  const img = await readPhoto(p.media_ref);
  if (!img) {
    console.warn(`photo ${n + 1}: could not read it from the store`);
    continue;
  }
  const ext = img.mime.includes("png") ? "png" : "jpg";
  const file = `images/${String(n + 1).padStart(2, "0")}-${p.day}.${ext}`;
  fs.writeFileSync(path.join(out, file), img.bytes);
  images.push({ n: n + 1, day: p.day, at: p.at, msgId: p.msg_id, plantId: p.plant_id, file, mime: img.mime, base64: img.bytes.toString("base64") });
}
console.log(`photos: ${images.length} of ${photos.length}; index rows: ${index.length}`);

const readings = [];
let spent = 0;
let stoppedAt = "";
for (const config of configs) {
  if (spent >= maxUsd) {
    stoppedAt = stoppedAt || config.id;
    continue;
  }
  const queue = [...images];
  const worker = async () => {
    for (let img = queue.shift(); img; img = queue.shift()) {
      if (spent >= maxUsd) return;
      const system = prompt(index.filter((r) => r.plant_id === img.plantId).map((r) => ({ ...r, variants: typeof r.variants === "string" ? JSON.parse(r.variants) : r.variants })));
      const r = await ask(config, system, img);
      spent += r.cost || 0;
      readings.push({ config: config.id, model: config.model, effort: config.effort || "none", photo: img.n, day: img.day, ...r });
    }
  };
  await Promise.all(Array.from({ length: PARALLEL }, worker));
  console.log(`${config.id}: done, spent so far $${spent.toFixed(2)}`);
}

fs.writeFileSync(path.join(out, "photos.json"), JSON.stringify(images.map(({ base64, ...rest }) => rest), null, 1));
fs.writeFileSync(path.join(out, "readings.json"), JSON.stringify(readings, null, 1));
fs.writeFileSync(path.join(out, "index.json"), JSON.stringify(index.map((r) => ({ dish: r.dish, category: r.category, variants: r.variants })), null, 1));
const md = summaryMarkdown(summarize(readings), images.length, stoppedAt);
if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, md);
console.log(md);
