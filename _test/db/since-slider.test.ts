// "ממתי בעבודה" (בעלים 4.11.2026: "יהיה slider שישלוט על הזמנים זה יתן עד שעתיים לפני עד עכשיו. המשתמש שמחובר יהיה ה default"):
// הסליידר (rules/station-print), השעון שממשיך ללכת כשהחלון פתוח, ומה שנרשם בקצה הטווח: ריצה, שם העובד, סטטיסטיקה וביטול.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as control from "@/lib/mes/control-api";
import { jobFlow } from "@/lib/mes/api/flow";
import { SINCE_BACK_DEFAULT, SINCE_BACK_MAX, SINCE_STEP, asksSinceWhen, sinceAt, sinceBack, sinceHeld, sinceProblem, sinceSlider } from "@/lib/mes/rules/station-print";
import { giveDots } from "./die-helper.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const MIN = 60_000;
const NOW = Date.parse("2026-11-04T10:09:40Z");

test("the slider runs from two hours back to now in 5-minute stops; both ends are times the server accepts", () => {
  assert.equal(SINCE_BACK_MAX, 120);
  assert.equal(SINCE_STEP, 5);
  assert.equal(SINCE_BACK_MAX % SINCE_STEP, 0, "the last stop is exactly the two hours");
  assert.equal(sinceProblem(new Date(sinceAt(SINCE_BACK_MAX, NOW)), new Date(NOW)), "", "two hours back fits the server's 24 hours");
  assert.equal(sinceProblem(new Date(sinceAt(0, NOW)), new Date(NOW)), "", "now is not in the future");
  assert.equal(sinceSlider(sinceAt(SINCE_BACK_MAX, NOW), NOW), 0, "two hours back is the slider's minimum");
  assert.equal(sinceSlider(sinceAt(0, NOW), NOW), SINCE_BACK_MAX, "now is the slider's maximum");
});

test("the default stays one hour back, in the middle of the slider", () => {
  assert.equal(SINCE_BACK_DEFAULT, 60);
  assert.equal(sinceBack(sinceAt(SINCE_BACK_DEFAULT, NOW), NOW), 60);
  assert.equal(sinceSlider(sinceAt(SINCE_BACK_DEFAULT, NOW), NOW), 60);
});

test("a chosen time is exact to the minute, so what the window shows is what is saved; moving the thumb gives the stop it is on", () => {
  const at = sinceAt(35, NOW);
  assert.equal(at % MIN, 0, "no seconds");
  assert.equal(new Date(at).toISOString(), "2026-11-04T09:34:00.000Z");
  assert.equal(sinceBack(at, NOW), 35);
  assert.equal(sinceSlider(at, NOW), SINCE_BACK_MAX - 35);
  assert.equal(sinceBack(sinceAt(0, NOW), NOW), 0, "now reads as now, not as a minute ago");
});

test("a window left open: the chosen time stays and the thumb drifts towards two hours; past that it stops at the end; never in the future", () => {
  const at = sinceAt(60, NOW);
  // חצי שעה אחר כך: השעה שנבחרה לא זזה, והיא כבר 90 דקות אחורה
  const later = NOW + 30 * MIN;
  assert.equal(sinceHeld(at, later), at, "still what the worker chose");
  assert.equal(sinceBack(at, later), 90);
  assert.equal(sinceSlider(at, later), SINCE_BACK_MAX - 90);
  // בין העצירות הסמן על העצירה הקרובה
  assert.equal(sinceSlider(at, NOW + 2 * MIN), SINCE_BACK_MAX - 60);
  assert.equal(sinceSlider(at, NOW + 3 * MIN), SINCE_BACK_MAX - 65);
  // עברו שעתיים: נעצר בקצה, וזו שוב שעה שהשרת מקבל
  const past = NOW + 90 * MIN;
  const held = sinceHeld(at, past);
  assert.equal(held, sinceAt(SINCE_BACK_MAX, past));
  assert.equal(sinceBack(held, past), SINCE_BACK_MAX);
  assert.equal(sinceSlider(held, past), 0);
  assert.equal(sinceProblem(new Date(held), new Date(past)), "");
  // השעון של המכשיר חזר אחורה: לא בעתיד
  const earlier = at - 5 * MIN;
  assert.equal(sinceHeld(at, earlier), earlier);
  assert.equal(sinceProblem(new Date(sinceHeld(at, earlier)), new Date(earlier)), "");
  assert.equal(sinceSlider(sinceHeld(at, earlier), earlier), SINCE_BACK_MAX);
});

test("two hours back as the server records it: the run, the manager's own name with no worker note, the statistics; a setup is a machine status and is not undone", async () => {
  const uid = `since-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל בדיקה", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל ממתי בעבודה" }));
  const jobNo = String(960000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח בדיקה", itemCode: `IT-${jobNo}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["glue", "pack"] }));
  must(await api.releaseWork([woId]));
  const machineId = `${p.plantId}-glue`;

  const at = sinceAt(SINCE_BACK_MAX, Date.now());
  must(await api.startSetup({ woId, machineId, since: new Date(at).toISOString(), operatorId: "" }));
  const run = (await raw(`select started_at, operator_id, phase from runs where work_order_id = $1`, [woId]))[0] as { started_at: string; operator_id: string; phase: string };
  assert.equal(new Date(run.started_at).getTime(), at, "the time on the slider is the time on the run");
  assert.equal(run.operator_id, uid, "the signed-in manager is the worker on the run");
  let view = must(await api.getWo(woId));
  assert.equal(asksSinceWhen("glue", Boolean(view.activeRun)), false, "from here the times are reported: printing does not ask again");
  const setup = async () => must(await api.getInquiry(woId)).movements.find((m) => m.kind === "setup" && !m.undoneAt)!;
  assert.match((await setup()).summary, /דווח בהדפסה: בעבודה מ־/);
  assert.doesNotMatch((await setup()).summary, /ללא עובד|העובד:/, "himself: no note about another worker");
  // SETUP הוא סטטוס מכונה ואינו מתבטל, גם כשדווח אחורה בזמן (CTO 25.11, #s6r9op: הסירוב מכוון; אין כלל בעלים אחר).
  // מבטלים משטחים ומעברים בין שלבים; ריצה שנפתחה בטעות נסגרת ב"שחרור מכונה"
  assert.equal((await setup()).canUndo, false, "a machine status has no undo button");
  const refused = await api.undoMovement({ id: (await setup()).id, reason: "בדיקה" });
  assert.equal(refused.ok, false, "the server refuses it too");
  if (!refused.ok) assert.match(refused.error, /סטטוס מכונה, אין מה לבטל/);
  view = must(await api.getWo(woId));
  assert.ok(view.activeRun, "the run stays open");

  // הסטטיסטיקה: כל השעתיים נספרות לעובד, והריצה נסגרת בלי שהשעה זזה
  must(await api.startRun(woId));
  must(await api.finishStep({ woId }));
  const board = must(await control.loadControl("today"));
  const me = board.people.operators.find((o) => o.name === p.displayName);
  assert.ok(me, `the manager is in the people statistics: ${JSON.stringify(board.people.operators)}`);
  assert.equal(me.medianH, 2, "two hours");
});

/** גיליון שסיים הדפסה (לפני printBack דקות) ושטאנץ (לפני dieBack), והבן שלו עומד בהדבקה */
async function childAtGlue(printBack: number, dieBack: number) {
  const uid = `since-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל בדיקה", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל גיליון ממתי" }));
  const order = async (item: string) => {
    const n = String(960000 + Math.floor(Math.random() * 9999));
    return must(await api.createOrder({ jobNo: n, orderNo: `PO-${n}`, customer: "לקוח", itemCode: `${item}-${n}`, description: `מוצר ${item}`, qty: 1000, gross: 1000, dueDate: "2036-12-01" })).id;
  };
  const combo = must(await api.mergeOrders({ name: "קומבו", parts: [{ orderId: await order("A"), qty: 1000, ups: 1 }, { orderId: await order("B"), qty: 1000, ups: 1 }] }));
  const detail = must(await api.getWo(combo.id));
  must(await api.saveRoute({ woId: combo.id, centers: ["print", "die"], parts: detail.parts.map((part) => ({ id: part.id, after: ["glue"] })) }));
  must(await api.releaseWork([combo.id]));
  must(await api.startSetup({ woId: combo.id, machineId: `${p.plantId}-kba` }));
  must(await api.startRun(combo.id));
  must(await api.finishStep({ woId: combo.id }));
  await giveDots();
  must(await api.startSetup({ woId: combo.id, machineId: `${p.plantId}-bobst` }));
  must(await api.startRun(combo.id));
  must(await api.finishStep({ woId: combo.id }));
  const startedBack = (center: string, minutes: number) =>
    raw(`update runs r set started_at = $3 from route_steps s where s.id = r.step_id and r.work_order_id = $1 and s.center_id = $2`, [combo.id, center, minutesBack(minutes)]);
  await startedBack("print", printBack);
  await startedBack("die", dieBack);
  const child = (await raw(`select w.id, w.wo_no from wo_parts p join work_orders w on w.id = p.child_wo_id where p.parent_wo_id = $1 limit 1`, [combo.id]))[0] as { id: string; wo_no: string };
  return { child, glue: `${p.plantId}-glue` };
}
const minutesBack = (minutes: number) => new Date(Date.now() - minutes * MIN).toISOString();
/** התחנות של הגיליון והבן במסלול (ה־QR על כל משטח ומיכל), כל תחנה עם מספר הריצות שלה */
const flowShape = async (woNo: string) =>
  must(await jobFlow({ code: woNo, box: "" })).nodes.slice(0, 4).map((n) => (n.type === "step" ? `${n.step.centerId}:${n.step.runs.length}` : n.hop.kind));

test("a combination child whose first report is dated back past the die keeps the die in its flow: the sheet is cut where it finished, not at the child's first run", async () => {
  // הדפסה לפני 90 דקות, שטאנץ לפני 20, והבן בהדבקה מקבל את ברירת המחדל: שעה אחורה
  const { child, glue } = await childAtGlue(90, 20);
  assert.deepEqual(await flowShape(child.wo_no), ["print:1", "die:1", "combo", "glue:0"], "before the child's first report: all of the sheet");
  must(await api.startSetup({ woId: child.id, machineId: glue, since: minutesBack(60), operatorId: "" }));
  assert.deepEqual(await flowShape(child.wo_no), ["print:1", "die:1", "combo", "glue:1"]);
});

test("a combination child whose first report is dated back past the whole sheet keeps the sheet's runs in its flow, with their machines and workers", async () => {
  // הדפסה לפני 40 דקות, שטאנץ לפני 20, והבן שעה אחורה: לפני שהגיליון בכלל התחיל
  const { child, glue } = await childAtGlue(40, 20);
  must(await api.startSetup({ woId: child.id, machineId: glue, since: minutesBack(60), operatorId: "" }));
  assert.deepEqual(await flowShape(child.wo_no), ["print:1", "die:1", "combo", "glue:1"]);
});
