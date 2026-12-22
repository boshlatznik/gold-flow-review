// קליטה שלומדת, שלב B (docs/specs/intake-learning-build.md סעיף 4, CTO 26.11.2026): כללים מתיקונים של המשרד, מהתיקון הראשון.
// תיקון אחד → כלל בניסיון; ההזמנה הבאה של הלקוח והפורמט מגיעה איתו, מסומנת; שלוש שמירות בלי שינוי → מבוסס; תיקון של כלל בניסיון מוריד אותו
// והתיקון החדש מחליף אותו; כלל מבוסס: החטאה ראשונה מסמנת, שנייה מכבה ופותחת משימה אחת. כמות, מחיר, מטבע, לקוח ומק״ט — לעולם לא על ידי כלל.
// כבוי כברירת מחדל; במצב צל שום קריאה לא משתנה. כל הנתונים בדויים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { applyLearned, forgetRules, learnedExamples } from "@/lib/mes/mail/intake-rules.server";
import { readOrderFileCore } from "@/lib/mes/order-read.server";
import { pullPurchaseOrder, type PulledOrder } from "@/lib/mes/po-read";
import { addBusinessDays, businessDue, israelToday } from "@/lib/mes/rules/business-days";
import { NEVER_BY_RULE, applyRules, replayBreaks, ruleAllowed, ruleFromCorrection, shiftWorkdays, workdayOffset, type IntakeRule } from "@/lib/mes/rules/intake-rules";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const TAX = "519000129";
const FORMAT = `tax:${TAX}|text`;
const CUSTOMER = "לקוח כללים דוגמה";

async function plant(name: string, mode: "off" | "shadow" | "on" = "on") {
  const uid = `ru-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const plantId = must(await api.bootstrap({ plantName: name })).plantId as string;
  if (mode !== "off") must(await api.intakeRulesMode({ mode }));
  return { plantId, uid };
}
async function member(plantId: string, roles: string) {
  const uid = `ru-m-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'משרד', $2, true)`, [uid, `${uid}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'משרד', 'manager', $3)`, [uid, plantId, roles]);
  return uid;
}

let seq = 0;
/** קריאה של הזמנה אחת של הלקוח והפורמט: מספר הזמנה חדש בכל פעם */
function read(over: Partial<PulledOrder> = {}): PulledOrder {
  seq += 1;
  return {
    ...pullPurchaseOrder(""),
    customer: CUSTOMER,
    taxId: TAX,
    orderNo: `R-${seq}`,
    lines: [{ itemCode: `BOX-${seq}`, barcode: "", description: "קופסה", qty: "100", unitPrice: "2", due: "", details: "" }],
    readBy: { source: "ai", template: "", checks: [], confidence: 0.9, formatKey: FORMAT },
    ...over,
  };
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

type Saved = { orderNo?: string; customerPo?: string; reference?: string; due?: string; qty?: number };
/**
 * הדרך של מייל: הקריאה, הכללים שנלמדו (כמו mailOrders), הצעה בתור, והמשרד שומר. saved — מה שהמשרד השאיר / תיקן (חסר = כמו בהצעה).
 * מחזיר את ההצעה כפי שנכנסה לתור (אחרי הכללים) ואת קוד ההזמנה.
 */
async function intake(ctx: { plantId: string; uid: string }, doc: PulledOrder, saved: Saved = {}) {
  const drafted = (await applyLearned(ctx.plantId, doc))!;
  const id = await proposal(ctx.plantId, ctx.uid, drafted);
  const made = must(
    await api.createPurchaseOrder({
      customer: CUSTOMER, taxId: TAX, orderNo: saved.orderNo ?? drafted.orderNo, dueDate: saved.due ?? (drafted.dueDate || businessDue()),
      spec: { customerPo: saved.customerPo ?? drafted.customerPo ?? "", reference: saved.reference ?? drafted.reference ?? "", requestedDate: drafted.dueDate || "" },
      registerCustomer: false, mailProposalId: id,
      lines: [{ itemCode: drafted.lines[0]!.itemCode, description: "קופסה", qty: saved.qty ?? 100, unitPrice: "2" }],
    }),
  );
  return { drafted, orderCode: made.orderCode as string };
}
type Rule = { id: string; field: string; kind: string; pattern: string; value: string; state: string; hits: number; misses: number; note: string; customer: string; format_key: string };
const rules = (plantId: string) => raw(`select id, field, kind, pattern, value, state, hits, misses, note, customer, format_key from intake_rules where plant_id = $1 order by created_at, id`, [plantId]) as Promise<Rule[]>;
const events = async (plantId: string, ruleId: string) => ((await raw(`select event from intake_rule_events where plant_id = $1 and rule_id = $2 order by seq`, [plantId, ruleId])) as { event: string }[]).map((e) => e.event);

test("the rule a single correction gives, and the closed list: empty → constant, a value → map, the value the reader put in another field → source, a date → a fixed number of working days; quantity, price, currency, customer and item code are never set by a rule", () => {
  const doc = read({ reference: "PO-55", customerPo: "" });
  assert.deepEqual(ruleFromCorrection(doc, "customerPo", "BLANKET-9"), { field: "customerPo", kind: "constant", pattern: "", value: "BLANKET-9" });
  assert.deepEqual(ruleFromCorrection(doc, "reference", "REF-1"), { field: "reference", kind: "map", pattern: "PO-55", value: "REF-1" });
  assert.deepEqual(ruleFromCorrection(doc, "orderNo", "PO-55"), { field: "orderNo", kind: "source", pattern: "reference", value: "" }, "the order number sits in the reference field");
  assert.equal(ruleFromCorrection(doc, "orderNo", "TYPED-1"), null, "an order number is never a constant or a mapping");
  assert.equal(ruleFromCorrection(doc, "reference", "PO-55"), null, "not corrected");
  assert.equal(ruleFromCorrection(doc, "reference", ""), null, "a cleared field teaches nothing");
  const day = addBusinessDays(israelToday(), 30);
  const later = shiftWorkdays(day, 5);
  assert.equal(workdayOffset(day, later), 5);
  assert.equal(shiftWorkdays(later, -5), day);
  assert.deepEqual(ruleFromCorrection(read({ dueDate: day }), "dueDate", later), { field: "dueDate", kind: "date-offset", pattern: "", value: "5" });

  for (const field of NEVER_BY_RULE) {
    for (const kind of ["constant", "map", "source", "date-offset"]) assert.equal(ruleAllowed(field, kind), false, `${field} ${kind}`);
    assert.equal(ruleFromCorrection(doc, field, "999"), null, field);
  }
  assert.equal(ruleFromCorrection(doc, "description", "x"), null);
  // גם כלל שנכנס למסד בדרך אחרת לא חל על שדה אסור
  const bad: IntakeRule[] = (["customer", "taxId"] as const).map((field) => ({ id: field, customer: CUSTOMER, formatKey: FORMAT, field, kind: "constant", pattern: "", value: "אחר", state: "on", hits: 9, misses: 0, pinned: true }));
  const untouched = read({ customer: CUSTOMER });
  assert.equal(applyRules(untouched, bad), untouched);

  // בדיקה לאחור: כלל שהיה משנה שדה שהיה נכון, או שתיקון קודם סותר אותו
  const constant = { field: "reference", kind: "constant", pattern: "", value: "REF-1" } as const;
  assert.equal(replayBreaks(constant, [{ reference: { outcome: "empty", read: "", saved: "" } }]), 1, "the office left it empty before");
  assert.equal(replayBreaks(constant, [{ reference: { outcome: "filled", read: "", saved: "REF-2" } }]), 0, "an earlier correction to another value is replaced, not a break");
  assert.equal(replayBreaks({ field: "reference", kind: "map", pattern: "X", value: "Y" }, [{ reference: { outcome: "same", read: "X", saved: "X" } }]), 1, "X was right before");
  assert.equal(replayBreaks(constant, [{ reference: { outcome: "filled", read: "", saved: "REF-1" } }, { reference: { outcome: "same", read: "X", saved: "X" } }]), 0);
});

test("when the mode is off: a correction creates no rule and nothing is applied to the next read", async () => {
  const ctx = await plant("מפעל כללים כבוי", "off");
  await intake(ctx, read({ reference: "" }), { reference: "REF-1" });
  assert.deepEqual(await rules(ctx.plantId), []);
  const next = read({ reference: "" });
  assert.equal(await applyLearned(ctx.plantId, next), next);
});

test("one correction is a rule on trial: the next order of that customer and format arrives with it applied and marked with what was read; saved unchanged three times it is established; the audit names the rule as the reader of that field", async () => {
  const ctx = await plant("מפעל כלל בניסיון");
  // המשרד מילא אסמכתה שהקורא השאיר ריקה
  const first = await intake(ctx, read({ reference: "" }), { reference: "REF-AGENT-7" });
  assert.equal(first.drafted.learned, undefined);
  const list = await rules(ctx.plantId);
  assert.deepEqual(list.map((r) => [r.field, r.kind, r.value, r.state, r.customer, r.format_key]), [["reference", "constant", "REF-AGENT-7", "trial", CUSTOMER, FORMAT]]);
  const rule = list[0]!;

  // ההזמנה הבאה: הכלל חל, מסומן כניסיון, עם מה שנקרא במקור
  const second = await intake(ctx, read({ reference: "" }));
  assert.equal(second.drafted.reference, "REF-AGENT-7");
  assert.deepEqual(second.drafted.learned, [{ ruleId: rule.id, field: "reference", kind: "constant", state: "trial", read: "", value: "REF-AGENT-7" }]);
  const row = ((await raw(`select reader, outcome, read_value from order_field_audit where plant_id = $1 and order_code = $2 and field = 'reference'`, [ctx.plantId, second.orderCode])) as { reader: string; outcome: string; read_value: string }[])[0]!;
  assert.deepEqual([row.reader, row.outcome, row.read_value], [`rule:${rule.id}`, "same", "REF-AGENT-7"], "the rule's accuracy is measured apart from the reader's");
  const other = ((await raw(`select reader from order_field_audit where plant_id = $1 and order_code = $2 and field = 'orderNo'`, [ctx.plantId, second.orderCode])) as { reader: string }[])[0]!;
  assert.equal(other.reader, "ai");
  assert.deepEqual((await rules(ctx.plantId)).map((r) => [r.state, r.hits, r.misses]), [["trial", 1, 0]]);

  await intake(ctx, read({ reference: "" }));
  assert.deepEqual((await rules(ctx.plantId)).map((r) => [r.state, r.hits]), [["trial", 2]]);
  const fourth = await intake(ctx, read({ reference: "" }));
  assert.equal(fourth.drafted.learned?.[0]?.state, "trial");
  assert.deepEqual((await rules(ctx.plantId)).map((r) => [r.state, r.hits, r.misses]), [["on", 3, 0]], "three saves that kept it");
  assert.deepEqual(await events(ctx.plantId, rule.id), ["created", "hit", "hit", "hit", "established"]);
  // מבוסס: הסימון השקט
  assert.equal((await applyLearned(ctx.plantId, read({ reference: "" })))!.learned?.[0]?.state, "on");
  // הקורא נתן ערך: כלל של "ריק" לא נוגע
  const given = read({ reference: "FROM-DOC" });
  assert.equal(await applyLearned(ctx.plantId, given), given);
  // לקוח אחר או פורמט אחר: לא חל
  const otherFormat = read({ reference: "", readBy: { source: "ai", template: "", checks: [], confidence: 0.9, formatKey: "domain:else.example|text" } });
  assert.equal(await applyLearned(ctx.plantId, otherFormat), otherFormat);
  const otherCustomer = read({ reference: "", customer: "לקוח אחר דוגמה" });
  assert.equal(await applyLearned(ctx.plantId, otherCustomer), otherCustomer);
});

test("map and source from one correction: the read value X becomes Y the next time X is read; the order number that the reader keeps putting in the reference field is taken from there", async () => {
  const ctx = await plant("מפעל מיפוי ומקור");
  await intake(ctx, read({ customerPo: "SITE-A" }), { customerPo: "4500001" });
  const src = read({ reference: "ORD-7001" });
  await intake(ctx, src, { orderNo: "ORD-7001" });
  assert.deepEqual((await rules(ctx.plantId)).map((r) => [r.field, r.kind, r.pattern, r.value, r.state]), [["customerPo", "map", "SITE-A", "4500001", "trial"], ["orderNo", "source", "reference", "", "trial"]]);
  const next = (await applyLearned(ctx.plantId, read({ customerPo: "SITE-A", reference: "ORD-7002" })))!;
  assert.deepEqual([next.customerPo, next.orderNo], ["4500001", "ORD-7002"]);
  assert.deepEqual(next.learned?.map((m) => [m.field, m.read.startsWith("R-") || m.read === "SITE-A", m.value]).sort(), [["customerPo", true, "4500001"], ["orderNo", true, "ORD-7002"]]);
  // ערך אחר שנקרא: המיפוי לא חל
  assert.equal((await applyLearned(ctx.plantId, read({ customerPo: "SITE-B", reference: "" })))!.customerPo, "SITE-B");
});

test("a rule on trial that the office corrects is dropped at once and the new correction takes its place; an established rule is flagged on the first miss and turned off on the second, with one admin task", async () => {
  const ctx = await plant("מפעל החטאות");
  await intake(ctx, read({ reference: "" }), { reference: "REF-OLD" });
  const old = (await rules(ctx.plantId))[0]!;
  // ההזמנה הבאה הגיעה עם REF-OLD, והמשרד תיקן ל־REF-NEW
  const fixed = await intake(ctx, read({ reference: "" }), { reference: "REF-NEW" });
  assert.equal(fixed.drafted.reference, "REF-OLD");
  let list = await rules(ctx.plantId);
  assert.deepEqual(list.map((r) => [r.value, r.state, r.misses]), [["REF-OLD", "off", 1], ["REF-NEW", "trial", 0]]);
  assert.deepEqual(await events(ctx.plantId, old.id), ["created", "dropped"]);
  const fresh = list[1]!;

  // שלוש שמירות בלי שינוי: מבוסס
  for (let i = 0; i < 3; i++) await intake(ctx, read({ reference: "" }));
  assert.equal((await rules(ctx.plantId))[1]!.state, "on");
  // החטאה ראשונה: מסומן, עדיין דולק, ולא נוצר כלל מתחרה
  await intake(ctx, read({ reference: "" }), { reference: "REF-ONCE" });
  list = await rules(ctx.plantId);
  assert.deepEqual(list.map((r) => [r.value, r.state, r.misses]), [["REF-OLD", "off", 1], ["REF-NEW", "on", 1]]);
  assert.equal((await applyLearned(ctx.plantId, read({ reference: "" })))!.reference, "REF-NEW", "still applied after one miss");
  // החטאה שנייה: כבה, ומשימה אחת
  await intake(ctx, read({ reference: "" }), { reference: "REF-TWICE" });
  list = await rules(ctx.plantId);
  assert.deepEqual(list.slice(0, 2).map((r) => [r.value, r.state, r.misses]), [["REF-OLD", "off", 1], ["REF-NEW", "off", 2]]);
  assert.deepEqual((await events(ctx.plantId, fresh.id)).slice(-2), ["flagged", "off"]);
  const tasks = (await raw(`select id, assignee_role, status from tasks where plant_id = $1 and id like 'intake-rule-%'`, [ctx.plantId])) as { id: string; assignee_role: string; status: string }[];
  assert.deepEqual(tasks, [{ id: `intake-rule-${fresh.id}`, assignee_role: "admin", status: "todo" }]);
  // השדה חופשי שוב: התיקון האחרון הוא הכלל החדש בניסיון
  assert.deepEqual(list.slice(2).map((r) => [r.value, r.state]), [["REF-TWICE", "trial"]]);
});

test("the replay refuses a rule that would break a field that was right: it stays as a proposal and is not applied; a date offset needs the same offset twice", async () => {
  const ctx = await plant("מפעל בדיקה לאחור");
  // שתי הזמנות שבהן האסמכתה נשארה ריקה, וזה היה נכון
  await intake(ctx, read({ reference: "" }));
  await intake(ctx, read({ reference: "" }));
  assert.deepEqual(await rules(ctx.plantId), []);
  // עכשיו המשרד מילא פעם אחת: "קבוע" היה משנה את שתי הקודמות
  await intake(ctx, read({ reference: "" }), { reference: "REF-ONE-OFF" });
  let list = await rules(ctx.plantId);
  assert.deepEqual(list.map((r) => [r.field, r.kind, r.state]), [["reference", "constant", "proposed"]]);
  assert.match(list[0]!.note, /2/);
  const next = read({ reference: "" });
  assert.equal(await applyLearned(ctx.plantId, next), next, "a proposal changes nothing");

  // תאריך: הפרש של 5 ימי עבודה פעם אחת — הצעה, לא חל; הפרש אחר (3) — ההצעה מתחלפת; ושוב 3 — אבל הזמנה קודמת שבה התאריך נשאר כמו שנקרא שוברת
  const d0 = addBusinessDays(israelToday(), 25);
  await intake(ctx, read({ dueDate: d0, reference: "X" }), { reference: "X" });
  const d1 = addBusinessDays(israelToday(), 30);
  await intake(ctx, read({ dueDate: d1, reference: "X" }), { due: shiftWorkdays(d1, 5), reference: "X" });
  list = (await rules(ctx.plantId)).filter((r) => r.field === "dueDate");
  assert.deepEqual(list.map((r) => [r.kind, r.value, r.state]), [["date-offset", "5", "proposed"]]);
  const d2 = addBusinessDays(israelToday(), 40);
  assert.equal((await applyLearned(ctx.plantId, read({ dueDate: d2 })))!.dueDate, d2);
  await intake(ctx, read({ dueDate: d2, reference: "X" }), { due: shiftWorkdays(d2, 3), reference: "X" });
  assert.deepEqual((await rules(ctx.plantId)).filter((r) => r.field === "dueDate").map((r) => [r.value, r.state]), [["3", "proposed"]]);
  const d3 = addBusinessDays(israelToday(), 50);
  await intake(ctx, read({ dueDate: d3, reference: "X" }), { due: shiftWorkdays(d3, 3), reference: "X" });
  const dated = (await rules(ctx.plantId)).filter((r) => r.field === "dueDate");
  assert.deepEqual(dated.map((r) => [r.value, r.state]), [["3", "proposed"]], "the order whose date was kept as read would have been moved");
  assert.match(dated[0]!.note, /1/);
});

test("a date offset seen twice with nothing against it becomes a rule on trial and moves the next order's date, and the dates of the lines that leaned on it", async () => {
  const ctx = await plant("מפעל הפרש תאריך");
  const d1 = addBusinessDays(israelToday(), 30);
  const d2 = addBusinessDays(israelToday(), 40);
  await intake(ctx, read({ dueDate: d1 }), { due: shiftWorkdays(d1, 4) });
  await intake(ctx, read({ dueDate: d2 }), { due: shiftWorkdays(d2, 4) });
  assert.deepEqual((await rules(ctx.plantId)).map((r) => [r.field, r.kind, r.value, r.state]), [["dueDate", "date-offset", "4", "trial"]]);
  const d3 = addBusinessDays(israelToday(), 50);
  const doc = read({ dueDate: d3 });
  const next = (await applyLearned(ctx.plantId, { ...doc, lines: [{ ...doc.lines[0]!, due: d3 }, { ...doc.lines[0]!, itemCode: "OWN-DATE", due: d1 }] }))!;
  assert.deepEqual([next.dueDate, next.lines[0]!.due, next.lines[1]!.due], [shiftWorkdays(d3, 4), shiftWorkdays(d3, 4), d1]);
  assert.deepEqual(next.learned?.map((m) => [m.field, m.read, m.value]), [["dueDate", d3, shiftWorkdays(d3, 4)]]);
});

test("shadow changes nothing in the read and records what the rule would have set; its hits and misses are still counted against the saved order", async () => {
  const ctx = await plant("מפעל צל", "shadow");
  await intake(ctx, read({ reference: "" }), { reference: "REF-S" });
  const rule = (await rules(ctx.plantId))[0]!;
  assert.equal(rule.state, "trial");
  const doc = read({ reference: "" });
  const drafted = (await applyLearned(ctx.plantId, doc))!;
  assert.equal(drafted.reference, "", "the read is as the reader gave it");
  assert.deepEqual({ ...drafted, learned: undefined }, { ...doc, learned: undefined });
  assert.deepEqual(drafted.learned, [{ ruleId: rule.id, field: "reference", kind: "constant", state: "trial", read: "", value: "REF-S", shadow: true }]);
  // המשרד הקליד את אותו ערך: פגיעה, והיומן עדיין של הקורא (הכלל לא קבע כלום)
  const hit = await intake(ctx, read({ reference: "" }), { reference: "REF-S" });
  assert.deepEqual((await rules(ctx.plantId)).map((r) => [r.state, r.hits, r.misses]), [["trial", 1, 0]]);
  const row = ((await raw(`select reader, outcome from order_field_audit where plant_id = $1 and order_code = $2 and field = 'reference'`, [ctx.plantId, hit.orderCode])) as { reader: string; outcome: string }[])[0]!;
  assert.deepEqual([row.reader, row.outcome], ["ai", "filled"]);
  // והקליד אחר: החטאה, הכלל בניסיון יורד והחדש במקומו
  await intake(ctx, read({ reference: "" }), { reference: "REF-T" });
  assert.deepEqual((await rules(ctx.plantId)).map((r) => [r.value, r.state]), [["REF-S", "off"], ["REF-T", "trial"]]);
});

test("two plants never see each other's rules, and a person's actions reach only their own plant: owner and admin turn a rule off, pin it or edit its value; another manager is refused; the mode is the owner's", async () => {
  const a = await plant("מפעל כללים א");
  await intake(a, read({ reference: "" }), { reference: "REF-A" });
  const ruleA = (await rules(a.plantId))[0]!;
  const b = await plant("מפעל כללים ב");
  assert.deepEqual(await rules(b.plantId), []);
  const inB = read({ reference: "" });
  assert.equal(await applyLearned(b.plantId, inB), inB, "the same customer and format in another plant");
  assert.equal(must(await api.intakeAccuracy({})).rules.rules.length, 0);
  assert.equal((await api.intakeRuleAct({ id: ruleA.id, action: "off" })).ok, false, "another plant's rule is not found");
  assert.equal((await rules(a.plantId))[0]!.state, "trial");

  asUser(a.uid);
  const view = must(await api.intakeAccuracy({})).rules;
  assert.deepEqual([view.mode, view.rules.map((r) => [r.id, r.state, r.field])], ["on", [[ruleA.id, "trial", "reference"]]]);
  const admin = await member(a.plantId, "admin");
  asUser(admin);
  must(await api.intakeRuleAct({ id: ruleA.id, action: "edit", value: "REF-EDITED" }));
  assert.equal((await applyLearned(a.plantId, read({ reference: "" })))!.reference, "REF-EDITED", "seen by the next read at once");
  must(await api.intakeRuleAct({ id: ruleA.id, action: "pin" }));
  assert.deepEqual((await rules(a.plantId)).map((r) => [r.value, r.state]), [["REF-EDITED", "on"]]);
  must(await api.intakeRuleAct({ id: ruleA.id, action: "off" }));
  const off = read({ reference: "" });
  assert.equal(await applyLearned(a.plantId, off), off);
  assert.deepEqual(await events(a.plantId, ruleA.id), ["created", "edited", "pinned", "off"]);
  assert.equal((await api.intakeRulesMode({ mode: "off" })).ok, false, "the mode is the owner's");
  asUser(await member(a.plantId, "production"));
  assert.equal((await api.intakeRuleAct({ id: ruleA.id, action: "on" })).ok, false);
  asUser(a.uid);
  assert.deepEqual(must(await api.intakeRulesMode({})), { mode: "on" });
  assert.deepEqual(must(await api.intakeRulesMode({ mode: "shadow" })), { mode: "shadow" });
  const log = (await raw(`select detail from mail_events where plant_id = $1 and action = 'settings'`, [a.plantId])) as { detail: string }[];
  assert.ok(log.some((l) => /כללי קליטה מתיקונים: מצב צל/.test(l.detail)));

  // כלל על שדה אסור שנכנס למסד בדרך אחרת: שום פעולה לא מדליקה אותו
  const badId = crypto.randomUUID();
  await raw(`insert into intake_rules (id, plant_id, customer, format_key, field, kind, value, state) values ($1, $2, $3, $4, 'unitPrice', 'constant', '1', 'proposed')`, [badId, a.plantId, CUSTOMER, FORMAT]);
  assert.equal((await api.intakeRuleAct({ id: badId, action: "on" })).ok, false);
  forgetRules();
  must(await api.intakeRulesMode({ mode: "on" }));
  const priced = read({});
  assert.equal((await applyLearned(a.plantId, priced))!.lines[0]!.unitPrice, "2");

  // מיזוג לקוחות: הכללים עוברים עם הכרטיס אל השם שנשאר
  const [fromId, intoId] = [crypto.randomUUID(), crypto.randomUUID()];
  await raw(`insert into customers (id, plant_id, name) values ($1, $3, $4), ($2, $3, 'לקוח כללים מאוחד')`, [fromId, intoId, a.plantId, CUSTOMER]);
  must(await api.mergeCustomer({ fromId, intoId }));
  assert.deepEqual([...new Set((await rules(a.plantId)).map((r) => r.customer))], ["לקוח כללים מאוחד"]);
});

test("the reader learns too: the office's latest corrections of that format join the model's prompt on the next read of that format — at most two orders, only that format, only when the mode is on, with no extra model call and none for a format a template reads", async () => {
  const ctx = await plant("מפעל דוגמה בהנחיה");
  assert.equal(await learnedExamples(ctx.plantId, FORMAT), "", "nothing was corrected yet");
  await intake(ctx, read({ customerPo: "" }), { customerPo: "CPO-1", qty: 250 });
  await intake(ctx, read({ customerPo: "", reference: "" }), { customerPo: "CPO-1", reference: "REF-2" });
  await intake(ctx, read({ customerPo: "ZZ" }), { customerPo: "CPO-3" });
  const lesson = await learnedExamples(ctx.plantId, FORMAT);
  assert.match(lesson, /CPO-3/);
  assert.match(lesson, /REF-2|CPO-1/);
  assert.equal((lesson.match(/Earlier order/g) ?? []).length, 2, "the two newest corrected orders");
  assert.doesNotMatch(lesson, /250/, "quantities and prices are not in the example");
  assert.equal(await learnedExamples(ctx.plantId, "tax:999999998|text"), "", "another format gets nothing");
  assert.equal(await learnedExamples(ctx.plantId, ""), "");

  const saved = { fetch: globalThis.fetch, gw: process.env.AI_GATEWAY_API_KEY, models: process.env.AI_COMPARE_MODELS };
  process.env.AI_GATEWAY_API_KEY = "gw-test";
  process.env.AI_COMPARE_MODELS = "spacexai/grok-4.5";
  const asked: string[] = [];
  const content = JSON.stringify({ customer: CUSTOMER, taxId: TAX, orderNo: "9911", lines: [{ itemCode: "EX-100", productName: "Carton", qty: "2000", unitPrice: "1.5", lineTotal: "3000" }], text: "" });
  const sse = `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\ndata: [DONE]\n\n`;
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (!String(url).includes("ai-gateway")) return new Response(JSON.stringify({ success: true, result: { records: [] } }), { status: 200 });
    asked.push(String(init?.body));
    const body = JSON.parse(String(init?.body));
    return body.stream ? new Response(sse, { status: 200 }) : new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
  }) as typeof fetch;
  const pdf = async (lines: string[]) => {
    const doc = await PDFDocument.create();
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const page = doc.addPage([595, 842]);
    lines.forEach((text, i) => page.drawText(text, { x: 40, y: 800 - i * 18, size: 11, font }));
    return Buffer.from(await doc.save());
  };
  const letter = (id: string) => pdf(["Example Packs Ltd", `Company ID ${id}`, "Dear supplier, please see our request number 9911", "We need two thousand cartons as agreed by phone", "Thank you and have a good day"]);
  try {
    await readOrderFileCore(ctx.plantId, await letter(TAX), "application/pdf", "request.pdf");
    assert.ok(asked.length >= 1);
    assert.ok(asked.every((b) => b.includes("CPO-3") && b.includes("Corrections our office made")), "the lesson rides on the calls that were going out anyway");
    const calls = asked.length;
    // פורמט אחר: בלי דוגמה
    asked.length = 0;
    await readOrderFileCore(ctx.plantId, await letter("519000137"), "application/pdf", "other.pdf");
    assert.ok(asked.length >= 1 && asked.every((b) => !b.includes("Corrections our office made")));
    // המצב כבוי: אותה קריאה, אותו מספר קריאות למודל, בלי דוגמה
    must(await api.intakeRulesMode({ mode: "shadow" }));
    await raw(`delete from order_formats where plant_id = $1`, [ctx.plantId]);
    asked.length = 0;
    await readOrderFileCore(ctx.plantId, await letter(TAX), "application/pdf", "request.pdf");
    assert.equal(asked.length, calls, "no extra model call with the lesson");
    assert.ok(asked.every((b) => !b.includes("Corrections our office made")), "shadow changes nothing in a read");
  } finally {
    globalThis.fetch = saved.fetch;
    for (const [k, v] of [["AI_GATEWAY_API_KEY", saved.gw], ["AI_COMPARE_MODELS", saved.models]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("the code is live before migration 0310 ran: with no rules tables and no mode column a mail is read and an order is saved as today, and the accuracy screen answers with no rules", async () => {
  const ctx = await plant("מפעל לפני מיגרציית כללים", "off");
  await raw(`alter table intake_rules rename to intake_rules_later`);
  await raw(`alter table intake_rule_events rename to intake_rule_events_later`);
  await raw(`alter table plants rename column intake_rules_mode to intake_rules_mode_later`);
  forgetRules();
  try {
    const doc = read({ reference: "" });
    assert.equal(await applyLearned(ctx.plantId, doc), doc, "the read comes back as it was");
    const made = await intake(ctx, read({ reference: "" }), { reference: "REF-X" });
    const audit = (await raw(`select field, outcome from order_field_audit where plant_id = $1 and order_code = $2`, [ctx.plantId, made.orderCode])) as { field: string; outcome: string }[];
    assert.equal(audit.find((r) => r.field === "reference")?.outcome, "filled", "the audit is written as before");
    assert.equal(await learnedExamples(ctx.plantId, FORMAT), "");
    const view = must(await api.intakeAccuracy({}));
    assert.deepEqual([view.rules.mode, view.rules.rules.length, view.orders], ["off", 0, 1]);
    assert.equal((await api.intakeRulesMode({ mode: "on" })).ok, false, "the switch says the migration did not run");
    assert.deepEqual(must(await api.intakeRulesMode({})), { mode: "off" });
    // מיזוג לקוחות עובר על כל טבלה שמזכירה לקוח: טבלת הכללים שעוד לא קיימת לא מפילה אותו
    const [fromId, intoId] = [crypto.randomUUID(), crypto.randomUUID()];
    await raw(`insert into customers (id, plant_id, name) values ($1, $3, 'כפילות דוגמה'), ($2, $3, 'נשאר דוגמה')`, [fromId, intoId, ctx.plantId]);
    const merged = await api.mergeCustomer({ fromId, intoId });
    assert.equal(merged.ok, true, merged.ok ? "" : merged.error);
  } finally {
    await raw(`alter table plants rename column intake_rules_mode_later to intake_rules_mode`);
    await raw(`alter table intake_rule_events_later rename to intake_rule_events`);
    await raw(`alter table intake_rules_later rename to intake_rules`);
    forgetRules();
  }
});
