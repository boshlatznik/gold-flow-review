// סידור יום, שעות בשעון ומפת המשאית, בדפדפן אמיתי (בעלים 9.11). גוגל לא נקרא כאן: הסידור נזרע במסד.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { BASE, startApp } from "./harness.mjs";

const API = "/src/lib/mes/api.ts";
const PALLETS = "/src/lib/mes/pallet-api.ts";
let app;
let plantId;

before(async () => {
  app = await startApp();
  await app.call(API, "bootstrap", { plantName: "מפעל סידור יום" });
  [{ id: plantId }] = await app.sql`select id from plants limit 1`;
});
after(async () => {
  await app?.close();
});

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());

async function issued(customer, address) {
  const jobNo = String(700000 + Math.floor(Math.random() * 99999));
  const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `DP-${jobNo}`, description: "קופסה", qty: 100, dueDate: today });
  const { id } = await app.call(API, "advanceOrder", { orderId, qty: 100, gross: 100 });
  await app.call(API, "saveRoute", { woId: id, centers: ["pack", "ship"] });
  await app.call(API, "releaseWork", [id]);
  await app.call(PALLETS, "createPallet", { woId: id, qty: 100, print: false });
  const note = await app.call(API, "createDelivery", { lines: [{ orderId, qty: 100 }], shipAddress: address });
  await app.call(API, "issueDelivery", { id: note.id });
  return note.id;
}

const stop = (key, customer, over = {}) => ({ key, noteIds: [key], docNos: [`M-${key}`], customer, address: `כתובת ${customer}`, lat: 32.1, lng: 34.8, hours: "", windows: null, minutes: 20, warnings: [], blocked: false, skipped: false, eta: `${today}T08:00:00Z`, margin: null, estimated: false, ...over });

test("the day plan screen: pick a truck, the order is changed by hand and marked as an estimate, approval locks it, what didn't fit stays with its reason, and it fits a phone", async () => {
  const { page, sql } = app;
  const a = await issued("לקוח אלף", "הרצל 1");
  await issued("לקוח בית", "ויצמן 2");
  const { pairCode } = await app.call(API, "addDriverDevice", { name: "משאית בדיקה" });
  assert.ok(pairCode);
  const [{ id: deviceId }] = await sql`select id from driver_devices where plant_id = ${plantId} and name = 'משאית בדיקה'`;

  // סידור משלוחים עבר ממסך הניהול למסך משלו, ונפתח מ"היום" (בעלים 17.11)
  await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
  await page.getByRole("link", { name: /סידור משלוחים/ }).first().click();
  // DISPATCH-V2: "יום" פותח את הלוח החדש (dispatch-board.test.mjs); הבדיקה הזו על הלוח הקודם
  await page.getByRole("button", { name: "הלוח הקודם" }).click();
  await page.getByText("החישוב עוד לא מחובר לגוגל").waitFor();
  await page.getByRole("group", { name: /משאית לתעודה/ }).first().getByRole("button", { name: "משאית בדיקה" }).click();
  await page.getByRole("region", { name: "סידור משאית בדיקה" }).getByRole("heading", { name: /1 תעודות/ }).waitFor();

  await sql`update truck_settings set depot_lat = 32.9 where plant_id = ${plantId}`;
  await sql`insert into truck_settings (plant_id, depot_address, depot_lat, depot_lng) values (${plantId}, 'המפעל', 32.9, 35.3) on conflict (plant_id) do update set depot_address = excluded.depot_address, depot_lat = excluded.depot_lat, depot_lng = excluded.depot_lng`;
  const stops = [stop("a", "לקוח אלף"), stop("b", "לקוח בית"), stop("c", "לקוח גימל", { skipped: true, eta: "", warnings: ["לא נכנסת בזמן: שעות הקבלה או סוף יום העבודה"] })];
  await sql`insert into truck_day_plans (plant_id, device_id, day, stops, polyline, computed_at) values (${plantId}, ${deviceId}, ${today}::date, ${JSON.stringify(stops)}::jsonb, '_p~iF~ps|U', now())`;
  await page.reload({ waitUntil: "networkidle" });
  const card = page.getByRole("region", { name: "סידור משאית בדיקה" });
  await card.getByText("לא נכנסת בזמן: שעות הקבלה או סוף יום העבודה").waitFor();

  await card.getByRole("button", { name: "לאחר את לקוח אלף" }).click();
  await card.getByText("סדר ידני, לא אושר").waitFor();
  const text = await card.innerText();
  assert.ok(text.indexOf("לקוח בית") < text.indexOf("לקוח אלף"), text);
  assert.match(text, /בערך/);

  await card.getByRole("button", { name: "אישור", exact: true }).click();
  await card.getByText(/אושר ע״י/).waitFor();
  assert.equal(await card.getByRole("button", { name: "לאחר את לקוח אלף" }).count(), 0, "an approved order is locked");

  await page.setViewportSize({ width: 375, height: 800 });
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(wide <= 0, `no sideways scroll at phone width: ${wide}px`);
  await page.setViewportSize({ width: 1280, height: 800 });
  assert.ok(a);
});

test("the map shows on the trucks screen; a share link opens without logging in, shows no customer, and ends when cancelled", async () => {
  const { page, sql, browser } = app;
  const [{ id: deviceId }] = await sql`select id from driver_devices where plant_id = ${plantId} and name = 'משאית בדיקה'`;
  await sql`insert into truck_points (device_id, plant_id, at, lat, lng) values (${deviceId}, ${plantId}, now() - interval '5 minutes', 32.1, 34.8), (${deviceId}, ${plantId}, now(), 32.2, 34.85) on conflict do nothing`;
  // הגדרות המשאיות — בסידור משלוחים (הגדרות חלופה A שלב 5, 14.12.2026)
  await page.goto(`${BASE}/dispatch?view=settings`, { waitUntil: "networkidle" });
  const truck = page.getByRole("region", { name: "משאית בדיקה" }).filter({ hasText: "שיתוף מיקום" });
  // הדפדפן של הבדיקות חוסם כל אתר חוץ מהמקומי, ולכן ספריית המפה לא נטענת כאן: בודקים שהמסך נשאר שמיש ואומר את זה
  await truck.getByText("המפה לא נטענה. המיקום האחרון בקישור למטה.").waitFor();
  await truck.getByRole("link", { name: "ניווט ב־Waze" }).waitFor();
  await truck.getByRole("button", { name: "יצירת קישור" }).click();
  const url = await truck.locator("bdi").filter({ hasText: "/t/" }).innerText();
  await truck.getByText(/קישור פעיל עד/).waitFor();

  const guest = await (browser ?? page.context().browser()).newContext();
  const tab = await guest.newPage();
  await tab.goto(url, { waitUntil: "networkidle" });
  await tab.getByRole("heading", { name: "משאית בדיקה" }).waitFor();
  assert.doesNotMatch(await tab.locator("body").innerText(), /לקוח/);

  await truck.getByRole("button", { name: "ביטול הקישור" }).click();
  await truck.getByText(/קישור פעיל עד/).waitFor({ state: "detached" });
  await tab.reload({ waitUntil: "networkidle" });
  await tab.getByText("הקישור כבר לא פעיל").waitFor();
  await guest.close();
});

test("hours on a clock: old text that can't be read is flagged and kept; picking replaces it with the line the note prints", async () => {
  const { page, sql } = app;
  const name = `לקוח שעון ${Math.floor(Math.random() * 9999)}`;
  const customerId = crypto.randomUUID();
  await sql`insert into customers (id, plant_id, name, address) values (${customerId}, ${plantId}, ${name}, 'הרצל 1')`;
  await sql`insert into customer_ship_locations (id, plant_id, customer_id, seq, label, address, contact_name, contact_phone, hours, needs_coord, coord_hours, customer_doc) values ('loc-clock', ${plantId}, ${customerId}, 1, 'מחסן', 'ויצמן 2', '', '', 'בוקר מוקדם', false, null, false)`;
  const jobNo = String(700000 + Math.floor(Math.random() * 99999));
  const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer: name, itemCode: `CK-${jobNo}`, description: "קופסה", qty: 100, dueDate: today });
  const { id } = await app.call(API, "advanceOrder", { orderId, qty: 100, gross: 100 });
  await app.call(API, "saveRoute", { woId: id, centers: ["pack", "ship"] });
  await app.call(API, "releaseWork", [id]);
  await app.call(PALLETS, "createPallet", { woId: id, qty: 100, print: false });
  await page.goto(`${BASE}/ship?view=new`, { waitUntil: "networkidle" });
  await page.getByRole("checkbox", { name: `בחירת פקע ${jobNo}` }).check();
  await page.getByRole("button", { name: /אפשרויות — בחירה/ }).click();
  await page.getByRole("listbox", { name: "מקומות אספקה" }).getByRole("option", { name: /מחסן/ }).click();
  const hours = page.getByRole("group", { name: "שעות אספקה" });
  await hours.getByTestId("hours-unread").waitFor();
  assert.match(await hours.innerText(), /בוקר מוקדם/);

  await hours.getByRole("button", { name: "+ בחירת שעות" }).click();
  assert.equal(await hours.getByTestId("hours-unread").count(), 0);
  assert.equal(await hours.getByRole("button", { name: "ראשון" }).getAttribute("aria-pressed"), "true");
  await hours.getByRole("button", { name: "שישי" }).click();
  await hours.getByLabel("עד שעה, חלון 1").fill("15:30");
  await hours.getByRole("button", { name: "ראשון" }).waitFor();
  await page.getByRole("button", { name: "העבר לטיוטה" }).click();
  await page.waitForURL(/\/ship\/[^/?]+/);
  const noteId = new URL(page.url()).pathname.split("/").pop();
  const [row] = await sql`select ship_info from deliveries where id = ${noteId}`;
  assert.match(row.ship_info, /^שעות קבלה א׳–ו׳ 7:00–15:30/, row.ship_info);
});

test("a customer signs from a link without logging in, the note closes at once, the office sees it was by link, and the link is dead", async () => {
  const { page, sql, browser } = app;
  const id = await issued("לקוח קישור דפדפן", "הרצל 7");
  await page.goto(`${BASE}/ship/${id}`, { waitUntil: "networkidle" });
  const box = page.getByRole("region", { name: "קישור חתימה ללקוח" });
  await box.getByRole("button", { name: "קישור חתימה ללקוח" }).click();
  const url = await box.getByTestId("sign-link-url").innerText();
  assert.match(await box.getByRole("link", { name: "שליחה ב־WhatsApp" }).getAttribute("href"), /^https:\/\/wa\.me\//);

  const guest = await (browser ?? page.context().browser()).newContext({ viewport: { width: 375, height: 800 } });
  const tab = await guest.newPage();
  await tab.goto(url, { waitUntil: "networkidle" });
  await tab.getByText("לקוח קישור דפדפן").waitFor();
  assert.doesNotMatch(await tab.locator("body").innerText(), /₪|מחיר/);
  await tab.getByRole("button", { name: "אישור", exact: true }).click();
  await tab.getByRole("alert").filter({ hasText: "כותבים שם מלא" }).waitFor();
  await tab.getByLabel("שם מלא").fill("דנה לוי");
  const pad = await tab.getByTestId("sign-pad").boundingBox();
  await tab.mouse.move(pad.x + 20, pad.y + 40);
  await tab.mouse.down();
  for (let i = 1; i <= 20; i++) await tab.mouse.move(pad.x + 20 + i * 12, pad.y + 40 + (i % 2) * 40);
  await tab.mouse.up();
  await tab.getByRole("button", { name: "אישור", exact: true }).click();
  await tab.getByRole("heading", { name: "תודה, הקבלה נרשמה." }).waitFor();

  const [row] = await sql`select status, pod_signer, pod_method from deliveries where id = ${id}`;
  assert.deepEqual({ ...row }, { status: "shipped", pod_signer: "דנה לוי", pod_method: "link" });
  await page.reload({ waitUntil: "networkidle" });
  await page.getByText("נחתם בקישור", { exact: false }).first().waitFor();
  await tab.goto(url, { waitUntil: "networkidle" });
  await tab.getByRole("heading", { name: "הקישור כבר לא פעיל" }).waitFor();
  await guest.close();
});

test("the week screen: seven days, a job waiting for shipping is planned for tomorrow on a truck, and it shows on that day and on the day screen", async () => {
  const { page, sql } = app;
  const jobNo = String(700000 + Math.floor(Math.random() * 99999));
  const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח שבוע", itemCode: `WK-${jobNo}`, description: "קופסה", qty: 100, dueDate: today });
  const { id } = await app.call(API, "advanceOrder", { orderId, qty: 100, gross: 100 });
  await app.call(API, "saveRoute", { woId: id, centers: ["pack", "ship"] });
  await app.call(API, "releaseWork", [id]);
  await app.call(PALLETS, "createPallet", { woId: id, qty: 100, print: false });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/dispatch?view=week`, { waitUntil: "networkidle" });
  const days = page.getByRole("region", { name: "ימי השבוע" });
  // טבלה: עמודה לכל יום, ועמודת המשאית
  await days.getByRole("columnheader").first().waitFor();
  assert.equal(await days.getByRole("columnheader").count(), 8);
  const tomorrow = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date(Date.now() + 86_400_000));
  await page.getByRole("combobox", { name: `יום לפקע ${jobNo}` }).selectOption(tomorrow);
  await page.getByRole("combobox", { name: `משאית לפקע ${jobNo}` }).selectOption({ label: "משאית בדיקה" });
  await page.getByText(/משובץ ל/).first().waitFor();
  assert.match(await days.innerText(), new RegExp(`פקע ${jobNo}`));
  const [row] = await sql`select day::text as day from truck_planned_jobs where order_id = ${orderId}`;
  assert.equal(row.day, tomorrow);
  await page.goto(`${BASE}/dispatch?board=classic&day=${tomorrow}`, { waitUntil: "networkidle" });
  await page.getByText(`משובצות מראש, עוד בלי תעודה: פקע ${jobNo} · לקוח שבוע`).waitFor();
});

test("coordination: the office sends from the day screen, the customer answers on a phone without logging in, and the answer shows in the plan", async () => {
  const { page, sql, browser } = app;
  const tomorrow = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date(Date.now() + 86_400_000));
  const [{ id: deviceId }] = await sql`select id from driver_devices where plant_id = ${plantId} and name = 'משאית בדיקה'`;
  const jobNo = String(700000 + Math.floor(Math.random() * 99999));
  const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח תיאום דפדפן", itemCode: `CF-${jobNo}`, description: "קופסה", qty: 100, dueDate: today });
  await sql`update orders set spec = ${JSON.stringify({ shipAddress: "הרצל 1", shipToCity: "נתניה", shipToContact: "יוסי", shipToPhone: "050-1111111" })} where id = ${orderId}`;
  await app.call(API, "planJob", { day: tomorrow, orderId, deviceId });
  await page.goto(`${BASE}/dispatch?board=classic&day=${tomorrow}`, { waitUntil: "networkidle" });
  const box = page.getByRole("group", { name: "תיאום עם הלקוחות" });
  await box.getByText("לקוח תיאום דפדפן").waitFor();
  await box.getByText("לא נשלח").first().waitFor();
  await box.getByRole("button", { name: "תיאום ב־WhatsApp עם לקוח תיאום דפדפן" }).click();
  await box.getByText("נשלח ב־WhatsApp, עוד לא ענה").waitFor();
  const [sentRow] = await sql`select count(*)::int as n from stop_confirmations where ref_id = ${orderId} and revoked_at is null`;
  assert.equal(sentRow.n, 1);

  const { token } = await app.call(API, "createStopConfirm", { kind: "order", id: orderId, day: tomorrow, via: "whatsapp" });
  const guest = await (browser ?? page.context().browser()).newContext({ viewport: { width: 375, height: 800 } });
  const tab = await guest.newPage();
  await tab.goto(`${BASE}/c/${token}`, { waitUntil: "networkidle" });
  await tab.getByText(`פקע ${jobNo} מוכנה`, { exact: false }).waitFor();
  assert.equal(await tab.getByLabel("איש קשר").inputValue(), "יוסי");
  await tab.getByLabel("מבקש/ת שינוי").check();
  await tab.getByLabel("אפשר לקבל משעה").fill("10:00");
  await tab.getByLabel("עד שעה").fill("11:00");
  await tab.getByLabel("הערה (לא חובה)").fill("רק מהשער האחורי");
  await tab.getByRole("button", { name: "שליחה" }).click();
  await tab.getByRole("heading", { name: "תודה, התשובה נשלחה לאות הזהב." }).waitFor();
  const wide = await tab.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(wide <= 0, `no sideways scroll on the customer's phone: ${wide}px`);
  await guest.close();

  await page.reload({ waitUntil: "networkidle" });
  await box.getByText("ביקש שינוי · 10:00–11:00 · רק מהשער האחורי").waitFor();
});

test("pairing from the phone: the request shows on the trucks screen, the office approves it with a name, and the phone gets its key", async () => {
  const { page } = app;
  const post = (action, body) => fetch(`${BASE}/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
  const { secret } = await post("request", { name: "משאית מהטלפון", model: "samsung SM-A155F" });
  assert.equal((await post("claim", { secret })).status, "waiting");

  // הגדרות המשאיות — בסידור משלוחים (הגדרות חלופה A שלב 5, 14.12.2026)
  await page.goto(`${BASE}/dispatch?view=settings`, { waitUntil: "networkidle" });
  const box = page.getByRole("region", { name: "טלפונים שמבקשים להתחבר" });
  await box.getByText("samsung SM-A155F", { exact: false }).waitFor();
  await box.getByLabel("שם המשאית").fill("משאית 7");
  await box.getByRole("button", { name: "אישור" }).click();
  await box.waitFor({ state: "detached" });
  await page.getByText("משאית 7").first().waitFor();

  const got = await post("claim", { secret });
  assert.equal(got.status, "approved");
  assert.equal(got.name, "משאית 7");
  assert.match(got.token, /^ndr_/);
});

test("departure time is part of the plan (owner 17.11): today it starts no earlier than now, a manager sets it for one day, and settings live in the truck tab", async () => {
  const { page } = app;
  await page.goto(`${BASE}/dispatch?board=classic`, { waitUntil: "networkidle" });
  const card = page.getByRole("region", { name: "סידור משאית בדיקה" });
  const input = card.getByLabel("שעת יציאה, משאית בדיקה");
  await input.waitFor();
  const now = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
  assert.ok((await input.inputValue()) >= (now > "07:30" ? now.slice(0, 4) : "07:30"), "not before now");
  await input.fill("23:55");
  await page.getByText(/לפי ההגדרות \(07:30\)/).waitFor();
  const [{ depart_minute }] = await app.sql`select depart_minute from truck_day_plans where plant_id = ${plantId} and day = ${today}::date and device_id = (select id from driver_devices where name = 'משאית בדיקה' and plant_id = ${plantId})`;
  assert.equal(Number(depart_minute), 23 * 60 + 55);
  await page.getByText(/לפי ההגדרות \(07:30\)/).click();
  await page.getByText(/לפי ההגדרות \(07:30\)/).waitFor({ state: "detached" });

  // הגדרות המשאיות עברו לסידור משלוחים (הגדרות חלופה A שלב 5): הקישור הישן מפנה לשם
  await page.goto(`${BASE}/manage?tab=trucks`, { waitUntil: "networkidle" });
  await page.waitForURL(/\/dispatch\?view=settings/);
  await page.getByRole("region", { name: "הגדרות החישוב" }).getByLabel(/יציאה מהמפעל/).waitFor();
  await page.goto(`${BASE}/manage?tab=dayplan`, { waitUntil: "networkidle" });
  await page.waitForURL(/\/dispatch/);
});
