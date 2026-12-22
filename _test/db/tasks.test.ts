// משימות ותזכורות לפי תפקיד: מי רואה מה, "שלי", כלל "פקע נכנסה לתחנה", תזכורות (לפני היעד / הפקע בתחנה / עבר היעד),
// הודעה למי שיצר כשאחר משנה סטטוס, ותגים בגאנט.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql, control } from "@/lib/db";
import { resetBellSweep } from "@/lib/mes/api/tasks";
import * as api from "@/lib/mes/api";
import { addWorkdays, reminderDue, workdaysBefore } from "@/lib/mes/rules/tasks";
import { isBusinessDay } from "@/lib/mes/rules/business-days";
import { israelYmd } from "@/lib/mes/rules/dates";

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
  const uid = `tk-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  const userOf = async (name: string) => ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = $1 and m.plant_id = $2 order by m.created_at desc limit 1`, [name, p.plantId]))[0] as any).user_id as string;
  const manager = async (name: string, roles: string[]) => {
    asUser(uid);
    must(await api.createOperator({ name, email: `${name}-${crypto.randomUUID().slice(0, 5)}@t.test`, password: "12345678", role: "manager", roles: roles as never }));
    return userOf(name);
  };
  const worker = async (name: string, machine: string) => {
    asUser(uid);
    must(await api.createOperator({ name, username: `w${crypto.randomUUID().slice(0, 6)}`, password: "12345678", role: "operator", machineIds: [`${p.plantId}-${machine}`] }));
    return userOf(name);
  };
  const job = async (centers: string[]) => {
    asUser(uid);
    const jobNo = String(620000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח משימות", itemCode: `T-${jobNo}`, description: "קופסה", qty: 100, gross: 100, dueDate: "2026-12-01" }));
    const { id } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 }));
    must(await api.saveRoute({ woId: id, centers }));
    must(await api.releaseWork([id]));
    return { id, jobNo };
  };
  return { owner: uid, plantId: p.plantId, manager, worker, job };
}

test("who sees what: a manager sees every task (and 'mine' = his roles / him); a worker sees only tasks for his station or for him", async () => {
  const p = await plant("מפעל משימות");
  const prod = await p.manager("ייצור", ["production"]);
  const print = await p.manager("הדפסה", ["print"]);
  const sales = await p.manager("מכירות", ["sales"]);
  const dieWorker = await p.worker("עובד שטאנץ", "bobst");
  const printWorker = await p.worker("עובד הדפסה", "kba");
  asUser(p.owner);
  must(await api.saveTask({ title: "לבדוק את לוח הייצור", assigneeRole: "production" }));
  must(await api.saveTask({ title: "לסדר את המבלטים", assigneeRole: "center:die" }));
  must(await api.saveTask({ title: "פנטון לבדיקה", assigneeUserId: print }));
  const titles = (r: { rows: { title: string }[] }) => r.rows.map((x) => x.title).sort();
  asUser(prod);
  assert.deepEqual(titles(must(await api.listTasks({ scope: "mine" }))), ["לבדוק את לוח הייצור"]);
  assert.equal(must(await api.listTasks({ scope: "all" })).total, 3, "a manager sees everything");
  asUser(print);
  assert.deepEqual(titles(must(await api.listTasks({ scope: "mine" }))), ["פנטון לבדיקה"], "assigned to him personally");
  asUser(sales);
  assert.equal(must(await api.listTasks({ scope: "all" })).total, 3);
  asUser(dieWorker);
  assert.deepEqual(titles(must(await api.listTasks({ scope: "all" }))), ["לסדר את המבלטים"], "a worker — only his station");
  asUser(printWorker);
  assert.equal(must(await api.listTasks({ scope: "all" })).total, 0);
  fails(await api.saveTask({ title: "עובד יוצר", assigneeRole: "production" }), /מנהל/);
  asUser(p.owner);
  fails(await api.saveTask({ title: "בלי אחראי", assigneeRole: "" }), /אחראי/);
});

test("system rule: a job that enters a station creates one task for the role, due in workdays, with a reminder the day before — once per job", async () => {
  const p = await plant("מפעל כללים");
  const prod = await p.manager("ייצור כללים", ["production"]);
  asUser(p.owner);
  must(await api.saveTaskRule({ centerId: "die", title: "בדיקת מבלט · פקע {wo} · {customer}", assigneeRole: "production", dueWorkdays: 1, remindDaysBefore: 1 }));
  const atDie = await p.job(["die", "glue"]);
  const atPrint = await p.job(["print", "die"]);
  const sql = await getSql();
  assert.equal(await api.syncTaskRules(sql, p.plantId, true), 1, "only the job at the die station");
  assert.equal(await api.syncTaskRules(sql, p.plantId, true), 0, "once per job");
  asUser(prod);
  const mine = must(await api.listTasks({ scope: "mine" })).rows;
  assert.equal(mine.length, 1);
  const t = mine[0]!;
  assert.equal(t.title, `בדיקת מבלט · פקע ${atDie.jobNo} · לקוח משימות`);
  assert.deepEqual([t.woNo, t.centerId, t.fromRule, t.assigneeLabel], [atDie.jobNo, "die", true, "ייצור"]);
  // יעד: יום עבודה אחד. התזכורת יום עבודה לפני היעד — היום; בשישי / שבת / חג ביום העבודה הבא, אז היום עוד לא
  const today = israelYmd();
  const workday = isBusinessDay(new Date(`${today}T12:00:00`));
  assert.equal(t.dueDate, addWorkdays(today, 1, isBusinessDay));
  assert.equal(workdaysBefore(t.dueDate, 1, isBusinessDay), addWorkdays(today, 0, isBusinessDay), "the reminder day is the first workday from today");
  assert.equal(t.remind.due, workday, "reminded one workday before");
  assert.equal(must(await api.taskBadge()), workday ? 1 : 0, "the bell counts it");
  void atPrint;
});

test("status change by someone else notifies the creator (if asked); a worker can change only his own task; overdue is always a reminder", async () => {
  const p = await plant("מפעל סטטוס");
  const prod = await p.manager("ייצור סטטוס", ["production"]);
  const dieWorker = await p.worker("עובד שטאנץ סטטוס", "bobst");
  asUser(p.owner);
  const t = must(await api.saveTask({ title: "להזמין קרטונים", assigneeRole: "production", onStatusChange: true, dueDate: "2020-01-01" }));
  assert.deepEqual([t.remind.due, t.remind.why], [true, "עבר היעד"]);
  asUser(dieWorker);
  fails(await api.setTaskStatus({ id: t.id, status: "doing" }), /לא שלך/);
  asUser(prod);
  assert.equal(must(await api.setTaskStatus({ id: t.id, status: "doing" })).status, "doing");
  const notes = (await raw(`select text, source from reminders where user_id = $1 and plant_id = $2`, [p.owner, p.plantId])) as { text: string; source: string }[];
  assert.ok(notes.some((n) => n.text === 'המשימה "להזמין קרטונים" עברה ל"בעבודה"' && n.source === "משימות"), JSON.stringify(notes));
  const done = must(await api.setTaskStatus({ id: t.id, status: "done" }));
  assert.equal(done.remind.due, false, "done — no reminder");
  assert.ok(done.doneAt);
});

test("reminder when the job reaches a station: not before, yes once the job is there", async () => {
  const p = await plant("מפעל תזכורת תחנה");
  const j = await p.job(["print", "glue"]);
  asUser(p.owner);
  const t = must(await api.saveTask({ title: "להכין מדבקות", assigneeRole: "center:glue", woNo: j.jobNo, onEnterStation: "glue" }));
  assert.equal(t.remind.due, false, "the job is still at print");
  await raw(`update route_steps set status = 'done' where work_order_id = $1 and center_id = 'print'`, [j.id]);
  await raw(`update route_steps set status = 'active' where work_order_id = $1 and center_id = 'glue'`, [j.id]);
  const now = must(await api.listTasks({ woId: j.id })).rows[0]!;
  assert.deepEqual([now.woCenter, now.remind.due, now.remind.why], ["glue", true, "הפקע בתחנה"]);
  // תלות פשוטה
  const next = must(await api.saveTask({ title: "לארוז", assigneeRole: "center:pack", woNo: j.jobNo, dependsOn: t.id }));
  assert.deepEqual([next.dependsOn, next.dependsTitle], [t.id, "להכין מדבקות"]);
});

test("rule of thumb: reminderDue — days before in workdays, station, overdue, done", () => {
  const wd = isBusinessDay;
  assert.equal(reminderDue({ status: "todo", dueDate: "2026-10-15", woCenter: "" }, { remindDaysBefore: 1, onEnterStation: "" }, "2026-10-14", wd).due, true);
  assert.equal(reminderDue({ status: "todo", dueDate: "2026-10-15", woCenter: "" }, { remindDaysBefore: 1, onEnterStation: "" }, "2026-10-13", wd).due, false);
  // ראשון 18.10 — יום עבודה לפני הוא חמישי 15.10 (שישי ושבת לא)
  assert.equal(workdaysBefore("2026-10-18", 1, wd), "2026-10-15");
  assert.equal(reminderDue({ status: "done", dueDate: "2020-01-01", woCenter: "" }, null, "2026-10-14", wd).due, false);
});

test("rule of thumb: a job that enters a station on Friday / Saturday / a holiday — workdays count from the next workday, and so does the reminder", () => {
  const wd = isBusinessDay;
  // חמישי 22.10 + יום עבודה = ראשון 25.10; שישי 23.10 ושבת 24.10 נספרים מראשון — היעד שני 26.10
  assert.equal(addWorkdays("2026-10-22", 1, wd), "2026-10-25");
  assert.deepEqual(["2026-10-23", "2026-10-24"].map((d) => addWorkdays(d, 1, wd)), ["2026-10-26", "2026-10-26"]);
  // חול המועד סוכות (חמישי 1.10) — נספר מראשון 4.10
  assert.equal(addWorkdays("2026-10-01", 1, wd), "2026-10-05");
  // תזכורת יום עבודה לפני היעד: ראשון 25.10 — לא בשישי ולא בשבת
  const task = { status: "todo", dueDate: "2026-10-26", woCenter: "" };
  const rule = { remindDaysBefore: 1, onEnterStation: "" };
  assert.deepEqual(["2026-10-23", "2026-10-24", "2026-10-25"].map((d) => reminderDue(task, rule, d, wd).due), [false, false, true]);
});

test("the bell's maintenance sweeps run once a minute per plant, not on every screen (code review 13.12)", async () => {
  const uid = `bell-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "פעמון" } as never));
  resetBellSweep();
  const counted = async () => {
    let n = 0;
    control.onRows = () => {
      n += 1;
    };
    try {
      must(await api.taskBadge());
    } finally {
      control.onRows = undefined;
    }
    return n;
  };
  const first = await counted();
  const second = await counted();
  assert.ok(second < first, `the second bell within a minute sweeps nothing: ${first} then ${second} queries`);
  resetBellSweep();
  assert.ok((await counted()) > second, "after the minute, the sweeps run again");
});
