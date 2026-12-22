// דליפה חיה (23.11): משתמש של ספק (אמג'ד, ג.ר) ראה כל עבודה בשלב "ספק חיצוני", גם של ספק טז ושל המפעל — הסינון היה לפי שלב, לא לפי ספק.
// כאן שלב אחד ("אריזה") עם מכונות של שני ספקים ושל המפעל: כל ספק רואה ופותח רק עבודה שעבדו עליה במכונה שלו (או שמשטח שלה יצא ממנה);
// מנהל הייצור והבעלים רואים הכל; בשלב של ספק אחד בלבד (בלי שותפים) הכל כמו קודם.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { loadMember } from "@/lib/mes/api/core";
import { PARTNER_JOB } from "@/lib/mes/api/core";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, `expected failure, got ok: ${JSON.stringify((r as { data: unknown }).data)?.slice(0, 160)}`);
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

let seq = 0;
/** מספר פקע לבדיקה: אקראי כמו קודם, אבל לא אחד שהקובץ כבר לקח — שני מספרים אקראיים זהים באותו מפעל נדחו ("מספר הפקע כבר קיים במפעל", CI 25.11).
 *  לא מונה רץ: המערכת עצמה פותחת פקע במספר הבא אחרי הגבוה, ומונה רץ היה נופל עליו */
const usedJobNos = new Set<string>();
function freshJobNo(base: number, range: number): string {
  let no: string;
  do no = String(base + Math.floor(Math.random() * range) + ++seq);
  while (usedJobNos.has(no));
  usedJobNos.add(no);
  return no;
}
async function user(plantId: string, name: string, role: "operator" | "manager", extra: { partnerId?: string; roles?: string; machineId?: string } = {}) {
  const id = `ss-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, name, `${id}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, partner_id) values ($1, $2, $3, $4, $5, $6)`, [id, plantId, name, role, extra.roles ?? "", extra.partnerId ?? ""]);
  if (extra.machineId) await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [id, extra.machineId]);
  return id;
}

/** שלב אחד, שלוש מכונות: ספק א׳, ספק ב׳, והמפעל */
async function setup() {
  const owner = `ss-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "מפעל ספקים" })).plantId;
  const mk = async (name: string, partner: string | null) => {
    const pid = partner ? `part-${crypto.randomUUID().slice(0, 8)}` : "";
    if (partner) await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, $3, 'supplier')`, [pid, plantId, partner]);
    const id = `${plantId}-${name}`;
    await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ($1, $2, 'pack', $3, $4)`, [id, plantId, name, partner ? pid : ""]);
    return { id, partnerId: pid };
  };
  const a = await mk("אמג'ד", "ג.ר אריזות");
  const b = await mk("ספק טז", "חברת ספק טז");
  const home = { id: `${plantId}-pack`, partnerId: "" };
  const supA = await user(plantId, "אמג'ד", "operator", { partnerId: a.partnerId, machineId: a.id });
  const supB = await user(plantId, "משקם", "operator", { partnerId: b.partnerId, machineId: b.id });
  const prod = await user(plantId, "מנהל ייצור", "manager", { roles: "production" });
  const worker = await user(plantId, "עובד", "operator", { machineId: home.id });
  return { owner, plantId, a, b, home, supA, supB, prod, worker };
}

/** פקע באריזה שהתחילה במכונה, עם משטח קטן אחד (נשארת בתור) */
async function job(machineId: string, tag: string) {
  const jobNo = freshJobNo(500000, 60000);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${tag}-${jobNo}`, customer: `לקוח ${tag}`, itemCode: `IT-${tag}`, description: `קופסה ${tag}`, qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
  await raw(`update orders set spec = $2 where id = $1`, [orderId, JSON.stringify({ unitPrice: 4.5 })]);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["pack"] }));
  must(await api.releaseWork([woId]));
  if (machineId) {
    must(await api.startSetup({ woId, machineId }));
    must(await api.startRun(woId));
    must(await createPallet({ woId, qty: 300, print: false } as never));
  }
  return { woId, jobNo, orderId };
}

const queue = async (uid: string) => {
  asUser(uid);
  return must(await api.listQueue("pack")).map((r) => r.id);
};

test("the leak: each supplier sees only the jobs worked on its own machine; unrouted and in-house jobs are hidden from both; the production manager, the owner and the in-house operator see all", async () => {
  const s = await setup();
  asUser(s.owner);
  const ja = await job(s.a.id, "A");
  const jb = await job(s.b.id, "B");
  const jh = await job(s.home.id, "H");
  const ju = await job("", "U"); // arrived at the stage, nobody started it
  assert.deepEqual((await queue(s.supA)).sort(), [ja.woId]);
  assert.deepEqual((await queue(s.supB)).sort(), [jb.woId]);
  const all = [ja.woId, jb.woId, jh.woId, ju.woId].sort();
  assert.deepEqual((await queue(s.prod)).sort(), all, "production manager sees everything");
  assert.deepEqual((await queue(s.owner)).sort(), all, "the owner sees everything");
  assert.deepEqual((await queue(s.worker)).sort(), all, "an in-house operator is unchanged");
});

test("a supplier cannot open, start, report, scan or finish another party's job; its own job works, without prices", async () => {
  const s = await setup();
  asUser(s.owner);
  const ja = await job(s.a.id, "A");
  const jb = await job(s.b.id, "B");
  const jh = await job(s.home.id, "H");
  const ju = await job("", "U");
  asUser(s.supA);
  const own = must(await api.getStation({ woId: ja.woId, center: "pack" } as never)) as { wo: { spec: Record<string, unknown> } };
  assert.ok(!own.wo.spec.unitPrice, "prices stay hidden");
  for (const other of [jb, jh, ju]) {
    fails(await api.getStation({ woId: other.woId, center: "pack" } as never) as R<unknown>, new RegExp(PARTNER_JOB));
    fails(await api.startSetup({ woId: other.woId, machineId: s.a.id }), new RegExp(PARTNER_JOB));
    fails(await api.startRun(other.woId), new RegExp(PARTNER_JOB));
    fails(await api.setQty({ woId: other.woId, good: 1, scrap: 0 } as never), new RegExp(PARTNER_JOB));
    fails(await api.reportScrap({ woId: other.woId, qty: 1, reason: "x", closeRest: false } as never), new RegExp(PARTNER_JOB));
    fails(await api.clearRun(other.woId), new RegExp(PARTNER_JOB));
    fails(await api.finishStep({ woId: other.woId } as never), new RegExp(PARTNER_JOB));
  }
  // scanning a job code at its station: own found, the others do not exist
  const mine = must(await api.findScannedJob({ code: ja.jobNo, centerId: "pack" } as never));
  assert.equal(mine?.woId, ja.woId);
  for (const other of [jb, jh, ju]) {
    const res = await api.findScannedJob({ code: other.jobNo, centerId: "pack" } as never);
    assert.equal(res.ok ? res.data === null : /לא נמצא/.test(res.error), true, `scanned ${other.jobNo}: not found (null or "לא נמצא")`);
  }
  // the owner and the production manager open the supplier's jobs as before
  asUser(s.prod);
  must(await api.getStation({ woId: jb.woId, center: "pack" } as never));
  asUser(s.owner);
  must(await api.getStation({ woId: ja.woId, center: "pack" } as never));
});

test("a pallet that left a supplier's machine keeps belonging to it: supplier A scans its own pallet at waiting-to-ship, not B's, and learns nothing about B's", async () => {
  const s = await setup();
  asUser(s.owner);
  const ja = await job(s.a.id, "A");
  const jb = await job(s.b.id, "B");
  const palletOf = async (jobNo: string) => ((await raw(`select wo_no from work_orders where wo_no like $1 || '/%' order by wo_no limit 1`, [jobNo])) as { wo_no: string }[])[0]!.wo_no;
  const pa = await palletOf(ja.jobNo);
  const pb = await palletOf(jb.jobNo);
  asUser(s.supA);
  const mine = (await api.scanPallet({ code: pa, samePlace: false } as never)) as R<api.ScanReply>;
  assert.equal(mine.ok, true, mine.ok ? "" : mine.error);
  const theirs = (await api.scanPallet({ code: pb, samePlace: false } as never)) as R<api.ScanReply>;
  const err = fails(theirs);
  // the message names the pallet that was scanned (typed by the supplier); the job number is random per run and may hold "300" (530049, CI 26.11),
  // so the quantity is looked for in what is left once the scanned job's own number is taken out
  const scannedJob = /\d+/.exec(pb)![0];
  assert.match(err, new RegExp(scannedJob), "the message names the scanned job");
  assert.doesNotMatch(err.replaceAll(scannedJob, ""), /לקוח B|IT-B|300|PO-B/, "no customer, item, quantity or order number of the other supplier");
});

test("a stage with one party only is unchanged: the supplier sees its whole queue, started or not", async () => {
  const s = await setup();
  // 'glue': the plant's own machines are switched off and only supplier A is left there — nobody to leak to
  await raw(`update machines set active = false where plant_id = $1 and center_id = 'glue'`, [s.plantId]);
  await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ($1, $2, 'glue', 'הדבקה אצל הספק', $3)`, [`${s.plantId}-glue-sup`, s.plantId, s.a.partnerId]);
  await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [s.supA, `${s.plantId}-glue-sup`]);
  asUser(s.owner);
  const jobNo = freshJobNo(700000, 50000);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח הדבקה", itemCode: "IT-G", description: "קופסה", qty: 500, gross: 500, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 500, gross: 500 }));
  must(await api.saveRoute({ woId, centers: ["glue"] }));
  must(await api.releaseWork([woId]));
  asUser(s.supA);
  assert.deepEqual(must(await api.listQueue("glue")).map((r) => r.id), [woId], "unstarted, and shown: this stage has no other party");
  must(await api.getStation({ woId, center: "glue" } as never));
  // the shared stage ('pack') still hides what is not its own
  assert.deepEqual(must(await api.listQueue("pack")).map((r) => r.id), []);
});
