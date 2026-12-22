// רצפת מפעל הניסיון (בעלים 24.10, פרוטוקול הבדיקה §4–6): הפקע שאושרה עולה לרצפה האמיתית של GOLD FLOW — אותו מנוע,
// באנגלית, במפעל הניסיון בלבד. דיווח טוב, פחת, משטח (פיצול), קידום, ביטול תנועה, ביטול פקע, שינוי תאריך — והמספרים מסתכמים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { changeDueDate } from "@/lib/mes/due-date-api";
import { defaultStations, STATION_CENTER, trialCenters } from "@/modules/trial_demo/rules/trial";
import { trialText } from "@/modules/trial_demo/rules/trial-text";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const id8 = () => crypto.randomUUID().slice(0, 8);
const en = trialText("en");

/** אות הזהב: מפעל הבית — נפתח פעם אחת בקובץ */
let home: Promise<{ userId: string; plantId: string }> | null = null;
async function goldLetter(): Promise<{ userId: string; plantId: string }> {
  home ??= (async () => {
    const userId = `gl-${id8()}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'תם', $2, true)`, [userId, `${userId}@gold.test`]);
    asUser(userId);
    const p = must(await api.bootstrap({ plantName: "אות הזהב" }));
    return { userId, plantId: p.plantId };
  })();
  const gl = await home;
  asUser(gl.userId);
  return gl;
}

let plantNow = "";

/** הדלת, ונכנס כקונה (המייל מאושר) */
async function openTrial(over: Record<string, unknown> = {}): Promise<{ userId: string; plantId: string }> {
  await goldLetter();
  asUser("");
  const started = must(await api.startTrial({ name: "Dana Buyer", email: `buyer-${id8()}@outside.test`, password: "buyer-pass-1", plantName: "QA Carton", country: "Germany", demoAck: true, lang: "en", ...over }));
  const userId = ((await raw(`select user_id from trial_plants where plant_id = $1`, [started.plantId]))[0] as { user_id: string }).user_id;
  await raw(`update trial_plants set email_verified_at = now(), verify_hash = '' where plant_id = $1`, [started.plantId]);
  asUser(userId);
  plantNow = started.plantId;
  return { userId, plantId: started.plantId };
}

/** הזמנה של שורה אחת → הפקע ברצפה */
async function openJob(qty = 1000, orderNo = `P-${id8()}`): Promise<{ woId: string; woNo: string; orderId: string; orderCode: string }> {
  const r = must(await api.confirmTrialOrder({ customer: "Northwind Foods", orderNo, lines: [{ itemCode: "BOX-1", description: "Folding carton", qty, due: "" }] }));
  const job = r.jobs[0]!;
  const orderId = ((await raw(`select id from orders where order_code = $1 and job_no = $2 and plant_id = $3`, [r.orderCode, job.woNo, plantNow]))[0] as { id: string }).id;
  return { woId: job.woId, woNo: job.woNo, orderId, orderCode: r.orderCode };
}

const n = async (text: string, params: unknown[] = []) => Number(((await raw(text, params))[0] as { n: number }).n);

test("confirm → the job is on the real floor: route from the plant's stations (prepress passed by the system, paper skipped), waiting at the first producing station on the named press; stages and machines exist for the engine; a labels plant routes print → ship", async () => {
  assert.deepEqual(trialCenters({ ...defaultStations(), glue: false, foil: true }), ["prepress", "paper", "print", "foil", "die", "pack", "ship"]);
  assert.equal(STATION_CENTER.window, "windows");

  const trial = await openTrial();
  must(await api.saveTrialMachines({ machines: [{ id: "m1", name: "Heidelberg", sheet: "full", on: true }], stations: { ...defaultStations(), glue: false, foil: true } }));
  // התחנות והמכונות של המנוע — באנגלית, רק הדלוקות פעילות
  const stages = (await raw(`select id, name, active from plant_stages where plant_id = $1 order by position`, [trial.plantId])) as { id: string; name: string; active: boolean }[];
  assert.deepEqual(stages.filter((s) => s.active).map((s) => s.id), ["prepress", "paper", "print", "foil", "die", "pack", "ship"]);
  assert.equal(stages.find((s) => s.id === "glue")?.active, false);
  assert.equal(stages.find((s) => s.id === "print")?.name, "Printing");
  assert.ok(!stages.some((s) => /[֐-׿]/.test(s.name)), "no Hebrew stage names in a trial plant");
  const machines = (await raw(`select id, center_id, name, active from machines where plant_id = $1 order by center_id, name`, [trial.plantId])) as { center_id: string; name: string; active: boolean }[];
  assert.ok(machines.some((m) => m.center_id === "print" && m.name === "Heidelberg" && m.active), "the named press is a machine");
  assert.ok(machines.some((m) => m.center_id === "die" && m.active) && machines.some((m) => m.center_id === "glue" && !m.active), "a machine per station; off stations inactive");

  const { woId, woNo } = await openJob(1000);
  const job = must(await api.trialJob(woId));
  assert.equal(job.woNo, woNo);
  assert.equal(job.status, "released");
  assert.equal(job.station, "print", "waiting at the first producing station — not paper, not prepress");
  assert.deepEqual(job.route.map((s) => `${s.centerId}:${s.status}`), ["prepress:done", "paper:done", "print:active", "foil:pending", "die:pending", "pack:pending", "ship:pending"]);
  assert.deepEqual([job.opened, job.good, job.scrap, job.out, job.left], [1000, 0, 0, 0, 1000]);
  assert.equal(job.machine, "Heidelberg");
  assert.equal(job.first, true);
  assert.equal(job.limit, 1100);
  assert.deepEqual(job.movements.map((m) => `${m.kind}:${m.system}`), ["release:true"], "one movement of the system: release + prepress");
  assert.equal(job.undoable, "", "nothing of the buyer's to undo yet");
  // הבית יודע שהפקע ברצפה
  const row = must(await api.trialState()).jobs.find((j) => j.jobNo === woNo)!;
  assert.deepEqual([row.woId, row.woStatus, row.station, row.cancelled], [woId, "released", "print", false]);

  // מפעל מדבקות: רק דפוס
  await openTrial({ plantName: "QA Labels", country: "United Kingdom" });
  must(await api.saveTrialMachines({ machines: [{ id: "m1", name: "Nilpeter", sheet: "half", on: true }], stations: { ...defaultStations(), die: false, glue: false, pack: false } }));
  const labels = must(await api.trialJob((await openJob(2000)).woId));
  assert.deepEqual(labels.route.map((s) => s.centerId), ["prepress", "paper", "print", "ship"]);
  assert.equal(labels.machine, "Nilpeter");
});

test("report good, waste, the balance line: good + waste + left = opened; a double click doesn't double; the first station takes 10% over, asks above it — No keeps the opened quantity, Yes grows the job; a later station never takes more than it has", async () => {
  await openTrial();
  const { woId } = await openJob(1000);
  const r1 = must(await api.trialReport({ woId, good: 400 }));
  assert.deepEqual([r1.good, r1.left, r1.stale ?? false], [400, 600, false]);
  assert.equal(must(await api.trialJob(woId)).running, true, "the run started by itself (setup + run in one tap)");
  // פחת — דרך המנוע עצמו
  const scrap = must(await api.reportScrap({ woId, qty: 50, reason: "" }));
  assert.equal(scrap.qty, 950);
  let job = must(await api.trialJob(woId));
  assert.deepEqual([job.opened, job.good, job.scrap, job.left], [1000, 400, 50, 550]);
  assert.equal(job.good + job.scrap + job.left + job.out, job.opened, "the balance adds up");
  // לחיצה כפולה: המסך הציג 400 — הראשונה נרשמת, השנייה (אותו 400) לא
  assert.equal(must(await api.trialReport({ woId, good: 100, expectGood: 400 })).good, 500);
  const dup = must(await api.trialReport({ woId, good: 100, expectGood: 400 }));
  assert.deepEqual([dup.stale, dup.good], [true, 500], "the stale second click changes nothing");
  // כלל ה־10% בתחנה הראשונה: נפתח 1000, עד 1100 בלי שאלה
  assert.equal(must(await api.trialReport({ woId, good: 400 })).good, 900);
  const ask = must(await api.trialReport({ woId, good: 300 }));
  assert.deepEqual([ask.good, ask.ask?.over, ask.ask?.pct, ask.ask?.limit, ask.ask?.capped], [900, 200, 20, 1100, 100], "asks: 1200 is 20% above 1000");
  assert.equal(((await raw(`select count(*)::int as n from movements where work_order_id = $1 and kind = 'qty'`, [woId]))[0] as { n: number }).n, 3, "asking writes nothing (and the stale click wrote nothing)");
  // לא: עד הכמות שנפתחה
  const no = must(await api.trialReport({ woId, good: 300, overReject: true }));
  assert.deepEqual([no.good, no.left], [1000, 0]);
  // כן: הפקע גדלה
  const yes = must(await api.trialReport({ woId, good: 200, overOk: true }));
  assert.deepEqual([yes.good, yes.left], [1200, 0]);
  job = must(await api.trialJob(woId));
  assert.deepEqual([job.opened, job.good, job.left], [1250, 1200, 0], "opened grew with the approved over-run (plus the 50 waste)");
  assert.equal(Number((await raw(`select qty from work_orders where id = $1`, [woId]))[0]!.qty), 1200);
  // תחנה שאינה הראשונה: לא יותר ממה שיש בה
  const moved = must(await api.finishStep({ woId }));
  assert.equal(moved.centerId, "die");
  job = must(await api.trialJob(woId));
  assert.deepEqual([job.station, job.opened, job.good, job.left, job.first], ["die", 1200, 0, 1200, false]);
  const tooMuch = (await api.trialReport({ woId, good: 1300 })) as R<unknown>;
  assert.equal(tooMuch.ok, false);
  assert.equal(!tooMuch.ok && tooMuch.error, en.floorMoreThanStation(1200));
  assert.equal(must(await api.trialReport({ woId, good: 1200 })).left, 0);
});

test("split and undo: a pallet is a part with its own number, at the next station; the two parts add up and move separately; undo returns only that part's last step; an older movement is blocked ('no skipping'); the summary adds up", async () => {
  await openTrial();
  const { woId, woNo } = await openJob(1000);
  must(await api.trialReport({ woId, good: 1000 }));
  // פיצול: 400 על משטח → חלק /2 בתחנה הבאה
  const pallet = must(await createPallet({ woId, qty: 400, print: false, kind: "split" }));
  assert.equal(pallet.qty, 400);
  // פיצול: 400 על משטח → חלק /1 בתחנה הבאה (המשטח הראשון הוא /1)
  let parent = must(await api.trialJob(woId));
  assert.deepEqual([parent.opened, parent.good, parent.scrap, parent.out, parent.left], [1000, 600, 0, 400, 0]);
  assert.equal(parent.good + parent.scrap + parent.out + parent.left, parent.opened, "nothing lost, nothing added");
  assert.equal(parent.parts.length, 1);
  const part = parent.parts[0]!;
  assert.deepEqual([part.woNo, part.qty, part.station], [`${woNo}/1`, 400, "die"], "the first pallet is /1");
  // החלק רץ לבד: דיווח בו לא משנה את האב
  const child = must(await api.trialJob(part.id));
  assert.deepEqual([child.parent?.woNo, child.opened, child.left, child.first], [woNo, 400, 400, false]);
  must(await api.trialReport({ woId: part.id, good: 150 }));
  assert.equal(must(await api.trialJob(part.id)).good, 150);
  assert.equal(must(await api.trialJob(woId)).good, 600, "the parent didn't move");
  // ביטול התנועה האחרונה של החלק — רק החלק
  const childView = must(await api.trialJob(part.id));
  assert.ok(childView.undoable, "the child's last report can be undone");
  assert.equal(childView.movements[0]!.kind, "qty");
  must(await api.undoMovement({ id: childView.undoable, reason: "QA undo" }));
  assert.equal(must(await api.trialJob(part.id)).good, 0, "the child's report is gone");
  assert.equal(must(await api.trialJob(woId)).good, 600, "the parent is untouched");
  // שני צעדים קדימה באב, ואז ביטול הצעד הראשון — חסום, בלי לדלג
  must(await api.finishStep({ woId }));
  must(await api.trialReport({ woId, good: 200 }));
  parent = must(await api.trialJob(woId));
  const older = parent.movements.find((m) => m.kind === "finish" && !m.system)!;
  const blocked = (await api.undoMovement({ id: older.id, reason: "QA undo" })) as R<unknown>;
  assert.equal(blocked.ok, false, "not the last movement");
  assert.equal(parent.undoable, parent.movements[0]!.id, "only the latest is offered");
  assert.equal(must(await api.trialJob(woId)).good, 200, "quantities didn't move");
  // ביטול המשטח כשהחלק כבר עבד בתחנה שלו — חסום (ולא מוחק כמות)
  must(await api.trialReport({ woId: part.id, good: 100 }));
  const palletMove = parent.movements.find((m) => m.kind === "pallet")!;
  assert.equal(((await api.undoMovement({ id: palletMove.id, reason: "QA undo" })) as R<unknown>).ok, false, "a pallet with work on it is not undone");
  assert.equal(await n(`select count(*)::int as n from work_orders where id = $1`, [part.id]), 1, "the part still exists");
  // הסיכום במקום אחד: נפתח, טוב, פחת, ביתרה, ובחלקים
  const summary = must(await api.trialJob(woId));
  assert.equal(summary.parts.length, 1);
  assert.equal(summary.station, "die");
});

test("cancel: back to the order leaves the floor and keeps the line (put back = same number, no duplicate); delete with a reason cancels the line; a job with reports can't be deleted; the home list says where each job is", async () => {
  await openTrial();
  const a = await openJob(500, "P-A");
  const b = await openJob(700, "P-B");
  // חזרה להזמנה
  must(await api.deleteWo(a.woId));
  let rows = must(await api.trialState()).jobs;
  assert.deepEqual([rows.find((j) => j.jobNo === a.woNo)!.woId, rows.find((j) => j.jobNo === a.woNo)!.cancelled], ["", false], "off the floor, the line stays");
  assert.equal(rows.find((j) => j.jobNo === b.woNo)!.woId, b.woId, "the other job is untouched");
  // שוב לרצפה — אותו מספר, פעם אחת
  const back = must(await api.trialPutBack({ orderId: a.orderId }));
  assert.equal(back.woNo, a.woNo);
  assert.notEqual(back.woId, a.woId);
  assert.equal(await n(`select count(*)::int as n from work_orders where plant_id = (select plant_id from orders where id = $1) and wo_no = $2`, [a.orderId, a.woNo]), 1, "no duplicate number");
  const again = (await api.trialPutBack({ orderId: a.orderId })) as R<unknown>;
  assert.equal(again.ok, false);
  assert.equal(!again.ok && again.error, en.floorAlreadyOn(a.woNo));
  // פקע שדווחה לא נמחקת
  must(await api.trialReport({ woId: b.woId, good: 10 }));
  assert.equal(((await api.deleteWo(b.woId)) as R<unknown>).ok, false, "reported — refused");
  // מחיקה עם סיבה: הפקע יורדת, השורה מבוטלת
  must(await api.deleteWo(back.woId));
  must(await api.deleteOpenOrders({ ids: [a.orderId], reason: "QA: duplicate" }));
  rows = must(await api.trialState()).jobs;
  const gone = rows.find((j) => j.jobNo === a.woNo)!;
  assert.deepEqual([gone.woId, gone.cancelled], ["", true]);
  assert.equal((await raw(`select cancel_reason from orders where id = $1`, [a.orderId]))[0]!.cancel_reason, "QA: duplicate");
  assert.equal(((await api.trialPutBack({ orderId: a.orderId })) as R<unknown>).ok, false, "a cancelled line doesn't come back");
});

test("delivery date from the job: changed with a reason, the other job keeps its date, the change is a movement; after the lock everything is read-only, also the engine's own calls", async () => {
  await openTrial();
  const a = await openJob(300, "P-D1");
  const b = await openJob(300, "P-D2");
  // יום שלישי בעוד כ־6 שבועות (יום עבודה גם בלוח ישראל)
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + 42);
  while (d.getUTCDay() !== 2) d.setUTCDate(d.getUTCDate() + 1);
  const due = d.toISOString().slice(0, 10);
  const before = must(await api.trialJob(b.woId)).dueDate;
  must(await changeDueDate({ woId: a.woId, orderId: a.orderId, dueDate: due, reason: "בקשת לקוח", note: "" }));
  const after = must(await api.trialJob(a.woId));
  assert.equal(after.dueDate, due);
  assert.equal(after.movements[0]!.kind, "slip", "the engine files the change on the job as a delivery slip");
  assert.equal(must(await api.trialJob(b.woId)).dueDate, before, "the other job didn't change");
  const row = must(await api.trialState()).jobs.find((j) => j.jobNo === a.woNo)!;
  assert.equal(row.due, due, "the home list shows the new date");
  // נעילה
  await raw(`update trial_plants set locks_at = now() - interval '1 minute' where plant_id = (select plant_id from orders where id = $1)`, [a.orderId]);
  assert.equal(must(await api.trialJob(a.woId)).woNo, a.woNo, "reading still works");
  const locked = (await api.trialReport({ woId: a.woId, good: 10 })) as R<unknown>;
  assert.equal(locked.ok, false);
  assert.equal(!locked.ok && locked.error, en.locked);
  for (const call of [() => api.reportScrap({ woId: a.woId, qty: 1, reason: "" }), () => createPallet({ woId: a.woId, qty: 1, print: false, kind: "split" }), () => api.finishStep({ woId: a.woId }), () => api.deleteWo(a.woId), () => changeDueDate({ woId: a.woId, orderId: a.orderId, dueDate: due, reason: "בקשת לקוח", note: "" })]) {
    const r = (await call()) as R<unknown>;
    assert.equal(r.ok, false);
    assert.match(!r.ok ? r.error : "", /read-only/, "the engine refuses a locked trial plant");
  }
});
