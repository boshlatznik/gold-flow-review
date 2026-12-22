// מיון אוטומטי של תור הקליטה (CTO 24.11.2026, PR 1): הכלל הטהור על מקרים כמו שהם מגיעים לתור.
// draft — הזמנה ברורה בביטחון גבוה · dismiss — לא רלוונטי בלי אף סימן הזמנה · review — לעובדת המשרד, "לבדיקה" · keep — המסלול הקיים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { TRIAGE, TRIAGE_RULE_VERSION, triageCategory, triageIntake, type TriageInput } from "@/lib/mes/rules/intake-triage";

const line = (itemCode: string, qty: string, unitPrice = "1.2") => ({ itemCode, barcode: "", description: "פריט", qty, unitPrice, due: "", details: "" });
/** הזמנה מלאה: לקוח עם ח.פ., מספר, שורות שנבדקו מול המסמך, תבנית */
const fullOrder = (over: Record<string, unknown> = {}) => ({
  customer: "לקוח לה הצפון",
  taxId: "514000001",
  orderNo: "13/019801",
  lines: [line("8614028", "2500")],
  readBy: { source: "template", template: "arizot" },
  totalsCheck: { ok: true, docTotal: 3000, linesTotal: 3000, gapPct: 0, skipped: false },
  linesCheck: { ok: true, expected: 1, found: 1, note: "" },
  ...over,
});
const base = (over: Partial<TriageInput> = {}): TriageInput => ({
  kind: "new_order",
  subject: "הזמנת רכש 13/019801",
  from: "user114@example.com",
  body: "מצורפת הזמנה",
  senderRole: "customer",
  files: [{ name: "PO_13-019801.pdf", mime: "application/pdf" }],
  gate: { isOrder: true, by: "xai", docType: "customer_order", customer: "לקוח לה", orderNo: "13/019801", items: [{ item: "8614028", qty: "2500" }] },
  order: fullOrder() as never,
  file: "PO_13-019801.pdf",
  ...over,
});

test("a clear customer order (13/019801: customer by tax id, PO, coded lines that match the document, template) becomes a draft", () => {
  const t = triageIntake(base());
  assert.equal(t.decision, "draft", t.reasons.join(" · "));
  assert.equal(t.version, TRIAGE_RULE_VERSION);
  assert.ok(t.score >= TRIAGE.draftScore);
  assert.deepEqual([t.signals.orderNo, t.signals.codedLines, t.signals.customer, t.signals.orderSignal], [true, 1, true, true]);
});

test("a known customer without a PO number can still be a draft; an unknown sender without a PO is a draft with a warning (owner 29.11.2026); missing lines against the document stays a proposal", () => {
  const noNo = (role: string) => triageIntake(base({ senderRole: role, order: fullOrder({ orderNo: "" }) as never, gate: { isOrder: true, by: "xai", items: [{}] } }), { draftScore: 0.6 });
  assert.equal(noNo("customer").decision, "draft");
  const unknown = noNo("");
  assert.equal(unknown.decision, "draft");
  assert.deepEqual(unknown.warnings, ["noOrderNo"]);
  assert.equal(noNo("customer").warnings, undefined);
  const lines = triageIntake(base({ order: fullOrder({ linesCheck: { ok: false, expected: 3, found: 1, note: "" } }) as never }));
  assert.equal(lines.decision, "review", "(a) lines missing against the document stays a proposal");
  assert.ok(lines.reasons.some((r) => r.includes("חסרות שורות")));
});

test("what a draft cannot be right for stays for review (never closed), with the reason: no customer, no line with a quantity, a new foreign customer, gate said no, reader warning, disagreement, already open, a duplicate, missing lines; a low score or a line without an item code is a draft (owner 26.11.2026: every order goes to drafts)", () => {
  // בעלים 26.11.2026: בלי סף ביטחון. ביטחון נמוך ושורה בלי מק״ט הם טיוטה, והמשרד מתקן בה
  assert.equal(triageIntake(base({ confidence: 0.5 })).decision, "draft", "low score");
  assert.equal(triageIntake(base({ order: fullOrder({ lines: [line("", "2500")] }) as never })).decision, "draft", "a line with a quantity and no item code");
  const cases: [string, Partial<TriageInput>, RegExp][] = [
    ["no customer", { order: fullOrder({ customer: "", taxId: "" }) as never }, /לקוח לא זוהה/],
    ["no line with a quantity", { order: fullOrder({ lines: [line("BOX-1", "")] }) as never }, /לא נקראו שורות עם כמות/],
    ["new foreign customer", { customerNew: true }, /לקוח חדש מחו״ל/],
    ["gate no", { gate: { isOrder: false, by: "xai", orderNo: "13/019801" } }, /השער אמר/],
    ["reader warning", { order: fullOrder({ docTypeWarning: "not a customer order" }) as never }, /הקורא אמר/],
    ["disagreement", { order: fullOrder({ disagreement: { gate: true, reader: false } }) as never }, /חלוקים/],
    ["already open", { known: { kind: "already_open" } }, /כבר קיימת/],
    ["duplicate", { duplicates: 1 }, /כפילות/],
    ["missing lines", { order: fullOrder({ linesCheck: { ok: false, expected: 3, found: 1, note: "" } }) as never }, /חסרות שורות/],
  ];
  for (const [name, over, why] of cases) {
    const t = triageIntake(base(over));
    assert.equal(t.decision, "review", name);
    assert.ok(t.reasons.some((r) => why.test(r)), `${name}: ${t.reasons.join(" · ")}`);
  }
});

test("not relevant and no sign of an order → closed with the category: artwork only, a print approval reply, a report, internal mail, a supplier, a non-customer document", () => {
  const empty = { order: { customer: "", taxId: "", orderNo: "", lines: [] } as never, gate: { isOrder: true, by: "xai", items: [] }, confidence: 0.1 };
  const cases: [string, Partial<TriageInput>, string][] = [
    ["artwork only (Custb)", { ...empty, subject: "קבצים", files: [{ name: "DOT167203_artwork.ai" }, { name: "box_1UP.pdf" }] }, "graphics"],
    ["prepress in the subject, a proof file", { ...empty, subject: "הגהה לאישור", files: [{ name: "proof_v2.pdf" }] }, "graphics"],
    ["print approval reply", { ...empty, subject: "RE: קובץ", body: "מאושר להדפסה, תודה", files: [] }, "approval"],
    ["bare approval", { ...empty, subject: "RE: הדמיה 5", body: "מאושר", files: [] }, "graphics"],
    ["open orders report, no file", { ...empty, subject: "דוח הזמנות פתוחות לשבוע 48", files: [] }, "report"],
    ["internal mail", { ...empty, from: "user115@example.com", subject: "ארוחת צהריים", files: [] }, "internal"],
    ["supplier", { ...empty, senderRole: "supplier", subject: "חשבון", files: [{ name: "inv.pdf" }] }, "supplier"],
    ["not a customer document", { ...empty, gate: { isOrder: true, by: "xai", docType: "supplier_document", items: [] }, subject: "מסמך" }, "not_customer_doc"],
  ];
  for (const [name, over, category] of cases) {
    const t = triageIntake(base(over));
    assert.equal(t.decision, "dismiss", `${name}: ${t.reasons.join(" · ")}`);
    assert.equal(t.category, category, name);
    assert.ok(t.reasons[0]!.startsWith("לא רלוונטי"), name);
  }
});

test("asymmetric on purpose: one sign of an order (a PO number, a line with a quantity, items the gate found) keeps a not-relevant category out of auto-close", () => {
  const internalForward = base({ from: "user115@example.com", subject: "FW: הזמנה", senderRole: "" });
  assert.equal(triageCategory(internalForward), "internal");
  assert.notEqual(triageIntake(internalForward).decision, "dismiss", "a customer order forwarded by our staff is never closed");
  const graphicsWithPo = base({ subject: "גרפיקה + הזמנה 4500", order: { customer: "", orderNo: "4500", lines: [] } as never, files: [{ name: "art.ai" }] });
  assert.equal(triageIntake(graphicsWithPo).decision, "review");
  const reportWithItems = base({ subject: "status", order: { customer: "", orderNo: "", lines: [] } as never, gate: { isOrder: true, by: "xai", items: [{ item: "X", qty: "5" }] } });
  assert.equal(triageIntake(reportWithItems).decision, "review");
  const supplierWithLines = base({ senderRole: "supplier" });
  assert.equal(triageIntake(supplierWithLines).decision, "review", "a supplier's document with lines is never closed, and never a draft");
});

test("a manager's \"זו הזמנה\" is never closed; updates, instructions and threads on an existing order keep the existing route", () => {
  const forced = triageIntake(base({ subject: "דוח", order: { customer: "", orderNo: "", lines: [] } as never, gate: { isOrder: true, by: "rule", reason: 'המנהל סימן "זו הזמנה" (עובדת המשרד)', items: [] } }));
  assert.equal(forced.decision, "review");
  for (const kind of ["update", "already_open", "instruction", "station_note", "reminder", "status", "customer_status"]) {
    assert.equal(triageIntake(base({ kind })).decision, "keep", kind);
  }
});

test("the score: the one stored with the proposal is used; without it, the score is computed from what was read; the threshold is an option", () => {
  assert.equal(triageIntake(base({ confidence: 0.91 })).score, 0.91);
  const computed = triageIntake(base({ confidence: undefined }));
  assert.ok(computed.score > 0.8, `computed ${computed.score}`);
  // אין סף (בעלים 26.11.2026); הבדיקה לאחור עדיין יכולה לבקש אחד, כדי להשוות
  assert.equal(triageIntake(base({ confidence: 0.8 })).decision, "draft");
  assert.equal(triageIntake(base({ confidence: 0.8 }), { draftScore: 0.85 }).decision, "review");
  assert.equal(triageIntake(base({ confidence: 0.8 }), { draftScore: 0.75 }).decision, "draft");
});

test("CTO review on #142: a mail that may be an order the reader could not read is never closed — it goes to review", () => {
  const nothingRead = { order: { customer: "", taxId: "", orderNo: "", lines: [] } as never, gate: { isOrder: true, by: "xai", items: [] }, confidence: 0.1, file: "" };
  const cases: [string, Partial<TriageInput>][] = [
    ["internal forward of an unreadable PO", { ...nothingRead, from: "user115@example.com", senderRole: "", subject: "FW: PO", files: [{ name: "PO.pdf", mime: "application/pdf" }] }],
    ["internal mail with a PDF, no forward subject", { ...nothingRead, from: "user46@example.com", senderRole: "", subject: "לטיפולך", files: [{ name: "scan0001.pdf" }] }],
    ["internal 'הועבר' with no file", { ...nothingRead, from: "user46@example.com", senderRole: "", subject: "הועבר: בקשה", files: [] }],
    ["attachments only: no subject or body, one PDF, unknown sender", { ...nothingRead, from: "user116@example.com", senderRole: "", subject: "", body: "", files: [{ name: "doc.pdf" }] }],
    ["a fully empty mail", { ...nothingRead, from: "user116@example.com", senderRole: "", subject: "", body: "", files: [] }],
    ["a thread reply that arrived as new_order: 'מאושר' + a PO number", { ...nothingRead, subject: "RE: הדמיה", body: "מאושר, הזמנה 4500123", order: { customer: "", orderNo: "4500123", lines: [] } as never, files: [] }],
    ["'הזמנה לפי הדמיה מאושרת' with an unread PO.pdf", { ...nothingRead, subject: "הזמנה לפי הדמיה מאושרת", files: [{ name: "PO.pdf" }] }],
    ["'הזמנה' in the subject, no file", { ...nothingRead, subject: "הזמנה לפי הדמיה מאושרת", files: [] }],
    ["a report with a spreadsheet, from a customer", { ...nothingRead, subject: "דוח הזמנות פתוחות", files: [{ name: "open.xlsx" }] }],
    ["an approval reply with a PDF", { ...nothingRead, subject: "RE: קובץ", body: "מאושר להדפסה", files: [{ name: "order 77.pdf" }] }],
  ];
  for (const [name, over] of cases) {
    const t = triageIntake(base(over));
    assert.equal(t.decision, "review", `${name}: ${t.decision} · ${t.reasons.join(" · ")}`);
  }
  // and the same mails with only graphic files and no forward / order word in the subject are still closed
  assert.equal(triageIntake(base({ ...nothingRead, from: "user46@example.com", senderRole: "", subject: "קבצים", files: [{ name: "box.ai" }] })).decision, "dismiss");
  assert.equal(triageIntake(base({ ...nothingRead, subject: "הדמיה 3", files: [{ name: "mockup_proof.pdf" }] })).decision, "dismiss");
});
