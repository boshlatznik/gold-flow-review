// מסלול הפקע בשאילתא (בעלים 16.11.2026, סקיצה 3): מהזמנה, דרך האיחוד והתחנות, עד הענפים, התעודה והחתימה;
// בן (190183/5) פותח את הראשית; ענפים באותו מקום מקובצים; איחוד משטחים נקרא מהתנועות.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { branchPlace, flowTotals, groupBranches, groupLabel, mergeTarget, type FlowBranch } from "@/lib/mes/rules/job-flow";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const branch = (woNo: string, over: Partial<FlowBranch> = {}): FlowBranch => ({
  id: woNo,
  woNo,
  qty: 480,
  status: "released",
  station: "pack",
  palletId: "",
  sourceId: "",
  madeAt: "",
  mergedFrom: [],
  note: null,
  ...over,
});
const note = (id: string, over: Partial<NonNullable<FlowBranch["note"]>> = {}) => ({
  id,
  docNo: `26/M00${id}`,
  status: "issued",
  issuedAt: "2026-11-15",
  issuedBy: "אסנת",
  signedAt: "",
  signer: "",
  method: "",
  ...over,
});

test("rules: branches at the same place are one group, a signed one and a merged one stand apart, the searched one is marked; /10 after /9", () => {
  const groups = groupBranches(
    [
      branch("190183/10"),
      branch("190183/2"),
      branch("190183/1", { note: note("131", { status: "shipped", signedAt: "2026-11-15 11:05", signer: "משה כהן" }) }),
      branch("190183/9", { qty: 960, mergedFrom: [{ woNo: "190183/11", qty: 480 }] }),
      branch("190183/3"),
      branch("190183/5"),
      branch("190183/4"),
    ],
    "190183/5",
  );
  assert.deepEqual(
    groups.map((g) => [g.place.kind, g.label, g.qty, g.focus]),
    [
      ["signed", "190183/1", 480, false],
      ["station", "190183/2 – /5, /10", 2400, true],
      ["station", "190183/9", 960, false],
    ],
  );
  assert.equal(groupLabel(["190183/7", "190183/2", "190183/4"]), "190183/2, /4, /7");
  assert.equal(groupLabel(["190183/2", "190183/3", "190183/4", "190183/8", "190183/9"]), "190183/2 – /4, /8 – /9");
  assert.equal(branchPlace(branch("x", { note: note("1", { status: "draft" }) })).kind, "draft");
  assert.equal(branchPlace(branch("x", { station: "", status: "done" })).kind, "done");
});

test("rules: a pallet merge is read from the giving pallet's movement, both ways it is written", () => {
  assert.deepEqual(mergeTarget("אוחד לתוך 190183/9 בהדבקה: 480 · נסגרה"), { into: "190183/9", qty: 480 });
  assert.deepEqual(mergeTarget("אוחד למשטח 9 של 190183 (190183/9): נלקחו 1,480 · יתרה 1,480 → 0 · נסגרה"), { into: "190183/9", qty: 1480 });
  assert.equal(mergeTarget("משטח 3 · 480 אל אריזה"), null);
  const totals = flowTotals(
    5640,
    [{ centerId: "glue", status: "done", good: 5600, scrap: 0, unit: "units", machine: "", doneAt: "", shared: false }],
    [branch("a/1", { note: note("1", { status: "shipped", signedAt: "x" }) }), branch("a/2", { note: note("2") }), branch("a/3")],
  );
  assert.deepEqual(totals, { ordered: 5640, produced: 5600, inPallets: 1440, inNotes: 960, signed: 480, left: 5160 });
});

async function plant() {
  const uid = `jf-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מסלול" }));
  return { uid, plantId: p.plantId };
}

async function start(woId: string, center: string) {
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as { plant_id: string }).plant_id;
  const machine = (await raw(`select id from machines where plant_id = $1 and center_id = $2 limit 1`, [plantId, center]))[0] as { id: string };
  await raw(`delete from runs where machine_id = $1 and phase in ('setup', 'run')`, [machine.id]);
  must(await api.startSetup({ woId, machineId: machine.id }));
  must(await api.startRun(woId));
}

test("db: a job from its order to the signature — the sub-job opens the main job and is marked, pallets at packing are grouped, the signed one shows its note and signer", async () => {
  const p = await plant();
  const jobNo = String(880000 + Math.floor(Math.random() * 90000));
  const { id: orderId } = must(
    await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח מסלול", itemCode: "FLOW-1", description: "קופסה", qty: 1500, gross: 1500, dueDate: "2026-12-01" }),
  );
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1500, gross: 1500 }));
  must(await api.saveRoute({ woId, centers: ["glue", "pack"] }));
  must(await api.releaseWork([woId]));
  await start(woId, "glue");
  const subs: string[] = [];
  for (let i = 0; i < 3; i++) subs.push(must(await createPallet({ woId, qty: 400, print: false } as never)).destWoNo);
  const idOf = async (woNo: string) => ((await raw(`select id from work_orders where wo_no = $1`, [woNo]))[0] as { id: string }).id;

  // הראשון יצא בתעודה ונחתם
  const first = await idOf(subs[0]!);
  const dn = { id: `dn-${crypto.randomUUID().slice(0, 8)}` };
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status) values ($1, $2, $3, $4, 'issued')`, [dn.id, p.plantId, "26/M00777", "לקוח מסלול"]);
  await raw(`insert into delivery_pallets (delivery_id, wo_id, plant_id, wo_no, order_id, qty) values ($1, $2, $3, $4, $5, 400)`, [dn.id, first, p.plantId, subs[0], orderId]);
  await raw(
    `update deliveries set status = 'shipped', doc_no = '26/M00777', issued_at = now(), issued_by_name = 'אסנת', pod_signed_at = now(), pod_signer = 'משה כהן', pod_method = 'qr' where id = $1`,
    [dn.id],
  );

  // בן → הראשית
  const second = await idOf(subs[1]!);
  assert.deepEqual(must(await api.mainJobOf(second)), { id: woId, woNo: jobNo });
  assert.deepEqual(must(await api.mainJobOf(woId)), { id: woId, woNo: jobNo }, "the main job stays itself");

  const flow = must(await api.jobFlow(second));
  assert.equal(flow.main.woNo, jobNo, "the main job's flow");
  assert.equal(flow.focus, subs[1], "the searched sub-job is marked");
  assert.deepEqual(
    flow.orders.map((o) => [o.orderNo, o.qty, o.mine, Boolean(o.at), o.by]),
    [[`PO-${jobNo}`, 1500, true, true, "בעלים"]],
  );
  assert.ok(flow.main.releasedAt, "released at");
  assert.equal(flow.main.releasedBy, "בעלים");
  assert.deepEqual(
    flow.stations.map((s) => [s.centerId, s.shared]),
    [
      ["glue", false],
      ["pack", false],
      ["ship", false],
    ].filter(([c]) => flow.stations.some((s) => s.centerId === c)),
  );
  assert.equal(flow.stations[0]!.good, 1200, "three pallets of 400 left glue");
  assert.equal(flow.main.splitAt, "glue", "the branches carry on from glue");
  assert.equal(flow.combo, null);
  assert.deepEqual(
    flow.branches.map((b) => b.woNo),
    subs,
  );
  const signed = flow.branches[0]!;
  assert.deepEqual([signed.note?.docNo, signed.note?.signer, Boolean(signed.note?.signedAt)], ["26/M00777", "משה כהן", true]);
  assert.ok(
    flow.branches.every((b) => b.palletId && b.sourceId === woId),
    "every branch has its pallet sign to reprint",
  );
  const groups = groupBranches(flow.branches, flow.focus);
  assert.deepEqual(
    groups.map((g) => [g.place.kind, g.branches.length, g.focus]),
    [
      ["signed", 1, false],
      ["station", 2, true],
    ],
  );
  assert.deepEqual(flow.totals, { ordered: 1500, produced: 1200, inPallets: 1200, inNotes: 400, signed: 400, left: 1100 });
});

test("db: a combination child — every child's order converges, the combination's stations are shared, the child's own come after; the combination itself lists its children", async () => {
  await plant();
  const tag = String(Math.floor(Math.random() * 90000) + 10000);
  const order = async (itemCode: string, qty: number) => {
    const jobNo = String(630000 + Math.floor(Math.random() * 99999));
    return must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח איחוד", itemCode, description: itemCode, qty, gross: qty, dueDate: "2026-12-01" })).id;
  };
  const a = await order(`A-${tag}`, 1000);
  const b = await order(`B-${tag}`, 500);
  const combo = must(
    await api.mergeOrders({
      name: "איחוד מסלול",
      parts: [
        { orderId: a, qty: 1000, ups: 2 },
        { orderId: b, qty: 500, ups: 1 },
      ],
    }),
  );
  must(await api.saveRoute({ woId: combo.id, centers: ["print", "die", "glue"] }));
  must(await api.releaseWork([combo.id]));
  const childA = ((await raw(`select child_wo_id from wo_parts where parent_wo_id = $1 and item_code = $2`, [combo.id, `A-${tag}`]))[0] as { child_wo_id: string }).child_wo_id;

  const flow = must(await api.jobFlow(childA));
  assert.ok(flow.combo, "the combination is in the flow");
  assert.deepEqual(
    flow.orders.map((o) => [o.qty, o.mine, o.ups]),
    [
      [1000, true, 2],
      [500, false, 1],
    ],
    "both orders, this job's first",
  );
  assert.deepEqual(
    flow.combo!.parts.map((x) => [x.ups, x.mine]),
    [
      [2, true],
      [1, false],
    ],
  );
  const shared = flow.stations.filter((s) => s.shared).map((s) => s.centerId);
  assert.ok(shared.includes("print") && shared.includes("die"), `shared stations: ${shared}`);
  assert.equal(flow.main.isCombo, false);

  const whole = must(await api.jobFlow(combo.id));
  assert.equal(whole.main.isCombo, true);
  assert.equal(whole.combo!.parts.length, 2);
  assert.ok(
    whole.combo!.parts.every((x) => !x.mine),
    "opened on the combination: no child is 'mine'",
  );
  assert.deepEqual(whole.branches, []);
});

test("code review 13.12 (B6): flow times are read through toInstant — microseconds and a '+02' zone give the Israeli time, nothing local", async () => {
  const { flowStamp } = await import("@/lib/mes/rules/job-flow");
  assert.equal(flowStamp("2026-11-16 20:31:22.123456+02"), "16.11 20:31");
  assert.equal(flowStamp("2026-11-16T18:31:22Z"), "16.11 20:31");
  assert.equal(flowStamp(""), "");
  assert.equal(flowStamp("not a time"), "");
  const fs = await import("node:fs");
  assert.doesNotMatch(fs.readFileSync("src/components/job-flow.tsx", "utf8"), /new Date\(iso/, "the screen does not parse DB times itself");
});
