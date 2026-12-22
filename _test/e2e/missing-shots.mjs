// צילומי לשונית "חוסרים" (לא בדיקה; מריצים ידנית): SHOTS=<תיקייה> TAG=before|after
import { BASE, startApp } from "./harness.mjs";
const API = "/src/lib/mes/api.ts";
const PALLETS = "/src/lib/mes/pallet-api.ts";
const out = process.env.SHOTS, tag = process.env.TAG || "shot";
const app = await startApp();
try {
  await app.call(API, "bootstrap", { plantName: "מפעל חוסרים" });
  const ymd = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date(Date.now() + d * 86400000));
  const DAY = ymd(0);
  async function note(customer, shipAddress) {
    const jobNo = String(700000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `MS-${jobNo}`, description: `קופסה ${jobNo}`, qty: 100, dueDate: DAY });
    const { id: woId } = await app.call(API, "advanceOrder", { orderId, qty: 100, gross: 100 });
    await app.call(API, "saveRoute", { woId, centers: ["pack"] });
    await app.call(API, "releaseWork", [woId]);
    const [{ plant_id }] = await app.sql`select plant_id from work_orders where id = ${woId}`;
    await app.call(API, "startSetup", { woId, machineId: `${plant_id}-pack` });
    await app.call(API, "startRun", woId);
    await app.call(PALLETS, "createPallet", { woId, qty: 100, print: false });
    const { id } = await app.call(API, "createDelivery", { lines: [{ orderId, qty: 100 }], shipAddress });
    await app.call(API, "issueDelivery", { id });
    return plant_id;
  }
  await note("לקוח חדש בלי כרטיס בע״מ", "");
  const plantId = await note("לקוח יא בע״מ — מרלוג בני ברק", "מבצע קדש 68, בני ברק");
  await note("תנובה מרכז שיווק אזורי צפון", "אזור התעשייה בר־לב");
  for (const [name, places] of [["לקוח יא בע״מ — מרלוג בני ברק", [["מרלוג בני ברק — רציף 4 (כניסה מרחוב השומר)", "מבצע קדש 68, בני ברק", "תמיד בבוקר"]]], ["תנובה מרכז שיווק אזורי צפון", [["מרכז הפצה צפון", "אזור התעשייה בר־לב, כרמיאל", ""], ["סניף נהריה", "", "א-ה 7:00-14:00"]]]]) {
    const cid = crypto.randomUUID();
    await app.sql`insert into customers (id, plant_id, name) values (${cid}, ${plantId}, ${name})`;
    let seq = 0;
    for (const [label, address, hours] of places) await app.sql`insert into customer_ship_locations (id, plant_id, customer_id, seq, label, address, hours) values (${crypto.randomUUID()}, ${plantId}, ${cid}, ${++seq}, ${label}, ${address}, ${hours})`;
  }
  const { page } = app;
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/dispatch?view=missing`, { waitUntil: "networkidle" });
  await page.locator("section[aria-label^=\"חוסרים, \"]").first().waitFor();
  await page.waitForTimeout(1500);
  for (const [w, h, n] of [[1280, 900, "1280"], [820, 1180, "tablet"], [390, 844, "phone"]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(800);
    const panel = page.locator("section[aria-label^=\"חוסרים, \"]").first().locator("../..");
    const side = await page.evaluate(() => [...document.querySelectorAll("section, div")].reduce((m, el) => Math.max(m, el.scrollWidth - el.clientWidth > 2 && getComputedStyle(el).overflowX !== "visible" ? el.scrollWidth - el.clientWidth : 0), 0));
    const doc = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log(tag, n, "sideways inner", side, "doc", doc);
    if (n !== "tablet") await panel.screenshot({ path: `${out}/${tag}-${n}.png` });
  }
} finally {
  await app.close();
}
