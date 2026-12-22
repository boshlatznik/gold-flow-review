// ציון ביטחון אמיתי להצעות מהמייל (T4, 22.11.2026): במקום 0.8 / 0.3 קבועים — מרכיבים בעלי שם, נשמרים עם ההצעה, מוצגים בתור,
// וממיינים ומסננים לפיהם. הציון לא משנה מה מסווג ומה נפתח.
// הקריאות כאן בנויות מהנתונים של המקרים שדווחו (הזמנה נקייה של תבנית, סרוק בלי מספר הזמנה, חסרות שורות, פער בסכום, אי־הסכמה בין
// השער לקורא); קבצי הלקוחות עצמם אינם במאגר.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { proposalQuery } from "@/lib/mes/api/mail";
import { CONFIDENCE_WEIGHTS, confidenceBand, NO_LINES_CAP, scoreOrder, type ConfidenceInput } from "@/lib/mes/mail/confidence";
import { setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { setGateFetcher } from "@/lib/mes/mail/order-gate.server";

process.env.XAI_API_KEY = "test-xai";
process.env.MAIL_AI = "off";
const fakeXai: typeof fetch = async (_url, init) => {
  const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: { type: string; text?: string }[] }[] };
  const texts = (req.messages?.[0]?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
  if (!texts[0]?.startsWith("אתה מסנן")) return new Response("reader not available in tests", { status: 500 });
  const orderNo = texts.slice(1).join("\n").match(/PO-[\w-]+/)?.[0] ?? "";
  const content = JSON.stringify({ isOrder: Boolean(orderNo), reason: "הזמנת רכש מלקוח", customer: "לקוח ד", orderNo, items: [] });
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
};
setGateFetcher(fakeXai);
globalThis.fetch = fakeXai;

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const line = { itemCode: "BXADB040", barcode: "", description: "קופסה", qty: "5000", unitPrice: "0.5", due: "", details: "" };
const ok = { ok: true, docTotal: 2500, linesTotal: 2500, gapPct: 0, basis: "subtotal" as const, skipped: "", note: "" };
/** קריאה נקייה של תבנית ללקוח מוכר: ח.פ., מספר הזמנה, סכום תואם, כל השורות, PDF, בלי כפילות */
const clean = (): ConfidenceInput => ({
  order: {
    customer: "לקוח ה", taxId: "519000087", orderNo: "PO26000104", lines: [line, line],
    readBy: { source: "template", template: "custe", checks: [], confidence: 1 },
    totalsCheck: ok, linesCheck: { ok: true, found: 2, expected: 2, by: "rows", note: "" },
  },
  file: "הזמנה PO26000104.pdf",
  known: null,
  duplicates: 0,
});
const withOrder = (patch: Record<string, unknown>, extra: Partial<ConfidenceInput> = {}): ConfidenceInput => {
  const base = clean();
  return { ...base, ...extra, order: { ...base.order!, ...patch } as ConfidenceInput["order"] };
};
const score = (i: ConfidenceInput) => scoreOrder(i).score;

test("the weights add up to 1, every component is named and carries its value, weight and a reason", () => {
  assert.equal(Math.round(Object.values(CONFIDENCE_WEIGHTS).reduce((a, b) => a + b, 0) * 1000) / 1000, 1);
  const c = scoreOrder(clean());
  assert.deepEqual(c.components.map((x) => x.id), ["template", "source", "customer", "order_no", "totals", "lines", "agreement", "layer", "duplicate"]);
  for (const x of c.components) {
    assert.ok(x.value >= 0 && x.value <= 1, x.id);
    assert.equal(x.weight, CONFIDENCE_WEIGHTS[x.id]);
    assert.ok(x.note.length > 2, `${x.id} has a reason`);
  }
});

test("a clean template read of a known customer with matching totals scores high; a scanned read with no order number, a totals gap, missing lines or a disagreement scores low", () => {
  const high = scoreOrder(clean());
  assert.equal(high.score, 1);
  assert.equal(confidenceBand(high.score), "high");

  // סרוק: תמונה, נקרא במודל, בלי ח.פ. ובלי מספר הזמנה, הסכום לא נבדק, אין מספר שורות במסמך
  const scanned = scoreOrder({
    order: { customer: "לקוח ג", taxId: "", orderNo: "", lines: [line], readBy: { source: "ai", template: "", checks: [], confidence: 0.5 }, totalsCheck: undefined, linesCheck: undefined },
    file: "scan0012.jpg",
  });
  assert.ok(scanned.score < 0.5, `scanned ${scanned.score}`);
  assert.equal(confidenceBand(scanned.score), "low");

  assert.ok(score(withOrder({ totalsCheck: { ...ok, ok: false, linesTotal: 1800, gapPct: 28 } })) < score(clean()) - 0.1, "a totals gap");
  assert.ok(score(withOrder({ linesCheck: { ok: false, found: 5, expected: 8, by: "rows", note: "" } })) < score(clean()) - 0.1, "missing lines");
  assert.ok(score(withOrder({ disagreement: { reader: "not_order", reread: "m", rereadSaid: "", kept: "reread", confirmed: false } })) < score(clean()), "gate and reader disagree");
  const bad = scoreOrder(
    withOrder({ taxId: "", orderNo: "", totalsCheck: { ...ok, ok: false }, linesCheck: { ok: false, found: 5, expected: 8, by: "rows", note: "" }, docTypeWarning: "לא הזמנה", readBy: { source: "ai", template: "", checks: [], confidence: 0 } }, { file: "po.jpg" }),
  );
  assert.ok(bad.score < 0.3, `everything wrong ${bad.score}`);
});

test("each component moves the score the expected way, and only by its own weight", () => {
  const base = score(clean());
  // הציון מעוגל לשתי ספרות, ולכן ההפרש מתאים למשקל בטווח של אחוז אחד
  const drop = (i: ConfidenceInput) => base - score(i);
  const same = (got: number, want: number) => assert.ok(Math.abs(got - want) <= 0.011, `${got} vs ${want}`);
  same(drop(withOrder({ readBy: { source: "text", template: "", checks: [], confidence: 1 } })), CONFIDENCE_WEIGHTS.template);
  same(drop(withOrder({ readBy: { source: "ai", template: "", checks: [], confidence: 1 } })), Math.round((CONFIDENCE_WEIGHTS.template + CONFIDENCE_WEIGHTS.source / 2) * 100) / 100);
  same(drop(withOrder({ taxId: "" })), Math.round((CONFIDENCE_WEIGHTS.customer / 2) * 100) / 100);
  same(drop(withOrder({ taxId: "", customer: "" })), CONFIDENCE_WEIGHTS.customer);
  same(drop(withOrder({ orderNo: "" })), CONFIDENCE_WEIGHTS.order_no);
  same(drop(withOrder({ totalsCheck: { ...ok, skipped: "אין סכום במסמך", docTotal: null } })), Math.round((CONFIDENCE_WEIGHTS.totals / 2) * 100) / 100);
  same(drop(withOrder({ totalsCheck: { ...ok, ok: false } })), CONFIDENCE_WEIGHTS.totals);
  same(drop(withOrder({ linesCheck: undefined })), Math.round((CONFIDENCE_WEIGHTS.lines * 0.3) * 100) / 100);
  same(drop(withOrder({ docTypeWarning: "x" })), CONFIDENCE_WEIGHTS.agreement);
  same(drop({ ...clean(), file: "scan.png" }), Math.round((CONFIDENCE_WEIGHTS.layer * 0.7) * 100) / 100);
  same(drop({ ...clean(), file: "" }), Math.round((CONFIDENCE_WEIGHTS.layer * 0.6) * 100) / 100);
  same(drop({ ...clean(), duplicates: 2 }), Math.round((CONFIDENCE_WEIGHTS.duplicate / 2) * 100) / 100);
  same(drop({ ...clean(), known: { kind: "already_open" } }), Math.round((CONFIDENCE_WEIGHTS.duplicate * 0.8) * 100) / 100);
  assert.equal(score(withOrder({ lines: [] })), NO_LINES_CAP);
  assert.equal(score({ order: null, file: "" }) <= NO_LINES_CAP, true, "nothing read at all");
});

function fakeInbox() {
  const inbox = new Map<number, Buffer>();
  let next = 1;
  const add = (messageId: string, subject: string, body: string) => {
    const mime = [`Message-ID: <${messageId}>`, "From: Buyer <user76@example.com>", `Subject: ${subject}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", Buffer.from(body).toString("base64"), ""].join("\r\n");
    inbox.set(next++, Buffer.from(mime));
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

async function plant(name: string) {
  const uid = `cf-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name })) as { plantId: string };
  await raw(`update members set can_approve_mail = true where plant_id = $1`, [p.plantId]);
  return p.plantId;
}

test("through the Gmail inbox: the proposal is saved with a computed score and its components (not 0.8 / 0.3), the score column equals the payload's, and the inbox returns it", async () => {
  const p = await plant("מפעל ציון ביטחון");
  const box = fakeInbox();
  try {
    must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
    box.add("c1@client", "הזמנה PO-9001", 'הזמנה מספר PO-9001\nמק"ט BOX-1 כמות 3000');
    assert.equal(must(await api.pullGmailNow()).saved, 1);
    const row = ((await raw(`select confidence, payload from mail_proposals where plant_id = $1`, [p])) as { confidence: number; payload: string }[])[0]!;
    const conf = JSON.parse(row.payload).confidence as { score: number; components: { id: string; value: number; weight: number; note: string }[] };
    assert.ok(conf, "the components are stored with the proposal");
    assert.equal(conf.components.length, 9);
    assert.equal(Number(row.confidence), conf.score);
    assert.notEqual(Number(row.confidence), 0.8, "no longer the constant");
    assert.notEqual(Number(row.confidence), 0.3);
    // מייל בלי קובץ ובלי ח.פ.: ביטחון בינוני־נמוך, ולא "גבוה"
    assert.ok(conf.score < 0.8, `body-only read ${conf.score}`);
    assert.equal(conf.components.find((c) => c.id === "layer")?.value, 0.4);
    const listed = must((await (api.listProposals as unknown as (i: unknown) => Promise<R<{ items: { confidence: number; payload: { confidence?: { score: number } } }[] }>>)({ tab: "pending" })));
    assert.equal(listed.items[0]!.confidence, conf.score);
    assert.equal(listed.items[0]!.payload.confidence?.score, conf.score);
  } finally {
    setInboxOpener(null);
  }
});

test("the inbox sorts and filters by confidence: lowest first, highest first, low / medium / high bands, and paging keeps its place; a bad value falls back", async () => {
  const p = await plant("מפעל מיון לפי ביטחון");
  const boxId = `box-${p}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, source) values ($1, $2, 'gmail', 'orders@gmail.test', 'gmail')`, [boxId, p]);
  const seed = async (subject: string, confidence: number, day: number) => {
    const mid = crypto.randomUUID();
    const id = crypto.randomUUID();
    await raw(`insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, received_at, attachments) values ($1, $2, $3, $4, $4, 'b@client.test', $5, 'x', 'processed', $6, '[]')`, [mid, p, boxId, `g-${mid}`, subject, `2026-11-${String(day).padStart(2, "0")}T08:00:00Z`]);
    await raw(`insert into mail_proposals (id, plant_id, message_id, kind, confidence, summary, payload, status) values ($1, $2, $3, 'new_order', $4, $5, $6, 'pending')`, [id, p, mid, confidence, subject, JSON.stringify({ order: { customer: "", taxId: "", orderNo: "", lines: [line] } })]);
    return id;
  };
  const a = await seed("A", 0.95, 1);
  const b = await seed("B", 0.2, 2);
  const c = await seed("C", 0.6, 3);
  const d = await seed("D", 0.8, 4);
  const e = await seed("E", 0.49, 5);
  const list = async (q: Record<string, unknown>) => must(await (api.listProposals as unknown as (i: unknown) => Promise<R<{ items: { id: string }[]; total: number }>>)({ tab: "pending", ...q }));
  const ids = async (q: Record<string, unknown>) => (await list(q)).items.map((x) => x.id);

  assert.deepEqual(await ids({ sort: "conf_low" }), [b, e, c, d, a]);
  assert.deepEqual(await ids({ sort: "conf_high" }), [a, d, c, e, b]);
  assert.deepEqual(await ids({ sort: "new" }), [e, d, c, b, a], "the default order is unchanged");
  assert.deepEqual((await ids({ conf: "low" })).sort(), [b, e].sort());
  assert.deepEqual(await ids({ conf: "mid" }), [c]);
  assert.deepEqual((await ids({ conf: "high" })).sort(), [a, d].sort(), "80% belongs to high");
  assert.deepEqual(await ids({ conf: "low", sort: "conf_low" }), [b, e]);
  // דפים: הסדר נשמר בין דפים, והסך מתאים לסינון
  assert.deepEqual(await ids({ sort: "conf_low", page: 1, pageSize: 2 }), [b, e]);
  assert.deepEqual(await ids({ sort: "conf_low", page: 2, pageSize: 2 }), [c, d]);
  assert.deepEqual(await ids({ sort: "conf_low", page: 3, pageSize: 2 }), [a]);
  assert.equal((await list({ conf: "low", page: 1, pageSize: 1 })).total, 2);
  // קלט גרוע חוזר לברירת המחדל
  const bad = proposalQuery({ tab: "pending", sort: "conf_sideways", conf: "everything" });
  assert.deepEqual([bad.sort, bad.conf], ["new", ""]);
  assert.equal((await list({ conf: "everything" })).items.length, 5);
});
