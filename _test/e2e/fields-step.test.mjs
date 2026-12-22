// אשף ההקמה, שלב "שדות לכל תחנה" בדפדפן אמיתי (the owner 9.12): לשונית לכל תחנה, ההצעה היא מה שבמפעל הייחוס, שינוי שם, סוג, הסרה ×,
// "+ שדה", גרירה / חצים לסידור, "חזרה להצעה המקורית", ושמירה למפעל החדש בלבד.
// E2E_BROWSER=chromium node --test _test/e2e/fields-step.test.mjs
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { BASE, startApp } from "./harness.mjs";

const API = "/src/lib/mes/api.ts";
let app;

before(async () => {
  app = await startApp();
  await app.call(API, "bootstrap", { plantName: "מפעל חדש אשף דפדפן" });
  await app.page.setViewportSize({ width: 1200, height: 900 });
});
after(async () => {
  delete process.env.GOLD_REFERENCE_PLANT_ID;
  await app?.close();
});

test("fields step: tabs per station, the reference's fields proposed, rename / type / worker / remove / add / reorder / reset, save to the new plant only", async () => {
  const { page, sql } = app;
  // מפעל הייחוס: שדה "שדה הייחוס" בשטאנץ ראשון, "הבלטה" הוסרה
  await sql`insert into plants (id, name) values ('ref-e2e', 'ייחוס')`;
  await sql`insert into trait_layouts (plant_id, center_id) values ('ref-e2e', 'die')`;
  await sql`insert into trait_fields (plant_id, center_id, key, label, control, options, store, worker_edit, spec, position) values
    ('ref-e2e', 'die', 'f_ref1', 'שדה הייחוס', 'combo', '["כן","לא"]', '', true, '', 0),
    ('ref-e2e', 'die', 'knife', 'מידה סכין', 'text', '[]', '', false, '', 1),
    ('ref-e2e', 'die', 'note', 'הערות', 'text', '[]', '', true, '', 2)`;
  process.env.GOLD_REFERENCE_PLANT_ID = "ref-e2e";
  const refBefore = JSON.stringify(await sql`select center_id, key, label from trait_fields where plant_id = 'ref-e2e' order by position`);

  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  await page.evaluate(async () => {
    await import("/_test/e2e/fields-step-mount.tsx");
    window.__mountFieldsStep(["die", "print"]);
  });
  const root = page.locator("#fields-step-root");
  await root.getByRole("tablist").waitFor({ timeout: 60_000 });
  await root.getByRole("tab").first().waitFor({ timeout: 60_000 });
  const tabs = await root.getByRole("tab").allInnerTexts();
  assert.equal(tabs.length, 2, tabs.join());
  assert.match(tabs.join("|"), /שטאנץ/);
  assert.match(tabs.join("|"), /הדפסה/);

  // שטאנץ — מה שבמפעל הייחוס, לפי הסדר שלו
  await root.getByRole("tab", { name: /שטאנץ/ }).click();
  const labels = () => root.locator("[data-field] input:not([type=checkbox])").evaluateAll((els) => els.map((e) => e.value));
  assert.deepEqual(await labels(), ["שדה הייחוס", "מידה סכין", "הערות"]);
  assert.equal(await root.locator("[data-field]").first().getByRole("checkbox").isChecked(), true, "worker flag from the reference");

  // שינוי שם + סוג
  await root.locator("[data-field]").nth(1).locator("input").first().fill("מידה סכין (מ״מ)");
  await root.locator("[data-field]").nth(1).locator("select").first().selectOption("number");
  // סוג רשימה פותח אפשרויות
  await root.locator("[data-field]").nth(2).locator("select").first().selectOption("list");
  await root.locator("[data-field]").nth(2).locator("textarea").fill("תקין\nלבדוק");
  // + שדה
  await root.getByRole("button", { name: /שדה$/ }).click();
  assert.equal(await root.locator("[data-field]").count(), 4);
  await root.locator("[data-field]").nth(3).locator("input").first().fill("שדה חדש שלי");
  await root.locator("[data-field]").nth(3).locator("select").first().selectOption("yesno");
  // הסרה ×
  await root.getByRole("button", { name: "הסרת השדה שדה הייחוס" }).click();
  assert.deepEqual(await labels(), ["מידה סכין (מ״מ)", "הערות", "שדה חדש שלי"]);
  // סידור: גרירה אמיתית של השדה האחרון למעלה
  const handle = root.locator("[data-field]").nth(2).getByRole("button", { name: /גרירת השדה/ });
  const hb = await handle.boundingBox();
  const topBox = await root.locator("[data-field]").nth(0).boundingBox();
  await page.mouse.move(hb.x + hb.width / 2, hb.y + hb.height / 2);
  await page.mouse.down();
  await page.mouse.move(hb.x + hb.width / 2, topBox.y + 4, { steps: 8 });
  await page.mouse.up();
  assert.equal((await labels())[0], "שדה חדש שלי", `dragged to the top: ${await labels()}`);
  // סידור במקלדת: חץ למטה על הידית
  await root.locator("[data-field]").nth(0).getByRole("button", { name: /גרירת השדה/ }).focus();
  await page.keyboard.press("ArrowDown");
  assert.equal((await labels())[1], "שדה חדש שלי");
  // לשונית הדפוס לא הושפעה; חזרה להצעה המקורית רק בשטאנץ
  await root.getByRole("tab", { name: /הדפסה/ }).click();
  assert.ok((await root.locator("[data-field]").count()) >= 5, "print kept the code defaults");
  await root.getByRole("tab", { name: /שטאנץ/ }).click();
  await root.getByRole("button", { name: "חזרה להצעה המקורית" }).click();
  assert.deepEqual(await labels(), ["שדה הייחוס", "מידה סכין", "הערות"]);
  // עריכה שוב ושמירה
  await root.locator("[data-field]").nth(1).locator("input").first().fill("סכין סופי");
  await root.getByRole("button", { name: "שדה", exact: true }).click();
  await root.locator("[data-field]").nth(3).locator("input").first().fill("מה שהוספתי");
  // לא חורג מהמסך
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll");
  await root.getByRole("button", { name: "שמירה והמשך" }).click();
  await page.waitForFunction(() => window.__fieldsSaved === 2, null, { timeout: 30_000 });

  const mine = await sql`select center_id, label, control, worker_edit from trait_fields where plant_id <> 'ref-e2e' and center_id = 'die' order by position`;
  assert.deepEqual(mine.map((r) => r.label), ["שדה הייחוס", "סכין סופי", "הערות", "מה שהוספתי"]);
  assert.equal(mine[0].worker_edit, true);
  assert.equal(JSON.stringify(await sql`select center_id, key, label from trait_fields where plant_id = 'ref-e2e' order by position`), refBefore, "the reference plant is untouched");
  assert.ok((await sql`select 1 from trait_fields where plant_id <> 'ref-e2e' and center_id = 'print'`).length >= 5, "print saved with its defaults");
});

test("fields step on a phone (390): one column, no sideways scroll, every control at least 44 px, no station list given = all active stations", async () => {
  const { page } = app;
  await page.setViewportSize({ width: 390, height: 800 });
  await page.evaluate(() => window.__mountFieldsStep());
  const root = page.locator("#fields-step-root");
  await root.getByRole("tab").first().waitFor({ timeout: 60_000 });
  assert.ok((await root.getByRole("tab").count()) > 5, "all active stations");
  await root.getByRole("tab").first().click();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "no sideways scroll");
  const small = await root.locator("[data-field]").first().evaluate((el) => {
    const out = [];
    for (const c of el.querySelectorAll("input:not([type=checkbox]), select, button")) {
      const r = c.getBoundingClientRect();
      if (r.height < 43.5) out.push(`${c.tagName} ${Math.round(r.height)}`);
    }
    return out;
  });
  assert.deepEqual(small, [], "controls under 44 px");
  const names = await root.locator("[data-field]").first().locator("label").first().boundingBox();
  const row = await root.locator("[data-field]").first().boundingBox();
  assert.ok(names.width > row.width * 0.7, "the name field takes the row on a phone");
  for (const n of ["שמירה והמשך", "חזרה להצעה המקורית"]) assert.ok((await root.getByRole("button", { name: n }).boundingBox()).height >= 43.5, n);
});
