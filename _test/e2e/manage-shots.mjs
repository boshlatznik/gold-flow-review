// צילומי מסך ההגדרות המקובץ (הבעלים 14.12.2026, חלופה A שלב 1 — rules/manage-nav.ts): במחשב (1440×900) ובטלפון (390×844), לבעלים
// ולמנהל אדמיניסטרציה בלבד; גם פס "הקמת המפעל N / M" (מפעל שנפתח ב־/start) והחיפוש. בודק שאין גלילה לרוחב בטלפון.
//   node _test/e2e/manage-shots.mjs [תיקייה] [items|p46]  (ברירת מחדל: /tmp/qa/manage1; items — רק הפריטים של שלבים 2–3;
//   p46 — שלבים 4–6: ‎/orders‎, ‎/dispatch?view=settings‎, ‎/meals‎ והפריטים החדשים בהגדרות, 1440 ו־390;
//   p7 — שלב 7: תיבת הזמנות בחלקים, בוטים ומפתחות, /approvals עם הקישור, וההפניה של ‎?tab=partners‎ — בעלים, אדמיניסטרציה וייצור)
// שלבים 2–3: "חשבשבת" (מפעל בלי מודול legacy: כלי ההתאמה שם), "מדפסות", "תור ההדפסות" ושלבים ומכונות — 1440 ו־390 ("להציג בכל זאת").
import fs from "node:fs";
import { BASE, startApp } from "./harness.mjs";

const out = process.argv[2] || "/tmp/qa/manage1";
const onlyItems = process.argv[3] === "items";
const phases46 = process.argv[3] === "p46";
const phase7 = process.argv[3] === "p7";
fs.mkdirSync(out, { recursive: true });
const app = await startApp();
const problems = [];
try {
  await app.call("/src/lib/mes/api.ts", "bootstrap", { plantName: "מפעל הגדרות" });
  const { page, sql } = app;
  const [{ plant_id: plantId }] = await sql`select plant_id from members where user_id = 'dev-user'`;
  for (const id of ["meals", "attendance", "notify"]) {
    await sql`insert into plant_modules (plant_id, module_id, enabled) values (${plantId}, ${id}, true) on conflict (plant_id, module_id) do update set enabled = true`;
  }
  const [{ roles: saved }] = await sql`select roles from members where user_id = 'dev-user'`;
  const browser = page.context().browser();
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "he-IL", timezoneId: "Asia/Jerusalem" });
  await phone.route((url) => url.hostname !== "localhost" && url.hostname !== "127.0.0.1", (route) => route.abort());
  const phonePage = await phone.newPage();

  /** הדף פתוח ושקט; בטלפון — שום דבר לא רחב מהמסך */
  async function shot(p, name, path, { full = false } = {}) {
    await p.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
    await p.waitForTimeout(700);
    const wide = await p.evaluate(() => ({ doc: document.documentElement.scrollWidth, view: Math.round(window.visualViewport?.width ?? window.innerWidth) }));
    if (wide.doc > wide.view + 1) problems.push(`${name}: page ${wide.doc} wider than ${wide.view}`);
    await p.screenshot({ path: `${out}/${name}.png`, fullPage: full });
    console.log(`${name}.png`, JSON.stringify(wide));
  }
  /** בטלפון: לשונית שאינה לטלפון — "להציג בכל זאת", ואז אותה בדיקה */
  async function shotAnyway(p, name, path, { full = true } = {}) {
    await p.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
    const anyway = p.getByRole("button", { name: "להציג בכל זאת" });
    if (await anyway.count()) await anyway.first().click();
    await p.waitForTimeout(900);
    const wide = await p.evaluate(() => ({ doc: document.documentElement.scrollWidth, view: Math.round(window.visualViewport?.width ?? window.innerWidth) }));
    if (wide.doc > wide.view + 1) problems.push(`${name}: page ${wide.doc} wider than ${wide.view}`);
    await p.screenshot({ path: `${out}/${name}.png`, fullPage: full });
    console.log(`${name}.png`, JSON.stringify(wide));
  }
  async function as(roles) {
    await sql`update members set roles = ${roles} where user_id = 'dev-user'`;
    // הפרופיל שמור בדפדפן: טעינה אחת שמביאה את החדש
    for (const p of [page, phonePage]) {
      await p.goto(`${BASE}/manage`, { waitUntil: "networkidle" });
      await p.waitForTimeout(400);
    }
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await as("owner");
  if (phase7) {
    // מפתח פעיל לבוט הלוגיסטיקה, כדי שבטבלה תהיה שורה "פעיל · פנה לאחרונה" (נמחק בסוף)
    const [hadBot] = await sql`select plant_id from logistics_bot where plant_id = ${plantId}`;
    if (!hadBot) await sql`insert into logistics_bot (plant_id, key_hash, key_at, seen_at, created_by_name) values (${plantId}, ${"shot-" + "0".repeat(59)}, now() - interval '3 days', now() - interval '2 hours', 'צילום')`;
    const screens = [
      ["inbox-mail", "/manage?tab=inbox"],
      ["inbox-senders", "/manage?tab=inbox&sec=senders"],
      ["inbox-report", "/manage?tab=inbox&sec=report"],
      ["inbox-learning", "/manage?tab=inbox&sec=learning"],
      ["bots", "/manage?tab=bots"],
      ["list", "/manage"],
    ];
    for (const [name, path] of screens) {
      await shot(page, `owner-1440-${name}`, path, { full: true });
      await shotAnyway(phonePage, `owner-390-${name}`, path);
    }
    await shot(page, "owner-1440-approvals", "/approvals");
    await shot(phonePage, "owner-390-approvals", "/approvals");
    // הפניה ישנה: סיווג שולחי מיילים → תיבת הזמנות ← סיווג שולחים (העוגן נשמר)
    await page.goto(`${BASE}/manage?tab=partners#x`, { waitUntil: "networkidle" });
    await page.waitForTimeout(800);
    const moved = new URL(page.url());
    console.log(`redirect ?tab=partners#x → ${moved.pathname}${moved.search}${moved.hash}`);
    if (moved.searchParams.get("tab") !== "inbox" || moved.searchParams.get("sec") !== "senders") problems.push(`partners redirect: ${moved.href}`);
    // בוטים: קישור בתוך ההגדרות נפתח במקום
    await page.goto(`${BASE}/manage?tab=bots`, { waitUntil: "networkidle" });
    await page.locator('[data-bot="intake"] button').click();
    await page.waitForURL((u) => u.searchParams.get("sec") === "learning");
    for (const role of ["admin", "production"]) {
      await as(role);
      await shot(page, `${role}-1440-bots`, "/manage?tab=bots", { full: true });
      await shotAnyway(phonePage, `${role}-390-bots`, "/manage?tab=bots");
      if (role === "admin") {
        await shot(page, "admin-1440-inbox-mail", "/manage?tab=inbox", { full: true });
        await shot(page, "admin-1440-inbox-learning-asked", "/manage?tab=inbox&sec=learning", { full: true });
        await shot(page, "admin-1440-approvals", "/approvals");
      }
    }
    if (!hadBot) await sql`delete from logistics_bot where plant_id = ${plantId}`;
    await sql`update members set roles = ${saved} where user_id = 'dev-user'`;
    await phone.close();
    throw Object.assign(new Error("done"), { done: true });
  }
  // שלבים 2–3 (14.12.2026): הפריטים שזזו
  await shot(page, "owner-1440-hash", "/manage?tab=hash", { full: true });
  await shotAnyway(phonePage, "owner-390-hash", "/manage?tab=hash");
  // מדפסות: עורך אחד; תור ההדפסות: ריק, ואחרי זריעה של מסמך שמחכה, מסמך שנכשל ומדבקות (ניקוי בסוף)
  await shot(page, "owner-1440-printers", "/manage?tab=printers", { full: true });
  await shotAnyway(phonePage, "owner-390-printers", "/manage?tab=printers");
  await shot(page, "owner-1440-prints-empty", "/manage?tab=prints");
  const [printer] = await sql`select id from printers where plant_id = ${plantId} and active order by name limit 1`;
  const seeded = [];
  if (printer) {
    const rows = [
      { keep: true, format: "", status: "queued", detail: "תעודת משלוח 26/M00127 · מקור", error: "" },
      { keep: true, format: "", status: "failed", detail: "הזמנה 180053", error: "המדפסת לא ענתה" },
      { keep: false, format: "ql-raster", status: "queued", detail: "תווית מיכל 192380/1 · 12 מדבקות", error: "" },
      { keep: false, format: "ql-raster", status: "done", detail: "תווית מיכל 192381/1 · 4 מדבקות", error: "" },
    ];
    for (const r of rows) {
      const id = `shot-${crypto.randomUUID().slice(0, 8)}`;
      seeded.push(id);
      await sql`insert into print_jobs (id, plant_id, printer_id, center_id, status, detail, keep, format, error) values (${id}, ${plantId}, ${printer.id}, 'glue', ${r.status}, ${r.detail}, ${r.keep}, ${r.format}, ${r.error})`;
    }
  }
  await shot(page, "owner-1440-prints", "/manage?tab=prints", { full: true });
  await shotAnyway(phonePage, "owner-390-prints", "/manage?tab=prints");
  if (seeded.length) await sql`delete from print_jobs where id = any(${seeded})`;
  // שלבים ומכונות: מדפסת השלב — תצוגה וקישור ל"מדפסות" (בעלים)
  await page.goto(`${BASE}/manage?tab=stages`, { waitUntil: "networkidle" });
  await page.locator("[data-stage]").first().waitFor();
  await page.getByRole("button", { name: /^הדבקה/ }).first().click();
  await page.locator("[data-stage-printers]").first().scrollIntoViewIfNeeded();
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${out}/owner-1440-stages-printer.png` });
  if (phases46) {
    // שלבים 4–6 (14.12.2026): המסכים שיצאו מההגדרות, והפריטים החדשים
    const screens = [
      ["orders", "/orders"],
      ["dispatch-settings", "/dispatch?view=settings"],
      ["meals-daily", "/meals"],
      ["list", "/manage"],
      ["purge", "/manage?tab=purge"],
      ["wasign", "/manage?tab=wasign"],
      ["workhours", "/manage?tab=workhours"],
      ["numbering", "/manage?tab=numbering"],
      ["import", "/manage?tab=import"],
      ["modules", "/manage?tab=modules"],
      ["identity", "/manage?tab=identity"],
      ["people", "/manage?tab=people"],
      ["stages", "/manage?tab=stages"],
      ["meals-settings", "/manage?tab=meals"],
    ];
    for (const [name, path] of screens) {
      await shot(page, `owner-1440-${name}`, path, { full: true });
      await shotAnyway(phonePage, `owner-390-${name}`, path);
    }
    // הפניות ישנות: לאן הגיעו
    for (const tab of ["orders", "wos", "trucks", "subscription"]) {
      await page.goto(`${BASE}/manage?tab=${tab}`, { waitUntil: "networkidle" });
      await page.waitForTimeout(800);
      console.log(`redirect ?tab=${tab} → ${new URL(page.url()).pathname}${new URL(page.url()).search}`);
    }
    for (const role of ["production", "prepress"]) {
      await as(role);
      await shot(page, `${role}-1440-list`, "/manage", { full: true });
      await shot(phonePage, `${role}-390-list`, "/manage", { full: true });
    }
    await as("production");
    await shot(page, "production-1440-dispatch-settings", "/dispatch?view=settings", { full: true });
    await shot(phonePage, "production-390-dispatch-settings", "/dispatch?view=settings", { full: true });
    await sql`update members set roles = ${saved} where user_id = 'dev-user'`;
    await phone.close();
    throw Object.assign(new Error("done"), { done: true });
  }
  if (onlyItems) {
    await as("admin");
    await shot(page, "admin-1440-hash", "/manage?tab=hash", { full: true });
    await sql`update members set roles = ${saved} where user_id = 'dev-user'`;
    await phone.close();
    throw Object.assign(new Error("done"), { done: true });
  }
  await shot(page, "owner-1440", "/manage");
  // חיפוש
  await page.goto(`${BASE}/manage`, { waitUntil: "networkidle" });
  await page.getByRole("searchbox", { name: "חיפוש בהגדרות" }).fill("חשבשבת");
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/owner-1440-search.png` });
  await shot(phonePage, "owner-390", "/manage", { full: true });
  await shot(phonePage, "owner-390-meals", "/manage?tab=meals");
  await shot(phonePage, "owner-390-people-gate", "/manage?tab=people");
  // טאבלט (1024): הרשימה, והגדרה שנבחרה
  await page.setViewportSize({ width: 1024, height: 768 });
  await shot(page, "owner-1024", "/manage");
  await shot(page, "owner-1024-identity", "/manage?tab=identity");

  // מפעל שנפתח ב־/start: פס "הקמת המפעל N / M"
  await page.setViewportSize({ width: 1440, height: 900 });
  const [{ edition }] = await sql`select edition from plants where id = ${plantId}`;
  await sql`update plants set edition = 'pilot' where id = ${plantId}`;
  await page.evaluate(() => sessionStorage.clear());
  await shot(page, "owner-1440-setup", "/manage");
  await phonePage.evaluate(() => sessionStorage.clear());
  await shot(phonePage, "owner-390-setup", "/manage");
  await sql`update plants set edition = ${edition} where id = ${plantId}`;

  await as("admin");
  await shot(page, "admin-1440", "/manage");
  await shot(phonePage, "admin-390", "/manage", { full: true });
  await sql`update members set roles = ${saved} where user_id = 'dev-user'`;
  await phone.close();
} catch (e) {
  if (!e?.done) throw e;
} finally {
  await app.close();
}
if (problems.length) {
  console.error(problems.join("\n"));
  process.exitCode = 1;
}
