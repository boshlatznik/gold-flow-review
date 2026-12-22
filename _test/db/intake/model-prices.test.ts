// עלות לקריאה ממחירי Vercel AI Gateway (בעלים 22.11.2026: "בלי מספרים מומצאים"). כל המחירים בקובץ הזה הם נתוני בדיקה בלבד, בצורה של
// הקטלוג האמיתי של ה־Gateway כפי שהוא נראה (id, pricing.input / output כמחרוזות דולרים לטוקן, input_cache_read, ומדרגות
// input_tiers / output_tiers / input_cache_read_tiers עם min ו־max); אף מספר כאן אינו מחיר אמיתי של מודל, והקוד עצמו לא מכיל מחירים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { costReport } from "@/lib/mes/ai/model-cost-report.server";
import { costFromPrice, costOf, loadPrices, parseCatalog, priceOf, PRICE_TTL_MS, setPriceSource } from "@/lib/mes/ai/model-prices.server";
import { pickAndRemember, readInModels } from "@/lib/mes/ai/compare.server";
import { carryUsage, parseUsage, rememberUsage, usageOf } from "@/lib/mes/ai/usage";
import { readWithModel } from "@/lib/mes/scan-read";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

// נתוני בדיקה (לא מחירים אמיתיים): דולרים לטוקן, כמחרוזות כמו בקטלוג
const FLAT = { id: "spacexai/test-flat", pricing: { input: "0.000001", output: "0.000004" } };
const CACHED = { id: "spacexai/test-cached", pricing: { input: "0.000002", output: "0.00001", input_cache_read: "0.0000005" } };
const TIERED = {
  id: "spacexai/test-tiered",
  pricing: {
    input: "0.000001",
    input_tiers: [{ cost: "0.000001", min: 0, max: 200001 }, { cost: "0.000002", min: 200001 }],
    output: "0.000004",
    output_tiers: [{ cost: "0.000004", min: 0, max: 200001 }, { cost: "0.000008", min: 200001 }],
    input_cache_read: "0.0000002",
    input_cache_read_tiers: [{ cost: "0.0000002", min: 0, max: 200001 }, { cost: "0.0000004", min: 200001 }],
  },
};
const FREE = { id: "spacexai/test-free", pricing: { input: "0", output: "0" } };
const NO_PRICE = { id: "spacexai/test-no-price" };
const BAD_PRICE = { id: "spacexai/test-bad", pricing: { input: "n/a", output: "0.000004" } };
const CATALOG = { object: "list", data: [FLAT, CACHED, TIERED, FREE, NO_PRICE, BAD_PRICE, { pricing: { input: "1", output: "1" } }] };

const near = (a: number | null, b: number) => assert.ok(a !== null && Math.abs(a - b) < 1e-12, `${a} ≠ ${b}`);

test("the catalog is parsed as it is: dollar strings per token, tiers, cache price; a free model is free, but a missing or broken price is unknown — never zero", () => {
  const m = parseCatalog(CATALOG);
  assert.deepEqual([...m.keys()].sort(), ["spacexai/test-cached", "spacexai/test-flat", "spacexai/test-free", "spacexai/test-tiered"]);
  const flat = m.get("spacexai/test-flat")!;
  assert.deepEqual([flat.input, flat.output, flat.cacheRead, flat.inputTiers], [0.000001, 0.000004, null, []]);
  assert.equal(m.get("spacexai/test-cached")!.cacheRead, 0.0000005);
  assert.deepEqual(m.get("spacexai/test-tiered")!.inputTiers, [{ min: 0, max: 200001, cost: 0.000001 }, { min: 200001, max: null, cost: 0.000002 }]);
  assert.deepEqual([m.get("spacexai/test-free")!.input, m.get("spacexai/test-free")!.output], [0, 0]);
  assert.equal(m.has("spacexai/test-no-price"), false);
  assert.equal(m.has("spacexai/test-bad"), false);
  // הצורות של העטיפה
  assert.equal(parseCatalog({ models: [FLAT] }).size, 1);
  assert.equal(parseCatalog([FLAT]).size, 1);
  assert.equal(parseCatalog(null).size, 0);
  assert.equal(parseCatalog({ data: "x" }).size, 0);
});

test("cost math: fresh input, cached input at the cache price (the input price when there is none), output; the tier follows the prompt size — 200000 is the low tier, 200001 the high one", () => {
  const m = parseCatalog(CATALOG);
  near(costFromPrice(m.get("spacexai/test-flat")!, { prompt: 1000, completion: 500, cached: 0 }), 1000 * 0.000001 + 500 * 0.000004);
  near(costFromPrice(m.get("spacexai/test-cached")!, { prompt: 1000, completion: 100, cached: 600 }), 400 * 0.000002 + 600 * 0.0000005 + 100 * 0.00001);
  // אין מחיר מטמון: הקלט מהמטמון במחיר הקלט
  near(costFromPrice(m.get("spacexai/test-flat")!, { prompt: 1000, completion: 0, cached: 1000 }), 1000 * 0.000001);
  const t = m.get("spacexai/test-tiered")!;
  near(costFromPrice(t, { prompt: 200000, completion: 10, cached: 0 }), 200000 * 0.000001 + 10 * 0.000004);
  near(costFromPrice(t, { prompt: 200001, completion: 10, cached: 0 }), 200001 * 0.000002 + 10 * 0.000008);
  near(costFromPrice(t, { prompt: 300000, completion: 0, cached: 100000 }), 200000 * 0.000002 + 100000 * 0.0000004);
  near(costFromPrice(m.get("spacexai/test-free")!, { prompt: 5000, completion: 5000, cached: 0 }), 0);
});

test("usage: OpenAI-style and input / output names; a response without it, or with half of it, is unknown; it stays with the read, also on a copy of it", () => {
  assert.deepEqual(parseUsage({ prompt_tokens: 1200, completion_tokens: 80, prompt_tokens_details: { cached_tokens: 1000 } }), { prompt: 1200, completion: 80, cached: 1000 });
  assert.deepEqual(parseUsage({ input_tokens: 10, output_tokens: 2 }), { prompt: 10, completion: 2, cached: 0 });
  assert.deepEqual(parseUsage({ prompt_tokens: 10, completion_tokens: 2, prompt_tokens_details: { cached_tokens: 99 } }), { prompt: 10, completion: 2, cached: 10 }, "cached cannot exceed the prompt");
  for (const bad of [undefined, null, {}, { prompt_tokens: 10 }, { prompt_tokens: "10", completion_tokens: 2 }, { prompt_tokens: -1, completion_tokens: 2 }]) assert.equal(parseUsage(bad), null);
  const read = { id: 1 };
  rememberUsage(read, { prompt: 5, completion: 6, cached: 0 });
  const copy = carryUsage(read, { ...read });
  assert.deepEqual(usageOf(copy), { prompt: 5, completion: 6, cached: 0 });
  assert.equal(usageOf({ id: 2 }), null);
  assert.equal(usageOf(null), null);
});

test("the price source: fetched once and kept for 24 hours; a failure never throws, keeps yesterday's prices when it has them and is not retried for 10 minutes; an unknown model or no usage is null, never 0", async () => {
  let calls = 0;
  let fail = false;
  let now = 1_000_000;
  const fetcher = (async () => {
    calls += 1;
    return fail ? new Response("down", { status: 503 }) : new Response(JSON.stringify(CATALOG), { status: 200 });
  }) as typeof fetch;
  setPriceSource({ fetcher, now: () => now });
  try {
    near(await costOf("spacexai/test-flat", { prompt: 100, completion: 100, cached: 0 }), 100 * 0.000001 + 100 * 0.000004);
    near(await costOf("spacexai/test-cached", { prompt: 100, completion: 0, cached: 0 }), 100 * 0.000002);
    assert.equal(calls, 1, "one fetch for both");
    assert.equal(await costOf("spacexai/test-unknown", { prompt: 1, completion: 1, cached: 0 }), null);
    assert.equal(await costOf("spacexai/test-flat", null), null);
    assert.equal((await priceOf("spacexai/test-no-price")), null);
    assert.equal(calls, 1);

    // אחרי 24 שעות: קוראים שוב; הקטלוג נפל — נשארים עם העותק הקודם, בלי לזרוק
    now += PRICE_TTL_MS + 1;
    fail = true;
    near(await costOf("spacexai/test-flat", { prompt: 1, completion: 0, cached: 0 }), 0.000001);
    assert.equal(calls, 2);
    now += 5 * 60_000;
    await loadPrices();
    assert.equal(calls, 2, "not retried inside 10 minutes");
    now += 6 * 60_000;
    await loadPrices();
    assert.equal(calls, 3);
  } finally {
    setPriceSource();
  }

  // אין עותק קודם והקטלוג נפל: לא ידוע
  setPriceSource({ fetcher: (async () => new Response("down", { status: 503 })) as typeof fetch });
  try {
    assert.equal(await costOf("spacexai/test-flat", { prompt: 1, completion: 1, cached: 0 }), null);
    assert.equal(await loadPrices(), null);
  } finally {
    setPriceSource();
  }
  // תשובה בלי אף מחיר: נחשבת כשל
  setPriceSource({ fetcher: (async () => new Response(JSON.stringify({ data: [NO_PRICE] }), { status: 200 })) as typeof fetch });
  try {
    assert.equal(await loadPrices(), null);
  } finally {
    setPriceSource();
  }
});

const answer = (customer: string) => ({ customer, orderNo: "T-1", lines: [{ itemCode: "X1", description: "פריט", qty: "100", unitPrice: "1.5", due: "", details: "", barcode: "" }] });
const completion = (usage: unknown) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer("לקוח בדיקה")) }, finish_reason: "stop" }], ...(usage === undefined ? {} : { usage }) }), { status: 200 });

test("a model read keeps the token usage the model reported beside the result, without changing what is returned; no usage reported — nothing kept", async () => {
  const realKey = process.env.XAI_API_KEY;
  process.env.XAI_API_KEY = "test-key";
  try {
    await usageRead();
  } finally {
    if (realKey === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = realKey;
  }
});

async function usageRead() {
  const withUsage = await readWithModel([{ type: "text", text: "x" }], "spacexai/test-flat", { fetcher: (async () => completion({ prompt_tokens: 900, completion_tokens: 60 })) as typeof fetch });
  assert.equal(withUsage?.customer, "לקוח בדיקה");
  assert.deepEqual(usageOf(withUsage), { prompt: 900, completion: 60, cached: 0 });
  const without = await readWithModel([{ type: "text", text: "x" }], "spacexai/test-flat", { fetcher: (async () => completion(undefined)) as typeof fetch });
  assert.equal(without?.customer, "לקוח בדיקה");
  assert.equal(usageOf(without), null);
}

test("saved with the read: tokens and the estimated cost in order_model_reads; unknown stays NULL; the report gives per model and per format the average cost, the unknown ones counted apart, and nothing about the choice of model changes", async () => {
  const uid = `mp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל עלות קריאה" })) as { plantId: string };
  setPriceSource({ fetcher: (async () => new Response(JSON.stringify(CATALOG), { status: 200 })) as typeof fetch });
  const realFetch = globalThis.fetch;
  const realKey = process.env.XAI_API_KEY;
  process.env.XAI_API_KEY = "test-key";
  // המודלים: flat — עם שימוש; cached — עם שימוש וטוקנים ממטמון; spacexai/test-unknown — עם שימוש אבל בלי מחיר; spacexai/test-silent — בלי שימוש
  const usageBy: Record<string, unknown> = {
    "test-flat": { prompt_tokens: 1000, completion_tokens: 200 },
    "test-cached": { prompt_tokens: 2000, completion_tokens: 100, prompt_tokens_details: { cached_tokens: 1500 } },
    "test-unknown": { prompt_tokens: 10, completion_tokens: 10 },
    "test-silent": undefined,
  };
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    const model = String(JSON.parse(String(init?.body ?? "{}")).model ?? "");
    return completion(usageBy[model.split("/").pop()!]);
  }) as typeof fetch;
  try {
    const reads = await readInModels([{ type: "text", text: "הזמנה" }], ["spacexai/test-flat", "spacexai/test-cached", "spacexai/test-unknown", "spacexai/test-silent"], "הזמנה");
    assert.equal(reads.length, 4);
    assert.deepEqual(reads.map((r) => usageOf(r.pulled)?.prompt ?? null), [1000, 2000, 10, null], "usage survives the copy that fills descriptions");
    const picked = await pickAndRemember(p.plantId, "test-format|text", reads, "הזמנה");
    assert.ok(picked.model, "a model is still chosen by the existing score");

    const rows = (await raw(`select model, prompt_tokens, completion_tokens, cached_tokens, cost_usd::float as cost from order_model_reads where plant_id = $1 order by model`, [p.plantId])) as { model: string; prompt_tokens: number | null; completion_tokens: number | null; cached_tokens: number | null; cost: number | null }[];
    const by = (m: string) => rows.find((r) => r.model === m)!;
    assert.deepEqual([by("spacexai/test-flat").prompt_tokens, by("spacexai/test-flat").completion_tokens, by("spacexai/test-flat").cached_tokens], [1000, 200, 0]);
    near(by("spacexai/test-flat").cost, 1000 * 0.000001 + 200 * 0.000004);
    near(by("spacexai/test-cached").cost, 500 * 0.000002 + 1500 * 0.0000005 + 100 * 0.00001);
    assert.equal(by("spacexai/test-cached").cached_tokens, 1500);
    assert.deepEqual([by("spacexai/test-unknown").prompt_tokens, by("spacexai/test-unknown").cost], [10, null], "tokens known, no price: cost unknown");
    assert.deepEqual([by("spacexai/test-silent").prompt_tokens, by("spacexai/test-silent").cost], [null, null], "no usage reported: unknown");

    const report = await costReport(p.plantId, 30);
    assert.deepEqual(report.byModel.map((r) => r.model).sort(), ["spacexai/test-cached", "spacexai/test-flat", "spacexai/test-silent", "spacexai/test-unknown"]);
    const flat = report.byModel.find((r) => r.model === "spacexai/test-flat")!;
    assert.deepEqual([flat.reads, flat.priced, flat.avgPromptTokens, flat.avgCompletionTokens], [1, 1, 1000, 200]);
    near(flat.avgCostUsd, 1000 * 0.000001 + 200 * 0.000004);
    const silent = report.byModel.find((r) => r.model === "spacexai/test-silent")!;
    assert.deepEqual([silent.reads, silent.priced, silent.avgCostUsd, silent.totalCostUsd], [1, 0, null, null], "unknown is counted apart, not as zero");
    assert.deepEqual(report.byFormat.map((r) => r.formatKey), ["test-format|text", "test-format|text", "test-format|text", "test-format|text"]);
    assert.equal(report.days, 30);
  } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = realKey;
    setPriceSource();
  }
});
