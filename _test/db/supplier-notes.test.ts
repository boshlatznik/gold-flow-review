// תעודות משלוח אצל ספק חיצוני (בעלים 10.11): הספק סורק את השלטים שלו, שולח למשרד, המשרד מאשר, ומקור + העתק יוצאים אצלו.
// ונעילת הספק: רק התחנה שלו, בלי מחירים, בלי עבודות אחרות, ורק המדפסות שלו.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { jobInstructions } from "@/lib/mes/traits-api";
import { listFloorPrinters, printDocumentPages } from "@/lib/mes/printer-api";
import { canOpen } from "@/lib/mes/rules/roles";
import { logPartnerPrint, remindSupplierNotes } from "@/lib/mes/api/supplier-notes";
import { getSql } from "@/lib/db";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, `expected failure, got ok: ${JSON.stringify((r as { data: unknown }).data)?.slice(0, 200)}`);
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

/** מפעל, ספק עם מכונה באריזה ("אריזה אצל ספק"), משתמש של הספק עם המכונה, ומדפסת אצל הספק כמדפסת השילוט של המכונה */
async function setup() {
  const owner = `sn-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: "מפעל ספקים" }));
  const plantId = p.plantId;
  const partnerId = `part-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, 'קרטוני הצפון', 'supplier')`, [partnerId, plantId]);
  const machine = (await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ($1, $2, 'pack', 'קרטוני הצפון', $3) returning id`, [`${plantId}-sup`, plantId, partnerId]))[0] as { id: string };
  const printerId = `pr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into printers (id, plant_id, name, queue_name, partner_id) values ($1, $2, 'HP אצל הספק', $3, $4)`, [printerId, plantId, `remote:00000000-0000-0000-0000-000000000000:HP-${printerId}`, partnerId]);
  await raw(`insert into machine_printers (machine_id, kind, plant_id, printer_id) values ($1, 'sign', $2, $3)`, [machine.id, plantId, printerId]);
  const sup = `sn-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [sup, "ספק", `${sup}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, partner_id) values ($1, $2, 'אבי מהצפון', 'operator', $3)`, [sup, plantId, partnerId]);
  await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [sup, machine.id]);
  return { owner, plantId, partnerId, machineId: machine.id, printerId, sup };
}

/** פקע שנארזת על מכונה (של הספק או של המפעל), עם משטחים לממתין למשלוח */
async function job(machineId: string, o: { customer: string; item: string; qty: number; pallets: number[]; orderNo?: string; spec?: object }) {
  const jobNo = freshJobNo(300000, 60000);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: o.orderNo ?? `PO-${jobNo}`, customer: o.customer, itemCode: o.item, description: `קופסה ${o.item}`, qty: o.qty, gross: o.qty, dueDate: "2026-12-01" }));
  await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify({ pack: { perCarton: "100" } })]);
  if (o.spec) await raw(`update orders set spec = $2 where id = $1`, [orderId, JSON.stringify(o.spec)]);
  await raw(`insert into pack_weights (plant_id, item_code, carton_kg, per_carton, gsm, set_by) select plant_id, $2, 4, 100, 0, 'בדיקה' from orders where id = $1 on conflict do nothing`, [orderId, o.item]);
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: o.qty, gross: o.qty }));
  must(await api.saveRoute({ woId, centers: ["pack"] }));
  must(await api.releaseWork([woId]));
  must(await api.startSetup({ woId, machineId }));
  must(await api.startRun(woId));
  const subs: string[] = [];
  for (const q of o.pallets) subs.push(must(await createPallet({ woId, qty: q, print: false } as never)).destWoNo);
  return { jobNo, orderId, woId, subs };
}

const scan = (code: string) => api.scanPallet({ code, samePlace: false } as never) as Promise<R<api.ScanReply>>;

test("a supplier user: only its screens, refused by every other server action, sees only its own machine and printers", async () => {
  const s = await setup();
  const me = (await import("@/lib/mes/api/core")).loadMember;
  const member = (await me(s.sup))!;
  assert.equal(member.partnerId, s.partnerId);
  assert.equal(member.role, "operator");
  assert.deepEqual(member.machines.map((m) => m.id), [s.machineId], "only the supplier's machine");
  assert.equal(canOpen(member, "/ship-scan"), true);
  assert.equal(canOpen(member, "/station/abc"), true);
  assert.equal(canOpen(member, "/centers"), true);
  for (const path of ["/ship", "/lookup", "/floor", "/hash", "/manage", "/trace", "/tasks"]) assert.equal(canOpen(member, path), false, path);
  // מכונה של המפעל ששויכה לו בטעות — לא נכנסת
  await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [s.sup, `${s.plantId}-pack`]);
  assert.deepEqual((await me(s.sup))!.machines.map((m) => m.id), [s.machineId]);
  asUser(s.sup);
  fails(await api.listDeliveries({} as never), /לא פתוחה לספקים/);
  fails(await api.listPeople(), /לא פתוחה לספקים/);
  fails(await api.getJobCard({ data: "x" } as never) as R<unknown>, /לא פתוחה לספקים/);
  const printers = must(await listFloorPrinters());
  assert.deepEqual(printers.map((p) => p.id), [s.printerId], "only the supplier's printers");
  fails(await printDocumentPages({ printerId: `${s.plantId}-nothing`, pages: ["AAAA"], keep: true } as never), /רק במדפסות שלכם/);
});

test("the station for a supplier: its job opens without prices; a job that never passes there is refused; signs only on its jobs", async () => {
  const s = await setup();
  const own = await job(s.machineId, { customer: "לקוח א", item: "SUP-1", qty: 300, pallets: [], spec: { unitPrice: "1.85", discountPct: "5", paymentTerms: "שוטף + 30", internalNote: "סוד", material: "קרטון" } });
  // עבודה של לקוח אחר, בהדפסה בלבד: לא עוברת אצל הספק
  const { id: otherOrder } = must(await api.createOrder({ jobNo: "399991", orderNo: "PO-X", customer: "לקוח אחר", itemCode: "X-1", description: "x", qty: 100, gross: 100, dueDate: "2026-12-01" }));
  const { id: otherWo } = must(await api.advanceOrder({ orderId: otherOrder, qty: 100, gross: 100 }));
  must(await api.saveRoute({ woId: otherWo, centers: ["print"] }));
  must(await api.releaseWork([otherWo]));
  asUser(s.sup);
  const view = must(await api.getStation({ woId: own.woId, center: "pack" } as never)) as { wo: { spec: Record<string, string> } };
  assert.equal(view.wo.spec.unitPrice, "", "no price");
  assert.equal(view.wo.spec.discountPct, "");
  assert.equal(view.wo.spec.paymentTerms, "");
  assert.equal(view.wo.spec.internalNote, "");
  assert.equal(view.wo.spec.material, "קרטון", "the rest stays");
  fails(await api.getStation({ woId: otherWo, center: "print" } as never) as R<unknown>);
  fails(await jobInstructions(otherWo as never) as R<unknown>, /לא עוברת אצלכם/);
  fails(await createPallet({ woId: otherWo, qty: 10, print: false } as never) as R<unknown>, /לא עוברת אצלכם/);
  // השלט על העבודה שלו — כן
  const sign = must(await createPallet({ woId: own.woId, qty: 100, print: false } as never));
  assert.ok(sign.destWoNo);
});

test("scan, send to the office, lock, approve: the plant can't scan the supplier's pallet, the supplier can't issue, the office approves only after sending", async () => {
  const s = await setup();
  asUser(s.owner);
  const sup = await job(s.machineId, { customer: "מיכלי הצפון", item: "SN-1", qty: 500, pallets: [200, 200, 100], orderNo: "PO-SN" });
  const plantJob = await job(`${s.plantId}-pack`, { customer: "מיכלי הצפון", item: "PL-1", qty: 100, pallets: [100] });
  // מאז 16.11 גם המחסן שלנו סורק משטח שיצא אצל הספק ("כל מי שסורק במחסן") — הבדיקה הבאה. כאן הספק סורק את שלו
  asUser(s.sup);
  fails(await scan(plantJob.subs[0]!), /לא יצא אצלכם/);
  must(await scan(sup.subs[0]!));
  must(await scan(sup.subs[1]!));
  let draft = must(await api.getScanDrafts())[0]!;
  assert.equal(draft.pallets.length, 2);
  assert.equal(draft.sentAt, "");
  fails(await api.confirmScanDraft({ weights: {}, scanId: draft.id } as never), /מאשר המשרד/);
  // המשרד לא מאשר באמצע סריקה
  asUser(s.owner);
  fails(await api.issueDelivery({ id: draft.docId } as never) as R<unknown>, /הספק עוד סורק/);
  asUser(s.sup);
  draft = must(await api.sendScanToOffice({ scanId: draft.id } as never))[0]!;
  assert.ok(draft.sentAt, "sent");
  fails(await scan(sup.subs[2]!), /נשלחה למשרד/);
  fails(await api.removeScanPallet({ woId: draft.pallets[0]!.woId } as never), /נשלחה למשרד/);
  const task = (await raw(`select t.status, t.title from tasks t join ship_scans s on s.task_id = t.id where s.id = $1`, [draft.id]))[0] as { status: string; title: string };
  assert.equal(task.status, "todo");
  assert.match(task.title, /תעודה מספק לאישור/);
  // החזרה לעריכה → אפשר להוסיף, ושליחה שוב
  draft = must(await api.reopenScanDraft({ scanId: draft.id } as never))[0]!;
  assert.equal(draft.sentAt, "");
  must(await scan(sup.subs[2]!));
  draft = must(await api.sendScanToOffice({ scanId: draft.id } as never))[0]!;
  // המשרד רואה ומאשר
  asUser(s.owner);
  const pending = must(await api.supplierPending());
  assert.equal(pending.length, 1);
  assert.equal(pending[0]!.partner, "קרטוני הצפון");
  assert.equal(pending[0]!.pallets, 3);
  const before = must(await api.getDelivery(draft.docId));
  assert.equal(before.partner?.name, "קרטוני הצפון");
  assert.equal(before.partner?.printer?.id, s.printerId, "the supplier's sign printer");
  assert.equal(must(await api.issueDelivery({ id: draft.docId } as never) as R<unknown>), true);
  const doc = must(await api.getDelivery(draft.docId));
  assert.equal(doc.status, "issued");
  assert.equal(doc.printed, false, "printed only when the supplier's computer reports it");
  assert.equal(((await raw(`select partner_id from deliveries where id = $1`, [draft.docId]))[0] as { partner_id: string }).partner_id, s.partnerId);
  assert.equal(must(await api.supplierPending()).length, 0);
  const closed = (await raw(`select count(*)::int as n from tasks where title like 'תעודה מספק לאישור%' and status = 'done' and plant_id = $1`, [s.plantId]))[0] as { n: number };
  assert.equal(closed.n, 2, "both tasks closed: the reopened one and the approved one");
  // הדיווח מהמחשב של הספק: העתק לא נחשב, מקור — "הודפסה"
  const sql = await getSql();
  for (const mark of ["העתק", "מקור"]) {
    const jobId = crypto.randomUUID();
    await sql`insert into print_jobs (id, plant_id, printer_id, pallet_id, center_id, copies, status, detail, target, format, keep) values (${jobId}, ${s.plantId}, ${s.printerId}, ${draft.docId}, 'ship', 1, 'done', ${`תעודת משלוח · ${mark}`}, '', 'png-pages', true)`;
    await logPartnerPrint(jobId, true, "");
    assert.equal(must(await api.getDelivery(draft.docId)).printed, mark === "מקור", mark);
  }
  // הספק רואה "אושרה והודפסה", וחותם "נחתם פיזית"
  asUser(s.sup);
  const notes = must(await api.mySupplierNotes());
  assert.equal(notes[0]!.state, "printed");
  const signed = must(await api.supplierSignPaper({ id: draft.docId, signer: "משה מהמחסן" } as never));
  assert.match(signed.docNo, /M/);
  asUser(s.owner);
  const after = must(await api.getDelivery(draft.docId));
  assert.equal(after.status, "shipped");
  assert.match(after.podName, /נחתם פיזית · קרטוני הצפון/);
});

test("30 minutes without approval: one reminder task, once", async () => {
  const s = await setup();
  asUser(s.owner);
  const sup = await job(s.machineId, { customer: "תזכורות בע״מ", item: "RM-1", qty: 100, pallets: [100] });
  asUser(s.sup);
  must(await scan(sup.subs[0]!));
  const draft = must(await api.getScanDrafts())[0]!;
  must(await api.sendScanToOffice({ scanId: draft.id } as never));
  const sql = await getSql();
  assert.equal(await remindSupplierNotes(sql, s.plantId), 0, "not yet");
  await raw(`update ship_scans set sent_at = now() - interval '31 minutes' where id = $1`, [draft.id]);
  assert.equal(await remindSupplierNotes(sql, s.plantId), 1);
  assert.equal(await remindSupplierNotes(sql, s.plantId), 0, "once");
  const reminder = (await raw(`select count(*)::int as n from tasks where plant_id = $1 and title like 'תזכורת: קרטוני הצפון%'`, [s.plantId]))[0] as { n: number };
  assert.equal(reminder.n, 1);
});

test("the office issues a supplier's pallet (owner 16.11, 192378/1/1/8 and /11: the sign came out on the supplier's machine, the work was in the plant — \"צריך לאפשר להוציא תעודות משלוח מהמשרד\"): the owner, an admin manager, a production manager and a worker at ship — everyone who scans in the warehouse (\"כל מי שסורק במחסן\")", async () => {
  const s = await setup();
  asUser(s.owner);
  const sup = await job(s.machineId, { customer: "מיכלי הצפון", item: "SN-9", qty: 800, pallets: [200, 200, 200, 200], orderNo: "PO-SN9" });
  const added = must(await scan(sup.subs[0]!));
  assert.equal(added.kind, "added");
  const done = must(await api.confirmScanDraft({ weights: { "SN-9": 4 } } as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
  assert.equal(done.kind, "done");
  const admin = `sn-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [admin, "אדמין", `${admin}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'מנהלת משרד', 'manager', 'admin')`, [admin, s.plantId]);
  asUser(admin);
  assert.equal(must(await scan(sup.subs[1]!)).kind, "added", "an admin manager too");
  const prod = `sn-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [prod, "ייצור", `${prod}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'מנהל ייצור', 'manager', 'production')`, [prod, s.plantId]);
  asUser(prod);
  assert.equal(must(await scan(sup.subs[2]!)).kind, "added", "a production manager");
  const worker = `sn-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [worker, "מחסנאי", `${worker}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role) values ($1, $2, 'מחסנאי', 'operator')`, [worker, s.plantId]);
  const shipMachine = ((await raw(`select id from machines where plant_id = $1 and center_id = 'ship' limit 1`, [s.plantId]))[0] as { id: string }).id;
  await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [worker, shipMachine]);
  asUser(worker);
  assert.equal(must(await scan(sup.subs[3]!)).kind, "added", "a worker at ship");
});
