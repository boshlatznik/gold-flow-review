// Order route (approved design "הזמנה אחת, שני יעדים"): the acceptance flows end to end on a 390 px phone. Not a test; run by hand:
//   E2E_BROWSER=chromium SHOTS=<dir> node _test/e2e/order-route-sweep.mjs
// Seeds one order in two parts (part A pickup, 3 pallets ready; part B planned 3 pallets for truck 2 with 2 ready) and walks:
// the warehouse readiness for tomorrow, a double load scan, a claim refusal in /ship-scan, the owner's order search, and the one-flow
// pickup to the signature. Every screen is checked for sideways scrolling. Prints one JSON line per step; exits 1 on a failed step.
import { BASE, startApp } from "./harness.mjs";
const API = "/src/lib/mes/api.ts";
const PALLETS = "/src/lib/mes/pallet-api.ts";
const out = process.env.SHOTS || "";
const app = await startApp();
const steps = [];
const step = (name, ok, extra = {}) => {
  steps.push({ name, ok, ...extra });
  console.log(JSON.stringify({ name, ok, ...extra }));
};
const ymd = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(d);
try {
  const { plantId } = await app.call(API, "bootstrap", { plantName: "מפעל מסלול" });
  await app.sql`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) values (${plantId}, 'new_app', true, 'סריקה') on conflict do nothing`;
  const [{ user_id: owner }] = await app.sql`select user_id from members where plant_id = ${plantId} limit 1`;
  const t2 = crypto.randomUUID();
  await app.sql`insert into driver_devices (id, plant_id, name, created_by, kind) values (${t2}, ${plantId}, 'משאית 2', ${owner}, 'vehicle')`;
  const today = ymd(new Date());
  const { nextWorkingDay } = await app.load("/src/lib/mes/rules/owner-map.ts");
  const next = nextWorkingDay(today);
  const orderNo = `4821-${Math.floor(Math.random() * 1e5)}`;
  const job = async (item, total, pallets) => {
    const jobNo = String(690000 + Math.floor(Math.random() * 9000));
    const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo, customer: "לקוח אלף", itemCode: item, description: item, qty: total, gross: total, dueDate: next });
    const { id: woId } = await app.call(API, "advanceOrder", { orderId, qty: total, gross: total });
    await app.call(API, "saveRoute", { woId, centers: ["pack"] });
    await app.call(API, "releaseWork", [woId]);
    await app.call(API, "startSetup", { woId, machineId: `${plantId}-pack` });
    await app.call(API, "startRun", woId);
    const subs = [];
    for (const q of pallets) subs.push((await app.call(PALLETS, "createPallet", { woId, qty: q, print: false })).destWoNo);
    return { orderId, woId, jobNo, subs };
  };
  const a = await job("K-20", 1500, [500, 500, 500]);
  // another order of the same customer, for the dispatcher's step: its own order number
  const c = await (async () => {
    const jobNo = String(690000 + Math.floor(Math.random() * 9000));
    const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `C-${jobNo}`, customer: "לקוח אלף", itemCode: "K-50", description: "K-50", qty: 500, gross: 500, dueDate: next });
    const { id: woId } = await app.call(API, "advanceOrder", { orderId, qty: 500, gross: 500 });
    await app.call(API, "saveRoute", { woId, centers: ["pack"] });
    await app.call(API, "releaseWork", [woId]);
    await app.call(API, "startSetup", { woId, machineId: `${plantId}-pack` });
    await app.call(API, "startRun", woId);
    await app.call(PALLETS, "createPallet", { woId, qty: 500, print: false });
    return { orderId, jobNo };
  })();
  const b = await job("M-8", 1500, [500, 500]);
  await app.call(API, "setPartMethod", { orderId: a.orderId, part: 1, method: "pickup" });
  await app.call(API, "assignTrucks", { day: next, ids: [`order:${b.orderId}`], deviceId: t2 });
  await app.call(API, "setPlanQty", { orderId: b.orderId, part: 1, pallets: 3 });

  const { page } = app;
  await page.setViewportSize({ width: 390, height: 844 });
  const wide = async () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  const shot = async (n) => out && page.screenshot({ path: `${out}/${n}.png`, fullPage: true });

  // 1. the warehouse, tomorrow: "2 מוכנים · 1 עדיין בייצור"
  await page.goto(`${BASE}/m/warehouse?next=1`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /משאית 2/ }).click();
  await page.getByText("2 מוכנים · 1 עדיין בייצור").waitFor({ timeout: 30_000 }).catch(() => undefined);
  step("warehouse readiness tomorrow", (await page.getByText("2 מוכנים · 1 עדיין בייצור").count()) > 0, { wide: await wide() });
  await shot("1-warehouse-next");

  // 1b. the owner's order search on a phone
  await page.goto(`${BASE}/m?as=owner`, { waitUntil: "networkidle" });
  await page.getByRole("searchbox").or(page.getByLabel("חיפוש הזמנה")).first().fill(orderNo);
  await page.getByRole("button", { name: "חיפוש" }).click();
  await page.locator('[data-testid="order-search"] article').first().waitFor({ timeout: 30_000 });
  const lines = await page.locator("[data-line]").allInnerTexts();
  step("owner search: one row per part, no sideways scroll", lines.some((l) => l.startsWith("2 מוכנים · 1 עדיין בייצור")) && (await wide()) <= 0, { lines, wide: await wide() });
  await shot("4-owner-search");

  // 2. a double load scan today: the second answers with the first time, the counter stays
  await app.call(API, "assignTrucks", { day: today, ids: [`order:${b.orderId}`], deviceId: t2 });
  await page.goto(`${BASE}/m/warehouse`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /משאית 2/ }).click();
  const box = page.getByLabel("מספר משטח");
  for (let i = 0; i < 2; i++) {
    await box.fill(b.subs[0]);
    await page.getByRole("button", { name: "להעלות" }).click();
    await page.getByRole("status").first().waitFor();
    await page.waitForTimeout(800);
  }
  const flash = await page.getByRole("status").first().innerText();
  const [{ n: loads }] = await app.sql`select count(*)::int as n from pallet_loads l join work_orders w on w.id = l.wo_id where w.wo_no = ${b.subs[0]}`;
  step("double load scan", /כבר נסרק למשאית 2 ב־\d{2}:\d{2}/.test(flash) && loads === 1, { flash, loads, wide: await wide() });
  await shot("2-double-scan");

  // 3. a claim refusal in /ship-scan: a pallet already on an issued note → the note, its time, and an open button
  const draft = await app.call(API, "pickupIssue", { code: orderNo, woNos: [a.subs[2]], receiver: "בדיקה", weights: {}, hsCode: "" });
  const issued = draft.kind === "need" ? await app.call(API, "pickupIssue", { code: orderNo, woNos: [a.subs[2]], receiver: "בדיקה", weights: Object.fromEntries(draft.weights.map((w) => [w.itemCode, 5])), hsCode: "4819" }) : draft;
  await page.goto(`${BASE}/ship-scan`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /הקלד/ }).first().click().catch(() => undefined);
  const typed = page.locator('input[dir="ltr"]').last();
  await typed.fill(a.subs[2]);
  await typed.press("Enter");
  await page.locator("[data-claim]").waitFor({ timeout: 20_000 }).catch(() => undefined);
  const claimText = await page.getByRole("status").first().innerText().catch(() => "");
  step("claim refusal shows the note and time", (await page.locator("[data-claim]").count()) > 0 && claimText.includes(issued.docNo), { claimText, wide: await wide() });
  await shot("3-claim");

  // 5. the pickup in one flow: mark 2 (nothing pre-marked), receiver, issue, sign, other open notes offered
  await page.goto(`${BASE}/m/warehouse?pickup=1`, { waitUntil: "networkidle" });
  await page.getByLabel("מספר הזמנה, פקע או משטח").fill(orderNo);
  await page.getByRole("button", { name: "איתור" }).click();
  await page.locator('[data-step="pick"]').waitFor({ timeout: 30_000 });
  const checks = page.locator('[data-step="pick"] input[type="checkbox"]:not([disabled])');
  const preMarked = await page.locator('[data-step="pick"] input[type="checkbox"]:checked').count();
  const greyed = await page.locator('[data-step="pick"] [aria-disabled]').allInnerTexts();
  const markable = await checks.count();
  for (let i = 0; i < markable; i++) await checks.nth(i).check();
  await page.getByLabel("שם המקבל").fill("דני לוי");
  const fieldsOk = (await page.locator('[data-step="pick"] input:not([type="checkbox"])').count()) === 1;
  await shot("5a-pickup-pick");
  await page.getByRole("button", { name: /הפקה ומעבר לחתימה/ }).click();
  if (await page.getByText("משקל קרטון").count()) {
    for (const input of await page.locator('input[inputmode="decimal"]').all()) await input.fill("5");
    await page.getByRole("button", { name: /הפקה ומעבר לחתימה/ }).click();
  }
  await page.locator('[data-step="sign"]').waitFor({ timeout: 30_000 });
  const others = await page.locator('[data-step="sign"] fieldset input[type="checkbox"]').count();
  const pad = page.getByTestId("sign-pad");
  const r = await pad.boundingBox();
  await page.mouse.move(r.x + 20, r.y + r.height / 2);
  await page.mouse.down();
  for (let x = 30; x < r.width - 20; x += 15) await page.mouse.move(r.x + x, r.y + r.height / 2 + Math.sin(x / 10) * 15);
  await page.mouse.up();
  await shot("5b-pickup-sign");
  await page.getByRole("button", { name: /אישור מסירה/ }).click();
  await page.getByText(/נמסר · \d+ תעודות נחתמו/).waitFor({ timeout: 30_000 }).catch(() => undefined);
  const [note] = await app.sql`select d.status, d.delivery_method, d.pod_method, (select count(*)::int from truck_assignments t where t.delivery_id = d.id) as trucks from deliveries d join delivery_pallets dp on dp.delivery_id = d.id join work_orders w on w.id = dp.wo_id where w.wo_no = ${a.subs[0]} limit 1`;
  step("pickup in one flow", preMarked === 0 && markable === 2 && fieldsOk && others >= 1 && note?.status === "shipped" && note.delivery_method === "pickup" && note.pod_method === "warehouse" && note.trucks === 0, { preMarked, markable, greyed, fieldsOk, others, note, wide: await wide() });
  await shot("5c-pickup-done");

  // 6. the dispatcher (desktop): a pool job to the customer's pickup and back; a gate pin on the customer's place from the place search
  await app.sql`insert into customers (id, plant_id, name) values (${crypto.randomUUID()}, ${plantId}, 'לקוח אלף') on conflict do nothing`;
  const [cust] = await app.sql`select id from customers where plant_id = ${plantId} and name = 'לקוח אלף' limit 1`;
  const loc = crypto.randomUUID();
  await app.sql`insert into customer_ship_locations (id, plant_id, customer_id, label, address, lat, lng) values (${loc}, ${plantId}, ${cust.id}, 'מחסן', 'הרצל 1, רמלה', 31.92, 34.86)`;
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${BASE}/dispatch?view=day&day=${today}`, { waitUntil: "networkidle" });
  const pickupBtn = page.locator(`[data-pickup="order:${c.orderId}"]`);
  await pickupBtn.waitFor({ timeout: 30_000 });
  await pickupBtn.click();
  await page.getByTestId("pickup-parts").waitFor({ timeout: 20_000 });
  const listed = await page.getByTestId("pickup-parts").innerText();
  const [cp] = await app.sql`select delivery_method, device_id from truck_planned_jobs where order_id = ${c.orderId} and part = 1`;
  await page.getByTestId("pickup-parts").getByRole("button", { name: "חזרה למשלוח" }).first().click();
  await pickupBtn.waitFor({ timeout: 20_000 });
  step("board: pool job to pickup and back", listed.includes(c.jobNo) && cp?.delivery_method === "pickup" && cp.device_id === null, { listed });
  // the gate: Google's place search answered here (the server's fetch is this process's)
  const { generateKeyPairSync } = await import("node:crypto");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  process.env.GOOGLE_ROUTE_KEY_JSON = JSON.stringify({ client_email: "sa@x", project_id: "p", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) });
  const inner = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url instanceof Request ? url.url : url);
    const reply = (body) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    if (u.includes("oauth2")) return reply({ access_token: "t", expires_in: 3600 });
    if (u.includes("places.googleapis.com")) return reply({ places: [{ displayName: { text: "שער 3 אזור התעשייה" }, formattedAddress: "האומן 3, רמלה", location: { latitude: 31.925, longitude: 34.865 } }] });
    return inner(url, init);
  };
  await page.locator(`[data-place-open="order:${c.orderId}"]`).click();
  await page.locator(`[data-gate-open="${loc}"]`).click();
  const gateBox = page.getByRole("group", { name: /סיכת שער פריקה/ });
  await gateBox.getByRole("combobox").or(gateBox.locator("input")).first().fill("שער 3 רמלה");
  await page.getByText("שער 3 אזור התעשייה").first().waitFor({ timeout: 20_000 });
  await page.getByText("שער 3 אזור התעשייה").first().click();
  await page.waitForTimeout(1500);
  const [g] = await app.sql`select gate_lat, gate_lng, gate_label, address, lat from customer_ship_locations where id = ${loc}`;
  step("gate pin from the place search", g.gate_lat === 31.925 && g.gate_lng === 34.865 && g.address === "הרצל 1, רמלה" && g.lat === 31.92, { g, shown: await gateBox.innerText().catch(() => "") });
  await shot("6-gate");
  globalThis.fetch = inner;
} catch (e) {
  step("crash", false, { error: String(e?.stack || e).slice(0, 800) });
} finally {
  await app.close();
}
process.exit(steps.every((s) => s.ok) ? 0 : 1);
