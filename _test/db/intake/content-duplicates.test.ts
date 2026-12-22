// כפילות שלא לפי מספר ההזמנה, וכפילות ודאית שנסגרת לבד (בעלים 18.11.2026, אחר הצהריים):
// 1. פילטונה: הפקעות 1003459–61 נפתחו ידנית מהמייל, ובשדה "הזמנת לקוח" נכתב "a worker mail 12.11" (מבלט Dot151698). המייל נכנס אחר כך
//    לתור כ"הזמנה חדשה", כי הכפילות נבדקה רק לפי מספר. עכשיו: אותו לקוח + אותם פריטים / מבלט וכמויות + התאריך / השולח של המייל.
// 4. לקוח ו 4500048562 מול פקע 1003464: כפילות בביטחון גבוה מסומנת ככפילות לבד, לא נשארת ממתינה.
// המספרים של הפקעות כאן הם של מפעל הבדיקה; הכתובות אינן אמיתיות.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { setGateFetcher } from "@/lib/mes/mail/order-gate.server";
import { duplicateReason, hasOrderNumber, mailRef, refMatches, sameContent, sureDuplicate } from "@/lib/mes/mail/content-match";
import { contentKnown } from "@/lib/mes/mail/content-match.server";
import type { OrderUpdate } from "@/lib/mes/mail/order-update";
import type { PulledOrder } from "@/lib/mes/po-read";

process.env.XAI_API_KEY = "test-xai";
process.env.MAIL_AI = "off";
let gateCustomer = "פילטונה";
const fakeXai: typeof fetch = async (_url, init) => {
  const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: { type: string; text?: string }[] }[] };
  const texts = (req.messages?.[0]?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
  if (!texts[0]?.startsWith("אתה מסנן")) return new Response("reader not available in tests", { status: 500 });
  const orderNo = texts.slice(1).join("\n").match(/PO-[\w-]+|(?<!\d)45\d{8}(?!\d)/)?.[0] ?? "";
  const content = JSON.stringify({ isOrder: Boolean(orderNo), reason: "הזמנת רכש מלקוח", customer: gateCustomer, orderNo, items: [] });
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
};
setGateFetcher(fakeXai);
globalThis.fetch = fakeXai;

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const TAMIR = "user16@example.com";
const now = new Date();
const il = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", day: "numeric", month: "numeric" }).formatToParts(now);
const DAY = `${il.find((p) => p.type === "day")!.value}.${il.find((p) => p.type === "month")!.value}`;
/** מה שנכתב בשדה "הזמנת לקוח" כשהפקעות נפתחו ידנית: כמו "a worker mail 12.11", בתאריך של היום שבו הבדיקה רצה */
const FIELD = `a worker mail ${DAY}`;

const update = (over: Partial<OrderUpdate>): OrderUpdate => ({ kind: "already_open", orderNo: "4500048562", customer: "לקוח ו", state: "open", jobs: [{ jobNo: "1003464", screen: "floor", itemCode: "TEA-1", qty: 20000 }], diffs: [], markers: [], basis: "order", summary: "", text: "", ...over });

test("the rules: a free-text 'customer order' that points at a mail, what counts as the same content, and which duplicates close by themselves", () => {
  // "a worker mail 12.11": מפנה למייל, 12.11, tamir. אין בו מספר הזמנה
  assert.deepEqual(mailRef("a worker mail 12.11"), { mail: true, days: [{ day: 12, month: 11 }], names: ["tamir"] });
  assert.deepEqual(mailRef("מייל של עובד 12/11/26"), { mail: true, days: [{ day: 12, month: 11 }], names: ["עובד"] });
  assert.equal(mailRef("4500048562").mail, false);
  for (const text of ["a worker mail 12.11", "מייל 12/11/2026", "טלפוני", "", "לפי שיחה עם רונית"]) assert.equal(hasOrderNumber(text), false, text);
  for (const text of ["4500048562", "PO262710", "5351", "a worker mail 12.11 הזמנה 5351", "26/00081"]) assert.equal(hasOrderNumber(text), true, text);

  const ref = mailRef("a worker mail 12.11");
  // התאריך של המייל (±יום, בשעון ישראל), או השם של מי ששלח / העביר
  assert.equal(refMatches(ref, { dates: [new Date("2026-11-12T08:00:00Z")], people: [] }), "date");
  assert.equal(refMatches(ref, { dates: [new Date("2026-11-13T07:00:00Z")], people: [] }), "date");
  assert.equal(refMatches(ref, { dates: [new Date("2026-11-16T07:00:00Z")], people: ["a worker <user16@example.com>"] }), "name");
  assert.equal(refMatches(ref, { dates: [new Date("2026-11-16T07:00:00Z")], people: ["user46@example.com"] }), "");
  // טקסט שאינו מפנה למייל לא מתאים לפי תאריך בלבד
  assert.equal(refMatches(mailRef("12.11"), { dates: [new Date("2026-11-12T08:00:00Z")], people: [] }), "");

  const jobs = [
    { jobNo: "1003459", itemCode: "FIL-10", qty: 5000, dies: ["151698"] },
    { jobNo: "1003460", itemCode: "FIL-20", qty: 3000, dies: [] },
    { jobNo: "1003461", itemCode: "FIL-30", qty: 2000, dies: [] },
  ];
  const doc = [{ itemCode: "fil 10", qty: 5000, dies: [] }, { itemCode: "FIL-20", qty: 3000, dies: [] }, { itemCode: "FIL-30", qty: 2000, dies: [] }];
  assert.deepEqual(sameContent(doc, jobs)?.map((h) => [h.jobNo, h.by]), [["1003459", "item"], ["1003460", "item"], ["1003461", "item"]]);
  // כמות אחרת, או שורה שאין לה פקע: לא אותה הזמנה
  assert.equal(sameContent([{ ...doc[0]!, qty: 6000 }, doc[1]!, doc[2]!], jobs), null);
  assert.equal(sameContent([...doc, { itemCode: "FIL-40", qty: 100, dies: [] }], jobs), null);
  // המק״ט במסמך אחר (המק״ט של הלקוח), והמבלט אותו מבלט: Dot151698 = DOT151698 = 151698
  assert.deepEqual(sameContent([{ itemCode: "CUST-777", qty: 5000, dies: ["151698"] }], jobs)?.map((h) => [h.jobNo, h.by]), [["1003459", "die"]]);
  // מסמך של שורה אחת, והמבלט כתוב במייל ולא בשורה
  assert.deepEqual(sameContent([{ itemCode: "", qty: 5000, dies: [] }], jobs, ["151698"])?.map((h) => h.jobNo), ["1003459"]);
  // אותו פריט פעמיים במסמך לא "נמצא" פעמיים באותה פקע
  assert.equal(sameContent([doc[0]!, doc[0]!], jobs), null);

  const order = { customer: "לקוח ו", lines: [{}] };
  // לקוח ו 4500048562 מול פקע 1003464: אותו מספר, אותו לקוח, אותן שורות
  assert.equal(sureDuplicate(update({}), order), true);
  assert.equal(sureDuplicate(update({ basis: "document" }), order), true);
  assert.equal(duplicateReason(update({})), "כפילות – הזמנה 4500048562 כבר נפתחה, באותן שורות: פקע 1003464 · לקוח ו");
  // לא נסגר לבד: עדכון, סימן בנושא, הזמנה שהסתיימה (אולי חוזרת), לפי מבלט בלבד, לקוח שלא נקרא מהמסמך, לפי התוכן בלי הפניה למייל
  assert.equal(sureDuplicate(update({ kind: "update", diffs: [{ line: "TEA-1", jobNo: "1003464", field: "qty", change: "changed", old: "20,000", new: "25,000" }] }), order), false);
  assert.equal(sureDuplicate(update({ markers: ["change"] }), order), false);
  assert.equal(sureDuplicate(update({ state: "finished" }), order), false);
  assert.equal(sureDuplicate(update({ basis: "die" }), order), false);
  assert.equal(sureDuplicate(update({}), { customer: "", lines: [{}] }), false);
  assert.equal(sureDuplicate(update({ basis: "content" }), order), false);
  assert.equal(sureDuplicate(update({ basis: "content", sure: true }), order), true);
  assert.equal(sureDuplicate(null, order), false);
});

function fakeInbox() {
  const inbox = new Map<number, Buffer>();
  let next = 1;
  const add = (messageId: string, from: string, subject: string, body: string) => {
    const mime = [`Message-ID: <${messageId}>`, `From: ${from}`, "To: user4@example.com", `Subject: ${subject}`, `Date: ${now.toUTCString()}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", Buffer.from(body).toString("base64"), ""];
    inbox.set(next++, Buffer.from(mime.join("\r\n")));
  };
  const client: InboxClient = {
    uidValidity: 7,
    listNew: async (after, limit) => [...inbox.keys()].filter((u) => u > after).sort((a, b) => a - b).slice(0, limit),
    fetch: async (uid) => inbox.get(uid)!,
    label: async () => undefined,
    findUid: async () => null,
    trash: async () => undefined,
    close: async () => undefined,
  };
  setInboxOpener(async () => client);
  return { add };
}

async function plant(name: string, autoClose = true) {
  const uid = `cd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name })) as { plantId: string };
  await raw(`update members set can_approve_mail = true where plant_id = $1`, [p.plantId]);
  // הסגירה האוטומטית כבויה כברירת מחדל; הבעלים מדליק (כאן: דולקת, מלבד הבדיקה של המתג)
  if (autoClose) must(await (api as unknown as { intakeAutoClose: (i: { on: boolean }) => Promise<R<boolean>> }).intakeAutoClose({ on: true }));
  return p.plantId;
}
function due(): string {
  const d = new Date();
  d.setDate(d.getDate() + 30);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const open = async (customer: string, orderNo: string, lines: { itemCode: string; qty: number; description?: string }[]) =>
  must(await api.createPurchaseOrder({ customer, orderNo, dueDate: due(), spec: {}, lines: lines.map((l) => ({ description: l.itemCode, ...l })), registerCustomer: false })) as { jobNos: string[]; orderCode: string };

type Row = { id: string; kind: string; status: string; reason: string; decided_by_name: string; ambiguity: string; payload: string; subject: string };
const queue = async (plantId: string) =>
  (await raw(
    `select p.id, p.kind, p.status, coalesce(p.reason, '') as reason, coalesce(p.decided_by_name, '') as decided_by_name, p.ambiguity, p.payload, m.subject
     from mail_proposals p join mail_messages m on m.id = p.message_id where p.plant_id = $1 order by p.created_at`, [plantId],
  )) as Row[];
const bySubject = async (plantId: string, subject: string) => (await queue(plantId)).find((r) => r.subject === subject)!;
const forwardOf = (lines: string) => `From: Ronit <user104@example.com>\nSubject: הזמנה\n\n${lines}`;

const pulled = (customer: string, orderNo: string, lines: { itemCode: string; qty: number; description?: string }[]): PulledOrder => ({
  customer, taxId: "", contact: "", phone: "", email: "", address: "", city: "", orderNo, openedOn: "", dueDate: "", supplierNo: "", docTitle: "", endCustomer: "", notes: "",
  lines: lines.map((l) => ({ itemCode: l.itemCode, barcode: "", description: l.description ?? "", qty: String(l.qty), unitPrice: "", due: "", details: "" })),
  shipToName: "", shipToContact: "", shipToAddress: "", shipToCity: "", shipToPhone: "", supplierContact: "", supplierEmail: "", registryNote: "",
});

test("Filtuna: three jobs opened by hand with 'a worker mail <date>' in the customer-order field — the order document with its own PO number and the same three lines is the same order, and sure; with one more line in the document it is not found", async () => {
  const p = await plant("מפעל כפילות לפי תוכן — שלוש שורות");
  const made = await open("פילטונה", FIELD, [{ itemCode: "FIL-10", qty: 5000, description: "מארז פילטר Dot151698" }, { itemCode: "FIL-20", qty: 3000 }, { itemCode: "FIL-30", qty: 2000 }]);
  assert.equal(made.jobNos.length, 3);
  const mail = { at: now, from: TAMIR, fromName: "a worker", subject: "FW: הזמנה PO-88123", body: forwardOf("מצורפת הזמנה") };
  const doc = [{ itemCode: "FIL-10", qty: 5000 }, { itemCode: "FIL-20", qty: 3000 }, { itemCode: "FIL-30", qty: 2000 }];
  const found = (await contentKnown(p, pulled("פילטונה", "PO-88123", doc), mail)).known!;
  assert.deepEqual([found.kind, found.basis, found.sure, found.jobs.map((j) => j.jobNo)], ["already_open", "content", true, made.jobNos]);
  assert.equal(duplicateReason(found), `כפילות – אותה הזמנה כבר נפתחה ("${FIELD}"; אותם פריטים וכמויות): פקעות ${made.jobNos.join(", ")} · פילטונה`);
  assert.match(found.summary, /מבלט 151698/);
  // המסמך מביא רק שתיים מהשלוש: נמצא, אבל לא ודאי (אולי מייל אחר מאותו יום)
  const part = (await contentKnown(p, pulled("פילטונה", "PO-88123", doc.slice(0, 2)), mail)).known!;
  assert.deepEqual([part.sure, part.jobs.length], [false, 2]);
  assert.match(part.text, /עוד 1 פקעות שאינן במסמך/);
  // שורה שאין לה פקע: לא אותה הזמנה
  assert.equal((await contentKnown(p, pulled("פילטונה", "PO-88123", [...doc, { itemCode: "FIL-40", qty: 100 }]), mail)).known, null);
  // לקוח אחר עם אותם פריטים: לא
  assert.equal((await contentKnown(p, pulled("לקוח אחר", "PO-88123", doc), mail)).known, null);
  // המק״ט במסמך הוא של הלקוח, והמבלט אותו מבלט (Dot151698 בשורה של המסמך, "מארז פילטר Dot151698" בפקע)
  const single = await open("פילטונה", `mail ${DAY} רונית`, [{ itemCode: "FIL-80", qty: 7000, description: "מארז DOT151698" }]);
  const byDie = (await contentKnown(p, pulled("פילטונה", "PO-88124", [{ itemCode: "CUST-9912", qty: 7000, description: "מארז, מבלט Dot151698" }]), mail)).known!;
  assert.deepEqual([byDie.sure, byDie.jobs.map((j) => j.jobNo)], [true, single.jobNos]);
  assert.match(byDie.text, /אותן כמויות ואותו מבלט/);
  // מייל מלפני חודש: הפקעות נפתחו הרבה אחריו... עדיין אותה הזמנה, אבל התאריך כבר לא מתאים; השם כן
  const old = (await contentKnown(p, pulled("פילטונה", "PO-88123", doc), { ...mail, at: new Date(now.getTime() - 20 * 86_400_000) })).known!;
  assert.equal(old.sure, true, "by the sender's name");
  assert.match(old.text, /השם שנכתב שם הוא השולח של המייל/);
});

test("Filtuna, through the Gmail inbox: a job opened by hand with 'a worker mail <date>' — the mail itself, arriving later with its own PO number, is closed as a duplicate by the system; nothing is opened and the gate learns nothing", async () => {
  const p = await plant("מפעל כפילות לפי תוכן");
  gateCustomer = "פילטונה";
  const box = fakeInbox();
  try {
    must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
    const made = await open("פילטונה", FIELD, [{ itemCode: "FIL-10", qty: 5000, description: "מארז פילטר Dot151698" }]);
    const before = ((await raw(`select count(*)::int as n from orders where plant_id = $1`, [p])) as { n: number }[])[0]!.n;

    box.add("filtuna@gold", `a worker <${TAMIR}>`, "FW: הזמנה PO-88123", forwardOf('הזמנה מספר PO-88123\nמק"ט FIL-10 כמות 5000'));
    const res = must(await api.pullGmailNow());
    assert.deepEqual([res.saved, res.duplicates, res.failed], [0, 1, 0]);
    const item = await bySubject(p, "FW: הזמנה PO-88123");
    assert.deepEqual([item.kind, item.status, item.decided_by_name], ["already_open", "rejected", "מערכת"]);
    assert.equal(item.reason, `כפילות – אותה הזמנה כבר נפתחה ("${FIELD}"; אותם פריטים וכמויות): פקע ${made.jobNos[0]} · פילטונה`);
    const upd = JSON.parse(item.payload).update as OrderUpdate;
    assert.deepEqual([upd.basis, upd.sure, upd.jobs.map((j) => j.jobNo)], ["content", true, made.jobNos]);
    assert.match(upd.text, /התאריך שנכתב שם הוא התאריך של המייל/);
    const log = (await raw(`select detail, user_name from mail_events where plant_id = $1 and action = 'duplicate' and proposal_id = $2`, [p, item.id])) as { detail: string; user_name: string }[];
    assert.equal(log.length, 1);
    assert.match(log[0]!.detail, /^נסגר לבד — כפילות – אותה הזמנה כבר נפתחה/);
    assert.equal(((await raw(`select count(*)::int as n from orders where plant_id = $1`, [p])) as { n: number }[])[0]!.n, before, "nothing opened");
    assert.equal(((await raw(`select count(*)::int as n from mail_examples where plant_id = $1 and kind = 'negative'`, [p])) as { n: number }[])[0]!.n, 0);
  } finally {
    setInboxOpener(null);
  }
});

test("what is not closed by itself: a repeat order with its own PO number is a new order; free text that does not point at the mail waits as 'already opened'; other quantities stay a new order with a hint", async () => {
  const p = await plant("מפעל כפילות לפי תוכן — גבולות");
  gateCustomer = "פילטונה";
  const box = fakeInbox();
  try {
    must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
    // הזמנה קודמת של אותו פריט באותה כמות, עם מספר הזמנה משלה: הזמנה חוזרת אינה כפילות
    await open("פילטונה", "PO-70001", [{ itemCode: "FIL-50", qty: 4000 }]);
    box.add("repeat@filtuna", "Ronit <user104@example.com>", "הזמנה PO-70002", 'הזמנה מספר PO-70002\nמק"ט FIL-50 כמות 4000');
    // נפתחה ידנית "טלפוני": אותו תוכן, בלי הפניה למייל — ממתין לאדם
    const phone = await open("פילטונה", "טלפוני", [{ itemCode: "FIL-60", qty: 1500 }]);
    box.add("phone@filtuna", "Ronit <user104@example.com>", "הזמנה PO-70003", 'הזמנה מספר PO-70003\nמק"ט FIL-60 כמות 1500');
    // מפנה למייל הזה, אבל הכמות אחרת
    const other = await open("פילטונה", `${FIELD} ב`, [{ itemCode: "FIL-70", qty: 900 }]);
    box.add("qty@gold", `a worker <${TAMIR}>`, "FW: הזמנה PO-70004", forwardOf('הזמנה מספר PO-70004\nמק"ט FIL-70 כמות 1200'));
    const res = must(await api.pullGmailNow());
    assert.equal(res.failed, 0);

    const repeat = await bySubject(p, "הזמנה PO-70002");
    // נשארת הזמנה חדשה; החשד הקיים לכפילות (אותו פריט וכמות) רק חוסם אותה עד שאדם מחליט — היא לא נסגרת לבד
    assert.equal(repeat.kind, "new_order");
    assert.notEqual(repeat.status, "rejected");
    assert.equal(JSON.parse(repeat.payload).update, undefined);

    const waits = await bySubject(p, "הזמנה PO-70003");
    assert.deepEqual([waits.kind, waits.status], ["already_open", "pending"]);
    const upd = JSON.parse(waits.payload).update as OrderUpdate;
    assert.deepEqual([upd.basis, upd.sure, upd.jobs.map((j) => j.jobNo)], ["content", false, phone.jobNos]);

    const qty = await bySubject(p, "FW: הזמנה PO-70004");
    assert.deepEqual([qty.kind, qty.status], ["new_order", "pending"]);
    assert.match(qty.ambiguity, new RegExp(`פקע ${other.jobNos[0]} נפתחו עם "${FIELD} ב" בשדה הזמנת לקוח — אולי אותה הזמנה`));

  } finally {
    setInboxOpener(null);
  }
});

test("Custf 4500048562: the same number, the same customer and the same line as an open job is marked a duplicate by itself; another quantity is an update that waits; an item already waiting is closed on the next pull once the job exists; a manager's 'new order anyway' is left alone", async () => {
  const p = await plant("מפעל כפילות ודאית");
  gateCustomer = "לקוח ו";
  const box = fakeInbox();
  try {
    must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
    const made = await open("לקוח ו", "4500048562", [{ itemCode: "TEA-1", qty: 20000 }]);
    box.add("w1@wiss", "Buyer <user105@example.com>", "הזמנת רכש 4500048562", 'הזמנה מספר 4500048562\nמק"ט TEA-1 כמות 20000');
    box.add("w2@wiss", "Buyer <user105@example.com>", "הזמנת רכש 4500048562 כמות חדשה", 'הזמנה מספר 4500048562\nמק"ט TEA-1 כמות 25000');
    box.add("w3@wiss", "Buyer <user105@example.com>", "הזמנת רכש 4500048999", 'הזמנה מספר 4500048999\nמק"ט TEA-2 כמות 8000');
    const res = must(await api.pullGmailNow());
    assert.deepEqual([res.saved, res.duplicates, res.failed], [2, 1, 0]);

    const same = await bySubject(p, "הזמנת רכש 4500048562");
    assert.deepEqual([same.kind, same.status, same.decided_by_name], ["already_open", "rejected", "מערכת"]);
    assert.equal(same.reason, `כפילות – הזמנה 4500048562 כבר נפתחה, באותן שורות: פקע ${made.jobNos[0]} · לקוח ו`);
    const changed = await bySubject(p, "הזמנת רכש 4500048562 כמות חדשה");
    assert.deepEqual([changed.kind, changed.status], ["update", "pending"]);
    const fresh = await bySubject(p, "הזמנת רכש 4500048999");
    assert.deepEqual([fresh.kind, fresh.status], ["new_order", "pending"]);

    // ── הפריט ממתין בתור, ובינתיים הפקע נפתחה ידנית באותו מספר ובאותה שורה: במשיכה הבאה הוא נסגר לבד
    const later = await open("לקוח ו", "4500048999", [{ itemCode: "TEA-2", qty: 8000 }]);
    must(await api.pullGmailNow());
    // שמירת ההזמנה בודקת את התור (reconcile.server.ts) ולכן הפריט נסגר כבר ברגע שנפתחה ההזמנה, עם הסיבה "נפתח כ-<מספר ההזמנה אצלנו>"
    const closed = await bySubject(p, "הזמנת רכש 4500048999");
    assert.deepEqual([closed.status, closed.decided_by_name], ["rejected", "מערכת"]);
    assert.equal(closed.reason, `כפילות – נפתח כ-${later.orderCode} (אוטומטי)`);
    // העדכון לא נסגר
    assert.equal((await bySubject(p, "הזמנת רכש 4500048562 כמות חדשה")).status, "pending");

    // ── מנהל אמר "הזמנה חדשה בכל זאת": לא נסגר שוב
    await open("לקוח ו", "4500049100", [{ itemCode: "TEA-3", qty: 500 }]);
    box.add("w4@wiss", "Buyer <user105@example.com>", "הזמנת רכש 4500049100 מנה שנייה", 'הזמנה מספר 4500049100\nמק"ט TEA-3 כמות 500\nמנה שנייה');
    must(await api.pullGmailNow());
    const second = await bySubject(p, "הזמנת רכש 4500049100 מנה שנייה");
    assert.equal(second.status, "rejected", "closed by itself first");
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    must(await (api as any).releaseDuplicate({ id: second.id, reason: "מנה שנייה באותו מספר, אושר מול הלקוח" }));
    const back = await bySubject(p, "הזמנת רכש 4500049100 מנה שנייה");
    assert.deepEqual([back.kind, back.status, back.reason, back.decided_by_name], ["new_order", "pending", "", ""]);
    must(await api.pullGmailNow());
    assert.deepEqual([(await bySubject(p, "הזמנת רכש 4500049100 מנה שנייה")).status], ["pending"], "the manager's decision stands");
  } finally {
    setInboxOpener(null);
  }
});

test("the switch is off by default and only the owner turns it on: while it is off a sure duplicate waits as 'already opened' and nothing is closed by the system, at intake or on a later pull", async () => {
  const p = await plant("מפעל כפילות ודאית — מתג כבוי", false);
  gateCustomer = "לקוח ו";
  const box = fakeInbox();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const sw = (api as any).intakeAutoClose as (i: { on?: boolean }) => Promise<R<boolean>>;
  try {
    assert.equal(must(await sw({})), false, "off by default");
    must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
    await open("לקוח ו", "4500048562", [{ itemCode: "TEA-1", qty: 20000 }]);
    box.add("w1@wiss", "Buyer <user105@example.com>", "הזמנת רכש 4500048562", 'הזמנה מספר 4500048562\nמק"ט TEA-1 כמות 20000');
    const res = must(await api.pullGmailNow());
    assert.deepEqual([res.saved, res.duplicates], [1, 0]);
    must(await api.pullGmailNow());
    const waits = await bySubject(p, "הזמנת רכש 4500048562");
    assert.deepEqual([waits.kind, waits.status, waits.decided_by_name], ["already_open", "pending", ""]);
    // מי שאינו בעלים לא מדליק
    const office = `cd-o-${crypto.randomUUID().slice(0, 6)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'משרד', $2, true)`, [office, `${office}@t.test`]);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'משרד', 'manager', 'admin')`, [office, p]);
    const owner = ((await raw(`select user_id from members where plant_id = $1 and user_id <> $2 limit 1`, [p, office])) as { user_id: string }[])[0]!.user_id;
    asUser(office);
    assert.equal((await sw({ on: true })).ok, false);
    asUser(owner);
    assert.equal(must(await sw({})), false);
    // הבעלים מדליק: במשיכה הבאה הפריט שממתין נסגר
    assert.equal(must(await sw({ on: true })), true);
    must(await api.pullGmailNow());
    assert.equal((await bySubject(p, "הזמנת רכש 4500048562")).status, "rejected");
  } finally {
    setInboxOpener(null);
  }
});
