// צילומי לשונית "בזמן ובמלואה" (לא בדיקה; מריצים ידנית): SHOTS=<תיקייה> TAG=before|after
import { BASE, startApp } from "./harness.mjs";
const API = "/src/lib/mes/api.ts";
const PALLETS = "/src/lib/mes/pallet-api.ts";
const out = process.env.SHOTS, tag = process.env.TAG || "shot";
const app = await startApp();
try {
  await app.call(API, "bootstrap", { plantName: "מפעל בזמן ובמלואה" });
  const ago = (d) => new Date(Date.now() - d * 86400000).toISOString().slice(0, 10);
  const notes = [];
  async function job(customer, desc, due, qty, address) {
    const jobNo = String(700000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `OT-${jobNo}`, description: desc, qty, dueDate: due });
    const { id } = await app.call(API, "advanceOrder", { orderId, qty, gross: qty });
    await app.call(API, "saveRoute", { woId: id, centers: ["pack", "ship"] });
    await app.call(API, "releaseWork", [id]);
    await app.call(PALLETS, "createPallet", { woId: id, qty, print: false });
    const note = await app.call(API, "createDelivery", { lines: [{ orderId, qty }], shipAddress: address });
    await app.call(API, "issueDelivery", { id: note.id });
    notes.push(note.id);
    return orderId;
  }
  await job("לקוח יא בע״מ — מרלוג מרכז הארץ, בני ברק", "קרטון ביסקוויט חמאה", ago(-2), 400, "מבצע קדש 68, בני ברק");
  const late = await job("לקוח יא בע״מ — מרלוג מרכז הארץ, בני ברק", "מארז שי חגים", ago(-1), 200, "מבצע קדש 68, בני ברק");
  await job("אסם השקעות", "שרוול פתיתים 500 גרם", ago(-3), 300, "החרש 4, חולון");
  const short = await job("שטראוס מחלבות", "מגש יוגורט 8 יח׳", ago(-5), 100, "האשל 12, קיסריה");
  await job("שטראוס מחלבות", "שרוול גבינה", ago(-4), 250, "האשל 12, קיסריה");
  await app.sql`update orders set due_date = ${ago(4)}::date where id = ${late}`;
  await app.sql`update orders set qty_ordered = 160 where id = ${short}`;
  await app.sql`update deliveries set status = 'shipped', pod_signed_at = now(), shipped_at = now() where id = any(${notes}::text[])`;
  const { page } = app;
  await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
  await page.goto(`${BASE}/dispatch?view=otif`, { waitUntil: "networkidle" });
  await page.getByText("OTIF").first().waitFor();
  await page.waitForTimeout(1500);
  const det = page.locator("details").first();
  if (await det.count()) await det.evaluate((d) => { d.open = true; });
  for (const [w, h, n] of [[1280, 900, "1280"], [390, 844, "phone"]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(800);
    const side = await page.evaluate(() => [...document.querySelectorAll("section, div, ul, table, details")].reduce((m, el) => Math.max(m, el.scrollWidth - el.clientWidth > 2 && getComputedStyle(el).overflowX !== "visible" ? el.scrollWidth - el.clientWidth : 0), 0));
    const doc = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log(tag, n, "sideways inner", side, "doc", doc);
    await page.screenshot({ path: `${out}/${tag}-${n}.png`, fullPage: true });
  }
} finally {
  await app.close();
}
