// מפרט 04, שלב ב: קליטת מיילים כותבת את הקבצים דרך המתאם (mail/gmail.server.ts → storeMailFile).
// 1. עם Blob: mail_files.data הוא הפניה "blob:…" והקובץ ב־Blob; בלי Blob: base64 כמו עד עכשיו. 2. הקבצים עולים לפני העסקה; נכשלה העסקה — הם נמחקים מ־Blob.
// 3. reviewQueued קורא את שתי הצורות. 4. ניסיון שער בשעה האחרונה (gateTriedAt) לא קורא קבצים ולא פונה ל־xAI.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { useBlobStore, type BlobStore } from "@/lib/mes/files/blob.server";
import { loadMailFile } from "@/lib/mes/files/mail-file-store.server";
import { setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { setGateFetcher } from "@/lib/mes/mail/order-gate.server";

process.env.XAI_API_KEY = "test-xai";
process.env.MAIL_AI = "off";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

// xAI מדומה: "הזמנה" כשיש במייל PO-; מספר הקריאות נספר. gateDown — השער לא מחליט (500), והפריט נשאר בלי החלטה
let gateCalls = 0;
let gateDown = false;
const gateBodies: string[] = [];
const fakeXai: typeof fetch = async (_url, init) => {
  const body = String(init?.body ?? "{}");
  const req = JSON.parse(body) as { messages?: { content?: { type: string; text?: string }[] }[] };
  const texts = (req.messages?.[0]?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
  if (!texts[0]?.startsWith("אתה מסנן")) return new Response("reader not available in tests", { status: 500 });
  gateCalls += 1;
  gateBodies.push(body);
  if (gateDown) return new Response("down", { status: 500 });
  const mail = texts.slice(1).join("\n");
  const isOrder = /PO-/.test(mail);
  const content = JSON.stringify(isOrder ? { isOrder: true, reason: "הזמנת רכש", customer: "לקוח ד", orderNo: mail.match(/PO-[\w-]+/)?.[0] ?? "", items: [] } : { isOrder: false, reason: "לא הזמנה", customer: "", orderNo: "", items: [] });
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
};
setGateFetcher(fakeXai);
globalThis.fetch = fakeXai;

function memoryStore() {
  const objects = new Map<string, Buffer>();
  const calls = { get: 0, remove: 0 };
  const store: BlobStore = {
    put: async (pathname, body) => {
      objects.set(pathname, body);
      return pathname;
    },
    get: async (pathname) => {
      calls.get += 1;
      const bytes = objects.get(pathname);
      return bytes ? { bytes, contentType: "application/octet-stream" } : null;
    },
    remove: async (pathname) => {
      calls.remove += 1;
      objects.delete(pathname);
    },
  };
  return { store, objects, calls };
}

async function withBlob<T>(store: BlobStore | null, fn: () => Promise<T>): Promise<T> {
  const before = process.env.BLOB_READ_WRITE_TOKEN;
  process.env.BLOB_READ_WRITE_TOKEN = store ? "test-token" : "";
  if (store) useBlobStore(store);
  try {
    return await fn();
  } finally {
    useBlobStore(null);
    if (before === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
    else process.env.BLOB_READ_WRITE_TOKEN = before;
  }
}

const APP_PASS = "abcd efgh ijkl mnop";
function fakeInbox() {
  const inbox = new Map<number, Buffer>();
  let next = 1;
  const add = (messageId: string, subject: string, body: string, file: { name: string; mime: string; data: Buffer }) => {
    const b = "b1";
    const mime = [
      `Message-ID: <${messageId}>`, "From: Buyer <user76@example.com>", `Subject: ${subject}`, "MIME-Version: 1.0", `Content-Type: multipart/mixed; boundary="${b}"`, "",
      `--${b}`, "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", Buffer.from(body).toString("base64"),
      `--${b}`, `Content-Type: ${file.mime}; name="${file.name}"`, `Content-Disposition: attachment; filename="${file.name}"`, "Content-Transfer-Encoding: base64", "", file.data.toString("base64"), `--${b}--`, "",
    ].join("\r\n");
    inbox.set(next, Buffer.from(mime));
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

/** מפעל חדש עם תיבה מחוברת; הפותח המדומה מותקן לפני החיבור (אחרת connectGmail פונה לגוגל באמת) */
async function plant(name: string) {
  const inbox = fakeInbox();
  const uid = `mb-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  must(await api.connectGmail({ address: "user4@example.com", password: APP_PASS }));
  return { id: p.plantId as string, inbox };
}

// תמונת PNG מזערית (החתימה בלבד + תוכן ייחודי): השער שולח תמונה כ־data URL, אז אפשר לראות מה הוא קרא
const png = (tag: string) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`${tag}-${"x".repeat(80)}`)]);
const filesOf = async (plantId: string) => (await raw(`select id, message_id, name, data from mail_files where plant_id = $1 order by name`, [plantId])) as { id: string; message_id: string; name: string; data: string }[];

test("a new message with an attachment is saved as a 'blob:' reference when Blob is available, and as base64 when it is not; both read back the same bytes", async () => {
  const bytes = png("order-1");
  const { store, objects } = memoryStore();
  const withBlobPlant = await plant("מפעל עם Blob");
  withBlobPlant.inbox.add("po-blob@client", "הזמנה PO-1001", "הזמנה PO-1001", { name: "order.png", mime: "image/png", data: bytes });
  await withBlob(store, async () => {
    assert.equal(must(await api.pullGmailNow()).saved, 1);
  });
  const [row] = await filesOf(withBlobPlant.id);
  assert.ok(row && row.data.startsWith("blob:"), `expected a reference, got ${row?.data.slice(0, 20)}`);
  assert.equal(objects.size, 1, "the file is in Blob");
  assert.ok(row.data.includes(`/mail/${row.message_id}/`), "under the message");
  await withBlob(store, async () => assert.deepEqual(await loadMailFile(row.data), bytes));

  const plain = await plant("מפעל בלי Blob");
  plain.inbox.add("po-plain@client", "הזמנה PO-1002", "הזמנה PO-1002", { name: "order.png", mime: "image/png", data: bytes });
  await withBlob(null, async () => {
    assert.equal(must(await api.pullGmailNow()).saved, 1);
  });
  const [old] = await filesOf(plain.id);
  assert.equal(old?.data, bytes.toString("base64"), "no Blob: base64 as before");
  assert.deepEqual(await loadMailFile(old!.data), bytes);
});

test("the upload comes before the transaction: when the save fails, the files already in Blob are deleted, nothing is left in mail_files, and the mail stays for the next pull", async () => {
  const { store, objects, calls } = memoryStore();
  const { id, inbox } = await plant("מפעל כשל");
  inbox.add("po-fail@client", "הזמנה PO-2001", "הזמנה PO-2001", { name: "order.png", mime: "image/png", data: png("fail") });
  await raw(`create or replace function mf_fail() returns trigger as $$ begin raise exception 'boom'; end $$ language plpgsql`);
  await raw(`create trigger mf_fail_t before insert on mail_proposals for each row execute function mf_fail()`);
  try {
    await withBlob(store, async () => {
      const res = await api.pullGmailNow();
      if (res.ok) assert.equal(res.data.saved, 0, "nothing saved");
    });
  } finally {
    await raw(`drop trigger if exists mf_fail_t on mail_proposals`);
  }
  assert.equal(objects.size, 0, "the uploaded file was removed from Blob");
  assert.ok(calls.remove >= 1);
  assert.equal((await filesOf(id)).length, 0, "no mail_files row");
  assert.equal(((await raw(`select count(*)::int as n from mail_messages where plant_id = $1`, [id]))[0] as { n: number }).n, 0, "no message row");
});

test("reviewQueued reads both forms (a blob: reference and base64), and an item tried in the last hour is not read or sent to the AI again; after an hour it is", async () => {
  const { store, objects, calls } = memoryStore();
  const { id } = await plant("מפעל שער");
  const blobBytes = png("from-blob");
  const oldBytes = png("from-base64");
  // שני פריטים בתור בלי החלטת שער (נכנסו לפני השער): לכל אחד הודעה וקובץ אחד, אחד כהפניה ל־Blob ואחד כ־base64
  let blobRef = "";
  await withBlob(store, async () => {
    const { storeMailFile } = await import("@/lib/mes/files/mail-file-store.server");
    blobRef = await storeMailFile(id, "seed", blobBytes, "image/png");
  });
  assert.ok(blobRef.startsWith("blob:"));
  const proposals: string[] = [];
  for (const [n, data] of [["blob", blobRef], ["old", oldBytes.toString("base64")]] as const) {
    const message = crypto.randomUUID();
    await raw(
      `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, conversation_id, from_address, from_name, subject, excerpt, attachments, state, skip_reason, trash_after)
       select $1, $2, id, $3, $4, $4, 'user76@example.com', 'Buyer', $5, $5, '[]', 'processed', '', now() + interval '7 days'
       from mailboxes where plant_id = $2 and source = 'gmail'`,
      [message, id, `gmail:q-${n}`, `q-${n}@client`, `הזמנה PO-300${proposals.length}`],
    );
    const proposal = crypto.randomUUID();
    proposals.push(proposal);
    await raw(`insert into mail_proposals (id, plant_id, message_id, kind, confidence, summary, payload, match, ambiguity, status) values ($1, $2, $3, 'new_order', 0.5, 's', '{}', '{}', '', 'pending')`, [proposal, id, message]);
    await raw(`insert into mail_files (id, plant_id, message_id, name, mime, size, data) values ($1, $2, $3, 'order.png', 'image/png', 60000, $4)`, [crypto.randomUUID(), id, message, data]);
  }

  // השער לא מחליט (500): הפריט נשאר בלי החלטה, אבל הניסיון נרשם
  gateDown = true;
  gateCalls = 0;
  await withBlob(store, async () => {
    must(await api.pullGmailNow());
  });
  assert.ok(gateCalls >= 1, "the gate was asked");
  assert.ok(gateBodies.some((b) => b.includes(blobBytes.toString("base64"))), "the file that lives in Blob reached the gate");
  assert.ok(gateBodies.some((b) => b.includes(oldBytes.toString("base64"))), "the base64 file reached the gate");
  assert.ok(calls.get >= 1, "the Blob file was read through the adapter");
  for (const proposal of proposals) {
    const tried = JSON.parse(((await raw(`select payload from mail_proposals where id = $1`, [proposal]))[0] as { payload: string }).payload);
    assert.match(tried.gateTriedAt, /^\d{4}-\d{2}-\d{2}T/, "gateTriedAt is written on the attempt");
    assert.equal(tried.gate, undefined, "still no decision");
  }

  // בתוך השעה: לא קוראים קבצים ולא פונים ל־xAI
  const getsBefore = calls.get;
  gateCalls = 0;
  await withBlob(store, async () => {
    must(await api.pullGmailNow());
  });
  assert.equal(gateCalls, 0, "no second ask within the hour");
  assert.equal(calls.get, getsBefore, "no file was read from Blob again");

  // אחרי שעה: שוב
  const hourAgo = new Date(Date.now() - 61 * 60_000).toISOString();
  await raw(`update mail_proposals set payload = (payload::jsonb || jsonb_build_object('gateTriedAt', $1::text))::text where id = any($2)`, [hourAgo, proposals]);
  gateCalls = 0;
  await withBlob(store, async () => {
    must(await api.pullGmailNow());
  });
  assert.ok(gateCalls >= 1, "after an hour the gate is asked again");
  assert.ok(calls.get > getsBefore, "and the files are read again");

  // השער מחליט: ההחלטה נשמרת (ו־gateTriedAt נשאר), והפריט לא חוזר לסקירה
  gateDown = false;
  await raw(`update mail_proposals set payload = (payload::jsonb || jsonb_build_object('gateTriedAt', $1::text))::text where id = any($2)`, [hourAgo, proposals]);
  await withBlob(store, async () => {
    must(await api.pullGmailNow());
  });
  for (const proposal of proposals) {
    const decided = JSON.parse(((await raw(`select payload from mail_proposals where id = $1`, [proposal]))[0] as { payload: string }).payload);
    assert.equal(decided.gate?.isOrder, true, "the decision is saved");
    assert.ok(decided.gateTriedAt, "and the attempt time stays");
  }
  assert.ok(objects.size >= 1);
  setInboxOpener(null);
});
