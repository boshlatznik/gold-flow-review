// רכש, חלק 1 (בעלים 16.11.2026): סטטוס לבקשת חומר עזר מתוך הזמנות הרכש בחשבשבת. קריאה בלבד מחשבשבת, שיוך רק באישור אדם,
// והסטטוס מתעדכן מהסוכן: הוזמן → הגיע חלקית (התראה לאדמיניסטרציה, לבעלים ולתחנה) → הגיע. לעובד: סטטוס, מספר וצפי — בלי ספק ובלי מחיר.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pu from "@/modules/purchasing/api";
import * as mods from "@/modules/api";
import { canOpen } from "@/lib/mes/rules/roles";
import { navFor } from "@/lib/mes/rules/admin-nav";
import { HASH_QUERY_VERSION } from "@/lib/mes/hash-query.server";
import { assertKindInScope, parseHashParams, shapeHashAnswer } from "@/lib/mes/rules/hash-query";
import { isLate, lineState, statusFromLine, stationPurchase, suggestLine, unlinkedLines, type PurchaseLine } from "@/modules/purchasing/rules/status";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const day = (offset: number, from = israelYmd()) => {
  const d = new Date(`${from}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};

// What a production view must not carry: the supplier's name and the 7.6 price. The digits are matched as a number, not as a piece of
// one: the view holds the time of the last Hashavshevet read ("12:09:37.611"), and "37.611" contains "7.6" (CI-FLAKES, failed once in ~100 runs)
const NO_SUPPLIER_OR_PRICE = /לקוח ז|(?<![\d.])7\.60?(?!\d)/;

const L = (o: Partial<PurchaseLine> = {}): PurchaseLine => ({
  lineId: 1,
  docId: 10,
  number: 14412,
  date: "2026-11-11",
  accountKey: "21728",
  accountName: "לקוח ז",
  line: 1,
  itemKey: "MIT429",
  itemName: "דבק",
  details: "",
  qty: 4,
  open: 4,
  closed: 0,
  received: 0,
  receivedAt: null,
  due: "2026-11-15",
  price: 7.6,
  currency: "אירו",
  docClosed: false,
  ...o,
});

test("the line's state, as proven on 26900021 (15-16.11): nothing in → ordered; part in and the rest open → partial; all in → arrived; nothing open and less in → short; no sign of closing → still ordered, never a made-up shortage", () => {
  assert.equal(lineState(L()), "ordered");
  assert.equal(lineState(L({ open: 3, received: 1 })), "partial");
  assert.equal(lineState(L({ open: 0, received: 4 })), "arrived");
  assert.equal(lineState(L({ open: 0, received: 5 })), "arrived", "over-delivery counts as arrived");
  assert.equal(lineState(L({ open: 0, received: 3 })), "short", "the rest was closed");
  assert.equal(lineState(L({ open: 0, received: 0, closed: 4 })), "short");
  assert.equal(lineState(L({ open: 0, received: 0, docClosed: true })), "short");
  assert.equal(lineState(L({ open: 0, received: 0 })), "ordered", "no open quantity and no sign of closing: not invented as short");
  assert.equal(statusFromLine(L({ date: "2026-11-09" }), "2026-11-10"), "already", "an order from before the request that hasn't arrived");
  assert.equal(statusFromLine(L({ date: "2026-11-11" }), "2026-11-10"), "ordered");
  assert.equal(isLate("ordered", "2026-11-15", "2026-11-16"), true);
  assert.equal(isLate("arrived", "2026-11-15", "2026-11-16"), false, "arrived is never late");
  assert.equal(isLate("ordered", null, "2026-11-16"), false);
});

test("a suggestion is the same item key only: first an order from around the request or after it, else one still open from before; 'not related' is never offered again", () => {
  const req = { id: "r1", itemKey: "mit429", createdAt: "2026-11-10T08:00:00Z" };
  const old = L({ lineId: 1, date: "2026-10-01", open: 2 });
  const near = L({ lineId: 2, date: "2026-11-08" });
  const later = L({ lineId: 3, date: "2026-11-12" });
  const other = L({ lineId: 4, itemKey: "HTS258", date: "2026-11-11" });
  assert.equal(suggestLine(req, [old, later, near, other], () => false)?.lineId, 2, "the earliest from 3 days before on");
  assert.equal(suggestLine(req, [old, later, near, other], (id) => id === 2)?.lineId, 3, "a dismissed line isn't offered");
  assert.equal(suggestLine(req, [old, other], () => false)?.lineId, 1, "an older order that's still open");
  assert.equal(suggestLine(req, [L({ lineId: 1, date: "2026-10-01", open: 0, received: 2 })], () => false), null, "an older order that already arrived isn't offered");
  assert.equal(suggestLine({ ...req, itemKey: null }, [near], () => false), null, "no item key: no guess");
  const today = "2026-11-16";
  const lines = [L({ lineId: 5, date: "2026-11-15" }), L({ lineId: 6, date: "2026-10-01" }), L({ lineId: 7, date: "2026-11-14" }), L({ lineId: 8, date: "2026-11-13" })];
  assert.deepEqual(
    unlinkedLines(lines, new Set([7]), new Set([8]), today).map((l) => l.lineId),
    [5],
    "last 14 days, not linked, not hidden",
  );
});

test("the station gets status, order number, due date and quantities: no supplier, no price", () => {
  const p = stationPurchase({ status: "partial", po_number: "14412", po_due: "2026-11-15", po_qty: "4", po_received: "1" }, "2026-11-16");
  assert.deepEqual(p, { status: "partial", number: 14412, due: "2026-11-15", qty: 4, received: 1, late: true });
  assert.deepEqual(Object.keys(p).sort(), ["due", "late", "number", "qty", "received", "status"]);
  assert.equal(stationPurchase({ status: "weird", po_number: null, po_due: null, po_qty: null, po_received: null }, "2026-11-16").status, "open");
});

test("the agent's query (hash-query 1.15.0): read only, whole plant only, purchase orders by DocumentsDefV6 34 and receipts by 23 through BaseMoveID, issued documents only", () => {
  const ps = fs.readFileSync("public/hashavshevet/hash-query.ps1", "utf8");
  assert.ok(ps.startsWith("﻿"), "UTF-8 BOM kept (Windows PowerShell 5.1)");
  assert.match(ps, new RegExp(`\\$Version = "${HASH_QUERY_VERSION.replace(/\./g, "\\.")}"`), "the script and the site agree on the version, so the agent updates itself");
  assert.equal(HASH_QUERY_VERSION, "1.17.0"); // 1.17.0: the read-only itemfull kind (15.12, credit invoice BarCode error)
  const block = ps.slice(ps.indexOf('"purchasing" {'), ps.indexOf('"lines" {'));
  assert.match(block, /\$agent -ne 0\) \{ throw "purchasing: all scope only" \}/);
  assert.match(block, /DocumentsDefV6 where Version6Code = 34/);
  assert.match(block, /DocumentsDefV6 where Version6Code = 23/);
  assert.match(block, /from StockMoves m join \$Issued s/, "temporary-store documents are not orders");
  assert.match(block, /SupplyQuantity as openQty/);
  assert.match(block, /isnull\(rs\.DocCancel, 0\) = 0/, "a cancelled receipt doesn't count");
  assert.doesNotMatch(block, /\b(insert|update|delete|merge|exec)\b/i, "nothing is written");
  assert.deepEqual(parseHashParams("purchasing", { from: "2026-09-17" }), { kind: "purchasing", from: "2026-09-17" });
  assert.throws(() => parseHashParams("purchasing", { from: "17/09/2026" }), /תאריך/);
  assert.throws(() => assertKindInScope({ kind: "purchasing", from: "2026-09-17" }, { agent: 3 }), /לבעלים ולאדמיניסטרציה/);
  const shaped = shapeHashAnswer({ kind: "purchasing", from: "2026-09-17" }, { lines: [{ lineId: 193902, docId: 99153, number: 26900021, date: "2026-11-15T00:00:00", itemKey: "GFTEST-001 ", qty: 2, openQty: 0, received: 2, expire: "2026-11-20T00:00:00", lineDue: "2026-11-15T00:00:00", closeType: 0 }, { lineId: 0, itemKey: "X" }] }, "2026-11-16") as { lines: PurchaseLine[] };
  assert.equal(shaped.lines.length, 1, "a row with no line id is dropped");
  assert.equal(shaped.lines[0]!.itemKey, "GFTEST-001");
  assert.equal(shaped.lines[0]!.due, "2026-11-20", "ת. אספקה is ExpireDate");
  assert.equal(lineState(shaped.lines[0]!), "arrived");
  // 1.13.0 (חלק 5): גם ת.מ. רכש — כדי לאמת קבלה של המחסנאי לפי המספר שלנו והשורה בהזמנה. סוכן ישן — רשימה ריקה
  assert.ok(block.includes("r.BaseMoveID as baseId"));
  assert.ok(block.includes("return @{ lines = $lines; receipts = $receipts; invoices = $invoices }"));
  assert.ok(block.includes("DocumentsDefV6 where Version6Code = 7"), "1.14.0: purchase invoices too");
  const withReceipts = shapeHashAnswer(
    { kind: "purchasing", from: "2026-09-17" },
    { lines: [], receipts: [{ lineId: 193950, docId: 99160, number: 26300001, date: "2026-11-17T00:00:00", accountKey: "21728 ", baseId: 193902, itemKey: "GFTEST-001 ", qty: 1 }, { lineId: 1, number: 0 }] },
    "2026-11-17",
  ) as { receipts: unknown[] };
  assert.deepEqual(withReceipts.receipts, [{ lineId: 193950, docId: 99160, number: 26300001, date: "2026-11-17", accountKey: "21728", baseId: 193902, itemKey: "GFTEST-001", qty: 1 }]);
  assert.deepEqual((shaped as unknown as { receipts: unknown[]; invoices: unknown[] }).receipts, [], "an older agent: no receipts, not an error");
  assert.deepEqual((shaped as unknown as { invoices: unknown[] }).invoices, []);
});

/** שורה כמו שהסוכן מחזיר אותה (שמות העמודות בשאילתה) */
const agentRow = (o: Record<string, unknown>) => ({
  lineId: 900,
  docId: 99200,
  number: 14412,
  date: `${day(-5)}T00:00:00`,
  accountKey: "21728",
  accountName: "לקוח ז",
  line: 1,
  itemKey: "MIT429",
  itemName: "דבק אוקלין",
  details: "4 גלונים",
  qty: 4,
  openQty: 4,
  closedQty: 0,
  received: 0,
  receivedAt: null,
  expire: `${day(3)}T00:00:00`,
  lineDue: `${day(100)}T00:00:00`,
  price: 7.6,
  currency: "אירו",
  closeType: 0,
  ...o,
});

async function setup() {
  const hq = await import("@/lib/mes/hash-query.server");
  const pur = await import("@/modules/purchasing/server/apply.server");
  hq.useHashStore("memory");
  const owner = `pu-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: "מפעל רכש" }));
  must(await api.createOperator({ name: "אביתר", username: `avi${crypto.randomUUID().slice(0, 4)}`, password: "12345678", role: "operator", machineIds: [`${p.plantId}-bobst`] }));
  must(await api.createOperator({ name: "מנהל ייצור", email: `prod-${crypto.randomUUID().slice(0, 5)}@t.test`, password: "12345678", role: "manager", roles: ["production"] } as never));
  const idOf = async (name: string) => ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = $1 and m.plant_id = $2`, [name, p.plantId]))[0] as any).user_id as string;
  const worker = await idOf("אביתר");
  const production = await idOf("מנהל ייצור");
  // המודול דולק במפעל (בעלים: מכירה לפי מודולים)
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  const { token } = must(await api.createHashToken());
  const post = async (action: string, body: unknown) =>
    (await hq.handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action)).json() as Promise<any>;
  await post("next", {});
  const agent = { lines: [] as Record<string, unknown>[], asked: [] as string[] };
  const answerAll = async () => {
    for (const r of (await post("next", {})).requests as { id: string; params: { kind: string }; agent: number }[]) {
      agent.asked.push(`${r.params.kind}/${r.agent}`);
      await post("answer", { id: r.id, ok: true, data: r.params.kind === "purchasing" ? { lines: agent.lines } : { items: [] } });
    }
  };
  const whileAgent = async <T,>(work: Promise<T>): Promise<T> => {
    let done = false;
    const loop = (async () => {
      while (!done) {
        await answerAll();
        await new Promise((res) => setTimeout(res, 20));
      }
    })();
    try {
      return await work;
    } finally {
      done = true;
      await loop;
    }
  };
  // בקשה מהתחנה, עם המק"ט שנמצא לה (כמו שאיתור החומר שומר)
  const request = async (name: string, key: string | null, daysAgo: number) => {
    const mat = crypto.randomUUID();
    await raw(`insert into station_materials (id, plant_id, center_id, name) values ($1, $2, 'die', $3)`, [mat, p.plantId, name]);
    const id = crypto.randomUUID();
    const item = key ? JSON.stringify({ status: "found", at: new Date().toISOString(), item: { itemKey: key, itemName: name, number: 14000, date: day(-90), accountName: "לקוח ז", price: 7.6, currency: "אירו", qty: 4 } }) : null;
    await raw(
      `insert into material_requests (id, plant_id, center_id, material_id, qty, requested_by, requested_by_name, created_at, sent_at, hash_item) values ($1, $2, 'die', $3, 3, $4, 'אביתר', $5::timestamptz, now(), $6::jsonb)`,
      [id, p.plantId, mat, worker, `${day(-daysAgo)}T08:00:00+02:00`, item],
    );
    return id;
  };
  const done = () => {
    pur.useRefreshClock(null);
    hq.useHashStore(null);
  };
  return { p, owner, worker, production, agent, whileAgent, answerAll, request, post, pur, hq, done };
}

const historyOf = async (id: string) => must(await api.listMaterials("die")).history.find((h) => h.id === id)!;

test("the flow: a suggestion, a person links it, then the agent moves it: ordered → partial (tasks to admin and to the station) → arrived (tasks closed); the worker sees status and number only", async () => {
  const f = await setup();
  try {
    const glue = await f.request("דבק", "MIT429", 6);
    f.agent.lines = [agentRow({}), agentRow({ lineId: 901, docId: 99201, number: 14413, itemKey: "HTS258", itemName: "חצי צינור", date: `${day(-2)}T00:00:00` })];

    asUser(f.worker);
    const denied = await pu.purchaseToday({ read: true });
    assert.equal(denied.ok, false, "a worker has no purchasing screen");
    assert.match((denied as { error: string }).error, /לבעלים, לאדמיניסטרציה ולמנהל הייצור/);
    assert.equal((await historyOf(glue)).purchase.status, "open");

    asUser(f.owner);
    const v1 = must(await f.whileAgent(pu.purchaseToday({ read: true })));
    assert.equal(v1.hash.state, "ok");
    assert.deepEqual(f.agent.asked, ["purchasing/0"], "asked as the whole plant");
    const row = v1.open.find((r) => r.id === glue)!;
    assert.equal(row.suggestion?.lineId, 900, "same item key, ordered the day after the request");
    assert.equal(row.suggestion?.supplier, "לקוח ז", "the owner sees the supplier");
    assert.equal(v1.unlinked.find((l) => l.lineId === 900)?.hint?.startsWith("דומה לבקשה פתוחה"), true);
    assert.ok(v1.unlinked.some((l) => l.lineId === 901), "an order with no request shows");
    assert.equal((await historyOf(glue)).purchase.status, "open", "a suggestion links nothing by itself");

    assert.equal(must(await pu.purchaseLink({ requestId: glue, lineId: 900 })).status, "ordered");
    asUser(f.worker);
    const h1 = await historyOf(glue);
    assert.deepEqual(h1.purchase, { status: "ordered", number: 14412, due: day(3), qty: 4, received: 0, late: false });
    const workerView = JSON.stringify(must(await api.listMaterials("die")));
    assert.doesNotMatch(workerView, NO_SUPPLIER_OR_PRICE, "no supplier and no price on the station screen");

    // הקריאה התקופתית (בלי אדם): נקלטה יחידה אחת → הגיע חלקית
    f.agent.lines = [agentRow({ openQty: 3, received: 1, receivedAt: `${day(0)}T00:00:00` })];
    f.pur.useRefreshClock(Date.parse(`${day(1)}T10:00:00+02:00`));
    f.agent.asked.length = 0;
    await f.answerAll();
    assert.deepEqual(f.agent.asked, ["purchasing/0"], "the agent was handed the periodic read inside its call");
    asUser(f.worker);
    assert.deepEqual((await historyOf(glue)).purchase, { status: "partial", number: 14412, due: day(3), qty: 4, received: 1, late: false });
    const tasks = (await raw(`select id, assignee_role, description, admin_note, status, priority from tasks where plant_id = $1 and id like 'purchase-short-%' order by id`, [f.p.plantId])) as any[];
    assert.deepEqual(
      tasks.map((t) => [t.id, t.assignee_role, t.status]),
      [
        [`purchase-short-${glue}`, "admin", "todo"],
        [`purchase-short-st-${glue}`, "center:die", "todo"],
      ],
      "owner 16.11: admin + owner, and the requesting worker's station",
    );
    assert.match(tasks[0].description, /הגיע חלקית: 1 מתוך 4 \(חסרים 3\)/);
    assert.equal(tasks[0].admin_note, "ספק: לקוח ז", "the supplier only in the admin note");
    assert.doesNotMatch(tasks[1].description, NO_SUPPLIER_OR_PRICE);
    // הבדיקה התקופתית לא חוזרת לפני שעברו כמה שעות
    f.agent.asked.length = 0;
    await f.answerAll();
    assert.deepEqual(f.agent.asked, [], "not again in the same hours");

    // הגיע הכל → הגיע, והמשימות נסגרות
    f.agent.lines = [agentRow({ openQty: 0, received: 4 })];
    asUser(f.owner);
    const v2 = must(await f.whileAgent(pu.purchaseToday({ read: true })));
    assert.equal(v2.done.find((r) => r.id === glue)?.status, "arrived");
    assert.deepEqual(((await raw(`select status from tasks where plant_id = $1 and id like 'purchase-short-%'`, [f.p.plantId])) as any[]).map((t) => t.status), ["done", "done"]);

    const log = must(await pu.purchaseEvents(glue)).map((e) => e.text);
    assert.deepEqual(log, ["שויכה להזמנה 14412", "הוזמן", "הגיע חלקית · 1 מתוך 4", "הגיע"]);
    await assert.rejects(raw(`update material_request_events set by_name = 'x' where request_id = $1`, [glue]), /append only/, "the log can't be edited");
    await assert.rejects(raw(`delete from material_request_events where request_id = $1`, [glue]), /append only/, "or deleted");
  } finally {
    f.done();
  }
});

test("by hand: 'not related' hides a suggestion and an unlinked order; not needed / reopen / arrived by hand, also for the production manager, who never sees supplier or price; unlinking returns to open", async () => {
  const f = await setup();
  try {
    const a = await f.request("דבק", "MIT429", 6);
    const b = await f.request("סרט", null, 2);
    f.agent.lines = [agentRow({}), agentRow({ lineId: 901, docId: 99201, number: 14413, itemKey: "HTS258", date: `${day(-2)}T00:00:00` })];
    asUser(f.owner);
    must(await f.whileAgent(pu.purchaseToday({ read: true })));
    must(await pu.purchaseDismiss({ requestId: a, lineId: 900 }));
    must(await pu.purchaseDismiss({ requestId: "", lineId: 901 }));
    const v = must(await pu.purchaseToday({ read: false }));
    assert.equal(v.open.find((r) => r.id === a)?.suggestion, null, "not offered again");
    assert.equal(v.unlinked.some((l) => l.lineId === 901), false, "off the unlinked list");
    assert.equal(v.unlinked.some((l) => l.lineId === 900), true, "dismissed for one request is still an unlinked order");

    asUser(f.production);
    const pv = must(await pu.purchaseToday({ read: true }));
    assert.equal(pv.canLink, false);
    assert.deepEqual(pv.unlinked, [], "no Hashavshevet orders for production");
    assert.doesNotMatch(JSON.stringify(pv), NO_SUPPLIER_OR_PRICE);
    assert.equal((await pu.purchaseLink({ requestId: a, lineId: 900 })).ok, false, "linking is admin's");
    must(await pu.purchaseSetStatus({ requestId: b, status: "not_needed", note: "" }));
    asUser(f.worker);
    assert.equal((await historyOf(b)).purchase.status, "not_needed");
    asUser(f.production);
    must(await pu.purchaseSetStatus({ requestId: b, status: "open", note: "" }));
    must(await pu.purchaseSetStatus({ requestId: b, status: "arrived", note: "" }));
    assert.equal((await pu.purchaseSetStatus({ requestId: b, status: "ordered", note: "" })).ok, false, "only these three by hand");

    asUser(f.owner);
    must(await pu.purchaseLink({ requestId: a, lineId: 900 }));
    assert.equal((await pu.purchaseSetStatus({ requestId: a, status: "open", note: "" })).ok, false, "a linked request is reopened by unlinking");
    must(await pu.purchaseUnlink({ requestId: a }));
    asUser(f.worker);
    assert.deepEqual((await historyOf(a)).purchase, { status: "open", number: null, due: null, qty: null, received: null, late: false });
    assert.equal((await pu.purchaseUnlink({ requestId: a })).ok, false);
  } finally {
    f.done();
  }
});

test("Hashavshevet not connected: the screen says so and shows the last read with its time — a request never turns into 'not ordered' because of it", async () => {
  const hq = await import("@/lib/mes/hash-query.server");
  hq.useHashStore("memory");
  try {
    const owner = `po-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
    asUser(owner);
    const p = must(await api.bootstrap({ plantName: "מפעל בלי חשבשבת" }));
    must(await mods.setModule({ id: "purchasing", enabled: true }));
    const mat = crypto.randomUUID();
    await raw(`insert into station_materials (id, plant_id, center_id, name) values ($1, $2, 'die', 'דבק')`, [mat, p.plantId]);
    await raw(`insert into material_requests (id, plant_id, center_id, material_id, qty, requested_by_name, sent_at, status) values ($1, $2, 'die', $3, 2, 'אביתר', now(), 'ordered')`, [crypto.randomUUID(), p.plantId, mat]);
    const v = must(await pu.purchaseToday({ read: true }));
    assert.equal(v.hash.state, "offline");
    assert.equal(v.waiting.length, 1, "what was ordered stays ordered");
    assert.equal(v.open.length, 0);
  } finally {
    hq.useHashStore(null);
  }
});

test("a separate module (owner 16.11: 'זה הכל כמודול נפרד. בעתיד אני אמכור חלקים מהתוכנה'): off by default; off = as if it didn't exist — no screen, no menu, the server refuses, no column at the station, nothing in the background; only the owner switches it, and the data stays", async () => {
  const f = await setup();
  try {
    const glue = await f.request("דבק", "MIT429", 6);
    asUser(f.owner);
    must(await mods.setModule({ id: "purchasing", enabled: false }));
    const off = must(await api.bootstrap({ plantName: "" }));
    assert.deepEqual(off.modules, []);
    assert.equal(canOpen(off, "/purchasing"), false, "not even for the owner, not even by address");
    assert.equal(navFor(off).flatMap((g) => g.items).some((i) => i.id === "purchasing"), false, "not in the menu");
    const refused = await pu.purchaseToday({ read: false });
    assert.equal(refused.ok, false);
    assert.match((refused as { error: string }).error, /מודול רכש לא פעיל במפעל/);
    asUser(f.worker);
    const v = must(await api.listMaterials("die"));
    assert.equal(v.purchasing, false);
    assert.equal(v.history.find((h) => h.id === glue)?.purchase, null, "no status at the station");
    f.pur.useRefreshClock(Date.parse(`${day(1)}T10:00:00+02:00`));
    f.agent.asked.length = 0;
    await f.answerAll();
    assert.deepEqual(f.agent.asked, [], "no read in the background");

    asUser(f.production);
    assert.equal((await mods.setModule({ id: "purchasing", enabled: true })).ok, false, "only the owner switches modules");
    assert.equal((await mods.listModules()).ok, false);
    asUser(f.owner);
    assert.equal((await mods.setModule({ id: "nothing", enabled: true })).ok, false);
    must(await mods.setModule({ id: "purchasing", enabled: true }));
    const on = must(await api.bootstrap({ plantName: "" }));
    assert.deepEqual(on.modules, ["purchasing"]);
    assert.equal(canOpen(on, "/purchasing"), true);
    // סדר הרישום (modules/registry.ts): ארוחות (#98, כבוי במפעל חדש) ראשון; גאנט ומרכז תפעול (יצאו מהליבה, שלב B) דולקים בלי שורה;
    // מתגי הניסיון של LOGIX אחרי המודולים, כבויים כברירת מחדל
    assert.deepEqual(must(await mods.listModules()).map((m) => [m.id, m.enabled, m.kind]), [["meals", false, "module"], ["purchasing", true, "module"], ["legacy", false, "module"], ["logix_ops", false, "module"], ["logix_blocks", false, "module"], ["logix_agent_notify", false, "module"], ["gantt", true, "module"], ["quotes", true, "module"], ["ops_center", true, "module"], ["notify", false, "module"], ["attendance", false, "module"], ["new_app", false, "module"], ["ext_po", false, "module"], ["logix.report", false, "switch"], ["logix.shadow", false, "switch"]]);
    assert.equal(must(await pu.purchaseToday({ read: false })).open.some((r) => r.id === glue), true, "the request was kept while it was off");
  } finally {
    f.done();
  }
});

test("the supplier / price guard of the production view is not fooled by a timestamp (37.611 holds 7.6) and still catches the price and the supplier", () => {
  assert.doesNotMatch(JSON.stringify({ at: "2026-11-26 12:09:37.611+02", qty: 7.61 }), NO_SUPPLIER_OR_PRICE, "a time of day is not a price");
  // CI 2.12 (#367): the request's sentAt "16:32:07.685" failed the two checks that still used the raw pattern
  assert.doesNotMatch(JSON.stringify({ sentAt: "2026-12-02 16:32:07.685+02" }), NO_SUPPLIER_OR_PRICE, "07.685 is a time, not the price");
  assert.match(JSON.stringify({ price: 7.6 }), NO_SUPPLIER_OR_PRICE);
  assert.match(JSON.stringify({ price: "7.60" }), NO_SUPPLIER_OR_PRICE);
  assert.match(JSON.stringify({ supplier: "לקוח ז" }), NO_SUPPLIER_OR_PRICE);
  // the old pattern: what failed on 26.11 10:09
  assert.match(JSON.stringify({ at: "2026-11-26 12:09:37.611+02" }), /לקוח ז|7\.6/);
});
