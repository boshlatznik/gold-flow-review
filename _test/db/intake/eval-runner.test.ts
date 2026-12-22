// מדידת הקליטה (T6, 22.11.2026; _test/eval): הרצה על הדוגמאות הבדויות שבגיט. בודק את המדידה עצמה — הטעינה, ההרצה באותו קוד של
// האתר, החישוב, הספים, והשמירה שמיילים של לקוחות לא נכנסים לגיט. המיילים האמיתיים בתיקייה פרטית (INTAKE_EVAL_DIR) ואינם כאן.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setGateFetcher } from "@/lib/mes/mail/order-gate.server";
import { evaluate } from "../../eval/evaluate.ts";
import { assertPrivateDir, belowThresholds, loadFixture, loadManifest, renderTable, scoreFields, summarize, type CaseResult } from "../../eval/lib.ts";

const ROOT = process.cwd();
const SYNTHETIC = path.join(ROOT, "_test/eval/synthetic");

test("the rules of the measure: a field counts only when the list knows it; lines are matched by item code; order numbers and company IDs compare in any spelling", () => {
  const want = { class: "customer_order", orderNo: "PO-5067", taxId: "519000111", lines: [{ itemCode: "1776", qty: 1000, unitPrice: 3.2, due: "2026-11-30" }, { itemCode: "BX-2", qty: 500 }] };
  const exact = scoreFields(want, { orderNo: "5067", taxId: "51-0651441", customer: "", lines: [{ itemCode: "bx 2", qty: "500", unitPrice: "", due: "" }, { itemCode: "1776", qty: "1,000", unitPrice: "3.20", due: "2026-11-30" }] });
  assert.deepEqual(exact, { orderNo: { ok: 1, total: 1 }, taxId: { ok: 1, total: 1 }, lineCount: { ok: 1, total: 1 }, itemCode: { ok: 2, total: 2 }, qty: { ok: 2, total: 2 }, unitPrice: { ok: 1, total: 1 }, due: { ok: 1, total: 1 } });
  // הכמות שהיא בעצם הסכום (דורון 5067: 3200 במקום 1000), ושורה חסרה
  const wrong = scoreFields(want, { orderNo: "5067", taxId: "", customer: "", lines: [{ itemCode: "1776", qty: "3200", unitPrice: "3.2", due: "2026-12-20" }] });
  assert.deepEqual([wrong.taxId.ok, wrong.lineCount.ok, wrong.itemCode, wrong.qty, wrong.unitPrice.ok, wrong.due.ok], [0, 0, { ok: 1, total: 2 }, { ok: 0, total: 2 }, 1, 0]);
  // לא נקרא כלום: כל מה שהרשימה יודעת נספר כשגוי; מה שהיא לא יודעת (null) לא נספר
  const none = scoreFields({ class: "customer_order", orderNo: "5067", taxId: null, lines: null }, null);
  assert.deepEqual([none.orderNo, none.taxId, none.lineCount], [{ ok: 0, total: 1 }, { ok: 0, total: 0 }, { ok: 0, total: 0 }]);
  // אפסים מובילים וקידומת PO אינם הבדל; מספר אחר כן
  assert.equal(scoreFields({ class: "customer_order", orderNo: "0154333" }, { orderNo: "154333", taxId: "", customer: "", lines: [] }).orderNo.ok, 1);
  assert.equal(scoreFields({ class: "customer_order", orderNo: "153275" }, { orderNo: "5327", taxId: "", customer: "", lines: [] }).orderNo.ok, 0);
});

test("customer mails never enter git: a mail directory inside the repository is refused unless git ignores it; outside the repository, and the invented examples, are accepted", () => {
  assert.doesNotThrow(() => assertPrivateDir(os.tmpdir(), ROOT));
  assert.doesNotThrow(() => assertPrivateDir(SYNTHETIC, ROOT, [SYNTHETIC]));
  assert.doesNotThrow(() => assertPrivateDir(path.join(ROOT, "_test/.out/eval-mails"), ROOT), "an ignored directory");
  assert.throws(() => assertPrivateDir(path.join(ROOT, "_test/eval/real-mails"), ROOT), /אינה ב־\.gitignore/);
  assert.throws(() => assertPrivateDir(SYNTHETIC, ROOT), /אינה ב־\.gitignore/, "the examples are allowed only by name");
});

test("the seed list holds every logged failure, each waiting for its mail, and what is known of the expected values", () => {
  const seed = loadManifest(path.join(ROOT, "_test/eval/manifest.seed.json"));
  const ids = seed.cases.map((c) => c.id);
  for (const id of ["custc-po262710-order", "custc-po262710-cancel", "millennium-custj-1814-approval", "tory-quote-outgoing", "custb-potato-plate-die-162331", "filtuna-tamir-mail-12-11", "custr-0154333", "custr-154030", "doron-5067", "delta-galil-1428200", "big-bag-32799", "custe-po26000104", "mm2000-heads-up"]) assert.ok(ids.includes(id), id);
  assert.ok(seed.cases.every((c) => c.fixture === "missing"), "no real mail is in git");
  const doron = seed.cases.find((c) => c.id === "doron-5067")!;
  assert.deepEqual([doron.expected.orderNo, doron.expected.taxId, doron.expected.lines], ["5067", "519000111", [{ itemCode: "1776", qty: 1000, unitPrice: 3.2, due: "2026-11-30" }]]);
  assert.equal(seed.cases.find((c) => c.id === "custe-po26000104")!.expected.lines!.length, 8);
});

test("a mail fixture: a folder with mail.json and its attachments, or an .eml file — the same mail either way", async () => {
  const folder = await loadFixture(SYNTHETIC, "syn-quote-request");
  assert.deepEqual([folder?.from, folder?.subject, folder?.files.length], ["dana@acme-pack.example", "מארז בדוי", 0]);
  assert.equal(await loadFixture(SYNTHETIC, "no-such-mail"), null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "eval-eml-"));
  try {
    const eml = ["Message-ID: <a@acme-pack.example>", "From: Dana <dana@acme-pack.example>", "Subject: order PO-90003", "In-Reply-To: <first@acme-pack.example>", "MIME-Version: 1.0", 'Content-Type: multipart/mixed; boundary="b1"', "", "--b1", "Content-Type: text/plain; charset=utf-8", "", "attached", "--b1", 'Content-Type: application/pdf; name="PO-90003.pdf"', 'Content-Disposition: attachment; filename="PO-90003.pdf"', "Content-Transfer-Encoding: base64", "", Buffer.from("%PDF-1.4 x").toString("base64"), "--b1--", ""].join("\r\n");
    fs.writeFileSync(path.join(dir, "eml-case.eml"), eml);
    const mail = await loadFixture(dir, "eml-case");
    assert.deepEqual([mail?.from, mail?.fromName, mail?.subject, mail?.refs, mail?.files.map((f) => [f.name, f.mime])], ["dana@acme-pack.example", "Dana", "order PO-90003", ["<first@acme-pack.example>"], [["PO-90003.pdf", "application/pdf"]]]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("AI off, on the invented examples: every mail that a fixed rule decides gets its class with no model asked; the two orders are listed as needing AI and are not guessed; the missing mail is not measured", async () => {
  const manifest = loadManifest(path.join(SYNTHETIC, "manifest.json"));
  let asked = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    asked += 1;
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    const { summary, results } = await evaluate(manifest, { dir: SYNTHETIC, ai: false });
    assert.equal(asked, 0, "nothing left the machine");
    assert.deepEqual([summary.cases, summary.measured, summary.missing, summary.byRule], [10, 9, ["syn-not-supplied"], 7]);
    assert.deepEqual(summary.needsAi, ["syn-order-body", "syn-order-forwarded"]);
    assert.deepEqual(summary.errors, []);
    const got = Object.fromEntries(results.map((r) => [r.id, r.gotClass]));
    assert.deepEqual(got, {
      "syn-order-body": "", "syn-order-forwarded": "", "syn-our-po": "supplier_po", "syn-our-delivery-note": "delivery_note", "syn-quote-out": "customer_quote",
      "syn-quote-request": "customer_quote", "syn-graphics-approval": "graphics", "syn-open-orders": "open_orders_report", "syn-recall": "system",
    });
    assert.deepEqual([summary.classAccuracy, summary.decidedAccuracy], [0.778, 1]);
    const orders = summary.classes.find((c) => c.class === "customer_order")!;
    assert.deepEqual([orders.expected, orders.predicted, orders.recall, orders.precision], [2, 0, 0, null]);
    assert.deepEqual([summary.fields.orderNo, summary.fields.qty.total, summary.fields.taxId.total], [{ ok: 0, total: 2, accuracy: 0 }, 2, 0]);
    const table = renderTable(summary, "off");
    assert.match(table, /9 mails measured of 10 \(1 with no fixture yet\)/);
    assert.match(table, /needed AI that was not available: 2/);
    assert.match(table, /syn-order-body: expected customer_order, got \(needs AI\)/);
    // הספים: מתחת — נכשל; בלי ספים — עובר
    assert.deepEqual(belowThresholds(summary, {}), []);
    assert.equal(belowThresholds(summary, { minClass: 0.95, minFields: 0.9, maxMissing: 0 }).length, 3);
    assert.deepEqual(belowThresholds(summary, { minClass: 0.7 }), []);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("AI on (a stand-in model here): the orders are decided by the gate and their fields are read by the same code as the site — order number, item code and quantity are scored against the list", async () => {
  const manifest = loadManifest(path.join(SYNTHETIC, "manifest.json"));
  const realFetch = globalThis.fetch;
  const realKey = process.env.XAI_API_KEY;
  const realAi = process.env.MAIL_AI;
  // המודל המדומה: "הזמנה" כשיש PO- במייל; הקורא לא זמין (גוף המייל נקרא בלי AI)
  const fake: typeof fetch = async (_url, init) => {
    const req = JSON.parse(String(init?.body ?? "{}")) as { messages?: { content?: { type: string; text?: string }[] }[] };
    const texts = (req.messages?.[0]?.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "");
    if (!texts[0]?.startsWith("אתה מסנן")) return new Response("reader not available", { status: 500 });
    const orderNo = texts.slice(1).join("\n").match(/PO-\d+/)?.[0] ?? "";
    const content = JSON.stringify({ isOrder: Boolean(orderNo), reason: "הזמנת רכש מלקוח", customer: "אקמה אריזות בדוי", orderNo, items: [] });
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  process.env.XAI_API_KEY = "test-xai";
  process.env.MAIL_AI = "off";
  setGateFetcher(fake);
  globalThis.fetch = fake;
  try {
    const { summary, results } = await evaluate(manifest, { dir: SYNTHETIC, ai: true, only: ["syn-order-body", "syn-order-forwarded", "syn-quote-request"] });
    assert.deepEqual(results.map((r) => [r.id, r.gotClass, r.byRule]), [["syn-order-body", "customer_order", false], ["syn-order-forwarded", "customer_order", false], ["syn-quote-request", "customer_quote", true]]);
    assert.deepEqual([summary.classAccuracy, summary.needsAi, summary.errors], [1, [], []]);
    const body = results.find((r) => r.id === "syn-order-body")!;
    assert.deepEqual([body.read?.orderNo, body.read?.customer, body.read?.lines.map((l) => [l.itemCode, l.qty])], ["PO-90001", "אקמה אריזות בדוי", [["BOX-1", "3000"]]]);
    assert.deepEqual([summary.fields.orderNo, summary.fields.itemCode, summary.fields.qty, summary.fields.lineCount], [{ ok: 2, total: 2, accuracy: 1 }, { ok: 2, total: 2, accuracy: 1 }, { ok: 2, total: 2, accuracy: 1 }, { ok: 2, total: 2, accuracy: 1 }]);
    assert.equal(summary.fieldAccuracy, 1);
    assert.deepEqual(summary.customers.map((c) => [c.customer, c.mails, c.classOk, c.fieldsOk, c.fieldsTotal]), [["אקמה אריזות בדוי", 3, 3, 8, 8]]);
  } finally {
    setGateFetcher(null);
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = realKey;
    if (realAi === undefined) delete process.env.MAIL_AI;
    else process.env.MAIL_AI = realAi;
  }
});

test("the summary: precision and recall per class, and a mail given the wrong class is listed with why", () => {
  const f = (ok: number, total: number) => ({ orderNo: { ok, total }, taxId: { ok: 0, total: 0 }, lineCount: { ok: 0, total: 0 }, itemCode: { ok: 0, total: 0 }, qty: { ok: 0, total: 0 }, unitPrice: { ok: 0, total: 0 }, due: { ok: 0, total: 0 } });
  const r = (id: string, expectedClass: string, gotClass: string, fields = f(0, 0)): CaseResult => ({ id, customer: "א", expectedClass, gotClass, byRule: true, needsAi: false, error: "", reason: "כלל", read: null, fields, ms: 1 });
  const s = summarize({ version: 1, cases: [] }, [r("a", "customer_order", "customer_order", f(1, 1)), r("b", "customer_order", "graphics", f(0, 1)), r("c", "graphics", "graphics"), r("d", "quote", "customer_order")], []);
  const of = (c: string) => s.classes.find((x) => x.class === c)!;
  assert.deepEqual([of("customer_order").precision, of("customer_order").recall, of("graphics").precision, of("graphics").recall, of("quote").recall], [0.5, 0.5, 0.5, 1, 0]);
  assert.deepEqual([s.classAccuracy, s.fields.orderNo.accuracy], [0.5, 0.5]);
  assert.deepEqual(s.wrong.map((w) => [w.id, w.expected, w.got]), [["b", "customer_order", "graphics"], ["d", "quote", "customer_order"]]);
});
