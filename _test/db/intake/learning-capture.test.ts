// לולאת הלמידה, צעד ראשון (docs/intake-learning-loop.md, 22.11.2026): איך הוזנה ידנית הזמנה שהמערכת כבר קראה.
// המשרד פתח את ההזמנה בלי המסך של ההצעה, וההצעה נסגרה ככפילות (אדם: "כבר נפתחה"; או המערכת: כפילות ודאית). מה שהקורא נתן להצעה
// מושווה, שדה־שדה, לפקעות שנפתחו — עם מפתח הפורמט והלקוח. מתג לבעלים בלבד, כבוי כברירת מחדל, ורק מתעד: אף החלטה לא משתנה בגללו.
// כל הנתונים כאן בדויים (לקוח, ח.פ. תקין לדוגמה, מספרים).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { closeAsDuplicate } from "@/lib/mes/mail/content-match.server";
import { captureManualMatch, learningCaptureOn } from "@/lib/mes/mail/learning-capture.server";
import type { OrderUpdate } from "@/lib/mes/mail/order-update";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyApi = api as any;
const learning = (input: { on?: boolean } = {}) => anyApi.intakeLearningCapture(input) as Promise<R<boolean>>;
const report = (weeks = 4) => anyApi.intakeLearningReport({ weeks }) as Promise<R<{ customer: string; formatKey: string; week: string; reads: number; clean: number }[]>>;

const TAX = "519000087";
const day = (n: number) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

async function setup() {
  const owner = `lc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: "מפעל למידה" })) as { plantId: string };
  await raw(`update members set can_approve_mail = true where plant_id = $1`, [p.plantId]);
  const office = `lc-o-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'משרד', $2, true)`, [office, `${office}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, can_approve_mail) values ($1, $2, 'משרד', 'manager', 'admin', true)`, [office, p.plantId]);
  await raw(`insert into customers (id, plant_id, name, tax_id) values ($1, $2, 'לקוח למידה', $3)`, [crypto.randomUUID(), p.plantId, TAX]);
  const boxId = `box-${p.plantId}`;
  await raw(`insert into mailboxes (id, plant_id, user_id, address, source) values ($1, $2, 'gmail', 'orders@gmail.test', 'gmail')`, [boxId, p.plantId]);
  // ההזמנה שהמשרד פתח ביד: שתי שורות, כמות אחרת בשורה הראשונה מזו שהקורא נתן
  const made = must(
    await api.createPurchaseOrder({
      customer: "לקוח למידה",
      orderNo: "LRN-7001",
      dueDate: day(30),
      spec: { requestedDate: day(30) },
      lines: [
        { itemCode: "LRN-1", description: "קופסה א", qty: 1200, unitPrice: "2.5" },
        { itemCode: "LRN-2", description: "קופסה ב", qty: 500, unitPrice: "4" },
      ],
      registerCustomer: false,
    }),
  ) as { jobNos: string[] };
  /** הצעה ממתינה שהקורא נתן לה שתי שורות; qty1 — הכמות שנקראה בשורה הראשונה */
  const proposal = async (qty1: string): Promise<string> => {
    const mid = crypto.randomUUID();
    const id = crypto.randomUUID();
    await raw(
      `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, attachments) values ($1, $2, $3, $4, $4, 'user132@example.com', 'הזמנה LRN-7001', 'מצורפת', 'processed', '[]')`,
      [mid, p.plantId, boxId, `g-${mid}`],
    );
    const order = {
      customer: "לקוח למידה",
      taxId: TAX,
      orderNo: "LRN-7001",
      openedOn: "",
      dueDate: day(30),
      lines: [
        { itemCode: "LRN-1", description: "קופסה א", qty: qty1, unitPrice: "2.5", barcode: "", due: day(30), details: "" },
        { itemCode: "LRN-2", description: "קופסה ב", qty: "500", unitPrice: "4", barcode: "", due: day(30), details: "" },
      ],
      readBy: { source: "ai", template: "", checks: [], confidence: 0.8 },
    };
    await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', 'הזמנה מהמייל', $4, 'pending')`, [id, p.plantId, mid, JSON.stringify({ order })]);
    return id;
  };
  const rows = async (proposalId = "") =>
    (await raw(`select how, format_key, customer, reader, line_no, field, outcome, read_value, saved_value, created_by_name from intake_learning where plant_id = $1 and ($2 = '' or proposal_id = $2) order by line_no, field`, [p.plantId, proposalId])) as {
      how: string; format_key: string; customer: string; reader: string; line_no: number; field: string; outcome: string; read_value: string; saved_value: string; created_by_name: string;
    }[];
  const status = async (id: string) => ((await raw(`select status, decided_by_name from mail_proposals where id = $1`, [id])) as { status: string; decided_by_name: string }[])[0]!;
  return { plantId: p.plantId, owner, office, jobNos: made.jobNos, proposal, rows, status };
}

test("off by default, and only the owner sees or moves the switch: with it off nothing is recorded, by any of the three paths", async () => {
  const f = await setup();
  assert.equal(must(await learning()), false);
  assert.equal(await learningCaptureOn(f.plantId), false);
  const a = await f.proposal("1000");
  assert.equal(await captureManualMatch(f.plantId, a, f.jobNos, "manual-match", "בעלים"), 0);
  // אדם סוגר ככפילות: ההצעה נדחית כרגיל, ושום דבר לא נרשם
  must(await api.rejectProposal({ id: a, reason: "", duplicate: true }));
  assert.equal((await f.status(a)).status, "rejected");
  assert.deepEqual(await f.rows(), []);
  asUser(f.office);
  assert.equal((await learning()).ok, false, "a manager cannot read the switch");
  assert.equal((await learning({ on: true })).ok, false, "a manager cannot turn it on");
  assert.equal((await report()).ok, false, "the report is the owner's");
  asUser(f.owner);
  assert.equal(await learningCaptureOn(f.plantId), false);
});

test("on: the proposal's read against the jobs that were opened by hand — field by field, with the format key and the customer; the quantity the office changed is 'changed' with both values; running it again adds nothing", async () => {
  const f = await setup();
  assert.equal(must(await learning({ on: true })), true);
  const a = await f.proposal("1000");
  const wrote = await captureManualMatch(f.plantId, a, f.jobNos, "manual-match", "בעלים");
  assert.ok(wrote > 10, `rows written: ${wrote}`);
  const rows = await f.rows(a);
  const at = (line: number, field: string) => rows.find((r) => r.line_no === line && r.field === field)!;
  assert.deepEqual([at(1, "qty").outcome, at(1, "qty").read_value, at(1, "qty").saved_value], ["changed", "1000", "1200"]);
  assert.equal(at(1, "itemCode").outcome, "same");
  assert.equal(at(2, "qty").outcome, "same");
  assert.equal(at(0, "orderNo").outcome, "same");
  assert.equal(at(0, "taxId").outcome, "same");
  assert.deepEqual([...new Set(rows.map((r) => r.how))], ["manual-match"]);
  assert.deepEqual([...new Set(rows.map((r) => r.format_key))], [`tax:${TAX}|text`]);
  assert.deepEqual([...new Set(rows.map((r) => r.customer))], ["לקוח למידה"]);
  assert.deepEqual([...new Set(rows.map((r) => r.reader))], ["ai"]);
  assert.equal(await captureManualMatch(f.plantId, a, f.jobNos, "manual-match", "בעלים"), 0, "the same proposal is recorded once");
  assert.equal((await f.rows(a)).length, rows.length);
  // בלי פקעות, או הצעה שאינה קיימת: כלום
  assert.equal(await captureManualMatch(f.plantId, a, [], "manual-match", "בעלים"), 0);
  assert.equal(await captureManualMatch(f.plantId, "no-such-proposal", f.jobNos, "manual-match", "בעלים"), 0);
});

test("the two real hooks: a person's one-click 'already opened' records 'manual-match' under their name, the system's own closing of a sure duplicate records 'auto-match'; neither changes what happens to the proposal; the report counts reads and clean reads per customer and week", async () => {
  const f = await setup();
  must(await learning({ on: true }));
  // אדם: הקורא נתן 1000 והמשרד פתח 1200 — תיקון
  const person = await f.proposal("1000");
  assert.equal(must(await api.rejectProposal({ id: person, reason: "", duplicate: true })), true);
  const p = await f.status(person);
  assert.deepEqual([p.status, p.decided_by_name], ["rejected", "בעלים"], "the decision is the same as with the switch off");
  const a = await f.rows(person);
  assert.ok(a.length > 10);
  assert.deepEqual([...new Set(a.map((r) => r.how))], ["manual-match"]);
  assert.deepEqual([...new Set(a.map((r) => r.created_by_name))], ["בעלים"]);
  assert.equal(a.find((r) => r.line_no === 1 && r.field === "qty")!.outcome, "changed");

  // המערכת: הקורא נתן 1200 — כמו שנפתח, בלי תיקון
  const auto = await f.proposal("1200");
  const update: OrderUpdate = {
    kind: "already_open", orderNo: "LRN-7001", customer: "לקוח למידה", state: "open", jobs: f.jobNos.map((jobNo) => ({ jobNo, screen: "open" as const, itemCode: "", qty: 0 })),
    diffs: [], markers: [], basis: "order", summary: "כבר נפתחה", text: "",
  };
  assert.equal(await closeAsDuplicate(f.plantId, auto, update), true);
  assert.equal((await f.status(auto)).status, "rejected");
  const b = await f.rows(auto);
  assert.deepEqual([...new Set(b.map((r) => r.how))], ["auto-match"]);
  assert.deepEqual([...new Set(b.map((r) => r.created_by_name))], ["מערכת"]);
  assert.equal(b.filter((r) => r.outcome === "changed" || r.outcome === "filled").length, 0, "the read was right on every field it gave");

  // ההתכנסות: שתי הצעות, אחת נקראה בלי תיקון
  const weeks = must(await report());
  assert.equal(weeks.length, 1);
  assert.deepEqual([weeks[0]!.customer, weeks[0]!.formatKey, weeks[0]!.reads, weeks[0]!.clean], ["לקוח למידה", `tax:${TAX}|text`, 2, 1]);
  assert.match(weeks[0]!.week, /^\d{4}-\d{2}-\d{2}$/);
});
