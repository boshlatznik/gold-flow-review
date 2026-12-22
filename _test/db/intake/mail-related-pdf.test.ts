// PDF מוטמע במייל (25.11.2026, לקוח ג PO263183, פריט 86ab68ba): Outlook שלח את ההזמנה כ־PDF "inline" בתוך multipart/related, והקליטה
// זרקה כל חלק מוטמע — הקובץ לא נשמר, "הקובץ לא נמצא" בלחיצה עליו, וההזמנה לא נקראה ממנו.
// 1. PDF מוטמע נשמר ונפתח; תמונה מוטמעת (חתימה / לוגו) עדיין לא. 2. הודעה שכבר נשמרה בלי הקובץ: "קריאה מחדש" מושכת אותו שוב מהתיבה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { savedAttachments, setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { mailFileId } from "@/lib/mes/api/gmail";
import { setGateFetcher } from "@/lib/mes/mail/order-gate.server";

process.env.XAI_API_KEY = "test-xai";
process.env.MAIL_AI = "off";
const fakeXai: typeof fetch = async (_url, init) => {
  const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: { type: string; text?: string }[] }[] };
  const texts = (req.messages?.[0]?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
  if (!texts[0]?.startsWith("אתה מסנן")) return new Response("reader not available in tests", { status: 500 });
  const content = JSON.stringify({ isOrder: true, reason: "הזמנת רכש", customer: "לקוח ג", orderNo: "PO263183", items: [{ item: "X", qty: "100" }] });
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
};
setGateFetcher(fakeXai);
globalThis.fetch = fakeXai;

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const PDF = Buffer.from("%PDF-1.4 custc po263183");
/** כמו ש־Outlook שולח: גוף HTML, לוגו מוטמע, וה־PDF מוטמע (inline) — כולם בתוך multipart/related */
const relatedMail = (messageId: string) =>
  Buffer.from(
    [
      `Message-ID: <${messageId}>`, "From: Custc <user124@example.com>", "Subject: הזמנת רכש PO263183", "MIME-Version: 1.0",
      'Content-Type: multipart/related; boundary="R"', "", "--R", "Content-Type: text/html; charset=utf-8", "", '<p>מצורפת הזמנה PO263183 <img src="cid:logo"></p>',
      "--R", 'Content-Type: image/png; name="image001.png"', "Content-ID: <logo>", 'Content-Disposition: inline; filename="image001.png"', "Content-Transfer-Encoding: base64", "",
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0]).toString("base64"),
      "--R", 'Content-Type: application/pdf; name="PO263183-IMD00020010.pdf"', "Content-ID: <pdf1>", 'Content-Disposition: inline; filename="PO263183-IMD00020010.pdf"', "Content-Transfer-Encoding: base64", "",
      PDF.toString("base64"),
      "--R--", "",
    ].join("\r\n"),
  );

function inbox() {
  const box = new Map<number, Buffer>();
  let next = 1;
  const client: InboxClient = {
    uidValidity: 5,
    async listNew(after, limit) {
      return [...box.keys()].filter((u) => u > after).sort((a, b) => a - b).slice(0, limit);
    },
    async fetch(uid) {
      const m = box.get(uid);
      if (!m) throw new Error("no message");
      return m;
    },
    async label() {},
    async findUid(messageId) {
      const id = messageId.replace(/^<|>$/g, "");
      for (const [uid, m] of box) if (m.toString().includes(`Message-ID: <${id}>`)) return uid;
      return null;
    },
    async trash() {},
    async close() {},
  };
  setInboxOpener(async () => client);
  return { add: (m: Buffer) => (box.set(next, m), next++) };
}

async function plant(name: string) {
  const uid = `rp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  must(await api.connectGmail({ address: "user4@example.com", password: "abcdefghijklmnop" }));
  return p.plantId as string;
}

test("the file id: a string, or { id } / { fileId }; anything else is empty", () => {
  assert.equal(mailFileId("f-1"), "f-1");
  assert.equal(mailFileId({ id: "f-2" }), "f-2");
  assert.equal(mailFileId({ fileId: "f-3" }), "f-3");
  assert.equal(mailFileId({ data: "x" }), "");
  assert.equal(mailFileId(null), "");
  assert.equal(mailFileId("x".repeat(200)).length, 80);
});

test("which parts are kept: an inline PDF inside multipart/related is kept; an inline image there (signature / logo) is not; a real attachment always is", () => {
  const kept = savedAttachments([
    { filename: "image001.png", contentType: "image/png", related: true, contentDisposition: "inline" },
    { filename: "PO263183-IMD00020010.pdf", contentType: "application/pdf", related: true, contentDisposition: "inline" },
    { filename: "logo.jpg", contentType: "application/octet-stream", related: true, contentDisposition: "inline" },
    { filename: "photo.jpg", contentType: "image/jpeg", related: true, contentDisposition: "attachment" },
    { filename: "order.xlsx", contentType: "application/vnd.ms-excel", related: false, contentDisposition: "inline" },
  ]);
  assert.deepEqual(kept.map((f) => f.filename), ["PO263183-IMD00020010.pdf", "photo.jpg", "order.xlsx"]);
});

test("a new mail with the PO as an inline PDF: the PDF is saved with the item, listed and opens; the inline logo is not saved", async () => {
  const box = inbox();
  const id = await plant("מפעל PDF מוטמע");
  box.add(relatedMail("po263183@custc"));
  assert.equal(must(await api.pullGmailNow()).saved, 1);
  const files = (await raw(`select f.id, f.name, f.mime from mail_files f join mail_messages m on m.id = f.message_id where m.plant_id = $1 order by f.name`, [id])) as { id: string; name: string; mime: string }[];
  assert.deepEqual(files.map((f) => f.name), ["PO263183-IMD00020010.pdf"], "the PDF is kept, the logo is not");
  const opened = must(await api.mailFile(files[0]!.id as never)) as { name: string; mime: string; data: string };
  assert.equal(opened.name, "PO263183-IMD00020010.pdf");
  assert.deepEqual(Buffer.from(opened.data, "base64"), PDF, "the same bytes open from the approvals screen");
  // the object form the order-intake bot uses ({ id } / { fileId }) opens the same file; it used to become "" — "הקובץ לא נמצא"
  for (const form of [{ id: files[0]!.id }, { fileId: files[0]!.id }]) {
    assert.deepEqual(Buffer.from((must(await api.mailFile(form as never)) as { data: string }).data, "base64"), PDF, JSON.stringify(Object.keys(form)));
  }
  const empty = await api.mailFile({} as never);
  assert.equal(empty.ok, false);
  assert.match((empty as { error: string }).error, /חסר מזהה הקובץ/);
  setInboxOpener(null);
});

test("an item that came in before the fix, without its PDF: 'קריאה מחדש' fetches the files again from the box by Message-ID, once", async () => {
  const box = inbox();
  const id = await plant("מפעל בלי הקובץ");
  box.add(relatedMail("old-po@custc"));
  // as it was saved before the fix: the message and the proposal, no mail_files row
  const message = crypto.randomUUID();
  await raw(
    `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, conversation_id, from_address, from_name, subject, excerpt, attachments, state, skip_reason, trash_after)
     select $1, $2, id, 'gmail:old-po@custc', 'old-po@custc', 'old-po@custc', 'user124@example.com', 'Custc', 'הזמנת רכש PO263183', 'מצורפת הזמנה', '[]', 'processed', '', now() + interval '7 days'
     from mailboxes where plant_id = $2 and source = 'gmail'`,
    [message, id],
  );
  const proposal = crypto.randomUUID();
  await raw(`insert into mail_proposals (id, plant_id, message_id, kind, confidence, summary, payload, match, ambiguity, status) values ($1, $2, $3, 'new_order', 0.3, 's', '{}', '{}', '', 'pending')`, [proposal, id, message]);
  must(await api.rereadProposal(proposal as never));
  const files = (await raw(`select id, name from mail_files where message_id = $1`, [message])) as { id: string; name: string }[];
  assert.deepEqual(files.map((f) => f.name), ["PO263183-IMD00020010.pdf"]);
  assert.deepEqual(Buffer.from((must(await api.mailFile(files[0]!.id as never)) as { data: string }).data, "base64"), PDF);
  const listed = JSON.parse(((await raw(`select attachments from mail_messages where id = $1`, [message]))[0] as { attachments: string }).attachments) as { name: string }[];
  assert.deepEqual(listed.map((a) => a.name), ["PO263183-IMD00020010.pdf"]);
  // a second reread doesn't fetch again (the message has its file now)
  must(await api.rereadProposal(proposal as never));
  assert.equal(((await raw(`select count(*)::int as n from mail_files where message_id = $1`, [message]))[0] as { n: number }).n, 1);
  setInboxOpener(null);
});
