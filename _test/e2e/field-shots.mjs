// צילומי מסך למדריכי השטח (לא בדיקה — כלי): מפעל הדגמה נקי, המשתמש הופך לעובד עם מכונות בהדפסה, אריזה ומשלוח, וכל מסך מצולם
// בכל אחת מארבע השפות, כמו שהעובד רואה אותו (טלפון / טאבלט). public/guide/img/field/<lang>/<name>.png — scripts/guide/field/content.mjs (img).
// הרצה: E2E_BROWSER=chromium E2E_PORT=8099 node _test/e2e/field-shots.mjs [lang...]
import fs from "node:fs";
import { BASE, startApp } from "./harness.mjs";

const langs = process.argv.slice(2).length
  ? process.argv.slice(2)
  : ["he", "en", "th", "hi"];
const app = await startApp();
const { page, sql } = app;
const API = "/src/lib/mes/api.ts";
const day = (n) =>
  new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const plantId = (
  await sql`select plant_id from members where user_id = 'dev-user' limit 1`
)[0].plant_id;
await sql`update plants set name = 'GOLD FLOW · Demo' where id = ${plantId}`.catch(
  () => {},
);

// פקע בהדפסה ופקע באריזה (כמו מנהל ששחרר לרצפה) — לפני שהמשתמש הופך לעובד
async function job(jobNo, customer, itemCode, description, centers) {
  const { id: orderId } = await app.call(API, "createOrder", {
    jobNo,
    orderNo: `SO-${jobNo.slice(-4)}`,
    customer,
    itemCode,
    description,
    qty: 8000,
    gross: 8400,
    dueDate: day(6),
  });
  const { id } = await app.call(API, "advanceOrder", {
    orderId,
    qty: 8000,
    gross: 8400,
  });
  await app.call(API, "saveRoute", { woId: id, centers });
  await app.call(API, "releaseWork", [id]);
  return id;
}
const printWo = await job(
  "251201",
  "Galil Boxes",
  "BOX-K22",
  "Gift box with window",
  ["print", "die", "glue", "pack"],
);
const packWo = await job("251202", "Sharon Bakery", "BAG-2", "Window bag", [
  "pack",
]);
{
  // מדפסת שילוט לדוגמה (כמו שמגדירים בהגדרות ← מדפסות), כדי שהחלון לא יראה "אין מדפסת"
  await sql`insert into printers (id, plant_id, name, queue_name, location) values (${crypto.randomUUID()}, ${plantId}, 'Zebra ZT230', 'zebra-floor', 'Floor') on conflict do nothing`;
  const pr = (
    await sql`select id from printers where plant_id = ${plantId} and active = true order by name limit 1`
  )[0]?.id;
  if (pr)
    for (const c of ["print", "die", "glue", "pack"])
      await sql`insert into station_printers (plant_id, center_id, printer_id, kind) values (${plantId}, ${c}, ${pr}, 'sign') on conflict (plant_id, center_id, kind) do update set printer_id = excluded.printer_id`;
}
// העובד: מכונה בהדפסה, באריזה ובממתין למשלוח, ומחסנאי (קבלת סחורה)
await sql`update members set role = 'operator', roles = '' where user_id = 'dev-user'`;
const machines =
  await sql`select distinct on (center_id) id, center_id from machines where plant_id = ${plantId} and active = true and center_id in ('print', 'pack', 'ship') order by center_id, name`;
for (const m of machines)
  await sql`insert into machine_grants (user_id, machine_id) values ('dev-user', ${m.id}) on conflict do nothing`;
await sql`insert into member_grants (plant_id, user_id, grant_id) values (${plantId}, 'dev-user', 'purchasing.receive') on conflict do nothing`.catch(
  (e) => console.warn("grant", e.message),
);
for (const mod of ["purchasing", "new_app"])
  await sql`insert into plant_modules (plant_id, module_id, enabled) values (${plantId}, ${mod}, true) on conflict (plant_id, module_id) do update set enabled = true`.catch(
    (e) => console.warn(mod, e.message),
  );
const printMachine = machines.find((m) => m.center_id === "print")?.id ?? "";

const TABLET = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const shots = [
  { name: "centers", path: "/centers", size: TABLET },
  {
    name: "queue",
    path: `/queue/print?machineId=${printMachine}`,
    size: TABLET,
  },
  { name: "station", path: `/station/${printWo}`, size: TABLET },
  {
    name: "pallet",
    path: `/station/${packWo}`,
    size: TABLET,
    act: async () => clickText(["st.newPallet"]),
  },
  {
    name: "material",
    path: `/queue/print?machineId=${printMachine}`,
    size: TABLET,
    act: async () => clickText(["mat.button"]),
  },
  { name: "ship-scan", path: "/ship-scan", size: PHONE },
  { name: "warehouse", path: "/m/warehouse", size: PHONE },
  { name: "receive", path: "/receive", size: PHONE },
];

let book = null;
async function clickText(keys) {
  for (const key of keys) {
    const label = String(book.ui[key] ?? "").split(" · {")[0];
    const btn = page.getByRole("button", { name: label }).first();
    if (await btn.count()) {
      await btn.click();
      await page.waitForTimeout(800);
    } else console.warn(`  no button "${label}"`);
  }
}

// חימום: הטעינה הראשונה של כל מסך מקמפלת אותו (Vite) — אחריה הצילום רואה את המסך ולא "טוען…"
for (const s of shots) {
  await page.goto(`${BASE}${s.path}`, { waitUntil: "load" }).catch(() => {});
  await page
    .waitForLoadState("networkidle", { timeout: 30_000 })
    .catch(() => {});
}
for (const lang of langs) {
  // העברית: מפה שטוחה; שאר הספרים: { ui }
  const mod = (await app.load(`/src/lib/i18n/${lang}.ts`))[lang];
  book = lang === "he" ? { ui: mod } : mod;
  await sql`update members set lang = ${lang} where user_id = 'dev-user'`;
  await page.evaluate((l) => {
    for (const k of Object.keys(localStorage))
      if (k.startsWith("nativ-lang")) localStorage.setItem(k, l);
    localStorage.setItem("nativ-lang:dev-user", l);
  }, lang);
  const out = `public/guide/img/field/${lang}`;
  fs.mkdirSync(out, { recursive: true });
  for (const s of shots) {
    try {
      await page.setViewportSize(s.size);
      await page.goto(`${BASE}${s.path}`, { waitUntil: "load" });
      await page
        .waitForLoadState("networkidle", { timeout: 15_000 })
        .catch(() => {});
      await page.waitForTimeout(1500);
      if (s.act) await s.act();
      await page.screenshot({ path: `${out}/${s.name}.png` });
      console.log(`✓ ${lang}/${s.name}`);
    } catch (e) {
      console.warn(`✗ ${lang}/${s.name}: ${e.message.split("\n")[0]}`);
    }
  }
}
await app.close();
process.exit(0);
