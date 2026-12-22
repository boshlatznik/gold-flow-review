// קריאת הזמנה מהמייל: PDF סרוק נקרא מהתמונה (לא משכבת הטקסט השבורה של הסורק), והוראות גוף המייל נכנסות להזמנה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { deflateSync } from "node:zlib";
import { mailInstructions } from "@/lib/mes/scan-read";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { pdfScanImages } from "@/lib/mes/pdf-images";
import { completeOrder, orderFromFile, withMailInstructions } from "@/lib/mes/mail/ingest";

/**
 * PDF אמיתי כמו של סורק: עמוד עם תמונה אפורה (Flate, לא JPEG) בגודל העמוד, ושכבת טקסט שבורה מעליה.
 * side: צלע התמונה בפיקסלים (קטנה = לוגו, לא סריקה)
 */
function scannedPdf(side = 1000, layer = "custbtasiyot"): Buffer {
  const pixels = Buffer.alloc(side * side, 200);
  for (let i = 0; i < side * side; i += 7) pixels[i] = 20;
  const image = deflateSync(pixels);
  const text = `BT /F1 12 Tf 50 750 Td (${layer}) Tj ET`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Im1 4 0 R >> /Font << /F1 6 0 R >> >> /Contents 5 0 R >>",
    null, // התמונה (stream בינארי)
    null, // התוכן
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const content = `q 595 0 0 842 0 0 cm /Im1 Do Q ${text}`;
  const parts: Buffer[] = [Buffer.from("%PDF-1.4\n")];
  const offsets: number[] = [];
  let at = parts[0]!.length;
  const push = (b: Buffer) => {
    parts.push(b);
    at += b.length;
  };
  objects.forEach((obj, i) => {
    offsets.push(at);
    const n = i + 1;
    if (n === 4) {
      push(Buffer.from(`4 0 obj << /Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${image.length} >>\nstream\n`));
      push(image);
      push(Buffer.from("\nendstream endobj\n"));
    } else if (n === 5) {
      push(Buffer.from(`5 0 obj << /Length ${content.length} >>\nstream\n${content}\nendstream endobj\n`));
    } else push(Buffer.from(`${n} 0 obj ${obj} endobj\n`));
  });
  const xref = at;
  push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`));
  return Buffer.concat(parts);
}

test("mail body instructions: a forwarded mail keeps the customer's original text; headers, links, quoted lines and our own signature are dropped", () => {
  const body = [
    "אבי שלום,",
    "מאשר קבלת הזמנת טובין:5327 - לצורך אספקת נייר לדפוס עמנואל",
    "בברכה,",
    "איש ה־IT לשעבר קינן",
    "אות הזהב תעשיית אריזות ודפוס בע\"מ",
    "דרך דגניה 20, אזור התעשייה הצפוני נתניה",
    "http://www.plant.example",
    "[cid:bdcd82df-0947]",
    "________________________________",
    "מאת: user20@example.com",
    "נשלח: יום רביעי, 7 באוקטובר 2026",
    "נושא: הזמנת טובין:5327",
    "מצורפת הזמנה. נא לארוז 500 יח' בקרטון ולסמן כל קרטון במק\"ט.",
    "אספקה עד 12:00 בלבד.",
    "> הזמנה קודמת",
  ].join("\n");
  const out = mailInstructions(body);
  assert.match(out, /אספקת נייר לדפוס עמנואל/, "the forwarding note is kept");
  assert.match(out, /לארוז 500 יח/, "the customer's original instruction after the headers is kept");
  assert.match(out, /אספקה עד 12:00/);
  assert.ok(!/מאת:|נשלח:|נושא:/.test(out), "headers dropped");
  assert.ok(!out.includes("דגניה") && !out.includes("אות הזהב") && !out.includes("http"), "our signature and links dropped");
  assert.ok(!out.includes("הזמנה קודמת"), "quoted (>) lines dropped");
  assert.equal(mailInstructions("תודה"), "");
});

test("order number from the mail subject: 'הזמנת טובין:5327'", async () => {
  const { orderNumbers } = await import("@/lib/mes/mail/classify");
  assert.deepEqual(orderNumbers("FW: הזמנת טובין:5327 - מגש 4 רולים"), ["5327"]);
});

test("scanned PDF = a page-size image in any encoding (not only JPEG), decoded to PNG; a small image is not a scan", async () => {
  const pdf = scannedPdf();
  const pages = await pdfScanImages(new Uint8Array(pdf));
  assert.equal(pages.length, 1);
  assert.deepEqual([...pages[0]!.subarray(0, 4)], [0x89, 0x50, 0x4e, 0x47], "a PNG");
  assert.equal((await pdfScanImages(new Uint8Array(scannedPdf(300)))).length, 0);
});

test("mail uses the order screen's file rules: a scan without readable text is read from the page image, plus the email's instructions", async () => {
  const uid = `mr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = (await api.bootstrap({ plantName: "מפעל קריאה" })) as any;
  const plantId = p.data.plantId as string;
  const prevKey = process.env.XAI_API_KEY;
  const prevFetch = globalThis.fetch;
  process.env.XAI_API_KEY = "test-key";
  let sent = "";
  globalThis.fetch = (async (_url: unknown, init?: { body?: string }) => {
    sent += String(init?.body ?? "");
    // מיון ההוראות לתחנות (note-ai) — אותו xAI, תשובה אחרת
    if (String(init?.body ?? "").includes("sort Hebrew print-plant order remarks")) {
      const notes = { notes: [{ centerId: "pack", text: "לארוז 500 יח' בקרטון ולסמן כל קרטון" }, { centerId: "ship", text: "אספקה עד 12:00" }] };
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(notes) } }] }), { status: 200, headers: { "content-type": "application/json" } });
    }
    const answer = {
      customer: "לקוח ב בע\"מ",
      address: "דבורה ברטונוב 7",
      city: "חולון",
      orderNo: "5327",
      notes: "לארוז 500 יח' בקרטון",
      lines: [{ itemCode: "AG-100", productName: "", description: "קופסה 315 גר'", details: "הדפסה 4 צבעים", qty: "2500", unitPrice: "", lineTotal: "" }],
      text: "",
    };
    // הקורא של מסך פתיחת ההזמנה (שגם המייל משתמש בו) קורא בזרימה
    if (String(init?.body ?? "").includes('"stream":true')) {
      const enc = new TextEncoder();
      const text = JSON.stringify(answer);
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`));
            controller.enqueue(enc.encode("data: [DONE]\n\n"));
            controller.close();
          },
        }),
        { status: 200 },
      );
    }
    return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    // שכבת טקסט ארוכה של סורק, שנראית כמו "לקוח" אבל בלי שורות הזמנה — לא נחשבת הצלחה
    const order = await withMailInstructions(await orderFromFile(plantId, scannedPdf(1000, "custbtasiyot a.g. baam devora bartonov 7 holon 5847016 tel 03-5555555 order"), "application/pdf", "Scanned Document.pdf"), "שלום,\nנא לארוז 500 יח' בקרטון ולסמן כל קרטון.\nאספקה עד 12:00.\nתודה");
    assert.equal(order.customer, "לקוח ב בע\"מ", "the name as printed, with its spaces");
    assert.equal(order.city, "חולון");
    assert.equal(order.lines[0]!.itemCode, "AG-100");
    assert.match(order.lines[0]!.details, /הדפסה 4 צבעים/);
    assert.match(sent, /data:image\/png;base64/, "the decoded page image was sent to the reader");
    assert.match(order.notes, /מגוף המייל:[\s\S]*לסמן כל קרטון/, "the email's text is kept in the order notes");
    // xAI מיין את הוראות גוף המייל לתחנות — הן ממלאות את התחנות בטיוטה
    assert.deepEqual(order.stationNotes, [
      { centerId: "pack", text: "לארוז 500 יח' בקרטון ולסמן כל קרטון" },
      { centerId: "ship", text: "אספקה עד 12:00" },
    ]);
    assert.ok(!sent.includes("custbtasiyot"), "the scanner's text layer was not used");
  } finally {
    globalThis.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = prevKey;
  }
});

test("a forwarded mail: the 'מאת:' header line is not the customer — the customer comes from the original sender's address or domain (לקוח ד)", async () => {
  const uid = `mz-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = (await api.bootstrap({ plantName: "מפעל מייל מועבר" })) as { ok: true; data: { plantId: string } };
  const r = await api.saveCustomer({ name: "לקוח ד בע\"מ", email: "user31@example.com" });
  assert.ok(r.ok, JSON.stringify(r));
  const body = "________________________________\nמאת: Michal Attias <user17@example.com>\nנשלח: יום שני\nנושא: הזמנה\n\nמצורפות הזמנות D73050525, D73050580";
  const order = { customer: "מאת: Michal Attias <user17@example.com>", orderNo: "D73050525", lines: [], notes: "", foreign: false } as never;
  const out = await completeOrder(p.data.plantId, order, { orderNos: [] }, { from: "user18@example.com", body });
  assert.equal(out?.customer, "לקוח ד בע\"מ", "by the forwarded sender's domain, not the header line");
  // בלי לקוח מתאים: ריק לעריכה — לא שורת הכותרת
  const none = await completeOrder(p.data.plantId, { customer: "From: someone <a@unknown.example>", orderNo: "X1", lines: [], notes: "", foreign: false } as never, { orderNos: [] }, { from: "user18@example.com", body: "hi" });
  assert.equal(none?.customer, "");
  // הקריאה החזירה רק את הדומיין — גם הוא לא שם לקוח; לפיו נמצא הלקוח
  const byDomain = await completeOrder(p.data.plantId, { customer: "custd.co.il", orderNo: "D73050525", lines: [], notes: "", foreign: false } as never, { orderNos: [] }, { from: "user18@example.com", body: "hi" });
  assert.equal(byDomain?.customer, "לקוח ד בע\"מ");
});
