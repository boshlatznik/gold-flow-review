// צילומי לשונית "דוח יומי" (לא בדיקה; מריצים ידנית): SHOTS=<תיקייה> TAG=before|after
import { BASE, startApp } from "./harness.mjs";
const API = "/src/lib/mes/api.ts";
const PALLETS = "/src/lib/mes/pallet-api.ts";
const out = process.env.SHOTS, tag = process.env.TAG || "shot";
const app = await startApp();
try {
  await app.call(API, "bootstrap", { plantName: "מפעל דוח" });
  const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());
  async function note(customer, shipAddress) {
    const jobNo = String(700000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `RP-${jobNo}`, description: `קופסה ${jobNo}`, qty: 100, dueDate: DAY });
    const { id: woId } = await app.call(API, "advanceOrder", { orderId, qty: 100, gross: 100 });
    await app.call(API, "saveRoute", { woId, centers: ["pack"] });
    await app.call(API, "releaseWork", [woId]);
    const [{ plant_id }] = await app.sql`select plant_id from work_orders where id = ${woId}`;
    await app.call(API, "startSetup", { woId, machineId: `${plant_id}-pack` });
    await app.call(API, "startRun", woId);
    await app.call(PALLETS, "createPallet", { woId, qty: 100, print: false });
    const { id } = await app.call(API, "createDelivery", { lines: [{ orderId, qty: 100 }], shipAddress });
    await app.call(API, "issueDelivery", { id });
    const d = await app.call(API, "getDelivery", id);
    return { id, code: d.signCode, plantId: plant_id };
  }
  const { pairCode } = await app.call(API, "addDriverDevice", { name: "משאית 1 — וולוו 12 טון (נהג: אבי)" });
  const pair = await (await fetch(`${BASE}/api/driver/pair`, { method: "POST", body: JSON.stringify({ code: pairCode }) })).json();
  const plan = await app.call(API, "dayPlanView", { day: DAY });
  const deviceId = plan.devices[0].id;
  const a = await note("לקוח יא בע״מ — מרלוג בני ברק", "מבצע קדש 68, בני ברק");
  const b = await note("תנובה מרכז שיווק אזורי צפון — מרכז הפצה כרמיאל", "אזור התעשייה בר־לב");
  const c = await note("שטראוס גרופ", "הסדנה 1, כרמיאל");
  const plantId = a.plantId;
  await app.sql`insert into truck_settings (plant_id, depot_address, depot_lat, depot_lng) values (${plantId}, 'מפעל', 32.9, 35.3) on conflict (plant_id) do update set depot_lat = 32.9, depot_lng = 35.3`;
  const eta = new Date(Date.now() - 30 * 60_000).toISOString();
  const stop = (k, cu, id) => ({ key: k, customer: cu, address: "x", lat: 32, lng: 34.8, eta, estimated: false, hours: "", minutes: 20, warnings: [], docNos: [], noteIds: [id], pallets: 1, margin: null, blocked: false, skipped: false });
  const start = new Date(Date.now() - 90 * 60_000).toISOString();
  const stops = JSON.stringify([stop("a", "לקוח יא בע״מ — מרלוג בני ברק", a.id), stop("b", "תנובה מרכז שיווק אזורי צפון — מרכז הפצה כרמיאל", b.id), stop("c", "שטראוס גרופ", c.id)]);
  await app.sql`insert into truck_day_plans (plant_id, device_id, day, status, stops, start_at, approved_at) values (${plantId}, ${deviceId}, ${DAY}::date, 'approved', ${stops}::jsonb, ${start}::timestamptz, now())`;
  const later = new Date(Date.parse(start) + 20 * 60_000).toISOString();
  await app.sql`insert into truck_points (device_id, plant_id, at, lat, lng) values (${deviceId}, ${plantId}, ${start}::timestamptz, 32.9, 35.3), (${deviceId}, ${plantId}, ${later}::timestamptz, 32.7, 35.1)`;
  const H = { authorization: `Bearer ${pair.token}` };
  await fetch(`${BASE}/api/driver/sign`, { method: "POST", headers: H, body: JSON.stringify({ query: a.code, signer: "דנה", png: "iVBORw0KGgo=", at: new Date().toISOString(), method: "plan" }) });
  await fetch(`${BASE}/api/driver/missed`, { method: "POST", headers: H, body: JSON.stringify({ query: b.code, reason: "המקום סגור, השומר לא נתן להיכנס בלי אישור מראש מהמחסנאי", at: new Date().toISOString() }) });
  await app.call(API, "addComplaint", { customer: "לקוח יא בע״מ — מרלוג בני ברק", text: "המשטח הגיע עם קרטונים מעוכים בצד, ביקשו צילום לפני פריקה בפעם הבאה", day: DAY, deliveryId: "" });
  const { page } = app;
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/dispatch?view=report`, { waitUntil: "networkidle" });
  await page.locator("section[aria-label^=\"דוח \"]").first().waitFor();
  await page.waitForTimeout(1500);
  for (const [w, h, n] of [[1280, 900, "1280"], [820, 1180, "tablet"], [390, 844, "phone"]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(800);
    const panel = page.locator("section[aria-label^=\"דוח \"]").first().locator("..");
    const side = await page.evaluate(() => [...document.querySelectorAll("section, div")].reduce((m, el) => Math.max(m, el.scrollWidth - el.clientWidth > 2 && getComputedStyle(el).overflowX !== "visible" ? el.scrollWidth - el.clientWidth : 0), 0));
    const doc = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log(tag, n, "sideways inner", side, "doc", doc);
    if (n !== "tablet") await panel.screenshot({ path: `${out}/${tag}-${n}.png` });
  }
} finally {
  await app.close();
}
