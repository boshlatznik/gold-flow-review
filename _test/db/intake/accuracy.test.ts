// לולאת הלמידה של קליטת ההזמנות, שלב 2 (docs/intake-learning-loop.md, CTO 26.11.2026): הלולאה נמדדת.
// • מפתח הפורמט (אותו מפתח של order_formats) נרשם על הקריאה ועל כל שורה ביומן המקור של כל שדה (order_field_audit.format_key).
// • מסך הדיוק: לכל לקוח ופורמט לפי שבוע, השדות שתוקנו הכי הרבה עם מה שנקרא מול מה שנשמר, והגרוע למעלה.
// • המתג של תיעוד הזמנות שהוקלדו ביד: בעלים בלבד, כבוי כברירת מחדל.
// שום דבר כאן לא משנה איך מייל או קובץ נקראים. כל הנתונים בדויים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { formatKeyOf } from "@/lib/mes/ai/order-score";
import { intakeAccuracy, sharePct } from "@/lib/mes/mail/intake-accuracy.server";
import { readOrderFileCore } from "@/lib/mes/order-read.server";
import { saveOrderRead } from "@/lib/mes/order-audit.server";
import { pullPurchaseOrder, type PulledOrder } from "@/lib/mes/po-read";
import { setTestTemplates, withFormatKey, withReadBy } from "@/lib/mes/po-templates/index";
import type { PoTemplate } from "@/lib/mes/po-templates/types";
import { businessDue } from "@/lib/mes/rules/business-days";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

/** ח.פ. תקין לדוגמה (ספרת ביקורת), לא של לקוח אמיתי בבדיקה */
const TAX = "519000129";

async function plant(name: string) {
  const uid = `ac-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  return { plantId: must(await api.bootstrap({ plantName: name })).plantId as string, uid };
}
async function member(plantId: string, roles: string) {
  const uid = `ac-m-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'משרד', $2, true)`, [uid, `${uid}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'משרד', 'manager', $3)`, [uid, plantId, roles]);
  return uid;
}

const line = (itemCode: string, qty: string, unitPrice: string) => ({ itemCode, barcode: "", description: `קופסה ${itemCode}`, qty, unitPrice, due: "", details: "" });
const read = (over: Partial<PulledOrder>): PulledOrder => ({ ...pullPurchaseOrder(""), ...over });

async function pdf(lines: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  lines.forEach((text, i) => page.drawText(text, { x: 40, y: 800 - i * 18, size: 11, font }));
  return Buffer.from(await doc.save());
}

async function proposal(plantId: string, uid: string, order: PulledOrder) {
  const have = (await raw(`select id from mailboxes where plant_id = $1 and user_id = $2`, [plantId, uid]))[0] as { id: string } | undefined;
  const boxId = have?.id ?? crypto.randomUUID();
  if (!have) await raw(`insert into mailboxes (id, plant_id, user_id, address) values ($1, $2, $3, $4)`, [boxId, plantId, uid, `box-${boxId.slice(0, 6)}@client.test`]);
  const mid = crypto.randomUUID();
  await raw(
    `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state) values ($1, $2, $3, $1, $1, 'buyer@client.test', $4, 'מצורפת הזמנה', 'processed')`,
    [mid, plantId, boxId, `הזמנה ${order.orderNo}`],
  );
  const id = crypto.randomUUID();
  await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', $4, $5, 'pending')`, [id, plantId, mid, `הזמנה ${order.orderNo}`, JSON.stringify({ order })]);
  return id;
}
const keys = async (plantId: string, orderCode: string) =>
  [...new Set(((await raw(`select format_key from order_field_audit where plant_id = $1 and order_code = $2`, [plantId, orderCode])) as { format_key: string | null }[]).map((r) => r.format_key))];

/** תבנית לדוגמה: "ACME ORDER <no>", שורות "ITEM <code> QTY <n> PRICE <p>" */
const acme: PoTemplate = {
  id: "acme",
  name: "אקמה",
  taxIds: [TAX],
  match: (doc) => /ACME ORDER/.test(doc.text),
  parse: (doc) => {
    const lines = [...doc.text.matchAll(/ITEM (\S+) QTY ([\d,]+) PRICE ([\d.]+)/g)].map((m) => line(m[1]!, m[2]!.replace(/,/g, ""), m[3]!));
    return lines.length ? read({ customer: "Acme", taxId: TAX, orderNo: /ACME ORDER (\S+)/.exec(doc.text)?.[1] ?? "", lines }) : null;
  },
};

test("the format key of a read is written on every audit row of the order saved from it: a file read by a template carries the key of its text (the issuer's tax id), the same on the read and in the audit; a read with no key (an old proposal, a mail body) leaves the key NULL", async () => {
  const { plantId, uid } = await plant("מפעל מפתח פורמט");
  const text = ["ACME ORDER 4411", `Company ID ${TAX}`, "ITEM BOX-1 QTY 2,000 PRICE 1.5", "ITEM BOX-2 QTY 500 PRICE 2"];
  setTestTemplates([acme]);
  let pulled: PulledOrder;
  try {
    pulled = (await readOrderFileCore(plantId, await pdf(text), "application/pdf", "po.pdf")).pulled;
  } finally {
    setTestTemplates(null);
  }
  assert.equal(pulled.readBy?.source, "template");
  assert.equal(pulled.readBy?.formatKey, `tax:${TAX}|text`);
  assert.equal(pulled.readBy?.formatKey, formatKeyOf(text.join("\n"), false), "the same rule that names the format in order_formats");
  assert.deepEqual([pulled.orderNo, pulled.lines.length, pulled.lines[0]?.qty], ["4411", 2, "2000"], "the read itself is what it was");
  // הכללים שחלים אחר כך על הקריאה לא מוחקים את המפתח
  assert.equal(withReadBy(pulled, "template").readBy?.formatKey, `tax:${TAX}|text`);

  const readId = await saveOrderRead(plantId, uid, pulled, "po.pdf");
  const made = must(
    await api.createPurchaseOrder({
      customer: "Acme", taxId: TAX, orderNo: "4411", dueDate: businessDue(), spec: {}, registerCustomer: false, readId,
      lines: [{ itemCode: "BOX-1", description: "קופסה BOX-1", qty: 2500, unitPrice: "1.5" }, { itemCode: "BOX-2", description: "קופסה BOX-2", qty: 500, unitPrice: "2" }],
    }),
  );
  assert.deepEqual(await keys(plantId, made.orderCode), [`tax:${TAX}|text`], "every row of the order carries the key");

  // הצעה מהמייל שנקראה לפני השינוי (אין מפתח על הקריאה): NULL, לא ניחוש
  const old = await proposal(plantId, uid, read({ customer: "לקוח ישן דוגמה", orderNo: "OLD-1", lines: [line("A-1", "10", "1")], readBy: { source: "ai", template: "", checks: [], confidence: 0.9 } }));
  const oldMade = must(await api.createPurchaseOrder({ customer: "לקוח ישן דוגמה", orderNo: "OLD-1", dueDate: businessDue(), spec: {}, registerCustomer: false, mailProposalId: old, lines: [{ itemCode: "A-1", description: "קופסה A-1", qty: 10, unitPrice: "1" }] }));
  assert.deepEqual(await keys(plantId, oldMade.orderCode), [null]);
  // והצעה שהקריאה שלה נושאת מפתח
  const keyed = await proposal(plantId, uid, withFormatKey(read({ customer: "לקוח חדש דוגמה", orderNo: "NEW-1", lines: [line("B-1", "10", "1")], readBy: { source: "ai", template: "", checks: [], confidence: 0.9 } }), "domain:client-example.co.il|scan"));
  const keyedMade = must(await api.createPurchaseOrder({ customer: "לקוח חדש דוגמה", orderNo: "NEW-1", dueDate: businessDue(), spec: {}, registerCustomer: false, mailProposalId: keyed, lines: [{ itemCode: "B-1", description: "קופסה B-1", qty: 10, unitPrice: "1" }] }));
  assert.deepEqual(await keys(plantId, keyedMade.orderCode), ["domain:client-example.co.il|scan"]);
  // קריאה בלי readBy לא מקבלת אחד בגלל המפתח
  assert.equal(withFormatKey(read({ customer: "x" }), "tax:1|text").readBy, undefined);
});

test("a new format read by the models: the key the comparison saved in order_formats is the key on the read, and the key in the audit of the saved order", async () => {
  const { plantId, uid } = await plant("מפעל פורמט חדש");
  const saved = { fetch: globalThis.fetch, gw: process.env.AI_GATEWAY_API_KEY, models: process.env.AI_COMPARE_MODELS };
  process.env.AI_GATEWAY_API_KEY = "gw-test";
  process.env.AI_COMPARE_MODELS = "spacexai/grok-4.5,anthropic/claude-sonnet-5.5";
  const content = JSON.stringify({
    customer: "Example Packs Ltd", taxId: TAX, orderNo: "9911", openedOn: "12/10/2026", subtotal: "3000.00",
    lines: [{ itemCode: "EX-100", productName: "Carton", qty: "2000", unitPrice: "1.5", lineTotal: "3000" }], text: "",
  });
  const sse = `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`;
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (!String(url).includes("ai-gateway")) return new Response(JSON.stringify({ success: true, result: { records: [] } }), { status: 200 });
    const body = JSON.parse(String(init?.body));
    return body.stream ? new Response(sse, { status: 200 }) : new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
  }) as typeof fetch;
  try {
    // טקסט שהקורא המהיר לא מוצא בו שורות: הקריאה עוברת למודלים, והפורמט חדש — משווים ושומרים
    const file = await pdf(["Example Packs Ltd", `Company ID ${TAX}`, "Dear supplier, please see our request number 9911", "We need two thousand cartons as agreed by phone", "Thank you and have a good day"]);
    const { pulled } = await readOrderFileCore(plantId, file, "application/pdf", "request.pdf");
    assert.equal(pulled.readBy?.source, "ai");
    const formats = (await raw(`select format_key from order_formats where plant_id = $1`, [plantId])) as { format_key: string }[];
    assert.deepEqual(formats.map((f) => f.format_key), [`tax:${TAX}|text`], "the comparison saved the format");
    assert.equal(pulled.readBy?.formatKey, formats[0]!.format_key);
    const readId = await saveOrderRead(plantId, uid, pulled, "request.pdf");
    const made = must(await api.createPurchaseOrder({ customer: pulled.customer, taxId: TAX, orderNo: "9911", dueDate: businessDue(), spec: {}, registerCustomer: false, readId, lines: [{ itemCode: "EX-100", description: "Carton", qty: 2000, unitPrice: "1.5" }] }));
    assert.deepEqual(await keys(plantId, made.orderCode), [formats[0]!.format_key]);
  } finally {
    globalThis.fetch = saved.fetch;
    for (const [k, v] of [["AI_GATEWAY_API_KEY", saved.gw], ["AI_COMPARE_MODELS", saved.models]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

/** שורות ביומן ישירות, בתאריך ביחס להיום. tally: שדה → [same, changed, filled] */
async function audited(plantId: string, customer: string, orderNo: string, formatKey: string | null, daysAgo: number, fields: Record<string, { outcome: string; read?: string; saved?: string }>) {
  const made = must(await api.createPurchaseOrder({ customer, orderNo, dueDate: businessDue(), spec: {}, registerCustomer: false, lines: [{ itemCode: `IT-${orderNo}`, description: "פריט", qty: 10, unitPrice: "1" }] }));
  for (const [field, f] of Object.entries(fields)) {
    await raw(
      `insert into order_field_audit (id, plant_id, order_code, order_no, origin, reader, field, outcome, read_value, saved_value, format_key, created_at) values ($1, $2, $3, $4, 'mail', 'ai', $5, $6, $7, $8, $9, now() - make_interval(days => $10))`,
      [crypto.randomUUID(), plantId, made.orderCode, orderNo, field, f.outcome, f.read ?? "", f.saved ?? "", formatKey, daysAgo],
    );
  }
  return made.orderCode as string;
}
const same = { outcome: "same" };

test("the accuracy screen's query: per customer and format and per week — orders, clean orders and the share per field; the worst on top (most corrections); the fields corrected most with the latest read and saved values side by side; a limit with a count of what is left; only the plant's own rows", async () => {
  const { plantId } = await plant("מפעל מסך דיוק");
  const A = "tax:519000129|text";
  const B = "name:לקוח ב דוגמה|scan";
  // לקוח א, פורמט A: 4 הזמנות בשלושה שבועות; תאריך האספקה תוקן ב־3 מהן, אסמכתה מולאה באחת
  await audited(plantId, "לקוח א דוגמה", "A-1", A, 0, { customer: same, qty: same, dueDate: { outcome: "changed", read: "2026-12-01", saved: "2026-12-10" } });
  await audited(plantId, "לקוח א דוגמה", "A-2", A, 0, { customer: same, qty: same, dueDate: { outcome: "changed", read: "2026-12-02", saved: "2026-12-11" }, customerPo: { outcome: "filled", saved: "PO-77" } });
  await audited(plantId, "לקוח א דוגמה", "A-3", A, 7, { customer: same, qty: same, dueDate: { outcome: "changed", read: "2026-11-20", saved: "2026-11-30" } });
  await audited(plantId, "לקוח א דוגמה", "A-4", A, 14, { customer: same, qty: same, dueDate: same, reference: { outcome: "empty" } });
  // לקוח ב, פורמט B: 2 הזמנות, תיקון אחד (כמות)
  await audited(plantId, "לקוח ב דוגמה", "B-1", B, 0, { customer: same, qty: { outcome: "changed", read: "100", saved: "1000" }, dueDate: same });
  await audited(plantId, "לקוח ב דוגמה", "B-2", B, 7, { customer: same, qty: same, dueDate: same });
  // לקוח ג: קריאה ישנה בלי מפתח, נקייה
  await audited(plantId, "לקוח ג דוגמה", "C-1", null, 0, { customer: same, qty: same });
  // מחוץ לתקופה
  await audited(plantId, "לקוח א דוגמה", "A-OLD", A, 100, { dueDate: { outcome: "changed", read: "x", saved: "y" } });
  // מפעל אחר, אותו לקוח ואותו פורמט: לא נספר כאן
  const other = await plant("מפעל שכן לדיוק");
  await audited(other.plantId, "לקוח א דוגמה", "A-1", A, 0, { dueDate: { outcome: "changed", read: "2026-01-01", saved: "2026-01-02" }, qty: { outcome: "changed", read: "1", saved: "2" } });

  const rep = await intakeAccuracy(plantId, { weeks: 8, limit: 10 });
  assert.equal(rep.orders, 7);
  assert.deepEqual(rep.groups.map((g) => [g.customer, g.formatKey, g.orders, g.clean]), [
    ["לקוח א דוגמה", A, 4, 1],
    ["לקוח ב דוגמה", B, 2, 1],
    ["לקוח ג דוגמה", "", 1, 1],
  ], "the worst (most corrections) first; a read with no key is its own group");
  const a = rep.groups[0]!;
  assert.deepEqual([a.same, a.changed, a.filled], [9, 3, 1], "empty is not counted");
  assert.equal(sharePct(a), 69);
  assert.deepEqual(a.weeks.map((w) => [w.orders, w.clean, w.changed, w.filled]), [[2, 0, 2, 1], [1, 0, 1, 0], [1, 1, 0, 0]], "newest week first");
  assert.ok(a.weeks[0]!.week > a.weeks[1]!.week && a.weeks[1]!.week > a.weeks[2]!.week);
  assert.deepEqual(a.fields.map((f) => [f.field, f.same, f.changed, f.filled]), [["dueDate", 1, 3, 0], ["customerPo", 0, 0, 1], ["customer", 4, 0, 0], ["qty", 4, 0, 0]], "the field corrected most first");
  assert.equal(sharePct(a.fields[0]!), 25);

  assert.deepEqual(rep.corrected.map((c) => [c.customer, c.formatKey, c.field, c.corrections]), [
    ["לקוח א דוגמה", A, "dueDate", 3],
    ["לקוח א דוגמה", A, "customerPo", 1],
    ["לקוח ב דוגמה", B, "qty", 1],
  ]);
  const due = rep.corrected[0]!;
  assert.deepEqual([due.same, due.changed, due.filled], [1, 3, 0]);
  assert.deepEqual(due.latest.map((x) => [x.orderNo, x.outcome, x.read, x.saved]).sort(), [["A-1", "changed", "2026-12-01", "2026-12-10"], ["A-2", "changed", "2026-12-02", "2026-12-11"], ["A-3", "changed", "2026-11-20", "2026-11-30"]]);
  assert.equal(due.latest[2]!.orderNo, "A-3", "the oldest of the three last");
  assert.deepEqual(rep.corrected[1]!.latest.map((x) => [x.outcome, x.read, x.saved]), [["filled", "", "PO-77"]]);
  assert.deepEqual([rep.moreGroups, rep.moreCorrected], [0, false]);

  // גבול: רק מה שהמסך מציג, והיתר נספר
  const top = await intakeAccuracy(plantId, { weeks: 8, limit: 1 });
  assert.deepEqual([top.groups.length, top.groups[0]!.customer, top.moreGroups, top.corrected.length, top.corrected[0]!.field, top.moreCorrected], [1, "לקוח א דוגמה", 2, 1, "dueDate", true]);
  assert.equal(top.orders, 7, "the total is the whole period");
  // שבוע אחד: רק ההזמנות של השבוע האחרון (7 ימים)
  const week = await intakeAccuracy(plantId, { weeks: 1 });
  assert.deepEqual(week.groups.map((g) => [g.customer, g.orders]), [["לקוח א דוגמה", 2], ["לקוח ב דוגמה", 1], ["לקוח ג דוגמה", 1]]);

  // המפעל השכן רואה רק את שלו
  const theirs = await intakeAccuracy(other.plantId);
  assert.deepEqual(theirs.groups.map((g) => [g.customer, g.orders, g.changed]), [["לקוח א דוגמה", 1, 2]]);
  assert.deepEqual(theirs.corrected.map((c) => c.latest.map((x) => x.saved)).flat().sort(), ["2", "2026-01-02"]);
});

test("the screen is for the owner and the admin manager, in one call, with the hand-typed orders report beside it; another manager is refused", async () => {
  const { plantId, uid } = await plant("מפעל הרשאות דיוק");
  await audited(plantId, "לקוח ד דוגמה", "D-1", "tax:519000129|text", 0, { qty: { outcome: "changed", read: "5", saved: "50" } });
  // הדוח של ההזמנות שהוקלדו ביד (intake_learning): שתי הצעות השבוע, אחת עם תיקון
  for (const [proposalId, field, outcome] of [["p1", "qty", "changed"], ["p1", "customer", "same"], ["p2", "qty", "same"]] as const) {
    await raw(
      `insert into intake_learning (id, plant_id, proposal_id, how, format_key, customer, field, outcome) values ($1, $2, $3, 'manual-match', 'tax:519000129|text', 'לקוח ד דוגמה', $4, $5)`,
      [crypto.randomUUID(), plantId, proposalId, field, outcome],
    );
  }
  const asOwner = must(await api.intakeAccuracy({}));
  assert.deepEqual(asOwner.groups.map((g) => [g.customer, g.orders, g.changed]), [["לקוח ד דוגמה", 1, 1]]);
  assert.deepEqual(asOwner.learning.map((l) => [l.customer, l.formatKey, l.reads, l.clean]), [["לקוח ד דוגמה", "tax:519000129|text", 2, 1]]);
  assert.equal(asOwner.capture, false);

  asUser(await member(plantId, "admin"));
  const asAdmin = must(await api.intakeAccuracy({ weeks: 4, limit: 5 }));
  assert.equal(asAdmin.groups.length, 1);
  asUser(await member(plantId, "production"));
  const refused = await api.intakeAccuracy({});
  assert.equal(refused.ok, false);
  asUser(uid);
});

test("the switch that records hand-typed orders: only the owner sees and changes it, and the change is logged (here it starts off, as the test harness sets it; a new plant's default is checked in intake/drafts-loop)", async () => {
  const { plantId, uid } = await plant("מפעל מתג תיעוד");
  assert.equal(must(await api.intakeLearningCapture({})), false, "off in the test harness");
  const admin = await member(plantId, "admin");
  asUser(admin);
  const tried = await api.intakeLearningCapture({ on: true });
  assert.equal(tried.ok, false, "an admin manager cannot turn it on");
  assert.equal((await api.intakeLearningCapture({})).ok, false, "nor read it");
  asUser(uid);
  assert.equal(must(await api.intakeLearningCapture({})), false);
  assert.equal(must(await api.intakeLearningCapture({ on: true })), true);
  assert.equal(must(await api.intakeAccuracy({})).capture, true);
  const log = (await raw(`select detail from mail_events where plant_id = $1 and action = 'settings'`, [plantId])) as { detail: string }[];
  assert.ok(log.some((l) => /תיעוד לולאת הלמידה/.test(l.detail)));
  assert.equal(must(await api.intakeLearningCapture({ on: false })), false);
});

test("the code is live before migration 0308 ran: with no format_key column an order is still saved, its audit is still written (without the key), and the accuracy screen still answers", async () => {
  const { plantId, uid } = await plant("מפעל לפני מיגרציה");
  const id = await proposal(plantId, uid, withFormatKey(read({ customer: "לקוח ה דוגמה", orderNo: "E-1", lines: [line("E-1", "10", "1")], readBy: { source: "ai", template: "", checks: [], confidence: 0.9 } }), "tax:519000129|text"));
  await raw(`alter table order_field_audit rename column format_key to format_key_later`);
  try {
    const made = await api.createPurchaseOrder({ customer: "לקוח ה דוגמה", orderNo: "E-1", dueDate: businessDue(), spec: {}, registerCustomer: false, mailProposalId: id, lines: [{ itemCode: "E-1", description: "קופסה E-1", qty: 25, unitPrice: "1" }] });
    assert.equal(made.ok, true, made.ok ? "" : made.error);
    const rows = (await raw(`select field, outcome from order_field_audit where plant_id = $1`, [plantId])) as { field: string; outcome: string }[];
    assert.ok(rows.length > 0, "the audit was written without the key");
    assert.equal(rows.find((r) => r.field === "qty")?.outcome, "changed");
    const rep = await intakeAccuracy(plantId);
    assert.deepEqual(rep.groups.map((g) => [g.customer, g.formatKey, g.orders, g.changed]), [["לקוח ה דוגמה", "", 1, 1]]);
    assert.deepEqual(rep.corrected.map((c) => [c.field, c.latest[0]?.read, c.latest[0]?.saved]), [["qty", "10", "25"]]);
  } finally {
    await raw(`alter table order_field_audit rename column format_key_later to format_key`);
  }
});
