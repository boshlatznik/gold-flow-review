// Setup import wizard, the writing side (the owner 8.12, gap review 10.12): every customer-card field, delivery sites, the item unit, open jobs
// (WIP) landing as real work orders the floor can open, similar-name duplicates, "import the valid rows" with an errors list, re-running
// after a failure without duplicates (keyed upserts), and one plant never touching another's rows.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { BATCH, type ImportKind, type ImportRecord } from "@/lib/mes/rules/data-import";
import { taxIdOf } from "./import-perf-helper.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant(name = "מפעל אשף") {
  const uid = `dw-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  return { ...must(await api.bootstrap({ plantName: name })), owner: uid };
}

const blank = (kind: ImportKind): ImportRecord => (kind === "customers" ? { name: "" } : kind === "items" ? { description: "" } : kind === "wip" ? { legacyNo: "" } : { dot: "", location: "" });
async function run(kind: ImportKind, list: ImportRecord[], opts: { update?: boolean; dryRun?: boolean; first?: number } = {}) {
  const rows = list.map((rec, i) => ({ n: (opts.first ?? 2) + i, rec: { ...blank(kind), ...rec } }));
  return must(await api.importBatch({ kind, update: Boolean(opts.update), dryRun: Boolean(opts.dryRun), paymentTerms: "שוטף + 30", rows })).outcomes;
}
const status = (o: { status: string }[]) => o.map((x) => x.status);
const count = async (table: string, plantId: string) => Number((await raw(`select count(*)::int as n from ${table} where plant_id = $1`, [plantId]))[0]?.n);

const FULL: ImportRecord = {
  name: "לקוח מלא", taxId: "514000009", customerNo: "C-100", address: "הרצל 1", city: "חיפה", phone: "04-1111111", email: "a@x.test", contact: "דנה",
  paymentTerms: "שוטף + 60", docLang: "אנגלית", foreign: "כן", currency: "usd", incoterms: "fob", hsCode: "4819.10", docsEmails: "a@x.test; b@x.test",
  deliveryMethod: "איסוף עצמי", agentNo: "12", sites: "נמל 3 אשדוד | ביאליק 5 עכו",
};

async function agentMember(plantId: string, hashNo: number) {
  const uid = `dw-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'סוכן', $2, true)`, [uid, `${uid}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, hash_agent_no) values ($1, $2, 'סוכן מכירות', 'manager', 'sales', $3)`, [uid, plantId, hashNo]);
  return uid;
}

test("every customer-card field lands on the card: terms, language, currency, foreign, incoterms, HS, document emails, delivery method, agent by Hashavshevet number, delivery sites", async () => {
  const me = await plant();
  const agent = await agentMember(me.plantId, 12);
  const out = await run("customers", [FULL]);
  assert.deepEqual(status(out), ["added"], out[0]?.reason);
  const c = (await raw(`select * from customers where plant_id = $1 and name = 'לקוח מלא'`, [me.plantId]))[0] as Record<string, unknown>;
  assert.equal(c.payment_terms, "שוטף + 60");
  assert.equal(c.doc_lang, "en");
  assert.equal(c.foreign_customer, true);
  assert.equal(c.currency, "USD");
  assert.equal(c.incoterms, "FOB");
  assert.equal(c.hs_code, "4819.10");
  assert.equal(c.docs_emails, "a@x.test, b@x.test");
  assert.equal(c.default_delivery_method, "pickup");
  assert.equal(Number(c.hash_agent_no), 12);
  assert.equal(c.agent_user_id, agent, "the agent is the employee whose card carries Hashavshevet agent no. 12");
  assert.equal(c.customer_no, "C-100");
  const sites = (await raw(`select address, seq from customer_ship_locations where plant_id = $1 and customer_id = $2 order by seq`, [me.plantId, c.id])) as { address: string; seq: number }[];
  assert.deepEqual(sites.map((s) => s.address), ["הרצל 1, חיפה", "נמל 3 אשדוד", "ביאליק 5 עכו"], "the company address is site 1, the file's extra addresses follow");
});

test("an agent number nobody carries still lands on the card, with no agent user; a bad value is a row error, not a lost field", async () => {
  const me = await plant();
  const out = await run("customers", [
    { ...FULL, name: "ללא סוכן", taxId: taxIdOf(31), customerNo: "C-1", agentNo: "99", docsEmails: "", sites: "" },
    { ...FULL, name: "מייל שגוי", taxId: taxIdOf(32), customerNo: "C-2", docsEmails: "not-a-mail" },
    { ...FULL, name: "אספקה שגויה", taxId: taxIdOf(33), customerNo: "C-3", deliveryMethod: "בטיסה" },
    { ...FULL, name: "סוכן שגוי", taxId: taxIdOf(34), customerNo: "C-4", agentNo: "abc" },
  ]);
  assert.deepEqual(status(out), ["added", "skipped", "skipped", "skipped"]);
  assert.match(out[1]!.reason!, /מיילים לתעודות/);
  const c = (await raw(`select hash_agent_no, agent_user_id from customers where plant_id = $1 and name = 'ללא סוכן'`, [me.plantId]))[0] as Record<string, unknown>;
  assert.equal(Number(c.hash_agent_no), 99);
  assert.equal(c.agent_user_id, null);
  assert.equal(await count("customers", me.plantId), 1, "the three rejected rows left nothing behind");
});

test("sites: re-running the same file adds no site; an update adds only the new ones; more than nine is refused with the row rolled back", async () => {
  const me = await plant();
  await run("customers", [FULL]);
  const before = await count("customer_ship_locations", me.plantId);
  assert.equal(before, 3);
  const again = await run("customers", [FULL], { update: true });
  assert.deepEqual(status(again), ["updated"]);
  assert.equal(await count("customer_ship_locations", me.plantId), before, "same addresses, no new sites");
  const more = await run("customers", [{ ...FULL, sites: "נמל 3, אשדוד | חדש 7 באר שבע" }], { update: true });
  assert.deepEqual(status(more), ["updated"]);
  assert.equal(await count("customer_ship_locations", me.plantId), before + 1, "'נמל 3, אשדוד' is the same place as 'נמל 3 אשדוד'; only the new one is added");
  const many = Array.from({ length: 10 }, (_, i) => `כתובת ${i} עיר`).join(" | ");
  const tooMany = await run("customers", [{ ...FULL, sites: many }], { update: true });
  assert.equal(tooMany[0]!.status, "skipped");
  assert.match(tooMany[0]!.reason!, /עד 9 מקומות אספקה/);
  assert.equal(await count("customer_ship_locations", me.plantId), before + 1, "nothing of the refused row stayed");
});

test("duplicates against the database: the number, the tax id, then the normalized name; a similar name is not created and not updated — a merge is suggested", async () => {
  const me = await plant();
  await run("customers", [{ name: "אקמה בע״מ", taxId: taxIdOf(1), customerNo: "A1", paymentTerms: "שוטף + 30" }]);
  const out = await run("customers", [
    { name: "אחר", customerNo: "A1", paymentTerms: "שוטף + 30" },
    { name: "עוד אחד", taxId: taxIdOf(1), paymentTerms: "שוטף + 30" },
    { name: "אקמה", paymentTerms: "שוטף + 30" },
    { name: "ACME  ", paymentTerms: "שוטף + 30" },
  ]);
  assert.deepEqual(status(out), ["skipped", "skipped", "skipped", "added"]);
  assert.ok(out[0]!.exists && out[1]!.exists);
  assert.equal(out[2]!.similarTo, "אקמה בע״מ");
  assert.match(out[2]!.reason!, /מומלץ לאחד/);
  const upd = await run("customers", [{ name: "אקמה", city: "עכו", paymentTerms: "שוטף + 30" }], { update: true });
  assert.equal(upd[0]!.status, "skipped", "even with update on, a similar name is never written over a card with another name");
  assert.equal(upd[0]!.similarTo, "אקמה בע״מ");
  const city = (await raw(`select city from customers where plant_id = $1 and name = 'אקמה בע״מ'`, [me.plantId]))[0] as { city: string };
  assert.equal(city.city, "");
  // two similar names in the same batch: the second sees the first
  const same = await run("customers", [{ name: "בטא בע״מ", paymentTerms: "שוטף + 30" }, { name: "בטא", paymentTerms: "שוטף + 30" }]);
  assert.deepEqual(status(same), ["added", "skipped"]);
});

test("item unit is stored on create and on update (only when the file has one)", async () => {
  const me = await plant();
  const out = await run("items", [{ code: "U-1", description: "פריט עם יחידה", unit: "ק״ג" }, { code: "U-2", description: "בלי יחידה" }]);
  assert.deepEqual(status(out), ["added", "added"]);
  const unit = async (code: string) => ((await raw(`select unit from items where plant_id = $1 and item_code = $2`, [me.plantId, code]))[0] as { unit: string }).unit;
  assert.equal(await unit("U-1"), "ק״ג");
  assert.equal(await unit("U-2"), "");
  await run("items", [{ code: "U-1", description: "פריט עם יחידה" }, { code: "U-2", description: "בלי יחידה", unit: "גיליון" }], { update: true });
  assert.equal(await unit("U-1"), "ק״ג", "an empty cell never blanks the unit");
  assert.equal(await unit("U-2"), "גיליון");
  const long = await run("items", [{ code: "U-3", description: "x", unit: "x".repeat(21) }]);
  assert.equal(long[0]!.status, "skipped");
});

const JOB = (n: number, extra: ImportRecord = {}): ImportRecord => ({
  legacyNo: String(190000 + n), customer: "לקוח עבודות", item: `פריט ${n}`, qty: "12,500", dueDate: "46364", station: "שטאנץ", orderNo: `PO-${n}`, details: "הערה", ...extra,
});

test("open jobs land as real released work orders: old number kept, route from the current station to shipping, the floor opens them", async () => {
  const me = await plant();
  await run("customers", [{ name: "לקוח עבודות", taxId: taxIdOf(5), paymentTerms: "שוטף + 30" }]);
  await run("items", [{ code: "ITM-7", description: "קרטון מיוחד", customer: "לקוח עבודות" }]);
  const out = await run("wip", [JOB(1), JOB(2, { item: "ITM-7", station: "print", qty: "1.200" }), JOB(3, { station: "ship" }), JOB(4, { item: "קרטון מיוחד", dueDate: "08/12/2026" })]);
  assert.deepEqual(status(out), ["added", "added", "added", "added"], out.map((o) => o.reason).join("|"));
  const wo = async (legacy: string) =>
    (await raw(
      `select w.id, w.wo_no, w.status, w.qty, w.legacy_no, w.legacy_sync, o.customer, o.item_code, o.description, o.qty_ordered, o.due_date::text as due, o.order_no, o.lot,
              (select string_agg(s.center_id || ':' || s.status, ',' order by s.seq) from route_steps s where s.work_order_id = w.id) as route
       from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and w.legacy_no = $2`,
      [me.plantId, legacy],
    ))[0] as Record<string, unknown>;
  const one = await wo("190001");
  assert.equal(one.wo_no, "190001", "the old number is free, so it is the number here too");
  assert.equal(one.status, "released");
  assert.equal(Number(one.qty), 12500, "'12,500' is twelve and a half thousand");
  assert.equal(one.due, "2026-12-08", "an Excel serial date");
  assert.equal(one.route, "die:active,ship:pending");
  assert.equal(one.legacy_sync, false, "not owned by the old-system sync");
  assert.equal(one.order_no, "PO-1");
  assert.equal(one.lot, "הערה");
  const two = await wo("190002");
  assert.equal(two.item_code, "ITM-7");
  assert.equal(two.description, "קרטון מיוחד", "matched by item code");
  assert.equal(Number(two.qty), 1200);
  assert.equal(two.route, "print:active,ship:pending");
  assert.equal((await wo("190003")).route, "ship:active");
  const four = await wo("190004");
  assert.equal(four.item_code, "ITM-7", "matched by description at the same customer");
  assert.equal(four.due, "2026-12-08");
  // the floor: the station screen opens the job at its station
  const view = must(await api.getStation(String(one.id)));
  assert.equal(view.wo.woNo, "190001");
  assert.equal(view.wo.steps.find((s) => s.status === "active")?.centerId, "die");
  const queued = must(await api.listQueue("die")).find((r) => r.id === String(one.id));
  assert.equal(queued?.qty, 12500, "it stands in the die-cutting queue with its quantity");
  assert.ok(!must(await api.listQueue("print")).some((r) => r.id === String(one.id)), "and not in the print queue");
  const hist = await raw(`select kind, summary from movements where work_order_id = $1`, [one.id]);
  assert.equal(hist.length, 1);
  assert.match(String((hist[0] as { summary: string }).summary), /יובאה מהמערכת הקודמת/);
  // the counter moved past the old numbers, so the next new job cannot collide
  const next = Number((await raw(`select next_job from plant_counters where plant_id = $1`, [me.plantId]))[0]?.next_job);
  assert.ok(next > 190004, `next_job ${next}`);
});

test("an old number that is taken here: the job gets the next number and keeps the old one in legacy_no", async () => {
  const me = await plant();
  await run("customers", [{ name: "לקוח עבודות", taxId: taxIdOf(6), paymentTerms: "שוטף + 30" }]);
  await raw(`update plant_counters set next_job = 241109 where plant_id = $1`, [me.plantId]);
  const taken = (await raw(`select wo_no from work_orders where plant_id = $1 order by wo_no limit 1`, [me.plantId]))[0] as { wo_no: string };
  const out = await run("wip", [JOB(1, { legacyNo: taken.wo_no })]);
  assert.deepEqual(status(out), ["added"], out[0]?.reason);
  const w = (await raw(`select wo_no, legacy_no from work_orders where plant_id = $1 and legacy_no = $2`, [me.plantId, taken.wo_no]))[0] as { wo_no: string; legacy_no: string };
  assert.notEqual(w.wo_no, taken.wo_no);
  assert.equal(w.legacy_no, taken.wo_no);
});

test("import the valid rows, list the others: unknown customer / station / bad quantity are row errors with reasons, the rest land", async () => {
  const me = await plant();
  await run("customers", [{ name: "לקוח עבודות", taxId: taxIdOf(7), paymentTerms: "שוטף + 30" }]);
  const base = await count("work_orders", me.plantId);
  const out = await run("wip", [
    JOB(1),
    JOB(2, { customer: "לקוח שלא קיים" }),
    JOB(3, { station: "תחנה דמיונית" }),
    JOB(4, { qty: "12,5" }),
    JOB(5, { dueDate: "מחר" }),
    JOB(6, { customer: "  לקוח  עבודות בע״מ " }),
  ]);
  assert.deepEqual(status(out), ["added", "skipped", "skipped", "skipped", "skipped", "added"]);
  assert.match(out[1]!.reason!, /לא נמצא — מייבאים קודם את הלקוחות/);
  assert.match(out[2]!.reason!, /התחנה .* לא קיימת במפעל/);
  assert.match(out[3]!.reason!, /ערך שגוי/);
  assert.equal(await count("work_orders", me.plantId), base + 2, "only the two valid rows landed");
});

test("re-running after a failure creates no duplicates: the same file twice, a partial first run, and a corrected row on the second run", async () => {
  const me = await plant();
  await run("customers", [{ name: "לקוח עבודות", taxId: taxIdOf(8), paymentTerms: "שוטף + 30" }]);
  const base = await count("work_orders", me.plantId);
  const ordersGap = (await count("orders", me.plantId)) - base;
  const file = [JOB(1), JOB(2), JOB(3, { station: "תחנה דמיונית" }), JOB(4), JOB(5)];
  // first run dies after the first two rows (the browser closed / a batch failed): only those landed
  const first = await run("wip", file.slice(0, 2));
  assert.deepEqual(status(first), ["added", "added"]);
  // the whole file again, with row 3 still wrong: rows 1-2 are "already there", 4-5 land, 3 is the only error
  const second = await run("wip", file);
  assert.deepEqual(status(second), ["skipped", "skipped", "skipped", "added", "added"]);
  assert.ok(second[0]!.exists && second[1]!.exists && !second[2]!.exists);
  assert.equal(await count("work_orders", me.plantId), base + 4);
  // the corrected row, then everything one more time: nothing is added twice
  file[2] = JOB(3);
  const third = await run("wip", file);
  assert.deepEqual(status(third), ["skipped", "skipped", "added", "skipped", "skipped"]);
  const fourth = await run("wip", file);
  assert.deepEqual(status(fourth), ["skipped", "skipped", "skipped", "skipped", "skipped"]);
  assert.equal(await count("work_orders", me.plantId), base + 5);
  assert.equal((await count("orders", me.plantId)) - (await count("work_orders", me.plantId)), ordersGap, "one order per job, no orphans");
  const dups = (await raw(`select legacy_no from work_orders where plant_id = $1 and legacy_no <> '' group by legacy_no having count(*) > 1`, [me.plantId])) as unknown[];
  assert.equal(dups.length, 0);
  // the same customers file twice: no second card, no second site
  await run("customers", [FULL]);
  const cards = await count("customers", me.plantId);
  const sites = await count("customer_ship_locations", me.plantId);
  assert.deepEqual(status(await run("customers", [FULL])), ["skipped"]);
  assert.equal(await count("customers", me.plantId), cards);
  assert.equal(await count("customer_ship_locations", me.plantId), sites);
});

test("update on: an open job's due date, order number and details follow the file; its quantity and station never move", async () => {
  const me = await plant();
  await run("customers", [{ name: "לקוח עבודות", taxId: taxIdOf(9), paymentTerms: "שוטף + 30" }]);
  await run("wip", [JOB(1)]);
  const out = await run("wip", [JOB(1, { dueDate: "2027-01-15", orderNo: "PO-NEW", qty: "99", station: "print", details: "" })], { update: true });
  assert.deepEqual(status(out), ["updated"]);
  const w = (await raw(
    `select w.qty, o.due_date::text as due, o.order_no, o.lot, (select string_agg(center_id, ',' order by seq) from route_steps s where s.work_order_id = w.id) as route
     from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and w.legacy_no = '190001'`,
    [me.plantId],
  ))[0] as Record<string, unknown>;
  assert.equal(w.due, "2027-01-15");
  assert.equal(w.order_no, "PO-NEW");
  assert.equal(w.lot, "הערה", "an empty cell keeps the old details");
  assert.equal(Number(w.qty), 12500);
  assert.equal(w.route, "die,ship");
});

test("dry run changes nothing: the preview of open jobs, customers and items is the same run, rolled back", async () => {
  const me = await plant();
  await run("customers", [{ name: "לקוח עבודות", taxId: taxIdOf(10), paymentTerms: "שוטף + 30" }]);
  const before = { wo: await count("work_orders", me.plantId), c: await count("customers", me.plantId), s: await count("customer_ship_locations", me.plantId) };
  const w = await run("wip", [JOB(1), JOB(2)], { dryRun: true });
  const c = await run("customers", [FULL], { dryRun: true });
  assert.deepEqual(status(w), ["added", "added"]);
  assert.deepEqual(status(c), ["added"]);
  assert.equal(await count("work_orders", me.plantId), before.wo);
  assert.equal(await count("customers", me.plantId), before.c);
  assert.equal(await count("customer_ship_locations", me.plantId), before.s);
});

test("plant scope: another plant's customers, jobs and sites are never matched, updated or counted", async () => {
  const a = await plant("מפעל א");
  await run("customers", [FULL, { name: "לקוח עבודות", taxId: taxIdOf(11), paymentTerms: "שוטף + 30" }]);
  await run("wip", [JOB(1)]);
  const aWo = await count("work_orders", a.plantId);
  const aSites = await count("customer_ship_locations", a.plantId);
  const aCust = (await raw(`select id, city, payment_terms from customers where plant_id = $1 order by name`, [a.plantId])) as unknown[];

  const b = await plant("מפעל ב");
  assert.notEqual(a.plantId, b.plantId);
  // the same tax id, number, name, old job number in plant B: all new there, and A is untouched
  const cust = await run("customers", [{ ...FULL, city: "אילת", paymentTerms: "מזומן", sites: "אילת 1 | אילת 2" }]);
  assert.deepEqual(status(cust), ["added"], cust[0]?.reason);
  const noCustomer = await run("wip", [JOB(1)]);
  assert.equal(noCustomer[0]!.status, "skipped", "plant A's customer does not exist for plant B");
  assert.match(noCustomer[0]!.reason!, /לא נמצא/);
  await run("customers", [{ name: "לקוח עבודות", taxId: taxIdOf(11), paymentTerms: "שוטף + 30" }]);
  const wip = await run("wip", [JOB(1)]);
  assert.deepEqual(status(wip), ["added"], "the same old number is free in plant B");
  const upd = await run("wip", [JOB(1, { dueDate: "2030-01-01" })], { update: true });
  assert.deepEqual(status(upd), ["updated"]);
  await run("customers", [{ ...FULL, city: "אילת" }], { update: true });

  assert.equal(await count("work_orders", a.plantId), aWo, "plant A's jobs: same count");
  assert.equal(await count("customer_ship_locations", a.plantId), aSites);
  assert.deepEqual((await raw(`select id, city, payment_terms from customers where plant_id = $1 order by name`, [a.plantId])) as unknown[], aCust);
  const aDue = (await raw(`select o.due_date::text as d from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and w.legacy_no = '190001'`, [a.plantId]))[0] as { d: string };
  assert.equal(aDue.d, "2026-12-08", "B's update never reached A's job with the same old number");
  const agentOf = (await raw(`select hash_agent_no from customers where plant_id = $1 and name = 'לקוח מלא'`, [b.plantId]))[0] as { hash_agent_no: number };
  assert.equal(Number(agentOf.hash_agent_no), 12);
});

test("a big open-jobs file goes in as batches of 500 and a re-run adds nothing", async () => {
  const me = await plant();
  await run("customers", [{ name: "לקוח עבודות", taxId: taxIdOf(12), paymentTerms: "שוטף + 30" }]);
  const rows = Array.from({ length: BATCH + 20 }, (_, i) => JOB(i + 1, { legacyNo: String(500000 + i), qty: "1,000", station: i % 2 ? "הדפסה" : "הדבקה" }));
  const base = await count("work_orders", me.plantId);
  const first = [...(await run("wip", rows.slice(0, BATCH))), ...(await run("wip", rows.slice(BATCH), { first: 2 + BATCH }))];
  assert.equal(first.filter((o) => o.status === "added").length, rows.length, first.find((o) => o.status !== "added")?.reason);
  assert.equal(await count("work_orders", me.plantId), base + rows.length);
  const again = [...(await run("wip", rows.slice(0, BATCH))), ...(await run("wip", rows.slice(BATCH), { first: 2 + BATCH }))];
  assert.equal(again.filter((o) => o.status === "skipped" && o.exists).length, rows.length);
  assert.equal(await count("work_orders", me.plantId), base + rows.length);
});
