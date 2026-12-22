// חתימה אחת על כמה תעודות (בעלים 12.11.2026: "מנהל המחסן סורק מספר תעודות משלוח ... לצורך חתימה במסך הטלפון שלו.
// חתימה עוברת למסך התעודות החתומות עבור כל תעודה (חתימה אחת מרוכזת)"; "לעדכן גם שם (אפליקציית הנהג) וגם למנהל המחסן").
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { noteSignProblem, otherCustomerProblem, signListProblem, sharedSignNote, MAX_SIGN_NOTES } from "@/lib/mes/rules/sign-many";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function refused<T>(r: R<T>, pattern: RegExp) {
  assert.equal(r.ok, false, "expected a refusal");
  if (!r.ok) assert.match(r.error, pattern);
}

async function plant() {
  const uid = `sm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@x.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל חתימות" }));
  return { ...p, uid };
}

async function person(plantId: string, name: string, role: "manager" | "operator", roles = "") {
  const uid = `sm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, name, `${uid}@x.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, $3, $4, $5)`, [uid, plantId, name, role, roles]);
  return uid;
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
async function note(customer: string, item: string, opts: { issue?: boolean } = {}) {
  const jobNo = freshJobNo(470000, 20000);
  const qty = 100;
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: item, description: `קופסה ${item}`, qty, gross: qty, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
  must(await api.saveRoute({ woId, centers: ["pack"] }));
  must(await api.releaseWork([woId]));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` }));
  must(await api.startRun(woId));
  must(await createPallet({ woId, qty, print: false } as never));
  const id = must(await api.createDelivery({ lines: [{ orderId, qty }] } as never)).id;
  if (opts.issue !== false) must(await api.issueDelivery({ id } as never));
  const doc = must(await api.getDelivery(id));
  const docNo = docLabel(doc.docNo);
  // מה שמקלידים ביד: M00001
  return { id, woId, code: doc.signCode, docNo, typed: docNo.split("/")[0]! };
}

/** הפקעות שהחתימה על התעודה סגרה */
const closedBy = async (id: string) => ((await raw(`select pod_closed_wos from deliveries where id = $1`, [id]))[0] as any).pod_closed_wos as string[];
const woStatus = async (id: string) => ((await raw(`select status from work_orders where id = $1`, [id]))[0] as any).status as string;

const PNG = "iVBORw0KGgo=";
const sign = (ids: string[], signer = "דנה כהן") => api.signNotesTogether({ ids, signer, png: PNG } as never);
const state = async (id: string) => (await raw(`select status, pod_name, pod_method, pod_signer, pod_data from deliveries where id = $1`, [id]))[0] as any;

test("rules: what stops a note, and a list of two customers", () => {
  const ok = { docNo: "M00001/26", customer: "א", status: "issued", signedBy: "" };
  assert.equal(noteSignProblem(ok), "");
  assert.match(noteSignProblem({ ...ok, status: "cancelled" }), /מבוטלת/);
  assert.match(noteSignProblem({ ...ok, status: "draft" }), /טיוטה/);
  assert.match(noteSignProblem({ ...ok, status: "shipped", signedBy: "משה" }), /כבר נחתמה \(משה\)/);
  assert.match(otherCustomerProblem([ok], { ...ok, docNo: "M00002/26", customer: "ב" }), /M00002\/26 של ב, והרשימה של א/);
  assert.equal(otherCustomerProblem([], { ...ok, customer: "ב" }), "");
  assert.equal(signListProblem([ok, { ...ok, docNo: "M00002/26" }]), "");
  assert.match(signListProblem([ok, ok]), /פעמיים/);
  assert.match(signListProblem([]), /לפחות/);
  assert.match(signListProblem(Array.from({ length: MAX_SIGN_NOTES + 1 }, (_, i) => ({ ...ok, docNo: `M${i}` }))), /עד 20/);
  assert.equal(sharedSignNote(["M1"], "M1"), "");
  assert.equal(sharedSignNote(["M1", "M2", "M3"], "M2"), " · חתימה אחת על 3 תעודות (גם M1, M3)");
});

test("warehouse phone: three notes of one customer, one signature — each note is signed, delivered, in the signed archive, and its job closes", async () => {
  await plant();
  const a = await note("לקוח מחסן", "WH-A");
  const b = await note("לקוח מחסן", "WH-B");
  const c = await note("לקוח מחסן", "WH-C");
  // נסרק מה־QR, ומוקלד במספר
  const scanned = must(await api.noteToSign({ query: `https://gold-mes.vercel.app/n/${a.code}` } as never));
  assert.equal(scanned.id, a.id);
  assert.equal(scanned.customer, "לקוח מחסן");
  assert.equal(scanned.problem, "");
  assert.equal(scanned.lines[0]?.qty, 100);
  assert.doesNotMatch(JSON.stringify(scanned), /price/i);
  assert.equal(must(await api.noteToSign({ query: b.typed } as never)).id, b.id);

  const res = must(await sign([a.id, b.id, c.id]));
  assert.deepEqual(res.signed, [a.docNo, b.docNo, c.docNo]);
  assert.equal(res.closedJobs.length, 3);
  for (const n of [a, b, c]) {
    const s = await state(n.id);
    assert.equal(s.status, "shipped");
    assert.equal(s.pod_method, "warehouse");
    assert.equal(s.pod_signer, "דנה כהן");
    assert.equal(s.pod_data, PNG, "the same signature on every note");
    const closed = await closedBy(n.id);
    assert.equal(closed.length, 1, "the signature closed the job waiting for shipping");
    assert.equal(await woStatus(closed[0]!), "done");
    const doc = must(await api.getDelivery(n.id));
    assert.equal(doc.podPhone?.signer, "דנה כהן");
    assert.equal(doc.podPhone?.warehouse, "בעלים");
    const log = (await raw(`select detail from delivery_events where delivery_id = $1 and action = 'ship'`, [n.id])) as { detail: string }[];
    assert.equal(log.length, 1);
    assert.match(log[0]!.detail, /נחתמה בטלפון המחסן ע״י דנה כהן · חתימה אחת על 3 תעודות/);
  }
  // מסך התעודות החתומות (ארכיון חתומות): כל אחת בשורה משלה
  const archive = must(await api.searchDeliveries({ signed: "yes" } as never));
  for (const n of [a, b, c]) assert.ok(archive.rows.some((r) => r.id === n.id), `${n.docNo} in the signed archive`);
  const usual = must(await api.searchDeliveries({ signed: "no" } as never));
  assert.ok(!usual.rows.some((r) => [a.id, b.id, c.id].includes(r.id)));
});

test("warehouse phone: all or nothing — a cancelled, draft, signed or other customer's note stops the whole list and nothing is signed", async () => {
  await plant();
  const a = await note("לקוח אחד", "WH-1");
  const cancelled = await note("לקוח אחד", "WH-2");
  must(await api.cancelDelivery({ id: cancelled.id, reason: "בדיקה" } as never));
  const draft = await note("לקוח אחד", "WH-3", { issue: false });
  const signed = await note("לקוח אחד", "WH-4");
  must(await sign([signed.id], "משה"));
  const other = await note("לקוח שני", "WH-5");

  assert.match(must(await api.noteToSign({ query: cancelled.code || cancelled.typed } as never)).problem, /מבוטלת/);
  assert.match(must(await api.noteToSign({ query: draft.typed } as never)).problem, /טיוטה/);
  assert.match(must(await api.noteToSign({ query: signed.code } as never)).problem, /כבר נחתמה \(משה\)/);
  refused(await api.noteToSign({ query: "K7M2QXPA9TRB" } as never), /לא נמצאה/);

  refused(await sign([a.id, cancelled.id]), /מבוטלת.*לא נחתמה אף תעודה/);
  refused(await sign([a.id, draft.id]), /טיוטה.*לא נחתמה אף תעודה/);
  refused(await sign([a.id, signed.id]), /כבר נחתמה.*לא נחתמה אף תעודה/);
  refused(await sign([a.id, other.id]), /של לקוח שני, והרשימה של לקוח אחד/);
  refused(await sign([a.id], ""), /השם/);
  refused(await api.signNotesTogether({ ids: [a.id], signer: "דנה", png: "" } as never), /לחתום באצבע/);
  for (const n of [a, other]) assert.equal((await state(n.id)).status, "issued", "nothing was signed");
  assert.equal((await state(signed.id)).pod_signer, "משה", "the earlier signature stays");

  // תעודה של מפעל אחר לא נמצאת ולא נחתמת
  await plant();
  refused(await api.noteToSign({ query: a.code } as never), /לא נמצאה/);
  refused(await sign([a.id]), /כבר לא נמצאה/);
});

test("warehouse phone, who: admin and production managers, the owner, and a worker at waiting-for-shipment sign (owner 17.11, Moti); a sales manager and a worker at another station can't, also on the server", async () => {
  const p = await plant();
  const n = await note("לקוח הרשאות", "WH-ROLE");
  const m = await note("לקוח הרשאות", "WH-ROLE2");
  const k = await note("לקוח הרשאות", "WH-ROLE3");
  const machineAt = async (center: string) => (await raw<{ id: string }>(`select id from machines where plant_id = $1 and center_id = $2 and active = true order by name limit 1`, [p.plantId, center]))[0]!.id;
  const worker = async (name: string, center: string) => {
    const uid = await person(p.plantId, name, "operator");
    await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [uid, await machineAt(center)]);
    return uid;
  };
  for (const [uid, label] of [
    [await person(p.plantId, "מנהל מכירות", "manager", "sales"), "sales"],
    [await worker("עובד אריזה", "pack"), "pack worker"],
  ] as const) {
    asUser(uid);
    refused(await api.noteToSign({ query: n.code } as never), /חתימה על תעודות — למנהל המחסן/);
    refused(await sign([n.id]), /חתימה על תעודות — למנהל המחסן/);
    assert.equal((await state(n.id)).status, "issued", `${label} signed nothing`);
  }
  // מוטי: עובד בתחנת ממתין למשלוח — סורק, רואה וחותם על כמה תעודות
  asUser(await worker("מוטי", "ship"));
  assert.equal(must(await api.noteToSign({ query: k.code } as never)).id, k.id);
  must(await sign([k.id]));
  assert.equal((await state(k.id)).status, "shipped");
  asUser(await person(p.plantId, "מנהל ייצור", "manager", "production"));
  assert.equal(must(await api.noteToSign({ query: n.code } as never)).id, n.id);
  asUser(await person(p.plantId, "אדמיניסטרציה", "manager", "admin"));
  must(await sign([n.id, m.id]));
  assert.equal((await state(m.id)).status, "shipped");
});

test("ביטול קבלה on one note of a shared signature: that note is open again with its job; the others stay signed", async () => {
  await plant();
  const a = await note("לקוח ביטול", "WH-U1");
  const b = await note("לקוח ביטול", "WH-U2");
  must(await sign([a.id, b.id]));
  const closed = await closedBy(a.id);
  assert.equal(await woStatus(closed[0]!), "done");
  assert.equal(must(await api.undoSignature({ id: a.id, reason: "נחתם בטעות" } as never)).reopened, 1);
  assert.equal((await state(a.id)).status, "issued");
  assert.equal((await state(a.id)).pod_method, "");
  assert.equal(await woStatus(closed[0]!), "released");
  assert.equal(await woStatus((await closedBy(b.id))[0]!), "done", "the other note's job stays closed");
  assert.equal((await state(b.id)).status, "shipped");
  // ואפשר לחתום עליה שוב
  must(await sign([a.id], "דנה כהן"));
  assert.equal((await state(a.id)).status, "shipped");
});

// ---------- אפליקציית הנהג: אותה לוגיקה, חתימה אחת על רשימה ----------

const call = async (action: string, body: object = {}, token = "") =>
  handleDriverApp(new Request(`http://x/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }), action);

async function pairedPhone(name = "משאית 1") {
  const { pairCode } = must(await api.addDriverDevice({ name } as never));
  return ((await (await call("pair", { code: pairCode })).json()) as { token: string }).token;
}
const many = (queries: string[], at: string, signer = "יוסי לוי") => ({ queries, signer, png: PNG, at, lat: 32.33, lng: 34.85, accuracy: 12, method: "qr" });

test("driver app: a list of notes, one signature — each note signed and closed; sending again changes nothing", async () => {
  await plant();
  const a = await note("לקוח נהג רשימה", "DR-A");
  const b = await note("לקוח נהג רשימה", "DR-B");
  const token = await pairedPhone();
  const at = new Date().toISOString();
  const res = (await (await call("sign", many([a.code, b.typed], at), token)).json()) as any;
  assert.equal(res.ok, true);
  assert.deepEqual(res.failed, []);
  assert.equal(res.closedJobs.length, 2);
  for (const n of [a, b]) {
    const s = await state(n.id);
    assert.deepEqual([s.status, s.pod_signer, s.pod_data], ["shipped", "יוסי לוי", PNG]);
    const log = (await raw(`select detail from delivery_events where delivery_id = $1 and action = 'ship'`, [n.id])) as { detail: string }[];
    assert.match(log[0]!.detail, /חתימה אחת על 2 תעודות/);
  }
  const again = (await (await call("sign", many([a.code, b.code], at), token)).json()) as any;
  assert.equal(again.again, true);
  const events = await raw(`select count(*)::int as n from delivery_events where delivery_id = any($1::text[]) and action = 'ship'`, [[a.id, b.id]]);
  assert.equal((events[0] as any).n, 2);
});

test("driver app: in a list, another customer's, a cancelled or an unknown note isn't signed and says why; the rest are", async () => {
  await plant();
  const a = await note("לקוח א", "DR-1");
  const other = await note("לקוח ב", "DR-2");
  const cancelled = await note("לקוח א", "DR-3");
  must(await api.cancelDelivery({ id: cancelled.id, reason: "בדיקה" } as never));
  const token = await pairedPhone();
  const res = (await (await call("sign", many([a.code, other.code, cancelled.code, "K7M2QXPA9TRB"], new Date().toISOString()), token)).json()) as any;
  assert.equal(res.ok, true);
  assert.equal(res.docNo, a.docNo);
  assert.deepEqual(
    res.failed.map((f: any) => f.reason),
    ["other_customer", "cancelled", "not_found"],
  );
  assert.equal((await state(a.id)).status, "shipped");
  assert.equal((await state(other.id)).status, "issued");
  const log = (await raw(`select detail from delivery_events where delivery_id = $1`, [other.id])) as { detail: string }[];
  assert.ok(log.some((l) => /חתימה בטלפון לא נקלטה: יוסי לוי חתם על רשימה של לקוח א/.test(l.detail)));
  // אף תעודה לא נחתמה: ok false עם הסיבה הראשונה
  const none = (await (await call("sign", many([other.code, cancelled.code].reverse(), new Date(Date.now() - 1000).toISOString()), token)).json()) as any;
  assert.equal(none.ok, false);
  assert.equal(none.reason, "cancelled");
});

test("driver app: a gap is recorded on a single note only; a list with a gap is refused, and an old single-note call is unchanged", async () => {
  await plant();
  const a = await note("לקוח פער", "DR-G1");
  const b = await note("לקוח פער", "DR-G2");
  const token = await pairedPhone();
  const gaps = [{ item: "DR-G1", sent: 100, received: 90, reason: "פגום" }];
  assert.equal((await call("sign", { ...many([a.code, b.code], new Date().toISOString()), gaps }, token)).status, 400);
  assert.equal((await state(a.id)).status, "issued");
  const single = (await (await call("sign", { query: a.code, signer: "יוסי", png: PNG, at: new Date().toISOString(), gaps }, token)).json()) as any;
  assert.deepEqual([single.ok, single.gaps, single.closedJobs], [true, 1, []]);
  assert.equal(single.failed, undefined, "the old answer, as before");
  assert.equal((await call("sign", many(Array.from({ length: 21 }, (_, i) => `M${i + 1}`), new Date().toISOString()), token)).status, 400);
});
