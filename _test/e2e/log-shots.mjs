// צילומי לשונית "יומן פעולות" (לא בדיקה; מריצים ידנית): SHOTS=<תיקייה> TAG=before|after
import { BASE, startApp } from "./harness.mjs";
const API = "/src/lib/mes/api.ts";
const out = process.env.SHOTS, tag = process.env.TAG || "shot";
const app = await startApp();
try {
  await app.call(API, "bootstrap", { plantName: "מפעל יומן פעולות" });
  const [{ id: plant }] = await app.sql`select id from plants limit 1`;
  const rows = [
    ["user", "דנה כהן — מנהלת משלוחים", "assignTrucks", { day: "2026-11-23", notes: ["M00121", "M00122", "M00123"], truck: "משאית 2" }, true, ""],
    ["bot", "בוט לוגיסטיקה", "computeDayPlan", { day: "2026-11-23", trucks: 3 }, true, ""],
    ["user", "משה לוי", "setNotePlace", { note: "M00121", address: "מבצע קדש 68, בני ברק — מרלוג מרכז הארץ, רמפה 4 בצד האחורי", lat: 32.0853, lng: 34.8338 }, true, ""],
    ["bot", "בוט לוגיסטיקה", "markDelivered", { note: "M00118" }, false, "אין לבוט: נמסרה בלי חתימה — רק אדם רשאי לסמן"],
    ["user", "דנה כהן — מנהלת משלוחים", "approveDayPlan", { day: "2026-11-23", approved: true }, true, ""],
    ["user", "משה לוי", "setStopNote", { stop: 3, note: "להתקשר לאבי בשער לפני ההגעה, אסור להיכנס עם נגרר" }, true, ""],
    ["bot", "בוט לוגיסטיקה", "feedback", {}, true, ""],
    ["user", "דנה כהן — מנהלת משלוחים", "decideDuplicate", { job: "180918", keep: "A" }, true, ""],
  ];
  let i = 0;
  for (const [kind, name, action, input, ok, error] of rows) {
    await app.sql`insert into delivery_actions (id, plant_id, at, actor_kind, actor_name, action, method, input, ok, error) values (${crypto.randomUUID()}, ${plant}, now() - ${`${(rows.length - i++) * 7} minutes`}::interval, ${kind}, ${name}, ${action}, 'POST', ${JSON.stringify(input)}::jsonb, ${ok}, ${error})`;
  }
  const { page } = app;
  await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
  await page.goto(`${BASE}/dispatch?view=log`, { waitUntil: "networkidle" });
  await page.waitForTimeout(2000);
  for (const [w, h, n] of [[1280, 900, "1280"], [390, 844, "phone"]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.waitForTimeout(800);
    const side = await page.evaluate(() => [...document.querySelectorAll("section, div, ul, table, details")].reduce((m, el) => Math.max(m, el.scrollWidth - el.clientWidth > 2 && getComputedStyle(el).overflowX !== "visible" ? el.scrollWidth - el.clientWidth : 0), 0));
    const doc = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log(tag, n, "sideways inner", side, "doc", doc);
    await page.screenshot({ path: `${out}/${tag}-${n}.png`, fullPage: true });
  }
} finally {
  await app.close();
}
