// INTAKE-E steps 3 + 5 (owner the owner, 30.11.2026: "הלמידה צריכה להיות השוואה בין מה שנפתח בטיוטה, לבין מה שהמשרד תיקן... לולאת למידה
// ואינדקס שחוסך זמן וקרדיט").
// • The index: per plant + customer, from what the office saved — the line text or the customer's code as read → our item, the die and the
//   rest of the line's spec, the details and the price. The next order fills from it what the document left empty, with no model call,
//   and every value it filled is marked on the draft "from history" with its source (the order, when, how many saves confirmed it).
// • The last confirmed value wins, with a count. A later correction replaces it.
// • A file dropped on the order screen goes through the same path as a mail: the read cache (bytes, and now the document's text too),
//   the index, the per-field audit.
// • The measure: every read carries how many lines came from the index and how many from the reader, and the intake log says it.
// All data is invented; dates are relative to today.
import assert from "node:assert/strict";
import fs from "node:fs";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { withItemMemory } from "@/lib/mes/mail/item-memory.server";
import { completedByIndex, INDEX_DONE, readOrderEvents, type ReadEvent } from "@/lib/mes/order-read.server";
import { saveOrderRead } from "@/lib/mes/order-audit.server";
import { pullPurchaseOrder, type PulledOrder } from "@/lib/mes/po-read";
import { applyItemMemory, indexStats, nextFill, withoutHistory, withoutMemory, type MemoryEntry } from "@/lib/mes/rules/intake-item-memory";

process.env.XAI_API_KEY = "test-xai";
process.env.MAIL_AI = "off";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const anyApi = api as any;

// every call to a model is counted; the reader answers only when a test gives it an answer
let aiCalls = 0;
let readerReply = "";
globalThis.fetch = (async (_url: unknown, init?: { body?: unknown }) => {
  aiCalls += 1;
  const body = String(init?.body ?? "{}");
  if (!readerReply || !body.includes('"stream":true')) return new Response("not available in tests", { status: 500 });
  const enc = new TextEncoder();
  const reply = readerReply;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`));
      controller.enqueue(enc.encode("data: [DONE]\n\n"));
      controller.close();
    },
  });
  return new Response(stream, { status: 200 });
}) as typeof fetch;

const day = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const CUSTOMER = "לקוח אינדקס";
const THEIRS = "CUST-55120";
const OURS = "GL-00420";
const DESC = "קופסת קרטון מודפסת 4 צבעים";

type ReadLine = { itemCode: string; description: string; qty: string; unitPrice: string; details?: string; spec?: Record<string, string> };
type SaveLine = { itemCode: string; description: string; qty: number; unitPrice: string; details?: string; spec?: Record<string, string> };

async function setup(name = "מפעל אינדקס", customer = CUSTOMER) {
  const owner = `ix-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: name })) as { plantId: string };
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, $3)`, [crypto.randomUUID(), p.plantId, customer]);
  const boxId = `box-${p.plantId}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, source) values ($1, $2, 'gmail', 'orders@gmail.test', 'gmail')`, [boxId, p.plantId]);
  let n = 0;
  /** what the mail pull does: the read, the memory and index by the plant's mode, and the proposal with that read */
  const read = async (lines: ReadLine[]): Promise<{ id: string; orderNo: string; order: PulledOrder }> => {
    n += 1;
    const orderNo = `IX-${p.plantId.slice(0, 6)}-${n}`;
    const base = { ...pullPurchaseOrder(""), customer, orderNo, dueDate: day(30), lines: lines.map((l) => ({ barcode: "", due: day(30), details: "", ...l })), readBy: { source: "ai", template: "", checks: [], confidence: 0.8 } } as unknown as PulledOrder;
    const order = await withItemMemory(p.plantId, base);
    const mid = crypto.randomUUID();
    const id = crypto.randomUUID();
    await raw(`insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, attachments) values ($1, $2, $3, $4, $4, 'user122@example.com', $5, 'מצורפת', 'processed', '[]')`, [mid, p.plantId, boxId, `g-${mid}`, `הזמנה ${orderNo}`]);
    await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', 'הזמנה מהמייל', $4, 'pending')`, [id, p.plantId, mid, JSON.stringify({ order })]);
    return { id, orderNo, order };
  };
  /** the office saves the order from the proposal's screen (or from a dropped file, with its readId) */
  const save = async (from: { id?: string; readId?: string; orderNo: string }, lines: SaveLine[], spec: Record<string, string> = {}) =>
    must(await api.createPurchaseOrder({ customer, orderNo: from.orderNo, dueDate: day(30), spec, lines, registerCustomer: false, ...(from.id ? { mailProposalId: from.id } : {}), ...(from.readId ? { readId: from.readId } : {}) } as never)) as { orderCode: string };
  const entry = async (kind = "code") =>
    ((await raw(`select match_key, item_code, seen, hits, fill from customer_item_memory where plant_id = $1 and match_kind = $2 order by match_key`, [p.plantId, kind])) as { match_key: string; item_code: string; seen: number; hits: number; fill: { spec?: Record<string, string>; details?: string; unitPrice?: string; count: number; order?: string } | null }[]);
  const audit = async (orderCode: string, reader: string) =>
    (await raw(`select line_no, field, outcome, read_value, saved_value from order_field_audit where plant_id = $1 and order_code = $2 and reader = $3 order by line_no, field`, [p.plantId, orderCode, reader])) as { line_no: number; field: string; outcome: string; read_value: string; saved_value: string }[];
  const mode = async (m: "off" | "shadow" | "on") => must(await anyApi.intakeItemMemory({ mode: m }));
  return { plantId: p.plantId, owner, read, save, entry, audit, mode };
}

const SPEC = { die: "D-7781", material: "דופלקס 350" };
const savedLine = (over: Partial<SaveLine> = {}): SaveLine => ({ itemCode: OURS, description: DESC, qty: 1000, unitPrice: "1.85", details: "הדפסה לפי סקיצה 3", spec: SPEC, ...over });
const readLine = (over: Partial<ReadLine> = {}): ReadLine => ({ itemCode: THEIRS, description: DESC, qty: "2500", unitPrice: "", ...over });

test("on: what the office saved fills the next order — our item, its die and spec, details and price — only where the document left it empty, never the quantity; every fill is marked 'from history' with its source", async () => {
  const f = await setup();
  await f.mode("on");
  const first = await f.read([readLine()]);
  assert.equal(first.order.lines[0]!.history, undefined, "nothing is known yet");
  const made = await f.save(first, [savedLine()]);
  const [byCode] = await f.entry();
  assert.equal(byCode!.fill?.count, 1);
  assert.deepEqual([byCode!.fill?.spec, byCode!.fill?.details, byCode!.fill?.unitPrice, byCode!.fill?.order], [SPEC, "הדפסה לפי סקיצה 3", "1.85", made.orderCode], "the index holds what the office saved, and from which order");

  const next = await f.read([readLine({ qty: "7000" })]);
  const l = next.order.lines[0]!;
  assert.equal(l.itemCode, OURS, "our item (the memory)");
  assert.deepEqual([l.spec?.die, l.spec?.material, l.details, l.unitPrice], ["D-7781", "דופלקס 350", "הדפסה לפי סקיצה 3", "1.85"], "die, spec, details and price from history");
  assert.equal(l.qty, "7000", "the quantity is never filled");
  assert.deepEqual(l.history, { fields: ["die", "material", "details", "unitPrice"], by: "code", count: 1, order: made.orderCode, at: l.history!.at, trial: true }, "marked, with the order it came from; confirmed once: on trial");
  assert.ok(l.history!.at && !Number.isNaN(new Date(l.history!.at).getTime()));

  // the document gave its own price and die: the document wins, the index fills only the rest
  const own = await f.read([readLine({ unitPrice: "2.10", spec: { die: "D-9999" } })]);
  const o = own.order.lines[0]!;
  assert.deepEqual([o.unitPrice, o.spec?.die, o.spec?.material], ["2.10", "D-9999", "דופלקס 350"]);
  assert.deepEqual(o.history?.fields, ["material", "details"]);

  // a line read with our own code (no memory needed) is filled too; another item is never filled with this item's die
  const ours = await f.read([readLine({ itemCode: OURS }), { itemCode: "GL-77777", description: "שקית", qty: "10", unitPrice: "" }]);
  assert.deepEqual(ours.order.lines[0]!.history?.fields, ["die", "material", "details", "unitPrice"]);
  assert.equal(ours.order.lines[1]!.history, undefined);

  // the measure
  assert.deepEqual(indexStats(ours.order), { lines: 2, fromIndex: 1, fromReader: 1, ai: true });
});

test("the last confirmed value wins, with a count: the same values again count up (three: no longer on trial); a correction replaces them and counts from one", async () => {
  const f = await setup();
  await f.mode("on");
  await f.save(await f.read([readLine()]), [savedLine()]);
  const second = await f.read([readLine()]);
  await f.save(second, [savedLine()]);
  assert.equal((await f.entry())[0]!.fill?.count, 2, "the fill was kept: one more confirmation");
  await f.save(await f.read([readLine()]), [savedLine()]);
  const fourth = await f.read([readLine()]);
  assert.equal(fourth.order.lines[0]!.history?.count, 3);
  assert.equal(fourth.order.lines[0]!.history?.trial, undefined, "three confirmations: the quiet mark");
  // the office corrects the die and the price on the draft: those become the index, counted once
  const fixed = await f.save(fourth, [savedLine({ unitPrice: "1.95", spec: { die: "D-8000", material: "דופלקס 350" } })]);
  const after = (await f.entry())[0]!;
  assert.deepEqual([after.fill?.count, after.fill?.unitPrice, after.fill?.spec?.die, after.fill?.order], [1, "1.95", "D-8000", fixed.orderCode]);
  const fifth = await f.read([readLine()]);
  assert.deepEqual([fifth.order.lines[0]!.unitPrice, fifth.order.lines[0]!.spec?.die, fifth.order.lines[0]!.history?.trial], ["1.95", "D-8000", true]);
  // the pure rule: other values replace; the same values (price written another way) count up
  const prev = nextFill(null, { unitPrice: "1,000.50" }, { order: "A", at: "" })!;
  assert.equal(nextFill(prev, { unitPrice: "1000.5" }, { order: "B", at: "" })!.count, 2);
  assert.equal(nextFill(prev, { unitPrice: "999" }, { order: "C", at: "" })!.count, 1);
  assert.equal(nextFill(prev, { unitPrice: "1000.5" }, { order: "D", at: "" }, false)!.count, 1, "another item: from one");
});

test("the audit keeps the index apart: its own row per filled field says whether the office kept it, and the reader is not credited with it", async () => {
  const f = await setup();
  await f.mode("on");
  await f.save(await f.read([readLine()]), [savedLine()]);
  const draft = await f.read([readLine()]);
  // the office keeps the price and the details, changes the die
  const made = await f.save(draft, [savedLine({ spec: { die: "D-1234", material: "דופלקס 350" } })]);
  const rows = (await f.audit(made.orderCode, "index")).map((r) => [r.line_no, r.field, r.outcome, r.read_value, r.saved_value]);
  assert.deepEqual(rows, [
    [1, "details", "same", "הדפסה לפי סקיצה 3", "הדפסה לפי סקיצה 3"],
    [1, "spec:die", "changed", "D-7781", "D-1234"],
    [1, "spec:material", "same", "דופלקס 350", "דופלקס 350"],
    [1, "unitPrice", "same", "1.85", "1.85"],
  ]);
  const reader = (await f.audit(made.orderCode, "ai")).find((r) => r.line_no === 1 && r.field === "unitPrice")!;
  assert.deepEqual([reader.outcome, reader.read_value], ["filled", ""], "the reader gave no price: the office (through the index) filled it");
  // withoutMemory takes the index's values off, so every reader is measured on its own read
  const plain = withoutMemory(draft.order).lines[0]!;
  assert.deepEqual([plain.itemCode, plain.unitPrice, plain.details, plain.spec], [THEIRS, "", "", undefined]);
  // against an order already opened, the document is what it says: a price from history is not a change the customer asked for
  const asSent = withoutHistory(draft.order).lines[0]!;
  assert.deepEqual([asSent.itemCode, asSent.unitPrice, asSent.spec], [OURS, "", undefined], "the memory's item code stays, the index's values go");
  assert.match(readFileSync("src/lib/mes/mail/order-update.server.ts", "utf8"), /withoutAux\(plantId, withoutHistory\(order\)\.lines\)/);
});

test("shadow changes nothing: what the index would fill is recorded on the read, and audited under 'index-shadow'", async () => {
  const f = await setup();
  await f.save(await f.read([readLine()]), [savedLine()]);
  await f.mode("shadow");
  const draft = await f.read([readLine()]);
  const l = draft.order.lines[0]!;
  assert.deepEqual([l.itemCode, l.unitPrice, l.history], [THEIRS, "", undefined], "the line is as read");
  assert.deepEqual(draft.order.historyShadow?.map((h) => [h.line, h.fields, h.unitPrice]), [[0, ["die", "material", "details", "unitPrice"], "1.85"]]);
  const made = await f.save(draft, [savedLine({ unitPrice: "1.90" })]);
  assert.deepEqual((await f.audit(made.orderCode, "index-shadow")).filter((r) => r.field === "unitPrice").map((r) => [r.outcome, r.read_value, r.saved_value]), [["changed", "1.85", "1.9"]]);
  assert.deepEqual(await f.audit(made.orderCode, "index"), []);
  // off: the same object back
  const entries: MemoryEntry[] = [{ kind: "code", key: "X", itemCode: OURS, seen: 1, hits: 0, contradicted: 0, fill: { unitPrice: "1", count: 1 } }];
  assert.equal(applyItemMemory(draft.order, entries, "off"), draft.order);
});

test("index first, AI last: a file read with every line but no prices, whose sum is off only for that, is completed from the index with no model; nothing else is", async () => {
  const f = await setup();
  await f.mode("on");
  await f.save(await f.read([readLine()]), [savedLine()]);
  const textRead = (over: Partial<PulledOrder> = {}): PulledOrder =>
    ({
      ...pullPurchaseOrder(""),
      customer: CUSTOMER,
      orderNo: "IX-TXT-1",
      lines: [{ itemCode: THEIRS, barcode: "", description: DESC, qty: "2000", unitPrice: "", due: "", details: "" }],
      docTotals: { total: 3700 },
      totalsCheck: { ok: false, linesTotal: 0, docTotal: 3700, note: "" },
      linesCheck: { ok: true, found: 1, expected: 1, by: "rows", note: "" },
      readBy: { source: "text", template: "", checks: [], confidence: 0.6 },
      ...over,
    }) as unknown as PulledOrder;
  const done = await completedByIndex(f.plantId, textRead(), "");
  assert.ok(done, "2000 × 1.85 = 3700: the sum now matches the document");
  assert.equal(done!.lines[0]!.unitPrice, "1.85");
  assert.ok(done!.lines[0]!.history?.fields.includes("unitPrice"), "the price is marked from history");
  assert.equal(done!.totalsCheck?.ok, true);
  assert.ok(done!.layoutNotes?.includes(INDEX_DONE), "the office is told");
  assert.equal(done!.indexStats?.aiSkipped, true);
  assert.equal(await completedByIndex(f.plantId, textRead({ docTotals: { total: 9999 } }), ""), null, "the index price does not close the gap: the AI reads it");
  assert.equal(await completedByIndex(f.plantId, textRead({ linesCheck: { ok: false, found: 1, expected: 2, by: "rows", note: "" } } as never), ""), null, "a line is missing: the AI reads it");
  await f.mode("shadow");
  assert.equal(await completedByIndex(f.plantId, textRead(), ""), null, "only when the index is on");
  // both file branches of the read try the index before the AI
  const src = readFileSync("src/lib/mes/order-read.server.ts", "utf8");
  assert.equal(src.match(/await completedByIndex\(plantId, done\.pulled, quick\.body\)/g)?.length, 2);
});

async function readOnce(plantId: string, bytes: Buffer, name = "upload.pdf"): Promise<{ done: Extract<ReadEvent, { type: "done" }> | null; calls: number }> {
  const events: ReadEvent[] = [];
  aiCalls = 0;
  await readOrderEvents(plantId, { bytes, mime: "application/pdf", name }, (e) => events.push(e), new AbortController().signal, { reuse: true });
  return { done: (events.find((e) => e.type === "done") as Extract<ReadEvent, { type: "done" }> | undefined) ?? null, calls: aiCalls };
}

test("a file dropped on the order screen goes the mail's way: the index fills it and marks it, the read says how many lines came from where, the intake log has one line, and saving it teaches the index", async () => {
  // the fixture is a real customer document (the Custa template reads it), with its price, details and the customer's die note
  const customer = 'לקוח א בע"מ';
  const f = await setup("מפעל אינדקס קובץ", customer);
  await f.mode("on");
  // the office saved this item before, from a mail
  await f.save(await f.read([{ itemCode: "67066002", description: "", qty: "5", unitPrice: "" }]), [{ itemCode: "67066002", description: "קרטון", qty: 5, unitPrice: "757", details: "", spec: { die: "D-660" } }]);
  const bytes = fs.readFileSync("_test/fixtures/po-660080.pdf");
  readerReply = JSON.stringify({ customer, taxId: "", orderNo: "660080", lines: [{ itemCode: "67066002", productName: "", details: "", qty: "2", unitPrice: "", lineTotal: "" }], text: "" });
  try {
    const got = await readOnce(f.plantId, bytes);
    assert.ok(got.done, "read");
    const line = got.done!.pulled.lines.find((l) => l.itemCode === "67066002")!;
    assert.deepEqual([line.unitPrice, line.spec?.die, line.history?.fields], ["1.865999", "D-660", ["die"]], "the drop is filled from the index, as a mail is: only the die the document left empty; its own price stays");
    const n = got.done!.pulled.lines.length;
    assert.deepEqual(got.done!.pulled.indexStats, { lines: n, fromIndex: 1, fromReader: n - 1, ai: got.done!.pulled.readBy?.source === "ai" });
    const log = (await raw(`select detail from mail_events where plant_id = $1 and action = 'index'`, [f.plantId])) as { detail: string }[];
    assert.equal(log.length, 1);
    assert.match(log[0]!.detail, /^אינדקס: 1 מתוך \d+ שורות מההיסטוריה/);
    // the screen keeps the read and saves with its id: the index learns from it (the same values again — one more confirmation)
    const readId = await saveOrderRead(f.plantId, f.owner, got.done!.pulled, "upload.pdf");
    assert.ok(readId);
    const made = await f.save({ readId, orderNo: "660080" }, [{ itemCode: "67066002", description: "קשמיר מארז לה דיוה", qty: 2757, unitPrice: "757", details: "", spec: { die: "D-660" } }]);
    const entries = await f.entry();
    assert.equal(entries.find((e) => e.match_key === "67066002")!.fill?.count, 2, "the office kept die and price as before: one more confirmation");
    assert.equal(entries.find((e) => e.match_key !== "67066002")?.fill?.count, 1, "the customer's own code on the document is a new key, learned once");
    assert.deepEqual((await f.audit(made.orderCode, "index")).map((r) => [r.field, r.outcome]), [["spec:die", "same"]]);
  } finally {
    readerReply = "";
  }
});

/** A text PDF the general reader reads with no model. `title` changes the bytes (metadata) and not the text */
async function pdf(title: string): Promise<Buffer> {
  const { PDFDocument, StandardFonts } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  ["Purchase Order No. 31348", "NIS 436.00 NIS 0.087205/08/265,000", "BOX MODEL 7", "Delivery to the main warehouse, gate 2"].forEach((l, i) => page.drawText(l, { x: 40, y: 800 - i * 18, size: 11, font }));
  return Buffer.from(await doc.save());
}

test("the same document in other bytes (rebuilt by the customer's ERP, or saved again) dropped on the screen comes back from the earlier read: the drop's dedupe now matches the text too, as the mail's does", async () => {
  const f = await setup("מפעל אינדקס מסמך");
  const first = await readOnce(f.plantId, await pdf("first"));
  assert.ok(first.done);
  assert.match(String(first.done!.pulled.fileTextSha), /^[0-9a-f]{64}$/, "the read carries the document's key");
  assert.ok(await saveOrderRead(f.plantId, f.owner, first.done!.pulled, "upload.pdf"));
  const rebuilt = await readOnce(f.plantId, await pdf("second send"), "again.pdf");
  assert.notEqual(rebuilt.done!.pulled.fileSha256, first.done!.pulled.fileSha256, "other bytes");
  assert.ok(rebuilt.done!.pulled.layoutNotes?.some((n) => /כבר נקרא/.test(n)), "the earlier read, with the note");
  assert.equal(rebuilt.calls, 0);
  // a mail from before the reads carried the key: the mail's own print names the file, its proposal holds the read
  const g = await setup("מפעל אינדקס מסמך מייל");
  const bytes = await pdf("mail");
  const { textKey } = await import("@/lib/mes/mail/fingerprint");
  const textSha = textKey("Purchase Order No. 31348\nNIS 436.00 NIS 0.087205/08/265,000\nBOX MODEL 7\nDelivery to the main warehouse, gate 2");
  const order = { ...pullPurchaseOrder(""), customer: "לקוח מייל", orderNo: "31348", lines: [{ itemCode: "BOX MODEL 7", barcode: "", description: "", qty: "5000", unitPrice: "0.0872", due: "", details: "" }] };
  const mid = crypto.randomUUID();
  await raw(`insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, attachments) values ($1, $2, $3, $4, $4, 'user123@example.com', 'הזמנה', '', 'processed', $5)`, [mid, g.plantId, `box-${g.plantId}`, `g-${mid}`, JSON.stringify([{ name: "PO-31348.pdf", contentType: "application/pdf", size: 1, sha256: "0".repeat(64), textSha }])]);
  await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', 'הזמנה', $4, 'pending')`, [crypto.randomUUID(), g.plantId, mid, JSON.stringify({ order, file: "PO-31348.pdf" })]);
  const fromMail = await readOnce(g.plantId, bytes);
  assert.equal(fromMail.done!.pulled.customer, "לקוח מייל");
  assert.ok(fromMail.done!.pulled.layoutNotes?.some((n) => /כבר הגיע במייל.*ממתין במסך האישורים/.test(n)));
});

test("before migration 0321 ran (no fill column): the memory still fills our item code, saving works, and nothing is filled from history", async () => {
  const f = await setup("מפעל אינדקס לפני");
  await f.mode("on");
  await raw(`alter table customer_item_memory rename column fill to fill_gone`);
  try {
    await f.save(await f.read([readLine()]), [savedLine()]);
    const next = await f.read([readLine()]);
    assert.equal(next.order.lines[0]!.itemCode, OURS, "the item memory works as before");
    assert.deepEqual([next.order.lines[0]!.unitPrice, next.order.lines[0]!.history], ["", undefined]);
    assert.ok((await f.save(next, [savedLine()])).orderCode, "the order is saved");
  } finally {
    await raw(`alter table customer_item_memory rename column fill_gone to fill`);
  }
  const ddl = readFileSync("migrations/0321_customer_item_index.sql", "utf8");
  assert.match(ddl, /add column if not exists fill jsonb/);
  assert.doesNotMatch(ddl, /drop\s+(table|column)|delete\s+from|truncate|alter\s+column/i, "additive only");
});
