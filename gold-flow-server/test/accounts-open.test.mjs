// Hashavshevet part "accounts" (the owner 13.12.2026, path B): the module reads the customer accounts read only, the site decides, the host
// writes each new account by its own statement. Here: the reads pass the host's read guard, only the card's fields reach the host, a
// failure of one account does not stop the others, the watch turn runs a round only when the site says customers wait and a writer
// exists, and the log line has keys and outcomes, never a name or a tax id.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ACCOUNTS_DECIDE_PATH, ACCOUNTS_RESULT_PATH, ACCOUNTS_SQL, MAX_OPEN, accountsLogLine, hostCard, openAccounts, readAccounts } from "../app/src/erp-hashavshevet/accounts-open.mjs";
import { sqlGuard } from "../app/src/erp-hashavshevet/sql-guard.mjs";
import { createQueriesWatch, WATCH_PATH } from "../app/src/erp-hashavshevet/watch.mjs";

const q = async (sql) => {
  assert.equal(sqlGuard(sql), null, sql);
  if (sql === ACCOUNTS_SQL.customers) return [
    { key: "12236 ", name: "לקוח אחרון", taxId: "514000001", last: "2026-12-10" },
    { key: "16000", name: "ישן", taxId: null, last: null },
  ];
  if (sql === ACCOUNTS_SQL.taken) return [{ k: "12236" }, { k: "16000" }, { k: "19999" }];
  throw new Error(`unexpected ${sql}`);
};

test("the reads are SELECTs the host's guard lets through, trimmed to the site's shape", async () => {
  for (const sql of Object.values(ACCOUNTS_SQL)) assert.equal(sqlGuard(sql), null, sql);
  const live = await readAccounts(q);
  assert.deepEqual(live.accounts[0], { key: "12236", name: "לקוח אחרון", taxId: "514000001", last: "2026-12-10" });
  assert.deepEqual(live.accounts[1], { key: "16000", name: "ישן", taxId: "", last: null });
  assert.deepEqual(live.taken, ["12236", "16000", "19999"]);
});

test("a round: decide on the site, each card to the host with only its fields, the answers back; one failure does not stop the rest", async () => {
  const calls = [];
  const written = [];
  const call = async (path, body) => {
    calls.push({ path, body });
    if (path === ACCOUNTS_DECIDE_PATH) return { decided: 3, open: [
      { customerId: "c1", card: { key: "12237", name: "לקוח לא", taxId: "519000012", address: "הרצל 1", extra: "never sent", sql: "drop table x" } },
      { customerId: "c2", card: { key: "12238", name: "שני" } },
      { customerId: "", card: { key: "12239", name: "no customer" } },
    ] };
    return { ok: true };
  };
  const write = async (card) => {
    written.push(card);
    if (card.key === "12238") throw new Error("Login failed for user");
    return { outcome: "opened", key: card.key, id: 1000 };
  };
  const r = await openAccounts({ call, q, write });
  assert.deepEqual(calls[0].body.taken, ["12236", "16000", "19999"], "the taken keys go with the accounts");
  assert.deepEqual(Object.keys(written[0]).sort(), ["address", "city", "email", "key", "name", "phone", "taxId"], "only the card's fields reach the host");
  assert.equal(written.length, 2, "a row with no customer is skipped");
  assert.equal(calls[1].path, ACCOUNTS_RESULT_PATH);
  assert.deepEqual(calls[1].body.results.map((x) => `${x.customerId} ${x.key} ${x.outcome}`), ["c1 12237 opened", "c2 12238 failed"]);
  assert.equal(calls[1].body.results[1].why, "Login failed for user");
  const line = accountsLogLine(r);
  assert.equal(line, "customer accounts: 3 decided, 2 to open (12237 opened, 12238 failed)");
  assert.ok(!line.includes("לקוח לא") && !line.includes("519000012"), "no name or tax id in the log");
  assert.deepEqual(hostCard({ key: 12240, name: null }), { key: "12240", name: "", address: "", city: "", phone: "", email: "", taxId: "" });
});

test("at most MAX_OPEN accounts a round; nothing to open sends no result", async () => {
  const written = [];
  const many = Array.from({ length: MAX_OPEN + 3 }, (_, i) => ({ customerId: `c${i}`, card: { key: String(12237 + i), name: `n${i}` } }));
  let results = 0;
  await openAccounts({ call: async (path) => (path === ACCOUNTS_DECIDE_PATH ? { open: many } : (results++, {})), q, write: async (c) => (written.push(c), { outcome: "opened" }) });
  assert.equal(written.length, MAX_OPEN);
  results = 0;
  await openAccounts({ call: async (path) => (path === ACCOUNTS_DECIDE_PATH ? { decided: 1, open: [] } : (results++, {})), q, write: async () => assert.fail("nothing to write") });
  assert.equal(results, 0);
});

test("the watch turn runs a round only when the site says customers wait and the module can write", async () => {
  const paths = [];
  const logs = [];
  const call = async (path) => {
    paths.push(path);
    if (path === WATCH_PATH) return { requests: [], accounts: 2, wait: 60 };
    if (path === ACCOUNTS_DECIDE_PATH) return { decided: 2, open: [{ customerId: "c1", card: { key: "12237", name: "x" } }] };
    return {};
  };
  const w = createQueriesWatch({ call, q, write: async () => ({ outcome: "opened", key: "12237", id: 5 }), version: "t", log: (c, t) => logs.push(`${c} ${t}`) });
  assert.equal(await w.turn(), 5_000, "soon again after a round that wrote");
  assert.deepEqual(paths, [WATCH_PATH, ACCOUNTS_DECIDE_PATH, ACCOUNTS_RESULT_PATH]);
  assert.equal(w.counts.accounts, 1);
  assert.ok(logs.some((l) => l.startsWith("ERP_ACCOUNTS customer accounts: 2 decided")));
  const none = [];
  const w2 = createQueriesWatch({ call: async (p) => (none.push(p), { requests: [], accounts: 2 }), q, version: "t" });
  await w2.turn();
  assert.deepEqual(none, [WATCH_PATH], "no writer: no round");
  const zero = [];
  const w3 = createQueriesWatch({ call: async (p) => (zero.push(p), { requests: [], accounts: 0 }), q, write: async () => assert.fail("no"), version: "t" });
  await w3.turn();
  assert.deepEqual(zero, [WATCH_PATH], "nobody waits: no round");
});
