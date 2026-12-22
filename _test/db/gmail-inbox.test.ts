// תיבת ההזמנות ב־Gmail: חיבור עם סיסמה שגויה, קליטה שנשמרת לפני מחיקה, כשל שמירה שלא מוחק את המייל,
// כפילות לפי מזהה הודעה, וניתוק שלא מוחק את התור. תיבה מדומה במקום Gmail.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { GMAIL_LABEL, setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { setGateFetcher } from "@/lib/mes/mail/order-gate.server";

// xAI מדומה: השער מחליט "הזמנה" כשבנושא/בגוף יש "הזמנה", ומחזיר לקוח, מספר ופריט. קריאת הקובץ עצמה נכשלת (הטיוטה נבנית ממה שהשער זיהה)
process.env.XAI_API_KEY = "test-xai";
process.env.MAIL_AI = "off";
const gatePrompts: string[] = [];
const fakeXai: typeof fetch = async (_url, init) => {
  const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: { type: string; text?: string }[] }[] };
  const texts = (req.messages?.[0]?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
  if (!texts[0]?.startsWith("אתה מסנן")) return new Response("reader not available in tests", { status: 500 });
  gatePrompts.push(texts.join("\n"));
  const mail = texts.slice(1).join("\n");
  const isOrder = /הזמנה|PO-/.test(mail) && !/Security alert|התראת אבטחה/.test(mail);
  const orderNo = mail.match(/PO-[\w-]+/)?.[0] ?? "";
  const content = JSON.stringify(
    isOrder
      ? { isOrder: true, reason: "הזמנת רכש מלקוח", customer: "לקוח ד", orderNo, items: [{ item: "BOX-1", qty: "3000" }] }
      : { isOrder: false, reason: "התראת מערכת, לא הזמנה", customer: "", orderNo: "", items: [] },
  );
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
};
setGateFetcher(fakeXai);
globalThis.fetch = fakeXai;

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

const APP_PASS = "abcd efgh ijkl mnop";
/** תיבה מדומה: הודעות לפי UID, תוויות, ומה הועבר לאשפה */
function fakeInbox() {
  const inbox = new Map<number, Buffer>();
  const labels = new Map<number, string[]>();
  const trashed: number[] = [];
  let next = 1;
  const add = (messageId: string, subject: string, body: string, file?: { name: string; mime: string; data: string }, from = "Buyer <user76@example.com>") => {
    const boundary = "b1";
    const mime = file
      ? [
          `Message-ID: <${messageId}>`, `From: ${from}`, `Subject: ${subject}`, "MIME-Version: 1.0",
          `Content-Type: multipart/mixed; boundary="${boundary}"`, "", `--${boundary}`, "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "",
          Buffer.from(body).toString("base64"), `--${boundary}`, `Content-Type: ${file.mime}; name="${file.name}"`, `Content-Disposition: attachment; filename="${file.name}"`,
          "Content-Transfer-Encoding: base64", "", Buffer.from(file.data).toString("base64"), `--${boundary}--`, "",
        ].join("\r\n")
      : [`Message-ID: <${messageId}>`, `From: ${from}`, `Subject: ${subject}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", Buffer.from(body).toString("base64"), ""].join("\r\n");
    const uid = next++;
    inbox.set(uid, Buffer.from(mime));
    return uid;
  };
  const client: InboxClient = {
    uidValidity: 7,
    async listNew(after, limit) {
      return [...inbox.keys()].filter((u) => u > after).sort((a, b) => a - b).slice(0, limit);
    },
    async fetch(uid) {
      const m = inbox.get(uid);
      if (!m) throw new Error("no message");
      return m;
    },
    async label(uid, label) {
      labels.set(uid, [...(labels.get(uid) ?? []), label]);
    },
    async findUid(messageId) {
      const id = messageId.replace(/^<|>$/g, "");
      for (const [uid, m] of inbox) if (m.toString().includes(`Message-ID: <${id}>`)) return uid;
      return null;
    },
    async trash(uid) {
      inbox.delete(uid);
      trashed.push(uid);
    },
    async close() {},
  };
  setInboxOpener(async (_address, password) => {
    if (password !== APP_PASS.replace(/\s+/g, "")) throw new Error("[AUTHENTICATIONFAILED] Invalid credentials (Failure)");
    return client;
  });
  return { add, inbox, labels, trashed };
}

async function plant(name: string) {
  const uid = `gm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name }));
}

test("gmail inbox: a wrong password shows Google's error and stores nothing; the right one is stored encrypted and never shown", async () => {
  const p = await plant("מפעל תיבה");
  fakeInbox();
  fails(await api.connectGmail({ address: "user4@example.com", password: "wrong-password-1" }), /גוגל דחה את החיבור: \[AUTHENTICATIONFAILED\] Invalid credentials/);
  const none = must(await api.gmailStatus());
  assert.equal(none.status, "none");
  const ok = must(await api.connectGmail({ address: "user4@example.com", password: APP_PASS }));
  assert.equal(ok.connected, true);
  assert.equal(ok.address, "user4@example.com");
  assert.ok(!JSON.stringify(ok).includes("abcdefgh"), "the password is not returned to the screen");
  const row = (await raw(`select secret_enc from mailboxes where plant_id = $1 and source = 'gmail'`, [p.plantId]))[0] as any;
  assert.ok(row.secret_enc.startsWith("v1."), "stored encrypted");
  assert.ok(!row.secret_enc.includes("abcdefghijklmnop"));
  const logs = await raw(`select detail from mail_events where plant_id = $1`, [p.plantId]);
  assert.ok(!logs.some((l: any) => String(l.detail).includes("abcdefgh")), "the password is never written to the log");
  setInboxOpener(null);
});

test("gmail inbox: each message is saved with its files to the approval queue before it is labeled and deleted; duplicates do not come in again", async () => {
  const p = await plant("מפעל קליטה");
  const box = fakeInbox();
  must(await api.connectGmail({ address: "user4@example.com", password: APP_PASS }));
  const a = box.add("po-1@client", "הזמנה PO-555", "הזמנה מספר PO-555\nמק\"ט BOX-1 כמות 3000", { name: "spec.txt", mime: "text/plain", data: "מפרט" });
  const b = box.add("po-2@client", "הזמנה נוספת", "מק\"ט BOX-2 כמות 500");
  const res = must(await api.pullGmailNow());
  assert.equal(res.saved, 2);
  assert.deepEqual(box.trashed, [], "kept in Gmail for a week after saving");
  assert.ok(box.inbox.has(a) && box.inbox.has(b));
  assert.deepEqual(box.labels.get(a), [GMAIL_LABEL], "labeled as saved");
  const queued = await raw(
    `select p.kind, p.status, m.subject, m.from_address, (select count(*)::int from mail_files f where f.message_id = m.id) as files
     from mail_proposals p join mail_messages m on m.id = p.message_id where p.plant_id = $1 order by m.subject`, [p.plantId]);
  assert.equal(queued.length, 2);
  assert.ok(queued.every((q: any) => q.kind === "new_order" && q.status === "pending" && q.from_address === "user76@example.com"));
  assert.equal((queued.find((q: any) => q.subject === "הזמנה PO-555") as any).files, 1, "the attachment is stored in the queue");
  assert.equal(res.status.pending, 2, "waiting for approval");
  assert.equal(res.status.pulledTotal, 2);
  // שום הזמנה לא נפתחה בלי אישור מנהל
  assert.equal(((await raw(`select count(*)::int as n from orders where plant_id = $1 and order_no = 'PO-555'`, [p.plantId]))[0] as any).n, 0);
  // אותה הודעה שוב (אותו מזהה) — לא נכנסת פעמיים, רק נמחקת
  const again = box.add("po-1@client", "הזמנה PO-555", "שוב");
  const res2 = must(await api.pullGmailNow());
  assert.equal(res2.duplicates, 1);
  assert.equal(res2.saved, 0);
  assert.ok(!box.trashed.includes(again), "only labeled");
  assert.equal(((await raw(`select count(*)::int as n from mail_messages where plant_id = $1`, [p.plantId]))[0] as any).n, 2);
  // שבוע אחרי: מה שנקלט עובר לאשפה במשיכה הבאה; מה שלא הגיע הזמן — נשאר
  await raw(`update mail_messages set trash_after = now() - interval '1 minute' where plant_id = $1 and internet_message_id like '%po-1%'`, [p.plantId]);
  must(await api.pullGmailNow());
  assert.ok(box.trashed.includes(a), "a week after saving: to the trash");
  assert.ok(box.inbox.has(b), "not yet a week: still in Gmail");
  const t = (await raw(`select trash_after > now() + interval '6 days' as week from mail_messages where plant_id = $1 and internet_message_id like '%po-2%'`, [p.plantId]))[0] as any;
  assert.equal(t.week, true, "kept for 7 days");
  setInboxOpener(null);
});

test("gmail inbox: a failed save leaves the mail in the box (not deleted), shows the error, and the next pull takes it; disconnect stops pulling and keeps the queue", async () => {
  const p = await plant("מפעל כשל");
  const box = fakeInbox();
  must(await api.connectGmail({ address: "user4@example.com", password: APP_PASS }));
  const uid = box.add("po-9@client", "הזמנה שתיכשל", "מק\"ט BOX-9 כמות 100", { name: "a.txt", mime: "text/plain", data: "x" });
  await raw(`create or replace function _fail_mf() returns trigger language plpgsql as $$ begin raise exception 'disk full'; end $$`);
  await raw(`create trigger _fail_mf before insert on mail_files for each row execute function _fail_mf()`);
  try {
    const res = must(await api.pullGmailNow());
    assert.equal(res.failed, 1);
    assert.equal(res.saved, 0);
    assert.ok(box.inbox.has(uid), "not deleted when the save failed");
    assert.equal(box.trashed.length, 0);
    assert.match(res.status.lastError, /disk full/);
    assert.equal(res.status.failedTotal, 1);
    assert.equal(((await raw(`select count(*)::int as n from mail_messages where plant_id = $1`, [p.plantId]))[0] as any).n, 0, "nothing half-saved");
  } finally {
    await raw(`drop trigger _fail_mf on mail_files`);
  }
  const retry = must(await api.pullGmailNow());
  assert.equal(retry.saved, 1);
  assert.ok(box.inbox.has(uid) && (box.labels.get(uid) ?? []).length > 0, "saved on retry, labeled, kept a week");
  assert.equal(retry.status.lastError, "");

  // ניתוק: אין משיכה, התור נשאר
  const off = must(await api.disconnectGmail());
  assert.equal(off.connected, false);
  box.add("po-10@client", "אחרי ניתוק", "x");
  const none = must(await api.pullGmailNow());
  assert.equal(none.ran, false);
  assert.equal(none.status.pending, 1, "the queue stays after disconnect");
  assert.equal(((await raw(`select secret_enc from mailboxes where plant_id = $1 and source = 'gmail'`, [p.plantId]))[0] as any).secret_enc, "");
  setInboxOpener(null);
});

test("gmail order already in the system: found in release or in the open screen it is blocked with where/what, opens only after an explicit decision; a truly new order goes to normal approval", async () => {
  const p = await plant("מפעל כפילויות");
  await raw(`update members set can_approve_mail = true where plant_id = $1`, [p.plantId]);
  const box = fakeInbox();
  must(await api.connectGmail({ address: "user4@example.com", password: APP_PASS }));
  const newOrder = async (orderNo: string, itemCode: string, qty: number) => {
    const jobNo = String(800000 + Math.floor(Math.random() * 99999));
    return { jobNo, id: must(await api.createOrder({ jobNo, orderNo, customer: "לקוח ד", itemCode, description: itemCode, qty, gross: qty, dueDate: "2026-12-01" })).id };
  };
  const inRelease = await newOrder("73/050929", "52361", 5000);
  must(await api.advanceOrder({ orderId: inRelease.id, qty: 5000, gross: 5000 })); // במסך השחרור
  const inOpen = await newOrder("PO-OPEN-1", "52148", 2000); // במסך הפתיחה (בלי פקע)

  // שלוש הודעות; את ההזמנה שזוהתה קובעים כאן (הקורא עצמו נבדק בנפרד)
  box.add("d1@client", "הזמנה 73/050929", "x");
  box.add("d2@client", "הזמנה PO-OPEN-1", "x");
  box.add("d3@client", "הזמנה חדשה", "x");
  must(await api.pullGmailNow());
  const props = await raw(`select p.id, m.subject from mail_proposals p join mail_messages m on m.id = p.message_id where p.plant_id = $1`, [p.plantId]) as any[];
  const idOf = (subject: string) => props.find((x) => x.subject === subject).id as string;
  // kind חוזר ל־new_order: כאן נבדקת הבדיקה שלפני הפתיחה. מספר שכבר קיים אצל אותו לקוח מסווג כבר בקליטה (intake/order-update.test.ts)
  const setOrder = (id: string, order: object) => raw(`update mail_proposals set payload = $1, kind = 'new_order', status = 'pending', ambiguity = '' where id = $2`, [JSON.stringify({ order }), id]);
  const order = (orderNo: string, customer: string, itemCode: string, qty: number) => ({ customer, orderNo, lines: [{ itemCode, barcode: "", description: "", qty: String(qty), unitPrice: "", due: "", details: "" }], foreign: false, layoutNotes: [] });
  await setOrder(idOf("הזמנה 73/050929"), order("73-050929", "לקוח ד בע\"מ", "52361", 5000));
  await setOrder(idOf("הזמנה PO-OPEN-1"), order("PO-OPEN-1", "לקוח אחר", "99999", 1));
  await setOrder(idOf("הזמנה חדשה"), order("PO-NEW-9", "לקוח ד", "77777", 100));

  // כבר בשחרור: חשד חזק (מספר + לקוח + מק״ט), לא נפתח, ומוצג איפה ובאיזה מספר
  const e1 = fails(await api.approveProposal({ id: idOf("הזמנה 73/050929"), edits: {} }), /לא נפתח: חשד חזק לכפילות: במסך השחרור · פקע/);
  assert.ok(e1.includes(inRelease.jobNo), e1);
  const blocked = (await raw(`select status, payload from mail_proposals where id = $1`, [idOf("הזמנה 73/050929")]))[0] as any;
  assert.equal(blocked.status, "blocked");
  const hits = JSON.parse(blocked.payload).duplicates;
  assert.equal(hits[0].screen, "release");
  assert.equal(hits[0].strength, "strong");
  // אישור בלי החלטה — חסום; החלטה מפורשת עם סיבה — ואז נפתח
  fails(await api.approveProposal({ id: idOf("הזמנה 73/050929"), edits: {} }), /כפילות/);
  must(await api.releaseDuplicate({ id: idOf("הזמנה 73/050929"), reason: "הזמנה נוספת באותו מספר, אושר מול הלקוח" }));
  assert.ok(must(await api.approveProposal({ id: idOf("הזמנה 73/050929"), edits: {} })).order);

  // כבר בפתיחת פק״ע: מספר בלבד — חשד (לא חזק), במסך פתיחת הפק״ע
  fails(await api.approveProposal({ id: idOf("הזמנה PO-OPEN-1"), edits: {} }), /חשד לכפילות: במסך פתיחת הפק״ע/);
  const open = JSON.parse(((await raw(`select payload from mail_proposals where id = $1`, [idOf("הזמנה PO-OPEN-1")]))[0] as any).payload).duplicates;
  assert.equal(open[0].screen, "open");
  assert.equal(open[0].strength, "suspect");
  assert.equal(open[0].jobNo, inOpen.jobNo);
  // דחייה עובדת גם בחסום
  must(await api.rejectProposal({ id: idOf("הזמנה PO-OPEN-1"), reason: "כפילות, כבר במערכת" }));

  // הזמנה שבאמת חדשה: אישור רגיל
  const fresh = must(await api.approveProposal({ id: idOf("הזמנה חדשה"), edits: {} }));
  assert.equal(fresh.order?.orderNo, "PO-NEW-9");
  // נפתחה טיוטה במסך הפתיחה — ההצעה עדיין ממתינה (ביטול בלי שמירה לא סוגר אותה); נשמרה — טופלה
  const statusOf = async (id: string) => ((await raw(`select status, result from mail_proposals where id = $1`, [id]))[0] as { status: string; result: string });
  assert.equal(fresh.proposalId, idOf("הזמנה חדשה"));
  assert.equal((await statusOf(idOf("הזמנה חדשה"))).status, "pending", "opening the draft does not mark it handled");
  const saved = must(
    await api.createPurchaseOrder({
      customer: "לקוח מהמייל", orderNo: "PO-NEW-9", dueDate: "2026-12-01", spec: {},
      lines: [{ itemCode: "BOX-NEW", description: "קופסה", qty: 100 }],
      registerCustomer: false, mailProposalId: fresh.proposalId,
    }),
  );
  const after = await statusOf(idOf("הזמנה חדשה"));
  assert.equal(after.status, "approved");
  assert.match(after.result, new RegExp(`נפתחה הזמנה ${saved.orderCode.replace("/", "\\/")}`));
  setInboxOpener(null);
});

test("xAI gate: Google alerts already queued are taken out; a new alert is neither queued nor deleted; an order file reaches approval and only approval moves it to order opening; rejections and misses teach the next pull", async () => {
  const p = await plant("מפעל שער");
  await raw(`update members set can_approve_mail = true where plant_id = $1`, [p.plantId]);
  const box = fakeInbox();
  must(await api.connectGmail({ address: "user4@example.com", password: APP_PASS }));
  const boxId = `gmail-${p.plantId}`;

  // התראה שנמשכה לפני שהיה שער ונכנסה לתור (כמו בתיבה האמיתית)
  const oldMsg = crypto.randomUUID();
  const oldProp = crypto.randomUUID();
  await raw(`insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state)
             values ($1, $2, $3, 'gmail:old-alert', 'old-alert', 'user77@example.com', 'Security alert', 'A new sign-in on Windows', 'processed')`, [oldMsg, p.plantId, boxId]);
  await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', 'הזמנה מהמייל', '{"order":null}', 'pending')`, [oldProp, p.plantId, oldMsg]);

  // בתיבה: התראת אבטחה חדשה של גוגל, ומייל עם קובץ הזמנה
  const raw2 = (from: string, subject: string, body: string, file?: { name: string; mime: string; data: string }) => {
    const uid = box.add(`${crypto.randomUUID()}@x`, subject, body, file);
    box.inbox.set(uid, Buffer.from(box.inbox.get(uid)!.toString().replace("From: Buyer <user76@example.com>", `From: ${from}`)));
    return uid;
  };
  const alert = raw2("Google <user77@example.com>", "Security alert", "2-Step Verification turned on");
  const orderMail = raw2("Buyer <user76@example.com>", "הזמנת רכש PO-4411", "מצורפת הזמנה", { name: "PO_4411.png", mime: "image/png", data: "fake-png-bytes" });

  const res = must(await api.pullGmailNow());
  assert.equal(res.reviewed, 1, "the old queued alert went through xAI");
  const old = (await raw(`select status, decided_by_name, reason from mail_proposals where id = $1`, [oldProp]))[0] as any;
  assert.equal(old.status, "rejected");
  assert.equal(old.decided_by_name, "xAI");
  assert.match(old.reason, /לא הזמנה/);
  assert.equal(res.notOrders, 1);
  assert.ok(box.inbox.has(alert), "the alert is not deleted");
  assert.ok(!box.trashed.includes(alert));
  assert.equal(((await raw(`select state from mail_messages where internet_message_id like $1`, [`%`]))as any[]).filter((m) => m.state === "skipped").length, 1, "recorded as not an order, not queued");
  assert.equal(res.saved, 1);
  assert.ok(box.inbox.has(orderMail) && (box.labels.get(orderMail) ?? []).includes(GMAIL_LABEL), "the order mail is queued, labeled, and kept a week");

  // מה שהגיע לאישור: ההזמנה עם הקובץ, ומה שזוהה. לא נפתחה הזמנה
  const queued = (await raw(`select p.id, p.payload from mail_proposals p join mail_messages m on m.id = p.message_id where p.plant_id = $1 and p.status = 'pending'`, [p.plantId])) as any[];
  assert.equal(queued.length, 1);
  const payload = JSON.parse(queued[0].payload);
  assert.equal(payload.gate.isOrder, true);
  assert.equal(payload.order.orderNo, "PO-4411");
  assert.equal(((await raw(`select count(*)::int as n from orders where plant_id = $1 and order_no = 'PO-4411'`, [p.plantId]))[0] as any).n, 0, "nothing opened before approval");
  // אישור: מעביר לטיוטה במסך פתיחת ההזמנה — עדיין לא נפתחה
  const ok = must(await api.approveProposal({ id: queued[0].id, edits: {} }));
  assert.equal(ok.order?.orderNo, "PO-4411");
  assert.match(ok.result, /טיוטת הזמנה/);
  assert.equal(((await raw(`select count(*)::int as n from orders where plant_id = $1 and order_no = 'PO-4411'`, [p.plantId]))[0] as any).n, 0, "still not opened — the manager saves it in the order screen");

  // דחייה = דוגמה שלילית, ונכנסת לבקשה של המשיכה הבאה
  raw2("Promo <user78@example.com>", "הזמנה מיוחדת: 20% הנחה", "מבצע");
  must(await api.pullGmailNow());
  const promo = (await raw(`select id from mail_proposals where plant_id = $1 and status = 'pending'`, [p.plantId]))[0] as any;
  must(await api.rejectProposal({ id: promo.id, reason: "פרסומת, לא הזמנה" }));
  const neg = (await raw(`select sender, subject from mail_examples where plant_id = $1 and kind = 'negative'`, [p.plantId])) as any[];
  assert.deepEqual(neg.map((e) => e.sender), ["user78@example.com"]);
  gatePrompts.length = 0;
  raw2("Promo <user78@example.com>", "הזמנה מיוחדת שוב", "מבצע");
  must(await api.pullGmailNow());
  assert.ok(gatePrompts.some((t) => t.includes("לא הזמנה — שולח user78@example.com")), "the rejection is used on the next pull");

  // פספוס: מייל שסומן "לא הזמנה" ואז ההזמנה נפתחה ידנית — דוגמה חיובית
  raw2("Office <user79@example.com>", "Security alert PO-7788", "שלחנו את ההזמנה בקובץ"); // xAI המדומה מסמן לא הזמנה
  must(await api.pullGmailNow());
  must(await api.createOrder({ jobNo: String(900000 + Math.floor(Math.random() * 9999)), orderNo: "PO-7788", customer: "לקוח", itemCode: "X-1", description: "x", qty: 100, gross: 100, dueDate: "2026-12-01" }));
  const pos = (await raw(`select sender, subject from mail_examples where plant_id = $1 and kind = 'positive'`, [p.plantId])) as any[];
  assert.deepEqual(pos.map((e) => e.sender), ["user79@example.com"]);
  gatePrompts.length = 0;
  raw2("Office <user79@example.com>", "הזמנה PO-7790", "x");
  must(await api.pullGmailNow());
  assert.ok(gatePrompts.some((t) => t.includes("כן הזמנה — שולח user79@example.com")), "the miss is used on the next pull");

  // "זו הזמנה, פספסת": מהרשימה של מה שסונן — דוגמה חיובית, והמייל (עם הקובץ) עובר לתור האישור
  const missedUid = raw2("Supplier <user80@example.com>", "Security alert מצורף קובץ", "בקשה מצורפת", { name: "req.txt", mime: "text/plain", data: "מק\"ט Z-9 כמות 700" });
  must(await api.pullGmailNow());
  const list = must(await api.listFilteredMail());
  const item = list.find((m: any) => m.from === "user80@example.com")!;
  assert.ok(item, "the filtered mail is listed for review");
  const marked = must(await api.markMissedOrder(item.id));
  assert.equal(marked.requeued, true);
  assert.ok(!must(await api.listFilteredMail()).some((m: any) => m.id === item.id), "no longer in the filtered list");
  const back = (await raw(`select p.status, (select count(*)::int from mail_files f where f.message_id = m.id) as files, p.payload
    from mail_proposals p join mail_messages m on m.id = p.message_id where p.plant_id = $1 and m.from_address = 'user80@example.com'`, [p.plantId]))[0] as any;
  assert.equal(back.status, "pending", "waiting for approval");
  assert.equal(back.files, 1, "with its file");
  assert.equal(((await raw(`select count(*)::int as n from mail_examples where plant_id = $1 and kind = 'positive' and sender = 'user80@example.com'`, [p.plantId]))[0] as any).n, 1);
  assert.ok((box.labels.get(missedUid) ?? []).includes(GMAIL_LABEL));
  gatePrompts.length = 0;
  raw2("Supplier <user80@example.com>", "עוד בקשה", "x");
  must(await api.pullGmailNow());
  assert.ok(gatePrompts.some((t) => t.includes("כן הזמנה — שולח user80@example.com")), "learned for the next pull");
  setInboxOpener(null);
});

test("gmail: the same mail forwarded from two 365 boxes (office, gil) comes in once; twins already in the queue are merged", async () => {
  const p = await plant("מפעל העברות");
  const box = fakeInbox();
  must(await api.connectGmail({ address: "user4@example.com", password: APP_PASS }));
  const order = "הזמנה חדשה\n* לקוח: שרלי Rx Box\n* שם העבודה: Amir_Popaya_Sultan_Comb\n* מבלט קיים: MY164687\n* כמות: 10,000 גיליונות נטו.";
  // שתי העברות: מזהה הודעה אחר, שולח אחר, כותרות העברה אחרות — אותו תוכן
  const a = box.add("fw-office@x", "FW: RX Box - Amir_Popaya_Sultan_Comb", `מאת: tamir <user16@example.com>\nאל: Office\n${order}`);
  const b = box.add("fw-gil@x", "FW: RX Box - Amir_Popaya_Sultan_Comb", `מאת: tamir <user16@example.com>\nאל: the former IT person\n${order}`);
  const res = must(await api.pullGmailNow());
  assert.equal(res.saved, 1, "one proposal");
  assert.equal(res.duplicates, 1, "the second copy is a duplicate");
  assert.ok((box.labels.get(a) ?? []).length && (box.labels.get(b) ?? []).length, "both labeled");
  const queued = await raw(`select count(*)::int as n from mail_proposals where plant_id = $1 and status in ('pending', 'blocked')`, [p.plantId]);
  assert.equal((queued[0] as any).n, 1);

  // שני תאומים שנכנסו לתור לפני הזיהוי לפי תוכן: במשיכה הבאה נשארת אחת
  const mailboxId = `gmail-${p.plantId}`;
  for (const [i, from] of ["user18@example.com", "user46@example.com"].entries()) {
    const mid = crypto.randomUUID();
    await raw(`insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state)
               values ($1, $2, $3, $4, $4, $5, 'FW: הזמנת טובין:5327', 'הזמנה מצורפת, מגש 4 רולים', 'processed')`, [mid, p.plantId, mailboxId, `old-${i}`, from]);
    await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', 'הזמנה', '{}', 'pending')`, [crypto.randomUUID(), p.plantId, mid]);
  }
  must(await api.pullGmailNow());
  const left = (await raw(`select p.status, p.reason from mail_proposals p join mail_messages m on m.id = p.message_id where p.plant_id = $1 and m.subject like '%5327%' order by m.created_at`, [p.plantId])) as any[];
  assert.deepEqual(left.map((x) => x.status).sort(), ["pending", "rejected"]);
  assert.match(left.find((x) => x.status === "rejected").reason, /כפילות: אותו מייל הגיע גם/);
  setInboxOpener(null);
});

test("gmail: a reply in the thread of an order already taken in (RE: … without a new PDF) is a duplicate, not a new order — no AI; a reply with a new PDF is checked as usual", async () => {
  const p = await plant("מפעל שרשור");
  const box = fakeInbox();
  must(await api.connectGmail({ address: "user4@example.com", password: APP_PASS }));
  box.add("tovin-5321@x", "הזמנת טובין:5321 - מכסה לאריזת מוס", "הזמנה מצורפת PO-5321", { name: "Tovin_5321.pdf", mime: "application/pdf", data: "%PDF-1.4 not really" });
  assert.equal(must(await api.pullGmailNow()).saved, 1);
  const before = gatePrompts.length;
  const reply = box.add("re-5321@x", "RE: הזמנת טובין:5321 - מכסה לאריזת מוס", "תודה, ההזמנה התקבלה. מתי האספקה?");
  const fwd = box.add("fw-5321@x", "FW: הזמנת טובין:5321 - מכסה לאריזת מוס", "הזמנה מעודכנת PO-5321-B", { name: "Tovin_5321_v2.pdf", mime: "application/pdf", data: "%PDF-1.4 v2" });
  const res = must(await api.pullGmailNow());
  assert.equal(res.duplicates, 1, "the reply is a duplicate");
  assert.equal(res.saved, 1, "the forward with a new PDF is checked and taken in");
  assert.equal(gatePrompts.length - before, 1, "only the new PDF went to the AI");
  assert.ok((box.labels.get(reply) ?? []).length && (box.labels.get(fwd) ?? []).length);
  const queued = await raw(`select count(*)::int as n from mail_proposals where plant_id = $1 and status in ('pending', 'blocked')`, [p.plantId]);
  assert.equal((queued[0] as any).n, 2);
  setInboxOpener(null);
});

test("dies from mail: a die supplier (mavlet) — no AI, not an order; new dies (A1234 / DGLW7001) wait as 'ordered' with a task for the prepress manager, a die in stock is left; 'נשלח' on an ordered die — a note and a task, the status stays; a customer order with a new DOT — the same; 'הסרה' and 'קליטה במחסן' close the tasks; the production manager sees the prepress tasks", async () => {
  const p = await plant("מפעל מבלטים ממייל");
  const box = fakeInbox();
  must(await api.connectGmail({ address: "user4@example.com", password: APP_PASS }));
  must(await api.addDie({ dot: "DOT 445566", location: "מדף 1" }));
  const dieOf = async (key: string) => (await raw(`select id, status, location from dies where plant_id = $1 and dot_key = $2`, [p.plantId, key]))[0] as any;
  const tasks = async () => (await raw(`select title, status, assignee_role from tasks where plant_id = $1 order by created_at`, [p.plantId])) as any[];
  const before = gatePrompts.length;
  box.add("mv-1@x", "הזמנת מבלטים 2611", "שלום, המבלטים A1234 ו־DGLW7001 בייצור. גם DOT445566 תוקן. מק״ט V1210.", undefined, "Mavlet <user81@example.com>");
  const r1 = must(await api.pullGmailNow());
  assert.equal(r1.saved, 0, "not an order");
  assert.equal(gatePrompts.length, before, "no AI for a die supplier");
  assert.equal((await dieOf("A1234"))?.status, "ordered");
  assert.equal((await dieOf("DGLW7001"))?.status, "ordered");
  assert.equal((await dieOf("V1210")), undefined, "an item code is not a die");
  assert.equal((await dieOf("445566")).status, "stock", "a die in stock is left as is");
  let t = await tasks();
  assert.equal(t.length, 2);
  assert.ok(t.every((x) => x.assignee_role === "prepress" && /^מבלט חדש .* — לאשר/.test(x.title)));
  // הספק: נשלח — הערה ומשימה, הסטטוס נשאר
  box.add("mv-2@x", "RE: הזמנת מבלטים 2611", "המבלט A1234 נשלח היום", undefined, "Mavlet <user81@example.com>");
  must(await api.pullGmailNow());
  assert.equal((await dieOf("A1234")).status, "ordered", "arrival is set only when received with a place");
  t = await tasks();
  assert.equal(t.length, 3);
  assert.ok(t.some((x) => /A1234 — הספק מודיע שנשלח \/ הגיע/.test(x.title)));
  const events = await raw(`select note from die_events where die_id = $1 and kind = 'mail'`, [(await dieOf("A1234")).id]);
  assert.equal(events.length, 2);
  // הזמנת לקוח עם מבלט חדש
  box.add("cu-1@x", "הזמנה PO-9001", "הזמנה חדשה: 2000 קופסאות, מבלט DOT 556677 (חדש), מבלט 445566 קיים");
  assert.equal(must(await api.pullGmailNow()).saved, 1, "the order itself is taken in as usual");
  assert.equal((await dieOf("556677"))?.status, "ordered");
  t = await tasks();
  assert.equal(t.length, 4);
  // רשימת "ממתין למבלט"
  const waiting = must(await api.orderedDies());
  assert.deepEqual(waiting.map((d) => d.dot).sort(), ["A1234", "DGLW7001", "DOT556677"].sort());
  assert.ok(waiting.every((d) => d.fromMail));
  // מנהל ייצור רואה את משימות קדם הדפוס
  const me = ((await raw(`select user_id from members where plant_id = $1`, [p.plantId]))[0] as any).user_id;
  await raw(`update members set roles = 'production' where user_id = $1 and plant_id = $2`, [me, p.plantId]);
  assert.equal(must(await api.listTasks({ scope: "mine" })).rows.length, 4, "production sees the prepress tasks");
  await raw(`update members set roles = 'sales' where user_id = $1 and plant_id = $2`, [me, p.plantId]);
  assert.equal(must(await api.listTasks({ scope: "mine" })).rows.length, 0, "sales does not");
  await raw(`update members set roles = 'prepress' where user_id = $1 and plant_id = $2`, [me, p.plantId]);
  assert.equal(must(await api.listTasks({ scope: "mine" })).rows.length, 4, "the prepress manager sees them");
  // הסרה: לא שלנו — נמחק, המשימה נסגרת
  must(await api.dismissDie((await dieOf("DGLW7001")).id));
  assert.equal(await dieOf("DGLW7001"), undefined);
  // קליטה במחסן: הגיע — המשימות שלו נסגרות
  const got = must(await api.addDie({ dot: "A1234", location: "מדף 3" }));
  assert.equal(got.arrived, true);
  t = await tasks();
  const open = t.filter((x) => x.status !== "done").map((x) => x.title);
  assert.deepEqual(open.length, 1, `only the customer's die is still open: ${open.join(" | ")}`);
  assert.match(open[0], /556677/);
  setInboxOpener(null);
});

test("die numbers in mail text: 'מבלט' / DOT / die + number, known shapes (DGLW6583, MY171593, DOT163005); one letter + 4 digits only from a die supplier or next to 'מבלט' — item codes like V1210 are not dies", async () => {
  const { diesInMail } = await import("@/lib/mes/rules/dies");
  assert.deepEqual(diesInMail("מצורף שרטוט מבלט A1234 להזמנה", false), ["A1234"]);
  assert.deepEqual(diesInMail("Dear the former IT person, die no. A1234 shipped today. Also B5678.", true), ["A1234", "B5678"]);
  assert.deepEqual(diesInMail("V1210 US10 A1234", false), []);
  assert.deepEqual(diesInMail("PAC STAGE, V1210,WHITE - מבלט: DGLW6583", false), ["DGLW6583"]);
  assert.deepEqual(diesInMail("הזמנה: 3000 קופסאות MY171593, DOT 163005, Dot164433", false).sort(), ["DOT163005", "DOT164433", "MY171593"].sort());
  assert.deepEqual(diesInMail("מבלט חדש ללקוח", false), []);
  assert.deepEqual(diesInMail("מבלט מס' 163005 נשלח", true), ["163005"]);
});

test("die mails as they really come (intake check 11–14.10): Oman Laser's quote with the dies in the file names (DOT167178_v2.pdf, DOT167178-T_v2.pdf — one die), prepress writing to Mavlet (the supplier only in 'To:') about X2975, and Mavlet's 'X3260 לא קריא (W9206)' — all are die mails, no AI, the dies wait with a task; the quote number S09824 is not a die", async () => {
  const p = await plant("מפעל מבלטים אמיתיים");
  const box = fakeInbox();
  must(await api.connectGmail({ address: "user4@example.com", password: APP_PASS }));
  const pdf = (name: string) => ({ name, mime: "application/pdf", data: "%PDF-1.4 x" });
  const withTo = (uid: number, to: string) => box.inbox.set(uid, Buffer.from(box.inbox.get(uid)!.toString().replace(/(From: [^\r\n]*\r\n)/, `$1To: ${to}\r\n`)));
  const before = gatePrompts.length;
  box.add("om-1@x", "הצעת מחיר לפרויקט משק לין - מארז במות (סוכנת ב)", "מצורפת הצעת מחיר S09824 ושרטוטים", pdf("DOT167178-T_v2.pdf"), "Oman <user82@example.com>");
  box.add("om-2@x", "הצעת מחיר לפרויקט משק לין - מארז במות (סוכנת ב) - המשך", "שרטוט נוסף", pdf("DOT167198_v2.pdf"), "Oman <user82@example.com>");
  withTo(box.add("pp-1@x", "Fwd: Emailing: X2975.cf2, x2975-1-1.pdf, x2975-A4.pdf ברזילי מספרות", "מצורפים קבצים למבלט", pdf("x2975-A4.pdf"), "Prepress <user83@example.com>"), "Mavlet <user84@example.com>");
  box.add("mv-3@x", "X3260 לא קריא (W9206)", "הבעלים ועובד, שלום מצ\"ב שרטוט יחידה ופיזור למבלט לא קריא + W9206 שיפור תחתית בקשה לשלוח אישור לביצוע מבלט", pdf("X3260 A4.pdf"), "Mavlet <user84@example.com>");
  const r = must(await api.pullGmailNow());
  assert.equal(r.saved, 0, "none of them is an order");
  assert.equal(gatePrompts.length, before, "no AI");
  const dies = ((await raw(`select dot_key, status from dies where plant_id = $1 order by dot_key`, [p.plantId])) as any[]).map((d) => `${d.dot_key}:${d.status}`);
  assert.deepEqual(dies, ["167178:ordered", "167198:ordered", "W9206:ordered", "X2975:ordered", "X3260:ordered"]);
  const tasks = await raw(`select title from tasks where plant_id = $1`, [p.plantId]);
  assert.equal(tasks.length, 5, "one task per die");
  setInboxOpener(null);
});

test("die numbers from the real Gmail (14.10): Oman's 'ק.אומן 134511' with MTA134511.pdf is one die; 'ק.אומן 167178, 167198' — two; DOT167203-T.pdf; a die already in the store as MTA134577 is not new when mailed as 'ק.אומן 134577'; '158148_gold.pdf' in a mail that says 'דוגמה קודמת + מבלט' is die 158148, but 15096_10_26.pdf is not", async () => {
  const { diesInMail } = await import("@/lib/mes/rules/dies");
  const { noteMailDies } = await import("@/lib/mes/mail/die-mail.server");
  assert.deepEqual(diesInMail("מצ\"ב ק.אומן 134511. בברכה\nMTA134511.pdf", true), ["134511"]);
  assert.deepEqual(diesInMail("שרטוטים מצורפים ק.אומן 167178, 167198. בברכה, אפי", true), ["167178", "167198"]);
  assert.deepEqual(diesInMail("RE: דגניה 8614028 מק\"ט-8N78022001\nDOT167203-T.pdf", true), ["DOT167203"]);
  const p = await plant("מפעל מבלטים מג׳ימייל");
  await raw(`insert into dies (id, plant_id, dot, dot_key, status, location) values ($1, $2, 'MTA134577', 'MTA134577', 'stock', 'מדף 3')`, [crypto.randomUUID(), p.plantId]);
  const r1 = await noteMailDies(p.plantId, { sender: "user82@example.com", subject: "RE: שרטוט", body: "מצ\"ב ק.אומן 134577" }, "supplier");
  assert.deepEqual(r1.created, [], "MTA134577 in the store is the same die");
  const r2 = await noteMailDies(p.plantId, { sender: "user85@example.com", subject: "הזמנת רכש מס׳ 1855 - קורטקס מארז איפלוט", body: "מעבירה אליכם דוגמה קודמת + מבלט", files: ["158148_gold.pdf", "15096_10_26.pdf", "image.png"] }, "customer");
  assert.deepEqual(r2.created, ["158148"]);
});

test("'פריסה' is another way to say the die number (user, 14.10): 'FW: פריסה 158148' → die 158148; 'פריסה 1:1' is not a die", async () => {
  const { diesInMail } = await import("@/lib/mes/rules/dies");
  assert.deepEqual(diesInMail("FW: פריסה 158148", false), ["158148"]);
  assert.deepEqual(diesInMail("בקשה לפריסה 1:1 למבלט", false), []);
});

test("Gmail stuck on one mail (14.10: the AI answered 400 invalid_image on every pull, 287 failures, today's orders never read): the image type comes from its bytes (webp is not sent as jpeg, garbage is not sent), a 400 is retried without the images; a mail that keeps failing is tried 3 times, then recorded 'לבדיקה ידנית' and the pull moves on past it", async () => {
  const { imageMime } = await import("@/lib/mes/mail/order-gate.server");
  assert.equal(imageMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0])), "image/png");
  assert.equal(imageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0xff, 0xd9])), "image/jpeg");
  assert.equal(imageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), null, "a JPEG cut short");
  assert.equal(imageMime(Buffer.from("RIFF0000WEBPVP8 ")), "image/webp");
  assert.equal(imageMime(Buffer.from("not an image at all")), null);

  const p = await plant("מפעל תיבה תקועה");
  const box = fakeInbox();
  must(await api.connectGmail({ address: "user4@example.com", password: APP_PASS }));
  // מייל שה־AI תמיד דוחה (כמו התמונה הפסולה), ואחריו הזמנה רגילה
  const bad: typeof fetch = async (url, init) => {
    if (String(init?.body ?? "").includes("תקוע")) return new Response(JSON.stringify({ error: { message: "invalid_image" } }), { status: 400 });
    return fakeXai(url, init);
  };
  setGateFetcher(bad);
  try {
    const stuckUid = box.add("stuck@x", "הזמנה תקוע", "הזמנה PO-777 · מייל שנכשל תמיד");
    box.add("next@x", "הזמנה PO-778", "הזמנה PO-778 · 1000 קופסאות");
    const r1 = must(await api.pullGmailNow());
    assert.equal(r1.failed, 1);
    assert.equal(r1.saved, 1, "the mail after it is still read");
    const cursor = async () => Number(((await raw(`select last_uid from mailboxes where plant_id = $1`, [p.plantId]))[0] as any).last_uid);
    assert.ok((await cursor()) < stuckUid, "the cursor waits for the failed mail");
    for (let i = 0; i < 2; i++) await raw(`update mailboxes set last_pull_at = now() - interval '1 hour', pull_started_at = null where plant_id = $1`, [p.plantId]), must(await api.pullGmailNow());
    assert.ok((await cursor()) >= stuckUid, "after 3 failures the pull moves on");
    const row = (await raw(`select state, skip_reason from mail_messages where plant_id = $1 and internet_message_id like '%stuck@x%'`, [p.plantId]))[0] as any;
    assert.equal(row?.state, "skipped");
    assert.match(row.skip_reason, /נכשל 3 פעמים .* לבדיקה ידנית/);
    assert.ok(box.inbox.has(stuckUid), "the mail stays in the box");
  } finally {
    setGateFetcher(fakeXai);
    setInboxOpener(null);
  }
});
