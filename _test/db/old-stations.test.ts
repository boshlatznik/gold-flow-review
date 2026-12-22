// פקע מהישנה שעומדת בכמה תחנות ייצור (בעלים 3.11, 192378): "בשטאנץ צריך להיות 7200 ובהדפסה 800 כמו במערכת הישנה".
import * as legacyApi from "./legacy-api.ts";
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pallet from "@/lib/mes/pallet-api";
import { stationShares, type ShareStep } from "@/lib/mes/rules/station-shares";
import { giveDots } from "./die-helper.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const moved = (from: string, to: string, qty: number) => `העברה: ${from} → ${to} · ${qty} יח׳`;
const NAMES: Record<string, string> = { print: "הדפסה", die: "שטאנץ", glue: "הדבקה", pack: "אריזה", ship: "ממתין למשלוח", prepress: "קדם דפוס", paper: "נייר", foil: "פויל" };
const route = (...list: [string, string][]): ShareStep[] => list.map(([centerId, status], i) => ({ id: `s${i + 1}`, seq: i + 1, centerId, status, name: NAMES[centerId]! }));

test("the rule: what reached a station less what left it; moves inside a station don't count; the first station keeps the rest (the three jobs on the floor, 3.11)", () => {
  // 192378: 8,000 גיליונות, 7,200 עברו לשטאנץ במנות, ושתי העברות "שטאנץ → שטאנץ"
  const moves378 = [moved("קדם דפוס", "הדפסה", 8000), moved("הדפסה", "שטאנץ", 2600), moved("הדפסה", "שטאנץ", 2300), moved("הדפסה", "שטאנץ", 2300), moved("שטאנץ", "שטאנץ", 2300), moved("שטאנץ", "שטאנץ", 2300)];
  const steps = route(["prepress", "done"], ["print", "active"], ["die", "active"], ["ship", "pending"]);
  assert.deepEqual(stationShares({ qty: 8000, steps, moves: moves378 }), [
    { stepId: "s2", centerId: "print", qty: 800 },
    { stepId: "s3", centerId: "die", qty: 7200 },
  ]);
  const moves944 = [2800, 2900, 2800, 2500, 3000].map((q) => moved("הדפסה", "שטאנץ", q));
  assert.deepEqual(stationShares({ qty: 30000, steps, moves: moves944 })?.map((s) => s.qty), [16000, 14000]);
  // מה שעבר הלאה מהשטאנץ לתחנה שנסגרה לא חוזר להדפסה
  const past = route(["print", "active"], ["die", "active"], ["lam", "done"], ["pack", "pending"]);
  past[2]!.name = "למינציה";
  assert.deepEqual(stationShares({ qty: 8000, steps: past, moves: [...moves378, moved("שטאנץ", "למינציה", 1000)] })?.map((s) => s.qty), [800, 6200]);
  // יותר ממה שנפתח עבר הלאה: בתחנה הראשונה 0, לא מינוס
  assert.deepEqual(stationShares({ qty: 8000, steps, moves: [moved("הדפסה", "שטאנץ", 8500)] })?.map((s) => s.qty), [0, 8500]);
  // פקע שכבר ירדה בפחת חדש: הכמות כבר נטו
  assert.deepEqual(stationShares({ qty: 7200, steps, moves: moves378 })?.map((s) => s.qty), [0, 7200]);
});

test("the rule: no split when it isn't clear", () => {
  const moves = [moved("הדפסה", "שטאנץ", 1000)];
  const none = (steps: ShareStep[], m = moves) => assert.equal(stationShares({ qty: 8000, steps, moves: m }), null, JSON.stringify(steps.map((s) => s.centerId + ":" + s.status)));
  none(route(["print", "active"], ["die", "pending"]));
  none(route(["print", "done"], ["die", "active"], ["ship", "active"]), [moved("שטאנץ", "ממתין למשלוח", 1000)]);
  none(route(["print", "active"], ["die", "active"], ["ship", "active"]));
  none(route(["prepress", "active"], ["print", "active"]), [moved("קדם דפוס", "הדפסה", 1000)]);
  // משני צדי השטאנץ: גיליונות מול יחידות
  none(route(["die", "active"], ["glue", "active"]), [moved("שטאנץ", "הדבקה", 1000)]);
  // לא רשום שהגיע, או העברה בלי כמות
  none(route(["print", "active"], ["die", "active"]), []);
  none(route(["print", "active"], ["die", "active"]), ["העברה: הדפסה → שטאנץ"]);
  // אחרי השטאנץ, ובלי שטאנץ בניתוב: יחידה אחת, אז מחלקים
  assert.deepEqual(stationShares({ qty: 1000, steps: route(["die", "done"], ["glue", "active"], ["pack", "active"]), moves: [moved("הדבקה", "אריזה", 300)] })?.map((s) => s.qty), [700, 300]);
  // חיתוך שמכפיל ביניהן: בצד אחד גיליונות שלמים, ובשני חצאים
  const cut = route(["print", "active"], ["cut", "done"], ["die", "active"]);
  cut[1]!.name = "חיתוך";
  assert.equal(stationShares({ qty: 10000, sheetCut: 2, steps: cut, moves: [moved("הדפסה", "חיתוך", 3000), moved("חיתוך", "שטאנץ", 3000)] }), null);
  assert.deepEqual(stationShares({ qty: 10000, sheetCut: 1, steps: cut, moves: [moved("הדפסה", "חיתוך", 3000), moved("חיתוך", "שטאנץ", 3000)] })?.map((s) => s.qty), [7000, 3000], "a cut that doesn't multiply is no barrier");
  // "פוייל" בישנה הוא פויל
  assert.deepEqual(stationShares({ qty: 1000, steps: route(["print", "active"], ["foil", "active"]), moves: [moved("הדפסה", "פוייל", 400)] })?.map((s) => s.qty), [600, 400]);
});

let seq = 780000;
async function plant() {
  const uid = `os-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל תחנות" }));
  await legacyApi.legacyOn(); // מודול המערכת הישנה דולק במפעל (src/modules/legacy)
  return { ...p, uid };
}
/** כמו אחרי הייבוא: פקע ישנה, מסונכרנת, פעילה בהדפסה ובשטאנץ */
async function oldJob(plantId: string, uid: string, opts: { qty?: number; moves?: string[]; centers?: string[]; activeAt?: string[] } = {}) {
  const jobNo = String(++seq);
  const qty = opts.qty ?? 8000;
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח", itemCode: `IT-${jobNo}`, description: "מוצר", qty, gross: qty, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
  must(await api.saveRoute({ woId, centers: opts.centers ?? ["print", "die", "ship"] }));
  must(await api.releaseWork([woId]));
  await raw(`select set_config('nativ.legacy_sync', 'on', false)`);
  const activeAt = opts.activeAt ?? ["print", "die"];
  await raw(`update route_steps set status = case when center_id = any($2::text[]) then 'active' else 'pending' end where work_order_id = $1`, [woId, activeAt]);
  await raw(`update work_orders set legacy_no = $2, legacy_sync = true where id = $1`, [woId, jobNo]);
  let i = 0;
  for (const summary of opts.moves ?? [moved("הדפסה", "שטאנץ", 2600), moved("הדפסה", "שטאנץ", 2300), moved("הדפסה", "שטאנץ", 2300), moved("שטאנץ", "שטאנץ", 2300)]) {
    await raw(`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values ($1, $2, $3, 'legacy', $4, $5, '{}')`, [`lgt-${woId}-${++i}`, plantId, woId, summary, uid]);
  }
  await raw(`select set_config('nativ.legacy_sync', '', false)`);
  return { woId, jobNo };
}
const job = async (id: string) => (await raw(`select wo_no, qty, gross_qty, status, legacy_sync, linked from work_orders where id = $1`, [id]))[0] as any;
const active = async (id: string) => ((await raw(`select center_id from route_steps where work_order_id = $1 and status = 'active' order by seq`, [id])) as any[]).map((s) => s.center_id);

test("the queue shows each station its own quantity, and that changes nothing: the job still follows the old system", async () => {
  const p = await plant();
  const { woId } = await oldJob(p.plantId, p.uid);
  const print = must(await api.listQueue("print")).find((r) => r.id === woId)!;
  const die = must(await api.listQueue("die")).find((r) => r.id === woId)!;
  assert.deepEqual([print.qty, die.qty], [800, 7200]);
  assert.equal(print.inSheets ?? false, false, "without units per sheet it's units");
  const live = must(await api.liveStations());
  assert.equal(live.find((s) => s.centerId === "print")!.jobs.find((j) => j.id === woId)!.qty, 800);
  assert.equal(live.find((s) => s.centerId === "die")!.jobs.find((j) => j.id === woId)!.qty, 7200);
  const w = await job(woId);
  assert.deepEqual([Number(w.qty), w.legacy_sync], [8000, true]);
  assert.deepEqual(await active(woId), ["print", "die"]);
});

test("entering from the die queue: the job splits as pallets would, the screen moves to the die part, and each station works on its own", async () => {
  const p = await plant();
  const { woId, jobNo } = await oldJob(p.plantId, p.uid);
  const view = must(await api.getStation({ woId, center: "die" } as never));
  assert.ok(view.goTo, "the screen moves");
  const subId = view.goTo!;
  assert.equal(view.wo.id, subId);
  assert.equal(view.wo.qty, 7200);
  assert.equal(view.wo.steps.find((s) => s.status === "active")!.centerId, "die");
  const sub = await job(subId);
  assert.deepEqual([sub.wo_no, sub.linked, sub.status], [`${jobNo}/1`, jobNo, "released"]);
  const parent = await job(woId);
  assert.deepEqual([Number(parent.qty), Number(parent.gross_qty), parent.legacy_sync], [800, 8000, false], "the job stays with what's at printing, and is run from here");
  assert.deepEqual(await active(woId), ["print"]);
  assert.deepEqual(await active(subId), ["die"]);
  // מה שהגיע להדפסה הוא עדיין 8,000
  const here = must(await api.getStation(woId));
  assert.equal(here.goTo, undefined);
  assert.equal(here.arrivedQty, 8000);
  // בתורים: כל אחת בתחנה שלה
  const inQueue = (rows: { id: string }[]) => rows.filter((r) => r.id === woId || r.id === subId).map((r) => r.id);
  assert.deepEqual(inQueue(must(await api.listQueue("print"))), [woId]);
  assert.deepEqual(inQueue(must(await api.listQueue("die"))), [subId]);
  // שורה ישנה בתור: בלי פיצול נוסף, אל אותו משטח
  const again = must(await api.getStation({ woId, center: "die" } as never));
  assert.equal(again.goTo, subId);
  assert.equal(((await raw(`select count(*)::int as n from work_orders where linked = $1`, [jobNo]))[0] as any).n, 1);
  // שתי התחנות רצות יחד
  await giveDots();
  must(await api.startSetup({ woId, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(woId));
  must(await api.startSetup({ woId: subId, machineId: `${p.plantId}-bobst` }));
  must(await api.startRun(subId));
  // הפחת של 800 שבהדפסה סוגר את הפקע שם (בעלים 6.11): אין כמות לשטאנץ מהפקע
  assert.deepEqual(must(await api.reportScrap({ woId, qty: 800, reason: "הדפסה" })), { qty: 0, scrap: 800, closed: true });
  assert.equal((await job(woId)).status, "done");
  assert.equal(must(await api.listQueue("die")).some((r) => r.id === woId), false);
  const movements = must(await api.getInquiry(woId)).movements;
  assert.match(movements.find((m) => m.kind === "pallet")!.summary, /לפי המערכת הישנה: בהדפסה 800, בשטאנץ 7,200/);
});

test("a run already open on the first station stays there, and undoing the split puts everything back", async () => {
  const p = await plant();
  const { woId } = await oldJob(p.plantId, p.uid);
  // העובד בהדפסה התחיל לפני התיקון, כמו עובד ב־192378
  const m = `${p.plantId}-kba`;
  await raw(`insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, started_at) select $1, $2, $3, s.id, $4, $5, 'run', now() from route_steps s where s.work_order_id = $3 and s.center_id = 'print'`, [`r-${woId}`, p.plantId, woId, m, p.uid]);
  const view = must(await api.getStation(woId));
  assert.equal(view.goTo, undefined, "a manager with no station stays on the job");
  assert.equal(view.wo.qty, 800);
  assert.equal(view.wo.activeRun?.phase, "run");
  const movements = must(await api.getInquiry(woId)).movements;
  const split = movements.find((x) => x.kind === "pallet" && x.canUndo)!;
  must(await api.undoMovement({ id: split.id, reason: "בדיקה" }));
  const w = await job(woId);
  assert.equal(Number(w.qty), 8000);
  assert.deepEqual(await active(woId), ["print", "die"]);
  assert.equal(((await raw(`select count(*)::int as n from work_orders where linked = $1 and id <> $2`, [w.wo_no, woId]))[0] as any).n, 0, "the pallet is gone");
  assert.equal(((await raw(`select phase from runs where id = $1`, [`r-${woId}`]))[0] as any).phase, "run");
});

test("old scrap stays out of the split (the warehouse takes it off once, for the order); goods that went past a closed station still balance on undo", async () => {
  const p = await plant();
  const { woId, orderId } = await oldJob(p.plantId, p.uid, { centers: ["print", "die", "lam", "ship"], moves: [moved("הדפסה", "שטאנץ", 7200), moved("שטאנץ", "למינציה", 1000)] });
  await raw(`select set_config('nativ.legacy_sync', 'on', false)`);
  await raw(`update route_steps set status = 'done' where work_order_id = $1 and center_id = 'lam'`, [woId]);
  const step = (await raw(`select id from route_steps where work_order_id = $1 and center_id = 'print'`, [woId]))[0] as any;
  await raw(`insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, scrap_qty, started_at, finished_at) values ($1, $2, $3, $4, $5, $6, 'done', 0, 200, now(), now())`, [`lgr-${woId}-1`, p.plantId, woId, step.id, `${p.plantId}-kba`, p.uid]);
  await raw(`select set_config('nativ.legacy_sync', '', false)`);
  assert.equal(must(await api.listQueue("print")).find((r) => r.id === woId)!.qty, 800, "the job's quantity is what was opened, as on every old job");
  const view = must(await api.getStation(woId));
  assert.equal(view.wo.qty, 800);
  void orderId;
  const split = must(await api.getInquiry(woId)).movements.find((x) => x.kind === "pallet" && x.canUndo)!;
  must(await api.undoMovement({ id: split.id, reason: "בדיקה" }));
  assert.equal(Number((await job(woId)).qty), 8000);
});

test("an undone split stays undone: opening the screen doesn't split the job again, and the queue still shows each station its part", async () => {
  const p = await plant();
  const { woId, jobNo } = await oldJob(p.plantId, p.uid);
  must(await api.getStation({ woId, center: "die" } as never));
  const split = must(await api.getInquiry(woId)).movements.find((x) => x.kind === "pallet" && x.canUndo)!;
  must(await api.undoMovement({ id: split.id, reason: "בדיקה" }));
  const view = must(await api.getStation({ woId, center: "die" } as never));
  assert.equal(view.goTo, undefined);
  assert.equal(Number((await job(woId)).qty), 8000);
  assert.deepEqual(await active(woId), ["print", "die"]);
  assert.equal(((await raw(`select count(*)::int as n from work_orders where linked = $1`, [jobNo]))[0] as any).n, 0);
  assert.equal(must(await api.listQueue("die")).find((r) => r.id === woId)!.qty, 7200);
});

test("nothing left at the first station: no row of 0 there, and the split closes it; a run still open there stays until it's advanced", async () => {
  const p = await plant();
  const { woId, jobNo } = await oldJob(p.plantId, p.uid, { moves: [moved("הדפסה", "שטאנץ", 8000)] });
  assert.equal(must(await api.listQueue("print")).some((r) => r.id === woId), false, "no row of 0");
  assert.equal(must(await api.liveStations()).find((s) => s.centerId === "print")?.jobs.some((j) => j.id === woId) ?? false, false);
  const view = must(await api.getStation({ woId, center: "die" } as never));
  assert.equal(view.wo.qty, 8000);
  const parent = await job(woId);
  assert.deepEqual([parent.status, Number(parent.qty)], ["done", 0]);
  // שורה ישנה בתור של השטאנץ: עדיין מגיעה למשטח
  assert.equal(must(await api.getStation({ woId, center: "die" } as never)).goTo, view.wo.id);
  const split = must(await api.getInquiry(woId)).movements.find((x) => x.kind === "pallet")!;
  must(await api.undoMovement({ id: split.id, reason: "בדיקה" }));
  assert.equal((await job(woId)).status, "released", "undo opens it again");
  assert.equal(((await raw(`select count(*)::int as n from work_orders where linked = $1`, [jobNo]))[0] as any).n, 0);
});

test("a part past the die is in units, like any pallet, and keeps the place in the queue", async () => {
  const p = await plant();
  const { woId } = await oldJob(p.plantId, p.uid, { centers: ["die", "glue", "pack", "ship"], activeAt: ["glue", "pack"], moves: [moved("הדבקה", "אריזה", 300)] });
  await raw(`select set_config('nativ.legacy_sync', 'on', false)`);
  await raw(`update route_steps set status = 'done' where work_order_id = $1 and center_id = 'die'`, [woId]);
  await raw(`update work_orders set qty_in_sheets = true where id = $1`, [woId]);
  await raw(`update orders set per_sheet = 6 where id = (select order_id from work_orders where id = $1)`, [woId]);
  await raw(`update route_steps set queue_pos = 3 where work_order_id = $1 and center_id = 'pack'`, [woId]);
  await raw(`select set_config('nativ.legacy_sync', '', false)`);
  const view = must(await api.getStation({ woId, center: "pack" } as never));
  assert.equal(view.wo.qty, 300);
  assert.equal(view.wo.qtyInSheets, false);
  assert.equal(((await raw(`select queue_pos from route_steps where work_order_id = $1 and status = 'active'`, [view.goTo]))[0] as any).queue_pos, 3);
});

test("a worker goes to the part of his station, and only of a station he has a machine at; a job it isn't clear about stays as it was", async () => {
  const p = await plant();
  const { woId } = await oldJob(p.plantId, p.uid);
  const member = (await raw(`select role, roles from members where user_id = $1`, [p.uid]))[0] as any;
  await raw(`update members set role = 'operator', roles = '' where user_id = $1`, [p.uid]);
  // בלי מכונה באף תחנה: אותה שגיאה כמו היום, ושום דבר לא זז
  const refused = await api.getStation(woId);
  assert.equal(refused.ok, false);
  assert.deepEqual(await active(woId), ["print", "die"]);
  assert.equal(Number((await job(woId)).qty), 8000);
  await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [p.uid, `${p.plantId}-bobst`]);
  const view = must(await api.getStation(woId));
  assert.ok(view.goTo);
  assert.equal(view.wo.qty, 7200);
  assert.equal(view.machines.every((x) => x.centerId === "die"), true);
  await raw(`update members set role = $2, roles = $3 where user_id = $1`, [p.uid, member.role, member.roles]);

  // בתחנה ובמשלוח: מסך המשלוחים מחשב בעצמו, ולא מפצלים
  const atShip = await oldJob(p.plantId, p.uid, { centers: ["print", "glue", "ship"], activeAt: ["glue", "ship"], moves: [moved("הדבקה", "ממתין למשלוח", 3000)] });
  const ship = must(await api.getStation(atShip.woId));
  assert.equal(ship.goTo, undefined);
  assert.equal(ship.wo.qty, 8000);
  assert.deepEqual(await active(atShip.woId), ["glue", "ship"]);
  assert.equal((await job(atShip.woId)).legacy_sync, true, "just looking doesn't take it off the old system");
});

test("back to the old system: refused while pallets are out, or the goods would count twice", async () => {
  const p = await plant();
  const { woId } = await oldJob(p.plantId, p.uid);
  must(await api.getStation(woId));
  const res = await legacyApi.revertToLegacy({ kind: "resync", woId });
  assert.equal(res.ok, false);
  assert.match((res as { error: string }).error, /משטחים/);
  const split = must(await api.getInquiry(woId)).movements.find((x) => x.kind === "pallet" && x.canUndo)!;
  must(await api.undoMovement({ id: split.id, reason: "בדיקה" }));
  must(await legacyApi.revertToLegacy({ kind: "resync", woId }));
  assert.equal((await job(woId)).legacy_sync, true);
  void pallet;
});
