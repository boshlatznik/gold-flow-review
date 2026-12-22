// The customer's item memory (INTAKE-C part 1, docs/specs/intake-learning-build.md §5). The customer writes their own item code (or only a
// description) and the office saves OUR item code: from that first save the memory fills it, on trial and marked strongly. Three saves
// that keep it establish it; a correction on trial replaces it at once; an established entry is flagged by one correction and stopped
// by a second. Off by default; shadow records and changes nothing; on fills and marks. Never quantity or price.
// All data here is made up (customer, codes, numbers); dates are relative to today.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { fieldAudit } from "@/lib/mes/order-audit.server";
import { itemMemoryMode, withItemMemory } from "@/lib/mes/mail/item-memory.server";
import type { PulledOrder } from "@/lib/mes/po-read";
import { applyItemMemory, learnFromSave, pairLines, planFills, withoutMemory, type MemoryEntry } from "@/lib/mes/rules/intake-item-memory";
import { learnAfterSave, learnState } from "@/lib/mes/rules/learn-state";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const anyApi = api as any;
type Mode = "off" | "shadow" | "on";
const memory = (input: { mode?: Mode } = {}) => anyApi.intakeItemMemory(input) as Promise<R<{ mode: Mode; contradicted: { customerCode: string; itemCode: string; contradicted: number }[] }>>;

const day = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

type ReadLine = { itemCode: string; description: string; qty: string; unitPrice: string };
type SaveLine = { itemCode: string; description: string; qty: number; unitPrice: string };
const CUSTOMER = "לקוח זיכרון";

async function setup(name = "מפעל זיכרון") {
  const owner = `im-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: name })) as { plantId: string };
  const office = `im-o-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'משרד', $2, true)`, [office, `${office}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, can_approve_mail) values ($1, $2, 'משרד', 'manager', 'admin', true)`, [office, p.plantId]);
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, $3)`, [crypto.randomUUID(), p.plantId, CUSTOMER]);
  const boxId = `box-${p.plantId}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, source) values ($1, $2, 'gmail', 'orders@gmail.test', 'gmail')`, [boxId, p.plantId]);
  let n = 0;
  /** what the mail pull does: the read, the memory by the plant's mode, and the proposal with that read */
  const read = async (lines: ReadLine[]): Promise<{ id: string; orderNo: string; order: PulledOrder }> => {
    n += 1;
    const orderNo = `IM-${p.plantId.slice(0, 6)}-${n}`;
    const base = { customer: CUSTOMER, taxId: "", orderNo, openedOn: "", dueDate: day(30), lines: lines.map((l) => ({ ...l, barcode: "", due: day(30), details: "" })), readBy: { source: "ai", template: "", checks: [], confidence: 0.8 } } as unknown as PulledOrder;
    const order = await withItemMemory(p.plantId, base);
    const mid = crypto.randomUUID();
    const id = crypto.randomUUID();
    await raw(`insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, attachments) values ($1, $2, $3, $4, $4, 'user159@example.com', $5, 'מצורפת', 'processed', '[]')`, [mid, p.plantId, boxId, `g-${mid}`, `הזמנה ${orderNo}`]);
    await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', 'הזמנה מהמייל', $4, 'pending')`, [id, p.plantId, mid, JSON.stringify({ order })]);
    return { id, orderNo, order };
  };
  /** the office saves the order from the proposal's screen */
  const save = async (from: { id: string; orderNo: string }, lines: SaveLine[]) =>
    must(await api.createPurchaseOrder({ customer: CUSTOMER, orderNo: from.orderNo, dueDate: day(30), spec: {}, lines, registerCustomer: false, mailProposalId: from.id } as never)) as { orderCode: string };
  const entries = async () =>
    (await raw(`select match_kind, match_key, item_code, seen, hits, contradicted from customer_item_memory where plant_id = $1 order by match_kind, match_key`, [p.plantId])) as { match_kind: string; match_key: string; item_code: string; seen: number; hits: number; contradicted: number }[];
  const audit = async (orderCode: string, reader: string) =>
    (await raw(`select line_no, field, outcome, read_value, saved_value, reader from order_field_audit where plant_id = $1 and order_code = $2 and reader = $3 order by line_no, field`, [p.plantId, orderCode, reader])) as { line_no: number; field: string; outcome: string; read_value: string; saved_value: string }[];
  /** the office saves the customer's code as ours, n orders in a row, with the switch as it is */
  const teach = async (n: number, theirs: string, ours: string) => {
    for (let i = 1; i <= n; i += 1) await save(await read([{ itemCode: theirs, description: "קופסת קרטון לבנה 20x30", qty: String(i * 100), unitPrice: "2.5" }]), [{ itemCode: ours, description: "קופסת קרטון לבנה 20x30", qty: i * 100, unitPrice: "2.5" }]);
  };
  return { plantId: p.plantId, owner, office, read, save, entries, audit, teach };
}

/** the customer's code, and ours */
const THEIRS = "CUST-77100";
const OURS = "GL-00100";
const line = (itemCode: string, qty = "1000", description = "קופסת קרטון לבנה 20x30"): ReadLine => ({ itemCode, description, qty, unitPrice: "2.5" });
const saved = (itemCode: string, qty = 1000, description = "קופסת קרטון לבנה 20x30"): SaveLine => ({ itemCode, description, qty, unitPrice: "2.5" });

test("off by default; only the owner sees or moves the switch; with it off the memory is built from what the office saves, and nothing is filled", async () => {
  const f = await setup();
  assert.equal(must(await memory()).mode, "off");
  assert.equal(await itemMemoryMode(f.plantId), "off");
  const a = await f.read([line(THEIRS)]);
  await f.save(a, [saved(OURS)]);
  const b = await f.read([line(THEIRS)]);
  await f.save(b, [saved(OURS)]);
  const byCode = (await f.entries()).find((e) => e.match_kind === "code")!;
  assert.deepEqual([byCode.item_code, byCode.seen, byCode.hits, byCode.contradicted], [OURS, 2, 1, 0], "two saves by a person; the second kept what the first taught: one hit, counted also while the switch is off");
  const c = await f.read([line(THEIRS)]);
  assert.equal(c.order.lines[0]!.itemCode, THEIRS, "off: the read is not touched");
  assert.equal(c.order.lines[0]!.memory, undefined);
  assert.equal(c.order.memoryShadow, undefined);
  asUser(f.office);
  assert.equal((await memory()).ok, false, "a manager cannot read the switch");
  assert.equal((await memory({ mode: "on" })).ok, false, "a manager cannot turn it on");
  asUser(f.owner);
  assert.equal(await itemMemoryMode(f.plantId), "off");
});

test("on: the memory fills from the first time the office saved a line, marked as on trial; three saves that keep it establish it (a quiet mark); quantity, price and description stay as read; a line with no code is filled by its description", async () => {
  const f = await setup();
  assert.equal(must(await memory({ mode: "on" })).mode, "on");
  const a = await f.read([line(THEIRS)]);
  assert.equal(a.order.lines[0]!.itemCode, THEIRS, "nothing is known yet");
  await f.save(a, [saved(OURS)]);
  // the second mail: already filled, on trial, with another quantity and price
  const b = await f.read([{ itemCode: THEIRS, description: "קופסת קרטון לבנה 20x30", qty: "4321", unitPrice: "9.99" }]);
  const l = b.order.lines[0]!;
  assert.equal(l.itemCode, OURS, "filled after one saved line");
  assert.deepEqual(l.memory, { was: THEIRS, by: "code", trial: true }, "marked as on trial, with what the reader gave");
  assert.deepEqual([l.qty, l.unitPrice, l.description], ["4321", "9.99", "קופסת קרטון לבנה 20x30"], "quantity, price and description are what was read");
  await f.save(b, [saved(OURS, 4321)]);
  const hits = async () => (await f.entries()).find((e) => e.match_kind === "code")!.hits;
  assert.equal(await hits(), 1, "kept on save: a hit");
  const c = await f.read([line(THEIRS, "300")]);
  assert.equal(c.order.lines[0]!.memory?.trial, true);
  await f.save(c, [saved(OURS, 300)]);
  const d = await f.read([line(THEIRS, "400")]);
  assert.equal(d.order.lines[0]!.memory?.trial, true, "two hits: still on trial");
  await f.save(d, [saved(OURS, 400)]);
  assert.equal(await hits(), 3);
  const e = await f.read([line(THEIRS, "500")]);
  assert.deepEqual(e.order.lines[0]!.memory, { was: THEIRS, by: "code" }, "three hits: established, the quiet mark");
  assert.equal((await f.entries()).find((x) => x.match_kind === "code")!.seen, 1, "the memory's own fills are hits, not new sightings by a person");
  // no code at all, the same description: filled by the description
  const g = await f.read([{ itemCode: "", description: "קופסת קרטון לבנה 20x30", qty: "10", unitPrice: "" }]);
  assert.equal(g.order.lines[0]!.itemCode, OURS);
  assert.equal(g.order.lines[0]!.memory?.by, "desc");
  // INTAKE-E step 3 (the index): a price the document left empty comes from the last saved order of this item, marked "from history"
  assert.deepEqual([g.order.lines[0]!.qty, g.order.lines[0]!.unitPrice], ["10", "2.5"], "the quantity stays as read; the empty price is filled from history");
  assert.deepEqual(g.order.lines[0]!.history?.fields, ["unitPrice"], "and marked");
  // a description nobody saw, and no code: nothing to fill
  const h = await f.read([{ itemCode: "—", description: "שקית נייר חומה עם ידית", qty: "10", unitPrice: "" }]);
  assert.equal(h.order.lines[0]!.itemCode, "—");
});

test("on: the audit keeps the reader and the memory apart — the reader's row says what it read, the memory's own row says whether its value was kept; a fill nobody changed is not a new sighting", async () => {
  const f = await setup();
  for (const qty of [100, 200]) await f.save(await f.read([line(THEIRS, String(qty))]), [saved(OURS, qty)]);
  must(await memory({ mode: "on" }));
  const c = await f.read([line(THEIRS, "300")]);
  assert.equal(c.order.lines[0]!.itemCode, OURS);
  const made = await f.save(c, [saved(OURS, 300)]);
  const mine = await f.audit(made.orderCode, "memory");
  assert.deepEqual(mine.map((r) => [r.line_no, r.field, r.outcome, r.read_value, r.saved_value]), [[1, "itemCode", "same", OURS, OURS]]);
  const readers = (await f.audit(made.orderCode, "ai")).find((r) => r.line_no === 1 && r.field === "itemCode")!;
  assert.deepEqual([readers.outcome, readers.read_value, readers.saved_value], ["changed", THEIRS, OURS], "the reader is not credited with the memory's value");
  assert.equal((await f.entries()).find((e) => e.match_kind === "code")!.seen, 2, "the memory does not confirm itself");
  // the report by reader: the order is counted once, the memory is a reader of its own
  const report = await fieldAudit(f.plantId, 30);
  assert.equal(report.orders, 3, "three orders, not four");
  const mem = report.readers.find((r) => r.reader === "memory")!;
  assert.deepEqual([mem.orders, mem.same, mem.changed], [1, 1, 0]);
  const item = report.fields.find((x) => x.field === "itemCode")!;
  assert.deepEqual([item.same, item.changed], [0, 3], "the field's own tally is the document reader's only");
});

test("shadow changes nothing: the read is as the reader gave it, the would-be fill is recorded with it, and the save audits it under 'memory-shadow'", async () => {
  const f = await setup();
  for (const qty of [100, 200]) await f.save(await f.read([line(THEIRS, String(qty))]), [saved(OURS, qty)]);
  assert.equal(must(await memory({ mode: "shadow" })).mode, "shadow");
  const c = await f.read([line(THEIRS, "300")]);
  assert.equal(c.order.lines[0]!.itemCode, THEIRS, "the line is not changed");
  assert.equal(c.order.lines[0]!.memory, undefined);
  assert.deepEqual(c.order.memoryShadow, [{ line: 0, was: THEIRS, itemCode: OURS, by: "code", trial: true }]);
  const made = await f.save(c, [saved(OURS, 300)]);
  assert.deepEqual((await f.audit(made.orderCode, "memory-shadow")).map((r) => [r.line_no, r.field, r.outcome, r.read_value]), [[1, "itemCode", "same", OURS]]);
  assert.deepEqual(await f.audit(made.orderCode, "memory"), [], "nothing was filled");
  // the office typed it: a person's sighting, and a hit for the entry that would have filled it
  const counted = (await f.entries()).find((e) => e.match_kind === "code")!;
  assert.deepEqual([counted.seen, counted.hits], [3, 2]);
  // a miss in shadow: the office saved another item for a value still on trial — the entry is replaced, and the audit row says "changed"
  const d = await f.read([line(THEIRS, "400")]);
  const other = await f.save(d, [saved("GL-00555", 400)]);
  assert.deepEqual((await f.audit(other.orderCode, "memory-shadow")).map((r) => [r.outcome, r.read_value, r.saved_value]), [["changed", OURS, "GL-00555"]]);
  const after = (await f.entries()).find((e) => e.match_kind === "code")!;
  assert.deepEqual([after.item_code, after.seen, after.hits, after.contradicted], ["GL-00555", 1, 0, 0]);
});

test("an established entry the office corrects: the first correction flags it and it still fills, the second stops it", async () => {
  const f = await setup();
  // four saves by the office: the first teaches, the next three keep it — established
  await f.teach(4, THEIRS, OURS);
  let entry = (await f.entries()).find((e) => e.match_kind === "code")!;
  assert.deepEqual([entry.seen, entry.hits, entry.contradicted], [4, 3, 0]);
  must(await memory({ mode: "on" }));
  const OTHER = "GL-00999";
  const c = await f.read([line(THEIRS, "300")]);
  assert.deepEqual(c.order.lines[0]!.memory, { was: THEIRS, by: "code" }, "established");
  const first = await f.save(c, [saved(OTHER, 300)]);
  assert.deepEqual((await f.audit(first.orderCode, "memory")).map((r) => [r.outcome, r.read_value, r.saved_value]), [["changed", OURS, OTHER]]);
  entry = (await f.entries()).find((e) => e.match_kind === "code")!;
  assert.deepEqual([entry.item_code, entry.contradicted], [OURS, 1], "flagged; it keeps its item");
  assert.deepEqual(must(await memory()).contradicted.map((e) => [e.customerCode, e.itemCode, e.contradicted]).filter((e) => e[0] === THEIRS), [[THEIRS, OURS, 1]], "the owner sees the flagged entry");
  const d = await f.read([line(THEIRS, "400")]);
  assert.equal(d.order.lines[0]!.itemCode, OURS, "a flagged entry is still used");
  await f.save(d, [saved(OTHER, 400)]);
  entry = (await f.entries()).find((e) => e.match_kind === "code")!;
  assert.equal(entry.contradicted, 2);
  const e = await f.read([line(THEIRS, "500", "קופסה אחרת לגמרי עם חלון")]);
  assert.equal(e.order.lines[0]!.itemCode, THEIRS, "stopped: not used any more");
  assert.equal(e.order.lines[0]!.memory, undefined);
  // and it stays stopped whatever is saved next
  await f.save(e, [saved(OURS, 500, "קופסה אחרת לגמרי עם חלון")]);
  entry = (await f.entries()).find((x) => x.match_kind === "code")!;
  assert.deepEqual([entry.item_code, entry.contradicted], [OURS, 2]);
});

test("a correction on trial replaces the entry at once with what the office saved; an entry that says 'the same code' never fills", async () => {
  const f = await setup();
  must(await memory({ mode: "on" }));
  await f.save(await f.read([line(THEIRS, "100")]), [saved("GL-00001", 100)]);
  const b = await f.read([line(THEIRS, "200")]);
  assert.deepEqual([b.order.lines[0]!.itemCode, b.order.lines[0]!.memory?.trial], ["GL-00001", true]);
  const made = await f.save(b, [saved("GL-00002", 200)]);
  assert.deepEqual((await f.audit(made.orderCode, "memory")).map((r) => [r.outcome, r.read_value, r.saved_value]), [["changed", "GL-00001", "GL-00002"]], "the miss is on record");
  let entry = (await f.entries()).find((e) => e.match_kind === "code")!;
  assert.deepEqual([entry.item_code, entry.seen, entry.hits, entry.contradicted], ["GL-00002", 1, 0, 0], "replaced, not flagged");
  const c = await f.read([line(THEIRS, "300")]);
  assert.deepEqual([c.order.lines[0]!.itemCode, c.order.lines[0]!.memory?.trial], ["GL-00002", true], "the next mail already carries the correction");
  // a code the office keeps as it is
  const KEPT = "KEEP-55501";
  for (const qty of [10, 20]) await f.save(await f.read([line(KEPT, String(qty), "תווית מדבקה עגולה 50 ממ")]), [saved(KEPT, qty, "תווית מדבקה עגולה 50 ממ")]);
  const again = await f.read([line(KEPT, "30", "תווית מדבקה עגולה 50 ממ")]);
  assert.equal(again.order.lines[0]!.memory, undefined, "nothing to replace");
  entry = (await f.entries()).find((e) => e.match_key.includes("keep"))!;
  assert.deepEqual([entry.item_code, entry.seen], [KEPT, 2]);
});

test("plants are isolated: the same customer name and code in another plant fills nothing there, and the other plant's switch is its own", async () => {
  const a = await setup("מפעל זיכרון א");
  await a.teach(1, THEIRS, OURS);
  must(await memory({ mode: "on" }));
  assert.equal((await a.read([line(THEIRS, "300")])).order.lines[0]!.itemCode, OURS);
  const b = await setup("מפעל זיכרון ב");
  assert.equal(must(await memory()).mode, "off", "the other plant's switch is off");
  must(await memory({ mode: "on" }));
  assert.equal((await b.read([line(THEIRS, "300")])).order.lines[0]!.itemCode, THEIRS, "plant B knows nothing");
  assert.deepEqual(await b.entries(), []);
  assert.equal(await itemMemoryMode(a.plantId), "on");
  asUser(a.owner);
  assert.equal((await a.entries()).length > 0, true);
});

test("the rule itself (no database): only the item code is written; off returns the same object; pairs are only the sure ones; a stopped entry is never used; the four states", () => {
  assert.deepEqual([learnState(0, 0), learnState(2, 0), learnState(3, 0), learnState(3, 1), learnState(9, 2)], ["trial", "trial", "established", "flagged", "off"]);
  assert.deepEqual(learnAfterSave(2, 0, true), { hits: 3, misses: 0, replace: false });
  assert.deepEqual(learnAfterSave(2, 0, false), { hits: 0, misses: 0, replace: true }, "a correction on trial: replace");
  assert.deepEqual(learnAfterSave(3, 0, false), { hits: 3, misses: 1, replace: false }, "a correction when established: a miss");
  assert.deepEqual(learnAfterSave(5, 2, true), { hits: 5, misses: 2, replace: false }, "off stays off");
  const entries: MemoryEntry[] = [
    { kind: "code", key: "cust77100", itemCode: OURS, seen: 4, hits: 3, contradicted: 0 },
    { kind: "code", key: "cust88200", itemCode: "GL-00200", seen: 1, hits: 0, contradicted: 0 },
    { kind: "code", key: "cust99300", itemCode: "GL-00300", seen: 5, hits: 5, contradicted: 2 },
  ];
  const order = {
    customer: CUSTOMER,
    orderNo: "X-1",
    lines: [
      { itemCode: THEIRS, barcode: "729", description: "קופסה", qty: "100", unitPrice: "1.5", due: "2030-01-01", details: "פרטים", lineTotal: "150", spec: { size: "20x30" } },
      { itemCode: "CUST-88200", barcode: "", description: "ב", qty: "5", unitPrice: "2", due: "", details: "" },
      { itemCode: "CUST-99300", barcode: "", description: "ג", qty: "6", unitPrice: "3", due: "", details: "" },
      { itemCode: THEIRS, barcode: "", description: "מבלט", qty: "1", unitPrice: "", due: "", details: "", aux: true },
    ],
  } as unknown as PulledOrder;
  assert.equal(applyItemMemory(order, entries, "off"), order);
  assert.deepEqual(
    planFills(order, entries),
    [
      { line: 0, was: THEIRS, itemCode: OURS, by: "code", trial: false },
      { line: 1, was: "CUST-88200", itemCode: "GL-00200", by: "code", trial: true },
    ],
    "established and on trial fill; stopped and the auxiliary line do not",
  );
  const on = applyItemMemory(order, entries, "on");
  const { itemCode, memory: mark, ...rest } = on.lines[0]!;
  const { itemCode: _was, ...before } = order.lines[0]!;
  assert.equal(itemCode, OURS);
  assert.deepEqual(mark, { was: THEIRS, by: "code" });
  assert.deepEqual(rest, before, "every other field of the line is untouched: quantity, price, total, date, spec");
  assert.deepEqual(on.lines[1]!.memory, { was: "CUST-88200", by: "code", trial: true });
  assert.deepEqual([on.lines[1]!.qty, on.lines[1]!.unitPrice], ["5", "2"]);
  assert.deepEqual(on.lines.slice(2), order.lines.slice(2));
  assert.deepEqual(withoutMemory(on).lines.map((l) => l.itemCode), order.lines.map((l) => l.itemCode));
  const shadow = applyItemMemory(order, entries, "shadow");
  assert.deepEqual(shadow.lines, order.lines);
  assert.equal(shadow.memoryShadow!.length, 2);
  // pairs: the same code, the same description, a quantity that appears once on both sides; two lines with the same quantity are not paired
  const read = [
    { itemCode: "A-1000", description: "קופסה ראשונה גדולה", qty: "10" },
    { itemCode: "", description: "קופסה שנייה קטנה", qty: "20" },
    { itemCode: "C-3000", description: "x", qty: "30" },
    { itemCode: "D-4000", description: "y", qty: "40" },
    { itemCode: "E-5000", description: "z", qty: "40" },
  ] as never;
  const savedLines = [
    { itemCode: "OURS-C", description: "אחר", qty: 30 },
    { itemCode: "OURS-B", description: "קופסה שנייה קטנה", qty: 99 },
    { itemCode: "A-1000", description: "שונה", qty: 7 },
    { itemCode: "OURS-D", description: "אחר 2", qty: 40 },
  ];
  assert.deepEqual(pairLines(read, savedLines), [2, 1, 0, -1]);
  // what a save teaches: a line with no pair teaches nothing
  const learned = learnFromSave({ lines: read }, savedLines, []);
  assert.deepEqual(learned.upserts.map((e) => `${e.kind}:${e.key}→${e.itemCode}`).sort(), ["code:a1000→A-1000", "code:c3000→OURS-C", "desc:קופסהראשונהגדולה→A-1000", "desc:קופסהשנייהקטנה→OURS-B"].sort());
  assert.deepEqual(learned.audit, []);
});

test("the three places that write a mail's order (the Gmail pull, the 365 path and 'read again') pass the read through the memory before the proposal is written", () => {
  const src = (path: string) => readFileSync(path, "utf8");
  assert.match(src("src/lib/mes/mail/gmail.server.ts"), /let order = await withItemMemory\(box\.plant_id, d\.order\);/);
  assert.match(src("src/lib/mes/mail/ingest.ts"), /await withItemMemory\(box\.plant_id, await completeOrder\(/);
  assert.match(src("src/lib/mes/api/mail.ts"), /const order: PulledOrder = await withItemMemory\(member\.plantId, draft\?\.order \?\?/);
  // the save: one line next to the field audit, and the reader's own audit rows are taken from what the reader gave
  assert.match(src("src/lib/mes/api/orders.ts"), /item-memory\.server"\)\)\.rememberFromSave\(member, /);
  assert.match(src("src/lib/mes/order-audit.server.ts"), /auditFields\(withoutMemory\(snap\.read\), saved/);
});

test("before the migration ran (no table): reading a mail and saving an order work exactly as before, and the switch reads 'off'", async () => {
  const f = await setup();
  const a = await f.read([line(THEIRS)]);
  await raw(`alter table customer_item_memory rename to customer_item_memory_gone`);
  await raw(`alter table plants rename column intake_item_memory to intake_item_memory_gone`);
  try {
    assert.equal(await itemMemoryMode(f.plantId), "off");
    assert.equal(must(await memory()).mode, "off");
    const b = await f.read([line(THEIRS, "200")]);
    assert.equal(b.order.lines[0]!.itemCode, THEIRS, "the read comes back as it was");
    const made = await f.save(a, [saved(OURS)]);
    assert.ok(made.orderCode, "the order is saved");
    assert.ok((await f.audit(made.orderCode, "ai")).length > 5, "and the field audit is written as before");
  } finally {
    await raw(`alter table plants rename column intake_item_memory_gone to intake_item_memory`);
    await raw(`alter table customer_item_memory_gone rename to customer_item_memory`);
  }
  // the migration is additive and can run twice
  const ddl = readFileSync("migrations/0309_customer_item_memory.sql", "utf8");
  assert.doesNotMatch(ddl, /drop\s+(table|column)|delete\s+from|truncate|alter\s+column/i);
});
