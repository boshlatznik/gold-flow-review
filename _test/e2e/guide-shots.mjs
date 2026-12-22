// צילומי מסך למדריך המנהל (לא בדיקה — כלי): מפעל הדגמה נקי (מסד בזיכרון, נתוני ההדגמה של מפעל חדש), כל מסך שהמדריך מסביר.
// הרצה: E2E_PORT=8099 node _test/e2e/guide-shots.mjs [out-dir]   (ברירת מחדל: public/guide/img)
import fs from "node:fs";
import { BASE, startApp } from "./harness.mjs";

const out = process.argv[2] || "public/guide/img";
fs.mkdirSync(out, { recursive: true });
const only = (process.env.SHOTS || "").split(",").filter(Boolean);
const app = await startApp();
const { page, sql } = app;
await page.setViewportSize({ width: 1440, height: 900 });

const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
await sql`update plants set name = 'אות הזהב — הדגמה' where id = ${plantId}`.catch(() => {});
// נתוני ההדגמה נזרעו עם תאריכים קבועים (רובם כבר עברו): מזיזים קדימה, כדי שהמסכים ייראו כמו יום רגיל
const shift = (await sql`select (current_date - min(due_date))::int + 3 as d from orders where plant_id = ${plantId}`)[0].d;
await sql`update orders set due_date = due_date + ${shift}::int where plant_id = ${plantId}`;
await sql`update work_orders set due_date = due_date + ${shift}::int where plant_id = ${plantId} and due_date is not null`;
const wos = await sql`select w.id, w.wo_no, o.order_code from work_orders w join orders o on o.id = w.order_id where w.plant_id = ${plantId} and w.status = 'released' order by w.wo_no`;
const at = async (w) => (await sql`select center_id from route_steps where work_order_id = ${w.id} and status = 'active' limit 1`)[0]?.center_id;
let wo = wos[0];
for (const w of wos) if ((await at(w)) === "print") wo = w;
const center = (await at(wo)) ?? "print";
const API = "/src/lib/mes/api.ts";
// פקע בקדם־דפוס (לפרק קדם הדפוס)
const pre = await (async () => {
  const jobNo = "241120";
  const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: "SO-7870", customer: "קופסאות הגליל", itemCode: "BOX-K22", description: "קופסת מתנה עם חלון", qty: 6000, gross: 6300, dueDate: day(9) });
  await sql`update orders set center_traits = ${JSON.stringify({ die: { dot: "DOT 160286" } })} where id = ${orderId}`;
  const { id } = await app.call(API, "advanceOrder", { orderId, qty: 6000, gross: 6300 });
  await app.call(API, "saveRoute", { woId: id, centers: ["prepress", "print", "die", "glue", "pack"] });
  await app.call(API, "releaseWork", [id]);
  return id;
})();
// פקע שנפתחה וממתינה לשחרור (למסך השחרור)
{
  const o = (await sql`select o.id, o.qty_ordered, o.gross_qty from orders o where o.plant_id = ${plantId} and not exists (select 1 from work_orders w where w.order_id = o.id) order by o.job_no limit 1`)[0];
  const { id } = await app.call(API, "advanceOrder", { orderId: o.id, qty: Number(o.qty_ordered), gross: Number(o.gross_qty) });
  await app.call(API, "saveRoute", { woId: id, centers: ["print", "die", "glue", "pack"] });
}
// ריצה קודמת של אותו מק״ט (BAG-2) — כדי ש־241105 תהיה "הזמנה חוזרת" ותוצע העתקה
{
  const { id: orderId } = await app.call(API, "createOrder", { jobNo: "240871", orderNo: "SO-7402", customer: "מאפיית השרון", itemCode: "BAG-2", description: "שקית חלון לפרי", qty: 12000, gross: 12500, dueDate: day(-40) });
  await sql`update orders set center_traits = ${JSON.stringify({ print: { colorsFront: "4", pantones: "PMS 186 C" }, die: { dot: "DOT 158148" }, glue: { glueType: "הדבקה ישרה" } })} where id = ${orderId}`;
  const { id } = await app.call(API, "advanceOrder", { orderId, qty: 12000, gross: 12500 });
  await app.call(API, "saveRoute", { woId: id, centers: ["print", "die", "glue", "pack"] });
  await app.call(API, "releaseWork", [id]);
}
// מדפסות שילוט לתחנות (כמו שמגדירים בניהול → מדפסות)
// "networkidle" לא מגיע במסך התחנה (הוא מתעדכן כל הזמן): "load" ועוד רגע
await page.goto(`${BASE}/station/${wo.id}`, { waitUntil: "load" });
await page.waitForTimeout(2500);
{
  const pr = (await sql`select id from printers where plant_id = ${plantId} and active = true order by name limit 1`)[0]?.id;
  if (pr) for (const c of ["prepress", "print", "die", "glue", "pack"]) await sql`insert into station_printers (plant_id, center_id, printer_id, kind) values (${plantId}, ${c}, ${pr}, 'sign') on conflict (plant_id, center_id, kind) do update set printer_id = excluded.printer_id`;
}

// משימות לדוגמה: לכל תפקיד, בסטטוסים ובתאריכים שונים (כדי שהלוח וציר הזמן לא יהיו ריקים)
for (const [title, status, priority, role, start, due] of [
  ["לאשר מבלט חדש DOT 160286 מהספק", "todo", "high", "prepress", day(0), day(1)],
  ["להזמין קרטון דופלקס 350 גר׳ להזמנה של לקוח הדגמה", "doing", "normal", "admin", day(-1), day(2)],
  ["לבדוק גוון פנטון 186 מול דוגמה מאושרת", "waiting", "normal", "print", day(0), day(0)],
  ["ישיבת תכנון שבועית — סדר עבודות בשטאנץ", "todo", "normal", "production", day(1), day(1)],
  ["לשלוח הצעת מחיר מעודכנת ללקוח", "done", "low", "sales", day(-3), day(-2)],
  ["לתאם הובלה ליום חמישי", "todo", "high", "admin", day(2), day(3)],
]) {
  await sql`insert into tasks (id, plant_id, title, status, priority, assignee_role, start_date, due_date, created_by_name)
            values (${crypto.randomUUID()}, ${plantId}, ${title}, ${status}, ${priority}, ${role}, ${start}, ${due}, 'מנהל')`;
}

// מבלטים לדוגמה במחסן (במלאי, על מכונה, הוזמן, לתיקון)
for (const [dot, key, status, location, jobs, customer, sheets] of [
  ["DOT 160286", "160286", "stock", "מדף 3 · תא 12", 6, "קופסאות הגליל", 48200],
  ["DGLW6583", "DGLW6583", "machine", "", 14, "תה ירוק בע״מ", 212000],
  ["MY171593", "171593", "stock", "מדף 1 · תא 4", 9, "פארם צפון", 96500],
  ["DOT 167203", "167203", "ordered", "", 0, "", 0],
  ["132573", "132573", "repair", "מחסן תיקונים", 22, "מאפיית השרון", 540000],
]) {
  await sql`insert into dies (id, plant_id, dot, dot_key, status, location, legacy_jobs, legacy_customer, legacy_sheets, legacy_history, legacy_last_used)
            values (${crypto.randomUUID()}, ${plantId}, ${dot}, ${key}, ${status}, ${location}, ${jobs}, ${customer}, ${sheets}, ${jobs > 0}, ${jobs > 0 ? day(-jobs * 5) : null})`;
}

const shots = [];
const shot = (name, path, act = null, opts = {}) => shots.push({ name, path, act, opts });

shot("home", "/");
shot("menu", "/floor");
shot("tasks-mine", "/tasks?tab=mine");
shot("tasks-board", "/tasks?tab=board");
shot("tasks-list", "/tasks?tab=list");
shot("tasks-timeline", "/tasks?tab=timeline");
shot("tasks-rules", "/tasks?tab=rules");
shot("tasks-new", "/tasks", async () => {
  await page.getByRole("button", { name: /משימה חדשה/ }).first().click();
  await page.waitForTimeout(500);
});
shot("brief", "/brief");
shot("gantt", "/gantt");
shot("chart", "/chart");
shot("live", "/live");
shot("order", "/order");
shot("order-drafts", "/order", async () => {
  await page.getByRole("tab", { name: /^טיוטות/ }).click();
  await page.waitForTimeout(500);
});
shot("order-opened", "/order", async () => {
  await page.getByRole("tab", { name: "הזמנות שנפתחו" }).click();
  await page.waitForTimeout(800);
});
const openedRow = () => page.getByRole("region", { name: "הזמנות שנפתחו" }).locator("tbody tr").first();
shot("order-view", "/order", async () => {
  await page.getByRole("tab", { name: "הזמנות שנפתחו" }).click();
  await openedRow().click();
  await page.getByRole("button", { name: "שינוי הזמנה" }).waitFor();
});
shot("order-edit", "/order", async () => {
  await page.getByRole("tab", { name: "הזמנות שנפתחו" }).click();
  await openedRow().click();
  await page.getByRole("button", { name: "שינוי הזמנה" }).click();
  await page.getByRole("button", { name: "+ הוספת שורה" }).click();
  await page.waitForTimeout(400);
});
shot("approvals", "/approvals");
shot("ship", "/ship");
shot("ship-new", "/ship?view=new");
shot("customers", "/customers");
shot("open", "/open");
shot("open-selected", "/open", async () => {
  await page.locator("tbody tr").first().locator("input[type=checkbox]").check();
  await page.waitForTimeout(500);
});
shot("release", "/release");
shot("release-selected", "/release", async () => {
  await page.locator("tbody tr").first().click();
  await page.waitForTimeout(500);
});
shot("centers", "/centers");
shot("queue", `/queue/${center}`);
shot("station", `/station/${wo.id}`);
shot("station-prepress", `/station/${pre}`);
shot("station-run", `/station/${wo.id}`, async () => {
  const m = (await sql`select id from machines where plant_id = ${plantId} and center_id = 'print' order by name limit 1`)[0].id;
  await app.call(API, "startSetup", { woId: wo.id, machineId: m, since: "", operatorId: "" });
  await app.call(API, "startRun", wo.id);
  await page.reload({ waitUntil: "networkidle" });
  await page.waitForTimeout(800);
});
shot("station-pallet", `/station/${wo.id}`, async () => {
  await page.getByRole("button", { name: /משטח חדש/ }).first().click();
  await page.waitForTimeout(600);
});
shot("lookup", `/lookup?wo=${wo.id}`);
shot("lookup-search", "/lookup");
shot("dies", "/dies");
shot("inks", "/inks");
shot("quote", "/quote");
shot("printed", "/printed");
// הזמנות ופקעות יצאו מההגדרות (חלופה A שלב 4, 14.12.2026): /orders, /lookup
shot("orders", "/orders");
for (const tab of ["people", "stages", "printers", "price", "legacy", "inbox", "partners", "ai"]) shot(`manage-${tab}`, `/manage?tab=${tab}`);
shot("learn", "/learn");
// מדריכי המנהלים, שלב 2 (הבעלים 16.12.2026: "הוראות ההפעלה ... לכל התפקידים ... כולל המסכים"): כל מסך שהיה בלי פרק. המודולים פעילים בהדגמה
for (const mod of ["attendance", "purchasing", "meals", "ops_center", "ext_po", "gantt", "new_app", "logix_ops"])
  await sql`insert into plant_modules (plant_id, module_id, enabled) values (${plantId}, ${mod}, true) on conflict (plant_id, module_id) do update set enabled = true`.catch(() => {});
shot("items", "/items");
shot("wizard", "/wizard");
shot("hours", "/hours");
shot("purchasing", "/purchasing");
shot("requisitions", "/purchasing/requisitions");
shot("suppliers", "/purchasing/suppliers");
shot("ext-po", "/ext-po");
shot("meals", "/meals");
shot("ops", "/ops");
shot("incidents", "/incidents");
shot("downloads", "/downloads");
shot("setup-import", "/setup/import");
shot("setup-numbering", "/setup/numbering");
shot("dispatch", "/dispatch");
shot("m-home", "/m", null, { w: 390, h: 844 });

// ── פתיחת פקע לעומק (מדריך מנהל הייצור): הזמנה חוזרת, העתק מפקע, איחוד, דו צדדי. בסוף — האיחוד משנה את הנתונים
const rowOf = (jobNo) => page.locator("tbody tr").filter({ hasText: jobNo }).first();
shot("open-repeat", "/open", async () => {
  await rowOf("241105").locator("input[type=checkbox]").check();
  const box = page.getByText("העתק בהעברה לשחרור").first();
  await box.waitFor();
  await box.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(400);
});
shot("open-copy", "/open", async () => {
  await rowOf("241105").locator("input[type=checkbox]").check();
  await page.getByRole("button", { name: "העתק מפקע" }).click();
  await page.getByRole("heading", { name: "העתק מפקע" }).waitFor();
  await page.waitForTimeout(1200);
});
shot("open-twosided", "/open", async () => {
  await rowOf("241106").locator("select").selectOption("דו צדדי");
  await page.waitForTimeout(300);
});
shot("open-merge", "/open", async () => {
  await rowOf("241103").locator("input[type=checkbox]").check();
  await rowOf("241104").locator("input[type=checkbox]").check();
  await page.getByRole("button", { name: "איחוד פקעות" }).click();
  await page.getByText("פקע אחת, כמה חלקים על הגיליון").waitFor();
  await page.waitForTimeout(500);
});
shot("open-merged", "/open", async () => {
  await rowOf("241105").locator("input[type=checkbox]").check();
  await rowOf("241108").locator("input[type=checkbox]").check();
  await page.getByRole("button", { name: "איחוד פקעות" }).click();
  await page.getByText("פקע אחת, כמה חלקים על הגיליון").waitFor();
  await page.getByRole("button", { name: "פתיחת פקע מאוחדת" }).click();
  await page.getByText("נפתח איחוד · ממתין במסך השחרור").waitFor({ timeout: 20_000 });
  await page.waitForTimeout(500);
});
shot("phone-home", "/", null, { w: 390, h: 844 });
shot("phone-menu", "/floor", null, { w: 390, h: 844 });

for (const s of shots) {
  if (only.length && !only.includes(s.name)) continue;
  try {
    await page.setViewportSize({ width: s.opts.w || 1440, height: s.opts.h || 900 });
    await page.goto(`${BASE}${s.path}`, { waitUntil: "load", timeout: 60_000 });
    await page.waitForLoadState("networkidle", { timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(1500);
    if (s.act) await s.act();
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${out}/${s.name}.png` });
    console.log(`✓ ${s.name}`);
  } catch (e) {
    console.log(`! ${s.name} · ${String(e).slice(0, 160)}`);
  }
}
await app.close();
process.exit(0);
