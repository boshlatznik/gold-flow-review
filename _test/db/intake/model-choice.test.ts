// The cheapest model that is good enough (INTAKE-C part 3, design §5): per format, the cheapest and then the fastest model whose truth
// score is at or above the target over at least 3 saved orders, checked again on every saved order until 10 (a model that falls under
// the target loses the format on that save). Under 3, today's behaviour. A model that timed out is not a candidate. Off / shadow / on per plant; shadow records the choice and its cost and changes nothing. Re-evaluation only on stored
// orders, capped by a number of model calls. A format that a template reads calls no model. All data here is made up.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { aiCallCount } from "@/lib/mes/ai/client";
import { CHOICE_BATCH, compareFile, learnedModel, learnFromSaved, pickAndRemember, REEVAL_BATCH, rememberLiveRead } from "@/lib/mes/ai/compare.server";
import { cheapestGood, CHOICE_MIN_ORDERS, CHOICE_TARGET, CHOICE_WATCH_ORDERS, type ModelStat } from "@/lib/mes/ai/model-choice";
import { choiceReport, choiceSettings, decideFormat, formatStats } from "@/lib/mes/ai/model-choice.server";
import { nightlyReeval, reevalNight, reevaluateFormats } from "@/lib/mes/ai/model-reeval.server";
import { readOrderFileCore } from "@/lib/mes/order-read.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const anyApi = api as any;
type Mode = "off" | "shadow" | "on";
const choice = (input: { mode?: Mode; target?: number; evaluate?: boolean } = {}) =>
  anyApi.intakeModelChoice(input) as Promise<R<{ mode: Mode; target: number; formats: { formatKey: string; todayModel: string; model: string; orders: number; costUsd: number | null; wasCostUsd: number | null }[]; evaluated: { examples: number; calls: number; why: string } | null }>>;

const DEAR = "anthropic/claude-sonnet-5.5";
const CHEAP = "google/gemini-3.5-flash";
const WEAK = "spacexai/grok-4.1-fast-non-reasoning";
const SLOW = "openai/gpt-6.1-sol";
const KEY = "tax:519000129|text";

async function setup(name = "מפעל בחירת מודל") {
  const owner = `mc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: name })) as { plantId: string };
  const office = `mc-o-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'משרד', $2, true)`, [office, `${office}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'משרד', 'manager', 'admin')`, [office, p.plantId]);
  /** a stored read of one model for one saved order: truth 0..1, cost in dollars (null — unknown), time */
  const read = async (model: string, orderNo: string, truth: number | null, cost: number | null, ms: number, key = KEY) =>
    raw(
      `insert into order_model_reads (id, plant_id, format_key, batch_id, model, output, score, checks, ms, chosen, truth, order_no, cost_usd) values ($1, $2, $3, $4, $5, $6::jsonb, 80, '', $7, false, $8, $9, $10)`,
      [crypto.randomUUID(), p.plantId, key, `b-${orderNo}`, model, JSON.stringify({ orderNo, customer: "לקוח", lines: [] }), ms, truth, orderNo, cost],
    );
  const timeout = async (model: string, key = KEY) =>
    raw(`insert into order_model_reads (id, plant_id, format_key, batch_id, model, output, score, checks, ms, chosen, order_no) values ($1, $2, $3, 'b-timeout', $4, null, 0, 'timeout', 100000, false, '')`, [crypto.randomUUID(), p.plantId, key, model]);
  /** the format as it is today: the dear model has the highest score, so it is the one that reads */
  const format = async (orders: number, key = KEY) => {
    await raw(`insert into order_formats (plant_id, format_key, label, best_model, decided_by, reads) values ($1, $2, 'לקוח פורמט', $3, 'השוואה', 1)`, [p.plantId, key, DEAR]);
    for (let i = 1; i <= orders; i += 1) {
      await read(DEAR, `MC-${i}`, 0.99, 0.02, 9000, key);
      await read(CHEAP, `MC-${i}`, 0.96, 0.002, 4000, key);
      await read(WEAK, `MC-${i}`, 0.8, 0.0005, 2000, key);
    }
  };
  const row = async (key = KEY) =>
    ((await raw(`select best_model, cheap_model, cheap_orders, cheap_cost_usd, cheap_was_model, cheap_was_cost_usd, cheap_at from order_formats where plant_id = $1 and format_key = $2`, [p.plantId, key])) as {
      best_model: string; cheap_model: string; cheap_orders: number; cheap_cost_usd: number | null; cheap_was_model: string; cheap_was_cost_usd: number | null; cheap_at: string | null;
    }[])[0]!;
  return { plantId: p.plantId, owner, office, read, timeout, format, row };
}

test("the rule (no database): the cheapest at or above the target, then the fastest; under the target, under 3 orders or after a timeout a model is not a candidate; an unknown cost comes after every known one", () => {
  const s = (model: string, avgTruth: number, avgCostUsd: number | null, avgMs: number, orders = 10, timeouts = 0): ModelStat => ({ model, orders, avgTruth, avgCostUsd, avgMs, timeouts });
  assert.equal(CHOICE_TARGET, 95);
  assert.deepEqual([CHOICE_MIN_ORDERS, CHOICE_WATCH_ORDERS], [3, 10]);
  const stats = [s(DEAR, 99, 0.02, 9000), s(CHEAP, 96, 0.002, 4000), s(WEAK, 80, 0.0005, 2000)];
  assert.equal(cheapestGood(stats)?.model, CHEAP, "not the highest score, not the cheapest of all: the cheapest that is good enough");
  assert.equal(cheapestGood([s(DEAR, 99, 0.02, 9000), s(CHEAP, 95, 0.002, 4000)])?.model, CHEAP, "exactly the target is enough");
  assert.equal(cheapestGood([s(DEAR, 99, 0.02, 9000), s(CHEAP, 94.9, 0.002, 4000)])?.model, DEAR);
  assert.equal(cheapestGood([s(DEAR, 99, 0.02, 9000, 2), s(CHEAP, 96, 0.002, 4000, 2)]), null, "two saved orders: no choice, today's behaviour stays");
  assert.equal(cheapestGood([s(DEAR, 99, 0.02, 9000, 3), s(CHEAP, 96, 0.002, 4000, 3)])?.model, CHEAP, "three are enough");
  assert.equal(cheapestGood([s(DEAR, 99, 0.02, 9000), s(SLOW, 99, 0.0001, 1000, 10, 1)])?.model, DEAR, "a model that timed out is not a candidate, however cheap");
  assert.equal(cheapestGood([s(DEAR, 99, 0.02, 9000), s(CHEAP, 96, 0.02, 4000)])?.model, CHEAP, "the same cost: the faster one");
  assert.equal(cheapestGood([s(DEAR, 99, 0.02, 9000), s(CHEAP, 96, null, 100)])?.model, DEAR, "an unknown cost is never treated as zero");
  assert.equal(cheapestGood([s(CHEAP, 96, null, 4000), s(SLOW, 97, null, 3000)])?.model, SLOW, "no cost is known: the faster one");
  assert.equal(cheapestGood([s("quick", 100, 0, 1)]), null, "the read without a model is not a model");
  assert.equal(cheapestGood(stats, { target: 99 })?.model, DEAR, "the plant's target");
});

test("off by default and the owner's only: nothing is recorded and the format is read by today's model", async () => {
  const f = await setup();
  await f.format(10);
  assert.deepEqual(await choiceSettings(f.plantId), { mode: "off", target: 95 });
  assert.equal(must(await choice()).mode, "off");
  assert.equal(await decideFormat(f.plantId, KEY), null);
  assert.equal((await f.row()).cheap_at, null, "off records nothing");
  assert.equal(await learnedModel(f.plantId, KEY), DEAR);
  asUser(f.office);
  assert.equal((await choice()).ok, false, "a manager cannot read the switch");
  assert.equal((await choice({ mode: "on" })).ok, false, "a manager cannot turn it on");
  asUser(f.owner);
  assert.equal((await choiceSettings(f.plantId)).mode, "off");
});

test("shadow records which model it would have chosen and what that costs, beside today's model and its cost — and the format is still read by today's model; on makes the chosen model read", async () => {
  const f = await setup();
  await f.format(10);
  assert.equal(must(await choice({ mode: "shadow" })).mode, "shadow");
  const picked = (await decideFormat(f.plantId, KEY))!;
  assert.deepEqual([picked.model, picked.orders, picked.costUsd, picked.wasModel, picked.wasCostUsd], [CHEAP, 10, 0.002, DEAR, 0.02]);
  const r = await f.row();
  assert.deepEqual([r.cheap_model, Number(r.cheap_orders), Number(r.cheap_cost_usd), r.cheap_was_model, Number(r.cheap_was_cost_usd), r.best_model], [CHEAP, 10, 0.002, DEAR, 0.02, DEAR]);
  assert.equal(await learnedModel(f.plantId, KEY), DEAR, "shadow changes nothing");
  const shown = must(await choice()).formats.find((x) => x.formatKey === KEY)!;
  assert.deepEqual([shown.todayModel, shown.model, shown.orders, shown.costUsd, shown.wasCostUsd], [DEAR, CHEAP, 10, 0.002, 0.02]);
  must(await choice({ mode: "on" }));
  assert.equal(await learnedModel(f.plantId, KEY), CHEAP, "on: the cheapest good model reads the format");
  must(await choice({ mode: "off" }));
  assert.equal(await learnedModel(f.plantId, KEY), DEAR, "off again: today's model, at once");
});

test("under 3 saved orders the behaviour is today's, also when the switch is on; the third order decides", async () => {
  const f = await setup();
  await f.format(2);
  must(await choice({ mode: "on" }));
  assert.equal((await decideFormat(f.plantId, KEY))!.model, "", "two orders: no choice");
  assert.equal(await learnedModel(f.plantId, KEY), DEAR);
  for (const [model, truth, cost, ms] of [[DEAR, 0.99, 0.02, 9000], [CHEAP, 0.96, 0.002, 4000], [WEAK, 0.8, 0.0005, 2000]] as const) await f.read(model, "MC-3", truth, cost, ms);
  assert.equal((await decideFormat(f.plantId, KEY))!.model, CHEAP);
  assert.equal(await learnedModel(f.plantId, KEY), CHEAP);
  // two reads of one order are one saved order
  const again = await setup("מפעל בחירת מודל ספירה");
  await again.format(5);
  for (let i = 1; i <= 5; i += 1) await again.read(CHEAP, `MC-${i}`, 0.96, 0.002, 4000);
  assert.equal((await formatStats(again.plantId, KEY)).find((s) => s.model === CHEAP)!.orders, 5);
});

test("a model that timed out is left out: its time-outs are kept as rows with no output, today's choice does not see them, and the cheapest of all is not chosen", async () => {
  const f = await setup();
  await f.format(10);
  for (let i = 1; i <= 10; i += 1) await f.read(SLOW, `MC-${i}`, 0.99, 0.0001, 1000);
  must(await choice({ mode: "shadow" }));
  assert.equal((await decideFormat(f.plantId, KEY))!.model, SLOW, "cheapest and good: chosen while it answers");
  // a live comparison in which it did not answer in time
  const pulled = { customer: "לקוח", taxId: "", orderNo: "MC-11", lines: [{ itemCode: "A-1", barcode: "", description: "קופסה", qty: "10", unitPrice: "1", due: "", details: "" }] } as never;
  const before = ((await raw(`select count(*)::int as n from order_model_reads where plant_id = $1`, [f.plantId])) as { n: number }[])[0]!.n;
  await pickAndRemember(f.plantId, KEY, [{ model: DEAR, pulled, ms: 9000 }, { model: SLOW, pulled: null, ms: 100000, timedOut: true }, { model: WEAK, pulled: null, ms: 300 }], "");
  const rows = (await raw(`select model, checks, output is null as empty from order_model_reads where plant_id = $1 and batch_id not like 'b-%' order by model`, [f.plantId])) as { model: string; checks: string; empty: boolean }[];
  assert.deepEqual(rows.map((r) => [r.model, r.empty, r.empty ? r.checks : ""]), [[DEAR, false, ""], [SLOW, true, "timeout"]], "the time-out is kept; a plain failure is not evidence and is not kept");
  assert.equal(((await raw(`select count(*)::int as n from order_model_reads where plant_id = $1`, [f.plantId])) as { n: number }[])[0]!.n, before + 2);
  assert.equal((await formatStats(f.plantId, KEY)).find((s) => s.model === SLOW)!.timeouts, 1);
  assert.equal((await decideFormat(f.plantId, KEY))!.model, CHEAP, "the model that timed out is not a candidate");
  // today's choice counts only models that answered: the row with no output is not one of them
  const answered = ((await raw(`select count(distinct model)::int as n from order_model_reads where plant_id = $1 and format_key = $2 and output is not null and output <> 'null'::jsonb`, [f.plantId, KEY])) as { n: number }[])[0]!.n;
  assert.equal(answered, 4);
  assert.notEqual(await learnedModel(f.plantId, KEY), "");
});

test("checked again on every saved order until 10: the chosen model's own reads are kept and scored against what was saved, and a bad save takes the format from it at once; today's choice does not count those rows; off keeps nothing", async () => {
  const f = await setup("מפעל בחירת מודל מעקב");
  await f.format(3);
  const live = (orderNo: string, itemCode: string, qty: string) => ({ model: CHEAP, ms: 4000, pulled: { customer: "לקוח פורמט", taxId: "", orderNo, lines: [{ itemCode, barcode: "", description: "קופסת מעקב", qty, unitPrice: "1", due: "", details: "" }] } as never });
  const savedOrder = (orderNo: string) => ({ orderNo, customer: "לקוח פורמט", taxId: "", lines: [{ itemCode: "WT-1", description: "קופסת מעקב", qty: 100, unitPrice: "1" }] });
  assert.equal(await rememberLiveRead(f.plantId, KEY, live("MC-4", "WT-1", "100")), false, "off: the read is not kept");
  must(await choice({ mode: "on" }));
  assert.equal((await decideFormat(f.plantId, KEY))!.model, CHEAP, "three saved orders at 96: chosen");
  assert.equal(await learnedModel(f.plantId, KEY), CHEAP);
  // a good read of the fourth order: kept, scored by the save, and the model keeps the format
  assert.equal(await rememberLiveRead(f.plantId, KEY, live("MC-4", "WT-1", "100")), true);
  assert.ok((await learnFromSaved(f.plantId, savedOrder("MC-4"))) > 0);
  let stat = (await formatStats(f.plantId, KEY)).find((x) => x.model === CHEAP)!;
  assert.equal(stat.orders, 4);
  assert.equal((await f.row()).cheap_model, CHEAP);
  // the fifth order: the model read another item and another quantity, and the office saved the right ones
  assert.equal(await rememberLiveRead(f.plantId, KEY, live("MC-5", "XX-9", "7")), true);
  await learnFromSaved(f.plantId, savedOrder("MC-5"));
  stat = (await formatStats(f.plantId, KEY)).find((x) => x.model === CHEAP)!;
  assert.equal(stat.orders, 5);
  assert.ok(stat.avgTruth < 95, `the average fell under the target: ${stat.avgTruth}`);
  const row = await f.row();
  assert.equal(row.cheap_model, DEAR, "the model lost the format on that save; the next good one has it");
  assert.equal(await learnedModel(f.plantId, KEY), DEAR);
  assert.equal(row.best_model, DEAR, "today's choice was not moved by the watched reads");
  const marked = (await raw(`select batch_id from order_model_reads where plant_id = $1 and order_no in ('MC-4', 'MC-5')`, [f.plantId])) as { batch_id: string }[];
  assert.ok(marked.length === 2 && marked.every((r) => r.batch_id.startsWith(`${CHOICE_BATCH}live:`)));
  // at ten saved orders the model is no longer watched
  for (let i = 6; i <= 10; i += 1) await f.read(DEAR, `MC-${i}`, 0.99, 0.02, 9000);
  for (let i = 4; i <= 5; i += 1) await f.read(DEAR, `MC-${i}`, 0.99, 0.02, 9000);
  assert.equal((await formatStats(f.plantId, KEY)).find((x) => x.model === DEAR)!.orders, 10);
  assert.equal(await rememberLiveRead(f.plantId, KEY, { ...live("MC-11", "WT-1", "100"), model: DEAR }), false);
});

test("saving an order re-decides the format (shadow), and never fails the save; plants are isolated", async () => {
  const a = await setup("מפעל בחירת מודל א");
  await a.format(10);
  must(await choice({ mode: "shadow" }));
  assert.equal((await a.row()).cheap_at, null);
  assert.ok((await learnFromSaved(a.plantId, { orderNo: "MC-3", customer: "לקוח", taxId: "", lines: [] })) > 0);
  assert.equal((await a.row()).cheap_model, CHEAP, "the save recorded the choice");
  const b = await setup("מפעל בחירת מודל ב");
  await raw(`insert into order_formats (plant_id, format_key, label, best_model, decided_by, reads) values ($1, $2, 'אותו מפתח', $3, 'השוואה', 1)`, [b.plantId, KEY, DEAR]);
  must(await choice({ mode: "on" }));
  assert.deepEqual(await formatStats(b.plantId, KEY), [], "plant B sees none of plant A's reads");
  assert.equal((await decideFormat(b.plantId, KEY))!.model, "");
  assert.equal(await learnedModel(b.plantId, KEY), "", "and its format is not learned: as today");
  assert.equal((await choiceSettings(a.plantId)).mode, "shadow", "A's switch is its own");
  assert.deepEqual((await choiceReport(b.plantId)).filter((r) => r.model), []);
});

test("before migration 0309 ran (no new columns): the format is read by today's model, saving teaches as before, and the switch reads 'off'", async () => {
  const f = await setup("מפעל בחירת מודל לפני");
  await f.format(10);
  await raw(`alter table plants rename column intake_model_choice to intake_model_choice_gone`);
  await raw(`alter table order_formats rename column cheap_model to cheap_model_gone`);
  try {
    assert.equal(await learnedModel(f.plantId, KEY), DEAR);
    assert.deepEqual(await choiceSettings(f.plantId), { mode: "off", target: 95 });
    assert.equal(await decideFormat(f.plantId, KEY), null);
    assert.ok((await learnFromSaved(f.plantId, { orderNo: "MC-2", customer: "לקוח", taxId: "", lines: [] })) > 0);
    assert.deepEqual(await choiceReport(f.plantId), []);
  } finally {
    await raw(`alter table order_formats rename column cheap_model_gone to cheap_model`);
    await raw(`alter table plants rename column intake_model_choice_gone to intake_model_choice`);
  }
});

const CUSTA = "_test/fixtures/po-660080.pdf";
/** a "real" image for the reader: the start and end marks of a JPEG */
const FAKE_JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from("x".repeat(192)), Buffer.from([0xff, 0xd9])]);

/** the Gateway, simulated: every model answers the same order; counts the calls per model */
function fakeGateway(orderNo: string) {
  const calls: string[] = [];
  /** requests of the remark sorter (note-ai.ts: the order's free-text note → stations). It is not a read of the order */
  const remarks: string[] = [];
  const saved = { fetch: globalThis.fetch, gw: process.env.AI_GATEWAY_API_KEY, xai: process.env.XAI_API_KEY, models: process.env.AI_COMPARE_MODELS, cap: process.env.AI_REEVAL_MAX_CALLS };
  process.env.AI_GATEWAY_API_KEY = "gw-test";
  process.env.AI_COMPARE_MODELS = [DEAR, CHEAP, WEAK, SLOW].join(",");
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (!String(url).includes("ai-gateway")) return new Response(JSON.stringify({ success: true, result: { records: [] } }), { status: 200 });
    if (String(url).endsWith("/models")) return new Response(JSON.stringify({ data: [] }), { status: 200 });
    const body = JSON.parse(String(init?.body)) as { model: string; messages?: { content?: unknown }[] };
    if (String(body.messages?.[0]?.content ?? "").startsWith("You sort Hebrew print-plant order remarks")) {
      remarks.push(body.model);
      return new Response("no", { status: 500 });
    }
    calls.push(body.model);
    const content = JSON.stringify({ customer: "לקוח הערכה", taxId: "", orderNo, lines: [{ itemCode: "EV-100", productName: "קופסת הערכה", qty: "500", unitPrice: "2" }], text: "" });
    return new Response(JSON.stringify({ model: body.model, choices: [{ message: { content } }], usage: { prompt_tokens: 1000, completion_tokens: 100 } }), { status: 200 });
  }) as typeof fetch;
  const restore = () => {
    globalThis.fetch = saved.fetch;
    for (const [k, v] of [["AI_GATEWAY_API_KEY", saved.gw], ["XAI_API_KEY", saved.xai], ["AI_COMPARE_MODELS", saved.models], ["AI_REEVAL_MAX_CALLS", saved.cap]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  return { calls, remarks, restore };
}

test("a format that a template reads and that passes its checks is read with no model call, and the re-evaluation spends no call on it. What is true today and is NOT a read: the order's free-text remark is sorted into stations by one model request (note-ai.ts), with or without a template", async () => {
  const f = await setup("מפעל בחירת מודל תבנית");
  const gw = fakeGateway("660080");
  try {
    const before = aiCallCount();
    const read = (await readOrderFileCore(f.plantId, fs.readFileSync(CUSTA), "application/pdf", "PO_NUMBER _ 660080.PDF")).pulled;
    assert.equal(read.readBy?.source, "template");
    assert.equal(read.readBy?.template, "custa");
    assert.ok(read.lines.length > 0);
    assert.notEqual(read.linesCheck?.ok, false);
    assert.notEqual(read.totalsCheck?.ok, false);
    assert.deepEqual(gw.calls, [], "no model read the order: customer, number, lines, quantities and prices are the template's");
    // the one request this file makes today: its remark ("supply between 07:00 and 15:00…") goes to the remark sorter
    assert.ok(read.notes.trim().length > 0);
    assert.equal(gw.remarks.length, 1);
    assert.equal(aiCallCount(), before + 1);
    const res = await compareFile(f.plantId, { bytes: fs.readFileSync(CUSTA), mime: "application/pdf", name: "po.pdf" }, { reeval: {} });
    assert.deepEqual([res.path, res.candidates.length], ["quick", 0]);
    assert.deepEqual(gw.calls, [], "the re-evaluation spends no call on it");
    assert.equal(aiCallCount(), before + 1, "nothing at all was requested by the re-evaluation");
  } finally {
    gw.restore();
  }
});

test("re-evaluation: only stored orders the office saved, only in the models that have not read them, capped by a number of calls; its reads are scored against the saved order and do not move today's choice; off runs nothing", async () => {
  const f = await setup("מפעל בחירת מודל הערכה");
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, 'לקוח הערכה')`, [crypto.randomUUID(), f.plantId]);
  const boxId = `box-${f.plantId}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, source) values ($1, $2, 'gmail', 'orders@gmail.test', 'gmail')`, [boxId, f.plantId]);
  /** a mail with a scanned order that was approved, and the order the office saved from it */
  const example = async (orderNo: string, saved = true) => {
    const mid = crypto.randomUUID();
    await raw(`insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, attachments) values ($1, $2, $3, $4, $4, 'user138@example.com', $5, '', 'processed', '[]')`, [mid, f.plantId, boxId, `g-${mid}`, `הזמנה ${orderNo}`]);
    await raw(`insert into mail_files (id, plant_id, message_id, name, mime, size, data) values ($1, $2, $3, 'scan.jpg', 'image/jpeg', $4, $5)`, [crypto.randomUUID(), f.plantId, mid, FAKE_JPEG.length, FAKE_JPEG.toString("base64")]);
    const order = { customer: "לקוח הערכה", taxId: "", orderNo, lines: [{ itemCode: "EV-100", description: "קופסת הערכה", qty: "500", unitPrice: "2", barcode: "", due: "", details: "" }] };
    await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', 'הזמנה מהמייל', $4, 'approved')`, [crypto.randomUUID(), f.plantId, mid, JSON.stringify({ order, file: "scan.jpg" })]);
    if (saved) must(await api.createPurchaseOrder({ customer: "לקוח הערכה", orderNo, dueDate: "2099-01-01", spec: {}, lines: [{ itemCode: "EV-100", description: "קופסת הערכה", qty: 500, unitPrice: "2" }], registerCustomer: false } as never));
  };
  await example("EV-9001");
  await example("EV-9002", false);
  const gw = fakeGateway("EV-9001");
  try {
    assert.deepEqual(await reevaluateFormats(f.plantId), { ran: false, why: "off", examples: 0, calls: 0, formats: [] });
    assert.deepEqual(gw.calls, [], "off: no model is called");
    must(await choice({ mode: "shadow" }));
    // the cap is smaller than one order in four models: nothing is started
    const tight = await reevaluateFormats(f.plantId, { maxCalls: 3 });
    assert.deepEqual([tight.ran, tight.examples, tight.calls], [true, 0, 0]);
    assert.deepEqual(gw.calls, []);
    const res = await reevaluateFormats(f.plantId, { maxCalls: 4 });
    assert.deepEqual([res.examples, res.calls], [1, 4], "one saved order, four models; the order nobody saved is not read");
    assert.deepEqual([...gw.calls].sort(), [DEAR, CHEAP, WEAK, SLOW].sort());
    const rows = (await raw(`select model, batch_id, truth, order_no, format_key from order_model_reads where plant_id = $1 order by model`, [f.plantId])) as { model: string; batch_id: string; truth: number | null; order_no: string; format_key: string }[];
    assert.equal(rows.length, 4);
    assert.ok(rows.every((r) => r.batch_id.startsWith(REEVAL_BATCH)), "marked as re-evaluation reads");
    assert.ok(rows.every((r) => Number(r.truth) === 1 && r.order_no === "EV-9001"), "scored against the order as it was saved");
    const key = rows[0]!.format_key;
    assert.deepEqual(res.formats, [key]);
    const format = await f.row(key);
    assert.equal(format.best_model, "", "today's choice was not made by the re-evaluation");
    assert.equal(await learnedModel(f.plantId, key), "", "and the format is still compared on its next mail, as today");
    assert.ok(format.cheap_at, "the rule looked at the format");
    assert.equal(format.cheap_model, "", "one saved order is not three");
    // again: every model has read it, nothing is called
    const again = await reevaluateFormats(f.plantId, { maxCalls: 24 });
    assert.deepEqual([again.examples, again.calls], [0, 0]);
    assert.equal(gw.calls.length, 4);
    // the owner's button goes through the same cap, and only the owner may press it
    const pressed = must(await choice({ evaluate: true }));
    assert.deepEqual(pressed.evaluated, { examples: 0, calls: 0, why: "" });
    asUser(f.office);
    assert.equal((await choice({ evaluate: true })).ok, false);
    asUser(f.owner);
    // the nightly job: once a week, and only for plants whose switch is not off
    const saturday = new Date("2026-11-28T20:45:00Z");
    const tuesday = new Date("2026-11-24T20:45:00Z");
    assert.deepEqual([reevalNight(saturday), reevalNight(tuesday)], [true, false]);
    assert.deepEqual(await nightlyReeval([f.plantId], tuesday), {});
    assert.deepEqual(await nightlyReeval([f.plantId], saturday), { [f.plantId]: "0 examples · 0 calls" });
    assert.equal(gw.calls.length, 4, "no call was added");
  } finally {
    gw.restore();
  }
});

test("the read path keeps the read of a format's own model in both places a learned format is read, and nowhere calls a model for it", () => {
  const src = fs.readFileSync("src/lib/mes/order-read.server.ts", "utf8");
  assert.match(src, /if \(learned\) await rememberLiveRead\(plantId, preKey, mainRead\);/);
  assert.match(src, /if \(again\) await rememberLiveRead\(plantId, postKey, again\);/);
});
