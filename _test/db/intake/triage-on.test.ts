// מיון אוטומטי של תור הקליטה, שלב 3 — מצב פעיל (בעלים 25.11.2026, דרך ה־CTO). כשהמתג on:
//   כפילות קודם (מה שהבוט עשה פעם בשעה: "כפילות – נפתח כ-26/00119 (פק"ע …)"), גם בלי המתג הישן של הסגירה האוטומטית;
//   לא רלוונטי — נדחה בידי "מערכת (מיון אוטומטי)" ולא נהיה דוגמה שלילית; טיוטה — order_drafts + הודעה אחת לעובדת המשרד;
//   לבדיקה — נשאר בתור. "החזר לתור" מבטל כל אחת, פעם אחת. ותקרת העלות היומית של ה־AI, וקצב המשיכה (15 דקות ביום, 50 בלילה).
// השמות, המק״טים והכתובות כאן אינם מהמסמכים האמיתיים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { setGateFetcher, loadExamples } from "@/lib/mes/mail/order-gate.server";
import { shadowSweep, shadowTriage } from "@/lib/mes/mail/triage-shadow.server";
import { actOn, closeOpenedDuplicates, undoTriage, dismissReason, DRAFT_BY } from "@/lib/mes/mail/triage-act.server";
import { TRIAGE_BY } from "@/lib/mes/rules/intake-triage";
import { cronPullDueAfterMin, CRON_PULL_DUE_AFTER_MIN, CRON_PULL_DUE_AFTER_WORK_MIN } from "@/lib/mes/rules/cron-gate";
import { intakeAiCap, parseSpend, spendLine } from "@/lib/mes/rules/intake-ai-cap";

process.env.XAI_API_KEY = "test-xai";
process.env.MAIL_AI = "off";
process.env.SITE_URL = "https://mes.example.test";

// xAI מדומה: "הזמנה" כשיש PO- במייל; הקורא לא זמין
const fakeXai: typeof fetch = async (_url, init) => {
  const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: { type: string; text?: string }[] | string }[] };
  const content0 = req.messages?.[0]?.content;
  const texts = (Array.isArray(content0) ? content0 : []).filter((c) => c.type === "text").map((c) => c.text ?? "");
  if (!texts[0]?.startsWith("אתה מסנן")) return new Response("reader not available in tests", { status: 500 });
  const mail = texts.slice(1).join("\n");
  const orderNo = mail.match(/PO-[\w-]+/)?.[0] ?? "";
  const content = JSON.stringify(orderNo ? { isOrder: true, reason: "הזמנת רכש", customer: "לקוח ד", orderNo, items: [{ item: "BOX-1", qty: "3000" }] } : { isOrder: false, reason: "לא הזמנה", customer: "", orderNo: "", items: [] });
  return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
};
setGateFetcher(fakeXai);
globalThis.fetch = fakeXai;

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyApi = api as any;

async function plant(name: string) {
  const uid = `to-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name })) as { plantId: string };
  await raw(`update members set can_approve_mail = true where plant_id = $1`, [p.plantId]);
  const boxId = `box-${p.plantId}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, source) values ($1, $2, 'gmail', 'orders@gmail.test', 'gmail')`, [boxId, p.plantId]);
  return { plantId: p.plantId, boxId, owner: uid };
}
type Plant = Awaited<ReturnType<typeof plant>>;
const mode = async (f: Plant, m: "off" | "shadow" | "on") => {
  asUser(f.owner);
  must(await anyApi.intakeTriageMode({ mode: m }));
};

function due(): string {
  const d = new Date();
  d.setDate(d.getDate() + 30);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const open = async (customer: string, orderNo: string, itemCode: string, qty = 1000) =>
  must(await api.createPurchaseOrder({ customer, orderNo, dueDate: due(), spec: {}, lines: [{ itemCode, description: itemCode, qty }], registerCustomer: false })) as { jobNos: string[]; orderCode: string };

type Mail = { subject: string; from?: string; files?: { name: string; contentType?: string }[]; excerpt?: string };
async function proposal(f: Plant, mail: Mail, payload: Record<string, unknown>, kind = "new_order", status = "pending"): Promise<string> {
  const mid = crypto.randomUUID();
  const id = crypto.randomUUID();
  await raw(
    `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, attachments) values ($1, $2, $3, $4, $4, $5, $6, $7, 'processed', $8)`,
    [mid, f.plantId, f.boxId, `g-${mid}`, mail.from ?? "user73@example.com", mail.subject, mail.excerpt ?? "מצורפת הזמנה", JSON.stringify(mail.files ?? [])],
  );
  await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, $4, $5, $6, $7)`, [id, f.plantId, mid, kind, mail.subject, JSON.stringify(payload), status]);
  return id;
}
const order = (customer: string, orderNo: string, lines: { itemCode: string; qty: number }[]) => ({
  customer, taxId: "", contact: "", phone: "", email: "", address: "", city: "", orderNo, openedOn: "", dueDate: "", supplierNo: "", docTitle: "", endCustomer: "", notes: "",
  lines: lines.map((l) => ({ itemCode: l.itemCode, barcode: "", description: "קופסה", qty: String(l.qty), unitPrice: "", due: "", details: "" })),
  shipToName: "", shipToContact: "", shipToAddress: "", shipToCity: "", shipToPhone: "", supplierContact: "", supplierEmail: "", registryNote: "",
});
/** הזמנה ברורה: לקוח, מספר, שורה עם מק״ט וכמות, ביטחון גבוה */
const clear = (customer: string, orderNo: string, itemCode = "BOX-1", qty = 3000) => ({ order: order(customer, orderNo, [{ itemCode, qty }]), confidence: { score: 0.95, components: [] } });

type Row = { status: string; kind: string; reason: string; result: string; decided_by_name: string; payload: string };
const get = async (id: string) =>
  ((await raw(`select status, kind, coalesce(reason, '') as reason, coalesce(result, '') as result, coalesce(decided_by_name, '') as decided_by_name, payload from mail_proposals where id = $1`, [id])) as Row[])[0]!;
const count = async (sqlText: string, args: unknown[]) => ((await raw(sqlText, args)) as { n: number }[])[0]!.n;
const examples = (f: Plant) => count(`select count(*)::int as n from mail_examples where plant_id = $1`, [f.plantId]);
const notices = (f: Plant) => raw(`select proposal_id, draft_id, link, text, cancelled_at from intake_notices where plant_id = $1 order by created_at`, [f.plantId]) as Promise<{ proposal_id: string; draft_id: string; link: string; text: string; cancelled_at: string | null }[]>;
const drafts = (f: Plant) => raw(`select id, created_by, created_by_name, updated_by_name, customer, order_no, data from order_drafts where plant_id = $1`, [f.plantId]) as Promise<{ id: string; created_by: string; created_by_name: string; updated_by_name: string; customer: string; order_no: string; data: string }[]>;

test("the cadence: the cron pulls every 15 minutes in work hours and every 50 at night and on the weekend", () => {
  assert.equal(CRON_PULL_DUE_AFTER_WORK_MIN, 15);
  assert.equal(CRON_PULL_DUE_AFTER_MIN, 50);
  // יום ג' 10:00 שעון ישראל (UTC+2 בנובמבר) — שעות עבודה
  assert.equal(cronPullDueAfterMin(new Date("2026-11-24T08:00:00Z")), 15);
  // אותו יום, 02:00 בלילה
  assert.equal(cronPullDueAfterMin(new Date("2026-11-24T00:00:00Z")), 50);
  // שבת בצהריים
  assert.equal(cronPullDueAfterMin(new Date("2026-11-28T10:00:00Z")), 50);
});

test("the cost cap rule: the daily cap and the per-call estimate come from the environment (5$ and 0.02$ by default), and the log line is read back exactly", () => {
  assert.deepEqual(intakeAiCap({}), { dailyUsd: 5, callUsd: 0.02 });
  assert.deepEqual(intakeAiCap({ INTAKE_AI_DAILY_USD: "12.5", INTAKE_AI_CALL_USD: "0.01" }), { dailyUsd: 12.5, callUsd: 0.01 });
  assert.deepEqual(intakeAiCap({ INTAKE_AI_DAILY_USD: "zero", INTAKE_AI_CALL_USD: "-1" }), { dailyUsd: 5, callUsd: 0.02 }, "a bad value falls back to the default");
  assert.equal(spendLine(7, 0.14), "AI בקליטה: 7 קריאות · $0.1400");
  assert.equal(parseSpend(spendLine(7, 0.14)), 0.14);
  assert.equal(parseSpend("משיכה מ־Gmail: 3 הודעות"), 0);
  assert.equal(parseSpend(null), 0);
});

test("on: an order opened by hand closes its waiting queue twin with the bot's reason (also when the old auto-close switch is off); a mail that differs, an update marker and a manager's release stay; off and shadow close nothing", async () => {
  const f = await plant("מפעל מיון פעיל — כפילות");
  const opened = await open("Custr", "154333", "PCX-25486", 1000);
  const twin = await proposal(f, { subject: "PO 154333" }, { order: order("Custr", "154333", [{ itemCode: "PCX-25486", qty: 1000 }]) });
  const differs = await proposal(f, { subject: "PO 154333 שוב" }, { order: order("Custr", "154333", [{ itemCode: "PCX-25486", qty: 2500 }]) });
  const marked = await proposal(f, { subject: "PO 154333 - עדכון" }, { order: order("Custr", "154333", [{ itemCode: "PCX-25486", qty: 1000 }]) });
  const released = await proposal(f, { subject: "PO 154333 (העתק)" }, { order: order("Custr", "154333", [{ itemCode: "PCX-25486", qty: 1000 }]), dupReleased: true });
  // מייל המשך בלי שורות: אישור / RE — לפי המספר ואותו לקוח
  const followUp = await proposal(f, { subject: "RE: הזמנה 154333" }, { order: null, gate: { isOrder: true, customer: "Custr", orderNo: "154333" } });
  // אותו מספר אצל לקוח אחר: לא אותה הזמנה
  const otherCustomer = await proposal(f, { subject: "הזמנה 154333" }, { order: null, gate: { isOrder: true, customer: "לקוח אחר", orderNo: "154333" } });

  // off (ברירת המחדל) וצל: שום דבר לא נסגר
  assert.equal(await shadowSweep(f.plantId, f.boxId), 0);
  await mode(f, "shadow");
  await shadowSweep(f.plantId, f.boxId);
  for (const id of [twin, differs, marked, released, followUp, otherCustomer]) assert.equal((await get(id)).status, "pending");

  await mode(f, "on");
  const autoClose = (await raw(`select intake_auto_close_duplicates as on from plants where id = $1`, [f.plantId])) as { on: boolean }[];
  assert.equal(autoClose[0]!.on, false, "the old switch stays off");
  await shadowSweep(f.plantId, f.boxId);

  const closed = await get(twin);
  assert.equal(closed.status, "rejected");
  assert.equal(closed.decided_by_name, TRIAGE_BY);
  assert.equal(closed.reason, `כפילות – נפתח כ-${opened.orderCode} (פק"ע ${opened.jobNos.join(", ")}; הזמנת לקוח 154333, Custr)`);
  assert.equal(JSON.parse(closed.payload).autoDuplicate, true);
  const follow = await get(followUp);
  assert.equal(follow.status, "rejected", "the follow-up without lines is closed by its number");
  assert.match(follow.reason, new RegExp(`^כפילות – נפתח כ-${opened.orderCode.replace("/", "\\/")} `));

  for (const [id, why] of [[differs, "a different quantity"], [marked, "an update marker"], [released, "a manager said it is not a duplicate"], [otherCustomer, "another customer"]] as const) {
    assert.equal((await get(id)).status, "pending", why);
  }
  // הסגירה לא מלמדת את המסנן "לא הזמנה"
  assert.equal(await examples(f), 0);
  // פעם שנייה: כלום חדש
  assert.equal(await closeOpenedDuplicates(f.plantId, f.boxId), 0);

  // החזר לתור: חוזר לממתין, עם הסוג שהיה, ולא נסגר שוב
  asUser(f.owner);
  const back = must(await anyApi.undoTriage({ id: twin })) as { undone: boolean; was: string };
  assert.deepEqual(back, { undone: true, was: "duplicate", draftKept: false });
  const again = await get(twin);
  assert.deepEqual([again.status, again.kind, again.decided_by_name], ["pending", "new_order", ""]);
  assert.equal(JSON.parse(again.payload).dupReleased, true);
  assert.deepEqual(must(await anyApi.undoTriage({ id: twin })), { undone: false, was: "", draftKept: false }, "a second click changes nothing");
  await shadowSweep(f.plantId, f.boxId);
  assert.equal((await get(twin)).status, "pending", "a manager's decision is final for the triage");
  const undoEvents = await count(`select count(*)::int as n from mail_events where plant_id = $1 and proposal_id = $2 and action = 'triage-undo'`, [f.plantId, twin]);
  assert.equal(undoEvents, 1);
});

test("on: a mail that is not relevant (graphics, no order signal) is dismissed by the system with 'לא רלוונטי: <category> · <reason>', never becomes a negative example, and 'return to the queue' makes it a positive one", async () => {
  const f = await plant("מפעל מיון פעיל — לא רלוונטי");
  await mode(f, "on");
  const sketch = await proposal(f, { subject: "סקיצה לקופסה החדשה", from: "user148@example.com" }, { order: null, gate: { isOrder: false, docType: "other_topic", reason: "גרפיקה" } });
  // "סקיצה" אבל עם המילה הזמנה בנושא: לבדיקה, לא נסגר
  const doubt = await proposal(f, { subject: "סקיצה + הזמנה לקופסה" }, { order: null, gate: { isOrder: false, docType: "other_topic" } });

  assert.equal(await actOn(f.plantId, sketch), "dismiss");
  assert.equal(await actOn(f.plantId, doubt), "review");
  const row = await get(sketch);
  assert.equal(row.status, "rejected");
  assert.equal(row.decided_by_name, TRIAGE_BY);
  assert.equal(row.reason, "לא רלוונטי: גרפיקה / קדם דפוס · אין מספר הזמנה, אין שורות עם כמות");
  assert.equal(JSON.parse(row.payload).triage.acted, true);
  assert.equal((await get(doubt)).status, "pending");
  assert.equal(JSON.parse((await get(doubt)).payload).triage.decision, "review");
  const events = (await raw(`select action, user_name from mail_events where plant_id = $1 and proposal_id = $2 order by created_at`, [f.plantId, sketch])) as { action: string; user_name: string }[];
  assert.deepEqual(events.map((e) => e.action), ["triage", "triage-dismiss"]);
  assert.ok(events.every((e) => e.user_name === TRIAGE_BY));
  assert.equal(await examples(f), 0, "the system's dismissal does not teach the gate");
  assert.equal((await loadExamples(f.plantId)).length, 0);
  // פעם שנייה: לא נוגע
  assert.equal(await actOn(f.plantId, sketch), "none");

  const back = await undoTriage(f.plantId, sketch, "דנה");
  assert.deepEqual(back, { undone: true, was: "dismiss" });
  const row2 = await get(sketch);
  assert.deepEqual([row2.status, row2.decided_by_name, row2.reason], ["pending", "", ""]);
  assert.equal(JSON.parse(row2.payload).triageReleased, true);
  const ex = (await raw(`select kind, note from mail_examples where plant_id = $1`, [f.plantId])) as { kind: string; note: string }[];
  assert.deepEqual(ex.map((e) => e.kind), ["positive"]);
  assert.match(ex[0]!.note, /דנה/);
  assert.deepEqual(await undoTriage(f.plantId, sketch, "דנה"), { undone: false, was: "" });
  assert.equal(await examples(f), 1, "a second click adds nothing");
  // הסריקה לא סוגרת אותו שוב
  await shadowSweep(f.plantId, f.boxId);
  assert.equal((await get(sketch)).status, "pending");
  // מה שאדם דחה — "החזר לתור" לא שלו
  const human = await proposal(f, { subject: "ניוזלטר" }, { order: null }, "new_order", "rejected");
  await raw(`update mail_proposals set decided_by_name = 'דנה' where id = $1`, [human]);
  await assert.rejects(() => undoTriage(f.plantId, human, "דנה"), /לא נסגרה ולא נפתחה על ידי המיון האוטומטי/);
});

test("the dismiss reason: the category, then the first reason that is not the category again", () => {
  assert.equal(dismissReason({ category: "report", reasons: ["לא רלוונטי: דוח / סטטוס / התראה", "אין מספר הזמנה, אין שורות עם כמות"] }), "לא רלוונטי: דוח / סטטוס / התראה · אין מספר הזמנה, אין שורות עם כמות");
  assert.equal(dismissReason({ category: "", reasons: [] }), "לא רלוונטי: —");
});

test("on: a clear new order becomes an order draft that /order?draft= opens (the mail's order), one notice for the office worker with the link, and the proposal says so; the sweep adds nothing; 'return to the queue' deletes the untouched draft and cancels the notice", async () => {
  const f = await plant("מפעל מיון פעיל — טיוטה");
  await mode(f, "on");
  const id = await proposal(f, { subject: "הזמנת רכש PO-8801" }, clear("לקוח ד", "PO-8801"));
  // דרך הנתיב של הקליטה (אחרי שמירה)
  assert.equal(await shadowTriage(f.plantId, [id]), 1);
  const row = await get(id);
  assert.equal(row.status, "approved");
  assert.equal(row.decided_by_name, TRIAGE_BY);
  const p = JSON.parse(row.payload) as { autoDraft: { draftId: string }; triage: { decision: string; acted: boolean } };
  assert.equal(p.triage.decision, "draft");
  assert.equal(row.result, `טיוטה נפתחה אוטומטית: ${p.autoDraft.draftId}`);

  const [d] = await drafts(f);
  assert.equal(d!.id, p.autoDraft.draftId);
  assert.deepEqual([d!.created_by, d!.created_by_name, d!.customer, d!.order_no], ["", DRAFT_BY, "לקוח ד", "PO-8801"]);
  // הבעלים פותח אותה כמו כל טיוטה: הצורה שמסך ההזמנה מבין
  asUser(f.owner);
  const listed = must(await api.listOrderDrafts()) as { id: string }[];
  assert.ok(listed.some((x) => x.id === d!.id));
  const opened = must(await api.getOrderDraft(d!.id)) as { data: string };
  const data = JSON.parse(opened.data) as { source: string; mailProposalId: string; pulled: { orderNo: string; customer: string; lines: { itemCode: string; qty: string }[] } };
  assert.deepEqual([data.source, data.mailProposalId, data.pulled.orderNo, data.pulled.customer, data.pulled.lines[0]!.itemCode, data.pulled.lines[0]!.qty], ["mail", id, "PO-8801", "לקוח ד", "BOX-1", "3000"]);

  const n = await notices(f);
  assert.equal(n.length, 1);
  assert.equal(n[0]!.proposal_id, id);
  assert.equal(n[0]!.draft_id, d!.id);
  assert.equal(n[0]!.link, `https://mes.example.test/order?draft=${d!.id}`);
  assert.match(n[0]!.text, /לקוח ד/);

  // הסריקה ושוב אותו מזהה: לא טיוטה שנייה ולא הודעה שנייה
  await shadowSweep(f.plantId, f.boxId);
  assert.equal(await actOn(f.plantId, id), "none");
  assert.equal((await drafts(f)).length, 1);
  assert.equal((await notices(f)).length, 1);

  // "לבדיקה" במסך האישורים: רק מה שהמיון השאיר לאדם
  const review = await proposal(f, { subject: "הזמנה עם שורות חסרות" }, { order: { ...order("לקוח ד", "7777", [{ itemCode: "BOX-9", qty: 10 }]), linesCheck: { ok: false, found: 1, expected: 3, by: "rows", note: "" } }, confidence: { score: 0.4, components: [] } });
  assert.equal(await actOn(f.plantId, review), "review");
  const plain = await proposal(f, { subject: "עוד מייל" }, { order: null });
  const filtered = must(await api.listProposals({ tab: "pending", triage: "review" })) as { items: { id: string }[]; total: number };
  assert.deepEqual(filtered.items.map((i) => i.id), [review]);
  const all = must(await api.listProposals({ tab: "pending" })) as { items: { id: string }[] };
  assert.ok(all.items.some((i) => i.id === plain) && all.items.some((i) => i.id === review));

  // החזר לתור
  const back = must(await anyApi.undoTriage({ id })) as { undone: boolean; was: string; draftKept: boolean };
  assert.deepEqual(back, { undone: true, was: "draft", draftKept: false });
  assert.equal((await drafts(f)).length, 0, "the untouched draft is deleted");
  assert.ok((await notices(f))[0]!.cancelled_at, "the notice that was not sent is cancelled");
  const row2 = await get(id);
  assert.deepEqual([row2.status, row2.decided_by_name, row2.result], ["pending", "", ""]);
  assert.equal(JSON.parse(row2.payload).autoDraft, undefined);
  assert.deepEqual(must(await anyApi.undoTriage({ id })), { undone: false, was: "", draftKept: false });
  await shadowSweep(f.plantId, f.boxId);
  assert.equal((await get(id)).status, "pending", "returned to the queue: the triage does not draft it again");
  assert.equal((await drafts(f)).length, 0);
});

test("on: a draft someone already edited survives 'return to the queue'; an order opened from an automatic draft marks the proposal with the order; the re-check before a draft closes an order that was opened meanwhile", async () => {
  const f = await plant("מפעל מיון פעיל — טיוטה נערכה");
  await mode(f, "on");
  const edited = await proposal(f, { subject: "הזמנת רכש PO-8811" }, clear("לקוח ד", "PO-8811", "BOX-11"));
  assert.equal(await actOn(f.plantId, edited), "draft");
  const draftId = (JSON.parse((await get(edited)).payload) as { autoDraft: { draftId: string } }).autoDraft.draftId;
  asUser(f.owner);
  const before = must(await api.getOrderDraft(draftId)) as { data: string; updatedAt: string };
  must(await api.saveOrderDraft({ id: draftId, base: before.updatedAt, title: "נערך", customer: "לקוח ד", orderNo: "PO-8811", lines: 1, data: before.data }));
  assert.deepEqual(await undoTriage(f.plantId, edited, "דנה"), { undone: true, was: "draft", draftKept: true });
  assert.equal((await drafts(f)).length, 1, "the edited draft is kept");

  const fromDraft = await proposal(f, { subject: "הזמנת רכש PO-8812" }, clear("לקוח ד", "PO-8812", "BOX-12"));
  assert.equal(await actOn(f.plantId, fromDraft), "draft");
  const made = must(await api.createPurchaseOrder({ customer: "לקוח ד", orderNo: "PO-8812", dueDate: due(), spec: {}, lines: [{ itemCode: "BOX-12", description: "BOX-12", qty: 3000 }], registerCustomer: false, mailProposalId: fromDraft })) as { orderCode: string };
  const done = await get(fromDraft);
  assert.equal(done.status, "approved");
  assert.notEqual(done.decided_by_name, TRIAGE_BY);
  assert.match(done.result, new RegExp(`^נפתחה הזמנה ${made.orderCode.replace("/", "\\/")}`));
  await assert.rejects(() => undoTriage(f.plantId, fromDraft, "דנה"), /לא נסגרה ולא נפתחה/, "an order was opened: nothing to undo");

  // נפתחה ביד לפני שהמיון הגיע: לא טיוטה — כפילות
  const opened = await open("לקוח ד", "PO-8813", "BOX-13", 3000);
  const late = await proposal(f, { subject: "הזמנת רכש PO-8813" }, clear("לקוח ד", "PO-8813", "BOX-13", 3000));
  assert.equal(await actOn(f.plantId, late), "duplicate");
  const lateRow = await get(late);
  assert.equal(lateRow.status, "rejected");
  assert.match(lateRow.reason, new RegExp(`^כפילות – נפתח כ-${opened.orderCode.replace("/", "\\/")}`));
  assert.equal((await notices(f)).filter((x) => x.proposal_id === late).length, 0);
});

test("the daily AI cap: over INTAKE_AI_DAILY_USD the pull reads no new mail and calls no model, and the owner gets one task a day; under the cap a pull's model calls are written to the log", async () => {
  const uid = `tc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל תקרת AI" })) as { plantId: string };
  const inbox = new Map<number, Buffer>();
  let listed = 0;
  const add = (messageId: string, subject: string, body: string) => {
    const mime = [`Message-ID: <${messageId}>`, "From: Buyer <user76@example.com>", `Subject: ${subject}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "Content-Transfer-Encoding: base64", "", Buffer.from(body).toString("base64"), ""].join("\r\n");
    inbox.set(inbox.size + 1, Buffer.from(mime));
  };
  const client: InboxClient = {
    uidValidity: 11,
    async listNew(after, limit) {
      listed += 1;
      return [...inbox.keys()].filter((u) => u > after).sort((a, c) => a - c).slice(0, limit);
    },
    async fetch(u) {
      const m = inbox.get(u);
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
  must(await api.connectGmail({ address: "user4@example.com", password: "abcd efgh ijkl mnop" }));
  const prev = process.env.INTAKE_AI_DAILY_USD;
  try {
    process.env.INTAKE_AI_DAILY_USD = "1";
    // מתחת לתקרה: המשיכה קוראת, והקריאות למודל נרשמות
    add("cap-1@client", "הזמנה PO-9101", "הזמנה מספר PO-9101\nמק\"ט BOX-1 כמות 3000");
    const first = must(await api.pullGmailNow()) as { saved: number; aiCapped?: boolean };
    assert.equal(first.saved, 1);
    assert.equal(first.aiCapped, undefined);
    const spend = (await raw(`select detail from mail_events where plant_id = $1 and action = 'ai-spend'`, [p.plantId])) as { detail: string }[];
    assert.equal(spend.length, 1);
    assert.ok(parseSpend(spend[0]!.detail) > 0, spend[0]!.detail);

    // מעל התקרה: הוצאה של היום כבר 1.2$
    await raw(`insert into mail_events (id, plant_id, action, detail, user_name) values ($1, $2, 'ai-spend', $3, 'מערכת')`, [crypto.randomUUID(), p.plantId, spendLine(60, 1.2)]);
    add("cap-2@client", "הזמנה PO-9102", "הזמנה מספר PO-9102\nמק\"ט BOX-1 כמות 3000");
    const listedBefore = listed;
    const calls = { n: 0 };
    const counting: typeof fetch = async (u, i) => {
      calls.n += 1;
      return fakeXai(u, i);
    };
    setGateFetcher(counting);
    globalThis.fetch = counting;
    await raw(`update mailboxes set last_pull_at = null where plant_id = $1`, [p.plantId]);
    const capped = must(await api.pullGmailNow()) as { saved: number; read: number; aiCapped?: boolean };
    assert.equal(capped.aiCapped, true);
    assert.equal(capped.read, 0);
    assert.equal(capped.saved, 0);
    assert.equal(listed, listedBefore, "the new mail is not even listed");
    assert.equal(calls.n, 0, "no model call");
    const tasks = async () => (await raw(`select title, assignee_role from tasks where plant_id = $1 and title like 'קליטת המיילים עצרה%'`, [p.plantId])) as { title: string; assignee_role: string }[];
    assert.equal((await tasks()).length, 1);
    assert.equal((await tasks())[0]!.assignee_role, "owner");
    must(await api.pullGmailNow());
    assert.equal((await tasks()).length, 1, "one task a day, not one per pull");
    const log = (await raw(`select detail from mail_events where plant_id = $1 and action = 'pull' order by created_at desc limit 1`, [p.plantId])) as { detail: string }[];
    assert.match(log[0]!.detail, /תקרת ה־AI היומית נחצתה/);

    // מעלים את התקרה: המייל שחיכה בתיבה נקלט
    process.env.INTAKE_AI_DAILY_USD = "50";
    const after = must(await api.pullGmailNow()) as { saved: number; aiCapped?: boolean };
    assert.equal(after.aiCapped, undefined);
    assert.equal(after.saved, 1, "the mail that waited in the inbox comes in");
  } finally {
    if (prev === undefined) delete process.env.INTAKE_AI_DAILY_USD;
    else process.env.INTAKE_AI_DAILY_USD = prev;
    setGateFetcher(fakeXai);
    globalThis.fetch = fakeXai;
    setInboxOpener(null);
  }
});
