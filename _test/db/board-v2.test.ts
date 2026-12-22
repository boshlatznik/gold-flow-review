// DISPATCH-V2 — הכללים של לוח הסידור החדש (rules/board-v2.ts): מה במאגר, סינון וקיבוץ, הזזה, מטען, חלון, ומה עוד לא בסידור.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { EMPTY_TASK_FORM, boardKpis, planQtyArgs, qtyAskItem, qtyStart, stepQty, cityOf, daysToDue, dueTone, filterPool, groupPool, laneLoad, laneScan, moveKey, poolItems, poolTasks, scanText, scanTone, stopPlaceKeys, stopScan, taskPayload, taskTruck, unplannedOnTruck, windowTone } from "@/lib/mes/rules/board-v2";

const TODAY = "2026-12-01";
const card = (orderId: string, o: Partial<{ item: string; details: string; perPallet: number | null; orderQty: number; waitingPallets: number; waitingQty: number }> = {}) => ({ orderId, jobNo: `J-${orderId}`, item: `פריט ${orderId}`, details: "", orderQty: 9600, waitingPallets: 4, waitingQty: 9600, perPallet: 2400, ...o });
const note = (id: string, o: Partial<{ deviceId: string; customer: string; address: string; jobs: any[] }> = {}) => ({ id, docNo: `M-${id}`, customer: "לקוח", address: "הרצל 1, נתניה", deviceId: "", pallets: 2, jobs: [{ orderId: `o-${id}`, jobNo: `J-${id}`, description: `קופסה ${id}`, pallets: 2, due: "2026-11-28", qty: 4800, details: "4 צבעים" }], ...o });
const job = (orderId: string, o: Partial<{ pallets: any[]; parts: any[]; due: string; customer: string; address: string }> = {}) => ({ orderId, jobNo: `J-${orderId}`, customer: "לקוח פקע", description: `מגש ${orderId}`, due: "2026-12-03", address: "ויצמן 2, חדרה", pallets: [{ woId: "w1", woNo: "1/1" }, { woId: "w2", woNo: "1/2" }], parts: [], ...o });

test("the pool: notes with no truck and jobs not planned for the day, each card item-first with pallets × per pallet = total", () => {
  const items = poolItems({
    notes: [note("a"), note("b", { deviceId: "t1" })],
    jobs: [job("j1"), job("j2"), job("j3", { pallets: [] })],
    planned: [{ orderId: "j2", part: 1, key: "order:j2", deviceId: "t1" }],
    cards: [card("o-a", { perPallet: null }), card("j1", { details: "למינציה מט" }), card("j3", { waitingPallets: 0, perPallet: null })],
  });
  assert.deepEqual(items.map((i) => i.id), ["a", "order:j1", "order:j3"]);
  const a = items[0]!;
  assert.deepEqual([a.kind, a.city, a.due, a.lines[0]!.item, a.lines[0]!.details, a.lines[0]!.perPallet, a.lines[0]!.qty], ["note", "נתניה", "2026-11-28", "קופסה a", "4 צבעים", 2400, 4800]);
  const j1 = items[1]!.lines[0]!;
  assert.deepEqual([j1.item, j1.details, j1.pallets, j1.perPallet, j1.orderQty], ["מגש j1", "למינציה מט", 2, 2400, 9600]);
  assert.equal(items[2]!.inProduction, true);
});

test("pool filters, search and grouping: the most urgent group first", () => {
  const items = poolItems({ notes: [note("a"), note("b", { customer: "לקוח ב", address: "יפו 3, ירושלים", jobs: [{ orderId: "o-b", jobNo: "J-b", description: "שרוול", pallets: 1, due: TODAY }] })], jobs: [job("j1")], planned: [], cards: [] });
  assert.deepEqual(filterPool(items, "late", "", TODAY).map((i) => i.id), ["a"]);
  assert.deepEqual(filterPool(items, "today", "", TODAY).map((i) => i.id).sort(), ["a", "b"]);
  assert.deepEqual(filterPool(items, "job", "", TODAY).map((i) => i.id), ["order:j1"]);
  assert.deepEqual(filterPool(items, "all", "שרוול", TODAY).map((i) => i.id), ["b"]);
  assert.deepEqual(filterPool(items, "all", "חדרה", TODAY).map((i) => i.id), ["order:j1"]);
  const byCity = groupPool(items, "city");
  assert.deepEqual(byCity.map((g) => g.key), ["נתניה", "ירושלים", "חדרה"]);
  assert.equal(byCity[0]!.pallets, 2);
});

test("due dates, moving a stop, the load bar, the window and what is not in the route yet", () => {
  assert.equal(daysToDue("2026-11-28", TODAY), -3);
  assert.deepEqual([dueTone("2026-11-28", TODAY), dueTone(TODAY, TODAY), dueTone("2026-12-03", TODAY), dueTone("2026-12-20", TODAY), dueTone("", TODAY)], ["late", "today", "soon", "", ""]);
  assert.equal(cityOf("הרצל 1, נתניה"), "נתניה");
  assert.equal(cityOf("הרצל 1"), "");
  assert.deepEqual(moveKey(["a", "b", "c"], "c", 0), ["c", "a", "b"]);
  assert.deepEqual(moveKey(["a", "b", "c"], "a", 9), ["b", "c", "a"]);
  assert.deepEqual(moveKey(["a", "b"], "x", 0), ["a", "b"]);
  assert.deepEqual(laneLoad(12, 14, 0, false), { used: 12, total: 14, pct: 12 / 14, tone: "amber" });
  assert.equal(laneLoad(16, 14, 6, true).tone, "ok", "the trailer extends the capacity");
  assert.equal(laneLoad(17, 14, 0, true).tone, "over");
  assert.equal(windowTone({ windows: null, margin: null, warnings: [] }), "");
  assert.equal(windowTone({ windows: [{ from: 480, to: 720 }], margin: null, warnings: [] }), "miss");
  assert.equal(windowTone({ windows: [{ from: 480, to: 720 }], margin: 10, warnings: [] }), "tight");
  assert.equal(windowTone({ windows: [{ from: 480, to: 720 }], margin: 90, warnings: [] }), "ok");
  assert.deepEqual(unplannedOnTruck("t1", [{ noteIds: ["a"] }], [{ id: "a", deviceId: "t1" }, { id: "b", deviceId: "t1" }, { id: "c", deviceId: "t2" }], [{ orderId: "j", part: 1, key: "order:j", deviceId: "t1" }]), ["b", "order:j"]);
});

test("the day's figures", () => {
  const pool = poolItems({ notes: [note("a")], jobs: [job("j1")], planned: [], cards: [] });
  const k = boardKpis({
    pool,
    today: TODAY,
    plans: [{ deviceId: "t1", trip: { state: "out" }, stops: [{ warnings: [], skipped: false, pallets: 3, margin: null, windows: [{ from: 480, to: 600 }] }, { warnings: [], skipped: true, pallets: 2, margin: 10, windows: null }] }],
    trucks: [{ id: "t1", capacity: 14, trailer: 0 }, { id: "t2", capacity: 16, trailer: 6 }],
    delivered: 2,
    checks: 1,
  });
  assert.deepEqual(k, { late: 1, waitingNotes: 1, jobsNoNote: 1, unassignedToday: 1, out: 1, trucks: 2, delivered: 2, problems: 3, pallets: 3, capacity: 30 });
});

// ───────────── במסד: הכרטיסים מה־dayPlanView ─────────────
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("the day view carries a card per order: item, the line's own details, order qty, waiting pallets and qty per pallet", async () => {
  const uid = `bv-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל לוח", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל לוח" }));
  const day = israelYmd();
  const jobNo = String(590000 + Math.floor(Math.random() * 9000));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח כרטיס", itemCode: "ITEM-BV", description: "קופסה מתקפלת", qty: 7200, dueDate: day } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 7200, gross: 7200 } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  for (const q of [2400, 2400, 2400]) must(await createPallet({ woId, qty: q, print: false } as never));
  await raw(`update orders set lot = 'הדפסה 4 צבעים', details = 'סיכום ההזמנה כולה' where id = $1`, [orderId]);
  const id = must(await api.createDelivery({ lines: [{ orderId, qty: 2400 }], shipAddress: "הרצל 1, נתניה" } as never)).id;
  must(await api.issueDelivery({ id } as never));
  const view = must(await api.dayPlanView({ day } as never));
  const c = view.cards.find((x) => x.orderId === orderId)!;
  assert.deepEqual([c.item, c.details, c.orderQty, c.waitingPallets, c.waitingQty, c.perPallet], ["קופסה מתקפלת", "הדפסה 4 צבעים", 7200, 2, 4800, 2400], "the line's details (lot), never the order's summary");
  const line = view.notes.find((n) => n.id === id)!.jobs[0]!;
  assert.deepEqual([line.qty, line.details], [2400, "הדפסה 4 צבעים"]);
  const pool = poolItems({ notes: view.notes, jobs: view.jobs, planned: view.planned, cards: view.cards });
  assert.ok(pool.some((p) => p.id === id && p.lines[0]!.perPallet === 2400));
});

test("driver tasks on the board: the pool, where a task sits, the lane's not-yet-computed list, and the form payload", () => {
  const t = (id: string, o: Partial<{ deviceId: string | null; status: string; reason: any }> = {}) => ({ id, key: `task:${id}`, title: `משימה ${id}`, deviceId: null, status: "open", reason: "any" as const, ...o });
  const tasks = [t("a", { reason: "late" }), t("b", { reason: "" , deviceId: "t1" }), t("c", { status: "cancelled" }), t("d", { reason: "" , deviceId: "t2" })];
  assert.deepEqual(poolTasks(tasks).map((x) => x.id), ["a"], "assigned and closed tasks are not in the pool");
  assert.equal(taskTruck(tasks, "task:b"), "t1");
  assert.equal(taskTruck(tasks, "task:a"), "", "a pool task is on no truck");
  assert.equal(taskTruck(tasks, "task:c"), "");
  assert.deepEqual(unplannedOnTruck("t1", [{ noteIds: [] }], [], [], tasks), ["task:b"]);
  assert.deepEqual(unplannedOnTruck("t1", [{ noteIds: ["task:b"] }], [], [], tasks), [], "already in the computed route");
  assert.deepEqual(taskPayload({ ...EMPTY_TASK_FORM, title: " להחזיר צ׳ק ", minutes: "15", when: "customer", whenValue: " מאפיית השקד " }, TODAY), { title: "להחזיר צ׳ק", instructions: "", customer: "", address: "", contact: "", phone: "", minutes: 15, whenCustomer: "מאפיית השקד" });
  assert.equal(taskPayload({ ...EMPTY_TASK_FORM, title: "x", when: "day", whenValue: "" }, TODAY).day, TODAY, "a day task with no date takes the board's day");
  assert.equal("whenArea" in taskPayload({ ...EMPTY_TASK_FORM, title: "x", when: "area", whenValue: "" }, TODAY), false);
});

test("planned vs scanned on the lanes: n/m per order, the warning colour, and the lane summary", () => {
  const row = (deviceId: string, orderId: string, state: any, scanned: number, planned: number) => ({ deviceId, orderId, unit: "pallets" as const, planned, scanned, scannedPallets: scanned, scannedQty: 0, pallets: [], state });
  const rows = [row("t1", "o1", "under", 2, 4), row("t1", "o2", "ok", 3, 3), row("t1", "o3", "none", 0, 2), row("t1", "o4", "over", 5, 4), row("t2", "o1", "ok", 1, 1)];
  assert.equal(scanText(rows[0]!), "2/4");
  assert.equal(scanText({ scanned: 12000, planned: 9600 }), "12,000/9,600");
  assert.deepEqual(["ok", "under", "over", "none"].map((s) => scanTone(s as any)), ["ok", "warn", "risk", "idle"]);
  assert.deepEqual(stopScan(rows, "t1", ["o1", "o3"]).map((r) => r.orderId), ["o1", "o3"], "only this truck's rows of the stop's orders");
  assert.deepEqual(laneScan(rows, "t1"), { ok: 1, warn: 2, idle: 1 });
  assert.deepEqual(laneScan(rows, "t9"), { ok: 0, warn: 0, idle: 0 });
});

test("quantity on drop: only a single pool WO asks; the stepper stays in range; the args fit setPlanQty", () => {
  const pool = poolItems({ notes: [note("a")], jobs: [job("j1"), job("j2")], planned: [], cards: [card("j1")] });
  assert.equal(qtyAskItem(["order:j1"], pool)?.id, "order:j1");
  assert.equal(qtyAskItem(["a"], pool), null, "a note is assigned as before");
  assert.equal(qtyAskItem(["order:j1", "order:j2"], pool), null, "several at once are assigned as before");
  assert.equal(qtyAskItem(["order:nope"], pool), null);
  assert.deepEqual(qtyStart({ pallets: 4 }), { unit: "pallets", value: 4 });
  assert.equal(qtyStart({ pallets: 0 }).value, 1);
  assert.equal(stepQty("pallets", 3, 1, 2400), 4);
  assert.equal(stepQty("pallets", 1, -1, 2400), 1, "never below one");
  assert.equal(stepQty("qty", 2400, 1, 2400), 4800, "units step by a pallet's content");
  assert.equal(stepQty("qty", 5, 1, null), 6);
  assert.equal(stepQty("pallets", 999, 1, null), 999);
  assert.deepEqual(planQtyArgs("pallets", 3), { pallets: 3 });
  assert.deepEqual(planQtyArgs("qty", 4800), { qty: 4800 });
  assert.equal(planQtyArgs("pallets", 0), null);
  assert.equal(planQtyArgs("qty", 1.5), null);
});

test("choosing the delivery place on the board: every item exposes the old panel's itemKey, a chosen place shows on the card, and the board saves through PlacePicker → setDeliveryPlace", () => {
  const items = poolItems({
    notes: [note("a")],
    jobs: [job("j1", { parts: [{ part: 1, woIds: [], deviceId: "", day: "", address: "המלאכה 5, לוד" }] }), job("j2")],
    planned: [],
    cards: [],
  });
  // the same key the old panel hands to PlacePicker: the note id, or order:<id> (= partKey(id, 1))
  assert.deepEqual(items.map((i) => i.itemKey), ["a", "order:j1", "order:j2"]);
  assert.ok(items.every((i) => i.itemKey === i.id));
  // a place chosen for the job overrides the order's address, on the card and in the city grouping
  assert.deepEqual([items[1]!.address, items[1]!.city], ["המלאכה 5, לוד", "לוד"]);
  assert.deepEqual([items[2]!.address, items[2]!.city], ["ויצמן 2, חדרה", "חדרה"]);
  // a route stop offers the place action for its notes and jobs, never for a driver task
  assert.deepEqual(stopPlaceKeys({ noteIds: ["n1", "order:j1:2", "task:t1"] }), ["n1", "order:j1:2"]);
  // wiring (no copy of the logic): the board renders the old panel's PlacePicker with the item key, and PlacePicker saves through setDeliveryPlace
  const board = readFileSync("src/components/dispatch/v2/board.tsx", "utf8");
  const panel = readFileSync("src/components/dispatch/notes-panel.tsx", "utf8");
  assert.match(board, /import \{ PlacePicker \} from "@\/components\/dispatch\/notes-panel"/);
  assert.match(board, /<PlacePicker day=\{day\} itemKey=\{item\.itemKey\}/);
  assert.match(board, /<PlacePicker day=\{p\.day\} itemKey=\{k\}/);
  assert.match(panel, /setDeliveryPlace\(\{ data: \{ day, key: itemKey,/);
  assert.match(panel, /dp\.printedAddress/);
});
