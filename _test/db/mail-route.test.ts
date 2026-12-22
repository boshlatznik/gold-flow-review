// ניתוב מייל נכנס לפי ספקים ולקוחות: ספק בלבד — לא נבדק כהזמנה (בלי AI); לקוח וגם ספק — שאלת כיוון; לקוח בלבד — הזמנה או
// נושא אחר; לא ברשימה — השאלה המלאה. הזמנת רכש שלנו לספק במסמך — לא הזמנה, והספק נלמד (לקוח קיים הופך ל"גם וגם").
// מייל שהועבר מתיבה שלנו — לפי השולח המקורי. ואותו מייל שהגיע מכמה תיבות — מפתח אחד.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { setGateFetcher } from "@/lib/mes/mail/order-gate.server";
import { routeMail } from "@/lib/mes/mail/route.server";
import { loadPartners, notePartner } from "@/lib/mes/mail/partners.server";
import { contentKey } from "@/lib/mes/mail/same-mail";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

process.env.XAI_API_KEY = "test-xai";
const asked: string[] = [];
let answer: Record<string, unknown> = { isOrder: false, reason: "לא הזמנה", customer: "", orderNo: "", items: [] };
setGateFetcher((async (_url: unknown, init?: RequestInit) => {
  const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: { type: string; text?: string }[] }[] };
  asked.push((req.messages?.[0]?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n"));
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }), { status: 200 });
}) as typeof fetch);

const OUR_PO =
  "הזמנת רכש 14352 תאריך 1 מחסן 08/10/2026 מפתח 20169 מזהה 97880 נייר דוגמה בע\"מ ת.ד. 414 מודיעין לכבוד " +
  "ע.מ / ח.פ. ספק: 519000152 הז' ספק MIT1423 דפי הפרדה 6,000 1.30 7,800.00 אות הזהב תעשיות אריזות ודפוס בע\"מ " +
  "יש להודיע על כך מיידית למזמין. נא לציין את מספר הזמנת הרכש של \"אות הזהב\"";

async function plant(name: string) {
  const uid = `mr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name })).plantId;
}
const mail = (from: string, subject: string, body = "") => ({ from, fromName: "", subject, body, files: [] });

test("our purchase order to a supplier in the attachment: not an order, no AI; the supplier is learned — a customer with that tax id becomes 'customer and supplier' (מ.מ.)", async () => {
  const p = await plant("מפעל ניתוב 1");
  await raw(`insert into customers (id, plant_id, name, tax_id, email) values ($1, $2, 'מ.מ. דוגמה בע"מ', '519000152', 'user45@example.com')`, [crypto.randomUUID(), p]);
  asked.length = 0;
  const r = await routeMail(p, mail("user46@example.com", "הזמנת רכש 14352"), [], { texts: [OUR_PO] });
  assert.equal(r?.decision, "not_order");
  assert.match(r!.reason, /הזמנת רכש של אות הזהב לספק \(14352\)/);
  assert.equal(asked.length, 0, "decided without AI");
  const mm = (await loadPartners(p)).partners.find((x) => x.taxId === "519000152");
  assert.equal(mm?.role, "both", "the customer is also a supplier now");
});

test("a supplier-only sender: 'thread from a supplier', not checked as a customer order and no AI — also when forwarded from our office@ (the original sender counts)", async () => {
  const p = await plant("מפעל ניתוב 2");
  const sup = await notePartner(p, { name: "אריז דוגמה", domain: "supplier-example.co.il", role: "supplier", by: "manager" });
  asked.length = 0;
  const direct = await routeMail(p, mail("user47@example.com", "RE: הזמנה 14352"), []);
  assert.equal(direct?.decision, "supplier");
  assert.equal(direct?.partner?.id, sup!.id);
  const forwarded = await routeMail(p, mail("user18@example.com", "FW: אישור הזמנה", "---------- Forwarded message ---------\nFrom: Keren <user47@example.com>\nאישור הזמנה מצורף"), []);
  assert.equal(forwarded?.decision, "supplier");
  assert.equal(forwarded?.sender, "user47@example.com");
  assert.equal(asked.length, 0);
  const contact = (await loadPartners(p)).contacts.find((c) => c.email === "user47@example.com");
  assert.equal(contact?.partnerId, sup!.id, "the contact is kept under the supplier");
  assert.ok(contact!.mails >= 2);
});

test("customer only: the AI is asked 'new order or another topic' with who the sender is; customer and supplier: the direction question, and 'our purchase order' is not an order even if marked isOrder; unknown: the full question", async () => {
  const p = await plant("מפעל ניתוב 3");
  await notePartner(p, { name: "לקוח דוגמה", domain: "client-example.co.il", role: "customer", by: "manager" });
  await notePartner(p, { name: "לקוח א דוגמה", domain: "custa-example.co.il", role: "both", by: "manager" });

  asked.length = 0;
  answer = { docType: "other_topic", isOrder: false, reason: "שאלת סטטוס", customer: "לקוח דוגמה", orderNo: "", items: [] };
  const status = await routeMail(p, mail("user43@example.com", "מה הסטטוס של 5335?"), []);
  assert.equal(status?.question, "topic");
  assert.equal(status?.decision, "not_order");
  assert.match(asked[0]!, /לקוח דוגמה — לקוח בלבד/);
  assert.match(asked[0]!, /שרשור בנושא אחר/);

  answer = { docType: "our_purchase_order", isOrder: true, reason: "הזמנה", customer: "לקוח א דוגמה", orderNo: "14357", items: [{ item: "קרטון", qty: "2000" }] };
  const dir = await routeMail(p, mail("user48@example.com", "הזמנת רכש 14357"), []);
  assert.equal(dir?.question, "direction");
  assert.match(asked[1]!, /גם לקוח וגם ספק/);
  assert.equal(dir?.decision, "not_order", "our order to them is not a customer order");

  answer = { docType: "customer_order", isOrder: true, reason: "הזמנה", customer: "חדש", orderNo: "77", items: [{ item: "קופסה", qty: "100" }] };
  const unknown = await routeMail(p, mail("user49@example.com", "הזמנת רכש 77"), []);
  assert.equal(unknown?.question, "full");
  assert.equal(unknown?.decision, "order");
  assert.match(asked[2]!, /new-example\.co\.il לא ברשימה/);
});

test("the same mail from several of our mailboxes (365 forwards to Gmail): one key by the attached file — also with a different forwarded body and days later; signature images do not count; mails without a file still by subject and body", () => {
  const pdf = [{ name: "PO# 154030.pdf", size: 81234 }];
  const sig = { name: "image001.png", size: 9000 };
  const original = contentKey("PO# 154030", "Please see attached PO.\nMarilyn", pdf);
  const fromOffice = contentKey("FW: PO# 154030", "From: Marilyn <user50@example.com>\nSent: Monday\nPlease see attached PO.\n\nאות הזהב | office", [...pdf, sig]);
  const fromRoy = contentKey("Fwd: PO# 154030", "---------- Forwarded message ---------\nFrom: user18@example.com", pdf);
  assert.equal(fromOffice, original);
  assert.equal(fromRoy, original);
  assert.notEqual(contentKey("PO# 154030", "", [{ name: "PO# 154030.pdf", size: 90000 }]), original, "a changed file is another mail");
  assert.notEqual(contentKey("שאלה", "מתי מוכן?", [sig]), contentKey("שאלה אחרת", "מתי מוכן?", [sig]), "without a file — by subject and body");
});

test("intake check (manage → ספקים ולקוחות): the same mail from office@ and agenta@ is one row with two copies; checking it routes it; the manager corrects 'the sender is a supplier' — the supplier and contact are learned, and the next mail from them is not checked as an order (no AI)", async () => {
  const p = await plant("מפעל ניתוב 4");
  const box = `box-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, status, source) values ($1, $2, 'gmail', 'orders@t.test', 'connected', 'gmail')`, [box, p]);
  const files = JSON.stringify([{ name: "אישור הזמנה O2606852.pdf", contentType: "application/pdf", size: 4321 }]);
  const copies = [
    ["user18@example.com", "FW: אישור הזמנה", "From: Shai <shai@suppliery-example.com>\nאישור הזמנה מצורף"],
    ["user26@example.com", "Fwd: אישור הזמנה", "---------- Forwarded message ---------\nFrom: Shai <shai@suppliery-example.com>\nאישור הזמנה מצורף\nסוכן א"],
  ];
  for (const [from, subject, body] of copies) {
    const id = crypto.randomUUID();
    await raw(
      `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, attachments, state) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'processed')`,
      [id, p, box, `gmail:${id}`, `<${id}@t>`, from, subject, body, files],
    );
    await raw(`insert into mail_files (id, plant_id, message_id, name, mime, size, data) values ($1, $2, $3, 'אישור הזמנה O2606852.pdf', 'application/pdf', 4321, $4)`, [crypto.randomUUID(), p, id, Buffer.from("%PDF-1.4 not really").toString("base64")]);
  }
  const list = must(await api.listRouteMails());
  assert.equal(list.length, 1, "one mail");
  assert.equal(list[0]!.copies.length, 2, "two copies");

  answer = { docType: "customer_order", isOrder: true, reason: "נראה כמו הזמנה", customer: "ג'לקוח לב", orderNo: "O2606852", items: [{ item: "פוליפרופילן", qty: "4" }] };
  const checked = must(await api.routeOneMail(list[0]!.key));
  assert.equal(checked.route?.sender, "shai@suppliery-example.com", "the original sender of the forward");

  const fixed = must(await api.reviewRoute({ key: list[0]!.key, verdict: "supplier", note: "ג'לקוח לב ספק", partnerName: "ג'לקוח לב דוגמה" }));
  assert.equal(fixed.route?.review, "supplier");
  const partners = must(await api.listPartners());
  const suppliery = partners.find((x) => x.name === "ג'לקוח לב דוגמה");
  assert.equal(suppliery?.role, "supplier");
  assert.ok(suppliery?.domains.includes("suppliery-example.com"));
  assert.ok(suppliery?.contacts.some((c) => c.email === "shai@suppliery-example.com"));

  asked.length = 0;
  const next = await routeMail(p, mail("ami@suppliery-example.com", "RE: הזמנה"), []);
  assert.equal(next?.decision, "supplier");
  assert.equal(asked.length, 0, "no AI for a supplier");
});

test("Custb-like (customer writing from gmail): found by the company name in the document — the AI is asked as for a known customer, told who buys from whom, and an earlier rejection of the same sender (a duplicate) is not shown to it as 'not an order'", async () => {
  const p = await plant("מפעל ניתוב 5");
  await notePartner(p, { name: "לקוח ב בע\"מ", role: "customer", by: "manager" });
  asked.length = 0;
  answer = { docType: "customer_order", isOrder: true, reason: "הזמנת טובין מלקוח ב", customer: "לקוח ב", orderNo: "5335", items: [{ item: "21500119", qty: "4000" }] };
  const examples = [
    { kind: "negative" as const, sender: "user20@example.com", subject: "הזמנת טובין:5334", fileShape: "pdf:Tovin_#_#_#.pdf" },
    { kind: "negative" as const, sender: "spam@ads.example", subject: "מבצע", fileShape: "" },
  ];
  const r = await routeMail(p, mail("user20@example.com", "הזמנת טובין:5335 - אות הזהב", "שלום, מצורפת הזמנה. לקוח ב בע\"מ"), examples, { texts: ["הזמנת טובין 5335 ספק: אות הזהב תעשיות אריזות ודפוס בע\"מ לקוח ב בע\"מ ח.פ. 519000095"] });
  assert.equal(r?.partner?.name, "לקוח ב בע\"מ");
  assert.equal(r?.question, "topic");
  assert.equal(r?.decision, "order");
  assert.match(asked[0]!, /מי קונה ממי/);
  assert.match(asked[0]!, /הזמנת רכש \/ הזמנת טובין ממנו היא הזמנה של לקוח/);
  assert.ok(!asked[0]!.includes("user20@example.com · נושא"), "the same sender's old rejection is left out");
  assert.ok(asked[0]!.includes("spam@ads.example"), "other examples stay");
});

test("our own outgoing documents by subject (Hashavshevet: '<supplier> - הזמנת רכש 14356 מאות הזהב…', 'תעודת משלוח 83283 מאות הזהב…', 'Credit Invoice 20289 מאות הזהב…') are not orders, without AI — also forwarded; a customer's 'הזמנת טובין:5335 - אות הזהב' is not caught; a duplicate rejection is not an example, and other examples show why", async () => {
  const { ourOutgoingSubject } = await import("@/lib/mes/mail/route.server");
  const { loadExamples } = await import("@/lib/mes/mail/order-gate.server");
  assert.match(ourOutgoingSubject("ספק יז חב' לנייר בע\"מ - הזמנת רכש 14356 מאות הזהב תעשיות אריזות ודפוס בע\"מ"), /הזמנת רכש של אות הזהב לספק \(14356\)/);
  assert.match(ourOutgoingSubject("FW: תעודת משלוח 83283 מאות הזהב תעשיות אריזות ודפוס בע\"מ"), /מסמך שאות הזהב שלחה \(תעודת משלוח 83283\)/);
  assert.match(ourOutgoingSubject("Credit Invoice 20289 מאות הזהב תעשיות אריזות ודפוס בע\"מ"), /Credit Invoice 20289/);
  assert.equal(ourOutgoingSubject("הזמנת טובין:5335 - אות הזהב תעשיות אריזות ודפוס בע\"מ 519000038"), "");
  assert.equal(ourOutgoingSubject("PO# 154030 - Delivery date requested"), "");
  const p = await plant("מפעל ניתוב 6");
  asked.length = 0;
  const r = await routeMail(p, mail("user46@example.com", "לקוח א - B מאסטר - הזמנת רכש 14357 מאות הזהב תעשיות אריזות ודפוס בע\"מ"), []);
  assert.equal(r?.decision, "not_order");
  assert.equal(asked.length, 0, "no AI");
  for (const [note, sender] of [["כפילות: אותו מייל הגיע גם מ־office@", "user20@example.com"], ["פרסומת", "ads@x.example"]])
    await raw(`insert into mail_examples (id, plant_id, kind, message_id, sender, subject, note) values ($1, $2, 'negative', $1, $3, 'נושא', $4)`, [crypto.randomUUID(), p, sender, note]);
  const ex = await loadExamples(p);
  assert.ok(!ex.some((e) => e.sender === "user20@example.com"), "a duplicate rejection teaches nothing");
  assert.equal(ex.find((e) => e.sender === "ads@x.example")?.note, "פרסומת");
});

test("a contact is kept only when the sender was identified for sure: custr's Marilyn found by the ship-to name (CUSTOMER TEXTILE) in the order is not attached to DELTA; setting custr's domain moves contacts from that domain to custr", async () => {
  const { noteContact } = await import("@/lib/mes/mail/partners.server");
  const p = await plant("מפעל אנשי קשר");
  const delta = await notePartner(p, { name: "CUSTOMER TEXTILE SHAMAL EL-SAEED", role: "customer", by: "manager" });
  const custr = await notePartner(p, { name: "Custr International Corp", role: "customer", by: "manager" });
  answer = { docType: "customer_order", isOrder: true, reason: "PO", customer: "custr", orderNo: "154030", items: [{ item: "540XX", qty: "50000" }] };
  const r = await routeMail(p, mail("marilyn@custr-example.com", "PO# 154030"), [], { texts: ["PURCHASE ORDER# 0154030 SHIP TO: CUSTOMER TEXTILE SHAMAL EL-SAEED INDUSTRIAL ZONE"] });
  assert.equal(r?.partner?.name, "CUSTOMER TEXTILE SHAMAL EL-SAEED", "found by the name — a weak hint");
  let book = await loadPartners(p);
  assert.ok(!book.contacts.some((c) => c.email === "marilyn@custr-example.com"), "not attached to DELTA");
  // קשר ישן שנוצר כך — עובר ל־custr כשמגדירים את הדומיין שלה
  await noteContact(p, delta!.id, { email: "old@custr-example.com" });
  must(await api.savePartner({ id: custr!.id, name: "Custr International Corp", role: "customer", taxId: "", domains: "custr-example.com" }));
  book = await loadPartners(p);
  assert.equal(book.contacts.find((c) => c.email === "old@custr-example.com")?.partnerId, custr!.id);
});

test("a full gmail address in the domains field (Custb — user20@example.com) becomes the partner's contact, gmail.com is not kept as a domain, and the next mail from it is Custb — customer only (topic question)", async () => {
  const p = await plant("מפעל לקוח ב");
  const custb = await notePartner(p, { name: "לקוח ב בע\"מ", role: "customer", by: "כרטיס לקוח" });
  must(await api.savePartner({ id: custb!.id, name: "לקוח ב בע\"מ", role: "customer", taxId: "519000095", domains: "user20@example.com, custb-example.co.il" }));
  const book = await loadPartners(p);
  const saved = book.partners.find((x) => x.id === custb!.id)!;
  assert.deepEqual(saved.domains, ["custb-example.co.il"], "gmail.com is not a company domain");
  assert.equal(book.contacts.find((c) => c.email === "user20@example.com")?.partnerId, custb!.id);
  answer = { docType: "customer_order", isOrder: false, reason: "שרשור על אישור", customer: "", orderNo: "", items: [] };
  const r = await routeMail(p, mail("user20@example.com", "RE: הזמנת טובין:5333"), [], { texts: [] });
  assert.equal(r?.partner?.name, "לקוח ב בע\"מ");
  assert.equal(r?.question, "topic");
});

test("intake check 13.10: לקוח ד's NextERP 'הזמנת יצור מספק No 73/051103 : אות הזהב' is their order to us (we are the supplier) — an order, no AI; Nirplex's 'אישור הזמנה מס' 171.26.812' (signed PDF) is a supplier's confirmation — not an order, no AI; a customer-only sender with 'אישור הזמנה' is still asked", async () => {
  const p = await plant("מפעל ניתוב 9");
  await notePartner(p, { name: "לקוח ד", domain: "custd.co.il", role: "customer", by: "manager" });
  asked.length = 0;
  const erp = await routeMail(p, mail("user51@example.com", "FW: NextERP: הזמנת יצור מספק No 73/051103 : אות הזהב"), [], { texts: [""] });
  assert.equal(erp?.decision, "order");
  assert.equal(erp?.verdict?.orderNo, "73/051103");
  assert.equal(erp?.verdict?.customer, "לקוח ד");
  assert.equal(asked.length, 0, "decided without AI");
  const nirplex = await routeMail(p, { ...mail("user52@example.com", "FW: אישור הזמנה מס' 171.26.812"), files: [{ name: "חתומה-171.26.812.pdf", mime: "application/pdf", size: 10, content: Buffer.from("") }] }, [], { texts: [""] });
  assert.equal(nirplex?.decision, "not_order");
  assert.match(nirplex!.reason, /אישור הזמנה של ספק/);
  assert.equal(asked.length, 0, "no AI");
  const byFile = await routeMail(p, { ...mail("sales@unknown-sup.example", "מסמך מצורף"), files: [{ name: "OrderConfirmation_חתומה-6752988.pdf", mime: "application/pdf", size: 10, content: Buffer.from("") }] }, [], { texts: [""] });
  assert.equal(byFile?.decision, "not_order", "an OrderConfirmation file says the same");
  answer = { isOrder: false, reason: "שרשור בנושא אחר", customer: "", orderNo: "", items: [] };
  await routeMail(p, mail("user51@example.com", "RE: אישור הזמנה 5321"), [], { texts: [] });
  assert.equal(asked.length, 1, "a customer-only sender is still asked");
});

test("an image the AI refuses (400 invalid_image) does not stop the decision: the same question goes again without the images; signature images are not sent at all", async () => {
  const { gateOrder } = await import("@/lib/mes/mail/order-gate.server");
  const sent: boolean[] = [];
  setGateFetcher((async (_url: unknown, init?: RequestInit) => {
    const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: { type: string }[] }[] };
    const hasImage = (req.messages?.[0]?.content ?? []).some((c) => c.type === "image_url");
    sent.push(hasImage);
    if (hasImage) return new Response(JSON.stringify({ error: { message: "invalid_image" } }), { status: 400 });
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ isOrder: true, docType: "customer_order", reason: "הזמנה", customer: "לקוח", orderNo: "PO-1", items: [] }) } }] }), { status: 200 });
  }) as typeof fetch);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(60_000)]);
  const v = await gateOrder({ from: "user53@example.com", fromName: "", subject: "הזמנה", body: "מצורף", files: [{ name: "scan.png", mime: "image/png", size: png.length, content: png }, { name: "image001.png", mime: "image/png", size: 5000, content: png.subarray(0, 5000) }] }, []);
  assert.equal(v?.isOrder, true, "decided without the image");
  assert.deepEqual(sent, [true, false], "first with the scan, then without it; the signature image never");
  setGateFetcher((async (_url: unknown, init?: RequestInit) => {
    const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: { type: string; text?: string }[] }[] };
    asked.push((req.messages?.[0]?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n"));
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }), { status: 200 });
  }) as typeof fetch);
});

test("an order file whose images are broken (a JPEG cut short inside a PDF, a webp named .jpg) is not sent as such to the reader: the type comes from the bytes, a truncated JPEG is dropped", async () => {
  const { imageMime } = await import("@/lib/mes/image-mime");
  const { orderContent } = await import("@/lib/mes/scan-read");
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 1), Buffer.from([0xff, 0xd9])]);
  const cut = jpeg.subarray(0, 120);
  assert.equal(imageMime(jpeg), "image/jpeg");
  assert.equal(imageMime(cut), null, "a JPEG without its end marker");
  const webp = Buffer.concat([Buffer.from("RIFF0000WEBPVP8 "), Buffer.alloc(100)]);
  const parts = await orderContent(webp, "image/jpeg", "photo.jpg");
  assert.match(String((parts[0] as { image_url: { url: string } }).image_url.url), /^data:image\/webp;base64,/, "sent as what it is");
  await assert.rejects(orderContent(cut, "image/jpeg", "cut.jpg"), /לא נמצאה בו תמונה/);
});

test("sensitive mail (payroll / personal) is dropped unread — but an order that says 'פרטי ההזמנה' or 'פרטים:' is not (it was); 'שכר' on its own is caught (Hebrew has no \b)", async () => {
  const { isSensitive } = await import("@/lib/mes/mail/classify");
  const s = (subject: string, body = "") => isSensitive({ subject, body });
  assert.equal(s("מצורפים פרטי ההזמנה"), false);
  assert.equal(s("הזמנה 5321", "פרטים: קופסה 3000 יח׳"), false);
  assert.equal(s("אישור הזמנה 5321"), false);
  assert.equal(s("שכר אוקטובר"), true);
  assert.equal(s("תלוש שכר"), true);
  assert.equal(s("מייל אישי"), true);
  assert.equal(s("Payslip October"), true);
});
