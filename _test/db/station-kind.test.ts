// Station TYPE and work hours per plant (migration 0353): the behaviour that was keyed to the built-in station ids now follows the station's kind,
// the built-in ids map to the same kinds (the reference plant is unchanged), and the lunch / end-of-day release is a per-plant setting.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, getSql, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { breakPlan, sweepBreaks } from "@/lib/mes/api/machine-break";
import { firstFloorCenter } from "@/lib/mes/api/info-steps";
import { BUILTIN_CENTERS, builtinKind, kindOfCenter, STAGE_KINDS, type StageKind } from "@/lib/mes/catalog";
import { centersOfKind, kindOfStage, plantStages, stageKinds } from "@/lib/mes/plant-stages";
import { israelInstant } from "@/lib/mes/rules/dates";
import { cleanHours, DEFAULT_HOURS, dueBreak, learnedLunch } from "@/lib/mes/rules/machine-break";
import { asksSinceWhen, needsSetup, reportOnly, shipWait } from "@/lib/mes/rules/station-print";
import { sideBRoute } from "@/lib/mes/rules/two-sided";
import { keepDieStore } from "./die-helper.ts";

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
async function plant(name: string) {
  const uid = `sk-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name }));
}
const at = (ymd: string, hh: number, mm = 0) => israelInstant(ymd, hh * 60 + mm).getTime();
const iso = (ms: number) => new Date(ms).toISOString();
const WED = "2026-11-18";

test("the reference plant is unchanged: every built-in id maps to the kind the old id-keyed rule gave it", () => {
  // the old rules, written out: no setup = prepress, paper, ship · report only = pack · ship wait = ship · info (skipped) = paper
  const OLD_NO_SETUP = new Set(["prepress", "paper", "ship"]);
  for (const c of BUILTIN_CENTERS) {
    assert.equal(needsSetup(c.id), !OLD_NO_SETUP.has(c.id), `needsSetup ${c.id}`);
    assert.equal(reportOnly(c.id), c.id === "pack", `reportOnly ${c.id}`);
    assert.equal(shipWait(c.id), c.id === "ship", `shipWait ${c.id}`);
    assert.equal(asksSinceWhen(c.id, false), !OLD_NO_SETUP.has(c.id) && c.id !== "pack", `asksSinceWhen ${c.id}`);
    assert.equal(kindOfCenter(c.id) === "info", c.id === "paper", `info ${c.id}`);
    assert.equal(kindOfCenter(c.id) === "die", c.id === "die", `die ${c.id}`);
    assert.equal(kindOfCenter(c.id) === "mount", c.id === "mount", `mount ${c.id}`);
  }
  assert.deepEqual(BUILTIN_CENTERS.filter((c) => builtinKind(c.id) === "production").map((c) => c.id), ["print", "foil", "windows", "lam", "glue", "cut", "uv"]);
  assert.equal(builtinKind("s-1234abcd"), "production", "a station added under a new name is plain production until given a kind");
  // the old side-B rule: the route is cut at "mount", and has no ship
  assert.deepEqual(sideBRoute(["prepress", "print", "mount", "glue", "ship"]), ["prepress", "print", "mount"]);
  assert.deepEqual(sideBRoute(["print", "ship"]), ["print"]);
  // the old skip rule: only paper is skipped on release
  assert.deepEqual(firstFloorCenter(["paper", "prepress", "print"]), { center: "prepress", skipped: ["paper"] });
  assert.equal(STAGE_KINDS.length, new Set(STAGE_KINDS).size);
});

test("every rule follows the kind, not the id: a custom station of each kind behaves like the built-in one", () => {
  const as = (kind: StageKind) => ({ setup: needsSetup("s-x1", kind), report: reportOnly("s-x1", kind), wait: shipWait("s-x1", kind), since: asksSinceWhen("s-x1", false, kind) });
  assert.deepEqual(as("production"), { setup: true, report: false, wait: false, since: true });
  assert.deepEqual(as("die"), { setup: true, report: false, wait: false, since: true });
  assert.deepEqual(as("info"), { setup: false, report: false, wait: false, since: false }, "info: no setup");
  assert.deepEqual(as("prepress"), { setup: false, report: false, wait: false, since: false }, "prepress: no setup");
  assert.deepEqual(as("pack"), { setup: true, report: true, wait: false, since: false }, "pack: report only (still prints)");
  assert.deepEqual(as("ship"), { setup: false, report: false, wait: true, since: false }, "ship wait");
  assert.deepEqual(as("receiving"), { setup: true, report: false, wait: false, since: true });
  // a custom id with the kind: skipped on release when info, side B joins A at a mount-kind station
  const kinds: Record<string, StageKind> = { "s-paper": "info", "s-join": "mount" };
  const kindOf = (id: string) => kinds[id] ?? builtinKind(id);
  assert.deepEqual(firstFloorCenter(["s-paper", "print"], (id) => kindOf(id) === "info"), { center: "print", skipped: ["s-paper"] });
  assert.deepEqual(sideBRoute(["print", "s-join", "glue", "ship"], kindOf), ["print", "s-join"]);
  assert.deepEqual(sideBRoute(["print", "mount", "glue"], kindOf), ["print", "mount"], "the built-in mount id is still a mount");
});

test("a custom-named station with kind die gets the die gate; the same name as plain production does not; ship is locked", async () => {
  const p = await plant("מפעל שטאנץ בשם חדש");
  await keepDieStore(p.plantId);
  const dieStage = must(await api.createStage({ name: "חיתוך בתבנית", column: 1, kind: "die" } as never)).id;
  const plainStage = must(await api.createStage({ name: "חיתוך רגיל", column: 1 } as never)).id;
  const kinds = await stageKinds(p.plantId);
  assert.equal(kinds.get(dieStage), "die");
  assert.equal(kinds.get(plainStage), "production");
  assert.ok((await centersOfKind(p.plantId, "die")).includes("die") && (await centersOfKind(p.plantId, "die")).includes(dieStage), "the built-in die and the new one");
  await raw(`insert into machines (id, plant_id, center_id, name) values ($1, $2, $3, 'מכונת תבנית'), ($4, $2, $5, 'מכונה רגילה')`, [`${p.plantId}-m-die`, p.plantId, dieStage, `${p.plantId}-m-plain`, plainStage]);

  const job = async (center: string) => {
    const no = String(710000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח", itemCode: `IT-${no}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
    const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
    must(await api.saveRoute({ woId, centers: [center] }));
    must(await api.releaseWork([woId]));
    return woId;
  };
  // no DOT on the job, the plant keeps a die store: the die-kind station stops with "waiting for a die", the plain one runs
  const atDie = await job(dieStage);
  fails(await api.startSetup({ woId: atDie, machineId: `${p.plantId}-m-die` }), /ממתין למבלט/);
  const atPlain = await job(plainStage);
  must(await api.startSetup({ woId: atPlain, machineId: `${p.plantId}-m-plain` }));
  // change the plain station to die: now it is gated too; the type is read from the plant, no restart needed
  const plain2 = await job(plainStage);
  must(await api.updateStage({ id: plainStage, kind: "die" } as never));
  assert.equal(await kindOfStage(p.plantId, plainStage), "die");
  await raw(`update runs set phase = 'cleared', finished_at = now() where work_order_id = $1`, [atPlain]);
  fails(await api.startSetup({ woId: plain2, machineId: `${p.plantId}-m-plain` }), /ממתין למבלט/);

  // ship stays locked: its kind cannot change, nobody else can take it, it cannot be removed
  fails(await api.updateStage({ id: "ship", kind: "production" } as never), /נעול/);
  fails(await api.updateStage({ id: dieStage, kind: "ship" } as never), /שייך רק לשלב המובנה/);
  fails(await api.createStage({ name: "עוד משלוח", column: 1, kind: "ship" } as never), /שייך רק לשלב המובנה/);
  fails(await api.setStageActive({ id: "ship", active: false }), /שלב חובה/);
  assert.equal((await plantStages(p.plantId)).find((s) => s.id === "ship")?.kind, "ship");
});

test("kind is read from the plant: a row with no kind takes the built-in id's kind (no backfill), and each plant has its own", async () => {
  const a = await plant("מפעל סוג א");
  const b = await plant("מפעל סוג ב");
  const sql = await getSql();
  await sql`update plant_stages set kind = '' where plant_id = ${a.plantId}`;
  assert.equal(await kindOfStage(a.plantId, "die"), "die", "empty kind: the built-in die");
  assert.equal(await kindOfStage(a.plantId, "paper"), "info");
  assert.equal(await kindOfStage(a.plantId, "pack"), "pack");
  await sql`update plant_stages set kind = 'production' where plant_id = ${b.plantId} and id = 'pack'`;
  assert.equal(await kindOfStage(b.plantId, "pack"), "production", "plant B chose differently");
  assert.equal(await kindOfStage(a.plantId, "pack"), "pack", "plant A is untouched");
});

test("work hours: the reference plant keeps 13:00 / 17:00 and Sun–Thu; a plant can move them, switch lunch off, or turn automatic release off", () => {
  const started = iso(at(WED, 8));
  const base = { startedAt: started, lunchMinute: 13 * 60, answers: [] as never[] };
  // default hours: exactly the old rule
  assert.deepEqual(dueBreak({ ...base, now: at(WED, 13, 5) }), dueBreak({ ...base, now: at(WED, 13, 5), hours: DEFAULT_HOURS }));
  assert.deepEqual(dueBreak({ ...base, now: at(WED, 13, 5), hours: DEFAULT_HOURS }), { kind: "lunch", askAt: at(WED, 13), deadline: at(WED, 13, 15) });
  assert.equal(dueBreak({ ...base, now: at(WED, 17, 1), hours: DEFAULT_HOURS })?.kind, "eod");
  assert.deepEqual(learnedLunch([]), 13 * 60);
  // another plant: lunch 12:00, end of day 16:00
  const early = cleanHours({ lunchMinute: 12 * 60, eodMinute: 16 * 60 });
  assert.equal(dueBreak({ ...base, lunchMinute: early.lunchMinute, now: at(WED, 12, 5), hours: early })?.kind, "lunch");
  assert.equal(dueBreak({ ...base, lunchMinute: early.lunchMinute, now: at(WED, 16, 1), hours: early })?.kind, "eod");
  assert.equal(dueBreak({ ...base, now: at(WED, 16, 1), hours: DEFAULT_HOURS })?.kind, "lunch", "the default plant is not asked about the end of day at 16:01 (only the unanswered lunch)");
  // learned lunch follows the plant's own base (the window moves with it)
  assert.equal(learnedLunch([660, 665, 670], 11 * 60), 665);
  assert.equal(learnedLunch([660, 665, 670]), 13 * 60, "against the 13:00 base those answers (11:00) are out of range");
  // lunch off: only the end of day
  const noLunch = cleanHours({ lunchOn: false });
  assert.equal(dueBreak({ ...base, now: at(WED, 13, 5), hours: noLunch }), null);
  assert.equal(dueBreak({ ...base, now: at(WED, 17, 1), hours: noLunch })?.kind, "eod");
  // working days: Friday works here, Wednesday does not
  const fri = "2026-11-20";
  const friPlant = cleanHours({ days: [5] });
  assert.equal(dueBreak({ ...base, startedAt: iso(at(fri, 8)), now: at(fri, 13, 5), hours: friPlant })?.kind, "lunch");
  assert.equal(dueBreak({ ...base, now: at(WED, 13, 5), hours: friPlant }), null);
  // no automatic release (night shift): never a question, never a release
  const night = cleanHours({ autoRelease: false });
  assert.equal(dueBreak({ ...base, now: at(WED, 13, 5), hours: night }), null);
  assert.equal(dueBreak({ ...base, now: at(WED, 23, 59), hours: night }), null);
  assert.equal(dueBreak({ ...base, startedAt: iso(at("2026-11-17", 10)), now: at(WED, 7), hours: night }), null, "even a run left open overnight");
  // bad input is cleaned, not stored
  assert.deepEqual(cleanHours({ days: [1, 1, 9, -1, "x"], lunchMinute: 99999, eodMinute: "" }), { ...DEFAULT_HOURS, days: [1] });
});

test("the server: a plant with automatic release off never releases; the reference plant still does at 13:15; the plant's own hours are saved and used", async () => {
  process.env.MACHINE_BREAKS = "on";
  const mk = async (name: string) => {
    const p = await plant(name);
    const machine = (await raw(`select id from machines where plant_id = $1 and center_id = 'glue' limit 1`, [p.plantId]))[0] as { id: string };
    const no = String(720000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: "1", customer: "לקוח", itemCode: `SK-${no}`, description: "בדיקה", qty: 1000, gross: 1000, dueDate: "2026-12-06" }));
    const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
    must(await api.saveRoute({ woId, centers: ["glue", "ship"] }));
    must(await api.releaseWork([woId]));
    must(await api.startSetup({ woId, machineId: machine.id }));
    must(await api.startRun(woId));
    await raw(`update runs set started_at = $2 where work_order_id = $1`, [woId, iso(at(WED, 8))]);
    return { p, woId };
  };
  const planOf = async (woId: string) => {
    const run = (await raw(`select id, machine_id, started_at::text as started_at from runs where work_order_id = $1 order by started_at desc limit 1`, [woId]))[0] as { id: string; machine_id: string; started_at: string };
    return breakPlan(await getSql(), (await raw(`select plant_id from work_orders where id = $1`, [woId]))[0].plant_id, { id: run.id, machineId: run.machine_id, startedAt: run.started_at });
  };
  const phase = async (woId: string) => ((await raw(`select phase from runs where work_order_id = $1 order by started_at desc limit 1`, [woId]))[0] as { phase: string }).phase;

  // reference plant (no plant_work_hours row): released at 13:20, work recorded until 13:00
  const ref = await mk("מפעל מקור");
  assert.equal((await raw(`select 1 from plant_work_hours where plant_id = $1`, [ref.p.plantId])).length, 0, "no row: the default hours");
  assert.equal(await sweepBreaks(ref.p.plantId, at(WED, 13, 20), true), 1);
  assert.equal(await phase(ref.woId), "cleared");

  // night-shift plant: automatic release off — nothing is released at lunch, at end of day, or the next morning
  const night = await mk("מפעל לילה");
  must(await api.saveWorkHours({ days: [0, 1, 2, 3, 4], lunchOn: true, lunchMinute: 780, eodMinute: 1020, autoRelease: false } as never));
  for (const [h, m] of [[13, 20], [17, 30], [23, 59]] as const) assert.equal(await sweepBreaks(night.p.plantId, at(WED, h, m), true), 0, `no release at ${h}:${m}`);
  assert.equal(await sweepBreaks(night.p.plantId, at("2026-11-19", 9), true), 0, "not the next morning either");
  assert.equal(await phase(night.woId), "run");
  assert.equal(await planOf(night.woId), null, "and the station screen is never asked");

  // a plant with its own lunch time: released at 12:20 (asked at 12:00), not at 13:20
  const own = await mk("מפעל שעות אחרות");
  must(await api.saveWorkHours({ days: [0, 1, 2, 3, 4], lunchOn: true, lunchMinute: 720, eodMinute: 960, autoRelease: true } as never));
  assert.deepEqual(must(await api.getWorkHours()), { days: [0, 1, 2, 3, 4], lunchOn: true, lunchMinute: 720, eodMinute: 960, autoRelease: true });
  assert.equal((await planOf(own.woId))?.hours.eodMinute, 960, "the station screen asks by the plant's own hours");
  assert.equal(await sweepBreaks(own.p.plantId, at(WED, 12, 10), true), 0, "still waiting for the answer");
  assert.equal(await sweepBreaks(own.p.plantId, at(WED, 12, 20), true), 1);
  const finished = ((await raw(`select finished_at from runs where work_order_id = $1`, [own.woId]))[0] as { finished_at: Date }).finished_at;
  assert.equal(new Date(finished).getTime(), at(WED, 12), "work time ends at the plant's own lunch time");
});
