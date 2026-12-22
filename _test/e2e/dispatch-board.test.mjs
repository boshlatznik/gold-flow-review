// DISPATCH-V2 — לוח הסידור החדש בדפדפן אמיתי (the owner 1.12): כרטיס הפריט, גרירה מהמאגר למשאית, שינוי סדר, ביטול, וציר הזמן.
// גוגל לא מחובר כאן: אחרי שיבוץ החישוב נכשל בהודעה, והתעודה מופיעה במשאית "עוד לא בסידור". הסידור עצמו נזרע במסד.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { BASE, startApp } from "./harness.mjs";

const API = "/src/lib/mes/api.ts";
const PALLETS = "/src/lib/mes/pallet-api.ts";
let app;
let plantId;

before(async () => {
  app = await startApp();
  await app.call(API, "bootstrap", { plantName: "מפעל לוח חדש" });
  [{ id: plantId }] = await app.sql`select id from plants limit 1`;
});
after(async () => {
  await app?.close();
});

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());

async function issued(customer, address, item) {
  const jobNo = String(800000 + Math.floor(Math.random() * 99999));
  const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `DB-${jobNo}`, description: item, qty: 4800, dueDate: today });
  const { id } = await app.call(API, "advanceOrder", { orderId, qty: 4800, gross: 4800 });
  await app.call(API, "saveRoute", { woId: id, centers: ["pack", "ship"] });
  await app.call(API, "releaseWork", [id]);
  await app.call(PALLETS, "createPallet", { woId: id, qty: 2400, print: false });
  await app.call(PALLETS, "createPallet", { woId: id, qty: 2400, print: false });
  await app.sql`update orders set lot = 'הדפסה 4 צבעים, למינציה מט' where id = ${orderId}`;
  const note = await app.call(API, "createDelivery", { lines: [{ orderId, qty: 4800 }], shipAddress: address });
  await app.call(API, "issueDelivery", { id: note.id });
  return { id: note.id, jobNo };
}

const stop = (key, customer, over = {}) => ({ key, noteIds: [key], docNos: [`M-${key}`], customer, address: `כתובת ${customer}, נתניה`, lat: 32.1, lng: 34.8, hours: "", windows: null, minutes: 20, warnings: [], blocked: false, skipped: false, eta: `${today}T08:00:00Z`, margin: null, estimated: false, pallets: 2, ...over });

test("the new board: an item-first card, drag a note onto a truck, reorder with the arrows, undo, and the timeline", async () => {
  const { page, sql } = app;
  const a = await issued("לקוח אלף", "הרצל 1, נתניה", "קופסה מתקפלת 15 מ״ל");
  const b = await issued("לקוח בית", "ויצמן 2, חדרה", "מגש לפירות");
  await app.call(API, "addDriverDevice", { name: "משאית לוח" });
  const [{ id: deviceId }] = await sql`select id from driver_devices where plant_id = ${plantId} and name = 'משאית לוח'`;
  await sql`insert into truck_settings (plant_id, depot_address, depot_lat, depot_lng) values (${plantId}, 'המפעל', 32.9, 35.3) on conflict (plant_id) do update set depot_lat = excluded.depot_lat, depot_lng = excluded.depot_lng`;

  await page.goto(`${BASE}/dispatch`, { waitUntil: "networkidle" });
  // the regrouped tabs: three groups, the old views inside
  await page.getByRole("tab", { name: "תכנון" }).waitFor();
  await page.getByRole("tab", { name: "בקרה" }).click();
  await page.getByRole("tab", { name: "חוסרים" }).waitFor();
  await page.getByRole("tab", { name: "דוחות" }).click();
  await page.getByRole("tab", { name: "יומן פעולות" }).waitFor();
  await page.getByRole("tab", { name: "תכנון" }).click();

  // the pool card leads with the item, then customer · city, details, and pallets × per pallet = total
  const pool = page.getByRole("complementary", { name: "ממתינות למשלוח" });
  const card = pool.getByRole("button", { name: /קופסה מתקפלת 15 מ״ל/ });
  await card.waitFor();
  const text = await card.innerText();
  assert.match(text, /לקוח אלף · נתניה/);
  assert.match(text, /הדפסה 4 צבעים, למינציה מט/);
  assert.match(text, /2 × 2,400 = 4,800/);

  // drag the note onto the truck's lane
  const lane = page.getByRole("region", { name: "משאית לוח" });
  await card.dragTo(lane);
  await lane.getByText(/שובצו ועוד לא בסידור/).waitFor();
  const [assigned] = await sql`select device_id from truck_assignments where delivery_id = ${a.id} and day = ${today}::date`;
  assert.equal(assigned.device_id, deviceId);
  // undo puts it back in the pool
  await page.getByRole("status").getByRole("button", { name: "ביטול" }).click();
  await pool.getByRole("button", { name: /קופסה מתקפלת 15 מ״ל/ }).waitFor();
  assert.equal((await sql`select count(*)::int as n from truck_assignments where delivery_id = ${a.id} and day = ${today}::date`)[0].n, 0);

  // a computed plan (seeded: Google is not connected here): reorder by the arrows, saved by hand with estimated times
  await app.call(API, "assignTrucks", { day: today, ids: [a.id, b.id], deviceId });
  await sql`insert into truck_day_plans (plant_id, device_id, day, stops, polyline, computed_at) values (${plantId}, ${deviceId}, ${today}::date, ${JSON.stringify([stop(a.id, "לקוח אלף"), stop(b.id, "לקוח בית")])}::jsonb, '', now())
            on conflict (device_id, day) do update set stops = excluded.stops, stale = false`;
  await page.reload({ waitUntil: "networkidle" });
  await lane.getByRole("listitem").first().getByText("קופסה מתקפלת 15 מ״ל").waitFor();
  await lane.getByRole("listitem").first().getByRole("button", { name: "להזיז למטה" }).click();
  await lane.getByText(/סדר ידני/).waitFor();
  const [plan] = await sql`select stops, manual from truck_day_plans where device_id = ${deviceId} and day = ${today}::date`;
  assert.deepEqual(plan.stops.map((s) => s.key), [b.id, a.id]);
  assert.equal(plan.manual, true);

  // the timeline shows the same stops
  await page.getByRole("tab", { name: "ציר זמן" }).click();
  await page.getByRole("table", { name: "ציר זמן" }).getByRole("row", { name: /משאית לוח/ }).waitFor();
  await page.getByRole("tab", { name: "רשימה" }).click();

  // the previous board is one click away
  await page.getByRole("button", { name: "הלוח הקודם" }).click();
  await page.getByRole("button", { name: "הלוח החדש" }).waitFor();
});
