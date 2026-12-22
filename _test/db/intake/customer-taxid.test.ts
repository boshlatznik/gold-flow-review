// קליטת הזמנות P1-2 (בעלים 18.11, D4): הלקוח לפי הח.פ. שמודפס על המסמך, לא לפי השולח ולא לפי מה שהשער "זיהה".
// בתור הממתינות נמצאו כלקוח: "Frenkel-CD Ltd" (הלוגו של לקוח א), "Gila Bar" (איש קשר), "user20@example.com", "Gold-Letter Ltd".
// המקרים מהביקורת (17–18.11): לקוח ג 519000053, לקוח ב 519000095 (נשלח מ־gmail), לקוח ד 519000129,
// לקוח א 519000061 (PDF עם לוגו Frenkel-CD), ספק כז שמעבירה הזמנה של לקוח י / CUSTJ 519000145.
// הקבצים של הלקוחות לא נמצאים במחשב הזה ולא נכנסים לגיט: הטקסטים כאן נבנו מהעובדות שבביקורת (שם, ח.פ., מספר מסמך),
// לא הועתקו מהמסמכים. מול ה־PDF האמיתיים צריך לוודא את הניסוח של שורת הח.פ. בכל פורמט.
import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { mailOrders } from "@/lib/mes/mail/gmail.server";
import { resolveCustomer, taxIdFromDocument } from "@/lib/mes/mail/customer-resolve.server";
import { readOrderEvents, type ReadEvent } from "@/lib/mes/order-read.server";
import { pullPurchaseOrder, type PulledOrder } from "@/lib/mes/po-read";
import { documentTaxIds, issuerTaxId, labeledTaxIds, normTaxId, soleTaxId } from "@/lib/mes/rules/tax-id";

const CUSTC = 'לקוח ג בע"מ';
const CUSTB = 'לקוח ב בע"מ';
const CUSTD = 'לקוח ד בע"מ';
const CUSTA = 'לקוח א בע"מ';
const CUSTJ = "לקוח י";
const MILL = 'ספק כז בע"מ';

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

/** מפעל עם חמשת הלקוחות מהביקורת (ח.פ. בכרטיס), ועוד ספק כז — לקוח בעצמו, שמעביר הזמנות של אחרים */
async function plant() {
  const uid = `tx-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const plantId = must(await api.bootstrap({ plantName: "מפעל לקוח לפי ח.פ." })).plantId;
  const cards: [string, string, string][] = [
    [CUSTC, "519000053", ""],
    [CUSTB, "519000095", ""],
    // בכרטיס הח.פ. כתוב עם מקפים — אותו מספר
    [CUSTD, "51-476048-7", ""],
    [CUSTA, "519000061", ""],
    [CUSTJ, "519000145", ""],
    [MILL, "", "user155@example.com"],
  ];
  for (const [name, tax, email] of cards) {
    await raw(`insert into customers (id, plant_id, name, tax_id, email) values ($1, $2, $3, $4, $5)`, [crypto.randomUUID(), plantId, name, tax, email]);
  }
  return plantId;
}

/** xAI מזויף: קריאת הקובץ בזרימה מחזירה את התשובה; כל בקשה אחרת (רשם החברות, מיון הערות) — לא זמינה */
async function withAi<T>(reply: Record<string, unknown> | null, fn: () => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch;
  const realKey = process.env.XAI_API_KEY;
  const text = JSON.stringify(reply ?? {});
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const streaming = String(url).includes("api.x.ai") && String(init?.body ?? "").includes('"stream":true');
    if (!reply || !streaming) return new Response("{}", { status: 503 });
    const enc = new TextEncoder();
    return new Response(
      new ReadableStream<Uint8Array>({
        start(c) {
          for (let i = 0; i < text.length; i += 60) c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text.slice(i, i + 60) } }] })}\n\n`));
          c.enqueue(enc.encode("data: [DONE]\n\n"));
          c.close();
        },
      }),
      { status: 200 },
    );
  }) as typeof fetch;
  process.env.XAI_API_KEY = "test-key";
  try {
    return await fn();
  } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = realKey;
  }
}

/** PDF עם שכבת טקסט (אותיות לטיניות — בלי להטמיע גופן עברי) */
async function pdfOf(lines: string[]): Promise<Buffer> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  lines.forEach((line, i) => page.drawText(line, { x: 50, y: 790 - i * 22, size: 11, font }));
  return Buffer.from(await doc.save());
}

async function readFile(plantId: string, file: { bytes: Buffer; mime: string; name: string }, reply: Record<string, unknown>): Promise<PulledOrder> {
  const events: ReadEvent[] = [];
  await withAi(reply, () => readOrderEvents(plantId, file, (e) => events.push(e), new AbortController().signal));
  const done = events.find((e) => e.type === "done");
  assert.ok(done && done.type === "done", JSON.stringify(events.filter((e) => e.type !== "partial" && e.type !== "wait")));
  return done.pulled;
}

const gate = (customer: string) => ({ isOrder: true, reason: "הזמנה", customer, orderNo: "", items: [], by: "xai" as const });

test("tax ids on a document: only numbers next to a label, in printed order (issuer first); never ours, never the supplier's; בע\"מ and מע\"מ are not labels", () => {
  const custc = [CUSTC, "ח.פ. 519000053   טל: 08-5550014", "הזמנת רכש מספר PO263046", 'לכבוד: אות הזהב תעשיות בע"מ', "ח.פ. ספק: 519000038"].join("\n");
  assert.deepEqual(labeledTaxIds(custc), ["519000053"]);
  assert.equal(issuerTaxId(custc), "519000053");
  // כתיב עם מקפים, ע.מ / עוסק מורשה, והמספר לפני התווית
  assert.deepEqual(labeledTaxIds("ע.מ: 51-476048-7"), ["519000129"]);
  assert.deepEqual(labeledTaxIds("עוסק מורשה 519000095"), ["519000095"]);
  assert.deepEqual(labeledTaxIds('ח"פ 519000061'), ["519000061"]);
  assert.deepEqual(labeledTaxIds("519000061 ח.פ"), ["519000061"]);
  assert.deepEqual(labeledTaxIds("שותפות מספר 519000145"), ["519000145"]);
  assert.deepEqual(labeledTaxIds("Company No. 519000061"), ["519000061"]);
  assert.deepEqual(labeledTaxIds("P.C. 519000061"), ["519000061"]);
  // 8 ספרות: האפס המוביל נשמט (עוסק מורשה של לקוח יג)
  assert.deepEqual(labeledTaxIds("עוסק מורשה: 52761863"), ["519000079"]);
  assert.equal(normTaxId("52761863"), "519000079");
  // אנחנו, ספרת ביקורת שגויה, ומספר הספק — לא
  assert.deepEqual(labeledTaxIds("ח.פ. 519000038"), []);
  assert.deepEqual(labeledTaxIds("ח.פ. 511155773"), []);
  assert.deepEqual(labeledTaxIds("ח.פ. ספק: 519000053"), []);
  // בע"מ לפני מספר אינו "ע.מ", וגם לא מע"מ; טלפון בלי תווית אינו ח.פ. שליד תווית
  assert.deepEqual(labeledTaxIds('לקוח א בע"מ 519000061'), []);
  assert.deepEqual(labeledTaxIds('סה"כ מע"מ 519000061'), []);
  assert.deepEqual(documentTaxIds('לקוח א בע"מ 519000061'), { labeled: [], loose: ["519000061"] });
  // כמה מספרים: לפי סדר ההדפסה, פעם אחת כל אחד
  assert.deepEqual(labeledTaxIds("ח.פ. 519000145\nלקוח: ח.פ. 519000053\nח.פ. 519000145"), ["519000145", "519000053"]);
  assert.deepEqual(documentTaxIds(["ח.פ. 519000145", "טלפון 045550015 ומספר 519000053"]).labeled, ["519000145"]);
});

test("Custa: a PDF with the Frenkel-CD letterhead and ח.פ. 519000061 opens as the card's customer — not as the logo name the reader gave", async () => {
  const plantId = await plant();
  const bytes = await pdfOf(["Frenkel-CD Ltd.", "P.C. 519000061", "Purchase order 660391 for Gold Letter Packaging", "Item 109547-2609#12 qty 2,757 price 0.77", "Total 2,122.89 ILS before VAT"]);
  // הקורא נתן את שם הלוגו ולא מילא ח.פ.
  const pulled = await readFile(plantId, { bytes, mime: "application/pdf", name: "PO_NUMBER _ 660391.PDF" }, {
    customer: "Frenkel-CD Ltd",
    taxId: "",
    orderNo: "660391",
    lines: [{ itemCode: "109547-2609#12", productName: "קרטון", details: "", qty: "2757", unitPrice: "0.77", lineTotal: "2122.89" }],
    text: "",
  });
  assert.equal(pulled.customer, CUSTA);
  assert.equal(pulled.taxId, "519000061");
  assert.equal(pulled.orderNo, "660391");
});

test("Michlei Zahav: a scanned NextERP order where the reader took the contact person as the customer — the ח.פ. in the text it read decides", async () => {
  const plantId = await plant();
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
  const pulled = await readFile(plantId, { bytes: png, mime: "image/png", name: "73-051335.png" }, {
    customer: "Gila Bar",
    taxId: "",
    orderNo: "73/051335",
    lines: [{ itemCode: "0000023472", productName: "מגש", details: "362X278X30", qty: "4000", unitPrice: "1.2", lineTotal: "4800" }],
    text: ["לקוח ד", "ח.פ. 519000129", "הזמנת יצור מספק No 73/051335", "לכבוד: אות הזהב   ח.פ. 519000038", "איש קשר: Gila Bar"].join("\n"),
  });
  assert.equal(pulled.customer, CUSTD);
  assert.equal(pulled.taxId, "519000129");
});

test("Custj / CUSTJ forwarded by Supplierq: the customer is the company on the PO (519000145), not the forwarder — with a file and in the mail body", async () => {
  const plantId = await plant();
  const mail = { subject: "FW: רכישה 2082", from: "user155@example.com" };
  // עם קובץ: ספק כז (לקוח בעצמו, המייל שלו בכרטיס) העביר PDF של CUSTJ
  const bytes = await pdfOf(["CUSTJ", "Dfus Custj - Kibbutz Custj", "Partnership Reg. No. 519000145", "Purchase 2082 to Gold Letter", "Linked order 2106496", "1 carton box 5,000 units 1.10"]);
  const reply = { customer: "CUSTJ", taxId: "", orderNo: "2082", lines: [{ itemCode: "BX-1", productName: "קופסה", details: "", qty: "5000", unitPrice: "1.1", lineTotal: "5500" }], text: "" };
  const drafts = await withAi(reply, () => mailOrders(plantId, [{ name: "purchase_2082.pdf", contentType: "application/pdf", content: bytes }], { ...mail, body: "מצ\"ב הזמנה" }, gate(MILL)));
  assert.equal(drafts.length, 1);
  assert.equal(drafts[0]!.error, "");
  assert.equal(drafts[0]!.order?.customer, CUSTJ);
  assert.equal(drafts[0]!.order?.taxId, "519000145");
  // בלי קובץ: ההזמנה בגוף המייל המועבר. בלי הח.פ. הלקוח היה השולח (ספק כז)
  const body = ["מאת: Purchasing <user156@example.com>", "נושא: רכישה 2082", "לקוח י", "שותפות מספר 519000145", 'מק"ט: BX-1 כמות: 5,000'].join("\n");
  const fromBody = await withAi(null, () => mailOrders(plantId, [], { ...mail, body }, gate(MILL)));
  assert.equal(fromBody[0]!.order?.customer, CUSTJ);
  assert.equal(fromBody[0]!.order?.taxId, "519000145");
});

test("mail without a file: Custb from gmail and Custc forwarded by the office open as the card with the ח.פ. in the body — not as the address or as us", async () => {
  const plantId = await plant();
  // לקוח ב: נשלח מ־gmail, והשער "זיהה" את הכתובת כלקוח
  const custbBody = ["הזמנת טובין מספר 5375", "לקוח ב", "ח.פ. 519000095", 'מק"ט: BOX1640 כמות: 8,600'].join("\n");
  const custb = await withAi(null, () => mailOrders(plantId, [], { subject: "הזמנת טובין:5375 - אות הזהב", from: "user20@example.com", body: custbBody }, gate("user20@example.com")));
  assert.equal(custb[0]!.order?.customer, CUSTB);
  assert.equal(custb[0]!.order?.taxId, "519000095");
  // לקוח ג: בלי PDF, הועבר מאיש ה־IT לשעבר, והשער "זיהה" אותנו
  const custcBody = ["מאת: Purchasing <user157@example.com>", "הזמנת רכש מספר PO262946", "ע.מ. 519000053", 'מק"ט: 70012 כמות: 2,688'].join("\n");
  const custc = await withAi(null, () => mailOrders(plantId, [], { subject: "FW: הזמנת רכש PO262946", from: "user46@example.com", body: custcBody }, gate("Gold-Letter Ltd")));
  assert.equal(custc[0]!.order?.customer, CUSTC);
  // בלי ח.פ. ובלי שולח מוכר: אנחנו וכתובת מייל אינם לקוח — נשאר ריק למילוי ידני
  const plain = { subject: "הזמנה 5327", from: "someone@unknown-sender.test", body: "שלום, נא לספק 2 משטחים\nבברכה" };
  const us = await withAi(null, () => mailOrders(plantId, [], plain, gate("Gold-Letter Ltd")));
  assert.equal(us[0]!.order?.customer ?? "", "");
  const address = await withAi(null, () => mailOrders(plantId, [], plain, gate("user20@example.com")));
  assert.equal(address[0]!.order?.customer ?? "", "");
  // שם מהשער של לקוח קיים בכתיב אחר — השם שבכרטיס
  const spelled = await withAi(null, () => mailOrders(plantId, [], plain, gate("לקוח ג")));
  assert.equal(spelled[0]!.order?.customer, CUSTC);
});

test("fallback order without a ח.פ.: the sender's domain on the suppliers-and-customers list (original sender first), then the name; a supplier-only sender is not a customer", async () => {
  const plantId = await plant();
  const { loadPartners } = await import("@/lib/mes/mail/partners.server");
  // הרשימה נבנית מהכרטיסים; הדומיין של לקוח ג נלמד שם (אין מייל בכרטיס)
  await loadPartners(plantId);
  await raw(`update partners set domains = 'custc-example.co.il' where plant_id = $1 and customer_name = $2`, [plantId, CUSTC]);
  await raw(`insert into partners (id, plant_id, name, role, domains, decided_by) values ($1, $2, 'ספק נייר בע"מ', 'supplier', 'paper-supplier.test', 'manager')`, [crypto.randomUUID(), plantId]);
  assert.deepEqual(await resolveCustomer(plantId, { sender: "user136@example.com" }), { name: CUSTC, taxId: "519000053", by: "sender" });
  // מייל מועבר: השולח המקורי קודם למי שהעביר, וכתובת שלנו לא מזהה לקוח
  assert.equal((await resolveCustomer(plantId, { sender: "user155@example.com", forwardedSenders: ["user136@example.com"] })).name, CUSTC);
  assert.equal((await resolveCustomer(plantId, { sender: "user46@example.com" })).name, "");
  assert.equal((await resolveCustomer(plantId, { sender: "sales@paper-supplier.test" })).name, "");
  // ח.פ. קודם לשולח, והשם אחרון
  assert.deepEqual(await resolveCustomer(plantId, { texts: ["שותפות מספר 519000145"], sender: "user136@example.com", name: CUSTB }), { name: CUSTJ, taxId: "519000145", by: "taxId" });
  assert.equal((await resolveCustomer(plantId, { name: "לקוח ב" })).by, "name");
  assert.equal((await resolveCustomer(plantId, { name: "Gold-Letter Ltd" })).name, "");
  // דרך הקליטה: מייל בלי קובץ ובלי ח.פ., מהדומיין שברשימה
  const draft = await withAi(null, () => mailOrders(plantId, [], { subject: "הזמנה חדשה", from: "user136@example.com", body: 'נא לספק\nמק"ט: 70012 כמות: 2,000' }, gate("")));
  assert.equal(draft[0]!.order?.customer, CUSTC);
});

test("the ח.פ. taken from the document text: a known card wins; a new issuer stays a new customer; nothing known — only a single labelled number", async () => {
  const plantId = await plant();
  const base = pullPurchaseOrder("");
  // הקורא לא מילא: הח.פ. של לקוח קיים שבמסמך — גם כשהוא לא ליד תווית
  assert.equal((await taxIdFromDocument(plantId, base, "Frenkel-CD\nח.פ. 519000061")).taxId, "519000061");
  assert.equal((await taxIdFromDocument(plantId, base, 'לקוח א בע"מ 519000061')).taxId, "519000061");
  // הקורא מילא ח.פ. של לקוח קיים: נשאר, גם כשבמסמך מודפס עוד לקוח
  assert.equal((await taxIdFromDocument(plantId, { ...base, taxId: "519000053" }, "ח.פ. 519000061")).taxId, "519000053");
  // מנפיק חדש (ראשון במסמך, לא בכרטיסים) נשאר — לא הלקוח של הח.פ. הבא בעמוד
  const fresh = "ח.פ. 519000103\nלקוח קצה: ח.פ. 519000053";
  assert.equal((await taxIdFromDocument(plantId, { ...base, taxId: "519000103" }, fresh)).taxId, "519000103");
  // אין לקוח קיים: המספר היחיד שליד תווית (רשם החברות ישלים); הח.פ. שלנו לא נחשב. שני מספרים לא מוכרים — לא מנחשים
  assert.equal((await taxIdFromDocument(plantId, { ...base, taxId: "519000038" }, "ח.פ. 519000038\nח.פ. 519000103")).taxId, "519000103");
  assert.equal((await taxIdFromDocument(plantId, base, "ח.פ. 519000103\nח.פ. 519000087")).taxId, "");
  assert.equal(soleTaxId("ח.פ. 519000103\nלכבוד אות הזהב ח.פ. 519000038"), "519000103");
  assert.equal(soleTaxId("ח.פ. 519000103\nח.פ. 519000087"), "");
  assert.equal((await taxIdFromDocument(plantId, base, "טלפון 045550015")).taxId, "");
  // "לקוח" שהוא כתובת מייל: הכרטיס עם אותה כתובת, אחרת ריק
  assert.equal((await taxIdFromDocument(plantId, { ...base, customer: "user155@example.com" }, "")).customer, MILL);
  assert.equal((await taxIdFromDocument(plantId, { ...base, customer: "user20@example.com" }, "")).customer, "");
  // הזמנה מחו״ל: בלי ח.פ. ישראלי
  assert.equal((await taxIdFromDocument(plantId, { ...base, foreign: true }, "ח.פ. 519000061")).taxId, "");
});
