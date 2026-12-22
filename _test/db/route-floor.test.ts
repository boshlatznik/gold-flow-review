// שינוי ניתוב לפקע ברצפה (api/route-floor). בעלים 20.11, 1003381: "העובד טעה כל הפקע בשטאנץ. אם אוסיף שלב 4 פויל, המערכת תשאל האם
// להעביר את כל הפקעות בשלב 4 מהשטאנץ לפויל, לאחר מכן הפקע תתקדם רגיל". "בלי לאבד קשרים וליצור בעיות".
// בעלים 23.11: "שינוי ניתוב החדש לא נותן להוסיף או להסיר תחנות - צריך לקחת את שינוי הניתוב הישן ולבצע פונקציונליות מעורבת".
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pallet from "@/lib/mes/pallet-api";
import { diffRoute } from "@/lib/mes/rules/route-diff";
import { loadMember } from "@/lib/mes/api/core";
import { readWo } from "@/lib/mes/api/workorder";
import { saveFloorRoute } from "@/lib/mes/api/release";
import { getSql } from "@/lib/db";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re: RegExp) {
  assert.equal(r.ok, false, "expected a refusal");
  assert.match((r as { error: string }).error, re);
}

let jobSeq = 1009100;
async function plant() {
  const uid = `ri-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל ניתוב" }));
}
async function released(centers: string[], qty: number) {
  const jobNo = String(++jobSeq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty, gross: qty, dueDate: "2026-12-08" }));
  // מבלט במחסן עם מקום, כדי שאפשר לעבוד בשטאנץ
  const dot = `DOT 55${jobNo.slice(-4)}`;
  await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify({ die: { dot } })]);
  const plantId = ((await raw(`select plant_id from orders where id = $1`, [orderId]))[0] as { plant_id: string }).plant_id;
  await raw(`insert into dies (id, plant_id, dot, dot_key, status, location) values ($1, $2, $3, $4, 'stock', 'ארון 2')`, [crypto.randomUUID(), plantId, dot, `55${jobNo.slice(-4)}`]);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
  must(await api.saveRoute({ woId, centers }));
  must(await api.releaseWork([woId]));
  return woId;
}
async function start(plantId: string, woId: string, center: string) {
  const machine = (await raw(`select id from machines where plant_id = $1 and center_id = $2 limit 1`, [plantId, center]))[0] as { id: string };
  must(await api.startSetup({ woId, machineId: machine.id }));
  must(await api.startRun(woId));
}
const route = async (woId: string) =>
  ((await raw(`select seq, center_id, status from route_steps where work_order_id = $1 order by seq`, [woId])) as { seq: number; center_id: string; status: string }[]).map(
    (s) => `${s.seq}:${s.center_id}${s.status === "active" ? "*" : s.status === "done" ? "✓" : ""}`,
  );
const idOf = async (woNo: string) => ((await raw(`select id from work_orders where wo_no = $1`, [woNo]))[0] as { id: string }).id;
const reroute = (woId: string, centers: string[], extra: { preview?: boolean; moveOthers?: boolean } = {}) => api.saveRoute({ woId, centers, ...extra } as never);
const plan = async (woId: string, centers: string[]) => must(await reroute(woId, centers, { preview: true })).plan!;

test("the matching keeps every step that stays, in order; only what is new is added and what left is removed", () => {
  const old = [{ id: "a", centerId: "die" }, { id: "b", centerId: "glue" }, { id: "c", centerId: "ship" }];
  assert.deepEqual(diffRoute(old, ["foil", "die", "glue", "ship"]), { rows: [null, "a", "b", "c"], removed: [] });
  assert.deepEqual(diffRoute(old, ["die", "pack", "ship"]), { rows: ["a", null, "c"], removed: ["b"] });
  assert.deepEqual(diffRoute(old, ["glue", "die", "ship"]), { rows: [null, "a", "c"], removed: ["b"] }, "a swap: one keeps its row");
  assert.deepEqual(diffRoute([...old.slice(0, 1), { id: "d", centerId: "die" }, ...old.slice(1)], ["die", "glue", "ship"]).removed, ["d"], "a second pass that left");
});

test("1003381: the whole job went to die-cut without foil; on the route screen foil goes in before it, the job moves to foil, the die setup stays on its step, glue out and packing in in the same save; undo puts it back", async () => {
  const p = await plant();
  const woId = await released(["print", "die", "glue", "ship"], 10800);
  await start(p.plantId, woId, "print");
  must(await api.finishStep({ woId }));
  assert.deepEqual(await route(woId), ["1:print✓", "2:die*", "3:glue", "4:ship"]);
  // at die-cut: a setup, then "עצירה / שחרור מכונה" — nothing reported
  const machine = (await raw(`select id from machines where plant_id = $1 and center_id = 'die' limit 1`, [p.plantId]))[0] as { id: string };
  must(await api.startSetup({ woId, machineId: machine.id }));
  must(await api.clearRun(woId));
  const dieRuns = async () => Number(((await raw(`select count(*)::int as n from runs r join route_steps s on s.id = r.step_id where r.work_order_id = $1 and s.center_id = 'die'`, [woId]))[0] as { n: number }).n);
  assert.equal(await dieRuns(), 1);
  const wo = must(await api.getWo(woId));
  assert.deepEqual([wo.locked, wo.activeStarted], [true, false], "the card used to hide the route screen here (locked), though nothing was reported at die-cut");

  const check = await plan(woId, ["print", "foil", "die", "pack"]);
  assert.deepEqual([check.main.from, check.main.to, check.ahead, check.atStep], ["die", "foil", [], []]);
  assert.deepEqual(await route(woId), ["1:print✓", "2:die*", "3:glue", "4:ship"], "the check changes nothing");
  fails(await reroute(woId, ["foil", "die", "pack"]), /כבר עברה/);

  const dieId = ((await raw(`select id from route_steps where work_order_id = $1 and center_id = 'die'`, [woId]))[0] as { id: string }).id;
  must(await reroute(woId, ["print", "foil", "die", "pack"]));
  assert.deepEqual(await route(woId), ["1:print✓", "2:foil*", "3:die", "4:pack", "5:ship"]);
  assert.equal(await dieRuns(), 1, "the setup at die-cut is kept on its step");
  assert.equal(((await raw(`select id from route_steps where work_order_id = $1 and center_id = 'die'`, [woId]))[0] as { id: string }).id, dieId, "the same step row");
  const w = (await raw(`select qty, status from work_orders where id = $1`, [woId]))[0] as { qty: number; status: string };
  assert.deepEqual([Number(w.qty), w.status], [10800, "released"], "the quantity goes with it");
  const queue = must(await api.listQueue("foil"));
  assert.ok(queue.some((r) => r.id === woId), "it is in the foil queue");
  const move = must(await api.getJobCard(woId)).movements.find((m) => m.kind === "route")!;
  assert.match(move.summary, /ניתוב: הדפסה ← פויל ← שטאנץ ← אריזה ← ממתין למשלוח · הפקע עברה משטאנץ לפויל/);

  // undo: back at die-cut, foil and packing gone, glue back, the setup still there
  assert.equal(move.canUndo, true);
  must(await api.undoMovement({ id: move.id, reason: "בדיקה" } as never));
  assert.deepEqual(await route(woId), ["1:print✓", "2:die*", "3:glue", "4:ship"]);
  assert.equal(await dieRuns(), 1);

  // again, and this time foil works and the job moves on to die-cut as usual
  must(await reroute(woId, ["print", "foil", "die", "glue"]));
  await start(p.plantId, woId, "foil");
  must(await api.finishStep({ woId }));
  assert.deepEqual(await route(woId), ["1:print✓", "2:foil✓", "3:die*", "4:glue", "5:ship"]);
});

test("the family: pallets at die-cut are asked about, the job at print gets foil before die-cut, the next pallet from print goes to foil; 'leave them' keeps them as they are; a change from a sub-job reaches the whole family", async () => {
  const p = await plant();
  const woId = await released(["print", "die", "glue", "ship"], 3000);
  await start(p.plantId, woId, "print");
  const a = must(await pallet.createPallet({ woId, qty: 1000, print: false } as never));
  const b = must(await pallet.createPallet({ woId, qty: 800, print: false } as never));
  const [aId, bId] = [await idOf(a.destWoNo), await idOf(b.destWoNo)];
  assert.deepEqual(await route(aId), ["1:die*", "2:glue", "3:ship"]);

  const check = await plan(woId, ["print", "foil", "die", "glue"]);
  assert.deepEqual([check.main.from ?? "", check.ahead.length], ["", 0], "the job itself stays at print");
  assert.deepEqual(check.atStep.map((j) => [j.woNo, j.from, j.to, j.block ?? ""]).sort(), [[a.destWoNo, "die", "foil", ""], [b.destWoNo, "die", "foil", ""]].sort());
  fails(await reroute(woId, ["print", "foil", "die", "glue"]), /ענו אם להעביר/);
  must(await reroute(woId, ["print", "foil", "die", "glue"], { moveOthers: true }));
  assert.deepEqual(await route(woId), ["1:print*", "2:foil", "3:die", "4:glue", "5:ship"]);
  assert.deepEqual(await route(aId), ["1:foil*", "2:die", "3:glue", "4:ship"]);
  assert.deepEqual(await route(bId), ["1:foil*", "2:die", "3:glue", "4:ship"]);
  assert.match(must(await api.getJobCard(aId)).movements.find((m) => m.kind === "route")!.summary, /שינוי ניתוב מפקע .* הפקע עברה משטאנץ לפויל/);
  const c = must(await pallet.createPallet({ woId, qty: 700, print: false } as never));
  const cId = await idOf(c.destWoNo);
  assert.deepEqual(await route(cId), ["1:foil*", "2:die", "3:glue", "4:ship"], "the next pallet from print goes to foil");

  // from a sub-job: glue out, packing in — the parent at print and the other pallets get it too
  const fromSub = await plan(aId, ["foil", "die", "pack"]);
  const woNos = async (ids: string[]) => Promise.all(ids.map(async (id) => ((await raw(`select wo_no from work_orders where id = $1`, [id]))[0] as { wo_no: string }).wo_no));
  assert.deepEqual(fromSub.ahead.map((j) => j.woNo).sort(), (await woNos([woId, bId, cId])).sort());
  must(await reroute(aId, ["foil", "die", "pack"]));
  for (const id of [aId, bId, cId]) assert.deepEqual(await route(id), ["1:foil*", "2:die", "3:pack", "4:ship"]);
  assert.deepEqual(await route(woId), ["1:print*", "2:foil", "3:die", "4:pack", "5:ship"]);

  // "leave them": a second job — the pallet at die-cut stays as it is
  must(await api.clearRun(woId));
  const wo2 = await released(["print", "die", "glue", "ship"], 2000);
  await start(p.plantId, wo2, "print");
  const d = must(await pallet.createPallet({ woId: wo2, qty: 500, print: false } as never));
  const dId = await idOf(d.destWoNo);
  must(await reroute(wo2, ["print", "foil", "die", "glue"], { moveOthers: false }));
  assert.deepEqual(await route(dId), ["1:die*", "2:glue", "3:ship"]);
  assert.deepEqual(await route(wo2), ["1:print*", "2:foil", "3:die", "4:glue", "5:ship"]);
});

test("what blocks: the station being worked stays fixed; a pallet at glue moves to foil before it while the job at die-cut gets foil later; a pallet past the change isn't touched", async () => {
  const p = await plant();
  const woId = await released(["print", "die", "glue", "ship"], 2000);
  await start(p.plantId, woId, "print");
  must(await api.finishStep({ woId }));
  await start(p.plantId, woId, "die");
  fails(await reroute(woId, ["print", "foil", "die", "glue"]), /כבר עברה/);

  const out = must(await pallet.createPallet({ woId, qty: 500, print: false } as never));
  const outId = await idOf(out.destWoNo);
  const late = must(await pallet.createPallet({ woId, qty: 300, print: false } as never));
  const lateId = await idOf(late.destWoNo);
  await start(p.plantId, lateId, "glue");
  must(await api.finishStep({ woId: lateId }));
  assert.deepEqual(await route(lateId), ["1:glue✓", "2:ship*"]);
  must(await api.clearRun(woId));

  const check = await plan(woId, ["print", "die", "foil", "glue"]);
  assert.deepEqual([check.main.from ?? "", check.atStep.map((j) => j.woNo), check.skipped.map((j) => [j.woNo, j.why])], ["", [out.destWoNo], [[late.destWoNo, "כבר עברה חלק מהשינוי"]]]);
  must(await reroute(woId, ["print", "die", "foil", "glue"], { moveOthers: true }));
  assert.deepEqual(await route(woId), ["1:print✓", "2:die*", "3:foil", "4:glue", "5:ship"]);
  assert.deepEqual(await route(outId), ["1:foil*", "2:glue", "3:ship"]);
  assert.deepEqual(await route(lateId), ["1:glue✓", "2:ship*"]);
});

test("data loss: a step that has runs (even a setup that was stopped) is never removed — runs.step_id cascades — the 1003381 state saved without die is refused; a sub-job in that state is left as it is", async () => {
  const p = await plant();
  const woId = await released(["print", "die", "glue", "ship"], 10800);
  await start(p.plantId, woId, "print");
  must(await api.finishStep({ woId }));
  const machine = (await raw(`select id from machines where plant_id = $1 and center_id = 'die' limit 1`, [p.plantId]))[0] as { id: string };
  must(await api.startSetup({ woId, machineId: machine.id }));
  must(await api.clearRun(woId));
  const runs = async (id: string) => Number(((await raw(`select count(*)::int as n from runs where work_order_id = $1`, [id]))[0] as { n: number }).n);
  const before = [await runs(woId), await route(woId)];
  // the die step goes out: refused, nothing deleted
  fails(await reroute(woId, ["print", "foil", "glue"]), /אי אפשר להסיר את שטאנץ.*דיווח או סטאפ/);
  fails(await reroute(woId, ["print", "glue"]), /אי אפשר להסיר/);
  assert.deepEqual([await runs(woId), await route(woId)], before, "the setup run and the route are as they were");
  // the plan view says the same, without writing
  const check = await reroute(woId, ["print", "glue"], { preview: true });
  fails(check, /אי אפשר להסיר/);
  // a change that keeps die works, and the run stays on its step
  must(await reroute(woId, ["print", "foil", "die", "glue"]));
  assert.equal(await runs(woId), before[0], "all the runs (print and the die setup) are still there");

  // a sub-job whose die step has a stopped setup: the parent's change removing die leaves it alone, with the reason
  const parent = await released(["print", "die", "glue", "ship"], 3000);
  await start(p.plantId, parent, "print");
  const a = must(await pallet.createPallet({ woId: parent, qty: 1000, print: false } as never));
  const aId = await idOf(a.destWoNo);
  must(await api.startSetup({ woId: aId, machineId: machine.id }));
  must(await api.clearRun(aId));
  const kidBefore = [await runs(aId), await route(aId)];
  const res = must(await reroute(parent, ["print", "glue"], { moveOthers: true }));
  assert.ok(res.plan!.skipped.some((x) => x.woNo === a.destWoNo && /סטאפ/.test(x.why)), "the sub-job is reported as left alone");
  assert.deepEqual([await runs(aId), await route(aId)], kidBefore, "its setup run and route are untouched");
  assert.deepEqual(await route(parent), ["1:print*", "2:glue", "3:ship"], "the parent got the change");
});

test("a step changing during the save: the checks run again under the lock — a stale view (before the job moved on) is refused, nothing is written", async () => {
  const p = await plant();
  const woId = await released(["print", "die", "glue", "ship"], 5000);
  const member = (await loadMember(((await raw(`select user_id from members where plant_id = $1 limit 1`, [p.plantId]))[0] as { user_id: string }).user_id))!;
  const stale = await readWo(p.plantId, woId); // what the screen saw: at print, nothing worked yet — free to change everything
  // meanwhile the floor works print and moves the job to die-cut
  await start(p.plantId, woId, "print");
  must(await api.finishStep({ woId }));
  assert.deepEqual(await route(woId), ["1:print✓", "2:die*", "3:glue", "4:ship"]);
  // the save is based on the stale view (fixed = nothing): it would rewrite steps that already passed
  await assert.rejects(saveFloorRoute(member, stale, ["glue", "pack", "ship"], 0, { splitPass: 1, cutPass: 1, preview: false, moveOthers: null }), /התחנות שהפקע כבר עברה נשארות|כבר לא|נעולות/);
  assert.deepEqual(await route(woId), ["1:print✓", "2:die*", "3:glue", "4:ship"], "nothing was written");
  // a fresh view works
  must(await reroute(woId, ["print", "die", "pack", "ship"]));
  assert.deepEqual(await route(woId), ["1:print✓", "2:die*", "3:pack", "4:ship"]);
});

// ספק חיצוני (#125) × שינוי ניתוב: רץ רק כשהטבלאות של הספק החיצוני קיימות (אחרי שני ה־PR)
const extApi = await import("@/lib/mes/api/ext-route" as string).catch(() => null);
test("external supplier: a step with a live supplier route cannot be removed or left; cut child pallets are not part of the family; a missing step counts as inactive", { skip: !extApi }, async () => {
  const { routeExtCore, ensureExtRoutes } = extApi as { routeExtCore: (m: unknown, d: unknown) => Promise<unknown>; ensureExtRoutes: (sql: unknown, plantId: string) => Promise<void> };
  const p = await plant();
  const stage = must(await api.createStage({ name: "ספק חיצוני", column: 1 })).id;
  must(await api.updateStage({ id: stage, outsource: true } as never));
  const mk = async (name: string, partner: boolean) => {
    let pid = "";
    if (partner) {
      pid = `part-${crypto.randomUUID().slice(0, 8)}`;
      await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, $3, 'supplier')`, [pid, p.plantId, name]);
    }
    const id = `${p.plantId}-${name}`;
    await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ($1, $2, $3, $4, $5)`, [id, p.plantId, stage, name, pid]);
    return id;
  };
  const sup1 = await mk("ספק א", true);
  const sup2 = await mk("ספק ב", true);
  const userId = ((await raw(`select user_id from members where plant_id = $1 limit 1`, [p.plantId]))[0] as { user_id: string }).user_id;
  const member = (await loadMember(userId))!;
  const woId = await released(["print", stage, "glue", "ship"], 1000);
  await start(p.plantId, woId, "print");
  must(await api.finishStep({ woId }));
  const sql = await getSql();
  await ensureExtRoutes(sql, p.plantId);
  const routeId = ((await raw(`select id from ext_routes where wo_id = $1`, [woId]))[0] as { id: string }).id;
  // waiting for routing: the step cannot be removed or left
  fails(await reroute(woId, ["print", "glue"]), /ספק חיצוני/);
  // routed to two suppliers (a cut child is made)
  await routeExtCore(member, { routeId, allocations: [{ machineId: sup1, qty: 600 }, { machineId: sup2, qty: 400 }] });
  fails(await reroute(woId, ["print", "glue"]), /ספק חיצוני/);
  const { familyOf } = await import("@/lib/mes/api/route-floor");
  const fam = await familyOf(sql, p.plantId, woId);
  const cutIds = ((await raw(`select pallet_wo_id as id from ext_allocations where route_id = $1 and pallet_wo_id <> $2`, [routeId, woId])) as { id: string }[]).map((r) => r.id);
  assert.equal(cutIds.length, 1);
  assert.ok(fam.every((j) => !cutIds.includes(j.id)), "the supplier's cut pallet is not in the family");
  assert.deepEqual((await familyOf(sql, p.plantId, cutIds[0]!)).map((j) => j.id), [cutIds[0]], "and it is its own family from its own screen");
  // a missing step counts as inactive for a route that was not routed yet
  const other = await released(["print", stage, "ship"], 300);
  await start(p.plantId, other, "print");
  must(await api.finishStep({ woId: other }));
  await ensureExtRoutes(sql, p.plantId);
  const pend = ((await raw(`select id, status from ext_routes where wo_id = $1`, [other]))[0] as { id: string; status: string });
  assert.equal(pend.status, "pending_routing");
  await raw(`delete from route_steps where work_order_id = $1 and center_id = $2`, [other, stage]);
  await ensureExtRoutes(sql, p.plantId);
  assert.equal(((await raw(`select status from ext_routes where id = $1`, [pend.id]))[0] as { status: string }).status, "cancelled");
});
