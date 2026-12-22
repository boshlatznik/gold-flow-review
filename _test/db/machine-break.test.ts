// שחרור מכונה בהפסקת צהריים ובסוף יום (בעלים 17.11: "לאחר שעה 5 תקפיץ הודעה לעובד האם לשחרר מכונה. אם לא עונה תוך זמן סביר תשחרר מכונה",
// "בזמן ארוחת הצהריים (איזור שעה 13:00) ... שחרר מכונה - ותציג שאלה האם להמשיך (או מתי ארוחת צהריים) אני רוצה לדייק את הזמנים").
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { answerBreak, plantLunch, sweepBreaks } from "@/lib/mes/api/machine-break";
import { dueBreak, learnedLunch, lunchFromText } from "@/lib/mes/rules/machine-break";
import { israelInstant } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const at = (ymd: string, hh: number, mm = 0) => israelInstant(ymd, hh * 60 + mm).getTime();
const iso = (ms: number) => new Date(ms).toISOString();
// רביעי 18.11.2026 — יום עבודה; שישי 20.11 — לא
const WED = "2026-11-18";
const FRI = "2026-11-20";

test("the rule: lunch at the learned time, once, only for a run that started before it and on a workday; end of day at 17:00, an hour more after 'continue'; a run left from an earlier day ends that day", () => {
  assert.equal(learnedLunch([]), 13 * 60, "too few answers: 13:00");
  assert.equal(learnedLunch([785, 790, 800, 600]), 790, "median of the answers in range (10:00 is ignored): 13:10");
  assert.equal(learnedLunch([781, 782, 784]), 780, "rounded to 5 minutes");
  assert.equal(lunchFromText("13:20"), 800);
  assert.equal(lunchFromText("09:00"), null, "out of the lunch range");

  const started = iso(at(WED, 8));
  const lunch = 13 * 60;
  assert.equal(dueBreak({ now: at(WED, 12, 59), startedAt: started, lunchMinute: lunch, answers: [] }), null);
  assert.deepEqual(dueBreak({ now: at(WED, 13, 5), startedAt: started, lunchMinute: lunch, answers: [] }), { kind: "lunch", askAt: at(WED, 13), deadline: at(WED, 13, 15) });
  assert.deepEqual(dueBreak({ now: at(WED, 13, 5), startedAt: started, lunchMinute: 13 * 60 + 20, answers: [] }), null, "the learned time moves the question");
  assert.equal(dueBreak({ now: at(WED, 13, 5), startedAt: started, lunchMinute: lunch, answers: [{ kind: "lunch", answer: "continue", at: iso(at(WED, 13, 2)) }] }), null, "answered: not again today");
  assert.equal(dueBreak({ now: at(WED, 14), startedAt: iso(at(WED, 13, 45)), lunchMinute: lunch, answers: [] }), null, "back from lunch: no lunch question");
  assert.deepEqual(dueBreak({ now: at(WED, 17, 1), startedAt: started, lunchMinute: lunch, answers: [{ kind: "lunch", answer: "continue", at: iso(at(WED, 13, 2)) }] }), { kind: "eod", askAt: at(WED, 17), deadline: at(WED, 17, 15) });
  const overtime = [{ kind: "eod" as const, answer: "continue" as const, at: iso(at(WED, 17, 2)) }];
  assert.equal(dueBreak({ now: at(WED, 17, 30), startedAt: started, lunchMinute: lunch, answers: overtime }), null, "overtime: quiet for an hour");
  assert.deepEqual(dueBreak({ now: at(WED, 18, 3), startedAt: started, lunchMinute: lunch, answers: overtime }), { kind: "eod", askAt: at(WED, 18, 2), deadline: at(WED, 18, 17) });
  assert.deepEqual(dueBreak({ now: at(WED, 18, 40), startedAt: iso(at(WED, 17, 30)), lunchMinute: lunch, answers: [] }), { kind: "eod", askAt: at(WED, 18, 30), deadline: at(WED, 18, 45) }, "a run opened after 17:00 is asked an hour later");
  assert.equal(dueBreak({ now: at(FRI, 13, 5), startedAt: iso(at(FRI, 8)), lunchMinute: lunch, answers: [] }), null, "Friday: no lunch question");
  assert.equal(dueBreak({ now: at(FRI, 17, 5), startedAt: iso(at(FRI, 8)), lunchMinute: lunch, answers: [] })?.kind, "eod", "but whoever works on Friday is asked at 17:00");
  assert.deepEqual(dueBreak({ now: at(WED, 7), startedAt: iso(at("2026-11-17", 10)), lunchMinute: lunch, answers: [] }), { kind: "eod", askAt: at("2026-11-17", 17), deadline: at("2026-11-17", 17, 15) }, "left open overnight: ends at yesterday's 17:00");
});

test("the server: no answer by 13:15 releases the machine with work recorded until 13:00, like a machine release (a machine status, not undone); the worker's answers teach the lunch time; 'release' and 'continue' from the screen", async () => {
  process.env.MACHINE_BREAKS = "on";
  const uid = `mb-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל הפסקות" }));
  const machine = (await raw(`select id from machines where plant_id = $1 and center_id = 'glue' limit 1`, [p.plantId]))[0] as { id: string };
  const openJob = async (jobNo: string) => {
    const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: "1", customer: "לקוח", itemCode: `MB-${jobNo}`, description: "בדיקה", qty: 1000, gross: 1000, dueDate: "2026-12-06" }));
    const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
    must(await api.saveRoute({ woId, centers: ["glue", "ship"] }));
    must(await api.releaseWork([woId]));
    await raw(`delete from runs where machine_id = $1 and phase in ('setup', 'run')`, [machine.id]);
    must(await api.startSetup({ woId, machineId: machine.id }));
    must(await api.startRun(woId));
    return woId;
  };
  const runOf = async (woId: string) => (await raw(`select id, phase, finished_at from runs where work_order_id = $1 order by started_at desc limit 1`, [woId]))[0] as { id: string; phase: string; finished_at: Date | null };

  // נפתחה ב־08:00 ביום רביעי; ב־13:10 עוד מחכים לתשובה, ב־13:20 משתחררת — הזמן נרשם עד 13:00
  const woId = await openJob("880001");
  await raw(`update runs set started_at = $2 where work_order_id = $1`, [woId, iso(at(WED, 8))]);
  assert.equal(await sweepBreaks(p.plantId, at(WED, 13, 10), true), 0, "still waiting for the answer");
  assert.equal((await runOf(woId)).phase, "run");
  assert.equal(await sweepBreaks(p.plantId, at(WED, 13, 20), true), 1);
  const run = await runOf(woId);
  assert.equal(run.phase, "cleared");
  assert.equal(new Date(run.finished_at!).getTime(), at(WED, 13), "work time ends when the question was asked, not when it was released");
  assert.equal(await sweepBreaks(p.plantId, at(WED, 13, 30), true), 0, "once");
  const move = must(await api.getJobCard(woId)).movements.find((m) => /שחרור אוטומטי — הפסקת צהריים/.test(m.summary))!;
  assert.match(move.summary, /אין תשובה תוך 15 דק׳ · נרשם עד 13:00/);
  // סטטוס מכונה לא מתבטל (בעלים 5.11): חוזרים לעבודה ב־SETUP / התחל ייצור
  assert.equal(move.canUndo, false);
  // לא נכנס ללימוד שעת ההפסקה: איש לא ענה
  assert.equal(await plantLunch(await (await import("@/lib/db")).getSql(), p.plantId, at(WED, 14)), 13 * 60);

  // שלושה ימים יצאו להפסקה ב־13:20 — השאלה זזה ל־13:20
  for (const day of ["2026-11-15", "2026-11-16", "2026-11-17"]) {
    await raw(`insert into machine_breaks (id, plant_id, run_id, machine_id, kind, answer, at) values ($1, $2, 'r', $3, 'lunch', 'release', $4)`, [crypto.randomUUID(), p.plantId, machine.id, iso(at(day, 13, 20))]);
  }
  assert.equal(await plantLunch(await (await import("@/lib/db")).getSql(), p.plantId, at(WED, 12)), 800);

  // מהמסך: ריצה שנשארה פתוחה מאתמול — "ממשיכים" דוחה בשעה, "כן" משחרר עכשיו
  const other = await openJob("880002");
  await raw(`update runs set started_at = now() - interval '30 hours' where work_order_id = $1 and phase = 'run'`, [other]);
  const otherRun = await runOf(other);
  assert.deepEqual(must(await answerBreak({ woId: other, runId: otherRun.id, answer: "continue", lunchAt: "" } as never)), { released: false, kind: "eod" });
  assert.deepEqual(must(await answerBreak({ woId: other, runId: otherRun.id, answer: "release", lunchAt: "" } as never)), { released: false, kind: null }, "just answered 'continue': no question for an hour");
  await raw(`update machine_breaks set at = now() - interval '2 hours' where run_id = $1`, [otherRun.id]);
  const res = must(await answerBreak({ woId: other, runId: otherRun.id, answer: "release", lunchAt: "" } as never));
  assert.deepEqual(res, { released: true, kind: "eod" });
  const released = await runOf(other);
  assert.equal(released.phase, "cleared");
  assert.ok(Date.now() - new Date(released.finished_at!).getTime() < 60_000, "released by the answer: until now");
  const summary = must(await api.getJobCard(other)).movements.map((m) => m.summary);
  assert.ok(summary.some((s) => s === "שחרור מכונה — סוף יום (תשובת העובד)"), summary.join(" | "));
});
