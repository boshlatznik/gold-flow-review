// עבודה אצל ספקים (הבעלים 9.12.2026): הזמנת עבודה אחת לכל פקע וספק — שורה לכל שלב "אצל ספק", עם ההוראות של השלב מהפקע.
// טיוטה שמתעדכנת, אישור נועל, שינוי אחרי אישור = "שינוי בהזמנה", שלב שכבר לא אצל הספק מבטל. מודול ext_po; שום דבר לא נשלח לבד.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as mods from "@/modules/api";
import * as ext from "@/modules/ext_po/api";
import { saveTraits } from "@/lib/mes/traits-api";
import { saveTraitFields } from "@/lib/mes/api/trait-fields";
import { jobOrderPdf } from "@/modules/ext_po/server/job-po.server";
import { fakeGmailOut, resetGmailOut } from "./gmail-out.ts";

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

async function member(plantId: string, name: string, role: "operator" | "manager", extra: { roles?: string; partnerId?: string; machineId?: string } = {}) {
  const id = `ej-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, name, `${id}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, partner_id) values ($1, $2, $3, $4, $5, $6)`, [id, plantId, name, role, extra.roles ?? "", extra.partnerId ?? ""]);
  if (extra.machineId) await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [id, extra.machineId]);
  return id;
}

let seq = 0;
/** מפעל עם שלושה שלבים "אצל ספק": הקמה וליטוש אצל ספק א׳, ריקוע אצל ספק ב׳ */
async function setup(opts: { module?: boolean } = {}) {
  const owner = `ej-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "מפעל עם ספקים" })).plantId;
  if (opts.module !== false) must(await mods.setModule({ id: "ext_po", enabled: true }));
  const stage = async (name: string) => {
    const id = must(await api.createStage({ name, column: 1 })).id;
    must(await api.updateStage({ id, outsource: true } as never));
    return id;
  };
  const s1 = await stage("הקמה");
  const s2 = await stage("ליטוש");
  const s3 = await stage("ריקוע");
  const partner = async (name: string) => {
    const id = `part-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, $3, 'supplier')`, [id, plantId, name]);
    return id;
  };
  const pa = await partner("ספק א");
  const pb = await partner("ספק ב");
  const machine = async (center: string, name: string, p: string) => {
    const id = `${plantId}-${name}`;
    await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ($1, $2, $3, $4, $5)`, [id, plantId, center, name, p]);
    return id;
  };
  const ma1 = await machine(s1, "מכונת א1", pa);
  await machine(s2, "מכונת א2", pa);
  await machine(s3, "מכונת ב", pb);
  // שדות המאפיינים של ההקמה (במפעל): סוג, מיקום, הערות — ההערות בסוף גם כשהן לא אחרונות ברשימה
  must(
    await saveTraitFields({
      centerId: s1,
      fields: [
        { key: "note", label: "הערות מיוחדות", control: "text" },
        { key: "kind", label: "סוג הקמה", control: "text" },
        { key: "glue", label: "דבק", control: "text" },
      ],
    } as never),
  );
  must(await saveTraitFields({ centerId: s3, fields: [{ key: "depth", label: "עומק ריקוע", control: "text" }, { key: "block", label: "גלופה", control: "text" }] } as never));
  const admin = await member(plantId, "מנהלת אדמיניסטרציה", "manager", { roles: "admin" });
  const prod = await member(plantId, "מנהל ייצור", "manager", { roles: "production" });
  const worker = await member(plantId, "עובד", "operator");
  const supA = await member(plantId, "משתמש ספק א", "operator", { partnerId: pa, machineId: ma1 });
  return { owner, plantId, s1, s2, s3, pa, pb, admin, prod, worker, supA };
}
type S = Awaited<ReturnType<typeof setup>>;

/** פקע: הדפסה → הקמה → ליטוש → ריקוע → משלוח. תכונות של ההקמה והריקוע נשמרות לפני השחרור */
async function job(s: S, opts: { release?: boolean } = {}) {
  asUser(s.owner);
  const jobNo = String(720000 + Math.floor(Math.random() * 50000) + ++seq);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: `לקוח סודי ${jobNo}`, itemCode: `IT-${jobNo}`, description: "קופסה מודפסת", qty: 1000, gross: 1000, dueDate: "2026-12-30" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["print", s.s1, s.s2, s.s3, "ship"] }));
  must(await saveTraits({ woId, centerId: s.s1, values: { kind: "ידנית", glue: "", note: "לבדוק כל ארגז" } } as never));
  must(await saveTraits({ woId, centerId: s.s3, values: { depth: "0.5 מ״מ", block: "G-77" } } as never));
  if (opts.release !== false) must(await api.releaseWork([woId]));
  return { woId, orderId, jobNo };
}

const orders = async (plantId: string, woId: string) =>
  (await raw(
    `select e.id, e.partner_id, e.status, o.status as po_status, o.auto, o.number, o.note, o.supplier_name from ext_job_orders e join purchase_orders o on o.id = e.order_id where e.plant_id = $1 and e.wo_id = $2 order by o.supplier_name, e.created_at`,
    [plantId, woId],
  )) as { id: string; partner_id: string; status: string; po_status: string; auto: string; number: number | null; note: string; supplier_name: string }[];
const linesOf = async (id: string) =>
  (await raw(`select l.line_no, l.item_key, l.item_name, l.details, l.qty::float as qty, l.unit from purchase_lines l join ext_job_orders e on e.order_id = l.order_id where e.id = $1 order by l.line_no`, [id])) as {
    line_no: number;
    item_key: string;
    item_name: string;
    details: string;
    qty: number;
    unit: string;
  }[];

async function defaults(s: S) {
  asUser(s.prod);
  must(await ext.extSetStageSupplier({ centerId: s.s1, partnerId: s.pa } as never));
  must(await ext.extSetStageSupplier({ centerId: s.s2, partnerId: s.pa } as never));
  must(await ext.extSetStageSupplier({ centerId: s.s3, partnerId: s.pb } as never));
}

test("release: two stages at one supplier = ONE order with two lines in route order and the stage's instructions; another supplier = a second order; nothing approved, no customer name", async () => {
  const s = await setup();
  await defaults(s);
  const j = await job(s);
  const o = await orders(s.plantId, j.woId);
  assert.deepEqual(o.map((x) => [x.supplier_name, x.status, x.po_status, x.auto, x.number]), [["ספק א", "draft", "draft", "ext-job", null], ["ספק ב", "draft", "draft", "ext-job", null]]);
  const a = await linesOf(o[0]!.id);
  assert.deepEqual(a.map((l) => [l.line_no, l.item_key, l.item_name, l.qty, l.unit]), [[1, "שלב 2", "הקמה", 1000, "יח"], [2, "שלב 3", "ליטוש", 1000, "יח"]]);
  assert.equal(a[0]!.details, "סוג הקמה: ידנית · הערות מיוחדות: לבדוק כל ארגז", "only filled fields, the plant's labels, notes last");
  assert.equal(a[1]!.details, "", "a stage with nothing filled has no instructions");
  const b = await linesOf(o[1]!.id);
  assert.deepEqual(b.map((l) => [l.item_key, l.item_name, l.details]), [["שלב 4", "ריקוע", "עומק ריקוע: 0.5 מ״מ · גלופה: G-77"]]);
  // הכותרת: פקע, מוצר, נדרש עד, לאן חוזר — בלי שם הלקוח
  assert.match(o[0]!.note, new RegExp(`פקע ${j.jobNo}`));
  assert.match(o[0]!.note, /IT-\d+ · קופסה מודפסת/);
  const due = ((await raw(`select to_char(coalesce(w.due_date, o.due_date), 'DD/MM/YYYY') as d from work_orders w join orders o on o.id = w.order_id where w.id = $1`, [j.woId]))[0] as { d: string }).d;
  assert.ok(o[0]!.note.includes(`נדרש עד: ${due}`), "required by = the job's delivery date (no lead time recorded for the stages after)");
  assert.match(o[0]!.note, /אחרי העבודה: חוזר למפעל/);
  assert.match(o[1]!.note, /אחרי העבודה: ישר ללקוח/, "the last supplier stage is followed by shipping");
  assert.match(o[0]!.note, /מגיע: יחידות אחרי הדפסה/);
  assert.ok(!o.some((x) => x.note.includes("לקוח סודי")), "our customer's name is not on a supplier order");
  // ההזמנות מופיעות ברשימה, ולא נשלח כלום
  asUser(s.admin);
  const list = must(await ext.extJobOrders({} as never));
  assert.equal(list.length, 2);
  assert.ok(list.every((x) => !x.sent && x.status === "draft"));
  // השורה של רכש חלק 7 (טיוטה לפי ספק) לא נפתחת במקביל
  assert.equal(((await raw(`select count(*)::int as n from purchase_orders where plant_id = $1 and auto = 'subcontract'`, [s.plantId]))[0] as { n: number }).n, 0);
  // לפני השחרור אין הזמנה
  const draftJob = await job(s, { release: false });
  assert.equal((await orders(s.plantId, draftJob.woId)).length, 0);
});

test("the draft follows the job: quantity and instructions update it in place; approval locks it; a change after approval is a 'שינוי בהזמנה' note and a task, not an edit", async () => {
  const s = await setup();
  await defaults(s);
  const j = await job(s);
  const a = (await orders(s.plantId, j.woId))[0]!;
  // כמות
  await raw(`update work_orders set qty = 1500 where id = $1`, [j.woId]);
  asUser(s.prod);
  must(await ext.extJobOrders({ woId: j.woId } as never));
  assert.deepEqual((await linesOf(a.id)).map((l) => l.qty), [1500, 1500]);
  // הוראות
  asUser(s.owner);
  must(await saveTraits({ woId: j.woId, centerId: s.s1, values: { kind: "מכונה", glue: "חם", note: "לבדוק כל ארגז" } } as never));
  assert.equal((await linesOf(a.id))[0]!.details, "סוג הקמה: מכונה · דבק: חם · הערות מיוחדות: לבדוק כל ארגז");
  assert.equal((await orders(s.plantId, j.woId))[0]!.id, a.id, "the same order, updated in place");
  // אישור: מנהל ייצור לא מאשר, אדמיניסטרציה כן — מספר מהמונה של הרכש
  asUser(s.prod);
  fails(await ext.extJobApprove({ id: a.id } as never), /בעלים או אדמיניסטרציה/);
  asUser(s.admin);
  const { number } = must(await ext.extJobApprove({ id: a.id } as never));
  assert.match(String(number), /^\d{2}2\d{5}$/);
  fails(await ext.extJobApprove({ id: a.id } as never), /כבר אושרה/);
  const locked = await linesOf(a.id);
  // שינוי אחרי אישור: השורות נשארות, נרשמת הערה ומשימה
  asUser(s.owner);
  must(await saveTraits({ woId: j.woId, centerId: s.s1, values: { kind: "ידנית", glue: "חם", note: "לבדוק כל ארגז" } } as never));
  await raw(`update work_orders set qty = 1800 where id = $1`, [j.woId]);
  asUser(s.admin);
  const view = must(await ext.extJobOrder(a.id as never));
  assert.deepEqual(await linesOf(a.id), locked, "approved numbers and lines are locked");
  assert.equal(view.status, "approved");
  assert.ok(view.revisions.length >= 1);
  assert.match(view.revisions.at(-1)!.text, /כמות 1,500 → 1,800/);
  assert.match(view.revisions.map((r) => r.text).join(" | "), /הוראות עודכנו/);
  assert.equal(((await raw(`select status from tasks where id = $1`, [`ext-po-rev-${a.id}`]))[0] as { status: string }).status, "todo");
  // אותו מצב שוב — לא עוד הערה
  const n = view.revisions.length;
  must(await ext.extJobOrder(a.id as never));
  assert.equal(must(await ext.extJobOrder(a.id as never)).revisions.length, n);
  // PDF של ההזמנה המאושרת
  const { pdf } = await jobOrderPdf(await getSql(), s.plantId, a.id);
  assert.equal(Buffer.from(pdf.slice(0, 4)).toString(), "%PDF");
  must(await ext.extJobAck({ id: a.id } as never));
  assert.equal(((await raw(`select status from tasks where id = $1`, [`ext-po-rev-${a.id}`]))[0] as { status: string }).status, "done");
});

test("un-outsourcing: the job does a stage in-house → that supplier's draft is cancelled; an approved order gets a cancel note instead; a stage moved to another supplier opens that supplier's order", async () => {
  const s = await setup();
  await defaults(s);
  const j = await job(s);
  const [a, b] = await orders(s.plantId, j.woId);
  // ריקוע במפעל בפקע הזו
  asUser(s.prod);
  must(await ext.extSetJobSupplier({ woId: j.woId, centerId: s.s3, partnerId: "" } as never));
  const after = await orders(s.plantId, j.woId);
  assert.deepEqual(after.map((x) => [x.supplier_name, x.status, x.po_status]), [["ספק א", "draft", "draft"], ["ספק ב", "cancelled", "cancelled"]]);
  assert.equal(after[1]!.id, b!.id);
  // ליטוש עובר לספק ב׳: ספק א׳ נשאר עם שורה אחת, ספק ב׳ מקבל הזמנה חדשה
  must(await ext.extSetJobSupplier({ woId: j.woId, centerId: s.s2, partnerId: s.pb } as never));
  const now = (await orders(s.plantId, j.woId)).filter((x) => x.status !== "cancelled");
  assert.deepEqual(now.map((x) => x.supplier_name), ["ספק א", "ספק ב"]);
  assert.deepEqual((await linesOf(now[0]!.id)).map((l) => l.item_name), ["הקמה"]);
  assert.deepEqual((await linesOf(now[1]!.id)).map((l) => l.item_name), ["ליטוש"]);
  assert.notEqual(now[1]!.id, b!.id, "a new order, not the cancelled one");
  // הזמנה שאושרה ואז השלב חוזר למפעל: לא מתבטלת לבד — הערה לבטל מול הספק
  asUser(s.admin);
  must(await ext.extJobApprove({ id: a!.id } as never));
  asUser(s.prod);
  must(await ext.extSetJobSupplier({ woId: j.woId, centerId: s.s1, partnerId: "" } as never));
  const v = must(await ext.extJobOrder(a!.id as never));
  assert.equal(v.status, "approved");
  assert.match(v.revisions.at(-1)!.text, /לבטל את ההזמנה מול הספק/);
  // ביטול ידני — צריך סיבה; בעלים / אדמיניסטרציה בלבד
  fails(await ext.extJobCancel({ id: a!.id, reason: "x" } as never), /בעלים או אדמיניסטרציה/);
  asUser(s.admin);
  fails(await ext.extJobCancel({ id: a!.id, reason: "" } as never), /סיבה/);
  must(await ext.extJobCancel({ id: a!.id, reason: "השלב חזר למפעל" } as never));
  assert.equal(must(await ext.extJobOrder(a!.id as never)).status, "cancelled");
  // הפקע בוטלה: הטיוטה שנשארה מתבטלת
  await raw(`update orders set cancelled_at = now() where id = $1`, [j.orderId]);
  must(await ext.extJobOrders({ woId: j.woId } as never));
  assert.ok((await orders(s.plantId, j.woId)).every((x) => x.status === "cancelled"));
});

test("send: only after approval and only by a person — mail needs the owner's switch and an address; the supplier's users see it in their portal; never automatic", async () => {
  const s = await setup();
  await defaults(s);
  const j = await job(s);
  const a = (await orders(s.plantId, j.woId))[0]!;
  const sent: { mail?: { to: string[]; subject: string; attachments?: unknown[] } }[] = [];
  await fakeGmailOut(s.plantId, sent as never);
  try {
    asUser(s.admin);
    fails(await ext.extJobSend({ id: a.id, emails: "supplier@example.test", portal: false } as never), /רק אחרי אישור/);
    must(await ext.extJobApprove({ id: a.id } as never));
    assert.equal(sent.length, 0, "approval sends nothing");
    fails(await ext.extJobSend({ id: a.id, emails: "supplier@example.test", portal: false } as never), /כבויה/);
    // מתג המייל — בעלים בלבד
    fails(await ext.extSaveSettings({ showCustomer: false, mailOn: true } as never), /בעלים בלבד/);
    asUser(s.owner);
    must(await ext.extSaveSettings({ showCustomer: false, mailOn: true } as never));
    asUser(s.admin);
    // פורטל: לספק א׳ יש משתמש
    asUser(s.supA);
    assert.deepEqual(must(await ext.extSupplierOrders()), [], "not in the portal before it is sent");
    asUser(s.admin);
    const r = must(await ext.extJobSend({ id: a.id, emails: "supplier@example.test", portal: true } as never));
    assert.deepEqual(r, { to: ["supplier@example.test"], portal: true });
    assert.equal(sent.length, 1);
    assert.match(sent[0]!.mail!.subject, /הזמנת רכש/);
    assert.equal(sent[0]!.mail!.attachments?.length, 1);
    asUser(s.supA);
    const portal = must(await ext.extSupplierOrders());
    assert.deepEqual(portal.map((o) => o.id), [a.id]);
    assert.equal(portal[0]!.emails, "", "the supplier does not see our address book");
    const pdf = must(await ext.extJobPdf(a.id as never));
    assert.ok(pdf.base64.length > 100);
    // ההזמנה של ספק ב׳ — לא בפורטל של ספק א׳
    const b = (await orders(s.plantId, j.woId))[1]!;
    fails(await ext.extJobPdf(b.id as never), /לא נמצאה/);
  } finally {
    resetGmailOut();
  }
});

test("roles, plant scope and the module switch: a worker sees nothing; another plant can't read the order; module off = no order opens and the screens refuse", async () => {
  const s = await setup();
  await defaults(s);
  const j = await job(s);
  const a = (await orders(s.plantId, j.woId))[0]!;
  asUser(s.worker);
  fails(await ext.extJobOrders({} as never), /בעלים, אדמיניסטרציה או ייצור/);
  fails(await ext.extSetStageSupplier({ centerId: s.s1, partnerId: s.pa } as never));
  // מפעל אחר
  const other = await setup();
  asUser(other.owner);
  fails(await ext.extJobOrder(a.id as never), /לא נמצאה/);
  fails(await ext.extSetJobSupplier({ woId: j.woId, centerId: other.s1, partnerId: other.pa } as never), /לא נמצאה/);
  fails(await ext.extSetStageSupplier({ centerId: other.s1, partnerId: s.pa } as never), /הספק לא נמצא/);
  // מודול כבוי: אין הזמנה בשחרור, והמסכים מסרבים
  const off = await setup({ module: false });
  asUser(off.prod);
  fails(await ext.extSetStageSupplier({ centerId: off.s1, partnerId: off.pa } as never), /עבודה אצל ספקים/);
  await raw(`insert into ext_stage_suppliers (plant_id, center_id, partner_id) values ($1, $2, $3)`, [off.plantId, off.s1, off.pa]);
  const k = await job(off);
  assert.equal((await orders(off.plantId, k.woId)).length, 0);
  asUser(off.owner);
  fails(await ext.extJobOrders({} as never), /עבודה אצל ספקים/);
});

test("the stage with a chosen supplier is routed by itself when the job reaches it (no manual routing), and the routing is the job order's source", async () => {
  const s = await setup();
  await defaults(s);
  const j = await job(s);
  // הדפסה מסתיימת → ההקמה פעילה
  await raw(`update route_steps set status = 'done' where work_order_id = $1 and center_id = 'print'`, [j.woId]);
  await raw(`update route_steps set status = 'active' where work_order_id = $1 and center_id = $2`, [j.woId, s.s1]);
  const { afterStepMove } = await import("@/lib/mes/subcontract-hook");
  await afterStepMove(s.plantId, j.woId);
  const r = (await raw(`select r.status, a.partner_id, a.qty::int as qty, a.status as a_status from ext_routes r join ext_allocations a on a.route_id = r.id where r.wo_id = $1`, [j.woId])) as { status: string; partner_id: string; qty: number; a_status: string }[];
  assert.deepEqual(r.map((x) => [x.status, x.partner_id, x.qty, x.a_status]), [["routed", s.pa, 1000, "routed"]]);
  // עדיין הזמנה אחת לספק א׳ (לא שורה נוספת מהניתוב)
  const o = (await orders(s.plantId, j.woId)).filter((x) => x.status !== "cancelled");
  assert.equal(o.length, 2);
  assert.equal((await linesOf(o[0]!.id)).length, 2);
});

test("a job that finished keeps its supplier orders: no 'cancel with the supplier' note, the draft stays (release-1209)", async () => {
  const s = await setup();
  await defaults(s);
  const j = await job(s);
  const [a, b] = await orders(s.plantId, j.woId);
  asUser(s.admin);
  must(await ext.extJobApprove({ id: a!.id } as never));
  const before = must(await ext.extJobOrder(a!.id as never)).revisions.length;
  await raw(`update work_orders set status = 'done' where id = $1`, [j.woId]);
  must(await ext.extJobOrders({ woId: j.woId } as never));
  const v = must(await ext.extJobOrder(a!.id as never));
  assert.equal(v.status, "approved");
  assert.equal(v.revisions.length, before, "no revision note when the job is done");
  const after = await orders(s.plantId, j.woId);
  assert.equal(after.find((x) => x.id === b!.id)!.status, "draft", "the draft is not cancelled by the job finishing");
  const tasks = (await raw(`select id from tasks where plant_id = $1 and id like 'ext-po-rev-%' and status <> 'done'`, [s.plantId])) as unknown[];
  assert.equal(tasks.length, 0);
});
