// The owner tab of /m on a phone (the owner 3.12: "אני לא רואה את המשאית, לא רואה את המסלול"). Not a test; run by hand:
//   E2E_BROWSER=chromium SHOTS=<dir> MAPLIBRE_DIR=<folder with maplibre-gl.js/.css 4.7.1> MAP_MODE=hang|abort|ok node _test/e2e/owner-home-shots.mjs
// Seeds a plant with the new app on, two vehicles, today's approved route of three stops (one delivered) and tomorrow's plan,
// a two-day-old point for one truck and none for the other. MapLibre is served from MAPLIBRE_DIR (no CDN here); the map style is
// left hanging (MAP_MODE=hang: a slow / stuck tile host, the phone's case), refused (abort: the library itself does not load) or
// answered with an empty style (ok).
import fs from "node:fs";
import { BASE, startApp } from "./harness.mjs";
const API = "/src/lib/mes/api.ts";
const out = process.env.SHOTS || ".";
const mode = process.env.MAP_MODE || "hang";
const libDir = process.env.MAPLIBRE_DIR || "";
const app = await startApp();
try {
  const { plantId } = await app.call(API, "bootstrap", { plantName: "מפעל דוגמה" });
  const [{ user_id: owner }] = await app.sql`select user_id from members where plant_id = ${plantId} limit 1`;
  await app.sql`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) values (${plantId}, 'new_app', true, 'צילום') on conflict do nothing`;
  await app.sql`insert into truck_settings (plant_id, depot_lat, depot_lng) values (${plantId}, 31.98, 34.77) on conflict (plant_id) do update set depot_lat = 31.98, depot_lng = 34.77`;
  const t1 = crypto.randomUUID();
  const t2 = crypto.randomUUID();
  await app.sql`insert into driver_devices (id, plant_id, name, created_by, kind) values (${t1}, ${plantId}, 'משאית 1 – ISUZU', ${owner}, 'vehicle'), (${t2}, ${plantId}, 'דוקאטו 6', ${owner}, 'vehicle')`;
  const ymd = (d) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date(Date.now() + d * 86400000));
  const stop = (key, customer, address, lat, lng, eta) => ({ key, noteIds: [key], docNos: [], customer, address, lat, lng, hours: "", windows: null, minutes: 20, warnings: [], blocked: false, skipped: false, eta, margin: null, estimated: false, pallets: 2, learned: false });
  // the first note is signed: delivered on the list, ✓ on the map
  const [{ id: signed }] = await app.sql`insert into deliveries (id, plant_id, doc_no, customer, status, pod_name, created_by) values (${crypto.randomUUID()}, ${plantId}, '26/M09001', 'לקוח ב', 'shipped', 'יוסי', ${owner}) returning id`.catch(async () => [{ id: "n-custb" }]);
  const today = [stop(signed, "לקוח ב", "המלאכה 4, חולון", 32.01, 34.78, new Date(Date.now() - 30 * 60000).toISOString()), stop("n-zahav", "לקוח ד", "האשל 7, קיסריה", 32.5, 34.9, new Date(Date.now() + 60 * 60000).toISOString()), stop("n-wis", "לקוח ו", "צרעה", 31.77, 35.0, new Date(Date.now() + 150 * 60000).toISOString())];
  await app.sql`insert into truck_day_plans (plant_id, device_id, day, status, stops, driver_name, depart_minute, received_at) values (${plantId}, ${t1}, ${ymd(0)}::date, 'approved', ${JSON.stringify(today)}::jsonb, 'שמואל', 450, now())`;
  const tomorrowDay = (() => {
    for (let i = 1; i < 6; i++) {
      const d = new Date(Date.now() + i * 86400000);
      const wd = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", weekday: "short" }).format(d);
      if (wd !== "Fri" && wd !== "Sat") return ymd(i);
    }
    return ymd(1);
  })();
  await app.sql`insert into truck_day_plans (plant_id, device_id, day, status, stops, driver_name) values (${plantId}, ${t2}, ${tomorrowDay}::date, 'draft', ${JSON.stringify([stop("n-tom", "פרי-גן", "הנגב 3, אשדוד", 31.8, 34.65, "")])}::jsonb, 'מוטי')`;
  await app.sql`insert into truck_points (device_id, plant_id, at, lat, lng) values (${t1}, ${plantId}, now() - interval '2 days', 31.98, 34.77)`;

  const { page } = app;
  const context = page.context();
  if (libDir) {
    await context.route(/cdn\.jsdelivr\.net\/npm\/maplibre-gl@[^/]+\/dist\/maplibre-gl\.(js|css)$/, (route) => {
      if (mode === "abort") return route.abort();
      const css = route.request().url().endsWith(".css");
      return route.fulfill({ status: 200, contentType: css ? "text/css" : "application/javascript", body: fs.readFileSync(`${libDir}/maplibre-gl.${css ? "css" : "js"}`) });
    });
  }
  await context.route(/tiles\.openfreemap\.org/, (route) => {
    if (mode === "hang") return; // never answered: the style (and so the map's "load") never finishes
    if (mode === "ok") return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ version: 8, sources: {}, layers: [{ id: "bg", type: "background", paint: { "background-color": "#f8f4f0" } }] }) });
    return route.abort();
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${BASE}/m?as=owner`, { waitUntil: "domcontentloaded" });
  await page.getByText("איפה המשאיות עכשיו").waitFor({ timeout: 60_000 });
  await page.waitForTimeout(Number(process.env.SHOT_WAIT || 6000));
  const pins = await page.locator('[data-testid="owner-map"] .maplibregl-marker').count();
  if (process.env.SHOT_DEBUG) console.log(JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('[data-testid="owner-map"] .maplibregl-marker')].map((e) => { const r = e.getBoundingClientRect(); const c = getComputedStyle(e); return [e.textContent, Math.round(r.x), Math.round(r.y), Math.round(r.width), c.opacity, c.visibility, c.position, e.style.transform]; }))));
  const mapText = await page.locator('[data-testid="owner-map"]').innerText().catch(() => "(no box)");
  console.log(JSON.stringify({ mode, pins, mapText, today: await page.locator('[data-testid="today-plan"]').count(), positions: await page.locator('[data-testid="positions"] li').allInnerTexts().catch(() => []) }));
  await page.screenshot({ path: `${out}/owner-${mode}.png`, fullPage: true });
  // the map box on its own, scrolled into view (a full-page capture can drop the transformed markers)
  const box = page.locator('[data-testid="owner-map"], [data-testid="owner-map-failed"]').first();
  await box.scrollIntoViewIfNeeded();
  await page.waitForTimeout(800);
  if (process.env.SHOT_DEBUG) console.log(JSON.stringify(await page.evaluate(() => { const m = document.querySelector('[data-testid="owner-map"] .maplibregl-marker'); if (!m) return null; const r = m.getBoundingClientRect(); const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); const chain = []; for (let e = m; e && e !== document.body; e = e.parentElement) { const c = getComputedStyle(e); chain.push([e.className, c.opacity, c.visibility, c.display, c.zIndex, c.position, Math.round(e.getBoundingClientRect().height)]); } return { rect: [r.x, r.y, r.width, r.height], top: top && (top.className || top.tagName), chain }; })));
  await box.screenshot({ path: `${out}/owner-${mode}-map.png` });
} finally {
  await app.close();
}
