// קליטת תעודות חתומות מ־PDF בדפדפן אמיתי, ב־1440 (הבעלים 7.12): הכפתור בין "סריקת משטחים" ל"הפקת תעודה חדשה"; קובץ של 4 עמודים —
// שתי תעודות (QR), אחת שכבר נקלטה חתומה, ועמוד לא מזוהה. pdf.js מצייר כל עמוד, ה־QR מפוענח מהתמונה, מסך הבדיקה מראה 2 / 1 / 1,
// והקליטה עוברת ב־receiveSignedNote הקיים: שתי תעודות "נשלחה" עם הקובץ החתום שלהן, והשלישית לא נוגעים בה.
// E2E_BROWSER=chromium node --test _test/e2e/signed-import.test.mjs
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { BASE, startApp } from "./harness.mjs";
import { buildSignedPdf } from "../signed-pdf-fixture.mjs";

const API = "/src/lib/mes/api.ts";
let app;

before(async () => {
  app = await startApp();
  await app.call(API, "bootstrap", { plantName: "מפעל בדיקות קליטת PDF" });
  await app.page.setViewportSize({ width: 1440, height: 900 });
});
after(async () => {
  await app?.close();
});

async function issued(customer) {
  const jobNo = String(780000 + Math.floor(Math.random() * 99999));
  const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `SI-${jobNo}`, description: "קופסה", qty: 100, gross: 100, dueDate: "2036-12-01" });
  const { id: woId } = await app.call(API, "advanceOrder", { orderId, qty: 100, gross: 100 });
  await app.call(API, "saveRoute", { woId, centers: ["pack", "ship"] });
  await app.call(API, "releaseWork", [woId]);
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId, qty: 100, print: false });
  const note = await app.call(API, "createDelivery", { lines: [{ orderId, qty: 100 }] });
  await app.call(API, "issueDelivery", note.id);
  const [row] = await app.sql`select doc_no, sign_code from deliveries where id = ${note.id}`;
  return { id: note.id, code: row.sign_code, label: row.doc_no.split("/").reverse().join("/") };
}

test("signed notes from one PDF at 1440: QR on each page found in the browser, review 2 attach / 1 refused / 1 by hand, and the two notes go through the existing POD path", async () => {
  const { page, sql } = app;
  const a = await issued("לקוח PDF א");
  const b = await issued("לקוח PDF ב");
  const c = await issued("לקוח PDF ג");
  const url = (code) => `https://gold-mes.vercel.app/n/${code}`;
  const one = Buffer.from(await buildSignedPdf([{ qr: url(c.code) }])).toString("base64");
  await app.call(API, "receiveSignedNote", { id: c.id, name: "c.pdf", mime: "application/pdf", data: one });
  const pdf = Buffer.from(await buildSignedPdf([{ qr: url(a.code) }, { qr: url(b.code) }, { qr: url(c.code) }, { text: "Unreadable page" }]));

  await page.goto(`${BASE}/ship`, { waitUntil: "networkidle" });
  // הכפתור בין "סריקת משטחים" ל"הפקת תעודה חדשה"
  const order = await page.evaluate(() => {
    const names = ["סריקת משטחים", "קליטת תעודות חתומות מ־PDF", "הפקת תעודה חדשה"];
    const els = names.map((n) => [...document.querySelectorAll("a, button")].find((e) => e.textContent?.trim() === n));
    return els.map((e) => (e ? e.getBoundingClientRect().left : null));
  });
  assert.ok(order.every((x) => x !== null), JSON.stringify(order));
  assert.ok(order[0] > order[1] && order[1] > order[2], `right to left: scan, import, new — ${order}`);

  await page.getByRole("button", { name: "קליטת תעודות חתומות מ־PDF" }).click();
  const dialog = page.getByRole("dialog", { name: /קליטת תעודות חתומות/ });
  await dialog.locator("[data-testid=sip-file]").setInputFiles({ name: "week.pdf", mimeType: "application/pdf", buffer: pdf });
  await dialog.getByTestId("sip-summary").waitFor({ timeout: 90_000 });
  assert.equal((await dialog.getByTestId("sip-summary").innerText()).trim(), "ייקלטו 2 · נדחו 1 · לבחירה ביד 1");
  const states = await dialog.locator("tbody tr td[data-state]").evaluateAll((tds) => tds.map((td) => td.getAttribute("data-state")));
  assert.deepEqual(states, ["ok", "ok", "signed", "unknown"]);
  assert.equal(await dialog.locator("tbody img").count(), 4, "a thumbnail per page");
  for (const n of [a, b]) await dialog.getByText(n.label, { exact: true }).waitFor();
  // החלון שלם במסך ב־1440, בלי גלילה הצידה
  const box = await dialog.boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= 1440, JSON.stringify(box));
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

  await dialog.getByRole("button", { name: "קליטת 2 תעודות" }).click();
  await dialog.getByTestId("sip-done").waitFor({ timeout: 60_000 });
  assert.equal((await dialog.getByTestId("sip-done").innerText()).trim(), "נקלטו 2 מתוך 2");
  const rows = await sql`select id, status, pod_mime from deliveries where id in (${a.id}, ${b.id}, ${c.id}) order by doc_no`;
  assert.deepEqual(rows.map((r) => [r.status, r.pod_mime]), [["shipped", "application/pdf"], ["shipped", "application/pdf"], ["shipped", "application/pdf"]]);
  const [{ n }] = await sql`select count(*)::int as n from delivery_events where delivery_id = ${c.id} and action = 'ship'`;
  assert.equal(n, 1, "the already-signed note was not touched again");
});
