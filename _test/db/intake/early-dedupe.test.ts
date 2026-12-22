// INTAKE-E step 1 + 2 (owner the owner, 30.11.2026: "כפילויות ... מבזבז הרבה קרדיט"; "הלמידה צריכה להיות השוואה בין מה שנפתח בטיוטה, לבין
// מה שהמשרד תיקן ויפתח מתוך הטיוטה").
// • A repeat is closed before any AI call: the same file under another name, the same document rebuilt as new bytes, the same mail
//   delivered again under another Message-ID. A mail with a new file is never a repeat.
// • A file dropped on the order screen that this plant already read (dropped before, or came by mail) is not read again: the earlier
//   read comes back with a note, and no model is asked. "Read again" never reuses.
// • The draft-vs-opened comparison covers the delivery place, the order's notes and each line's details too.
// All data is invented.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { setGateFetcher } from "@/lib/mes/mail/order-gate.server";
import { mailFingerprint, sameFiles, sameMail, textKey, type FilePrint } from "@/lib/mes/mail/fingerprint";
import { readOrderEvents, type ReadEvent } from "@/lib/mes/order-read.server";
import { saveOrderRead } from "@/lib/mes/order-audit.server";
import { pullPurchaseOrder, type PulledOrder } from "@/lib/mes/po-read";
import { auditFields, type SavedOrder } from "@/lib/mes/rules/order-audit";

process.env.XAI_API_KEY = "test-xai";
process.env.MAIL_AI = "off";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

// every call to a model is counted; the gate says "order" for anything with PO- in it, the reader is not available
let aiCalls = 0;
let readerReply = "";
const fakeAi: typeof fetch = async (_url, init) => {
  aiCalls += 1;
  const body = String(init?.body ?? "{}");
  const req = JSON.parse(body) as { messages?: { content?: { type: string; text?: string }[] | string }[] };
  const content = req.messages?.[0]?.content;
  const texts = Array.isArray(content) ? content.filter((c) => c.type === "text").map((c) => c.text ?? "") : [String(content ?? "")];
  if (!texts[0]?.startsWith("אתה מסנן")) {
    // the reader streams an answer only when a test gives one (the drop test); otherwise it is not available
    if (!readerReply || !body.includes('"stream":true')) return new Response("reader not available in tests", { status: 500 });
    const enc = new TextEncoder();
    const reply = readerReply;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}\n\n`));
        controller.enqueue(enc.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    return new Response(stream, { status: 200 });
  }
  const isOrder = /PO-/.test(texts.join("\n"));
  const answer = JSON.stringify(isOrder ? { isOrder: true, reason: "הזמנת רכש", customer: "לקוח דוגמה", orderNo: texts.join("\n").match(/PO-\d+/)?.[0] ?? "PO", items: [] } : { isOrder: false, reason: "לא הזמנה", customer: "", orderNo: "", items: [] });
  return new Response(JSON.stringify({ choices: [{ message: { content: answer } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
};
setGateFetcher(fakeAi);
globalThis.fetch = fakeAi;

/** A text PDF. `title` changes the bytes (metadata) and not the text: an ERP that rebuilds the file at every send */
async function pdf(lines: string[], title = "order"): Promise<Buffer> {
  const { PDFDocument, StandardFonts } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  doc.setTitle(title);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  lines.forEach((l, i) => page.drawText(l, { x: 40, y: 800 - i * 18, size: 11, font }));
  return Buffer.from(await doc.save());
}
const ORDER = ["PURCHASE ORDER PO-7788", "Customer: Example Packaging Ltd", "Line 1  BOX-100  Folding box  qty 5000  price 0.85", "Total 4250.00"];

type Mail = { id: string; from?: string; subject: string; body?: string; date?: string; file?: { name: string; data: Buffer } };
function fakeInbox() {
  const inbox = new Map<number, Buffer>();
  let next = 1;
  const add = (m: Mail) => {
    const b = "b1";
    const head = [`Message-ID: <${m.id}>`, `From: Buyer <${m.from ?? "user43@example.com"}>`, `Subject: ${m.subject}`, `Date: ${m.date ?? "Mon, 30 Nov 2026 08:41:07 +0200"}`, "MIME-Version: 1.0"];
    const text = Buffer.from(m.body ?? "מצורפת הזמנה").toString("base64");
    const mime = m.file
      ? [...head, `Content-Type: multipart/mixed; boundary="${b}"`, "", `--${b}`, "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", text,
          `--${b}`, `Content-Type: application/pdf; name="${m.file.name}"`, `Content-Disposition: attachment; filename="${m.file.name}"`, "Content-Transfer-Encoding: base64", "", m.file.data.toString("base64"), `--${b}--`, ""]
      : [...head, "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", text, ""];
    inbox.set(next, Buffer.from(mime.join("\r\n")));
    return next++;
  };
  const client: InboxClient = {
    uidValidity: 9,
    async listNew(after, limit) {
      return [...inbox.keys()].filter((u) => u > after).sort((a, c) => a - c).slice(0, limit);
    },
    async fetch(uid) {
      const m = inbox.get(uid);
      if (!m) throw new Error("no message");
      return m;
    },
    async label() {},
    async findUid() {
      return null;
    },
    async trash() {},
    async close() {},
  };
  setInboxOpener(async () => client);
  return { add };
}

async function plant(name: string) {
  const inbox = fakeInbox();
  const uid = `ed-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
  return { id: p.plantId as string, uid, inbox };
}
const proposals = async (plantId: string) => ((await raw(`select count(*)::int as n from mail_proposals where plant_id = $1`, [plantId])) as { n: number }[])[0]!.n;
const messages = async (plantId: string) => ((await raw(`select count(*)::int as n from mail_messages where plant_id = $1`, [plantId])) as { n: number }[])[0]!.n;
const repeatLog = async (plantId: string) => (await raw(`select detail, proposal_id from mail_events where plant_id = $1 and action = 'duplicate' and detail like 'חזרה%' order by created_at`, [plantId])) as { detail: string; proposal_id: string | null }[];
const pull = async (plantId: string) => {
  await raw(`update mailboxes set last_pull_at = null, pull_started_at = null where plant_id = $1`, [plantId]);
  return must(await api.pullGmailNow());
};

const fp = (sha256: string, textSha = ""): FilePrint => ({ name: "a.pdf", size: 1, sha256, textSha });

test("the fingerprints: bytes, the document's text (whitespace aside), and sender + topic + minute; a new file is never a repeat", () => {
  assert.equal(textKey("PO 7788   total\n4250.00 ".repeat(3)), textKey("PO7788total4250.00".repeat(3)), "whitespace does not make another document");
  assert.notEqual(textKey("PO 7788 total 4250.00 ".repeat(3)), textKey("PO 7788 total 4250.01 ".repeat(3)), "one digit does");
  assert.equal(textKey("page 1"), "", "a scan's page number is not a document");
  assert.equal(sameFiles([fp("a")], [{ sha256: "a", textSha: "" }]), "bytes");
  assert.equal(sameFiles([fp("b", "t")], [{ sha256: "a", textSha: "t" }]), "text");
  assert.equal(sameFiles([fp("a"), fp("c")], [{ sha256: "a", textSha: "" }]), null, "one new file: may be a revised order");
  assert.equal(sameFiles([], [{ sha256: "a", textSha: "" }]), null);
  const at = new Date("2026-11-30T06:41:07Z");
  const key = mailFingerprint({ from: "user76@example.com", subject: "FW: הזמנה 7788", at });
  assert.equal(key, mailFingerprint({ from: "user76@example.com", subject: "fw:  הזמנה 7788", at: new Date("2026-11-30T06:41:55Z") }), "case, spacing and seconds aside");
  assert.notEqual(key, mailFingerprint({ from: "user76@example.com", subject: "RE: FW: הזמנה 7788", at }), "a reply is another mail");
  assert.notEqual(key, mailFingerprint({ from: "user76@example.com", subject: "הזמנה 7788", at: new Date("2026-11-30T06:42:01Z") }), "another minute");
  assert.equal(mailFingerprint({ from: "", subject: "הזמנה 7788", at }), "", "never a key of blanks");
  assert.equal(sameMail({ fingerprint: key, files: [], body: "נא לייצר 2000 קופסאות\n-- relay" }, { fingerprint: key, prints: [], fileCount: 0, body: "נא לייצר 2000 קופסאות" }), true, "a relay's footer");
  assert.equal(sameMail({ fingerprint: key, files: [], body: "נא לבטל את ההזמנה" }, { fingerprint: key, prints: [], fileCount: 0, body: "נא לייצר 2000 קופסאות" }), false, "other words in the same minute: another mail");
  assert.equal(sameMail({ fingerprint: key, files: [fp("x")] }, { fingerprint: key, prints: [{ sha256: "y", textSha: "" }], fileCount: 1 }), false, "same subject and minute, another file: a second order");
});

test("a repeated order mail is closed before the gate and the reader: the same file renamed, the same document rebuilt, the same mail under another Message-ID; a new document is read", async () => {
  const f = await plant("מפעל חזרות מייל");
  const first = await pdf(ORDER, "first");
  f.inbox.add({ id: "po-1@client", subject: "הזמנה PO-7788", file: { name: "PO-7788.pdf", data: first } });
  aiCalls = 0;
  assert.equal((await pull(f.id)).saved, 1);
  assert.ok(aiCalls > 0, "the first mail is read (the gate at least)");
  assert.equal(await proposals(f.id), 1);
  const stored = ((await raw(`select attachments from mail_messages where plant_id = $1`, [f.id])) as { attachments: string }[])[0]!.attachments;
  assert.match(stored, /"sha256":"[0-9a-f]{64}"/, "the prints are stored with the mail");
  assert.match(stored, /"textSha":"[0-9a-f]{64}"/);

  // forwarded by the office under another name and another Message-ID: the same bytes
  f.inbox.add({ id: "po-1-fw@gold", from: "user119@example.com", subject: "FW: הזמנה PO-7788", date: "Mon, 30 Nov 2026 09:12:00 +0200", file: { name: "הזמנה מהלקוח.pdf", data: first } });
  aiCalls = 0;
  let r = await pull(f.id);
  assert.deepEqual([r.saved, r.duplicates, aiCalls], [0, 1, 0], "no AI for the same file");
  // the ERP sent it again: new bytes (metadata), the same text
  const rebuilt = await pdf(ORDER, "second send");
  assert.notDeepEqual(rebuilt, first);
  f.inbox.add({ id: "po-1-again@client", subject: "הזמנה PO-7788", date: "Mon, 30 Nov 2026 10:00:00 +0200", file: { name: "PO-7788.pdf", data: rebuilt } });
  aiCalls = 0;
  r = await pull(f.id);
  assert.deepEqual([r.saved, r.duplicates, aiCalls], [0, 1, 0], "no AI for the same document");
  assert.equal(await proposals(f.id), 1, "nothing new in the queue");
  const log = await repeatLog(f.id);
  assert.equal(log.length, 2);
  assert.match(log[0]!.detail, /אותו קובץ/);
  assert.match(log[1]!.detail, /אותו מסמך/);
  assert.ok(log.every((l) => l.proposal_id), "noted on the existing queue item");

  // a revised order (one number changed) is a new document: read as usual.
  // Its own title, so its size is never the first file's: pdf-lib's dates make the size move by a byte from second to second, and a file
  // of the same name and the same size is "the same mail" by contentKey (same-mail.ts, files = name + size). With the same title the
  // two were 1063 / 1063 bytes now and then, and CI failed here (PR 528, 13.12: "1 !== 0", logged as "אותו מייל הגיע שוב").
  const revised = await pdf(ORDER.map((l) => l.replace("5000", "6000")), "revised order");
  assert.notEqual(revised.length, first.length, "the revised file is not the same name + size as the first");
  f.inbox.add({ id: "po-2@client", subject: "הזמנה PO-7788 מעודכנת", date: "Mon, 30 Nov 2026 11:00:00 +0200", file: { name: "PO-7788.pdf", data: revised } });
  aiCalls = 0;
  r = await pull(f.id);
  assert.equal(r.duplicates, 0);
  assert.ok(aiCalls > 0, "a new document is read");
});

test("a mail with no file delivered twice under another Message-ID (same sender, subject and minute) is one mail; the same subject in that minute with another file is not", async () => {
  const f = await plant("מפעל חזרות בלי קובץ");
  f.inbox.add({ id: "t-1@client", subject: "הזמנה PO-9100 בגוף המייל", body: "נא לייצר PO-9100: 2000 קופסאות BOX-9" });
  assert.equal((await pull(f.id)).saved, 1);
  // the server delivered it again with a footer of its own: another body, so the older content key does not see it
  f.inbox.add({ id: "t-1-copy@relay", subject: "הזמנה PO-9100 בגוף המייל", body: "נא לייצר PO-9100: 2000 קופסאות BOX-9\n-- נשלח דרך שרת הדואר" });
  aiCalls = 0;
  const r = await pull(f.id);
  assert.deepEqual([r.saved, r.duplicates, aiCalls], [0, 1, 0]);
  assert.match((await repeatLog(f.id))[0]!.detail, /אותו מייל/);
  // the same subject and minute, with a file: a second order
  f.inbox.add({ id: "t-2@client", subject: "הזמנה PO-9100 בגוף המייל", file: { name: "other.pdf", data: await pdf(["PURCHASE ORDER PO-9100", "Line 1 BOX-9 qty 2000 price 1.10 and more text here"]) } });
  const before = await messages(f.id);
  const again = await pull(f.id);
  assert.equal(again.duplicates, 0);
  assert.equal(await messages(f.id), before + 1);
});

async function readOnce(plantId: string, bytes: Buffer, reuse: boolean): Promise<{ done: Extract<ReadEvent, { type: "done" }> | null; calls: number }> {
  const events: ReadEvent[] = [];
  aiCalls = 0;
  await readOrderEvents(plantId, { bytes, mime: "application/pdf", name: "upload.pdf" }, (e) => events.push(e), new AbortController().signal, { reuse });
  return { done: (events.find((e) => e.type === "done") as Extract<ReadEvent, { type: "done" }> | undefined) ?? null, calls: aiCalls };
}

test("a dropped file is read once: its read carries the file's sha256, the same bytes come back from that read with no model call and a note; without reuse (read again) it is read anew", async () => {
  const f = await plant("מפעל קובץ פעמיים");
  // a real customer document whose text layer is broken, so the reader (AI) reads it (the same fixture as mail-vs-screen.test.ts)
  const bytes = fs.readFileSync("_test/fixtures/po-660080.pdf");
  readerReply = JSON.stringify({ customer: "לקוח קובץ דוגמה", taxId: "", orderNo: "660080", lines: [{ itemCode: "67066002", productName: "", details: "", qty: "2", unitPrice: "757.00", lineTotal: "1514.00" }], text: "" });
  try {
    const first = await readOnce(f.id, bytes, true);
    assert.ok(first.done, "the first drop is read");
    assert.ok(first.calls > 0, "by the model");
    assert.match(String(first.done!.pulled.fileSha256), /^[0-9a-f]{64}$/, "the read carries the file's identity");
    // the screen keeps what the reader gave (api/order-read.ts → saveOrderRead)
    assert.ok(await saveOrderRead(f.id, f.uid, first.done!.pulled, "upload.pdf"));
    const second = await readOnce(f.id, bytes, true);
    assert.equal(second.calls, 0, "no model, no registry: nothing leaves the server");
    assert.deepEqual([second.done!.pulled.orderNo, second.done!.pulled.lines.length], [first.done!.pulled.orderNo, first.done!.pulled.lines.length]);
    assert.ok(second.done!.pulled.layoutNotes?.some((n) => /כבר נקרא/.test(n)), "the office is told");
    assert.match(second.done!.stage, /בלי AI/);
    // "read again" never reuses: the model is asked again
    const fresh = await readOnce(f.id, bytes, false);
    assert.ok(fresh.calls > 0);
    assert.ok(!fresh.done?.pulled.layoutNotes?.some((n) => /כבר נקרא/.test(n)));
    // another plant never sees this plant's read
    const other = await plant("מפעל אחר");
    const foreign = await readOnce(other.id, bytes, true);
    assert.ok(foreign.calls > 0, "tenant-safe: read anew");
  } finally {
    readerReply = "";
  }
});

test("a dropped file that already came by mail comes back from the mail's read, without the memory's marks, and says its queue item is waiting", async () => {
  const f = await plant("מפעל קובץ מהמייל");
  const bytes = await pdf(ORDER, "mail");
  const { sha256 } = await import("@/lib/mes/mail/fingerprint");
  const order: PulledOrder = {
    ...pullPurchaseOrder(""),
    customer: "לקוח מייל דוגמה",
    orderNo: "PO-7788",
    fileSha256: sha256(bytes),
    lines: [{ itemCode: "OUR-1", barcode: "", description: "Folding box", qty: "5000", unitPrice: "0.85", due: "", details: "", memory: { was: "BOX-100", by: "code" } }],
  };
  const box = ((await raw(`select id from mailboxes where plant_id = $1`, [f.id])) as { id: string }[])[0]!.id;
  const mid = crypto.randomUUID();
  await raw(`insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, attachments) values ($1, $2, $3, $4, $4, 'user43@example.com', 'הזמנה', '', 'processed', '[]')`, [mid, f.id, box, `g-${mid}`]);
  await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', 'הזמנה', $4, 'pending')`, [crypto.randomUUID(), f.id, mid, JSON.stringify({ order })]);
  const got = await readOnce(f.id, bytes, true);
  assert.equal(got.calls, 0);
  assert.equal(got.done!.pulled.customer, "לקוח מייל דוגמה");
  assert.equal(got.done!.pulled.lines[0]!.itemCode, "BOX-100", "what the reader gave: the memory is applied by whoever applies it now");
  assert.equal(got.done!.pulled.lines[0]!.memory, undefined);
  assert.ok(got.done!.pulled.layoutNotes?.some((n) => /כבר הגיע במייל.*ממתין במסך האישורים/.test(n)));
});

test("the draft-vs-opened comparison measures the delivery place, the order's notes and each line's details", () => {
  const read: PulledOrder = {
    ...pullPurchaseOrder(""),
    customer: "לקוח",
    orderNo: "1",
    notes: "לספק עד 10:00",
    shipToName: "מחסן צפון",
    shipToCity: "חיפה",
    lines: [{ itemCode: "A", barcode: "", description: "קופסה", qty: "10", unitPrice: "1", due: "", details: "לבן" }],
  };
  const saved: SavedOrder = {
    customer: "לקוח",
    taxId: "",
    orderNo: "1",
    due: "",
    spec: { shipToName: "מחסן דרום", shipToCity: "באר שבע", sourceRef: "לספק עד 10:00", shipAddress: "רחוב הלקוח 1" },
    lines: [{ itemCode: "A", description: "קופסה", qty: 10, unitPrice: "1", due: "", requested: "", customerPo: "", mergedFrom: "", spec: {}, details: "חום" }],
  };
  const rows = auditFields(read, saved);
  const of = (lineNo: number, field: string) => rows.find((r) => r.lineNo === lineNo && r.field === field);
  assert.deepEqual([of(0, "deliveryPlace")?.outcome, of(0, "deliveryPlace")?.read, of(0, "deliveryPlace")?.saved], ["changed", "מחסן צפון · חיפה", "מחסן דרום · באר שבע"], "the customer's own address is not the ship-to");
  assert.equal(of(0, "notes")?.outcome, "same");
  assert.deepEqual([of(1, "details")?.outcome, of(1, "details")?.saved], ["changed", "חום"]);
  // no ship-to in the document and none saved: nothing to measure (the customer's address in shipAddress is not a correction)
  const none = auditFields({ ...read, shipToName: "", shipToCity: "" }, { ...saved, spec: { ...saved.spec, shipToName: "", shipToCity: "" } });
  assert.equal(none.find((r) => r.field === "deliveryPlace")?.outcome, "empty");
  // a caller from before (no details on the saved line) adds no details row
  assert.equal(auditFields(read, { ...saved, lines: saved.lines.map(({ details: _d, ...l }) => l) }).some((r) => r.field === "details"), false);
});
