// צילומי לוח "סידור יום" (לא בדיקה; מריצים ידנית): SHOTS=<תיקייה> TAG=before|after
import { BASE, startApp } from "./harness.mjs";
const API = "/src/lib/mes/api.ts";
const PALLETS = "/src/lib/mes/pallet-api.ts";
const out = process.env.SHOTS, tag = process.env.TAG || "shot";
const app = await startApp();
try {
  await app.call(API, "bootstrap", { plantName: "מפעל סידור יום" });
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());
  const ago = (d) => new Date(Date.now() - d * 86400000).toISOString().slice(0, 10);
  async function job(customer, desc, due, pallets, address, issue) {
    const jobNo = String(700000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `DP-${jobNo}`, description: desc, qty: 100 * pallets, dueDate: due });
    const { id } = await app.call(API, "advanceOrder", { orderId, qty: 100 * pallets, gross: 100 * pallets });
    await app.call(API, "saveRoute", { woId: id, centers: ["pack", "ship"] });
    await app.call(API, "releaseWork", [id]);
    for (let p = 0; p < pallets; p++) await app.call(PALLETS, "createPallet", { woId: id, qty: 100, print: false });
    if (!issue) return;
    const note = await app.call(API, "createDelivery", { lines: [{ orderId, qty: 100 * pallets }], shipAddress: address });
    await app.call(API, "issueDelivery", { id: note.id });
  }
  await job("לקוח יא בע״מ", "קרטון ביסקוויט חמאה 24 יח׳", ago(3), 4, "מבצע קדש 68, בני ברק (מרלוג לקוח יא) — כניסה מהרחוב האחורי, רמפה 3", true);
  await job("לקוח יא בע״מ", "מארז שי חגים", today, 2, "מבצע קדש 68, בני ברק (מרלוג לקוח יא) — כניסה מהרחוב האחורי, רמפה 3", true);
  await job("אסם השקעות", "שרוול פתיתים 500 גרם", today, 3, "", false);
  await job("שטראוס מחלבות", "מגש יוגורט 8 יח׳", ago(-5), 1, "האשל 12, אזור התעשייה קיסריה", true);
  await app.call(API, "addDriverDevice", { name: "משאית 1" });
  await app.call(API, "addDriverDevice", { name: "משאית 2" });
  const { page } = app;
  await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
  await page.getByRole("link", { name: /סידור משלוחים/ }).first().click();
  await page.getByText("מחכה למשלוח").first().waitFor();
  await page.waitForTimeout(1500);
  for (const [w, h, n] of [[1280, 900, "1280"], [390, 844, "phone"]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(800);
    const tab = page.getByRole("tab", { name: /^תעודות/ }).first();
    if (w < 768 && (await tab.count())) { await tab.click(); await page.waitForTimeout(600); }
    const panel = page.locator("section[aria-label=\"תעודות ליום\"]:visible").first();
    if (!(await panel.count())) { await page.screenshot({ path: `${out}/${tag}-${n}-page.png`, fullPage: true }); console.log("no visible panel"); continue; }
    await panel.scrollIntoViewIfNeeded();
    const side = await page.evaluate(() => [...document.querySelectorAll("section, div")].reduce((m, el) => Math.max(m, el.scrollWidth - el.clientWidth > 2 && getComputedStyle(el).overflowX !== "visible" ? el.scrollWidth - el.clientWidth : 0), 0));
    const doc = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log(tag, n, "sideways inner", side, "doc", doc);
    await panel.screenshot({ path: `${out}/${tag}-${n}.png` });
    if (w < 768) await page.screenshot({ path: `${out}/${tag}-${n}-page.png`, fullPage: true });
  }
} finally {
  await app.close();
}
