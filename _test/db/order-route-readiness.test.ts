/**
 * Order route, PR B (approved design "הזמנה אחת, שני יעדים", the owner 4.12.2026 via the CTO): one readiness rule — "X מוכנים · Y עדיין בייצור" — for the
 * board, /m/warehouse and the owner; a double load scan answers with the first scan's time and writes nothing; a refused pallet says who holds it,
 * since when, and how to open it, with its own vibration. Each Given/When/Then of the design is one test here.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { israelYmd } from "@/lib/mes/rules/dates";
import { nextWorkingDay, dayRoutesOf } from "@/lib/mes/rules/owner-map";
import { partsReadiness, readinessText } from "@/lib/mes/rules/plan-vs-scan";
import { BUZZ, claimMessage, claimWhen } from "@/lib/mes/rules/ship-claim";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { makeT } from "@/lib/i18n/t";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const DAY = israelYmd();
const NEXT = nextWorkingDay(DAY);
const he = makeT("he").t;
const text = (r: { ready: number; inProduction: number }) => {
  const x = readinessText(r);
  return he(x.key, x.vars);
};

test("the rule (pure): chosen pallets, then quantity parts by day, then 'all the rest'; in production = planned − ready", () => {
  const W = ["a", "b", "c", "d"];
  // a quantity part of 3 with two pallets waiting → 2 ready, 1 still in production
  assert.deepEqual(partsReadiness([{ part: 1, day: NEXT, woIds: [], planPallets: 3, planQty: null }], ["a", "b"]).get(1), { planned: 3, ready: 2, inProduction: 1 });
  // two quantity parts share the waiting pallets in day order; part 1 'all the rest' takes what is left
  const m = partsReadiness(
    [
      { part: 1, day: "2026-12-09", woIds: [], planPallets: null, planQty: null },
      { part: 2, day: "2026-12-08", woIds: [], planPallets: 3, planQty: null },
      { part: 3, day: "2026-12-07", woIds: [], planPallets: 2, planQty: null },
    ],
    W,
  );
  assert.deepEqual([m.get(3), m.get(2), m.get(1)], [{ planned: 2, ready: 2, inProduction: 0 }, { planned: 3, ready: 2, inProduction: 1 }, { planned: 0, ready: 0, inProduction: 0 }]);
  // chosen pallets count only those still waiting; they never feed another part
  const c = partsReadiness([{ part: 2, woIds: ["a", "x"], planPallets: null, planQty: null }, { part: 1, woIds: [], planPallets: null, planQty: null }], W);
  assert.deepEqual([c.get(2), c.get(1)], [{ planned: 2, ready: 1, inProduction: 1 }, { planned: 3, ready: 3, inProduction: 0 }]);
  // units: by the average pallet
  assert.deepEqual(partsReadiness([{ part: 1, woIds: [], planPallets: null, planQty: 1500 }], ["a"], 500).get(1), { planned: 3, ready: 1, inProduction: 2 });
  // the words, in Hebrew exactly as the design shows them
  assert.equal(text({ ready: 2, inProduction: 1 }), "2 מוכנים · 1 עדיין בייצור");
  assert.equal(text({ ready: 3, inProduction: 0 }), "3 מוכנים");
  assert.equal(text({ ready: 0, inProduction: 0 }), "בייצור");
  assert.equal(text({ ready: 0, inProduction: 3 }), "0 מוכנים · 3 עדיין בייצור");
  for (const lang of ["en", "th", "hi"] as const) for (const k of ["rd.ready", "rd.split", "rd.none", "mw.againAt", "claim.noteSigned", "claim.noteIssued", "claim.officeDraft", "claim.workerDraft", "claim.openNote", "claim.openDraft"] as const) {
    assert.notEqual(makeT(lang).t(k), k, `${lang} has ${k}`);
  }
});

test("refusal words and vibration (pure): holder and time; another day shows the date; a claim refusal vibrates unlike success and unlike any other refusal", () => {
  const now = new Date("2026-12-07T08:00:00Z");
  const signed = claimMessage({ kind: "note", status: "shipped", docNo: "M00412/26", holder: "דני לוי", at: "2026-12-07T07:20:00Z" }, now);
  assert.equal(he(signed.key, { ...signed.vars, pallet: "245360/2" }), "245360/2 יצא בתעודה M00412/26 (נחתמה 09:20). לא נוסף לטיוטה.");
  const draft = claimMessage({ kind: "workerDraft", status: "draft", docNo: "", holder: "אבי", at: "2026-12-07T07:41:00Z" }, now);
  assert.equal(he(draft.key, { ...draft.vars, pallet: "245361/1" }), "245361/1 בטיוטה פתוחה של אבי (09:41). פתחו את השיוך הקיים.");
  assert.equal(claimMessage({ kind: "note", status: "issued", docNo: "M1", holder: "", at: "" }, now).key, "claim.noteIssued");
  assert.equal(claimMessage({ kind: "officeDraft", status: "draft", docNo: "M2", holder: "", at: "" }, now).key, "claim.officeDraft");
  assert.equal(claimWhen("2026-12-06T07:20:00Z", now), "06/12 09:20");
  assert.equal(claimWhen("", now), "");
  const patterns = Object.values(BUZZ).map((p) => p.join(","));
  assert.equal(new Set(patterns).size, patterns.length, "every tone vibrates differently");
});

async function plant() {
  const uid = `rd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "משה", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל מוכנות" }));
  await raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) select plant_id, 'new_app', true, 'בדיקה' from members where user_id = $1 on conflict do nothing`, [uid]);
  const plantId = ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as any).plant_id as string;
  return { uid, plantId };
}
async function secondWorker(plantId: string, name: string) {
  const uid = `rd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, name, `${uid}@x.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, $3, 'manager', 'admin')`, [uid, plantId, name]);
  return uid;
}
const driver = async (action: string, body: object, token: string) =>
  handleDriverApp(new Request(`http://x/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
async function truck(name: string) {
  const { pairCode } = must(await api.addDriverDevice({ name } as never));
  await driver("pair", { code: pairCode }, "");
  return must(await api.dayPlanView({ day: DAY } as never)).devices.find((d) => d.name === name)!.id;
}
let seq = 0;
/** a job of `total` units, with the first pallets already at shipping; more pallets come later from the same run */
async function job(customer: string, total: number, pallets: number[]) {
  const no = String(661000 + Math.floor(Math.random() * 8000) + ++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer, itemCode: "M-8", description: "מארז M-8", qty: total, dueDate: NEXT } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: total, gross: total } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  const subs: string[] = [];
  for (const q of pallets) subs.push(must(await createPallet({ woId, qty: q, print: false } as never)).destWoNo);
  return { orderId, woId, jobNo: no, subs };
}
const holds = async (orderId: string) => raw(`select part, day::text as day, device_id, pallets, qty, released_at from qty_reservations where order_id = $1 order by part`, [orderId]);

test("Given a part with plan_pallets = 3 and two pallets waiting · When /m/warehouse opens for tomorrow · Then exactly '2 מוכנים · 1 עדיין בייצור', and '3 מוכנים' after the third pallet, the hold unchanged", async () => {
  await plant();
  const t2 = await truck("משאית 2");
  const j = await job("לקוח אלף", 1500, [500, 500]);
  must(await api.assignTrucks({ day: NEXT, ids: [`order:${j.orderId}`], deviceId: t2 } as never));
  must(await api.setPlanQty({ orderId: j.orderId, part: 1, pallets: 3 } as never));
  const hold = await holds(j.orderId);
  const row = async () => must(await api.warehouseDayView({ day: NEXT } as never)).trucks.find((x) => x.deviceId === t2)!.rows.find((r) => r.orderId === j.orderId)!;
  let r = await row();
  assert.deepEqual([r.kind, r.planned, r.ready, r.inProduction], ["plan", 3, 2, 1]);
  assert.equal(text(r), "2 מוכנים · 1 עדיין בייצור");
  // the board reads the same rule (planScan) for the same day
  const board = must(await api.dayPlanView({ day: NEXT } as never)).planScan.find((x) => x.orderId === j.orderId)!;
  assert.deepEqual([board.ready, board.inProduction], [2, 1]);

  must(await createPallet({ woId: j.woId, qty: 500, print: false } as never));
  r = await row();
  assert.deepEqual([r.ready, r.inProduction], [3, 0]);
  assert.equal(text(r), "3 מוכנים");
  assert.deepEqual(await holds(j.orderId), hold, "reading readiness changes no hold");
});

test("the owner sees the same readiness on tomorrow's route", async () => {
  const p = await plant();
  const t2 = await truck("משאית 2");
  const j = await job("לקוח אלף", 1500, [500, 500]);
  must(await api.assignTrucks({ day: NEXT, ids: [`order:${j.orderId}`], deviceId: t2 } as never));
  must(await api.setPlanQty({ orderId: j.orderId, part: 1, pallets: 3 } as never));
  const stop = { key: `order:${j.orderId}`, noteIds: [`order:${j.orderId}`], docNos: [], customer: "לקוח אלף", address: "רמלה", eta: "", pallets: 3, warnings: [] };
  await raw(`delete from truck_day_plans where plant_id = $1 and device_id = $2 and day = $3::date`, [p.plantId, t2, NEXT]);
  await raw(`insert into truck_day_plans (plant_id, device_id, day, status, stops) values ($1, $2, $3, 'draft', $4::jsonb)`, [p.plantId, t2, NEXT, JSON.stringify([stop])]);
  const view = must(await api.ownerDayView({} as never));
  const st = view.tomorrow.trucks.find((x) => x.deviceId === t2)!.stops[0]!;
  assert.deepEqual(st.ready, { ready: 2, left: 1 });
  // a stop of notes only carries no readiness
  const none = dayRoutesOf({ day: NEXT, devices: [{ deviceId: "d", name: "x" }], plans: [{ deviceId: "d", driver: "", status: "draft", startAt: null, departMinute: null, stops: [{ ...stop, key: "n1", noteIds: ["n1"] } as never] }], assigned: [], readiness: () => ({ ready: 9, left: 9 }) });
  assert.equal(none[0]!.stops[0]!.ready, null);
});

test("Given 245361/2 scanned onto truck 2 at 08:02 · When scanned again · Then 'already scanned onto truck 2 at 08:02', one row in pallet_loads, the counter unchanged", async () => {
  await plant();
  const t2 = await truck("משאית 2");
  const j = await job("לקוח אלף", 1500, [500, 500, 500]);
  must(await api.assignTrucks({ day: DAY, ids: [`order:${j.orderId}`], deviceId: t2 } as never));
  must(await api.setPlanQty({ orderId: j.orderId, part: 1, pallets: 3 } as never));
  const first = must(await api.scanOntoTruck({ day: DAY, deviceId: t2, code: j.subs[1]! } as never));
  assert.ok(first.ok && first.warning === "" && first.scanned === 1);
  const at = ((await raw(`select loaded_at::text as at from pallet_loads where day = $1::date and wo_id = (select id from work_orders where wo_no = $2)`, [DAY, j.subs[1]]))[0] as any).at as string;
  await raw(`update pallet_loads set loaded_at = loaded_at - interval '5 minutes' where day = $1::date and wo_id = (select id from work_orders where wo_no = $2)`, [DAY, j.subs[1]]);
  const earlier = new Date(Date.parse(at) - 5 * 60_000).toISOString();
  const again = must(await api.scanOntoTruck({ day: DAY, deviceId: t2, code: j.subs[1]! } as never));
  assert.ok(again.ok);
  assert.deepEqual([again.warning, again.scanned, again.planned, again.againAt, again.againTruck], ["again", 1, 3, earlier, "משאית 2"]);
  const rows = await raw(`select loaded_at::text as at from pallet_loads where day = $1::date and wo_id = (select id from work_orders where wo_no = $2)`, [DAY, j.subs[1]]);
  assert.equal(rows.length, 1);
  assert.equal(new Date((rows[0] as any).at).toISOString(), earlier, "the first scan's time is kept: nothing was written again");
  assert.match(makeT("he").t("mw.againAt", { truck: again.againTruck!, at: "08:02" }), /^כבר נסרק למשאית 2 ב־08:02/);
});

test("a pallet in another worker's draft: refused as before, and the claim says who and since when, with the draft's pallets to open; both drafts unchanged", async () => {
  const p = await plant();
  const j = await job("לקוח אלף", 1000, [500, 500]);
  must(await api.scanPallet({ code: j.subs[0]!, samePlace: false } as never));
  const avi = await secondWorker(p.plantId, "אבי");
  asUser(avi);
  const refused = await api.scanPallet({ code: j.subs[0]!, samePlace: false } as never);
  assert.ok(!refused.ok && /בטיוטה פתוחה של משה/.test(refused.error), "the scan's own refusal is as it was");
  const claim = must(await api.palletClaimOf({ code: j.subs[0]! } as never))!;
  assert.deepEqual([claim.kind, claim.pallet, claim.holder, claim.status, claim.pallets], ["workerDraft", j.subs[0], "משה", "draft", [j.subs[0]]]);
  assert.ok(Math.abs(Date.parse(claim.at) - Date.now()) < 120_000, "the time the pallet entered that draft");
  assert.equal(must(await api.getScanDrafts()).length, 0, "nothing in Avi's draft");
  // a pallet nobody holds has no claim
  assert.equal(must(await api.palletClaimOf({ code: j.subs[1]! } as never)), null);
  asUser(p.uid);
  assert.equal(must(await api.getScanDrafts())[0]!.pallets.length, 1, "Moshe's draft is intact");
});

test("a pallet on an issued note: the claim is the note (number, time, id to open it)", async () => {
  const p = await plant();
  const j = await job("לקוח אלף", 1000, [500, 500]);
  must(await api.scanPallet({ code: j.subs[0]!, samePlace: false } as never));
  const scanId = must(await api.getScanDrafts())[0]!.id;
  let done = must(await api.confirmScanDraft({ weights: {}, scanId } as never)) as any;
  if (done.kind === "need") done = must(await api.confirmScanDraft({ weights: Object.fromEntries(done.weights.map((w: { itemCode: string }) => [w.itemCode, 5])), scanId, hsCode: "4819" } as never));
  assert.equal(done.kind, "done");
  const avi = await secondWorker(p.plantId, "אבי");
  asUser(avi);
  assert.equal((await api.scanPallet({ code: j.subs[0]!, samePlace: false } as never)).ok, false);
  const claim = must(await api.palletClaimOf({ code: j.subs[0]! } as never))!;
  const note = (await raw(`select doc_no, status from deliveries where id = $1`, [done.deliveryId]))[0] as any;
  assert.deepEqual([claim.kind, claim.deliveryId, claim.docNo, claim.status], ["note", done.deliveryId, docLabel(note.doc_no), note.status]);
  assert.ok(claim.at, "the note's time");
  assert.equal(claimMessage(claim).key, note.status === "shipped" ? "claim.noteSigned" : "claim.noteIssued");
});
