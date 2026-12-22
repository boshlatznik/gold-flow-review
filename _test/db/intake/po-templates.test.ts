// תבניות קריאה לפי לקוח (P2): תבנית קודם, AI רק כשאין תבנית או כשהקריאה שלה לא עומדת בבדיקות. הוודאות מהבדיקות, לא מהמודל.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { finishPulled, readOrderFileCore } from "@/lib/mes/order-read.server";
import { pullPurchaseOrder, type PulledOrder } from "@/lib/mes/po-read";
import { confidenceOf, readChecks, templateReadOk } from "@/lib/mes/po-templates/checks";
import { normalizeByTemplate, readByTemplate, setTestTemplates, templateFor } from "@/lib/mes/po-templates/index";
import type { PoTemplate } from "@/lib/mes/po-templates/types";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
async function plant(name: string) {
  const uid = `pt-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name })).plantId;
}
async function pdfOf(lines: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  lines.forEach((line, i) => page.drawText(line, { x: 40, y: 800 - i * 18, size: 11, font }));
  return Buffer.from(await doc.save());
}

const order = (over: Partial<PulledOrder>): PulledOrder => ({ ...pullPurchaseOrder(""), ...over });
const line = (itemCode: string, qty: string, unitPrice: string) => ({ itemCode, barcode: "", description: itemCode, qty, unitPrice, due: "", details: "" });

/** תבנית לדוגמה: "ACME ORDER <no>", שורות "ITEM <code> QTY <n> PRICE <p>", ובסוף "SUBTOTAL <sum>" */
const acme: PoTemplate = {
  id: "acme",
  name: "אקמה",
  taxIds: ["519000129"],
  match: (doc) => /ACME ORDER/.test(doc.text),
  parse: (doc) => {
    const no = /ACME ORDER (\S+)/.exec(doc.text)?.[1] ?? "";
    const lines = [...doc.text.matchAll(/ITEM (\S+) QTY ([\d,]+) PRICE ([\d.]+)/g)].map((m) => line(m[1]!, m[2]!.replace(/,/g, ""), m[3]!));
    const subtotal = Number(/SUBTOTAL ([\d.,]+)/.exec(doc.text)?.[1]?.replace(/,/g, "") ?? "") || undefined;
    return lines.length ? order({ customer: "Acme", taxId: "519000129", orderNo: no, lines, docTotals: subtotal ? { subtotal } : undefined }) : null;
  },
  // הכלל של הלקוח: כל הכמויות בגיליונות
  normalize: (o) => ({ ...o, lines: o.lines.map((l) => ({ ...l, unit: "sheets" as const })) }),
};

test("the checks decide, not the model: lines, a quantity on every line, an order number, a customer, and the lines' sum against the document", () => {
  const good = order({ customer: "Acme", orderNo: "77", lines: [line("A", "1000", "1.5")], totalsCheck: { ok: true, docTotal: 1500, linesTotal: 1500, gapPct: 0, basis: "subtotal", skipped: "", note: "" } });
  assert.equal(confidenceOf(readChecks(good)), 1);
  assert.equal(templateReadOk(readChecks(good)), true);

  // אין סכום במסמך: הסכום לא נספר, והשאר עבר
  const noTotal = order({ customer: "Acme", orderNo: "77", lines: [line("A", "1000", "1.5")] });
  assert.equal(readChecks(noTotal).find((c) => c.id === "totals")?.ok, null);
  assert.equal(confidenceOf(readChecks(noTotal)), 1);

  // לקוח יג 1738: 1.42 במקום 1.55 — הסכום סותר את המסמך
  const gap = order({ customer: "לקוח יג", orderNo: "1738", lines: [line("126190", "15000", "1.42")], totalsCheck: { ok: false, docTotal: 23250, linesTotal: 21300, gapPct: 8.39, basis: "subtotal", skipped: "", note: "פער" } });
  assert.equal(confidenceOf(readChecks(gap)), 0.8);
  assert.equal(templateReadOk(readChecks(gap)), false);

  const noNumber = order({ customer: "Acme", lines: [line("A", "1000", "1")] });
  assert.equal(confidenceOf(readChecks(noNumber)), 0.75);
  assert.equal(templateReadOk(readChecks(noNumber)), false);
  const noQty = order({ customer: "Acme", orderNo: "5", lines: [line("A", "", "1"), line("B", "10", "1")] });
  assert.equal(templateReadOk(readChecks(noQty)), false);
  assert.equal(confidenceOf(readChecks(order({ orderNo: "5" }))), 0, "no lines at all");
});

test("a template reads its own document and is accepted only when it passes the checks; a document that is not its own, or a reading that contradicts the document's total, falls back to the usual reading", () => {
  setTestTemplates([acme]);
  try {
    const doc = (text: string, taxIds = ["519000129"]) => ({ text, taxIds, fileName: "po.pdf" });
    const ok = readByTemplate(doc("ACME ORDER 4411\nITEM BOX-1 QTY 2,000 PRICE 1.5\nITEM BOX-2 QTY 500 PRICE 2\nSUBTOTAL 4,000.00"));
    assert.equal(ok?.orderNo, "4411");
    assert.deepEqual(ok?.lines.map((l) => [l.itemCode, l.qty, l.unit]), [["BOX-1", "2000", "sheets"], ["BOX-2", "500", "sheets"]], "read, then the customer's rule");
    assert.deepEqual([ok?.readBy?.source, ok?.readBy?.template, ok?.readBy?.confidence], ["template", "acme", 1]);

    // הסכום במסמך לא מסתדר עם השורות שנקראו: הקריאה של התבנית לא מתקבלת
    assert.equal(readByTemplate(doc("ACME ORDER 4412\nITEM BOX-1 QTY 2,000 PRICE 1.5\nSUBTOTAL 9,999.00")), null);
    // פריסה שהתבנית לא מכירה (אין שורות): null
    assert.equal(readByTemplate(doc("ACME ORDER 4413\nsomething else")), null);
    // מסמך של לקוח אחר, ומסמך בלי טקסט (סריקה)
    assert.equal(templateFor(doc("OTHER ORDER 1", ["512345674"])), null);
    assert.equal(readByTemplate(doc("", ["519000129"])), null);
    // הח.פ. שלה, אבל הטקסט אינו המסמך שלה (למשל חשבונית מאותו לקוח)
    assert.equal(templateFor(doc("INVOICE 99", ["519000129"])), null);
  } finally {
    setTestTemplates(null);
  }
});

test("the customer's rules also apply to an order read another way (the AI on a scan): chosen by the customer's company ID; an order the template read is not put through them twice", () => {
  let runs = 0;
  setTestTemplates([{ ...acme, normalize: (o) => (runs++, { ...o, lines: o.lines.map((l) => ({ ...l, unit: "sheets" as const })) }) }]);
  try {
    const scanned = order({ customer: "Acme", taxId: "519000129", orderNo: "4420", lines: [line("BOX-1", "2000", "1.5")] });
    const done = normalizeByTemplate(scanned);
    assert.equal(done.lines[0]!.unit, "sheets");
    assert.equal(done.readBy?.template, "acme");
    assert.equal(runs, 1);
    normalizeByTemplate({ ...done, readBy: { source: "template", template: "acme", checks: [], confidence: 1 } });
    assert.equal(runs, 1);
    // ח.פ. שאין לו תבנית (519000053 של לקוח ג כבר רשום)
    const other = order({ customer: "אחר", taxId: "512345674", orderNo: "1", lines: [line("X", "5", "1")] });
    assert.equal(normalizeByTemplate(other), other, "another customer is untouched");
  } finally {
    setTestTemplates(null);
  }
});

test("through the real reader: a PDF of a customer with a template is read by the template (no AI), the order says who read it, and the same file without the template goes the usual way", async () => {
  const p = await plant("מפעל תבניות");
  await raw(`insert into customers (id, plant_id, name, tax_id) values ($1, $2, 'אקמה בע"מ', '519000129')`, [crypto.randomUUID(), p]);
  const file = await pdfOf(["ACME ORDER 4411", "Company ID 519000129", "ITEM BOX-1 QTY 2,000 PRICE 1.5", "ITEM BOX-2 QTY 500 PRICE 2", "SUBTOTAL 4,000.00"]);
  const noAi = (async () => {
    throw new Error("the AI must not be asked");
  }) as unknown as typeof fetch;
  setTestTemplates([acme]);
  try {
    const read = await readOrderFileCore(p, file, "application/pdf", "po.pdf", { fetcher: noAi });
    assert.equal(read.pulled.orderNo, "4411");
    assert.equal(read.pulled.customer, 'אקמה בע"מ', "the customer card by the company ID");
    assert.deepEqual(read.pulled.lines.map((l) => [l.itemCode, l.qty, l.unit]), [["BOX-1", "2000", "sheets"], ["BOX-2", "500", "sheets"]]);
    assert.deepEqual([read.pulled.readBy?.source, read.pulled.readBy?.template, read.pulled.readBy?.confidence], ["template", "acme", 1]);
    assert.equal(read.pulled.totalsCheck?.ok, true);
  } finally {
    setTestTemplates(null);
  }
  // בלי התבנית: אותה הזמנה שכבר נקראה מסומנת לפי מי שקרא, עם ודאות מהבדיקות
  const usual = await finishPulled(p, order({ customer: "Acme", taxId: "519000129", orderNo: "4411", lines: [line("BOX-1", "2000", "1.5")] }), "ai");
  assert.deepEqual([usual.pulled.readBy?.source, usual.pulled.readBy?.template, usual.pulled.readBy?.confidence], ["ai", "", 1]);
  assert.equal(usual.pulled.lines[0]!.unit, undefined);
});
