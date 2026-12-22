// צילומי המסכים של PURCHASING-V2 (לא בדיקה; מריצים ידנית): SHOTS=<תיקייה> node _test/e2e/purchasing-v2-shots.mjs
// נתונים מזויפים: פקעות עם הצמדה, קריאה מחשבשבת של ספק אחד, פריט זמני וספק חדש.
import { BASE, startApp } from "./harness.mjs";
const API = "/src/lib/mes/api.ts";
const MODS = "/src/modules/api.ts";
const V2 = "/src/modules/purchasing/api-v2.ts";
const out = process.env.SHOTS || ".";
const app = await startApp();
try {
  const { plantId } = await app.call(API, "bootstrap", { plantName: "מפעל דוגמה" });
  await app.call(MODS, "setModule", { id: "purchasing", enabled: true });
  const [{ user_id: owner }] = await app.sql`select user_id from members where plant_id = ${plantId} limit 1`;
  const job = async (no, sheets, due, mount) => {
    const orderId = crypto.randomUUID();
    const id = crypto.randomUUID();
    await app.sql`insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec, center_traits)
      values (${orderId}, ${plantId}, ${no}, 'PO1', 'פרי-גן', 'IT1', 'מגש לפירות', ${sheets}, ${sheets}, ${sheets}, ${due}::date, ${owner}, '{}', ${JSON.stringify({ paper: { material: "בריסטול", gsm: "300", sheetSize: "72/102" }, mount })})`;
    await app.sql`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, qty_in_sheets, created_by) values (${id}, ${plantId}, ${no}, ${orderId}, ${sheets}, ${sheets}, 'released', true, ${owner})`;
    await app.sql`insert into route_steps (id, work_order_id, seq, center_id, status) values (${crypto.randomUUID()}, ${id}, 1, 'mount', 'pending')`;
    return id;
  };
  const lines = [
    [1, 14041, "2026-11-20", "71020", "ח״צ חום E 72×102", 4200, 4200, 0, "2026-11-28", null, 1.84],
    [2, 14045, "2026-11-25", "71021", "ח״צ לבן E 72×102", 3000, 1200, 1800, "2026-12-01", "2026-12-01", 2.12],
    [3, 14012, "2026-10-10", "71020", "ח״צ חום E 72×102", 5000, 0, 5000, "2026-10-16", "2026-10-15", 1.79],
    [4, 13990, "2026-09-02", "71108", "לוח גלי B לבן 100×140", 1500, 0, 1500, "2026-09-09", "2026-09-12", 4.05],
  ].map(([lineId, number, date, itemKey, itemName, qty, open, received, due, receivedAt, price]) => ({ lineId, docId: lineId, number, date, accountKey: "60245", accountName: "גלי הצפון", line: 1, itemKey, itemName, details: "", qty, open, closed: 0, received, receivedAt, due, price, currency: 'ש"ח', docClosed: false }));
  await app.sql`insert into purchase_snapshot (plant_id, at, lines) values (${plantId}, now(), ${JSON.stringify(lines)}::jsonb) on conflict (plant_id) do update set lines = excluded.lines`;
  await app.call(V2, "purchaseSupplierCreate", { name: "גלי הצפון", supplierKey: "60245", taxId: "", phone: "04-0000000", contact: "ענבל", email: "user162@example.com", sendPref: "mail", leadDays: 6 });
  await app.call(V2, "purchaseItemCreate", { name: "ח״צ חום E 72×102", unit: "גיליון", family: "board", packQty: 500, itemKey: "71020", materialKey: "board|ח״צ|חום|E|720x1020", suppliers: [{ supplierKey: "60245", supplierCode: "GZ-E-BR-72102", price: 1.84, leadDays: 6, preferred: true }] });
  await app.call(V2, "purchaseSupplierCreate", { name: "גל-עד אריזות", supplierKey: "", taxId: "", phone: "", contact: "", email: "", sendPref: "phone", leadDays: 5 });
  await app.call(V2, "purchaseItemCreate", { name: "ח״צ חום E 80×110", unit: "גיליון", family: "board", itemKey: "", materialKey: "board|ח״צ|חום|E|800x1100", suppliers: [] });
  const ymd = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date(Date.now() + d * 86400000));
  const a = await job("1003541", 4060, ymd(5), { type: 'ח"צ חום' });
  await job("1003544", 2864, ymd(7), { type: 'ח"צ חום' });
  await job("1003550", 1200, ymd(8), { type: 'ח"צ לבן' });
  await job("1003558", 950, ymd(10), { type: 'ח"צ חום', size: "80/110" });
  console.log("raise", JSON.stringify(await app.call(V2, "purchaseReqRaise", undefined)));
  const { page } = app;
  for (const [path, name, w, h] of [
    ["/purchasing/requisitions", "req", 1600, 1000],
    ["/purchasing/suppliers", "suppliers", 1600, 900],
    ["/purchasing/suppliers/60245", "card", 1600, 1000],
    ["/purchasing/suppliers", "suppliers-phone", 390, 844],
  ]) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
    await page.waitForTimeout(1500);
    const doc = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log(name, "doc sideways", doc);
    await page.screenshot({ path: `${out}/${name}.png`, fullPage: true });
  }
  // כרטיס הפקע עם הח״צ
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${BASE}/lookup?wo=${a}`, { waitUntil: "networkidle" });
  await page.waitForTimeout(1500);
  await page.screenshot({ path: `${out}/jobcard.png` });
} finally {
  await app.close();
}
