/**
 * DISPATCH-V2 — האפליקציה לפי תפקיד (the owner 1.12): מי פותח איזה בית; המחסנאי סורק משטחים על משאית (כל משטח של הפקע נספר, הזמנה שלא בסידור — שואלים,
 * מספר פקע לבד — בחירת משטח); הבעלים רואה את היום במבט אחד, ובכלל זה מה שנמסר ועוד לא בחשבשבת (קריאה בלבד).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { israelYmd } from "@/lib/mes/rules/dates";
import { canIssueFromPhone, homeRole, mobileRoles, showTrucksWhere } from "@/lib/mes/rules/mobile-roles";
import { canOpen } from "@/lib/mes/rules/roles";
import { pickSwap } from "@/lib/mes/rules/note-swap";
import { dayRoutesOf, nextWorkingDay, ownerMapOf, positionRows, tomorrowPlanOf, truckAge } from "@/lib/mes/rules/owner-map";
import type { PlanStop } from "@/lib/mes/rules/route-plan";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const DAY = israelYmd();

test("who opens which home: the owner all three (owner first), admin / production dispatcher and warehouse, a worker at shipping the warehouse, others none", () => {
  const ship = [{ centerId: "ship" }];
  assert.deepEqual(mobileRoles({ role: "manager", roles: ["owner"] }, []), ["owner", "dispatcher", "warehouse", "office"]);
  assert.deepEqual(mobileRoles({ role: "manager", roles: ["production"] }, []), ["dispatcher", "warehouse"]);
  assert.deepEqual(mobileRoles({ role: "manager", roles: ["sales"] }, []), ["office"], "the one app: sales gets the office home (the owner 2.12)");
  assert.deepEqual(mobileRoles({ role: "manager", roles: ["admin"] }, []), ["dispatcher", "warehouse", "office"]);
  assert.deepEqual(mobileRoles({ role: "operator" }, ship), ["warehouse"]);
  assert.deepEqual(mobileRoles({ role: "operator" }, [{ centerId: "glue" }]), []);
  assert.deepEqual(mobileRoles({ role: "operator", partnerId: "p1" }, ship), [], "a supplier has no home here");
  assert.equal(homeRole({ role: "manager", roles: ["owner"] }, [], "dispatcher"), "dispatcher");
  assert.equal(homeRole({ role: "manager", roles: ["production"] }, [], "owner"), "dispatcher", "a home you may not open falls back to yours");
  const on = { modules: ["new_app"] };
  assert.equal(canOpen({ role: "operator", ...on }, "/m/warehouse"), true);
  assert.equal(canOpen({ role: "operator", ...on }, "/m"), false);
  assert.equal(canOpen({ role: "manager", roles: ["production"], ...on }, "/m"), true);
  // the switch off (no row = off): no one opens the new app, the owner neither
  assert.equal(canOpen({ role: "manager", roles: ["owner"] }, "/m"), false);
  assert.equal(canOpen({ role: "operator" }, "/m/warehouse"), false);
});

test("'where are the trucks' on the ship queue and the pallet scan (the owner 15.12: 'מוטי (מחסנאי) לא רואה את מיקום הנהג'): a worker at shipping and a production manager with the new app; not a worker elsewhere, not a supplier, not with the switch off", () => {
  const on = { modules: ["new_app"] };
  // Moti on production 15.12: operator, machines at die, pack, paper and ship
  const moti = [{ centerId: "die" }, { centerId: "pack" }, { centerId: "paper" }, { centerId: "ship" }];
  assert.equal(showTrucksWhere({ role: "operator", ...on }, moti), true);
  assert.equal(showTrucksWhere({ role: "manager", roles: ["production"], ...on }, []), true);
  assert.equal(showTrucksWhere({ role: "operator", ...on }, [{ centerId: "glue" }]), false);
  assert.equal(showTrucksWhere({ role: "operator", partnerId: "p1", ...on }, moti), false);
  assert.equal(showTrucksWhere({ role: "operator" }, moti), false, "new_app off: the screen doesn't open, so no link");
});

async function plant(newApp = true) {
  const uid = `mb-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים טלפון", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל טלפון" }));
  // the new phone app is behind one switch (module new_app, the owner 2.12)
  if (newApp) await raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) select plant_id, 'new_app', true, 'בדיקה' from members where user_id = $1 on conflict do nothing`, [uid]);
  return ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as any).plant_id as string;
}
const driver = async (action: string, body: object, token: string) =>
  handleDriverApp(new Request(`http://x/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
async function truck(name: string) {
  const { pairCode } = must(await api.addDriverDevice({ name } as never));
  await driver("pair", { code: pairCode }, "");
  return must(await api.dayPlanView({ day: DAY } as never)).devices.find((d) => d.name === name)!.id;
}
let seq = 0;
async function waitingJob(customer: string, pallets: number[]) {
  const no = String(650000 + Math.floor(Math.random() * 9000) + ++seq);
  const qty = pallets.reduce((a, b) => a + b, 0);
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer, itemCode: "ITEM-MB", description: "מגש לפירות", qty, dueDate: DAY } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  for (const q of pallets) must(await createPallet({ woId, qty: q, print: false } as never));
  const job = must(await api.dayPlanView({ day: DAY } as never)).jobs.find((x) => x.orderId === orderId)!;
  return { orderId, jobNo: no, pallets: job.pallets.map((p) => p.woNo) };
}

test("warehouse: the truck's loading list shows planned vs scanned; any pallet of the WO counts; another order asks first; a WO number alone gives a pick list", async () => {
  await plant();
  const t1 = await truck("משאית מחסן");
  const t2 = await truck("משאית אחרת");
  const j = await waitingJob("לקוח מחסן", [800, 800, 800, 800]);
  const other = await waitingJob("לקוח אחר", [100]);
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}`], deviceId: t1 } as never));
  must(await api.assignTrucks({ day: DAY, ids: [`order:${other.orderId}`], deviceId: t2 } as never));
  must(await api.setPlanQty({ orderId: j.orderId, part: 1, pallets: 2 } as never));

  let day = must(await api.warehouseDayView({ day: DAY } as never));
  let row = day.trucks.find((x) => x.deviceId === t1)!.rows[0]!;
  assert.deepEqual([row.kind, row.item, row.customer, row.planned, row.scanned, row.perPallet, row.shelf], ["plan", "מגש לפירות", "לקוח מחסן", 2, 0, 800, 4]);
  const shelfAfter = async () => must(await api.warehouseDayView({ day: DAY } as never)).trucks.find((x) => x.deviceId === t1)!.rows.find((r) => r.orderId === j.orderId)!.shelf;

  // scan the third pallet: counted
  const r1 = must(await api.scanOntoTruck({ day: DAY, deviceId: t1, code: j.pallets[2]! } as never));
  assert.ok(r1.ok && r1.planned === 2 && r1.scanned === 1 && r1.warning === "");
  assert.equal(await shelfAfter(), 3, "the shelf no longer counts the pallet that went on the truck");
  // the same pallet again: a warning, nothing doubles
  const again = must(await api.scanOntoTruck({ day: DAY, deviceId: t1, code: j.pallets[2]! } as never));
  assert.ok(again.ok && again.warning === "again" && again.scanned === 1);
  must(await api.scanOntoTruck({ day: DAY, deviceId: t1, code: j.pallets[0]! } as never));
  const over = must(await api.scanOntoTruck({ day: DAY, deviceId: t1, code: j.pallets[3]! } as never));
  assert.ok(over.ok && over.warning === "over" && over.scanned === 3, "over the plan: loaded, with a warning");

  // a pallet of an order on another truck: asked first, loaded only with force
  const ask = must(await api.scanOntoTruck({ day: DAY, deviceId: t1, code: other.pallets[0]! } as never));
  assert.ok(!ask.ok && ask.reason === "not_planned");
  assert.equal((await raw(`select count(*)::int as n from pallet_loads where wo_id = (select id from work_orders where wo_no = $1)`, [other.pallets[0]]))[0]!.n, 0);
  const forced = must(await api.scanOntoTruck({ day: DAY, deviceId: t1, code: other.pallets[0]!, force: true } as never));
  assert.ok(forced.ok && forced.warning === "not_planned");

  // a WO number alone: pick which pallet
  const pick = must(await api.scanOntoTruck({ day: DAY, deviceId: t1, code: j.jobNo } as never));
  assert.ok(!pick.ok && pick.reason === "pick" && (pick.pallets ?? []).length === 4);

  day = must(await api.warehouseDayView({ day: DAY } as never));
  row = day.trucks.find((x) => x.deviceId === t1)!.rows.find((r) => r.orderId === j.orderId)!;
  assert.deepEqual([row.scanned, row.scannedPallets.sort()], [3, [j.pallets[0], j.pallets[2], j.pallets[3]].sort()]);
});

test("decision 6 (pure): a tied pallet not yet loaded with the same content is swapped; a different content goes to a person; the note's own pallet changes nothing", () => {
  const tied = [
    { deliveryId: "d1", woId: "a", woNo: "A", qty: 800, loaded: true },
    { deliveryId: "d1", woId: "b", woNo: "B", qty: 500, loaded: false },
    { deliveryId: "d1", woId: "c", woNo: "C", qty: 800, loaded: false },
  ];
  assert.deepEqual(pickSwap({ woId: "x", qty: 800 }, tied), { kind: "swap", from: tied[2] }, "the loaded one is never swapped away");
  assert.deepEqual(pickSwap({ woId: "x", qty: 300 }, tied), { kind: "different", deliveryId: "d1" });
  assert.deepEqual(pickSwap({ woId: "a", qty: 800 }, tied), { kind: "none" }, "the note's own pallet");
  assert.deepEqual(pickSwap({ woId: "x", qty: 800 }, []), { kind: "none" }, "no note");
  assert.deepEqual(pickSwap({ woId: "x", qty: 800 }, [{ ...tied[0]! }]), { kind: "none" }, "all tied pallets are already on the truck");
});

test("decision 6: an issued note on the truck — a same-content pallet scanned instead of the tied one swaps on the note (logged, line qty unchanged); a different content only warns; a signed note never changes", async () => {
  const plantId = await plant();
  const t1 = await truck("משאית החלפה");
  const j = await waitingJob("לקוח החלפה", [800, 800, 800, 500]);
  const id = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 1600 }], shipAddress: "הרצל 1" } as never)).id;
  must(await api.issueDelivery({ id } as never));
  must(await api.assignTrucks({ day: DAY, ids: [id], deviceId: t1 } as never));
  const tiedNow = async () => ((await raw(`select wo_no from delivery_pallets where delivery_id = $1 order by wo_no`, [id])) as { wo_no: string }[]).map((r) => r.wo_no);
  const before = await tiedNow();
  assert.equal(before.length, 2);
  const untied = j.pallets.filter((p) => !before.includes(p));
  const same = untied.find((p) => p !== j.pallets[3])!;
  const lineQty = async () => Number(((await raw(`select qty from delivery_lines where delivery_id = $1`, [id]))[0] as any).qty);

  // a different content (500 instead of 800): loaded, with a warning, and the note does not change
  const diff = must(await api.scanOntoTruck({ day: DAY, deviceId: t1, code: j.pallets[3]! } as never));
  assert.ok(diff.ok && diff.warning === "note_differs" && diff.swappedFor === "");
  assert.deepEqual(await tiedNow(), before);

  // the same content: swapped for a tied pallet not on the truck yet
  const sw = must(await api.scanOntoTruck({ day: DAY, deviceId: t1, code: same } as never));
  assert.ok(sw.ok && before.includes(sw.swappedFor) && sw.warning === "", JSON.stringify(sw));
  assert.deepEqual(await tiedNow(), [...before.filter((p) => p !== sw.swappedFor), same].sort());
  assert.equal(await lineQty(), 1600, "the line quantity (what Hashavshevet gets) is unchanged");
  const log = (await raw(`select action, ids from delivery_actions where plant_id = $1 and action = 'swapOnLoad'`, [plantId])) as { ids: string[] }[];
  assert.equal(log.length, 1);
  assert.deepEqual(log[0]!.ids, [id]);

  // the note's own pallet: nothing to swap
  const own = before.find((p) => p !== sw.swappedFor)!;
  const ok = must(await api.scanOntoTruck({ day: DAY, deviceId: t1, code: own } as never));
  assert.ok(ok.ok && ok.swappedFor === "");

  // a signed note never changes
  await raw(`update deliveries set pod_name = 'חתם' where id = $1`, [id]);
  await raw(`delete from pallet_loads where device_id = $1`, [t1]);
  const signed = must(await api.scanOntoTruck({ day: DAY, deviceId: t1, code: sw.swappedFor } as never));
  assert.ok(signed.ok && signed.swappedFor === "");
  assert.deepEqual(await tiedNow(), [...before.filter((p) => p !== sw.swappedFor), same].sort());
});

const pstop = (key: string, o: Partial<PlanStop> = {}): PlanStop => ({ key, noteIds: [key], docNos: [], customer: key, address: "הרצל 1", lat: 32.1, lng: 34.8, hours: "", windows: null, minutes: 20, warnings: [], blocked: false, skipped: false, eta: "", margin: null, estimated: true, pallets: 1, learned: false, ...o });

test("owner map (pure): stops numbered in order without skipped / blocked or no place, done ones marked, the truck where it is, bounds over all", () => {
  const map = ownerMapOf({
    depot: { lat: 32.0, lng: 34.7 },
    trucks: [{ deviceId: "t1", name: "א", stopped: 25 }, { deviceId: "t2", name: "ב", stopped: null }],
    plans: [{ deviceId: "t1", stops: [pstop("a", { lat: 32.2, lng: 34.9 }), pstop("x", { skipped: true }), pstop("b", { lat: null, lng: null }), pstop("c", { lat: 32.3, lng: 35.0 })] }],
    last: [{ deviceId: "t1", lat: 32.25, lng: 34.95, at: "2026-12-02T08:00:00Z", live: true }],
    closedIds: new Set(["a"]),
  });
  assert.deepEqual(map.depot, [34.7, 32.0]);
  const t1 = map.trucks[0]!;
  assert.deepEqual(t1.stops.map((s) => [s.n, s.customer, s.done]), [[1, "a", true], [3, "c", false]], "the number is the place in the route; a stop with no place is not drawn");
  assert.deepEqual([t1.at?.lat, t1.stopped], [32.25, 25]);
  assert.deepEqual([map.trucks[1]!.at, map.trucks[1]!.stops], [null, []]);
  assert.deepEqual(map.bounds, [[34.7, 32.0], [35.0, 32.3]]);
  assert.equal(ownerMapOf({ depot: null, trucks: [], plans: [], last: [], closedIds: new Set() }).bounds, null);
});

test("the new phone app is off by default (the owner 2.12: all at once, with his OK): its screens and actions refuse, and the driver app answers as before", async () => {
  await plant(false);
  const t1 = await truck("משאית מתג");
  for (const r of [await api.ownerDayView(), await api.warehouseDayView({ day: DAY } as never), await api.scanOntoTruck({ day: DAY, deviceId: t1, code: "1" } as never), await api.createTruckTask({ title: "לאסוף", day: DAY } as never)]) {
    assert.ok(!r.ok && /אפליקציה חדשה/.test(r.error), JSON.stringify(r));
  }
});

test("owner: the day at a glance; signed notes not yet in Hashavshevet are counted, nothing is written there", async () => {
  await plant();
  await truck("משאית בעלים");
  const j = await waitingJob("לקוח בעלים", [10]);
  const id = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 10 }], shipAddress: "הרצל 1" } as never)).id;
  must(await api.issueDelivery({ id } as never));
  let d = must(await api.ownerDayView());
  assert.equal(d.waiting.notes, 1);
  assert.equal(d.notInHash.count, 0);
  assert.equal(d.map.trucks.length, 1);
  assert.equal(d.map.trucks[0]!.at, null, "no GPS point yet");
  await raw(`insert into truck_points (device_id, plant_id, at, lat, lng, speed) values ($1, (select plant_id from driver_devices where id = $1), now(), 32.05, 34.8, 14)`, [d.map.trucks[0]!.deviceId]);
  const at = must(await api.ownerDayView()).map.trucks[0]!.at;
  assert.deepEqual([at?.lat, at?.live], [32.05, true], "the truck shows where it is now");
  await raw(`update deliveries set status = 'shipped', pod_name = 'בדיקה', pod_signed_at = now() - interval '3 days' where id = $1`, [id]);
  d = must(await api.ownerDayView());
  assert.deepEqual([d.notInHash.count, d.notInHash.oldestDays, d.waiting.notes], [1, 3, 0]);
  const hash = (await raw(`select hash_status, hash_doc_id from deliveries where id = $1`, [id]))[0] as any;
  assert.deepEqual([hash.hash_doc_id, hash.hash_status ?? ""], [null, hash.hash_status ?? ""], "read only");
  await raw(`update deliveries set hash_doc_id = 80310 where id = $1`, [id]);
  assert.equal(must(await api.ownerDayView()).notInHash.count, 0, "once in Hashavshevet it is not counted");
});

const T0 = Date.parse("2026-12-02T12:00:00Z");
const ago = (min: number) => new Date(T0 - min * 60_000).toISOString();

test("owner map (pure): the last known position of each truck with its age, stale after 30 minutes, a truck with no point listed under the map", () => {
  const map = ownerMapOf({
    depot: null,
    trucks: [{ deviceId: "a", name: "חי", stopped: null }, { deviceId: "b", name: "ישן", stopped: null }, { deviceId: "c", name: "אתמול", stopped: null }, { deviceId: "d", name: "בלי", stopped: null }],
    plans: [],
    last: [
      { deviceId: "a", lat: 32.1, lng: 34.8, at: ago(5), live: true },
      { deviceId: "b", lat: 32.2, lng: 34.9, at: ago(3 * 60), live: false },
      { deviceId: "c", lat: 32.3, lng: 35.0, at: ago(24 * 60 + 5), live: false },
    ],
    closedIds: new Set(),
    nowMs: T0,
  });
  assert.deepEqual(map.trucks.map((t) => [t.name, t.at?.ageMin ?? null, t.at?.stale ?? null]), [["חי", 5, false], ["ישן", 180, true], ["אתמול", 1445, true], ["בלי", null, null]]);
  assert.deepEqual(map.noLocation, [{ deviceId: "d", name: "בלי" }]);
  assert.ok(map.bounds, "the stale points are inside the bounds too");
  assert.equal(ownerMapOf({ depot: null, trucks: [{ deviceId: "a", name: "א", stopped: null }], plans: [], last: [{ deviceId: "a", lat: 1, lng: 1, at: ago(30), live: false }], closedIds: new Set(), nowMs: T0 }).trucks[0]!.at!.stale, false, "exactly 30 minutes is still not stale");
  assert.deepEqual([truckAge(ago(7), T0), truckAge(ago(3 * 60 + 10), T0)].map((a) => [a.unit, a.n]), [["min", 7], ["hour", 3]]);
  assert.deepEqual([truckAge("2026-12-01T12:05:00Z", T0 + 3_600_000).unit, truckAge("2026-12-01T12:05:00Z", T0 + 3_600_000).stamp], ["date", "01/12 14:05"]);
});

test("the owner map root cause: trucksLive looked only 18 hours back, so a truck last seen yesterday had no point; with lastKnownDays it keeps its last point however old", async () => {
  const uid = `mb-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים מפה", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל מפה" }));
  await raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) select plant_id, 'new_app', true, 'בדיקה' from members where user_id = $1 on conflict do nothing`, [uid]);
  const plantId = ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as any).plant_id as string;
  const old = await truck("משאית אתמול");
  const fresh = await truck("משאית עכשיו");
  const none = await truck("משאית בלי נקודה");
  const put = (id: string, min: number, lat: number) => raw(`insert into truck_points (device_id, plant_id, at, lat, lng) values ($1, $2, now() - make_interval(mins => $3), $4, 34.8)`, [id, plantId, min, lat]);
  await put(old, 2 * 24 * 60, 32.1);
  await put(old, 3 * 24 * 60, 32.9);
  await put(fresh, 4, 32.2);
  const sql = await (await import("@/lib/db")).getSql();
  const { trucksLive } = await import("@/lib/mes/dispatch.server");
  assert.equal((await trucksLive(sql, plantId, DAY)).find((l) => l.deviceId === old)!.last, null, "the board's default is unchanged");
  const live = await trucksLive(sql, plantId, DAY, Date.now(), 30);
  assert.equal(live.find((l) => l.deviceId === old)!.last?.lat, 32.1, "the newest of its points, two days old");
  assert.equal(live.find((l) => l.deviceId === old)!.live, false);
  assert.equal(live.find((l) => l.deviceId === fresh)!.live, true);
  assert.equal(live.find((l) => l.deviceId === none)!.last, null);
  const owner = must(await api.ownerDayView());
  assert.deepEqual(owner.map.trucks.map((t) => [t.name, t.at === null ? "none" : t.at.stale ? "stale" : "live"]).sort(), [["משאית אתמול", "stale"], ["משאית בלי נקודה", "none"], ["משאית עכשיו", "live"]]);
  assert.deepEqual(owner.map.noLocation.map((x) => x.name), ["משאית בלי נקודה"]);
});

test("tomorrow's plan (pure): the next working day, per truck the driver and stops in order without skipped ones, notes assigned but not computed fall back to customers", () => {
  const workdays = (d: Date) => d.getDay() !== 5 && d.getDay() !== 6;
  assert.equal(nextWorkingDay("2026-12-02", workdays), "2026-12-03", "Wednesday: Thursday");
  assert.equal(nextWorkingDay("2026-12-03", workdays), "2026-12-06", "Thursday: tomorrow is Friday, the next working day is Sunday");
  assert.equal(nextWorkingDay("2026-12-02", (d) => d.getDate() !== 3 && workdays(d)), "2026-12-06", "a holiday is skipped too");
  assert.equal(nextWorkingDay("2026-09-20"), "2026-09-22", "the real calendar: Yom Kippur (21.9) is skipped");
  const plan = tomorrowPlanOf({
    today: "2026-12-03",
    devices: [{ deviceId: "t1", name: "א" }, { deviceId: "t2", name: "ב" }, { deviceId: "t3", name: "ג" }],
    plans: [{ deviceId: "t1", driver: "משה", status: "approved", stops: [pstop("a", { customer: "ראשון" }), pstop("x", { customer: "מדולג", skipped: true }), pstop("c", { customer: "שני" })] }],
    assigned: [{ deviceId: "t2", customer: "לקוח ב" }, { deviceId: "t2", customer: "לקוח ב" }, { deviceId: "t2", customer: "לקוח ג" }],
    isWorkday: workdays,
  });
  assert.deepEqual([plan.day, plan.isTomorrow], ["2026-12-06", false]);
  assert.deepEqual(plan.trucks.map((t) => [t.name, t.driver, t.stops.map((s) => s.customer)]), [["א", "משה", ["ראשון", "שני"]], ["ב", "", ["לקוח ב", "לקוח ג"]], ["ג", "", []]]);
  assert.equal(tomorrowPlanOf({ today: "2026-12-02", devices: [], plans: [], assigned: [], isWorkday: workdays }).isTomorrow, true);
});

test("the owner home carries tomorrow's plan from the day plans the dispatcher board holds", async () => {
  await plant();
  const t1 = await truck("משאית מחר");
  const day = nextWorkingDay(DAY);
  await raw(`insert into truck_day_plans (plant_id, device_id, day, status, stops, driver_name) select plant_id, $1, $2::date, 'draft', $3::jsonb, 'דני' from driver_devices where id = $1`, [t1, day, JSON.stringify([pstop("n1", { customer: "לקוח מחר" })])]);
  const o = must(await api.ownerDayView());
  assert.equal(o.tomorrow.day, day);
  assert.deepEqual(o.tomorrow.trucks.map((t) => [t.name, t.driver, t.stops.map((s) => s.customer)]), [["משאית מחר", "דני", ["לקוח מחר"]]]);
});

test("today's route (pure, the owner 3.12): per truck driver, departure and stops in the plan's order, each delivered or pending; skipped / blocked out; no plan = no departure", () => {
  const routes = dayRoutesOf({
    day: "2026-12-03",
    devices: [{ deviceId: "t1", name: "א" }, { deviceId: "t2", name: "ב" }, { deviceId: "t3", name: "ג" }, { deviceId: "t4", name: "ד" }],
    plans: [
      { deviceId: "t1", driver: "שמואל", status: "approved", departMinute: 450, stops: [pstop("a", { customer: "לקוח ב" }), pstop("x", { customer: "מדולג", skipped: true }), pstop("b", { customer: "לקוח ד" }), pstop("c", { customer: "לקוח ו", blocked: true }), pstop("d", { customer: "לקוח ו צרעה" })] },
      { deviceId: "t2", driver: "", status: "draft", startAt: "2026-12-03T06:15:00Z", stops: [pstop("e", { customer: "אחר" })] },
      { deviceId: "t3", driver: "", status: "draft", departMinute: null, stops: [] },
    ],
    assigned: [{ deviceId: "t3", customer: "שובץ" }],
    closedIds: new Set(["a"]),
    startMinute: 420,
  });
  assert.deepEqual(routes[0]!.stops.map((s) => [s.customer, s.status]), [["לקוח ב", "delivered"], ["לקוח ד", "pending"], ["לקוח ו צרעה", "pending"]]);
  assert.deepEqual([routes[0]!.driver, routes[0]!.departAt], ["שמואל", "2026-12-03T05:30:00.000Z"], "07:30 Israel time");
  assert.equal(routes[1]!.departAt, "2026-12-03T06:15:00.000Z", "a computed start wins");
  assert.deepEqual([routes[2]!.departAt, routes[2]!.stops.map((s) => [s.customer, s.status])], ["2026-12-03T05:00:00.000Z", [["שובץ", "pending"]]], "no departure of its own: the plant's; not computed: the assigned customers");
  assert.deepEqual([routes[3]!.status, routes[3]!.departAt, routes[3]!.stops], ["none", "", []]);
});

test("positions under the map (pure): every truck, live / stale / none, whatever the map does", () => {
  const map = ownerMapOf({
    depot: null,
    trucks: [{ deviceId: "a", name: "חי", stopped: null }, { deviceId: "b", name: "ישן", stopped: null }, { deviceId: "c", name: "בלי", stopped: null }],
    plans: [],
    last: [{ deviceId: "a", lat: 32.1, lng: 34.8, at: ago(5), live: true }, { deviceId: "b", lat: 32.2, lng: 34.9, at: ago(3 * 60), live: false }],
    closedIds: new Set(),
    nowMs: T0,
  });
  assert.deepEqual(positionRows(map, T0).map((r) => [r.name, r.state, r.age?.unit ?? null]), [["חי", "live", "min"], ["ישן", "stale", "hour"], ["בלי", "none", null]]);
});

test("the owner home carries today's route: today's approved plan with driver, departure and each stop delivered / pending; another day's plan is not today's", async () => {
  await plant();
  const t1 = await truck("משאית היום");
  const t2 = await truck("משאית שנייה");
  const j = await waitingJob("לקוח ב היום", [10]);
  const id = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 10 }], shipAddress: "המלאכה 4" } as never)).id;
  must(await api.issueDelivery({ id } as never));
  await raw(`update deliveries set status = 'shipped', pod_name = 'יוסי' where id = $1`, [id]);
  const stops = [pstop(id, { customer: "לקוח ב היום" }), pstop("n-zahav", { customer: "לקוח ד" }), pstop("n-wis", { customer: "לקוח ו" })];
  await raw(`insert into truck_day_plans (plant_id, device_id, day, status, stops, driver_name, depart_minute) select plant_id, $1, $2::date, 'approved', $3::jsonb, 'שמואל', 450 from driver_devices where id = $1`, [t1, DAY, JSON.stringify(stops)]);
  await raw(`insert into truck_day_plans (plant_id, device_id, day, status, stops, driver_name) select plant_id, $1, ($2::date - 1), 'approved', $3::jsonb, 'אתמול' from driver_devices where id = $1`, [t2, DAY, JSON.stringify([pstop("old", { customer: "של אתמול" })])]);
  const o = must(await api.ownerDayView());
  const mine = o.today.find((r) => r.deviceId === t1)!;
  assert.deepEqual([mine.name, mine.driver, mine.status], ["משאית היום", "שמואל", "approved"]);
  assert.equal(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit" }).format(new Date(mine.departAt)), "07:30");
  assert.deepEqual(mine.stops.map((s) => [s.customer, s.status]), [["לקוח ב היום", "delivered"], ["לקוח ד", "pending"], ["לקוח ו", "pending"]]);
  assert.deepEqual(o.today.find((r) => r.deviceId === t2)!.stops, [], "yesterday's plan is not today's route");
});

test("a dispatcher's or warehouse worker's phone is not a truck (the owner 3.12, 'Moti can't be in the route'): no route column, no owner / warehouse / bot truck, and assigning to it is refused", async () => {
  const plantId = await plant();
  const office = await truck("מכשיר משרד - משאית");
  // Moti, a dispatcher who works in the warehouse, paired his phone under his own name: created as kind 'vehicle' like every row
  const uid = `mb-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מוטי כהן", `${uid}@x.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role) values ($1, $2, 'מוטי כהן', 'operator')`, [uid, plantId]);
  const { pairCode } = must(await api.addDriverDevice({ name: "מוטי" } as never));
  await driver("pair", { code: pairCode }, "");
  const moti = ((await raw(`select id from driver_devices where plant_id = $1 and name = 'מוטי'`, [plantId]))[0] as any).id as string;
  const kind = ((await raw(`select kind from driver_devices where id = $1`, [moti]))[0] as any).kind;
  assert.equal(kind, "vehicle", "the data as it is: the phone row carries the default kind");
  const view = must(await api.dayPlanView({ day: DAY } as never));
  assert.deepEqual(view.devices.map((d) => d.name), ["מכשיר משרד - משאית"], "the board's columns: the driving device only");
  assert.deepEqual(view.capacities.map((c) => c.id), [office]);
  assert.deepEqual(must(await api.ownerDayView()).today.map((r) => r.name), ["מכשיר משרד - משאית"]);
  assert.deepEqual(must(await api.warehouseDayView({ day: DAY } as never)).trucks.map((t) => t.name), ["מכשיר משרד - משאית"]);
  const j = await waitingJob("לקוח מוטי", [5]);
  const id = must(await api.createDelivery({ lines: [{ orderId: j.orderId, qty: 5 }], shipAddress: "הרצל 1" } as never)).id;
  must(await api.issueDelivery({ id } as never));
  const r = await api.assignTrucks({ day: DAY, ids: [id], deviceId: moti } as never);
  assert.ok(!r.ok && /לא נוהג/.test(r.error), JSON.stringify(r));
  // a note already left on his phone (before the rule) waits for a truck on the board; the row itself is not changed
  await raw(`insert into truck_assignments (plant_id, day, delivery_id, device_id) values ($1, $2::date, $3, $4)`, [plantId, DAY, id, moti]);
  const after = must(await api.dayPlanView({ day: DAY } as never));
  assert.equal(after.notes.find((n) => n.id === id)!.deviceId, "", "shown as waiting for a truck");
  assert.equal(((await raw(`select device_id from truck_assignments where delivery_id = $1`, [id]))[0] as any).device_id, moti, "nothing written");
  // the CTO's read query (scripts/db-read/route-person-devices.sql) lists the same row and what is attached to it
  const q = (await import("node:fs")).readFileSync("scripts/db-read/route-person-devices.sql", "utf8").replace(/;\s*$/, "");
  const rows = (await raw(q)) as { device_id: string; what: string; plant_id: string }[];
  assert.deepEqual(rows.filter((r) => r.plant_id === plantId).map((r) => [r.device_id, r.what]), [[moti, "device"], [moti, "note"]]);
});

test("issue a note from the phone (the owner 6.12): the owner, admin, production and a worker at shipping get the way in; sales, a supplier and a trial do not", () => {
  const ship = [{ centerId: "ship" }];
  assert.equal(canIssueFromPhone({ role: "manager", roles: ["owner"] }, []), true, "the owner on the owner home");
  assert.equal(canIssueFromPhone({ role: "manager", roles: ["admin"] }, []), true, "office");
  assert.equal(canIssueFromPhone({ role: "manager", roles: ["production"] }, []), true);
  assert.equal(canIssueFromPhone({ role: "operator" }, ship), true);
  assert.equal(canIssueFromPhone({ role: "manager", roles: ["sales"] }, []), false);
  assert.equal(canIssueFromPhone({ role: "operator", partnerId: "p1" }, ship), false);
  assert.equal(canIssueFromPhone({ role: "manager", roles: ["owner"], trial: true } as never, []), false);
  assert.equal(canOpen({ role: "manager", roles: ["owner"], modules: ["new_app"] }, "/ship-scan"), true);
});

test("the dispatcher's truck locations (the owner 7.12): dispatchMapView gives the same live map as the owner home — each truck with its last point — and refuses while the phone app is off", async () => {
  await plant(false);
  const off = await api.dispatchMapView();
  assert.ok(!off.ok && /אפליקציה חדשה/.test(off.error), JSON.stringify(off));
  const plantId = await plant();
  const t1 = await truck("משאית מיקום");
  await raw(`insert into truck_points (device_id, plant_id, at, lat, lng) values ($1, $2, now() - interval '5 minutes', 32.1, 34.8)`, [t1, plantId]);
  const map = must(await api.dispatchMapView());
  const mine = map.trucks.find((x) => x.deviceId === t1)!;
  assert.equal(mine.name, "משאית מיקום");
  assert.deepEqual([mine.at?.lat, mine.at?.lng], [32.1, 34.8]);
  assert.deepEqual(map.trucks.length, must(await api.ownerDayView()).map.trucks.length, "the same trucks as the owner's map");
});

test("the storekeeper sees where the truck is (the owner 13.12: 'שלמחסנאי יהיה גם אפשרות לראות איפה הנהג נמצא'): warehouseDayView carries each truck's last point, read only, for a worker at shipping; a truck with no point has none", async () => {
  const plantId = await plant();
  const owner = ((await raw(`select user_id from members where plant_id = $1 limit 1`, [plantId]))[0] as any).user_id as string;
  const t1 = await truck("משאית מחסנאי");
  const t2 = await truck("משאית בלי מיקום");
  await raw(`insert into truck_points (device_id, plant_id, at, lat, lng) values ($1, $2, now() - interval '3 minutes', 32.07, 34.79)`, [t1, plantId]);
  // a worker at the shipping station: not owner / admin / production, so /dispatch's live positions stay closed to him
  const worker = `mb-w-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'מחסנאי', $2, true)`, [worker, `${worker}@x.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'מחסנאי', 'operator', '')`, [worker, plantId]);
  const ship = `${plantId}-wh-ship`;
  await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ($1, $2, 'ship', 'מחסן', '')`, [ship, plantId]);
  await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [worker, ship]);
  asUser(worker);
  const live = await api.dispatchLive({ day: DAY } as never);
  assert.equal(live.ok, false, "the dispatcher's live call stays closed to a worker");
  const day = must(await api.warehouseDayView({ day: DAY } as never));
  const a = day.trucks.find((x) => x.deviceId === t1)!;
  assert.ok(a.where, "the truck carries where it is");
  assert.deepEqual([a.where!.last?.lat, a.where!.last?.lng], [32.07, 34.79]);
  assert.ok(Date.now() - Date.parse(a.where!.last!.at) < 10 * 60_000, "the point's time comes with it (the screen shows its age)");
  assert.equal(day.trucks.find((x) => x.deviceId === t2)!.where?.last ?? null, null, "no point = no location");
  // the map (the owner 15.12: "כמובן, זה היה מה שאמור להיות"): the same live map as the owner's, each truck's dot; today only
  assert.ok(day.map, "today carries the live map");
  const dot = day.map!.trucks.find((x) => x.deviceId === t1)!.at;
  assert.deepEqual([dot?.lat, dot?.lng, dot?.live], [32.07, 34.79, true], "the truck's dot where it is now");
  assert.equal(day.map!.trucks.find((x) => x.deviceId === t2)!.at, null);
  assert.ok(day.map!.noLocation.some((x) => x.deviceId === t2), "a truck with no point is listed as no location");
  assert.equal(must(await api.warehouseDayView({ day: nextWorkingDay(DAY) } as never)).map, null, "tomorrow has no live map");
  asUser(owner);
});
