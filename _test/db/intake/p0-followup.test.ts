// המשך ל־P0 של קליטת ההזמנות (18.11.2026), מהמקרים האמיתיים שבבדיקת הקליטה:
// 1. תאריך אספקה שבמסמך כבר עבר (לקוח א 660391; "תא' אספקה 31/12/25" בראש כל הזמנת לקוח א) — פתיחה + 20 ימי עבודה והערה,
//    והתאריך שבמסמך נשאר "תאריך אספקה מבוקש" (לא תאריך ההזמנה: 26/00066, 26/00104), לכל שורה בנפרד (MES 26-616165).
// 2. ה־AI של שער ההזמנות לא זמין — המיילים מחכים בתיבה ולא הופכים ל"לא הזמנה"; 3 משיכות כאלה = משימה אחת לבעלים ושורת alert;
//    כשהוא חוזר — המייל נקלט, המשימה נסגרת, ומה שנרשם בעבר "לא נבדק" בגלל ה־AI נבדק שוב.
// 3. הפס מעל תור האישורים: המשיכה נעצרה / ה־AI לא זמין.
// הקבצים של הלקוחות לא כאן (לא ב־git): התאריכים והמספרים הם מהמסמכים, כפי שנרשמו בבדיקה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { finishPulled } from "@/lib/mes/order-read.server";
import { pullPurchaseOrder, type PulledOrder } from "@/lib/mes/po-read";
import { setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { setGateFetcher } from "@/lib/mes/mail/order-gate.server";
import { AI_DOWN_ALERT_AFTER } from "@/lib/mes/mail/ai-down-alert.server";
import { intakeHealth } from "@/lib/mes/mail/intake-health.server";
import { businessDue, documentDue, intakeDue, PAST_DUE_NOTE } from "@/lib/mes/rules/business-days";
import { headerDue, staleDocumentDates, staleDueNote, withDocumentDates } from "@/lib/mes/rules/intake-dates";
import { addDaysYmd, israelInstant, israelYmd } from "@/lib/mes/rules/dates";

process.env.XAI_API_KEY = "test-xai";
process.env.MAIL_AI = "off";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const day = (y: number, m: number, d: number) => new Date(y, m - 1, d);
const order = (dueDate: string, openedOn: string, dues: string[]) => ({ dueDate, openedOn, lines: dues.map((due) => ({ due })) });

/* ───────────── 1. תאריכי המסמך ───────────── */

test("Custa 660391 (opened 10.11.2026, lines due 4–9.11.2026): a document date already past becomes opening + 20 workdays with a note, and the document date stays as the requested date", () => {
  const opened = day(2026, 11, 10);
  const dues = ["2026-11-04", "2026-11-05", "2026-11-08", "2026-11-09"];
  for (const due of dues) {
    const d = documentDue(due, "2025-12-31", opened);
    assert.equal(d.due, businessDue(opened), `${due} is before the opening day`);
    assert.equal(d.stale, true);
    assert.equal(d.documentDate, due, "what the customer asked is kept");
    // השמירה (intakeDue) לא נוגעת בתאריך שנשלח מהטופס — גם אם עבר: מי שהקליד אותו בכוונה מקבל אותו
    assert.equal(intakeDue(due, "", opened), due);
  }
  const o = order("2025-12-31", "2026-11-10", dues);
  assert.deepEqual(staleDocumentDates(o, opened), dues);
  const note = staleDueNote(o, opened);
  assert.ok(note.startsWith(PAST_DUE_NOTE), note);
  assert.match(note, /04\/11\/2026/);
  assert.equal(PAST_DUE_NOTE, "תאריך במסמך עבר – הוחלף");
});

test("Custa's header placeholder 31/12/25 with a line that has no date of its own: opening + 20 workdays and a note, never 2025-12-31", () => {
  const opened = day(2026, 11, 17);
  const d = documentDue("", "2025-12-31", opened);
  assert.equal(d.due, businessDue(opened));
  assert.notEqual(d.due, "2025-12-31");
  assert.equal(d.stale, true);
  // לפני התיקון: intakeDue החזיר את תאריך הראש כמו שהוא
  assert.equal(intakeDue("", "2025-12-31", opened), "2025-12-31", "the save itself still keeps what it is given");
  const o = order("2025-12-31", "2026-11-17", ["", "2026-12-20"]);
  assert.deepEqual(staleDocumentDates(o, opened), ["2025-12-31"]);
  assert.ok(staleDueNote(o, opened).startsWith(PAST_DUE_NOTE));
  // כל השורות עם תאריך תקין משלהן: תאריך הראש לא נגע בשום שורה — בלי הערה
  assert.equal(staleDueNote(order("2025-12-31", "2026-11-17", ["2026-12-20", "2026-12-22"]), opened), "");
});

test("document dates that are still ahead stay exactly as printed: Michlei Zahav 73/051335 (opened 15.11.2026, all four lines 02/12/26), Custc PO263046 (18/11/26), MES 26-616165 (1/1/2027, 1/7/2027, 1/3/2027 per line); Custb 5371 with no date gets opening + 20 workdays", () => {
  const nov15 = day(2026, 11, 15);
  const mz = order("2026-12-02", "2026-11-15", ["2026-12-02", "2026-12-02", "2026-12-02", "2026-12-02"]);
  assert.deepEqual(mz.lines.map((l) => documentDue(l.due, headerDue(mz), nov15).due), Array(4).fill("2026-12-02"));
  assert.notEqual(businessDue(nov15), "2026-12-02", "not the opening + 20 workdays date");
  assert.equal(staleDueNote(mz, nov15), "");
  assert.equal(documentDue("2026-11-18", "", nov15).due, "2026-11-18", "Custc: three days ahead stays");
  assert.equal(documentDue("2026-11-15", "", nov15).stale, false, "the opening day itself is not past");
  const mes = order("2027-01-01", "2026-11-12", ["2027-01-01", "2027-07-01", "2027-03-01"]);
  assert.deepEqual(mes.lines.map((l) => documentDue(l.due, headerDue(mes), nov15).due), ["2027-01-01", "2027-07-01", "2027-03-01"]);
  assert.deepEqual(mes.lines.map((l) => documentDue(l.due, "", nov15).documentDate), ["2027-01-01", "2027-07-01", "2027-03-01"], "each line's own requested date");
  const custb = order("", "2026-11-12", [""]);
  const none = documentDue("", headerDue(custb), nov15);
  assert.deepEqual([none.due, none.stale, none.documentDate], [businessDue(nov15), false, ""]);
  assert.equal(staleDueNote(custb, nov15), "");
});

test("the requested date is the document's delivery date, never the order's own date (26/00066, 26/00104): a header 'delivery' date equal to the document date is the order date read by mistake", () => {
  // כך זה נקרא מהטקסט: התאריך של ההזמנה, ומיד אחריו המילה "אספקה" בשורה הבאה
  const pulled = pullPurchaseOrder('לקוח ד בע"מ\nהזמנת רכש מספר 73/051335\nתאריך: 15/11/26\nאספקה למחסן הראשי\n');
  assert.equal(pulled.openedOn, "2026-11-15");
  assert.equal(pulled.dueDate, "2026-11-15", "the reader takes the order date as the delivery date");
  assert.equal(headerDue(pulled), "", "not a delivery date");
  assert.equal(headerDue({ ...pulled, lines: [{ due: "" }, { due: "2026-12-02" }] }), "2026-12-02", "the first line with its own date");
  assert.equal(headerDue(order("2026-12-02", "2026-11-15", [])), "2026-12-02", "a real delivery date is kept");
  assert.equal(headerDue(order("2026-12-02", "", [])), "2026-12-02");
});

test("after reading (finishPulled): a past document date leaves a note on the order (shown in the approval queue and on the order screen), once; the lines keep the document's dates; the order-date-as-delivery-date is cleared", async () => {
  const uid = `p0d-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל תאריכי מסמך" }));
  const today = israelYmd();
  const past = addDaysYmd(today, -6);
  const ahead = addDaysYmd(today, 40);
  const base = pullPurchaseOrder("");
  const line = (due: string) => ({ itemCode: "109547-2609#12", barcode: "", description: "קרטון", qty: "1000", unitPrice: "0.77", due, details: "" });
  const read: PulledOrder = { ...base, customer: "לקוח תאריכים", orderNo: "660391", openedOn: today, dueDate: "2025-12-31", lines: [line(past), line(ahead), line("")] };
  const done = await finishPulled(p.plantId as string, read);
  const notes = (done.pulled.layoutNotes ?? []).filter((n) => n.startsWith(PAST_DUE_NOTE));
  assert.equal(notes.length, 1, "one note");
  assert.match(notes[0]!, /31\/12\/2025/);
  assert.deepEqual(done.pulled.lines.map((l) => l.due), [past, ahead, ""], "the document's dates are not rewritten");
  assert.equal(done.pulled.dueDate, "2025-12-31", "the header date stays for the requested date");
  // פעם שנייה (קריאה מחדש של אותה טיוטה): לא מצטברת הערה שנייה
  const again = await finishPulled(p.plantId as string, done.pulled);
  assert.equal((again.pulled.layoutNotes ?? []).filter((n) => n.startsWith(PAST_DUE_NOTE)).length, 1);
  // הזמנה בלי תאריך שעבר: בלי הערה
  const clean = await finishPulled(p.plantId as string, { ...read, dueDate: ahead, lines: [line(ahead)] });
  assert.equal((clean.pulled.layoutNotes ?? []).some((n) => n.startsWith(PAST_DUE_NOTE)), false);
  // תאריך "אספקה" ששווה לתאריך ההזמנה: לא תאריך אספקה
  const same = await finishPulled(p.plantId as string, { ...read, openedOn: today, dueDate: today, lines: [line("")] });
  assert.equal(same.pulled.dueDate, "");
  assert.equal(withDocumentDates({ ...read, layoutNotes: undefined, dueDate: ahead, lines: [line(ahead)] }).layoutNotes, undefined, "nothing to say: the order is returned as it was");
});

test("opening the order: every line keeps its own requested date from the document (MES 26-616165 — not the first line's date on all of them), and a date sent from the screen is saved as typed even when it is past", async () => {
  const uid = `p0r-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל תאריך מבוקש" }));
  const today = israelYmd();
  const a = addDaysYmd(today, 45);
  const b = addDaysYmd(today, 226);
  const c = addDaysYmd(today, 104);
  const typedPast = addDaysYmd(today, -2);
  const orderNo = `26-616165-${crypto.randomUUID().slice(0, 5)}`;
  must(
    await api.createPurchaseOrder({
      customer: "MES Medical",
      orderNo,
      dueDate: a,
      orderSource: "הזמנת רכש",
      sourceRef: "",
      spec: { requestedDate: a },
      registerCustomer: false,
      lines: [
        { itemCode: "MES-BOX-1", description: "Box", qty: 100, due: a, requested: a, details: "", unitPrice: "" },
        { itemCode: "MES-BOX-2", description: "Box", qty: 100, due: b, requested: b, details: "", unitPrice: "" },
        { itemCode: "MES-BOX-3", description: "Box", qty: 100, due: c, requested: c, details: "", unitPrice: "" },
        { itemCode: "MES-BOX-4", description: "Box", qty: 100, due: typedPast, requested: "", details: "", unitPrice: "" },
      ],
    } as never),
  );
  const rows = (await raw(`select item_code, due_date::text as due, spec::jsonb ->> 'requestedDate' as requested from orders where order_no = $1 order by item_code`, [orderNo])) as { item_code: string; due: string; requested: string }[];
  assert.deepEqual(
    rows.map((r) => [r.item_code, r.due, r.requested]),
    [
      ["MES-BOX-1", a, a],
      ["MES-BOX-2", b, b],
      ["MES-BOX-3", c, c],
      ["MES-BOX-4", typedPast, a],
    ],
  );
});

/* ───────────── 2. ה־AI של השער לא זמין ───────────── */

const APP_PASS = "abcdefghijklmnop";
let aiMode: "ok" | "credit" | "one-bad" = "ok";
const gateCalls: string[] = [];
const fakeAi: typeof fetch = async (_url, init) => {
  const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: string | { type: string; text?: string }[] }[] };
  const content = req.messages?.[0]?.content;
  const texts = typeof content === "string" ? [content] : (content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
  const mail = texts.slice(1).join("\n");
  // נגמר הקרדיט: כל קריאה נדחית, גם הבדיקה הקצרה
  if (aiMode === "credit") return new Response(JSON.stringify({ error: { message: "credit balance is too low" } }), { status: 402 });
  // הבדיקה הקצרה שה־AI עונה בכלל
  if (texts[0]?.startsWith("ענה במילה אחת")) return new Response(JSON.stringify({ choices: [{ message: { content: "כן" } }] }), { status: 200 });
  if (!texts[0]?.startsWith("אתה מסנן")) return new Response("reader not available in tests", { status: 500 });
  gateCalls.push(mail);
  // מייל אחד שמפיל את השרת של ה־AI בכל פעם, בזמן שה־AI עצמו עונה
  if (aiMode === "one-bad" && mail.includes("מפיל")) return new Response("upstream error", { status: 500 });
  const isOrder = /הזמנה|PO-/.test(mail);
  const orderNo = mail.match(/PO-[\w-]+/)?.[0] ?? "";
  const answer = isOrder ? { isOrder: true, reason: "הזמנת רכש מלקוח", customer: "לקוח ד", orderNo, items: [{ item: "BOX-1", qty: "3000" }] } : { isOrder: false, reason: "לא הזמנה", customer: "", orderNo: "", items: [] };
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
};
setGateFetcher(fakeAi);
globalThis.fetch = fakeAi;

function fakeInbox() {
  const inbox = new Map<number, Buffer>();
  const labels = new Map<number, string[]>();
  let next = 1;
  const add = (messageId: string, subject: string, body: string, from = "Buyer <user76@example.com>") => {
    const uid = next++;
    inbox.set(uid, Buffer.from([`Message-ID: <${messageId}>`, `From: ${from}`, `Subject: ${subject}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", Buffer.from(body).toString("base64"), ""].join("\r\n")));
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
    },
    async close() {},
  };
  setInboxOpener(async () => client);
  return { add, inbox, labels };
}

async function plantWithBox(name: string) {
  const uid = `p0a-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  const box = fakeInbox();
  must(await api.connectGmail({ address: "user4@example.com", password: APP_PASS }));
  const mailboxId = ((await raw(`select id from mailboxes where plant_id = $1 and source = 'gmail'`, [p.plantId]))[0] as { id: string }).id;
  return { plantId: p.plantId as string, mailboxId, box };
}
const due = (plantId: string) => raw(`update mailboxes set last_pull_at = now() - interval '2 hours', pull_started_at = null where plant_id = $1`, [plantId]);
const aiTasks = (plantId: string) => raw(`select id, status, title, description, assignee_role, priority from tasks where plant_id = $1 and id like 'mail-ai-down-%'`, [plantId]) as Promise<{ id: string; status: string; title: string; description: string; assignee_role: string; priority: string }[]>;
const alerts = (plantId: string) => raw(`select detail from mail_events where plant_id = $1 and action = 'alert' order by created_at`, [plantId]) as Promise<{ detail: string }[]>;

test("the gate's AI is down (no credit): an order mail waits in the inbox — it is not counted towards 'failed 3 times' and never becomes 'not an order'; 3 such pulls open one owner task and one alert line; when the AI answers again the mail is taken in and the task closes", async () => {
  const { plantId, mailboxId, box } = await plantWithBox("מפעל AI לא זמין");
  aiMode = "credit";
  try {
    const orderUid = box.add("ord-1@x", "הזמנה PO-9001", "הזמנה PO-9001 · 3000 קופסאות BOX-1");
    box.add("ord-2@x", "הזמנה PO-9002", "הזמנה PO-9002 · 500 קופסאות BOX-1");
    for (let i = 1; i <= AI_DOWN_ALERT_AFTER; i++) {
      await due(plantId);
      const res = must(await api.pullGmailNow());
      assert.equal(res.saved, 0);
      const rows = await raw(`select state, skip_reason from mail_messages where plant_id = $1`, [plantId]);
      assert.deepEqual(rows, [], `pull ${i}: nothing is recorded as 'not an order' or as checked`);
      const cursor = Number(((await raw(`select last_uid from mailboxes where id = $1`, [mailboxId]))[0] as { last_uid: number }).last_uid);
      assert.ok(cursor < orderUid, `pull ${i}: the cursor waits before the mail`);
      const counted = await raw(`select message_key, attempts from mail_failures where mailbox_id = $1 and message_key like 'uid:%'`, [mailboxId]);
      assert.deepEqual(counted, [], `pull ${i}: the mail's own failure count is untouched`);
      assert.equal((await aiTasks(plantId)).length, i < AI_DOWN_ALERT_AFTER ? 0 : 1, `pull ${i}: the task opens on the third`);
    }
    // עוד משיכה בלי AI: לא נפתחת משימה שנייה ולא נרשמת התראה שנייה
    await due(plantId);
    must(await api.pullGmailNow());
    const tasks = await aiTasks(plantId);
    assert.equal(tasks.length, 1);
    assert.deepEqual([tasks[0]!.status, tasks[0]!.assignee_role, tasks[0]!.priority], ["todo", "owner", "high"]);
    assert.match(tasks[0]!.title, /ה־AI של תיבת ההזמנות לא זמין/);
    assert.match(tasks[0]!.description, /402/);
    assert.equal((await alerts(plantId)).length, 1, "one alert line in the mail log");
    assert.match((await alerts(plantId))[0]!.detail, /לא זמין 3 משיכות ברצף/);
    assert.equal(box.labels.size, 0, "nothing was labelled as taken in");
    // אחרי ההתראה המשיכה חוזרת לפעם בשעה (לא כל 2 דקות), עד שה־AI חוזר
    assert.equal(((await raw(`select pull_backlog from mailboxes where id = $1`, [mailboxId]))[0] as { pull_backlog: boolean }).pull_backlog, false);
    // המסכים: תיבת ההזמנות בניהול ותור האישורים יודעים
    const status = must(await api.gmailStatus());
    assert.equal(status.aiDown?.pulls, AI_DOWN_ALERT_AFTER + 1);
    assert.match(status.aiDown?.detail ?? "", /402/);
    const list = must(await api.listProposals({ tab: "pending", offset: 0, limit: 100 } as never));
    assert.equal(list.health?.aiDown?.pulls, AI_DOWN_ALERT_AFTER + 1);
    assert.equal(list.items.length, 0);

    // ה־AI חזר
    aiMode = "ok";
    await due(plantId);
    const back = must(await api.pullGmailNow());
    assert.equal(back.saved, 2, "both mails that waited are taken in");
    assert.equal(back.failed, 0);
    const proposals = (await raw(`select summary from mail_proposals where plant_id = $1 and kind = 'new_order' order by created_at`, [plantId])) as { summary: string }[];
    assert.equal(proposals.length, 2);
    assert.match(proposals[0]!.summary, /PO-9001/);
    assert.equal((await aiTasks(plantId))[0]!.status, "done", "the task closes by itself");
    assert.equal((await alerts(plantId)).length, 2, "and the log says the AI is back");
    assert.deepEqual(await raw(`select 1 from mail_failures where mailbox_id = $1 and message_key = 'ai-down'`, [mailboxId]), []);
    assert.equal(must(await api.gmailStatus()).aiDown, null);
    // תקלה חדשה: אותה משימה נפתחת מחדש, לא שנייה
    aiMode = "credit";
    box.add("ord-3@x", "הזמנה PO-9003", "הזמנה PO-9003 · 100 קופסאות");
    for (let i = 0; i < AI_DOWN_ALERT_AFTER; i++) await due(plantId), must(await api.pullGmailNow());
    const reopened = await aiTasks(plantId);
    assert.equal(reopened.length, 1);
    assert.equal(reopened[0]!.status, "todo");
  } finally {
    aiMode = "ok";
    setInboxOpener(null);
  }
});

test("one mail that brings the AI down every time, while the AI itself answers: it is still counted, recorded 'לבדיקה ידנית' after 3 pulls, and does not block the inbox or raise the AI alert (the 14.10 fault stays fixed)", async () => {
  const { plantId, mailboxId, box } = await plantWithBox("מפעל מייל אחד שמפיל");
  aiMode = "one-bad";
  try {
    const badUid = box.add("bad-1@x", "הזמנה מפיל", "הזמנה PO-7000 · מייל מפיל את השרת");
    for (let i = 0; i < 3; i++) await due(plantId), must(await api.pullGmailNow());
    const row = (await raw(`select state, skip_reason from mail_messages where plant_id = $1 and internet_message_id like '%bad-1@x%'`, [plantId]))[0] as { state: string; skip_reason: string } | undefined;
    assert.equal(row?.state, "skipped");
    assert.match(row!.skip_reason, /נכשל 3 פעמים .* לבדיקה ידנית/);
    const cursor = Number(((await raw(`select last_uid from mailboxes where id = $1`, [mailboxId]))[0] as { last_uid: number }).last_uid);
    assert.ok(cursor >= badUid, "the pull moves on past it");
    assert.deepEqual(await aiTasks(plantId), [], "no AI alert: the AI answers");
    assert.deepEqual(await raw(`select 1 from mail_failures where mailbox_id = $1 and message_key = 'ai-down'`, [mailboxId]), []);
  } finally {
    aiMode = "ok";
    setInboxOpener(null);
  }
});

test("mails recorded 'לא נבדק — נכשל 3 פעמים (ה־AI לא החליט…)' before this fix are read again once the AI answers: an order goes to the approval queue, a non-order gets its real reason, each is re-checked once, and a failure for another reason is left alone", async () => {
  const { plantId, mailboxId, box } = await plantWithBox("מפעל בדיקה חוזרת");
  const lostOrder = box.add("lost-1@x", "הזמנה PO-5501", "הזמנה PO-5501 · 2000 קופסאות BOX-1");
  const lostOther = box.add("lost-2@x", "שאלה כללית", "מתי אתם פתוחים בחול המועד?");
  const lostElse = box.add("lost-3@x", "הזמנה PO-5503", "הזמנה PO-5503 · 10 קופסאות");
  const reason = (error: string) => `not_order: לא נבדק — נכשל 3 פעמים (${error}). לבדיקה ידנית`;
  const aiError = "ה־AI לא החליט אם זו הזמנה (לא זמין) — המייל נשאר בתיבה וייבדק שוב";
  const record = async (id: string, subject: string, why: string) =>
    raw(
      `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, conversation_id, from_address, from_name, subject, excerpt, attachments, state, skip_reason, content_key)
       values ($1, $2, $3, $4, $5, '', 'user76@example.com', 'Buyer', $6, '', '[]', 'skipped', $7, $8)`,
      [crypto.randomUUID(), plantId, mailboxId, `gmail:<${id}>`, `<${id}>`, subject, why, `old-${id}`],
    );
  await record("lost-1@x", "הזמנה PO-5501", reason(aiError));
  await record("lost-2@x", "שאלה כללית", reason(aiError));
  await record("lost-3@x", "הזמנה PO-5503", reason("ההודעה 3 לא נמצאה בתיבה"));
  await raw(`update mailboxes set last_uid = $2, uid_validity = 7 where id = $1`, [mailboxId, lostElse]);
  try {
    await due(plantId);
    const res = must(await api.pullGmailNow());
    assert.equal(res.read, 0, "no new mail");
    assert.equal(res.saved, 1, "the lost order is taken in");
    const proposal = (await raw(`select summary, status from mail_proposals where plant_id = $1 and kind = 'new_order'`, [plantId])) as { summary: string; status: string }[];
    assert.equal(proposal.length, 1);
    assert.match(proposal[0]!.summary, /PO-5501/);
    const rows = (await raw(`select internet_message_id as id, state, skip_reason from mail_messages where plant_id = $1 order by internet_message_id`, [plantId])) as { id: string; state: string; skip_reason: string }[];
    const by = (id: string) => rows.filter((r) => r.id === `<${id}>`);
    assert.deepEqual(by("lost-1@x").map((r) => r.state), ["processed"], "one row, now in the queue");
    assert.equal(by("lost-2@x").length, 1);
    assert.equal(by("lost-2@x")[0]!.skip_reason, "not_order: לא הזמנה", "the real reason replaces 'not checked'");
    assert.equal(by("lost-3@x")[0]!.skip_reason, reason("ההודעה 3 לא נמצאה בתיבה"), "a failure that was not the AI's is left for a person");
    assert.ok(box.labels.has(lostOrder), "the order mail is labelled as taken in");
    assert.ok(!box.labels.has(lostOther));
    // משיכה נוספת: כלום לא נבדק שוב
    const before = gateCalls.length;
    await due(plantId);
    const again = must(await api.pullGmailNow());
    assert.equal(again.saved, 0);
    assert.equal(gateCalls.length, before, "no second AI call for the same mails");
  } finally {
    setInboxOpener(null);
  }
});

/* ───────────── 3. הפס מעל תור האישורים ───────────── */

test("intake health for the approvals banner: a connected inbox with no successful pull for more than 3 hours in work hours is stale (with the last error, and the GOLD-SERVER agent when it is overdue too); not on Friday; a fresh pull is healthy", async () => {
  const { plantId, mailboxId } = await plantWithBox("מפעל פס אדום");
  setInboxOpener(null);
  const sql = await getSql();
  const sunday10 = israelInstant("2026-11-22", 10 * 60);
  const friday10 = israelInstant("2026-11-27", 10 * 60);
  const friday14 = israelInstant("2026-11-27", 14 * 60);
  const hoursBefore = (at: Date, h: number) => new Date(at.getTime() - h * 3_600_000);
  await raw(`update mailboxes set last_ok_pull_at = $2, created_at = $3, last_test_at = $3, last_error = 'Invalid credentials' where id = $1`, [mailboxId, hoursBefore(sunday10, 5).toISOString(), hoursBefore(sunday10, 72).toISOString()]);
  const stale = await intakeHealth(sql, plantId, sunday10);
  assert.equal(stale?.stale, true);
  assert.equal(stale?.lastError, "Invalid credentials");
  assert.equal(stale?.agentLastSeen, "", "no old-system agent in this plant");
  // שישי 07:00–13:00 בתוך חלון ההתראה (החלטת מנהל הפיתוח 22.11), ואחרי 13:00 מחוץ לו
  assert.equal((await intakeHealth(sql, plantId, friday10))?.stale, true, "Friday morning is inside the alert hours");
  assert.equal((await intakeHealth(sql, plantId, friday14))?.stale, false, "outside the alert hours");
  await raw(`update mailboxes set last_ok_pull_at = $2 where id = $1`, [mailboxId, hoursBefore(sunday10, 1).toISOString()]);
  const fresh = await intakeHealth(sql, plantId, sunday10);
  assert.deepEqual([fresh?.stale, fresh?.lastError, fresh?.aiDown], [false, "", null]);
  // הסוכן של המערכת הישנה (מצב עצמאי) לא פנה 5 שעות, והמשיכה נעצרה: הפס אומר גם את זה
  await raw(`update mailboxes set last_ok_pull_at = $2 where id = $1`, [mailboxId, hoursBefore(sunday10, 5).toISOString()]);
  await raw(`insert into legacy_sync (plant_id, token_hash, mode, last_seen) values ($1, 'x', 'standalone', $2) on conflict (plant_id) do update set mode = 'standalone', last_seen = excluded.last_seen`, [plantId, hoursBefore(sunday10, 5).toISOString()]);
  const withAgent = await intakeHealth(sql, plantId, sunday10);
  assert.equal(withAgent?.stale, true);
  assert.equal(withAgent?.agentLastSeen, hoursBefore(sunday10, 5).toISOString());
  // בלי תיבה מחוברת: אין על מה להתריע
  await raw(`update mailboxes set status = 'disconnected' where id = $1`, [mailboxId]);
  assert.equal(await intakeHealth(sql, plantId, sunday10), null);
});
