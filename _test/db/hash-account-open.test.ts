// פתיחת לקוח בחשבשבת בפתיחת ההזמנה (the owner 13.12.2026): לעולם לא שני חשבונות ללקוח אחד. ח.פ. או שם זהה — משייכים; שם דומה — עוצרים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { accountRequests } from "@/lib/mes/hash-account.server";
import { activeOf, decideAccount, HOLD_NAME_MANY, HOLD_NAME_OTHER_TAX, HOLD_SIMILAR, HOLD_TAX_MANY, taxDigits, WARN_NO_TAX, type HashAccountRow } from "@/lib/mes/rules/hash-account-open";

const today = "2026-12-13";
const acc = (key: string, name: string, taxId = "", last: string | null = null): HashAccountRow => ({ key, name, taxId, last });
const book = [acc("10425", "לקוח ב אריזות בע\"מ", "51-234567-8", "2026-12-01"), acc("11104", "לקוח א", "514000001", "2026-11-30"), acc("12009", "ר.פ. פלסט", "", "2025-01-01")];

test("tax id: one account links, whatever the name on our card; dashes and spaces don't matter", () => {
  assert.deepEqual(decideAccount({ name: "לקוח ב", taxId: "512345678", foreign: false }, book, today), { kind: "link", key: "10425", by: "tax" });
  assert.equal(taxDigits("51-234567-8"), "512345678");
  assert.equal(taxDigits("123"), "");
});

test("several accounts with the tax id: the only active one links, otherwise hold", () => {
  const two = [acc("10001", "דפוס א", "519000012", "2026-10-01"), acc("10002", "דפוס א בעמ", "519000012", "2023-01-01")];
  assert.deepEqual(decideAccount({ name: "דפוס א", taxId: "519000012", foreign: false }, two, today), { kind: "link", key: "10001", by: "tax" });
  const both = [acc("10001", "דפוס א", "519000012", "2026-10-01"), acc("10002", "דפוס ב", "519000012", "2026-09-01")];
  const d = decideAccount({ name: "דפוס א", taxId: "519000012", foreign: false }, both, today);
  assert.equal(d.kind, "hold");
  assert.equal(d.kind === "hold" && d.why, HOLD_TAX_MANY);
  assert.equal(activeOf(both, today), null);
});

test("exact name links; the same name with another tax id or twice holds", () => {
  assert.deepEqual(decideAccount({ name: "לקוח א", taxId: "", foreign: false }, book, today), { kind: "link", key: "11104", by: "name" });
  const other = decideAccount({ name: "לקוח א", taxId: "520000001", foreign: false }, book, today);
  assert.equal(other.kind === "hold" && other.why, HOLD_NAME_OTHER_TAX);
  const twice = decideAccount({ name: "לקוח א", taxId: "", foreign: false }, [...book, acc("11999", "לקוח א")], today);
  assert.equal(twice.kind === "hold" && twice.why, HOLD_NAME_MANY);
});

test("a similar name (company suffix, spaces, punctuation, a longer name) holds: nothing is opened", () => {
  for (const name of ["לקוח ב אריזות", "לקוח ב-אריזות בעמ", "ר.פ. פלסט תעשיות"]) {
    const d = decideAccount({ name, taxId: "", foreign: false }, book, today);
    assert.equal(d.kind === "hold" && d.why, HOLD_SIMILAR, name);
  }
});

test("a new customer opens; a local one without a tax id opens with a warning", () => {
  assert.deepEqual(decideAccount({ name: "לקוח לא ובניו (1990)", taxId: "519000012", foreign: false }, book, today), { kind: "open", warn: "" });
  assert.deepEqual(decideAccount({ name: "לקוח חדש", taxId: "", foreign: false }, book, today), { kind: "open", warn: WARN_NO_TAX });
  assert.deepEqual(decideAccount({ name: "New Customer Ltd", taxId: "", foreign: true }, book, today), { kind: "open", warn: "" });
});

// ───────── התור באתר: הזמנה ללקוח בלי מפתח בחשבשבת ─────────

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant(hash: "off" | "live" | null) {
  const uid = `ha-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל חשבונות" }));
  if (hash) await raw(`insert into hash_sync (plant_id, token_hash, mode) values ($1, $2, $3) on conflict (plant_id) do update set mode = excluded.mode`, [p.plantId, `h-${crypto.randomUUID()}`, hash]);
  return p.plantId as string;
}

let seq = 0;
async function openOrder(customer: string, taxId = "") {
  const orderNo = `PO-HA-${++seq}-${crypto.randomUUID().slice(0, 4)}`;
  must(await api.createPurchaseOrder({
    customer, taxId, orderNo, dueDate: "2026-12-30", orderSource: "הזמנת רכש", sourceRef: "", spec: {}, registerCustomer: false,
    lines: [{ itemCode: "BOX-1", description: "קופסה", qty: 100, due: "", details: "", unitPrice: "" }],
  } as never));
  return orderNo;
}

test("queue: an order for a customer with no Hashavshevet key queues one request (once per customer); a customer with a key, or a plant not sending to Hashavshevet, queues nothing", async () => {
  const plantId = await plant("live");
  const first = await openOrder("לקוח לא ובניו", "519000012");
  await openOrder("לקוח לא ובניו", "519000012");
  const reqs = await accountRequests(await getSql(), plantId);
  assert.equal(reqs.length, 1, "one request for the customer, not one per order");
  assert.deepEqual([reqs[0]!.name, reqs[0]!.state, reqs[0]!.order_no, reqs[0]!.account_key], ["לקוח לא ובניו", "waiting", first, ""]);
  // the order was opened without registering the customer: the card is made with the tax id, no key yet
  assert.equal(reqs[0]!.tax_id, "519000012");
  // a customer whose card already has the key: nothing to open
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, '10425')`, [crypto.randomUUID(), plantId, "לקוח ב אריזות"]);
  await openOrder("לקוח ב אריזות");
  assert.equal((await raw(`select count(*)::int n from hash_account_requests where plant_id = $1`, [plantId]))[0]!.n, 1);
  // the same account key never goes to two customers
  await raw(`update hash_account_requests set account_key = '12010', state = 'writing' where plant_id = $1`, [plantId]);
  const other = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name) values ($1, $2, 'אחר')`, [other, plantId]);
  await assert.rejects(raw(`insert into hash_account_requests (plant_id, customer_id, account_key) values ($1, $2, '12010')`, [plantId, other]));
  // a plant that doesn't send to Hashavshevet, or has no link at all
  for (const mode of ["off", null] as const) {
    const p = await plant(mode);
    await openOrder("לקוח חדש");
    assert.equal((await raw(`select count(*)::int n from hash_account_requests where plant_id = $1`, [p]))[0]!.n, 0, `mode ${mode}`);
  }
});

test("merge and delete: a duplicate card's request goes with it (the kept card keeps its own); a deleted card takes its request along", async () => {
  const plantId = await plant("live");
  await openOrder("כפילות א");
  await openOrder("כפילות ב");
  await openOrder("כפילות ג");
  const id = async (name: string) => ((await raw(`select id from customers where plant_id = $1 and name = $2`, [plantId, name]))[0] as { id: string }).id;
  const n = async () => (await raw(`select count(*)::int n from hash_account_requests where plant_id = $1`, [plantId]))[0]!.n as number;
  assert.equal(await n(), 3);
  // both have a request: the kept card's stays, the duplicate's goes (no key clash)
  must(await api.mergeCustomer({ fromId: await id("כפילות ב"), intoId: await id("כפילות א") } as never));
  assert.equal(await n(), 2);
  // the card row goes (deleteCustomer refuses a card with orders, so the row is removed directly here): its request goes with it (on delete cascade)
  const c = await id("כפילות ג");
  await raw(`delete from customers where id = $1`, [c]);
  assert.equal(await n(), 1);
});
