// קליטת ההזמנות היא לטיוטות (בעלים, הבעלים 26.11.2026): "קליטת ההזמנות היא לטיוטות, תהליך הלמידה הוא ההבדל בין הטיוטה לבין מה שנפתח בפועל.
// אתה לא צריך צל, אתה צריך לשים בטיוטות כל הזמנה".
// • כל מייל שהוא הזמנה חדשה של לקוח נפתח כטיוטה, בלי סף ביטחון. נשאר הצעה רק כשטיוטה לא יכולה להיות נכונה, והסיבה כתובה על ההצעה.
// • הלולאה כולה: מייל → טיוטה → המשרד מתקן שדה ושומר → המייל הבא של אותו לקוח ופורמט מגיע כטיוטה עם התיקון, מסומן.
// • טיוטה שנמחקה לא מלמדת כלום. טיוטה שנייה לאותה הזמנה לא נפתחת.
// • מיגרציה 0313: המתגים דולקים כברירת מחדל; מפעל ניסיון נשאר כבוי; מה שעל "צל" נשאר.
// כל הנתונים בדויים.
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { applyLearned, forgetRules } from "@/lib/mes/mail/intake-rules.server";
import { actOn, DRAFT_BY, DRAFT_WAITING_REASON } from "@/lib/mes/mail/triage-act.server";
import { pullPurchaseOrder, type PulledOrder } from "@/lib/mes/po-read";
import { businessDue } from "@/lib/mes/rules/business-days";
import { TRIAGE, TRIAGE_BY, triageIntake, type TriageInput } from "@/lib/mes/rules/intake-triage";

process.env.SITE_URL = "https://mes.example.test";
// כאן נבדקת ברירת המחדל האמיתית של מפעל חדש (מיגרציה 0313): בלי הכיבוי של סביבת הבדיקות (_test/db/register.mjs)
delete process.env.INTAKE_MODES_DEFAULT;

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const TAX = "519000129";
const FORMAT = `tax:${TAX}|text`;
const CUSTOMER = "לקוח טיוטות דוגמה";

async function plant(name: string) {
  const uid = `dl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name })) as { plantId: string };
  await raw(`update members set can_approve_mail = true where plant_id = $1`, [p.plantId]);
  const boxId = `box-${p.plantId}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, source) values ($1, $2, 'gmail', 'orders@gmail.test', 'gmail')`, [boxId, p.plantId]);
  return { plantId: p.plantId, boxId, uid };
}
type Plant = Awaited<ReturnType<typeof plant>>;

let seq = 0;
function read(over: Partial<PulledOrder> = {}): PulledOrder {
  seq += 1;
  return {
    ...pullPurchaseOrder(""),
    customer: CUSTOMER,
    taxId: TAX,
    orderNo: `D-${seq}`,
    lines: [{ itemCode: `BOX-${seq}`, barcode: "", description: "קופסה", qty: "100", unitPrice: "2", due: "", details: "" }],
    readBy: { source: "ai", template: "", checks: [], confidence: 0.4, formatKey: FORMAT },
    ...over,
  };
}

/** מייל שנקרא: הכללים שנלמדו על הקריאה (כמו mailOrders), והצעה בתור — בביטחון נמוך, כדי שהסף הישן לא היה פותח לה טיוטה */
async function mail(f: Plant, doc: PulledOrder, extra: Record<string, unknown> = {}): Promise<string> {
  const order = await applyLearned(f.plantId, doc);
  const mid = crypto.randomUUID();
  const id = crypto.randomUUID();
  await raw(
    `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, attachments) values ($1, $2, $3, $4, $4, 'user73@example.com', $5, 'מצורפת הזמנה', 'processed', '[]')`,
    [mid, f.plantId, f.boxId, `g-${mid}`, `הזמנה ${doc.orderNo}`],
  );
  await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', $4, $5, 'pending')`, [
    id, f.plantId, mid, `הזמנה ${doc.orderNo}`, JSON.stringify({ order, confidence: { score: 0.4, components: [] }, ...extra }),
  ]);
  return id;
}
type Draft = { id: string; customer: string; order_no: string; created_by_name: string; data: string };
const drafts = (f: Plant) => raw(`select id, customer, order_no, created_by_name, data from order_drafts where plant_id = $1 order by created_at`, [f.plantId]) as Promise<Draft[]>;
const proposalOf = async (id: string) =>
  ((await raw(`select status, coalesce(result, '') as result, coalesce(decided_by_name, '') as by, payload from mail_proposals where id = $1`, [id])) as { status: string; result: string; by: string; payload: string }[])[0]!;
const rules = (f: Plant) => raw(`select field, kind, value, state, hits from intake_rules where plant_id = $1 order by created_at`, [f.plantId]) as Promise<{ field: string; kind: string; value: string; state: string; hits: number }[]>;
const auditCount = async (f: Plant) => ((await raw(`select count(*)::int as n from order_field_audit where plant_id = $1`, [f.plantId])) as { n: number }[])[0]!.n;

const input = (over: Partial<TriageInput> = {}): TriageInput => ({
  kind: "new_order", subject: "הזמנה 7001", from: "user73@example.com", files: [], senderRole: "customer",
  order: { customer: CUSTOMER, orderNo: "7001", lines: [{ itemCode: "BOX-1", barcode: "", description: "קופסה", qty: "100", unitPrice: "", due: "", details: "" }] },
  confidence: 0.3,
  ...over,
});

test("every new customer order is a draft, with no confidence threshold; it stays a proposal only when a draft cannot be right, and the reason is on it", () => {
  assert.equal(TRIAGE.draftScore, 0, "no threshold");
  const low = triageIntake(input());
  assert.deepEqual([low.decision, low.score], ["draft", 0.3], "30% confidence: still a draft");
  assert.equal(triageIntake(input({ confidence: 0.3 }), { draftScore: 0.85 }).decision, "review", "the old threshold would have kept it (the backtest can still ask)");
  // שורה עם כמות בלי מק״ט: טיוטה, המשרד משלים
  const noCode = triageIntake(input({ order: { customer: CUSTOMER, orderNo: "7002", lines: [{ itemCode: "—", barcode: "", description: "קופסה", qty: "50", unitPrice: "", due: "", details: "" }] } }));
  assert.equal(noCode.decision, "draft");

  const stays = (over: Partial<TriageInput>, why: RegExp) => {
    const t = triageIntake(input(over));
    assert.equal(t.decision, "review", String(why));
    assert.ok(t.reasons.some((r) => why.test(r)), `${why}: ${t.reasons.join(" | ")}`);
  };
  stays({ order: { customer: "", orderNo: "7003", lines: input().order!.lines } }, /לקוח לא זוהה/);
  stays({ order: { customer: CUSTOMER, orderNo: "7004", lines: [] }, gate: { isOrder: true, orderNo: "7004" } }, /לא נקראו שורות/);
  stays({ customerNew: true }, /לקוח חדש מחו״ל/);
  stays({ known: { kind: "already_open" } }, /כבר קיימת/);
  stays({ duplicates: 1 }, /כפילות/);
  stays({ gate: { isOrder: false } }, /השער אמר/);
  stays({ order: { ...input().order!, docTypeWarning: "לא הזמנה של לקוח" } }, /הקורא אמר/);
  stays({ order: { ...input().order!, linesCheck: { ok: false, found: 1, expected: 3, note: "" } as never } }, /חסרות שורות/);
  // בעלים 29.11.2026: אין מספר הזמנה משולח לא מוכר — טיוטה עם אזהרה (למטה); חסרות שורות נשאר הצעה (למעלה)
  const noNo = triageIntake(input({ senderRole: "", order: { customer: CUSTOMER, orderNo: "", lines: input().order!.lines } }));
  assert.deepEqual([noNo.decision, noNo.warnings], ["draft", ["noOrderNo"]]);
  stays({ senderRole: "supplier" }, /ספק/);
  // לא הזמנה חדשה: המסלול הקיים
  assert.equal(triageIntake(input({ kind: "update" })).decision, "keep");
});

test("the whole loop: a mail becomes a draft that keeps its read; the office changes a field and saves from the draft; the next mail of that customer and format arrives as a draft with the correction applied and marked", async () => {
  const f = await plant("מפעל לולאת טיוטות");
  // מפעל חדש: המתגים דולקים בלי שאיש נגע בהם
  const first = await mail(f, read({ reference: "" }));
  assert.equal(await actOn(f.plantId, first), "draft", "a 40% read is a draft");
  let all = await drafts(f);
  assert.equal(all.length, 1);
  const data = JSON.parse(all[0]!.data) as { source: string; mailProposalId: string; pulled: PulledOrder };
  assert.deepEqual([all[0]!.created_by_name, data.source, data.mailProposalId, data.pulled.readBy?.formatKey], [DRAFT_BY, "mail", first, FORMAT], "the draft carries the proposal and the read");
  assert.equal((await proposalOf(first)).by, TRIAGE_BY);
  assert.equal(await auditCount(f), 0, "a draft is not an order: nothing was compared yet");

  // המשרד פותח את הטיוטה, ממלא אסמכתה ושומר (הטופס שולח את מזהה ההצעה שבטיוטה)
  asUser(f.uid);
  const made = must(
    await api.createPurchaseOrder({
      customer: CUSTOMER, taxId: TAX, orderNo: data.pulled.orderNo, dueDate: businessDue(), spec: { reference: "REF-9" }, registerCustomer: false, mailProposalId: data.mailProposalId,
      lines: [{ itemCode: data.pulled.lines[0]!.itemCode, description: "קופסה", qty: 100, unitPrice: "2" }],
    }),
  ) as { orderCode: string };
  const done = await proposalOf(first);
  assert.equal(done.status, "approved");
  assert.match(done.result, new RegExp(`^נפתחה הזמנה ${made.orderCode.replace("/", "\\/")}`));
  const ref = ((await raw(`select outcome, saved_value, format_key from order_field_audit where plant_id = $1 and order_code = $2 and field = 'reference'`, [f.plantId, made.orderCode])) as { outcome: string; saved_value: string; format_key: string }[])[0]!;
  assert.deepEqual([ref.outcome, ref.saved_value, ref.format_key], ["filled", "REF-9", FORMAT], "the difference between the draft and what was saved");
  assert.deepEqual((await rules(f)).map((r) => [r.field, r.kind, r.value, r.state]), [["reference", "constant", "REF-9", "trial"]], "one correction is a rule on trial");

  // המייל הבא של אותו לקוח ופורמט: טיוטה, עם התיקון, מסומן
  const second = await mail(f, read({ reference: "" }));
  assert.equal(await actOn(f.plantId, second), "draft");
  all = await drafts(f);
  const next = JSON.parse(all.find((d) => (JSON.parse(d.data) as { mailProposalId: string }).mailProposalId === second)!.data) as { pulled: PulledOrder };
  assert.equal(next.pulled.reference, "REF-9");
  assert.deepEqual(next.pulled.learned?.map((m) => [m.field, m.state, m.read, m.value]), [["reference", "trial", "", "REF-9"]], "marked by name, with what was read");
  // כמות ומחיר לא נקבעו על ידי כלל
  assert.deepEqual([next.pulled.lines[0]!.qty, next.pulled.lines[0]!.unitPrice], ["100", "2"]);
  // המשרד שומר בלי לשנות: פגיעה
  must(
    await api.createPurchaseOrder({
      customer: CUSTOMER, taxId: TAX, orderNo: next.pulled.orderNo, dueDate: businessDue(), spec: { reference: next.pulled.reference ?? "" }, registerCustomer: false, mailProposalId: second,
      lines: [{ itemCode: next.pulled.lines[0]!.itemCode, description: "קופסה", qty: 100, unitPrice: "2" }],
    }),
  );
  assert.deepEqual((await rules(f)).map((r) => [r.state, r.hits]), [["trial", 1]]);
});

test("a draft the office deletes teaches nothing; a second draft of the same order is not opened and the proposal says why", async () => {
  const f = await plant("מפעל טיוטה שנמחקה");
  const doc = read({ reference: "", orderNo: "DEL-1" });
  const id = await mail(f, doc);
  assert.equal(await actOn(f.plantId, id), "draft");
  // אותה הזמנה הגיעה שוב (מייל שני) בזמן שהטיוטה מחכה: לא נפתחת טיוטה שנייה
  const again = await mail(f, { ...doc });
  assert.equal(await actOn(f.plantId, again), "review");
  assert.equal((await drafts(f)).length, 1);
  const kept = await proposalOf(again);
  assert.equal(kept.status, "pending");
  const triage = (JSON.parse(kept.payload) as { triage: { decision: string; reasons: string[] } }).triage;
  assert.equal(triage.decision, "review");
  assert.ok(triage.reasons[0]!.startsWith(DRAFT_WAITING_REASON), triage.reasons.join(" | "));
  // מספר אחר של אותו לקוח: טיוטה משלו
  assert.equal(await actOn(f.plantId, await mail(f, read({ orderNo: "DEL-2" }))), "draft");

  asUser(f.uid);
  const draft = (await drafts(f)).find((d) => d.order_no === "DEL-1")!;
  must(await api.deleteOrderDraft(draft.id));
  assert.equal(await auditCount(f), 0, "nothing was saved, so nothing was compared");
  assert.deepEqual(await rules(f), [], "and nothing was learned");
});

test("migration 0313: the intake switches are on by default for a new plant; an existing plant moves from off to on, one the owner left on shadow stays, a trial plant stays off; before the migration (off) a new order stays a proposal as it did", async () => {
  const fresh = await plant("מפעל ברירת מחדל");
  const modes = async (plantId: string) =>
    (await raw(`select intake_auto_triage as triage, intake_rules_mode as rules, intake_item_memory as memory, intake_model_choice as model, intake_learning_capture as capture from plants where id = $1`, [plantId]))[0] as Record<string, unknown>;
  assert.deepEqual(await modes(fresh.plantId), { triage: "on", rules: "on", memory: "on", model: "on", capture: true });
  asUser(fresh.uid);
  assert.equal(must(await api.intakeLearningCapture({})), true);
  assert.deepEqual(must(await api.intakeRulesMode({})), { mode: "on" });

  // לפני המיגרציה: מפעל שכל המתגים שלו כבויים — הזמנה חדשה נשארת הצעה, כמו עד היום
  const old = await plant("מפעל לפני 0313");
  await raw(`update plants set intake_auto_triage = 'off', intake_rules_mode = 'off', intake_item_memory = 'off', intake_model_choice = 'off', intake_learning_capture = false where id = $1`, [old.plantId]);
  forgetRules();
  const { shadowTriage } = await import("@/lib/mes/mail/triage-shadow.server");
  const waiting = await mail(old, read({}));
  assert.equal(await shadowTriage(old.plantId, [waiting]), 0);
  assert.equal((await proposalOf(waiting)).status, "pending");
  assert.equal((await drafts(old)).length, 0);

  // מפעל שהבעלים השאיר על צל, ומפעל ניסיון
  const shadow = await plant("מפעל על צל");
  await raw(`update plants set intake_auto_triage = 'shadow', intake_rules_mode = 'shadow', intake_item_memory = 'off', intake_model_choice = 'shadow', intake_learning_capture = false where id = $1`, [shadow.plantId]);
  const trial = await plant("מפעל ניסיון לדוגמה");
  await raw(`update plants set intake_auto_triage = 'off', intake_rules_mode = 'off', intake_item_memory = 'off', intake_model_choice = 'off', intake_learning_capture = false where id = $1`, [trial.plantId]);
  await raw(`insert into trial_plants (plant_id, user_id, contact_name, email, country) values ($1, $2, 'דוגמה', 'trial@t.test', 'IL')`, [trial.plantId, trial.uid]);

  // המיגרציה עצמה, שוב (היא רצה כבר כשהמסד של הבדיקה נבנה): אותו קובץ, פקודה אחרי פקודה
  const sqlText = fs.readFileSync("migrations/0313_intake_modes_on.sql", "utf8").replace(/^--.*$/gm, "");
  for (const statement of sqlText.split(";").map((s) => s.trim()).filter(Boolean)) await raw(statement);
  assert.deepEqual(await modes(old.plantId), { triage: "on", rules: "on", memory: "on", model: "on", capture: true }, "off becomes on");
  assert.deepEqual(await modes(shadow.plantId), { triage: "shadow", rules: "shadow", memory: "on", model: "shadow", capture: true }, "shadow stays; what was off is on");
  assert.deepEqual(await modes(trial.plantId), { triage: "off", rules: "off", memory: "off", model: "off", capture: false }, "a trial plant stays off");
  // והמתג נשאר בידי הבעלים: אפשר להוריד
  asUser(old.uid);
  assert.deepEqual(must(await api.intakeTriageMode({ mode: "shadow" })), { mode: "shadow" });
  forgetRules();
});

test("owner 29.11.2026: no order number from an unknown sender opens as a draft that carries the warning; lines missing against the document stays a proposal", async () => {
  const f = await plant("מפעל אזהרת טיוטה");
  const noNo = await mail(f, read({ orderNo: "" }));
  assert.equal(await actOn(f.plantId, noNo), "draft", "no PO number, unknown sender: a draft, not a proposal");
  const all = await drafts(f);
  assert.equal(all.length, 1);
  const data = JSON.parse(all[0]!.data) as { warnings?: string[] };
  assert.deepEqual(data.warnings, ["noOrderNo"], "the warning travels with the draft");
  // (a) חסרות שורות מול המסמך: נשאר הצעה
  const gap = await mail(f, read({ linesCheck: { ok: false, found: 1, expected: 3, by: "rows", note: "" } as never }));
  assert.equal(await actOn(f.plantId, gap), "review");
  assert.equal((await proposalOf(gap)).status, "pending");
  assert.equal((await drafts(f)).length, 1, "no second draft");
  // כל מקום שמראה אזהרות טיוטה מכיר את הקוד, בארבע השפות
  for (const lang of ["he", "en", "th", "hi"]) assert.ok(fs.readFileSync(`src/lib/i18n/${lang}.ts`, "utf8").includes('"triage.warn.noOrderNo"'), lang);
});
