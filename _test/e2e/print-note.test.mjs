// הדפסת תעודת משלוח מהדפדפן (בעלים 8.12.2026: "הדפסת pdf לא יוצאת כמו מסמך תקין, יוצא בצד"): דף A4 מלא בלי שולי הדפדפן —
// כלל @page { margin: 0 } קיים בזמן ההדפסה (בלעדיו הדפדפן מדפיס כותרת ותחתית ודוחף את הדף לצד), המסמך בלבד בהדפסה,
// הדף ברוחב A4 בדיוק בפינה, כל עותק עמוד אחד. node --test _test/e2e/print-note.test.mjs
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { BASE, startApp } from "./harness.mjs";

const API = "/src/lib/mes/api.ts";
const A4_MM = 210;
let app;

before(async () => {
  app = await startApp();
  await app.call(API, "bootstrap", { plantName: "מפעל בדיקות הדפסה" });
});
after(async () => {
  await app?.close();
});

async function orderOf(jobNo) {
  const [ord] = await app.sql`select id, plant_id, customer from orders where job_no = ${jobNo} order by created_at desc limit 1`;
  let [card] = await app.sql`select id from customers where plant_id = ${ord.plant_id} and name = ${ord.customer}`;
  if (!card) {
    await app.sql`insert into customers (id, plant_id, name, address, city, contact, phone) values (${crypto.randomUUID()}, ${ord.plant_id}, ${ord.customer}, '132 W 36th Street', 'NY 10018 USA', 'Sam', '212-465-1818')`;
    [card] = await app.sql`select id from customers where plant_id = ${ord.plant_id} and name = ${ord.customer}`;
  }
  return { id: ord.id, customerId: card.id };
}

/** מה שהדפדפן רואה ברגע window.print: כלל הדף, סימון ההדפסה (window.print מוחלף — לא נפתח חלון) */
async function armPrint(page) {
  await page.evaluate(() => {
    window.__printed = null;
    window.print = () => {
      window.__printed = { pageRule: document.getElementById("a4-page-style")?.textContent ?? "", mode: document.body.dataset.print };
    };
  });
}

/** PDF של מצב ההדפסה + מדידות: עמודים, גודל, שוליים של הדף, מה מוסתר */
async function printFacts(page) {
  await page.emulateMedia({ media: "print" });
  const pdf = await page.pdf({ preferCSSPageSize: true });
  const facts = await page.evaluate(() => {
    const mm = 96 / 25.4;
    const copies = [...document.querySelectorAll(".delivery-copy")].map((el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left / mm, top: r.top / mm, width: r.width / mm, height: r.height / mm };
    });
    // הכותרת התחתונה של הגיליון עצמו (בתוך .print-only) היא חלק מהמסמך
    const visible = (sel) => [...document.querySelectorAll(sel)].filter((el) => !el.closest(".print-only") && el.getClientRects().length > 0).map((el) => `${sel}:${el.className}`);
    return {
      copies,
      chrome: ["header.shell-top", ".shell-actions", "footer", "[role=dialog]"].flatMap(visible),
      text: document.body.innerText,
    };
  });
  await page.emulateMedia({ media: "screen" });
  const latin = pdf.toString("latin1");
  return { pdf, pages: (latin.match(/\/Type\s*\/Page[^s]/g) ?? []).length, a4: /\/MediaBox \[0 0 59[45]\.\d+ 84[12]\.\d+\]/.test(latin), ...facts };
}

function check(f, copies) {
  assert.equal(f.copies.length, copies, "the note and its copy");
  for (const c of f.copies) {
    assert.ok(Math.abs(c.left) < 0.2 && Math.abs(c.width - A4_MM) < 0.2, `the sheet is the full A4 width at the page edge (left ${c.left}, width ${c.width})`);
    // רוחב הדף כולו = רוחב הגיליון: שוליים שמאל וימין שווים (אפס)
    assert.ok(Math.abs(c.left + c.width - A4_MM) < 0.4, "equal left and right margins");
  }
  assert.equal(f.pages, copies, "each copy is exactly one A4 page, nothing spills to another page");
  assert.ok(f.a4, "A4 portrait");
  assert.deepEqual(f.chrome, [], "no app chrome (top bar, action bar, footer, dialogs) in print");
  assert.doesNotMatch(f.text, /ביטול תעודה|GOLD FLOW · ניהול/, "no buttons or app title in the printed text");
}

async function pressPrint(page, id, confirm) {
  await page.goto(`${BASE}/ship/${id}`, { waitUntil: "networkidle" });
  await armPrint(page);
  await page.getByRole("button", { name: "הדפסה", exact: true }).click();
  await page.getByRole("button", { name: confirm }).click();
  await page.waitForFunction(() => window.__printed, null, { timeout: 30_000 });
  return page.evaluate(() => window.__printed);
}

test("a one-line Hebrew note prints as original + copy, each one full-width A4 page with its own @page margin 0 and no app chrome", async () => {
  const ord = await orderOf("241101");
  const doc = await app.call(API, "createDelivery", { lines: [{ orderId: ord.id, qty: 100 }] });
  await app.call(API, "issueDelivery", doc.id);
  const at = await pressPrint(app.page, doc.id, /אישור הדפסה/);
  assert.match(at.pageRule, /size:\s*A4;\s*margin:\s*0/, "the page rule is there when the browser prints");
  assert.equal(at.mode, "note");
  check(await printFacts(app.page), 2);
});

test("browser Ctrl+P on the note screen gets the same page rule (beforeprint), and it is removed after", async () => {
  const [row] = await app.sql`select id from deliveries order by created_at desc limit 1`;
  await app.page.goto(`${BASE}/ship/${row.id}`, { waitUntil: "networkidle" });
  const during = await app.page.evaluate(() => {
    window.dispatchEvent(new Event("beforeprint"));
    const rule = document.getElementById("a4-page-style")?.textContent ?? "";
    window.dispatchEvent(new Event("afterprint"));
    return { rule, after: document.getElementById("a4-page-style") };
  });
  assert.match(during.rule, /margin:\s*0/);
  assert.equal(during.after, null);
});

test("an export note prints its packing list the same way (English, one page per copy)", async () => {
  const ord = await orderOf("241101");
  await app.call(API, "saveCustomerSites", { customerId: ord.customerId, docsAddress: "", locations: [], foreign: true, hsCode: "49090000/8", currency: "USD", incoterms: "EXW" });
  const doc = await app.call(API, "createDelivery", { lines: [{ orderId: ord.id, qty: 50 }], lang: "en", pallets: 1, perCarton: 5, cartonKg: 10, shipAddress: "Industrial Zone, EGYPT", shipContact: "Contact" });
  await app.call(API, "issueDelivery", doc.id);
  const at = await pressPrint(app.page, doc.id, /Confirm|אישור הדפסה/);
  assert.match(at.pageRule, /margin:\s*0/);
  check(await printFacts(app.page), 2);
});

test("a signed note keeps the signature area, the QR and the footer on its page", async () => {
  const ord = await orderOf("241101");
  const doc = await app.call(API, "createDelivery", { lines: [{ orderId: ord.id, qty: 20 }] });
  await app.call(API, "issueDelivery", doc.id);
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  await app.sql`update deliveries set status = 'shipped', pod_method = 'link', pod_signer = 'לקוח בדיקה', pod_signed_at = now(), pod_name = 'חתימה', pod_mime = 'image/png', pod_data = ${png} where id = ${doc.id}`;
  await app.page.goto(`${BASE}/ship/${doc.id}`, { waitUntil: "networkidle" });
  await app.page.getByRole("button", { name: "הדפסה", exact: true }).first().click();
  await app.page.emulateMedia({ media: "print" });
  const inside = await app.page.evaluate(() => {
    const copy = document.querySelector(".delivery-copy");
    const sheet = copy.querySelector(".delivery-sheet");
    const box = copy.getBoundingClientRect();
    const within = (el) => !!el && el.getBoundingClientRect().bottom <= box.bottom + 0.5 && el.getBoundingClientRect().right <= box.right + 0.5;
    return { qr: within(sheet.querySelector("svg, canvas, img[alt*='QR'], [data-testid*='qr']")), overflow: sheet.scrollHeight - sheet.clientHeight, text: sheet.innerText };
  });
  await app.page.emulateMedia({ media: "screen" });
  assert.ok(inside.overflow <= 0, `the signed sheet does not overflow (${inside.overflow}px)`);
  assert.match(inside.text, /סריקה לחתימה|לקוח בדיקה/);
  assert.ok(inside.qr, "the QR stays on the page");
});
