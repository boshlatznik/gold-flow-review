// תגובה מאוחרת בשרשור מעדכנת את הפריט של אותו שרשור (18.11.2026, פריט cf11fa10 בתור): לקוח ג שלחה את PO262710
// ("FW: PO262710 הזמנת רכש מספר"). ב־19.10, באותו שרשור: ענבל — "מבקשת אישור לביטול הזמנה זו"; איש ה־IT לשעבר אישר; ענבל — "תודה איש ה־IT לשעבר /
// ההזמנה בוטלה". הקליטה לא הסתכלה על התגובות, והפריט נשאר בתור כ"הזמנה חדשה". בחשבשבת הזמנה 22449 של אותה הזמנה עוד פתוחה.
// 1. פריט אחד לכל שיחה (References / In-Reply-To / נושא / מספר ההזמנה). 2. תגובות מאוחרות משנות את המצב שלו.
// 3. ביטול — הפריט נדחה לבד עם "לא רלוונטי – בוטלה (…)". 4. מסמך שעוד פתוח בחשבשבת — משימה לבעלים; שום דבר לא נסגר לבד.
// הדחייה הזו לא מלמדת את המסנן "הזמנות רכש של לקוח ג אינן הזמנה".
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { loadExamples, setGateFetcher } from "@/lib/mes/mail/order-gate.server";
import { cancelReason, threadSignal } from "@/lib/mes/mail/thread-state";
import { threadRoot, useCancelHashWait } from "@/lib/mes/mail/thread-state.server";

process.env.XAI_API_KEY = "test-xai";
process.env.MAIL_AI = "off";
// השער המדומה: "הזמנה" כשיש מספר PO במייל (כמו שקרה באמת — גם תגובה בשרשור שמצטטת את ההזמנה נראית לו הזמנה)
let asked = 0;
const fakeXai: typeof fetch = async (_url, init) => {
  const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: { type: string; text?: string }[] }[] };
  const texts = (req.messages?.[0]?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
  if (!texts[0]?.startsWith("אתה מסנן")) return new Response("reader not available in tests", { status: 500 });
  asked += 1;
  const orderNo = texts.slice(1).join("\n").match(/PO-?\d{4,}/)?.[0] ?? "";
  const content = JSON.stringify({ isOrder: Boolean(orderNo), reason: "הזמנת רכש מלקוח", customer: "לקוח ג", orderNo, items: [] });
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
};
setGateFetcher(fakeXai);
globalThis.fetch = fakeXai;

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const INBAL = "user160@example.com";
const GIL = "user46@example.com";
const SUBJECT = "FW: PO262710 הזמנת רכש מספר";
const ORDER = 'הזמנת רכש מספר PO262710\nמק"ט BOX-1 כמות 3000';
const quoted = (who: string, text: string) => `\n\nFrom: ${who}\nSent: Monday, October 12, 2026 9:14 AM\nSubject: ${SUBJECT}\n\n${text}`;
const ASK = `איש ה־IT לשעבר שלום,\nמבקשת אישור לביטול הזמנה זו.\nתודה, ענבל${quoted(`Inbal <${INBAL}>`, ORDER)}`;
const DONE = `תודה איש ה־IT לשעבר\nההזמנה בוטלה${quoted(`the former IT person <${GIL}>`, "מאושר")}`;

test("what a later reply says about the order: a request to cancel is not yet a cancellation; 'בוטלה' is; change and postponement are not cancellation; a mail recall is nothing", () => {
  // השרשור האמיתי
  assert.equal(threadSignal("איש ה־IT לשעבר שלום,\nמבקשת אישור לביטול הזמנה זו.\nתודה, ענבל", false), "cancel_requested");
  assert.equal(threadSignal("תודה איש ה־IT לשעבר\nההזמנה בוטלה", false), "cancelled");
  // איש צוות שלנו שמאשר את הביטול — בוטלה; אותן מילים מלקוח אינן ביטול
  assert.equal(threadSignal("ענבל שלום, מאשר את הביטול", true), "cancelled");
  assert.notEqual(threadSignal("מאשר את הביטול", false), "cancelled");
  for (const said of ["נא לבטל את ההזמנה", "ההזמנה מבוטלת", "ביטול הזמנה PO262710", "ההזמנה לא רלוונטית", "לא רלוונטי, תודה", "Please cancel PO262710", "The order has been cancelled", "PO cancelled"]) assert.equal(threadSignal(said, false), "cancelled", said);
  for (const said of ["אבקש לבטל את ההזמנה, נא אישורכם", "האם אפשר לבטל?", "Can we cancel this order?"]) assert.equal(threadSignal(said, false), "cancel_requested", said);
  // "מבקשת אישור לביטול" שכבר נענה: "בוטלה" גובר
  assert.equal(threadSignal("ביקשנו לבטל, וההזמנה בוטלה", false), "cancelled");
  // שינוי ודחייה: ההזמנה עדיין קיימת
  for (const said of ["נא לדחות את האספקה לדצמבר", "ההזמנה בהמתנה עד להודעה חדשה", "Please put it on hold"]) assert.equal(threadSignal(said, false), "hold", said);
  for (const said of ["יש שינוי בכמות: 5,000", "נא לעדכן את תאריך האספקה", "Please update the quantity"]) assert.equal(threadSignal(said, false), "change", said);
  assert.equal(threadSignal("מאשרים את ההצעה, נא לייצר", false), "approved");
  // "ביטול שליחה" של Outlook מבטל את המייל, לא את ההזמנה; ומילה שרק מכילה את האותיות אינה ביטול
  for (const said of ["ענבל מבקשת לבצע ביטול שליחה של ההודעה", "תודה", "מתי זה יוצא?", "", "המשלוח יצא"]) assert.equal(threadSignal(said, false), "", said);

  assert.equal(cancelReason("Inbal", new Date("2026-10-19T08:30:00Z"), `RE: ${SUBJECT}`), `לא רלוונטי – בוטלה (Inbal, 19.10.2026, בשרשור RE: ${SUBJECT})`);
  assert.doesNotMatch(cancelReason("Inbal", null, ""), /כפילות/);
  // מפתח השיחה: המייל הראשון ב־References, אחרת המייל עצמו
  assert.equal(threadRoot("<c@x>", ["<a@x>", "<b@x>"]), "<a@x>");
  assert.equal(threadRoot("<c@x>", []), "<c@x>");
});

function fakeInbox() {
  const inbox = new Map<number, Buffer>();
  let next = 1;
  const add = (messageId: string, from: string, subject: string, body: string, opts: { refs?: string; date?: string } = {}) => {
    const mime = [
      `Message-ID: <${messageId}>`, `From: ${from}`, "To: user4@example.com", `Subject: ${subject}`, `Date: ${opts.date ?? "Mon, 19 Oct 2026 10:30:00 +0300"}`,
      ...(opts.refs ? [`In-Reply-To: ${opts.refs.split(" ").at(-1)}`, `References: ${opts.refs}`] : []),
      "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", Buffer.from(body).toString("base64"), "",
    ];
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

async function plant(name: string) {
  const uid = `ts-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name })) as { plantId: string };
  await raw(`update members set can_approve_mail = true where plant_id = $1`, [p.plantId]);
  await raw(`insert into customers (id, plant_id, name, email, customer_no) values ($1, $2, 'לקוח ג', $3, '10500')`, [crypto.randomUUID(), p.plantId, INBAL]);
  return p.plantId;
}

type Row = { id: string; kind: string; status: string; reason: string; ambiguity: string; decided_by_name: string; payload: string; subject: string; summary: string };
const proposals = async (plantId: string) =>
  (await raw(
    `select p.id, p.kind, p.status, coalesce(p.reason, '') as reason, p.ambiguity, coalesce(p.decided_by_name, '') as decided_by_name, p.payload, p.summary, m.subject
     from mail_proposals p join mail_messages m on m.id = p.message_id where p.plant_id = $1 order by p.created_at`, [plantId],
  )) as Row[];
const events = async (plantId: string) => (await raw(`select detail, proposal_id from mail_events where plant_id = $1 and action = 'thread' order by created_at`, [plantId])) as { detail: string; proposal_id: string }[];
const tasks = async (plantId: string) => (await raw(`select id, title, description, assignee_role, status from tasks where plant_id = $1 and id like 'mail-cancel-hash-%'`, [plantId])) as { id: string; title: string; description: string; assignee_role: string; status: string }[];

test("the real thread, through the Gmail inbox: the PO waits as a new order; 'מבקשת אישור לביטול' blocks it with a note; 'ההזמנה בוטלה' rejects it by the system with 'לא רלוונטי – בוטלה (…)'; no reply opens a second item, and the rejection does not teach the gate 'not an order'", async () => {
  const p = await plant("מפעל שרשור ביטול");
  const box = fakeInbox();
  try {
    must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
    box.add("po@custc", `Inbal <${INBAL}>`, SUBJECT, ORDER, { date: "Mon, 12 Oct 2026 09:14:00 +0300" });
    assert.equal(must(await api.pullGmailNow()).saved, 1);
    let rows = await proposals(p);
    assert.deepEqual(rows.map((r) => [r.kind, r.status]), [["new_order", "pending"]]);
    const id = rows[0]!.id;

    // ── ענבל מבקשת אישור לביטול: ההזמנה עוד לא בוטלה. הפריט נחסם עם הערה, ולא נפתח פריט שני
    box.add("ask@custc", `Inbal <${INBAL}>`, `RE: ${SUBJECT}`, ASK, { refs: "<po@custc>" });
    asked = 0;
    const second = must(await api.pullGmailNow());
    assert.deepEqual([second.saved, second.duplicates, second.failed], [0, 1, 0]);
    assert.equal(asked, 0, "the reply is handled before the AI gate");
    rows = await proposals(p);
    assert.equal(rows.length, 1, "one item per conversation");
    assert.equal(rows[0]!.status, "blocked");
    assert.match(rows[0]!.ambiguity, /בשרשור \(Inbal, 19\.10\.2026\): בקשה לביטול ההזמנה — "איש ה־IT לשעבר שלום, מבקשת אישור לביטול הזמנה זו\. תודה, ענבל"/);
    assert.deepEqual((JSON.parse(rows[0]!.payload).thread as { signal: string; from: string }[]).map((e) => [e.signal, e.from]), [["cancel_requested", INBAL]]);
    // פריט חסום אינו נפתח באישור
    assert.equal((await api.approveProposal({ id, edits: {} })).ok, false, "a blocked item does not open");

    // ── "תודה איש ה־IT לשעבר / ההזמנה בוטלה": הפריט נדחה לבד
    box.add("done@custc", `Inbal <${INBAL}>`, `RE: ${SUBJECT}`, DONE, { refs: "<po@custc> <ask@custc>", date: "Mon, 19 Oct 2026 14:05:00 +0300" });
    const third = must(await api.pullGmailNow());
    assert.deepEqual([third.saved, third.duplicates, third.failed], [0, 1, 0]);
    rows = await proposals(p);
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0]!.status, rows[0]!.decided_by_name], ["rejected", "מערכת"]);
    assert.equal(rows[0]!.reason, `לא רלוונטי – בוטלה (Inbal, 19.10.2026, בשרשור RE: ${SUBJECT})`);
    assert.deepEqual((JSON.parse(rows[0]!.payload).thread as { signal: string }[]).map((e) => e.signal), ["cancel_requested", "cancelled"]);
    const log = await events(p);
    assert.equal(log.length, 2);
    assert.equal(log[1]!.proposal_id, id);
    assert.match(log[1]!.detail, /לא רלוונטי – בוטלה .*"תודה איש ה־IT לשעבר ההזמנה בוטלה"/);

    // התגובות עצמן נרשמו כ"טופל בשרשור", באותה שיחה כמו המייל הראשון
    const msgs = (await raw(`select internet_message_id, state, skip_reason, conversation_id from mail_messages where plant_id = $1 order by created_at`, [p])) as { internet_message_id: string; state: string; skip_reason: string; conversation_id: string }[];
    assert.deepEqual(msgs.map((m) => [m.internet_message_id, m.state]), [["<po@custc>", "processed"], ["<ask@custc>", "skipped"], ["<done@custc>", "skipped"]]);
    assert.deepEqual([...new Set(msgs.map((m) => m.conversation_id))], ["<po@custc>"], "one conversation");
    assert.match(msgs[2]!.skip_reason, /^thread: פריט PO262710 נדחה: בוטלה/);

    // ── הביטול לא מלמד את המסנן "לא הזמנה": הזמנת רכש של לקוח ג היא הזמנה
    assert.equal(((await raw(`select count(*)::int as n from mail_examples where plant_id = $1 and kind = 'negative'`, [p])) as { n: number }[])[0]!.n, 0);
    assert.deepEqual((await loadExamples(p)).filter((e) => e.kind === "negative"), []);

    // ── עוד תגובה על הביטול אחרי שהפריט נסגר: לא פותחת כלום (השער המדומה היה אומר "הזמנה")
    box.add("thanks@gold", `the former IT person <${GIL}>`, `RE: ${SUBJECT}`, `תודה ענבל, רשמנו שההזמנה בוטלה${quoted(`Inbal <${INBAL}>`, "תודה איש ה־IT לשעבר\nההזמנה בוטלה")}`, { refs: "<po@custc> <ask@custc> <done@custc>" });
    asked = 0;
    const fourth = must(await api.pullGmailNow());
    assert.deepEqual([fourth.saved, fourth.duplicates], [0, 1]);
    assert.equal(asked, 0);
    assert.equal((await proposals(p)).length, 1);
    // מפעל שאינו מחובר לחשבשבת: אין משימה
    assert.deepEqual(await tasks(p), []);
  } finally {
    setInboxOpener(null);
  }
});

test("our staff approving the requested cancel closes the item ('מאושר' from the former IT person after 'מבקשת אישור לביטול'); the same word with no request before it does not; change and postponement block the item, they do not reject it", async () => {
  const p = await plant("מפעל שרשור אישור ביטול");
  const box = fakeInbox();
  try {
    must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
    box.add("po1@custc", `Inbal <${INBAL}>`, SUBJECT, ORDER);
    box.add("po2@custc", `Inbal <${INBAL}>`, "PO262800 הזמנת רכש מספר", 'הזמנת רכש מספר PO262800\nמק"ט BOX-2 כמות 1000');
    box.add("po3@custc", `Inbal <${INBAL}>`, "PO262900 הזמנת רכש מספר", 'הזמנת רכש מספר PO262900\nמק"ט BOX-3 כמות 700');
    assert.equal(must(await api.pullGmailNow()).saved, 3);
    const of = async (no: string) => (await proposals(p)).find((r) => JSON.parse(r.payload).order?.orderNo === no)!;

    // "מאושר" של איש ה־IT לשעבר בלי בקשה לביטול לפניו: הפריט לא נדחה
    box.add("ok0@gold", `the former IT person <${GIL}>`, `RE: ${SUBJECT}`, `מאושר, תודה${quoted(`Inbal <${INBAL}>`, ORDER)}`, { refs: "<po1@custc>" });
    must(await api.pullGmailNow());
    assert.equal((await of("PO262710")).status, "pending");

    box.add("ask@custc", `Inbal <${INBAL}>`, `RE: ${SUBJECT}`, ASK, { refs: "<po1@custc>" });
    must(await api.pullGmailNow());
    assert.equal((await of("PO262710")).status, "blocked");
    box.add("ok@gold", `the former IT person <${GIL}>`, `RE: ${SUBJECT}`, `מאושר${quoted(`Inbal <${INBAL}>`, "מבקשת אישור לביטול הזמנה זו")}`, { refs: "<po1@custc> <ask@custc>" });
    const res = must(await api.pullGmailNow());
    assert.equal(res.saved, 0);
    const first = await of("PO262710");
    assert.deepEqual([first.status, first.decided_by_name], ["rejected", "מערכת"]);
    assert.match(first.reason, /^לא רלוונטי – בוטלה \(the former IT person, 19\.10\.2026/);

    // בלי References: לפי מספר ההזמנה שבנושא. דחייה אינה ביטול — הפריט נחסם עם הערה
    box.add("hold@custc", `Inbal <${INBAL}>`, "RE: PO262800 הזמנת רכש מספר", "נא לדחות את האספקה לינואר, נעדכן תאריך");
    must(await api.pullGmailNow());
    const held = await of("PO262800");
    assert.equal(held.status, "blocked");
    assert.match(held.ambiguity, /בקשה לעצור \/ לדחות — "נא לדחות את האספקה לינואר/);
    assert.equal(held.reason, "");

    // שינוי: נחסם עם הערה; ההזמנה האחרת של אותו לקוח לא נגעה
    box.add("change@custc", `Inbal <${INBAL}>`, "RE: PO262900 הזמנת רכש מספר", "יש שינוי בכמות ל-900", { refs: "<po3@custc>" });
    must(await api.pullGmailNow());
    const changed = await of("PO262900");
    assert.equal(changed.status, "blocked");
    assert.match(changed.ambiguity, /בקשה לשינוי — "יש שינוי בכמות ל-900"/);
    assert.equal((await of("PO262800")).ambiguity.includes("שינוי בכמות"), false);
    assert.equal((await proposals(p)).length, 3, "no reply opened an item of its own");
  } finally {
    setInboxOpener(null);
  }
});

test("the same subject alone does not tie two customers' mails together: 'RE: הזמנה חדשה — נא לבטל' from one customer leaves the other customer's 'הזמנה חדשה' alone", async () => {
  const p = await plant("מפעל שרשור נושא זהה");
  const box = fakeInbox();
  try {
    must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
    box.add("a@custc", `Inbal <${INBAL}>`, "הזמנה חדשה", 'הזמנת רכש מספר PO262711\nמק"ט BOX-1 כמות 3000');
    assert.equal(must(await api.pullGmailNow()).saved, 1);
    box.add("b@other", "Dana <user161@example.com>", "RE: הזמנה חדשה", "נא לבטל את ההזמנה");
    must(await api.pullGmailNow());
    const rows = (await proposals(p)).filter((r) => JSON.parse(r.payload).order?.orderNo === "PO262711");
    assert.deepEqual(rows.map((r) => r.status), ["pending"]);
    // אותו לקוח, אותו נושא: זה השרשור
    box.add("c@custc", `Inbal <${INBAL}>`, "RE: הזמנה חדשה", "נא לבטל את ההזמנה");
    must(await api.pullGmailNow());
    assert.equal((await proposals(p)).find((r) => JSON.parse(r.payload).order?.orderNo === "PO262711")!.status, "rejected");
  } finally {
    setInboxOpener(null);
  }
});

test("the order was already opened: a cancellation in the thread cancels nothing by itself — one 'update' item waits for the manager with the job and the words", async () => {
  const p = await plant("מפעל שרשור ביטול אחרי פתיחה");
  const box = fakeInbox();
  try {
    must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
    const d = new Date();
    d.setDate(d.getDate() + 30);
    const made = must(await api.createPurchaseOrder({ customer: "לקוח ג", orderNo: "PO262710", dueDate: d.toISOString().slice(0, 10), spec: {}, lines: [{ itemCode: "BOX-1", description: "BOX-1", qty: 3000 }], registerCustomer: false })) as { jobNos: string[] };
    box.add("done@custc", `Inbal <${INBAL}>`, `RE: ${SUBJECT}`, DONE);
    const res = must(await api.pullGmailNow());
    assert.equal(res.failed, 0);
    const rows = await proposals(p);
    assert.deepEqual(rows.map((r) => [r.kind, r.status]), [["update", "pending"]]);
    const upd = JSON.parse(rows[0]!.payload).update as { orderNo: string; markers: string[]; jobs: { jobNo: string }[] };
    assert.deepEqual([upd.orderNo, upd.markers], ["PO262710", ["cancel"]]);
    assert.deepEqual(upd.jobs.map((j) => j.jobNo), made.jobNos);
    assert.match(rows[0]!.summary, /^ההזמנה בוטלה בשרשור: הזמנה PO262710 של לקוח ג/);
    // ההזמנה והפקע לא השתנו
    assert.deepEqual(((await raw(`select qty_ordered from orders where plant_id = $1 and order_no = 'PO262710'`, [p])) as { qty_ordered: number }[]).map((o) => o.qty_ordered), [3000]);
    // אותה תגובה לא נקלטת פעמיים
    must(await api.pullGmailNow());
    assert.equal((await proposals(p)).length, 1);
  } finally {
    setInboxOpener(null);
  }
});

test("after a cancellation, a plant connected to Hashavshevet: a sales order still open there (22449, no delivery note, no invoice) becomes a task for the owner; nothing is closed; a delivered order makes no task; Hashavshevet not answering makes a task that says it was not checked", async () => {
  const hq = await import("@/lib/mes/hash-query.server");
  hq.useHashStore("memory");
  const p = await plant("מפעל שרשור ביטול וחשבשבת");
  const box = fakeInbox();
  const { token } = must(await api.createHashToken()) as { token: string };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const post = async (action: string, body: unknown) => (await hq.handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action)).json() as Promise<any>;
  const agent = { docs: {} as Record<string, Record<string, unknown>[]>, silent: false, asked: [] as { kind: string; q: string }[] };
  const whileAgent = async <T,>(work: Promise<T>): Promise<T> => {
    let done = false;
    const loop = (async () => {
      while (!done) {
        for (const r of (await post("next", {})).requests as { id: string; params: { kind: string; q?: string } }[]) {
          agent.asked.push({ kind: r.params.kind, q: r.params.q ?? "" });
          if (!agent.silent) await post("answer", { id: r.id, ok: true, data: { accounts: [], docs: agent.docs[r.params.q ?? ""] ?? [], lines: [], items: [] } });
        }
        await new Promise((res) => setTimeout(res, 20));
      }
    })();
    try {
      return await work;
    } finally {
      done = true;
      await loop;
    }
  };
  const row = (typeName: string, number: number, customerPo: string, over: Record<string, unknown> = {}) => ({ id: number, type: 6, typeName, number, date: "2026-10-12", accountKey: "10500", accountName: "לקוח ג", customerPo, cancelled: 0, ...over });
  try {
    must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
    await post("next", {});
    useCancelHashWait(3000);

    // ── PO262710: בחשבשבת הזמנה 22449 פתוחה
    agent.docs["PO262710"] = [row("הזמנה", 22449, "PO262710")];
    box.add("po@custc", `Inbal <${INBAL}>`, SUBJECT, ORDER);
    await whileAgent(api.pullGmailNow().then(must));
    box.add("done@custc", `Inbal <${INBAL}>`, `RE: ${SUBJECT}`, DONE, { refs: "<po@custc>" });
    await whileAgent(api.pullGmailNow().then(must));
    assert.equal((await proposals(p))[0]!.status, "rejected");
    let made = await tasks(p);
    assert.equal(made.length, 1);
    assert.deepEqual([made[0]!.assignee_role, made[0]!.status], ["owner", "todo"]);
    assert.match(made[0]!.title, /הזמנה PO262710 בוטלה/);
    assert.match(made[0]!.description, /בחשבשבת עדיין פתוח: הזמנה 22449 \(2026-10-12\)/);
    assert.match(made[0]!.description, /לא לסגור את המסמך בלי אישור מפורש של הבעלים/);
    // רק קריאה: שום בקשה לסוכן שאינה חיפוש
    assert.deepEqual([...new Set(agent.asked.map((a) => a.kind))], ["search"]);

    // ── הזמנה שכבר סופקה (יש תעודת משלוח): אין משימה
    agent.docs["PO262800"] = [row("הזמנה", 22460, "PO262800"), row("תעודת משלוח", 83400, "PO262800", { type: 10 })];
    box.add("po2@custc", `Inbal <${INBAL}>`, "PO262800 הזמנת רכש מספר", 'הזמנת רכש מספר PO262800\nמק"ט BOX-2 כמות 1000');
    await whileAgent(api.pullGmailNow().then(must));
    box.add("done2@custc", `Inbal <${INBAL}>`, "RE: PO262800 הזמנת רכש מספר", "ההזמנה בוטלה", { refs: "<po2@custc>" });
    await whileAgent(api.pullGmailNow().then(must));
    assert.equal((await proposals(p)).find((r) => JSON.parse(r.payload).order?.orderNo === "PO262800")!.status, "rejected");
    assert.equal((await tasks(p)).length, 1);

    // ── חשבשבת לא עונה: הביטול נרשם בכל זאת, והמשימה אומרת שלא נבדק
    box.add("po3@custc", `Inbal <${INBAL}>`, "PO262900 הזמנת רכש מספר", 'הזמנת רכש מספר PO262900\nמק"ט BOX-3 כמות 700');
    await whileAgent(api.pullGmailNow().then(must));
    agent.silent = true;
    useCancelHashWait(150);
    box.add("done3@custc", `Inbal <${INBAL}>`, "RE: PO262900 הזמנת רכש מספר", "ההזמנה בוטלה", { refs: "<po3@custc>" });
    await whileAgent(api.pullGmailNow().then(must));
    assert.equal((await proposals(p)).find((r) => JSON.parse(r.payload).order?.orderNo === "PO262900")!.status, "rejected");
    made = await tasks(p);
    assert.equal(made.length, 2);
    assert.match(made.find((t) => /PO262900/.test(t.title))!.description, /חשבשבת לא ענתה.*לא נבדק אם יש מסמך פתוח להזמנה PO262900/);
  } finally {
    useCancelHashWait(null);
    hq.useHashStore(null);
    setInboxOpener(null);
  }
});
