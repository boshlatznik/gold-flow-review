// דוחות חשבשבת — בקשה חופשית (בעלים 1.11.2026: "בקשות בכתיבה חופשית (יתחבר לסוכן של קלוד) - יבין איזה דוח מבוקש ויבצע -
// מתוך המידע שמאופשר וחשוף בלבד") וחיבור השרת בלי להעתיק מפתח ("אתה תריץ כמו תמיד - יש אישור").
// Claude מדומה כאן (useIntentAsk); הסוכן בשרת חשבשבת מדומה כמו ב־hash-query.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { israelYmd } from "@/lib/mes/rules/dates";
import { cleanIntent, intentTarget, pickCustomer, type HashIntent } from "@/lib/mes/rules/hash-intent";
import { NO_REPORT } from "@/lib/mes/rules/hash-intent-index";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, "expected failure, got ok");
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}
const intent = (o: Partial<HashIntent>): HashIntent => ({ report: "unclear", group: null, from: null, to: null, customer: null, item: null, query: null, tab: null, explanation: "", ...o });

test("rules: Claude's answer is cleaned — unknown values dropped, dates kept inside 2020..today, swapped when reversed", () => {
  const today = "2026-11-01";
  assert.deepEqual(cleanIntent({ report: "docs", group: "notes", from: "2026-10-01", to: "2026-10-31", explanation: "תעודות משלוח של אוקטובר" }, today), intent({ report: "docs", group: "notes", from: "2026-10-01", to: "2026-10-31", explanation: "תעודות משלוח של אוקטובר" }));
  const odd = cleanIntent({ report: "drop", group: "purchases", from: "2018-01-01", to: "2027-01-01", tab: "x", customer: "  " }, today);
  assert.deepEqual([odd.report, odd.group, odd.from, odd.to, odd.tab, odd.customer], ["unclear", null, "2020-01-01", "2026-11-01", null, null]);
  assert.deepEqual([cleanIntent({ report: "docs", from: "2026-10-31", to: "2026-10-01" }, today).from], ["2026-10-01"]);
  // a period that hasn't started: a message, not a reversed range
  assert.deepEqual([cleanIntent({ report: "docs", group: "orders", from: "2026-12-01", to: "2026-12-31" }, today).report, cleanIntent({ report: "docs", group: "orders", from: "2026-12-01", to: "2026-12-31" }, today).explanation], ["unclear", "התקופה הזאת עוד לא התחילה"]);
});

test("rules: the intent becomes a page address; a customer by name needs its key; several matches → a choice", () => {
  const today = "2026-11-01";
  assert.deepEqual(intentTarget(intent({ report: "docs", group: "invoices" }), today, null), { search: { v: "reports", group: "invoices", from: "2026-11-01", to: "2026-11-01" }, explanation: "" }, "no dates → this month");
  assert.deepEqual((intentTarget(intent({ report: "docs", group: "notes", from: "2026-10-01", to: "2026-10-31", customer: "מאפיית הכרמל" }), today, "10611") as { search: Record<string, string> }).search, { v: "reports", group: "notes", from: "2026-10-01", to: "2026-10-31", key: "10611" });
  assert.match((intentTarget(intent({ report: "docs", customer: "לא קיים" }), today, null) as { message: string }).message, /לא מצאתי את הלקוח/);
  assert.deepEqual((intentTarget(intent({ report: "customer", customer: "10611", tab: "debt" }), today, "10611") as { search: Record<string, string> }).search, { v: "customer", key: "10611", tab: "debt" });
  assert.deepEqual((intentTarget(intent({ report: "item", item: "BOX1640" }), today, null) as { search: Record<string, string> }).search, { v: "item", item: "BOX1640" });
  assert.deepEqual((intentTarget(intent({ report: "search", query: "PO-3310" }), today, null) as { search: Record<string, string> }).search, { v: "search", q: "PO-3310", all: "1" });
  assert.match((intentTarget(intent({ report: "unclear", explanation: "אפשר לבקש דוחות מחשבשבת בלבד" }), today, null) as { message: string }).message, /דוחות מחשבשבת/);
  // which customer
  const accounts = [
    { key: "10611", name: 'מאפיית הכרמל בע"מ', city: "חיפה" },
    { key: "10612", name: "מאפיית הכרמל צפון", city: "עכו" },
  ];
  assert.deepEqual(pickCustomer("מאפיית הכרמל בע״מ", accounts), { key: "10611" }, "the exact name (any spelling of בע״מ)");
  assert.deepEqual(pickCustomer("הכרמל", accounts), { choices: accounts });
  assert.deepEqual(pickCustomer("הכרמל", accounts.slice(0, 1)), { key: "10611" });
  assert.equal(pickCustomer("x", []), null);
  // one name, several accounts: the active one (owner 1.11) — the agent sorts by the last order, so the first
  const twins = [
    { key: "10427", name: "דלתון גליל", city: "" },
    { key: "10307", name: "דלתון גליל", city: "" },
    { key: "10428", name: "דלתון גליל דרום", city: "" },
  ];
  assert.deepEqual(pickCustomer("דלתון גליל", twins), { key: "10427" });
});

test("free text: Claude picks the report; a customer name is looked up in Hashavshevet within the user's scope; Claude never gets data", async () => {
  const { handleHashQuery, useHashStore } = await import("@/lib/mes/hash-query.server");
  const ai = await import("@/lib/mes/ai/hash-intent.server");
  useHashStore("memory");
  const uid = `hi-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל בקשה חופשית" }));
  const { token } = must(await api.createHashToken());
  const call = async (action: string, body: unknown) => {
    const res = await handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  const seen: { text: string; today: string }[] = [];
  let next: HashIntent = intent({});
  ai.useIntentAsk(async (text, today) => {
    seen.push({ text, today });
    return next;
  });
  /** the fake server agent answers the customer lookup */
  const answerCustomers = async (accounts: unknown[]) => {
    for (let i = 0; i < 60; i++) {
      const q = await call("next", {});
      if (q.requests.length) {
        const r = q.requests[0];
        await call("answer", { id: r.id, ok: true, data: { accounts } });
        return r as { params: { kind: string; q: string }; agent: number };
      }
      await new Promise((res) => setTimeout(res, 100));
    }
    throw new Error("no request");
  };
  try {
    // a shape the index doesn't know: the AI picks the report, gets only the text
    next = intent({ report: "docs", group: "notes", from: "2026-10-01", to: "2026-10-31", explanation: "כל תעודות המשלוח של אוקטובר" });
    let r = must(await api.hashInterpret({ text: "חשבוניות ומשלוחים של אוקטובר 2026" }));
    assert.deepEqual(r, { kind: "open", target: { v: "reports", group: "notes", from: "2026-10-01", to: "2026-10-31" }, explanation: "תעודות משלוח · 1.10.26–31.10.26" });
    assert.equal(seen.at(-1)!.text, "חשבוניות ומשלוחים של אוקטובר 2026", "only the text goes to Claude");

    // a customer by name → looked up in Hashavshevet → its key; a known shape needs no AI
    const aiCalls = seen.length;
    const asked = api.hashInterpret({ text: "החוב של מאפיית הכרמל" });
    const lookup = await answerCustomers([{ key: "10611", name: 'מאפיית הכרמל בע"מ', city: "חיפה" }]);
    assert.deepEqual([lookup.params.kind, lookup.params.q, lookup.agent], ["customers", "מאפיית הכרמל", 0]);
    r = must(await asked);
    assert.deepEqual(r, { kind: "open", target: { v: "customer", key: "10611", tab: "debt" }, explanation: 'החוב של מאפיית הכרמל בע"מ' });
    assert.equal(seen.length, aiCalls, "the index answered");

    // two matches → the user chooses
    const two = api.hashInterpret({ text: "החוב של הכרמל" });
    await answerCustomers([{ key: "10611", name: 'מאפיית הכרמל בע"מ', city: "חיפה" }, { key: "10612", name: "הכרמל צפון", city: "עכו" }]);
    const chosen = must(await two);
    assert.equal(chosen.kind, "choose");
    assert.equal(seen.length, aiCalls);

    // a sales agent: the lookup runs with his number — only his customers can come back
    const sales = `hi-s-${crypto.randomUUID().slice(0, 6)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'ניב', $2, true)`, [sales, `${sales}@t.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles, hash_agent_no) values ($1, $2, 'ניב', 'manager', 'sales', 9)`, [sales, p.plantId]);
    asUser(sales);
    next = intent({ report: "docs", group: "invoices", customer: "קוסמטיקה צפון" });
    const mine = api.hashInterpret({ text: "חשבוניות של קוסמטיקה צפון" });
    assert.equal((await answerCustomers([])).agent, 9);
    const none = must(await mine);
    assert.deepEqual(none, { kind: "message", message: 'לא מצאתי את הלקוח "קוסמטיקה צפון"' });

    // Claude unavailable → a clear message; too short → asks for more
    ai.useIntentAsk(async () => {
      throw new Error("Claude לא ענה. נסו שוב");
    });
    fails(await api.hashInterpret({ text: "חשבוניות ומשלוחים ביחד" }), /Claude לא ענה/);
    fails(await api.hashInterpret({ text: "x" }), /כתבו מה צריך/);

    // a worker who is not an agent can't use it
    const worker = `hi-w-${crypto.randomUUID().slice(0, 6)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'עובד', $2, true)`, [worker, `${worker}@t.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role) values ($1, $2, 'עובד', 'operator')`, [worker, p.plantId]);
    asUser(worker);
    fails(await api.hashInterpret({ text: "כל החשבוניות" }), /לא בתפקיד/);
  } finally {
    ai.useIntentAsk(null);
  }
});

test("pairing: the server asks with its own secret and shows a code; only the owner approves; the key goes to that server once and replaces the old one", async () => {
  const { handleHashQuery, useHashStore } = await import("@/lib/mes/hash-query.server");
  useHashStore("memory");
  const uid = `hp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל חיבור שרת" }));
  const old = must(await api.createHashToken()).token;
  const post = async (action: string, body: unknown, auth = "") => {
    const res = await handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: auth ? { authorization: `Bearer ${auth}` } : {}, body: JSON.stringify(body) }), action);
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
  assert.equal((await post("pair", { nonce: "short" })).status, 400);
  const first = await post("pair", { nonce, computer: "MAIN_SERVER" });
  assert.equal(first.body.status, "pending");
  assert.match(first.body.code, /^\d{6}$/);
  assert.deepEqual((await post("pair", { nonce })).body, { status: "pending", code: first.body.code }, "the same code while waiting");
  // the old key still works until the new one is issued
  assert.equal((await post("next", {}, old)).status, 200);

  // the owner types the code shown on the server and approves; a sales manager can't (no list of requests: hash-pair-scope.test.ts)
  const code = String(first.body.code);
  const sales = `hp-s-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'מוכר', $2, true)`, [sales, `${sales}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'מוכר', 'manager', 'sales')`, [sales, p.plantId]);
  asUser(sales);
  fails(await api.hashPairApprove(code), /רק הבעלים/);
  asUser(uid);
  assert.deepEqual(must(await api.hashPairApprove(code)), { computer: "MAIN_SERVER" });
  fails(await api.hashPairApprove(code), /הקוד לא נמצא/);

  // another server (another nonce) gets nothing from this approval
  const other = Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");
  assert.equal((await post("pair", { nonce: other })).body.status, "pending");

  // the approved server gets a key, once; it works; the old key stops
  const done = await post("pair", { nonce, computer: "MAIN_SERVER" });
  assert.equal(done.body.status, "approved");
  assert.match(done.body.token, /^nhs_[0-9a-f]{48}$/);
  assert.equal((await post("pair", { nonce })).status, 410, "only once");
  assert.equal((await post("next", {}, done.body.token)).status, 200);
  assert.equal((await post("next", {}, old)).status, 401, "the old key is replaced");
  const stored = (await raw(`select token_hash, mode, computer from hash_sync where plant_id = $1`, [p.plantId]))[0] as { token_hash: string; mode: string; computer: string };
  assert.notEqual(stored.token_hash, done.body.token, "only the hash is stored");
  assert.equal(stored.computer, "MAIN_SERVER");
});

test("free text goes only to Grok, directly at xAI (owner 2.11: 'אין תשתמש כרגע רק בגרוק'): no Claude and no Gateway call, even with a Gateway key on the site; a refusal or no connection says so, and the log says why without the request's words", async () => {
  const ai = await import("@/lib/mes/ai/hash-intent.server");
  const realFetch = globalThis.fetch;
  const realWarn = console.warn;
  const env = { gateway: process.env.AI_GATEWAY_API_KEY, xai: process.env.XAI_API_KEY };
  process.env.AI_GATEWAY_API_KEY = "test-gateway";
  process.env.XAI_API_KEY = "test-xai";
  const called: { url: string; key: string; model: string }[] = [];
  const logged: string[] = [];
  console.warn = (...args: unknown[]) => void logged.push(args.join(" "));
  let answer: () => Response | Promise<Response>;
  const answerWith = { report: "docs", group: "invoices", from: "2026-10-01", to: "2026-10-31", customer: null, item: null, query: null, tab: null, explanation: "חשבוניות של אוקטובר" };
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    called.push({ url: String((url as { url?: string })?.url ?? url), key: new Headers(init?.headers).get("authorization") ?? "", model: JSON.parse(String(init?.body ?? "{}")).model });
    return answer();
  }) as typeof fetch;
  try {
    answer = () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answerWith) } }] }), { status: 200, headers: { "content-type": "application/json" } });
    const times: { gatewayMs?: number; backupMs?: number } = {};
    const got = await ai.askGrokForIntent("חשבוניות של החודש שעבר", "2026-11-01", times);
    assert.deepEqual([got.report, got.group, got.from, got.to], ["docs", "invoices", "2026-10-01", "2026-10-31"]);
    assert.deepEqual(called, [{ url: "https://api.x.ai/v1/chat/completions", key: "Bearer test-xai", model: "grok-4-1-fast-non-reasoning" }], "one call, straight to xAI");
    assert.ok(times.backupMs !== undefined && times.gatewayMs === undefined, "the log shows Grok's time");

    // xAI refuses: the message says it, and the log says why. Never the words of the request
    called.length = 0;
    answer = () => new Response(JSON.stringify({ code: "permission", error: "Your team has no credits. לקוח כלשהו" }), { status: 403, headers: { "content-type": "application/json" } });
    await assert.rejects(ai.askGrokForIntent("הזמנות של לקוח סודי", "2026-11-01"), /Grok סירב \(שגיאה 403\)/);
    assert.equal(called.length, 1, "no second try through the Gateway");
    assert.equal(logged.length, 1);
    assert.match(logged[0]!, /\[hash-intent\] grok 403 permission Your team has no credits/);
    assert.ok(!/סודי|כלשהו/.test(logged[0]!), logged[0]);

    answer = () => Promise.reject(new TypeError("fetch failed"));
    await assert.rejects(ai.askGrokForIntent("חשבוניות", "2026-11-01"), /Grok לא ענה/);

    // an answer that isn't the shape
    answer = () => new Response(JSON.stringify({ choices: [{ message: { content: "לא JSON" } }] }), { status: 200, headers: { "content-type": "application/json" } });
    await assert.rejects(ai.askGrokForIntent("חשבוניות", "2026-11-01"), /לא הבנתי את הבקשה/);

    // no key: says which one
    delete process.env.XAI_API_KEY;
    if (!(await import("@/lib/mes/ai/client")).xaiAvailable()) await assert.rejects(ai.askGrokForIntent("חשבוניות", "2026-11-01"), /חסר מפתח XAI_API_KEY/);
  } finally {
    globalThis.fetch = realFetch;
    console.warn = realWarn;
    if (env.gateway === undefined) delete process.env.AI_GATEWAY_API_KEY;
    else process.env.AI_GATEWAY_API_KEY = env.gateway;
    if (env.xai === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = env.xai;
  }
});

test("free text, index: a new shape asks the AI once and is learned without the customer; another customer and period need no AI; other plants don't share it", async () => {
  const { handleHashQuery, useHashStore } = await import("@/lib/mes/hash-query.server");
  const ai = await import("@/lib/mes/ai/hash-intent.server");
  useHashStore("memory");
  const uid = `ix-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל אינדקס" }));
  const { token } = must(await api.createHashToken());
  const seen: string[] = [];
  let next: HashIntent = intent({});
  ai.useIntentAsk(async (text) => {
    seen.push(text);
    return next;
  });
  const call = async (action: string, body: unknown) => {
    const res = await handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  const noAgentCalled = async () => assert.deepEqual((await call("next", {})).requests, [], "no round trip to the Hashavshevet server");
  try {
    // customers already in GOLD FLOW are found here, without the server
    await raw(`insert into customers (id, plant_id, name, customer_no, city) values ($1, $2, 'אריזות הגליל', '20700', 'כרמיאל'), ($3, $2, 'מאפיית הכרמל', '10611', 'חיפה'), ($4, $2, 'לקוח בלי מספר', '', '')`, [crypto.randomUUID(), p.plantId, crypto.randomUUID(), crypto.randomUUID()]);

    next = intent({ report: "customer", customer: "אריזות הגליל", tab: "orders", explanation: "ההזמנות של אריזות הגליל" });
    let r = must(await api.hashInterpret({ text: "איך הולך עם אריזות הגליל" }));
    assert.deepEqual(r, { kind: "open", target: { v: "customer", key: "20700", tab: "orders" }, explanation: "ההזמנות של אריזות הגליל" });
    assert.deepEqual(seen, ["איך הולך עם אריזות הגליל"]);
    await noAgentCalled();
    const rows = (await raw(`select template, report, tab, hits from hash_intent_index where plant_id = $1`, [p.plantId])) as { template: string; report: string; tab: string; hits: number }[];
    assert.deepEqual(rows, [{ template: "איך הולך עם {customer}", report: "customer", tab: "orders", hits: 0 }], "no customer's name in the index");

    // the same shape: another customer, another way to start the sentence, no AI
    r = must(await api.hashInterpret({ text: "תביא לי איך הולך עם מאפיית הכרמל" }));
    assert.deepEqual(r, { kind: "open", target: { v: "customer", key: "10611", tab: "orders" }, explanation: "ההזמנות של מאפיית הכרמל" });
    assert.equal(seen.length, 1, "the template answered");
    assert.equal(((await raw(`select hits from hash_intent_index where plant_id = $1`, [p.plantId])) as { hits: number }[])[0]!.hits, 1);

    // a period in the template: the new request's dates, not the old ones
    next = intent({ report: "docs", group: "invoices", from: `${israelYmd().slice(0, 7)}-01`, to: israelYmd() });
    must(await api.hashInterpret({ text: "על הכביש ורוצה חשבוניות החודש" }));
    assert.equal(seen.length, 2);
    const y = Number(israelYmd().slice(0, 4));
    r = must(await api.hashInterpret({ text: "על הכביש ורוצה חשבוניות בשנה שעברה" }));
    assert.deepEqual(r.kind === "open" && r.target, { v: "reports", group: "invoices", from: `${y - 1}-01-01`, to: `${y - 1}-12-31` });
    assert.equal(seen.length, 2);

    // a known request with a customer here: no AI and no server at all
    r = must(await api.hashInterpret({ text: "כמה חייב למאפיית הכרמל" }));
    assert.deepEqual(r.kind === "open" && r.target, { v: "customer", key: "10611", tab: "debt" }, "without the preposition");
    assert.equal(seen.length, 2);
    await noAgentCalled();

    // the words around the name stuck to it: nothing found → the AI gets one chance, and its shape is learned
    next = intent({ report: "customer", customer: "מאפיית הכרמל", tab: "notes" });
    const stuck = api.hashInterpret({ text: "משלוחים של מאפיית הכרמל ברחוב הרצל" });
    for (let i = 0; i < 40; i++) {
      const q = await call("next", {});
      if (q.requests.length) await call("answer", { id: q.requests[0].id, ok: true, data: { accounts: [] } });
      else await new Promise((res) => setTimeout(res, 50));
      if (seen.length === 3) break;
    }
    r = must(await stuck);
    assert.deepEqual(r.kind === "open" && r.target, { v: "customer", key: "10611", tab: "notes" });
    assert.equal(seen.length, 3);

    // AI that doesn't understand: said to the user, not learned
    next = intent({ report: "unclear", explanation: "אפשר לבקש דוחות מחשבשבת בלבד" });
    assert.deepEqual(must(await api.hashInterpret({ text: "חשבוניות ומשלוחים ביחד" })), { kind: "message", message: "אפשר לבקש דוחות מחשבשבת בלבד" });
    must(await api.hashInterpret({ text: "חשבוניות ומשלוחים ביחד" }));
    assert.equal(seen.length, 5);

    // another plant doesn't get these templates
    const other = `ix-o-${crypto.randomUUID().slice(0, 6)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים 2', $2, true)`, [other, `${other}@t.test`]);
    asUser(other);
    const p2 = must(await api.bootstrap({ plantName: "מפעל אינדקס 2" }));
    await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, 'נייר דרום', '555')`, [crypto.randomUUID(), p2.plantId]);
    next = intent({ report: "customer", customer: "נייר דרום", tab: "orders" });
    must(await api.hashInterpret({ text: "איך הולך עם נייר דרום" }));
    assert.equal(seen.length, 6, "this plant learns by itself");
  } finally {
    ai.useIntentAsk(null);
  }
});

test("free text, index: a sales agent finds only customers of his own, by the index too; another agent's customer goes to Hashavshevet with his number", async () => {
  const { handleHashQuery, useHashStore } = await import("@/lib/mes/hash-query.server");
  const ai = await import("@/lib/mes/ai/hash-intent.server");
  useHashStore("memory");
  const uid = `ia-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל אינדקס סוכן" }));
  const { token } = must(await api.createHashToken());
  await raw(`insert into customers (id, plant_id, name, customer_no, hash_agent_no) values ($1, $2, 'אריזות הגליל', '20700', 9), ($3, $2, 'מאפיית הכרמל', '10611', 4)`, [crypto.randomUUID(), p.plantId, crypto.randomUUID()]);
  const sales = `ia-s-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'ניב', $2, true)`, [sales, `${sales}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, hash_agent_no) values ($1, $2, 'ניב', 'manager', 'sales', 9)`, [sales, p.plantId]);
  const call = async (action: string, body: unknown) => {
    const res = await handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  ai.useIntentAsk(async () => {
    throw new Error("Claude לא ענה. נסו שוב");
  });
  try {
    asUser(sales);
    let r = must(await api.hashInterpret({ text: "כמה חייב אריזות הגליל" }));
    assert.deepEqual(r.kind === "open" && r.target, { v: "customer", key: "20700", tab: "debt" }, "his own");

    const asked = api.hashInterpret({ text: "כמה חייב מאפיית הכרמל" });
    let lookup: { agent: number; params: { q: string } } | null = null;
    for (let i = 0; i < 60 && !lookup; i++) {
      const q = await call("next", {});
      if (q.requests.length) {
        lookup = q.requests[0];
        await call("answer", { id: q.requests[0].id, ok: true, data: { accounts: [] } });
      } else await new Promise((res) => setTimeout(res, 100));
    }
    assert.equal(lookup!.agent, 9, "not his: Hashavshevet is asked with his number, and answers nothing");
    r = must(await asked);
    assert.deepEqual(r, { kind: "message", message: 'לא מצאתי את הלקוח "מאפיית הכרמל"' }, "the AI being down doesn't replace 'not found'");
  } finally {
    ai.useIntentAsk(null);
  }
});

test("free text, templates: a learned template never opens a customer found inside other words; what the rules fully explain doesn't touch templates", async () => {
  const { handleHashQuery, useHashStore } = await import("@/lib/mes/hash-query.server");
  const ai = await import("@/lib/mes/ai/hash-intent.server");
  useHashStore("memory");
  const uid = `it-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל תבניות" }));
  const { token } = must(await api.createHashToken());
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, 'אמיר קרטון', '30001'), ($3, $2, 'נייר דרום', '30002')`, [crypto.randomUUID(), p.plantId, crypto.randomUUID()]);
  await raw(`insert into hash_intent_index (plant_id, template, report, tab) values ($1, 'ההזמנות {customer}', 'customer', 'orders')`, [p.plantId]);
  const seen: string[] = [];
  ai.useIntentAsk(async (text) => {
    seen.push(text);
    return intent({ report: "search", query: "1640" });
  });
  const hits = async () => ((await raw(`select hits from hash_intent_index where plant_id = $1`, [p.plantId])) as { hits: number }[])[0]!.hits;
  const call = async (action: string, body: unknown) => {
    const res = await handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  /** the server agent answers every lookup with nothing, until the request is done */
  const withEmptyAgent = async <T>(asked: Promise<T>): Promise<T> => {
    let done = false;
    void asked.finally(() => (done = true));
    while (!done) {
      const q = await call("next", {});
      for (const r of q.requests) await call("answer", { id: r.id, ok: true, data: { accounts: [] } });
      await new Promise((res) => setTimeout(res, 30));
    }
    return asked;
  };
  try {
    // the template's slot caught "קרטון 1640": not the customer "אמיר קרטון", and not on the list. Not known to be a customer → the AI, with no wait for Hashavshevet
    const r = must(await withEmptyAgent(api.hashInterpret({ text: "כל ההזמנות של קרטון 1640" })));
    assert.deepEqual(r, { kind: "open", target: { v: "search", q: "1640", all: "1" }, explanation: "חיפוש: 1640" });
    assert.deepEqual(seen, ["כל ההזמנות של קרטון 1640"]);
    assert.equal(await hits(), 0);

    // explained to the end by the rules: same answer as in the browser, the template isn't touched
    assert.deepEqual(must(await api.hashInterpret({ text: "ההזמנות של נייר דרום" })), { kind: "open", target: { v: "customer", key: "30002", tab: "orders" }, explanation: "ההזמנות של נייר דרום" });
    const open = must(await api.hashInterpret({ text: "ההזמנות הפתוחות" }));
    assert.equal(open.kind === "open" && open.target.open, "1", "open orders, not a customer named 'הפתוחות'");
    assert.equal(await hits(), 0);
    assert.equal(seen.length, 1, "no AI");
  } finally {
    ai.useIntentAsk(null);
  }
});

test("free text: the AI step has a ceiling of 6 seconds; after it the rules' reading, or a message", async () => {
  const { handleHashQuery, useHashStore } = await import("@/lib/mes/hash-query.server");
  const ai = await import("@/lib/mes/ai/hash-intent.server");
  useHashStore("memory");
  const uid = `iu-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל תקרה" }));
  const { token } = must(await api.createHashToken());
  ai.useIntentAsk(() => new Promise(() => {}));
  try {
    // nothing the rules understood: a message, at the ceiling
    let started = Date.now();
    fails(await api.hashInterpret({ text: "חשבוניות ומשלוחים ביחד" }), /לא הספקתי/);
    assert.ok(Date.now() - started < 8000, `took ${Date.now() - started} ms`);
    // a name the rules read: looked up without waiting for the AI any longer
    started = Date.now();
    const asked = api.hashInterpret({ text: "הזמנות גלובוס" });
    for (let i = 0; i < 100; i++) {
      const res = await handleHashQuery(new Request("http://t/api/hash-query/next", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: "{}" }), "next");
      const q = (await res.json()) as { requests: { id: string }[] };
      if (q.requests.length) {
        await handleHashQuery(new Request("http://t/api/hash-query/answer", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ id: q.requests[0]!.id, ok: true, data: { accounts: [{ key: "40100", name: "גלובוס", city: "" }] } }) }), "answer");
        break;
      }
      await new Promise((res) => setTimeout(res, 100));
    }
    const r = must(await asked);
    assert.deepEqual(r.kind === "open" && r.target, { v: "customer", key: "40100", tab: "orders" });
    assert.ok(Date.now() - started < 9000, `took ${Date.now() - started} ms`);
  } finally {
    ai.useIntentAsk(null);
  }
});

test("free text, live round 1.11: the AI's mistakes don't reach the user, a request with no report asks no one, and words that aren't a customer don't wait for Hashavshevet", async () => {
  const { handleHashQuery, useHashStore } = await import("@/lib/mes/hash-query.server");
  const ai = await import("@/lib/mes/ai/hash-intent.server");
  useHashStore("memory");
  const uid = `il-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל סיבוב חי" }));
  const { token } = must(await api.createHashToken());
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, 'קרמיקה יפו', '71128'), ($3, $2, 'מעדני הצפון', '71615')`, [crypto.randomUUID(), p.plantId, crypto.randomUUID()]);
  const today = israelYmd();
  const year = today.slice(0, 4);
  const month = `${today.slice(0, 7)}-01`;
  let aiCalls = 0;
  let next: HashIntent = intent({});
  ai.useIntentAsk(async () => {
    aiCalls++;
    return next;
  });
  const call = async (action: string, body: unknown) => {
    const res = await handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  /** the fake server agent answers at once. In this test most requests never reach it */
  let agentCalls = 0;
  const agent = async <T>(asked: Promise<T>, accounts: unknown[] = []): Promise<T> => {
    let done = false;
    void asked.finally(() => (done = true));
    while (!done) {
      const q = await call("next", {});
      for (const r of q.requests) {
        agentCalls++;
        await call("answer", { id: r.id, ok: true, data: { accounts } });
      }
      await new Promise((res) => setTimeout(res, 20));
    }
    return asked;
  };
  const ask = (text: string, accounts: unknown[] = []) => agent(api.hashInterpret({ text }), accounts).then(must);
  const opens = (r: Awaited<ReturnType<typeof ask>>) => (r.kind === "open" ? r.target : r);
  try {
    // orders with no date opened this month only
    next = intent({ report: "docs", group: "orders", customer: "קרמיקה יפו", from: month, to: today });
    assert.deepEqual(opens(await ask("אני על הכביש רוצה הזמנות של קרמיקה יפו")), { v: "customer", key: "71128", tab: "orders" });
    // a return with no date opened today only
    next = intent({ report: "docs", group: "returns", customer: "קרמיקה יפו", from: today, to: today });
    assert.deepEqual(opens(await ask("על הכביש מה הוחזר מקרמיקה יפו")), { v: "reports", group: "returns", from: `${year}-01-01`, to: today, key: "71128" });
    // a period the AI dropped
    next = intent({ report: "customer", customer: "קרמיקה יפו", tab: "orders" });
    assert.deepEqual(opens(await ask("על הכביש מה קרמיקה יפו הזמינו מאז 1.7.26")), { v: "reports", group: "orders", from: "2026-07-01", to: today, key: "71128" });
    // a number the AI called a customer
    next = intent({ report: "customer", customer: "40655", tab: "debt" });
    assert.deepEqual(opens(await ask("על הכביש מה עם המספר 40655")), { v: "search", q: "40655", all: "1" });
    // a search for the whole sentence
    next = intent({ report: "search", query: "מבלט W1043 על הכביש" });
    assert.deepEqual(opens(await ask("מבלט W1043 על הכביש")), { v: "search", q: "W1043", all: "1" });
    // no report by agent, even when the AI opens every customer
    next = intent({ report: "customers" });
    assert.equal((await ask("הלקוחות של ניב")).kind, "message");
    assert.equal(agentCalls, 0, "none of these asked Hashavshevet: the customer is on the list");
    const askedAi = aiCalls;

    // no report: a message at once, with no AI and no wait for Hashavshevet
    next = intent({ report: "debts" });
    for (const [text, message] of [
      ["מי הלקוח הכי גדול שלנו", /דירוג/],
      ["וואלה איזה לקוח קונה הכי הרבה", /דירוג/],
      ["אפשר לשלוח את חשבונית 38412 ללקוח במייל", /רק מציגים/],
      ["תדפיס את התעודה האחרונה", /רק מציגים/],
      ["כמה גליונות נייר יש במלאי", /מלאי/],
      ["כמה ימי חופש נשארו לי השנה", /לא זיהיתי/],
    ] as const) {
      const r = await ask(text);
      assert.equal(r.kind, "message", text);
      assert.match((r as { message: string }).message, message, text);
    }
    assert.equal(aiCalls, askedAi, "no AI");
    assert.equal(agentCalls, 0, "no Hashavshevet");

    // by a sales agent (owner 5.11: "תאפשר את זה בהרשאת הבעלים"): the owner gets the report, with no AI and no wait for Hashavshevet. The screen finds the agent
    const thisYear = { from: `${israelYmd().slice(0, 4)}-01-01`, to: israelYmd() };
    assert.deepEqual(opens(await ask("אני מבקשת את ההזמנות של הסוכן משה לוי")), { v: "agentSales", name: "משה לוי", group: "orders", ...thisYear });
    assert.deepEqual(opens(await ask("הפקת דוח חשבוניות של סוכנת דנה - מ 1 לינואר עד היום")), { v: "agentSales", name: "דנה", group: "invoices", ...thisYear });
    assert.deepEqual(opens(await ask("תייצר דוח מכירות לסוכן")), { v: "agentSales", group: "invoices", ...thisYear });
    assert.equal(aiCalls, askedAi, "no AI");
    assert.equal(agentCalls, 0, "no Hashavshevet");
    // an agent as background: the owner gets what was asked, through the AI, not this report
    next = intent({ report: "customer", customer: "מעדני הצפון", tab: "orders" });
    assert.deepEqual(opens(await ask("הסוכן שלנו בדרום התקשר ואמר שהלקוח כועס, תפתח לי את הכרטיס של מעדני הצפון")), { v: "customer", key: "71615", tab: "orders" });
    // a wording the rules don't read: the AI proposes the report, and the owner gets it. Nobody learns it
    next = intent({ report: "agent", customer: "דני", group: "invoices", from: `${israelYmd().slice(0, 4)}-01-01`, to: israelYmd() });
    const proposal = await ask("אני צריך את הפילוח של מה שמכר דני הסוכן השנה");
    assert.deepEqual(opens(proposal), { v: "agentSales", name: "דני", group: "invoices", ...thisYear });
    assert.equal((await raw<{ n: string }>(`select count(*)::text as n from hash_intent_index where plant_id = $1 and report = 'agent'`, [p.plantId]))[0]!.n, "0");
    const { saveAgents } = await import("@/lib/mes/hash-query.server");
    await saveAgents(p.plantId, [{ no: 8, name: "דנה ברק" }]);
    // owner 6.11, live: "כמה מכרה X מתחילת 2026" got "לא זיהיתי". An agent marked on the workers screen is in the index too, also one the list from Hashavshevet lacks
    const marked = `hi-m-${crypto.randomUUID().slice(0, 6)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'רוני', $2, true)`, [marked, `${marked}@t.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles, hash_agent_no) values ($1, $2, 'רוני', 'manager', 'sales', 14)`, [marked, p.plantId]);
    assert.deepEqual(opens(await ask("כמה מכרה רוני מתחילת 2026")), { v: "agentSales", agent: "14", group: "invoices", from: "2026-01-01", to: israelYmd() });
    assert.deepEqual(opens(await ask('כל ההזמנות שבוצעו ע"י סוכנת רוני')), { v: "agentSales", agent: "14", group: "orders", ...thisYear });
    // owner 7.11: "סוכנת ב כן מסומנת כסוכנת" — marked as an agent with no Hashavshevet number: found by the name, and the screen finds the number
    const named = `hi-n-${crypto.randomUUID().slice(0, 6)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'שקד', $2, true)`, [named, `${named}@t.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles, sales_agent) values ($1, $2, 'שקד', 'operator', '', true)`, [named, p.plantId]);
    assert.deepEqual(opens(await ask("כמה מכרה שקד מתחילת 2026")), { v: "agentSales", name: "שקד", group: "invoices", from: "2026-01-01", to: israelYmd() });
    // the owner's browser gets the names, and nobody else's does
    assert.deepEqual(must(await api.hashAgentNames()).filter((a) => a.no === 14), [{ no: 14, name: "רוני" }]);
    // the name alone, from the list
    assert.deepEqual(opens(await ask("כמה מכרה דנה השנה")), { v: "agentSales", agent: "8", group: "invoices", ...thisYear });
    // the same name on the customer list, where the rules are sure of the customer: asked, not guessed (owner 6.11)
    await saveAgents(p.plantId, [{ no: 8, name: "דנה ברק" }, { no: 15, name: "מעדני גל" }]);
    const both = must(await api.hashInterpret({ text: "חשבוניות של מעדני" }));
    assert.equal(both.kind, "options");
    assert.deepEqual((both as { options: { label: string }[] }).options.map((o) => o.label), ["הסוכן מעדני גל", "הלקוח מעדני הצפון"]);
    await saveAgents(p.plantId, [{ no: 8, name: "דנה ברק" }]);
    // an agent's AI answer never opens it: only the rules do, and only for the owner
    const admin = `hi-a-${crypto.randomUUID().slice(0, 6)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'מנהלת', $2, true)`, [admin, `${admin}@t.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'מנהלת', 'manager', 'admin')`, [admin, p.plantId]);
    const fieldAgent = `hi-g-${crypto.randomUUID().slice(0, 6)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'דנה', $2, true)`, [fieldAgent, `${fieldAgent}@t.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles, hash_agent_no) values ($1, $2, 'דנה', 'manager', 'sales', 8)`, [fieldAgent, p.plantId]);
    for (const who of [admin, fieldAgent]) {
      asUser(who);
      for (const text of ["הפקת דוח חשבוניות של סוכנת דנה - מ 1 לינואר עד היום", "דוח מכירות לפי סוכן", "החשבוניות של הסוכן משה לוי"]) {
        const r = must(await api.hashInterpret({ text }));
        assert.deepEqual(r, { kind: "message", message: NO_REPORT.agent }, text);
      }
    }
    assert.deepEqual(must(await api.hashAgentNames()), []);
    // the AI proposing it doesn't help them, and the agents' index isn't read for them
    next = intent({ report: "agent", customer: "ענבל", group: "invoices" });
    assert.deepEqual(must(await api.hashInterpret({ text: "מכירות של ענבל בינואר" })), { kind: "message", message: NO_REPORT.agent });
    assert.notEqual((must(await api.hashInterpret({ text: "כמה מכרה דנה השנה" })) as { kind: string }).kind, "open", "the index isn't theirs");
    asUser(uid);
    const aiBefore = aiCalls;

    // said in words: no AI
    assert.deepEqual(opens(await ask("תעודת משלוח חמש שלוש אחד אחד שתיים")), { v: "search", q: "53112", all: "1" });
    assert.deepEqual(opens(await ask("חשבונית ארבעים וחמש אלף מאה ושתיים")), { v: "search", q: "45102", all: "1" });
    assert.deepEqual(opens(await ask("פק ע שבעים ושבעה אלף ארבעים ואחד")), { v: "search", q: "77041", all: "1" });
    assert.deepEqual(opens(await ask("מבלט דאבל יו 1043")), { v: "search", q: "W1043", all: "1" });
    assert.equal(aiCalls, aiBefore);

    // words with no sign they're a customer: the AI first, no round trip to Hashavshevet
    next = intent({ report: "unclear", explanation: "אין דוח של הזמנות מבוטלות" });
    assert.deepEqual(await ask("הזמנות מבוטלות"), { kind: "message", message: "אין דוח של הזמנות מבוטלות" });
    assert.equal(agentCalls, 0, "not looked up");
    assert.equal(aiCalls, aiBefore + 1);

    // the AI confirmed a customer who isn't on the list: only then Hashavshevet
    next = intent({ report: "customer", customer: "גלובוס", tab: "invoices" });
    assert.deepEqual(opens(await ask("חשבוניות גלובוס", [{ key: "40100", name: "גלובוס", city: "" }])), { v: "customer", key: "40100", tab: "invoices" });
    assert.equal(agentCalls, 1);

    // "של X" not on the list: the report is clear. Hashavshevet with no AI, and a bad template doesn't beat the rules
    await raw(`insert into hash_intent_index (plant_id, template, report, grp) values ($1, 'הזמנות של {customer}', 'docs', 'orders'), ($1, 'הזמנות {customer}', 'docs', 'orders')`, [p.plantId]);
    const beforeAi = aiCalls;
    assert.deepEqual(opens(await ask("הזמנות של סוכנת ה", [{ key: "12400", name: "סוכנת ה", city: "" }])), { v: "customer", key: "12400", tab: "orders" });
    assert.equal(aiCalls, beforeAi, "no AI");
    // and when the rules aren't sure, an old template that keeps "this month" doesn't open it. The AI's same mistake doesn't either
    next = intent({ report: "docs", group: "orders", customer: "סוכנת ה", from: month, to: today });
    assert.deepEqual(opens(await ask("הזמנות סוכנת ה", [{ key: "12400", name: "סוכנת ה", city: "" }])), { v: "customer", key: "12400", tab: "orders" });
    // on the list too: the template is checked before it opens
    assert.deepEqual(opens(await ask("הזמנות מעדני הצפון")), { v: "customer", key: "71615", tab: "orders" });

    // the AI's message, not "customer not found" on words that aren't a customer
    next = intent({ report: "unclear", explanation: "לא ברור איזה דוח" });
    assert.deepEqual(await ask("הזמנות של משהו מוזר מאוד"), { kind: "message", message: "לא ברור איזה דוח" });
    // the AI is down and the rules read only words: a message, not a search on them
    ai.useIntentAsk(async () => {
      throw new Error("Claude לא ענה. נסו שוב");
    });
    fails(await api.hashInterpret({ text: "גולדפק" }), /Claude לא ענה/);
    // the AI is down: what the rules understood, with a search in Hashavshevet
    ai.useIntentAsk(async () => {
      throw new Error("Claude לא ענה. נסו שוב");
    });
    assert.deepEqual(opens(await ask("כמה חייב גלובוס", [{ key: "40100", name: "גלובוס", city: "" }])), { v: "customer", key: "40100", tab: "debt" });

    // the owner can read what was learned; nobody else can
    const shapes = must(await api.hashLearnedShapes());
    assert.ok(shapes.some((t) => t.template === "הזמנות של {customer}" && t.report === "docs" && t.group === "orders"), JSON.stringify(shapes));
    const seller = `il-s-${crypto.randomUUID().slice(0, 6)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'מוכר', $2, true)`, [seller, `${seller}@t.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'מוכר', 'manager', 'sales')`, [seller, p.plantId]);
    asUser(seller);
    assert.deepEqual(must(await api.hashLearnedShapes()), []);
    asUser(uid);

    // what was learned: no template that opens a month for a customer
    const learned = (await raw(`select template, report, tab from hash_intent_index where plant_id = $1`, [p.plantId])) as { template: string; report: string; tab: string }[];
    assert.ok(!learned.some((t) => t.report === "docs" && t.template.includes("{customer}") && !t.template.includes("{period}") && !["הזמנות של {customer}", "הזמנות {customer}"].includes(t.template)), JSON.stringify(learned));
  } finally {
    ai.useIntentAsk(null);
  }
});
