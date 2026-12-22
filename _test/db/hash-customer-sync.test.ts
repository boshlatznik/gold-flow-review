// לקוח שנפתח בחשבשבת ולא קיים ב־GOLD FLOW (בעלים 25.11, 11717 "פיצה המשולש", אום אל פחם: "הלקוח לא מופיע. תתקן ותבדוק אם חסרים לקוחות נוספים").
// הסוכן בשרת חשבשבת מדומה כאן: שואל /next, עונה ב־/answer על "names".
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { planCustomerSync } from "@/lib/mes/rules/hash-customer-sync";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant(name: string) {
  const uid = `hcs-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name })).plantId;
}
const customer = (plantId: string, name: string, no = "") =>
  raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, $3, $4)`, [crypto.randomUUID(), plantId, name, no]);
const cardOf = async (plantId: string, name: string) =>
  ((await raw(`select name, customer_no, city, created_by from customers where plant_id = $1 and name = $2`, [plantId, name])) as { name: string; customer_no: string; city: string; created_by: string }[])[0];

/** כמו שהסוכן מחזיר ל־"names" (hash-query.ps1) */
const NAMES = {
  accounts: [
    { key: "11717", name: "פיצה המשולש", city: "אום אל פחם", lastDate: null },
    { key: "10434", name: "לקוח קיים", city: "חיפה", lastDate: "2026-11-20T00:00:00" },
    { key: "12001", name: "קרטון הכפר בע\"מ", city: "עפולה", lastDate: "2026-10-01T00:00:00" },
    { key: "10002", name: "רדום מזמן", city: "לוד", lastDate: "2019-03-01T00:00:00" },
    { key: "11500", name: "אריזות הצפון", city: "כרמיאל", lastDate: "2025-02-01T00:00:00" },
  ],
};

test("rule: a customer opened in Hashavshevet that isn't here is created (new, or with a document in the last 3 years); one by key or by the same name is not; a same-name card without a number gets the key; a dormant one stays out", () => {
  const ours = [
    { id: "a", name: "לקוח קיים", customerNo: "10434" },
    { id: "b", name: "קרטון הכפר", customerNo: "" },
    { id: "c", name: "שם אחר לגמרי", customerNo: "11500x" },
  ];
  const accounts = [
    { key: "11717", name: "פיצה המשולש", city: "אום אל פחם", last: null },
    { key: "10434", name: "שם שונה בחשבשבת", city: "", last: "2026-11-20" },
    { key: "12001", name: "קרטון הכפר בע\"מ", city: "עפולה", last: "2026-10-01" },
    { key: "10002", name: "רדום מזמן", city: "לוד", last: "2019-03-01" },
    { key: "11500", name: "אריזות הצפון", city: "כרמיאל", last: "2025-02-01" },
    { key: "11501", name: "אריזות  הצפון", city: "כרמיאל", last: "2024-01-01" },
  ];
  const plan = planCustomerSync(ours, accounts, "2026-11-25");
  assert.deepEqual(plan.create.map((a) => a.key), ["11717", "11500"], "new + recent; the same name twice in Hashavshevet opens once");
  assert.deepEqual(plan.fillKey, [{ id: "b", name: "קרטון הכפר", key: "12001" }], "same name (בע\"מ aside), no number: gets the key");
  // a card that already holds the key is never duplicated, whatever the name says
  assert.equal(planCustomerSync([{ id: "x", name: "פיצה", customerNo: "11717" }], accounts.slice(0, 1), "2026-11-25").create.length, 0);
  // an empty answer opens nothing
  assert.deepEqual(planCustomerSync(ours, [], "2026-11-25"), { create: [], fillKey: [] });
});

test("the answer opens 11717 פיצה המשולש with its key and city, fills a key, leaves the dormant one, and tells the office once; a second answer changes nothing", async () => {
  const { applyCustomersAnswer, CUSTOMERS_TASK } = await import("@/lib/mes/hash-customers-sync.server");
  const plantId = await plant("מפעל לקוחות מחשבשבת");
  await customer(plantId, "לקוח קיים", "10434");
  await customer(plantId, "קרטון הכפר");
  const done = await applyCustomersAnswer(plantId, NAMES, "2026-11-25");
  assert.deepEqual(done.create.map((a) => a.name), ["פיצה המשולש", "אריזות הצפון"]);
  assert.deepEqual(await cardOf(plantId, "פיצה המשולש"), { name: "פיצה המשולש", customer_no: "11717", city: "אום אל פחם", created_by: "חשבשבת" });
  assert.equal((await cardOf(plantId, "קרטון הכפר"))!.customer_no, "12001");
  assert.equal(await cardOf(plantId, "רדום מזמן"), undefined, "dormant since 2019: not opened");
  // the order screen's customer list has it now
  const list = must(await api.listCustomers()) as { name: string }[];
  assert.ok(list.some((c) => c.name === "פיצה המשולש"), "shows in the customers list");
  const tasks = (await raw(`select title, description, assignee_role from tasks where plant_id = $1 and title like $2`, [plantId, `${CUSTOMERS_TASK}%`])) as { title: string; description: string; assignee_role: string }[];
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0]!.assignee_role, "admin");
  assert.match(tasks[0]!.description, /פיצה המשולש · 11717 · אום אל פחם/);
  // again: nothing new, no second task
  const again = await applyCustomersAnswer(plantId, NAMES, "2026-11-25");
  assert.deepEqual([again.create.length, again.fillKey.length], [0, 0]);
  assert.equal(((await raw(`select count(*)::int as n from tasks where plant_id = $1 and title like $2`, [plantId, `${CUSTOMERS_TASK}%`]))[0] as { n: number }).n, 1);
  // an empty or broken answer does nothing
  assert.deepEqual(await applyCustomersAnswer(plantId, { accounts: [] }, "2026-11-25"), { create: [], fillKey: [] });
  assert.deepEqual(await applyCustomersAnswer(plantId, null, "2026-11-25"), { create: [], fillKey: [] });
});

test("relay: in work hours the server asks the Hashavshevet agent for the customer list once an hour (scope: all), and the answer opens the missing customer; not at night, not twice in the hour", async () => {
  const { handleHashQuery, useHashStore } = await import("@/lib/mes/hash-query.server");
  useHashStore("memory");
  const realNow = Date.now;
  const prev = process.env.HASH_CUSTOMERS_SYNC;
  process.env.HASH_CUSTOMERS_SYNC = "on";
  try {
    const plantId = await plant("מפעל לקוחות דרך הסוכן");
    const { token } = must(await api.createHashToken());
    const call = async (action: string, body: unknown) => {
      const res = await handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
      return (await res.json()) as Record<string, any>;
    };
    // 02:00 Israel time: no request
    Date.now = () => Date.parse("2026-11-25T00:00:00Z");
    assert.equal((await call("next", { computer: "MAIN_SERVER", version: "1.15.0" })).requests.filter((r: any) => r.params.kind === "names").length, 0, "not at night");
    // 10:00 Israel time: one request for every customer, scope all
    Date.now = () => Date.parse("2026-11-25T08:00:00Z");
    const next = await call("next", {});
    const req = (next.requests as { id: string; agent: number; params: { kind: string } }[]).find((r) => r.params.kind === "names");
    assert.ok(req, "the customer list is asked for");
    assert.equal(req!.agent, 0, "all customers, not one agent's");
    assert.equal((await call("answer", { id: req!.id, ok: true, data: NAMES })).ok, true);
    assert.equal((await cardOf(plantId, "פיצה המשולש"))?.customer_no, "11717");
    // within the hour: not again
    Date.now = () => Date.parse("2026-11-25T08:30:00Z");
    assert.equal((await call("next", { done: [req!.id] })).requests.filter((r: any) => r.params.kind === "names").length, 0, "once an hour");
  } finally {
    Date.now = realNow;
    if (prev === undefined) delete process.env.HASH_CUSTOMERS_SYNC;
    else process.env.HASH_CUSTOMERS_SYNC = prev;
  }
});
