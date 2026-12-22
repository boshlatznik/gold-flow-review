// חתימה על תעודות בוואטסאפ, ללקוחות (הבעלים 2.12; docs/specs/whatsapp-sign.md, ה־CTO 2.12): כבוי עד שהבעלים מדליק, קישור אחד לחותם
// שמציג את כל התעודות הפתוחות של הלקוח הזה בלבד, חתימה על אחת או כמה (הכל או כלום), כמות חלקית = הפער של הנהג, יומן, מגבלות קצב.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { israelYmd } from "@/lib/mes/rules/dates";
import { hashGateBlock } from "@/lib/mes/rules/logix-partial";
import { waMobile } from "@/lib/mes/rules/wa-sign";
import { israeliMobile } from "@/modules/meals/rules/relay-watch";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re: RegExp) {
  assert.ok(!r.ok, `expected an error matching ${re}`);
  assert.match((r as { error: string }).error, re);
}
const PNG = "iVBORw0KGgo=";
let plantId = "";
async function plant() {
  const uid = `ws-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים וואטסאפ", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל וואטסאפ" }));
  plantId = ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as { plant_id: string }).plant_id;
}
const usedJobNos = new Set<string>();
let seq = 0;
function jobNo(): string {
  let no: string;
  do no = String(720000 + Math.floor(Math.random() * 60000) + ++seq);
  while (usedJobNos.has(no));
  usedJobNos.add(no);
  return no;
}
/** תעודה שהונפקה ללקוח, עם שורה אחת של qty */
async function issued(customer: string, qty = 100) {
  const no = jobNo();
  const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer, itemCode: `IT-${no}`, description: "קופסה", qty, price: 9, dueDate: israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty, print: false } as never));
  const id = must(await api.createDelivery({ lines: [{ orderId, qty }] } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return id;
}
async function ensureCard(customer: string) {
  const has = await raw(`select id from customers where plant_id = $1 and name = $2`, [plantId, customer]);
  if (!has.length) await raw(`insert into customers (id, plant_id, name) values ($1, $2, $3)`, [crypto.randomUUID(), plantId, customer]);
}
async function turnOn(dryRun = true) {
  must(await api.waSignSettingsSave({ enabled: true, dryRun, linkHours: 72, batchMinutes: 10, quietFrom: "20:00", quietTo: "07:00", perSignerDay: 3 } as never));
}
async function signers(customer: string, list: { name: string; phone: string }[]) {
  await ensureCard(customer);
  must(await api.waSignCustomerSave({ customer, on: true, when: "issue", signers: list.map((s) => ({ id: "", role: "", ...s })) } as never));
  return must(await api.waSignCustomer({ customer } as never)).signers;
}
/** הטוקן מתוך ההודעה האחרונה שנשלחה לחותם */
async function tokenOf(contactId: string): Promise<string> {
  const row = (await raw(
    `select j.body from wa_sign_links l join meal_wa_jobs j on j.id = l.wa_job_id where l.contact_id = $1 order by l.created_at desc limit 1`,
    [contactId],
  ))[0] as { body: string };
  return row.body.match(/\/w\/([A-Za-z0-9_-]{43})/)![1]!;
}
const note = async (id: string) => (await raw(`select status, pod_method, pod_signer, pod_data, pod_gaps, pod_closed_wos, shipped_by_name from deliveries where id = $1`, [id]))[0] as any;

test("off by default: no link, no message; only the owner turns the plant switch on", async () => {
  await plant();
  const id = await issued("לקוח כבוי");
  await signers("לקוח כבוי", [{ name: "דנה", phone: "050-000-0001" }]);
  const r = must(await api.waSignSend({ ids: [id], contacts: {}, resend: false } as never));
  assert.match(r[0]!.error, /כבויה במפעל/);
  assert.equal(((await raw(`select count(*)::int as n from wa_sign_links where plant_id = $1`, [plantId]))[0] as any).n, 0);
  assert.equal(((await raw(`select count(*)::int as n from meal_wa_jobs where plant_id = $1`, [plantId]))[0] as any).n, 0);
  const s = must(await api.waSignSettings({} as never));
  assert.equal(s.enabled, false);
  assert.equal(s.dryRun, true);
  assert.equal(s.linkHours, 72, "72 hours, like the mail link (CTO 2.12)");
});

test("the card: a signer needs an Israeli mobile; turning on needs one; saving the intake card keeps the signers", async () => {
  await plant();
  await ensureCard("לקוח כרטיס");
  fails(await api.waSignCustomerSave({ customer: "לקוח כרטיס", on: true, when: "issue", signers: [] } as never), /לפחות חותם אחד/);
  fails(await api.waSignCustomerSave({ customer: "לקוח כרטיס", on: true, when: "issue", signers: [{ id: "", name: "קווי", role: "", phone: "03-0000000" }] } as never), /נייד ישראלי/);
  const list = await signers("לקוח כרטיס", [
    { name: "דנה", phone: "050-000-0001" },
    { name: "יוסי", phone: "052-000-0002" },
  ]);
  assert.equal(list.length, 2, "several signers per customer");
  const cardId = ((await raw(`select id from customers where plant_id = $1 and name = $2`, [plantId, "לקוח כרטיס"]))[0] as any).id;
  must(await api.updateCustomer({ id: cardId, name: "לקוח כרטיס", paymentTerms: "שוטף + 60", ship: {}, contacts: [{ name: "איש קשר", role: "", phone: "", email: "a@x.test" }] } as never));
  assert.equal(must(await api.waSignCustomer({ customer: "לקוח כרטיס" } as never)).signers.length, 2, "the signers survive a save of the card");
});

test("one link per signer lists every open note of that customer only, no prices; another customer's note is never shown or signed", async () => {
  await plant();
  await turnOn();
  const a1 = await issued("לקוח א");
  const a2 = await issued("לקוח א");
  const b1 = await issued("לקוח ב");
  const [dana] = await signers("לקוח א", [{ name: "דנה", phone: "050-000-0001" }]);
  const sent = must(await api.waSignSend({ ids: [a1], contacts: {}, resend: false } as never));
  assert.deepEqual(sent[0]!.sent.map((s) => s.tail), ["0001"]);
  const job = (await raw(`select kind, chat, dry_run, idem, body from meal_wa_jobs where plant_id = $1`, [plantId]))[0] as any;
  assert.equal(job.kind, "send_text");
  assert.equal(job.chat, "972500000001@c.us");
  assert.equal(job.dry_run, true, "test mode by default: logged, not sent");
  assert.match(job.idem, /^wsign:/);
  assert.ok(!/\d+(\.\d+)? ?₪|price|מחיר/.test(job.body), "no prices in the message");
  const token = await tokenOf(dana!.id);
  const page = must(await api.waSignView({ token } as never))!;
  assert.deepEqual(page.notes.map((n) => n.id).sort(), [a1, a2].sort(), "the link shows all of the customer's open notes, not only the one sent");
  assert.equal(page.phone, "•••• 0001");
  assert.equal(JSON.stringify(page).includes("price"), false);
  assert.equal(must(await api.waSignDoc({ token, id: b1 } as never)), null, "another customer's note does not open");
  fails(await api.waSignSubmit({ token, signer: "דנה", png: PNG, notes: [{ id: b1, lines: [], note: "" }] } as never), /לא נמצאה/);
  assert.equal((await note(b1)).status, "issued");
  // שליחה חוזרת: קישור חדש, הישן מת
  must(await api.waSignSend({ ids: [a1], contacts: {}, resend: true } as never));
  assert.equal(must(await api.waSignView({ token } as never)), null, "a new link to the same signer cancels the old one");
  const live = await raw(`select count(*)::int as n from wa_sign_links where contact_id = $1 and revoked_at is null`, [dana!.id]);
  assert.equal((live[0] as any).n, 1);
});

test("one signature on several notes: the same POD as a link signature with pod_method whatsapp; all or nothing; undo returns one note", async () => {
  await plant();
  await turnOn();
  const n1 = await issued("לקוח חתימה");
  const n2 = await issued("לקוח חתימה");
  const n3 = await issued("לקוח חתימה");
  const [dana] = await signers("לקוח חתימה", [{ name: "דנה", phone: "050-000-0001" }]);
  must(await api.waSignSend({ ids: [n1], contacts: {}, resend: false } as never));
  const token = await tokenOf(dana!.id);
  // n3 נסגרת בדרך אחרת בינתיים: חתימה על n1+n3 לא סוגרת אף אחת
  await raw(`update deliveries set status = 'shipped', pod_name = 'אחר', pod_method = 'manual' where id = $1`, [n3]);
  fails(await api.waSignSubmit({ token, signer: "רונית", png: PNG, notes: [{ id: n1, lines: [], note: "" }, { id: n3, lines: [], note: "" }] } as never), /כבר לא פתוחה/);
  assert.equal((await note(n1)).status, "issued", "all or nothing");
  const done = must(await api.waSignSubmit({ token, signer: "רונית", png: PNG, notes: [{ id: n1, lines: [], note: "" }, { id: n2, lines: [], note: "הכל תקין" }] } as never));
  assert.equal(done.signed.length, 2);
  for (const id of [n1, n2]) {
    const r = await note(id);
    assert.deepEqual([r.status, r.pod_method, r.pod_signer], ["shipped", "whatsapp", "רונית"]);
    assert.equal(r.shipped_by_name, "וואטסאפ ללקוח · •••• 0001");
  }
  assert.equal((await note(n1)).pod_data, (await note(n2)).pod_data, "one signature on both");
  const events = await raw(`select detail from delivery_events where delivery_id = $1 and action = 'ship'`, [n1]);
  assert.match((events[0] as any).detail, /נחתמה בוואטסאפ ע״י רונית · •••• 0001 \(הקישור נשלח ל־דנה\) \(חתימה אחת על 2 תעודות\)/);
  const noteLine = await raw(`select detail from delivery_events where delivery_id = $1 and action = 'note' and detail like 'הערת הלקוח%'`, [n2]);
  assert.equal(noteLine.length, 1, "the customer's note lands in the history");
  const audit = await raw(`select action from wa_sign_events where plant_id = $1 order by created_at`, [plantId]);
  assert.ok(audit.map((a: any) => a.action).includes("sign"));
  const doc = must(await api.getDelivery(n1 as never));
  assert.equal(doc.podPhone?.whatsapp, "וואטסאפ ללקוח · •••• 0001", "the note screen says it was signed by WhatsApp, and from which number");
  assert.equal(hashGateBlock({ kind: "note", status: "shipped", podName: "x", podMethod: "whatsapp", hashReleaseAt: "" } as never), null, "a real POD for the Hashavshevet gate, like a link");
  assert.equal(((await raw(`select count(*)::int as n from hash_jobs where plant_id = $1`, [plantId]).catch(() => [{ n: 0 }]))[0] as any).n, 0, "signing never queues anything to Hashavshevet");
  must(await api.undoSignature({ id: n1, reason: "בדיקה" } as never));
  assert.equal((await note(n1)).status, "issued");
  assert.equal((await note(n2)).status, "shipped", "the other note stays signed");
});

test("partial quantity, LOGIX partial off: the driver's gap — pod_gaps, the job stays open, a task for the office; more than sent or all zero refused", async () => {
  await plant();
  await turnOn();
  const id = await issued("לקוח פער", 2000);
  const [dana] = await signers("לקוח פער", [{ name: "דנה", phone: "050-000-0001" }]);
  must(await api.waSignSend({ ids: [id], contacts: {}, resend: false } as never));
  const token = await tokenOf(dana!.id);
  const lineId = must(await api.waSignView({ token } as never))!.notes[0]!.lines[0]!.lineId;
  fails(await api.waSignSubmit({ token, signer: "דנה", png: PNG, notes: [{ id, lines: [{ lineId, received: 2100, reason: "short" }], note: "" }] } as never), /יותר ממה שנשלח/);
  fails(await api.waSignSubmit({ token, signer: "דנה", png: PNG, notes: [{ id, lines: [{ lineId, received: 0, reason: "refused" }], note: "" }] } as never), /לא התקבל כלל/);
  assert.equal((await note(id)).status, "issued");
  must(await api.waSignSubmit({ token, signer: "דנה", png: PNG, notes: [{ id, lines: [{ lineId, received: 1800, reason: "short" }], note: "" }] } as never));
  const r = await note(id);
  assert.equal(r.status, "shipped");
  assert.deepEqual(r.pod_gaps.map((g: any) => [g.sent, g.received, g.reason]), [[2000, 1800, "חסר בסחורה"]]);
  assert.deepEqual(r.pod_closed_wos, [], "the job stays open (afterSigned does not run)");
  const tasks = await raw(`select title from tasks where plant_id = $1 and title like 'פער בחתימת לקוח בוואטסאפ%'`, [plantId]);
  assert.equal(tasks.length, 1);
  const line = (await raw(`select qty, delivered_qty from delivery_lines where id = $1`, [lineId]))[0] as any;
  assert.deepEqual([Number(line.qty), line.delivered_qty], [2000, null], "the issued qty never changes; LOGIX off — no delivered qty");
});

test("partial quantity, LOGIX partial on: the delivered qty on the line and the rest back to stock, as the driver's partial delivery", async () => {
  await plant();
  await turnOn();
  await raw(`insert into truck_settings (plant_id, logix_partial) values ($1, 'on') on conflict (plant_id) do update set logix_partial = 'on'`, [plantId]);
  const id = await issued("לקוח לוגיקס", 500);
  const [dana] = await signers("לקוח לוגיקס", [{ name: "דנה", phone: "050-000-0001" }]);
  must(await api.waSignSend({ ids: [id], contacts: {}, resend: false } as never));
  const token = await tokenOf(dana!.id);
  const lineId = must(await api.waSignView({ token } as never))!.notes[0]!.lines[0]!.lineId;
  must(await api.waSignSubmit({ token, signer: "דנה", png: PNG, notes: [{ id, lines: [{ lineId, received: 450, reason: "damaged" }], note: "" }] } as never));
  const line = (await raw(`select qty, delivered_qty, delivered_reason, delivered_at from delivery_lines where id = $1`, [lineId]))[0] as any;
  assert.deepEqual([Number(line.qty), Number(line.delivered_qty), line.delivered_reason], [500, 450, "פגום"]);
  assert.ok(line.delivered_at, "applied once");
  const fixes = await raw(`select count(*)::int as n from stock_fixes where delivery_id = $1`, [id]);
  assert.equal((fixes[0] as any).n, 1, "the rest goes back as a stock fix");
});

test("revoking: turning the plant switch off, removing a signer or turning the box off kills the links; a dead link shows nothing", async () => {
  await plant();
  await turnOn();
  const id = await issued("לקוח ביטול");
  const all = await signers("לקוח ביטול", [
    { name: "דנה", phone: "050-000-0001" },
    { name: "יוסי", phone: "052-000-0002" },
  ]);
  const dana = all.find((s) => s.name === "דנה");
  const yossi = all.find((s) => s.name === "יוסי");
  must(await api.waSignSend({ ids: [id], contacts: {}, resend: false } as never));
  const td = await tokenOf(dana!.id);
  const ty = await tokenOf(yossi!.id);
  // יוסי הוסר מהכרטיס
  must(await api.waSignCustomerSave({ customer: "לקוח ביטול", on: true, when: "issue", signers: [{ id: dana!.id, name: "דנה", role: "", phone: "050-000-0001" }] } as never));
  assert.equal(must(await api.waSignView({ token: ty } as never)), null);
  assert.ok(must(await api.waSignView({ token: td } as never)));
  // המתג של המפעל כבה
  must(await api.waSignSettingsSave({ enabled: false } as never));
  assert.equal(must(await api.waSignView({ token: td } as never)), null);
  const revoked = await raw(`select count(*)::int as n from wa_sign_events where plant_id = $1 and action = 'revoke'`, [plantId]);
  assert.ok((revoked[0] as any).n >= 2, "every revoke is in the audit log");
});

test("rate limits: too many signing attempts on one link are refused; the page says try later", async () => {
  await plant();
  await turnOn();
  const id = await issued("לקוח קצב");
  const [dana] = await signers("לקוח קצב", [{ name: "דנה", phone: "050-000-0001" }]);
  must(await api.waSignSend({ ids: [id], contacts: {}, resend: false } as never));
  const token = await tokenOf(dana!.id);
  for (let i = 0; i < 10; i++) fails(await api.waSignSubmit({ token, signer: "דנה", png: PNG, notes: [] } as never), /מסמנים לפחות/);
  fails(await api.waSignSubmit({ token, signer: "דנה", png: PNG, notes: [{ id, lines: [], note: "" }] } as never), /יותר מדי ניסיונות/);
  assert.equal((await note(id)).status, "issued");
});

test("on issue: a customer that signs by WhatsApp goes to the batching queue only while the plant switch is on", async () => {
  await plant();
  await signers("לקוח הנפקה", [{ name: "דנה", phone: "050-000-0001" }]);
  const off = await issued("לקוח הנפקה");
  assert.equal((await raw(`select count(*)::int as n from wa_sign_pending where delivery_id = $1`, [off]))[0]!.n as unknown as number, 0);
  await turnOn();
  const on = await issued("לקוח הנפקה");
  assert.equal(((await raw(`select count(*)::int as n from wa_sign_pending where delivery_id = $1`, [on]))[0] as any).n, 1);
  // חלון האיחוד עבר ולא בשעות שקט: הודעה אחת ללקוח, והתור מתרוקן
  const { flushPending } = await import("@/lib/mes/wa-sign.server");
  const { getSql } = await import("@/lib/db");
  // a fixed Wednesday 10:00 (Israel), outside quiet hours; issued an hour before it — never the real clock, so the test passes at any hour
  const wednesday10 = new Date("2026-12-02T08:00:00Z");
  await raw(`update wa_sign_pending set issued_at = $2::timestamptz where delivery_id = $1`, [on, new Date(wednesday10.getTime() - 3_600_000).toISOString()]);
  await flushPending(await getSql(), "https://x.test", wednesday10);
  assert.equal(((await raw(`select count(*)::int as n from wa_sign_pending where plant_id = $1`, [plantId]))[0] as any).n, 0);
  assert.equal(((await raw(`select count(*)::int as n from wa_sign_links where plant_id = $1 and origin = 'issue'`, [plantId]))[0] as any).n, 1);
});

test("the mobile normaliser is the same as the WhatsApp relay's", () => {
  for (const v of ["050-000-0000", "+972 52 000 0000", "00972540000000", "03-0000000", "", "abc", "0500000000", "97250000000"]) assert.equal(waMobile(v), israeliMobile(v), v);
});

/** the batching queue's flush at a fixed Wednesday 10:00 (Israel), with every waiting note issued an hour before */
async function flushNow() {
  const { flushPending } = await import("@/lib/mes/wa-sign.server");
  const { getSql } = await import("@/lib/db");
  const wednesday10 = new Date("2026-12-02T08:00:00Z");
  await raw(`update wa_sign_pending set issued_at = $1::timestamptz`, [new Date(wednesday10.getTime() - 3_600_000).toISOString()]);
  return flushPending(await getSql(), "https://x.test", wednesday10);
}
const history = async (id: string) => ((await raw(`select detail from delivery_events where delivery_id = $1 and action = 'note' order by created_at`, [id])) as { detail: string }[]).map((r) => r.detail);
const pending = async () => ((await raw(`select count(*)::int as n from wa_sign_pending where plant_id = $1`, [plantId]))[0] as { n: number }).n;

test("the queue's flush is one transaction per customer, and a failing customer leaves a trace and doesn't stop the others (audit 10.12 #9 #22)", async () => {
  await plant();
  await turnOn();
  const [dana] = await signers("לקוח נופל", [{ name: "דנה", phone: "050-000-0001" }]);
  await signers("לקוח תקין לגמרי", [{ name: "רון", phone: "050-000-0002" }]);
  const first = await issued("לקוח נופל");
  await flushNow();
  const live = async () => (await raw(`select id, revoked_at from wa_sign_links where contact_id = $1 order by created_at`, [dana!.id])) as { id: string; revoked_at: string | null }[];
  const before = await live();
  assert.equal(before.length, 1);
  assert.equal(before[0]!.revoked_at, null);
  assert.ok(first);
  // the message to the failing customer can't be queued: the old link was already revoked and the new one written in the same send
  const failing = await issued("לקוח נופל");
  const fine = await issued("לקוח תקין לגמרי");
  // the flush's log keys are plant + name length (no customer names in the log): two different lengths, so neither hides the other
  await raw(`create or replace function _fail_wsign() returns trigger language plpgsql as $$ begin if new.body like '%לקוח נופל%' then raise exception 'wa queue down (injected)'; end if; return new; end $$`);
  await raw(`create trigger _fail_wsign before insert on meal_wa_jobs for each row execute function _fail_wsign()`);
  let out: Record<string, string>;
  try {
    out = await flushNow();
  } finally {
    await raw(`drop trigger _fail_wsign on meal_wa_jobs`);
  }
  assert.ok(Object.values(out).some((v) => /^failed: wa queue down/.test(v)), JSON.stringify(out));
  assert.deepEqual(await live(), before, "the signer keeps the link that was sent; no new link that never went out");
  assert.ok((await history(failing)).some((d) => /השליחה לחתימה בוואטסאפ נכשלה: wa queue down \(injected\)/.test(d)), (await history(failing)).join(" | "));
  // the other customer went out in the same run
  assert.ok((await history(fine)).some((d) => /נשלח לחתימה בוואטסאפ ל־רון/.test(d)), (await history(fine)).join(" | "));
  assert.equal(await pending(), 0, "both left the queue");
});

test("a customer with nothing to send (no valid mobile): every waiting note says why before the queue drops it (audit 10.12 #9)", async () => {
  await plant();
  await turnOn();
  const [dana] = await signers("לקוח בלי נייד", [{ name: "דנה", phone: "050-000-0001" }]);
  // a number changed on the card afterwards (the signer box refuses a landline, the card's own field doesn't check it)
  await raw(`update customer_contacts set phone = '03-0000000' where id = $1`, [dana!.id]);
  const id = await issued("לקוח בלי נייד");
  assert.equal(await pending(), 1);
  await flushNow();
  assert.equal(await pending(), 0);
  assert.ok((await history(id)).some((d) => /לא נשלח לחתימה בוואטסאפ: דנה: אין מספר נייד ישראלי תקין/.test(d)), (await history(id)).join(" | "));
});

test("on issue, a failure to queue the note for WhatsApp doesn't stop the issue and isn't silent: the note's history says so (audit 10.12 #22)", async () => {
  await plant();
  await turnOn();
  await signers("לקוח תור שבור", [{ name: "דנה", phone: "050-000-0001" }]);
  await raw(`create or replace function _fail_wpend() returns trigger language plpgsql as $$ begin raise exception 'pending table locked (injected)'; end $$`);
  await raw(`create trigger _fail_wpend before insert on wa_sign_pending for each row execute function _fail_wpend()`);
  let id = "";
  try {
    id = await issued("לקוח תור שבור");
  } finally {
    await raw(`drop trigger _fail_wpend on wa_sign_pending`);
  }
  assert.equal((await note(id)).status, "issued");
  assert.ok((await history(id)).some((d) => /הכניסה לתור החתימה בוואטסאפ נכשלה: pending table locked \(injected\)/.test(d)), (await history(id)).join(" | "));
});

test("code review 13.12 (D1): one Israeli-mobile rule — the WhatsApp sign link takes 00972 too, and the incident/meals/alert copies agree", async () => {
  const { whatsappLink } = await import("@/lib/mes/rules/sign-link");
  const { alertMobile } = await import("@/lib/mes/rules/plant-profile");
  const incidents = await import("@/lib/incidents/rules");
  const meals = await import("@/modules/meals/rules/relay-watch");
  assert.equal(whatsappLink("00972-54-1234567", "x"), "https://wa.me/972541234567?text=x");
  assert.equal(whatsappLink("054-1234567 (נייד)", "x"), "https://wa.me/972541234567?text=x");
  assert.equal(whatsappLink("03-1234567", "x"), "https://wa.me/?text=x");
  for (const v of ["054-1234567", "+972 54 123 4567", "00972541234567", "972541234567@c.us", "03-1234567", "abc", ""]) {
    const want = waMobile(v.replace(/@c\.us$/, ""));
    assert.equal(alertMobile(v), want, v);
    assert.equal(incidents.israeliMobile(v.replace(/@c\.us$/, "")), want, v);
    assert.equal(meals.israeliMobile(v.replace(/@c\.us$/, "")), want, v);
  }
});
