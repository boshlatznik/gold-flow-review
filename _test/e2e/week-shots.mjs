// צילומי לשונית "תכנון שבוע" (לא בדיקה; מריצים ידנית): SHOTS=<תיקייה> TAG=before|after
import { BASE, startApp } from "./harness.mjs";
const API = "/src/lib/mes/api.ts";
const PALLETS = "/src/lib/mes/pallet-api.ts";
const out = process.env.SHOTS, tag = process.env.TAG || "shot";
const app = await startApp();
try {
  await app.call(API, "bootstrap", { plantName: "מפעל תכנון שבוע" });
  const ymd = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date(Date.now() + d * 86400000));
  async function job(customer, desc, due, pallets, ship) {
    const jobNo = String(700000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `WK-${jobNo}`, description: desc, qty: 100 * pallets, dueDate: due });
    const { id } = await app.call(API, "advanceOrder", { orderId, qty: 100 * pallets, gross: 100 * pallets });
    await app.call(API, "saveRoute", { woId: id, centers: ship ? ["pack", "ship"] : ["print", "pack", "ship"] });
    await app.call(API, "releaseWork", [id]);
    if (ship) for (let p = 0; p < pallets; p++) await app.call(PALLETS, "createPallet", { woId: id, qty: 100, print: false });
    return orderId;
  }
  const a = await job("לקוח יא בע״מ — מרלוג בני ברק", "קרטון ביסקוויט חמאה 24 יח׳ עם חלון שקוף ומדבקת מבצע", ymd(-2), 4, true);
  const b = await job("אסם השקעות", "שרוול פתיתים 500 גרם", ymd(1), 3, true);
  await job("שטראוס מחלבות", "מגש יוגורט 8 יח׳", ymd(3), 1, true);
  await job("תנובה מרכז שיווק אזורי צפון", "קופסת גבינה לבנה 250 גרם", ymd(5), 2, false);
  await app.call(API, "addDriverDevice", { name: "משאית 1" });
  const [{ id: d1 }] = await app.sql`select id from driver_devices where name = 'משאית 1' order by ctid desc limit 1`;
  await app.call(API, "addDriverDevice", { name: "משאית 2 (מנוף)" });
  console.log("plan", JSON.stringify(await app.call(API, "planJob", { day: ymd(0), orderId: a, deviceId: d1 })), d1);
  await app.call(API, "planJob", { day: ymd(2), orderId: b, deviceId: d1 });
  const { page } = app;
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/dispatch?view=week`, { waitUntil: "networkidle" });
  await page.locator("section[aria-label=\"ימי השבוע\"]").first().waitFor();
  await page.waitForTimeout(1500);
  for (const [w, h, n] of [[1280, 900, "1280"], [820, 1180, "tablet"], [390, 844, "phone"]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(800);
    const panel = page.locator("section[aria-label=\"ימי השבוע\"]").first().locator("..");
    const side = await page.evaluate(() => [...document.querySelectorAll("section, div")].reduce((m, el) => Math.max(m, el.scrollWidth - el.clientWidth > 2 && getComputedStyle(el).overflowX !== "visible" ? el.scrollWidth - el.clientWidth : 0), 0));
    const doc = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log(tag, n, "sideways inner", side, "doc", doc);
    if (n !== "tablet") await panel.screenshot({ path: `${out}/${tag}-${n}.png` });
  }
} finally {
  await app.close();
}
