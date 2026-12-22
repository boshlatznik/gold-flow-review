// דוחות חשבשבת — שאילתא ישירה, קריאה בלבד (בעלים 1.11.2026: "בקשה ספציפית לא בדיקה אוטומטית ... תגש באותו הרגע למסד
// הנתונים"; "אדמיניסטרציה - בעלים - סוכן שטח את שלו"; "יופיע משניהם"; "החל מ 2020"; הזמנה חוזרת — "שתי האפשרויות", "ההזמנה
// הקודמת - ניתן לעריכה"; "תבדוק שאתה לא מגזים בכמות הבקשות מ NEON"). הסוכן בשרת חשבשבת מדומה כאן: שואל /next, עונה ב־/answer.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { canOpen } from "@/lib/mes/rules/roles";
import { phoneScreen } from "@/lib/mes/rules/phone";
import {
  DOC_GROUPS,
  HASH_QUEUE_LIFE_S,
  HASH_WAIT,
  agentTies,
  agentTiesText,
  codeKey,
  DEBIT_DC,
  owes,
  cleanAccount,
  hashAgentWait,
  hashScope,
  itemsOf,
  ledgerRows,
  lineStatus,
  noteInvoiced,
  openItems,
  orderStatus,
  parseHashParams,
  repeatLines,
  shapeHashAnswer,
  cleanDoc,
  cleanLine,
  currencySign,
  lineCurrency,
  moneyText,
  priceCell,
  priceText,
  sumByCurrency,
  sumsText,
  type HashAnswers,
} from "@/lib/mes/rules/hash-query";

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

// שורות כמו שחזרו מחשבשבת ב־29.10 (הזמנה 22150 של לקוח ב: 72,000 צלחות, מחיר 0.26, הזמנת לקוח 5282)
const ORDER = { id: 94678, type: 6, typeName: "הזמנה", number: 22150, date: "2026-08-03T00:00:00", due: "2026-11-30T00:00:00", accountKey: "10194", accountName: 'לקוח ב בע"מ', customerPo: "5282", reference: null, total: 29429, net: 24940, agent: 0, cancelled: 0, remarks: null };
const NOTE = { ...ORDER, id: 95000, type: 4, typeName: "תעודת משלוח", number: 82872, date: "2026-08-20T00:00:00", reference: 22150, total: 0, net: 0 };
const LINE = { id: 185775, docId: 94678, line: 1, itemKey: "MY180127", itemName: "ג'בטה קרייזי מיט 2 יח + צלחות צ'יפס 6 יח", qty: 72000, price: 0.26, total: 18720, details: "צלחות", alterNum: "MY180127", baseId: 0, due: "2026-11-30T00:00:00", closedQty: 2600, supplied: 28800, invoiced: 28800 };

test("rules: who sees what — owner and admin all, a sales agent by his Hashavshevet number, a marked worker too; plain workers and production never", () => {
  assert.deepEqual(hashScope({ role: "manager", roles: ["owner"] }), { all: true });
  assert.deepEqual(hashScope({ role: "manager", roles: ["admin"] }), { all: true });
  assert.deepEqual(hashScope({ role: "manager", roles: ["sales"], hashAgentNo: 8 }), { agent: 8 });
  assert.throws(() => hashScope({ role: "manager", roles: ["sales"], hashAgentNo: null }), /מספר הסוכן בחשבשבת/);
  assert.deepEqual(hashScope({ role: "operator", roles: [], salesAgent: true, hashAgentNo: 11 }), { agent: 11 }, "עובד א — worker marked agent");
  assert.throws(() => hashScope({ role: "operator", roles: [] }), /לא בתפקיד/);
  assert.throws(() => hashScope({ role: "manager", roles: ["production"] }), /לא בתפקיד/);
  // the page itself (screen gate) — same people
  assert.equal(canOpen({ role: "manager", roles: ["sales"] }, "/hash"), true);
  assert.equal(canOpen({ role: "manager", roles: ["admin"] }, "/hash"), true);
  assert.equal(canOpen({ role: "operator", roles: [], salesAgent: true }, "/hash"), true);
  assert.equal(canOpen({ role: "operator", roles: [] }, "/hash"), false);
  assert.equal(canOpen({ role: "manager", roles: ["print"] }, "/hash"), false);
  // a sales manager opens orders now (his own customers — checked in the server)
  assert.equal(canOpen({ role: "manager", roles: ["sales"] }, "/order"), true);
  assert.equal(phoneScreen("/hash"), true, "the agent's page is a phone screen");
});

test("rules: parameters are checked, dates never before 2020, the agent list only for all-scope", () => {
  assert.throws(() => parseHashParams("search", { q: "a" }), /2 תווים/);
  assert.deepEqual(parseHashParams("search", { q: " BOX16\n" }), { kind: "search", q: "BOX16", all: false });
  assert.deepEqual(parseHashParams("docs", { group: "notes", from: "2018-05-01", to: "2026-10-31" }), { kind: "docs", group: "notes", from: "2020-01-01", to: "2026-10-31", key: "" });
  assert.throws(() => parseHashParams("docs", { group: "notes", from: "2026-11-01", to: "2026-10-01" }), /אחרי/);
  assert.throws(() => parseHashParams("docs", { group: "purchases", from: "2026-01-01", to: "2026-02-01" }), /לא מוכר/);
  assert.throws(() => parseHashParams("lines", { ids: [] }), /לא סומנו/);
  assert.throws(() => parseHashParams("lines", { ids: Array.from({ length: 41 }, (_, i) => i + 1) }), /עד 40/);
  assert.throws(() => parseHashParams("drop table", {}), /לא מוכרת/);
  // the groups are the company's DocumentsDef numbers (not IMOVEIN codes)
  assert.deepEqual(DOC_GROUPS.notes.ids, [4, 10, 119, 135]);
  assert.ok((DOC_GROUPS.orders.ids as readonly number[]).includes(6) && (DOC_GROUPS.invoices.ids as readonly number[]).includes(37));
});

test("rules: the server agent asks the site often only while someone has the page open; otherwise it is told, and 90 s is only the fallback when a ring is lost. Neon is not in the loop", () => {
  const night = new Date("2026-11-01T22:30:00Z"); // 00:30 Israel, Monday night
  const day = new Date("2026-11-02T08:00:00Z"); // 10:00 Israel, Monday
  assert.equal(hashAgentWait(day, null), HASH_WAIT.work);
  assert.equal(hashAgentWait(night, null), HASH_WAIT.idle);
  assert.equal(hashAgentWait(night, night.getTime() - 30_000), HASH_WAIT.awake, "someone opened the page");
  assert.equal(hashAgentWait(night, night.getTime() - 5 * 60_000), HASH_WAIT.idle);
  assert.deepEqual([HASH_WAIT.work, HASH_WAIT.idle], [90, 90], "owner approved on 4.11: 90 s is the fallback when a ring is lost, so a report can wait up to 90 s instead of 15");
  assert.ok(HASH_WAIT.idle < HASH_QUEUE_LIFE_S, "and it stays below the queue's life: a question whose ring was lost is still there at the next call");
});

test("rules: order status from the chain; note invoiced; items a customer buys; debts from the ledger", () => {
  assert.equal(lineStatus({ qty: 100, supplied: 0 }), "open");
  assert.equal(lineStatus({ qty: 100, supplied: 40 }), "partial");
  assert.equal(lineStatus({ qty: 100, supplied: 100 }), "supplied");
  assert.equal(lineStatus({ qty: 100, supplied: 90, closedQty: 10 }), "closed");
  assert.equal(orderStatus([{ qty: 100, supplied: 100 }, { qty: 50, supplied: 0 }]), "partial");
  assert.equal(orderStatus([{ qty: 100, supplied: 100 }, { qty: 50, supplied: 40, closedQty: 10 }]), "closed");
  assert.equal(noteInvoiced([{ qty: 10, invoiced: 0 }]), "none");
  assert.equal(noteInvoiced([{ qty: 10, invoiced: 10 }]), "invoiced");

  const docs = [cleanDoc(ORDER), cleanDoc({ ...ORDER, id: 2, number: 22300, date: "2026-10-12T00:00:00" })];
  const lines = [cleanLine(LINE), cleanLine({ ...LINE, id: 9, docId: 2, qty: 14000, price: 0.3 })];
  const items = itemsOf(docs, lines, 2026);
  assert.equal(items.length, 1);
  assert.deepEqual([items[0]!.orders, items[0]!.qtyYear, items[0]!.lastPrice, items[0]!.lastDocNumber, items[0]!.lastLineId], [2, 86000, 0.3, 22300, 9], "the last order's price and line");

  // OT2016 (checked 1.11 on the server): Accounts.Balance = credit − debit, debit = DebitCredit 1 — a customer who owes is negative there
  assert.equal(DEBIT_DC, 1);
  assert.equal(owes(-3363), 3363);
  assert.equal(owes(1200), -1200, "in credit");
  assert.equal(cleanAccount({ key: "10122", balance: -3363 }).balance, 3363);
  const moves = [
    { date: "2026-09-01", due: "2026-10-01", details: "חשבונית 41022", ref: "41022", docType: 1, dc: 1, amount: 9800, matched: false },
    { date: "2026-10-01", due: "2026-11-30", details: "חשבונית 41180", ref: "41180", docType: 1, dc: 1, amount: 21300, matched: false },
    { date: "2026-08-01", due: "2026-09-01", details: "חשבונית 40900", ref: "40900", docType: 1, dc: 1, amount: 5000, matched: true },
    { date: "2026-09-15", due: null, details: "קבלה", ref: "77", docType: 31, dc: 0, amount: 5000, matched: true },
  ];
  const open = openItems(moves, 1, "2026-11-01");
  assert.deepEqual(open.map((o) => [o.ref, o.overdueDays]), [["41022", 31], ["41180", 0]]);
  const rows = ledgerRows(moves, 1, 100);
  assert.equal(rows.at(-1)!.balance, 100 + 9800 + 21300 + 5000 - 5000);
});

test("rules: repeat order lines keep the last qty and price, say where they came from, and flag items new to GOLD FLOW; codeKey = items.code_key", async () => {
  const uid = `hq-k-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מק״טים" }));
  for (const code of ["PAC16002-D2", "Dot 165931", "קופסה-א.12"]) {
    await raw(`insert into items (id, plant_id, item_code, description) values ($1, $2, $3, 'x')`, [crypto.randomUUID(), p.plantId, code]);
    const db = ((await raw(`select code_key from items where plant_id = $1 and item_code = $2`, [p.plantId, code]))[0] as { code_key: string }).code_key;
    assert.equal(codeKey(code), db, `codeKey(${code}) = items.code_key`);
  }
  const rl = repeatLines(
    [{ ...cleanLine(LINE), docNumber: 22150, docDate: "2026-08-03" }, { ...cleanLine({ ...LINE, id: 2, itemKey: "PAC16002 D2", qty: 500, price: 1.2 }), docNumber: 22000, docDate: "2026-07-01" }],
    new Set([codeKey("PAC16002-D2")]),
  );
  assert.deepEqual(rl.map((l) => [l.itemCode, l.qty, l.unitPrice, l.known]), [["PAC16002 D2", "500", "1.2", true], ["MY180127", "72000", "0.26", false]], "oldest first, last qty and price");
  assert.match(rl[1]!.src, /הזמנה 22150 · 03\.08\.26 · פריט חדש ב־GOLD FLOW/);
});

test("shaping: a customer card from raw rows — order 22150 partly supplied, its note invoiced, the item with its last price", () => {
  const d = shapeHashAnswer({ kind: "customer", key: "10194" }, {
    accounts: [{ key: "10194", name: 'לקוח ב בע"מ', city: "באר יעקב", balance: 12000, agent: 8, agentName: "סוכנת ב", terms: "שוטף + 60", lastDate: "2026-08-20T00:00:00" }],
    docs: [ORDER, NOTE],
    lines: [LINE, { ...LINE, id: 187302, docId: 95000, qty: 28800, baseId: 185775, supplied: 0, invoiced: 28800, closedQty: 0 }],
    scope: { full: 1 },
  }, "2026-11-01") as HashAnswers["customer"];
  assert.equal(d.full, true);
  assert.equal(d.docs.find((x) => x.number === 22150)!.state!.label, "סופקה חלקית");
  assert.equal(d.docs.find((x) => x.number === 82872)!.state!.label, "חויבה");
  assert.equal(d.openOrders, 1);
  assert.deepEqual([d.items[0]!.itemKey, d.items[0]!.lastPrice], ["MY180127", 0.26]);
  assert.equal(d.account!.agentName, "סוכנת ב");
});

test("relay: a request waits for the server agent and comes back shaped; the agent's scope is in the request; a wrong key gets 401; nobody reads another's answer", async () => {
  const { handleHashQuery, useHashStore } = await import("@/lib/mes/hash-query.server");
  useHashStore("memory");
  const uid = `hq-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל דוחות חשבשבת" }));
  const { token } = must(await api.createHashToken());
  const call = async (action: string, body: unknown, key = token) => {
    const res = await handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${key}` }, body: JSON.stringify(body) }), action);
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  assert.equal((await call("next", {}, "nhs_" + "0".repeat(48))).status, 401);
  assert.equal((await call("next", {}, "bad")).status, 401);

  // the page wakes the agent: info marks "awake" → the next poll comes fast
  const info = must(await api.hashInfo());
  assert.deepEqual([info.scope, info.online, info.canOpenOrder], ["all", false, true]);
  let next = await call("next", { computer: "MAIN_SERVER", version: "1.0.0" });
  assert.equal(next.status, 200);
  assert.equal(next.body.wait, HASH_WAIT.awake);
  assert.equal(next.body.requests.length, 0);
  assert.equal(must(await api.hashInfo()).online, true, "seen just now");

  /** the fake server agent: answer every request it gets with rows for its kind */
  const seen: { params: any; agent: number }[] = [];
  const agent = async (rows: (params: any, agent: number) => unknown) => {
    for (let i = 0; i < 60; i++) {
      next = await call("next", { done: [] });
      if (next.body.requests.length) {
        for (const r of next.body.requests) {
          seen.push({ params: r.params, agent: r.agent });
          assert.equal((await call("answer", { id: r.id, ok: true, data: rows(r.params, r.agent), ms: 12 })).status, 200);
        }
        return;
      }
      await new Promise((res) => setTimeout(res, 100));
    }
    throw new Error("no request reached the agent");
  };

  /** the next request that reaches the agent (the screen's call may not have queued it yet) */
  const nextRequest = async () => {
    for (let i = 0; i < 60; i++) {
      next = await call("next", {});
      if (next.body.requests.length) return next.body.requests[0] as { id: string; agent: number; params: any };
      await new Promise((res) => setTimeout(res, 100));
    }
    throw new Error("no request reached the agent");
  };

  // owner: all scope (agent 0)
  const asked = api.hashAsk({ kind: "doc", params: { id: 94678 } });
  await agent(() => ({ doc: [{ ...ORDER, address: "האשל 3", city: "באר יעקב", phone: "", details: "", weight: "" }], lines: [LINE], parents: [], children: [NOTE] }));
  const got = must(await asked);
  assert.equal(got.done, true);
  const doc = (got as { done: true; data: HashAnswers["doc"] }).data;
  assert.deepEqual([doc.doc!.number, doc.doc!.customerPo, doc.lines[0]!.state!.label, doc.children[0]!.number], [22150, "5282", "סופקה חלקית", 82872]);
  assert.equal(seen.at(-1)!.agent, 0);

  // an error in Hashavshevet comes back as a clear message
  const bad = api.hashAsk({ kind: "search", params: { q: "BOX16" } });
  await call("answer", { id: (await nextRequest()).id, ok: false, error: "Timeout expired" });
  fails(await bad, /חשבשבת: Timeout expired/);

  // a sales manager: his Hashavshevet number goes into the request; without a number — a clear message, no request
  const sales = `hq-s-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'סוכנת ב', $2, true)`, [sales, `${sales}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'סוכנת ב', 'manager', 'sales')`, [sales, p.plantId]);
  asUser(sales);
  fails(await api.hashAsk({ kind: "customers", params: {} }), /מספר הסוכן בחשבשבת/);
  fails(await api.hashAsk({ kind: "agents", params: {} }), /לבעלים ולאדמיניסטרציה|מספר הסוכן/);
  await raw(`update members set hash_agent_no = 8 where user_id = $1`, [sales]);
  fails(await api.hashAsk({ kind: "agents", params: {} }), /לבעלים ולאדמיניסטרציה/);
  const mine = api.hashAsk({ kind: "customers", params: {} });
  await agent(() => ({ accounts: [{ key: "10194", name: "לקוח ב", agent: 8 }] }));
  must(await mine);
  assert.equal(seen.at(-1)!.agent, 8, "the agent's number is in the query");

  // sales by agent (owner 5.11: "תאפשר את זה בהרשאת הבעלים"): refused on the server for everyone else, before anything reaches Hashavshevet
  const byAgent = (agent: unknown, group = "invoices") => ({ kind: "docs", params: { group, from: "2026-01-01", to: "2026-11-05", key: "", agent } });
  const before = seen.length;
  fails(await api.hashAsk(byAgent(8)), /לבעלים בלבד/);
  fails(await api.hashAsk(byAgent(9)), /לבעלים בלבד/);
  assert.equal(must(await api.hashInfo()).canAgentSales, false);
  const adminId = `hq-a-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'מנהלת', $2, true)`, [adminId, `${adminId}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'מנהלת', 'manager', 'admin')`, [adminId, p.plantId]);
  asUser(adminId);
  fails(await api.hashAsk(byAgent(8)), /לבעלים בלבד/);
  assert.equal(must(await api.hashInfo()).canAgentSales, false);
  next = await call("next", {});
  assert.equal(next.body.requests.length, 0, "nothing reached the server agent");
  assert.equal(seen.length, before);

  // the owner: the agent's number goes into the query, as for the agent himself (his customers and his documents). A dollar invoice isn't added to shekels; a cancelled one isn't counted
  asUser(uid);
  assert.equal(must(await api.hashInfo()).canAgentSales, true);
  fails(await api.hashAsk(byAgent(0)), /סוכן לא תקין/);
  fails(await api.hashAsk(byAgent("x")), /סוכן לא תקין/);
  const sales8 = api.hashAsk(byAgent(8));
  await agent(() => ({
    docs: [
      { ...ORDER, id: 1, type: 1, typeName: "חשבונית מס", number: 501, total: 1170, net: 1000, currency: 'ש"ח', agent: 8 },
      { ...ORDER, id: 2, type: 1, typeName: "חשבונית מס", number: 502, total: 585, net: 500, currency: 'ש"ח', agent: 0 },
      { ...ORDER, id: 3, type: 35, typeName: "ח-ן יצוא", number: 503, total: 300, net: 0, vatFree: 300, currency: "$", agent: 8 },
      { ...ORDER, id: 4, type: 1, typeName: "חשבונית מס", number: 504, total: 9999, net: 9999, currency: 'ש"ח', agent: 8, cancelled: 1 },
      { ...ORDER, id: 5, type: 1, typeName: "חשבונית מס", number: 505, total: 117, net: 100, currency: 'ש"ח', agent: 10 },
    ],
    lines: [],
  }));
  const report = (must(await sales8) as { done: true; data: HashAnswers["docs"] }).data;
  assert.equal(seen.at(-1)!.agent, 8);
  assert.equal(seen.at(-1)!.params.kind, "docs");
  assert.deepEqual(report.sums, [
    { currency: "₪", net: 1600, total: 1872 },
    { currency: "$", net: 300, total: 300 },
  ]);
  assert.equal(sumsText(report.sums, "net"), "₪ 1,600 · $ 300");
  assert.deepEqual(agentTies(report.docs, 8), { onDoc: 3, fromCard: 1, other: 1 });
  assert.equal(agentTiesText(agentTies(report.docs, 8)), "על המסמך 3 · מכרטיס הלקוח 1 · על המסמך סוכן אחר 1");
  assert.equal(agentTiesText({ onDoc: 3, fromCard: 0, other: 0 }), "על המסמך 3");
  // the owner's ordinary report stays all customers
  const plain = api.hashAsk({ kind: "docs", params: { group: "invoices", from: "2026-01-01", to: "2026-11-05", key: "" } });
  await agent(() => ({ docs: [], lines: [] }));
  must(await plain);
  assert.equal(seen.at(-1)!.agent, 0);

  // a slow answer (night): the screen gets the id and keeps waiting with hashWait; another user can't read it
  asUser(uid);
  const first = must(await api.hashAsk({ kind: "debts", params: {} }));
  assert.equal(first.done, false);
  const id = (first as { done: false; id: string }).id;
  asUser(sales);
  fails(await api.hashWait(id), /לא שלך/);
  asUser(uid);
  next = await call("next", {});
  const req = next.body.requests.find((r: { id: string }) => r.id === id);
  assert.ok(req, "still in the queue");
  // as the server sent it on 1.11 (customer 10122): balance −3,363 in Hashavshevet, the open debt on side 1
  await call("answer", { id, ok: true, data: { debts: [{ key: "10122", name: "לקוח", balance: -3363, sum0: 10000, sum1: 13363, overdue0: 0, overdue1: 3363, oldest1: "2026-09-01T00:00:00" }] } });
  const later = must(await api.hashWait(id));
  assert.equal(later.done, true);
  const debts = (later as { done: true; data: HashAnswers["debts"] }).data;
  assert.deepEqual([debts.rows[0]!.balance, debts.rows[0]!.overdue], [3363, 3363], "owes 3,363, all of it overdue");
});

test("speed (owner 1.11 'גרוע ממש. חייב להשתפר'): while the page is open the agent stays fast; only a token from the page does that", async () => {
  const { handleHashQuery, useHashStore } = await import("@/lib/mes/hash-query.server");
  useHashStore("memory");
  const uid = `aw-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל ער" }));
  const { token } = must(await api.createHashToken());
  const post = async (action: string, body: unknown, key?: string) => {
    const res = await handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: key ? { authorization: `Bearer ${key}` } : {}, body: JSON.stringify(body) }), action);
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const info = must(await api.hashInfo());
  assert.match(info.awakeToken, /^[0-9a-f]{32}$/);
  assert.equal((await post("next", {}, token)).body.wait, HASH_WAIT.awake, "opening the page wakes the agent");

  // three minutes of reading: the agent has gone back to its slow calls
  const realNow = Date.now;
  Date.now = () => realNow() + 3 * 60_000;
  try {
    assert.notEqual((await post("next", {}, token)).body.wait, HASH_WAIT.awake);
    // not the page's token: nothing changes
    assert.equal((await post("awake", { token: "0".repeat(32) })).status, 401);
    assert.equal((await post("awake", { token: "bad" })).status, 401);
    assert.equal((await post("awake", {})).status, 401);
    assert.notEqual((await post("next", {}, token)).body.wait, HASH_WAIT.awake);
    // the page is still open and says so: the next request won't wait for a slow call
    const ping = await post("awake", { token: info.awakeToken });
    assert.equal(ping.status, 200);
    assert.equal((await post("next", {}, token)).body.wait, HASH_WAIT.awake);
  } finally {
    Date.now = realNow;
  }
});

test("instant wake (owner 1.11 'תעלה ובנה השכמה'): a page opening or a question while the agent sleeps sends one wake to the plant's private topic; while it is awake, none; no data in it", async () => {
  const hq = await import("@/lib/mes/hash-query.server");
  hq.useHashStore("memory");
  const woken: string[] = [];
  hq.useWakePublisher((topic) => woken.push(topic));
  const realNow = Date.now;
  try {
    const uid = `wk-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
    asUser(uid);
    const p = must(await api.bootstrap({ plantName: "מפעל השכמה" }));
    const { token } = must(await api.createHashToken());
    const next = async () => {
      const res = await hq.handleHashQuery(new Request("http://t/api/hash-query/next", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: "{}" }), "next");
      return (await res.json()) as { wait: number; wake: string };
    };
    // no agent has called yet: nothing to wake
    const info = must(await api.hashInfo());
    assert.deepEqual(woken, []);
    const first = await next();
    assert.match(first.wake, /^gf-wake-[0-9a-f]{32}$/);
    assert.ok(!first.wake.includes(token.slice(4, 20)), "the key isn't in the topic");

    // the agent is awake: no wake for more pages
    must(await api.hashInfo());
    assert.deepEqual(woken, []);

    // Only in-memory calls while the clock is moved: Postgres inside PGlite reads the same clock, and its timers would keep the test process alive.
    // three minutes later it sleeps: the page wakes it, once
    Date.now = () => realNow() + 3 * 60_000;
    assert.notEqual((await next()).wait, HASH_WAIT.awake);
    await hq.markAwake(p.plantId);
    assert.deepEqual(woken, [first.wake]);
    await hq.markAwake(p.plantId);
    await hq.handleHashQuery(new Request("http://t/api/hash-query/awake", { method: "POST", body: JSON.stringify({ token: info.awakeToken }) }), "awake");
    assert.deepEqual(woken, [first.wake], "only once");
    assert.equal((await next()).wait, HASH_WAIT.awake);

    // sleeping again, and someone asks: the question wakes it too
    Date.now = () => realNow() + 6 * 60_000;
    await hq.enqueueHashQuery(p.plantId, uid, { kind: "agents" }, { all: true });
    assert.deepEqual(woken, [first.wake, first.wake]);
  } finally {
    Date.now = realNow;
    hq.useWakePublisher(null);
  }
});

test("the customer list comes from Hashavshevet (live 1.11: the customers table had about 430 of 740): most active first, per scope, kept in the temporary store; no server or an old agent — the table", async () => {
  const hq = await import("@/lib/mes/hash-query.server");
  const ai = await import("@/lib/mes/ai/hash-intent.server");
  hq.useHashStore("memory");
  const uid = `nm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל רשימה" }));
  await raw(`insert into customers (id, plant_id, name, customer_no) values ($1, $2, 'לקוח בטבלה', '10001')`, [crypto.randomUUID(), p.plantId]);
  const { token } = must(await api.createHashToken());
  const post = async (action: string, body: unknown) => {
    const res = await hq.handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as { requests: { id: string; agent: number; params: { kind: string } }[] };
  };
  // the server has never called: the table, at once
  assert.deepEqual(must(await api.hashCustomerNames()).map((a) => a.key), ["10001"]);

  // the agent answers while the page waits
  const ask = async (answer: (r: { agent: number; params: { kind: string } }) => Record<string, unknown>) => {
    const seen: { agent: number; kind: string }[] = [];
    let stop = false;
    const agent = (async () => {
      while (!stop) {
        for (const r of (await post("next", {})).requests) {
          seen.push({ agent: r.agent, kind: r.params.kind });
          await post("answer", { id: r.id, ...answer(r) });
        }
        await new Promise((res) => setTimeout(res, 20));
      }
    })();
    await post("next", {});
    const list = must(await api.hashCustomerNames());
    stop = true;
    await agent;
    return { list, seen };
  };
  const accounts = [
    { key: "10427", name: 'לקוח ל בע"מ - Delta Galil', city: "קיסריה", lastDate: "2026-10-05T00:00:00" },
    { key: "12211", name: 'תעשיות לקוח כד בע"מ', city: "", lastDate: "2025-01-01T00:00:00" },
    { key: "10428", name: "לקוח ל - חט' סנטוני (לא פעיל)", city: "", lastDate: null },
  ];
  // a server that doesn't know this request yet (old agent): the table, and no error on the page
  const old = await ask(() => ({ ok: false, error: "unknown kind" }));
  assert.deepEqual(old.list.map((a) => a.key), ["10001"]);
  assert.deepEqual(old.seen, [{ agent: 0, kind: "names" }]);

  const first = await ask(() => ({ ok: true, data: { accounts } }));
  assert.deepEqual(first.list.map((a) => a.key), ["10427", "12211", "10428"], "the agent's order: the most active first");
  assert.equal(first.list[0]!.last, "2026-10-05");
  assert.deepEqual(first.seen, [{ agent: 0, kind: "names" }]);

  // kept: the next page asks nobody
  const second = await ask(() => {
    throw new Error("should not ask again");
  });
  assert.deepEqual(second.seen, []);
  assert.equal(second.list.length, 3);

  // the free request knows a customer the table doesn't have, with no AI and no round trip; several matches and only one orders lately: that one
  const asked: string[] = [];
  ai.useIntentAsk(async (text) => {
    asked.push(text);
    throw new Error("no AI here");
  });
  try {
    const known = must(await api.hashInterpret({ text: "כמה חייב תעשיות לקוח כד" }));
    assert.deepEqual(known.kind === "open" && known.target, { v: "customer", key: "12211", tab: "debt" });
    const active = must(await api.hashInterpret({ text: "כמה חייב לקוח ל" }));
    assert.deepEqual(active.kind === "open" && active.target, { v: "customer", key: "10427", tab: "debt" }, "owner 1.11: 'תציג לקוח פעיל'");
    assert.deepEqual(asked, []);
  } finally {
    ai.useIntentAsk(null);
  }

  // a sales agent has a list of his own
  const sales = `nm-s-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'סוכן', $2, true)`, [sales, `${sales}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, hash_agent_no) values ($1, $2, 'סוכן', 'manager', 'sales', 9)`, [sales, p.plantId]);
  asUser(sales);
  const mine = await ask((r) => ({ ok: true, data: { accounts: r.agent === 9 ? [accounts[1]] : accounts } }));
  assert.deepEqual(mine.seen, [{ agent: 9, kind: "names" }], "not the owner's list");
  assert.deepEqual(mine.list.map((a) => a.key), ["12211"]);
});

test("repeat order: lines from Hashavshevet become a draft in the order screen (customer by its key, last qty and price, editable); sending puts a task for admin; a sales manager opens only for his own customer", async () => {
  const { handleHashQuery, useHashStore } = await import("@/lib/mes/hash-query.server");
  useHashStore("memory");
  const uid = `hr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל הזמנה חוזרת" }));
  const { token } = must(await api.createHashToken());
  const call = async (action: string, body: unknown) => {
    const res = await handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  const answerLines = async (lines: unknown[]) => {
    for (let i = 0; i < 60; i++) {
      const next = await call("next", {});
      if (next.requests.length) {
        for (const r of next.requests) await call("answer", { id: r.id, ok: true, data: { lines } });
        return next.requests[0].agent as number;
      }
      await new Promise((res) => setTimeout(res, 100));
    }
    throw new Error("no request");
  };
  const sales = `hr-s-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'ניב', $2, true)`, [sales, `${sales}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, hash_agent_no) values ($1, $2, 'ניב', 'manager', 'sales', 9)`, [sales, p.plantId]);
  const cust = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name, customer_no, city, agent_user_id) values ($1, $2, 'מאפיית הכרמל בע"מ', '10611', 'חיפה', $3)`, [cust, p.plantId, sales]);
  await raw(`insert into items (id, plant_id, item_code, description) values ($1, $2, 'BOX1640', 'קופסת מתנה')`, [crypto.randomUUID(), p.plantId]);
  const hashLines = [
    { ...LINE, id: 501, docId: 7001, itemKey: "BOX1640", itemName: "קופסת מתנה, למינציה מט", qty: 6000, price: 1.31, docNumber: 22390, docDate: "2026-10-27T00:00:00", accountKey: "10611", accountName: 'מאפיית הכרמל בע"מ' },
    { ...LINE, id: 502, docId: 6001, itemKey: "BOX1655", itemName: "קופסת עוגיות", qty: 12000, price: 0.98, docNumber: 22055, docDate: "2026-08-14T00:00:00", accountKey: "10611", accountName: 'מאפיית הכרמל בע"מ' },
  ];

  // the agent opens it himself: a draft of his customer, opened in /order
  asUser(sales);
  const open = api.hashRepeat({ ids: [501, 502], mode: "open" });
  assert.equal(await answerLines(hashLines), 9, "his Hashavshevet number scopes the lines");
  const made = must(await open);
  assert.deepEqual([made.customer, made.customerKnown, made.lines, made.sent], ['מאפיית הכרמל בע"מ', true, 2, false]);
  const draft = JSON.parse(must(await api.getOrderDraft(made.draftId)).data);
  assert.equal(draft.head.customerId, cust);
  assert.equal(draft.head.customerNo, "10611");
  assert.deepEqual(draft.lines.map((l: any) => [l.itemCode, l.qty, l.unitPrice]), [["BOX1655", "12000", "0.98"], ["BOX1640", "6000", "1.31"]]);
  assert.match(draft.lines[0].src, /פריט חדש ב־GOLD FLOW/);
  assert.doesNotMatch(draft.lines[1].src, /פריט חדש/);
  assert.deepEqual(draft.repeat.docs.sort(), [22055, 22390]);
  // his drafts only: the owner's own draft is not in his list
  asUser(uid);
  must(await api.saveOrderDraft({ id: "", title: "טיוטת בעלים", customer: "x", orderNo: "", lines: 0, data: "{}" }));
  asUser(sales);
  assert.deepEqual(must(await api.listOrderDrafts()).map((d) => d.title), [`הזמנה חוזרת · מאפיית הכרמל בע"מ`]);

  // lines of two customers → refused; a customer of another GOLD FLOW agent → he can only send
  const two = api.hashRepeat({ ids: [501, 503], mode: "open" });
  await answerLines([hashLines[0], { ...hashLines[1], id: 503, accountKey: "10999", accountName: "אחר" }]);
  fails(await two, /לקוח אחד/);
  await raw(`update customers set agent_user_id = null where id = $1`, [cust]);
  const notHis = api.hashRepeat({ ids: [501], mode: "open" });
  await answerLines([hashLines[0]]);
  fails(await notHis, /שלחו את ההזמנה לאדמיניסטרציה/);
  // opening an order for someone else's customer is refused in the server too
  fails(await api.createPurchaseOrder({ customer: 'מאפיית הכרמל בע"מ', orderNo: "PO-1", orderSource: "הזמנת רכש", sourceRef: "", due: "2026-12-01", lines: [{ itemCode: "BOX1640", description: "x", qty: 10 }] } as never), /לא שלך/);

  // send to admin: a draft + a task for the admin role
  const sent = api.hashRepeat({ ids: [501], mode: "send", note: "דחוף לפני החג" });
  await answerLines([hashLines[0]]);
  const s = must(await sent);
  assert.equal(s.sent, true);
  const task = (await raw(`select title, description, assignee_role from tasks where plant_id = $1 and title like 'הזמנה חוזרת לפתיחה%'`, [p.plantId]))[0] as { title: string; description: string; assignee_role: string };
  assert.equal(task.assignee_role, "admin");
  assert.match(task.description, /BOX1640 .* · 6000 יח׳ · ₪1\.31/);
  assert.match(task.description, /דחוף לפני החג/);

  // a worker who is not an agent can't
  const worker = `hr-w-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'עובד', $2, true)`, [worker, `${worker}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role) values ($1, $2, 'עובד', 'operator')`, [worker, p.plantId]);
  asUser(worker);
  fails(await api.hashRepeat({ ids: [501], mode: "send" }), /לא בתפקיד/);
  fails(await api.hashInfo(), /לא בתפקיד/);
});

test("the server script: its version is the site's, and its document groups are the same numbers", async () => {
  const { HASH_QUERY_VERSION } = await import("@/lib/mes/hash-query.server");
  const ps = readFileSync("public/hashavshevet/hash-query.ps1", "utf8");
  assert.equal(ps.charCodeAt(0), 0xfeff, "UTF-8 BOM (Windows PowerShell 5.1)");
  assert.match(ps, new RegExp(`\\$Version = "${HASH_QUERY_VERSION.replace(/\./g, "\\.")}"`), "a different version makes the agent download itself in a loop");
  for (const [g, def] of Object.entries(DOC_GROUPS)) {
    assert.match(ps, new RegExp(`${g}\\s*=\\s*"${def.ids.join(",")}"`), `group ${g}`);
  }
  // a name said without its punctuation is found: spaces in the lookup match anything ("קליית חממה 1993" → "קליית חממה (1993) בע"מ", live 1.11)
  assert.match(ps, /function LikeOf[^\n]*-replace '\\s\+', '%'/);
  // read only: every query goes through Query, which refuses anything but SELECT / WITH
  assert.match(ps, /-notmatch '\^\\s\*\(select\|with\)\\b'/);
  assert.doesNotMatch(ps.replace(/<#[\s\S]*?#>/g, "").replace(/#.*$/gm, ""), /\b(insert into|update \w+ set|delete from|drop table|exec(ute)?\s)/i);
});

test("a document in Hashavshevet's temporary store isn't a document yet (owner 2.11: the former IT person's drafts and my test notes showed as issued; Stock.Status 0 = temporary, read from OT2016): no report shows it or counts it", async () => {
  const { HASH_QUERY_VERSION } = await import("@/lib/mes/hash-query.server");
  assert.notEqual(HASH_QUERY_VERSION, "1.6.0", "the live agent has 1.6.0: with the same number it would never download this");
  const ps = readFileSync("public/hashavshevet/hash-query.ps1", "utf8").replace(/^\s*#.*$/gm, "");
  assert.match(ps, /\$Issued = "\(select \* from Stock where isnull\(Status, 1\) <> 0\)"/, "a status we don't know stays: only temporary documents go");
  assert.match(ps, /\$TempDocs = "\(select ID from Stock where Status = 0\)"/);
  // a string takes the variables' values when it's assigned, so they come first
  for (const uses of ["$DocFrom =", "$LineJoins =", "$ScopeAcc =", "$AccBase ="]) assert.ok(ps.indexOf("$TempDocs =") < ps.indexOf(uses) && ps.indexOf("$Issued =") < ps.indexOf(uses), uses);
  // every way to a document goes through $Issued; Stock by name is left only for the definitions and for documents already chosen
  const direct = [...ps.matchAll(/\b(?:from|join)\s+Stock\b[^\n]{0,40}/g)].map((m) => m[0]);
  assert.ok(direct.length >= 2);
  for (const d of direct) assert.match(d, /where (isnull\(Status, 1\) <> 0|Status = 0|ID in \(\$docIds\))/, d);
  assert.match(ps, /\$DocFrom = "\$Issued s left join/);
  // supplied, returned and invoiced are sums over moves: a draft note on an order line would count as supplied
  const joins = /\$LineJoins = "([\s\S]*?)"\r?\n/.exec(ps)![1]!;
  for (const alias of ["from StockMoves where BaseMoveID > 0 and StockID not in", "n.StockID not in", "r.StockID not in", "i.StockID not in"]) assert.ok(joins.includes(alias), alias);
  assert.equal([...joins.matchAll(/StockID not in \$TempDocs/g)].length, 6, "both sides of every sum");
});

// לקוח יצוא כמו שנקרא מ־OT2016 ב־1.11 (כאן בשם ובמפתח מומצאים): מסמכי יצוא בדולר — Stock.Currency "$", TFtalVat 0, הסכום ב־TFtalVatFree, TFtal מעוגל
const EXPORT_INVOICE = { ...ORDER, id: 5001, type: 35, typeName: "ח-ן יצוא", number: 777, accountKey: "99001", accountName: "Acme Export Inc", customerPo: "PO-1", currency: "$", total: 1298, net: 0, vatFree: 1297.5 };
const EXPORT_LINE = { ...LINE, id: 6001, docId: 5001, itemKey: "IM#1/2", qty: 10000, price: 0.13, total: 1297.5, currency: "$" };
const LOCAL_DOC = { ...ORDER, currency: 'ש"ח', vatFree: 0 };

test("currency: an export document in dollars shows $ and its tax-free total before VAT; a local document stays as it was", () => {
  const exp = cleanDoc(EXPORT_INVOICE);
  assert.deepEqual([exp.currency, exp.net, exp.total], ["$", 1297.5, 1298], "before VAT = the tax-free total, not 0");
  assert.equal(moneyText(exp.net, exp.currency), "$ 1,297.50");
  assert.equal(moneyText(exp.total, exp.currency), "$ 1,298");

  const local = cleanDoc(LOCAL_DOC);
  assert.deepEqual([local.currency, local.net, local.total], ["₪", 24940, 29429]);
  assert.equal(moneyText(local.net, local.currency), "₪ 24,940");
  assert.equal(moneyText(1234.56), "₪ 1,235", "shekels: whole numbers, as always");
  assert.equal(priceCell(0.26, local.currency), "0.260", "no sign in the sheet's price column, as it was; 3 decimals in every currency");
});

test("a customer in dollars (owner 2.11: 'CUSTR מוגדר כלקוח דולרי'): balance, overdue, open invoices and the ledger in dollars, the shekels in the books beside them; invoice 10301 is $10,465, and 31,395 in the ledger", () => {
  const dollars = { key: "99001", name: "Acme Export Inc", balance: -775439.12, matchCurr: "$", docCurr: "$", balanceCur: -258000.5, curMoves: 120, terms: "Net 30 days", lastDate: "2026-11-01T00:00:00" };
  const a = cleanAccount(dollars);
  assert.deepEqual([a.currency, a.balance, a.bookBalance], ["$", 258000.5, 775439.12]);
  assert.equal(moneyText(a.balance, a.currency), "$ 258,000.50");

  const move = (o: object) => ({ date: "2026-08-31T00:00:00", due: "2026-09-30T00:00:00", details: "", ref: "10301", docType: 35, dc: 1, amount: 31395, amountCur: 10465, matched: 0, ...o });
  const raw = {
    accounts: [dollars],
    totals: [{ sum0: 0, sum1: 0, open0: 100, open1: 2000, curOpen0: 30, curOpen1: 500 }],
    moves: [
      move({}),
      move({ ref: "10302", amount: 22614, amountCur: 7537.5, due: "2026-12-01T00:00:00" }),
      // a receipt, and an exchange difference with no amount in dollars
      move({ ref: "R1", dc: 0, amount: 6000, amountCur: 2000, matched: 1 }),
      move({ ref: "DIFF", amount: 1200, amountCur: 0 }),
    ],
  };
  const d = shapeHashAnswer({ kind: "ledger", key: "99001" }, raw, "2026-11-02") as HashAnswers["ledger"];
  assert.equal(d.opening, 470, "the opening balance in dollars too");
  assert.deepEqual(d.open.map((o) => [o.ref, o.amount, o.overdueDays > 0]), [["10301", 10465, true], ["10302", 7537.5, false]], "an exchange difference isn't an open invoice");
  assert.equal(d.overdue, 10465);
  assert.equal(d.shekelOnlyOpen, 1200, "said beside the debt, not added to it");
  assert.deepEqual(d.rows.map((r) => [r.ref, r.debit, r.credit, r.balance, r.shekel]), [
    ["10301", 10465, 0, 10935, 31395],
    ["10302", 7537.5, 0, 18472.5, 22614],
    ["R1", 0, 2000, 16472.5, 6000],
    ["DIFF", 0, 0, 16472.5, 1200],
  ]);

  // a shekel customer stays exactly as it was, and so does one whose card says dollars with no dollar moves in the ledger
  const shekels = shapeHashAnswer({ kind: "ledger", key: "1" }, { ...raw, accounts: [{ ...dollars, matchCurr: 'ש"ח', docCurr: 'ש"ח', balanceCur: null, curMoves: null }] }, "2026-11-02") as HashAnswers["ledger"];
  assert.deepEqual([shekels.account!.currency, shekels.account!.balance, shekels.account!.bookBalance, shekels.opening, shekels.open[0]!.amount, shekels.shekelOnlyOpen], ["₪", 775439.12, undefined, 1900, 31395, 0]);
  assert.equal(cleanAccount({ ...dollars, curMoves: 0, balanceCur: 0 }).currency, "₪");
  // an agent that doesn't send the columns yet: shekels, as before
  assert.deepEqual([cleanAccount({ key: "1", balance: -100 }).currency, cleanAccount({ key: "1", balance: -100 }).balance], ["₪", 100]);
  // match in shekels, documents in euro; another foreign code keeps its sign
  assert.equal(cleanAccount({ ...dollars, matchCurr: 'ש"ח', docCurr: "אירו" }).currency, "€");
  assert.equal(cleanAccount({ ...dollars, matchCurr: "לש", docCurr: "$" }).currency, "£");
});

test("the debts list: each customer in his own currency, ordered by the shekels in the books so dollars aren't compared to shekels; a customer who paid his dollars isn't listed for an exchange difference", () => {
  const row = (o: object) => ({ key: "1", name: "מקומי", agentName: "", terms: "", balance: -100000, matchCurr: 'ש"ח', docCurr: 'ש"ח', overdue1: 100000, oldest1: "2026-09-01T00:00:00", cur0: 0, cur1: 0, curOverdue1: 0, curMoves: 0, ...o });
  const d = shapeHashAnswer({ kind: "debts" }, { debts: [row({}), row({ key: "12", name: "Acme", balance: -775439, overdue1: 618068, matchCurr: "$", docCurr: "$", cur1: 300000, cur0: 41999.5, curOverdue1: 206000, curMoves: 90 }), row({ key: "13", name: "שילם", balance: -50, overdue1: 50, matchCurr: "$", docCurr: "$", cur1: 500, cur0: 500, curMoves: 4 })] }, "2026-11-02") as HashAnswers["debts"];
  assert.deepEqual(d.rows.map((r) => [r.key, r.currency, r.balance, r.overdue]), [["12", "$", 258000.5, 206000], ["1", "₪", 100000, 100000]]);
  assert.equal(sumsText(sumByCurrency(d.rows.map((r) => ({ currency: r.currency, net: r.balance, total: r.overdue }))), "net"), "₪ 100,000 · $ 258,000.50", "never one sum of dollars and shekels");
});

test("the server script reads the dollars: the card's currency, SuFDlr in the balance, the ledger and the debts; an agent who sees only part of a customer doesn't get his balance in any currency; the name list stays light", () => {
  const ps = readFileSync("public/hashavshevet/hash-query.ps1", "utf8");
  assert.match(ps, /a\.DocCurr as docCurr, a\.MatchCurr as matchCurr, fb\.d as balanceCur, fb\.n as curMoves/);
  assert.match(ps, /m\.SuF as amount, m\.SuFDlr as amountCur/);
  assert.match(ps, /x\.cur0, x\.cur1, x\.curOverdue1, x\.curMoves/);
  assert.match(ps, /\$accounts\[0\]\.balance = \$null; \$accounts\[0\]\.balanceCur = \$null/);
  assert.match(/"names" \{[\s\S]*?"customer" \{/.exec(ps)?.[0] ?? "", /from \$AccBase where/);
});

test("currency: an agent that doesn't send it yet means shekels — nothing changes until it updates itself", () => {
  const old = cleanDoc(ORDER);
  assert.deepEqual([old.currency, old.net, old.total], ["₪", 24940, 29429]);
  assert.equal(cleanLine(LINE).currency, undefined);
  assert.equal(lineCurrency(cleanLine(LINE), old), "₪");
  // a line with no code of its own takes the document's
  assert.equal(lineCurrency(cleanLine(LINE), cleanDoc(EXPORT_INVOICE)), "$");
  assert.equal(lineCurrency(cleanLine({ ...LINE, currency: "  " }), cleanDoc(EXPORT_INVOICE)), "$");
});

test("currency: codes are the company's Currencies table — לש is pound sterling, not shekels; an unknown code is shown, never assumed to be shekels", () => {
  assert.equal(currencySign('ש"ח'), "₪");
  assert.equal(currencySign("ש״ח"), "₪");
  assert.equal(currencySign(" $ "), "$");
  assert.equal(currencySign("אירו"), "€");
  assert.equal(currencySign("1"), "€", "the table's second euro");
  assert.equal(currencySign("לש"), "£");
  assert.equal(currencySign("2"), "C$");
  assert.equal(currencySign("פש"), "פש");
  assert.equal(currencySign(null), "₪");
  assert.equal(currencySign(""), "₪");
  // in another foreign currency the tax-free total counts the same way
  const euro = cleanDoc({ ...EXPORT_INVOICE, currency: "אירו" });
  assert.deepEqual([euro.currency, euro.net], ["€", 1297.5]);
});

test("currency: a unit price shows 3 decimals, rounded, in every currency; the stored value stays whole", () => {
  assert.equal(priceText(0.13, "$"), "$ 0.130");
  assert.equal(priceText(0.105, "$"), "$ 0.105");
  assert.equal(priceText(0.0872, "$"), "$ 0.087");
  assert.equal(priceText(0.03, "€"), "€ 0.030");
  assert.equal(priceText(1.5, "$"), "$ 1.500");
  assert.equal(priceText(950, "$"), "$ 950.000");
  assert.equal(priceText(0.26, "₪"), "₪ 0.260");
  assert.equal(priceText(1.31, "₪"), "₪ 1.310");
  assert.equal(priceCell(0.13, "$"), "$ 0.130", "in a table of mixed documents a foreign price says so");
  assert.equal(cleanLine({ ...EXPORT_LINE, price: 0.0872 }).price, 0.0872, "only the display rounds");
});

test("currency: a shekel customer with no VAT — before VAT is the tax-free total; a document with VAT stays on TFtalVat", () => {
  const free = cleanDoc({ ...ORDER, currency: 'ש"ח', total: 5000, net: 0, vatFree: 5000 });
  assert.deepEqual([free.currency, free.net, free.total], ["₪", 5000, 5000]);
  assert.equal(moneyText(free.net, free.currency), "₪ 5,000");
  const mixed = cleanDoc({ ...ORDER, currency: 'ש"ח', total: 1680, net: 1000, vatFree: 500 });
  assert.equal(mixed.net, 1000, "a document with VAT, as it was");
});

test("currency: a report never adds dollars to shekels — one sum per currency; a report in shekels only reads as before", () => {
  const rawDocs = {
    docs: [
      EXPORT_INVOICE,
      { ...EXPORT_INVOICE, id: 5002, number: 778, total: 753, vatFree: 752.5 },
      { ...ORDER, id: 5003, type: 1, typeName: "חשבונית מס", number: 41022, currency: 'ש"ח', total: 1170, net: 1000, vatFree: 0 },
      { ...ORDER, id: 5004, type: 1, typeName: "חשבונית מס", number: 41023, total: 117, net: 100 },
      { ...EXPORT_INVOICE, id: 5005, number: 779, currency: "אירו", total: 50, vatFree: 50 },
      { ...EXPORT_INVOICE, id: 5006, number: 780, total: 9999, vatFree: 9999, cancelled: 1 },
    ],
    lines: [],
  };
  const d = shapeHashAnswer({ kind: "docs", group: "invoices", from: "2026-01-01", to: "2026-11-01", key: "" }, rawDocs, "2026-11-01") as HashAnswers["docs"];
  assert.deepEqual(d.sums, [
    { currency: "₪", net: 1100, total: 1287 },
    { currency: "$", net: 2050, total: 2051 },
    { currency: "€", net: 50, total: 50 },
  ], "shekels first, cancelled left out");
  assert.equal(sumsText(d.sums, "net"), "₪ 1,100 · $ 2,050 · € 50");
  assert.equal(sumsText(d.sums.slice(0, 1), "net"), "₪ 1,100");
  assert.equal(sumsText([], "net"), "₪ 0", "an empty report, as it was");
});

test("currency: a customer's items and a repeat order carry the price's currency; the draft says so", () => {
  const docs = [{ ...cleanDoc(EXPORT_INVOICE), type: 36 }];
  const items = itemsOf(docs, [cleanLine(EXPORT_LINE)], 2026);
  assert.deepEqual([items[0]!.lastPrice, items[0]!.lastCurrency], [0.13, "$"]);
  // a shekel code on a dollar document is in dollars (owner 1.11: "הכל בדולר", 37 such documents in OT2016); a blank one takes the document's
  assert.equal(lineCurrency(cleanLine({ ...EXPORT_LINE, currency: 'ש"ח' }), docs[0]!), "$");
  // another foreign code keeps its own; a dollar line on a shekel document too
  assert.equal(lineCurrency(cleanLine({ ...EXPORT_LINE, currency: "אירו" }), docs[0]!), "€");
  assert.equal(lineCurrency(cleanLine({ ...EXPORT_LINE, currency: "$" }), cleanDoc(LOCAL_DOC)), "$");
  assert.equal(lineCurrency(cleanLine({ ...LINE, currency: 'ש"ח' }), cleanDoc(LOCAL_DOC)), "₪");
  assert.equal(itemsOf(docs, [cleanLine({ ...EXPORT_LINE, currency: null })], 2026)[0]!.lastCurrency, "$");

  const shaped = shapeHashAnswer({ kind: "lines", ids: [6001, 6002] }, {
    lines: [
      { ...EXPORT_LINE, docNumber: 777, docDate: "2026-10-29T00:00:00", accountKey: "99001", accountName: "Acme", docCurrency: "$" },
      { ...EXPORT_LINE, id: 6002, itemKey: "IM#3/4", currency: null, docNumber: 778, docDate: "2026-10-30T00:00:00", accountKey: "99001", accountName: "Acme", docCurrency: "$" },
    ],
  }, "2026-11-01") as HashAnswers["lines"];
  const rl = repeatLines(shaped.lines, new Set());
  assert.deepEqual(rl.map((l) => l.currency), ["$", "$"]);
  assert.match(rl[0]!.src, /מחיר ב־\$/, "the draft says the price isn't in shekels");
  const local = repeatLines([{ ...cleanLine(LINE), docNumber: 22150, docDate: "2026-08-03" }], new Set());
  assert.equal(local[0]!.currency, "₪");
  assert.doesNotMatch(local[0]!.src, /מחיר ב/);
});

test("the server script asks for the currency and the tax-free total, on documents and on lines", () => {
  const ps = readFileSync("public/hashavshevet/hash-query.ps1", "utf8");
  const cols = (name: string) => new RegExp(`\\$${name} = "([\\s\\S]*?)"`).exec(ps)![1]!;
  assert.match(cols("DocCols"), /s\.Currency as currency/);
  assert.match(cols("DocCols"), /s\.TFtalVatFree as vatFree/);
  assert.match(cols("LineCols"), /m\.CurrencyCode as currency/);
  assert.match(ps, /s\.Currency as docCurrency/, "a repeat order's lines fall back to their document's currency");
});

test("speed (the owner 13.12 'לבצע קריאה מהירה הרבה יותר, כרגע לוקח המון זמן'): the same report opens again from the short store with its time; refresh asks Hashavshevet; another scope never gets it; every answer writes a timing line", async () => {
  const hq = await import("@/lib/mes/hash-query.server");
  const { hashCacheable, hashTimingLine, HASH_CACHE_S } = await import("@/lib/mes/rules/hash-query");
  hq.useHashStore("memory");
  assert.ok(HASH_CACHE_S <= 15 * 60, "a short store, minutes not hours");
  assert.equal(hashCacheable({ kind: "customer", key: "10194" }), true);
  assert.equal(hashCacheable({ kind: "lines", ids: [1] }), false, "a repeat order is always asked live");
  assert.equal(hashCacheable({ kind: "names" }), false);
  assert.equal(hashCacheable({ kind: "purchasing", from: "2026-01-01" }), false);
  assert.deepEqual(JSON.parse(hashTimingLine({ kind: "customer", agent: 0, askedAt: 1000, now: 91_000, sqlMs: 4000, ok: true, system: false })), {
    t: "hash-timing",
    kind: "customer",
    agent: 0,
    ok: true,
    system: false,
    totalMs: 90_000,
    sqlMs: 4000,
    waitMs: 86_000,
  });

  const uid = `hc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל שמירה קצרה" }));
  const { token } = must(await api.createHashToken());
  const call = async (action: string, body: unknown) => {
    const res = await hq.handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  const lines: string[] = [];
  const realInfo = console.info;
  console.info = (...a: unknown[]) => void lines.push(a.map(String).join(" "));
  let reached = 0;
  const agent = async (data: unknown, ms = 40) => {
    for (let i = 0; i < 60; i++) {
      const next = await call("next", { done: [] });
      const mine = next.requests.filter((r: { params: { kind: string } }) => r.params.kind !== "names" && r.params.kind !== "purchasing");
      if (mine.length) {
        for (const r of mine) {
          reached++;
          await call("answer", { id: r.id, ok: true, data, ms });
        }
        return;
      }
      await new Promise((res) => setTimeout(res, 100));
    }
    throw new Error("no request reached the agent");
  };
  const doc = { doc: [{ ...ORDER, address: "", city: "", phone: "", details: "", weight: "" }], lines: [LINE], parents: [], children: [] };
  try {
    // the first time: Hashavshevet answers, and the timing line says how long it took
    const first = api.hashAsk({ kind: "doc", params: { id: 94678 } });
    await agent(doc);
    const a = must(await first) as { done: true; at?: number; data: HashAnswers["doc"] };
    assert.equal(a.done, true);
    assert.equal(a.at, undefined, "asked now");
    const timing = lines.map((l) => JSON.parse(l)).find((l) => l.t === "hash-timing" && l.kind === "doc");
    assert.ok(timing, "a timing line for the answer");
    assert.deepEqual([timing.sqlMs, timing.ok, timing.system, timing.agent], [40, true, false, 0]);

    // again: at once, from the store, with the time Hashavshevet answered; nothing reaches the agent
    const before = reached;
    const again = must(await api.hashAsk({ kind: "doc", params: { id: 94678 } })) as { done: true; at?: number; data: HashAnswers["doc"] };
    assert.equal(again.done, true);
    assert.equal(typeof again.at, "number");
    assert.equal(again.data.doc!.number, 22150);
    assert.equal((await call("next", {})).requests.filter((r: { params: { kind: string } }) => r.params.kind === "doc").length, 0);
    assert.equal(reached, before);

    // refresh: straight to Hashavshevet
    const fresh = api.hashAsk({ kind: "doc", params: { id: 94678 }, fresh: true });
    await agent(doc);
    const f = must(await fresh) as { done: true; at?: number };
    assert.equal(f.at, undefined);
    assert.equal(reached, before + 1);

    // a sales agent (scope 8) asking the same document is a different question: never the owner's copy
    const sales = `hc-s-${crypto.randomUUID().slice(0, 6)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'סוכנת ב', $2, true)`, [sales, `${sales}@t.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles, hash_agent_no) values ($1, $2, 'סוכנת ב', 'manager', 'sales', 8)`, [sales, p.plantId]);
    asUser(sales);
    const theirs = api.hashAsk({ kind: "doc", params: { id: 94678 } });
    await agent({ doc: [], lines: [], parents: [], children: [] });
    const t8 = must(await theirs) as { done: true; at?: number };
    assert.equal(t8.at, undefined, "asked for scope 8, not served from the owner's answer");
    assert.equal(reached, before + 2);

    // an error is never kept
    asUser(uid);
    const bad = api.hashAsk({ kind: "search", params: { q: "BOX16" } });
    for (let i = 0; i < 60; i++) {
      const next = await call("next", {});
      const r = next.requests.find((x: { params: { kind: string } }) => x.params.kind === "search");
      if (r) {
        await call("answer", { id: r.id, ok: false, error: "Timeout expired" });
        break;
      }
      await new Promise((res) => setTimeout(res, 100));
    }
    fails(await bad, /Timeout expired/);
    const n = reached;
    const retry = api.hashAsk({ kind: "search", params: { q: "BOX16" } });
    await agent({ accounts: [], docs: [], lines: [], items: [] });
    assert.equal((must(await retry) as { at?: number }).at, undefined);
    assert.equal(reached, n + 1, "after an error the next try asks Hashavshevet again");
  } finally {
    console.info = realInfo;
  }
});

test("awake all workday (the owner 14.12 'למה הוא ישן בכלל אם הוא נדרש למשך יום העבודה'): in work hours 'next' waits at the site for a request instead of sending the agent to sleep; a question asked meanwhile reaches it in about a second, with no wake ring; after hours it is as before", async () => {
  const hq = await import("@/lib/mes/hash-query.server");
  const { hashHoldMs, HASH_HOLD_S } = await import("@/lib/mes/rules/hash-query");
  // Sunday 10:00 and Wednesday 20:00 Israel are work hours; Saturday and 02:00 are not
  assert.equal(hashHoldMs(new Date("2026-12-13T08:00:00Z")), HASH_HOLD_S * 1000);
  assert.equal(hashHoldMs(new Date("2026-12-16T18:00:00Z")), HASH_HOLD_S * 1000);
  assert.equal(hashHoldMs(new Date("2026-12-12T08:00:00Z")), 0);
  assert.equal(hashHoldMs(new Date("2026-12-14T00:00:00Z")), 0);
  assert.ok(HASH_HOLD_S * 1000 + 5000 < 60_000, "shorter than the agent's 60 s HTTP timeout");

  hq.useHashStore("memory");
  const woken: string[] = [];
  hq.useWakePublisher((topic) => woken.push(topic));
  hq.useHashHold(3000);
  try {
    const uid = `hd-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
    asUser(uid);
    const p = must(await api.bootstrap({ plantName: "מפעל ער כל היום" }));
    const { token } = must(await api.createHashToken());
    const next = async () => {
      const res = await hq.handleHashQuery(new Request("http://t/api/hash-query/next", { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ done: [] }) }), "next");
      return (await res.json()) as { wait: number; requests: { id: string; params: { kind: string } }[] };
    };
    // nothing to do: the call waits the hold, then the agent comes back after a second
    let t0 = Date.now();
    const idle = await next();
    assert.ok(Date.now() - t0 >= 2800, "held at the site");
    assert.deepEqual([idle.wait, idle.requests.length], [HASH_WAIT.awake, 0]);

    // a question during the hold: out to the agent within about a second, and no ring to ntfy
    t0 = Date.now();
    const held = next();
    await new Promise((r) => setTimeout(r, 400));
    await hq.enqueueHashQuery(p.plantId, uid, { kind: "agents" }, { all: true });
    const got = await held;
    assert.ok(Date.now() - t0 < 2500, `the request left at once (${Date.now() - t0} ms)`);
    assert.deepEqual(got.requests.map((r) => r.params.kind), ["agents"]);
    assert.deepEqual(woken, [], "the agent is listening: no wake ring");

    // off (after hours, or no temp store): answers at once, as before
    hq.useHashHold(0);
    t0 = Date.now();
    await next();
    assert.ok(Date.now() - t0 < 1500);
  } finally {
    hq.useHashHold(null);
    hq.useWakePublisher(null);
  }
});
