// תעודת משלוח במייל (בעלים 4.11: "כפתור שליחה ישירה למייל שמוגדר כמייל קבלת תעודות משלוח (ניתן גם לכמה מיילים יחד)").
// הכתובות בכרטיס הלקוח, הנמענים נקראים ממנו ברגע השליחה. שליחה מדומה: שום מייל לא יוצא.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { newFileOnOurNote, ourOutgoingSubject, routeMail } from "@/lib/mes/mail/route.server";
import { setMailSender, type OutMail } from "@/lib/mes/mail/send.server";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { mailsProblem, mailsText, noteMailBlock, noteMailContent, notesMailContent, ourNoteFile, parseMails } from "@/lib/mes/rules/note-mail";
import { fakeGmailOut, resetGmailOut } from "./gmail-out.ts";

/** the reference plant's names in its mail, as its plant_profile row (migration 0351) gives them */
const REF_BRAND = { shortHe: "אות הזהב", shortEn: "Gold Letter", nameHe: "אות הזהב תעשיות אריזות ודפוס בע״מ", nameEn: "Gold Letter Packaging Ind Ltd" };

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re: RegExp): void {
  assert.equal(r.ok, false, `expected failure, got ok: ${JSON.stringify((r as { data: unknown }).data)?.slice(0, 200)}`);
  assert.match((r as { error: string }).error, re);
}

const PDF = Buffer.from("%PDF-1.4 a note").toString("base64");

async function newPlant(role: "owner" | "admin" = "owner") {
  const uid = `nm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "דנה", `${uid}@t.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל מיילים" }));
  // the plant's names in its mail (plant_profile, migration 0351): the reference plant's, as the code had them before 0351
  await raw(`insert into plant_profile (plant_id, short_he, short_en, name_he, name_en) values ($1, $2, $3, $4, $5)`, [plantId, REF_BRAND.shortHe, REF_BRAND.shortEn, REF_BRAND.nameHe, REF_BRAND.nameEn]);
  return { uid, plantId, role };
}

/** תעודה שהונפקה מהנתונים של המפעל החדש, וכרטיס הלקוח שלה */
async function issuedNote(plantId: string, opts: { lang?: "he" | "en"; issue?: boolean; qty?: number } = {}) {
  const ord = (await raw(`select id, customer from orders where plant_id = $1 and job_no = '241101'`, [plantId]))[0] as { id: string; customer: string };
  let card = (await raw(`select id from customers where plant_id = $1 and name = $2`, [plantId, ord.customer]))[0] as { id: string } | undefined;
  if (!card) {
    const id = crypto.randomUUID();
    await raw(`insert into customers (id, plant_id, name) values ($1, $2, $3)`, [id, plantId, ord.customer]);
    card = { id };
  }
  const note = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: opts.qty ?? 10 }], ...(opts.lang === "en" ? { lang: "en", pallets: 1, perCarton: 5, cartonKg: 1, hsCode: "49090000/8" } : {}) } as never));
  if (opts.issue !== false) must(await api.issueDelivery({ id: note.id, weights: {}, hsCode: "49090000/8" } as never));
  return { id: note.id, customer: ord.customer, cardId: card.id, orderId: ord.id };
}

async function setMails(cardId: string, mails: string) {
  await raw(`update customers set docs_emails = $1 where id = $2`, [mails, cardId]);
}

async function events(id: string) {
  return (await raw(`select action, detail, user_name from delivery_events where delivery_id = $1 and action = 'mail' order by created_at`, [id])) as { action: string; detail: string; user_name: string }[];
}

test("addresses from free text: comma, semicolon, spaces, a paste from Outlook, capitals and repeats; what isn't an address comes back, nothing is dropped quietly", () => {
  assert.deepEqual(parseMails("A@x.co, user62@example.com;user63@example.com  user64@example.com\nA@X.CO").mails, ["a@x.co", "user62@example.com", "user63@example.com", "user64@example.com"]);
  assert.deepEqual(parseMails(`"Raz Cohen" <raz@x.co>; the owner <user65@example.com>, mailto:user66@example.com`).mails, ["raz@x.co", "user65@example.com", "user66@example.com"]);
  assert.deepEqual(parseMails("").mails, []);
  assert.deepEqual(parseMails("raz@x, אקדא@x.co, a@b.co.").bad, ["raz@x", "אקדא@x.co", "a@b.co."]);
  // כתובת לפני שם בלי פסיק: לא נבלעת בשם
  assert.deepEqual(parseMails("accounts@x.co Raz Cohen <raz@x.co>").mails, ["accounts@x.co", "raz@x.co"]);
  assert.deepEqual(parseMails("accounts@x.co\nRaz Cohen <raz@x.co>").mails, ["accounts@x.co", "raz@x.co"]);
  // סימני כיוון מהעתקה מעברית, ופסיק בתוך שם במירכאות
  assert.deepEqual(parseMails("\u200eraz@x.co\u200f, \user67@example.com\u202c").mails, ["raz@x.co", "user65@example.com"]);
  assert.deepEqual(parseMails("רז כהן \u200e<raz@x.co>\u200e; user65@example.com"), { mails: ["raz@x.co", "user65@example.com"], bad: [] });
  assert.deepEqual(parseMails(`"Cohen, Raz" <raz@x.co>`), { mails: ["raz@x.co"], bad: [] });
  assert.deepEqual(parseMails("raz..cohen@x.co, raz.@x.co").bad, ["raz..cohen@x.co", "raz.@x.co"], "Gmail refuses these at the door");
  assert.match(mailsProblem("a@b.co, raz@x"), /כתובת לא תקינה: raz@x/);
  assert.equal(mailsProblem(""), "", "empty is allowed: no address set");
  assert.match(mailsProblem(Array.from({ length: 11 }, (_, i) => `a${i}@b.co`).join(",")), /עד 10/);
  assert.equal(mailsText("B@x.co ; b@x.co; user68@example.com"), "b@x.co, user68@example.com");
});

test("what stops a note: a draft, a cancelled note, a charge with no note and an H record of a Hashavshevet note; issued and signed go", () => {
  assert.match(noteMailBlock("shipped", "note", "H163491"), /רישום/);
  assert.match(noteMailBlock("draft"), /טיוטה/);
  assert.match(noteMailBlock("cancelled"), /בוטלה/);
  assert.match(noteMailBlock("issued", "charge"), /חשבשבת/);
  assert.equal(noteMailBlock("issued"), "");
  assert.equal(noteMailBlock("shipped"), "");
});

test("a customer's reply to the note isn't read as an order: both subjects are ours to the mail gate, also with Re: and Fw:", () => {
  const he = noteMailContent("M00017/26", 'ספק לו בע"מ', "דנה", "he", REF_BRAND);
  const en = noteMailContent("P00003/26", "Acme Inc", "Dana", "en", REF_BRAND);
  for (const subject of [he.subject, en.subject, `Re: ${he.subject}`, `FW: ${en.subject}`, `השב: ${he.subject}`]) assert.match(ourOutgoingSubject(subject), /מסמך שאות הזהב שלחה/, subject);
  assert.equal(ourOutgoingSubject("Packing List for your order"), "", "a customer's own subject stays a customer's");
  // הזמנה חדשה שצורפה בתשובה לתעודה: הנושא שלנו, הקובץ לא
  assert.equal(newFileOnOurNote(`Re: ${he.subject}`, [{ name: "PO-5400.pdf", size: 90_000 }]), true);
  assert.equal(newFileOnOurNote(`תשובה: ${en.subject}`, [{ name: "order.xlsx", size: 90_000 }]), true);
  assert.equal(newFileOnOurNote(`Re: ${he.subject}`, []), false, "a plain answer stays ours");
  assert.equal(newFileOnOurNote(`Re: ${he.subject}`, [{ name: he.filename, size: 90_000 }]), false, "our own note coming back");
  assert.equal(newFileOnOurNote(`Re: ${en.subject}`, [{ name: en.filename, size: 90_000 }]), false);
  assert.equal(newFileOnOurNote(`FW: ${he.subject}`, [{ name: "PO-5400.pdf", size: 90_000 }]), false, "a forward inside the office stays ours");
  assert.equal(newFileOnOurNote("Re: תעודת משלוח 83283 מאות הזהב", [{ name: "PO-5400.pdf", size: 90_000 }]), false, "a Hashavshevet note keeps its old rule");
  assert.equal(ourNoteFile("תעודת משלוח M00017-26.pdf"), true);
  assert.equal(ourNoteFile("Packing List P00003-26.pdf"), true);
  assert.equal(ourNoteFile("תעודת משלוח שלנו.pdf"), false);
  assert.equal(he.filename, "תעודת משלוח M00017-26.pdf");
  assert.equal(en.filename, "Packing List P00003-26.pdf");
  assert.match(he.text, /^מצורפת תעודת משלוח M00017\/26 – מ\.מ\. פתרונות נייר בע"מ\.\n\nבברכה,\nדנה\nאות הזהב תעשיות אריזות ודפוס בע״מ$/);
  assert.match(en.text, /^Please find attached Packing List P00003\/26 – Acme Inc\.\n\nBest regards,\nDana\nGold Letter Packaging Ind Ltd$/);
});

test("the gate: a reply to our note with a new order isn't closed on the subject; a plain reply and our own file coming back are", async () => {
  const { plantId } = await newPlant();
  const subject = "Re: תעודת משלוח M00017/26 מאות הזהב · לקוח";
  const mail = (files: { name: string; size: number; content: string; mime: string }[]) => ({ from: "buyer@customer.example", fromName: "", subject, body: "מצורף", files });
  const po = { name: "PO-5400.pdf", size: 90_000, content: "", mime: "application/pdf" };
  const closed = await routeMail(plantId, mail([]) as never, [], { learn: false, texts: [] });
  assert.equal(closed?.decision, "not_order");
  assert.match(closed?.reason ?? "", /מסמך שאות הזהב שלחה/);
  const own = await routeMail(plantId, mail([{ ...po, name: "תעודת משלוח M00017-26.pdf" }]) as never, [], { learn: false, texts: [] });
  assert.equal(own?.decision, "not_order");
  // בלי מפתח למודל התשובה היא "לא ענה" (נשאר בתיבה לפעם הבאה), ולא "מסמך שלנו": זה מה שנבדק כאן
  const fresh = await routeMail(plantId, mail([po]) as never, [], { learn: false, texts: [] });
  assert.doesNotMatch(fresh?.reason ?? "", /מסמך שאות הזהב שלחה/);
});

test("an H record of a Hashavshevet note doesn't go to the customer", async () => {
  const { plantId } = await newPlant();
  const note = await issuedNote(plantId);
  await setMails(note.cardId, "a@customer.example");
  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(plantId, sent);
  try {
    await raw(`update deliveries set doc_no = 'H163491', status = 'shipped' where id = $1`, [note.id]);
    assert.match(must(await api.deliveryMailInfo(note.id)).block, /רישום/);
    fails(await api.sendDeliveryMail({ id: note.id, to: ["a@customer.example"], pdf: PDF } as never), /רישום/);
    assert.equal(sent.length, 0);
  } finally {
    resetGmailOut();
  }
});

test("the server refuses one address of several: the others got it, the history and the answer say who didn't", async () => {
  const { plantId } = await newPlant();
  const note = await issuedNote(plantId);
  await setMails(note.cardId, "good@customer.example, gone@customer.example");
  await fakeGmailOut(plantId, []);
  setMailSender(async () => ({ rejected: ["gone@customer.example"] }));
  try {
    const done = must(await api.sendDeliveryMail({ id: note.id, to: ["good@customer.example", "gone@customer.example"], pdf: PDF } as never));
    assert.equal(done.sentTo, "good@customer.example");
    assert.deepEqual(done.refused, ["gone@customer.example"]);
    assert.equal((await events(note.id))[0]!.detail, "נשלחה במייל אל good@customer.example · השרת סירב ל־gone@customer.example");
  } finally {
    resetGmailOut();
  }
});

test("two presses together send once: the history row is claimed before the mail goes, under a lock on the note", async () => {
  const { plantId } = await newPlant();
  const note = await issuedNote(plantId);
  await setMails(note.cardId, "a@customer.example");
  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(plantId, sent);
  try {
    const [a, b] = await Promise.all([1, 2].map(() => api.sendDeliveryMail({ id: note.id, to: ["a@customer.example"], pdf: PDF } as never)));
    assert.deepEqual([a!.ok, b!.ok].sort(), [false, true]);
    assert.equal(sent.length, 1);
    assert.equal((await events(note.id)).length, 1);
    assert.match((await events(note.id))[0]!.detail, /^נשלחה במייל אל/, "not left as 'being sent'");
  } finally {
    resetGmailOut();
  }
});

test("the customer card keeps several addresses: a bad one is refused and nothing changes; a save that doesn't mention them leaves them alone", async () => {
  const { plantId } = await newPlant();
  const { cardId } = await issuedNote(plantId);
  fails(await api.saveCustomerSites({ customerId: cardId, docsAddress: "", docsEmails: "a@b.co, nope", locations: [] } as never), /מיילים לתעודות משלוח: כתובת לא תקינה: nope/);
  assert.equal(must(await api.customerSites({ id: cardId, name: "" }))!.docsEmails, "");
  must(await api.saveCustomerSites({ customerId: cardId, docsAddress: "", docsEmails: "A@b.co; user69@example.com", locations: [] } as never));
  assert.equal(must(await api.customerSites({ id: cardId, name: "" }))!.docsEmails, "a@b.co, user69@example.com");
  must(await api.saveCustomerSites({ customerId: cardId, docsAddress: "ת.ד. 5", locations: [] } as never));
  assert.equal(must(await api.customerSites({ id: cardId, name: "" }))!.docsEmails, "a@b.co, user69@example.com", "a tab opened before the field existed doesn't wipe it");
  must(await api.saveCustomerSites({ customerId: cardId, docsAddress: "", docsEmails: "", locations: [] } as never));
  assert.equal(must(await api.customerSites({ id: cardId, name: "" }))!.docsEmails, "", "clearing is allowed");
});

test("the customer's edit screen has the same field, and refuses a bad address", async () => {
  const { plantId } = await newPlant();
  const { cardId } = await issuedNote(plantId);
  const view = must(await api.getCustomerIntake(cardId));
  const card = { ...view, paymentTerms: "שוטף + 30" };
  fails(await api.updateCustomer({ ...card, noteEmails: "nope" } as never), /מיילים לתעודות משלוח: כתובת לא תקינה/);
  must(await api.updateCustomer({ ...card, noteEmails: "user70@example.com, user71@example.com" } as never));
  assert.equal(must(await api.getCustomerIntake(cardId)).noteEmails, "user70@example.com, user71@example.com");
  const { noteEmails: _gone, ...old } = card;
  must(await api.updateCustomer(old as never));
  assert.equal(must(await api.getCustomerIntake(cardId)).noteEmails, "user70@example.com, user71@example.com", "a tab opened before the field existed doesn't wipe it");
  const fresh = must(await api.createCustomer({ ...old, name: "לקוח חדש למיילים", taxId: "", noteEmails: "user72@example.com" } as never));
  assert.equal(must(await api.getCustomerIntake(fresh.id)).noteEmails, "user72@example.com");
});

test("merging customers keeps the addresses when the kept card has none", async () => {
  const { plantId } = await newPlant();
  const a = crypto.randomUUID();
  const b = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name, docs_emails) values ($1, $2, 'כפול א', ''), ($3, $2, 'כפול ב', 'kept@x.co')`, [a, plantId, b]);
  must(await api.mergeCustomer({ fromId: b, intoId: a } as never));
  assert.equal(((await raw(`select docs_emails from customers where id = $1`, [a]))[0] as { docs_emails: string }).docs_emails, "kept@x.co");
});

test("one click: the note as a PDF to every address in the card, from the plant's mailbox, in the history; it isn't a print, and the note stays as it was", async () => {
  const { plantId } = await newPlant();
  const note = await issuedNote(plantId);
  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(plantId, sent);
  try {
    const before = must(await api.getDelivery(note.id));
    await setMails(note.cardId, "accounts@customer.example, store@customer.example");
    const info = must(await api.deliveryMailInfo(note.id));
    assert.deepEqual(info.to, ["accounts@customer.example", "store@customer.example"]);
    assert.equal(info.block, "");
    assert.equal(info.last, null);
    const done = must(await api.sendDeliveryMail({ id: note.id, to: info.to, pdf: PDF } as never));
    assert.equal(done.sentTo, "accounts@customer.example, store@customer.example");
    assert.equal(sent.length, 1);
    const mail = sent[0]!.mail!;
    const label = docLabel(before.docNo);
    assert.deepEqual(mail.to, ["accounts@customer.example", "store@customer.example"]);
    assert.equal(mail.subject, `תעודת משלוח ${label} מאות הזהב · ${note.customer}`);
    assert.match(mail.fromName ?? "", /· אות הזהב$/);
    assert.equal(mail.attachments?.[0]?.contentType, "application/pdf");
    assert.equal(mail.attachments?.[0]?.filename, `תעודת משלוח ${label.replace("/", "-")}.pdf`);
    assert.equal(mail.attachments?.[0]?.content.toString("latin1"), "%PDF-1.4 a note");
    const log = await events(note.id);
    assert.equal(log.length, 1);
    assert.equal(log[0]!.detail, "נשלחה במייל אל accounts@customer.example, store@customer.example");
    assert.equal(log[0]!.user_name, "דנה");
    const after = must(await api.getDelivery(note.id));
    assert.deepEqual([after.status, after.printed], [before.status, before.printed], "mail doesn't take the original's first print, and doesn't change the status");
    const desk = must(await api.getDeliveryDesk(note.id));
    assert.ok(desk.events.some((e) => e.detail.startsWith("נשלחה במייל אל")), "shown in the drawer's history");
    const again = must(await api.deliveryMailInfo(note.id));
    assert.equal(again.last?.detail, "נשלחה במייל אל accounts@customer.example, store@customer.example");
    assert.equal(again.last?.by, "דנה");
  } finally {
    resetGmailOut();
  }
});

test("a second send of the same note only when asked for; a tab that didn't see the first one doesn't send twice", async () => {
  const { plantId } = await newPlant();
  const note = await issuedNote(plantId);
  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(plantId, sent);
  try {
    await setMails(note.cardId, "a@customer.example");
    must(await api.sendDeliveryMail({ id: note.id, to: ["a@customer.example"], pdf: PDF } as never));
    fails(await api.sendDeliveryMail({ id: note.id, to: ["a@customer.example"], pdf: PDF } as never), /כבר נשלחה/);
    assert.equal(sent.length, 1);
    must(await api.sendDeliveryMail({ id: note.id, to: ["a@customer.example"], pdf: PDF, again: true } as never));
    assert.equal(sent.length, 2);
    assert.equal((await events(note.id)).length, 2);
  } finally {
    resetGmailOut();
  }
});

test("nothing goes out: a draft, a cancelled note, no address, an address changed since the screen showed it, no PDF or something that isn't one, a failed send isn't recorded", async () => {
  const { plantId } = await newPlant();
  const sent: { mail?: OutMail }[] = [];
  let down = false;
  await fakeGmailOut(plantId, sent, { fail: () => down });
  try {
    const draft = await issuedNote(plantId, { issue: false });
    await setMails(draft.cardId, "a@customer.example");
    fails(await api.sendDeliveryMail({ id: draft.id, to: ["a@customer.example"], pdf: PDF } as never), /טיוטה/);
    assert.match(must(await api.deliveryMailInfo(draft.id)).block, /טיוטה/);
    const note = await issuedNote(plantId);
    await setMails(note.cardId, "");
    fails(await api.sendDeliveryMail({ id: note.id, to: [], pdf: PDF } as never), /לא הוגדר מייל/);
    await setMails(note.cardId, "a@customer.example");
    fails(await api.sendDeliveryMail({ id: note.id, to: ["old@customer.example"], pdf: PDF } as never), /הכתובות בכרטיס .* השתנו/);
    fails(await api.sendDeliveryMail({ id: note.id, to: ["a@customer.example"], pdf: "" } as never), /PDF/);
    fails(await api.sendDeliveryMail({ id: note.id, to: ["a@customer.example"], pdf: Buffer.from("hello").toString("base64") } as never), /לא תקין/);
    fails(await api.sendDeliveryMail({ id: note.id, to: ["a@customer.example"], pdf: "A".repeat(4_300_001) } as never), /גדול מדי/);
    down = true;
    fails(await api.sendDeliveryMail({ id: note.id, to: ["a@customer.example"], pdf: PDF } as never), /השליחה נכשלה: Gmail 503/);
    down = false;
    assert.equal(sent.length, 0);
    assert.equal((await events(note.id)).length, 0, "a send that failed isn't in the history, and the next try isn't 'again'");
    must(await api.cancelDeliveries({ ids: [note.id], reason: "טעות" } as never));
    fails(await api.sendDeliveryMail({ id: note.id, to: ["a@customer.example"], pdf: PDF } as never), /בוטלה/);
    fails(await api.sendDeliveryMail({ id: "no-such-note", to: ["a@customer.example"], pdf: PDF } as never), /לא נמצאה/);
    assert.equal(sent.length, 0);
  } finally {
    resetGmailOut();
  }
});

test("the screen's field saves to the card of the note's customer; a note whose customer has no card says so; no connected mailbox is said before pressing", async () => {
  const { plantId } = await newPlant();
  const note = await issuedNote(plantId);
  await raw(`update customers set email = 'docs@customer.example' where id = $1`, [note.cardId]);
  const first = must(await api.deliveryMailInfo(note.id));
  assert.deepEqual(first.to, []);
  assert.equal(first.general, "docs@customer.example", "offered, not used by itself");
  assert.match(first.block, /אין תיבת מייל מחוברת/);
  fails(await api.saveNoteMails({ id: note.id, mails: "nope" } as never), /כתובת לא תקינה/);
  assert.deepEqual(must(await api.saveNoteMails({ id: note.id, mails: "A@b.co, c@d.co" } as never)).to, ["a@b.co", "c@d.co"]);
  assert.equal(must(await api.customerSites({ id: note.cardId, name: "" }))!.docsEmails, "a@b.co, c@d.co");
  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(plantId, sent);
  try {
    assert.equal(must(await api.deliveryMailInfo(note.id)).block, "");
    await raw(`update deliveries set customer = 'לקוח בלי כרטיס' where id = $1`, [note.id]);
    const none = must(await api.deliveryMailInfo(note.id));
    assert.deepEqual([none.hasCard, none.to], [false, []]);
    fails(await api.saveNoteMails({ id: note.id, mails: "a@b.co" } as never), /אין כרטיס לקוח/);
    fails(await api.sendDeliveryMail({ id: note.id, to: [], pdf: PDF } as never), /לא הוגדר מייל/);
  } finally {
    resetGmailOut();
  }
});

test("only the office and the owner send; another plant's note doesn't exist here", async () => {
  const { uid, plantId } = await newPlant();
  const note = await issuedNote(plantId);
  await setMails(note.cardId, "a@customer.example");
  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(plantId, sent);
  try {
    await raw(`update members set roles = 'print', role = 'manager' where user_id = $1`, [uid]);
    fails(await api.sendDeliveryMail({ id: note.id, to: ["a@customer.example"], pdf: PDF } as never), /לא בתפקיד שלך/);
    fails(await api.saveNoteMails({ id: note.id, mails: "b@customer.example" } as never), /לא בתפקיד שלך/);
    fails(await api.deliveryMailInfo(note.id), /לא בתפקיד שלך/);
    assert.equal(sent.length, 0);
    await raw(`update members set roles = 'admin' where user_id = $1`, [uid]);
    must(await api.sendDeliveryMail({ id: note.id, to: ["a@customer.example"], pdf: PDF } as never));
    assert.equal(sent.length, 1);
    await newPlant();
    fails(await api.sendDeliveryMail({ id: note.id, to: ["a@customer.example"], pdf: PDF, again: true } as never), /לא נמצאה/);
    fails(await api.saveNoteMails({ id: note.id, mails: "b@customer.example" } as never), /לא נמצאה/);
    assert.equal(sent.length, 1);
  } finally {
    resetGmailOut();
  }
});

test("several notes in one mail (owner 12.11): the same subject as one note when there is one; a list the mail gate knows as ours; the signing link in the text", () => {
  const one = notesMailContent(["M00092/26"], 'לקוח ב בע"מ', "דנה", "he", "", REF_BRAND);
  assert.equal(one.subject, noteMailContent("M00092/26", 'לקוח ב בע"מ', "דנה", "he", REF_BRAND).subject);
  assert.doesNotMatch(one.text, /קישור/, "no link: nothing to sign");
  const many = notesMailContent(["M00092/26", "M00093/26", "M00094/26"], 'לקוח ב בע"מ', "דנה", "he", "https://x.test/s/abc", REF_BRAND);
  assert.equal(many.subject, 'תעודות משלוח M00092/26, M00093/26, M00094/26 מאות הזהב · לקוח ב בע"מ');
  assert.match(many.text, /^מצורפות 3 תעודות משלוח – /);
  // בעלים 12.11: "חתימה אחת בלינק ... נכנסת החתימה לכל התעודות שנשלחו" — חתימה אחת על כולן קודם
  assert.match(many.text, /\(חתימה אחת על כולן, או על כל תעודה בנפרד\):\nhttps:\/\/x\.test\/s\/abc\n/);
  const en = notesMailContent(["P00001/26", "P00002/26"], "Acme", "Dana", "en", "https://x.test/s/abc", REF_BRAND);
  assert.match(en.text, /\(one signature for all of them, or one by one\):\nhttps:\/\/x\.test\/s\/abc\n/);
  assert.equal(en.subject, "Packing Lists P00001/26, P00002/26 from Gold Letter · Acme");
  for (const subject of [many.subject, `Re: ${many.subject}`, en.subject]) assert.match(ourOutgoingSubject(subject), /מסמך שאות הזהב שלחה/, subject);
});

test("the marked notes by mail (owner 12.11): the recipients the office saw and edited, every note as a PDF, one shared signing link, history on each; saved to the card only when asked; a second send only when asked; one customer per mail; a failed send leaves nothing", async () => {
  const { plantId } = await newPlant();
  const a = await issuedNote(plantId);
  const b = await issuedNote(plantId);
  const sent: { mail?: OutMail }[] = [];
  let down = false;
  await fakeGmailOut(plantId, sent, { fail: () => down });
  try {
    await setMails(a.cardId, "accounts@customer.example");
    const info = must(await api.notesMailInfo({ ids: [a.id, b.id] } as never));
    assert.equal(info.block, "");
    assert.equal(info.groups.length, 1, "one customer: one mail");
    assert.deepEqual(info.groups[0]!.to, ["accounts@customer.example"]);
    assert.deepEqual(info.groups[0]!.notes.map((n) => [n.block, n.signed, n.last]), [["", false, null], ["", false, null]]);
    const pdfs = [a, b].map((n) => ({ id: n.id, pdf: PDF }));
    // נמען שהוסר ונמען שנוסף — לשליחה הזו בלבד
    const done = must(await api.sendNotesMail({ customer: a.customer, ids: [a.id, b.id], to: ["store@customer.example", "boss@customer.example"], pdfs } as never));
    assert.equal(done.sentTo, "store@customer.example, boss@customer.example");
    assert.equal(done.linked, 2);
    assert.equal(sent.length, 1);
    const mail = sent[0]!.mail!;
    assert.deepEqual(mail.to, ["store@customer.example", "boss@customer.example"]);
    assert.equal(mail.attachments?.length, 2);
    assert.ok(mail.attachments!.every((f) => f.contentType === "application/pdf" && ourNoteFile(f.filename)));
    const token = /\/s\/([0-9a-f]{48})/.exec(mail.text)?.[1];
    assert.ok(token, "the signing link is in the mail");
    const view = must(await api.signLinkView({ token } as never))!;
    assert.deepEqual(view.notes!.map((n) => n.id).sort(), [a.id, b.id].sort());
    assert.equal(((await raw(`select docs_emails from customers where id = $1`, [a.cardId]))[0] as { docs_emails: string }).docs_emails, "accounts@customer.example", "the card stays as it was");
    for (const n of [a, b]) assert.match((await events(n.id))[0]!.detail, /^נשלחה במייל אל store@customer\.example, boss@customer\.example \(מייל אחד עם 2 תעודות, קישור חתימה משותף\)$/);
    // שליחה נוספת: רק במפורש; עם save — גם לכרטיס
    fails(await api.sendNotesMail({ customer: a.customer, ids: [a.id, b.id], to: ["store@customer.example"], pdfs } as never), /כבר נשלחו: /);
    must(await api.sendNotesMail({ customer: a.customer, ids: [a.id], to: ["store@customer.example"], save: true, again: true, pdfs } as never));
    assert.equal(((await raw(`select docs_emails from customers where id = $1`, [a.cardId]))[0] as { docs_emails: string }).docs_emails, "store@customer.example");
    assert.equal(must(await api.signLinkView({ token } as never))!.notes!.map((n) => n.id).join(), b.id, "a new link for a note replaces its place in the old one");
    // לקוח אחר, נמען לא תקין, בלי נמענים, בלי PDF
    fails(await api.sendNotesMail({ customer: "לקוח אחר", ids: [a.id], to: ["x@customer.example"], pdfs, again: true } as never), /לקוח אחד/);
    fails(await api.sendNotesMail({ customer: a.customer, ids: [a.id], to: ["x@customer"], pdfs, again: true } as never), /כתובת לא תקינה/);
    fails(await api.sendNotesMail({ customer: a.customer, ids: [a.id], to: [], pdfs, again: true } as never), /אין נמענים/);
    fails(await api.sendNotesMail({ customer: a.customer, ids: [a.id], to: ["x@customer.example"], pdfs: [], again: true } as never), /PDF/);
    // שליחה שנכשלה: לא בהיסטוריה ובלי קישור חדש
    const c = await issuedNote(plantId);
    down = true;
    fails(await api.sendNotesMail({ customer: c.customer, ids: [c.id], to: ["x@customer.example"], pdfs: [{ id: c.id, pdf: PDF }] } as never), /השליחה נכשלה/);
    down = false;
    assert.equal((await events(c.id)).length, 0);
    assert.equal(((await raw(`select count(*)::int as n from delivery_sign_links where delivery_id = $1`, [c.id]))[0] as { n: number }).n, 0);
    // טיוטה עוצרת את המייל של הלקוח שלה
    const draft = await issuedNote(plantId, { issue: false });
    assert.match(must(await api.notesMailInfo({ ids: [draft.id] } as never)).groups[0]!.notes[0]!.block, /טיוטה/);
    fails(await api.sendNotesMail({ customer: draft.customer, ids: [draft.id], to: ["x@customer.example"], pdfs: [{ id: draft.id, pdf: PDF }] } as never), /טיוטה/);
  } finally {
    resetGmailOut();
  }
});

test("a plant with no profile (plant_profile, migration 0351) mails its notes in no other plant's name: no 'מאות הזהב', no company line", () => {
  const he = noteMailContent("M00001/26", "לקוח", "דנה", "he");
  const en = notesMailContent(["P00001/26", "P00002/26"], "Acme", "Dana", "en", "https://x.test/s/abc");
  assert.equal(he.subject, "תעודת משלוח M00001/26 · לקוח");
  assert.equal(he.text, "מצורפת תעודת משלוח M00001/26 – לקוח.\n\nבברכה,\nדנה");
  assert.equal(en.subject, "Packing Lists P00001/26, P00002/26 · Acme");
  for (const t of [he.subject, he.text, en.subject, en.text]) assert.doesNotMatch(t, /אות הזהב|Gold Letter/);
  const own = noteMailContent("M00001/26", "לקוח", "דנה", "he", { shortHe: "דפוס הצפון", shortEn: "North Print", nameHe: "דפוס הצפון בע״מ", nameEn: "North Print Ltd" });
  assert.equal(own.subject, "תעודת משלוח M00001/26 מדפוס הצפון · לקוח");
  assert.match(own.text, /\nדנה\nדפוס הצפון בע״מ$/);
});
