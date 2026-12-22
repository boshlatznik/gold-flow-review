// קליטת הזמנות P2: קריאת ה־AI (סריקה / צילום / גוף מייל) מחזירה את הרשימה המלאה — תאריך אספקה לכל שורה (בעלים D1),
// יחידת הכמות ובסיס המחיר (לקוח ג: כמות באלף, מחיר ל־1,000), סה״כ השורה, ברקוד, מק״ט שני, מטבע / חו״ל ומקום אספקה.
// מה שהמודל מחזיר הוא טקסט לא מהימן: יחידה רק מהרשימה הסגורה, ח.פ. רק כשהוא תקין ולא שלנו, מטבע רק מהרשימה של המערכת.
// אין כאן מודל אמיתי: התשובות נבנו מהעובדות שבביקורת (17–18.11). האם המודל באמת מחזיר את השדות על סריקות אמיתיות — לא נבדק.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { checkTotals } from "@/lib/mes/il-order";
import { readOrderEvents, type ReadEvent } from "@/lib/mes/order-read.server";
import type { PulledOrder } from "@/lib/mes/po-read";
import { lineFactor, totalsCheck, withTotalsCheck } from "@/lib/mes/rules/po-totals";
import { applyScan, orderPrompt, UNIT_BASIS_NOTE } from "@/lib/mes/scan-read";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const scan = (answer: Record<string, unknown>): PulledOrder => {
  const got = applyScan(JSON.stringify(answer));
  assert.ok(got, "the answer was read");
  return got;
};

/** xAI מזויף (כמו ב־customer-taxid.test.ts): קריאת הקובץ בזרימה מחזירה את התשובה; כל בקשה אחרת — לא זמינה */
async function withAi<T>(reply: Record<string, unknown>, fn: () => Promise<T>): Promise<T> {
  const realFetch = globalThis.fetch;
  const realKey = process.env.XAI_API_KEY;
  const text = JSON.stringify(reply);
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    const streaming = String(url).includes("api.x.ai") && String(init?.body ?? "").includes('"stream":true');
    if (!streaming) return new Response("{}", { status: 503 });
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

/** סריקה (תמונה): אין שכבת טקסט, ולכן הכל מגיע מהתשובה של המודל */
async function readScan(plantId: string, name: string, reply: Record<string, unknown>): Promise<PulledOrder> {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
  const events: ReadEvent[] = [];
  await withAi(reply, () => readOrderEvents(plantId, { bytes: png, mime: "image/png", name }, (e) => events.push(e), new AbortController().signal));
  const done = events.find((e) => e.type === "done");
  assert.ok(done && done.type === "done", JSON.stringify(events.filter((e) => e.type !== "partial" && e.type !== "wait")));
  return done.pulled;
}

async function plant(name: string, cards: [string, string][] = []) {
  const uid = `af-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const plantId = must(await api.bootstrap({ plantName: name })).plantId;
  for (const [card, tax] of cards) await raw(`insert into customers (id, plant_id, name, tax_id) values ($1, $2, $3, $4)`, [crypto.randomUUID(), plantId, card, tax]);
  return plantId;
}

const line = (over: Record<string, unknown>) => ({ itemCode: "", productName: "", description: "", details: "", qty: "", unitPrice: "", lineTotal: "", ...over });

test("MES 26-616165: every line keeps its own delivery date (owner D1) — as the model answers it, or day/month/year as printed; the header date is only the first line's, never the order's date", () => {
  const order = scan({
    customer: "MES Medical",
    taxId: "519000103",
    orderNo: "26-616165",
    openedOn: "2026-11-12",
    lines: [
      line({ itemCode: "BOX-A", productName: "Box", qty: "5000", unitPrice: "1.1", due: "2027-01-01" }),
      // כמו שמודפס במסמך: יום/חודש/שנה
      line({ itemCode: "BOX-B", productName: "Box", qty: "5000", unitPrice: "1.1", due: "1/7/2027" }),
      line({ itemCode: "BOX-C", productName: "Box", qty: "5000", unitPrice: "1.1", due: "01.03.27" }),
      line({ itemCode: "BOX-D", productName: "Box", qty: "100", unitPrice: "1.1", due: "YYYY-MM-DD" }),
    ],
  });
  assert.deepEqual(order.lines.map((l) => l.due), ["2027-01-01", "2027-07-01", "2027-03-01", ""]);
  assert.equal(order.dueDate, "2027-01-01", "the first line that has a date, as in the text reader");
  assert.equal(order.openedOn, "2026-11-12");
  // תאריך אספקה שמודפס בראש המסמך (בטקסט שהמודל קרא) נשאר תאריך הראש
  const headed = scan({ customer: "לקוח", orderNo: "77", lines: [line({ itemCode: "A", qty: "10", due: "2027-02-01" })], text: "הזמנת רכש מספר 77\nתאריך אספקה 15/01/27" });
  assert.equal(headed.dueDate, "2027-01-15");
  assert.equal(headed.lines[0]!.due, "2027-02-01");
});

test("Michlei Zahav 73/051335, a scanned NextERP order read by the AI: all four lines are due 02/12/26 → 2026-12-02, with the dimensions and '40 in a bundle' from the table's own columns, and the customer from the company ID", async () => {
  const plantId = await plant("מפעל שדות AI", [['לקוח ד בע"מ', "519000129"]]);
  const row = (code: string, l: number, w: number, h: number) =>
    line({ itemCode: code, productName: "מגש אירוח", details: "DP-320 גב לבן", qty: "4000", unitPrice: "1.2", lineTotal: "4800.00", due: "02/12/26", spec: `אורך: ${l} | רוחב: ${w} | גובה: ${h} | בחבילה/באריזה: 40` });
  const pulled = await readScan(plantId, "73-051335.png", {
    docType: "customer_order",
    customer: "Gila Bar",
    taxId: "519000129",
    orderNo: "73/051335",
    openedOn: "2026-11-15",
    subtotal: "19200.00",
    lines: [row("52247", 362, 278, 30), row("52248", 365, 281, 12), row("52249", 300, 200, 30), row("52250", 303, 203, 12)],
    text: "",
  });
  assert.equal(pulled.customer, 'לקוח ד בע"מ');
  assert.deepEqual(pulled.lines.map((l) => l.due), ["2026-12-02", "2026-12-02", "2026-12-02", "2026-12-02"]);
  assert.equal(pulled.dueDate, "2026-12-02");
  assert.deepEqual([pulled.lines[0]!.spec?.lengthMm, pulled.lines[0]!.spec?.widthMm, pulled.lines[0]!.spec?.heightMm, pulled.lines[0]!.spec?.packUnits], ["362", "278", "30", "40"]);
  assert.equal(pulled.lines[0]!.lineTotal, "4800.00", "the line total as printed stays on the line");
  assert.equal(pulled.totalsCheck?.ok, true);
  assert.equal(pulled.readBy?.source, "ai");
  assert.equal(pulled.readBy?.confidence, 1, "from the checks — the answer carries no confidence of its own");
});

test("Custc-style answer: a product line counted in thousands at a price per 1,000 and a service line in sheets — the unit and the price basis land on the lines, numbers stay as printed, and the sums are not flagged", () => {
  const order = scan({
    customer: 'לקוח ג בע"מ',
    taxId: "519000053",
    orderNo: "PO263046",
    subtotal: "1950.00",
    lines: [
      line({ itemCode: "DK-5512", productName: "קרטון מודפס", qty: "2.5", unitPrice: "780", lineTotal: "1950.00", unit: "thousand", priceUnit: "1000", due: "18/11/26" }),
      line({ itemCode: "70012", productName: "הדפסה 70*100", qty: "2500", unit: "sheets" }),
    ],
  });
  assert.deepEqual(order.lines.map((l) => [l.qty, l.unitPrice, l.unit, l.priceUnit, l.lineTotal]), [["2.5", "780", "thousand", 1000, "1950.00"], ["2500", "", "sheets", undefined, undefined]]);
  assert.equal(order.lines[0]!.due, "2026-11-18");
  // בדיקת השורה: 2.5 אלף × 780 לאלף = 1,950 — אין הערת סכום; יש הערה שהשורה באלפים
  assert.deepEqual(order.layoutNotes?.filter((n) => !n.startsWith(UNIT_BASIS_NOTE)), []);
  assert.equal(order.layoutNotes?.filter((n) => n.startsWith(UNIT_BASIS_NOTE)).length, 1);
  // שורת השירות בלי מחיר: הסכום חלקי ולא נבדק — ולא מסומן
  const checked = withTotalsCheck(order);
  assert.equal(checked.totalsCheck?.ok, true);
  assert.equal(checked.layoutNotes?.some((n) => n.startsWith("סכום השורות")), false);

  // בלי שורת השירות: הסכום נבדק לפי מה שהמודל אמר על השורה, ותואם
  const product = { ...order.lines[0]! };
  const fits = totalsCheck([product], { subtotal: 1950 });
  // 2.5 אלף × 780 לאלף: הכמות כפול המחיר כמו שהם הוא כבר הסכום — אין המרה
  assert.deepEqual([fits.ok, fits.linesTotal, fits.perThousand, fits.skipped], [true, 1950, undefined, ""]);
  // אותה שורה כשהכמות ביחידות והמחיר ל־1,000, וכשהכמות באלפים והמחיר ליחידה: תואם רק אחרי המרה, והטופס יודע (perThousand)
  const inUnits = totalsCheck([{ ...product, qty: "2500", unit: undefined }], { subtotal: 1950 });
  assert.deepEqual([inUnits.ok, inUnits.linesTotal, inUnits.perThousand], [true, 1950, true]);
  const perUnit = totalsCheck([{ ...product, unitPrice: "0.78", priceUnit: undefined }], { subtotal: 1950 });
  assert.deepEqual([perUnit.ok, perUnit.linesTotal, perUnit.perThousand], [true, 1950, true]);
  assert.deepEqual([lineFactor({ unit: "thousand", priceUnit: 1000 }), lineFactor({ unit: "thousand" }), lineFactor({ priceUnit: 1000 }), lineFactor({})], [1, 1000, 0.001, 1]);
});

test("a stated price basis is used, not guessed from the sum: with it, a total 1,000 times off is a gap (without it, a document that says 'אלף' excuses exactly that), and the per-line check uses it too", () => {
  const stated = [{ itemCode: "DK-1", qty: "2500", unitPrice: "780", priceUnit: 1000 as const }];
  const off = totalsCheck(stated, { subtotal: 1_950_000, perThousand: true });
  assert.equal(off.ok, false, "1,950 against 1,950,000 is not explained by the stated basis");
  assert.equal(off.linesTotal, 1950);
  // בלי מה שהמודל אמר: המסמך אומר "אלף", והכלל הקיים מקבל סכום שיוצא פי 1,000 (לא השתנה)
  assert.equal(totalsCheck([{ itemCode: "DK-1", qty: "2500", unitPrice: "780" }], { subtotal: 1950, perThousand: true }).ok, true);
  assert.equal(totalsCheck([{ itemCode: "DK-1", qty: "2500", unitPrice: "780" }], { subtotal: 1950 }).ok, false, "no word 'אלף' and nothing stated: a gap");
  // בדיקת השורה מול הסה״כ שמודפס בה
  assert.deepEqual(checkTotals([{ ...stated[0]!, barcode: "", description: "", due: "", details: "", lineTotal: "1950" }], {}), []);
  assert.equal(checkTotals([{ ...stated[0]!, barcode: "", description: "", due: "", details: "", lineTotal: "19500" }], {}).length, 1);
});

test("custr in dollars: the currency and 'foreign' come from the answer — but only a currency the system knows, and 'foreign' only with a foreign currency and no Israeli company ID on the document", () => {
  const custr = scan({ customer: "custr International LLC", taxId: "", orderNo: "154157", currency: "USD", foreign: true, lines: [line({ itemCode: "540XX", productName: "HANG TAG", qty: "10000", unitPrice: "0.0872", lineTotal: "872.00" })] });
  assert.deepEqual([custr.currency, custr.foreign], ["USD", true]);
  assert.equal(custr.lines[0]!.unitPrice, "0.0872");
  assert.equal(scan({ customer: "Acme GmbH", orderNo: "9", currency: "€", foreign: "true", lines: [] }).currency, "EUR");
  // לקוח ישראלי שמזמין בדולרים: המטבע נשמר, אבל לא חו״ל — המע״מ לא נעלם בגלל תשובה של מודל
  const local = scan({ customer: 'לקוח בע"מ', taxId: "519000129", orderNo: "12", currency: "USD", foreign: true, lines: [] });
  assert.deepEqual([local.currency, local.foreign], ["USD", undefined]);
  // חו״ל בלי מטבע זר, שקלים, ומטבע שאינו ברשימה
  assert.equal(scan({ customer: "X", orderNo: "1", foreign: true, lines: [] }).foreign, undefined);
  for (const currency of ["ILS", "₪", "NIS", "ש\"ח", "BTC", ""]) assert.equal("currency" in scan({ customer: "X", orderNo: "1", currency, lines: [] }), false, currency);
});

test("the ship-to block, the barcode and a second item code are mapped; a ship-to that is us is not the customer's delivery place", () => {
  const order = scan({
    customer: "לקוח ה",
    taxId: "519000087",
    orderNo: "PO26000094",
    shipTo: { name: "מחסן לקוח ה", address: "האורן 4", city: "עפולה", contact: "יוסי", phone: "04-6400000" },
    lines: [
      // לקוח ה: המק״ט הוא ה־SKU, הברקוד בשדה משלו
      line({ itemCode: "BXYESH006", productName: "קופסת תה", qty: "7000", unitPrice: "0.9", barcode: "7290001234567", customerItemCode: "TEA-006" }),
      line({ itemCode: "BXYESH007", productName: "קופסת תה", qty: "7000", unitPrice: "0.9", barcode: "BXYESH007", customerItemCode: "BXYESH007" }),
    ],
  });
  assert.deepEqual([order.shipToName, order.shipToAddress, order.shipToCity, order.shipToContact, order.shipToPhone], ["מחסן לקוח ה", "האורן 4", "עפולה", "יוסי", "04-6400000"]);
  assert.deepEqual(order.lines.map((l) => [l.itemCode, l.barcode, l.customerItemCode]), [["BXYESH006", "7290001234567", "TEA-006"], ["BXYESH007", "", undefined]]);
  const ours = scan({ customer: "לקוח", orderNo: "5", shipTo: { name: "אות הזהב תעשיות", address: "דגניה 12", city: "נתניה", contact: "עובד ד", phone: "09-5550010" }, lines: [] });
  assert.deepEqual([ours.shipToName, ours.shipToAddress, ours.shipToCity, ours.shipToContact, ours.shipToPhone], ["", "", "", "", ""]);
  // תשובה שנקטעה באמצע (זרימה): בלוק חלקי לא מפיל את הקריאה
  assert.equal(scan({ customer: "לקוח", orderNo: "5", shipTo: "מחסן", lines: [] }).shipToName, "");
});

test("what the model returns is untrusted: a unit outside the list, a price basis that is not 1,000, our own company ID and an ID with a wrong check digit are dropped — and nothing else is lost", () => {
  const order = scan({
    customer: "לקוח דוגמה",
    taxId: "519000038",
    orderNo: "4411",
    lines: [
      line({ itemCode: "A-1", productName: "קופסה", qty: "1000", unitPrice: "1.5", lineTotal: "1500", unit: "boxes", priceUnit: "100", due: "soon" }),
      line({ itemCode: "A-2", productName: "מכסה", qty: "500", unitPrice: "2", unit: "ROLLS", priceUnit: "1,000" }),
      line({ itemCode: "A-3", productName: "תווית", qty: "9", unit: "units", priceUnit: "1" }),
    ],
    text: "לקוח דוגמה\nח.פ. 519000129\nהזמנה 4411",
  });
  assert.equal(order.taxId, "519000129", "ours is never the customer: the ID printed beside a label in the text it read");
  assert.deepEqual(order.lines.map((l) => [l.itemCode, l.qty, l.unitPrice, l.unit, l.priceUnit, l.due]), [["A-1", "1000", "1.5", undefined, undefined, ""], ["A-2", "500", "2", "rolls", 1000, ""], ["A-3", "9", "", undefined, undefined, ""]]);
  assert.equal(order.customer, "לקוח דוגמה");
  assert.equal(order.orderNo, "4411");
  // ספרה שנקראה לא נכון (ספרת ביקורת שגויה) לא נכנסת כח.פ.
  assert.equal(scan({ customer: "לקוח", taxId: "514760488", orderNo: "1", lines: [] }).taxId, "");
  // 8 ספרות: האפס המוביל נשמט (עוסק מורשה של לקוח יג)
  assert.equal(scan({ customer: "לקוח יג", taxId: "52761863", orderNo: "1738", lines: [] }).taxId, "519000079");
});

test("an answer in the old shape (none of the new keys) gives what it gave before — the one difference is that a printed line total now stays on its line", () => {
  const old = {
    docType: "customer_order", customer: 'לקוח דוגמה בע"מ', taxId: "519000129", address: "הרצל 1", city: "חיפה", phone: "04-8000000", email: "user125@example.com", contact: "דנה",
    orderNo: "4411", reference: "WT-1", customerPo: "", openedOn: "2026-11-10", notes: "לארוז על משטח", subtotal: "1500", vat: "270", total: "1770",
    lines: [
      { itemCode: "BOX-1", productName: "קופסה", description: "", details: "הדפסה 4 צבעים", qty: "1000", unitPrice: "1.5", lineTotal: "1500" },
      { itemCode: "", productName: "מכסה", description: "", details: "", qty: "500", unitPrice: "", lineTotal: "" },
    ],
    text: "",
  };
  // מה שהקוד שלפני השינוי החזיר על אותה תשובה (נלקח ממנו, 18.11.2026)
  const before = {
    customer: 'לקוח דוגמה בע"מ', taxId: "519000129", contact: "דנה", phone: "04-8000000", email: "user125@example.com", address: "הרצל 1", city: "חיפה", orderNo: "4411", openedOn: "2026-11-10",
    dueDate: "", supplierNo: "", docTotals: { subtotal: 1500, vat: 270, total: 1770 }, docTitle: "", endCustomer: "", notes: "לארוז על משטח",
    lines: [
      { itemCode: "BOX-1", barcode: "", description: "קופסה", qty: "1000", unitPrice: "1.5", due: "", details: "הדפסה 4 צבעים" },
      { itemCode: "—", barcode: "", description: "מכסה", qty: "500", unitPrice: "", due: "", details: "" },
    ],
    shipToName: "", shipToContact: "", shipToAddress: "", shipToCity: "", shipToPhone: "", supplierContact: "", supplierEmail: "", registryNote: "", reference: "WT-1", layoutNotes: [],
  };
  const now = scan(old);
  assert.deepEqual(now, { ...before, lines: [{ ...before.lines[0]!, lineTotal: "1500" }, before.lines[1]!] });
});

test("the prompt asks for every field once, in the JSON template, and still reads right for another plant (trial)", () => {
  const prompt = orderPrompt();
  for (const key of ["due", "unit", "priceUnit", "barcode", "customerItemCode", "lineTotal", "currency", "foreign", "shipTo", "customerPo", "reference", "subtotal"]) {
    assert.ok(prompt.includes(`\\"${key}\\"`) || prompt.includes(`"${key}"`), key);
  }
  assert.doesNotMatch(prompt, /confidence/i, "the model is never asked how sure it is");
  const trial = orderPrompt({ name: "Acme Print" });
  assert.doesNotMatch(trial, /Gold Letter|אות הזהב|519000038/);
  assert.match(trial, /delivered to Acme Print/);
});
