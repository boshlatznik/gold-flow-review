// מחסן סופרמרקט, שלב א׳ (בעלים 22.11.2026): הזמנה "stock" לא מופיעה בשיבוץ למשאית, ברשימת הנהג, בתכנון השבוע ובמונה הבית — חוץ ממשטח שלוקט
// למשיכה פתוחה. ברירת המחדל "mto" לא משנה כלום. המתג הידני נחסם בשיבוץ ובטיוטת סריקה, ונרשם ב־delivery_actions.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asUser, getSql, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { waitingJobs } from "@/lib/mes/dispatch.server";
import { waitingPallets } from "@/lib/mes/driver-load.server";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { createPallet } from "@/lib/mes/pallet-api";
import { israelYmd } from "@/lib/mes/rules/dates";
import { jobWhere } from "@/lib/mes/api/lookup";
import { computeRisk } from "@/lib/mes/risk-api";
import { offFieldWoIds } from "@/lib/mes/stock-filter.server";
import { DAY_TO_DAY_SQL, inNoted, inReady, shipBucket, stockMoveBlock } from "@/lib/mes/rules/supply-mode";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const norm = (s: string) => s.replace(/\s+/g, " ");

test("rules: which group a row is in — issued note, not issued, both, supermarket; a draft is not 'issued'", () => {
  assert.equal(shipBucket({ supplyMode: "mto", limit: 500, issuedNotes: 0 }), "ready");
  assert.equal(shipBucket({ supplyMode: "mto", limit: 0, issuedNotes: 1 }), "noted");
  assert.equal(shipBucket({ supplyMode: "mto", limit: 500, issuedNotes: 2 }), "both");
  assert.equal(shipBucket({ supplyMode: "mto", limit: 0, issuedNotes: 0 }), "none");
  assert.equal(shipBucket({ supplyMode: "stock", limit: 9000, issuedNotes: 0 }), "stock");
  assert.equal(shipBucket({ supplyMode: "stock", limit: 9000, issuedNotes: 1 }), "noted", "a real issued note is shown even for stock");
  assert.equal(shipBucket({ supplyMode: "stock", limit: 9000, issuedNotes: 0, calloffOpen: true }), "ready", "an open call-off brings it back to the day-to-day list");
  assert.deepEqual([inNoted("both"), inReady("both"), inNoted("ready"), inReady("noted"), inReady("stock"), inNoted("stock")], [true, true, false, false, false, false]);
});

test("rules: moving to the supermarket is blocked by a truck plan or an open scan draft, with the reason", () => {
  assert.equal(stockMoveBlock({ inScanDraft: false, plannedTruck: "", plannedDay: "" }), null);
  assert.match(stockMoveBlock({ inScanDraft: false, plannedTruck: "משאית 2", plannedDay: "2026-11-25" })!, /משובצת למשאית 2 ב־2026-11-25.*מוציאים מהשיבוץ/);
  assert.match(stockMoveBlock({ inScanDraft: true, plannedTruck: "", plannedDay: "" })!, /טיוטת סריקה/);
});

test("the one condition probes the call-off lines by array membership (w.id = any(...)), not the jsonb ? operator, so the work_orders key can be used", () => {
  assert.ok(!DAY_TO_DAY_SQL.includes("?"));
  assert.match(DAY_TO_DAY_SQL, /w\.id = any\(array\(select jsonb_array_elements_text\(cl\.wo_ids\)\)\)/);
});

test("every consumer that decides 'day-to-day' uses the one condition from rules/supply-mode.ts (the text itself in a query, or an import of the constant)", () => {
  const texts = ["src/lib/mes/dispatch.server.ts", "src/lib/mes/driver-load.server.ts", "src/lib/mes/api/home.ts", "src/lib/mes/api/ship-scan.ts", "src/lib/mes/api/week-plan.ts", "src/lib/mes/api/delivery.ts"];
  for (const f of texts) {
    assert.ok(norm(readFileSync(f, "utf8")).includes(norm(DAY_TO_DAY_SQL)), `${f} drifted from DAY_TO_DAY_SQL`);
  }
  for (const f of ["src/lib/mes/stock-filter.server.ts", "src/lib/mes/api/lookup.ts"]) {
    assert.match(readFileSync(f, "utf8"), /import \{[^}]*DAY_TO_DAY_SQL[^}]*\} from "@\/lib\/mes\/rules\/supply-mode"/, `${f} must import DAY_TO_DAY_SQL`);
  }
});

test("client-reachable files import stock-filter.server only inside a handler (a top-level import breaks the production build, as with #80)", () => {
  for (const f of ["src/lib/mes/risk-api.ts", "src/lib/mes/control-api.ts"]) {
    const src = readFileSync(f, "utf8");
    assert.doesNotMatch(src, /^import[^\n]*stock-filter\.server/m, `${f} imports stock-filter.server at the top`);
    assert.match(src, /await import\("@\/lib\/mes\/stock-filter\.server"\)/, `${f} loads it dynamically`);
  }
});

test("rules: an open draft without an issued note is 'not issued' (with a draft tag) even with no quantity left, also for a supermarket row", () => {
  assert.equal(shipBucket({ supplyMode: "mto", limit: 0, issuedNotes: 0, draftOnly: true }), "ready");
  assert.equal(shipBucket({ supplyMode: "stock", limit: 0, issuedNotes: 0, draftOnly: true }), "ready");
  assert.equal(shipBucket({ supplyMode: "mto", limit: 0, issuedNotes: 0, draftOnly: false }), "none");
  assert.equal(shipBucket({ supplyMode: "mto", limit: 0, issuedNotes: 1, draftOnly: false }), "noted");
});

test("the ship screen has the way back: a 'show supermarket rows' toggle and a 'return to a regular order' button, in he and en, also for the phone cards", () => {
  const src = readFileSync("src/routes/_app/ship.tsx", "utf8");
  assert.match(src, /showStock/);
  assert.match(src, /mode: toStock \? "stock" : "mto"/);
  assert.equal((src.match(/<SupplyModeButton/g) ?? []).length, 2, "table and phone cards");
  for (const lang of ["he", "en"]) {
    const book = readFileSync(`src/lib/i18n/${lang}.ts`, "utf8");
    for (const k of ["ship.toMto", "ship.movedToMto", "ship.showStock", "ship.draftTag"]) assert.ok(book.includes(`"${k}"`), `${lang} has ${k}`);
  }
});

async function plant() {
  const uid = `sm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל סופרמרקט", `${uid}@x.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל סופרמרקט" }));
  return { owner: uid, plantId: p.plantId };
}
let seq = 0;
/** מספר פקע לבדיקה: אקראי כמו קודם, אבל לא אחד שהקובץ כבר לקח — שני מספרים אקראיים זהים באותו מפעל נדחו ("מספר הפקע כבר קיים במפעל", CI 25.11).
 *  לא מונה רץ: המערכת עצמה פותחת פקע במספר הבא אחרי הגבוה, ומונה רץ היה נופל עליו */
const usedJobNos = new Set<string>();
function freshJobNo(base: number, range: number): string {
  let no: string;
  do no = String(base + Math.floor(Math.random() * range) + ++seq);
  while (usedJobNos.has(no));
  usedJobNos.add(no);
  return no;
}
/** הזמנה עם משטח אחד בממתין למשלוח */
async function atShip(p: { plantId: string }, pallets = [1000]) {
  const total = pallets.reduce((a, b) => a + b, 0);
  const jobNo = freshJobNo(640000, 20000);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח סופרמרקט", itemCode: "ITEM-S", description: "קופסה", qty: total, price: 3, dueDate: israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: total, gross: total } as never));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${p.plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  const palletNos: string[] = [];
  for (const q of pallets) palletNos.push((must(await createPallet({ woId, qty: q, print: false } as never)) as { destWoNo: string }).destWoNo);
  return { orderId, woId, orderNo: `PO-${jobNo}`, palletNo: palletNos[0]!, palletNos };
}
const visibleOrders = async (plantId: string) => (await waitingJobs(await getSql(), plantId)).map((j) => j.orderId);
// ההדגמה של bootstrap כבר מכילה משטחים בשילוח: בודקים רק את ההזמנה של הבדיקה
const driverSees = async (plantId: string, orderNo: string) => (await waitingPallets({ plant_id: plantId } as never)).filter((r) => r.orderNo === orderNo).map((r) => r.woNo);

test("default: a regular order is in the day-to-day lists; moving it to the supermarket takes it out of the truck list, the driver list and the candidates' day-to-day group; moving back restores it, and each change is logged", async () => {
  const p = await plant();
  const { orderId, orderNo } = await atShip(p);
  assert.ok((await visibleOrders(p.plantId)).includes(orderId), "mto: planned like today");
  assert.ok((await driverSees(p.plantId, orderNo)).length >= 1, "the driver sees the pallet");
  const row = (await raw(`select supply_mode from orders where id = $1`, [orderId]))[0] as { supply_mode: string };
  assert.equal(row.supply_mode, "mto", "the default");

  const before = must(await api.listShipCandidates()).find((c) => c.id === orderId)!;
  assert.equal(before.bucket, "ready");

  assert.deepEqual(must(await api.setSupplyMode({ orderId, mode: "stock" } as never)), { mode: "stock", changed: true });
  assert.equal((await visibleOrders(p.plantId)).includes(orderId), false, "not offered for truck planning");
  assert.equal((await driverSees(p.plantId, orderNo)).length, 0, "not on the driver's loading list");
  const after = must(await api.listShipCandidates()).find((c) => c.id === orderId)!;
  assert.equal(after.supplyMode, "stock");
  assert.equal(after.bucket, "stock");
  assert.equal(((await raw(`select supply_mode_source, supply_mode_by_name from orders where id = $1`, [orderId]))[0] as any).supply_mode_source, "manual");
  assert.equal(((await raw(`select count(*)::int as n from delivery_actions where plant_id = $1 and action = 'setSupplyMode'`, [p.plantId]))[0] as any).n, 1, "logged");

  assert.deepEqual(must(await api.setSupplyMode({ orderId, mode: "stock" } as never)), { mode: "stock", changed: false }, "no change, no log");
  must(await api.setSupplyMode({ orderId, mode: "mto" } as never));
  assert.ok((await visibleOrders(p.plantId)).includes(orderId), "back to the day-to-day list at once");
  assert.equal(((await raw(`select count(*)::int as n from delivery_actions where plant_id = $1 and action = 'setSupplyMode'`, [p.plantId]))[0] as any).n, 2);
});

test("a pallet collected for an open call-off is back in the day-to-day lists; the rest of the order's pallets stay out", async () => {
  const p = await plant();
  const { orderId, orderNo } = await atShip(p);
  must(await api.setSupplyMode({ orderId, mode: "stock" } as never));
  assert.equal((await visibleOrders(p.plantId)).includes(orderId), false);
  assert.equal((await driverSees(p.plantId, orderNo)).length, 0);
  // המשטחים של ההזמנה שממתינים בשילוח (הפקע עצמו או משטחי־בן שלו)
  const atShipIds = (await raw(
    `select w.id, w.wo_no from work_orders w where w.order_id = $1 and w.qty > 0 and (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' order by s.seq limit 1) = 'ship'`,
    [orderId],
  )) as { id: string; wo_no: string }[];
  assert.ok(atShipIds.length >= 1, "the order has a pallet waiting at ship");
  const calloff = crypto.randomUUID();
  await raw(`insert into stock_calloffs (id, plant_id, customer, item_code, qty, status) values ($1, $2, 'לקוח סופרמרקט', 'ITEM-S', 1000, 'open')`, [calloff, p.plantId]);
  await raw(`insert into stock_calloff_lines (id, calloff_id, plant_id, order_id, qty, wo_ids) values ($1, $2, $3, $4, 1000, $5::jsonb)`, [crypto.randomUUID(), calloff, p.plantId, orderId, JSON.stringify([atShipIds[0]!.id])]);
  assert.ok((await visibleOrders(p.plantId)).includes(orderId), "the collected pallet is offered again for planning");
  assert.deepEqual(await driverSees(p.plantId, orderNo), [atShipIds[0]!.wo_no], "and only that pallet shows on the driver's list");
  await raw(`update stock_calloffs set status = 'cancelled' where id = $1`, [calloff]);
  assert.equal((await visibleOrders(p.plantId)).includes(orderId), false, "a cancelled call-off does not count");
});

test("the switch is blocked by a truck plan with the truck and the day; roles: only a manager", async () => {
  const p = await plant();
  const { orderId } = await atShip(p);
  const device = crypto.randomUUID();
  await raw(`insert into driver_devices (id, plant_id, name, created_by) values ($1, $2, 'משאית 7', 'x')`, [device, p.plantId]);
  const day = israelYmd();
  await raw(`insert into truck_planned_jobs (plant_id, day, order_id, device_id) values ($1, $2::date, $3, $4)`, [p.plantId, day, orderId, device]);
  const blocked = await api.setSupplyMode({ orderId, mode: "stock" } as never);
  assert.equal(blocked.ok, false);
  assert.match((blocked as { error: string }).error, /משאית 7/);
  assert.equal(((await raw(`select supply_mode from orders where id = $1`, [orderId]))[0] as any).supply_mode, "mto", "nothing changed");
  await raw(`delete from truck_planned_jobs where order_id = $1`, [orderId]);
  assert.equal(must(await api.setSupplyMode({ orderId, mode: "stock" } as never)).changed, true);

  // עובד רגיל לא משנה
  await raw(`insert into "user"(id, name, email, "emailVerified") values ('smw', 'עובד', 'smw@x.test', true)`).catch(() => undefined);
  asUser(p.owner);
  must(await api.createOperator({ name: "עובד סופרמרקט", username: `w${crypto.randomUUID().slice(0, 6)}`, password: "1234", role: "operator", machineIds: [`${p.plantId}-pack`] } as never));
  const worker = ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = 'עובד סופרמרקט' and m.plant_id = $1`, [p.plantId]))[0] as any).user_id as string;
  asUser(worker);
  assert.equal((await api.setSupplyMode({ orderId, mode: "mto" } as never)).ok, false);
});

const driverCall = async (action: string, body: object = {}, token = "") =>
  handleDriverApp(new Request(`http://x/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }), action);

test("the driver app (LOGIX-PARTIAL, the owner 30.11): loading a supermarket pallet with no call-off is accepted and records its own call-off in the driver's name; unloading it takes the call-off away", async () => {
  const p = await plant();
  const { orderId, palletNo } = await atShip(p);
  const { pairCode } = must(await api.addDriverDevice({ name: "משאית סופרמרקט" } as never));
  const token = ((await (await driverCall("pair", { code: pairCode })).json()) as { token: string }).token;
  must(await api.setSupplyMode({ orderId, mode: "stock" } as never));
  const calloffs = async () => (await raw(`select source, status, created_by_name from stock_calloffs where plant_id = $1`, [p.plantId])) as { source: string; status: string; created_by_name: string }[];

  const loaded = (await (await driverCall("load", { codes: [palletNo] }, token)).json()) as { added: string[]; refused: { code: string; why: string }[] };
  assert.deepEqual(loaded.added, [palletNo], "before: refused with 'צריך משיכה מהמשרד'");
  assert.equal(loaded.refused.length, 0);
  assert.deepEqual((await calloffs()).map((c) => [c.source, c.status, c.created_by_name]), [["scan", "open", "נהג משאית סופרמרקט"]]);

  must(((await (await driverCall("unload", { woNo: palletNo }, token)).json()) as { drafts: unknown[] }).drafts ? { ok: true, data: 1 } : { ok: false, error: "no drafts" });
  assert.deepEqual(await calloffs(), [], "the empty call-off the truck made is gone; the pallet is back in the supermarket");
});

test("dispatch: a supermarket order cannot be assigned to a truck until a pallet is collected for an open call-off; one refused key leaves the whole batch unassigned; unassigning is always allowed", async () => {
  const p = await plant();
  const regular = await atShip(p);
  const supermarket = await atShip(p, [600, 400]);
  const device = crypto.randomUUID();
  await raw(`insert into driver_devices (id, plant_id, name, created_by) values ($1, $2, 'משאית 9', 'x')`, [device, p.plantId]);
  const day = israelYmd();
  must(await api.setSupplyMode({ orderId: supermarket.orderId, mode: "stock" } as never));
  const planned = async () => ((await raw(`select order_id from truck_planned_jobs where plant_id = $1 and device_id is not null`, [p.plantId])) as { order_id: string }[]).map((r) => r.order_id).sort();

  // 1) כל המנה נבדקת לפני כל כתיבה: ההזמנה הרגילה מופיעה לפני הסופרמרקט ברשימה, ובכל זאת לא משובצת
  const refused = await api.assignTrucks({ day, deviceId: device, ids: [`order:${regular.orderId}`, `order:${supermarket.orderId}`] } as never);
  assert.equal(refused.ok, false);
  assert.match((refused as { error: string }).error, /סופרמרקט/);
  assert.deepEqual(await planned(), [], "nothing was planned, not even the regular order that came first");

  // 2) אחרי שנאסף משטח למשיכה פתוחה: מותר
  const pallets = (await raw(`select id from work_orders where order_id = $1 and qty > 0 and id <> $2 order by wo_no`, [supermarket.orderId, supermarket.woId])) as { id: string }[];
  const calloff = crypto.randomUUID();
  await raw(`insert into stock_calloffs (id, plant_id, customer, item_code, qty, status) values ($1, $2, 'לקוח סופרמרקט', 'ITEM-S', 600, 'open')`, [calloff, p.plantId]);
  await raw(`insert into stock_calloff_lines (id, calloff_id, plant_id, order_id, qty, wo_ids) values ($1, $2, $3, $4, 600, $5::jsonb)`, [crypto.randomUUID(), calloff, p.plantId, supermarket.orderId, JSON.stringify([pallets[0]!.id])]);
  const ok = await api.assignTrucks({ day, deviceId: device, ids: [`order:${regular.orderId}`, `order:${supermarket.orderId}`] } as never);
  assert.equal(ok.ok, true, "assign after collected");
  assert.deepEqual(await planned(), [regular.orderId, supermarket.orderId].sort());

  // 3) ההוצאה ממשאית תמיד מותרת, גם כשהמשיכה בוטלה בינתיים (המשטח כבר לא בשטח)
  await raw(`update stock_calloffs set status = 'cancelled' where id = $1`, [calloff]);
  const off = await api.assignTrucks({ day, deviceId: "", ids: [`order:${supermarket.orderId}`] } as never);
  assert.equal(off.ok, true, "unassign is always allowed");
  assert.deepEqual(await planned(), [regular.orderId], "only the regular order stays on the truck");
});

test("the week plan lets a supermarket order in only when a pallet is collected for an open call-off (pallet level, not the whole order)", async () => {
  const p = await plant();
  const { orderId, woId } = await atShip(p, [600, 400]);
  must(await api.setSupplyMode({ orderId, mode: "stock" } as never));
  const inWeek = async () => must(await api.weekPlanView({ from: israelYmd() } as never)).jobs.some((j) => j.orderId === orderId);
  assert.equal(await inWeek(), false, "stock, no call-off");
  const calloff = crypto.randomUUID();
  await raw(`insert into stock_calloffs (id, plant_id, customer, item_code, qty, status) values ($1, $2, 'לקוח סופרמרקט', 'ITEM-S', 1000, 'open')`, [calloff, p.plantId]);
  const line = crypto.randomUUID();
  await raw(`insert into stock_calloff_lines (id, calloff_id, plant_id, order_id, qty, wo_ids) values ($1, $2, $3, $4, 1000, '[]'::jsonb)`, [line, calloff, p.plantId, orderId]);
  assert.equal(await inWeek(), false, "an open call-off with no pallet collected yet does not bring the whole order in");
  const pallets = (await raw(`select id from work_orders where order_id = $1 and id <> $2 and qty > 0 order by wo_no`, [orderId, woId])) as { id: string }[];
  await raw(`update stock_calloff_lines set wo_ids = $2::jsonb where id = $1`, [line, JSON.stringify([pallets[0]!.id])]);
  assert.equal(await inWeek(), true, "a collected pallet brings the order in");
  await raw(`update stock_calloffs set status = 'cancelled' where id = $1`, [calloff]);
  assert.equal(await inWeek(), false);
});

test("the 'waiting for shipping' counter and its link skip supermarket pallets that were not collected; a collected pallet counts", async () => {
  const p = await plant();
  const { orderId, palletNos } = await atShip(p, [600, 400]);
  const woIds = async () => ((await raw(`select id, wo_no from work_orders where plant_id = $1 and wo_no = any($2::text[])`, [p.plantId, palletNos])) as { id: string; wo_no: string }[]);
  assert.equal((await offFieldWoIds(await getSql(), p.plantId)).size, 0, "regular order: nothing is off the field");
  const lookupCount = async () => {
    const { clause, params } = jobWhere(p.plantId, { q: "", woNo: "", relation: "", customer: "", orderNo: "", item: "", description: "", status: ["released"], station: "ship", code: "" } as never);
    return ((await raw(`select count(*)::int as n from work_orders w join orders o on o.id = w.order_id where ${clause} and o.id = '${orderId}'`, params as never)) as { n: number }[])[0]!.n;
  };
  assert.equal(await lookupCount(), 2, "the link lists both pallets while the order is regular");
  must(await api.setSupplyMode({ orderId, mode: "stock" } as never));
  const rows = await woIds();
  assert.deepEqual([...(await offFieldWoIds(await getSql(), p.plantId))].sort(), rows.map((r) => r.id).sort());
  assert.equal(await lookupCount(), 0, "the link no longer lists them");
  const calloff = crypto.randomUUID();
  await raw(`insert into stock_calloffs (id, plant_id, customer, item_code, qty, status) values ($1, $2, 'לקוח סופרמרקט', 'ITEM-S', 600, 'open')`, [calloff, p.plantId]);
  await raw(`insert into stock_calloff_lines (id, calloff_id, plant_id, order_id, qty, wo_ids) values ($1, $2, $3, $4, 600, $5::jsonb)`, [crypto.randomUUID(), calloff, p.plantId, orderId, JSON.stringify([rows[0]!.id])]);
  assert.equal(await lookupCount(), 1, "only the collected pallet");
  assert.deepEqual([...(await offFieldWoIds(await getSql(), p.plantId))], [rows[1]!.id]);
});

test("setSupplyMode: two managers at once change it once and log it once; the roles check is 'manager'", async () => {
  const p = await plant();
  const { orderId } = await atShip(p);
  const [a, b] = await Promise.all([api.setSupplyMode({ orderId, mode: "stock" } as never), api.setSupplyMode({ orderId, mode: "stock" } as never)]);
  assert.ok(a.ok && b.ok);
  assert.deepEqual([(a as any).data.changed, (b as any).data.changed].sort(), [false, true]);
  assert.equal(((await raw(`select count(*)::int as n from delivery_actions where plant_id = $1 and action = 'setSupplyMode'`, [p.plantId]))[0] as any).n, 1);
  assert.match(readFileSync("src/lib/mes/api/supply-mode.ts", "utf8"), /requireManager\(member\)/);
});

test("the risk board's 'waiting for shipping' list (hidden.ship) skips supermarket pallets that were not collected", async () => {
  const p = await plant();
  const { orderId } = await atShip(p);
  const orderNo = ((await raw(`select job_no from orders where id = $1`, [orderId]))[0] as { job_no: string }).job_no;
  const mine = async () => (await computeRisk(p.plantId, false)).hidden.ship.filter((r) => r.woNo.startsWith(orderNo)).length;
  const before = await mine();
  assert.ok(before >= 1, "a regular order's pallet is listed as waiting for shipping");
  must(await api.setSupplyMode({ orderId, mode: "stock" } as never));
  assert.equal(await mine(), 0, "a supermarket pallet is not");
});

test("dispatch, split order: the check is per PART, so a collected pallet in one part does not let the other part through", async () => {
  const p = await plant();
  const { orderId, woId } = await atShip(p, [600, 400]);
  const device = crypto.randomUUID();
  await raw(`insert into driver_devices (id, plant_id, name, created_by) values ($1, $2, 'משאית 5', 'x')`, [device, p.plantId]);
  const day = israelYmd();
  must(await api.setSupplyMode({ orderId, mode: "stock" } as never));
  const [p1, p2] = ((await raw(`select id from work_orders where order_id = $1 and id <> $2 and qty > 0 order by wo_no`, [orderId, woId])) as { id: string }[]).map((r) => r.id) as [string, string];
  // הזמנה מפוצלת לשני חלקים: חלק 2 = המשטח השני, חלק 1 = השאר
  await raw(`insert into truck_planned_jobs (plant_id, day, order_id, device_id, part, wo_ids) values ($1, $2::date, $3, null, 2, $4::jsonb)`, [p.plantId, day, orderId, JSON.stringify([p2])]);
  const calloff = crypto.randomUUID();
  await raw(`insert into stock_calloffs (id, plant_id, customer, item_code, qty, status) values ($1, $2, 'לקוח סופרמרקט', 'ITEM-S', 600, 'open')`, [calloff, p.plantId]);
  const line = crypto.randomUUID();
  await raw(`insert into stock_calloff_lines (id, calloff_id, plant_id, order_id, qty, wo_ids) values ($1, $2, $3, $4, 600, $5::jsonb)`, [line, calloff, p.plantId, orderId, JSON.stringify([p1])]);
  const assigned = async () => ((await raw(`select part from truck_planned_jobs where plant_id = $1 and order_id = $2 and device_id is not null order by part`, [p.plantId, orderId])) as { part: number }[]).map((r) => Number(r.part));

  // רק המשטח של חלק 1 נאסף: חלק 2 נחסם, גם ביחד עם חלק 1 (כל המנה נחסמת, לא משובץ כלום)
  const part2 = await api.assignTrucks({ day, deviceId: device, ids: [`order:${orderId}:2`] } as never);
  assert.equal(part2.ok, false);
  assert.match((part2 as { error: string }).error, /חלק 2/);
  const both = await api.assignTrucks({ day, deviceId: device, ids: [`order:${orderId}`, `order:${orderId}:2`] } as never);
  assert.equal(both.ok, false);
  assert.deepEqual(await assigned(), [], "nothing was assigned, not even the collected part");
  // חלק 1 לבדו (המשטח שנאסף) מותר
  assert.equal((await api.assignTrucks({ day, deviceId: device, ids: [`order:${orderId}`] } as never)).ok, true);
  assert.deepEqual(await assigned(), [1]);

  // אחרי שגם משטח חלק 2 נאסף: מותר
  await raw(`update stock_calloff_lines set wo_ids = $2::jsonb where id = $1`, [line, JSON.stringify([p1, p2])]);
  assert.equal((await api.assignTrucks({ day, deviceId: device, ids: [`order:${orderId}:2`] } as never)).ok, true);
  assert.deepEqual(await assigned(), [1, 2]);
  // והוצאה ממשאית מותרת תמיד
  assert.equal((await api.assignTrucks({ day, deviceId: "", ids: [`order:${orderId}:2`] } as never)).ok, true);
});
