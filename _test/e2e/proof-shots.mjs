// צילומי לשונית "מסירה ונייר" (לא בדיקה; מריצים ידנית): SHOTS=<תיקייה> TAG=before|after
import { BASE, startApp } from "./harness.mjs";
const API = "/src/lib/mes/api.ts";
const PALLETS = "/src/lib/mes/pallet-api.ts";
const out = process.env.SHOTS, tag = process.env.TAG || "shot";
const app = await startApp();
try {
  await app.call(API, "bootstrap", { plantName: "מפעל מסירה ונייר" });
  const notes = [];
  async function note(customer, desc, address) {
    const jobNo = String(700000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `PP-${jobNo}`, description: desc, qty: 200, dueDate: "2026-12-01" });
    const { id } = await app.call(API, "advanceOrder", { orderId, qty: 200, gross: 200 });
    await app.call(API, "saveRoute", { woId: id, centers: ["pack", "ship"] });
    await app.call(API, "releaseWork", [id]);
    await app.call(PALLETS, "createPallet", { woId: id, qty: 200, print: false });
    const n = await app.call(API, "createDelivery", { lines: [{ orderId, qty: 200 }], shipAddress: address });
    await app.call(API, "issueDelivery", { id: n.id });
    notes.push(n.id);
  }
  await note("לקוח יא בע״מ — מרלוג מרכז הארץ, מחלקת רכש ואריזה", "קרטון ביסקוויט חמאה 24 יח׳", "מבצע קדש 68, בני ברק");
  await note("אסם השקעות", "שרוול פתיתים 500 גרם", "");
  await note("שטראוס מחלבות", "מגש יוגורט 8 יח׳", "האשל 12, קיסריה");
  await note("תנובה — מרכז הפצה צפון", "קרטון חלב 1 ליטר", "");
  await app.call(API, "addDriverDevice", { name: "משאית 1" });
  await app.call(API, "addDriverDevice", { name: "משאית 2 — מנוף" });
  await app.call(API, "setLogixSettings", { mode: "on", paperHours: 72, hashGate: false });
  for (const id of notes.slice(0, 3)) await app.sql`update deliveries set issued_at = now() - interval '100 hours' where id = ${id}`;
  for (const id of notes.slice(0, 2)) {
    try { await app.call(API, "uploadPaperProof", { id, mime: "image/png", data: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==" }); } catch (e) { console.log("proof upload failed", String(e).slice(0, 200)); }
  }
  const { page } = app;
  await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
  await page.goto(`${BASE}/dispatch?view=proof`, { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  for (const [w, h, n] of [[1280, 900, "1280"], [390, 844, "phone"]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(800);
    const side = await page.evaluate(() => [...document.querySelectorAll("section, div, ul, li")].reduce((m, el) => Math.max(m, el.scrollWidth - el.clientWidth > 2 && getComputedStyle(el).overflowX !== "visible" ? el.scrollWidth - el.clientWidth : 0), 0));
    const doc = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log(tag, n, "sideways inner", side, "doc", doc);
    await page.screenshot({ path: `${out}/${tag}-${n}.png`, fullPage: true });
  }
} finally {
  await app.close();
}
