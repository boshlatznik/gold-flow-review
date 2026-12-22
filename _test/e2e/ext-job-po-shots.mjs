// צילומי מסך של "עבודה אצל ספקים" (לא בדיקה; מריצים ידנית): SHOTS=<תיקייה> E2E_BROWSER=chromium node _test/e2e/ext-job-po-shots.mjs
// נתונים מזויפים: שני שלבים "אצל ספק" אצל אותו ספק ושלב שלישי אצל ספק אחר. מצלם את ההזמנה במחשב ובטלפון, ומדפיס אותה ל־PDF במדיית הדפסה (A4).
import { BASE, startApp } from "./harness.mjs";
const API = "/src/lib/mes/api.ts";
const MODS = "/src/modules/api.ts";
const EXT = "/src/modules/ext_po/api.ts";
const TRAITS = "/src/lib/mes/traits-api.ts";
const FIELDS = "/src/lib/mes/api/trait-fields.ts";
const out = process.env.SHOTS || ".";
const app = await startApp();
try {
  const { plantId } = await app.call(API, "bootstrap", { plantName: "מפעל דוגמה" });
  await app.call(MODS, "setModule", { id: "ext_po", enabled: true });
  const stage = async (name) => {
    const { id } = await app.call(API, "createStage", { name, column: 1 });
    await app.call(API, "updateStage", { id, outsource: true });
    return id;
  };
  const s1 = await stage("הקמה");
  const s2 = await stage("ליטוש");
  const s3 = await stage("ריקוע");
  const pa = "part-a", pb = "part-b";
  await app.sql`insert into partners (id, plant_id, name, role) values (${pa}, ${plantId}, 'אריזות הצפון', 'supplier'), (${pb}, ${plantId}, 'ריקועים בע״מ', 'supplier')`;
  for (const [c, n, p] of [[s1, "קו הקמה", pa], [s2, "ליטוש", pa], [s3, "מכבש", pb]]) await app.sql`insert into machines (id, plant_id, center_id, name, partner_id) values (${plantId + n}, ${plantId}, ${c}, ${n}, ${p})`;
  await app.call(FIELDS, "saveTraitFields", { centerId: s1, fields: [{ key: "kind", label: "סוג הקמה", control: "text" }, { key: "glue", label: "דבק", control: "text" }, { key: "note", label: "הערות מיוחדות", control: "text" }] });
  await app.call(FIELDS, "saveTraitFields", { centerId: s3, fields: [{ key: "depth", label: "עומק ריקוע", control: "text" }, { key: "block", label: "גלופה", control: "text" }] });
  for (const [c, p] of [[s1, pa], [s2, pa], [s3, pb]]) await app.call(EXT, "extSetStageSupplier", { centerId: c, partnerId: p });
  const { id: orderId } = await app.call(API, "createOrder", { jobNo: "1003601", orderNo: "PO-7781", customer: "לקוח", itemCode: "BOX-2240", description: "קופסת מתנה עם חלון", qty: 4000, gross: 4200, dueDate: "2026-12-30" });
  const { id: woId } = await app.call(API, "advanceOrder", { orderId, qty: 4000, gross: 4200 });
  await app.call(API, "saveRoute", { woId, centers: ["print", s1, s2, s3, "ship"] });
  await app.call(TRAITS, "saveTraits", { woId, centerId: s1, values: { kind: "ידנית, 4 פינות", glue: "חם", note: "לארוז 50 בחבילה, לא לערום יותר מ־1.2 מ׳" } });
  await app.call(TRAITS, "saveTraits", { woId, centerId: s3, values: { depth: "0.5 מ״מ", block: "G-77 (במלאי אצלנו)" } });
  await app.call(API, "releaseWork", [woId]);
  const list = await app.call(EXT, "extJobOrders", {});
  const a = list.find((r) => r.supplierName === "אריזות הצפון");
  await app.call(EXT, "extJobApprove", { id: a.id });
  const { page } = app;
  for (const [path, name, w, h] of [
    [`/ext-po/${a.id}`, "order-desktop", 1440, 1000],
    [`/ext-po/${a.id}`, "order-phone", 390, 844],
    ["/ext-po", "list-desktop", 1440, 900],
    ["/ext-po", "list-phone", 390, 844],
  ]) {
    await page.setViewportSize({ width: w, height: h });
    await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
    await page.waitForSelector("[data-ext-sheet], [data-ext-stages]", { timeout: 20000 });
    await page.waitForTimeout(800);
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log(name, "sideways", sideways);
    await page.screenshot({ path: `${out}/${name}.png`, fullPage: true });
  }
  // ההדפסה: מדיית print, A4 — כמו כפתור "הדפסה (A4)"
  for (const [name, w] of [["order-print-desktop", 1440], ["order-print-phone", 390]]) {
    await page.setViewportSize({ width: w, height: 900 });
    await page.goto(`${BASE}/ext-po/${a.id}`, { waitUntil: "networkidle" });
    await page.waitForSelector("[data-ext-sheet]");
    await page.emulateMedia({ media: "print" });
    await page.addStyleTag({ content: "@page { size: A4; margin: 0; }" });
    const hidden = await page.evaluate(() => ["[data-ext-actions]", "[data-ext-send]"].map((s) => { const el = document.querySelector(s); return el ? getComputedStyle(el).display : "none"; }));
    console.log(name, "actions hidden in print:", hidden.join(","));
    await page.pdf({ path: `${out}/${name}.pdf`, format: "A4", printBackground: true });
    await page.screenshot({ path: `${out}/${name}.png`, fullPage: true });
    await page.emulateMedia({ media: "screen" });
  }
} finally {
  await app.close();
}
