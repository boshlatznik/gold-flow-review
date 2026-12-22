// פתיחת חשבון לקוח בחשבשבת ע״י GOLD FLOW Server (the owner 13.12.2026, נתיב B; 14.12: "הבא אחרי הלקוח האחרון (12237)"), צד האתר:
// המודול שולח את החשבונות החיים, האתר מחליט לכל לקוח שממתין (שיוך / עצירה / פתיחה עם המספר הבא), ורושם את תשובת המחשב.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { accountResults, accountsWaiting, decideAccounts, flagAccountsWaiting, hostCard, MAX_TRIES, queueAccountKey } from "@/lib/mes/hash-account.server";
import { store, useHashStore } from "@/lib/mes/hash-wake.server";
import { serverMayCall } from "@/lib/mes/rules/gold-server";

useHashStore("memory");

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant(mode: "live" | "dry") {
  const uid = `hs-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל פתיחת חשבונות" }));
  await raw(`insert into hash_sync (plant_id, token_hash, mode) values ($1, $2, $3)`, [p.plantId, `h-${crypto.randomUUID()}`, mode]);
  return p.plantId as string;
}
async function customer(plantId: string, name: string, o: { taxId?: string; no?: string; city?: string; phone?: string } = {}) {
  const id = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name, tax_id, customer_no, city, phone, address) values ($1, $2, $3, $4, $5, $6, $7, 'הרצל 1')`, [id, plantId, name, o.taxId ?? "", o.no ?? "", o.city ?? "חולון", o.phone ?? "03-5555555"]);
  await raw(`insert into hash_account_requests (plant_id, customer_id, account_key) values ($1, $2, $3)`, [plantId, id, o.no ?? ""]);
  return id;
}
const req = async (plantId: string, id: string) => (await raw(`select r.state, r.account_key, r.why, r.tries, c.customer_no from hash_account_requests r join customers c on c.id = r.customer_id where r.plant_id = $1 and r.customer_id = $2`, [plantId, id]))[0] as { state: string; account_key: string; why: string; tries: number; customer_no: string };

// Hashavshevet as the study saw it (OT2016, 14.12): the office's sequence up to 12236, stray keys 16000 and 19999
const live = {
  accounts: [
    { key: "12234", name: "לקוח ב אריזות בע\"מ", taxId: "51-234567-8", last: "2026-12-01" },
    { key: "12235", name: "לקוח א", taxId: "514000001", last: "2026-11-30" },
    { key: "12236", name: "ר.פ. פלסט", taxId: "", last: "2025-01-01" },
    { key: "16000", name: "ישן", taxId: "", last: null },
  ],
  taken: ["12234", "12235", "12236", "16000", "19999", "20216"],
};

test("decide: tax id links, a similar name holds, a new customer opens with the next key after the office's sequence (12237), a card's own free key is kept", async () => {
  const sql = await getSql();
  const plantId = await plant("live");
  const albert = await customer(plantId, "לקוח לא ובניו (1990) בע\"מ", { taxId: "519000012" });
  const custb = await customer(plantId, "לקוח ב", { taxId: "512345678" });
  const similar = await customer(plantId, "ר.פ. פלסט תעשיות");
  const own = await customer(plantId, "לקוח עם מספר", { no: "12240" });
  const there = await customer(plantId, "כבר שם", { no: "12235" });
  const r = await decideAccounts(sql, plantId, live);
  assert.equal(r.status, 200);
  const open = (r.body as { open: { customerId: string; card: Record<string, string> }[] }).open;
  assert.deepEqual(open.map((o) => [o.customerId, o.card.key]).sort(), [[albert, "12237"], [own, "12240"]].sort());
  const card = open.find((o) => o.customerId === albert)!.card;
  assert.deepEqual(card, { key: "12237", name: "לקוח לא ובניו (1990) בע\"מ", address: "הרצל 1", city: "חולון", phone: "03-5555555", email: "", taxId: "519000012" });
  assert.deepEqual(await req(plantId, albert), { state: "writing", account_key: "12237", why: "", tries: 0, customer_no: "" });
  assert.deepEqual(await req(plantId, custb), { state: "linked", account_key: "12234", why: "hashAcct.linked.tax", tries: 0, customer_no: "12234" });
  assert.equal((await req(plantId, similar)).state, "held");
  assert.equal((await req(plantId, similar)).why, "hashAcct.hold.similar");
  assert.deepEqual(await req(plantId, there), { state: "linked", account_key: "12235", why: "hashAcct.linked.card", tries: 0, customer_no: "12235" });
  // handed out once: a second decide right away has nothing to open
  const again = await decideAccounts(sql, plantId, live);
  assert.deepEqual((again.body as { open: unknown[] }).open, []);
});

test("decide: two new customers in one round get two keys; a plant that is not live writes nothing; a bad body is refused", async () => {
  const sql = await getSql();
  const plantId = await plant("live");
  const a = await customer(plantId, "חדש א");
  const b = await customer(plantId, "חדש ב");
  const open = ((await decideAccounts(sql, plantId, live)).body as { open: { customerId: string; card: { key: string } }[] }).open;
  assert.deepEqual(open.map((o) => o.card.key).sort(), ["12237", "12238"]);
  assert.ok([a, b].every((id) => open.some((o) => o.customerId === id)));
  const dry = await plant("dry");
  const c = await customer(dry, "חדש ג");
  const r = await decideAccounts(sql, dry, live);
  assert.deepEqual((r.body as { open: unknown[] }).open, []);
  assert.equal((await req(dry, c)).state, "waiting", "untouched");
  assert.equal((await decideAccounts(sql, plantId, { accounts: "x" })).status, 400);
});

test("results: opened puts the key on the card and lifts the HESHIN hold; exists links; taken goes back for the next key; failed is kept with its reason; a row not handed out is ignored", async () => {
  const sql = await getSql();
  const plantId = await plant("live");
  const ids = { opened: await customer(plantId, "נפתח"), exists: await customer(plantId, "קיים"), taken: await customer(plantId, "תפוס"), failed: await customer(plantId, "נכשל") };
  const open = ((await decideAccounts(sql, plantId, live)).body as { open: { customerId: string; card: { key: string } }[] }).open;
  const keyOf = (id: string) => open.find((o) => o.customerId === id)!.card.key;
  await store().set(`hash-acct-failed:${plantId}`, { keys: [keyOf(ids.opened)], until: Date.now() + 3_600_000 }, 3600);
  const r = await accountResults(sql, plantId, { results: [
    { customerId: ids.opened, key: keyOf(ids.opened), outcome: "opened", id: 1000 },
    { customerId: ids.exists, key: keyOf(ids.exists), outcome: "exists", existing: "12235", by: "name" },
    { customerId: ids.taken, key: keyOf(ids.taken), outcome: "taken" },
    { customerId: ids.failed, key: keyOf(ids.failed), outcome: "refused", why: "this Windows account may not add rows to dbo.Accounts" },
    { customerId: ids.opened, key: "19998", outcome: "opened" },
  ] });
  assert.deepEqual(r.body, { ok: true, recorded: 4, opened: 1 });
  assert.deepEqual(await req(plantId, ids.opened), { state: "opened", account_key: keyOf(ids.opened), why: "", tries: 0, customer_no: keyOf(ids.opened) });
  assert.equal(await store().get(`hash-acct-failed:${plantId}`), null, "the notes held after the failed HESHIN may go");
  assert.deepEqual(await req(plantId, ids.exists), { state: "linked", account_key: "12235", why: "hashAcct.linked.name", tries: 0, customer_no: "12235" });
  assert.deepEqual(await req(plantId, ids.taken), { state: "waiting", account_key: "", why: "", tries: 1, customer_no: "" });
  const f = await req(plantId, ids.failed);
  assert.equal(f.state, "failed");
  assert.equal(f.why, "this Windows account may not add rows to dbo.Accounts");
  // the taken one is decided again: the next free key
  const next = ((await decideAccounts(sql, plantId, { ...live, taken: [...live.taken, keyOf(ids.taken)] })).body as { open: { customerId: string; card: { key: string } }[] }).open;
  assert.equal(next.length, 1);
  assert.notEqual(next[0]!.card.key, keyOf(ids.taken));
  assert.ok(MAX_TRIES > 1);
});

test("waiting count: read only when a customer was queued (the flag), and only for a live plant; the card's key from the old HESHIN step is queued with it", async () => {
  const sql = await getSql();
  const plantId = await plant("live");
  assert.equal(await accountsWaiting(sql, plantId), 0, "no flag: no read");
  const id = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, 'מהשלב הישן', '12237')`, [id, plantId]);
  await queueAccountKey(sql, plantId, id, "12237");
  assert.equal(await accountsWaiting(sql, plantId), 1);
  assert.deepEqual(await req(plantId, id), { state: "waiting", account_key: "12237", why: "", tries: 0, customer_no: "12237" });
  // the next decide opens that same key
  const open = ((await decideAccounts(sql, plantId, live)).body as { open: { customerId: string; card: { key: string } }[] }).open;
  assert.deepEqual(open.map((o) => o.card.key), ["12237"]);
  assert.equal(await accountsWaiting(sql, plantId), 0, "handed out: nothing waits, and the flag goes down");
  const dry = await plant("dry");
  await flagAccountsWaiting(dry);
  await customer(dry, "בלי חיבור חי");
  assert.equal(await accountsWaiting(sql, dry), 0, "a plant that is not live: nothing for the server");
});

test("the host card: the HESHIN fitting (a long name cut at a word), the tax id as digits up to 11", () => {
  const c = hostCard({ name: "חברה עם שם ארוך מאוד מאוד מאוד שעובר את החמישים תווים בכרטיס", phone: "03-1", address: "", city: "", email: "", tax_id: "51-150063-9" }, "12237");
  assert.ok(c.name.length <= 50);
  assert.equal(c.taxId, "519000012");
  assert.equal(hostCard({ name: "x", phone: "", address: "", city: "", email: "", tax_id: "123456789012" }, "12237").taxId, "");
});

test("only a plant server with the Hashavshevet module may ask what to open and report what it wrote", () => {
  const plantErp = { kind: "plant" as const, modules: ["erp-hashavshevet"] };
  assert.equal(serverMayCall(plantErp, "/api/server/hash-account/decide"), true);
  assert.equal(serverMayCall(plantErp, "/api/server/hash-account/result"), true);
  assert.equal(serverMayCall(plantErp, "/api/server/hash-account/other"), false);
  assert.equal(serverMayCall({ kind: "plant", modules: ["print"] }, "/api/server/hash-account/decide"), false);
  assert.equal(serverMayCall({ kind: "supplier", modules: ["erp-hashavshevet"] }, "/api/server/hash-account/decide"), false);
});
