// בדיקות דפדפן (לא מסד מזויף): תור קדם־דפוס, מדבקות בהדבקה, וגרירת הזמנה 660080 למסך פתיחת ההזמנה.
// npm run test:e2e
import assert from "node:assert/strict";
import fs from "node:fs";
import { after, before, test } from "node:test";
import { BASE, startApp } from "./harness.mjs";
import { measureAlign } from "./align.mjs";

const API = "/src/lib/mes/api.ts";
const MOVE_PRINT = "הדפס שוב";
const PRINTERS = "/src/lib/mes/printer-api.ts";

/** מסך ההצעות נפתח ברשימה; "+ הצעה חדשה" פותח טיוטה עם מספר והרשימה נסגרת (בעלים 26.10) */
async function newQuote(page) {
  await page.getByRole("button", { name: "+ הצעה חדשה" }).click();
  await page.getByRole("button", { name: "כל ההצעות" }).waitFor();
}
let app;

before(async () => {
  app = await startApp();
  await app.call(API, "bootstrap", { plantName: "מפעל בדיקות דפדפן" });
});
after(async () => {
  await app?.close();
});

/** פקע משוחררת עם ניתוב; מחזיר מספר פקע ומזהה */
/** אחרי תוויות מיכל ידניות המסך שואל "לקדם את המתויגים?" (בעלים 17.11): "לא" — נשארות בתחנה, כמו עד אז */
async function keepLabelled(page) {
  const ask = page.getByRole("alertdialog", { name: "לקדם את המתויגים?" });
  await ask.waitFor();
  await ask.getByRole("button", { name: "לא, נשארות כאן" }).click();
  await ask.waitFor({ state: "detached" });
}

async function job({ item, due, centers, dot = "" }) {
  const jobNo = String(700000 + Math.floor(Math.random() * 99999));
  const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח דפדפן", itemCode: item, description: item, qty: 1000, gross: 1000, dueDate: due });
  if (dot) await app.sql`update orders set center_traits = ${JSON.stringify({ die: { dot } })} where id = ${orderId}`;
  const { id } = await app.call(API, "advanceOrder", { orderId, qty: 1000, gross: 1000 });
  await app.call(API, "saveRoute", { woId: id, centers });
  await app.call(API, "releaseWork", [id]);
  return { jobNo, id };
}

/** סדר הופעת מספרי הפקע בתור */
async function shownOrder(jobNos) {
  const text = await app.page.locator("body").innerText();
  return jobNos.filter((n) => text.includes(n)).sort((a, b) => text.indexOf(a) - text.indexOf(b));
}

test("prepress queue in the browser: by due date (default), then grouped by DOT — earliest due group first, by date inside", async () => {
  const { page } = app;
  const a = await job({ item: "Q-A", due: "2026-12-01", centers: ["prepress", "print", "die"], dot: "111111" });
  const b = await job({ item: "Q-B", due: "2026-12-05", centers: ["prepress", "print", "die"], dot: "222222" });
  const c = await job({ item: "Q-C", due: "2026-12-10", centers: ["prepress", "print", "die"], dot: "DOT 111111" });
  const nos = [a.jobNo, b.jobNo, c.jobNo];
  await page.evaluate(() => localStorage.removeItem("nativ-queue-sort"));
  await page.goto(`${BASE}/queue/prepress`, { waitUntil: "networkidle" });
  await page.getByText(c.jobNo).first().waitFor();
  assert.deepEqual(await shownOrder(nos), [a.jobNo, b.jobNo, c.jobNo], "by due date");
  // משתמש, 18.10: הלקוח מימין (ראשון), המק״ט בעמודה נפרדת
  await page.getByRole("columnheader", { name: "לקוח · עבודה", exact: true }).waitFor();
  await page.getByRole("columnheader", { name: "מק״ט", exact: true }).waitFor();
  const cells = await page.locator("button", { hasText: a.jobNo }).first().evaluate((row) => [...row.children].filter((c) => getComputedStyle(c).display !== "none").map((c) => c.innerText.trim()));
  const at = cells.findIndex((c) => c === "Q-A");
  assert.ok(at > 0, `item code in its own cell: ${JSON.stringify(cells)}`);
  assert.equal(cells[at - 1], "לקוח דפדפן · Q-A", "customer first, then the work (here the description is the item name) — no item code tacked on");
  await page.getByRole("columnheader", { name: /DOT/ }).click();
  await page.waitForFunction(() => localStorage.getItem("nativ-queue-sort") === "dot");
  assert.deepEqual(await shownOrder(nos), [a.jobNo, c.jobNo, b.jobNo], "grouped by DOT (two spellings of 111111 together)");
  // נשמר אחרי רענון
  await page.reload({ waitUntil: "networkidle" });
  await page.getByText(c.jobNo).first().waitFor();
  assert.deepEqual(await shownOrder(nos), [a.jobNo, c.jobNo, b.jobNo], "the DOT grouping stays after refresh");
  await page.getByRole("columnheader", { name: "תאריך אספקה" }).click();
  assert.deepEqual(await shownOrder(nos), [a.jobNo, b.jobNo, c.jobNo]);
});

test("glue prints container labels to its own label printer — no manual printer choice; only label printers are offered (owner 1.11)", async () => {
  const { page, sql } = app;
  // שתי מדפסות מדבקות (Brother לפי כתובת רשת — כתובות שלא קיימות, העבודה רק נרשמת לסוכן): הראשונה ברשימה היא לא של ההדבקה
  const other = await app.call(PRINTERS, "savePrinter", { name: "Brother אריזה", queueName: "10.255.255.1", location: "", paper: "label" });
  const glue = await app.call(PRINTERS, "savePrinter", { name: "Brother הדבקה", queueName: "10.255.255.2", location: "", paper: "label" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "glue", printerId: glue.id, kind: "label" });
  // owner 1.11 ("בהדפסת תווית מיכל - הצגת מדפסות מדבקות בלבד"): an A4 printer is not offered for container labels
  const sheetPrinter = await app.call(PRINTERS, "savePrinter", { name: "A4 לא למדבקות", queueName: "win:Office-NoLabels", location: "", paper: "a4" });
  const w = await job({ item: "GLUE-1", due: "2026-12-01", centers: ["glue", "pack"] });
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "תווית מיכל" }).click();
  await page.getByRole("button", { name: "מדבקות בלי משטח" }).click();
  // עוד לא דווח SETUP: "ממתי בעבודה"
  const since = page.getByRole("dialog", { name: "ממתי בעבודה" });
  await since.waitFor();
  // ברירת המחדל: המשתמש המחובר (בעלים 4.11), ובעבודה משעה לפני עכשיו — בלי לגעת
  assert.equal(await since.locator("select").last().inputValue(), "dev-user", "the signed-in user is the actual worker by default");
  assert.equal(await since.getByRole("slider", { name: "בעבודה מ־" }).inputValue(), "60", "the clock starts an hour back, in the middle of the slider");
  await since.getByRole("button", { name: "אישור והמשך להדפסה" }).click();
  const form = page.locator("form", { hasText: "הפקת מדבקות" });
  await form.waitFor();
  assert.match(await form.innerText(), /Brother הדבקה/, "the dialog names the station's label printer");
  const inputs = form.locator("input");
  await inputs.nth(0).fill("10");
  await inputs.nth(1).fill("5");
  await form.getByRole("button", { name: "אישור" }).click();
  const print = page.getByRole("button", { name: /^הדפסה \(2\)$/ });
  await print.waitFor();
  // owner 26.10 (photo of a printed label: "הברקוד מורכב מידי ולא ברור, לא ניתן לסריקה"): the container QR is short —
  // modules of at least 0.6 mm on the 120 mm label (it was 117×117 modules of 0.3 mm, with the job's whole history)
  const geo = await page.locator(".box-label").first().evaluate((label) => {
    const svg = label.querySelector("svg[role=img]");
    return { label: label.getBoundingClientRect().width, qr: svg.getBoundingClientRect().width, modules: svg.viewBox.baseVal.width };
  });
  const moduleMm = ((geo.qr / geo.label) * 120) / geo.modules;
  assert.ok(moduleMm >= 0.6, `QR module ${moduleMm.toFixed(2)} mm (${geo.modules} modules incl. the margin)`);
  const offered = await page.getByRole("combobox", { name: /^מדפסת/ }).locator("option").allInnerTexts();
  await sql`delete from printers where id = ${sheetPrinter.id}`;
  assert.ok(!offered.some((o) => o.includes("A4 לא למדבקות")), `label printers only: ${offered.join(" | ")}`);
  assert.ok(offered.some((o) => o.includes("Brother הדבקה")), offered.join(" | "));
  // לא נוגעים בבחירת המדפסת: היא כבר מדפסת המדבקות של ההדבקה
  await print.click();
  let rows = [];
  for (let i = 0; i < 60 && !rows.length; i++) {
    rows = await sql`select printer_id, center_id from print_jobs where center_id = 'glue' order by created_at desc limit 1`;
    if (!rows.length) await page.waitForTimeout(500);
  }
  assert.equal(rows[0]?.printer_id, glue.id, "printed to the glue label printer");
  assert.notEqual(rows[0]?.printer_id, other.id);
});

test("printing from the query (owner 3.11: \"שאילתא למנהל ייצור תוכל להדפיס את כל ההדפסות בתנועות\"): the button on a sign reaches the printer, more stickers print with no quantity moved, and an old job at shipping records a pallet and prints its sign", async () => {
  const { page, sql } = app;
  const a4 = await app.call(PRINTERS, "savePrinter", { name: "בדיקה A4 שאילתא", queueName: "win:Office-Query", location: "", paper: "a4" });
  const label = await app.call(PRINTERS, "savePrinter", { name: "בדיקה תווית שאילתא", queueName: "10.255.255.8", location: "", paper: "label" });
  const [{ plant_id: plantOfPrinters }] = await sql`select plant_id from printers where id = ${a4.id}`;
  const agentId = `ag-query-${Date.now()}`;
  await sql`insert into print_agents (id, plant_id, name, token_hash, last_seen, discovered) values (${agentId}, ${plantOfPrinters}, 'בדיקה', ${`h-query-${Date.now()}`}, now(), ${JSON.stringify([{ target: "win:Office-Query" }])})`;
  try {
    // a job of this system with a pallet: its sign prints from the card, as a copy, through the print window
    const w = await job({ item: "QUERY-1", due: "2026-12-01", centers: ["pack"] });
    const pallet = await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 300, print: false });

    // at shipping, the pallet's own job restores the sign of the step before (owner 3.11: "שחזור שילוט בתחנת ממתין למשלוח מהשלב הקודם")
    const [{ id: palletJob }] = await sql`select id from work_orders where wo_no = ${pallet.destWoNo}`;
    const palletJobNo = String(pallet.destWoNo).split("/")[0];
    await page.goto(`${BASE}/station/${palletJob}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /שחזור שלט/ }).click();
    await page.getByRole("dialog", { name: /שלט/ }).getByRole("combobox", { name: /^מדפסת/ }).selectOption({ label: "בדיקה A4 שאילתא · דף A4" });
    await page.locator(".pallet-sign-page").first().waitFor();
    const atShip = (await page.locator(".pallet-sign-page").first().innerText()).replace(/\s+/g, " ");
    assert.match(atShip, /העתק/, "a restored sign is a copy");
    // the sign also prints the job number, random per run and able to hold "300": look at the quantity as a whole number, outside the job's own number
    assert.match(atShip.replaceAll(palletJobNo, ""), /(^|\D)300(\D|$)/);
    await page.getByRole("dialog", { name: /שלט/ }).getByRole("button", { name: "סגור" }).click();

    await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "הדפס שוב" }).first().click();
    const sign = page.getByRole("dialog", { name: /שלט/ });
    await sign.waitFor();
    await sign.getByRole("combobox", { name: /^מדפסת/ }).selectOption({ label: "בדיקה A4 שאילתא · דף A4" });
    await page.locator(".pallet-sign-page").first().waitFor();
    assert.match(await page.locator(".pallet-sign-page").first().innerText(), /העתק/, "a restored sign is a copy");
    await sign.getByRole("button", { name: "הדפסה" }).click();
    let jobs = [];
    for (let i = 0; i < 60 && !jobs.length; i++) {
      jobs = await sql`select id from print_jobs where printer_id = ${a4.id}`;
      if (!jobs.length) await page.waitForTimeout(500);
    }
    assert.equal(jobs.length, 1, "it reached the print queue: until 3.11 the card said sent, and nothing went out");
    await sign.getByRole("button", { name: "סגור" }).click();
    await sign.waitFor({ state: "hidden" });

    // the same from the movements
    await page.getByRole("button", { name: /^תנועות \(/ }).click();
    await page.getByRole("dialog", { name: /תנועות פקע/ }).getByRole("button", { name: MOVE_PRINT }).first().click();
    await sign.waitFor();
    await sign.getByRole("button", { name: "סגור" }).click();
    await sign.waitFor({ state: "hidden" });
    await page.keyboard.press("Escape");
    await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });

    // more stickers: printing only, no quantity moves
    const before = (await sql`select qty, boxed_here from work_orders where id = ${w.id}`)[0];
    await page.getByRole("button", { name: "מדבקות נוספות" }).click();
    const extra = page.getByRole("dialog", { name: /מדבקות נוספות/ });
    await extra.getByLabel("סה״כ כמות").fill("10");
    await extra.getByLabel("כמות יחידות בקופסא").fill("5");
    await extra.getByText("2 מדבקות").waitFor();
    await extra.getByRole("button", { name: "המשך להדפסה" }).click();
    const print = page.getByRole("button", { name: /^הדפסה \(2\)$/ });
    await print.waitFor();
    await page.getByRole("combobox", { name: /^מדפסת/ }).selectOption({ label: "בדיקה תווית שאילתא · 10.255.255.8" });
    await print.click();
    let labels = [];
    for (let i = 0; i < 60 && !labels.length; i++) {
      labels = await sql`select id from print_jobs where printer_id = ${label.id}`;
      if (!labels.length) await page.waitForTimeout(500);
    }
    assert.ok(labels.length > 0, "the stickers reached the label printer");
    assert.deepEqual((await sql`select qty, boxed_here from work_orders where id = ${w.id}`)[0], before);

    // an old job at shipping: no pallet on record, so the sign starts by recording one
    const old = await job({ item: "QUERY-2", due: "2026-12-01", centers: ["pack"] });
    const plant = (await sql`select plant_id from work_orders where id = ${old.id}`)[0].plant_id;
    await sql`update work_orders set legacy_no = ${old.jobNo} where id = ${old.id}`;
    await sql`update route_steps set status = case when center_id = 'ship' then 'active' else 'done' end where work_order_id = ${old.id}`;
    await sql`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot, created_at) values (${crypto.randomUUID()}, ${plant}, ${old.id}, 'legacy', 'העברה: אריזה → ממתין למשלוח · 1000 יח׳', 'system', '{}', timestamptz '2026-07-29 11:05:00+00')`;
    await page.goto(`${BASE}/lookup?wo=${old.id}`, { waitUntil: "networkidle" });
    assert.match(await page.locator("body").innerText(), /לא הודפסו שילוט משטח/);
    await page.getByRole("button", { name: "שלט למשטח במחסן" }).click();
    const stock = page.getByRole("dialog", { name: /שלט למשטח במחסן/ });
    assert.match(await stock.innerText(), /במחסן רשום 1,000/);
    await stock.getByLabel("כמות במשטח").fill("400");
    await stock.getByLabel(/מספר משטח/).fill("2");
    await stock.getByRole("button", { name: "רישום והדפסה" }).click();
    await stock.waitFor({ state: "hidden" });
    await sign.waitFor();
    await sign.getByRole("combobox", { name: /^מדפסת/ }).selectOption({ label: "בדיקה A4 שאילתא · דף A4" });
    await page.locator(".pallet-sign-page").first().waitFor();
    const text = (await page.locator(".pallet-sign-page").first().innerText()).replace(/\s+/g, " ");
    assert.doesNotMatch(text, /העתק/, "the first print of this pallet is the original");
    assert.match(text, /משטח 2/);
    assert.match(text.replaceAll(old.jobNo, ""), /(^|\D)400(\D|$)/);
    assert.match(text, /29\/07\/2026/, "the date the goods reached the warehouse");
    const printedBefore = (await sql`select count(*)::int as n from print_jobs where printer_id = ${a4.id}`)[0].n;
    await sign.getByRole("button", { name: "הדפסה" }).click();
    for (let i = 0; i < 60 && (await sql`select count(*)::int as n from print_jobs where printer_id = ${a4.id}`)[0].n === printedBefore; i++) await page.waitForTimeout(500);
    assert.equal((await sql`select count(*)::int as n from print_jobs where printer_id = ${a4.id}`)[0].n, printedBefore + 1, "the sign went to the printer");
    await sign.getByRole("button", { name: "סגור" }).click();
    await sign.waitFor({ state: "hidden" });
    assert.equal((await sql`select printer_name from pallets where source_wo_id = ${old.id}`)[0].printer_name, "בדיקה A4 שאילתא", "from here on it's a copy");
    await page.getByText(new RegExp(`${old.jobNo}/2`)).first().waitFor();

    assert.equal((await sql`select count(*)::int as n from pallets where source_wo_id = ${old.id}`)[0].n, 1);
  } finally {
    await sql`delete from print_agents where id = ${agentId}`;
    await sql`delete from print_jobs where printer_id in (${a4.id}, ${label.id})`;
    await sql`delete from printers where id in (${a4.id}, ${label.id})`;
  }
});

test("container labels (owner 3.11, 190443): above the balance the reason is in the window and a manager approves; one sample on screen, all print and the window closes; after labels the pallet sign is still there", async () => {
  const { page, sql } = app;
  const printer = await app.call(PRINTERS, "savePrinter", { name: "Brother דוגמה", queueName: "10.255.255.3", location: "", paper: "label" });
  const noAddress = await app.call(PRINTERS, "savePrinter", { name: "Brother בלי כתובת", queueName: "no-address", location: "", paper: "label" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "glue", printerId: printer.id, kind: "label" });
  // כמו באתר: העבודה נרשמת בתור של סוכן ההדפסה
  process.env.PRINT_VIA_AGENT = "true";
  const w = await job({ item: "GLUE-2", due: "2026-12-01", centers: ["glue", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const machine = (await sql`select id from machines where plant_id = ${plantId} and center_id = 'glue' limit 1`)[0].id;
  await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
  await app.call(API, "startSetup", { woId: w.id, machineId: machine });
  await app.call(API, "startRun", w.id);
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "תווית מיכל" }).click();
  await page.getByRole("button", { name: "מדבקות בלי משטח" }).click();
  const form = page.locator("form", { hasText: "הפקת מדבקות" });
  await form.waitFor();
  const inputs = form.locator("input");
  await inputs.nth(0).fill("1100");
  await inputs.nth(1).fill("50");
  // 1,000 בפקע: הסיבה בתוך החלון, לא מאחוריו, והכפתור סגור עד שמנהל מאשר
  assert.match(await form.getByRole("alert").innerText(), /1,100.*1,000.*100/s);
  const ok = form.getByRole("button", { name: "אישור", exact: true });
  assert.equal(await ok.isDisabled(), true, "not above the balance without an approval");
  await form.getByRole("checkbox").check();
  await ok.click();
  // דוגמה אחת במסך, וכל 22 מחכות להדפסה
  const print = page.getByRole("button", { name: /^הדפסה \(22\)$/ });
  await print.waitFor();
  assert.equal(await page.getByLabel("מדבקה לדוגמה").locator(".box-label").count(), 1, "one sample");
  const holder = page.locator(".sticker-holder:not(.sticker-stage)");
  assert.equal(await holder.locator(".box-label").count(), 22, "all of them ready for the printer");
  const shown = await holder.locator(".box-label").last().evaluate((el) => {
    const holder = el.closest(".sticker-holder").getBoundingClientRect();
    return { w: holder.width, h: holder.height, label: el.offsetHeight };
  });
  assert.deepEqual([shown.w, shown.h], [0, 0], "the rest take no room on the screen");
  assert.ok(shown.label > 100, "and still have their real size for the printer");
  const printers = page.getByRole("combobox", { name: /^מדפסת/ });
  await printers.locator("option", { hasText: "Brother דוגמה" }).waitFor({ state: "attached" });
  // שליחה שנכשלה: החלון חוזר עם הסיבה, ואפשר לבחור מדפסת אחרת
  await printers.selectOption({ label: "Brother בלי כתובת · no-address" });
  await print.click();
  await page.getByText(/אין כתובת רשת/).first().waitFor();
  await print.waitFor();
  assert.equal(await holder.locator(".box-label").count(), 22, "nothing lost");
  await printers.selectOption({ label: "Brother דוגמה · 10.255.255.3" });
  await print.click();
  // הלחיצה סוגרת את החלון, וההודעה במסך התחנה. שתי קבוצות, לפי הסדר, בלי לחכות שהראשונה תודפס
  await print.waitFor({ state: "detached", timeout: 30000 });
  await holder.waitFor({ state: "detached", timeout: 30000 });
  let jobs = [];
  for (let i = 0; i < 60 && jobs.length < 2; i++) {
    jobs = await sql`select copies, status from print_jobs where printer_id = ${printer.id} order by created_at`;
    if (jobs.length < 2) await page.waitForTimeout(500);
  }
  assert.deepEqual(jobs.map((j) => [Number(j.copies), j.status]), [[15, "queued"], [7, "queued"]], "all the labels went to the printer");
  await page.getByText(/1,100 ·|בתחנה 1,100/).first().waitFor();
  assert.equal(Number((await sql`select boxed_here from work_orders where id = ${w.id}`)[0].boxed_here), 1100);
  await keepLabelled(page);
  // אחרי התווית עדיין אפשר משטח
  await page.getByRole("button", { name: "משטח חדש" }).click();
  const pallet = page.getByRole("heading", { name: "יצירת משטח" });
  await pallet.waitFor();
  await page.locator("input[inputmode=numeric]").first().fill("600");
  await page.getByRole("button", { name: "אישור ללא הדפסה" }).click();
  await pallet.waitFor({ state: "detached" });
  const after = (await sql`select qty, boxed_here, status from work_orders where id = ${w.id}`)[0];
  assert.deepEqual([Number(after.qty), Number(after.boxed_here), after.status], [0, 500, "released"]);
  delete process.env.PRINT_VIA_AGENT;
  await sql`delete from print_jobs where printer_id in (${printer.id}, ${noAddress.id})`;
  await sql`delete from printers where id in (${printer.id}, ${noAddress.id})`;
});

test("after container labels the screen asks whether to move them on (owner 17.11, 1003380/1/1: \"הוצאתי 2 מדבקות, היה צריך להתקדם לתחנה ממתין למשלוח. להבא תעלה שאלה האם לקדם\"): 'no' keeps them at the station, 'yes' moves what was labelled on a pallet to the next station", async () => {
  const { page, sql } = app;
  const printer = await app.call(PRINTERS, "savePrinter", { name: "Brother קידום", queueName: "10.255.255.4", location: "", paper: "label" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "glue", printerId: printer.id, kind: "label" });
  process.env.PRINT_VIA_AGENT = "true";
  const w = await job({ item: "GLUE-ADV", due: "2026-12-01", centers: ["glue", "ship"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const machine = (await sql`select id from machines where plant_id = ${plantId} and center_id = 'glue' limit 1`)[0].id;
  await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
  await app.call(API, "startSetup", { woId: w.id, machineId: machine });
  await app.call(API, "startRun", w.id);
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  const labels = async (total) => {
    await page.getByRole("button", { name: "תווית מיכל" }).click();
    await page.getByRole("button", { name: "מדבקות בלי משטח" }).click();
    const form = page.locator("form", { hasText: "הפקת מדבקות" });
    await form.waitFor();
    await form.locator("input").nth(0).fill(String(total));
    await form.locator("input").nth(1).fill("100");
    await form.getByRole("button", { name: "אישור", exact: true }).click();
    const print = page.getByRole("button", { name: /^הדפסה \(\d+\)$/ });
    await print.waitFor();
    await print.click();
    return page.getByRole("alertdialog", { name: "לקדם את המתויגים?" });
  };
  // 2 מדבקות, 150 יח׳ — השאלה עולה כשחלון המדבקות נסגר
  let ask = await labels(150);
  await ask.waitFor();
  assert.match(await ask.innerText(), /150 יח׳ קיבלו תוויות מיכל[\s\S]*ממתין למשלוח[\s\S]*850/);
  await ask.getByRole("button", { name: "לא, נשארות כאן" }).click();
  await ask.waitFor({ state: "detached" });
  let now = (await sql`select qty, boxed_here from work_orders where id = ${w.id}`)[0];
  assert.deepEqual([Number(now.qty), Number(now.boxed_here)], [850, 150], "'no': the labelled goods stay at glue, as before");
  // עוד 100: השאלה על כל מה שמתויג בתחנה (250), ו"כן" — משטח לממתין למשלוח
  ask = await labels(100);
  await ask.waitFor();
  assert.match(await ask.innerText(), /250 יח׳[\s\S]*750/);
  await ask.getByRole("button", { name: "כן, לקדם לממתין למשלוח" }).click();
  await ask.waitFor({ state: "detached" });
  let pallets = [];
  for (let i = 0; i < 40 && !pallets.length; i++) {
    pallets = await sql`select qty, to_center from pallets where source_wo_id = ${w.id} and kind = 'split'`;
    if (!pallets.length) await page.waitForTimeout(250);
  }
  assert.deepEqual(pallets.map((p) => [Number(p.qty), p.to_center]), [[250, "ship"]], "one pallet of what was labelled, to shipping");
  now = (await sql`select qty, boxed_here, status from work_orders where id = ${w.id}`)[0];
  assert.deepEqual([Number(now.qty), Number(now.boxed_here), now.status], [750, 0, "released"], "the rest stays at glue");
  delete process.env.PRINT_VIA_AGENT;
  await sql`delete from print_jobs where printer_id = ${printer.id}`;
  await sql`delete from printers where id = ${printer.id}`;
});

test("reporting above the balance after the week (owner 3.11: \"אח\"כ רק תחנה ראשונה קובעת כפי שהכלל הקיים אומר\"): a label has no approval at all, a worker approves above 10% at the first station, a later station stops at what's there even for a manager", async () => {
  const { page, sql } = app;
  const printer = await app.call(PRINTERS, "savePrinter", { name: "Brother אחרי השבוע", queueName: "10.255.255.6", location: "", paper: "label" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "glue", printerId: printer.id, kind: "label" });
  const w = await job({ item: "GLUE-WEEK", due: "2026-12-01", centers: ["glue", "uv", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const start = async (woId, center) => {
    const machine = (await sql`select id from machines where plant_id = ${plantId} and center_id = ${center} limit 1`)[0].id;
    await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
    await app.call(API, "startSetup", { woId, machineId: machine });
    await app.call(API, "startRun", woId);
    return machine;
  };
  const glue = await start(w.id, "glue");
  await sql`update members set role = 'operator' where user_id = 'dev-user'`;
  await sql`insert into machine_grants (user_id, machine_id) values ('dev-user', ${glue}) on conflict do nothing`;
  try {
    await page.goto(`${BASE}/station/${w.id}?machineId=${glue}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "תווית מיכל" }).click();
    await page.getByRole("button", { name: "מדבקות בלי משטח" }).click();
    const form = page.locator("form", { hasText: "הפקת מדבקות" });
    await form.waitFor();
    await form.locator("input").nth(0).fill("1100");
    await form.locator("input").nth(1).fill("50");
    const reason = await form.getByRole("alert").innerText();
    assert.match(reason, /1,100.*1,000.*100/s, "the reason stays in the window");
    assert.doesNotMatch(reason, /מנהל/, "and it doesn't send anyone to a manager");
    assert.equal(await form.getByRole("checkbox").count(), 0);
    assert.equal(await form.getByRole("button", { name: "אישור", exact: true }).isDisabled(), true);
    await form.locator("header button").click();
    // התחנה הראשונה: 20% מעל, והעובד עצמו מאשר
    await page.getByRole("button", { name: "משטח חדש" }).click();
    await page.getByRole("heading", { name: "יצירת משטח" }).waitFor();
    await page.locator("input[inputmode=numeric]").first().fill("1200");
    await page.getByRole("button", { name: "אישור ללא הדפסה" }).click();
    const yes = page.getByRole("button", { name: "כן, לאשר" });
    await yes.waitFor();
    assert.doesNotMatch(await page.getByText(/לאשר את הדיווח כמו שהוא/).innerText(), /מנהל/);
    await yes.click();
    let sub = [];
    for (let i = 0; i < 60 && !sub.length; i++) {
      sub = await sql`select id, qty from work_orders where wo_no like ${`${w.jobNo}/%`}`;
      if (!sub.length) await page.waitForTimeout(500);
    }
    assert.equal(Number(sub[0]?.qty), 1200, "the report as it was");
    // תחנה אחרת: אפילו מנהל לא מדווח מעל מה שיש
    await sql`update members set role = 'manager' where user_id = 'dev-user'`;
    await start(sub[0].id, "uv");
    await page.goto(`${BASE}/station/${sub[0].id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "משטח חדש" }).click();
    await page.getByRole("heading", { name: "יצירת משטח" }).waitFor();
    await page.locator("input[inputmode=numeric]").first().fill("1300");
    await page.getByRole("button", { name: "אישור ללא הדפסה" }).click();
    const refused = page.getByText(/אין בתחנה תת־פק״ע נוספת/);
    await refused.waitFor();
    assert.doesNotMatch(await refused.innerText(), /מנהל/);
    assert.equal(await page.getByRole("button", { name: "כן, לדווח מעל היתרה" }).count(), 0);
  } finally {
    await sql`update members set role = 'manager' where user_id = 'dev-user'`;
    await sql`delete from machine_grants where user_id = 'dev-user' and machine_id = ${glue}`;
    await sql`delete from printers where id = ${printer.id}`;
    // מכונת ה־UV היחידה במפעל: בדיקות אחרות צריכות אותה פנויה
    await sql`delete from runs where machine_id in (select id from machines where plant_id = ${plantId} and center_id = 'uv') and phase in ('setup', 'run')`;
  }
});

test("container label window (owner 3.11, 190437: \"ברירת המחדל צריך להיות מה שרשום ולא - 1\", \"שינוי בתווית המיכל ישנה את נתוני האריזה לפקע זו\", \"תוודא שניתן לשנות כמות\"): units per box start from the packing data; the field can be cleared and retyped; a change goes through the packing rules before the labels", async () => {
  const { page, sql } = app;
  const printer = await app.call(PRINTERS, "savePrinter", { name: "Brother אריזה בתווית", queueName: "10.255.255.7", location: "", paper: "label" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "glue", printerId: printer.id, kind: "label" });
  const dot = "DOT991230";
  const w = await job({ item: "GLUE-PACK", due: "2026-12-01", centers: ["glue", "pack"], dot });
  // 230 בקרטון נרשמים על הפקע, ונקבעים כאריזת ה־DOT
  await app.call(API, "savePackData", { woId: w.id, values: { carton: "F1", perCarton: "230" } });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const machine = (await sql`select id from machines where plant_id = ${plantId} and center_id = 'glue' limit 1`)[0].id;
  await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
  await app.call(API, "startSetup", { woId: w.id, machineId: machine });
  await app.call(API, "startRun", w.id);
  const pack = async () => JSON.parse((await sql`select o.center_traits from orders o join work_orders w on w.order_id = o.id where w.id = ${w.id}`)[0].center_traits).pack;
  try {
    await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "תווית מיכל" }).click();
    await page.getByRole("button", { name: "מדבקות בלי משטח" }).click();
    const form = page.locator("form", { hasText: "הפקת מדבקות" });
    await form.waitFor();
    const [total, perBox] = [form.locator("input").nth(0), form.locator("input").nth(1)];
    assert.equal(await perBox.inputValue(), "230", "what's recorded, not 1");
    assert.equal(await total.inputValue(), "", "how much was made is still the worker's to type");
    await total.fill("460");
    await perBox.fill("");
    assert.equal(await perBox.inputValue(), "", "the field empties: it doesn't jump back to 1");
    const ok = form.getByRole("button", { name: "אישור", exact: true });
    await ok.click();
    await form.getByText("הכניסו כמות יחידות בקופסא").waitFor();
    await perBox.fill("230");
    // לחיצה על השדה מסמנת את מה שרשום בו: מה שמקלידים מחליף אותו
    await total.click();
    await perBox.click();
    await page.keyboard.type("200");
    assert.equal(await perBox.inputValue(), "200", "typing replaces the value, it isn't added to it");
    await ok.click();
    // שונה מאריזת ה־DOT: אותה שאלה כמו בעריכת נתוני האריזה, ועוד לא נוצרו תוויות
    const onlyJob = form.getByRole("button", { name: /רק לפקע הזו/ });
    await onlyJob.waitFor();
    assert.equal(await form.getByRole("button", { name: /לכל ה־DOT/ }).count(), 1);
    assert.equal(await ok.isDisabled(), true, "the question comes first");
    assert.equal(Number((await sql`select count(*)::int as n from box_labels where work_order_id = ${w.id}`)[0].n), 0);
    assert.equal((await pack()).perCarton, "230", "nothing changed until answered");
    await onlyJob.click();
    const print = page.getByRole("button", { name: /^הדפסה \(3\)$/ });
    await print.waitFor();
    assert.equal((await pack()).perCarton, "200", "the job's packing data follows the label");
    assert.equal(Number((await sql`select per_carton from item_pack where plant_id = ${plantId} and item_code = 'GLUE-PACK'`)[0].per_carton), 200, "the rule of 'this job only'");
    const moves = await sql`select summary from movements where work_order_id = ${w.id} and kind = 'trait'`;
    assert.ok(moves.some((m) => /יח׳ בקרטון: 230 → 200/.test(m.summary)), moves.map((m) => m.summary).join(" | "));
    assert.equal(Number((await sql`select max(units_per_box)::int as n from box_labels where work_order_id = ${w.id}`)[0].n), 200);
    await page.getByRole("button", { name: "סגור", exact: true }).first().click();
    await keepLabelled(page);
    // בפעם הבאה הברירה היא מה שרשום עכשיו, בלי עוד שאלה
    await page.getByRole("button", { name: "תווית מיכל" }).click();
    await page.getByRole("button", { name: "מדבקות בלי משטח" }).click();
    await form.waitFor();
    assert.equal(await perBox.inputValue(), "200");
    await total.fill("200");
    await ok.click();
    await page.getByRole("button", { name: /^הדפסה \(1\)$/ }).waitFor();
    await page.getByRole("button", { name: "סגור", exact: true }).first().click();
    await keepLabelled(page);
    // אין נתוני אריזה: השדה ריק, ומה שמקלידים נרשם כנתוני האריזה
    const empty = await job({ item: "GLUE-EMPTY", due: "2026-12-01", centers: ["glue", "pack"] });
    await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
    await app.call(API, "startSetup", { woId: empty.id, machineId: machine });
    await app.call(API, "startRun", empty.id);
    await page.goto(`${BASE}/station/${empty.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "תווית מיכל" }).click();
    await page.getByRole("button", { name: "מדבקות בלי משטח" }).click();
    await form.waitFor();
    assert.equal(await perBox.inputValue(), "", "nothing recorded: not 1");
    await total.fill("100");
    await perBox.fill("50");
    await ok.click();
    await page.getByRole("button", { name: /^הדפסה \(2\)$/ }).waitFor();
    assert.equal(JSON.parse((await sql`select o.center_traits from orders o join work_orders w on w.order_id = o.id where w.id = ${empty.id}`)[0].center_traits).pack.perCarton, "50");
    await page.getByRole("button", { name: "סגור", exact: true }).first().click();
    await keepLabelled(page);
  } finally {
    await sql`delete from item_pack where plant_id = ${plantId} and item_code = 'GLUE-PACK'`;
    await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
    await sql`delete from printers where id = ${printer.id}`;
  }
});

test("container labels: one whole label and only what differs on the others prints the same as drawing each one whole (owner 3.11: \"יש איטיות בהדפסה של המדבקות\")", async () => {
  const { page, sql } = app;
  const printer = await app.call(PRINTERS, "savePrinter", { name: "Brother השוואה", queueName: "10.255.255.5", location: "", paper: "label" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "glue", printerId: printer.id, kind: "label" });
  const w = await job({ item: "GLUE-3", due: "2026-12-01", centers: ["glue", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const machine = (await sql`select id from machines where plant_id = ${plantId} and center_id = 'glue' limit 1`)[0].id;
  await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
  await app.call(API, "startSetup", { woId: w.id, machineId: machine });
  await app.call(API, "startRun", w.id);
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "תווית מיכל" }).click();
  await page.getByRole("button", { name: "מדבקות בלי משטח" }).click();
  const form = page.locator("form", { hasText: "הפקת מדבקות" });
  await form.waitFor();
  await form.locator("input").nth(0).fill("250");
  await form.locator("input").nth(1).fill("100");
  await form.getByRole("button", { name: "אישור", exact: true }).click();
  await page.getByRole("button", { name: /^הדפסה \(3\)$/ }).waitFor();
  const result = await page.evaluate(async () => {
    const { labelsToRaster, labelToRaster } = await import("/src/lib/mes/label-raster.ts");
    const holder = document.querySelector(".sticker-holder");
    const fast = await labelsToRaster(holder);
    const nodes = [...holder.querySelectorAll(".box-label")];
    const whole = [];
    for (const node of nodes) whole.push(await labelToRaster(node));
    const LINE = 90;
    const EDGE = 12;
    const DOTS = 696;
    const ratio = DOTS / nodes[0].offsetHeight;
    const bytes = (b64) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
    // נקודה בתמונה: השורה היא העמודה מהסוף, והביט הפוך לרוחב הגליל (label-raster.ts)
    const dot = (data, rows, x, y) => {
      const d = EDGE + (DOTS - 1 - y);
      return (data[(rows - 1 - x) * LINE + (d >> 3)] & (0x80 >> (d & 7))) !== 0;
    };
    return nodes.map((node, i) => {
      const a = bytes(fast[i].lines);
      const b = bytes(whole[i].lines);
      const rows = whole[i].rows;
      const origin = node.getBoundingClientRect();
      const box = node.querySelector("[data-vary]").getBoundingClientRect();
      const qr = { x: (box.left - origin.left) * ratio, y: (box.top - origin.top) * ratio, w: box.width * ratio, h: box.height * ratio };
      // מחוץ ל־QR: נקודה נקודה
      let differ = 0;
      let black = 0;
      for (let x = 0; x < rows; x++) {
        for (let y = 0; y < DOTS; y++) {
          if (x > qr.x - 3 && x < qr.x + qr.w + 3 && y > qr.y - 3 && y < qr.y + qr.h + 3) continue;
          const p = dot(a, rows, x, y);
          const q = dot(b, rows, x, y);
          if (q) black++;
          if (p !== q) differ++;
        }
      }
      // ה־QR: מרכז של כל מודול, מול מה שמצויר במסך. הקצוות זזים בנקודה, והסריקה לא תלויה בהם
      const svg = node.querySelector("[data-vary] svg");
      const view = svg.viewBox.baseVal;
      const on = new Set([...svg.querySelector("path").getAttribute("d").matchAll(/M(\d+) (\d+)h1/g)].map((m) => `${m[1]},${m[2]}`));
      const size = view.width + 2 * view.x;
      let wrong = 0;
      for (let my = 0; my < size; my++) {
        for (let mx = 0; mx < size; mx++) {
          const x = Math.floor(qr.x + ((mx + 0.5 - view.x) * qr.w) / view.width);
          const y = Math.floor(qr.y + ((my + 0.5 - view.y) * qr.h) / view.height);
          if (dot(a, rows, x, y) !== on.has(`${mx},${my}`)) wrong++;
        }
      }
      // כל חלק שמשתנה (מספר המיכל, הכמות, התאריך): כמעט אותה כמות דיו באותו מקום. חלק שנדחף החוצה או חסר נותן 0
      const parts = [...node.querySelectorAll("[data-vary]")].slice(1).map((part) => {
        const r = part.getBoundingClientRect();
        const x0 = Math.floor((r.left - origin.left) * ratio);
        const y0 = Math.floor((r.top - origin.top) * ratio);
        const x1 = Math.ceil((r.right - origin.left) * ratio);
        const y1 = Math.ceil((r.bottom - origin.top) * ratio);
        let inFast = 0;
        let inWhole = 0;
        for (let x = x0; x < x1; x++) {
          for (let y = y0; y < y1; y++) {
            if (dot(a, rows, x, y)) inFast++;
            if (dot(b, rows, x, y)) inWhole++;
          }
        }
        return { inFast, inWhole, text: part.innerText };
      });
      return { same: fast[i].rows === rows && a.length === b.length, differ, black, wrong, modules: on.size, parts, text: node.innerText.replace(/\s+/g, " ") };
    });
  });
  for (const [i, c] of result.entries()) {
    assert.equal(c.same, true, `label ${i + 1}: same size`);
    assert.ok(c.black > 1000, `label ${i + 1} has print on it`);
    // קצוות של אותיות זזים בשבריר נקודה
    assert.ok(c.differ / c.black < 0.02, `label ${i + 1}: ${c.differ} dots differ of ${c.black}`);
    for (const part of c.parts) {
      assert.ok(part.inWhole > 50, `label ${i + 1}, "${part.text}": has ink`);
      assert.ok(Math.abs(part.inFast - part.inWhole) / part.inWhole < 0.15, `label ${i + 1}, "${part.text}": ${part.inFast} dots, drawn whole ${part.inWhole}`);
    }
    assert.ok(c.modules > 100, `label ${i + 1} has a QR`);
    assert.equal(c.wrong, 0, `label ${i + 1}: every QR module where it should be`);
  }
  // הבדיקה בודקת משהו: התוויות באמת שונות זו מזו
  assert.match(result[1].text, /מיכל 2 מתוך 3/);
  assert.match(result[2].text, /50/);
  await sql`delete from printers where id = ${printer.id}`;
});

test("a job from the old system at two stations (owner 3.11, 192378): each queue shows its own quantity, and from the die queue the screen opens on the die part", async () => {
  const { page, sql } = app;
  const w = await job({ item: "TWO-ST", due: "2026-12-01", centers: ["print", "die", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const actor = (await sql`select created_by from work_orders where id = ${w.id}`)[0].created_by;
  await sql`update route_steps set status = case when center_id in ('print', 'die') then 'active' else 'pending' end where work_order_id = ${w.id}`;
  await sql`update work_orders set legacy_no = ${w.jobNo} where id = ${w.id}`;
  await sql`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values (${`lgt-${w.id}-1`}, ${plantId}, ${w.id}, 'legacy', 'העברה: הדפסה → שטאנץ · 900 יח׳', ${actor}, '{}')`;
  const rowOf = (no) => page.getByRole("button").filter({ hasText: no }).first();
  await page.goto(`${BASE}/queue/print`, { waitUntil: "networkidle" });
  assert.match(await rowOf(w.jobNo).innerText(), /(^|\D)100 /, "printing has what's left there");
  await page.goto(`${BASE}/queue/die`, { waitUntil: "networkidle" });
  const row = rowOf(w.jobNo);
  assert.match(await row.innerText(), /900 /, "the die has what reached it");
  await row.click();
  await page.waitForURL((u) => u.pathname.startsWith("/station/") && !u.pathname.endsWith(w.id));
  await page.getByText(`${w.jobNo}/1`).first().waitFor();
  await page.getByText(/בתחנה 900/).waitFor();
  const parent = (await sql`select qty from work_orders where id = ${w.id}`)[0];
  assert.equal(Number(parent.qty), 100);
  const here = await sql`select center_id from route_steps where work_order_id = ${w.id} and status = 'active'`;
  assert.deepEqual(here.map((s) => s.center_id), ["print"]);
});

test("restoring a pallet (owner 8.11, 191892): the sign only by default, or only that pallet's labels and not the whole quantity", async () => {
  const { page, sql } = app;
  const a4 = await app.call(PRINTERS, "savePrinter", { name: "A4 טווח", queueName: "win:Range-A4", location: "", paper: "a4" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "glue", printerId: a4.id, kind: "sign" });
  const w = await job({ item: "RANGE-1", due: "2026-12-01", centers: ["glue", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const machine = (await sql`select id from machines where plant_id = ${plantId} and center_id = 'glue' limit 1`)[0].id;
  await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
  await app.call(API, "startSetup", { woId: w.id, machineId: machine });
  await app.call(API, "startRun", w.id);
  await app.call("/src/lib/mes/box-api.ts", "createBoxLabels", { woId: w.id, totalQty: 1000, unitsPerBox: 100, spool: false });
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 200, print: false });
  await page.waitForTimeout(20);
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 300, print: false });
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /שחזור שלט/ }).click();
  const group = page.getByRole("radiogroup", { name: "מה לשחזר" });
  await group.waitFor();
  assert.equal(await group.getByRole("radio", { name: "השלט בלבד" }).isChecked(), true, "the sign by default");
  await page.getByText(/שלט משטח 2/).first().click();
  await group.getByText("תוויות המשטח בלבד").click();
  assert.equal(await page.getByLabel("ממיכל").inputValue(), "3", "pallet 2 starts after pallet 1's two cartons");
  assert.equal(await page.getByLabel("עד מיכל").inputValue(), "5");
  await page.getByRole("button", { name: "לתוויות המיכל" }).click();
  await page.getByRole("button", { name: "הדפסה (3)" }).waitFor();
});

test("restoring a pallet that never had container labels (owner 17.11, 190397C/3: \"תוציא מדבקות\"): 'תוויות המשטח בלבד' is not locked — new labels for the pallet's quantity", async () => {
  const { page, sql } = app;
  const w = await job({ item: "NOLAB-1", due: "2026-12-01", centers: ["glue", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const machine = (await sql`select id from machines where plant_id = ${plantId} and center_id = 'glue' limit 1`)[0].id;
  await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
  await app.call(API, "startSetup", { woId: w.id, machineId: machine });
  await app.call(API, "startRun", w.id);
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 200, print: false });
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /שחזור שלט/ }).click();
  const group = page.getByRole("radiogroup", { name: "מה לשחזר" });
  await group.waitFor();
  await group.getByText("תוויות המשטח בלבד").click();
  await page.getByText(/למשטח לא הודפסו תוויות מיכל/).waitFor();
  await page.getByLabel("יח׳ בקרטון").fill("50");
  const go = page.getByRole("button", { name: "לתוויות המיכל" });
  assert.equal(await go.isEnabled(), true, "the button opens the new labels");
  await go.click();
  await page.getByRole("button", { name: "הדפסה (4)" }).waitFor();
});

test("pallet sign reprint: once the sign has printed the window closes by itself — back to the worker screen, which says where it printed", async () => {
  const { page, sql } = app;
  // מדפסת משרדית (דף A4): השלט עובר דרך סוכן ההדפסה במפעל, כמו מדפסת משרד איש ה־IT לשעבר
  const signs = await app.call(PRINTERS, "savePrinter", { name: "מדפסת משרד בדיקה", queueName: "win:Office-Test", location: "", paper: "a4" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "pack", printerId: signs.id, kind: "sign" });
  // מחשב הדפסה מחובר שרואה אותה (כמו GOLD-SERVER)
  const [{ plant_id: plantId }] = await sql`select plant_id from printers where id = ${signs.id}`;
  await sql`insert into print_agents (id, plant_id, name, token_hash, last_seen, discovered) values (${`ag-${Date.now()}`}, ${plantId}, 'בדיקה', ${`h-${Date.now()}`}, now(), ${JSON.stringify([{ target: "win:Office-Test" }])})`;
  const w = await job({ item: "SIGN-1", due: "2026-12-01", centers: ["pack", "glue"] });
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /שחזור שלט/ }).click();
  const print = page.getByRole("button", { name: "הדפסה", exact: true });
  await print.waitFor();
  // בשלט — הפקע של המשטח עצמו (245353/5), לא רק פקע האם: בתיבה הגדולה, ברצועה ומתחת לברקוד
  const sign = (await page.locator(".pallet-sign-page").first().innerText()).replace(/\s+/g, " ");
  assert.match(sign, new RegExp(`פק״ע ${w.jobNo}/1 `), `the job box shows the pallet job: ${sign.slice(0, 160)}`);
  assert.match(sign, /משטח 1 /);
  await print.click();
  // סוכן ההדפסה במפעל מדווח שהודפס
  let rows = [];
  for (let i = 0; i < 60 && !rows.length; i++) {
    rows = await sql`select id from print_jobs where printer_id = ${signs.id} order by created_at desc limit 1`;
    if (!rows.length) await page.waitForTimeout(500);
  }
  assert.ok(rows[0], `the sign went to the print queue: ${(await page.locator("body").innerText()).replace(/\s+/g, " ").slice(-200)}`);
  await sql`update print_jobs set status = 'done' where id = ${rows[0].id}`;
  // ההודעה מופיעה במסך העובד (בזמן ההדפסה הכפתור מתחלף — לא מחכים לו)
  await page.getByRole("status").filter({ hasText: "השלט הודפס ב־מדפסת משרד בדיקה" }).waitFor({ timeout: 20000 });
  assert.equal(await page.getByText("עותקים", { exact: true }).count(), 0, "the print window is closed");
  assert.equal(await page.getByRole("button", { name: "הדפסה", exact: true }).count(), 0);
});

test("pallet sign (owner 15.11, 192891/1/1: \"הדבקה ללא לוגו תסיר גם את שם החברה למטה\", \"השלט יהיה מודולרי, כל פרמטר אפשר להסיר ב v\"): the logo is on the printed page even when it loads late; unchecking 'לקוח' in the customer-label window's 'שילוט משטח' tab (owner 15.11: \"יהיה שתי לשוניות\") takes the customer off, and the restored sign too", async () => {
  const { page, sql } = app;
  const signs = await app.call(PRINTERS, "savePrinter", { name: "מדפסת שלט מודולרי", queueName: "win:Modular-Test", location: "", paper: "a4" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "pack", printerId: signs.id, kind: "sign" });
  const [{ plant_id: plantId }] = await sql`select plant_id from printers where id = ${signs.id}`;
  await sql`insert into print_agents (id, plant_id, name, token_hash, last_seen, discovered) values (${`ag-m-${Date.now()}`}, ${plantId}, 'בדיקה', ${`hm-${Date.now()}`}, now(), ${JSON.stringify([{ target: "win:Modular-Test" }])})`;
  const w = await job({ item: "SIGN-MOD", due: "2026-12-01", centers: ["pack", "glue"] });
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
  // הלוגו מגיע לאט: כמו שלט שיוצא מיד עם המשטח, לפני שהתמונה נטענה
  const slow = async (route) => {
    await new Promise((r) => setTimeout(r, 2500));
    await route.continue();
  };
  await page.route("**/brand/goldletter-logo.png*", slow);
  try {
    await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /שחזור שלט/ }).click();
    const print = page.getByRole("button", { name: "הדפסה", exact: true });
    await print.waitFor();
    await print.click();
    let rows = [];
    for (let i = 0; i < 60 && !rows.length; i++) {
      rows = await sql`select id, payload from print_jobs where printer_id = ${signs.id} order by created_at desc limit 1`;
      if (!rows.length) await page.waitForTimeout(500);
    }
    assert.ok(rows[0], "the sign went to the print queue");
    const png = JSON.parse(rows[0].payload).pages[0];
    // אזור הלוגו בראש השלט (צד ההתחלה, ימין): 39–73 מ״מ מלמעלה, 92–202 מ״מ משמאל, ב־200dpi
    const inked = await page.evaluate(async (src) => {
      const img = new Image();
      img.src = src.startsWith("data:") ? src : `data:image/png;base64,${src}`;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext("2d");
      g.drawImage(img, 0, 0);
      const mm = img.width / 210;
      const d = g.getImageData(Math.round(100 * mm), Math.round(41 * mm), Math.round(100 * mm), Math.round(28 * mm)).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] < 200 || d[i + 1] < 200 || d[i + 2] < 200) n++;
      return n;
    }, png);
    assert.ok(inked > 2000, `the logo is on the printed page (${inked} inked pixels)`);
    await sql`update print_jobs set status = 'done' where id = ${rows[0].id}`;
    await page.getByRole("status").filter({ hasText: "השלט הודפס ב־מדפסת שלט מודולרי" }).waitFor({ timeout: 20000 });
  } finally {
    await page.unroute("**/brand/goldletter-logo.png*", slow);
  }

  // בלי הלקוח (בעלים 15.11: "השלט המודולרי צריך להיות בתווית לפי בקשת הלקוח. יהיה שתי לשוניות"): בחלון התווית, לשונית
  // "שילוט משטח" — השלט לדוגמה בלי השם, וכל שלט של ההזמנה גם בשחזור
  const machine = (await sql`select id from machines where plant_id = ${plantId} and center_id = 'pack' limit 1`)[0].id;
  await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
  await app.call(API, "startSetup", { woId: w.id, machineId: machine });
  await app.call(API, "startRun", w.id);
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "תווית מיכל" }).click();
  await page.getByRole("button", { name: /תווית לפי בקשת הלקוח/ }).click();
  const dlg = page.getByRole("dialog", { name: "תווית לפי בקשת הלקוח" });
  await dlg.waitFor();
  assert.equal(await dlg.getByRole("tab", { name: "תווית" }).getAttribute("aria-selected"), "true", "opens on the label");
  assert.equal(await dlg.getByRole("checkbox", { name: "לקוח", exact: true }).count(), 0, "the sign's V's are on the other tab");
  await dlg.getByRole("tab", { name: "שילוט משטח" }).click();
  const sample = dlg.locator(".pallet-sign-page");
  await sample.waitFor();
  assert.match(await sample.innerText(), /לקוח דפדפן/);
  await dlg.getByRole("checkbox", { name: "לקוח", exact: true }).uncheck();
  await page.waitForFunction(() => !document.querySelector("[role=dialog] .pallet-sign-page")?.textContent?.includes("לקוח דפדפן"));
  for (let i = 0; i < 20; i++) {
    const [{ sign_hide }] = await sql`select o.sign_hide from orders o join work_orders w on w.order_id = o.id where w.id = ${w.id}`;
    if (sign_hide === "customer") break;
    await page.waitForTimeout(250);
  }
  // הלוגו למעלה ושורת אות הזהב למטה (בעלים 25.11: "חסר אפשרות להורדת הלוגו עליון ושורה בתחתון אות הזהב") — כל אחד לבד
  const hideNow = async (want) => {
    for (let i = 0; i < 20; i++) {
      const [{ sign_hide }] = await sql`select o.sign_hide from orders o join work_orders w on w.order_id = o.id where w.id = ${w.id}`;
      if (sign_hide === want) return;
      await page.waitForTimeout(250);
    }
    assert.fail(`sign_hide never became ${want}`);
  };
  assert.equal(await sample.locator("img[src*='goldletter-logo']").count(), 1, "the logo is on the sample");
  await dlg.getByRole("checkbox", { name: "לוגו למעלה" }).uncheck();
  await sample.locator("img[src*='goldletter-logo']").waitFor({ state: "detached" });
  assert.equal(await sample.locator("footer").count(), 1, "the Gold Letter line stays when only the logo is off");
  await dlg.getByRole("checkbox", { name: "שורת אות הזהב למטה" }).uncheck();
  await sample.locator("footer").waitFor({ state: "detached" });
  await hideNow("logo,customer,company");
  await dlg.getByRole("checkbox", { name: "לוגו למעלה" }).check();
  await sample.locator("img[src*='goldletter-logo']").waitFor();
  assert.equal(await sample.locator("footer").count(), 0, "the line stays off when the logo comes back");
  await dlg.getByRole("checkbox", { name: "שורת אות הזהב למטה" }).check();
  await sample.locator("footer").waitFor();
  await hideNow("customer");
  await dlg.getByRole("button", { name: "סיום" }).click();
  // הכפתור "תווית מיכל" עדיין פתוח: סוגרים אותו
  await page.keyboard.press("Escape");
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /שחזור שלט/ }).click();
  await page.locator(".pallet-sign-page").first().waitFor();
  assert.doesNotMatch(await page.locator(".pallet-sign-page").first().innerText(), /לקוח דפדפן/, "the restored sign is without the customer");
  assert.match(await page.locator(".pallet-sign-page").first().innerText(), /SIGN-MOD/, "the rest stays");
  assert.equal(await page.getByRole("checkbox", { name: "לקוח", exact: true }).count(), 0, "no V's in the sign window any more");
});

test("a pallet that empties the station (all 1,000, without printing) closes the job screen and goes back to the station's job list", async () => {
  const { page } = app;
  // UV — מכונה שאף בדיקה אחרת לא תופסת (בהדבקה יש כבר SETUP מבדיקה קודמת)
  const w = await job({ item: "EMPTY-1", due: "2026-12-01", centers: ["uv", "pack"] });
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /משטח חדש/ }).click();
  // עוד לא דווח SETUP: "ממתי בעבודה" — ברירות המחדל, אישור
  const since = page.getByRole("dialog", { name: "ממתי בעבודה" });
  await since.waitFor();
  await since.getByRole("button", { name: "אישור והמשך להדפסה" }).click();
  const qty = page.getByLabel(/כמות להעברה לצעד/);
  await qty.waitFor();
  await qty.fill("1000");
  await page.getByRole("button", { name: "אישור ללא הדפסה" }).click();
  await page.waitForURL(/\/queue\/uv/, { timeout: 15000 });
});

// ───── "ממתי בעבודה" (בעלים 4.11: "יהיה slider שישלוט על הזמנים זה יתן עד שעתיים לפני עד עכשיו. המשתמש שמחובר יהיה ה default")

/** בדיקות קודמות משאירות SETUP פתוח על מכונות התחנה */
const freeStation = (center) => app.sql`delete from runs where phase in ('setup', 'run') and machine_id in (select id from machines where center_id = ${center})`;

/** טלפון ברוחב 400 עם מגע, בהקשר משלו: השעון ואזור הזמן שלו לא נוגעים בשאר הבדיקות */
async function phone(options = {}) {
  const ctx = await app.page.context().browser().newContext({ viewport: { width: 400, height: 800 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: "he-IL", timezoneId: "Asia/Jerusalem", ...options });
  await ctx.route((url) => url.hostname !== "localhost" && url.hostname !== "127.0.0.1", (route) => route.abort());
  return ctx;
}

const plantTime = (at) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(at));

async function until(page, check, what) {
  for (let i = 0; i < 80; i++) {
    if (await check()) return;
    await page.waitForTimeout(100);
  }
  assert.fail(what);
}

/** אצבע על המסך (CDP): נוגעת בנקודה הראשונה, עוברת בשאר ומורמת */
async function fingerOn(ctx, tab) {
  const cdp = await ctx.newCDPSession(tab);
  return async (...points) => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [points[0]] });
    for (const p of points.slice(1)) await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [p] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
}

/** החלון רק נפתח: בחצי השנייה הזו נגיעה לא בוחרת (לחיצה כפולה על הכפתור שמתחת) */
const pastDoubleTap = (tab) => tab.waitForTimeout(500);

/** המכונה היחידה של התחנה במפעל, בשביל מכשיר אחר שמדווח דרך ה־API */
const onlyMachine = async (center) => (await app.sql`select m.id from machines m join members mb on mb.plant_id = m.plant_id where mb.user_id = 'dev-user' and m.center_id = ${center}`)[0].id;

/** השם של פונקציית השרת שמאחורי בקשה: הכתובת היא השם ב־base64 */
const serverFnOf = (route) => {
  const hit = /_serverFn\/([^/?]+)/.exec(route.request().url());
  return hit ? Buffer.from(hit[1], "base64url").toString() : "";
};

test("printing after SETUP or after 'התחל ייצור' skips 'ממתי בעבודה' (owner 4.11: \"אם המשתמש נכנס בלחיצה לייצור או setup, המסך הזה ידולג כי הזמנים מדווחים\"): the pallet and the label open directly and the reported time stays; after 'שחרור מכונה' no report is open and it asks again", async () => {
  const { page, sql } = app;
  await freeStation("cut");
  const w = await job({ item: "SINCE-SKIP", due: "2026-12-01", centers: ["cut", "pack"] });
  const since = page.getByRole("dialog", { name: "ממתי בעבודה" });
  const opensDirectly = async (when) => {
    await page.getByRole("button", { name: "תווית מיכל" }).click();
    await page.getByRole("button", { name: "מדבקות בלי משטח" }).click();
    const form = page.locator("form", { hasText: "הפקת מדבקות" });
    await form.waitFor();
    assert.equal(await since.count(), 0, `${when}: the label form opens with no question`);
    await form.locator("header button").click();
    await form.waitFor({ state: "detached" });
    await page.getByRole("button", { name: "משטח חדש" }).click();
    const title = page.getByRole("heading", { name: "יצירת משטח" });
    await title.waitFor();
    assert.equal(await since.count(), 0, `${when}: the pallet form opens with no question`);
    await page.getByRole("button", { name: "סגירה" }).first().click();
    await title.waitFor({ state: "detached" });
  };
  try {
    await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    const pressed = Date.now();
    await page.getByRole("button", { name: "READY" }).click();
    await page.getByRole("button", { name: "התחל ייצור" }).waitFor();
    await opensDirectly("after SETUP");
    await page.getByRole("button", { name: "התחל ייצור" }).click();
    await page.getByText("בריצה", { exact: true }).waitFor();
    await opensDirectly("after the run started");
    // נכנס שוב למסך: עדיין מדווח
    await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await opensDirectly("back on the screen");
    const [run] = await sql`select started_at, phase from runs where work_order_id = ${w.id}`;
    assert.equal(run.phase, "run");
    assert.ok(Math.abs(new Date(run.started_at).getTime() - pressed) < 60_000, "the time is the press, nobody moved it back");
    const [setup] = await sql`select summary from movements where work_order_id = ${w.id} and kind = 'setup'`;
    assert.doesNotMatch(setup.summary, /דווח בהדפסה/);
    // שחרור מכונה סוגר את הדיווח: העבודה הבאה צריכה שעת התחלה משלה
    await page.getByRole("button", { name: "שחרור מכונה" }).click();
    await page.getByRole("button", { name: "READY" }).waitFor();
    await page.getByRole("button", { name: "משטח חדש" }).click();
    await since.waitFor();
    await since.getByRole("button", { name: "ביטול" }).click();
    await since.waitFor({ state: "detached" });
  } finally {
    await freeStation("cut");
  }
});

test("the 'ממתי בעבודה' slider at phone width (owner 4.11): a finger moves it, two hours back on the right and now on the left with a label on each, the time shows in the plant's time on a phone set elsewhere, and the time on screen is the time recorded", async () => {
  const { sql } = app;
  await freeStation("print");
  const w = await job({ item: "SINCE-PHONE", due: "2026-12-01", centers: ["print", "pack"] });
  const ctx = await phone({ timezoneId: "America/New_York" });
  const tab = await ctx.newPage();
  try {
    await tab.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await tab.getByRole("button", { name: /משטח חדש/ }).click();
    const since = tab.getByRole("dialog", { name: "ממתי בעבודה" });
    await since.waitFor();
    const slider = since.getByRole("slider", { name: "בעבודה מ־" });
    const output = since.locator("output");
    assert.deepEqual([await slider.getAttribute("min"), await slider.getAttribute("max"), await slider.getAttribute("step")], ["0", "120", "5"], "two hours back to now, in 5-minute stops");
    assert.equal(await slider.inputValue(), "60", "one hour back by default");
    assert.match(await since.innerText(), /לפני 6[01] דק׳/);
    assert.match(await output.innerText(), /^\d{2}:\d{2}$/, "24-hour clock");
    assert.match(await since.innerText(), /\d{2}\/\d{2}\/\d{4}/, "the plant's date format");
    if (process.env.E2E_SHOTS) await tab.screenshot({ path: `${process.env.E2E_SHOTS}/since-phone.png` });

    // לאצבע: גובה מגע, החלון שלם על המסך ובלי גלילה הצידה
    const box = await slider.boundingBox();
    assert.ok(box.height >= 44, `a finger's height (${box.height})`);
    const dialog = await since.locator("> div").boundingBox();
    assert.ok(dialog.x >= 0 && dialog.x + dialog.width <= 400 && dialog.y >= 0 && dialog.y + dialog.height <= 800, `the window is whole on the screen (${JSON.stringify(dialog)})`);
    assert.ok((await tab.evaluate(() => document.documentElement.scrollWidth)) <= 400, "no sideways scroll");

    // איזה צד הוא עכשיו: התווית, והאצבע באותו צד נותנת עכשיו
    const middle = box.x + box.width / 2;
    const end = (text) => since.getByText(text, { exact: true }).last();
    const nowLabel = await end("עכשיו").boundingBox();
    const backLabel = await end("לפני שעתיים").boundingBox();
    const hourLabel = await end("לפני שעה").boundingBox();
    assert.ok(nowLabel.x + nowLabel.width < middle, "in Hebrew now is on the left");
    assert.ok(backLabel.x > middle, "two hours back is on the right");
    assert.ok(Math.abs(hourLabel.x + hourLabel.width / 2 - middle) < 6, "one hour back is under the middle");
    const touch = await fingerOn(ctx, tab);
    const y = box.y + box.height / 2;
    const finger = (...xs) => touch(...xs.map((x) => ({ x, y })));
    // הרגע שנבחר נעצר בדקה: אם היא התחלפה בין האצבע לקריאה, הוא כבר דקה אחת יותר אחורה
    const shows = (text) => until(tab, async () => text.test(await slider.getAttribute("aria-valuetext")), `the slider says ${text}`);
    await pastDoubleTap(tab);
    await finger(middle, middle - 40, middle - 90, box.x + 1);
    assert.equal(await slider.inputValue(), "120", "dragged to the left end");
    await shows(/עכשיו|לפני 1 דק׳/);
    assert.ok([plantTime(Date.now()), plantTime(Date.now() - 60_000)].includes(await output.innerText()), `now, in the plant's time: ${await output.innerText()}`);
    await finger(box.x + 1, middle, box.x + box.width - 1);
    assert.equal(await slider.inputValue(), "0", "dragged to the right end");
    await shows(/לפני 120 דק׳/);
    // סמן גדול (36): אצבע 15 פיקסלים מהקצה כבר מגיעה לקצה. עם הסמן של הדפדפן (16) היא נעצרת עצירה לפני
    await finger(box.x + 15);
    assert.equal(await slider.inputValue(), "120", "the thumb is big enough for a finger at the edge");
    // 40 דקות אחורה: שליש מהדרך מקצה עכשיו
    await finger(box.x + 18 + (box.width - 36) * (40 / 120));
    assert.equal(await slider.inputValue(), "80", "a stop under the finger");
    await shows(/לפני 4[01] דק׳/);

    const shownTime = await output.innerText();
    const shownDate = (await since.innerText()).match(/\d{2}\/\d{2}\/\d{4}/)[0];
    await since.getByRole("button", { name: "אישור והמשך להדפסה" }).click();
    await tab.getByRole("heading", { name: "יצירת משטח" }).waitFor();
    const [run] = await sql`select started_at from runs where work_order_id = ${w.id}`;
    assert.equal(plantTime(run.started_at), shownTime, "the time on the run is the time on the screen");
    const minutes = (Date.now() - new Date(run.started_at).getTime()) / 60_000;
    assert.ok(minutes >= 40 && minutes < 42, `40 minutes back (${minutes.toFixed(1)})`);
    const [setup] = await sql`select summary from movements where work_order_id = ${w.id} and kind = 'setup'`;
    assert.ok(setup.summary.includes(`בעבודה מ־${shownDate} ${shownTime}`), setup.summary);
  } finally {
    await ctx.close();
    await freeStation("print");
  }
});

test("end of day on the station screen (owner 17.11: \"לאחר שעה 5 תקפיץ הודעה לעובד האם לשחרר מכונה\"): at 17:00 the screen itself asks, with the time it will release by itself; 'ממשיכים' closes it and it asks again an hour later", async () => {
  const { sql } = app;
  await freeStation("glue");
  const w = await job({ item: "BREAK-EOD", due: "2026-12-01", centers: ["glue", "ship"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const machine = (await sql`select id from machines where plant_id = ${plantId} and center_id = 'glue' limit 1`)[0].id;
  await app.call(API, "startSetup", { woId: w.id, machineId: machine });
  await app.call(API, "startRun", w.id);
  // נפתחה לפני 5 דקות. השעון של המסך: 17:01 ביום הפתיחה (או שעה אחרי הפתיחה, אם נפתחה אחרי 17:00) — השרת עוד לא רואה שאלה
  const [{ started, day_end: dayEnd }] = await sql`
    update runs set started_at = now() - interval '5 minutes' where work_order_id = ${w.id} and phase = 'run'
    returning started_at as started, ((date_trunc('day', started_at at time zone 'Asia/Jerusalem') + interval '17 hours') at time zone 'Asia/Jerusalem') as day_end
  `;
  const startMs = new Date(started).getTime();
  const askAt = startMs < new Date(dayEnd).getTime() ? new Date(dayEnd).getTime() : startMs + 60 * 60_000;
  process.env.MACHINE_BREAKS = "on";
  const ctx = await phone();
  const tab = await ctx.newPage();
  try {
    await tab.clock.install({ time: new Date(askAt + 60_000) });
    await tab.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    const ask = tab.getByRole("alertdialog", { name: "סוף יום" });
    await ask.waitFor();
    const text = await ask.innerText();
    assert.ok(text.includes(`השעה ${plantTime(askAt)}`) && text.includes(`עד ${plantTime(askAt + 15 * 60_000)}`), text);
    await ask.getByRole("button", { name: "ממשיכים (שעות נוספות)" }).click();
    await ask.waitFor({ state: "detached" });
    assert.equal((await sql`select phase from runs where work_order_id = ${w.id} order by started_at desc limit 1`)[0].phase, "run", "the machine stays on");
    await tab.clock.fastForward("30:00");
    assert.equal(await ask.count(), 0, "quiet for an hour");
    await tab.clock.fastForward("31:00");
    await ask.waitFor();
  } finally {
    process.env.MACHINE_BREAKS = "off";
    await ctx.close();
    await freeStation("glue");
  }
});

test("a 'ממתי בעבודה' window left open: the clock moves on, the chosen time stays and the thumb drifts towards two hours; past two hours it stops at the end and the server takes it", async () => {
  const { sql } = app;
  await freeStation("foil");
  const w = await job({ item: "SINCE-OPEN", due: "2026-12-01", centers: ["foil", "pack"] });
  const ctx = await phone();
  const tab = await ctx.newPage();
  try {
    // השעון של הטלפון שלוש שעות מאחור, כדי שהקפיצה קדימה תיגמר בשעה האמיתית של השרת
    await tab.clock.install({ time: new Date(Date.now() - 3 * 3_600_000) });
    await tab.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await tab.getByRole("button", { name: /משטח חדש/ }).click();
    const since = tab.getByRole("dialog", { name: "ממתי בעבודה" });
    await since.waitFor();
    const slider = since.getByRole("slider", { name: "בעבודה מ־" });
    const output = since.locator("output");
    assert.equal(await slider.inputValue(), "60");
    const chosen = await output.innerText();
    await tab.clock.fastForward("30:00");
    await until(tab, async () => (await slider.inputValue()) === "30", `half an hour later the thumb is 90 minutes back: ${await slider.inputValue()}`);
    assert.equal(await output.innerText(), chosen, "the time the worker saw is still the time");
    assert.match(await since.innerText(), /לפני 9\d דק׳/);
    await tab.clock.fastForward("02:30:00");
    await until(tab, async () => (await slider.inputValue()) === "0", `past two hours the thumb is at the end: ${await slider.inputValue()}`);
    assert.notEqual(await output.innerText(), chosen, "it can't stay further back than the slider goes");
    const shown = await output.innerText();
    await since.getByRole("button", { name: "אישור והמשך להדפסה" }).click();
    await tab.getByRole("heading", { name: "יצירת משטח" }).waitFor();
    const [run] = await sql`select started_at from runs where work_order_id = ${w.id}`;
    // בקצה השעה זזה עם השעון: אם הדקה התחלפה בין הקריאה ללחיצה, נשמרה הדקה הבאה
    const startedAt = new Date(run.started_at).getTime();
    assert.ok([plantTime(startedAt), plantTime(startedAt - 60_000)].includes(shown), `what the window showed: ${shown}, saved ${plantTime(startedAt)}`);
    const minutes = (Date.now() - new Date(run.started_at).getTime()) / 60_000;
    assert.ok(minutes > 117 && minutes < 123, `two hours back by the real clock (${minutes.toFixed(1)})`);
  } finally {
    await ctx.close();
    await freeStation("foil");
  }
});

test("'מי עבד בפועל' (owner 4.11: \"המשתמש שמחובר יהיה ה default\"): the signed-in manager is the default even with no machine at the station, and is recorded as himself; the other choices stay; a worker doesn't see the field and is himself", async () => {
  const { page, sql } = app;
  const [{ plant_id: plantId, display_name: me }] = await sql`select plant_id, display_name from members where user_id = 'dev-user' limit 1`;
  const machine = `${plantId}-mount`;
  const worker = `since-${Date.now()}`;
  await sql`insert into "user" (id, name, email, "emailVerified") values (${worker}, ${"עובד הצמדה"}, ${`${worker}@t.test`}, true)`;
  await sql`insert into members (user_id, plant_id, display_name, role, roles) values (${worker}, ${plantId}, ${"עובד הצמדה"}, 'operator', '')`;
  await sql`insert into machine_grants (user_id, machine_id) values (${worker}, ${machine})`;
  const OK = "אישור והמשך להדפסה";
  /** פקע חדשה עד החלון; choose — מה לעשות בו; role — למי החלון נפתח. אחרי האישור: מי ברישום ומה בתנועה */
  const report = async (item, choose, role = "manager") => {
    await freeStation("mount");
    const w = await job({ item, due: "2026-12-01", centers: ["mount", "pack"] });
    await sql`update members set role = ${role} where user_id = 'dev-user'`;
    await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /משטח חדש/ }).click();
    const since = page.getByRole("dialog", { name: "ממתי בעבודה" });
    await since.waitFor();
    await choose?.(since);
    await since.getByRole("button", { name: OK }).click();
    await page.getByRole("heading", { name: "יצירת משטח" }).waitFor();
    const [run] = await sql`select operator_id from runs where work_order_id = ${w.id}`;
    const [setup] = await sql`select summary from movements where work_order_id = ${w.id} and kind = 'setup'`;
    return { operator: run.operator_id, summary: setup.summary };
  };
  const who = (since) => since.getByRole("combobox", { name: "מי עבד בפועל" });
  const listLoaded = (since) => until(page, async () => (await who(since).locator("option").allInnerTexts()).includes("עובד הצמדה"), "the station's workers load");
  try {
    let shownOptions = [];
    const self = await report("SINCE-ME", async (since) => {
      assert.equal(await who(since).inputValue(), "dev-user", "the signed-in user from the first moment, before the list loads");
      await listLoaded(since);
      assert.equal(await who(since).inputValue(), "dev-user", "and still after it loaded");
      shownOptions = await who(since).locator("option").allInnerTexts();
    });
    assert.deepEqual(shownOptions, ["בחרו עובד…", me, "עובד הצמדה", "ללא"], "the other choices stay; he has no machine here and is still first");
    assert.equal(self.operator, "dev-user");
    assert.doesNotMatch(self.summary, /ללא עובד|העובד:/, "himself: no note about another worker");

    // בחירה ריקה עדיין נעצרת
    await freeStation("mount");
    const blank = await job({ item: "SINCE-BLANK", due: "2026-12-01", centers: ["mount", "pack"] });
    await page.goto(`${BASE}/station/${blank.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /משטח חדש/ }).click();
    const again = page.getByRole("dialog", { name: "ממתי בעבודה" });
    await who(again).selectOption("");
    await again.getByRole("button", { name: OK }).click();
    await again.getByText(/בחרו מי עבד בפועל/).waitFor();
    await again.getByRole("button", { name: "ביטול" }).click();

    const none = await report("SINCE-NONE", (since) => who(since).selectOption("none"));
    assert.equal(none.operator, "dev-user", "ללא: as it was, the report sits on whoever reported");
    assert.ok(none.summary.includes(`ללא עובד (דווח ע״י ${me})`), none.summary);

    const other = await report("SINCE-OTHER", async (since) => {
      await listLoaded(since);
      await who(since).selectOption(worker);
    });
    assert.equal(other.operator, worker);
    assert.ok(other.summary.includes(`העובד: עובד הצמדה (דווח ע״י ${me})`), other.summary);

    // מנהל שיש לו מכונה בתחנה: פעם אחת ברשימה
    await sql`insert into machine_grants (user_id, machine_id) values ('dev-user', ${machine})`;
    await report("SINCE-GRANT", async (since) => {
      await listLoaded(since);
      assert.deepEqual(await who(since).locator("option").allInnerTexts(), ["בחרו עובד…", me, "עובד הצמדה", "ללא"], "once");
    });

    // עובד: בלי השדה, ונרשם בשמו
    const own = await report(
      "SINCE-WORKER",
      async (since) => {
        await since.getByRole("slider", { name: "בעבודה מ־" }).waitFor();
        assert.equal(await who(since).count(), 0, "a worker doesn't choose");
      },
      "operator",
    );
    assert.equal(own.operator, "dev-user");
    assert.doesNotMatch(own.summary, /ללא עובד|העובד:/);
  } finally {
    await sql`update members set role = 'manager' where user_id = 'dev-user'`;
    await sql`delete from machine_grants where machine_id = ${machine}`;
    await sql`delete from members where user_id = ${worker}`;
    await sql`delete from "user" where id = ${worker}`;
    await freeStation("mount");
  }
});

test("the 'ממתי בעבודה' slider in English (worker language): the page runs left to right, so now is on the right, with its label", async () => {
  const { page, sql } = app;
  await freeStation("windows");
  const w = await job({ item: "SINCE-EN", due: "2026-12-01", centers: ["windows", "pack"] });
  await sql`update members set lang = 'en' where user_id = 'dev-user'`;
  try {
    await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /New pallet/ }).click();
    const since = page.getByRole("dialog", { name: "Working since when?" });
    await since.waitFor();
    const slider = since.getByRole("slider", { name: "Working since" });
    const box = await slider.boundingBox();
    const middle = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    const nowLabel = await since.getByText("Now", { exact: true }).last().boundingBox();
    const backLabel = await since.getByText("2 hours ago", { exact: true }).boundingBox();
    assert.ok(nowLabel.x > middle, "now is on the right");
    assert.ok(backLabel.x + backLabel.width < middle, "two hours back is on the left");
    await pastDoubleTap(page);
    await page.mouse.click(box.x + box.width - 1, y);
    assert.equal(await slider.inputValue(), "120", "the right end is now");
    await until(page, async () => (await slider.getAttribute("aria-valuetext"))?.includes("Now"), "the slider says now");
    await page.mouse.click(box.x + 1, y);
    assert.equal(await slider.inputValue(), "0", "the left end is two hours back");
    await until(page, async () => (await slider.getAttribute("aria-valuetext"))?.includes("120 min ago"), "the slider says 120 minutes");
    await since.getByRole("button", { name: "Cancel" }).click();
  } finally {
    await sql`update members set lang = 'he' where user_id = 'dev-user'`;
    await freeStation("windows");
  }
});

test("another device reports while this screen is open (owner 4.11: \"אם המשתמש נכנס בלחיצה לייצור או setup, המסך הזה ידולג כי הזמנים מדווחים\"; his photo is a manager's phone, the worker is at the machine): before asking, the pallet and label tiles read the job, so nothing is asked and the reported time stays; a report already on the screen opens the form with no read; a job that moved on opens nothing", async () => {
  const { sql } = app;
  const machineId = await onlyMachine("cut");
  const ctx = await phone();
  const tab = await ctx.newPage();
  const since = tab.getByRole("dialog", { name: "ממתי בעבודה" });
  const labelForm = tab.locator("form", { hasText: "הפקת מדבקות" });
  const palletForm = tab.getByRole("heading", { name: "יצירת משטח" });
  const palletTile = tab.getByRole("button", { name: "משטח חדש" });
  const report = (woId) => app.call(API, "startSetup", { woId, machineId, since: "", operatorId: "" });
  const reported = async (woId) => (await sql`select started_at from runs where work_order_id = ${woId} and phase in ('setup', 'run')`).map((r) => new Date(r.started_at).getTime());
  const fresh = async (item) => {
    await freeStation("cut");
    const w = await job({ item, due: "2026-12-01", centers: ["cut", "pack"] });
    await tab.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await tab.getByRole("button", { name: "READY" }).waitFor();
    return w;
  };
  try {
    // העובד לוחץ READY בטאבלט של המכונה, והטלפון עדיין מראה פקע בלי דיווח
    const labels = await fresh("SINCE-LATE-L");
    await report(labels.id);
    const labelTime = await reported(labels.id);
    await tab.getByRole("button", { name: "תווית מיכל" }).click();
    await tab.getByRole("button", { name: "מדבקות בלי משטח" }).click();
    await since.or(labelForm).first().waitFor();
    assert.equal(await since.count(), 0, "the times are reported: the label form opens with no question");
    await tab.getByRole("button", { name: "התחל ייצור" }).waitFor();
    assert.deepEqual(await reported(labels.id), labelTime, "the time stays as the other device reported it");
    await labelForm.locator("header button").click();

    const w = await fresh("SINCE-LATE-P");
    await report(w.id);
    const palletTime = await reported(w.id);
    await palletTile.click();
    await since.or(palletForm).first().waitFor();
    assert.equal(await since.count(), 0, "the times are reported: the pallet form opens with no question");
    assert.deepEqual(await reported(w.id), palletTime);
    await tab.getByRole("button", { name: "סגירה" }).first().click();
    await palletForm.waitFor({ state: "detached" });

    // דיווח פתוח כבר על המסך: הטופס נפתח מיד, בלי קריאה לשרת (בעלים 3.11: "יש איטיות בהדפסה של המדבקות")
    let reads = 0;
    const count = (route) => {
      if (serverFnOf(route).includes("getStation")) reads++;
      return route.continue();
    };
    await tab.route(/_serverFn/, count);
    await palletTile.click();
    await palletForm.waitFor();
    await tab.unroute(/_serverFn/, count);
    assert.equal(reads, 0, "a report is open on the screen: the form opens with no read");
    await tab.getByRole("button", { name: "סגירה" }).first().click();
    await palletForm.waitFor({ state: "detached" });

    // הפקע עברה הלאה ממכשיר אחר, והמסך עוד מראה אותה בלי דיווח: המסך מראה איפה היא, ולא נפתח כלום בתחנה שהיא כבר לא בה
    const moved = await fresh("SINCE-LATE-M");
    await report(moved.id);
    await app.call(API, "startRun", moved.id);
    await app.call(API, "finishStep", { woId: moved.id });
    await palletTile.click();
    await tab.getByText(/· אריזה/).first().waitFor();
    await tab.waitForTimeout(300);
    assert.equal(await since.count(), 0, "no question for a station he isn't at");
    assert.equal(await palletForm.count(), 0, "no form");
  } finally {
    await ctx.close();
    await freeStation("cut");
  }
});

test("the read behind the pallet and label tiles fails (a phone waking up before the Wi-Fi is back): the screen says so and the tile works again", async () => {
  await freeStation("lam");
  const w = await job({ item: "SINCE-READ", due: "2026-12-01", centers: ["lam", "pack"] });
  const ctx = await phone();
  const tab = await ctx.newPage();
  const since = tab.getByRole("dialog", { name: "ממתי בעבודה" });
  const tile = tab.getByRole("button", { name: "משטח חדש" });
  const drop = (route) => (serverFnOf(route).includes("getStation") ? route.abort() : route.continue());
  try {
    await tab.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await tab.route(/_serverFn/, drop);
    await tile.click();
    await tab.getByRole("status").filter({ hasText: "לא הצלחתי לטעון את התחנה" }).waitFor({ timeout: 8000 });
    assert.equal(await since.count(), 0);
    await until(tab, () => tile.isEnabled(), "the tile works again");
    await tab.unroute(/_serverFn/, drop);
    await tile.click();
    await since.waitFor();
  } finally {
    await ctx.close();
    await freeStation("lam");
  }
});

test("'ממתי בעבודה' is open when another device reports: OK is refused, so the window goes on to the form by itself, the reported time stays and the reason shows; a refusal for another reason keeps the window, with the reason and both buttons", async () => {
  const { sql } = app;
  const machineId = await onlyMachine("cut");
  const ctx = await phone();
  const tab = await ctx.newPage();
  const since = tab.getByRole("dialog", { name: "ממתי בעבודה" });
  const ok = since.getByRole("button", { name: "אישור והמשך להדפסה" });
  const cancel = since.getByRole("button", { name: "ביטול" });
  const report = (woId) => app.call(API, "startSetup", { woId, machineId, since: "", operatorId: "" });
  const reported = async (woId) => (await sql`select started_at from runs where work_order_id = ${woId}`).map((r) => new Date(r.started_at).getTime());
  try {
    for (const [tile, form] of [["משטח חדש", tab.getByRole("heading", { name: "יצירת משטח" })], ["תווית מיכל", tab.locator("form", { hasText: "הפקת מדבקות" })]]) {
      await freeStation("cut");
      const w = await job({ item: "SINCE-REFUSED", due: "2026-12-01", centers: ["cut", "pack"] });
      await tab.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
      await tab.getByRole("button", { name: tile }).click();
      await since.waitFor();

      // סיבה אחרת: פקע אחרת תפסה את המכונה. החלון נשאר, כי עדיין אין דיווח על הפקע הזו
      const other = await job({ item: "SINCE-BUSY", due: "2026-12-01", centers: ["cut", "pack"] });
      await report(other.id);
      await ok.click();
      await since.getByText("המכונה או השלב כבר תפוסים").waitFor();
      await until(tab, () => ok.isEnabled(), "OK works again");
      assert.ok(await cancel.isEnabled());
      await freeStation("cut");

      // מישהו דיווח על הפקע הזו בזמן שהחלון פתוח: החלון לא יכול להיגמר באישור, והזמנים כבר מדווחים
      await report(w.id);
      const time = await reported(w.id);
      await ok.click();
      await form.waitFor({ timeout: 8000 });
      await since.waitFor({ state: "detached" });
      assert.deepEqual(await reported(w.id), time, "no second report, and the time the other device reported");
      await tab.getByRole("status").filter({ hasText: "כבר יש דיווח פעיל על הפקע" }).waitFor();
    }
  } finally {
    await ctx.close();
    await freeStation("cut");
  }
});

test("the network drops as the worker presses OK in 'ממתי בעבודה' (a phone waking up before the Wi-Fi is back): the reason shows and both buttons work again; if the report did reach the server and only the answer was lost, OK again goes on to the form with that one report", async () => {
  const { sql } = app;
  await freeStation("foil");
  const w = await job({ item: "SINCE-NET", due: "2026-12-01", centers: ["foil", "pack"] });
  const ctx = await phone();
  const tab = await ctx.newPage();
  const since = tab.getByRole("dialog", { name: "ממתי בעבודה" });
  const ok = since.getByRole("button", { name: "אישור והמשך להדפסה" });
  const cancel = since.getByRole("button", { name: "ביטול" });
  const runs = async () => (await sql`select id from runs where work_order_id = ${w.id}`).length;
  try {
    await tab.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await tab.getByRole("button", { name: "משטח חדש" }).click();
    await since.waitFor();

    const drop = (route) => (serverFnOf(route).includes("startSetup") ? route.abort() : route.continue());
    await tab.route(/_serverFn/, drop);
    await ok.click();
    await until(tab, () => cancel.isEnabled(), "the buttons come back: without them the window has no way out");
    assert.ok(await ok.isEnabled());
    await since.getByText("אין תשובה מהשרת").waitFor();
    assert.equal(await runs(), 0);
    await tab.unroute(/_serverFn/, drop);

    const lose = async (route) => {
      if (!serverFnOf(route).includes("startSetup")) return route.continue();
      await route.fetch();
      await route.abort();
    };
    await tab.route(/_serverFn/, lose);
    await ok.click();
    await until(tab, async () => (await runs()) === 1, "the report reached the server");
    await until(tab, () => ok.isEnabled(), "OK works again");
    await tab.unroute(/_serverFn/, lose);
    await ok.click();
    await tab.getByRole("heading", { name: "יצירת משטח" }).waitFor({ timeout: 8000 });
    await since.waitFor({ state: "detached" });
    assert.equal(await runs(), 1);
  } finally {
    await ctx.close();
    await freeStation("foil");
  }
});

test("the second tap of a double tap on the tile under the 'ממתי בעבודה' slider does nothing (the band lies over 'משטח חדש' on a phone, and the default of an hour back became 100 minutes): the first moments of the window don't choose, after them a tap does", async () => {
  await freeStation("print");
  const w = await job({ item: "SINCE-TAP", due: "2026-12-01", centers: ["print", "pack"] });
  const ctx = await phone({ viewport: { width: 360, height: 640 } });
  const tab = await ctx.newPage();
  try {
    await tab.clock.install();
    await tab.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    // השעון של הדף עוצר לפני הלחיצה: החלון נפתח ברגע הזה, והזמן של הלחיצה הכפולה לא נגמר עד שמריצים אותו
    await tab.clock.pauseAt(Date.now() + 2000);
    const tile = tab.getByRole("button", { name: /משטח חדש/ });
    const tileBox = await tile.boundingBox();
    await tile.tap();
    const since = tab.getByRole("dialog", { name: "ממתי בעבודה" });
    await since.waitFor();
    const slider = since.getByRole("slider", { name: "בעבודה מ־" });
    const output = since.locator("output");
    const box = await slider.boundingBox();
    const y = box.y + box.height / 2;
    const touch = await fingerOn(ctx, tab);
    const x = tileBox.x + tileBox.width / 2;
    assert.ok(y > tileBox.y && y < tileBox.y + tileBox.height && x > box.x && x < box.x + box.width, `the band lies over the tile: ${JSON.stringify({ tileBox, box })}`);
    const first = await output.innerText();
    await touch({ x, y });
    await tab.waitForTimeout(200);
    assert.equal(await slider.inputValue(), "60", "the second tap is not a choice");
    assert.equal(await output.innerText(), first);
    await tab.clock.runFor(500);
    await touch({ x, y });
    await tab.waitForTimeout(200);
    assert.equal(await slider.inputValue(), "20", "from here a tap on the track chooses");
    assert.notEqual(await output.innerText(), first);
  } finally {
    await ctx.close();
    await freeStation("print");
  }
});

test("a swipe that starts on the 'ממתי בעבודה' slider leaves the time alone (a finger moves the thumb at touch-down, before the browser knows it's a swipe; he'd save 20 minutes back instead of 60 with no warning): what was chosen comes back, with the window scrolling and with nothing to scroll; a tap and a drag still choose, and that is what gets saved", async () => {
  const { sql } = app;
  await freeStation("print");
  const w = await job({ item: "SINCE-SWIPE", due: "2026-12-01", centers: ["print", "pack"] });
  const ctx = await phone({ viewport: { width: 360, height: 640 } });
  const tab = await ctx.newPage();
  try {
    await tab.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await tab.getByRole("button", { name: /משטח חדש/ }).click();
    const since = tab.getByRole("dialog", { name: "ממתי בעבודה" });
    await since.waitFor();
    const slider = since.getByRole("slider", { name: "בעבודה מ־" });
    const output = since.locator("output");
    const box = await slider.boundingBox();
    const y = box.y + box.height / 2;
    const touch = await fingerOn(ctx, tab);
    const settled = async (value, what) => {
      await tab.waitForTimeout(200);
      assert.equal(await slider.inputValue(), value, what);
    };
    const swipe = (x, from, dy) => touch({ x, y: from }, ...[1, 2, 3, 4, 5, 6].map((i) => ({ x, y: from + (dy * i) / 6 })));
    await pastDoubleTap(tab);

    // ברירת המחדל: הסמן קופץ בנגיעה, ומה שהיה חוזר. כאן אין מה לגלול
    const untouched = await output.innerText();
    await swipe(box.x + box.width * 0.2, y, -120);
    await settled("60", "a swipe up keeps the hour back");
    assert.equal(await output.innerText(), untouched);

    // מה שנבחר ביד נשאר בדיוק כמו שהיה
    await touch({ x: box.x + box.width * 0.2, y });
    await settled("100", "a tap on the track chooses");
    const chosen = await output.innerText();
    assert.notEqual(chosen, untouched);
    await swipe(box.x + box.width * 0.7, y, 120);
    await settled("100", "a swipe down keeps what was chosen");
    assert.equal(await output.innerText(), chosen);

    // טלפון עם פסי דפדפן: החלון גבוה מהמסך וגולל
    await tab.setViewportSize({ width: 360, height: 420 });
    await until(tab, () => since.evaluate((el) => el.scrollHeight > el.clientHeight), "the window is taller than the screen");
    const low = await slider.boundingBox();
    await swipe(low.x + low.width * 0.7, low.y + low.height / 2, -100);
    await settled("100", "a swipe that scrolls the window");
    assert.ok((await since.evaluate((el) => el.scrollTop)) > 0, "it did scroll");
    assert.equal(await output.innerText(), chosen);
    await since.evaluate((el) => (el.scrollTop = 0));
    await tab.setViewportSize({ width: 360, height: 640 });

    // גרירה לרוחב עדיין בוחרת, גם כשהאצבע גולשת אחר כך למעלה
    await until(tab, async () => (await slider.boundingBox()).y === box.y, "back in place");
    const at = (part) => box.x + box.width * part;
    await touch({ x: at(0.5), y }, { x: at(0.45), y }, { x: at(0.3), y }, { x: at(0.3), y: y - 100 });
    await settled("85", "a drag across chooses");
    const dragged = await output.innerText();
    assert.notEqual(dragged, chosen);

    await since.getByRole("button", { name: "אישור והמשך להדפסה" }).click();
    await tab.getByRole("heading", { name: "יצירת משטח" }).waitFor();
    const [run] = await sql`select started_at from runs where work_order_id = ${w.id}`;
    assert.equal(plantTime(run.started_at), dragged, "the time on the run is the last one chosen");
  } finally {
    await ctx.close();
    await freeStation("print");
  }
});

test("the 'ממתי בעבודה' window stays still while the thumb moves (the time row used to wrap by the width of 'לפני N דק׳', and the slider hopped under the finger): at phone widths, in every worker language, every stop keeps the window's height and the slider where it is", async () => {
  const { sql } = app;
  await freeStation("uv");
  const w = await job({ item: "SINCE-ROW", due: "2026-12-01", centers: ["uv", "pack"] });
  const ctx = await phone();
  const tab = await ctx.newPage();
  try {
    for (const [lang, tile, title, label] of [
      ["he", "משטח חדש", "ממתי בעבודה", "בעבודה מ־"],
      ["en", "New pallet", "Working since when?", "Working since"],
      ["th", "พาเลทใหม่", "เริ่มทำงานตั้งแต่เมื่อไร?", "ทำงานตั้งแต่"],
      ["hi", "नया पैलेट", "कब से काम चल रहा है?", "काम शुरू"],
    ]) {
      await sql`update members set lang = ${lang} where user_id = 'dev-user'`;
      await tab.setViewportSize({ width: 400, height: 800 });
      await tab.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
      await tab.getByRole("button", { name: tile }).click();
      const since = tab.getByRole("dialog", { name: title });
      await since.waitFor();
      const slider = since.getByRole("slider", { name: label });
      await pastDoubleTap(tab);
      for (const width of [320, 360, 375, 384, 393, 412]) {
        await tab.setViewportSize({ width, height: 800 });
        const shapes = await slider.evaluate(async (el) => {
          const card = el.closest("[role=dialog]").firstElementChild;
          const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set;
          const seen = new Set();
          for (let v = 0; v <= 120; v += 5) {
            setValue.call(el, String(v));
            el.dispatchEvent(new Event("input", { bubbles: true }));
            await new Promise((resolve) => setTimeout(resolve));
            seen.add(`card ${card.getBoundingClientRect().height} slider ${el.getBoundingClientRect().y}`);
          }
          return [...seen];
        });
        assert.equal(shapes.length, 1, `${lang} at ${width}: ${JSON.stringify(shapes)}`);
        assert.equal(await slider.inputValue(), "120", `${lang} at ${width}: the thumb really went through the stops, to now`);
        assert.ok(await since.evaluate((el) => el.scrollWidth <= el.clientWidth), `${lang} at ${width}: nothing sticks out sideways`);
      }
      await since.locator("button").last().click();
      await since.waitFor({ state: "detached" });
    }
  } finally {
    await sql`update members set lang = 'he' where user_id = 'dev-user'`;
    await ctx.close();
    await freeStation("uv");
  }
});

test("tablet keyboard (owner 26.10: \"כשנפתחת מקלדת בטאבלט… המסך נראה חתוך\"): the page shrinks above the keyboard (interactive-widget=resizes-content) and a window taller than what is left scrolls — its top is never cut and its buttons can be reached", async () => {
  const { page } = app;
  assert.match(await page.locator('meta[name="viewport"]').getAttribute("content"), /interactive-widget=resizes-content/);
  const w = await job({ item: "KEYBOARD-1", due: "2026-12-01", centers: ["uv", "pack"] });
  await page.setViewportSize({ width: 1280, height: 800 });
  try {
    await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /משטח חדש/ }).click();
    const since = page.getByRole("dialog", { name: "ממתי בעבודה" });
    if (await since.waitFor({ timeout: 5000 }).then(() => true, () => false)) await since.getByRole("button", { name: "אישור והמשך להדפסה" }).click();
    const qty = page.getByLabel(/כמות להעברה לצעד/);
    await qty.waitFor();
    // המקלדת נפתחת: מה שנשאר מעליה (כמו בטאבלט לרוחב)
    await page.setViewportSize({ width: 1280, height: 340 });
    await qty.focus();
    const title = await page.getByRole("heading", { name: "יצירת משטח" }).boundingBox();
    assert.ok(title && title.y >= 0, `the window's title is not cut off at the top (y=${title?.y})`);
    const shade = await page.getByRole("heading", { name: "יצירת משטח" }).evaluate((h) => getComputedStyle(h.closest(".fixed.inset-0")).backgroundColor);
    assert.notEqual(shade, "rgba(0, 0, 0, 0)", "the dark backdrop stays behind the window");
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/tablet-keyboard-top.png` });
    const ok = page.getByRole("button", { name: "אישור ללא הדפסה" });
    await ok.scrollIntoViewIfNeeded();
    const b = await ok.boundingBox();
    assert.ok(b && b.y >= 0 && b.y + b.height <= 340, `the confirm button can be scrolled into view (y=${b?.y})`);
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/tablet-keyboard.png` });
    await page.getByRole("button", { name: "סגירה" }).first().click().catch(() => {});
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("automatic import to Hashavshevet (owner 30.10: 'מערכת אוטומטית - ללא לחיצה על הייבוא'): the owner creates the server key in the חשבשבת tab (shown once); the server script's call with it is accepted and shows on the tab; the mode goes from בדיקה to קולט; a note the script imported shows 'נקלטה' with the Hashavshevet document", async () => {
  const { page, sql } = app;
  await page.goto(`${BASE}/ship?view=hash`, { waitUntil: "networkidle" });
  const box = page.getByRole("region", { name: "קליטה אוטומטית" });
  await box.getByRole("button", { name: /יצירת מפתח לשרת חשבשבת|מפתח חדש לשרת/ }).click();
  const shown = box.getByRole("status").filter({ hasText: "מוצג פעם אחת" });
  await shown.waitFor();
  const token = (await shown.innerText()).match(/nhs_[0-9a-f]{48}/)?.[0];
  assert.ok(token, "the key is shown");
  const hello = await (await fetch(`${BASE}/api/hash-sync/hello`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ computer: "MAIN_SERVER" }) })).json();
  assert.deepEqual(hello, { mode: "dry" }, "a new key starts in dry");
  assert.equal((await fetch(`${BASE}/api/hash-sync/hello`, { method: "POST", headers: { authorization: "Bearer nhs_00" } })).status, 401);
  await page.reload({ waitUntil: "networkidle" });
  await box.getByText(/MAIN_SERVER/).waitFor();
  await box.getByLabel("מצב הקליטה האוטומטית").selectOption("live");
  await page.waitForTimeout(500);
  const [{ mode }] = await sql`select mode from hash_sync limit 1`;
  assert.equal(mode, "live");
  // a note the script sent and reported as imported
  const w = await job({ item: "HASH-AUTO", due: "2026-12-01", centers: ["pack", "ship"] });
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
  const [{ order_id }] = await sql`select order_id from work_orders where id = ${w.id}`;
  const note = await app.call(API, "createDelivery", { lines: [{ orderId: order_id, qty: 100 }] });
  await app.call(API, "issueDelivery", note.id);
  await sql`update deliveries set hash_sent_at = now(), hash_sent_by = 'חשבשבת אוטומטי', hash_batch = 'auto-test', hash_status = 'imported', hash_doc_id = 98700, hash_doc_type = 4 where id = ${note.id}`;
  try {
    await page.reload({ waitUntil: "networkidle" });
    await page.getByText("נקלטה (תעודת משלוח, מזהה 98700)").waitFor();
    // הבקרה (בעלים 2.11): מה הבדיקה אחרי הקליטה מצאה, הבורר של הבדיקה לפני השליחה, וגיבוי חברת החשבשבת במסך הגיבוי
    await sql`update deliveries set hash_check = 'כמות 90 במקום 100: HASH-AUTO', hash_guard = 'שורה בלי מחיר: HASH-AUTO' where id = ${note.id}`;
    await page.reload({ waitUntil: "networkidle" });
    await page.getByText(/הבדל: כמות 90 במקום 100/).waitFor();
    await page.getByText(/לפני השליחה: שורה בלי מחיר/).waitFor();
    assert.equal(await box.getByLabel("הבדיקה לפני השליחה").inputValue(), "warn", "warns only, until the owner says otherwise");
    await box.getByLabel("הבדיקה לפני השליחה").selectOption("block");
    await page.waitForTimeout(500);
    assert.equal((await sql`select guard_mode from hash_sync limit 1`)[0].guard_mode, "block");
    await sql`update hash_sync set guard_mode = 'warn', last_backup = ${JSON.stringify({ at: new Date().toISOString(), computer: "MAIN_SERVER", file: "OT2016_20261103_0006.bak", bytes: 230608896, seconds: 6, kept: 2, totalBytes: 461217280, freeBytes: 300 * 1024 ** 3, error: "", restoreTest: null })}`;
    await page.goto(`${BASE}/manage?tab=backup`, { waitUntil: "networkidle" });
    const hashBackup = page.getByRole("region", { name: "גיבוי חשבשבת" });
    await hashBackup.getByText("OT2016_20261103_0006.bak").waitFor();
    await hashBackup.getByText(/עוד לא נעשה שחזור ניסיון/).waitFor();
  } finally {
    await sql`update hash_sync set mode = 'off'`;
  }
});

test("delivery notes → Hashavshevet (owner 29.10: \"כל תעודה שהוצאה ב gold flow תיראה בחשבשבת\"): the issued note waits in the 'חשבשבת' tab; picking it and 'הורדת קובץ לחשבשבת' downloads IMOVEIN.DOC and IMOVEIN.PRM (document 21 = תעודת משלוח סוכן) and moves it to 'נשלחו לחשבשבת' with 'הורדה שוב'", async () => {
  const { page, sql } = app;
  const w = await job({ item: "HASH-1", due: "2026-12-01", centers: ["pack", "ship"] });
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
  const [{ order_id }] = await sql`select order_id from work_orders where id = ${w.id}`;
  const note = await app.call(API, "createDelivery", { lines: [{ orderId: order_id, qty: 100 }] });
  await app.call(API, "issueDelivery", note.id);
  const [{ doc_no }] = await sql`select doc_no from deliveries where id = ${note.id}`;
  await page.goto(`${BASE}/ship?view=hash`, { waitUntil: "networkidle" });
  const pick = page.getByRole("checkbox", { name: `בחירת תעודה ${doc_no}` });
  await pick.check();
  const downloads = [];
  page.on("download", (d) => downloads.push(d));
  await page.getByRole("button", { name: /^הורדת קובץ לחשבשבת \(1\)$/ }).click();
  await page.getByRole("status").filter({ hasText: "הקובץ ירד" }).waitFor();
  for (let i = 0; i < 40 && downloads.length < 2; i++) await page.waitForTimeout(100);
  assert.deepEqual(downloads.map((d) => d.suggestedFilename()).sort(), ["IMOVEIN.DOC", "IMOVEIN.PRM"]);
  const { readFileSync } = await import("node:fs");
  const docFile = readFileSync(await downloads.find((d) => d.suggestedFilename() === "IMOVEIN.DOC").path()).toString("latin1");
  const prmFile = readFileSync(await downloads.find((d) => d.suggestedFilename() === "IMOVEIN.PRM").path()).toString("latin1");
  const [from, to] = prmFile.split("\r\n")[3].split(" ").map(Number);
  assert.equal(docFile.split("\r\n")[0].slice(from - 1, to), "21", "document 21 = תעודת משלוח סוכן (PRM: from–to positions)");
  const sent = page.getByLabel("נשלחו לחשבשבת");
  await sent.getByText(doc_no).waitFor();
  assert.ok((await sent.getByRole("button", { name: "הורדה שוב" }).count()) > 0);
  assert.equal(await pick.count(), 0, "no longer waiting");
});

test("signed notes archive (owner 11.11, M00076/26: 'צריך חיתוך נוסף של תעודות שנחתמו ולא נחתמו. כל מה שנחתם עובר לארכיון חתומות'): the usual list shows unsigned notes, 'ארכיון חתומות' the signed ones, each with its count; searching a signed note in the usual list points to the archive", async () => {
  const { page, sql } = app;
  const w = await job({ item: "SIGNED-ARCH", due: "2036-12-01", centers: ["pack", "ship"] });
  const name = `לקוח ארכיון ${Math.floor(Math.random() * 99999)}`;
  const [{ order_id }] = await sql`select order_id from work_orders where id = ${w.id}`;
  await sql`update orders set customer = ${name} where id = ${order_id}`;
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 200, print: false });
  const open = await app.call(API, "createDelivery", { lines: [{ orderId: order_id, qty: 50 }] });
  const signed = await app.call(API, "createDelivery", { lines: [{ orderId: order_id, qty: 60 }] });
  await app.call(API, "issueDelivery", signed.id);
  await sql`update deliveries set pod_name = 'signed.jpg' where id = ${signed.id}`;
  const label = async (id) => (await sql`select doc_no from deliveries where id = ${id}`)[0].doc_no.split("/").reverse().join("/");
  const openNo = await label(open.id);
  const signedNo = await label(signed.id);
  const group = page.getByRole("group", { name: "חתימת לקוח" });

  await page.goto(`${BASE}/ship?q=${encodeURIComponent(name)}`, { waitUntil: "networkidle" });
  await page.getByText(openNo, { exact: true }).first().waitFor();
  assert.equal(await group.getByRole("button", { name: /לא חתומות/ }).getAttribute("aria-pressed"), "true", "the usual list is the unsigned one");
  assert.equal(await page.getByText(signedNo, { exact: true }).count(), 0, "a signed note isn't in the usual list");
  assert.match(await group.innerText(), /לא חתומות\s*1[\s\S]*ארכיון חתומות\s*1[\s\S]*הכל\s*2/);

  await group.getByRole("button", { name: /ארכיון חתומות/ }).click();
  await page.waitForURL(/signed=archive/);
  await page.getByText(signedNo, { exact: true }).first().waitFor();
  assert.equal(await page.getByText(openNo, { exact: true }).count(), 0, "the archive has only signed notes");

  await page.goto(`${BASE}/ship?q=${encodeURIComponent(signedNo)}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "נמצאה תעודה אחת בארכיון החתומות" }).click();
  await page.waitForURL(/signed=archive/);
  await page.getByText(signedNo, { exact: true }).first().waitFor();
});

test("delivery note on a phone (owner 29.10, photo after a pallet scan: the print window opened cut in a corner of a grey page): the A4 note scrolls inside its frame, the page stays the phone's width, and 'הדפסת תעודת משלוח' is whole on the screen", async () => {
  const { page, sql } = app;
  const w = await job({ item: "PHONE-NOTE", due: "2026-12-01", centers: ["pack", "ship"] });
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
  const [{ order_id }] = await sql`select order_id from work_orders where id = ${w.id}`;
  const note = await app.call(API, "createDelivery", { lines: [{ orderId: order_id, qty: 100 }] });
  await app.call(API, "issueDelivery", note.id);
  await page.setViewportSize({ width: 390, height: 844 });
  try {
    await page.goto(`${BASE}/ship/${note.id}?print=${encodeURIComponent(JSON.stringify("1"))}`, { waitUntil: "networkidle" });
    const dialog = page.locator("section").filter({ has: page.getByRole("heading", { name: "הדפסת תעודת משלוח" }) });
    await dialog.waitFor();
    const box = await dialog.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 844, `the window is whole on the screen (${JSON.stringify(box)})`);
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 390, "the page does not get wider than the phone");
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("a delivery note goes by mail (owner 4.11: 'כפתור שליחה ישירה למייל שמוגדר כמייל קבלת תעודות משלוח (ניתן גם לכמה מיילים יחד)'): the drawer says no address is set and offers the card's document mail; once saved one click sends the note as a PDF to all of them, marked as a copy, and it's in the history; a second send asks first; the address also shows in the customer card; a draft has no button", async () => {
  const { page, sql } = app;
  const sent = globalThis.__nativMailSink__;
  sent.length = 0;
  const secret = await app.load("/src/lib/mes/mail/secret.server.ts");
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  await sql`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values (${`gmail-${plantId}`}, ${plantId}, 'gmail', 'orders@example.test', 'connected', 'gmail', ${secret.sealSecret("abcdabcdabcdabcd")}) on conflict (id) do nothing`;
  const w = await job({ item: "MAIL-NOTE", due: "2036-12-01", centers: ["pack", "ship"] });
  const name = `לקוח מייל ${Math.floor(Math.random() * 99999)}`;
  const [{ order_id }] = await sql`select order_id from work_orders where id = ${w.id}`;
  await sql`update orders set customer = ${name} where id = ${order_id}`;
  const cardId = crypto.randomUUID();
  await sql`insert into customers (id, plant_id, name, email) values (${cardId}, ${plantId}, ${name}, 'docs@customer.example')`;
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
  const draft = await app.call(API, "createDelivery", { lines: [{ orderId: order_id, qty: 40 }] });
  const note = await app.call(API, "createDelivery", { lines: [{ orderId: order_id, qty: 60 }] });
  await app.call(API, "issueDelivery", note.id);
  const sendButton = (scope) => scope.getByRole("button", { name: /שליחה (שוב )?במייל/ });

  // a draft has nothing to send yet
  await page.goto(`${BASE}/ship?doc=${draft.id}`, { waitUntil: "networkidle" });
  const drawer = page.getByRole("dialog", { name: /תעודת משלוח/ });
  await drawer.getByRole("button", { name: "ביטול תעודה" }).waitFor();
  assert.equal(await sendButton(drawer).count(), 0, "no mail button on a draft");

  await page.goto(`${BASE}/ship?doc=${note.id}`, { waitUntil: "networkidle" });
  await drawer.getByText("עוד לא הוגדר מייל לקבלת תעודות משלוח").waitFor();
  await sendButton(drawer).click();
  const field = drawer.getByLabel(/מיילים לקבלת תעודות משלוח/);
  assert.equal(await field.inputValue(), "docs@customer.example", "the card's document mail is offered, not sent to by itself");
  assert.equal(sent.length, 0);
  await field.fill("אקדא@customer.example");
  await drawer.getByRole("button", { name: "שמירה בכרטיס" }).click();
  await drawer.getByRole("alert").getByText(/כתובת לא תקינה/).waitFor();
  await field.fill("Accounts@Customer.example; \"Store\" <store@customer.example>");
  // השדה פתוח: אי אפשר לשלוח לכתובת הישנה בטעות, וקישור לא מוחק את מה שהוקלד
  assert.equal(await sendButton(drawer).isDisabled(), true, "no send while the field is open");
  await drawer.getByRole("button", { name: "הגדרה" }).click();
  assert.match(await field.inputValue(), /Accounts@Customer/);
  await drawer.getByRole("button", { name: "שמירה בכרטיס" }).click();
  await drawer.getByText("accounts@customer.example, store@customer.example").waitFor();
  assert.equal(sent.length, 0, "saving is not sending");

  const started = Date.now();
  await sendButton(drawer).click();
  await page.getByText("התעודה נשלחה אל accounts@customer.example, store@customer.example").waitFor({ timeout: 30_000 });
  const took = Date.now() - started;
  assert.ok(took < 8000, `a note with a missing signature file must not wait for it: ${took} ms`);
  assert.equal(sent.length, 1);
  const mail = sent[0];
  assert.deepEqual(mail.to, ["accounts@customer.example", "store@customer.example"]);
  const [{ doc_no }] = await sql`select doc_no from deliveries where id = ${note.id}`;
  const label = doc_no.replace(/^(\d{2})\/(.+)$/, "$2/$1");
  assert.equal(mail.subject, `תעודת משלוח ${label} מאות הזהב · ${name}`);
  const pdf = mail.attachments[0];
  assert.equal(pdf.contentType, "application/pdf");
  assert.equal(pdf.content.subarray(0, 5).toString("latin1"), "%PDF-");
  assert.ok(pdf.content.length > 20_000, `a real page, not an empty one: ${pdf.content.length}`);
  assert.ok(pdf.content.length < 1_500_000, `small enough for one request: ${pdf.content.length}`);
  // the history tells who sent it and to whom, and mail doesn't count as the first print: the original is still there to print
  await drawer.getByText("נשלחה במייל אל accounts@customer.example, store@customer.example").first().waitFor();
  const doc = await app.call(API, "getDelivery", note.id);
  assert.equal(doc.printed, false, "the original is still to be printed");

  // Esc in the address field closes the field, not the drawer
  await drawer.getByRole("button", { name: "שינוי" }).click();
  await field.press("Escape");
  await field.waitFor({ state: "detached" });
  await drawer.getByText("נשלחה במייל אל accounts@customer.example, store@customer.example").first().waitFor();

  // an unsaved internal note survives a send
  await drawer.getByPlaceholder(/להתקשר לפני הגעה/).fill("הערה שלא נשמרה");
  // a second send asks first, and 'ביטול' sends nothing
  await drawer.getByRole("button", { name: "שליחה שוב במייל" }).click();
  const ask = drawer.getByRole("alertdialog", { name: "שליחה נוספת במייל" });
  await ask.getByRole("button", { name: "ביטול" }).click();
  await ask.waitFor({ state: "detached" });
  assert.equal(sent.length, 1);
  await drawer.getByRole("button", { name: "שליחה שוב במייל" }).click();
  await ask.getByRole("button", { name: "כן, לשלוח שוב" }).click();
  await page.waitForFunction(() => !document.querySelector('[role="alertdialog"]'));
  await page.getByText("התעודה נשלחה אל accounts@customer.example, store@customer.example").last().waitFor({ timeout: 30_000 });
  await assert.doesNotReject(async () => {
    for (let i = 0; i < 60 && sent.length < 2; i++) await new Promise((done) => setTimeout(done, 500));
    assert.equal(sent.length, 2);
  });
  await drawer.getByText("נשלחה במייל").nth(1).waitFor();
  assert.equal(await drawer.getByPlaceholder(/להתקשר לפני הגעה/).inputValue(), "הערה שלא נשמרה", "the send doesn't wipe it");

  // too long for one page: nothing goes out, and it says why
  const long = await app.call(API, "createDelivery", { lines: [{ orderId: order_id, qty: 1 }] });
  await app.call(API, "issueDelivery", long.id);
  for (let i = 0; i < 30; i++) {
    await sql`insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty, order_no, job_no)
              select ${crypto.randomUUID()}, delivery_id, order_id, item_code, description, qty, order_no, job_no from delivery_lines where delivery_id = ${long.id} limit 1`;
  }
  await page.goto(`${BASE}/ship?doc=${long.id}`, { waitUntil: "networkidle" });
  await sendButton(drawer).click();
  await drawer.getByRole("alert").getByText(/ארוכה מעמוד אחד/).waitFor({ timeout: 30_000 });
  assert.equal(sent.length, 2, "the clipped note didn't go");

  // the same button on the note's page, on a phone: nothing pushes the page sideways
  await page.setViewportSize({ width: 390, height: 844 });
  try {
    await page.goto(`${BASE}/ship/${note.id}`, { waitUntil: "networkidle" });
    const box = page.getByRole("region", { name: "שליחה במייל" });
    await box.getByText("accounts@customer.example, store@customer.example").first().waitFor();
    await sendButton(box).waitFor();
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 390, "no sideways scroll on a phone");
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }

  // the customer card shows what was saved, and that's where it changes too
  await page.goto(`${BASE}/customers`, { waitUntil: "networkidle" });
  await page.getByLabel("חיפוש לקוח").fill(name);
  await page.getByRole("button", { name: `כרטיס לקוח ${name}` }).click();
  const card = page.getByRole("dialog", { name: "כרטיס לקוח" });
  const inCard = card.getByLabel(/מיילים לקבלת תעודות משלוח/);
  await page.waitForFunction(() => [...document.querySelectorAll("input")].some((i) => i.value === "accounts@customer.example, store@customer.example"));
  await inCard.fill("only@customer.example");
  await card.getByRole("button", { name: "שמירה", exact: true }).click();
  await page.getByText(new RegExp(`מקומות אספקה ל${name}`)).waitFor();
  const [{ docs_emails }] = await sql`select docs_emails from customers where id = ${cardId}`;
  assert.equal(docs_emails, "only@customer.example");
});

test("the QR at the bottom of the note (owner 4.11: 'ה QR צריך להיות בתחתית התעודה'): bottom-left corner, 26 mm, on one page also when the note is full, in Hebrew and English; an old note stays as printed; /n/<code> opens the note for the plant", async () => {
  const { page, sql } = app;
  const w = await job({ item: "QR-NOTE", due: "2026-12-01", centers: ["pack", "ship"] });
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
  const [{ order_id }] = await sql`select order_id from work_orders where id = ${w.id}`;
  const note = await app.call(API, "createDelivery", { lines: [{ orderId: order_id, qty: 100 }] });
  await app.call(API, "issueDelivery", note.id);
  const [{ sign_code: code }] = await sql`select sign_code from deliveries where id = ${note.id}`;
  assert.match(code, /^[A-HJ-NP-Z2-9]{12}$/);
  const mm = 96 / 25.4;
  const measure = async (sheetClass) => {
    await page.goto(`${BASE}/ship/${note.id}`, { waitUntil: "networkidle" });
    const sheet = page.locator(`${sheetClass}`).first();
    await sheet.waitFor();
    return sheet.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const qr = el.querySelector("svg[role=img]")?.getBoundingClientRect();
      const footer = el.querySelector("footer")?.getBoundingClientRect();
      return {
        qr: qr ? { w: qr.width, h: qr.height, left: qr.left - r.left, bottom: r.bottom - qr.bottom } : null,
        footerGap: qr && footer ? footer.top - qr.bottom : 0,
        fits: el.scrollHeight <= el.clientHeight + 1,
        text: el.textContent,
      };
    });
  };
  const near = (a, b, label) => assert.ok(Math.abs(a - b) < 0.6, `${label}: ${a} vs ${b}`);
  for (const [label, rows] of [["3 lines", 2], ["a full note", 11]]) {
    await sql`delete from delivery_lines where delivery_id = ${note.id} and item_code like 'FILL-%'`;
    for (let i = 0; i < rows; i++) {
      await sql`insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty, order_no, job_no)
                values (${crypto.randomUUID()}, ${note.id}, ${order_id}, ${`FILL-${i}`}, 'שורת מילוי', 1, 'PO', ${w.jobNo})`;
    }
    const he = await measure(".delivery-sheet");
    assert.ok(he.qr, `${label}: a QR on the note`);
    near(he.qr.w / mm, 26, `${label}: width`);
    near(he.qr.h / mm, 26, `${label}: height`);
    assert.ok(he.qr.left / mm < 25, `${label}: in the left corner (${he.qr.left / mm} mm)`);
    assert.ok(he.qr.bottom / mm < 40, `${label}: at the bottom (${he.qr.bottom / mm} mm)`);
    assert.ok(he.footerGap > 0, `${label}: above the footer`);
    assert.ok(he.fits, `${label}: nothing is cut`);
    assert.match(he.text, /סריקה לחתימה/);
    assert.ok(he.text.includes(code), `${label}: the code in text`);
    if (process.env.NOTE_SHOTS) await page.locator(".delivery-sheet").first().screenshot({ path: `${process.env.NOTE_SHOTS}/note-${rows}.png` });
  }
  await sql`update deliveries set lang = 'en' where id = ${note.id}`;
  const en = await measure(".delivery-sheet, .packing-sheet");
  assert.ok(en.qr, "a QR on the Packing List");
  near(en.qr.w / mm, 26, "English width");
  assert.ok(en.qr.left / mm < 25 && en.qr.bottom / mm < 40, `English: bottom-left (${JSON.stringify(en.qr)})`);
  assert.match(en.text, /Scan to sign/);
  if (process.env.NOTE_SHOTS) await page.locator(".delivery-sheet, .packing-sheet").first().screenshot({ path: `${process.env.NOTE_SHOTS}/note-en.png` });
  await sql`update deliveries set lang = 'he' where id = ${note.id}`;

  // /n/<code>: מי שמחובר למפעל מגיע לתעודה
  await page.goto(`${BASE}/n/${code}`, { waitUntil: "networkidle" });
  await page.waitForURL(new RegExp(`/ship/${note.id}`));

  // תעודה מלפני השינוי: בלי QR ובלי הכיתוב
  await sql`update deliveries set sign_code = null where id = ${note.id}`;
  const old = await measure(".delivery-sheet");
  assert.equal(old.qr, null);
  assert.doesNotMatch(old.text, /סריקה לחתימה/);
});

test("the driver app against the running site (owner 4.11: 'מחר אני רוצה להתקין אפליקציה שעובדת'): pair, sign a note, send points; the office sees the truck, the signature, and can undo it", async () => {
  const { page, sql } = app;
  const w = await job({ item: "TRUCK-NOTE", due: "2026-12-01", centers: ["pack", "ship"] });
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
  const [{ order_id }] = await sql`select order_id from work_orders where id = ${w.id}`;
  const note = await app.call(API, "createDelivery", { lines: [{ orderId: order_id, qty: 100 }] });
  await app.call(API, "issueDelivery", note.id);
  const [{ sign_code: code }] = await sql`select sign_code from deliveries where id = ${note.id}`;

  // בניהול: קוד חיבור
  await page.goto(`${BASE}/manage`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "משאית", exact: true }).click();
  await page.getByText("חיבור בקוד (טלפון עם גרסה ישנה)").click();
  await page.getByLabel("טלפון חדש").fill("משאית 1");
  await page.getByRole("button", { name: "יצירת קוד חיבור" }).click();
  const shown = page.locator("b[dir=ltr].tracking-widest");
  await shown.waitFor();
  const pairCode = (await shown.textContent()).trim();

  // הטלפון: בלי עוגיות, כמו האפליקציה
  const post = async (action, body, token) => {
    const res = await fetch(`${BASE}/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
    return { status: res.status, body: await res.json() };
  };
  assert.equal((await post("note", { query: code })).status, 401, "no key, no note");
  const paired = await post("pair", { code: pairCode });
  assert.equal(paired.status, 200);
  const token = paired.body.token;
  const seen = await post("note", { query: `https://gold-mes.vercel.app/n/${code}` }, token);
  assert.equal(seen.body.id, note.id);
  const signed = await post("sign", { query: code, signer: "דנה לוי", png: "iVBORw0KGgo=", at: new Date().toISOString(), lat: 32.33, lng: 34.86, accuracy: 9, method: "qr" }, token);
  assert.equal(signed.body.ok, true, JSON.stringify(signed.body));
  const now = Date.now();
  const pts = [15, 10, 5, 0].map((m, i) => ({ at: new Date(now - m * 60_000).toISOString(), lat: 32.3 + i * 0.02, lng: 34.86, accuracy: 10, speed: 14, battery: 77 }));
  assert.equal((await post("points", { points: pts }, token)).body.saved, 4);

  // במשרד: המשאית
  await page.getByRole("button", { name: "רענון" }).click();
  const truck = page.getByRole("region", { name: "משאית 1" });
  await truck.getByText("סוללה 77%").waitFor();
  await truck.getByText("דנה לוי").waitFor();
  await truck.getByRole("button", { name: "7 ימים" }).click();
  assert.match(await truck.getByRole("link", { name: "ניווט ב־Waze" }).getAttribute("href"), /^https:\/\/waze\.com\/ul\?ll=32\.36,34\.86&navigate=yes$/);
  await page.waitForTimeout(2500);
  if (process.env.NOTE_SHOTS) await truck.screenshot({ path: `${process.env.NOTE_SHOTS}/trucks.png` });

  // מסך התעודה: מי חתם, איפה, וביטול קבלה
  await page.goto(`${BASE}/ship/${note.id}`, { waitUntil: "networkidle" });
  await page.getByText("דנה לוי").first().waitFor();
  assert.match(await page.getByRole("link", { name: /פתיחת המיקום במפה/ }).getAttribute("href"), /32\.33,34\.86/);
  page.once("dialog", (d) => d.accept("נחתם בטעות"));
  await page.getByRole("button", { name: "ביטול קבלה" }).click();
  await page.getByRole("button", { name: "ביטול קבלה" }).waitFor({ state: "detached" });
  const [{ status }] = await sql`select status from deliveries where id = ${note.id}`;
  assert.equal(status, "issued");

  // מי שסורק בלי להיות מחובר: בבדיקות כולם מחוברים, ולכן מדמים דחייה של השרת. נשאר דף כללי בלבד
  const stranger = await page.context().browser().newContext();
  const other = await stranger.newPage();
  await other.route("**/_serverFn/**", (r) => r.abort());
  await other.goto(`${BASE}/n/${code}`, { waitUntil: "domcontentloaded" });
  await other.getByText("אין כאן פרטי תעודה").waitFor();
  assert.ok(!(await other.locator("body").innerText()).includes("TRUCK-NOTE"));
  await stranger.close();
});
test("signing several notes on the warehouse phone (owner 12.11: 'מנהל המחסן סורק מספר תעודות משלוח ... חתימה אחת מרוכזת'): notes go on one list, another customer's note is refused, one signature closes them all, each is in the signed archive with its signature, and the page fits the phone", async () => {
  const { sql } = app;
  const name = `לקוח חתימה ${Math.floor(Math.random() * 99999)}`;
  const note = async (item, customer) => {
    const w = await job({ item, due: "2026-12-01", centers: ["pack", "ship"] });
    const [{ order_id }] = await sql`select order_id from work_orders where id = ${w.id}`;
    await sql`update orders set customer = ${customer} where id = ${order_id}`;
    await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
    const created = await app.call(API, "createDelivery", { lines: [{ orderId: order_id, qty: 100 }] });
    await app.call(API, "issueDelivery", created.id);
    const [{ sign_code, doc_no }] = await sql`select sign_code, doc_no from deliveries where id = ${created.id}`;
    return { id: created.id, code: sign_code, label: doc_no.split("/").reverse().join("/") };
  };
  const a = await note("WH-SIGN-A", name);
  const b = await note("WH-SIGN-B", name);
  const other = await note("WH-SIGN-C", `${name} אחר`);

  const ctx = await phone();
  const tab = await ctx.newPage();
  await tab.goto(`${BASE}/ship-sign`, { waitUntil: "networkidle" });
  const field = tab.getByLabel("מספר תעודה או הקוד שמתחת ל־QR");
  const add = async (text) => {
    await field.fill(text);
    await tab.getByRole("button", { name: "הוספה" }).click();
  };
  const status = tab.getByRole("status").first();
  await add(`https://gold-mes.vercel.app/n/${a.code}`);
  await until(tab, async () => (await status.innerText()).includes(`${a.label} נוספה`), "the first note joins the list");
  await add(other.code);
  await until(tab, async () => (await status.innerText()).includes("חתימה אחת היא ללקוח אחד"), "another customer's note is refused");
  await add(b.label.split("/")[0]);
  await until(tab, async () => (await status.innerText()).includes(`${b.label} נוספה`), "the second note, typed by number");
  await add(b.code);
  await until(tab, async () => (await status.innerText()).includes("כבר ברשימה"), "the same note twice is refused");
  const list = tab.getByRole("region", { name: "התעודות לחתימה" });
  assert.equal(await list.getByRole("listitem").filter({ hasText: /^M\d/ }).count(), 2);
  assert.ok(!(await list.innerText()).includes("אחר"), "the other customer's note isn't on the list");

  await tab.getByRole("button", { name: "לחתימה על 2 התעודות" }).click();
  await tab.getByLabel("שם מלא של מי שמקבל").fill("רונית מהלקוח");
  const pad = await tab.getByTestId("sign-pad").boundingBox();
  await tab.mouse.move(pad.x + 20, pad.y + 30);
  await tab.mouse.down();
  for (let i = 1; i <= 30; i++) await tab.mouse.move(pad.x + 20 + i * 8, pad.y + 30 + (i % 6) * 12);
  await tab.mouse.up();
  const width = await tab.evaluate(() => document.documentElement.scrollWidth);
  assert.ok(width <= 400, `nothing goes sideways on the phone (${width})`);
  if (process.env.NOTE_SHOTS) await tab.screenshot({ path: `${process.env.NOTE_SHOTS}/ship-sign.png`, fullPage: true });
  await tab.getByRole("button", { name: "אישור קבלה על 2 תעודות" }).click();
  await tab.getByText("2 תעודות נחתמו בחתימה אחת ונמסרו").waitFor();

  const rows = await sql`select id, status, pod_method, pod_signer, pod_data from deliveries where id in (${a.id}, ${b.id}, ${other.id}) order by id`;
  const by = Object.fromEntries(rows.map((r) => [r.id, r]));
  for (const n of [a, b]) assert.deepEqual([by[n.id].status, by[n.id].pod_method, by[n.id].pod_signer], ["shipped", "warehouse", "רונית מהלקוח"]);
  assert.equal(by[a.id].pod_data, by[b.id].pod_data, "one signature on both");
  assert.equal(by[other.id].status, "issued");
  await ctx.close();

  // מסך התעודות החתומות: כל אחת בארכיון, ועל התעודה מי חתם ושנחתמה בטלפון במחסן
  const { page } = app;
  await page.goto(`${BASE}/ship?signed=archive&q=${encodeURIComponent(name)}`, { waitUntil: "networkidle" });
  for (const n of [a, b]) await page.getByText(n.label, { exact: true }).first().waitFor();
  await page.goto(`${BASE}/ship/${b.id}`, { waitUntil: "networkidle" });
  await page.getByText("רונית מהלקוח").first().waitFor();
  await page.getByText(/נחתם בטלפון במחסן/).waitFor();
  await page.getByRole("button", { name: "ביטול קבלה" }).waitFor();
});

test("delivery note through the office printer (owner 29.10 'אישור הדפסה אינו עובד'; 1.11 'בהפקת תעודה צריכה לצאת הדפסה אוטומטית - למשרד' · 'הודפסה במדפסת דו צדדי, במקום מקור על דף + העתק על דף'): with the plant's delivery-note printer, 'הנפקה' prints by itself — the original and the copy as two print jobs of one A4 page each", async () => {
  const { page, sql } = app;
  const office = await app.call(PRINTERS, "savePrinter", { name: "מדפסת משרד תעודות", queueName: "win:Office-Notes", location: "", paper: "a4" });
  const [{ plant_id: plantId }] = await sql`select plant_id from printers where id = ${office.id}`;
  await app.call(PRINTERS, "setStationPrinter", { centerId: "ship", printerId: office.id, kind: "note" });
  const agentId = `ag-note-${Date.now()}`;
  await sql`insert into print_agents (id, plant_id, name, token_hash, last_seen, discovered) values (${agentId}, ${plantId}, 'בדיקה', ${`h-note-${Date.now()}`}, now(), ${JSON.stringify([{ target: "win:Office-Notes" }])})`;
  const w = await job({ item: "NOTE-PRINT", due: "2026-12-01", centers: ["pack", "ship"] });
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
  const [{ order_id }] = await sql`select order_id from work_orders where id = ${w.id}`;
  const note = await app.call(API, "createDelivery", { lines: [{ orderId: order_id, qty: 100 }] });
  try {
    await page.goto(`${BASE}/ship/${note.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "הנפקה", exact: true }).click();
    const seen = [];
    for (let n = 0; n < 2; n++) {
      let rows = [];
      for (let i = 0; i < 80 && !rows.length; i++) {
        rows = await sql`select id, format, payload from print_jobs where printer_id = ${office.id} and status <> 'done' order by created_at desc limit 1`;
        if (!rows.length) await page.waitForTimeout(500);
      }
      assert.ok(rows[0], `print job ${n + 1} went to the office printer: ${(await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 300)}`);
      assert.equal(rows[0].format, "png-pages");
      const pages = JSON.parse(rows[0].payload).pages;
      assert.equal(pages.length, 1, "one page per job — the original and the copy never share a sheet");
      assert.ok(pages[0].length > 20000, "a real A4 page, not an empty image");
      seen.push(rows[0].id);
      await sql`update print_jobs set status = 'done' where id = ${rows[0].id}`;
    }
    assert.notEqual(seen[0], seen[1], "two jobs: original and copy");
    const [{ status }] = await sql`select status from deliveries where id = ${note.id}`;
    assert.equal(status, "issued");
  } finally {
    await sql`delete from station_printers where plant_id = ${plantId} and center_id = 'ship' and kind = 'note'`;
    await sql`delete from print_agents where id = ${agentId}`;
    await sql`delete from print_jobs where printer_id = ${office.id}`;
    await sql`delete from printers where id = ${office.id}`;
  }
});

test("old-system panel when the new system stands alone (owner 3.11: \"החל מהיום המערכת החדשה עצמאית\"): it says so; no wipe, no way back to writing, no 'put them all back'; the compare still opens for a gap to check", async () => {
  const { page, sql } = app;
  const w = await job({ item: "BOX-ALONE", due: "2026-12-01", centers: ["glue", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const legacy = `L${w.jobNo}`;
  await sql`update work_orders set legacy_no = ${legacy}, legacy_sync = false where id = ${w.id}`;
  await sql`insert into legacy_screens (plant_id, screen, poid, kind, sheet, item, qty) values (${plantId}, 'station:הדבקה', ${legacy}, '', '', 'BOX-ALONE', 777)`;
  const had = (await sql`select mode, last_report, token_hash from legacy_sync where plant_id = ${plantId}`)[0];
  const empty = { received: 0, new: 0 };
  const report = JSON.stringify({ runId: "e2e", mode: "live", startedAt: "2026-11-03T10:00:00Z", finishedAt: "2026-11-03T10:01:00Z", batches: 1, users: { received: 0, members: 0, past: 0, waiting: 0 }, customers: empty, items: empty, workOrders: { received: 0, new: 0, updated: 0, detached: 0, stopped: 0, skipped: 0, byStatus: {} }, pending: { files: 52, new: 0, updated: 33, removed: 0, opened: 6 }, pendingMapping: [] });
  await sql`insert into legacy_sync (plant_id, token_hash, mode, last_report) values (${plantId}, 'e2e-alone', 'live', ${report}) on conflict (plant_id) do update set mode = 'live', last_report = excluded.last_report`;
  const bulk = page.getByRole("button", { name: "להחזיר את כולן להיות כמו בישנה" });
  const compare = page.getByRole("button", { name: "השוואה", exact: true });
  try {
    // בכתיבה: הכל כמו שהיה
    await page.goto(`${BASE}/manage?tab=legacy`, { waitUntil: "networkidle" });
    await compare.click();
    await bulk.waitFor();
    assert.equal(await page.getByRole("button", { name: "עצירה" }).count(), 1);
    assert.ok((await page.getByText("מחיקה וייבוא מחדש מהמערכת הישנה").count()) > 0);
    assert.ok((await page.getByText("ניקוי מערכת הניסוי לפני הייבוא").count()) > 0);
    await page.getByText(/52 קבצי הזמנה בישנה/).waitFor();
    // טאב שנפתח לפני המעבר (בעלים 3.11, טאב מאתמול: "לחצתי עצירה - לא הגיב"): השרת מסרב, והמסך עובר למצב האמיתי
    await sql`update legacy_sync set mode = 'standalone' where plant_id = ${plantId}`;
    await page.getByRole("button", { name: "עצירה" }).click();
    await page.getByText("המערכת עצמאית מ־3.11.2026: הישנה לא כותבת לכאן. חזרה לסנכרון היא שינוי בקוד").waitFor();
    await page.getByText("עצמאית: הישנה לא כותבת לכאן").waitFor();
    assert.equal(await page.getByRole("button", { name: "עצירה" }).count(), 0, "the stale tab caught up");
    // עצמאית
    await page.goto(`${BASE}/manage?tab=legacy`, { waitUntil: "networkidle" });
    await page.getByText("עצמאית: הישנה לא כותבת לכאן").waitFor();
    await page.getByText(/הזמנות נפתחות רק כאן: קובץ הזמנה בתיקייה של הישנה לא נכנס/).waitFor();
    assert.equal(await page.getByText(/קבצי הזמנה בישנה/).count(), 0, "files aren't read, so the panel doesn't report them");
    await compare.click();
    await page.getByText(/נערכו בחדשה ולא מתעדכנות משם/).waitFor();
    await page.getByText(/פקע שהתקדמה כאן תיראה כפער/).waitFor();
    assert.equal(await bulk.count(), 0, "no 'put them all back'");
    assert.equal(await page.getByRole("button", { name: "עצירה" }).count(), 0);
    assert.equal(await page.getByRole("button", { name: "אישור ומעבר לכתיבה" }).count(), 0);
    assert.equal(await page.getByText("מחיקה וייבוא מחדש מהמערכת הישנה").count(), 0);
    assert.equal(await page.getByText("ניקוי מערכת הניסוי לפני הייבוא").count(), 0);
  } finally {
    if (had) await sql`update legacy_sync set mode = ${had.mode}, last_report = ${had.last_report} where plant_id = ${plantId}`;
    else await sql`delete from legacy_sync where plant_id = ${plantId}`;
    await sql`delete from legacy_screens where plant_id = ${plantId} and poid = ${legacy}`;
  }
});

test("imported quantities not multiplied (owner 29.10, 245365 — old 191589: 3,600 sheets × 6 stayed 3,600 at gluing): ניהול → מערכת ישנה lists the job with '3,600 → 21,600' and why; 'תיקון' multiplies it like the die-cut exit, writes it in the job's movements, and the list empties", async () => {
  const { page, sql } = app;
  const w = await job({ item: "BOX1632", due: "2026-12-01", centers: ["print", "die", "glue"] });
  const legacy = `L${w.jobNo}`;
  await sql`update work_orders set legacy_no = ${legacy}, qty = 3600, gross_qty = 3600, qty_in_sheets = true, legacy_sync = false where id = ${w.id}`;
  await sql`update orders set per_sheet = 6, qty_for_wo = 3600, gross_qty = 3600 where id = (select order_id from work_orders where id = ${w.id})`;
  await sql`update route_steps set status = case center_id when 'glue' then 'active' else 'done' end where work_order_id = ${w.id}`;
  try {
    await page.goto(`${BASE}/manage?tab=legacy`, { waitUntil: "networkidle" });
    const box = page.getByLabel("כמויות שלא הוכפלו");
    const row = box.locator("li").filter({ hasText: w.jobNo });
    await row.waitFor();
    assert.match(await row.innerText(), /3,600 → 21,600/);
    assert.match(await row.innerText(), /השטאנץ נסגר בישנה/);
    await box.getByRole("button", { name: /^תיקון \d+ פקעות$/ }).click();
    await box.getByRole("status").filter({ hasText: "תוקנו" }).waitFor();
    const [fixed] = await sql`select qty from work_orders where id = ${w.id}`;
    assert.equal(Number(fixed.qty), 21600);
    const [move] = await sql`select summary from movements where work_order_id = ${w.id} and kind = 'qty'`;
    assert.match(move.summary, /פיצול ליחידות/);
    await row.waitFor({ state: "detached" });
  } finally {
    await sql`update work_orders set status = 'cancelled' where id = ${w.id}`;
  }
});

test("restoring a job the old update overwrote (owner 2.11, 193349): ניהול → מערכת ישנה lists it with the linked job and the numbers; 'לשחזר רק אותה' brings the attributes and units per sheet back", async () => {
  const { page, sql } = app;
  const src = await job({ item: "RESTORE-SRC", due: "2026-12-01", centers: ["print", "die"] });
  await sql`update orders set center_traits = ${JSON.stringify({ print: { varnish: "מבריק" } })}, per_sheet = 6 where id = (select order_id from work_orders where id = ${src.id})`;
  await sql`update work_orders set status = 'done' where id = ${src.id}`;
  const [{ plant_id: plantId }] = await sql`select plant_id from members where user_id = 'dev-user' limit 1`;
  const n = String(930000 + Math.floor(Math.random() * 9999));
  const orderId = `lgo-${plantId}-${n}`;
  const woId = crypto.randomUUID();
  await sql`insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, details, qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type, units_per_hour, created_by, spec, station_notes, center_traits)
    values (${orderId}, ${plantId}, ${n}, 'ווטסאפ', 'לקוח שחזור', 'RESTORE-1', 'קופסה', '', 6000, 1, 6000, 6000, '2026-12-01', 'רגיל', 0, 'dev-user', '{}', '[]', '{}')`;
  await sql`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, job_type, linked, status, created_by, qty_in_sheets) values (${woId}, ${plantId}, ${n}, ${orderId}, 1000, 1000, 'רגיל', ${src.jobNo}, 'released', 'dev-user', false)`;
  try {
    await page.goto(`${BASE}/manage?tab=legacy`, { waitUntil: "networkidle" });
    const row = page.getByLabel("פקעות שהעדכון מהישנה דרס").locator("li").filter({ hasText: n });
    await row.waitFor();
    const text = (await row.innerText()).replace(/\s+/g, " ");
    assert.match(text, new RegExp(`מפקע ${src.jobNo}`));
    assert.match(text, /יח׳ במבלט 1 → 6/);
    await row.getByRole("button", { name: "לשחזר רק אותה" }).click();
    await page.getByRole("status").filter({ hasText: "שוחזרו 1 פקעות" }).waitFor();
    await row.waitFor({ state: "detached" });
    const [saved] = await sql`select o.center_traits, o.per_sheet, o.qty_for_wo, w.qty_in_sheets from orders o join work_orders w on w.order_id = o.id where o.id = ${orderId}`;
    assert.deepEqual([JSON.parse(saved.center_traits).print.varnish, Number(saved.per_sheet), Number(saved.qty_for_wo), saved.qty_in_sheets], ["מבריק", 6, 1000, true]);
  } finally {
    await sql`update work_orders set status = 'cancelled' where id = ${woId}`;
    await sql`update work_orders set status = 'cancelled' where id = ${src.id}`;
  }
});

test("one Hashavshevet note, one document (owner 3.11: \"מופיע במערכת כשני מסמכים ... בתעודות חסר עמודת פרטים\"): the file shows what merges, the drawer has the פרטים column that tells the lines apart, and the merge comes back from the log", async () => {
  const { page, sql } = app;
  const [one, two] = [await job({ item: "MERGE-1", due: "2026-12-01", centers: ["print"] }), await job({ item: "MERGE-1", due: "2026-12-01", centers: ["print"] })];
  const [{ plant_id: plantId }] = await sql`select plant_id from members where user_id = 'dev-user' limit 1`;
  const noteNo = String(700000 + Math.floor(Math.random() * 99999));
  const docs = [];
  for (const [j, qty] of [[one, 500], [two, 600]]) {
    const [o] = await sql`update orders set customer = 'לקוח איחוד', details = '' where id = (select order_id from work_orders where id = ${j.id}) returning id, order_no, description`;
    const id = crypto.randomUUID();
    const lineId = crypto.randomUUID();
    docs.push({ id, docNo: `H${j.jobNo}` });
    await sql`insert into deliveries (id, plant_id, doc_no, customer, status, created_by, created_by_name, doc_date, issued_at, shipped_at, internal_note, hash_sent_at, hash_status, hash_imported_at)
      values (${id}, ${plantId}, ${`H${j.jobNo}`}, 'לקוח איחוד', 'shipped', 'dev-user', 'בדיקה', '2026-11-02', now(), now(), ${`יצא בחשבשבת: ${noteNo} (${qty}, 02.11.26)`}, now(), 'imported', now())`;
    await sql`insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty, order_no, job_no) values (${lineId}, ${id}, ${o.id}, 'MERGE-1', ${o.description}, ${qty}, ${o.order_no}, ${j.jobNo})`;
    await sql`insert into delivery_stock_moves (id, plant_id, delivery_id, line_id, order_id, job_no, item_code, qty, kind, created_by_name) values (${`mv-${lineId}`}, ${plantId}, ${id}, ${lineId}, ${o.id}, ${j.jobNo}, 'MERGE-1', ${qty}, 'issue', 'בדיקה')`;
  }
  const file = { notes: [{ n: noteNo, d: "20261102", lines: [{ key: "MERGE-1", qty: 500, details: "HONEY SWEET - מכסה", base: one.jobNo }, { key: "MERGE-1", qty: 600, details: "HONEY SWEET - תחתית", base: two.jobNo }] }] };
  try {
    await page.goto(`${BASE}/manage?tab=hash`, { waitUntil: "networkidle" });
    const panel = page.getByRole("region", { name: "איחוד מסמכים של אותה תעודה בחשבשבת" });
    await panel.getByLabel("קובץ איחוד").setInputFiles({ name: "merge.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(file)) });
    await panel.getByText(`מתאחד ל־H${noteNo}`).waitFor();
    await panel.getByRole("button", { name: "איחוד 1 תעודות" }).click();
    await panel.getByText("אוחדו 1 תעודות").waitFor();
    const left = await sql`select id, doc_no from deliveries where id in (${docs[0].id}, ${docs[1].id})`;
    assert.deepEqual(left.map((d) => d.doc_no), [`H${noteNo}`]);

    await page.goto(`${BASE}/ship?view=list&doc=${left[0].id}`, { waitUntil: "networkidle" });
    const lines = page.locator("table").filter({ has: page.getByRole("columnheader", { name: "פרטים" }) });
    await lines.getByRole("cell", { name: "HONEY SWEET - מכסה" }).waitFor();
    await lines.getByRole("cell", { name: "HONEY SWEET - תחתית" }).waitFor();

    await page.goto(`${BASE}/manage?tab=hash`, { waitUntil: "networkidle" });
    page.once("dialog", (d) => void d.accept());
    await panel.getByText("יומן ואפשרות החזרה").click();
    await panel.locator("li").filter({ hasText: `H${noteNo}` }).getByRole("button", { name: "להחזיר" }).click();
    await panel.getByText(`האיחוד של תעודה ${noteNo} הוחזר`).waitFor();
    assert.equal((await sql`select id from deliveries where id in (${docs[0].id}, ${docs[1].id})`).length, 2);
  } finally {
    await sql`delete from deliveries where id in (${docs[0].id}, ${docs[1].id})`;
    await sql`update work_orders set status = 'cancelled' where id in (${one.id}, ${two.id})`;
  }
});

test("combination name on the release screen (owner 2.11, COMB/0026): a marked combination shows its name in a field; saving it shows in the row and stays after a reload", async () => {
  const { page } = app;
  const n = Math.floor(Math.random() * 89999) + 10000;
  const part = async (item) => {
    const jobNo = String(840000 + Math.floor(Math.random() * 99999));
    return (await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח שם", itemCode: item, description: "קופסה", qty: 1000, gross: 1000, dueDate: "2026-12-01" })).id;
  };
  const parts = [{ orderId: await part(`NM-A-${n}`), qty: 1000, ups: 1 }, { orderId: await part(`NM-B-${n}`), qty: 1000, ups: 1 }];
  const combo = await app.call(API, "mergeOrders", { name: "", parts });
  await page.goto(`${BASE}/release?wo=${combo.id}`, { waitUntil: "networkidle" });
  const field = page.getByRole("group", { name: "שם הפקע המאוחדת" }).getByLabel("שם הפקע");
  assert.equal(await field.inputValue(), combo.name);
  await field.fill(`מארז ${n}`);
  await page.getByRole("button", { name: "שמירת השם" }).click();
  await page.getByText(`שם הפקע נשמר: מארז ${n}`).waitFor();
  await page.goto(`${BASE}/release?wo=${combo.id}`, { waitUntil: "networkidle" });
  await page.getByRole("row").filter({ hasText: `מארז ${n}` }).first().waitFor();
  assert.equal(await page.getByRole("group", { name: "שם הפקע המאוחדת" }).getByLabel("שם הפקע").inputValue(), `מארז ${n}`);
});

test("waiting for shipment: a search box — typing an item code (or a job number) leaves only its rows, with 'N מתוך M'", async () => {
  const { page } = app;
  const a = await job({ item: "SHIPFIND-AAA", due: "2026-12-01", centers: ["pack", "ship"] });
  const b = await job({ item: "SHIPFIND-BBB", due: "2026-12-01", centers: ["pack", "ship"] });
  for (const w of [a, b]) await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
  await page.goto(`${BASE}/ship?view=new`, { waitUntil: "networkidle" });
  const box = page.getByLabel("חיפוש בממתינות למשלוח");
  await box.waitFor();
  const body = () => page.locator("body").innerText();
  assert.match(await body(), /SHIPFIND-AAA/);
  assert.match(await body(), /SHIPFIND-BBB/);
  await box.fill("shipfind-bbb");
  await page.waitForFunction(() => !document.body.innerText.includes("SHIPFIND-AAA"));
  assert.match(await body(), /SHIPFIND-BBB/);
  assert.match(await body(), /1 מתוך/);
  await box.fill(a.jobNo);
  await page.waitForFunction((no) => document.body.innerText.includes("SHIPFIND-AAA") && !document.body.innerText.includes("SHIPFIND-BBB"), a.jobNo);
});

test("lookup details (owner 25.10: \"בכרטיס אני לא רואה את הפרטים - המארז הוא BLACK BOX - זה מאוד חשוב\"): the result card in the job lookup shows the order's details as the same tag as the job card, before the description so it is never cut", async () => {
  const { page, sql } = app;
  const w = await job({ item: "BOX354C", due: "2026-12-01", centers: ["print", "die"] });
  await sql`update orders set lot = 'Black Box', description = ${"ICONIX LARGE PACKAGING BOX - PINK - Dot131712 WITH A VERY LONG DESCRIPTION THAT DOES NOT FIT"} where id = (select order_id from work_orders where id = ${w.id})`;
  // a list of results (one hit opens the job card by itself)
  await page.goto(`${BASE}/lookup?q=${encodeURIComponent("לקוח דפדפן")}`, { waitUntil: "networkidle" });
  const card = page.getByRole("button", { name: new RegExp(w.jobNo) }).first();
  await card.waitFor();
  const tag = card.getByTitle("פרטים", { exact: false }).filter({ hasText: "Black Box" });
  await tag.waitFor();
  const box = await tag.boundingBox();
  const c = await card.boundingBox();
  assert.ok(box && box.x >= c.x && box.x + box.width <= c.x + c.width, "the tag is whole inside the card");
  if (process.env.E2E_SHOTS) await card.screenshot({ path: `${process.env.E2E_SHOTS}/lookup-lot.png` });

  // long details on a phone: they wrap inside the result card and the job card, the page never scrolls sideways
  const longLot = 'שיש 86*68 2 ק"ג, פרטים ארוכים שלא נחתכים בהדפסה של התעודה';
  await sql`update orders set lot = ${longLot} where id = (select order_id from work_orders where id = ${w.id})`;
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/lookup?q=${encodeURIComponent("לקוח דפדפן")}`, { waitUntil: "networkidle" });
    const phoneCard = page.getByRole("button", { name: new RegExp(w.jobNo) }).first();
    await phoneCard.waitFor();
    const longTag = phoneCard.getByTitle("פרטים", { exact: false }).filter({ hasText: "שיש 86" });
    const t = await longTag.boundingBox();
    const pc = await phoneCard.boundingBox();
    assert.ok(t.x >= pc.x && t.x + t.width <= pc.x + pc.width, `long details stay inside the result card: ${t.x}..${t.x + t.width} vs ${pc.x}..${pc.x + pc.width}`);
    assert.ok(await fits(), "the results do not scroll sideways");
    // owner 16.11 ("צריך לראות גם הזמנת לקוח"): the customer's order says whose it is, and the internal order beside it
    const card16 = (await phoneCard.innerText()).replace(/\s+/g, " ");
    const o = (await sql`select order_no, order_code from orders where id = (select order_id from work_orders where id = ${w.id})`)[0];
    assert.ok(o.order_no && card16.includes(`הזמנת לקוח ${o.order_no}`), card16);
    if (o.order_code) assert.ok(card16.includes(`פנימית ${o.order_code}`), card16);
    if (process.env.E2E_SHOTS) await phoneCard.screenshot({ path: `${process.env.E2E_SHOTS}/lookup-lot-phone.png` });
    await phoneCard.click();
    await page.getByText(longLot, { exact: true }).first().waitFor();
    assert.ok(await fits(), "the job card does not scroll sideways");
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("language at sign-in (owner 1.11: \"חסר החלפת שפה בכניסה - בחירת השפה וכניסה ראשונית תגדיר לעובד (לפי ה USER) את שפת הממשק\"): the login screen switches language and direction, a 4-digit worker password is not blocked, the first login saves the language to the user, a language already set stays unless another is picked; the worker's home and pallet scanning are in that language", async () => {
  const { page, sql } = app;
  const HEB = /[֐-׿]/;
  const stored = async () => (await sql`select lang from members where user_id = 'dev-user'`)[0].lang;
  const noUser = async (route) => {
    const res = await route.fetch();
    const text = (await res.text()).replace("user: DEV_USER", "user: null");
    await route.fulfill({ response: res, body: text, headers: { ...res.headers(), "cache-control": "no-store" } });
  };
  const USER = "**/src/lib/auth/use-current-user*";
  const SIGN = "**/api/auth/sign-in/email";
  const signIn = (route) => route.fulfill({ json: { token: "t", user: { id: "dev-user", email: "w@t.test", name: "w" } } });
  await sql`update members set role = 'operator', lang = 'he' where user_id = 'dev-user'`;
  const openLogin = async () => {
    await page.route(USER, noUser);
    await page.route(SIGN, signIn);
    await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
    await page.getByRole("radiogroup").waitFor();
  };
  const enter = async () => {
    await page.unroute(USER, noUser);
    await page.getByRole("textbox").first().fill("worker1");
    await page.locator("input[type=password]").fill("1234");
    assert.equal(await page.locator("input[type=password]").evaluate((el) => el.checkValidity()), true, "a 4-digit password is allowed");
    await page.locator("form button[type=submit]").click();
    await page.waitForURL(`${BASE}/centers`);
    await page.unroute(SIGN, signIn);
  };
  try {
    await page.setViewportSize({ width: 1024, height: 800 });
    await openLogin();
    await page.evaluate(() => window.localStorage.removeItem("nativ-login-lang"));
    await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
    assert.deepEqual(await page.getByRole("radio").allInnerTexts(), ["עברית", "English", "ไทย", "हिन्दी"], "each language in its own script");
    await page.getByRole("heading", { name: "כניסה לרצפה" }).waitFor();
    assert.equal(await page.locator("div[dir]").first().getAttribute("dir"), "rtl");
    await page.getByRole("radio", { name: "ไทย" }).click();
    await page.getByRole("heading", { name: "เข้าสู่ระบบพื้นที่ผลิต" }).waitFor();
    assert.equal(await page.locator("div[dir]").first().getAttribute("dir"), "ltr", "the screen flips");
    // בלי בלוק גרסת הניסיון: הוא מופיע רק במחשב המקומי, ובעברית
    const onScreen = `${await page.getByRole("heading", { name: "เข้าสู่ระบบพื้นที่ผลิต" }).innerText()}
${await page.locator("form").innerText()}
${await page.locator("footer").innerText()}`;
    assert.ok(!HEB.test(onScreen), onScreen);
    for (const name of ["ชื่อผู้ใช้", "รหัสผ่าน"]) await page.getByPlaceholder(name).waitFor();
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/login-th.png` });
    // כניסה ראשונה: השפה נשמרת למשתמש, ובחירת התחנה (המסך הראשון של העובד) בשפה הזו
    await enter();
    assert.equal(await stored(), "th");
    await page.getByRole("heading", { name: "เลือกศูนย์งาน" }).waitFor();
    const home = (await page.locator("body").innerText()).replace(/עברית/g, "");
    assert.ok(!HEB.test(home), home);
    assert.equal(await page.getByRole("combobox", { name: "ภาษา" }).count() + (await page.getByRole("combobox").count()) > 0, true, "the picker stays on the worker's first screen");
    // נכנס שוב ממכשיר שזוכר שפה אחרת, בלי לבחור: נשאר בשלו
    await sql`update members set lang = 'en' where user_id = 'dev-user'`;
    await openLogin();
    await page.getByRole("heading", { name: "เข้าสู่ระบบพื้นที่ผลิต" }).waitFor();
    await enter();
    assert.equal(await stored(), "en");
    await page.getByRole("heading", { name: "Choose a work center" }).waitFor();
    // בוחר שפה אחרת בכניסה: גוברת
    await openLogin();
    await page.getByRole("radio", { name: "हिन्दी" }).click();
    await enter();
    assert.equal(await stored(), "hi");
    await page.getByRole("heading", { name: "वर्क सेंटर चुनें" }).waitFor();
    // סריקת משטחים של עובד: בשפה שלו
    await page.goto(`${BASE}/ship-scan`, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "पैलेट स्कैन" }).waitFor();
    const scan = await page.locator("body").innerText();
    assert.ok(!HEB.test(scan.replace(/עברית|מפתח מקומי/g, "")), scan);
  } finally {
    await page.unroute(USER, noUser).catch(() => undefined);
    await page.unroute(SIGN, signIn).catch(() => undefined);
    await page.evaluate(() => window.localStorage.removeItem("nativ-login-lang")).catch(() => undefined);
    await sql`update members set role = 'manager', lang = 'he' where user_id = 'dev-user'`;
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  }
});

test("cancelling a split (owner 5.11): a parent that all left says it's split, the window names what goes and warns, and the parent is back at its station", async () => {
  const { page, sql } = app;
  const w = await job({ item: "SPLIT-BACK", due: "2026-12-01", centers: ["print", "die", "glue"] });
  await app.call(API, "releaseWork", [w.id]);
  const machine = (await sql`select id from machines where center_id = 'print' limit 1`)[0].id;
  await app.call(API, "startSetup", { woId: w.id, machineId: machine });
  await app.call(API, "startRun", w.id);
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 400, print: false });
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 600, print: false });
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
  await page.getByText("פוצלה · 2 פתוחות").first().waitFor();
  await page.getByRole("button", { name: "ביטול הפיצול" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByText(/יימחקו/).waitFor();
  assert.match(await dlg.innerText(), /השלטים שהודפסו/);
  const go = dlg.getByRole("button", { name: /למחוק 2 ולהחזיר/ });
  assert.equal(await go.isDisabled(), true, "a reason first");
  await dlg.locator("textarea").fill("בדיקה");
  await go.click();
  await page.getByRole("dialog").waitFor({ state: "detached" }).catch(() => undefined);
  await page.getByText("הפיצול בוטל").first().waitFor();
  const back = (await sql`select status, qty from work_orders where id = ${w.id}`)[0];
  assert.equal(back.status, "released");
  assert.equal(Number(back.qty), 1000);
  await page.getByRole("button", { name: "ביטול הפיצול" }).waitFor({ state: "detached" });
});

test("labels for the whole quantity, two pallets, all undone, then one click on a pallet that empties the station (owner 8.11, 191892/1): the labels are sent, and the sign goes to the printer of the machine just chosen", async () => {
  const { page, sql } = app;
  const label = await app.call(PRINTERS, "savePrinter", { name: "Brother חזרה", queueName: "10.255.255.21", location: "", paper: "label" });
  const signA = await app.call(PRINTERS, "savePrinter", { name: "A4 תחנה", queueName: "win:Repro-A", location: "", paper: "a4" });
  const signB = await app.call(PRINTERS, "savePrinter", { name: "A4 מכונה", queueName: "win:Repro-B", location: "", paper: "a4" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "glue", printerId: label.id, kind: "label" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "glue", printerId: signA.id, kind: "sign" });
  process.env.PRINT_VIA_AGENT = "true";
  const w = await job({ item: "REPRO-ALL", due: "2026-12-01", centers: ["glue", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const machines = await sql`select id from machines where plant_id = ${plantId} and center_id = 'glue' order by name`;
  if (machines.length < 2) {
    await sql`insert into machines (id, plant_id, name, center_id, active) values (${`${plantId}-glue-rp`}, ${plantId}, 'הדבקה חזרה', 'glue', true) on conflict (id) do nothing`;
    machines.push({ id: `${plantId}-glue-rp` });
  }
  // הדף נפתח על מכונה אחת, ובחלון "ממתי בעבודה" בוחרים מכונה אחרת, שלה מדפסות משלה (כמו VEGA90 מול מכונת הקמה)
  const other = machines[0].id;
  const machine = machines[1].id;
  await sql`delete from runs where machine_id in (${other}, ${machine}) and phase in ('setup', 'run')`;
  const labelB = await app.call(PRINTERS, "savePrinter", { name: "Brother מכונה", queueName: "10.255.255.22", location: "", paper: "label" });
  await app.call(PRINTERS, "setMachinePrinter", { machineId: other, printerId: signA.id, kind: "sign" });
  await app.call(PRINTERS, "setMachinePrinter", { machineId: other, printerId: label.id, kind: "label" });
  await app.call(PRINTERS, "setMachinePrinter", { machineId: machine, printerId: signB.id, kind: "sign" });
  await app.call(PRINTERS, "setMachinePrinter", { machineId: machine, printerId: labelB.id, kind: "label" });
  const agent = `ag-rp-${Date.now()}`;
  await sql`insert into print_agents (id, plant_id, name, token_hash, last_seen, discovered) values (${agent}, ${plantId}, 'בדיקה', ${`h-${agent}`}, now(), ${JSON.stringify([{ target: "win:Repro-A" }, { target: "win:Repro-B" }])})`;
  await app.call(API, "savePackData", { woId: w.id, values: { perCarton: "100", perLayer: "2", layers: "5", cartonsPerPallet: "10" } });
  await app.call(API, "startSetup", { woId: w.id, machineId: machine });
  await app.call(API, "startRun", w.id);
  await app.call("/src/lib/mes/box-api.ts", "createBoxLabels", { woId: w.id, totalQty: 5000, unitsPerBox: 100, spool: false, managerOk: true });
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 500, print: false });
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 500, print: false });
  await app.call(API, "clearRun", w.id);
  for (const kind of ["pallet", "pallet", "box"]) {
    const moves = (await app.call(API, "getInquiry", w.id)).movements;
    const move = moves.find((m) => m.canUndo && m.kind === kind);
    assert.ok(move, `${kind} can be undone: ${moves.map((m) => m.kind + ":" + m.canUndo).join(" ")}`);
    await app.call(API, "undoMovement", { id: move.id, reason: "טעות" });
  }
  const before = await sql`select count(*)::int as n from print_jobs where printer_id in (${label.id}, ${signA.id}, ${signB.id})`;
  assert.equal(before[0].n, 0);
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${BASE}/station/${w.id}?machineId=`, { waitUntil: "networkidle" });
    const next = page.getByRole("button", { name: /משטח חדש · 1 מתוך 1/ });
    await next.waitFor();
    assert.match(await next.innerText(), /10 מדבקות \(1–10\)/);
    await next.click();
    const since = page.getByRole("dialog", { name: "ממתי בעבודה" });
    await since.waitFor();
    await since.locator("select").first().selectOption(machine);
    await since.getByRole("button", { name: "אישור והמשך להדפסה" }).click();
    await page.getByRole("button", { name: "אישור והדפסה" }).click();
    let jobs = [];
    for (let i = 0; i < 50 && new Set(jobs.map((j) => j.printer_id)).size < 2; i++) {
      await page.waitForTimeout(500);
      jobs = await sql`select printer_id, copies from print_jobs where printer_id in (${label.id}, ${labelB.id}, ${signA.id}, ${signB.id}) order by created_at`;
    }
    await page.waitForTimeout(1500);
    jobs = await sql`select printer_id, copies from print_jobs where printer_id in (${label.id}, ${labelB.id}, ${signA.id}, ${signB.id}) order by created_at`;
    assert.equal(jobs.filter((j) => j.printer_id === labelB.id).reduce((n, j) => n + Number(j.copies), 0), 10, `the labels were sent: ${JSON.stringify(jobs)}`);
    assert.ok(jobs.some((j) => j.printer_id === signB.id), `the sign went to the machine's printer: ${JSON.stringify(jobs)} (A ${signA.id}, B ${signB.id})`);
    // המסך כבר חזר לרשימה: אם המדפסת נכשלה, העובד עדיין רואה
    await sql`update print_jobs set status = 'done' where printer_id = ${signB.id}`;
    await page.waitForURL(/\/queue\//);
    await sql`update print_jobs set status = 'failed', error = 'המדפסת לא עונה' where printer_id = ${labelB.id}`;
    await page.getByText(/10 מדבקות לא הודפסו/).waitFor({ timeout: 20_000 });
  } finally {
    await sql`delete from print_agents where id = ${agent}`;
    await sql`delete from machine_printers where machine_id in (${other}, ${machine})`;
    delete process.env.PRINT_VIA_AGENT;
  }
});

test("advancing the balance prints a job sign at the station's printer, then back to the queue (owner 8.11, 1003311)", async () => {
  const { page, sql } = app;
  const a4 = await app.call(PRINTERS, "savePrinter", { name: "A4 קידום", queueName: "win:Adv-E2E", location: "", paper: "a4" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "glue", printerId: a4.id, kind: "sign" });
  process.env.PRINT_VIA_AGENT = "true";
  const w = await job({ item: "ADV-1", due: "2026-12-01", centers: ["glue", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const machine = (await sql`select id from machines where plant_id = ${plantId} and center_id = 'glue' order by name limit 1`)[0].id;
  await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
  await sql`delete from machine_printers where machine_id = ${machine}`;
  await app.call(API, "savePackData", { woId: w.id, values: { perCarton: "100", perLayer: "2", layers: "5", cartonsPerPallet: "10" } });
  await app.call(API, "startSetup", { woId: w.id, machineId: machine });
  await app.call(API, "startRun", w.id);
  const agent = `ag-adv-${Date.now()}`;
  await sql`insert into print_agents (id, plant_id, name, token_hash, last_seen, discovered) values (${agent}, ${plantId}, 'בדיקה', ${`h-${agent}`}, now(), ${JSON.stringify([{ target: "win:Adv-E2E" }])})`;
  try {
    await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "קידום יתרה" }).click();
    let jobs = [];
    for (let i = 0; i < 40 && !jobs.length; i++) {
      await page.waitForTimeout(500);
      jobs = await sql`select id from print_jobs where printer_id = ${a4.id}`;
    }
    assert.equal(jobs.length, 1, "one sign sent to the station's printer");
    await sql`update print_jobs set status = 'done' where printer_id = ${a4.id}`;
    await page.waitForURL(/\/queue\//);
  } finally {
    await sql`delete from print_agents where id = ${agent}`;
    delete process.env.PRINT_VIA_AGENT;
  }
});

test("the orange pallet button asks first (owner 8.11): the station's printers by default; nothing printed when both are off, the pallet still recorded; another label printer can be chosen", async () => {
  const { page, sql } = app;
  const label = await app.call(PRINTERS, "savePrinter", { name: "Brother בחירה", queueName: "10.255.255.31", location: "", paper: "label" });
  const other = await app.call(PRINTERS, "savePrinter", { name: "Brother אחרת", queueName: "10.255.255.32", location: "", paper: "label" });
  const sheet = await app.call(PRINTERS, "savePrinter", { name: "A4 בחירה", queueName: "win:Choice-A4", location: "", paper: "a4" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "glue", printerId: label.id, kind: "label" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "glue", printerId: sheet.id, kind: "sign" });
  process.env.PRINT_VIA_AGENT = "true";
  const w = await job({ item: "CHOICE-1", due: "2026-12-01", centers: ["glue", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const machine = (await sql`select id from machines where plant_id = ${plantId} and center_id = 'glue' order by name limit 1`)[0].id;
  await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
  await sql`delete from machine_printers where machine_id = ${machine}`;
  await app.call(API, "savePackData", { woId: w.id, values: { perCarton: "100", perLayer: "2", layers: "2", cartonsPerPallet: "4" } });
  await app.call(API, "startSetup", { woId: w.id, machineId: machine });
  await app.call(API, "startRun", w.id);
  const jobsOf = () => sql`select printer_id, copies from print_jobs where printer_id in (${label.id}, ${other.id}, ${sheet.id})`;
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${BASE}/station/${w.id}?machineId=${machine}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /משטח חדש · 1 מתוך 3/ }).click();
    const dlg = page.getByRole("dialog", { name: "הפקת משטח" }).or(page.getByRole("dialog", { name: "הדפסת משטח" }));
    await dlg.waitFor();
    assert.equal(await dlg.getByRole("combobox", { name: "הדפסת מדבקות" }).inputValue(), label.id, "the station's label printer");
    assert.equal(await dlg.getByRole("combobox", { name: "הדפסת שילוט" }).inputValue(), sheet.id, "the station's sign printer");
    await dlg.getByRole("checkbox", { name: "הדפסת מדבקות" }).uncheck();
    await dlg.getByRole("checkbox", { name: "הדפסת שילוט" }).uncheck();
    await dlg.getByRole("button", { name: "אישור בלי הדפסה" }).click();
    await page.getByRole("button", { name: /משטח חדש · 2 מתוך 3/ }).waitFor();
    assert.equal((await jobsOf()).length, 0, "nothing printed");
    assert.equal((await sql`select count(*)::int as n from box_labels where work_order_id = ${w.id}`)[0].n, 4, "the labels are recorded");

    await page.getByRole("button", { name: /משטח חדש · 2 מתוך 3/ }).click();
    await dlg.waitFor();
    await dlg.getByRole("combobox", { name: "הדפסת מדבקות" }).selectOption(other.id);
    await dlg.getByRole("checkbox", { name: "הדפסת שילוט" }).uncheck();
    await dlg.getByRole("button", { name: "אישור והדפסה" }).click();
    let jobs = [];
    for (let i = 0; i < 40 && !jobs.length; i++) {
      await page.waitForTimeout(500);
      jobs = await jobsOf();
    }
    await page.waitForTimeout(1000);
    jobs = await jobsOf();
    assert.deepEqual(jobs.map((j) => [j.printer_id, Number(j.copies)]), [[other.id, 4]], "only the labels, at the printer chosen");
  } finally {
    delete process.env.PRINT_VIA_AGENT;
  }
});

test("labels by pallet (owner 6.11): pallet data once, then one click prints the pallet's labels and its sign; a last partial pallet asks if the quantity is finished, and the rest goes as scrap", async () => {
  const { page, sql } = app;
  const label = await app.call(PRINTERS, "savePrinter", { name: "Brother משטחים", queueName: "10.255.255.9", location: "", paper: "label" });
  const sheet = await app.call(PRINTERS, "savePrinter", { name: "A4 משטחים", queueName: "win:Pallets-A4", location: "", paper: "a4" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "glue", printerId: label.id, kind: "label" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "glue", printerId: sheet.id, kind: "sign" });
  process.env.PRINT_VIA_AGENT = "true";
  const w = await job({ item: "PALLET-RUN", due: "2026-12-01", centers: ["glue", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const machine = (await sql`select id from machines where plant_id = ${plantId} and center_id = 'glue' limit 1`)[0].id;
  await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
  await app.call(API, "startSetup", { woId: w.id, machineId: machine });
  await app.call(API, "startRun", w.id);
  // מחשב הדפסה מחובר שרואה את מדפסת ה־A4 (כמו GOLD-SERVER)
  const agent = `ag-pr-${Date.now()}`;
  await sql`insert into print_agents (id, plant_id, name, token_hash, last_seen, discovered) values (${agent}, ${plantId}, 'בדיקה', ${`h-${agent}`}, now(), ${JSON.stringify([{ target: "win:Pallets-A4" }])})`;
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    // נתוני המשטח: 100 בקרטון, 2 בקומה, 2 קומות = 400 במשטח. 1,000 בתחנה: 3 משטחים
    await page.getByRole("button", { name: "תווית מיכל" }).click();
    const setup = page.getByRole("dialog", { name: "הפקת מדבקות · נתוני משטח" });
    await setup.waitFor();
    const inputs = setup.locator("input");
    await inputs.nth(0).fill("100");
    await inputs.nth(1).fill("2");
    await inputs.nth(2).fill("2");
    assert.match(await setup.innerText(), /משטח מלא = 4 קרטונים · 400 יח׳/);
    assert.match(await setup.innerText(), /בתחנה 1,000 יח׳ ← 3 משטחים, האחרון 200 \(2 קרטונים\)/);
    await setup.getByRole("button", { name: "שמירה · מתחילים משטחים" }).click();
    const next = page.getByRole("button", { name: /משטח חדש · 1 מתוך 3/ });
    await next.waitFor();
    assert.match(await next.innerText(), /4 מדבקות \(1–4\) \+ שילוט משטח · 400 יח׳/);

    // לחיצה אחת: 4 מדבקות למדפסת המדבקות, משטח של 400, ושלט למדפסת השילוט
    await next.click();
    await page.getByRole("button", { name: "אישור והדפסה" }).click();
    let jobs = [];
    for (let i = 0; i < 60 && new Set(jobs.map((j) => j.printer_id)).size < 2; i++) {
      jobs = await sql`select printer_id, copies from print_jobs where printer_id in (${label.id}, ${sheet.id}) order by created_at`;
      if (new Set(jobs.map((j) => j.printer_id)).size < 2) await page.waitForTimeout(500);
    }
    await page.waitForTimeout(1500);
    jobs = await sql`select printer_id, copies from print_jobs where printer_id in (${label.id}, ${sheet.id}) order by created_at`;
    assert.deepEqual(jobs.map((j) => j.printer_id).sort(), [label.id, sheet.id].sort(), `the labels once and the sign once: ${jobs.map((j) => (j.printer_id === label.id ? "label" : "sheet")).join(",")}`);
    assert.equal(Number(jobs.find((j) => j.printer_id === label.id).copies), 4);
    const boxes = await sql`select box_no, box_count from box_labels where work_order_id = ${w.id} order by box_no`;
    assert.deepEqual(boxes.map((b) => `${b.box_no}/${b.box_count}`), ["1/10", "2/10", "3/10", "4/10"]);
    const out = await sql`select qty from work_orders where wo_no = ${`${w.jobNo}/1`}`;
    assert.equal(Number(out[0]?.qty), 400, "the pallet went on to packing");
    // הסוכן מדווח שהשלט הודפס: החלון נסגר לבד
    await sql`update print_jobs set status = 'done' where printer_id = ${sheet.id}`;
    await page.getByRole("dialog", { name: "הדפסת שלט" }).waitFor({ state: "detached", timeout: 20000 });
    await page.getByRole("button", { name: /משטח חדש · 2 מתוך 3/ }).waitFor();

    // אחרון חלקי: 300 מתוך 600, ואז "הכמות הסתיימה?" — כן, ו־300 פחת
    await page.getByRole("button", { name: "משטח חלקי", exact: true }).click();
    const last = page.getByRole("dialog", { name: "משטח חלקי" });
    await last.locator("input").fill("300");
    assert.match(await last.innerText(), /3 קרטונים · מדבקות 5–7/);
    await last.getByRole("button", { name: "הדפסה · משטח חלקי" }).click();
    await page.getByRole("button", { name: "אישור והדפסה" }).click();
    const stop = page.getByRole("dialog", { name: `עצירה · פקע ${w.jobNo}` });
    await stop.waitFor();
    assert.match(await stop.innerText(), /יצאו 2 משטחים \(700 יח׳\)\. נשארו בתחנה 300/);
    // העובד יצא וחזר, בלי דיווח פתוח (בעלים 9.11, 190944/1/1: "כן, פחת" לא עשה כלום)
    await sql`update runs set phase = 'cleared', finished_at = now() where work_order_id = ${w.id} and phase in ('setup', 'run')`;
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("button", { name: "עצירה", exact: true }).click();
    await stop.waitFor();
    await stop.getByRole("button", { name: /כן, הכמות הסתיימה/ }).click();
    const scrap = page.getByRole("dialog", { name: "הכמות הסתיימה · חסרים 300" });
    await scrap.getByRole("button", { name: "כן, 300 פחת · הפקע נסגרת" }).click();
    await page.waitForURL(/\/queue\//);
    const done = (await sql`select status, qty from work_orders where id = ${w.id}`)[0];
    assert.deepEqual([done.status, Number(done.qty)], ["done", 0]);
    const moves = await sql`select summary from movements where work_order_id = ${w.id} and kind = 'scrap'`;
    assert.match(moves[0].summary, /דיווח פחת: 300 יח׳ בהדבקה · נובע משלב אחר/);
  } finally {
    delete process.env.PRINT_VIA_AGENT;
    await sql`delete from print_jobs where printer_id in (${label.id}, ${sheet.id})`;
    await sql`delete from printers where id in (${label.id}, ${sheet.id})`;
    await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
    await sql`delete from print_agents where id = ${agent}`;
  }
});

test("last partial pallet (owner 11.11, 1003311 at glue): above the balance nobody approves — the reason shows in the window and the button is locked; the quantity at the station prints", async () => {
  const { page, sql } = app;
  const label = await app.call(PRINTERS, "savePrinter", { name: "Brother מעל", queueName: "10.255.255.8", location: "", paper: "label" });
  const sheet = await app.call(PRINTERS, "savePrinter", { name: "A4 מעל", queueName: "win:Over-A4", location: "", paper: "a4" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "glue", printerId: label.id, kind: "label" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "glue", printerId: sheet.id, kind: "sign" });
  process.env.PRINT_VIA_AGENT = "true";
  const w = await job({ item: "PALLET-OVER", due: "2026-12-01", centers: ["glue", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const machine = (await sql`select id from machines where plant_id = ${plantId} and center_id = 'glue' limit 1`)[0].id;
  await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
  await app.call(API, "startSetup", { woId: w.id, machineId: machine });
  await app.call(API, "startRun", w.id);
  const agent = `ag-ov-${Date.now()}`;
  await sql`insert into print_agents (id, plant_id, name, token_hash, last_seen, discovered) values (${agent}, ${plantId}, 'בדיקה', ${`h-${agent}`}, now(), ${JSON.stringify([{ target: "win:Over-A4" }])})`;
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "תווית מיכל" }).click();
    const setup = page.getByRole("dialog", { name: "הפקת מדבקות · נתוני משטח" });
    await setup.waitFor();
    const inputs = setup.locator("input");
    await inputs.nth(0).fill("100");
    await inputs.nth(1).fill("2");
    await inputs.nth(2).fill("10");
    await setup.getByRole("button", { name: "שמירה · מתחילים משטחים" }).click();
    // משטח מלא 2,000 ובתחנה 1,000 (בעלים 11.11): רק כפתור "משטח חלקי", גדול, בלי "משטח חדש"
    const partial = page.getByRole("button", { name: /^משטח חלקי/ });
    await partial.waitFor();
    assert.equal(await page.getByRole("button", { name: /משטח חדש · [0-9]+ מתוך/ }).count(), 0, "no full-pallet button");
    assert.match(await partial.innerText(), /ברירת המחדל: כל מה שנשאר בתחנה \(1,000\)/);

    // 1,000 בתחנה, החלקי 1,150: מנהל מסמן, ואז אפשר להדפיס
    await partial.click();
    const last = page.getByRole("dialog", { name: "משטח חלקי" });
    // מעל התקרה (55%): הסיבה בחלון עצמו, בלי סימון אישור, והכפתור נעול (בעלים 17.11, 1003359/1/1: "לאחר דיווח חוזר לאותו מצב")
    await last.locator("input").first().fill("1600");
    assert.match(await last.innerText(), /יותר מ־55% מעל 1,000: אפשר לכל היותר 1,550/);
    assert.equal(await last.getByLabel("אני מאשר לדווח מעל היתרה (נרשם בשמי)").count(), 0, "nothing to approve above the cap");
    assert.equal(await last.getByRole("button", { name: "הדפסה · משטח חלקי" }).isDisabled(), true, "locked above the cap");
    await last.locator("input").first().fill("1150");
    assert.match(await last.innerText(), /יותר ממה שיש בתחנה \(1,000\)/);
    assert.equal(await last.getByLabel("אני מאשר לדווח מעל היתרה (נרשם בשמי)").count(), 0, "no approval box any more");
    const go = last.getByRole("button", { name: "הדפסה · משטח חלקי" });
    assert.equal(await go.isDisabled(), true, "locked above the balance");
    await last.locator("input").first().fill("1000");
    assert.equal(await go.isDisabled(), false);
    assert.match(await last.innerText(), /10 קרטונים · מדבקות 1–10/);
    await go.click();
    await page.getByRole("button", { name: "אישור והדפסה" }).click();
    let out = [];
    for (let i = 0; i < 60 && !out.length; i++) {
      out = await sql`select qty from work_orders where wo_no = ${`${w.jobNo}/1`}`;
      if (!out.length) await page.waitForTimeout(500);
    }
    assert.equal(Number(out[0]?.qty), 1000, "the whole quantity went on to packing");
    const boxes = await sql`select count(*)::int as n from box_labels where work_order_id = ${w.id}`;
    assert.equal(boxes[0].n, 10);
  } finally {
    delete process.env.PRINT_VIA_AGENT;
    await sql`delete from print_jobs where printer_id in (${label.id}, ${sheet.id})`;
    await sql`delete from printers where id in (${label.id}, ${sheet.id})`;
    await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
    await sql`delete from print_agents where id = ${agent}`;
  }
});

test("the customer's signing page (owner 11.11: the note number \"יהיה קישור לפתיחת התעודה עצמה\"): tapping the number opens the note itself over the page, and back keeps the name already typed", async () => {
  const { page, sql } = app;
  const w = await job({ item: "SIGN-DOC", due: "2026-12-01", centers: ["pack", "ship"] });
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
  const [{ order_id }] = await sql`select order_id from work_orders where id = ${w.id}`;
  const note = await app.call(API, "createDelivery", { lines: [{ orderId: order_id, qty: 100 }] });
  await app.call(API, "issueDelivery", note.id);
  const { token } = await app.call(API, "createSignLink", { id: note.id, sentTo: "" });
  try {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/s/${token}`, { waitUntil: "networkidle" });
    await page.getByLabel("שם מלא").fill("דנה לוי");
    const confirm = page.locator("p", { hasText: "אני מאשר/ת קבלת הסחורה לפי תעודה" });
    await confirm.getByRole("button").click();
    const sheet = page.getByTestId("note-sheet");
    await sheet.waitFor();
    const text = await sheet.innerText();
    assert.match(text, /SIGN-DOC/, "the note's line");
    assert.match(text, /העתק/, "a copy, not the original");
    // מוקטן לרוחב הטלפון
    const box = await sheet.boundingBox();
    assert.ok(box && box.width <= 391, `fits the phone: ${box?.width}`);
    await page.getByRole("button", { name: "חזרה לאישור" }).click();
    await sheet.waitFor({ state: "detached" });
    assert.equal(await page.getByLabel("שם מלא").inputValue(), "דנה לוי", "what was typed stays");
  } finally {
    await page.setViewportSize({ width: 1280, height: 900 });
  }
});

test("traits screen of a combination (owner 11.11: \"להוסיף מאפיינים לבנים - אם נבחר עבורם תהליך מיוחד\"): a child with its own route shows its stations, and opening one fills that child's instructions", async () => {
  const { page } = app;
  const n = Math.floor(Math.random() * 99999);
  const order = async (item, qty) => (await app.call(API, "createOrder", { jobNo: `K${n}${item}`, orderNo: `PO-K${n}${item}`, customer: "לקוח בנים", itemCode: `${item}-${n}`, description: item, qty, gross: qty, dueDate: "2026-12-01" })).id;
  const a = await order("SLEEVE", 1000);
  const b = await order("DRAWER", 1000);
  const combo = await app.call(API, "mergeOrders", { name: "שרוול ומגירה", parts: [{ orderId: a, qty: 1000, ups: 1 }, { orderId: b, qty: 1000, ups: 1 }] });
  const detail = await app.call(API, "getWo", combo.id);
  const sleeve = detail.parts.find((p) => p.itemCode.startsWith("SLEEVE"));
  await app.call(API, "saveRoute", { woId: combo.id, centers: ["print", "die", "glue", "ship"], parts: [{ id: sleeve.id, after: ["windows", "glue"] }] });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/traits/${combo.id}`, { waitUntil: "networkidle" });
  const kid = page.getByRole("region", { name: /^פקע בן / });
  await kid.waitFor();
  assert.equal(await page.getByRole("region", { name: /^פקע בן / }).count(), 1, "only the child with its own route");
  assert.match(await kid.innerText(), /SLEEVE[\s\S]*חלונות[\s\S]*הדבקה/);
  await kid.getByRole("button", { name: /חלונות/ }).click();
  await page.waitForURL(/center=windows/);
  await page.getByText(/^פקע .* · לקוח בנים · מק״ט SLEEVE/).waitFor();
  assert.equal(await page.getByText("לא בניתוב של הפקע הזו").count(), 0, "the child's station opens");
});

test("a missing field on the order form (owner 11.11: \"צריך לצבוע גם את השורה עצמה - ולא להוריד עד שמכניסים את הפרמטר\"): after 'פתיחת הזמנה' each missing row turns red, and stays red until that field is filled", async () => {
  const { page, sql } = app;
  const name = `לקוח חסר ${Math.floor(Math.random() * 99999)}`;
  try {
    await page.setViewportSize({ width: 1365, height: 900 });
    await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
    const red = (text) => page.locator("label[data-missing]").filter({ hasText: text });
    const qtyCell = page.locator("td.field-missing", { has: page.getByLabel("כמות שורה 1") });
    assert.equal(await red("שם לקוח").count(), 0, "nothing red before trying");
    await page.getByRole("button", { name: "פתיחת הזמנה", exact: true }).click();
    await red("שם לקוח").waitFor();
    assert.equal(await red("מס׳ הזמנת לקוח").count(), 1);
    assert.equal(await qtyCell.count(), 1, "no line with a quantity: the quantity cell");
    // ממלאים שם: רק השורה שלו יורדת
    await page.getByLabel("שם לקוח").first().fill(name);
    await red("שם לקוח").waitFor({ state: "detached" });
    assert.equal(await red("מס׳ הזמנת לקוח").count(), 1, "the order number stays red until filled");
    await page.getByLabel("מס׳ הזמנת לקוח").first().fill("PO-MISS");
    await red("מס׳ הזמנת לקוח").waitFor({ state: "detached" });
    // כמות בלי מק״ט ותיאור: הכמות יורדת, המק״ט והתיאור נצבעים
    await page.getByLabel("כמות שורה 1").fill("100");
    await qtyCell.waitFor({ state: "detached" });
    assert.equal(await page.locator("tbody tr").first().locator("td.field-missing").count(), 2, "item code and description");
  } finally {
    await sql`delete from order_drafts where data like ${`%${name}%`}`;
  }
});

test("order form, a line between lines (office 19.11: \"אם אני רוצה להוסיף שורה בין שורות קיימות - לא נותן - רק בסוף\"): the + on a line adds an empty line right below it with the cursor in its item code, the numbering follows, and the button under the table adds at the end", async () => {
  const { page, sql } = app;
  try {
  await page.setViewportSize({ width: 1365, height: 900 });
  await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
  const rows = page.getByTestId("order-line");
  const qtys = () => rows.evaluateAll((trs) => trs.map((tr) => tr.querySelector('input[aria-label^="כמות שורה"]')?.value ?? ""));
  await page.getByLabel("כמות שורה 1").fill("7341");
  await page.getByTestId("order-line-add-end").click();
  await page.getByLabel("כמות שורה 2").fill("7342");
  assert.deepEqual(await qtys(), ["7341", "7342"]);
  // ה־+ של השורה הראשונה: שורה ריקה בין השתיים, לא בסוף
  await rows.first().getByTestId("order-line-add").click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="order-line"]').length === 3);
  assert.deepEqual(await qtys(), ["7341", "", "7342"]);
  assert.equal(await page.getByLabel("כמות שורה 3").inputValue(), "7342", "the numbering follows the place");
  assert.equal(await page.evaluate(() => [...document.querySelectorAll('[data-testid="order-line"]')].findIndex((tr) => tr.contains(document.activeElement))), 1, "the cursor is in the new line");
  assert.equal(await page.evaluate(() => document.activeElement === document.querySelectorAll('[data-testid="order-line"]')[1].querySelector("input")), true, "in its item code");
  // הכפתור שמתחת לטבלה: בסוף
  await page.getByTestId("order-line-add-end").click();
  await page.waitForFunction(() => document.querySelectorAll('[data-testid="order-line"]').length === 4);
  assert.deepEqual(await qtys(), ["7341", "", "7342", ""]);
  } finally {
    // מה שהוקלד נשמר לבד כטיוטה: לא נשארת אחרי הבדיקה
    await page.goto(`${BASE}/`, { waitUntil: "domcontentloaded" }).catch(() => undefined);
    await sql`delete from order_drafts where data like ${'%"qty":"7341"%'}`;
  }
});

test("customer's label window (owner 6.11: \"הכל צריך להיראות במסך אחד. נדרשת התאמה גם לטאבלט, וגם לסלולרי\"): it fits one screen on a desktop and a landscape tablet (\"הטאבלט הוא לרוחב\"), nothing scrolls sideways on a phone, and the carton type is picked from the list", async () => {
  const { page, sql } = app;
  const w = await job({ item: "FIT-1", due: "2026-12-01", centers: ["glue", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const machine = (await sql`select id from machines where plant_id = ${plantId} and center_id = 'glue' limit 1`)[0].id;
  await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
  await app.call(API, "startSetup", { woId: w.id, machineId: machine });
  await app.call(API, "startRun", w.id);
  await app.call(API, "savePackData", { woId: w.id, values: { carton: "3X" } });
  try {
    for (const [name, width, height, fits] of [["desktop", 1366, 768, true], ["tablet-1280x800", 1280, 800, true], ["tablet-1280x720", 1280, 720, true], ["tablet-1024x600", 1024, 600, true], ["phone", 390, 844, false]]) {
      await page.setViewportSize({ width, height });
      await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "תווית מיכל" }).click();
      await page.getByRole("button", { name: /תווית לפי בקשת הלקוח/ }).click();
      const dlg = page.getByRole("dialog", { name: "תווית לפי בקשת הלקוח" });
      await dlg.waitFor();
      await dlg.getByLabel("כותרת (גדולה)").fill("מגש אירוח LOCK בייצרי");
      await dlg.getByLabel("שורה 1").fill("שלום ובוקר טוב");
      assert.match((await dlg.locator(".box-label").innerText()).replace(/\s+/g, " "), /קרטון: 3X/, "by default the carton type of the packing data");
      // "סוג הקרטון הוא בחירה מרשימה" (בעלים 6.11): בחירה אחרת מהרשימה מופיעה בתווית
      await dlg.getByLabel("סוג קרטון").selectOption("NX");
      assert.match((await dlg.locator(".box-label").innerText()).replace(/\s+/g, " "), /קרטון: NX/);
      const size = await dlg.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight, wide: document.documentElement.scrollWidth, view: window.innerWidth }));
      if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/window-${name}.png` });
      assert.ok(size.wide <= size.view, `${name}: nothing scrolls sideways (${size.wide} > ${size.view})`);
      if (fits) assert.ok(size.scroll <= size.client + 2, `${name}: the whole window on one screen (${size.scroll} > ${size.client})`);
      await dlg.getByRole("button", { name: "סגירה" }).click().catch(() => page.keyboard.press("Escape"));
    }
  } finally {
    await page.setViewportSize({ width: 1280, height: 900 });
    await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
  }
});

test("customer's own label (owner 6.11): a big button in label printing opens a template — no customer name, their title and barcode — with a live preview; saved, the labels print that way", async () => {
  const { page, sql } = app;
  const label = await app.call(PRINTERS, "savePrinter", { name: "Brother לקוח", queueName: "10.255.255.11", location: "", paper: "label" });
  const sheet = await app.call(PRINTERS, "savePrinter", { name: "A4 לקוח", queueName: "win:Private-A4", location: "", paper: "a4" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "glue", printerId: label.id, kind: "label" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "glue", printerId: sheet.id, kind: "sign" });
  process.env.PRINT_VIA_AGENT = "true";
  const w = await job({ item: "PRIVATE-1", due: "2026-12-01", centers: ["glue", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const machine = (await sql`select id from machines where plant_id = ${plantId} and center_id = 'glue' limit 1`)[0].id;
  await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
  await app.call(API, "startSetup", { woId: w.id, machineId: machine });
  await app.call(API, "startRun", w.id);
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "תווית מיכל" }).click();
    await page.getByRole("button", { name: /תווית לפי בקשת הלקוח/ }).click();
    const dlg = page.getByRole("dialog", { name: "תווית לפי בקשת הלקוח" });
    await dlg.waitFor();
    // ברירת המחדל: בלי שם הלקוח, והברקוד הרגיל של תווית המיכל (בעלים 6.11) — גם בתצוגה המקדימה
    assert.equal(await dlg.getByRole("checkbox", { name: "בלי שם הלקוח על התווית" }).isChecked(), true);
    assert.equal(await dlg.getByRole("radio", { name: "הברקוד הרגיל של תווית המיכל" }).isChecked(), true);
    await dlg.getByLabel("כותרת (גדולה)").fill("PRIVATE TITLE");
    await dlg.getByLabel("שורה 1").fill("For shop 7");
    const dlgLabel = dlg.locator(".box-label");
    let preview = (await dlgLabel.innerText()).replace(/\s+/g, " ");
    assert.match(preview, /PRIVATE TITLE/);
    assert.match(preview, /מיכל 1 מתוך 10/, "the box count, as on the usual label");
    assert.match(preview, /כמות: /);
    assert.equal(await dlgLabel.locator("svg[aria-label='קוד QR']").count(), 1, "the usual container code");
    assert.doesNotMatch(preview, /לקוח דפדפן/, "no customer name on the preview");
    if (process.env.E2E_SHOTS) await dlgLabel.screenshot({ path: `${process.env.E2E_SHOTS}/label-regular-code.png` });
    // הברקוד של הלקוח במקום הקוד הרגיל
    await dlg.getByText("מספר ברקוד של הלקוח", { exact: true }).click();
    await dlg.getByLabel("מספר ברקוד (המערכת מציירת אותו)").fill("400638133393");
    await dlg.getByText("יצויר EAN-13: 4006381333931").waitFor();
    preview = (await dlgLabel.innerText()).replace(/\s+/g, " ");
    assert.match(preview, /4006381333931/);
    if (process.env.E2E_SHOTS) await dlgLabel.screenshot({ path: `${process.env.E2E_SHOTS}/label-customer-barcode.png` });
    if (process.env.E2E_SHOT) await page.screenshot({ path: process.env.E2E_SHOT, fullPage: false });
    // בעלים 16.11: נשמרת ללקוח + מק״ט + פרטים — אין "לכל הפריטים"
    await dlg.getByText(/ללקוח לקוח דפדפן · מק״ט PRIVATE-1 · פרטים:/).waitFor();
    assert.equal(await dlg.getByText(/לכל הפריטים/).count(), 0);
    await dlg.getByRole("button", { name: /^שמירה/ }).click();
    await dlg.waitFor({ state: "detached" });
    await page.getByText(/התווית לפי בקשת הלקוח נשמרה ללקוח לקוח דפדפן · מק״ט PRIVATE-1/).first().waitFor();
    // הכפתור מסומן
    assert.match(await page.getByRole("button", { name: /תווית לפי בקשת הלקוח/ }).innerText(), /מודפסת תווית לפי בקשת הלקוח/);
    // נתוני משטח, ואז משטח חדש: קודם תצוגה מקדימה ואישור, רק אחר כך נוצרות המדבקות והמשטח
    const setup = page.getByRole("dialog", { name: "הפקת מדבקות · נתוני משטח" });
    await setup.locator("input").nth(0).fill("100");
    await setup.locator("input").nth(1).fill("2");
    await setup.locator("input").nth(2).fill("2");
    await setup.getByRole("button", { name: "שמירה · מתחילים משטחים" }).click();
    await page.getByRole("button", { name: /משטח חדש · 1 מתוך 3/ }).click();
    const confirm = page.getByRole("dialog", { name: "תצוגה מקדימה לפני הדפסה" });
    await confirm.waitFor();
    assert.match(await confirm.innerText(), /משטח 1 מתוך 3 · 4 מדבקות \(1–4\) · 400 יח׳/);
    assert.match((await confirm.locator(".box-label").innerText()).replace(/\s+/g, " "), /PRIVATE TITLE.*כמות: 100/);
    if (process.env.E2E_SHOTS) await confirm.screenshot({ path: `${process.env.E2E_SHOTS}/preview-before-print.png` });
    assert.equal(Number((await sql`select count(*)::int as n from box_labels where work_order_id = ${w.id}`)[0].n), 0, "nothing printed before the approval");
    await confirm.getByRole("button", { name: "אישור והדפסה" }).click();
    let stored = [];
    for (let i = 0; i < 60 && stored.length < 4; i++) {
      stored = await sql`select custom, qty from box_labels where work_order_id = ${w.id}`;
      if (stored.length < 4) await page.waitForTimeout(500);
    }
    assert.equal(stored.length, 4);
    assert.match(stored[0].custom, /PRIVATE TITLE/);
    // המשטח נוצר אחרי המדבקות: מחכים לו
    let out = [];
    for (let i = 0; i < 60 && !out.length; i++) {
      out = await sql`select qty from work_orders where wo_no = ${`${w.jobNo}/1`}`;
      if (!out.length) await page.waitForTimeout(500);
    }
    assert.equal(Number(out[0]?.qty), 400, "the pallet and its quantity as with the usual label");
  } finally {
    delete process.env.PRINT_VIA_AGENT;
    await sql`delete from customer_labels where plant_id = ${plantId}`;
    await sql`delete from print_jobs where printer_id in (${label.id}, ${sheet.id})`;
    await sql`delete from printers where id in (${label.id}, ${sheet.id})`;
    await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
  }
});

test("movements window (owner 1.11:\"30000 גיליונות - גל' - לא יח'\", \"כל תנועה תופסת הרבה מקום — יותר מידע, מצומצם, מסודר ואלגנטי\"): one short row per move in columns; imported moves say גל׳ up to the die and יח׳ after it; the old-system note appears once and not on every row, and says only a transfer can be undone; undo only where it can be done, a faint icon says why not; on a phone nothing scrolls sideways", async () => {
  const { page, sql } = app;
  const w = await job({ item: "MOVES-ROWS", due: "2026-12-01", centers: ["print", "die", "glue"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const actor = (await sql`select id from "user" limit 1`)[0].id;
  const add = (id, at, summary) => sql`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot, created_at) values (${`${w.id}-${id}`}, ${plantId}, ${w.id}, 'legacy', ${summary}, ${actor}, '{}', ${at})`;
  await add("a", "2026-09-27T13:54:00Z", "העברה: פתיחה → הדפסה · 30000 יח׳");
  await add("b", "2026-09-27T13:55:00Z", "הפקע הסתיימה");
  await add("c", "2026-09-28T09:42:00Z", "העברה: הדפסה → שטאנץ · 29850 יח׳");
  await add("d", "2026-09-29T09:42:00Z", "העברה: שטאנץ → הדבקה · 119400 יח׳");
  const open = async () => {
    await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /^תנועות \(/ }).click();
    const dlg = page.getByRole("dialog");
    await dlg.getByText("העברה").first().waitFor();
    return dlg;
  };
  await page.setViewportSize({ width: 1280, height: 800 });
  try {
    let dlg = await open();
    const text = await dlg.innerText();
    assert.match(text, /30,000\s+גל׳/, "sheets before the die");
    assert.match(text, /29,850\s+גל׳/, "sheets into the die");
    assert.match(text, /119,400\s+יח׳/, "units after the die");
    assert.ok(!/30,000\s+יח׳/.test(text), text);
    assert.equal((text.match(/מהמערכת הישנה/g) ?? []).length, 1, "the note once, not on every row");
    const rows = dlg.locator("ol > li").filter({ has: page.locator("bdi") });
    assert.equal(await rows.count(), 3);
    for (const box of await rows.evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))) assert.ok(box <= 40, `row height ${box}`);
    // מהישנה מתבטלת רק העברה, ורק מהקצה (ad690bc). כאן הניתוב של המערכת אחריהן: הקצה הוא הוא, ובהעברות רק הסמל שמסביר למה. מה שאינו העברה — בלי שום כפתור
    assert.equal(await rows.getByRole("button", { name: "ביטול צעד אחורה" }).count(), 0, "the end of the chain is the newer system move");
    assert.equal(await rows.getByRole("button", { name: "למה אי אפשר לבטל" }).count(), 3, "each transfer says why not");
    assert.equal(await dlg.locator("ol > li").filter({ hasText: "הפקע הסתיימה" }).getByRole("button").count(), 0, "no control on a move that can never be undone");
    // העמודות מיושרות: כמות באותו מקום בכל השורות
    const right = await rows.locator("bdi").evaluateAll((els) => els.map((el) => Math.round(el.closest("div").getBoundingClientRect().left)));
    assert.equal(new Set(right).size, 1, right.join());
    await page.keyboard.press("Escape");

    // תנועות של המערכת: ביטול רק בקצה; בשורה חסומה — סמל, ובלחיצה הסיבה
    await app.call("/src/lib/mes/api.ts", "releaseWork", [w.id]);
    const machine = (await sql`select id from machines where center_id = 'print' limit 1`)[0].id;
    await app.call("/src/lib/mes/api.ts", "startSetup", { woId: w.id, machineId: machine });
    await app.call("/src/lib/mes/api.ts", "startRun", w.id);
    dlg = await open();
    assert.equal(await dlg.getByRole("button", { name: "ביטול צעד אחורה" }).count(), 1, "undo on one move only");
    const why = dlg.getByRole("button", { name: "למה אי אפשר לבטל" });
    assert.ok((await why.count()) >= 1);
    await why.first().click();
    await dlg.getByText(/ביטול רק מהקצה/).first().waitFor();

    await page.setViewportSize({ width: 375, height: 800 });
    dlg = await open();
    const sideways = await dlg.locator(".overflow-auto").first().evaluate((el) => el.scrollWidth - el.clientWidth);
    assert.ok(sideways <= 0, `sideways ${sideways}`);
    for (const box of await dlg.locator("ol > li").filter({ hasText: "העברה" }).evaluateAll((els) => els.map((el) => el.getBoundingClientRect().height))) assert.ok(box <= 66, `phone row height ${box}`);
    assert.match(await dlg.innerText(), /30,000\s+גל׳/);
  } finally {
    await page.setViewportSize({ width: 1280, height: 900 });
    // המכונה נשארת פנויה לבדיקות הבאות
    await app.call(API, "clearRun", w.id).catch(() => undefined);
  }
});

test("waiting without a date (owner 29.10: \"תוסיף אפשרות - ממתין ללא תאריך\"): in the date-change window tick 'ממתין ללא תאריך' (no date), check, save — the job card says it; the window then offers a date only, and picking one clears it", async () => {
  const { page, sql } = app;
  const w = await job({ item: "WAIT-NODATE", due: "2026-12-01", centers: ["print", "glue"] });
  const order = async () => (await sql`select due_waiting, due_date::text as due from orders where id = (select order_id from work_orders where id = ${w.id})`)[0];
  await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "שנה תאריך אספקה" }).click();
  const dlg = page.getByRole("dialog", { name: /שינוי תאריך אספקה/ });
  await dlg.getByRole("checkbox", { name: /ממתין ללא תאריך/ }).check();
  assert.equal(await dlg.getByLabel("תאריך אספקה חדש").isDisabled(), true, "no date while waiting");
  await dlg.getByText("בקשת לקוח", { exact: true }).click();
  await dlg.getByRole("button", { name: "בדיקה: מה יושפע" }).click();
  await dlg.getByText(/חדש: ממתין ללא תאריך/).waitFor();
  await dlg.getByRole("button", { name: "שמירה: ממתין ללא תאריך" }).click();
  await dlg.waitFor({ state: "detached" });
  await page.getByText("ממתין ללא תאריך", { exact: true }).first().waitFor();
  assert.deepEqual(Object.values(await order()), [true, "2026-12-01"], "the last date stays underneath");
  // already waiting: no box, a date clears it
  await page.getByRole("button", { name: "שנה תאריך אספקה" }).click();
  await dlg.getByText(/היום: ממתין ללא תאריך/).waitFor();
  assert.equal(await dlg.getByRole("checkbox", { name: /ממתין ללא תאריך/ }).count(), 0);
  await dlg.getByLabel("תאריך אספקה חדש").fill("2030-01-08");
  await dlg.getByText("בקשת לקוח", { exact: true }).click();
  await dlg.getByRole("button", { name: "בדיקה: מה יושפע" }).click();
  await dlg.getByText(/ישן: ממתין ללא תאריך/).waitFor();
  await dlg.getByRole("button", { name: "שמירת התאריך החדש" }).click();
  await dlg.waitFor({ state: "detached" });
  assert.deepEqual(Object.values(await order()), [false, "2030-01-08"]);
});

test("adding quantity at the station (owner 15.11, 1003393/1: \"בפועל היה עוד משטח אבל הכמות הסתיימה והפקע נסגרה\"): when pallets emptied the job, the card offers the manager 'הוספת כמות בהצמדה'; quantity and reason open it again at the station", async () => {
  const { page, sql } = app;
  const w = await job({ item: "ADD-QTY-1", due: "2026-12-01", centers: ["mount", "ship"] });
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 1000, print: false });
  await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "הוספת כמות בהצמדה" }).click();
  const dlg = page.getByRole("dialog", { name: /הוספת כמות בהצמדה/ });
  await dlg.waitFor();
  assert.equal(await dlg.getByRole("button", { name: "הוספה" }).isDisabled(), true, "nothing typed yet");
  await dlg.getByLabel("כמה להוסיף").fill("300");
  await dlg.getByLabel("סיבה").fill("עוד משטח ברצפה");
  await dlg.getByRole("button", { name: "הוספה" }).click();
  await dlg.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "הוספת כמות בהצמדה" }).waitFor({ state: "detached" });
  const [row] = await sql`select qty, status from work_orders where id = ${w.id}`;
  assert.deepEqual([Number(row.qty), row.status], [300, "released"]);
  const [step] = await sql`select status from route_steps where work_order_id = ${w.id} and center_id = 'mount'`;
  assert.equal(step.status, "active");
});

test("route change on the floor (owner 23.11: \"צריך לקחת את שינוי הניתוב הישן ולבצע פונקציונליות מעורבת\"; 1003381): a job already worked on opens the route screen from the card, foil goes in before the station it is at and glue comes out, the window says it moves, and it does", async () => {
  const { page, sql } = app;
  const w = await job({ item: "ROUTE-INSERT-1", due: "2026-12-01", centers: ["print", "glue", "pack", "ship"] });
  const machine = (await sql`select id from machines m where center_id = 'print' and not exists (select 1 from runs r where r.machine_id = m.id and r.finished_at is null) limit 1`)[0].id;
  await app.call(API, "startSetup", { woId: w.id, machineId: machine });
  await app.call(API, "startRun", w.id);
  await app.call(API, "finishStep", { woId: w.id });
  await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
  assert.equal(await page.getByRole("button", { name: "הוספת שלב לניתוב" }).count(), 0, "the one-step window is gone");
  await page.getByRole("link", { name: "שינוי ניתוב" }).click();
  await page.waitForURL(/\/route\//);
  // האישור נפתח כשהמסלול נטען: בחירה לפני כן נמחקת כשהוא מגיע
  await page.getByRole("button", { name: "אישור", disabled: false }).waitFor();
  await page.getByRole("button", { name: "הוספת פויל במקום מסוים" }).click();
  const ask = page.getByRole("dialog", { name: "הכנס מספר לשינוי תהליך" });
  await ask.getByLabel("מספר מקום").fill("2");
  await ask.getByRole("button", { name: "הוספה" }).click();
  // glue out: its tile among all the stations, dimmed because it is in the route
  await page.getByRole("button", { name: /^הדבקה — בתהליך במקום/ }).click();
  await page.getByRole("button", { name: "אישור" }).click();
  const confirm = page.getByRole("dialog", { name: "מה ישתנה בשמירה" });
  await confirm.getByText(`פקע ${w.jobNo} עוברת מהדבקה לפויל`).waitFor();
  await confirm.getByRole("button", { name: "שמירה" }).click();
  await page.waitForURL(/\/lookup/);
  const steps = await sql`select center_id, status from route_steps where work_order_id = ${w.id} order by seq`;
  assert.deepEqual(steps.map((s) => `${s.center_id}:${s.status}`), ["print:done", "foil:active", "pack:pending", "ship:pending"]);
});


test("the station queue's 'פרטים' is the line's own details (owner 22.11, PO26000094: \"עדיין מופיע בפרטים דברים לא נכונים!\"): never the order's summary, the first line's name", async () => {
  const { page, sql } = app;
  const empty = await job({ item: "BXYESH008-Q", due: "2026-12-02", centers: ["glue", "ship"] });
  const own = await job({ item: "BXYESH001-Q", due: "2026-12-02", centers: ["glue", "ship"] });
  await sql`update orders set details = 'קמומיל יש · הזמנת רכש', lot = '' where id = (select order_id from work_orders where id = ${empty.id})`;
  await sql`update orders set details = 'קמומיל יש · הזמנת רכש', lot = 'יער 20 שקיות' where id = (select order_id from work_orders where id = ${own.id})`;
  await page.goto(`${BASE}/queue/glue`, { waitUntil: "networkidle" });
  await page.getByText(empty.jobNo, { exact: true }).first().waitFor();
  const body = await page.locator("body").innerText();
  assert.ok(!body.includes("קמומיל יש · הזמנת רכש"), "the order's summary is not shown as details");
  assert.ok(body.includes("יער 20 שקיות"), "a line's own details are");
});

test("undo chain in the window (owner 15.11, 192891 pallet 5: \"צריך לתת אפשרויות ביטול של מה שצריך לפקע המדוברת\"): undoing a pallet whose job was merged into another lists what to undo first, in order; each opens its own window, and after the last the pallet itself undoes", async () => {
  const { page, sql } = app;
  const w = await job({ item: "UNDO-CHAIN", due: "2026-12-01", centers: ["print", "glue", "pack"] });
  for (const qty of [300, 100]) await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty, print: false });
  const [p1] = await sql`select id from work_orders where wo_no = ${`${w.jobNo}/1`}`;
  const [p2] = await sql`select id from work_orders where wo_no = ${`${w.jobNo}/2`}`;
  await app.call("/src/lib/mes/pallet-api.ts", "mergePallets", { woId: p1.id, from: [p2.id] });
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: p1.id, qty: 400, print: false });

  await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /^תנועות \(/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "ביטול צעד אחורה" }).first().click();
  const outer = page.getByRole("dialog", { name: "ביטול צעד אחורה" });
  const chain = outer.getByTestId("undo-chain");
  await chain.waitFor();
  assert.equal(await chain.locator("li").count(), 2, await chain.innerText());
  assert.match(await chain.locator("li").nth(1).innerText(), /איחוד משטח/);
  assert.equal(await chain.getByRole("button", { name: "לביטול" }).count(), 1, "only the first can be undone now");

  for (const left of [1, 0]) {
    await chain.getByRole("button", { name: "לביטול" }).click();
    const inner = page.getByRole("dialog", { name: "ביטול צעד אחורה" }).nth(1);
    await inner.getByRole("textbox").fill("בדיקת שרשרת");
    await inner.getByRole("button", { name: "ביטול התנועה" }).click();
    await inner.waitFor({ state: "detached" });
    if (left) await chain.locator("li").nth(left).waitFor({ state: "detached" });
  }
  await chain.waitFor({ state: "detached" });
  await outer.getByRole("textbox").fill("בדיקת שרשרת");
  await outer.getByRole("button", { name: "ביטול התנועה" }).click();
  await outer.waitFor({ state: "detached" });
  assert.equal((await sql`select id from work_orders where id = ${p2.id}`).length, 0, "the pallet job is gone");
  const [back] = await sql`select qty from work_orders where id = ${p1.id}`;
  assert.equal(Number(back.qty), 300);
});

test("taking one pallet out of a merge in the window (owner 15.11, 192891: \"ביטול יבטל את כל הפיצול\"): /2 and /3 merged into /1 — undoing the pallet of /3 offers 'הוצאה מאיחוד' of /3 only, then the pallet itself undoes; /2 stays merged", async () => {
  const { page, sql } = app;
  const w = await job({ item: "UNMERGE-ONE", due: "2026-12-01", centers: ["print", "glue", "pack"] });
  for (const qty of [300, 100, 50]) await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty, print: false });
  const ids = {};
  for (const n of [1, 2, 3]) ids[n] = (await sql`select id from work_orders where wo_no = ${`${w.jobNo}/${n}`}`)[0].id;
  await app.call("/src/lib/mes/pallet-api.ts", "mergePallets", { woId: ids[1], from: [ids[2], ids[3]] });

  await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /^תנועות \(/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "ביטול צעד אחורה" }).first().click();
  const outer = page.getByRole("dialog", { name: "ביטול צעד אחורה" });
  const chain = outer.getByTestId("undo-chain");
  await chain.waitFor();
  assert.equal(await chain.locator("li").count(), 1, await chain.innerText());
  assert.match(await chain.innerText(), new RegExp(`הוצאה מאיחוד: 50 של ${w.jobNo}/3`));
  await chain.getByRole("button", { name: "לביטול" }).click();
  const inner = page.getByRole("dialog", { name: "הוצאת משטח מאיחוד" });
  await inner.getByText(/450 → 400/).waitFor();
  await inner.getByRole("textbox").fill("רק משטח 3");
  await inner.getByRole("button", { name: "ביטול התנועה" }).click();
  await inner.waitFor({ state: "detached" });
  await chain.waitFor({ state: "detached" });
  await outer.getByRole("textbox").fill("רק משטח 3");
  await outer.getByRole("button", { name: "ביטול התנועה" }).click();
  await outer.waitFor({ state: "detached" });
  assert.equal((await sql`select id from work_orders where id = ${ids[3]}`).length, 0, "the pallet job of /3 is gone");
  const [one] = await sql`select qty from work_orders where id = ${ids[1]}`;
  const [two] = await sql`select qty, status from work_orders where id = ${ids[2]}`;
  assert.deepEqual([Number(one.qty), Number(two.qty), two.status], [400, 0, "done"]);
});

test("lookup chain: clicking a pallet job number opens the worker screen at the station where the pallet is (glue)", async () => {
  const { page, sql } = app;
  const w = await job({ item: "CHAIN-1", due: "2026-12-01", centers: ["print", "glue"] });
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
  const [child] = await sql`select w.id, w.wo_no from work_orders w where w.wo_no like ${`${w.jobNo}/%`} order by w.created_at desc limit 1`;
  assert.ok(child, "a pallet job was created");
  await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
  const link = page.getByRole("link", { name: child.wo_no, exact: true });
  await link.waitFor();
  await link.click();
  await page.waitForURL(new RegExp(`/station/${child.id}`));
});

/** קומבינציה של שני פריטים שיצאה מהשטאנץ במשטח ואז ב"קידום יתרה", והבן הראשון הוציא שני משטחים בהדבקה. מחזיר את הבן ואת מה שסביבו */
async function comboChildInPallets({ lotA, lotB, itemA = "", itemB = "", descA = "A", descB = "B" }) {
  const { sql } = app;
  const n = Math.floor(Math.random() * 99999);
  const order = async (tag, item, description, qty, lot) => {
    const jobNo = `R${n}${tag}`;
    const { id } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${n}${tag}`, customer: "לקוח קשרים", itemCode: item || `${tag}-${n}`, description, qty, gross: qty, dueDate: "2026-12-01" });
    await sql`update orders set lot = ${lot} where id = ${id}`;
    return { id, jobNo };
  };
  const a = await order("A", itemA, descA, 1000, lotA);
  const b = await order("B", itemB, descB, 500, lotB);
  const combo = await app.call(API, "mergeOrders", { name: "", parts: [{ orderId: a.id, qty: 1000, ups: 2 }, { orderId: b.id, qty: 500, ups: 1 }] });
  const detail = await app.call(API, "getWo", combo.id);
  await app.call(API, "saveRoute", { woId: combo.id, centers: ["print", "die"], parts: detail.parts.map((part) => ({ id: part.id, after: ["glue"] })) });
  await app.call(API, "releaseWork", [combo.id]);
  const plantId = (await sql`select plant_id from work_orders where id = ${combo.id}`)[0].plant_id;
  const machine = async (center) => (await sql`select id from machines where plant_id = ${plantId} and center_id = ${center} limit 1`)[0].id;
  const run = async (woId, center) => {
    const id = await machine(center);
    await sql`delete from runs where machine_id = ${id} and phase in ('setup', 'run')`;
    await app.call(API, "startSetup", { woId, machineId: id });
    await app.call(API, "startRun", woId);
  };
  await run(combo.id, "print");
  await app.call(API, "finishStep", { woId: combo.id });
  // מבלט במחסן עם מיקום, כדי שהשטאנץ לא ייעצר
  const { dotKey } = await app.load("/src/lib/mes/rules/dies.ts");
  const dot = `T-R${n}`;
  await sql`insert into dies (id, plant_id, dot, dot_key, status, location) values (${crypto.randomUUID()}, ${plantId}, ${dot}, ${dotKey(dot)}, 'stock', 'מדף בדיקה') on conflict (plant_id, dot_key) do nothing`;
  for (const o of [a, b]) await sql`update orders set center_traits = ${JSON.stringify({ die: { dot } })} where id = ${o.id}`;
  await run(combo.id, "die");
  const PALLET = "/src/lib/mes/pallet-api.ts";
  await app.call(PALLET, "createPallet", { woId: combo.id, qty: 200, print: false });
  await app.call(API, "finishStep", { woId: combo.id });
  const child = (await sql`select id from work_orders where wo_no = ${a.jobNo} order by created_at desc limit 1`)[0];
  await run(child.id, "glue");
  await app.call(PALLET, "createPallet", { woId: child.id, qty: 200, print: false });
  await app.call(PALLET, "createPallet", { woId: child.id, qty: 100, print: false });
  await sql`delete from runs where work_order_id = ${child.id} and phase in ('setup', 'run')`;
  return { a, b, childId: child.id, comboNo: detail.woNo };
}

test("job card relations (owner 15.11, 1003350: \"מה זה הבלאגן הזה???? מלא מלל שלא רלוונטי\"): every related job is listed once, the job itself is not a row, its own details repeat on no row, and the total of its parts is one line", async () => {
  const { page } = app;
  const lotA = "מידות: אורך 260 רוחב 60 גובה 108 כמות: 2000 יחידות גרפיקה: 3 צבעים";
  const lotB = "מידות: אורך 260 רוחב 60 גובה 50 כמות: 1000 יחידות גרפיקה: 3 צבעים";
  const { a, b, childId } = await comboChildInPallets({ lotA, lotB });
  await page.goto(`${BASE}/lookup?wo=${childId}`, { waitUntil: "networkidle" });
  const chain = page.locator("section").filter({ has: page.getByRole("heading", { name: "קשרים", exact: true }) }).last();
  await chain.getByText(`${a.jobNo}/1`, { exact: true }).first().waitFor();
  // שורות הקשרים: המספר שבראש השורה, והטקסט שלה. שורות כותרת (col-span-full) בחוץ
  const rows = await chain.locator("li:not(.col-span-full)").evaluateAll((els) =>
    els.map((li) => ({ no: (li.querySelector(":scope > a, :scope > button, :scope > span.font-bold")?.textContent ?? "").trim(), text: li.innerText })),
  );
  const nos = rows.map((r) => r.no);
  assert.deepEqual([...new Set(nos)].sort(), [...nos].sort(), `no job twice: ${nos.join(", ")}`);
  assert.ok(!nos.includes(a.jobNo), "the card's own job is not a row of its relations");
  for (const no of [`${a.jobNo}/1`, `${a.jobNo}/2`, `${a.jobNo}/3`, b.jobNo]) assert.ok(nos.includes(no), `${no} is listed`);
  // תת־הפקעות של אותה הזמנה: בלי ה"פרטים" שלה (הם בראש הכרטיס). האח: עם שלו
  const own = rows.filter((r) => r.no.startsWith(`${a.jobNo}/`));
  assert.equal(own.length, 3);
  assert.ok(own.every((r) => !r.text.includes("מידות")), `the job's own details repeat on no row: ${own.map((r) => r.text).join(" | ")}`);
  assert.ok(rows.find((r) => r.no === b.jobNo).text.includes(lotB), "another item on the sheet keeps its details");
  // הגיליון והמשטחים שלו יושבים על ההזמנה של הבן הראשון, שהוא הפקע של הכרטיס: גם עליהם הפרטים שלה לא חוזרים
  assert.ok(rows.every((r) => !r.text.includes(lotA)), `the job's own details are on no row at all: ${rows.filter((r) => r.text.includes(lotA)).map((r) => r.no).join(", ")}`);
  // הסך של כל החלקים, פעם אחת, עם מה שבפקע עצמה
  const text = await chain.innerText();
  assert.match(text, /סך הכול 1,000 · מתוכם בפקע הזו 300/);
  assert.equal(text.split("סך הכול").length - 1, 1);
  // "פרטים" של פקע אחרת: בשורה אחת, לא בלוק של שתי שורות
  const tag = chain.locator("li").filter({ has: page.getByRole("button", { name: b.jobNo, exact: true }) }).locator(".bg-setup").first();
  const box = await tag.boundingBox();
  assert.ok(box && box.height < 30, `one line: ${box?.height}`);
});

test("inquiry on the station screen (owner 2.11: clicking the C job left the screen): a job in the chain opens its own card in the same window, and back returns to the station's job", async () => {
  const { page } = app;
  const source = await job({ item: "INQ-SRC", due: "2026-12-01", centers: ["print", "glue"] });
  const jobNo = String(700000 + Math.floor(Math.random() * 99999));
  const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח דפדפן", itemCode: "INQ-NEW", description: "INQ-NEW", qty: 1000, gross: 1000, dueDate: "2026-12-01" });
  const { id } = await app.call(API, "advanceOrder", { orderId, qty: 1000, gross: 1000, linked: source.jobNo });
  await app.call(API, "saveRoute", { woId: id, centers: ["print", "glue"] });
  await app.call(API, "releaseWork", [id]);
  await page.goto(`${BASE}/station/${id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "שאילתא", exact: true }).click();
  await page.getByRole("heading", { name: new RegExp(`^פקע ${jobNo}`) }).waitFor();
  await page.getByRole("button", { name: source.jobNo, exact: true }).click();
  await page.getByRole("heading", { name: new RegExp(`^פקע ${source.jobNo}`) }).waitFor();
  assert.match(page.url(), new RegExp(`/station/${id}`), "still on the station screen");
  await page.getByRole("button", { name: `חזרה · ${jobNo}` }).click();
  await page.getByRole("heading", { name: new RegExp(`^פקע ${jobNo}`) }).waitFor();
  assert.equal(await page.getByRole("button", { name: `חזרה · ${jobNo}` }).count(), 0, "back on the station's job");
});

test("station inquiry relations (the owner 8.12, 1003577: \"אין קשר למה שרשום למטה\"): a job copied from an old combination shows only 'הועתקה מ', and a real part of a combination shows its merged job and the other part", async () => {
  const { page } = app;
  const n = Math.floor(Math.random() * 99999);
  const order = async (tag, qty) => {
    const jobNo = `Q${n}${tag}`;
    const { id } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${n}${tag}`, customer: "לקוח קשרים", itemCode: `Q-${tag}-${n}`, description: `מוצר ${tag}`, qty, gross: qty, dueDate: "2026-12-01" });
    return { id, jobNo };
  };
  const a = await order("A", 2000);
  const b = await order("B", 4000);
  const combo = await app.call(API, "mergeOrders", { name: "", parts: [{ orderId: a.id, qty: 2000, ups: 1 }, { orderId: b.id, qty: 4000, ups: 1 }] });
  const comboNo = (await app.sql`select wo_no from work_orders where id = ${combo.id}`)[0].wo_no;
  await app.sql`update work_orders set status = 'done' where id = ${combo.id} or id in (select child_wo_id from wo_parts where parent_wo_id = ${combo.id})`;
  const mine = await order("X", 3000);
  const { id } = await app.call(API, "advanceOrder", { orderId: mine.id, qty: 3000, gross: 3000, linked: comboNo, sourceWoId: combo.id });
  await app.call(API, "saveRoute", { woId: id, centers: ["print", "glue"] });
  await app.call(API, "releaseWork", [id]);
  await page.goto(`${BASE}/station/${id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "שאילתא", exact: true }).click();
  await page.getByRole("heading", { name: new RegExp(`^פקע ${mine.jobNo}`) }).waitFor();
  const chain = page.locator("section").filter({ has: page.getByRole("heading", { name: "קשרים", exact: true }) }).last();
  await chain.getByText("הועתקה מ", { exact: true }).waitFor();
  const text = await chain.innerText();
  console.log(`[1003577 copy card] ${text.replace(/\s+/g, " ")}`);
  assert.ok(!text.includes("חלק בפקע המאוחדת") && !text.includes("חלקים נוספים באותו גיליון"), `no sheet relations on a copy: ${text}`);
  assert.equal(await chain.locator("li:not(.col-span-full)").count(), 1, "one row: the source it was copied from (its number holds its parts' numbers, so the rows are counted, not the text)");
  // חלק אמיתי: האיחוד והחלק השני
  const part = (await app.sql`select child_wo_id as id from wo_parts where parent_wo_id = ${combo.id} and order_id = ${a.id}`)[0];
  await page.goto(`${BASE}/lookup?wo=${part.id}`, { waitUntil: "networkidle" });
  const real = page.locator("section").filter({ has: page.getByRole("heading", { name: "קשרים", exact: true }) }).last();
  await real.getByText("חלק בפקע המאוחדת", { exact: true }).waitFor();
  const realText = await real.innerText();
  console.log(`[1003577 real part card] ${realText.replace(/\s+/g, " ")}`);
  assert.ok(realText.includes(comboNo) && realText.includes(b.jobNo) && realText.includes("חלקים נוספים באותו גיליון"));
  assert.ok(!realText.includes(mine.jobNo), "the copy is not a mate of the sheet");
});

test("inquiry (owner 8.11, 193274): the paper station shows even when empty, and a manager edits a station from the card", async () => {
  const { page } = app;
  const w = await job({ item: "INQ-EDIT", due: "2026-12-01", centers: ["paper", "die", "glue"] });
  await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
  const edit = page.getByRole("button", { name: "עריכה · נייר", exact: true });
  await edit.waitFor();
  await edit.click();
  const dialog = page.getByRole("dialog", { name: new RegExp(`^הוראות לפקע ${w.jobNo}`) });
  const paper = dialog.getByRole("region", { name: "נייר", exact: true });
  await paper.getByRole("button", { name: "שמירה" }).waitFor();
  await paper.getByRole("spinbutton", { name: "משקל הנייר" }).or(paper.getByLabel("משקל הנייר")).first().fill("350");
  await paper.getByRole("button", { name: "שמירה" }).click();
  await dialog.getByRole("button", { name: "סגור", exact: true }).click();
  await page.getByText("350", { exact: true }).first().waitFor();
});

test("a cancelled job (owner 8.11, 192289): the row in the inquiry says who cancelled it and why", async () => {
  const { page } = app;
  const jobNo = String(740000 + Math.floor(Math.random() * 99999));
  const { id } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח דפדפן", itemCode: "CAN-E2E", description: "CAN-E2E", qty: 1000, gross: 1000, dueDate: "2026-12-01" });
  await app.call(API, "deleteOpenOrders", { ids: [id], reason: "הלקוח ויתר" });
  await page.goto(`${BASE}/lookup?q=${jobNo}`, { waitUntil: "networkidle" });
  await page.getByText(/ע״י .* · סיבה: הלקוח ויתר/).first().waitFor();
  // החזרה מביטול (בעלים 8.11): השורה חוזרת למסך הפתיחה
  await page.getByRole("button", { name: "החזרה מביטול", exact: true }).click();
  await page.waitForURL(/\/open/);
  assert.equal((await app.sql`select cancelled_at from orders where id = ${id}`)[0].cancelled_at, null);
});

test("order confirmation (owner 8.11, 26/00041): a local order with prices shows VAT and the total with it; a foreign one doesn't", async () => {
  const { page, sql } = app;
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  const open = async (spec) => {
    const n = String(Date.now() % 1000000) + Math.floor(Math.random() * 90 + 10);
    const code = `26/V${n}`;
    await sql`insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, order_code, spec)
              values (${`ov-${n}`}, ${plantId}, ${`V${n}`}, ${"PO-VAT"}, ${"לקוח מעמ"}, ${"VAT-1"}, ${"קופסה"}, 80000, 80000, 80000, ${"2026-12-06"}, ${"dev-user"}, ${code}, ${JSON.stringify(spec)})`;
    await page.goto(`${BASE}/order-print/${encodeURIComponent(code)}`, { waitUntil: "networkidle" });
    const sheet = page.locator(".order-sheet");
    await sheet.waitFor();
    return (await sheet.innerText()).replace(/\s+/g, " ");
  };
  const local = await open({ unitPrice: "0.168" });
  // מחיר היחידה על המסמך, והסכום = מחיר יחידה × כמות (בעלים 12.11: "בהזמנה דף A4 - לא נראה מחיר יחידה")
  const heads = await page.locator(".order-sheet thead th").allInnerTexts();
  assert.equal(heads.indexOf("מחיר יחידה"), heads.indexOf("סכום") - 1, heads.join(" | "));
  const cells = await page.locator(".order-sheet tbody tr").first().locator("td").allInnerTexts();
  assert.match(cells[heads.indexOf("מחיר יחידה")], /0\.168/);
  assert.match(cells[heads.indexOf("סכום")], /13,440/, "80,000 × 0.168");
  assert.match(local, /סה״כ לפני מע״מ/);
  assert.match(local, /מע״מ 18%/);
  assert.match(local, /סה״כ כולל מע״מ/);
  assert.match(local, /2,419\.20/, "VAT on 13,440");
  assert.match(local, /15,859\.20/, "the total with VAT");
  const foreign = await open({ unitPrice: "0.168", foreign: "כן", currency: "USD" });
  assert.doesNotMatch(foreign, /מע״מ 18|VAT 18|before VAT|incl. VAT/);
  assert.match(foreign, /\$0\.168/, "unit price in the order's currency");
});

test("job card quantities table (user, 18.10: 'הטבלה לא עומדת במקום'): a cell with only a number sits on the right, under its header — not pushed left by its content", async () => {
  const { page, sql } = app;
  const [{ id: plantId }] = await sql`select id from plants limit 1`;
  const w = await job({ item: "ALIGN-1", due: "2026-12-01", centers: ["print", "glue"] });
  await app.call(API, "startSetup", { woId: w.id, machineId: `${plantId}-kba` });
  await app.call(API, "startRun", w.id);
  await app.call(API, "finishStep", { woId: w.id, good: 180, scrap: 0 });
  await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
  const head = page.getByRole("columnheader", { name: "טוב", exact: true });
  await head.waitFor();
  const look = await page.evaluate(() => {
    const th = [...document.querySelectorAll("th")].find((c) => c.textContent.trim() === "טוב");
    const col = th.cellIndex;
    const td = [...th.closest("table").querySelectorAll("tbody tr")].map((r) => r.cells[col]).find((c) => /\d/.test(c.textContent));
    const text = (el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect(); };
    return { thRight: text(th).right, tdRight: text(td).right, cellRight: td.getBoundingClientRect().right, value: td.textContent };
  });
  assert.ok(Math.abs(look.tdRight - look.thRight) < 2, `"${look.value}" starts where its header starts (right): ${look.tdRight} vs ${look.thRight}`);
  assert.ok(look.cellRight - look.tdRight < 12, "aligned to the cell's right edge");
  assert.match(look.value, /180\s*גל׳/, "the number carries its unit");
});

test("values sit on the right in a Hebrew page (owner 2.11: \"כל הטקסטים צריכים להיות מיושרים לימין\"): a field holding only a number or English does not jump left, in the instructions form and on the job card; a field that set its own direction stays", async () => {
  const { page, sql } = app;
  const w = await job({ item: "ALIGN-VALUES", due: "2026-12-01", centers: ["paper", "print"] });
  const paper = (await app.call("/src/lib/mes/api/trait-fields.ts", "listTraitFields")).find((c) => c.centerId === "paper");
  const [first, second] = paper.fields.filter((c) => c.control !== "store");
  await sql`update orders set center_traits = ${JSON.stringify({ paper: { [first.key]: "295", [second.key]: "SAPPI" } })} where id = (select order_id from work_orders where id = ${w.id})`;
  await page.goto(`${BASE}/traits/${w.id}?center=paper`, { waitUntil: "networkidle" });
  const inputs = page.locator("main input, .shell-body input");
  await inputs.first().waitFor();
  await inputs.first().fill("295");
  // הטקסט עצמו צמוד לימין: נמדד לפי כיוון היישור בפועל של כל שדה בטופס
  const aligns = await inputs.evaluateAll((els) => els.map((el) => getComputedStyle(el).textAlign));
  assert.ok(aligns.length > 0);
  assert.deepEqual([...new Set(aligns)], ["right"], "every field in the form");
  await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
  const values = page.locator('section[aria-label^="כרטיס פקע"] dd.bidi-auto');
  await values.first().waitFor();
  assert.deepEqual([...new Set(await values.evaluateAll((els) => els.map((el) => getComputedStyle(el).textAlign)))], ["right"], "attribute values on the card");
  // שדה שקבע לעצמו כיוון (קוד) נשאר כמו שהוא
  const own = await page.evaluate(() => {
    const el = document.createElement("input");
    el.dir = "ltr";
    document.body.appendChild(el);
    const align = getComputedStyle(el).textAlign;
    el.remove();
    return align;
  });
  assert.notEqual(own, "right");
});

/** פקע מלאה למראה: 9 תחנות ומאפיינים ב־4 מהן */
async function fullJob(item) {
  const w = await job({ item, due: "2026-12-01", centers: ["paper", "prepress", "print", "uv", "lam", "cut", "die", "glue", "pack"] });
  const fields = await app.call("/src/lib/mes/api/trait-fields.ts", "listTraitFields");
  const traits = {};
  for (const c of fields) {
    if (!["paper", "print", "die", "glue"].includes(c.centerId)) continue;
    traits[c.centerId] = Object.fromEntries(c.fields.filter((f) => f.control !== "store").slice(0, 3).map((f, i) => [f.key, `ערך ${i + 1}`]));
  }
  await app.sql`update orders set center_traits = ${JSON.stringify(traits)} where id = (select order_id from work_orders where id = ${w.id})`;
  return w;
}

test("job card fits the screen (owner 2.11: \"מסך השאילתא כרגע חתוך צריך להצליח לסדר אותו כך שיכנס בגודל המסך ... יש דברים שהם קטנים מידי\"): at 1920 no page scroll; at 1366 the key figures and the route are above the fold; nothing under 13 px, also on a phone; the route shows before any report, one current row, no dashes; one line one height; on a phone nothing goes sideways and print, reroute and delete stay off", async () => {
  const { page } = app;
  const w = await fullJob("FIT-CARD");
  const card = page.locator('section[aria-label^="כרטיס פקע"]');
  const small = () =>
    card.evaluate((root) => {
      const out = [];
      const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const text = walk.currentNode.textContent.trim();
        const el = walk.currentNode.parentElement;
        if (text && el.getClientRects().length && parseFloat(getComputedStyle(el).fontSize) < 13) out.push(`${text} ${getComputedStyle(el).fontSize}`);
      }
      return out;
    });
  try {
    await page.setViewportSize({ width: 1920, height: 950 });
    await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
    await card.locator("table").waitFor();
    const fit = await page.evaluate(() => [document.documentElement.scrollHeight, window.innerHeight]);
    assert.ok(fit[0] <= fit[1], `page ${fit[0]} in a window of ${fit[1]}`);
    assert.deepEqual(await small(), [], "1920");
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/job-card-1920.png` });

    const rows = card.locator("tbody tr");
    assert.equal(await rows.count(), 10, "the route before any report: the 9 stations and waiting for shipping, which is added by itself");
    assert.equal(await card.locator('tr[aria-current="step"]').count(), 1, "one current station");
    assert.ok(!(await rows.allInnerTexts()).some((t) => t.includes("—")), "no dashes in the route");

    await page.setViewportSize({ width: 1366, height: 680 });
    await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
    await card.locator("table").waitFor();
    for (const part of [card.locator("dl").first(), card.locator("table")]) {
      const box = await part.boundingBox();
      assert.ok(box.y + box.height <= 680, `above the fold at 1366: ends at ${box.y + box.height}`);
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
    await card.locator("table").waitFor();
    assert.deepEqual(await measureAlign(page, true, false), [], "1440");

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
    // בטלפון הפרטים מקופלים מתחת ל"איפה הכל עכשיו" (הבעלים 7.12): פותחים, ובודקים את כולם
    await card.locator("[data-details-toggle]").click();
    await card.locator("table").waitFor();
    assert.deepEqual(await small(), [], "phone");
    assert.deepEqual(await measureAlign(page, false, true), [], "phone");
    const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(sideways <= 0, `sideways ${sideways}`);
    await page.getByRole("button", { name: /^תנועות \(/ }).waitFor();
    await card.getByRole("link", { name: "מסך תחנה" }).waitFor();
    for (const hidden of [card.getByRole("button", { name: "הדפסת מאפיינים" }), card.getByRole("link", { name: "שינוי ניתוב" }), card.getByRole("button", { name: "מחיקה" })]) assert.equal(await hidden.isVisible(), false);
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("job card attributes and notes (owner 2.11: \"כרגע בלאגן בעיניים\", \"יש דברים שלא מוצגים ולא בולטים לעין\"): empty fields stay out of the way until asked for, then all of them, the seventh too; stations with nothing are one line that opens them; the window covers the screen; instructions show; a worker in the station window sees the card without internal notes or the salesperson and cannot add", async () => {
  const { page, sql } = app;
  const w = await fullJob("NOTES-CARD");
  const [{ plant_id: plantId, order_id: orderId }] = await sql`select plant_id, order_id from work_orders where id = ${w.id}`;
  await sql`update orders set details = 'לשים לב לכיוון הסיב', spec = ${JSON.stringify({ shipNote: "לתאם הגעה לפני המשלוח", internalNote: "לקוח רגיש למחיר", salesperson: "דנה", endCustomer: "NIKE", productKind: "קופסה", lengthMm: "100", widthMm: "50", heightMm: "20", unitPrice: "1.75" })} where id = ${orderId}`;
  const card = page.locator('section[aria-label^="כרטיס פקע"]');
  await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
  await card.locator("table").waitFor();
  for (const text of ["לשים לב לכיוון הסיב", "לתאם הגעה לפני המשלוח", "לקוח רגיש למחיר", "דנה", "NIKE", "קופסה · 100×50×20 מ״מ"]) await card.getByText(text, { exact: true }).waitFor();
  assert.ok(!(await card.innerText()).includes("1.75"), "no price on the card");

  // שדות ריקים: לא מופיעים עד שמבקשים, ואז כולם
  assert.equal(await card.locator(".border-dashed").count(), 0, "no dashed chips at rest");
  const toggle = card.getByRole("button", { name: "שדות ריקים בנייר" });
  await toggle.click();
  const pills = card.locator(".border-dashed");
  assert.ok((await pills.count()) >= 7, "all the empty fields, also past the sixth");
  await pills.last().click();
  await page.getByRole("dialog", { name: "הוספת מאפיין אחרי הייצור" }).waitFor();
  const overlay = await page.locator('[role="presentation"].fixed').boundingBox();
  const view = await page.evaluate(() => [document.documentElement.clientWidth, window.innerHeight]);
  assert.deepEqual([overlay.x, overlay.y, overlay.width, overlay.height], [0, 0, ...view], "the window is against the screen, not the card");
  await page.getByRole("button", { name: "ביטול" }).click();
  await toggle.click();
  assert.equal(await pills.count(), 0);

  // תחנה בלי ערכים: בשורה אחת, ולחיצה פותחת אותה
  const footer = card.getByText("לא הוזנו מאפיינים:").locator("..");
  await footer.getByRole("button", { name: "UV" }).click();
  await card.getByRole("button", { name: "שדות ריקים בUV" }).waitFor();
  assert.ok((await pills.count()) > 0);

  // חלון השאילתא במסך התחנה: בלי חזרה לתוצאות, בלי גלישה לצד, ובעיני עובד בלי הערה פנימית ואיש מכירות
  const panelOf = () => page.locator("section.max-h-\\[85vh\\]");
  try {
    await sql`update members set role = 'operator' where user_id = 'dev-user'`;
    await sql`insert into machine_grants (user_id, machine_id) select 'dev-user', id from machines where plant_id = ${plantId} and center_id = 'prepress' on conflict do nothing`;
    await page.goto(`${BASE}/centers`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => !document.querySelector(".admin-frame"));
    await page.setViewportSize({ width: 1920, height: 950 });
    await page.goto(`${BASE}/station/${w.id}?machineId=`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "שאילתא" }).click();
    await card.locator("table").waitFor();
    const panel = panelOf();
    assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth), "no sideways scroll in the window");
    assert.equal(await card.getByRole("button", { name: /תוצאות/ }).count(), 0, "no back to results here");
    await card.getByText("לשים לב לכיוון הסיב", { exact: true }).waitFor();
    for (const text of ["לקוח רגיש למחיר", "דנה"]) assert.equal(await card.getByText(text, { exact: true }).count(), 0, `${text}: managers only`);
    await card.getByRole("button", { name: "שדות ריקים בנייר" }).click();
    assert.equal(await card.locator(".border-dashed").first().isDisabled(), true, "a worker cannot add");
    await card.getByText("הוספת מאפיין אחרי הייצור שמורה למנהל.").waitFor();
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/job-card-station.png` });
  } finally {
    await sql`update members set role = 'manager' where user_id = 'dev-user'`;
    await sql`delete from machine_grants where user_id = 'dev-user'`;
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.goto(`${BASE}/lookup`, { waitUntil: "networkidle" });
  }
});

test("order screen: dropping the 660080 PDF fills לקוח א — customer, tax id, order no, and the print + finish lines as one line that 'ביטול איחוד' opens back into the document's two", async () => {
  const { page } = app;
  await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
  const b64 = fs.readFileSync("_test/fixtures/po-660080.pdf").toString("base64");
  const drop = page.locator("label", { hasText: "PDF או תמונה של ההזמנה" });
  const dt = await page.evaluateHandle((data) => {
    const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
    const t = new DataTransfer();
    t.items.add(new File([bytes], "PO_NUMBER _ 660080.PDF", { type: "application/pdf" }));
    return t;
  }, b64);
  await drop.dispatchEvent("drop", { dataTransfer: dt });
  await page.waitForFunction(() => [...document.querySelectorAll("input")].some((i) => /לקוח א/.test(i.value)), null, { timeout: 120_000 });
  const inputs = () => page.$$eval("input", (list) => list.map((i) => i.value));
  let values = await inputs();
  assert.ok(values.some((v) => v === "לקוח א בע\"מ"), "customer");
  assert.ok(values.includes("519000061"), "tax id");
  assert.ok(values.includes("660080"), "order no");
  // since the Custa template (po-templates/custa.ts, intake plan P2) the whole file is read from its own text, with no AI. The real PO
  // has one item, 67066002, on two price lines — 2,757 sheets, coating at 0.77 and UV at 1.096. Owner decision D2: they are one line
  // (the customer's total 5,144.56 ÷ 2,757), and the document's two lines stay on it
  assert.equal(values.filter((v) => v === "67066002").length, 1, "one line");
  assert.equal(values.filter((v) => v === "2757").length, 1, "quantity 2,757");
  assert.ok(values.includes("1.866"), "the merged price, shown with 3 decimals");
  assert.ok(!values.some((v) => /תנאי|הובלה|מטבעמשלוח/.test(v)), "nothing from the terms text");
  // the spec the document states shows under the line's details (rules/po-spec, intake plan P1-6): Custa's own die number is a
  // note, never our DOT, and the matte PP coating is the lamination
  const hints = page.getByTestId("doc-spec");
  assert.equal(await hints.count(), 1, "one spec line under the one line");
  assert.match(await hints.nth(0).innerText(), /מהמסמך:.*למינציה מט.*מס' מבלט אצל הלקוח: S080802-646X990-2/s);
  assert.ok(!values.includes("S080802-646X990-2") && !values.includes("S080802"), "their die number is not in the die field");

  // "ביטול איחוד": the two lines exactly as the document prints them
  await page.getByRole("button", { name: "שורה מאוחדת · ביטול איחוד" }).click();
  values = await inputs();
  assert.equal(values.filter((v) => v === "67066002").length, 2, "two lines");
  assert.equal(values.filter((v) => v === "2757").length, 2, "quantity 2,757 on each line");
  assert.ok(values.includes("0.770") && values.includes("1.096"), "each operation's price");
  assert.equal(await hints.count(), 2, "a spec line under each of the two lines");
  assert.match(await hints.nth(0).innerText(), /למינציה מט/);
  assert.doesNotMatch(await hints.nth(1).innerText(), /למינציה/);
  await hints.nth(1).getByRole("button", { name: "הסרת המפרט שנקרא מהמסמך" }).click();
  assert.equal(await hints.count(), 1, "removed from that line only");
});

test("order screen (owner 11.11, 660409): leaving the customer order number field says the order is already in — its internal number, customer, date and jobs, with a link; written PO- too; nothing blocks the form", async () => {
  const { page, call } = app;
  const n = String(Math.floor(Math.random() * 899999) + 100000);
  const made = await call(API, "createPurchaseOrder", { customer: "לקוח א בדיקה", orderNo: `PO-${n}`, dueDate: "2026-12-01", orderSource: "הזמנת רכש", sourceRef: "", spec: {}, registerCustomer: true, lines: [{ itemCode: `PN-${n}`, description: "מארז", details: "", qty: 5000, unitPrice: "1", due: "" }, { itemCode: `PN2-${n}`, description: "מארז", details: "", qty: 3000, unitPrice: "1", due: "" }] });
  await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
  const field = page.getByLabel("מס׳ הזמנת לקוח").first();
  const notice = page.getByTestId("order-no-notice");
  await field.fill(n);
  assert.equal(await notice.count(), 0, "nothing while typing");
  await page.keyboard.press("Tab");
  await notice.waitFor({ timeout: 15_000 });
  const text = await notice.innerText();
  assert.match(text, new RegExp(`הזמנה ${n} של לקוח א בדיקה כבר נקלטה`));
  assert.ok(text.includes(made.orderCode), "the internal order number");
  for (const jobNo of made.jobNos) assert.ok(text.includes(jobNo), `job ${jobNo}`);
  assert.match(text, /נפתחה \d\d\.\d\d\.\d{4}/);
  assert.match(text, new RegExp(`נכתב PO-${n}`));
  const link = notice.getByRole("link", { name: "לפתוח את ההזמנה" });
  assert.match(await link.getAttribute("href"), /\/lookup\?orderNo=/);
  assert.equal(await link.getAttribute("target"), "_blank", "the form stays as it is");
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/order-no-notice.png` });
  // another number: the notice goes away
  await field.fill(`${n}9`);
  assert.equal(await notice.count(), 0, "a changed number hides the old notice");
  await page.keyboard.press("Tab");
  await page.waitForTimeout(1500);
  assert.equal(await notice.count(), 0, "a number nobody used says nothing");
});

test("order screen (owner 3.11: \"כל הזמנה שהוקלדה ובתהליך פתיחה תשמר כטיוטה - ביציאה המערכת תשאל האם למחוק טיוטה\"): what was typed is saved by itself; leaving asks; keep stays in the drafts, delete removes it; nothing typed, no question; an opened order leaves no draft", async () => {
  const { page, sql } = app;
  const n = Math.floor(Math.random() * 899) + 100;
  const name = `לקוח אוטומטי ${n}`;
  const rows = () => sql`select id, data from order_drafts where customer = ${name}`;
  const until = async (fn) => {
    for (let i = 0; i < 60; i++) {
      if (await fn()) return true;
      await page.waitForTimeout(250);
    }
    return false;
  };
  const ask = page.getByRole("alertdialog", { name: "למחוק את הטיוטה?" });

  // nothing typed: no draft, and leaving asks nothing
  const before = (await sql`select count(*)::int as n from order_drafts`)[0].n;
  await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
  await page.waitForTimeout(2500);
  assert.equal((await sql`select count(*)::int as n from order_drafts`)[0].n, before, "an empty form is no draft");
  await page.getByRole("button", { name: "חזרה" }).first().click();
  await page.waitForURL((u) => u.pathname !== "/order");
  assert.equal(await ask.count(), 0);

  // typed: saved by itself, without a button; a further edit updates the same draft
  await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
  await page.getByLabel("שם לקוח").first().fill(name);
  assert.ok(await until(async () => (await rows()).length === 1), "saved by itself");
  await page.getByRole("tab", { name: "טופס · טיוטה פתוחה" }).waitFor();
  await page.getByLabel("מס׳ הזמנת לקוח").first().fill("PO-AUTO");
  assert.ok(await until(async () => JSON.parse((await rows())[0].data).head.orderNo === "PO-AUTO"));
  assert.equal((await rows()).length, 1, "the same draft");

  // leaving asks; "back to the order" stays
  await page.getByRole("button", { name: "חזרה" }).first().click();
  await ask.waitFor();
  await ask.getByRole("button", { name: "חזרה להזמנה" }).click();
  await ask.waitFor({ state: "hidden" });
  assert.equal(new URL(page.url()).pathname, "/order");
  assert.ok(await page.$$eval("input", (l, v) => l.some((i) => i.value === v), name), "the form is still there");

  // keep: it stays in the drafts, with what was typed a moment ago
  await page.getByLabel("מס׳ הזמנת לקוח").first().fill("PO-LAST");
  await page.getByRole("button", { name: "חזרה" }).first().click();
  await ask.waitFor();
  await ask.getByRole("button", { name: "להשאיר בטיוטות" }).click();
  await page.waitForURL((u) => u.pathname !== "/order");
  assert.equal(JSON.parse((await rows())[0].data).head.orderNo, "PO-LAST", "what was typed just before leaving is in");

  // opened again, and this time deleted, also from a link in the menu
  await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
  await page.getByRole("tab", { name: /^טיוטות/ }).click();
  await page.getByRole("button", { name: new RegExp(`פתיחת טיוטה ${name}`) }).click();
  await page.getByRole("tab", { name: "טופס · טיוטה פתוחה" }).waitFor();
  await page.getByRole("button", { name: "חזרה" }).first().click();
  await ask.waitFor();
  await ask.getByRole("button", { name: "למחוק את הטיוטה" }).click();
  await page.waitForURL((u) => u.pathname !== "/order");
  assert.equal((await rows()).length, 0, "deleted");
});

test("order screen drafts, from the review (3.11): another screen's changes are not overwritten, what is typed here becomes its own draft; a draft deleted elsewhere comes back on keep; delete right after typing stays deleted; a failed save says so, retries, and never traps; nobody typed: no draft", async () => {
  const { page, sql } = app;
  const n = Math.floor(Math.random() * 899) + 100;
  const name = `לקוח סקירה ${n}`;
  const rows = () => sql`select id, data, updated_by_name from order_drafts where customer = ${name} order by created_at`;
  const until = async (fn, tries = 80) => {
    for (let i = 0; i < tries; i++) {
      if (await fn()) return true;
      await page.waitForTimeout(250);
    }
    return false;
  };
  const ask = page.getByRole("alertdialog", { name: "למחוק את הטיוטה?" });
  const back = () => page.getByRole("button", { name: "חזרה" }).first();
  const po = () => page.getByLabel("מס׳ הזמנת לקוח").first();
  const customerField = () => page.getByLabel("שם לקוח").first();
  const serverFn = (name) => (url) => {
    const last = decodeURIComponent(url.pathname.split("/").pop() ?? "");
    return url.pathname.includes("_serverFn") && (last.includes(name) || Buffer.from(last, "base64").toString().includes(name));
  };
  const saving = serverFn("saveOrderDraft");
  const reading = serverFn("readOrderStream");
  let aborted = 0;
  const abortSave = (route) => {
    aborted += 1;
    return route.abort();
  };
  try {
    // מסך אחר שמר בינתיים: מה שהוקלד כאן לא דורס אותו, ונשמר כטיוטה נפרדת
    await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
    await customerField().fill(name);
    assert.ok(await until(async () => (await rows()).length === 1), "saved by itself");
    assert.ok(await until(async () => (await page.getByText("נשמר אוטומטית כטיוטה").count()) > 0), "said beside the tabs");
    await sql`update order_drafts set updated_at = now() + interval '1 second', updated_by_name = 'מסך אחר' where customer = ${name}`;
    await po().fill("PO-HERE");
    assert.ok(await until(async () => (await rows()).length === 2), "a draft of its own");
    const [theirs, mine] = await rows();
    assert.equal(JSON.parse(theirs.data).head.orderNo, "", "the other screen's draft is untouched");
    assert.equal(JSON.parse(mine.data).head.orderNo, "PO-HERE");
    await page.getByText(/שונתה במסך אחר \(מסך אחר\)/).waitFor();
    await page.getByRole("tab", { name: "טופס · טיוטה פתוחה" }).waitFor();

    // נמחקה במסך אחר: מי שבוחר "להשאיר" מוצא אותה ב"טיוטות", גם בלי שינוי
    await sql`delete from order_drafts where customer = ${name}`;
    await back().click();
    await ask.waitFor();
    await ask.getByRole("button", { name: "להשאיר בטיוטות" }).click();
    await page.waitForURL((u) => u.pathname !== "/order");
    assert.equal((await rows()).length, 1, "keep means it is there");
    await sql`delete from order_drafts where customer = ${name}`;

    // מוחקים מיד אחרי ההקלדה: השמירה שחיכתה לא מחזירה אותה
    await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
    await customerField().fill(name);
    assert.ok(await until(async () => (await rows()).length === 1));
    await po().fill("PO-DELETE");
    await back().click();
    await ask.waitFor();
    await ask.getByRole("button", { name: "למחוק את הטיוטה" }).click();
    await page.waitForURL((u) => u.pathname !== "/order");
    await page.waitForTimeout(2600);
    assert.equal((await rows()).length, 0, "deleted stays deleted");

    // השמירה נכשלת: נאמר, מנסים שוב לבד, ואי אפשר להיתקע
    await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
    await page.route(saving, abortSave);
    await customerField().fill(name);
    await page.getByText("הטיוטה לא נשמרה. מנסים שוב").waitFor({ timeout: 15_000 });
    assert.ok(aborted > 0, "the save was really stopped");
    await page.unroute(saving);
    assert.ok(await until(async () => (await rows()).length === 1), "saved by itself once the connection is back");
    await page.getByText("נשמר אוטומטית כטיוטה").waitFor();
    await page.route(saving, abortSave);
    await po().fill("PO-FAIL");
    await back().click();
    await ask.waitFor();
    await ask.getByText("השינויים האחרונים עוד לא נשמרו").waitFor();
    await ask.getByRole("button", { name: "להשאיר בטיוטות" }).click();
    await ask.getByText(/אין חיבור לשרת/).waitFor();
    assert.equal(new URL(page.url()).pathname, "/order", "not left on a failed save");
    await ask.getByRole("button", { name: "לצאת בכל זאת" }).click();
    await page.waitForURL((u) => u.pathname !== "/order");
    await page.unroute(saving);
    await sql`delete from order_drafts where customer = ${name}`;

    // הזמנה מהמייל שאף אחד לא הקליד בה: לא נוצרת טיוטה, ואין על מה לשאול
    await page.evaluate((c) => {
      const line = { itemCode: "MAIL-1", barcode: "", description: "קופסה", qty: 100, unitPrice: "", due: "", details: "" };
      window.sessionStorage.setItem("nativ-mail-order", JSON.stringify({ customer: c, taxId: "", contact: "", phone: "", email: "", address: "", city: "", orderNo: "PO-MAIL", openedOn: "", dueDate: "", supplierNo: "", docTitle: "", endCustomer: "", notes: "", lines: [line], shipToName: "", shipToContact: "", shipToAddress: "", shipToCity: "", shipToPhone: "", supplierContact: "", supplierEmail: "", registryNote: "" }));
    }, name);
    await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
    await page.waitForFunction((v) => [...document.querySelectorAll("input")].some((i) => i.value === v), "PO-MAIL");
    await page.waitForTimeout(2600);
    assert.equal((await rows()).length, 0, "nobody typed");
    await back().click();
    await page.waitForURL((u) => u.pathname !== "/order");
    assert.equal(await ask.count(), 0);

    // קובץ על טיוטה פתוחה: הטיוטה נשארת כמו שהיא, ומה שנקרא הוא טיוטה חדשה
    await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
    await customerField().fill(name);
    await po().fill("PO-TYPED");
    assert.ok(await until(async () => (await rows()).length === 1 && JSON.parse((await rows())[0].data).head.orderNo === "PO-TYPED"));
    const dropOn = async () => {
      const b64 = fs.readFileSync("_test/fixtures/po-660080.pdf").toString("base64");
      const dt = await page.evaluateHandle((data) => {
        const bytes = Uint8Array.from(atob(data), (ch) => ch.charCodeAt(0));
        const t = new DataTransfer();
        t.items.add(new File([bytes], "PO_NUMBER _ 660080.PDF", { type: "application/pdf" }));
        return t;
      }, b64);
      await page.locator("label", { hasText: "PDF או תמונה של ההזמנה" }).dispatchEvent("drop", { dataTransfer: dt });
    };
    await dropOn();
    await page.waitForFunction(() => [...document.querySelectorAll("input")].some((i) => /לקוח א/.test(i.value)), null, { timeout: 120_000 });
    const fileDraft = () => sql`select id, data from order_drafts where order_no = '660080'`;
    assert.ok(await until(async () => (await fileDraft()).length === 1), "the file is a new draft");
    assert.equal(JSON.parse((await rows())[0].data).head.orderNo, "PO-TYPED", "the open draft is untouched");
    const fromFile = await fileDraft();

    // קובץ שעוד נקרא, ופותחים טיוטה אחרת: הקובץ נעצר, והטיוטה שנפתחה לא נדרסת
    await sql`delete from order_drafts where id = ${fromFile[0].id}`;
    await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
    let delayed = 0;
    await page.route(reading, async (route) => {
      delayed += 1;
      await new Promise((r) => setTimeout(r, 2500));
      await route.continue().catch(() => undefined);
    });
    await dropOn();
    await page.getByRole("tab", { name: /^טיוטות/ }).click();
    await page.getByRole("button", { name: new RegExp(`פתיחת טיוטה ${name}`) }).click();
    await page.getByRole("tab", { name: "טופס · טיוטה פתוחה" }).waitFor();
    await page.waitForTimeout(6000);
    assert.ok(delayed > 0, "the read was really on its way");
    await page.unroute(reading);
    assert.ok(await page.$$eval("input", (l, v) => l.some((i) => i.value === v), "PO-TYPED"), "the form shows the draft");
    assert.ok(!(await page.$$eval("input", (l) => l.some((i) => /לקוח א/.test(i.value)))), "the file did not fill it");
    assert.equal(JSON.parse((await rows())[0].data).head.orderNo, "PO-TYPED", "the draft is untouched");
    assert.equal((await sql`select id from order_drafts where order_no = '660080'`).length, 0);

    // הקלדה ב"פתיחת מק״ט חדש" היא חלק מהטיוטה, וחוזרת איתה
    await sql`delete from order_drafts where customer = ${name}`;
    await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
    const makatText = `תיאור מקט ${n}`;
    await page.getByRole("button", { name: "פתיחת מק״ט חדש" }).first().click();
    await page.getByRole("group", { name: /מק״ט חדש/ }).getByRole("combobox").last().fill(makatText);
    assert.ok(await until(async () => (await sql`select id from order_drafts where data like ${`%${makatText}%`}`).length === 1), "saved with the panel");
    await back().click();
    await ask.waitFor();
    await ask.getByRole("button", { name: "להשאיר בטיוטות" }).click();
    await page.waitForURL((u) => u.pathname !== "/order");
    await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
    await page.getByRole("tab", { name: /^טיוטות/ }).click();
    await page.getByRole("button", { name: /פתיחת טיוטה/ }).first().click();
    await page.getByRole("tab", { name: "טופס · טיוטה פתוחה" }).waitFor();
    assert.ok(await page.$$eval("input", (l, v) => l.some((i) => i.value === v), makatText), "the panel came back with what was typed");
    await sql`delete from order_drafts where data like ${`%${makatText}%`}`;
  } finally {
    await page.unroute(saving).catch(() => undefined);
    await page.unroute(reading).catch(() => undefined);
    await sql`delete from order_drafts where customer = ${name} or order_no in ('660080', 'PO-MAIL')`;
  }
});

test("order screen (user, 14.10): quick customer search by company ID fills the customer; Ctrl+S saves a draft that shows in 'טיוטות' and reopens with the fields after clearing; 'הזמנות שנפתחו' pages 50 at a time", async () => {
  const { page, sql } = app;
  const n = Math.floor(Math.random() * 899) + 100;
  const name = `לקוח טיוטה ${n}`;
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  await sql`insert into customers (id, plant_id, name, tax_id, customer_no, city) values (${crypto.randomUUID()}, ${plantId}, ${name}, ${`51-777${n}-1`}, ${`C-${n}`}, 'נתניה')`;
  // 55 הזמנות חדשות לדפדוף
  for (let i = 1; i <= 55; i++) {
    await sql`insert into orders (id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details, qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type, units_per_hour, created_by, spec, station_notes, created_at)
      values (${crypto.randomUUID()}, ${plantId}, ${`E${n}${i}`}, ${`PO-E${n}-${i}`}, ${70000 + i}, ${`26/E${n}${String(i).padStart(2, "0")}`}, ${name}, ${`EIT-${i}`}, 'קופסה', '', 100, 1, 100, 100, '2026-12-01', 'רגיל', 0, 'dev-user', '{}', '[]', now() + make_interval(mins => ${i}))`;
  }
  await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
  const search = page.getByRole("combobox", { name: "חיפוש לקוח שמור" });
  await search.fill(`777${n}`);
  const option = page.getByRole("listbox", { name: "לקוחות שנמצאו" }).getByRole("option", { name: new RegExp(name) });
  await option.waitFor();
  assert.match(await option.innerText(), /לפי ח\.פ\./);
  await option.click();
  await page.waitForFunction((v) => [...document.querySelectorAll("input")].some((i) => i.value === v), name);
  // Ctrl+S — טיוטה
  await page.keyboard.press("Control+s");
  await page.getByText(`הטיוטה נשמרה: ${name}`).waitFor();
  await page.getByRole("button", { name: "ניקוי טופס" }).click();
  const askClear = page.getByRole("alertdialog", { name: "למחוק את הטיוטה?" });
  await askClear.getByRole("button", { name: "להשאיר בטיוטות" }).click();
  await askClear.waitFor({ state: "hidden" });
  assert.ok(!(await page.$$eval("input", (l, v) => l.some((i) => i.value === v), name)), "form cleared");
  await page.getByRole("tab", { name: /^טיוטות/ }).click();
  await page.getByRole("button", { name: `פתיחת טיוטה ${name}` }).click();
  await page.waitForFunction((v) => [...document.querySelectorAll("input")].some((i) => i.value === v), name);
  assert.equal(await page.getByRole("tab", { name: "טופס · טיוטה פתוחה" }).getAttribute("aria-selected"), "true");
  // הזמנות שנפתחו: 50 בעמוד
  await page.getByRole("tab", { name: "הזמנות שנפתחו" }).click();
  const list = page.getByRole("region", { name: "הזמנות שנפתחו" });
  await list.getByLabel("חיפוש הזמנה").fill(name);
  await list.getByText(/^55 הזמנות · עמוד 1 מתוך 2/).waitFor();
  assert.equal(await list.locator("tbody tr").count(), 50);
  await list.getByRole("button", { name: "הבא" }).click();
  await list.getByText(/עמוד 2 מתוך 2/).waitFor();
  // השורות מתחלפות רגע אחרי הכותרת: בענף order-draft נקראו פעם אחת עוד 50 של העמוד הקודם
  await list.locator("tbody tr").nth(5).waitFor({ state: "detached" });
  assert.equal(await list.locator("tbody tr").count(), 5);
  // לחיצה על הזמנה — צפייה
  await list.locator("tbody tr").first().click();
  await page.getByRole("dialog", { name: /^הזמנה 26\/E/ }).getByRole("button", { name: "הזמנה חדשה מאותם פרטים" }).waitFor();
  // ניקוי: הטיוטה של הבדיקה
  await sql`delete from order_drafts where customer = ${name}`;
});

test("release screen: a locked units-per-sheet field says why, and clicking it selects the row and opens it", async () => {
  const { page } = app;
  const jobNo = String(760000 + Math.floor(Math.random() * 99999));
  const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח שחרור", itemCode: "REL-1", description: "REL-1", qty: 500, gross: 500, dueDate: "2026-12-01" });
  await app.call(API, "advanceOrder", { orderId, qty: 500, gross: 500 });
  await page.goto(`${BASE}/release`, { waitUntil: "networkidle" });
  const row = page.locator("tr", { hasText: jobNo });
  await row.waitFor();
  // כ.בפקע: נעול עד שמסמנים את השורה — לחיצה מסמנת ופותחת
  const qty = row.locator("td").nth(5);
  const locked = qty.locator("[data-locked]");
  assert.match((await locked.getAttribute("title")) ?? "", /מסמנת את השורה/, "explains why it is off");
  assert.equal(await qty.locator("input").isDisabled(), true);
  await locked.click();
  assert.equal(await row.getByRole("checkbox").isChecked(), true, "the row is selected");
  assert.equal(await qty.locator("input").isDisabled(), false, "and open for editing");
  // יח׳ במבלט וחיתוך — נעולים עד שבתהליך יש שטאנץ / חיתוך גיליוטינה, גם כשהשורה מסומנת
  const perSheet = row.locator("td").nth(6);
  const cut = row.locator("td").nth(7);
  assert.match((await perSheet.locator("[data-locked]").getAttribute("title")) ?? "", /שטאנץ/);
  assert.equal(await perSheet.locator("input").isDisabled(), true);
  assert.match((await cut.locator("[data-locked]").getAttribute("title")) ?? "", /חיתוך גיליוטינה/);
  assert.equal(await cut.locator("input").isDisabled(), true);
  // תהליך עם שטאנץ — יח׳ במבלט נפתח; חיתוך עדיין נעול
  const { id } = (await app.sql`select w.id from work_orders w join orders o on o.id = w.order_id where o.job_no = ${jobNo}`)[0];
  await app.call(API, "saveRoute", { woId: id, centers: ["print", "die"] });
  await page.goto(`${BASE}/release?wo=${id}`, { waitUntil: "networkidle" });
  await row.waitFor();
  assert.equal(await row.locator("td").nth(6).locator("input").isDisabled(), false, "die in the process: units per sheet open");
  assert.equal(await row.locator("td").nth(7).locator("input").isDisabled(), true, "no guillotine: cut still locked");
  await app.call(API, "saveRoute", { woId: id, centers: ["print", "cut", "die"] });
  await page.goto(`${BASE}/release?wo=${id}`, { waitUntil: "networkidle" });
  await row.waitFor();
  assert.equal(await row.locator("td").nth(7).locator("input").isDisabled(), false, "guillotine in the process: cut open");
});

test("station: scrap is off before the run starts — and the tile says so (נדרשת תחילת ייצור)", async () => {
  const { page } = app;
  const w = await job({ item: "SCRAP-1", due: "2026-12-01", centers: ["print", "die"] });
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  const tile = page.getByRole("button", { name: /דיווח פחת/ });
  await tile.waitFor();
  assert.equal(await tile.isDisabled(), true);
  assert.match(await tile.innerText(), /נדרשת תחילת ייצור/);
  // לחיצה מחוץ לחלון (על הרקע) סוגרת אותו — השאילתא בתחנה
  await page.getByRole("button", { name: /שאילתא/ }).first().click();
  const heading = page.getByRole("heading", { name: "שאילתא" });
  await heading.waitFor();
  await page.mouse.click(5, 300);
  await heading.waitFor({ state: "detached", timeout: 5000 });
  // הסמל ליד "חזרה" מוביל למסך הראשי (מנהל במחשב רחב נוחת משם על «היום» — ‎/floor‎)
  const home = page.getByRole("link", { name: "למסך הראשי" });
  await home.click();
  await page.waitForURL((u) => u.pathname === "/" || u.pathname === "/floor");
});

test("station: the button in the scrap window reports (owner 3.11: \"לחיצה על אישור לא משפיעה\") — the balance goes down and the window closes", async () => {
  const { page, sql } = app;
  const w = await job({ item: "SCRAP-2", due: "2026-12-01", centers: ["print", "die"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  await app.call(API, "startSetup", { woId: w.id, machineId: `${plantId}-kba` });
  await app.call(API, "startRun", w.id);
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /דיווח פחת/ }).click();
  const form = page.locator("form", { hasText: "נובע משלב" });
  await form.waitFor();
  assert.equal(await form.locator("input").inputValue(), "1000", "owner 8.11: what is left at the station, by default");
  await form.locator("input").fill("30");
  assert.match(await form.innerText(), /1,000 → 970/, "the window says what will remain");
  await form.getByRole("button", { name: "דיווח פחת" }).click();
  await form.waitFor({ state: "detached", timeout: 10000 });
  await page.getByText("פחת שדווח").waitFor();
  assert.equal(Number((await sql`select qty from work_orders where id = ${w.id}`)[0].qty), 970);
  const scrap = await sql`select summary from movements where work_order_id = ${w.id} and kind = 'scrap'`;
  assert.equal(scrap.length, 1, "reported once");
  assert.match(scrap[0].summary, /דיווח פחת: 30 .*יתרה 1,000 → 970/);
});

test("quote desk in the browser: save, two contacts, send to one from Gmail in the manager's name (PDF), print, load back with stations and price; edit after send makes version 2", async () => {
  const { page, sql } = app;
  // Gmail של המערכת: תיבה מחוברת (כתובת בדיקה), והשליחה נאספת ב־globalThis.__nativMailSink__ — לא יוצאת לרשת
  const sent = globalThis.__nativMailSink__;
  sent.length = 0;
  const secret = await app.load("/src/lib/mes/mail/secret.server.ts");
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  await sql`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values (${`gmail-${plantId}`}, ${plantId}, 'gmail', 'orders@example.test', 'connected', 'gmail', ${secret.sealSecret("abcdabcdabcdabcd")}) on conflict (id) do nothing`;
  try {
    await page.goto(`${BASE}/quote`, { waitUntil: "networkidle" });
    await newQuote(page);
    const customer = `לקוח דפדפן ${Math.floor(Math.random() * 9999)}`;
    await page.getByLabel("לקוח", { exact: true }).fill(customer);
    await page.getByLabel("כמות 1", { exact: true }).fill("5000");
    await page.getByLabel(/^יח׳ במבלט/).fill("4");
    await page.getByLabel("רוחב גיליון").fill("70");
    await page.getByLabel("אורך גיליון").fill("100");
    await page.getByLabel("משקל (גר׳)").fill("300");
    for (const st of ["הדפסה", "שטאנץ", "הדבקה"]) await page.getByRole("checkbox", { name: st, exact: true }).check();
    // owner 28.10: "חייב להיות פירוק בכל עבודה שעוסקת שטאנץ, ובכל עבודה גם אריזה" — both on, marked "חובה", and a click
    // does not take them off
    for (const st of ["פירוק", "אריזה"]) {
      const pill = page.getByRole("checkbox", { name: st, exact: true });
      assert.equal(await pill.getAttribute("aria-checked"), "true", `${st} on`);
      assert.equal(await pill.getAttribute("aria-disabled"), "true", `${st} locked`);
      assert.match(await pill.innerText(), /חובה/);
      await pill.click({ force: true }); // a tap on a locked pill (Playwright waits for aria-disabled otherwise)
      assert.equal(await pill.getAttribute("aria-checked"), "true", `${st} stays on`);
    }
    await page.getByLabel("מחיר להדבקה").fill("321");
    // מחיר מכירה לכל כמות — בלעדיו ההצעה לא נשלחת (customerBlock)
    await page.getByLabel("מחיר מכירה ליחידה לכמות 5000").fill("1.5");
    // לקוח חדש בלי תנאים בכרטיס — בוחרים תנאי תשלום (בעלים 25.10), אחרת אין שליחה והדפסה
    await page.getByLabel(/^תנאי תשלום/).pressSequentially("שוטף + 60");
    await page.keyboard.press("Escape");
    const totalText = async () => (await page.locator("article").filter({ hasText: "סה״כ" }).first().innerText()).match(/סה״כ\s*([^\n]+)/)?.[1] ?? "";
    const priceBefore = await totalText();
    await page.getByRole("button", { name: "שמירה", exact: true }).click();
    await page.getByText(/נשמרה הצעה/).waitFor();
    const quoteNo = (await page.getByText(/^\d\d\/Q\d{5}$/).first().innerText()).trim();

    // שני אנשי קשר
    for (const [name, role, email] of [["מיכל", "רכש", "michal@cust.test"], ["דני", "מנכ״ל", "dani@cust.test"]]) {
      await page.getByRole("button", { name: "+ איש קשר" }).click();
      await page.getByLabel("שם איש הקשר").fill(name);
      await page.getByLabel("תפקיד").fill(role);
      await page.getByLabel("מייל").fill(email);
      await page.getByRole("button", { name: "הוספה" }).click();
      await page.getByRole("checkbox", { name: `שליחה ל${name}` }).waitFor();
    }
    // שליחה רק למיכל (ברירת המחדל — איש הקשר של ההצעה); דני לא מסומן
    await page.getByRole("checkbox", { name: "שליחה לדני" }).uncheck();
    assert.equal(await page.getByRole("checkbox", { name: "שליחה למיכל" }).isChecked(), true);
    // חלון השליחה (the owner 6.12): כפתור "שליחה" אחד; מייל, נמענים ממולאים מראש, והודעה אישית נכנסת לגוף המייל
    await page.getByRole("button", { name: "שליחה", exact: true }).click();
    const sendDlg = page.getByRole("dialog", { name: "שליחת ההצעה ללקוח" });
    assert.equal(await sendDlg.getByRole("checkbox", { name: "מייל מיכל" }).isChecked(), true, "the quote's contact is prefilled");
    assert.equal(await sendDlg.getByRole("checkbox", { name: "מייל דני" }).isChecked(), false);
    await sendDlg.getByLabel("הודעה אישית").fill("מיכל שלום, תודה על הפגישה");
    await sendDlg.getByRole("button", { name: "שליחה", exact: true }).click();
    await page.getByText(/ההצעה .* נשלחה ל־michal@cust.test/).waitFor({ timeout: 60_000 });
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0].to, ["michal@cust.test"]);
    assert.ok(sent[0].text.includes("מיכל שלום, תודה על הפגישה"), "the personal message is in the mail body");
    assert.ok(sent[0].subject.includes(quoteNo) && sent[0].subject.includes(customer));
    assert.match(sent[0].fromName, /Dev User|מפתח מקומי/);
    assert.equal(sent[0].attachments[0].content.subarray(0, 5).toString("latin1"), "%PDF-");
    assert.ok(sent[0].attachments[0].content.length > 20_000, "the letter image is inside");
    await page.getByText("נשלחה", { exact: true }).first().waitFor();

    // הדפסה
    await page.evaluate(() => {
      window.print = () => {
        window.__printed = true;
      };
    });
    await page.getByRole("button", { name: "המכתב", exact: true }).click();
    const letter = page.getByRole("dialog", { name: "מכתב הצעת המחיר" });
    await letter.waitFor();
    assert.ok((await letter.innerText()).includes(quoteNo), "the quote number");
    assert.match(await letter.innerText(), /מיכל · רכש/);
    // המייל של החברה: office@ (zahav@ לא קיים — גם לא בבאנר)
    assert.match(await letter.innerText(), /user18@example.com/);
    assert.doesNotMatch(await letter.innerText(), /zahav/i);
    await letter.locator("img").last().scrollIntoViewIfNeeded();
    await letter.getByRole("button", { name: "הדפסה" }).click();
    // חלון ההדפסה נפתח אחרי הציור הבא (lib/next-paint), לא באותה לחיצה
    await page.waitForFunction(() => window.__printed === true);
    await page.screenshot({ path: process.env.E2E_SHOTS ? `${process.env.E2E_SHOTS}/quote-letter.png` : "/dev/null", fullPage: false }).catch(() => undefined);
    // דף A4 אחד בהדפסה (בעלים 12.11: "דף A4 לא נכנס כמו שצריך!" — הבאנר התחתון גלש לדף שני)
    await page.emulateMedia({ media: "print" });
    const letterPdf = Buffer.from(await page.pdf({ preferCSSPageSize: true, printBackground: true }));
    await page.emulateMedia({ media: "screen" });
    if (process.env.GF_PDF) (await import("node:fs")).writeFileSync(process.env.GF_PDF, letterPdf);
    assert.equal((letterPdf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length, 1, "one page");
    assert.match(letterPdf.toString("latin1"), /\/MediaBox \[0 0 59[45]\.\d+ 84[12]\.\d+\]/, "A4 portrait");
    await letter.getByRole("button", { name: "סגור" }).click();

    // חזרה לטופס: הצעה חדשה ואז אותה הצעה מהרשימה — תחנות ומחיר נשמרו
    await page.getByRole("button", { name: "כל ההצעות" }).click();
    await newQuote(page);
    assert.equal(await page.getByRole("checkbox", { name: "הדבקה", exact: true }).isChecked(), false);
    await page.getByRole("button", { name: "כל ההצעות" }).click();
    await page.getByRole("region", { name: "רשימת הצעות" }).getByText(quoteNo, { exact: true }).click();
    await page.getByLabel("מחיר להדבקה").waitFor();
    for (const st of ["הדפסה", "שטאנץ", "הדבקה"]) assert.equal(await page.getByRole("checkbox", { name: st, exact: true }).isChecked(), true, st);
    assert.equal(await page.getByLabel("מחיר להדבקה").inputValue(), "321");
    assert.equal(await totalText(), priceBefore, "same price");
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/quote-desk.png` });

    // עריכה אחרי שליחה: גרסה 2, מה שנשלח נשאר
    await page.getByLabel("כמות 1", { exact: true }).fill("8000");
    await page.getByText("שמירה תיצור גרסה חדשה").waitFor();
    await page.getByRole("button", { name: "שמירה", exact: true }).click();
    await page.getByText(/נשמרה גרסה 2/).waitFor();
    const rows = await sql`select quote_no, version, status, payload from quotes where quote_no like ${`${quoteNo}%`} order by version`;
    assert.deepEqual(rows.map((r) => [r.quote_no, r.version, r.status]), [[quoteNo, 1, "sent"], [`${quoteNo}-2`, 2, "draft"]]);
    assert.equal(JSON.parse(rows[0].payload).qty, 5000, "what the customer got is unchanged");
  } finally {
    sent.length = 0;
  }
});

test("quote letter with a separate new die and two add-ons (owner 12.11: \"מבלט חדש יהיה בשורה נפרדת\"): a charges table, the totals are quantity × price only (owner 18.11: \"נשארים בשורה נפרדת!!\"), and it still prints on one A4 page", async () => {
  const { page } = app;
  await page.goto(`${BASE}/quote`, { waitUntil: "networkidle" });
  await newQuote(page);
  await page.getByLabel("לקוח", { exact: true }).fill(`לקוח מבלט ${Math.floor(Math.random() * 9999)}`);
  await page.getByLabel("כמות 1", { exact: true }).fill("5000");
  await page.getByLabel(/^יח׳ במבלט/).fill("4");
  await page.getByLabel("רוחב גיליון").fill("70");
  await page.getByLabel("אורך גיליון").fill("100");
  await page.getByLabel("משקל (גר׳)").fill("300");
  for (const st of ["הדפסה", "שטאנץ", "הדבקה"]) await page.getByRole("checkbox", { name: st, exact: true }).check();
  await page.getByLabel("מחיר מכירה ליחידה לכמות 5000").fill("1.5");
  // בלי DOT המבלט חדש: בשורה נפרדת כברירת מחדל, עם מחיר ללקוח משלו
  await page.getByLabel("מחיר המבלט ללקוח").fill("1500");
  for (const [i, name, price, per] of [[1, "תוספת הטבעה", "0.05", "unit"], [2, "דוגמה מודפסת", "250", "once"]]) {
    await page.getByRole("button", { name: "+ תוספת" }).click();
    await page.getByLabel(`שם התוספת ${i}`).fill(name);
    await page.getByLabel(`מחיר התוספת ${i}`).fill(price);
    await page.getByLabel(`חיוב התוספת ${i}`).selectOption(per);
  }
  const summary = page.getByRole("list", { name: "חיובים נוספים" });
  await summary.getByText("מבלט (סכין) חדש").waitFor();
  await page.getByLabel(/^תנאי תשלום/).pressSequentially("שוטף + 60");
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    window.print = () => {
      window.__printed = true;
    };
  });
  await page.getByRole("button", { name: "המכתב", exact: true }).click();
  const letter = page.getByRole("dialog", { name: "מכתב הצעת המחיר" });
  await letter.waitFor();
  const text = await letter.innerText();
  assert.match(text, /חיובים נוספים/);
  assert.match(text, /מבלט \(סכין\) חדש/);
  assert.match(text, /₪1,500\.00/);
  assert.match(text, /תוספת הטבעה/);
  assert.match(text, /דוגמה מודפסת/);
  // 5,000 × 1.5 = 7,500; המבלט והתוספות רק בטבלת החיובים, לא בסה״כ (בעלים 18.11)
  assert.match(text, /₪7,500.00/);
  assert.ok(!text.includes("9,500"), "no total with the charges");
  assert.doesNotMatch(text, /כוללים מבלט/);
  await page.emulateMedia({ media: "print" });
  const pdf = Buffer.from(await page.pdf({ preferCSSPageSize: true, printBackground: true }));
  await page.emulateMedia({ media: "screen" });
  if (process.env.GF_PDF) (await import("node:fs")).writeFileSync(process.env.GF_PDF, pdf);
  assert.equal((pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length, 1, "one page");
  await letter.getByRole("button", { name: "סגור" }).click();
  // "בתוך המחיר ליחידה": המבלט חוזר למחיר, ואין לו מחיר ללקוח משלו
  await page.getByRole("checkbox", { name: "בתוך המחיר ליחידה" }).check();
  await page.getByLabel("מחיר המבלט ללקוח").waitFor({ state: "detached" });
  assert.equal(await summary.getByText("מבלט (סכין) חדש").count(), 0);
});

test("quote send dialog (the owner 6.12, 26/Q00050): a draft whose customer has only an email contact — one visible 'שליחה' button, a phone typed in the dialog opens WhatsApp, and the mail still goes", async () => {
  const { page, sql } = app;
  const sent = globalThis.__nativMailSink__;
  sent.length = 0;
  const secret = await app.load("/src/lib/mes/mail/secret.server.ts");
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  await sql`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values (${`gmail-${plantId}`}, ${plantId}, 'gmail', 'orders@example.test', 'connected', 'gmail', ${secret.sealSecret("abcdabcdabcdabcd")}) on conflict (id) do nothing`;
  const customer = `לקוח וואטסאפ ${Math.floor(Math.random() * 9999)}`;
  await sql`insert into customers (id, plant_id, name, contact, email, phone) values (${crypto.randomUUID()}, ${plantId}, ${customer}, 'כינרת', 'info@kineret.test', '')`;
  await page.goto(`${BASE}/quote`, { waitUntil: "networkidle" });
  await newQuote(page);
  await page.getByLabel("לקוח", { exact: true }).fill(customer);
  await page.keyboard.press("Escape");
  await page.getByRole("checkbox", { name: "שליחה לכינרת" }).waitFor();
  // a bare draft is not ready: the button stays visible and the dialog says exactly why and will not send
  await page.getByRole("button", { name: "שליחה", exact: true }).click();
  const early = page.getByRole("dialog", { name: "שליחת ההצעה ללקוח" });
  await early.getByText(/אי אפשר לשלוח:/).first().waitFor();
  assert.equal(await early.getByRole("button", { name: "שליחה", exact: true }).isDisabled(), true, "blocked while not ready");
  await early.getByRole("button", { name: "ביטול", exact: true }).click();
  // fill the draft until it is ready (as in the desk test)
  await page.getByLabel("כמות 1", { exact: true }).fill("5000");
  await page.getByLabel(/^יח׳ במבלט/).fill("4");
  await page.getByLabel("רוחב גיליון").fill("70");
  await page.getByLabel("אורך גיליון").fill("100");
  await page.getByLabel("משקל (גר׳)").fill("300");
  for (const st of ["הדפסה", "שטאנץ", "הדבקה"]) await page.getByRole("checkbox", { name: st, exact: true }).check();
  await page.getByLabel("מחיר להדבקה").fill("321");
  await page.getByLabel("מחיר מכירה ליחידה לכמות 5000").fill("1.5");
  await page.getByLabel(/^תנאי תשלום/).pressSequentially("שוטף + 60");
  await page.keyboard.press("Escape");
  // the button is there and enabled on a draft; no WhatsApp number yet (card contact has no phone)
  const sendBtn = page.getByRole("button", { name: "שליחה", exact: true });
  await sendBtn.waitFor();
  await sendBtn.click();
  const dlg = page.getByRole("dialog", { name: "שליחת ההצעה ללקוח" });
  await dlg.waitFor();
  assert.equal(await dlg.getByRole("checkbox", { name: "מייל כינרת" }).isChecked(), true, "the card contact is prefilled");
  await dlg.getByText("אין נייד").waitFor();
  assert.equal(await dlg.getByText(/אי אפשר לשלוח:/).count(), 0, "ready: no block reason");
  await dlg.getByRole("checkbox", { name: "וואטסאפ", exact: true }).check();
  assert.equal(await dlg.getByRole("button", { name: "שליחה", exact: true }).isDisabled(), true, "WhatsApp ticked, no contact has a mobile");
  // the missing mobile goes into the contact (saved on the customer card), never typed one-off in the dialog
  await dlg.getByRole("button", { name: "עריכה" }).first().click();
  await page.getByLabel("נייד", { exact: true }).fill("050-123 4567");
  await page.getByRole("button", { name: "שמירת איש הקשר" }).click();
  await page.getByLabel("נייד", { exact: true }).waitFor({ state: "detached" });
  assert.equal((await sql`select phone from customers where plant_id = ${plantId} and name = ${customer}`)[0].phone, "050-123 4567", "saved on the customer card");
  await page.getByRole("button", { name: "שליחה", exact: true }).click();
  const dlg2 = page.getByRole("dialog", { name: "שליחת ההצעה ללקוח" });
  await dlg2.getByRole("checkbox", { name: "וואטסאפ", exact: true }).check();
  await dlg2.getByRole("radio", { name: "וואטסאפ כינרת" }).check();
  await dlg2.getByLabel("הודעה אישית").fill("שלום כינרת, תודה");
  const popup = page.context().waitForEvent("page");
  const urls = [];
  page.context().on("request", (r) => urls.push(r.url()));
  await dlg2.getByRole("button", { name: "שליחה", exact: true }).click();
  await page.getByText(/ההצעה .* נשלחה ל־info@kineret.test/).waitFor({ timeout: 60_000 });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].to, ["info@kineret.test"]);
  assert.ok(sent[0].text.includes("שלום כינרת, תודה"));
  const wa = await popup;
  await wa.waitForURL(/wa\.me/, { waitUntil: "commit", timeout: 20_000 }).catch(() => undefined);
  assert.ok([wa.url(), ...urls].some((u) => u.startsWith("https://wa.me/972501234567?text=") && decodeURIComponent(u).includes("שלום כינרת, תודה")), "WhatsApp opened to the typed number with the message");
  await wa.close().catch(() => undefined);
});

test("quote with a second item (owner 18.11: \"2 טאבים נוספים - לצורך תחשיב פריטים נוספים לאותה הצעה\"): '+ פריט 2' opens an empty item tab with its own calc, item 1 keeps its fields when switching back, the letter lists both items with their own rows on one A4 page; removing the tab brings the quote back to one item", async () => {
  const { page } = app;
  await page.goto(`${BASE}/quote`, { waitUntil: "networkidle" });
  await newQuote(page);
  await page.getByLabel("לקוח", { exact: true }).fill(`לקוח פריטים ${Math.floor(Math.random() * 9999)}`);
  const fill = async (qty, sale) => {
    await page.getByLabel("כמות 1", { exact: true }).fill(qty);
    await page.getByLabel(/^יח׳ במבלט/).fill("4");
    await page.getByLabel("רוחב גיליון").fill("70");
    await page.getByLabel("אורך גיליון").fill("100");
    await page.getByLabel("משקל (גר׳)").fill("300");
    await page.getByLabel(`מחיר מכירה ליחידה לכמות ${qty}`).fill(sale);
  };
  await fill("5000", "1.5");
  await page.getByLabel("תיאור", { exact: true }).fill("קופסה");
  await page.keyboard.press("Escape");
  const tabs = page.getByRole("tablist", { name: "פריטים בהצעה" });
  await tabs.getByRole("button", { name: "+ פריט 2" }).click();
  await tabs.getByRole("tab", { name: /^פריט 2/, selected: true }).waitFor();
  assert.equal(await page.getByLabel("תיאור", { exact: true }).inputValue(), "", "the new item starts without a name");
  await page.getByLabel("תיאור", { exact: true }).fill("שקית נייר");
  await page.keyboard.press("Escape");
  await fill("3000", "2");
  await tabs.getByRole("tab", { name: /^פריט 1/ }).click();
  assert.equal(await page.getByLabel("כמות 1", { exact: true }).inputValue(), "5000", "item 1 kept its quantity");
  await page.getByLabel(/^תנאי תשלום/).pressSequentially("שוטף + 60");
  await page.keyboard.press("Escape");
  await page.evaluate(() => {
    window.print = () => {
      window.__printed = true;
    };
  });
  await page.getByRole("button", { name: "המכתב", exact: true }).click();
  const letter = page.getByRole("dialog", { name: "מכתב הצעת המחיר" });
  await letter.waitFor();
  await letter.getByRole("region", { name: "פריט 2" }).waitFor();
  const text = await letter.innerText();
  // 5,000 × 1.5 = 7,500 בפריט 1; 3,000 × 2 = 6,000 בפריט 2
  assert.match(text, /₪7,500\.00/);
  assert.match(text, /₪6,000\.00/);
  await page.emulateMedia({ media: "print" });
  const pdf = Buffer.from(await page.pdf({ preferCSSPageSize: true, printBackground: true }));
  await page.emulateMedia({ media: "screen" });
  assert.equal((pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length, 1, "one page");
  await letter.getByRole("button", { name: "סגור" }).click();
  // ההצעה נשמרה עם שני הפריטים; הסרת פריט 2 — פריט אחד
  await tabs.getByRole("tab", { name: /^פריט 2/ }).click();
  page.once("dialog", (d) => void d.accept());
  await tabs.getByRole("button", { name: "הסרת פריט 2" }).click();
  await tabs.getByRole("tab", { name: /^פריט 1/, selected: true }).waitFor();
  assert.equal(await tabs.getByRole("tab").count(), 1);
});

test("quote letter that is full (owner 17.11:\"המכתב יוצא מגבולות ה A4\" · \"שיוך סוכן להצעה - הוא גם יהיה חתום עליה\" · \"ניתן להדפיס את ההצעה גם היא נקלטת ולא טיוטה\"): six quantities, a separate die and four add-ons stay inside one A4 page, signed by the quote's agent; a sent quote prints as it is, no new version", async () => {
  const { page, sql } = app;
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  const tag = Math.floor(Math.random() * 99999);
  const agentId = `ag-e2e-${tag}`;
  const agentName = `סוכנת ${tag}`;
  await sql`insert into "user"(id, name, email, "emailVerified") values (${agentId}, ${agentName}, ${`agent-${tag}@gold.test`}, true)`;
  await sql`insert into members (user_id, plant_id, display_name, role, roles, sales_agent) values (${agentId}, ${plantId}, ${agentName}, 'operator', '', true)`;
  await page.goto(`${BASE}/quote`, { waitUntil: "networkidle" });
  await newQuote(page);
  await page.getByLabel("לקוח", { exact: true }).fill(`לקוח מכתב מלא ${tag}`);
  await page.getByLabel("כמות 1", { exact: true }).fill("2000");
  await page.getByLabel(/^יח׳ במבלט/).fill("4");
  await page.getByLabel("רוחב גיליון").fill("70");
  await page.getByLabel("אורך גיליון").fill("100");
  await page.getByLabel("משקל (גר׳)").fill("300");
  for (const st of ["הדפסה", "שטאנץ", "הדבקה"]) await page.getByRole("checkbox", { name: st, exact: true }).check();
  const tiers = [2000, 5000, 10000, 20000, 50000, 90000];
  for (const [i, qty] of tiers.entries()) {
    if (i > 0) {
      await page.getByRole("button", { name: "+ כמות" }).click();
      await page.getByLabel(`כמות ${i + 1}`, { exact: true }).fill(String(qty));
    }
    await page.getByLabel(`מחיר מכירה ליחידה לכמות ${qty}`).fill(String(Math.round((3 - i * 0.4) * 100) / 100));
  }
  await page.getByLabel("מחיר המבלט ללקוח").fill("3500");
  const extras = [["תוספת הטבעה זהב על המכסה", "0.05", "unit"], ["דוגמה מודפסת לאישור", "250", "once"], ["אריזה מיוחדת בקרטון מודפס", "0.02", "unit"], ["הובלה דחופה", "400", "once"]];
  for (const [i, [name, price, per]] of extras.entries()) {
    await page.getByRole("button", { name: "+ תוספת" }).click();
    await page.getByLabel(`שם התוספת ${i + 1}`).fill(name);
    await page.getByLabel(`מחיר התוספת ${i + 1}`).fill(price);
    await page.getByLabel(`חיוב התוספת ${i + 1}`).selectOption(per);
  }
  await page.getByLabel(/^תנאי תשלום/).pressSequentially("שוטף + 60");
  await page.keyboard.press("Escape");
  await page.getByLabel("סוכן ההצעה").selectOption({ label: agentName });
  await page.evaluate(() => {
    window.print = () => {
      window.__printed = true;
    };
  });
  await page.getByRole("button", { name: "המכתב", exact: true }).click();
  const letter = page.getByRole("dialog", { name: "מכתב הצעת המחיר" });
  await letter.waitFor();
  const quoteNo = (await page.getByText(/^\d\d\/Q\d{5}$/).first().innerText()).trim();
  const text = await letter.innerText();
  assert.ok(text.includes(`${agentName} — מכירות`), "signed by the quote's agent");
  for (const [name] of extras) assert.ok(text.includes(name), name);
  // שום דבר לא נחתך בתחתית העמוד: כל אלמנט במכתב נגמר בתוך העמוד, גם בהדפסה
  const overflow = async () =>
    page.evaluate(() => {
      // גוף המכתב נגמר מעל הבאנר (לא מוסתר מתחתיו), והבאנר נגמר בתוך העמוד
      const sheet = document.querySelector('[role="dialog"] .quote-sheet');
      const bottom = sheet.getBoundingClientRect().bottom;
      const footer = sheet.lastElementChild;
      const footerTop = footer.getBoundingClientRect().top;
      let worst = 0;
      for (const el of sheet.querySelectorAll("*")) {
        const r = el.getBoundingClientRect();
        if (!(r.height > 0)) continue;
        const limit = footer.contains(el) ? bottom : footerTop;
        if (r.bottom - limit > worst) worst = r.bottom - limit;
      }
      return Math.round(worst);
    });
  assert.equal(await overflow(), 0, "nothing below the A4 page on screen");
  await page.emulateMedia({ media: "print" });
  assert.equal(await overflow(), 0, "nothing below the A4 page in print");
  const pdf = Buffer.from(await page.pdf({ preferCSSPageSize: true, printBackground: true }));
  await page.emulateMedia({ media: "screen" });
  if (process.env.GF_PDF) (await import("node:fs")).writeFileSync(process.env.GF_PDF, pdf);
  assert.equal((pdf.toString("latin1").match(/\/Type\s*\/Page\b/g) ?? []).length, 1, "one page");
  await letter.getByRole("button", { name: "סגור" }).click();

  // הצעה שנשלחה: שינוי בטופס לא יוצר גרסה בהדפסה — מודפס מה שנשלח
  await sql`update quotes set status = 'sent', sent_at = now() where plant_id = ${plantId} and quote_no = ${quoteNo}`;
  await page.goto(`${BASE}/quote`, { waitUntil: "networkidle" });
  const all = page.getByRole("button", { name: "כל ההצעות" });
  if (await all.isVisible()) await all.click();
  await page.getByRole("region", { name: "רשימת הצעות" }).getByText(quoteNo, { exact: true }).first().click();
  await page.getByLabel("כמות 1", { exact: true }).fill("2500");
  await page.getByRole("button", { name: "המכתב", exact: true }).click();
  await letter.waitFor();
  assert.ok((await letter.innerText()).includes(quoteNo));
  assert.ok((await letter.innerText()).includes("2,000"), "the sent quantities");
  await letter.getByRole("button", { name: "סגור" }).click();
  const versions = await sql`select quote_no from quotes where plant_id = ${plantId} and quote_no like ${`${quoteNo}%`}`;
  assert.deepEqual(versions.map((r) => r.quote_no), [quoteNo], "no new version from printing");
});

test("pantone 186 at the print station: both formulas and the 1.5 kg balance in the instructions; a second job with 186 marks both; finishing asks how much came back — 1 kg — and the balance updates", async () => {
  const { page, sql } = app;
  const OFFICIAL = [{ base: "Rubine Red", pct: 50 }, { base: "Warm Red", pct: 50 }];
  const OURS = [{ base: "Rubine Red", pct: 45 }, { base: "Warm Red", pct: 50 }, { base: "Black", pct: 5 }];
  await app.call(API, "savePantone", { label: "186 C", official: OFFICIAL, ours: OURS, balanceKg: 1.5 });
  const withPantone = async (text) => {
    const w = await job({ item: `PMS-${Math.floor(Math.random() * 999)}`, due: "2026-12-01", centers: ["print", "die"] });
    await sql`update orders set center_traits = ${JSON.stringify({ print: { pantones: text } })} where id = (select order_id from work_orders where id = ${w.id})`;
    return w;
  };
  const a = await withPantone("PMS 186 C בלוגו");
  const b = await withPantone("186C");
  await page.goto(`${BASE}/station/${a.id}`, { waitUntil: "networkidle" });
  const box = page.getByLabel("פנטונים");
  await box.getByText("במחסן: 1.5 ק״ג").waitFor();
  const text = await box.innerText();
  assert.match(text, /רשמית · לעיון[\s\S]*Rubine Red[\s\S]*50%/);
  assert.match(text, /שלנו · לשימוש[\s\S]*Black[\s\S]*5%/);
  assert.match(text, new RegExp(`אותו פנטון גם בפק״ע ${b.jobNo}`), "marked on the first job");
  if (process.env.E2E_SHOTS) await box.screenshot({ path: `${process.env.E2E_SHOTS}/pantone-box.png` });
  // הערכת צריכה: הדפס נשאל כמה קילו ל־1000 גיליון — נשמר בהוראות ההדפסה ומוצג לו
  const usage = box.getByRole("alert", { name: /פנטון 186 C — הערכת צריכה/ });
  await usage.getByLabel("קילו ל־1000 גיליון").fill("1.5");
  await usage.getByRole("button", { name: "שמירה" }).click();
  await box.getByText("צריכה: 1.5 ק״ג ל־1000 גיליון").waitFor();
  const kgTrait = (await sql`select o.center_traits from orders o join work_orders x on x.order_id = o.id where x.id = ${a.id}`)[0];
  assert.equal(JSON.parse(kgTrait.center_traits).print.pantoneKg, "186 C: 1.5", "saved in the print instructions");
  // התור של ההדפסה: שתיהן מסומנות
  await page.goto(`${BASE}/queue/print`, { waitUntil: "networkidle" });
  await page.getByText(new RegExp(`גם ב־${b.jobNo}`)).waitFor();
  await page.getByText(new RegExp(`גם ב־${a.jobNo}`)).waitFor();
  // סיום: סטאפ, ייצור, קידום יתרה — כמה קילו חזר
  const machine = (await sql`select id from machines where center_id = 'print' and plant_id = (select plant_id from work_orders where id = ${a.id}) order by name limit 1`)[0].id;
  await app.call(API, "startSetup", { woId: a.id, machineId: machine });
  await app.call(API, "startRun", a.id);
  await page.goto(`${BASE}/station/${a.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "קידום יתרה" }).click();
  const ask = page.getByRole("dialog", { name: "כמה פנטון חזר" });
  await ask.waitFor();
  // הקלדה (גם − / +): 1
  await ask.getByLabel("קילו 186 C", { exact: true }).fill("1");
  await ask.getByLabel("קילו 186 C", { exact: true }).press("Enter");
  assert.equal(await ask.getByLabel("קילו 186 C", { exact: true }).inputValue(), "1");
  await ask.getByRole("button", { name: "אישור וסיום" }).click();
  await ask.waitFor({ state: "detached" });
  const after = (await sql`select balance_kg, last_wo_no from pantones where code = '186' and coated = 'C' limit 1`)[0];
  assert.equal(Number(after.balance_kg), 1, "the balance is what came back");
  assert.equal(after.last_wo_no, a.jobNo);
  // בפעם הבאה עם 186 — היתרה מוצגת
  await page.goto(`${BASE}/station/${b.id}`, { waitUntil: "networkidle" });
  await page.getByLabel("פנטונים").getByText("במחסן: 1 ק״ג").waitFor();
});

test("management by role in the browser: print sees the ink store and not dies (menu and URL); production sees dies and not quotes; owner sees everything", async () => {
  const { page, sql } = app;
  const setRoles = async (roles) => {
    await sql`update members set roles = ${roles} where user_id = 'dev-user'`;
  };
  // תפריט האריחים ב־‎/floor‎ ומסך הבית לפי תפקיד — מתחת ל־1100 (מעל: מסגרת הניהול, בבדיקה משלה)
  await page.setViewportSize({ width: 1024, height: 900 });
  const menu = async () => {
    await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
    await page.getByText("ניהול הייצור").first().waitFor();
    return page.locator("body").innerText();
  };
  const blocked = async (path) => {
    await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
    return (await page.locator("body").innerText()).includes("המסך הזה לא בתפקיד שלך");
  };
  try {
    await setRoles("print");
    let text = await menu();
    assert.ok(text.includes("מחסן צבע"), "print: ink store in the menu");
    assert.ok(!text.includes("מחסן מבלטים"), "print: no dies in the menu");
    assert.equal(await blocked("/dies"), true, "print: /dies does not open by URL");
    assert.equal(await blocked("/inks"), false);
    // מסך הבית לפי תפקיד
    await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await page.getByLabel("מסך הבית לפי תפקיד").getByText("מנהל הדפסה").waitFor();

    await setRoles("production");
    text = await menu();
    assert.ok(text.includes("מחסן מבלטים") && !text.includes("הצעת מחיר"), "production: dies, no quotes");
    assert.equal(await blocked("/quote"), true, "production: /quote does not open by URL");
    assert.equal(await blocked("/dies"), false);

    await setRoles("owner");
    text = await menu();
    for (const item of ["מחסן מבלטים", "מחסן צבע", "הצעת מחיר", "תעודות משלוח", "לקוחות"]) assert.ok(text.includes(item), `owner: ${item}`);
    assert.equal(await blocked("/quote"), false);
    assert.equal(await blocked("/dies"), false);
  } finally {
    await setRoles("owner");
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("tablet app (owner 26.10, docs/gold-app/tablet-app.md): in the GOLD FLOW tablet app '/' opens the stations, a manager makes a queue the tablet's home and '/' opens it; 'החלפת עובד' signs out; an untouched screen stays in, with no warning (owner 22.11: \"תבטל את ההודעה של הטאבלט על יציאה כי לא נגעו\"); a normal browser shows none of it", async () => {
  const { page } = app;
  const ctx = await page.context().browser().newContext({
    viewport: { width: 1280, height: 800 },
    locale: "he-IL",
    timezoneId: "Asia/Jerusalem",
    userAgent: "Mozilla/5.0 (Linux; Android 13; SM-X200; wv) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 GoldFlowTablet/1.0.0 (station; SM-X200; Android 13)",
  });
  await ctx.route((url) => url.hostname !== "localhost" && url.hostname !== "127.0.0.1", (route) => route.abort());
  const tab = await ctx.newPage();
  const signOuts = [];
  tab.on("request", (r) => {
    if (r.method() === "POST" && /\/api\/auth\/sign-out/.test(r.url())) signOuts.push(r.url());
  });
  try {
    await tab.clock.install();
    // בלי תחנת בית — רשימת התחנות
    await tab.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await tab.waitForURL(/\/centers$/);
    const sw = tab.getByRole("button", { name: "החלפת עובד" });
    await sw.waitFor();
    // מנהל קובע את התור כתחנת הבית
    await tab.goto(`${BASE}/queue/print?machineId=`, { waitUntil: "networkidle" });
    await tab.getByRole("button", { name: "קביעה כתחנת הבית של הטאבלט" }).click();
    await tab.getByRole("button", { name: "תחנת הבית של הטאבלט ✓" }).waitFor();
    await tab.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await tab.waitForURL(/\/queue\/print\?machineId=$/);
    // 25 דקות בלי נגיעה — אין אזהרה ואין יציאה (בעלים 22.11)
    await tab.clock.fastForward("25:00");
    await tab.waitForTimeout(500);
    assert.equal(await tab.getByRole("alertdialog").count(), 0, "no warning window");
    assert.equal(signOuts.length, 0, "an untouched screen stays in");
    assert.match(tab.url(), /\/queue\/print/);
    // החלפת עובד — יציאה מיד, למסך הכניסה
    await tab.goto(`${BASE}/centers`, { waitUntil: "networkidle" });
    await sw.click();
    await tab.waitForURL(/\/login$/);
    assert.equal(signOuts.length, 1, "switch worker signs out");
    // דפדפן רגיל — אין כפתור ואין הפניה
    await page.goto(`${BASE}/centers`, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "בחר מרכז עבודה לדיווח" }).waitFor();
    assert.equal(await page.getByRole("button", { name: "החלפת עובד" }).count(), 0);
  } finally {
    await ctx.close();
  }
});

test("ניהול → טאבלטים (owner 29.10): 'הורדה והתקנה' — in a normal browser downloads the APK from the site; in the tablet app runs the app's own update; an old app without it is told to use the manager menu", async () => {
  const { page } = app;
  const site = JSON.parse(fs.readFileSync("public/tablet/version.json", "utf8"));
  await page.goto(`${BASE}/manage?tab=tablets`, { waitUntil: "networkidle" });
  const panel = page.getByRole("region", { name: /אפליקציית הטאבלט/ });
  await panel.getByText(site.versionName, { exact: true }).waitFor();
  const link = panel.getByRole("link", { name: "הורדה והתקנה" });
  assert.equal(await link.getAttribute("href"), "/tablet/gold-flow-tablet.apk");
  assert.equal(await link.getAttribute("download"), `gold-flow-tablet-${site.versionName}.apk`);
  const apk = await page.request.get(`${BASE}/tablet/gold-flow-tablet.apk`);
  assert.equal(apk.status(), 200);
  for (const canUpdate of [true, false]) {
    const ctx = await page.context().browser().newContext({
      viewport: { width: 1280, height: 800 },
      locale: "he-IL",
      userAgent: "Mozilla/5.0 (Linux; Android 13; SM-X200; wv) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 GoldFlowTablet/1.0.1 (station; SM-X200; Android 13)",
    });
    await ctx.route((url) => url.hostname !== "localhost" && url.hostname !== "127.0.0.1", (route) => route.abort());
    await ctx.addInitScript((can) => {
      window.__updates = 0;
      window.GoldTablet = { version: () => "1.0.1", ...(can ? { update: () => void window.__updates++ } : {}) };
    }, canUpdate);
    const tab = await ctx.newPage();
    try {
      await tab.goto(`${BASE}/manage?tab=tablets`, { waitUntil: "networkidle" });
      const p = tab.getByRole("region", { name: /אפליקציית הטאבלט/ });
      await p.getByText("1.0.1", { exact: true }).waitFor();
      assert.equal(await p.getByRole("link", { name: "הורדה והתקנה" }).count(), 0, "no APK download inside the app");
      if (canUpdate) {
        await p.getByRole("button", { name: "הורדה והתקנה" }).click();
        await p.getByText(/אשרו בחלון של אנדרואיד/).waitFor();
        assert.equal(await tab.evaluate(() => window.__updates), 1);
      } else {
        await p.getByText(/תפריט המנהל/).waitFor();
        assert.equal(await p.getByRole("button", { name: "הורדה והתקנה" }).count(), 0);
      }
    } finally {
      await ctx.close();
    }
  }
  // גם בלי האפליקציה ובלי כניסה (בעלים 29.10): במסך הכניסה, בטאבלט אנדרואיד בלבד. בבדיקות אין התחברות והכניסה עוברת פנימה — הכרטיס נבדק ישירות
  assert.match(fs.readFileSync("src/routes/login.tsx", "utf8"), /<TabletInstallCard \/>/, "the card is on the login screen");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const ui = await app.load("/src/components/tablet-app-panel.tsx");
  const release = { versionCode: site.versionCode, versionName: site.versionName, sha256: site.sha256, url: site.url };
  const tabletUa = "Mozilla/5.0 (Linux; Android 13; SM-X200) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
  const html = renderToStaticMarkup(createElement(ui.TabletInstallView, { release, ua: tabletUa, touchPoints: 5 }));
  assert.match(html, new RegExp(`<a[^>]*href="/tablet/gold-flow-tablet.apk"[^>]*download="gold-flow-tablet-${site.versionName}.apk"[^>]*>הורדה והתקנה</a>`));
  const phone = "Mozilla/5.0 (Linux; Android 13; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36";
  assert.equal(renderToStaticMarkup(createElement(ui.TabletInstallView, { release, ua: phone, touchPoints: 5 })), "", "not on a phone");
  assert.equal(renderToStaticMarkup(createElement(ui.TabletInstallView, { release: null, ua: tabletUa, touchPoints: 5 })), "", "no signed version on the site");
  // טאבלט ישן מדי (בעלים 3.11, Lenovo: "Parse error"): אומרים למה, ולא מציעים קובץ שאנדרואיד לא יקבל
  const old = renderToStaticMarkup(createElement(ui.TabletInstallView, { release, ua: "Mozilla/5.0 (Linux; Android 6.0.1; Lenovo TB-X) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/106.0.0.0 Safari/537.36", touchPoints: 5 }));
  assert.match(old, /בטאבלט הזה Android 6\.0\.1\. האפליקציה דורשת Android 7 ומעלה/);
  assert.doesNotMatch(old, /<a /, "no file to download");
});

test("update on the login screen, inside the app (owner 4.11: 'עדכון גרסה כבר במסך ההתחברות'): no sign-in and no manager code; an old app is told to use the manager menu; up to date is one small line", async () => {
  const site = JSON.parse(fs.readFileSync("public/tablet/version.json", "utf8"));
  assert.match(fs.readFileSync("src/routes/login.tsx", "utf8"), /<TabletInstallCard \/>/, "the card is on the login screen");
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const ui = await app.load("/src/components/tablet-app-panel.tsx");
  const release = { versionCode: site.versionCode, versionName: site.versionName, sha256: site.sha256, url: site.url };
  const inApp = (version, canUpdate) => renderToStaticMarkup(createElement(ui.TabletUpdateView, { release, app: { version, canUpdate }, onUpdate: () => undefined }));
  const update = inApp("1.0.1", true);
  assert.match(update, new RegExp(`יש גרסה חדשה לאפליקציה: ${site.versionName}`));
  assert.match(update, /<button[^>]*>עדכון האפליקציה<\/button>/);
  assert.doesNotMatch(update, /<a /, "no APK download inside the app");
  const menu = inApp("1.0.1", false);
  assert.match(menu, /תפריט המנהל/, "an app from before GoldTablet.update can't update from a screen");
  assert.doesNotMatch(menu, /<button/);
  const current = inApp(site.versionName, true);
  assert.match(current, new RegExp(`${site.versionName}.*מעודכנת`), "the version is readable on the tablet with no code");
  assert.doesNotMatch(current, /<button/);
  assert.equal(renderToStaticMarkup(createElement(ui.TabletUpdateView, { release: null, app: { version: "1.0.1", canUpdate: true }, onUpdate: () => undefined })), "", "no signed version on the site");
});

test("a photo in the tablet app (owner 4.11: 'המצלמה לא נפתחת'): 'צילום' opens a camera inside the app, the photo reaches the screen's own field, and nothing leaves the locked app; a refusal says why; a normal browser keeps its own chooser", async () => {
  const { page } = app;
  const openPhotoTab = async (p) => {
    await p.goto(`${BASE}/die-layout`, { waitUntil: "load", timeout: 180_000 });
    await p.getByRole("tab", { name: "מתמונה" }).click({ timeout: 120_000 });
    await p.getByRole("button", { name: "📷 צלם" }).waitFor({ timeout: 120_000 });
  };
  const ctx = await page.context().browser().newContext({
    viewport: { width: 1280, height: 800 },
    locale: "he-IL",
    userAgent: "Mozilla/5.0 (Linux; Android 13; SM-X200; wv) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 GoldFlowTablet/1.0.6 (station; SM-X200; Android 13)",
  });
  ctx.setDefaultTimeout(120_000);
  await ctx.route((url) => url.hostname !== "localhost" && url.hostname !== "127.0.0.1", (route) => route.abort());
  // מצלמה מדומה: ציור שמתעדכן; window.__camera = שגיאה מהדפדפן
  await ctx.addInitScript(() => {
    window.__streams = [];
    navigator.mediaDevices.getUserMedia = async () => {
      if (window.__camera) throw new DOMException("no", window.__camera);
      const canvas = document.createElement("canvas");
      canvas.width = 640;
      canvas.height = 480;
      const g = canvas.getContext("2d");
      setInterval(() => {
        g.fillStyle = `hsl(${Date.now() % 360} 80% 50%)`;
        g.fillRect(0, 0, 640, 480);
      }, 50);
      const stream = canvas.captureStream(10);
      window.__streams.push(stream);
      return stream;
    };
  });
  const tab = await ctx.newPage();
  let choosers = 0;
  tab.on("filechooser", () => choosers++);
  try {
    await openPhotoTab(tab);
    await tab.getByRole("button", { name: "📷 צלם" }).click();
    const dialog = tab.getByRole("dialog", { name: "מצלמה" });
    await dialog.getByRole("button", { name: "צילום", exact: true }).click();
    await dialog.getByRole("button", { name: "צילום מחדש" }).click();
    await dialog.getByRole("button", { name: "צילום", exact: true }).click();
    await dialog.getByRole("button", { name: "להשתמש בתמונה" }).click();
    await dialog.waitFor({ state: "detached" });
    // התמונה הגיעה ל־onChange של המסך, כמו מהמצלמה הרגילה
    await tab.getByRole("button", { name: "הצע מהתמונה" }).waitFor();
    assert.equal(await tab.getByRole("button", { name: "הצע מהתמונה" }).isDisabled(), false);
    assert.equal(choosers, 0, "no outside camera or file picker: those are what a locked tablet blocks");
    assert.equal(await tab.evaluate(() => window.__streams.every((s) => s.getTracks().every((t) => t.readyState === "ended"))), true, "the camera is off after the photo");
    // ההרשאה נדחתה: אומרים למה, ואפשר לעבור לדרך הרגילה של האפליקציה
    await tab.evaluate(() => void (window.__camera = "NotAllowedError"));
    await tab.getByRole("button", { name: "📷 צלם" }).click();
    await dialog.getByText("אין הרשאה למצלמה").waitFor();
    const chooser = tab.waitForEvent("filechooser");
    await dialog.getByRole("button", { name: "פתיחת אפליקציית המצלמה או קובץ" }).click();
    await chooser;
    await dialog.waitFor({ state: "detached" });
  } finally {
    await ctx.close();
  }
  // דפדפן רגיל: בלי האפליקציה לא נוגעים — הבחירה של הדפדפן עצמו
  await openPhotoTab(page);
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "📷 צלם" }).click();
  await chooser;
  assert.equal(await page.getByRole("dialog", { name: "מצלמה" }).count(), 0);
});

test("worker language: English from the header — the stations screen flips left-to-right, inside the station everything is English, the choice is kept; back to Hebrew — right-to-left; manager screens stay Hebrew", async () => {
  const { page, sql } = app;
  const w = await job({ item: "LANG-1", due: "2026-12-01", centers: ["print", "die"] });
  const dirOf = () => page.evaluate(() => getComputedStyle(document.querySelector("h1")).direction);
  try {
    await page.goto(`${BASE}/centers`, { waitUntil: "networkidle" });
    await page.getByRole("combobox", { name: "שפה" }).selectOption("en");
    await page.getByRole("heading", { name: "Choose a work center" }).waitFor();
    assert.equal(await dirOf(), "ltr", "the stations screen flips");
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/centers-en.png` });
    assert.ok((await page.locator("body").innerText()).includes("Printing"), "station names translated");
    // נשמר למשתמש
    await page.waitForFunction(() => true);
    for (let i = 0; i < 20 && (await sql`select lang from members where user_id = 'dev-user'`)[0].lang !== "en"; i++) await page.waitForTimeout(200);
    assert.equal((await sql`select lang from members where user_id = 'dev-user'`)[0].lang, "en");
    // התור והתחנה — באנגלית, בלי לבחור שוב
    await page.getByRole("button", { name: /Printing/ }).first().click();
    // כמה מכונות בהדפסה — קודם בוחרים מכונה (גם המסך הזה באנגלית)
    const pick = page.getByRole("heading", { name: /Choose a machine · Printing/ });
    const queue = page.getByRole("heading", { name: /Work orders for Printing/ });
    await pick.or(queue).first().waitFor();
    if (await pick.isVisible()) await page.locator("main, body").getByRole("button").filter({ hasNotText: /Back|About/ }).last().click();
    await queue.waitFor();
    await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "WO Instructions" }).waitFor();
    const text = await page.locator("body").innerText();
    for (const en of ["WO Instructions", "WO Lookup", "Report scrap", "New pallet", "Customer", "Run time", "Machine"]) assert.ok(text.includes(en), en);
    assert.ok(!text.includes("Step instructions"), "no step instructions button");
    for (const he of ["הוראות לפקע", "דיווח פחת", "שם לקוח", "זמן פעולה", "משטח חדש"]) assert.ok(!text.includes(he), `no Hebrew label: ${he}`);
    assert.equal(await dirOf(), "ltr");
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/station-en.png` });
    // חלון בתוך התחנה
    await page.getByRole("button", { name: "WO Instructions" }).click();
    await page.getByRole("button", { name: "Close" }).first().waitFor();
    await page.getByRole("button", { name: "Close" }).first().click();
    // מסך מנהל — עברית, מימין לשמאל (במסגרת הניהול הכותרת «היום», בלעדיה «ניהול הייצור»)
    await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: /^(ניהול הייצור|היום)$/ }).first().waitFor();
    assert.equal(await dirOf(), "rtl", "manager screens stay Hebrew");
    // תאית והינדי — אותו מסך, משמאל לימין
    await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await page.getByRole("combobox", { name: "Language" }).selectOption("th");
    await page.getByRole("button", { name: "คำสั่งใบสั่งงาน" }).waitFor();
    assert.equal(await dirOf(), "ltr");
    await page.getByRole("combobox", { name: "ภาษา" }).selectOption("hi");
    await page.getByRole("button", { name: "WO निर्देश" }).waitFor();
    assert.equal(await dirOf(), "ltr");
    // חזרה לעברית — הכל מימין
    await page.getByRole("combobox", { name: "भाषा" }).selectOption("he");
    await page.getByRole("button", { name: "הוראות לפקע" }).waitFor();
    assert.equal(await dirOf(), "rtl");
    assert.ok((await page.locator("body").innerText()).includes("שם לקוח"));
  } finally {
    await sql`update members set lang = 'he' where user_id = 'dev-user'`;
  }
});

test("die station: a knife-size conflict is asked at the station and applies to the whole DOT; finishing asks where the die goes — with no place there is no 'later' (owner 10.11), cancel and the server both keep the step open, an answer sets the place and the next job with the DOT finishes without asking; packing: a new job without instructions asks which job to copy from", async () => {
  const { page, sql } = app;
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user'`)[0].plant_id;
  const tag = String(Math.floor(Math.random() * 90000) + 10000);
  const dot = `DOT 8${tag}`;
  const withTraits = async (w, traits) => {
    await sql`update orders o set center_traits = ${JSON.stringify(traits)} from work_orders w where w.id = ${w.id} and o.id = w.order_id`;
  };
  const k1 = await job({ item: "DK-1", due: "2026-12-01", centers: ["die"] });
  const k2 = await job({ item: "DK-2", due: "2026-12-01", centers: ["die"] });
  await withTraits(k1, { die: { dot, knife: "40x50" } });
  await withTraits(k2, { die: { dot, knife: "42x50" } });
  const run = async () => {
    const w = await job({ item: "DK-RUN", due: "2026-12-01", centers: ["die"] });
    await withTraits(w, { die: { dot } });
    await app.call(API, "startSetup", { woId: w.id, machineId: `${plantId}-bobst` });
    await app.call(API, "startRun", w.id);
    await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await page.locator("h1", { hasText: w.jobNo }).waitFor();
    return w;
  };
  const stepDone = async (w) => {
    for (let i = 0; i < 40; i++) {
      const rows = await sql`select status from route_steps where work_order_id = ${w.id} and center_id = 'die'`;
      if (rows[0]?.status === "done") return true;
      await page.waitForTimeout(250);
    }
    return false;
  };
  // מידה סכין: שתי מידות בפקעות עם ה־DOT — שואל בתחנה
  const w1 = await run();
  const knife = page.getByRole("alert", { name: `מידה סכין לבדיקה — ${dot}`, exact: true });
  await knife.waitFor();
  await knife.getByRole("button", { name: /42x50/ }).click();
  await page.getByText(/מידה סכין 42x50 נשמרה ל־DOT/).waitFor();
  for (const k of [k1, k2, w1]) {
    const t = (await sql`select o.center_traits from orders o join work_orders w on w.order_id = o.id where w.id = ${k.id}`)[0];
    assert.equal(JSON.parse(t.center_traits).die.knife, "42x50", "the whole DOT");
  }
  await knife.waitFor({ state: "detached", timeout: 10_000 }); // answered — the box is gone
  // סיום בלי מיקום למבלט (בעלים 10.11: "גם בסיום השטאנץ וגם בהעברה מתחנה אחרונה לממתין למשלוח חייבים להכניס מיקום למבלט"):
  // שואל, אין "אחר כך", "ביטול" משאיר את השלב פתוח — וגם השרת לא מסיים בלי מיקום
  const finish = page.getByRole("button", { name: /^(קידום יתרה|למחסן)/ });
  await finish.click();
  const where = page.getByRole("dialog", { name: `איפה מבלט ${dot}?` });
  await where.waitFor({ timeout: 60_000 });
  assert.equal(await where.getByRole("button", { name: "אחר כך — סיום בלי מיקום" }).count(), 0, "no 'later' when the die has no place");
  await where.getByRole("button", { name: "ביטול" }).click();
  await where.waitFor({ state: "detached" });
  const [{ status: stillOpen }] = await sql`select status from route_steps where work_order_id = ${w1.id} and center_id = 'die'`;
  assert.notEqual(stillOpen, "done", "cancel leaves the die step open");
  await assert.rejects(app.call(API, "finishStep", { woId: w1.id }), /קודם רושמים איפה נשמר המבלט/, "the server refuses too");
  // עונים: המקום נקבע והשלב נסגר
  await finish.click();
  await where.waitFor();
  await where.locator("input").first().fill("מדף 7");
  await where.getByRole("button", { name: "שמירה וסיום" }).click();
  assert.equal(await stepDone(w1), true, "the answer finishes the step");
  const key = `8${tag}`;
  assert.equal((await sql`select location from dies where plant_id = ${plantId} and dot_key = ${key}`)[0].location, "מדף 7");
  // הפעם הבאה עם ה־DOT: למבלט יש מקום — לא שואל, מסיים
  const w2 = await run();
  await finish.click();
  assert.equal(await stepDone(w2), true, "a die with a place finishes without asking");
  assert.equal(await where.count(), 0, "no question");
  // אריזה: שלוש NX/200 ואחת F1/150 אחרונה; פקע חדשה בלי הוראות — ממי להעתיק
  const pdot = `DOT 9${tag}`;
  const packed = [];
  for (const [carton, perCarton] of [["NX", "200"], ["NX", "200"], ["NX", "200"], ["F1", "150"]]) {
    const p = await job({ item: `PK-${carton}`, due: "2026-12-01", centers: ["pack"] });
    await withTraits(p, { die: { dot: pdot }, pack: { carton, perCarton } });
    packed.push(p);
  }
  const before = await sql`select o.center_traits from orders o join work_orders w on w.order_id = o.id where w.id = any(${packed.map((p) => p.id)}) order by o.id`;
  const fresh = await job({ item: "PK-NEW", due: "2026-12-01", centers: ["pack"] });
  await withTraits(fresh, { die: { dot: pdot } });
  await page.goto(`${BASE}/station/${fresh.id}`, { waitUntil: "networkidle" });
  const copy = page.getByRole("alert", { name: `אין הוראות אריזה — ממי להעתיק? (${pdot})`, exact: true });
  await copy.waitFor();
  assert.ok(await copy.getByRole("button", { name: new RegExp(`מהאחרונה \\(פקע ${packed[3].jobNo}\\): F1 · 150`) }).isVisible(), "the latest");
  await copy.getByRole("button", { name: /מהרוב \(3 פקעות\): NX · 200/ }).click();
  await page.getByText("הועתק לפקע הזו: NX · 200 יח׳ בקרטון").waitFor();
  const t = (await sql`select o.center_traits from orders o join work_orders w on w.order_id = o.id where w.id = ${fresh.id}`)[0];
  assert.deepEqual([JSON.parse(t.center_traits).pack.carton, JSON.parse(t.center_traits).pack.perCarton], ["NX", "200"]);
  const after = await sql`select o.center_traits from orders o join work_orders w on w.order_id = o.id where w.id = any(${packed.map((p) => p.id)}) order by o.id`;
  assert.deepEqual(after, before, "earlier jobs unchanged");
});

test("header back button: back to the screen you came from inside the app (user, 15.10); entered from outside (a link / typed address) — the screen's fixed place, also after refresh; the arrow points right in Hebrew; back never lands on a screen outside the role", async () => {
  const { page, sql } = app;
  const w = await job({ item: "BACK-1", due: "2026-12-01", centers: ["print", "die"] });
  const back = () => page.locator("header").getByRole("button", { name: "חזרה" });
  // מהשאילתא לתחנה בתוך האפליקציה (כמו הקישור בכרטיס הפקע): החזרה — לשאילתא שממנה באת
  await page.goto(`${BASE}/lookup`, { waitUntil: "networkidle" });
  await page.evaluate((woId) => window.__TSR_ROUTER__.navigate({ to: "/station/$woId", params: { woId }, search: { machineId: "" } }), w.id);
  // התחנה טענה את הפקע (עד אז היעד שלה הוא בחירת התחנה)
  const loaded = () => page.locator("h1", { hasText: w.jobNo }).waitFor();
  await loaded();
  assert.equal(await back().locator("svg.lucide-chevron-right").count(), 1, "points right (back) in Hebrew");
  await back().click();
  await page.waitForURL(/\/lookup/, { timeout: 10_000 });
  // כניסה ישירה לתחנה (כתובת), ואחרי רענון — היעד הקבוע: התור שלה
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.reload({ waitUntil: "networkidle" });
  await loaded();
  await back().click();
  await page.waitForURL(/\/queue\/print/, { timeout: 10_000 });
  // מנהל מכירות בהצעת מחיר: היעד הקבוע (רצפת הייצור) לא בתפקיד שלו — חוזר למסך הבית, לא ל"לא בתפקיד שלך"
  try {
    await sql`update members set roles = 'sales' where user_id = 'dev-user'`;
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.goto(`${BASE}/quote`, { waitUntil: "networkidle" });
    await back().click();
    await page.waitForURL((url) => url.pathname === "/", { timeout: 10_000 });
    await page.getByLabel("מסך הבית לפי תפקיד").waitFor();
    assert.ok(!(await page.locator("body").innerText()).includes("המסך הזה לא בתפקיד שלך"));
  } finally {
    await sql`update members set roles = 'owner' where user_id = 'dev-user'`;
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("prepress station: no SETUP in the queue; no 'step instructions'; 'הוראות לפקע' opens on prepress's tab for reading (a tab per step, route stations only, in order); a DOT edit picked from the dies store is saved", async () => {
  const { page, sql } = app;
  const w = await job({ item: "PP-ALL", due: "2026-12-01", centers: ["prepress", "print", "die"], dot: "DOT 5566" });
  await sql`update orders o set center_traits = ${JSON.stringify({ die: { dot: "DOT 5566", knife: "40x50" }, print: { pantones: "P186" }, paper: { material: "בריסטול", sheetSize: "70/100" } })} from work_orders x where x.id = ${w.id} and o.id = x.order_id`;
  const [{ plant_id: plantId }] = await sql`select plant_id from work_orders where id = ${w.id}`;
  await sql`insert into dies (id, plant_id, dot, dot_key, status, location) values (${crypto.randomUUID()}, ${plantId}, 'DOT 7788', '7788', 'stock', 'מדף 1') on conflict do nothing`;
  // SETUP ישן שנשאר פתוח על שלב קדם־הדפוס — לא מוצג בתור
  const [{ id: preStep }] = await sql`select id from route_steps where work_order_id = ${w.id} and center_id = 'prepress'`;
  await sql`insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase) values (${crypto.randomUUID()}, ${plantId}, ${w.id}, ${preStep}, ${`${plantId}-pre`}, 'dev-user', 'setup')`;
  await page.goto(`${BASE}/queue/prepress`, { waitUntil: "networkidle" });
  await page.getByText(w.jobNo).first().waitFor();
  assert.ok(!/SETUP|בסטאפ/.test(await page.locator("main, body").first().innerText()), "no SETUP in the prepress queue");
  await sql`update runs set phase = 'cleared', finished_at = now() where step_id = ${preStep}`;
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  assert.equal(await page.getByRole("button", { name: "הוראות לשלב" }).count(), 0, "no 'step instructions' button");
  await page.getByRole("button", { name: "הוראות לפקע" }).click();
  // לשונית לכל שלב (בעלים 16.11, סקיצה ב׳): רק תחנות הניתוב, לפי הסדר; קדם־הדפוס (התחנה הנוכחית) פתוח לקריאה ומסומן
  const tabs = page.getByRole("tablist", { name: "שלבי הפקע" });
  const tab = (name) => tabs.getByRole("tab", { name: new RegExp(name) });
  await tabs.waitFor();
  const names = await tabs.getByRole("tab").evaluateAll((els) => els.map((e) => e.querySelectorAll("span")[1].textContent));
  assert.deepEqual(names, ["קדם דפוס", "הדפסה", "שטאנץ", "ממתין למשלוח"], "route stations only, in order — no paper");
  assert.equal(await tab("קדם דפוס").getAttribute("aria-selected"), "true");
  assert.match(await tab("קדם דפוס").innerText(), /התחנה שלך/);
  assert.match(await tab("שטאנץ").innerText(), /\+ אריזה/, "packing goes with the last station, since the route has none");
  const pre = page.getByRole("region", { name: "קדם דפוס", exact: true });
  await pre.getByRole("button", { name: "עריכה" }).waitFor();
  assert.equal(await pre.getByRole("button", { name: "שמירה" }).count(), 0, "opens for reading, not as a form");
  assert.equal(await page.getByRole("region", { name: "הדפסה", exact: true }).count(), 0, "one step at a time");
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/job-instructions-prepress.png` });
  const die = page.getByRole("region", { name: "שטאנץ", exact: true });
  let text = "";
  for (const name of ["הדפסה", "שטאנץ", "ממתין למשלוח"]) {
    await tab(name).click();
    await page.getByRole("region", { name, exact: true }).waitFor();
    text += await page.getByRole("tabpanel").innerText();
    if (name === "שטאנץ") await page.getByRole("region", { name: "אריזה", exact: true }).waitFor();
  }
  // הערך באריח גדול
  await tab("הדפסה").click();
  const big = await page.getByRole("region", { name: "הדפסה", exact: true }).locator("dd", { hasText: "P186" }).evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
  assert.ok(big >= 18, `the value is big (${big}px)`);
  await tab("שטאנץ").click();
  for (const v of ["5566", "40x50", "P186"]) assert.ok(text.includes(v), v);
  assert.ok(!text.includes("DOT 5566"), "the die number as it is — no DOT added");
  assert.ok(!text.includes("בריסטול"), "paper is not in the route — not shown");
  // עריכת ה־DOT מקדם־הדפוס — בחירה ממחסן המבלטים
  await die.getByRole("button", { name: "עריכה" }).click();
  // 5566 בלי רשומה במחסן: השדה מציע חיפוש
  await die.getByRole("textbox", { name: "DOT" }).fill("7788");
  await die.getByRole("option", { name: /7788.*מדף 1/ }).click();
  await die.getByRole("button", { name: "שמירה" }).click();
  await page.getByText("הוראות שטאנץ נשמרו").first().waitFor();
  const saved = (await sql`select o.center_traits from orders o join work_orders x on x.order_id = o.id where x.id = ${w.id}`)[0];
  assert.equal(JSON.parse(saved.center_traits).die.dot, "7788", "the number as it is — no DOT added");
});

test("instructions on the print tablet (owner 18.11, 14696: \"מאוד מאוד קטן ולא ברור ... אם זה חוזר, לא חוזר, להגיד\"): bigger labels and values; yes is green, a repeat job blue, new plates orange", async () => {
  const { page, sql } = app;
  const w = await job({ item: "INSTR-BIG", due: "2026-12-01", centers: ["prepress", "print"] });
  await sql`update orders o set center_traits = ${JSON.stringify({ print: { process: "כן", varnish: "מבריק", note: "חוזר" }, prepress: { repeatPlates: "לא" } })} from work_orders x where x.id = ${w.id} and o.id = x.order_id`;
  await page.setViewportSize({ width: 1280, height: 800 });
  try {
    await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "הוראות לפקע" }).click();
    const tabs = page.getByRole("tablist", { name: "שלבי הפקע" });
    await tabs.getByRole("tab", { name: /הדפסה/ }).click();
    const print = page.getByRole("region", { name: "הדפסה", exact: true });
    await print.waitFor();
    const size = (loc) => loc.evaluate((el) => parseFloat(getComputedStyle(el).fontSize));
    const proc = print.locator("div", { has: page.locator("dt", { hasText: "פרוצס" }) }).last();
    assert.ok((await size(proc.locator("dt"))) >= 16, "the field name is readable from the press");
    assert.ok((await size(proc.locator("dd"))) >= 22, "the value is big");
    assert.equal(await proc.getAttribute("data-tone"), "yes", "yes is marked");
    assert.equal(await print.locator("div", { has: page.locator("dt", { hasText: "לכה" }) }).last().getAttribute("data-tone"), null, "a plain value stays plain");
    await print.locator('[data-tone="repeat"]', { hasText: "חוזר" }).waitFor();
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/instr-print-tablet.png` });
    await tabs.getByRole("tab", { name: /קדם דפוס/ }).click();
    const plates = page.getByRole("region", { name: "קדם דפוס", exact: true }).locator("div", { has: page.locator("dt", { hasText: "לוחות חוזרים" }) }).last();
    assert.equal(await plates.getAttribute("data-tone"), "new", "'no' on a repeat field is shown — new plates");
    assert.match(await plates.locator("dd").innerText(), /חדש/);
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("customer label (owner 9.11): the title and quantity are big and nothing leaves the label, whatever the template holds", async () => {
  const { page, sql } = app;
  const w = await job({ item: "BIG-LABEL", due: "2026-12-01", centers: ["glue", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const machine = (await sql`select id from machines where plant_id = ${plantId} and center_id = 'glue' limit 1`)[0].id;
  await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
  await app.call(API, "startSetup", { woId: w.id, machineId: machine });
  await app.call(API, "startRun", w.id);
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "תווית מיכל" }).click();
  await page.getByRole("button", { name: /תווית לפי בקשת הלקוח/ }).click();
  const dlg = page.getByRole("dialog", { name: "תווית לפי בקשת הלקוח" });
  await dlg.waitFor();
  const label = dlg.locator(".box-label");
  const measure = () => label.evaluate((el) => {
    const box = el.getBoundingClientRect();
    const title = el.querySelector("[data-label-title]");
    const qty = el.querySelector("[data-label-qty]");
    const parts = [...el.children[1].children].map((c) => c.getBoundingClientRect());
    return {
      titlePt: parseFloat(title.style.fontSize),
      qtyPt: parseFloat(qty.style.fontSize),
      clipped: (() => { const r = document.createRange(); r.selectNodeContents(title); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size > 2; })(),
      out: parts.some((r) => r.bottom > box.bottom + 0.5 || r.left < box.left - 0.5 || r.right > box.right + 0.5),
    };
  });
  const titleField = dlg.getByLabel("כותרת (גדולה)");
  await titleField.fill("אריזות ביו 1 חום");
  await dlg.locator("[data-label-title]").getByText("אריזות ביו 1 חום").waitFor();
  const owner = await measure();
  assert.ok(owner.titlePt >= 38 && owner.qtyPt >= 28, JSON.stringify(owner));
  if (process.env.E2E_SHOTS) await label.screenshot({ path: `${process.env.E2E_SHOTS}/label-big-title.png` });
  assert.deepEqual([owner.clipped, owner.out], [false, false], "the owner's label fits");
  for (const title of ["PACKAGING WIDGETS LIMITED 12", "אריזות ביו מתכלות חום טבעי לשוק הצפון", "WWWWWWWWWW"]) {
    await titleField.fill(title);
    await dlg.locator("[data-label-title]").getByText(title).waitFor();
    const m = await measure();
    assert.equal(m.out, false, title);
    assert.ok(m.titlePt >= 19, "a long title stays at the old size, cut after two lines as before");
  }
  await titleField.fill("אריזות ביו 1 חום");
  await dlg.getByLabel("שורה 1").fill("For shop 7");
  await dlg.getByText("מספר ברקוד של הלקוח", { exact: true }).click();
  await dlg.getByLabel("מספר ברקוד (המערכת מציירת אותו)").fill("400638133393");
  await dlg.getByText("יצויר EAN-13: 4006381333931").waitFor();
  assert.deepEqual(await measure().then((m) => [m.clipped, m.out]), [false, false], "with a line and the customer's barcode");
  await page.setViewportSize({ width: 1280, height: 720 });
});

test("a page in a holder narrower than the page, in Hebrew, is photographed off screen at full width (owner 9.11, 190943/1/1/1): nothing depends on the phone's width", async () => {
  const { page } = app;
  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  const result = await page.evaluate(async () => {
    const { sheetsToPng } = await import("/src/lib/mes/page-raster.ts");
    const holder = document.createElement("div");
    holder.dir = "rtl";
    holder.setAttribute("style", "width:314px;max-height:200px;overflow:auto;padding:8px;border:1px solid #000");
    holder.innerHTML = '<div class="test-narrow" style="position:relative;width:210mm;height:297mm;background:#fff"><div style="position:absolute;right:0;top:0;bottom:0;width:10mm;background:#000"></div></div>';
    document.body.append(holder);
    const before = holder.getAttribute("style");
    const sheet = holder.firstElementChild;
    const margins = [];
    const sample = setInterval(() => margins.push(sheet.getBoundingClientRect().left), 2);
    const insideDialog = sheet.parentElement.clientWidth;
    const [url] = await sheetsToPng(holder, ".test-narrow", 200);
    clearInterval(sample);
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    const g = canvas.getContext("2d");
    g.drawImage(img, 0, 0);
    const out = { insideDialog, offScreen: margins.some((x) => x < -50000), right: g.getImageData(img.width - 20, 100, 1, 1).data[0], restored: holder.getAttribute("style") === before };
    holder.remove();
    return out;
  });
  assert.ok(result.insideDialog < 400, "the page is wider than its holder");
  assert.equal(result.offScreen, true, "taken off screen at the width of a page");
  assert.equal(result.right, 0, "the right edge of the page is on the image");
  assert.equal(result.restored, true, "the holder goes back");
});

test("a page or label wider than a phone's window prints whole (owner 9.11, 192893/1/2): margins the browser reports for it don't move the image", async () => {
  const { page } = app;
  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  const result = await page.evaluate(async () => {
    const { sheetsToPng } = await import("/src/lib/mes/page-raster.ts");
    const { labelToRaster } = await import("/src/lib/mes/label-raster.ts");
    const make = (cls, width, height) => {
      const holder = document.createElement("div");
      holder.innerHTML = `<div class="${cls}" style="position:relative;width:${width};height:${height};margin-left:-480px;background:#fff"><div style="position:absolute;right:0;top:0;bottom:0;width:10mm;background:#000"></div></div>`;
      document.body.append(holder);
      return holder;
    };
    const a4 = make("test-a4", "210mm", "297mm");
    const [url] = await sheetsToPng(a4, ".test-a4", 200);
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = img.width;
    canvas.height = img.height;
    const g = canvas.getContext("2d");
    g.drawImage(img, 0, 0);
    const pageRight = g.getImageData(img.width - 20, 100, 1, 1).data[0];
    const label = make("test-label", "120mm", "62mm");
    const raster = await labelToRaster(label.firstElementChild, true);
    const firstRow = atob(raster.lines).slice(0, 90);
    a4.remove();
    label.remove();
    return { pageRight, labelDots: [...firstRow].filter((c) => c.charCodeAt(0) !== 0).length };
  });
  assert.equal(result.pageRight, 0, "the right edge of the page is on the image");
  assert.ok(result.labelDots > 0, "the right edge of the label is on the raster");
});

test("a phone in dark mode doesn't print black signs (owner 11.11): a capture the browser darkened (dark paper, light ink) flips back before printing — A4 pages, signs and labels; a normal one, even with a mostly black part, stays as it is", async () => {
  const { page } = app;
  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  const result = await page.evaluate(async () => {
    const { sheetsToPng } = await import("/src/lib/mes/page-raster.ts");
    const { labelsToRaster } = await import("/src/lib/mes/label-raster.ts");
    // מה שהדפדפן הכהה מוסר לצילום: נייר כהה ודיו בהיר (Samsung Internet מכהה כל אתר בכוח)
    const paper = (dark) => (dark ? "background:#121212;color:#f0f0f0" : "background:#fff;color:#000");
    const make = (html) => {
      const holder = document.createElement("div");
      holder.innerHTML = html;
      document.body.append(holder);
      return holder;
    };
    const pixel = async (url, x, y) => {
      const img = new Image();
      img.src = url;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const g = c.getContext("2d");
      g.drawImage(img, 0, 0);
      return g.getImageData(x < 0 ? img.width + x : x, y, 1, 1).data[0];
    };
    // הנייר בשכבה פנימית: לשורש הצילום html-to-image נותן רקע לבן משלו (backgroundColor)
    const a4 = (dark) => make(`<div class="test-dark-a4" style="width:210mm;height:297mm"><div style="height:100%;${paper(dark)}"><div style="width:40mm;height:40mm;background:${dark ? "#f0f0f0" : "#000"}"></div></div></div>`);
    const out = {};
    for (const dark of [true, false]) {
      const holder = a4(dark);
      const [url] = await sheetsToPng(holder, ".test-dark-a4", 100);
      out[dark ? "page" : "plainPage"] = { paper: await pixel(url, -40, 600), ink: await pixel(url, -20, 20) };
      holder.remove();
    }
    // שתי תוויות שנבדלות רק בחלק המשתנה (data-vary): השנייה מצוירת מהראשונה + החלק שלה
    const labels = (dark, vary) =>
      make(`<div class="test-dark-labels">${["1", "2"].map((n) => `<div class="test-dark-label" style="width:120mm;height:62mm;position:relative"><div style="position:absolute;inset:0;${paper(dark)}"><b style="font-size:30px">שלט</b><i style="position:absolute;right:5mm;bottom:5mm;width:40mm;height:15mm;background:${dark ? "#f0f0f0" : "#000"}"></i></div><span data-vary style="position:absolute;left:5mm;top:5mm;font:bold 90px Arial;color:${dark ? "#f0f0f0" : "#000"}">${vary(n)}</span></div>`).join("")}</div>`);
    const dots = (page) => {
      const bin = atob(page.lines);
      let n = 0;
      for (let i = 0; i < bin.length; i++) for (let b = bin.charCodeAt(i); b; b &= b - 1) n++;
      return n / (page.rows * 696);
    };
    for (const [key, dark, vary] of [
      ["labels", true, (n) => (n === "1" ? "88" : "11")],
      ["plainLabels", false, (n) => (n === "1" ? "88" : "11")],
    ]) {
      const holder = labels(dark, vary);
      const pages = await labelsToRaster(holder, ".test-dark-label", true);
      out[key] = pages.map(dots);
      holder.remove();
    }
    return out;
  });
  assert.ok(result.page.paper >= 230, `the darkened page comes out white (${result.page.paper})`);
  assert.ok(result.page.ink <= 25, `and its light ink comes out black (${result.page.ink})`);
  assert.equal(result.plainPage.paper, 255, "a normal page stays white");
  assert.equal(result.plainPage.ink, 0, "with its black block");
  for (const [i, share] of result.labels.entries()) assert.ok(share < 0.3, `darkened label ${i + 1} prints mostly blank, not black (${share.toFixed(2)})`);
  for (const [i, share] of result.plainLabels.entries()) assert.ok(share > 0 && share < 0.3, `normal label ${i + 1} prints as it is (${share.toFixed(2)})`);
  // השנייה נבנית מהראשונה + החלק שלה; בטלפון כהה כל אחת מצוירת שלמה — ושתיהן יוצאות כמו בטלפון רגיל
  for (const i of [0, 1]) assert.ok(Math.abs(result.labels[i] - result.plainLabels[i]) < 0.005, `darkened label ${i + 1} prints like a normal one (${result.labels.map((x) => x.toFixed(4))} · normal ${result.plainLabels.map((x) => x.toFixed(4))})`);
});

test("job instructions at a station (owner 9.11): 'edit' on another step works while the current station is open for editing; only unsaved changes stop it, with the reason", async () => {
  const { page } = app;
  const w = await job({ item: "EDIT-OTHER", due: "2026-12-01", centers: ["print", "die"], dot: "DOT 6677" });
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "הוראות לפקע" }).click();
  const print = page.getByRole("region", { name: "הדפסה", exact: true });
  const die = page.getByRole("region", { name: "שטאנץ", exact: true });
  const tab = (name) => page.getByRole("tab", { name: new RegExp(name) });
  // לשוניות (בעלים 16.11, סקיצה ב׳): התחנה פתוחה לקריאה, "עריכה" פותחת את הטופס
  await print.getByRole("button", { name: "עריכה" }).click();
  await print.getByRole("button", { name: "שמירה" }).waitFor();
  await tab("שטאנץ").click();
  await die.getByRole("button", { name: "עריכה" }).click({ timeout: 5000 });
  await die.getByRole("button", { name: "שמירה" }).waitFor();
  await tab("הדפסה").click();
  assert.equal(await print.getByRole("button", { name: "שמירה" }).count(), 0, "the edit moved to the step that was pressed");
  await tab("שטאנץ").click();
  await die.getByRole("textbox", { name: "מידה סכין" }).fill("33x44");
  await tab("הדפסה").click();
  await print.getByRole("button", { name: "עריכה" }).click();
  await print.getByRole("alert").getByText("יש שינויים שלא נשמרו בשטאנץ").waitFor();
  await tab("שטאנץ").click();
  assert.equal(await die.getByRole("textbox", { name: "מידה סכין" }).inputValue(), "33x44", "what was typed stays");
  await die.getByRole("button", { name: "ביטול" }).click();
  await tab("הדפסה").click();
  assert.equal(await print.getByRole("alert").count(), 0, "the reason goes with the changes");
  await print.getByRole("button", { name: "עריכה" }).click();
  await print.getByRole("button", { name: "שמירה" }).waitFor();
});

test("job instructions (owner 9.11, 190766): a Pantone that isn't in the ink store is added from the field and lands in it", async () => {
  const { page, sql } = app;
  const w = await job({ item: "INK-ADD", due: "2026-12-01", centers: ["print", "die"] });
  const code = String(7000 + Math.floor(Math.random() * 2900));
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "הוראות לפקע" }).click();
  const print = page.getByRole("region", { name: "הדפסה", exact: true });
  await print.getByRole("button", { name: "עריכה" }).click();
  await print.getByRole("textbox", { name: "פנטונים" }).fill(`P${code}`);
  await print.getByText("לא נמצא במחסן").waitFor();
  await print.getByRole("button", { name: `הוספת ${code} למחסן הצבעים` }).click();
  await print.locator("span.rounded-full", { hasText: code }).first().waitFor();
  assert.equal(await print.getByText("לא במחסן").count(), 0, "it's in the store now");
  const rows = await sql`select code from pantones where code = ${code}`;
  assert.equal(rows.length, 1);
});

test("our formula (owner 9.11, 186669): entered by weight it is saved as percent; back to percent shows the same mix", async () => {
  const { page, sql } = app;
  const w = await job({ item: "INK-WEIGHT", due: "2026-12-01", centers: ["print", "die"] });
  const code = String(5000 + Math.floor(Math.random() * 1900));
  await sql`update orders set center_traits = ${JSON.stringify({ print: { pantones: `P${code}` } })} where id = (select order_id from work_orders where id = ${w.id})`;
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "הקלדה" }).last().click();
  const dialog = page.getByRole("dialog", { name: `פורמולה שלנו · פנטון ${code}` });
  await dialog.getByRole("button", { name: "משקל", exact: true }).click();
  await dialog.getByLabel("בסיס 1", { exact: true }).fill("Yellow");
  await dialog.getByLabel("משקל בסיס 1").fill("300");
  assert.equal(await dialog.getByRole("button", { name: /אישור/ }).isEnabled(), true, "one base by weight is already whole");
  await dialog.getByRole("button", { name: "+ בסיס" }).click();
  await dialog.getByLabel("בסיס 2", { exact: true }).fill("Green");
  assert.equal(await dialog.getByRole("button", { name: /אישור/ }).isEnabled(), false, "a row with no weight");
  await dialog.getByLabel("משקל בסיס 2").fill("100");
  await dialog.getByText("75%").waitFor();
  await dialog.getByRole("button", { name: "אחוזים", exact: true }).click();
  assert.equal(await dialog.getByLabel("אחוז 1", { exact: true }).inputValue(), "75");
  await dialog.getByRole("button", { name: "משקל", exact: true }).click();
  await dialog.getByRole("button", { name: /אישור/ }).click();
  await dialog.waitFor({ state: "detached" });
  const [row] = await sql`select ours from pantones where code = ${code}`;
  assert.deepEqual(JSON.parse(row.ours), [{ base: "Yellow", pct: 75 }, { base: "Green", pct: 25 }]);
});

test("a code file remembered as missing (owner 9.11, stuck on loading the floor): the page refreshes it and reloads, once", async () => {
  const { page } = app;
  let calls = 0;
  let good = false;
  const handler = (route) => {
    calls++;
    if (good) return route.fulfill({ status: 200, contentType: "text/javascript", body: "window.__probe = 1;" });
    good = calls >= 1;
    return route.fulfill({ status: 404, body: "" });
  };
  await page.route("**/assets/heal-probe.js", handler);
  try {
    await page.goto(`${BASE}/login`, { waitUntil: "networkidle" });
    await page.evaluate(() => sessionStorage.removeItem("gf-asset-heal"));
    const add = () => page.evaluate(() => {
      const s = document.createElement("script");
      s.type = "module";
      s.src = "/assets/heal-probe.js";
      document.head.append(s);
    });
    const reloaded = page.waitForEvent("load", { timeout: 15000 });
    await add();
    await reloaded;
    assert.equal(calls, 2, "asked for it again past the browser's copy");
    // עדיין נכשל: לא נכנסים ללולאת טעינות
    good = false;
    let again = 0;
    page.on("load", () => again++);
    await add();
    await page.waitForTimeout(2500);
    assert.equal(again, 0, "once a minute");
  } finally {
    await page.unroute("**/assets/heal-probe.js", handler);
  }
});

test("job instructions, die step (owner 10.11, 193274): Enter on a number that isn't in the die store adds it to the store with its place, and to the job", async () => {
  const { page, sql } = app;
  const w = await job({ item: "DIE-ENTER", due: "2026-12-01", centers: ["print", "die"] });
  const dot = String(800000 + Math.floor(Math.random() * 99999));
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "הוראות לפקע" }).click();
  const die = page.getByRole("region", { name: "שטאנץ", exact: true });
  await page.getByRole("tab", { name: /שטאנץ/ }).click();
  await die.getByRole("button", { name: "עריכה" }).click();
  const search = die.getByRole("textbox", { name: "DOT", exact: true });
  await search.fill(`DOT${dot}`);
  await die.getByText("לא נמצא במחסן · Enter קולט מבלט חדש למחסן").waitFor();
  await search.press("Enter");
  const place = die.getByRole("textbox", { name: "מיקום במחסן" });
  await place.waitFor();
  assert.equal(await place.evaluate((el) => el === document.activeElement), true, "the cursor waits in the place");
  await place.fill("מדף 7");
  await place.press("Enter");
  await die.locator("span.rounded-full", { hasText: dot }).waitFor();
  assert.equal(await die.getByText("לא במחסן").count(), 0, "it's in the store now");
  assert.equal(await die.getByRole("textbox", { name: "מיקום המבלט" }).inputValue(), "מדף 7", "the job's place too");
  const [row] = await sql`select status, location from dies where dot_key = ${dot}`;
  assert.deepEqual([row.status, row.location], ["stock", "מדף 7"]);
  await die.getByRole("button", { name: "שמירה" }).click();
  await die.getByRole("button", { name: "עריכה" }).waitFor();
  const [saved] = await sql`select o.center_traits from orders o join work_orders w on w.order_id = o.id where w.id = ${w.id}`;
  assert.equal(JSON.parse(saved.center_traits).die.dot, dot);
});

test("job instructions, die step (owner 10.11): the + opens a new die with its number and place", async () => {
  const { page, sql } = app;
  const w = await job({ item: "DIE-PLUS", due: "2026-12-01", centers: ["print", "die"] });
  const dot = String(700000 + Math.floor(Math.random() * 99999));
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "הוראות לפקע" }).click();
  const die = page.getByRole("region", { name: "שטאנץ", exact: true });
  await page.getByRole("tab", { name: /שטאנץ/ }).click();
  await die.getByRole("button", { name: "עריכה" }).click();
  await die.getByRole("button", { name: "מבלט חדש למחסן" }).click();
  const box = die.getByRole("group", { name: "מבלט חדש למחסן" });
  await box.getByRole("textbox", { name: "מספר המבלט" }).fill(dot);
  await box.getByRole("textbox", { name: "מיקום במחסן" }).fill("ארון 9");
  await box.getByRole("button", { name: "קליטה למחסן" }).click();
  await die.locator("span.rounded-full", { hasText: dot }).waitFor();
  const [row] = await sql`select status, location from dies where dot_key = ${dot}`;
  assert.deepEqual([row.status, row.location], ["stock", "ארון 9"]);
});

test("a die with no place at the last station (owner 10.11): 'new pallet' asks for the place first, with no way to skip it", async () => {
  const { page, sql } = app;
  const dot = String(600000 + Math.floor(Math.random() * 99999));
  const w = await job({ item: "PLACE-LAST", due: "2026-12-01", centers: ["glue", "ship"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  await sql`update orders set center_traits = ${JSON.stringify({ die: { dot } })} where id = (select order_id from work_orders where id = ${w.id})`;
  const machine = (await sql`select id from machines where plant_id = ${plantId} and center_id = 'glue' limit 1`)[0].id;
  await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
  await app.call(API, "startSetup", { woId: w.id, machineId: machine });
  await app.call(API, "startRun", w.id);
  try {
    await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "משטח חדש", exact: false }).first().click();
    const ask = page.getByRole("dialog", { name: new RegExp(dot) });
    await ask.waitFor();
    assert.equal(await ask.getByRole("button", { name: /אחר כך/ }).count(), 0, "no skipping");
    await ask.locator("input").first().fill("מדף 4");
    await ask.getByRole("button", { name: /שמירה|שמור/ }).first().click();
    await ask.waitFor({ state: "detached" });
    const [row] = await sql`select location from dies where dot_key = ${dot}`;
    assert.equal(row.location, "מדף 4");
  } finally {
    await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
  }
});

test("restoring a shipping sign (owner 10.11, 184626): the sign shows the running shipping number, the job number stays", async () => {
  const { page, sql } = app;
  const w = await job({ item: "SHIP-NO", due: "2026-12-01", centers: ["pack", "ship"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const machine = (await sql`select id from machines where plant_id = ${plantId} and center_id = 'pack' limit 1`)[0].id;
  await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
  await app.call(API, "startSetup", { woId: w.id, machineId: machine });
  await app.call(API, "startRun", w.id);
  const PALLET = "/src/lib/mes/pallet-api.ts";
  await app.call(PALLET, "createPallet", { woId: w.id, qty: 100, print: false });
  // משטח של פקע אחרת מאותה משפחה: 2 בסדר המשלוח, ו־1 בתוך התת־פקע
  await sql`update pallets set ship_no = 2, pallet_no = '1' where source_wo_id = ${w.id}`;
  try {
    await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /שחזור שלט/ }).click();
    const sign = page.locator(".pallet-sign, .pallet-sign-page").first();
    await sign.waitFor();
    const text = (await sign.innerText()).replace(/\s+/g, " ");
    assert.match(text, /משטח 2|2 משטח/, text.slice(0, 120));
    assert.match(text, new RegExp(w.jobNo), "the job number");
  } finally {
    await sql`delete from runs where machine_id = ${machine} and phase in ('setup', 'run')`;
  }
});

test("combination pallets at the die merge from the station, the sign is a choice, and a missing DOT shows up front (owner 10.11)", async () => {
  const { page, sql } = app;
  const n = Math.floor(Math.random() * 99999);
  const order = async (item, qty) => (await app.call(API, "createOrder", { jobNo: `C${n}${item}`, orderNo: `PO-${n}${item}`, customer: "לקוח איחוד", itemCode: `${item}-${n}`, description: item, qty, gross: qty, dueDate: "2026-12-01" })).id;
  const a = await order("A", 1000);
  const b = await order("B", 500);
  const combo = await app.call(API, "mergeOrders", { name: "קומבו", parts: [{ orderId: a, qty: 1000, ups: 2 }, { orderId: b, qty: 500, ups: 1 }] });
  const detail = await app.call(API, "getWo", combo.id);
  await app.call(API, "saveRoute", { woId: combo.id, centers: ["print", "die"], parts: detail.parts.map((p) => ({ id: p.id, after: ["glue"] })) });
  await app.call(API, "releaseWork", [combo.id]);
  const plantId = (await sql`select plant_id from work_orders where id = ${combo.id}`)[0].plant_id;
  const printer = (await sql`select id from machines where plant_id = ${plantId} and center_id = 'print' limit 1`)[0].id;
  await sql`delete from runs where machine_id = ${printer} and phase in ('setup', 'run')`;
  await app.call(API, "startSetup", { woId: combo.id, machineId: printer });
  await app.call(API, "startRun", combo.id);
  const PALLET = "/src/lib/mes/pallet-api.ts";
  const one = await app.call(PALLET, "createPallet", { woId: combo.id, qty: 200, print: false });
  await app.call(PALLET, "createPallet", { woId: combo.id, qty: 200, print: false });
  const t = (await sql`select id from work_orders where wo_no = ${one.destWoNo}`)[0].id;
  try {
    await page.goto(`${BASE}/station/${t}`, { waitUntil: "networkidle" });
    await page.getByRole("alert").filter({ hasText: "לפקע אין DOT" }).waitFor();
    await page.getByRole("button", { name: /איחוד משטח/ }).first().click();
    const dialog = page.getByRole("dialog", { name: "איחוד משטח" });
    await dialog.locator("input[type=checkbox]").first().check();
    await dialog.getByRole("button", { name: /400/ }).click();
    const ask = page.getByText("המשטח עכשיו 400. להדפיס שלט חדש?");
    await ask.waitFor();
    await page.getByRole("button", { name: "בלי שלט" }).click();
    await ask.waitFor({ state: "detached" });
    const [row] = await sql`select qty from work_orders where id = ${t}`;
    assert.equal(Number(row.qty), 400);
    const signs = await sql`select count(*)::int as n from pallets where source_wo_id = ${t} and kind = 'job'`;
    assert.equal(Number(signs[0].n), 0, "no sign when the worker said no");
  } finally {
    await sql`delete from runs where machine_id = ${printer} and phase in ('setup', 'run')`;
  }
});

test("an open screen takes a new version at the next screen change, once (owner 9.11: an iPhone printed from old code hours after the fix)", async () => {
  const state = await app.page.context().storageState();
  const ctx = await app.page.context().browser().newContext({ storageState: state, viewport: { width: 1280, height: 900 } });
  const tab = await ctx.newPage();
  await tab.addInitScript(() => {
    window.__gfBuildId = "old-build";
  });
  let asked = 0;
  await tab.route("**/version.json", (route) => {
    asked++;
    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ id: "new-build" }) });
  });
  try {
    const w = await job({ item: `NEW-VERSION-${Date.now()}`, due: "2026-12-01", centers: ["print", "die"] });
    await tab.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
    for (let i = 0; i < 40 && !asked; i++) await tab.waitForTimeout(250);
    assert.ok(asked >= 1, "asked the static file");
    await tab.waitForTimeout(300);
    await tab.evaluate(() => {
      window.__sameDocument = true;
    });
    await tab.getByRole("link", { name: "מסך תחנה" }).first().click();
    await tab.waitForFunction(() => !window.__sameDocument, undefined, { timeout: 20000 });
    await tab.waitForLoadState("networkidle");
    assert.match(tab.url(), /\/station\//, "went where the link pointed");
    // אותה גרסה עדיין "חדשה" (פער בין שרתים): באותה לשונית לא טוענים שוב
    await tab.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
    await tab.waitForTimeout(1500);
    await tab.evaluate(() => {
      window.__sameDocument = true;
    });
    await tab.getByRole("link", { name: "מסך תחנה" }).first().click();
    await tab.waitForURL(/\/station\//);
    await tab.waitForTimeout(1000);
    assert.equal(await tab.evaluate(() => window.__sameDocument), true, "no reload loop");
  } finally {
    await ctx.close();
  }
});

test("tasks: create from the screen, move on the board, list, timeline with a dependency, the bell — and a rule makes a task when a job enters a station", async () => {
  const { page, sql } = app;
  const plus = (n) => {
    const d = new Date();
    d.setDate(d.getDate() + n);
    return d.toISOString().slice(0, 10);
  };
  const w = await job({ item: "TASK-1", due: "2026-12-01", centers: ["die", "glue"] });
  const first = await app.call(API, "saveTask", { title: "לבדוק קרטונים", assigneeRole: "production", startDate: plus(0), dueDate: plus(2), priority: "high", remindDaysBefore: 5 });
  await app.call(API, "saveTask", { title: "להזמין גלופות", assigneeRole: "center:prepress", startDate: plus(3), dueDate: plus(5), dependsOn: first.id });
  await app.call(API, "saveTaskRule", { centerId: "die", title: "פקע {wo} בשטאנץ — לבדוק מבלט", assigneeRole: "production", dueWorkdays: 1, remindDaysBefore: 0 });
  // לוח: הכלל יצר משימה לפקע שבשטאנץ
  await page.goto(`${BASE}/tasks?tab=board`, { waitUntil: "networkidle" });
  const todo = page.getByRole("region", { name: "לביצוע" });
  await todo.getByRole("article", { name: `פקע ${w.jobNo} בשטאנץ — לבדוק מבלט` }).waitFor();
  // הזזה בלוח: לביצוע ← בעבודה
  await todo.getByRole("article", { name: "לבדוק קרטונים" }).getByRole("combobox").selectOption("doing");
  await page.getByRole("region", { name: "בעבודה" }).getByRole("article", { name: "לבדוק קרטונים" }).waitFor();
  let status = "";
  for (let i = 0; i < 40 && status !== "doing"; i++) {
    status = (await sql`select status from tasks where id = ${first.id}`)[0].status;
    if (status !== "doing") await page.waitForTimeout(250);
  }
  assert.equal(status, "doing", "saved");
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/tasks-board.png`, fullPage: true });
  // משימה חדשה מהמסך
  await page.getByRole("button", { name: "משימה חדשה" }).click();
  const dlg = page.getByRole("dialog", { name: "משימה חדשה" });
  await dlg.getByLabel("כותרת").fill("לתאם משלוח");
  await dlg.getByLabel("אחראי").selectOption("admin");
  await dlg.getByLabel("יעד", { exact: true }).fill(plus(4));
  await dlg.getByRole("button", { name: "יצירת משימה" }).click();
  await page.getByRole("article", { name: "לתאם משלוח" }).waitFor();
  // רשימה
  await page.getByRole("button", { name: "רשימה" }).click();
  await page.getByRole("cell", { name: "לתאם משלוח" }).waitFor();
  // ציר זמן: קו התלות
  await page.getByRole("button", { name: "ציר זמן" }).click();
  await page.getByRole("button", { name: /להזמין גלופות/ }).waitFor();
  assert.ok((await page.locator("svg path[stroke-dasharray]").count()) >= 1, "dependency line");
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/tasks-timeline.png`, fullPage: true });
  // הפעמון: תזכורת (עד 5 ימי עבודה לפני היעד)
  await page.goto(`${BASE}/tasks?tab=mine`, { waitUntil: "networkidle" });
  await page.getByRole("link", { name: /תזכורות משימה/ }).waitFor();
  // הגאנט: תג משימות על הפקע
  await page.goto(`${BASE}/gantt`, { waitUntil: "networkidle" });
  await page.locator(`[title*="משימות פתוחות"]`).first().waitFor();
});

test("delivery risk: late and stuck in separate columns, one cause per row, filter 'stuck', the mail button counts only what it will send, product kind set only by a click", async () => {
  const { page, sql } = app;
  // תקועה: ההדפסה הסתיימה לפני שבועיים, מאז אין תנועה בשטאנץ; אספקה שעברה
  const stuck = await job({ item: "RISK-S", due: "2026-12-01", centers: ["print", "die"] });
  await sql`update work_orders set created_at = now() - interval '60 days', due_date = null where id = ${stuck.id}`;
  // אספקה לפני 30 יום: אחרי הפתיחה (לפני 60 יום), ובתוך 60 הימים שהלוח מציג. תאריך קבוע פג ב־31.10 והשורה נהייתה "נפתחה אחרי האספקה"
  await sql`update orders set due_date = current_date - 30, original_due_date = current_date - 30 where id = (select order_id from work_orders where id = ${stuck.id})`;
  await sql`update movements set created_at = now() - interval '20 days' where work_order_id = ${stuck.id}`;
  const printStep = (await sql`select id from route_steps where work_order_id = ${stuck.id} and center_id = 'print'`)[0].id;
  const [plant] = await sql`select plant_id, (select id from "user" limit 1) as uid from work_orders where id = ${stuck.id}`;
  await sql`insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, started_at, finished_at)
            values (${crypto.randomUUID()}, ${plant.plant_id}, ${stuck.id}, ${printStep}, ${`${plant.plant_id}-kba`}, ${plant.uid}, 'done', 1000, now() - interval '15 days', now() - interval '14 days')`;
  await sql`update route_steps set status = case center_id when 'print' then 'done' when 'die' then 'active' else status end where work_order_id = ${stuck.id}`;
  // הזמנה קודמת של אותו מק״ט עם סוג מוצר — להצעה
  const older = await job({ item: "RISK-S", due: "2026-12-01", centers: ["print"] });
  await sql`update orders set spec = ${JSON.stringify({ productKind: "קופסה" })}, created_at = now() - interval '200 days' where id = (select order_id from work_orders where id = ${older.id})`;
  await sql`update work_orders set status = 'done' where id = ${older.id}`;
  // נפתחה היום, אספקה שעברה
  const late = await job({ item: "RISK-L", due: "2026-12-01", centers: ["print", "die"] });
  await sql`update work_orders set due_date = null where id = ${late.id}`;
  await sql`update orders set due_date = current_date - 30, original_due_date = current_date - 30 where id = (select order_id from work_orders where id = ${late.id})`;

  await page.goto(`${BASE}/brief`, { waitUntil: "networkidle" });
  const row = (no) => page.locator(`tr[data-wo="${no}"]`);
  await row(stuck.jobNo).waitFor();
  assert.match(await row(stuck.jobNo).innerText(), /תקועה \d+ ימי עבודה בשטאנץ בלי תנועה/);
  assert.match(await row(late.jobNo).innerText(), /נפתחה אחרי תאריך האספקה/);
  assert.doesNotMatch(await row(late.jobNo).innerText(), /פער/, "no estimate — no 'פער'");
  // סינון: תקועות — רק התקועה; כפתור המייל סופר רק אותה
  await page.getByRole("button", { name: /^תקועות/ }).click();
  await row(stuck.jobNo).waitFor();
  assert.equal(await row(late.jobNo).count(), 0);
  await page.getByRole("button", { name: /שליחת המסונן · 1/ }).waitFor();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/brief-stuck.png`, fullPage: true });
  // סוג מוצר: הצעה מאותו מק״ט, נקבע רק בלחיצה
  const spec = async () => JSON.parse((await sql`select spec from orders where id = (select order_id from work_orders where id = ${stuck.id})`)[0].spec).productKind ?? "";
  assert.equal(await spec(), "");
  await page.getByRole("button", { name: 'קבע "קופסה"' }).click();
  await page.getByText(`סוג מוצר "קופסה" נקבע לפקע ${stuck.jobNo}`).waitFor();
  assert.equal(await spec(), "קופסה");
});

test("stage fields window (owner 2.11: \"גרירה לסידור במקום חצים מעלה מטה\"): fields move by dragging the handle, also down past what fits in the window and with the keyboard; no up and down arrows; the saved order stays", async () => {
  const { page, sql } = app;
  const [{ plant_id: plantId }] = await sql`select plant_id from members where user_id = 'dev-user'`;
  await sql`delete from trait_fields where plant_id = ${plantId} and center_id = 'paper'`;
  const open = async () => {
    await page.goto(`${BASE}/manage`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "שלבים ומכונות", exact: true }).click();
    await page.locator("button[aria-expanded]", { hasText: "נייר" }).first().click();
    await page.getByRole("button", { name: "שדות מאפיינים" }).click();
    const dlg = page.getByRole("dialog", { name: "שדות מאפיינים · נייר" });
    await dlg.getByRole("article").first().waitFor();
    return dlg;
  };
  const labels = (dlg) => dlg.getByRole("article").evaluateAll((rows) => rows.map((r) => r.querySelector("input").value));
  const holdAt = async (el) => {
    await el.scrollIntoViewIfNeeded();
    const b = await el.boundingBox();
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
    await page.mouse.down();
    return b;
  };
  const size = page.viewportSize();
  await page.setViewportSize({ width: 1100, height: 560 });
  try {
    const dlg = await open();
    const before = await labels(dlg);
    assert.ok(before.length >= 4, "enough fields to reorder");
    assert.equal(await dlg.getByRole("button", { name: /^(למעלה|למטה):/ }).count(), 0, "no up and down arrows");
    const handle = (name) => dlg.getByRole("button", { name: `גרירת השדה ${name}` });

    // השני עולה למקום הראשון
    const top = await dlg.getByRole("article").first().boundingBox();
    const b = await holdAt(handle(before[1]));
    await page.mouse.move(b.x + b.width / 2, top.y + 2, { steps: 6 });
    await page.mouse.up();
    assert.deepEqual((await labels(dlg)).slice(0, 2), [before[1], before[0]]);

    // הראשון יורד עד הסוף: הרשימה גדולה מהחלון, אז היא נגללת כשמחזיקים ליד הקצה
    const list = dlg.locator("article").first().locator("..");
    assert.ok(await list.evaluate((el) => el.scrollHeight > el.clientHeight), "the list is longer than the window");
    const first = before[1];
    const c = await holdAt(handle(first));
    const edge = await list.boundingBox();
    await page.mouse.move(c.x + c.width / 2, edge.y + edge.height - 6, { steps: 6 });
    await page.waitForFunction((name) => [...document.querySelectorAll("[data-field]")].at(-1).querySelector("input").value === name, first);
    await page.mouse.up();
    assert.equal((await labels(dlg)).at(-1), first);

    // במקלדת: החץ על הידית מזיז שורה, והפוקוס נשאר עליה
    await handle(first).focus();
    await page.keyboard.press("ArrowUp");
    assert.equal((await labels(dlg)).at(-2), first);
    assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), `גרירת השדה ${first}`);

    const order = await labels(dlg);
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/trait-fields-drag.png` });
    await dlg.getByRole("button", { name: "שמירת השדות" }).click();
    await page.getByText("שדות המאפיינים של נייר נשמרו").waitFor();
    assert.deepEqual(await labels(await open()), order, "the order was saved");
  } finally {
    await page.setViewportSize(size);
    await sql`delete from trait_fields where plant_id = ${plantId} and center_id = 'paper'`;
  }
});

test("stage list (owner 2.11: \"כן, גם השלבים\"): stages move by dragging the handle, inside a column and to another one, with a gold line showing where they land and the page scrolling near its edge; also with the keyboard; no arrows; each move is saved at once", async () => {
  const { page, sql } = app;
  const [{ plant_id: plantId }] = await sql`select plant_id from members where user_id = 'dev-user'`;
  const saved = await sql`select id, col, position from plant_stages where plant_id = ${plantId}`;
  const column = (n) => page.locator(`[data-column="${n}"]`);
  const names = (n) => column(n).locator("[data-stage]").evaluateAll((rows) => rows.map((r) => r.dataset.stage));
  const inDb = async (n) => (await sql`select id from plant_stages where plant_id = ${plantId} and col = ${n} and active order by position`).map((r) => r.id);
  const grip = (id) => page.locator(`[data-stage="${id}"] [data-grip]`);
  const settled = async (text) => page.getByText(text).first().waitFor();
  const centerOf = async (el) => {
    const b = await el.boundingBox();
    return { x: b.x + b.width / 2, y: b.y + b.height / 2 };
  };
  const size = page.viewportSize();
  try {
    await page.goto(`${BASE}/manage?tab=stages`, { waitUntil: "networkidle" });
    await column(0).locator("[data-stage]").first().waitFor();
    assert.equal(await page.getByRole("button", { name: /^(הזזה למעלה|הזזה למטה|לעמודה)/ }).count(), 0, "no arrows");
    const [a, b] = await names(0);

    // בתוך העמודה: השני עולה לראש. באמצע הגרירה הכרטיס במקומו והקו הזהב מעל היעד
    const from = await centerOf(grip(b));
    const top = await column(0).locator("[data-stage]").first().boundingBox();
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    assert.equal(await page.locator("[data-landing]").count(), 0, "no line on press, before moving");
    await page.mouse.move(from.x, top.y + 4, { steps: 6 });
    assert.equal(await page.locator(`[data-stage="${a}"] [data-landing]`).count(), 1, "the gold line is on the target");
    assert.deepEqual((await names(0)).slice(0, 2), [a, b], "nothing moves before letting go");
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/stages-drag.png` });
    await page.mouse.up();
    await page.waitForFunction(([x, y]) => [...document.querySelectorAll('[data-column="0"] [data-stage]')].slice(0, 2).map((r) => r.dataset.stage).join() === [x, y].join(), [b, a]);
    await settled("הוזז");
    assert.deepEqual((await inDb(0)).slice(0, 2), [b, a], "saved");

    // לאותו מקום: שום דבר לא נשלח
    const stay = await centerOf(grip(b));
    await page.mouse.move(stay.x, stay.y);
    await page.mouse.down();
    await page.mouse.move(stay.x + 2, stay.y + 2);
    assert.equal(await page.locator("[data-landing]").count(), 0, "no line when nothing would change");
    await page.mouse.up();

    // לעמודה אחרת: לפני הכרטיס השני שם. הכרטיס שנגרר ממשיך להיגרר גם כשהעמודה מתחלפת
    const [c, d] = await names(1);
    const start = await centerOf(grip(a));
    const onto = await column(1).locator(`[data-stage="${d}"]`).boundingBox();
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(onto.x + onto.width / 2, onto.y + 2, { steps: 8 });
    await page.mouse.up();
    await settled("עבר לעמודה אמצעית");
    assert.deepEqual((await inDb(1)).slice(0, 3), [c, a, d], "saved in the other column");
    assert.ok(!(await inDb(0)).includes(a), "gone from the first column");
    await page.reload({ waitUntil: "networkidle" });
    await column(1).locator("[data-stage]").first().waitFor();
    assert.deepEqual((await names(1)).slice(0, 3), [c, a, d], "still there after a reload");

    // מקלדת: למעלה, ושמאלה לעמודה הסמוכה. הפוקוס נשאר על הידית
    await grip(a).focus();
    await page.keyboard.press("ArrowUp");
    await page.waitForFunction(([x]) => document.querySelector('[data-column="1"] [data-stage]').dataset.stage === x, [a]);
    // נשמר (בזמן השמירה מקש נוסף לא עושה כלום), והפוקוס נשאר על הידית
    await settled("הוזז");
    await page.waitForFunction(([x]) => document.activeElement?.closest("[data-stage]")?.dataset.stage === x, [a]);
    await page.keyboard.press("ArrowLeft");
    await page.waitForFunction(([x]) => [...document.querySelectorAll('[data-column="2"] [data-stage]')].at(-1)?.dataset.stage === x, [a]);
    await settled("עבר לעמודה שמאלית");
    assert.equal((await inDb(2)).at(-1), a);
    await page.waitForFunction(([x]) => document.activeElement?.closest("[data-stage]")?.dataset.stage === x, [a]);

    // עמודות אחת מתחת לשנייה וחלון נמוך: החזקה ליד הקצה גוללת עד העמודה האחרונה
    await page.setViewportSize({ width: 820, height: 500 });
    await page.goto(`${BASE}/manage?tab=stages`, { waitUntil: "networkidle" });
    await column(0).locator("[data-stage]").first().waitFor();
    const moving = (await names(0))[0];
    const hold = await centerOf(grip(moving));
    await page.mouse.move(hold.x, hold.y);
    await page.mouse.down();
    await page.mouse.move(hold.x, 490, { steps: 4 });
    await page.waitForFunction(() => {
      const last = document.querySelector('[data-column="2"]').getBoundingClientRect();
      return last.top < window.innerHeight - 100 && window.scrollY > 0;
    });
    await page.mouse.up();
    await settled(`עבר לעמודה`);
    assert.ok(!(await inDb(0)).includes(moving), "landed in a lower column");
  } finally {
    await page.setViewportSize(size);
    for (const r of saved) await sql`update plant_stages set col = ${r.col}, position = ${r.position} where plant_id = ${plantId} and id = ${r.id}`;
  }
});

test("prepress manager in management (owner 2.11: \"מנהל קדם דפוס יראה גם את שלבים\"): only the stages tab, and the stages load", async () => {
  const { page, sql } = app;
  const [{ roles }] = await sql`select roles from members where user_id = 'dev-user'`;
  await sql`update members set roles = 'prepress' where user_id = 'dev-user'`;
  try {
    await page.goto(`${BASE}/manage`, { waitUntil: "networkidle" });
    await page.locator("[data-column] [data-stage]").first().waitFor();
    // הגדרות מקובצות (הבעלים 14.12, rules/manage-nav.ts): קבוצה בלי פריט שלו לא מוצגת — רק "המפעל": שעות העבודה (שהיו בתוך השלבים, שלב 6)
    // ושלבים ומכונות, שנפתח ראשון
    assert.deepEqual(await page.locator(".manage-nav [data-entry]").evaluateAll((els) => els.map((el) => el.getAttribute("aria-label"))), ["שעות עבודה", "שלבים ומכונות"]);
    assert.equal(await page.getByRole("alert").count(), 0, "no refusal from the server");
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/prepress-stages.png` });
  } finally {
    await sql`update members set roles = ${roles} where user_id = 'dev-user'`;
    // הפרופיל שמור בדפדפן: טעינה שמחזירה אותו, שהבדיקה הבאה לא תתחיל בתפקיד הזה
    await page.goto(`${BASE}/manage`, { waitUntil: "networkidle" });
  }
});

test("job instructions: production adds a stage field a worker may change; a Pantone is picked from the ink store; the die worker sees the whole route, edits only the allowed fields — the rest locked", async () => {
  const { page, sql } = app;
  const w = await job({ item: "TRAITS-1", due: "2026-12-01", centers: ["print", "die"] });
  const [{ plant_id: plantId }] = await sql`select plant_id from work_orders where id = ${w.id}`;
  await sql`insert into pantones (id, plant_id, code, coated, balance_kg) values (${crypto.randomUUID()}, ${plantId}, '186', 'C', 3) on conflict (plant_id, code, coated) do update set balance_kg = 3`;
  try {
    // ניהול → שלבים → שטאנץ → שדות מאפיינים: שדה חדש שעובד יכול לשנות
    await page.goto(`${BASE}/manage`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "שלבים ומכונות", exact: true }).click();
    await page.locator("button[aria-expanded]", { hasText: "שטאנץ" }).first().click();
    await page.getByRole("button", { name: "שדות מאפיינים" }).click();
    const dlg = page.getByRole("dialog", { name: "שדות מאפיינים · שטאנץ" });
    await dlg.getByRole("article").first().waitFor();
    await dlg.getByRole("button", { name: "שדה חדש" }).click();
    const fresh = dlg.getByRole("article").last();
    await fresh.getByLabel("שם השדה").fill("בדיקת איכות");
    await fresh.getByLabel("עובד יכול לשנות").check();
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/trait-fields.png` });
    await dlg.getByRole("button", { name: "שמירת השדות" }).click();
    await page.getByText("שדות המאפיינים של שטאנץ נשמרו").waitFor();
    const [field] = await sql`select key, worker_edit from trait_fields where plant_id = ${plantId} and center_id = 'die' and label = 'בדיקת איכות'`;
    assert.equal(field.worker_edit, true);

    // פנטון מהמחסן במסך המאפיינים (במקום טקסט חופשי)
    await page.goto(`${BASE}/traits/${w.id}?center=print`, { waitUntil: "networkidle" });
    await page.getByRole("textbox", { name: "פנטונים" }).fill("186");
    await page.getByRole("option", { name: /186 C.*3 ק״ג במחסן/ }).click();
    await page.getByRole("button", { name: "אישור" }).click();
    await page.getByText("הוראות הדפסה נשמרו").waitFor();
    const traits = async () => JSON.parse((await sql`select o.center_traits from orders o join work_orders w on w.order_id = o.id where w.id = ${w.id}`)[0].center_traits);
    assert.equal((await traits()).print.pantones, "186 C");
    // שדה נעול שכתוב בו משהו: העובד רואה אותו
    const written = await traits();
    await sql`update orders set center_traits = ${JSON.stringify({ ...written, die: { ...written.die, knife: "500x700" } })} where id = (select order_id from work_orders where id = ${w.id})`;

    // עובד שטאנץ: הפקע בשטאנץ
    await sql`update route_steps set status = case center_id when 'print' then 'done' when 'die' then 'active' else status end where work_order_id = ${w.id}`;
    await sql`update members set role = 'operator', lang = 'he' where user_id = 'dev-user'`;
    await sql`insert into machine_grants (user_id, machine_id) values ('dev-user', ${`${plantId}-bobst`}) on conflict do nothing`;
    await page.goto(`${BASE}/station/${w.id}?machineId=${plantId}-bobst`, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: new RegExp(w.jobNo) }).first().waitFor();
    await page.getByRole("button", { name: "הוראות לפקע" }).click();
    const die = page.getByRole("region", { name: "שטאנץ", exact: true });
    const print = page.getByRole("region", { name: "הדפסה", exact: true });
    await die.getByText("אפשר לשנות 2 שדות").waitFor();
    assert.equal(await page.getByRole("button", { name: "הוראות לשלב" }).count(), 0);
    // הדפסה: רואה (גם בלי הרשאה לתחנה), לא עורך
    await page.getByRole("tab", { name: /הדפסה/ }).click();
    await print.getByText("186 C").waitFor();
    await print.getByText("צפייה בלבד").waitFor();
    assert.equal(await print.getByRole("button", { name: "עריכה" }).count(), 0);
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/job-instructions.png`, fullPage: true });
    // שטאנץ (התחנה הנוכחית) — "עריכה": רק השדות המותרים; מידה סכין נעולה
    await page.getByRole("tab", { name: /שטאנץ/ }).click();
    await die.getByRole("button", { name: "עריכה" }).click();
    await die.getByRole("textbox", { name: "בדיקת איכות" }).fill("עבר");
    assert.equal(await die.getByRole("textbox", { name: "מידה סכין" }).count(), 0, "locked");
    await die.getByText("מידה סכין").waitFor();
    // נעול וריק: לא מוצג בכלל (בעלים 10.11), בלי שורת קו
    assert.equal(await die.getByText("עבודה חוזרת").count(), 0, "locked and empty");
    assert.equal(await die.getByText("—", { exact: true }).count(), 0, "no rows of dashes");
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/job-instructions-edit.png`, fullPage: true });
    await die.getByRole("button", { name: "שמירה" }).click();
    await page.getByText("הוראות שטאנץ נשמרו").first().waitFor();
    assert.equal((await traits()).die[field.key], "עבר");
  } finally {
    await sql`update members set role = 'manager' where user_id = 'dev-user'`;
    await sql`delete from machine_grants where user_id = 'dev-user'`;
    await sql`delete from trait_fields where plant_id = ${plantId}`;
    await sql`delete from trait_layouts where plant_id = ${plantId}`;
  }
});

test("printer at a supplier (owner 10.11: 'אין ספקים - רק לקוחות'): the list opens with the suppliers, in groups, however many customers come before them in the alphabet", async () => {
  const { page } = app;
  const n = Math.floor(Math.random() * 99999);
  await app.call("/src/lib/mes/api/partners.ts", "savePartner", { name: `א לקוח ${n}`, role: "customer", taxId: "", domains: "" });
  await app.call("/src/lib/mes/api/partners.ts", "savePartner", { name: `ת ספק ${n}`, role: "supplier", taxId: "", domains: "" });
  await app.call("/src/lib/mes/api/partners.ts", "savePartner", { name: `ב שניהם ${n}`, role: "both", taxId: "", domains: "" });
  await page.goto(`${BASE}/manage?tab=printers`, { waitUntil: "networkidle" });
  const select = page.getByRole("region", { name: "מדפסת מרוחקת" }).getByLabel("ספק או לקוח");
  await select.locator("option", { hasText: `ת ספק ${n}` }).waitFor({ state: "attached" });
  const groups = await select.evaluate((el) => [...el.querySelectorAll("optgroup")].map((g) => [g.label, [...g.querySelectorAll("option")].map((o) => o.textContent)]));
  assert.deepEqual(groups.map((g) => g[0]), ["ספקים", "לקוח וספק", "לקוחות"]);
  assert.ok(groups[0][1].includes(`ת ספק ${n}`), "the supplier is in the first group");
  assert.ok(groups[1][1].includes(`ב שניהם ${n}`));
  assert.ok(groups[2][1].includes(`א לקוח ${n}`));
  await select.selectOption({ label: `ת ספק ${n}` });
  assert.ok(await select.inputValue(), "it can be chosen");
});

test("make a username worker a manager: the confirm asks for a login email and roles, errors show in the card, and the card turns into a manager card", async () => {
  const { page, sql } = app;
  const tag = crypto.randomUUID().slice(0, 6);
  const name = `עובד ב ${tag}`;
  await app.call(API, "createOperator", { name, username: `zoran${tag}`, password: "12345678", role: "operator" });
  await page.goto(`${BASE}/manage`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "עובדים ומנהלים", exact: true }).click();
  const card = page.locator("li").filter({ hasText: name });
  await card.getByRole("button", { name: "הפיכה למנהל" }).click();
  const confirm = card.getByRole("alertdialog", { name: "שינוי תפקיד" });
  const yes = confirm.getByRole("button", { name: "כן, להפוך למנהל" });
  assert.equal(await yes.isDisabled(), true, "needs an email and a role first");
  // אימייל תפוס — השגיאה בתוך הכרטיס
  const [{ email: taken }] = await sql`select u.email from "user" u join members m on m.user_id = u.id where m.user_id = 'dev-user'`;
  await confirm.getByLabel("אימייל לכניסה").fill(taken);
  await confirm.getByText("מנהל ייצור").click();
  await yes.click();
  await confirm.getByRole("alert").filter({ hasText: "כבר רשום" }).waitFor();
  await confirm.getByLabel("אימייל לכניסה").fill(`zoran-${tag}@gold.test`);
  await yes.click();
  await page.getByText(`${name} עכשיו מנהל · מנהל ייצור · נכנס עם zoran-${tag}@gold.test`).waitFor();
  await card.getByRole("button", { name: "הפיכה לעובד" }).waitFor();
  const [row] = await sql`select m.role, m.roles, m.username, u.email from members m join "user" u on u.id = m.user_id where m.display_name = ${name}`;
  assert.deepEqual([row.role, row.roles, row.username, row.email], ["manager", "production", null, `zoran-${tag}@gold.test`]);
});

test("a stage added without machines shows in a worker's machines (owner 1.11: \"נוסף שלב דו״צ אך לא נראה באפשרות הוספה לעובד\"): it is listed by its name, and saving creates a machine with that name and grants it", async () => {
  const { page, sql } = app;
  const tag = crypto.randomUUID().slice(0, 6);
  const stageName = `דבק דו צדדי ${tag}`;
  const name = `עובד דבק ${tag}`;
  const stage = await app.call(API, "createStage", { name: stageName, column: 1 });
  await app.call(API, "createOperator", { name, username: `glue${tag}`, password: "12345678", role: "operator" });
  try {
    await page.goto(`${BASE}/manage`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "עובדים ומנהלים", exact: true }).click();
    const card = page.locator("li").filter({ hasText: name });
    await card.getByRole("button", { name: "מכונות" }).click();
    const group = card.getByRole("group", { name: stageName });
    await group.getByText("בשמירה נוצרת מכונה בשם השלב").waitFor();
    await group.getByRole("checkbox", { name: stageName, exact: true }).check();
    await card.getByRole("button", { name: "שמירת מכונות" }).click();
    await page.getByText(`המכונות של ${name} נשמרו`).waitFor();
    const rows = await sql`select m.name from machine_grants g join machines m on m.id = g.machine_id join members p on p.user_id = g.user_id where p.display_name = ${name}`;
    assert.deepEqual(rows.map((r) => r.name), [stageName], "granted the stage's new machine");
  } finally {
    await sql`delete from machine_grants where machine_id in (select id from machines where center_id = ${stage.id})`;
    await sql`delete from machines where center_id = ${stage.id}`;
    await sql`delete from plant_stages where id = ${stage.id}`;
  }
});

test("another user's password (owner 1.11: \"יש בקשה לשמירת סיסמא שאינה קשורה למיקום הנכון בכניסה הראשית\"): the new password on a worker's card and on the add form is not a browser password field — masked dots, no autofill, no save offer; the eye shows it; saving works. The manager's own password change stays a real password field", async () => {
  const { page, sql } = app;
  const tag = crypto.randomUUID().slice(0, 6);
  const name = `עובד סיסמה ${tag}`;
  await app.call(API, "createOperator", { name, username: `pw${tag}`, password: "1234", role: "operator" });
  await page.goto(`${BASE}/manage`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "עובדים ומנהלים", exact: true }).click();
  const card = page.locator("li").filter({ hasText: name });
  await card.getByRole("button", { name: "סיסמה" }).click();
  const field = card.getByLabel("סיסמה חדשה (4+, אפשר 4 ספרות)");
  const look = async (el) => el.evaluate((i) => ({ type: i.type, auto: i.autocomplete, masked: getComputedStyle(i).getPropertyValue("-webkit-text-security") }));
  assert.deepEqual(await look(field), { type: "text", auto: "off", masked: "disc" }, "not a password field, masked");
  await field.fill("5678");
  await card.getByRole("button", { name: "הצגת הסיסמה" }).click();
  assert.equal((await look(field)).masked, "none", "the eye shows it");
  await card.getByRole("button", { name: "החלפת סיסמה" }).click();
  await page.getByText(`הסיסמה של ${name} הוחלפה. מסרו לו אותה.`).waitFor();
  // טופס משתמש חדש — אותו שדה
  await page.getByRole("button", { name: "הוספת משתמש" }).click();
  assert.equal((await look(page.getByLabel("סיסמה למשתמש החדש"))).type, "text");
  // הסיסמה של המנהל עצמו — שדה סיסמה אמיתי
  const [{ display_name: me }] = await sql`select display_name from members where user_id = 'dev-user'`;
  const mine = page.locator("li").filter({ hasText: me }).first();
  await mine.getByRole("button", { name: "סיסמה" }).click();
  assert.equal((await look(mine.getByLabel("הסיסמה הנוכחית"))).type, "password");
});

test("a worker who is also an agent (owner 1.11, עובד א): the worker's card marks him 'סוכן' — a badge, and 'הסוכן בחשבשבת' to pick his Hashavshevet number, which gives him its customers", async () => {
  const { page, sql } = app;
  const tag = crypto.randomUUID().slice(0, 6);
  const name = `עובד א ${tag}`;
  await app.call(API, "createOperator", { name, username: `ibr${tag}`, password: "12345678", role: "operator" });
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  const customerId = crypto.randomUUID();
  await sql`insert into customers (id, plant_id, name, hash_agent_no, hash_agent_name) values (${customerId}, ${plantId}, ${`לקוח של 77 ${tag}`}, 77, ${`מחאמיד ${tag}`})`;
  try {
    await page.goto(`${BASE}/manage`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "עובדים ומנהלים", exact: true }).click();
    const card = page.locator("li").filter({ hasText: name });
    // נשמר בשרת ואז מסומן (כמו שאר הסימונים בכרטיס) — לחיצה, ומחכים להודעה
    await card.getByLabel("סוכן מכירות — מופיע ברשימות הסוכנים").click();
    await page.getByText(`${name} ברשימות הסוכנים`).waitFor();
    // אחרי שהרשימה נטענת מחדש: התג "סוכן" והסימון
    await card.getByText("סוכן", { exact: true }).waitFor();
    assert.equal(await card.getByLabel("סוכן מכירות — מופיע ברשימות הסוכנים").isChecked(), true);
    await card.getByLabel("הסוכן בחשבשבת").selectOption("77");
    await page.getByText(`${name} ברשימות הסוכנים · הסוכן בחשבשבת: מחאמיד ${tag} · שויכו אליו 1 לקוחות`).waitFor();
    const [row] = await sql`select m.sales_agent, m.hash_agent_no, c.agent_user_id = m.user_id as his from members m, customers c where m.display_name = ${name} and c.id = ${customerId}`;
    assert.deepEqual([row.sales_agent, row.hash_agent_no, row.his], [true, 77, true]);
  } finally {
    await sql`delete from customers where id = ${customerId}`;
  }
});

test("release screen: a combination copied from a job with 6 per sheet and no cut — the row shows 6 / cut 1 and the slot planner starts from 6 and 1 (not 20 and 2)", async () => {
  const { page } = app;
  const tag = String(Math.floor(Math.random() * 99999));
  const order = async (item, qty) => {
    const jobNo = String(780000 + Math.floor(Math.random() * 99999));
    return (await app.call(API, "createOrder", { jobNo, orderNo: `UDO-${jobNo}`, customer: "לקוח ט", itemCode: item, description: item, qty, gross: qty, dueDate: "2026-12-01" })).id;
  };
  const srcOrder = await order(`PAC-${tag}`, 3000);
  const { id: src } = await app.call(API, "advanceOrder", { orderId: srcOrder, qty: 3000, gross: 3000 });
  await app.call(API, "saveRoute", { woId: src, centers: ["print", "die", "glue"] });
  await app.call(API, "saveReleaseLine", { woId: src, qty: 500, perSheet: 6, cut: 1 });
  await app.call(API, "releaseWork", [src]);
  const parts = [];
  // 2,000 / 2,000 / 1,500: על 6 מקומות נשאר עודף — יש החלטה, מסך השיבוץ נפתח (גיליון אחד שיוצא בדיוק משובץ לבד, בעלים 15.11)
  for (const [i, q] of [[1, 2000], [2, 2000], [3, 1500]]) parts.push({ orderId: await order(`PAC11002-A${i}-${tag}`, q), qty: q, ups: 1 });
  const combo = await app.call(API, "mergeOrders", { name: "COMB", sourceWoId: src, parts });
  await page.goto(`${BASE}/release?wo=${combo.id}`, { waitUntil: "networkidle" });
  const panel = page.getByRole("region", { name: "שיבוץ לפי מקומות" });
  await panel.waitFor();
  assert.equal(await panel.getByLabel("יחידות על הגיליון").inputValue(), "6");
  assert.equal(await panel.getByLabel(/חיתוך: לכמה חלקים/).inputValue(), "1");
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/release-combo-6.png`, fullPage: true });
});

test("two items with no real choice (owner 4.11, COMB/0028: 'אין צורך כשיש רק שני פריטים ואין אופציות אמיתיות לסטים - צריך לשבץ אוטומטית - ללא מסך השיבוץ'): marked on the release screen it's assigned by itself, with a small button to assign again; when sets save sheets the screen stays; a fresh merge is left alone", async () => {
  const { page, sql } = app;
  const tag = String(Math.floor(Math.random() * 99999));
  const order = async (item, qty) => {
    const jobNo = String(780000 + Math.floor(Math.random() * 99999));
    return (await app.call(API, "createOrder", { jobNo, orderNo: `UDO-${jobNo}`, customer: "לקוח ד", itemCode: item, description: item, qty, gross: qty, dueDate: "2026-12-01", spec: {} })).id;
  };
  const srcOrder = await order(`LOCK-${tag}`, 4000);
  const { id: src } = await app.call(API, "advanceOrder", { orderId: srcOrder, qty: 4000, gross: 4000 });
  await app.call(API, "saveRoute", { woId: src, centers: ["print", "die", "glue"] });
  await app.call(API, "saveReleaseLine", { woId: src, qty: 1000, perSheet: 4, cut: 1 });
  await app.call(API, "releaseWork", [src]);
  const merge = async (a, b, source) => {
    const parts = [{ orderId: await order(`LOCK-A-${tag}-${a}`, a), qty: a, ups: 1 }, { orderId: await order(`LOCK-B-${tag}-${b}`, b), qty: b, ups: 1 }];
    return app.call(API, "mergeOrders", { name: "", ...(source ? { sourceWoId: src } : {}), parts });
  };
  const panel = page.getByRole("region", { name: "שיבוץ לפי מקומות" });
  const upsOf = async (id) => (await sql`select ups from wo_parts where parent_wo_id = ${id} order by item_code`).map((r) => Number(r.ups));

  // 4,000 ו־4,000 על 4 מקומות: כמו בתמונה
  const same = await merge(4000, 4000, true);
  await page.goto(`${BASE}/release?wo=${same.id}`, { waitUntil: "networkidle" });
  const again = page.getByRole("button", { name: /שובץ לפי מקומות · שיבוץ מחדש/ });
  await again.waitFor();
  await page.getByText(/שובץ לבד: 2 × .* \+ 2 × .* · 2,000 גיליונות/).waitFor();
  assert.equal(await panel.count(), 0, "no assignment screen");
  assert.deepEqual(await upsOf(same.id), [2, 2]);
  const [head] = await sql`select qty, sheet_plan from work_orders where id = ${same.id}`;
  assert.equal(Number(head.qty), 2000);
  assert.match(head.sheet_plan, /"applied":true/);
  // הכפתור הקטן פותח את המסך, והוא לא משבץ לבד מתחת ליד
  await again.click();
  await panel.waitFor();
  await panel.getByRole("radiogroup", { name: "אפשרויות לסטים" }).waitFor();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/slot-auto.png`, fullPage: true });

  // סטים חוסכים גיליונות: יש החלטה, המסך נשאר ושום דבר לא נכתב
  const real = await merge(4000, 1000, true);
  await page.goto(`${BASE}/release?wo=${real.id}`, { waitUntil: "networkidle" });
  await panel.waitFor();
  assert.doesNotMatch((await sql`select sheet_plan from work_orders where id = ${real.id}`)[0].sheet_plan, /"applied":true/);

  // תכנון ממתכנן הגיליון: לא נדרס
  const planned = await merge(5000, 5000, true);
  const plan = JSON.stringify({ slots: 4, sheets: 2600, empty: 0, layout: [{ slot: 1, typeId: "", label: "x", qty: 2600 }] });
  await sql`update work_orders set sheet_plan = ${plan} where id = ${planned.id}`;
  await page.goto(`${BASE}/release?wo=${planned.id}`, { waitUntil: "networkidle" });
  await panel.waitFor();
  assert.equal((await sql`select sheet_plan from work_orders where id = ${planned.id}`)[0].sheet_plan, plan, "marking the row changes nothing");
  // עמוד ישן: השרת מסרב לשיבוץ אוטומטי על מה שכבר שובץ
  await assert.rejects(app.call(API, "applySlotPlan", { woId: same.id, slots: 4, cut: 1, oneLayout: true, auto: true }), /כבר שובץ/);
  // פקע מהמערכת הישנה: סימון לא מחליף לה מספר ולא מעביר אותה להזמנה של בן
  const old = await merge(6000, 6000, true);
  await sql`update work_orders set legacy_no = ${`C${tag}`} where id = ${old.id}`;
  const [before] = await sql`select wo_no, order_id, qty from work_orders where id = ${old.id}`;
  await page.goto(`${BASE}/release?wo=${old.id}`, { waitUntil: "networkidle" });
  await panel.waitFor();
  const [after] = await sql`select wo_no, order_id, qty, sheet_plan from work_orders where id = ${old.id}`;
  assert.deepEqual([after.wo_no, after.order_id, after.qty], [before.wo_no, before.order_id, before.qty], "marking the row changes nothing");
  assert.doesNotMatch(after.sheet_plan, /"applied":true/);
  await assert.rejects(app.call(API, "applySlotPlan", { woId: old.id, slots: 4, cut: 1, oneLayout: true, auto: true }), /מהמערכת הישנה/);

  // איחוד טרי בלי העתקה: לא ידוע כמה על הגיליון. בלי מסך, בלי שיבוץ, ושמירה בשורה משבצת
  const fresh = await merge(3000, 3000, false);
  await page.goto(`${BASE}/release?wo=${fresh.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /· שיבוץ לפי מקומות/ }).waitFor();
  assert.equal(await panel.count(), 0);
  assert.doesNotMatch((await sql`select sheet_plan from work_orders where id = ${fresh.id}`)[0].sheet_plan, /"applied":true/);
});

test("release delete: two choices, no browser confirm — back to opening (default) returns the three rows of a combination; full delete warns 'שלוש ההזמנות יימחקו' and deletes only after the second click", async () => {
  const { page, sql } = app;
  let browserConfirm = false;
  const onDialog = (d) => {
    browserConfirm = true;
    void d.dismiss();
  };
  page.on("dialog", onDialog);
  const combo = async () => {
    const parts = [];
    for (const i of [1, 2, 3]) {
      const jobNo = String(790000 + Math.floor(Math.random() * 99999));
      const { id } = await app.call(API, "createOrder", { jobNo, orderNo: "UDO2602050", customer: "לקוח ט", itemCode: `PAC-${i}`, description: "PAC", qty: 2000, gross: 2000, dueDate: "2026-11-02" });
      parts.push({ orderId: id, qty: 2000, ups: 1, jobNo });
    }
    const c = await app.call(API, "mergeOrders", { name: "PAC11002-A1", parts });
    return { ...c, parts };
  };
  try {
    const a = await combo();
    await page.goto(`${BASE}/release?wo=${a.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "מחיקה", exact: true }).click();
    const dlg = page.getByRole("dialog", { name: `מחיקת פקע ${a.woNo}` });
    await dlg.getByRole("button", { name: /החזרה למסך הפתיחה/ }).waitFor();
    assert.equal(await dlg.getByRole("button", { name: /החזרה למסך הפתיחה/ }).evaluate((el) => el === document.activeElement), true, "back to opening is the default");
    await dlg.getByRole("button", { name: /החזרה למסך הפתיחה/ }).click();
    await page.getByText(/חזרו למסך הפתיחה: .* נשאר בהיסטוריה/).waitFor();
    const back = await sql`select count(*)::int as n from orders where id = any(${a.parts.map((p) => p.orderId)})`;
    assert.equal(back[0].n, 3, "the three orders are still there, back in opening");
    const [head] = await sql`select status from work_orders where id = ${a.id}`;
    assert.equal(head.status, "cancelled");

    const b = await combo();
    await page.goto(`${BASE}/release?wo=${b.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "מחיקה", exact: true }).click();
    const dlg2 = page.getByRole("dialog", { name: `מחיקת פקע ${b.woNo}` });
    await dlg2.getByRole("button", { name: /מחיקה מלאה/ }).click();
    await dlg2.getByRole("alert").filter({ hasText: "שלוש ההזמנות יימחקו. לא יהיה אפשר לפתוח אותן שוב ממסך הפתיחה." }).waitFor();
    await dlg2.getByRole("button", { name: "החזרה למסך הפתיחה במקום" }).waitFor();
    assert.equal((await sql`select count(*)::int as n from orders where id = any(${b.parts.map((p) => p.orderId)})`)[0].n, 3, "nothing deleted before the second click");
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/release-delete-warn.png` });
    await dlg2.getByRole("button", { name: "כן, למחוק לגמרי" }).click();
    await page.getByText(/נמחקו לגמרי \(עם ההזמנות\)/).waitFor();
    assert.equal((await sql`select count(*)::int as n from orders where id = any(${b.parts.map((p) => p.orderId)})`)[0].n, 0, "three orders deleted");
    assert.equal(browserConfirm, false, "no window.confirm");
  } finally {
    page.off("dialog", onDialog);
  }
});

test("release screen: an unsaved quantity — only a light highlight on the changed fields and a small 'לא נשמר', no strip under the row; the gold save button; release does not run until saved; after save the highlight goes; release asks for confirmation. A row without a process says so with 'הצג תהליך' highlighted. Quantity steps by 50", async () => {
  const { page, sql } = app;
  const make = async (centers) => {
    const jobNo = String(800000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח ד", itemCode: "X2922", description: "מגש", qty: 5000, gross: 5000, dueDate: "2026-12-01" });
    const { id } = await app.call(API, "advanceOrder", { orderId, qty: 5000, gross: 5000 });
    if (centers) await app.call(API, "saveRoute", { woId: id, centers });
    return { id, jobNo };
  };
  const w = await make(["print", "die", "glue"]);
  await page.goto(`${BASE}/release?wo=${w.id}`, { waitUntil: "networkidle" });
  const row = page.locator(`tr#rel-${w.id}`);
  await row.getByRole("checkbox").isChecked();
  await row.getByRole("button", { name: "הגדל כ.בפקע" }).click();
  assert.equal(await row.getByLabel(`כ.בפקע ${w.jobNo}`).inputValue(), "5050", "+50 sheets");
  await row.getByText("לא נשמר", { exact: true }).first().waitFor();
  for (const i of [5, 6, 7]) assert.match((await row.locator("td").nth(i).getAttribute("class")) ?? "", /bg-action-tint/, "light yellow on the changed fields");
  const save = page.getByRole("button", { name: /שמור\s*יש שינוי שלא נשמר/ });
  await save.waitFor();
  assert.match((await save.getAttribute("class")) ?? "", /bg-action/, "save is gold, not ghost");
  assert.equal(await page.getByRole("alert", { name: `בעיות בפקע ${w.jobNo}` }).count(), 0, "no strip under the row");
  // שחרר לא רץ עד השמירה (בלי הודעה בשורה)
  await page.getByRole("button", { name: "שחרר", exact: true }).click();
  // בעלים 5.11: "הקפץ הודעה האם לשמור או לא"
  const ask = page.getByRole("dialog", { name: "שינוי שלא נשמר" });
  await ask.getByRole("heading", { name: `לשמור את השינוי בפקע ${w.jobNo}?` }).waitFor();
  await ask.getByText("כ.בפקע").waitFor();
  await ask.getByText("5050").waitFor();
  assert.equal(await page.getByRole("alert", { name: `בעיות בפקע ${w.jobNo}` }).count(), 0, "still no strip");
  assert.equal(await page.getByRole("dialog", { name: "שחרור לרצפה" }).count(), 0, "no release confirm before the answer");
  assert.equal((await sql`select status from work_orders where id = ${w.id}`)[0].status, "draft", "not released");
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/release-unsaved.png`, fullPage: true });
  // חזרה לשורה: כלום לא השתנה
  await ask.getByRole("button", { name: "חזרה לשורה" }).click();
  assert.equal(await ask.count(), 0);
  assert.equal(await row.getByLabel(`כ.בפקע ${w.jobNo}`).inputValue(), "5050", "the edit waits");
  // לא לשמור: השורה חוזרת, והפעולה ממשיכה
  await page.getByRole("button", { name: "שחרר", exact: true }).click();
  await ask.getByRole("button", { name: "לא לשמור" }).click();
  const confirmRelease = page.getByRole("dialog", { name: "שחרור לרצפה" });
  await confirmRelease.waitFor();
  assert.equal(await row.getByLabel(`כ.בפקע ${w.jobNo}`).inputValue(), "5000", "back to what was saved");
  assert.equal(Number((await sql`select qty from work_orders where id = ${w.id}`)[0].qty), 5000);
  await confirmRelease.getByRole("button", { name: "ביטול" }).click();
  // כן, לשמור: נשמר, והפעולה ממשיכה
  await row.getByRole("button", { name: "הגדל כ.בפקע" }).click();
  await page.getByRole("button", { name: "שחרר", exact: true }).click();
  await ask.getByRole("button", { name: "כן, לשמור" }).click();
  await confirmRelease.waitFor();
  assert.equal(await row.getByText("לא נשמר", { exact: true }).count(), 0, "marking gone after save");
  assert.equal(await page.getByRole("button", { name: /יש שינוי שלא נשמר/ }).count(), 0);
  assert.equal(Number((await sql`select qty from work_orders where id = ${w.id}`)[0].qty), 5050);
  // הצג תהליך אחרי שינוי: אותו חלון, ואז למסך התהליך
  await confirmRelease.getByRole("button", { name: "ביטול" }).click();
  await row.getByRole("button", { name: "הגדל כ.בפקע" }).click();
  await page.getByRole("button", { name: "הצג תהליך" }).click();
  await ask.getByRole("button", { name: "כן, לשמור" }).click();
  await page.waitForURL(new RegExp(`/route/${w.id}`));
  assert.equal(Number((await sql`select qty from work_orders where id = ${w.id}`)[0].qty), 5100);
  await page.goto(`${BASE}/release?wo=${w.id}`, { waitUntil: "networkidle" });
  // שחרור — אישור נוסף, ורק אחריו לרצפה
  await page.getByRole("button", { name: "שחרר", exact: true }).click();
  await confirmRelease.getByText(`לשחרר לרצפה את פקע ${w.jobNo}?`).waitFor();
  assert.equal((await sql`select status from work_orders where id = ${w.id}`)[0].status, "draft", "not before the confirm");
  await confirmRelease.getByRole("button", { name: "כן, לשחרר לרצפה" }).click();
  await page.getByText("הפקע שוחררה לרצפה").waitFor();
  assert.equal((await sql`select status from work_orders where id = ${w.id}`)[0].status, "released");

  // כמות לייצור ביחידות: כ.בפקע × יח׳ במבלט × חיתוך (245415: 10,400 × 24 = 249,600)
  const big = await make(["print", "die", "glue"]);
  await app.call(API, "saveReleaseLine", { woId: big.id, qty: 10400, perSheet: 24, cut: 1 });
  await page.goto(`${BASE}/release`, { waitUntil: "networkidle" });
  const bigRow = page.locator(`tr#rel-${big.id}`);
  await bigRow.waitFor();
  assert.match(await bigRow.locator("td").nth(8).innerText(), /249,600\s*יחידות/);
  // בלי תהליך: מסומן על השורה, ו"הצג תהליך" הוא הפעולה הבולטת
  const bare = await make(null);
  await page.goto(`${BASE}/release?wo=${bare.id}`, { waitUntil: "networkidle" });
  const bareStrip = page.getByRole("alert", { name: `בעיות בפקע ${bare.jobNo}` });
  await bareStrip.getByText(/בלי תהליך — אי אפשר לשחרר/).waitFor();
  await bareStrip.getByRole("link", { name: "הצג תהליך" }).waitFor();
  assert.match((await page.getByRole("link", { name: "הצג תהליך" }).first().getAttribute("class")) ?? "", /bg-action/);
});

test("245364-like die instructions: the attributes screen shows only route stations; 161567 without DOT, in stock with its place on one line; searching it shows 'נבחר'; strip place 'יחד עם המבלט'", async () => {
  const { page, sql } = app;
  const w = await job({ item: "2780", due: "2026-10-25", centers: ["paper", "die", "glue"] });
  const [{ plant_id: plantId, order_id: orderId }] = await sql`select plant_id, order_id from work_orders where id = ${w.id}`;
  await sql`insert into dies (id, plant_id, dot, dot_key, status, location) values (${crypto.randomUUID()}, ${plantId}, 'DOT161567', '161567', 'stock', 'O · אולם הדבקה') on conflict do nothing`;
  await sql`update orders set center_traits = ${JSON.stringify({ die: { dot: "DOT161567", diePlace: "O · אולם הדבקה" } })} where id = ${orderId}`;
  // רק תחנות הניתוב, לפי הסדר
  await page.goto(`${BASE}/traits/${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /נייר/ }).waitFor();
  const names = await page.locator("main button, body button").filter({ has: page.locator("span.rounded-full") }).allInnerTexts();
  const stations = names.map((t) => t.replace(/\s+/g, " ").trim()).filter((t) => /^\d/.test(t));
  assert.deepEqual(stations, ["1 נייר", "2 שטאנץ", "3 הדבקה כולל הוראות אריזה", "4 ממתין למשלוח"], "route stations only, in order; the last one holds the packing");
  // שטאנץ: המבלט בלי DOT, במלאי ומיקום באותה שורה
  await page.getByRole("button", { name: /שטאנץ/ }).click();
  // המצב והמיקום מגיעים מהמחסן רגע אחרי הפתיחה
  const chip = page.locator("span.rounded-full", { hasText: "במלאי" }).filter({ hasText: "161567" }).first();
  await chip.waitFor();
  const chipText = (await chip.innerText()).replace(/\s+/g, " ");
  assert.match(chipText, /^161567 · במלאי · O · אולם הדבקה/, chipText);
  assert.doesNotMatch(chipText, /DOT/);
  // נמצא ויש לו מיקום: רשום, בלי חיפוש (בעלים 4.11: "אין צורך להציג את החיפוש במחסן אם גם ככה הוא נמצא ויש לו מיקום - פשוט לרשום אותו")
  assert.equal(await page.getByRole("textbox", { name: "DOT" }).count(), 0, "no store search for a die that's found with its place");
  assert.equal(await page.getByText("לא נמצא במחסן").count(), 0);
  // מיקום מערכת הפירוק: "יחד עם המבלט"
  await page.getByRole("button", { name: "יחד עם המבלט" }).click();
  assert.equal(await page.getByRole("textbox", { name: "מיקום מערכת הפירוק" }).inputValue(), "O · אולם הדבקה");
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/die-instructions.png`, fullPage: true });
  // ה־X מחזיר את החיפוש; בחירה מחדש רושמת שוב
  await page.getByRole("button", { name: /הסרת 161567/ }).click();
  const search = page.getByRole("textbox", { name: "DOT" });
  await search.fill("161567");
  await page.getByRole("option", { name: /161567/ }).click();
  await chip.waitFor();
  await search.waitFor({ state: "detached" });
  // מבלט במחסן בלי מיקום: יש מה לחפש, והערך שבשדה מסומן "נבחר"
  await sql`update dies set location = '' where plant_id = (select plant_id from work_orders where id = ${w.id}) and dot_key = '161567'`;
  await page.reload({ waitUntil: "networkidle" });
  await search.fill("161567");
  await page.getByRole("option", { name: /161567.*נבחר/ }).waitFor();
});

test("no packing station (owner 4.11: 'בבחירת תחנה אחרונה שלא מסתיימת באריזה - כל מאפייני תחנת אריזה יופיעו בה ... צריך לדעת כמה נכנס בקרטון - והוראות אריזה נוספות'): the last station shows every packing field, they save as packing, and the station's job instructions show them under it; a route with packing stays as it was", async () => {
  const { page, sql } = app;
  const w = await job({ item: "PK-LAST", due: "2027-02-01", centers: ["print", "glue"] });
  const [{ plant_id: plantId }] = await sql`select plant_id from work_orders where id = ${w.id}`;
  await page.goto(`${BASE}/traits/${w.id}`, { waitUntil: "networkidle" });
  const tile = page.getByRole("button", { name: /הדבקה/ });
  await tile.getByText("כולל הוראות אריזה").waitFor();
  assert.equal(await page.getByRole("button", { name: /הדפסה/ }).getByText("כולל הוראות אריזה").count(), 0, "only the last station");
  await tile.click();
  const pack = page.getByRole("region", { name: "אריזה", exact: true });
  await pack.waitFor();
  for (const label of ["יח׳ בצרור", "צרורות בקרטון", "סוג אריזה", "סוג קרטון", "יח׳ בקרטון", "קרטונים במשטח", "סימון קרטון", "בקשת לקוח לאריזה", "צירור / חבק", "סוג משטח", "גובה משטח", "הערות מיוחדות"]) await pack.getByText(label, { exact: true }).waitFor();
  await pack.getByLabel("יח׳ בקרטון").fill("250");
  await pack.getByLabel("הערות מיוחדות").fill("מדבקת לקוח על כל קרטון");
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/pack-at-last.png`, fullPage: true });
  await page.getByRole("button", { name: "אישור" }).click();
  await page.getByText("הוראות הדבקה נשמרו").waitFor();
  const traits = JSON.parse((await sql`select o.center_traits from orders o join work_orders w on w.order_id = o.id where w.id = ${w.id}`)[0].center_traits);
  assert.equal(traits.pack.perCarton, "250", "saved where signs, labels and the DOT default read it");
  assert.equal(traits.pack.note, "מדבקת לקוח על כל קרטון");
  // חזרה לתחנה: הערכים שם
  await tile.click();
  assert.equal(await pack.getByLabel("יח׳ בקרטון").inputValue(), "250");
  // בתחנה: מיד אחרי ההדבקה, פתוח
  await sql`update route_steps set status = case center_id when 'print' then 'done' when 'glue' then 'active' else status end where work_order_id = ${w.id}`;
  await page.goto(`${BASE}/station/${w.id}?machineId=${plantId}-glue`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "הוראות לפקע" }).click();
  const shown = page.getByRole("region", { name: "אריזה", exact: true });
  await shown.getByText("מדבקת לקוח על כל קרטון").waitFor();
  await shown.getByText("250").waitFor();
  const order = await page.locator("section[aria-label]").evaluateAll((els) => els.map((e) => e.getAttribute("aria-label")));
  assert.equal(order.indexOf("אריזה"), order.indexOf("הדבקה") + 1, order.join());
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/pack-at-station.png`, fullPage: true });
  // תחנת אריזה בניתוב: בלי תוספת
  const own = await job({ item: "PK-OWN", due: "2027-02-01", centers: ["print", "pack"] });
  await page.goto(`${BASE}/traits/${own.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /הדפסה/ }).waitFor();
  assert.equal(await page.getByText("כולל הוראות אריזה").count(), 0);
  await page.getByRole("button", { name: /הדפסה/ }).click();
  await page.getByText("הוראות עבודה · הדפסה").first().waitFor();
  assert.equal(await page.getByRole("region", { name: "אריזה", exact: true }).count(), 0, "not on another station");

  // שאלת ה־DOT: עד שעונים לא נשמר כלום, גם לא התחנה; תשובה שומרת את שתיהן
  const dotKey = String(Math.floor(100000 + Math.random() * 800000));
  await sql`insert into dies (id, plant_id, dot, dot_key, status, location, pack_carton, pack_per_carton) values (${crypto.randomUUID()}, ${plantId}, ${dotKey}, ${dotKey}, 'stock', 'מדף 1', 'NX', '200')`;
  const asked = await job({ item: "PK-DOT", due: "2027-02-01", centers: ["print", "die", "glue"], dot: dotKey });
  const glueOf = async () => JSON.parse((await sql`select o.center_traits from orders o join work_orders w on w.order_id = o.id where w.id = ${asked.id}`)[0].center_traits);
  await page.goto(`${BASE}/traits/${asked.id}?center=glue`, { waitUntil: "networkidle" });
  const askedPack = page.getByRole("region", { name: "אריזה", exact: true });
  await askedPack.waitFor();
  assert.equal(await askedPack.getByLabel("יח׳ בקרטון").inputValue(), "200");
  await askedPack.getByLabel("יח׳ בקרטון").fill("300");
  await page.locator("section").first().getByLabel("הערות מיוחדות").fill("הערת הדבקה");
  await page.getByRole("button", { name: "אישור" }).click();
  await page.getByRole("button", { name: /רק לפקע הזו/ }).waitFor();
  assert.notEqual((await glueOf()).glue?.note, "הערת הדבקה", "nothing saved while the question is open");
  await page.getByRole("button", { name: /רק לפקע הזו/ }).click();
  await page.getByText("הוראות הדבקה נשמרו").waitFor();
  assert.equal((await glueOf()).glue.note, "הערת הדבקה");
  assert.equal((await glueOf()).pack.perCarton, "300");

  // מבלט שהוחלף באותו טופס, בפקע שנגמרת בשטאנץ: האריזה נרשמת על החדש
  const [oldDot, newDot] = [String(Math.floor(100000 + Math.random() * 400000)), String(Math.floor(500000 + Math.random() * 400000))];
  for (const key of [oldDot, newDot]) await sql`insert into dies (id, plant_id, dot, dot_key, status, location) values (${crypto.randomUUID()}, ${plantId}, ${key}, ${key}, 'stock', 'מדף 2')`;
  const swapped = await job({ item: "PK-SWAP", due: "2027-02-01", centers: ["print", "die"], dot: oldDot });
  await page.goto(`${BASE}/traits/${swapped.id}?center=die`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: new RegExp(`הסרת ${oldDot}`) }).click();
  await page.getByRole("textbox", { name: "DOT" }).fill(newDot);
  await page.getByRole("option", { name: new RegExp(newDot) }).click();
  const swapPack = page.getByRole("region", { name: "אריזה", exact: true });
  await swapPack.getByLabel("סוג קרטון").selectOption("F1");
  await swapPack.getByLabel("יח׳ בקרטון").fill("150");
  await page.getByRole("button", { name: "אישור" }).click();
  await page.getByText("הוראות שטאנץ נשמרו").first().waitFor();
  const dieOf = async (key) => (await sql`select pack_carton, pack_per_carton from dies where plant_id = ${plantId} and dot_key = ${key}`)[0];
  assert.equal((await dieOf(newDot)).pack_carton, "F1", "the new die's packing");
  assert.equal((await dieOf(oldDot)).pack_carton || "", "", "the old die untouched");

  // תחנה בלי שדות משלה: האריזה עדיין נשמרת
  await app.call("/src/lib/mes/api/trait-fields.ts", "saveTraitFields", { centerId: "cut", fields: [] });
  try {
    const bare = await job({ item: "PK-BARE", due: "2027-02-01", centers: ["print", "cut"] });
    await page.goto(`${BASE}/traits/${bare.id}?center=cut`, { waitUntil: "networkidle" });
    const barePack = page.getByRole("region", { name: "אריזה", exact: true });
    await barePack.getByLabel("יח׳ בקרטון").fill("40");
    await page.getByRole("button", { name: "אישור" }).click();
    await page.getByText("הוראות חיתוך").first().waitFor();
    assert.equal(JSON.parse((await sql`select o.center_traits from orders o join work_orders w on w.order_id = o.id where w.id = ${bare.id}`)[0].center_traits).pack.perCarton, "40");
  } finally {
    await app.call("/src/lib/mes/api/trait-fields.ts", "resetTraitFields", { centerId: "cut" });
  }
});

test("245448–245452 (PAC16002-D2, die DGLW6583): the combination is named 'COMB/… · DGLW6583 · 5 תאריכים'; copy-from-job opens with the die's jobs first, and picking one goes straight to release", async () => {
  const { page, sql } = app;
  // מקור: עבודה קודמת עם אותו מבלט (DGLW6583 רק בתיאור)
  const src = await job({ item: "PAC16002-D2C", due: "2026-07-02", centers: ["print", "die", "glue"] });
  await sql`update orders set description = ${"PAC STAGE, V1210\\V1040\\US10,WHITE - מבלט: DGLW6583"}, customer = 'לקוח ט' where id = (select order_id from work_orders where id = ${src.id})`;
  const dates = ["2026-11-02", "2027-01-02", "2027-04-02", "2027-06-02", "2027-09-02"];
  const rows = [];
  for (const due of dates) {
    const jobNo = String(890000 + Math.floor(Math.random() * 9999));
    const { id } = await app.call(API, "createOrder", { jobNo, orderNo: "UDO2602265", customer: "לקוח ט", itemCode: "PAC16002-D2", description: "PAC STAGE, V1210\\V1040\\US10,WHITE - מבלט: DGLW6583", qty: 1000, gross: 1000, dueDate: due });
    await sql`update orders set due_date = ${due} where id = ${id}`;
    rows.push({ id, jobNo });
  }
  await page.goto(`${BASE}/open`, { waitUntil: "networkidle" });
  for (const r of rows) await page.getByRole("checkbox", { name: `בחירת פקע ${r.jobNo}` }).check();
  await page.getByRole("button", { name: "איחוד פקעות" }).click();
  // החלונית נפתחת בטבלה, צמודה לשורה העליונה שסומנה — לא בראש העמוד
  const panelRow = page.locator("#combo-panel-row");
  await panelRow.waitFor();
  assert.match(await panelRow.locator("xpath=following-sibling::tr[1]").innerText(), new RegExp(rows[0].jobNo));
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/combo-panel-near-row.png` });
  // השם לפי הכלל, עם המק״ט
  const nameBox = page.getByText("שם הפקע").locator("..").locator("input");
  await page.waitForFunction(() => [...document.querySelectorAll("input")].some((i) => /^COMB\/\d{4} · DGLW6583 · 5 תאריכים$/.test(i.value)));
  const named = (await nameBox.first().inputValue().catch(() => "")) || "";
  void named;
  // העתק מפקע: בלי הקלדה — הפקעות עם המבלט קודם
  await page.getByRole("button", { name: "העתק מפקע" }).first().click();
  await page.getByText(/אותו מבלט · DGLW6583/).first().waitFor();
  const first = page.locator("section").filter({ hasText: "העתק מפקע" }).locator("ul li button").first();
  assert.match(await first.innerText(), new RegExp(src.jobNo));
  // בחירה — ישר לשחרור, בלי "פתיחת פקע מאוחדת"
  await first.click();
  await page.waitForURL(/\/release\?wo=/);
  const [head] = await sql`select w.id, w.comb_code, i.description from work_orders w join items i on i.item_code = w.comb_code and i.plant_id = w.plant_id where w.sheet_ups > 0 and w.wo_no like ${`${rows[0].jobNo}%`}`;
  assert.ok(head, "the combination was opened");
  assert.equal(head.description, `${head.comb_code} · DGLW6583 · 5 תאריכים`, "the item code stays, the name is descriptive");
  assert.equal(new URL(page.url()).searchParams.get("wo"), head.id);
});

test("bulk release from the open screen (owner 11.11, order 660409 with 8 jobs): several ticked jobs go to release at once after a confirmation, plain (each picks its route) or copied from one job (all get its route and traits)", async () => {
  const { page, sql } = app;
  const src = await job({ item: "BULK-SRC", due: "2026-12-01", centers: ["print", "die", "glue"] });
  await sql`update orders set center_traits = ${JSON.stringify({ glue: { note: "דבק ממקור מרוכז" } })} where id = (select order_id from work_orders where id = ${src.id})`;
  const make = async (n) => {
    const out = [];
    for (let i = 0; i < n; i++) {
      const jobNo = String(870000 + Math.floor(Math.random() * 99999));
      const { id } = await app.call(API, "createOrder", { jobNo, orderNo: "PO-BULK", customer: "לקוח מרוכז", itemCode: `BULK-${jobNo}`, description: `פריט ${jobNo}`, qty: 1000, gross: 1000, dueDate: "2026-12-09" });
      out.push({ id, jobNo });
    }
    return out;
  };
  const woOf = async (jobNo) => (await sql`select id from work_orders where wo_no = ${jobNo}`)[0];
  const routeOf = async (id) => (await sql`select center_id from route_steps where work_order_id = ${id} order by seq`).map((r) => r.center_id);

  // 1. רגיל: שלוש פקעות, אישור, כולן בשחרור בלי תהליך
  const plain = await make(3);
  await page.setViewportSize({ width: 1365, height: 900 });
  await page.goto(`${BASE}/open`, { waitUntil: "networkidle" });
  for (const r of plain) await page.getByRole("checkbox", { name: `בחירת פקע ${r.jobNo}` }).check();
  await page.getByRole("button", { name: "העבר לשחרור (3)" }).click();
  const ask = page.getByRole("dialog", { name: "שחרור מרוכז" });
  await ask.waitFor();
  assert.match(await ask.innerText(), /להעביר 3 פקעות לשחרור\?/);
  assert.match(await ask.innerText(), /כל פקע בוחרת תהליך במסך השחרור/);
  for (const r of plain) assert.match(await ask.innerText(), new RegExp(r.jobNo));
  assert.equal(await woOf(plain[0].jobNo), undefined, "nothing moves before the confirmation");
  await ask.getByRole("button", { name: "כן, להעביר את כולן" }).click();
  await page.waitForURL(/\/release\?wo=/);
  for (const r of plain) assert.ok(await woOf(r.jobNo), `${r.jobNo} is in release`);

  // 2. מפקע: שתי פקעות מקבלות את התהליך והמאפיינים של המקור
  const copied = await make(2);
  await page.goto(`${BASE}/open`, { waitUntil: "networkidle" });
  for (const r of copied) await page.getByRole("checkbox", { name: `בחירת פקע ${r.jobNo}` }).check();
  await page.getByRole("button", { name: "העתק מפקע" }).first().click();
  const picker = page.locator("section").filter({ hasText: "העתק מפקע" });
  await picker.locator("input").first().fill(src.jobNo);
  const hit = picker.locator("ul li button").filter({ hasText: src.jobNo }).first();
  await hit.click();
  await ask.waitFor();
  assert.match(await ask.innerText(), new RegExp(`העתקה מפקע ${src.jobNo}: כל הפקעות מקבלות את אותו תהליך ואותם מאפיינים`));
  await ask.getByRole("button", { name: "כן, להעביר את כולן" }).click();
  await page.waitForURL(/\/release\?wo=/);
  for (const r of copied) {
    const wo = await woOf(r.jobNo);
    assert.deepEqual(await routeOf(wo.id), ["print", "die", "glue", "ship"], `${r.jobNo}: the source's route`);
    const traits = (await sql`select o.center_traits from orders o join work_orders w on w.order_id = o.id where w.id = ${wo.id}`)[0].center_traits;
    assert.match(traits, /דבק ממקור מרוכז/, `${r.jobNo}: the source's traits`);
  }
});

test("station supplies: 'חומרי עזר' sits in the station header next to the job search; a new supply with a photo mails office@ and tom@ with the photo, joins the station list and shows 'נשלח' in history; a repeat picks it from the list and only the quantity changes", async () => {
  const { page, sql } = app;
  const sent = globalThis.__nativMailSink__;
  sent.length = 0;
  const secret = await app.load("/src/lib/mes/mail/secret.server.ts");
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  await sql`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values (${`gmail-${plantId}`}, ${plantId}, 'gmail', 'orders@example.test', 'connected', 'gmail', ${secret.sealSecret("abcdabcdabcdabcd")}) on conflict (id) do nothing`;
  const name = `דבק חם — מקלות 11 מ״מ ${Math.floor(Math.random() * 9999)}`;
  await sql`insert into material_lookup_log (id, plant_id, request_id, name, path, status, item_key) values (${crypto.randomUUID()}, ${plantId}, ${crypto.randomUUID()}, 'חצ חום ארוך 615/715', 'list', 'found', 'HTS258')`;
  await page.goto(`${BASE}/queue/glue`, { waitUntil: "networkidle" });
  // בכותרת התחנה, באותה שורה עם חיפוש הפקעות
  const row = page.getByLabel("חיפוש בתור").locator("xpath=ancestor::div[1]");
  await row.getByRole("button", { name: "חומרי עזר" }).click();
  const dialog = page.getByRole("dialog", { name: /חומרי עזר · הדבקה/ });
  await dialog.waitFor();
  // חומר חדש: שם, צילום, כמות
  await dialog.getByLabel("שם החומר").fill(name);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  // שני כפתורים (בעלים 19.11: "פותחת רק מצלמה, לא פותחת גלריה"): "מצלמה" עם capture, "גלריה / קובץ" בלי — שם הטלפון מציע גלריה וקבצים
  assert.equal(await dialog.locator('input[type="file"][capture="environment"]').count(), 1);
  assert.equal(await dialog.locator('input[type="file"]:not([capture])').count(), 1);
  const chooser = page.waitForEvent("filechooser");
  await dialog.getByRole("button", { name: "גלריה / קובץ", exact: true }).click();
  await (await chooser).setFiles({ name: "glue.png", mimeType: "image/png", buffer: png });
  await dialog.getByText("צילום אחר").waitFor();
  await dialog.getByRole("button", { name: "מצלמה", exact: true }).waitFor();
  await dialog.getByRole("button", { name: "יותר" }).last().click();
  await dialog.getByRole("button", { name: "יותר" }).last().click();
  await dialog.getByRole("button", { name: "יותר" }).last().click();
  await dialog.getByRole("button", { name: "שליחת בקשה", exact: true }).click();
  await dialog.getByText(/✓ נשלח ל־⁦office@plant\.example⁩ ו־⁦tom@plant\.example⁩/).waitFor();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].to, ["user18@example.com", "user3@example.com"]);
  assert.equal(sent[0].subject, `בקשת חומר עזר · הדבקה · ${name} × 4`);
  for (const part of ["תחנה: הדבקה", `חומר: ${name}`, "כמות: 4", "ביקש: "]) assert.ok(sent[0].text.includes(part), part);
  assert.equal(sent[0].attachments?.length, 1, "the photo is attached");
  assert.equal(sent[0].attachments[0].contentType, "image/jpeg", "downscaled to JPEG in the browser");
  // נכנס לרשימה של התחנה
  const item = dialog.getByRole("button", { name, exact: true });
  await item.waitFor();
  assert.match(await dialog.locator("li").filter({ hasText: name }).innerText(), /פעם אחרונה: 4/);
  // בקשה חוזרת: בוחרים מהרשימה, משנים כמות, שולחים
  await item.click();
  await dialog.getByLabel(`כמות · ${name}`).fill("10");
  await dialog.getByRole("button", { name: `שליחת בקשה · ${name} × 10` }).click();
  await dialog.getByText(/פעם אחרונה: 10/).waitFor();
  assert.equal(sent.length, 2);
  assert.match(sent[1].text, /כמות: 10/);
  assert.equal(sent[1].attachments?.length, 1, "the first photo is attached again");
  // היסטוריה: חומר, כמות, נשלח בתאריך, מי ביקש
  await dialog.getByRole("tab", { name: /היסטוריה · 2/ }).click();
  const lines = dialog.locator("tbody tr");
  assert.equal(await lines.count(), 2);
  assert.match(await lines.first().innerText(), new RegExp(`${name}[\\s\\S]*10[\\s\\S]*נשלח \\d\\d\\.\\d\\d\\.\\d{4} \\d\\d:\\d\\d`));
  // כמה נשאר ל־AI (הפרוטוקול, בעלים 3.11: "להשתמש פחות ופחות ב AI"): למנהל, מעל ההיסטוריה
  assert.match(await dialog.getByLabel("איתור בחשבשבת במספרים").innerText(), /איתור ב־30 הימים האחרונים: \d+ בקשות · \d+ בלי AI · \d+ עם AI · \d+ לא זוהו · \d+ תוקנו ביד/);
  // האיתור בחשבשבת (בעלים 3.11): המנהל רואה ויכול לנסות שוב. בלי שרת מחובר אומרים את זה, ולא נשלח עוד מייל
  await lines.first().getByRole("button", { name: "איתור בחשבשבת" }).click();
  await dialog.getByText("אין במפעל חיבור לחשבשבת").waitFor();
  assert.equal(sent.length, 2);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/materials-history.png` });
  await dialog.getByRole("button", { name: "סגירה" }).click();
  await dialog.waitFor({ state: "detached" });

  // כל מכונה בתחנה (בעלים 3.11: "בכל המכונות בשלב הזה"): הפריט והרכש האחרון, בלי ספק ומחיר ובלי כלי האיתור
  const [{ id: requestId }] = await sql`select id from material_requests where plant_id = ${plantId} and center_id = 'glue' order by created_at desc limit 1`;
  const found = {
    status: "found",
    at: new Date().toISOString(),
    label: null,
    item: { itemKey: "MIT429", itemName: 'EUKALIN 4197 DD 240 130196 - גלון 31 ק"ג', alterNum: "", orders: 1, details: "", docId: 98815, number: 14403, date: "2026-11-03", due: "2026-11-05", accountKey: "21728", accountName: "לקוח ז CUSTG", qty: 124, price: 7.6, currency: "אירו" },
    via: "index",
    hits: [],
    candidates: [],
    note: "",
    searched: 0,
  };
  await sql`update material_requests set hash_item = ${JSON.stringify(found)}::jsonb where id = ${requestId}`;
  const [{ id: glueMachine }] = await sql`select id from machines where plant_id = ${plantId} and center_id = 'glue' limit 1`;
  await sql`update members set role = 'operator' where user_id = 'dev-user'`;
  await sql`insert into machine_grants (user_id, machine_id) values ('dev-user', ${glueMachine}) on conflict do nothing`;
  try {
    await page.goto(`${BASE}/queue/glue`, { waitUntil: "networkidle" });
    await page.getByLabel("חיפוש בתור").locator("xpath=ancestor::div[1]").getByRole("button", { name: "חומרי עזר" }).click();
    const seen = page.getByRole("dialog", { name: /חומרי עזר · הדבקה/ });
    await seen.getByRole("tab", { name: /היסטוריה/ }).click();
    const text = await seen.locator("tbody tr").first().innerText();
    assert.match(text, /EUKALIN 4197 DD 240 130196 - גלון 31 ק"ג \(MIT429\)/);
    assert.match(text, /רכש אחרון: 14403 · 03\/11\/2026/);
    assert.match(text, /אספקה 05\/11\/2026/);
    assert.doesNotMatch(text, /לקוח ז|7\.6|אירו/, "no supplier or price at the machine");
    assert.equal(await seen.getByRole("button", { name: "איתור בחשבשבת" }).count(), 0);
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/materials-worker.png` });
  } finally {
    await sql`update members set role = 'manager' where user_id = 'dev-user'`;
    await sql`delete from machine_grants where user_id = 'dev-user' and machine_id = ${glueMachine}`;
  }

  // תשובה מהבדיקה הקודמת, כשהשרת לא מחובר: המנהל רואה את ההערה, ויכול לנסות שוב גם כשיש תשובה
  await sql`update material_requests set hash_item = ${JSON.stringify({ ...found, note: "השרת של חשבשבת לא מחובר כרגע. הרכש האחרון מהבדיקה הקודמת" })}::jsonb where id = ${requestId}`;
  await page.goto(`${BASE}/queue/glue`, { waitUntil: "networkidle" });
  await page.getByLabel("חיפוש בתור").locator("xpath=ancestor::div[1]").getByRole("button", { name: "חומרי עזר" }).click();
  const manager = page.getByRole("dialog", { name: /חומרי עזר · הדבקה/ });
  await manager.getByRole("tab", { name: /היסטוריה/ }).click();
  const managerRow = manager.locator("tbody tr").first();
  assert.match(await managerRow.innerText(), /MIT429[\s\S]*השרת של חשבשבת לא מחובר כרגע/);
  await managerRow.getByRole("button", { name: "איתור בחשבשבת" }).waitFor();
  await manager.getByRole("button", { name: "סגירה" }).click();
  await manager.waitFor({ state: "detached" });

  // הבקשה כמשימה (בעלים 3.11): אחת לאדמיניסטרציה ולייצור, והפירוט עם מה שידוע עליה
  await page.goto(`${BASE}/tasks`, { waitUntil: "networkidle" });
  const task = page.getByRole("article", { name: `בקשת חומר עזר · הדבקה · ${name} × 10` });
  await task.waitFor();
  assert.match(await task.innerText(), /אדמיניסטרציה וייצור/);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/materials-task.png` });
  await task.getByRole("button", { name: `בקשת חומר עזר · הדבקה · ${name} × 10` }).click();
  const open = page.getByRole("dialog", { name: "עריכת משימה" });
  await open.waitFor();
  assert.match(await open.locator("textarea").first().inputValue(), /תחנה: הדבקה[\s\S]*כמות: 10[\s\S]*חומרי עזר ← היסטוריה/);
  assert.equal(await open.locator("select").filter({ has: page.locator('option[value="admin_production"]') }).first().inputValue(), "admin_production", "the form keeps who it's for");
  await open.getByRole("button", { name: "סגירה" }).click();
});

test("signature upload (owner 3.11: 'ה AI צריך לנקות את החתימה שתיהיה שקופה ולשים מתחתיה את שם החברה'): a photo on grey paper with a shadow is saved transparent and cropped, the company name shows under it, and a photo with no signature is refused", async () => {
  const { page } = app;
  await page.goto(`${BASE}/manage?tab=people`, { waitUntil: "networkidle" });
  const chip = page.getByRole("button", { name: /^חתימה/ }).first();
  await chip.click();
  const panel = page.locator('[aria-label="חתימה"]').first();
  await panel.waitFor();
  const photo = async (withInk) =>
    Buffer.from(
      await page.evaluate((ink) => {
        const c = document.createElement("canvas");
        c.width = 400;
        c.height = 200;
        const x = c.getContext("2d");
        const shadow = x.createLinearGradient(0, 0, 400, 0);
        shadow.addColorStop(0, "#e6e6e6");
        shadow.addColorStop(1, "#bdbdbd");
        x.fillStyle = shadow;
        x.fillRect(0, 0, 400, 200);
        if (ink) {
          x.strokeStyle = "#1c2a8a";
          x.lineWidth = 4;
          x.beginPath();
          x.moveTo(60, 140);
          x.bezierCurveTo(120, 20, 200, 180, 340, 60);
          x.stroke();
        }
        return c.toDataURL("image/png").split(",")[1];
      }, withInk),
      "base64",
    );
  const input = panel.locator('input[type="file"]');
  await input.setInputFiles({ name: "blank.png", mimeType: "image/png", buffer: await photo(false) });
  await page.getByText("לא נמצאה חתימה בתמונה").first().waitFor();
  await input.setInputFiles({ name: "signature.png", mimeType: "image/png", buffer: await photo(true) });
  await page.getByText(/החתימה של .* נשמרה/).first().waitFor();
  if (!(await panel.isVisible())) await chip.click();
  const img = panel.locator("img");
  await img.waitFor();
  const seen = await img.evaluate(async (el) => {
    await el.decode();
    const c = document.createElement("canvas");
    c.width = el.naturalWidth;
    c.height = el.naturalHeight;
    const x = c.getContext("2d");
    x.drawImage(el, 0, 0);
    const all = x.getImageData(0, 0, c.width, c.height).data;
    let clear = 0;
    let solid = 0;
    for (let i = 3; i < all.length; i += 4) {
      if (all[i] === 0) clear++;
      if (all[i] === 255) solid++;
    }
    return { width: c.width, total: c.width * c.height, corner: x.getImageData(0, 0, 1, 1).data[3], clear, solid };
  });
  assert.equal(seen.corner, 0, "the paper is transparent");
  assert.ok(seen.width < 400, `cropped: ${seen.width}`);
  assert.ok(seen.solid > 300, `the ink stayed: ${seen.solid}`);
  assert.ok(seen.clear > seen.total * 0.6, `the shadow is gone: ${seen.clear} of ${seen.total}`);
  await panel.getByText("אות הזהב תעשיית אריזות ודפוס בע״מ").waitFor();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/signature.png` });
  await panel.getByRole("button", { name: "הסרה" }).click();
  await page.getByText(/החתימה של .* הוסרה/).first().waitFor();
});

test("COMB/0010-like (five dates of one item): the release row has an empty units field and 'יח׳ במבלט לא נקבעו', no slot planner; typing 2 gives 2,500 sheets. Sets: a five-job mix splits into sets, and changing one set's sheets leaves the other", async () => {
  const { page } = app;
  const tag = String(Math.floor(Math.random() * 99999));
  const order = async (item, qty, due = "2026-12-01") => {
    const jobNo = String(830000 + Math.floor(Math.random() * 99999));
    return (await app.call(API, "createOrder", { jobNo, orderNo: "UDO2602265", customer: "לקוח ט", itemCode: item, description: `${item} - מבלט: DGLW6583`, qty, gross: qty, dueDate: due })).id;
  };
  const parts = [];
  for (const due of ["2026-11-02", "2027-01-02", "2027-04-02", "2027-06-02", "2027-09-02"]) parts.push({ orderId: await order(`PAC16002-D2-${tag}`, 1000, due), qty: 1000, ups: 1 });
  const combo = await app.call(API, "mergeOrders", { name: "", parts });
  await app.call(API, "saveRoute", { woId: combo.id, centers: ["print", "die", "glue"] });
  await page.goto(`${BASE}/release?wo=${combo.id}`, { waitUntil: "networkidle" });
  const units = page.getByLabel(`יח׳ במבלט ${combo.woNo}`);
  await units.waitFor();
  assert.equal(await units.inputValue(), "", "empty — not 5 (the number of rows)");
  const row = page.locator(`#rel-${combo.id}`);
  assert.match(await row.getAttribute("data-issues"), /noUnits/);
  assert.equal(await page.getByRole("region", { name: "שיבוץ לפי מקומות" }).count(), 0, "one item: no slot planning");
  await units.fill("2");
  // כ.בפקע מתעדכן מיד: 5000 ÷ 2
  await page.waitForFunction((no) => document.querySelector(`input[aria-label="כ.בפקע ${no}"]`)?.value === "2500", combo.woNo);
  await page.getByRole("button", { name: /שמור\s*יש שינוי שלא נשמר/ }).click();
  await page.getByText("יש שינוי שלא נשמר").waitFor({ state: "detached" });
  await page.waitForFunction((id) => !document.querySelector(`#rel-${id}`)?.getAttribute("data-issues")?.includes("noUnits"), combo.id);
  const [saved] = await app.sql`select qty, sheet_ups, units_open from work_orders where id = ${combo.id}`;
  assert.deepEqual([Number(saved.qty), Number(saved.sheet_ups), saved.units_open], [2500, 2, false], "5000 ÷ 2 = 2500 sheets");
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/release-one-item.png`, fullPage: true });

  // סטים: יחס שלא נכנס בגיליון אחד
  const mix = [];
  for (const [i, qty] of [12000, 11000, 900, 800, 300].entries()) mix.push({ orderId: await order(`MIX${i}-${tag}`, qty), qty, ups: 1 });
  const multi = await app.call(API, "mergeOrders", { name: "", parts: mix });
  await page.goto(`${BASE}/release?wo=${multi.id}`, { waitUntil: "networkidle" });
  const panel = page.getByRole("region", { name: "שיבוץ לפי מקומות" });
  await panel.waitFor();
  await panel.getByLabel("יחידות על הגיליון").fill("8");
  await panel.getByLabel("גיליונות בסט 2").waitFor();
  const set1 = await panel.getByLabel("גיליונות בסט 1").inputValue();
  const set2 = Number(await panel.getByLabel("גיליונות בסט 2").inputValue());
  assert.ok((await panel.getByLabel("מקומות בסט 1").locator("span").count()) === 8, "set 1 shows its 8 places");
  await panel.getByRole("button", { name: "עוד גיליון בסט 2" }).click();
  assert.equal(Number(await panel.getByLabel("גיליונות בסט 2").inputValue()), set2 + 1);
  assert.equal(await panel.getByLabel("גיליונות בסט 1").inputValue(), set1, "set 1 untouched");
  await panel.getByRole("button", { name: `חזרה ל־${set2.toLocaleString("he-IL")}` }).click();
  assert.equal(Number(await panel.getByLabel("גיליונות בסט 2").inputValue()), set2);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/release-sets.png`, fullPage: true });
});

test("release screen 'תהליך זהה' from a new-system combination into a combination: a child that can't be told apart opens 'ממי להעתיק לבנים' — the choice (base) decides, the lid is recognised by itself", async () => {
  const { page, sql } = app;
  const tag = String(Math.floor(Math.random() * 99999));
  const order = async (item, description) => {
    const jobNo = String(760000 + Math.floor(Math.random() * 99999));
    const { id } = await app.call(API, "createOrder", { jobNo, orderNo: `CA-${jobNo}`, customer: "לקוח ב", itemCode: item, description, qty: 1000, gross: 1000, dueDate: "2026-12-01" });
    return { id, jobNo };
  };
  const traitsOf = async (id) => JSON.parse((await sql`select center_traits from orders where id = ${id}`)[0].center_traits || "{}");
  const lid = await order(`L-${tag}`, "מארז - מכסה");
  const base = await order(`B-${tag}`, "מארז - תחתית");
  const src = await app.call(API, "mergeOrders", { name: "", parts: [{ orderId: lid.id, qty: 1000, ups: 1 }, { orderId: base.id, qty: 1000, ups: 1 }] });
  await app.call(API, "saveRoute", { woId: src.id, centers: ["print", "die", "glue"] });
  await app.call(API, "releaseWork", [src.id]);
  await sql`update orders set center_traits = ${JSON.stringify({ glue: { type: "ישרה" } })} where id = ${lid.id}`;
  await sql`update orders set center_traits = ${JSON.stringify({ glue: { type: "4 פינות" } })} where id = ${base.id}`;
  const n1 = await order(`N1-${tag}`, "מארז חדש - מכסה");
  const n2 = await order(`N2-${tag}`, "חלק שני");
  const combo = await app.call(API, "mergeOrders", { name: "", parts: [n1, n2].map((o) => ({ orderId: o.id, qty: 1000, ups: 1 })) });
  const [{ wo_no: comboNo }] = await sql`select wo_no from work_orders where id = ${combo.id}`;
  await page.goto(`${BASE}/release`, { waitUntil: "networkidle" });
  await page.getByRole("checkbox", { name: `בחירת פקע ${comboNo}` }).check();
  await page.getByRole("button", { name: /תהליך והוראות זהים/ }).click();
  await page.getByRole("button", { name: "מפקע", exact: true }).click();
  await page.getByPlaceholder("פרט על הפקע").fill(lid.jobNo);
  await page.locator("li button").filter({ hasText: lid.jobNo }).first().click();
  await page.getByRole("button", { name: "החל על הפקעות" }).click();
  const ask = page.getByRole("dialog", { name: "ממי להעתיק לבנים" });
  await ask.waitFor();
  const text = await ask.innerText();
  assert.match(text, new RegExp(n2.jobNo), "the unclear child is asked about");
  assert.doesNotMatch(text, new RegExp(n1.jobNo), "the lid is recognised by itself");
  const [{ id: baseKid }] = await sql`select id from wo_parts where parent_wo_id = ${src.id} and order_id = ${base.id}`;
  await ask.getByRole("combobox").selectOption(baseKid);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/release-child-ask.png` });
  await ask.getByRole("button", { name: "העתקה" }).click();
  await ask.waitFor({ state: "detached" });
  await page.getByText(/התהליך הוחל על/).waitFor();
  assert.deepEqual((await traitsOf(n2.id)).glue, { type: "4 פינות" }, "the choice decides");
  assert.deepEqual((await traitsOf(n1.id)).glue, { type: "ישרה" }, "lid ← lid");
});

test("no layout shift on load (Speed Insights CLS 0.88 live): with real scrollbars, the home and the management screens don't jump — the scrollbar space is kept, the plant and the numbers from last time show at once, the counters strip holds its place", async () => {
  const page = await app.page.context().newPage();
  await page.addInitScript(() => {
    window.__cls = 0;
    window.__src = [];
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) {
        if (e.hadRecentInput) continue;
        window.__cls += e.value;
        for (const s of e.sources ?? []) {
          const n = s.node;
          if (n && n.nodeType === 1) window.__src.push(`${e.value.toFixed(3)} ${n.tagName.toLowerCase()}.${String(n.className).split(/\s+/).slice(0, 3).join(".")} "${(n.textContent ?? "").trim().slice(0, 30)}" y${Math.round(s.previousRect.y)}→${Math.round(s.currentRect.y)} h${Math.round(s.previousRect.height)}→${Math.round(s.currentRect.height)}`);
        }
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
  try {
    // ביקור ראשון בלי מדידה: בדיקות אחרות מחליפות את התפקידים של המשתמש (מכירות / ייצור ובחזרה לבעלים), והבית שנשמר
    // בדפדפן הוא של תפקיד אחר — מספר כרטיסים אחר. אצל משתמש אמיתי זה קורה רק כשמשנים לו תפקיד
    await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await page.waitForTimeout(600);
    for (const path of ["/", "/floor", "/", "/floor"]) {
      await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
      await page.waitForTimeout(600);
      const { cls, src } = await page.evaluate(() => ({ cls: window.__cls, src: window.__src }));
      assert.ok(cls < 0.02, `${path}: CLS ${cls.toFixed(3)}\n    ${src.join("\n    ")}`);
    }
    // הפרופיל נשמר בדפדפן: בטעינה הבאה המסך מופיע בלי "טוען את הרצפה…"
    assert.ok(await page.evaluate(() => Boolean(localStorage.getItem("gf-last:profile"))));
  } finally {
    await page.close();
  }
});

/** מודד תזוזות פריסה (CLS) בטעינת כל מסך — עם המקור של כל תזוזה, כדי שהכישלון יגיד מה זז */
async function shiftsOn(paths, viewport, before = async () => {}) {
  const page = await app.page.context().newPage();
  await page.setViewportSize(viewport);
  await page.addInitScript(() => {
    window.__cls = 0;
    window.__shifts = [];
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) {
        if (e.hadRecentInput) continue;
        window.__cls += e.value;
        const src = (e.sources ?? []).map((s) => {
          const n = s.node;
          if (!n || n.nodeType !== 1) return n?.nodeName ?? "?";
          return `${n.tagName.toLowerCase()}${n.className && typeof n.className === "string" ? "." + n.className.split(/\s+/).slice(0, 3).join(".") : ""} "${(n.textContent ?? "").trim().slice(0, 30)}" y${Math.round(s.previousRect.y)}→${Math.round(s.currentRect.y)} h${Math.round(s.previousRect.height)}→${Math.round(s.currentRect.height)} @${Math.round(e.startTime)}`;
        });
        window.__shifts.push(`${e.value.toFixed(3)} ${src.join(" | ")}`);
      }
    }).observe({ type: "layout-shift", buffered: true });
  });
  const found = [];
  try {
    for (const path of paths) {
      await before(page, path);
      await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
      await page.waitForTimeout(800);
      const { cls, shifts } = await page.evaluate(() => ({ cls: window.__cls, shifts: window.__shifts }));
      if (cls >= 0.02) found.push(`${path}: CLS ${cls.toFixed(3)}\n    ${shifts.join("\n    ")}`);
    }
  } finally {
    await page.close();
  }
  return found;
}

test("no layout shift on the phone (Speed Insights 18.10, mobile CLS p75 0.36): the training center, the station queues, a station, approvals and tasks don't jump while they load", async () => {
  const w = await job({ item: "CLS-1", due: "2026-12-01", centers: ["print", "pack"] });
  const paths = ["/learn", "/queue/pack", "/queue/glue", "/queue/prepress", `/station/${w.id}`, "/approvals", "/tasks", "/learn"];
  // ביקור ראשון בטלפון: בלי מה שנשמר בדפדפן מפעם קודמת
  const found = await shiftsOn(paths, { width: 390, height: 844 }, (page, path) => (path === "/learn" ? page.evaluate(() => { try { localStorage.clear(); } catch {} }).catch(() => undefined) : Promise.resolve()));
  assert.equal(found.length, 0, found.join("\n"));
});

test("approvals queue past 100 (18.11, 73 of 173 hidden): the screen says how many it shows out of how many, and 'show more' brings the rest in the same list", async () => {
  const { page, sql } = app;
  const w = await job({ item: "INBOX-1", due: "2026-12-01", centers: ["print", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  await sql`update members set can_approve_mail = true where plant_id = ${plantId}`;
  const owner = (await sql`select user_id from members where plant_id = ${plantId} order by user_id limit 1`)[0].user_id;
  const boxId = `e2e-box-${plantId}`;
  await sql`insert into mailboxes (id, plant_id, user_id, address) values (${boxId}, ${plantId}, ${owner}, ${`inbox-${Date.now()}@client.test`}) on conflict do nothing`;
  for (let i = 0; i < 105; i++) {
    const mid = crypto.randomUUID();
    await sql`insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state)
              values (${mid}, ${plantId}, ${boxId}, ${`e2e-${mid}`}, ${`e2e-${mid}`}, 'buyer@client.test', ${`שאלה ${i}`}, 'מה המצב?', 'processed')`;
    await sql`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status)
              values (${crypto.randomUUID()}, ${plantId}, ${mid}, 'status', ${`שאלת סטטוס ${i}`}, '{}', 'pending')`;
  }
  const n = (await sql`select count(*)::int as n from mail_proposals where plant_id = ${plantId} and status = 'pending'`)[0].n;
  await page.goto(`${BASE}/approvals`, { waitUntil: "networkidle" });
  await page.getByText(`מציג 100 מתוך ${n}`).waitFor();
  const more = page.getByRole("button", { name: `הצג עוד ${Math.min(100, n - 100)}` });
  await more.click();
  const second = Math.min(200, n);
  await page.getByText(`מציג ${second} מתוך ${n}`).waitFor();
  assert.equal(await page.getByTestId("approvals-list").locator(":scope > li").count(), second, "the second page is added under the first");
  if (second === n) assert.equal(await page.getByRole("button", { name: /^הצג עוד/ }).count(), 0, "nothing left, no button");
});

test("approvals says when mail intake is not working (18.11, nothing came in for days and the queue looked normal): a red line above the queue while the order gate's AI is down, gone when it answers again", async () => {
  const { page, sql } = app;
  const w = await job({ item: "INBOX-AI-1", due: "2026-12-01", centers: ["print", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  await sql`update members set can_approve_mail = true where plant_id = ${plantId}`;
  // תיבת ה־Gmail של המפעל (אחת למפעל, user_id = 'gmail'): מחוברת, נמשכה הרגע (לא "נעצרה"), וה־AI לא ענה 3 משיכות ברצף.
  // תיבה שבדיקה אחרת כבר חיברה — חוזרת בסוף למה שהייתה
  const had = (await sql`select id, status, secret_enc, last_ok_pull_at, last_pull_at from mailboxes where plant_id = ${plantId} and user_id = 'gmail'`)[0];
  const boxId = had?.id ?? `e2e-gmail-${plantId}`;
  if (had) await sql`update mailboxes set source = 'gmail', status = 'connected', secret_enc = 'x', last_ok_pull_at = now(), last_pull_at = now() where id = ${boxId}`;
  else
    await sql`insert into mailboxes (id, plant_id, user_id, address, source, status, secret_enc, last_ok_pull_at, last_pull_at)
              values (${boxId}, ${plantId}, 'gmail', ${`orders-${Date.now()}@gmail.com`}, 'gmail', 'connected', 'x', now(), now())`;
  await sql`insert into mail_failures (plant_id, mailbox_id, message_key, attempts, last_error)
            values (${plantId}, ${boxId}, 'ai-down', 3, ${`${new Date().toISOString()}|grok-4.5 ענה 402 (נגמר הקרדיט)`})
            on conflict (mailbox_id, message_key) do update set attempts = 3`;
  try {
    await page.goto(`${BASE}/approvals`, { waitUntil: "networkidle" });
    const alert = page.getByTestId("intake-alert");
    await alert.waitFor();
    const text = await alert.innerText();
    assert.match(text, /ה־AI של שער ההזמנות לא זמין/);
    assert.match(text, /402/);
    assert.match(text, /מיילים חדשים מחכים בתיבה/);
    // ה־AI חזר: הפס יורד
    await sql`delete from mail_failures where mailbox_id = ${boxId} and message_key = 'ai-down'`;
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("button", { name: /^ממתין/ }).first().waitFor();
    assert.equal(await page.getByTestId("intake-alert").count(), 0, "no line when intake works");
  } finally {
    await sql`delete from mail_failures where mailbox_id = ${boxId} and message_key = 'ai-down'`;
    if (had) await sql`update mailboxes set status = ${had.status}, secret_enc = ${had.secret_enc}, last_ok_pull_at = ${had.last_ok_pull_at}, last_pull_at = ${had.last_pull_at} where id = ${boxId}`;
    else await sql`delete from mailboxes where id = ${boxId}`;
  }
});

test("totals check (intake P1-7, Brody 1738 opened at 1.42 instead of 1.55): a proposal whose lines don't add up to the document total has a red badge on /approvals, and the order form warns while its lines differ from the document total", async () => {
  const { page, sql } = app;
  const w = await job({ item: "TOT-1", due: "2026-12-01", centers: ["print", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  await sql`update members set can_approve_mail = true where plant_id = ${plantId}`;
  const owner = (await sql`select user_id from members where plant_id = ${plantId} order by user_id limit 1`)[0].user_id;
  const boxId = `e2e-box-${plantId}`;
  await sql`insert into mailboxes (id, plant_id, user_id, address) values (${boxId}, ${plantId}, ${owner}, ${`inbox-${Date.now()}@client.test`}) on conflict do nothing`;
  // התור של בדיקות קודמות לא מעניין כאן
  await sql`update mail_proposals set status = 'rejected' where plant_id = ${plantId} and status in ('pending', 'blocked')`;
  const stamp = Date.now();
  const order = (no, price, check) => ({
    customer: "לקוח יג בדיקת סכומים", taxId: "", contact: "", phone: "", email: "", address: "", city: "", orderNo: no, openedOn: "", dueDate: "", supplierNo: "", docTitle: "", endCustomer: "", notes: "",
    lines: [{ itemCode: "BOX-1738", barcode: "", description: "קופסה", qty: "15000", unitPrice: price, due: "", details: "" }],
    shipToName: "", shipToContact: "", shipToAddress: "", shipToCity: "", shipToPhone: "", supplierContact: "", supplierEmail: "", registryNote: "",
    docTotals: { subtotal: 23250 }, totalsCheck: check, layoutNotes: check.note ? [check.note] : [],
  });
  const note = "סכום השורות (21,300.00) שונה מלפני מע״מ במסמך (23,250.00), פער 8.4%. לבדוק כמות ומחיר בכל שורה לפני הפתיחה";
  const bad = order(`1738-${stamp}`, "1.42", { ok: false, docTotal: 23250, linesTotal: 21300, gapPct: 8.39, basis: "subtotal", skipped: "", note });
  const good = order(`1739-${stamp}`, "1.55", { ok: true, docTotal: 23250, linesTotal: 23250, gapPct: 0, basis: "subtotal", skipped: "", note: "" });
  for (const o of [bad, good]) {
    const mid = crypto.randomUUID();
    await sql`insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state)
              values (${mid}, ${plantId}, ${boxId}, ${`e2e-${mid}`}, ${`e2e-${mid}`}, 'buyer@client.test', ${`הזמנת טובין ${o.orderNo}`}, 'מצורפת הזמנה', 'processed')`;
    await sql`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, ambiguity, status)
              values (${crypto.randomUUID()}, ${plantId}, ${mid}, 'new_order', ${`הזמנה מהמייל · ${o.orderNo}`}, ${JSON.stringify({ order: o })}, ${o.layoutNotes.join(" · ")}, 'pending')`;
  }
  await page.goto(`${BASE}/approvals`, { waitUntil: "networkidle" });
  const cards = page.getByTestId("approvals-list").locator(":scope > li");
  await cards.first().waitFor();
  assert.equal(await cards.count(), 2);
  const badge = page.getByTestId("totals-badge");
  assert.equal(await badge.count(), 1, "only the order that doesn't add up");
  assert.equal((await badge.innerText()).trim(), "סכום לא תואם למסמך · פער 8.4%");
  const flagged = cards.filter({ has: badge });
  await flagged.getByText(bad.orderNo).first().waitFor();
  await flagged.getByText(/21,300\.00/).first().waitFor();
  assert.match(await badge.evaluate((el) => getComputedStyle(el).backgroundColor), /rgb\(180, 35, 24\)/, "red");

  // במסך פתיחת ההזמנה: ההזמנה שנקראה נכון, ואז מחיר שהוקלד אחרת — האזהרה מופיעה עד שהסכום חוזר להתאים
  await page.evaluate((o) => window.sessionStorage.setItem("nativ-mail-order", JSON.stringify(o)), good);
  await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
  await page.waitForFunction((v) => [...document.querySelectorAll("input")].some((i) => i.value === v), good.orderNo);
  const gap = page.getByTestId("doc-total-gap");
  assert.equal(await gap.count(), 0, "1.55 × 15,000 = 23,250, as in the document");
  const price = page.getByLabel("מחיר יח׳ שורה 1");
  await price.fill("1.42");
  await price.press("Tab");
  await gap.waitFor();
  assert.match(await gap.innerText(), /23,250/);
  assert.match(await gap.innerText(), /8\.4%/);
  await price.fill("1.55");
  await price.press("Tab");
  await gap.waitFor({ state: "detached" });
});

test("approvals: an order whose number is already opened (intake P1-8) — an update shows what changed line by line with the WO, 'already opened' links to its WO and closes in one click without opening anything, and 'new order anyway' needs a reason", async () => {
  const { page, sql } = app;
  const w = await job({ item: "UPD-1", due: "2026-12-01", centers: ["print", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  await sql`update members set can_approve_mail = true where plant_id = ${plantId}`;
  await sql`update mail_proposals set status = 'rejected' where plant_id = ${plantId} and status in ('pending', 'blocked')`;
  const owner = (await sql`select user_id from members where plant_id = ${plantId} order by user_id limit 1`)[0].user_id;
  // תיבה אחת למשתמש במפעל (unique plant_id + user_id): אותה תיבה של שאר בדיקות התור, אחרת ההוספה מדולגת וההודעות נופלות על המפתח
  const boxId = `e2e-box-${plantId}`;
  await sql`insert into mailboxes (id, plant_id, user_id, address) values (${boxId}, ${plantId}, ${owner}, ${`upd-${Date.now()}@client.test`}) on conflict do nothing`;
  const known = (kind, diffs) => ({
    kind, orderNo: `PO-${w.jobNo}`, customer: "לקוח דפדפן", state: "open", jobs: [{ jobNo: w.jobNo, screen: "floor", itemCode: "UPD-1", qty: 1000 }],
    diffs, markers: kind === "update" ? ["change"] : [], basis: "order", summary: "", text: "",
  });
  const add = async (kind, subject, diffs) => {
    const mid = crypto.randomUUID();
    const id = crypto.randomUUID();
    await sql`insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state)
              values (${mid}, ${plantId}, ${boxId}, ${`e2e-${mid}`}, ${`e2e-${mid}`}, 'buyer@client.test', ${subject}, 'מצורפת הזמנה', 'processed')`;
    await sql`insert into mail_proposals (id, plant_id, message_id, kind, confidence, summary, payload, status)
              values (${id}, ${plantId}, ${mid}, ${kind}, 0.8, ${subject}, ${JSON.stringify({ order: { customer: "לקוח דפדפן", orderNo: `PO-${w.jobNo}`, lines: [] }, duplicates: [], update: known(kind, diffs) })}, 'pending')`;
    return id;
  };
  const updateId = await add("update", "עדכון כמות להזמנה", [{ line: "UPD-1", jobNo: w.jobNo, field: "qty", change: "changed", old: "1,000", new: "2,500" }]);
  const sameId = await add("already_open", "אותה הזמנה שוב", []);
  await page.goto(`${BASE}/approvals`, { waitUntil: "networkidle" });

  // העדכון: מה השתנה, מול מה שהיה, עם הפקע; אין כפתור שפותח הזמנה
  const upd = page.getByTestId("approvals-list").locator(":scope > li").filter({ hasText: "עדכון כמות להזמנה" });
  await upd.getByText("עדכון להזמנה קיימת", { exact: true }).waitFor();
  const row = upd.getByTestId("mail-order-update-diff").locator("tbody tr");
  assert.equal(await row.count(), 1);
  const cells = (await row.locator("td").allInnerTexts()).map((s) => s.trim());
  assert.equal(cells[1], "כמות");
  assert.equal(cells[2], "1,000");
  assert.equal(cells[3], "2,500");
  assert.match(cells[0], new RegExp(`UPD-1.*פקע ${w.jobNo}`));
  assert.equal(await upd.getByRole("button", { name: /פתיחת טיוטת הזמנה/ }).count(), 0);
  await upd.getByRole("button", { name: "העדכון טופל" }).waitFor();

  // "כבר נפתחה": קישור לפקע, וסגירה בלחיצה אחת — שום הזמנה לא נפתחת
  const same = page.getByTestId("approvals-list").locator(":scope > li").filter({ hasText: "אותה הזמנה שוב" });
  assert.equal(await same.getByTestId("mail-order-update").getAttribute("data-kind"), "already_open");
  assert.match(await same.getByRole("link", { name: `פקע ${w.jobNo}` }).getAttribute("href"), new RegExp(`^/lookup\\?woNo=.*${w.jobNo}`));
  const orders = (await sql`select count(*)::int as n from orders where plant_id = ${plantId}`)[0].n;
  await same.getByRole("button", { name: "סגירה: כבר נפתחה" }).click();
  await page.getByText(/כבר נפתחה: הזמנה PO-.* נסגר בלי פתיחה/).first().waitFor();
  assert.equal((await sql`select status from mail_proposals where id = ${sameId}`)[0].status, "approved");
  assert.equal((await sql`select count(*)::int as n from orders where plant_id = ${plantId}`)[0].n, orders);

  // "הזמנה חדשה בכל זאת": רק עם סיבה, ואז היא הזמנה חדשה בתור
  const again = page.getByTestId("approvals-list").locator(":scope > li").filter({ hasText: "עדכון כמות להזמנה" });
  await again.getByRole("button", { name: "הזמנה חדשה בכל זאת" }).click();
  const confirm = again.getByRole("button", { name: "זו הזמנה חדשה — להחזיר לתור" });
  assert.equal(await confirm.isDisabled(), true, "no reason yet");
  await again.getByRole("textbox").fill("מנה נוספת באותו מספר");
  await confirm.click();
  await page.getByText("סומן שזו לא כפילות").first().waitFor();
  assert.equal((await sql`select kind from mail_proposals where id = ${updateId}`)[0].kind, "new_order");
});

test("approvals queue, the rest of the inbox screen (intake P2): the card names the customer by the cards and says the order is already opened with its WO; one click rejects it as a duplicate; a reading with no lines says so; a search keeps its filter in the address; several are rejected at once with one reason; nothing scrolls sideways on a phone", async () => {
  const { page, sql } = app;
  const w = await job({ item: "INB2-1", due: "2026-12-01", centers: ["print", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  await sql`update members set can_approve_mail = true where plant_id = ${plantId}`;
  await sql`update mail_proposals set status = 'rejected' where plant_id = ${plantId} and status in ('pending', 'blocked')`;
  const owner = (await sql`select user_id from members where plant_id = ${plantId} order by user_id limit 1`)[0].user_id;
  // תיבה אחת למשתמש במפעל (unique plant_id + user_id): אותה תיבה של שאר בדיקות התור
  const boxId = `e2e-box-${plantId}`;
  await sql`insert into mailboxes (id, plant_id, user_id, address) values (${boxId}, ${plantId}, ${owner}, ${`inbox-${Date.now()}@client.test`}) on conflict do nothing`;
  const stamp = Date.now();
  const add = async (subject, order, gate) => {
    const mid = crypto.randomUUID();
    const id = crypto.randomUUID();
    await sql`insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, received_at)
              values (${mid}, ${plantId}, ${boxId}, ${`e2e-${mid}`}, ${`e2e-${mid}`}, 'buyer@client.test', ${subject}, 'מצורפת הזמנה', 'processed', now())`;
    await sql`insert into mail_proposals (id, plant_id, message_id, kind, confidence, summary, payload, status)
              values (${id}, ${plantId}, ${mid}, 'new_order', 0.8, ${subject}, ${JSON.stringify({ order, ...(gate ? { gate } : {}) })}, 'pending')`;
    return id;
  };
  const line = { itemCode: "INB2-1", barcode: "", description: "קופסה", qty: "1000", unitPrice: "", due: "", details: "" };
  // כרטיס לקוח ל"לקוח דפדפן" (אם בדיקה אחרת עוד לא פתחה אותו)
  await sql`insert into customers (id, plant_id, name) select ${crypto.randomUUID()}, ${plantId}, 'לקוח דפדפן' where not exists (select 1 from customers where plant_id = ${plantId} and name = 'לקוח דפדפן')`;
  // הפקע של job() נפתחה להזמנה PO-<jobNo> של "לקוח דפדפן": אותה הזמנה מגיעה שוב במייל
  const dupId = await add(`הזמנה שכבר נפתחה ${stamp}`, { customer: "לקוח דפדפן", taxId: "", orderNo: `PO-${w.jobNo}`, lines: [line] });
  const failedId = await add(`הזמנת טובין שלא נקראה ${stamp}`, { customer: "לקוח דפדפן", taxId: "", orderNo: `T-${stamp}`, lines: [] }, { isOrder: true, items: [{ item: "MY135788", qty: "2,000" }] });
  const junk1 = await add(`ניוזלטר א ${stamp}`, { customer: "", taxId: "", orderNo: "", lines: [line] });
  const junk2 = await add(`ניוזלטר ב ${stamp}`, { customer: "", taxId: "", orderNo: "", lines: [line] });

  await page.goto(`${BASE}/approvals`, { waitUntil: "networkidle" });
  const cards = page.getByTestId("approvals-list").locator(":scope > li");
  const dup = cards.filter({ hasText: `הזמנה שכבר נפתחה ${stamp}` });
  // הלקוח לפי הכרטיסים, וההזמנה הקיימת עם קישור לפקע
  assert.equal(await dup.getByTestId("card-customer").getAttribute("data-by"), "name");
  const box = dup.getByTestId("card-existing");
  assert.equal(await box.getAttribute("data-same"), "yes");
  assert.match(await box.innerText(), new RegExp(`כבר נפתחה: הזמנה PO-${w.jobNo}`));
  assert.match(await box.getByRole("link", { name: `פקע ${w.jobNo}` }).getAttribute("href"), new RegExp(`^/lookup\\?woNo=.*${w.jobNo}`));

  // הקריאה נכשלה: נאמר במפורש, עם מה שנראה במייל, ובלי טיוטה ריקה
  const failed = cards.filter({ hasText: `הזמנת טובין שלא נקראה ${stamp}` });
  const said = await failed.getByTestId("card-read-failed").innerText();
  assert.match(said, /לא נקראו שורות מהמסמך/);
  assert.match(said, /MY135788 × 2,000/);
  await failed.getByTestId("card-read-failed").getByRole("button", { name: "קריאה מחדש" }).waitFor();

  // דחייה ככפילות בלחיצה אחת: נדחית עם הפקע בסיבה, והמסנן לא לומד "לא הזמנה"
  await box.getByRole("button", { name: "דחייה ככפילות" }).click();
  await page.getByText(/נדחה ככפילות: ההזמנה כבר נפתחה/).first().waitFor();
  const rejected = (await sql`select status, reason from mail_proposals where id = ${dupId}`)[0];
  assert.equal(rejected.status, "rejected");
  assert.match(rejected.reason, new RegExp(`^כפילות: הזמנה PO-${w.jobNo} כבר נפתחה \\(פקע ${w.jobNo}\\)`));
  assert.equal((await sql`select count(*)::int as n from mail_examples where plant_id = ${plantId} and note like 'כפילות%'`)[0].n, 0);

  // חיפוש: נשלח ב"חיפוש", נשאר בכתובת, והמסך אומר כמה מתאימים מתוך כמה
  await page.getByTestId("approvals-q").fill(`ניוזלטר א ${stamp}`);
  await page.getByTestId("approvals-filters").getByRole("button", { name: "חיפוש" }).click();
  await page.waitForURL(/[?&]q=/);
  await page.getByText(/מציג 1 מתוך 1 שמתאימים לסינון \(3 בלשונית\)/).waitFor();
  assert.equal(await cards.count(), 1);
  await page.reload({ waitUntil: "networkidle" });
  await page.getByText(/מציג 1 מתוך 1 שמתאימים לסינון/).waitFor();
  assert.equal(await page.getByTestId("approvals-q").inputValue(), `ניוזלטר א ${stamp}`, "the filter came back from the address");
  await page.getByTestId("approvals-filters").getByRole("button", { name: "ניקוי" }).click();
  await page.getByText("מציג 3 מתוך 3").waitFor();

  // כמה יחד: בוחרים שניים, סיבה אחת, "לא רלוונטי" — שניהם נדחים עם הסיבה, והשלישי נשאר
  assert.equal(await page.getByTestId("approvals-bulk").count(), 0, "no bar before anything is picked");
  for (const subject of [`ניוזלטר א ${stamp}`, `ניוזלטר ב ${stamp}`]) await cards.filter({ hasText: subject }).getByTestId("approvals-pick").check();
  const bar = page.getByTestId("approvals-bulk");
  assert.equal((await bar.getByTestId("approvals-bulk-count").innerText()).trim(), "נבחרו 2");
  const notRelevant = bar.getByRole("button", { name: "לא רלוונטי" });
  assert.equal(await notRelevant.isDisabled(), true, "a reason is required");
  assert.equal(await bar.getByRole("button", { name: /אישור/ }).count(), 0, "nothing is approved in bulk");
  await bar.getByRole("textbox").fill("דיוור של ספק");
  await notRelevant.click();
  await page.getByText("נדחו 2 הצעות ונרשמו ביומן").waitFor();
  const done = await sql`select id, status, reason from mail_proposals where id in (${junk1}, ${junk2})`;
  assert.deepEqual(done.map((r) => [r.status, r.reason]), [["rejected", "לא רלוונטי: דיוור של ספק"], ["rejected", "לא רלוונטי: דיוור של ספק"]]);
  assert.equal((await sql`select status from mail_proposals where id = ${failedId}`)[0].status, "pending");
  await page.getByText("מציג 1 מתוך 1").waitFor();

  // בטלפון: הסינון, הכרטיס ופס הבחירה לא מרחיבים את הדף
  await page.setViewportSize({ width: 390, height: 844 });
  try {
    await page.getByTestId("approvals-select-all").check();
    await page.getByTestId("approvals-bulk").waitFor();
    const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert.ok(wide <= 1, `the page is ${wide}px wider than the phone`);
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("approvals: the Hashavshevet check before a new order (18.11, item 3c6a8295 — 'no Gold Flow WO for this PO' is not enough): the card says it was not checked, approving asks first, the check waits for the server and then lists the documents in red, opening anyway is recorded, and one click rejects it as a duplicate", async () => {
  const { page, sql } = app;
  const { createHash, randomBytes } = await import("node:crypto");
  const w = await job({ item: "HASH-1", due: "2026-12-01", centers: ["print", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  await sql`update members set can_approve_mail = true where plant_id = ${plantId}`;
  await sql`update mail_proposals set status = 'rejected' where plant_id = ${plantId} and status in ('pending', 'blocked')`;
  const owner = (await sql`select user_id from members where plant_id = ${plantId} order by user_id limit 1`)[0].user_id;
  const boxId = `e2e-box-${plantId}`;
  await sql`insert into mailboxes (id, plant_id, user_id, address) values (${boxId}, ${plantId}, ${owner}, ${`inbox-${Date.now()}@client.test`}) on conflict do nothing`;
  await sql`insert into customers (id, plant_id, name) select ${crypto.randomUUID()}, ${plantId}, 'לקוח דפדפן' where not exists (select 1 from customers where plant_id = ${plantId} and name = 'לקוח דפדפן')`;
  // המפעל מחובר לחשבשבת: מפתח של הסוכן בשרת. בסוף הבדיקה החיבור יורד, כדי שבדיקות אחרות של התור יישארו כמו שהן
  const had = (await sql`select token_hash from hash_sync where plant_id = ${plantId}`)[0];
  const token = `nhs_${randomBytes(24).toString("hex")}`;
  await sql`insert into hash_sync (plant_id, token_hash, mode) values (${plantId}, ${createHash("sha256").update(token).digest("hex")}, 'dry')
            on conflict (plant_id) do update set token_hash = excluded.token_hash`;
  // הסוכן בשרת, מדומה: אותן כתובות שהסוכן האמיתי פונה אליהן (next / answer), עם המפתח שלו
  const post = async (action, body) => (await page.request.post(`${BASE}/api/hash-query/${action}`, { headers: { authorization: `Bearer ${token}` }, data: body })).json();
  const stamp = String(Date.now()).slice(-7);
  const line = { itemCode: "HASH-1", barcode: "", description: "שקית", qty: "1150", unitPrice: "", due: "", details: "" };
  const add = async (subject, orderNo, hashCheck) => {
    const mid = crypto.randomUUID();
    const id = crypto.randomUUID();
    await sql`insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, received_at)
              values (${mid}, ${plantId}, ${boxId}, ${`e2e-${mid}`}, ${`e2e-${mid}`}, 'buyer@client.test', ${subject}, 'מצורפת הזמנה', 'processed', now())`;
    await sql`insert into mail_proposals (id, plant_id, message_id, kind, confidence, summary, payload, status)
              values (${id}, ${plantId}, ${mid}, 'new_order', 0.8, ${subject}, ${JSON.stringify({ order: { customer: "לקוח דפדפן", taxId: "", orderNo, lines: [line] }, ...(hashCheck ? { hashCheck } : {}) })}, 'pending')`;
    return id;
  };
  const no = `77${stamp}`;
  const askedId = await add(`הזמנה לבדיקת חשבשבת ${stamp}`, no);
  const clearNo = `88${stamp}`;
  await add(`הזמנה שנבדקה ואין ${stamp}`, clearNo, { at: new Date().toISOString(), by: "מנהל", orderNos: [clearNo], state: "none", docs: [] });
  try {
    // הסוכן בשרת פנה עכשיו: מחובר
    await post("next", {});
    await page.goto(`${BASE}/approvals`, { waitUntil: "networkidle" });
    const cards = page.getByTestId("approvals-list").locator(":scope > li");
    const card = cards.filter({ hasText: `הזמנה לבדיקת חשבשבת ${stamp}` });
    const hash = card.getByTestId("card-hash");
    assert.equal(await hash.getAttribute("data-state"), "unchecked");
    assert.match(await hash.innerText(), /לא נבדק בחשבשבת/);

    // אישור של הזמנה שלא נבדקה: קודם שואלים, ושום טיוטה לא נפתחת
    await card.getByRole("button", { name: "אישור — פתיחת טיוטת הזמנה" }).click();
    assert.match(await card.getByTestId("card-hash-ask").innerText(), /עוד לא נבדקה בחשבשבת/);
    assert.match(page.url(), /\/approvals/);

    // בטלפון: השורה, השאלה והכפתורים לא מרחיבים את הדף
    await page.setViewportSize({ width: 390, height: 844 });
    try {
      await card.getByTestId("card-hash-open-anyway").waitFor();
      const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
      assert.ok(wide <= 1, `the page is ${wide}px wider than the phone`);
    } finally {
      await page.setViewportSize({ width: 1400, height: 900 });
    }

    // הבדיקה: בזמן שהשאלה מחכה לשרת המסך אומר את זה, והכפתורים האחרים בכרטיס עובדים
    await hash.getByTestId("card-hash-check").click();
    await card.getByTestId("card-hash-waiting").waitFor();
    assert.match(await card.getByTestId("card-hash-waiting").innerText(), /השרת מתעורר — לפעמים זה לוקח עד דקה וחצי/);
    assert.equal(await card.getByRole("button", { name: "ביטול" }).isDisabled(), false);
    // הסוכן עונה: הזמנה ותעודת משלוח של אותו לקוח עם המספר, ומסמך של לקוח אחר שהמספר הוא המספר שלו עצמו
    let answered = 0;
    for (let i = 0; i < 100 && !answered; i += 1) {
      for (const r of (await post("next", {})).requests.filter((x) => x.params.kind === "search")) {
        assert.deepEqual([r.params.q, r.params.all], [no, true], "one read-only search by the order number, over all years");
        await post("answer", {
          id: r.id,
          ok: true,
          data: {
            accounts: [],
            lines: [],
            items: [],
            docs: [
              { id: 1, type: 6, typeName: "הזמנה", number: 22505, date: "2026-10-12", accountKey: "10122", accountName: "לקוח דפדפן", customerPo: no, cancelled: 0 },
              { id: 2, type: 10, typeName: "תעודת משלוח", number: 83283, date: "2026-10-20", accountKey: "10122", accountName: "לקוח דפדפן", customerPo: `PO ${no}`, cancelled: 0 },
              { id: 3, type: 6, typeName: "הזמנה", number: Number(no), date: "2026-09-01", accountKey: "10400", accountName: "לקוח אחר", customerPo: "9933", cancelled: 0 },
            ],
          },
        });
        answered += 1;
      }
      if (!answered) await new Promise((res) => setTimeout(res, 100));
    }
    assert.equal(answered, 1);
    await card.locator('[data-testid="card-hash"][data-state="found"]').waitFor();
    assert.match(await hash.innerText(), new RegExp(`נמצא בחשבשבת להזמנה ${no}`));
    assert.deepEqual((await hash.getByTestId("card-hash-docs").locator("li").allInnerTexts()).map((x) => x.trim()), [
      `תעודת משלוח 83283 · ${"20/10/2026"} · לקוח דפדפן`,
      `הזמנה 22505 · ${"12/10/2026"} · לקוח דפדפן`,
    ]);
    assert.equal(await hash.getAttribute("role"), "alert", "raised as an alert, in the red frame");

    // נמצא בחשבשבת: אישור שואל שוב, ופתיחה בכל זאת נרשמת על שם המאשר
    await card.getByRole("button", { name: "אישור — פתיחת טיוטת הזמנה" }).click();
    assert.match(await card.getByTestId("card-hash-ask").innerText(), /כבר קיימת בחשבשבת/);
    await card.getByTestId("card-hash-open-anyway").click();
    await page.waitForURL(/\/order/);
    const override = await sql`select detail, user_name from mail_events where plant_id = ${plantId} and proposal_id = ${askedId} and action = 'hash_override'`;
    assert.equal(override.length, 1);
    assert.match(override[0].detail, new RegExp(`נמצא בחשבשבת להזמנה ${no}: תעודת משלוח 83283 · הזמנה 22505`));

    // הזמנה שנבדקה ואין לה מסמך: נפתחת בלי שאלה
    await page.goto(`${BASE}/approvals`, { waitUntil: "networkidle" });
    const clear = cards.filter({ hasText: `הזמנה שנבדקה ואין ${stamp}` });
    assert.equal(await clear.getByTestId("card-hash").getAttribute("data-state"), "none");
    assert.match(await clear.getByTestId("card-hash").innerText(), new RegExp(`אין בחשבשבת מסמך להזמנה ${clearNo}`));
    await clear.getByRole("button", { name: "אישור — פתיחת טיוטת הזמנה" }).click();
    await page.waitForURL(/\/order/);

    // דחייה ככפילות בלחיצה אחת מתוך שורת חשבשבת: הסיבה נוקבת במסמך, והמסנן לא לומד "לא הזמנה"
    await page.goto(`${BASE}/approvals`, { waitUntil: "networkidle" });
    await cards.filter({ hasText: `הזמנה לבדיקת חשבשבת ${stamp}` }).getByTestId("card-hash-reject").click();
    await page.getByText(/נדחה ככפילות: ההזמנה כבר בחשבשבת/).first().waitFor();
    const rejected = (await sql`select status, reason from mail_proposals where id = ${askedId}`)[0];
    assert.deepEqual([rejected.status, rejected.reason], ["rejected", `כפילות: הזמנה ${no} כבר בחשבשבת (תעודת משלוח 83283 · הזמנה 22505)`]);
  } finally {
    if (had) await sql`update hash_sync set token_hash = ${had.token_hash} where plant_id = ${plantId}`;
    else await sql`delete from hash_sync where plant_id = ${plantId}`;
    await sql`update mail_proposals set status = 'rejected' where plant_id = ${plantId} and status in ('pending', 'blocked')`;
  }
});

test("no layout shift on the office screens (Speed Insights 18.10, desktop CLS p75 1.0): management, open / release, lookup, dies, the print queue, gantt and shipping don't jump while they load", async () => {
  const w = await job({ item: "CLS-2", due: "2026-12-01", centers: ["print", "pack"] });
  const paths = ["/", "/floor", "/manage", "/open", "/release", "/lookup", `/lookup?wo=${w.id}`, "/dies", "/queue/print", "/chart", "/ship", `/station/${w.id}`];
  const found = await shiftsOn(paths, { width: 1440, height: 900 });
  assert.equal(found.length, 0, found.join("\n"));
});

test("a combination sits on one screen (owner 4.11, COMB/0028 on both: 'הפקע אמורה להיות בשחרור - באג השאיר אותה גם בפתיחה - זה לא תקין - זו כפילות'): merged — its rows leave the open screen and it waits on release; marking it there shows its jobs; one taken out returns to the open screen, the rest stay; a search on the open screen says where the rest went; the delete window takes it apart", async () => {
  const { page, sql } = app;
  const rows = [];
  for (const item of ["ONE-A", "ONE-B", "ONE-C"]) {
    const jobNo = String(880000 + Math.floor(Math.random() * 9999));
    await app.call(API, "createOrder", { jobNo, orderNo: `ONE-${jobNo}`, customer: "לקוח איחוד אחד", itemCode: `${item}-${jobNo}`, description: "מוצר", qty: 1000, gross: 1000, dueDate: "2036-12-01" });
    rows.push(jobNo);
  }
  await page.goto(`${BASE}/open`, { waitUntil: "networkidle" });
  for (const n of rows) await page.getByRole("checkbox", { name: `בחירת פקע ${n}` }).check();
  await page.getByRole("button", { name: "איחוד פקעות" }).click();
  await page.getByRole("button", { name: "פתיחת פקע מאוחדת" }).click();
  await page.getByText("נפתח איחוד · ממתין במסך השחרור").waitFor();
  for (const n of rows) await page.getByRole("checkbox", { name: `בחירת פקע ${n}` }).waitFor({ state: "detached" });
  assert.equal(await page.getByRole("checkbox", { name: /בחירת איחוד/ }).count(), 0, "no combination row on the open screen");

  // a search for a job that went into it says where it is
  await page.goto(`${BASE}/open?jobs=${encodeURIComponent(JSON.stringify(rows[0]))}`, { waitUntil: "networkidle" });
  const note = page.getByRole("group", { name: "לא ממתינות כאן" });
  await note.getByText(`פקע ${rows[0]} באיחוד, במסך השחרור`).waitFor();
  await note.getByRole("link", { name: "למסך השחרור" }).click();

  // the link lands on the combination, marked
  const parts = page.getByRole("group", { name: "הפקעות באיחוד" });
  await parts.waitFor();
  for (const n of rows) await parts.getByText(n, { exact: true }).waitFor();
  page.once("dialog", (d) => d.accept());
  await parts.getByRole("button", { name: `הוצאת פקע ${rows[2]} מהאיחוד` }).click();
  await parts.getByText(rows[2], { exact: true }).waitFor({ state: "detached" });
  await page.getByText(new RegExp(`פקע ${rows[2]} יצאה מהאיחוד .* חזרו למסך הפתיחה: ${rows[2]}`)).waitFor();

  await page.goto(`${BASE}/open`, { waitUntil: "networkidle" });
  await page.getByRole("checkbox", { name: `בחירת פקע ${rows[2]}` }).waitFor();
  assert.equal(await page.getByRole("checkbox", { name: `בחירת פקע ${rows[0]}` }).count(), 0);

  // the delete window takes the rest apart: both back on the open screen
  const [{ id: parentId }] = await sql`select w.id from work_orders w join wo_parts p on p.parent_wo_id = w.id join orders o on o.id = p.order_id where o.job_no = ${rows[0]} and w.status = 'draft' limit 1`;
  await page.goto(`${BASE}/release?wo=${parentId}`, { waitUntil: "networkidle" });
  await parts.waitFor();
  await page.getByRole("button", { name: "מחיקה", exact: true }).click();
  await page.getByRole("button", { name: /החזרה למסך הפתיחה/ }).first().click();
  await page.getByText(/חזרו למסך הפתיחה/).waitFor();
  await page.goto(`${BASE}/open`, { waitUntil: "networkidle" });
  for (const n of rows) await page.getByRole("checkbox", { name: `בחירת פקע ${n}` }).waitFor();
});

test("the process screen of a combination (owner 4.11: 'לצמצם את כל האיזור הריק והפקעות צריכות להראות גם את עמודת הפרטים - כרגע לא ניתן לזהות כל פקע שתיהן ניראות זהות מהתיאור'): each job's fold has its number and details, no ×0, and an open job's board starts right under its line", async () => {
  const { page, sql } = app;
  const ids = [];
  const nos = [];
  for (const lot of ["תחתית", "מכסה"]) {
    const jobNo = String(880000 + Math.floor(Math.random() * 9999));
    const { id } = await app.call(API, "createOrder", { jobNo, orderNo: `TWIN-${jobNo}`, customer: "לקוח תאומים", itemCode: "Dot166270", description: "מארז עוגיות", qty: 5000, gross: 5000, dueDate: "2036-12-01" });
    await sql`update orders set lot = ${lot} where id = ${id}`;
    ids.push(id);
    nos.push(jobNo);
  }
  const merged = await app.call(API, "mergeOrders", { name: "", parts: ids.map((orderId) => ({ orderId, qty: 5000, ups: 1 })) });
  await page.goto(`${BASE}/route/${merged.id}`, { waitUntil: "networkidle" });
  const fold = (no) => page.getByRole("button", { name: new RegExp(`^. *${no} · מארז עוגיות`) });
  await fold(nos[0]).getByText("פרטים: תחתית").waitFor();
  await fold(nos[1]).getByText("פרטים: מכסה").waitFor();
  assert.equal(await page.getByText("×0").count(), 0, "no ×0 on one item");
  // הלוח הראשי של האיחוד גם הוא בלי שורות ריקות, כבר בפתיחת המסך
  const mainHint = page.getByText("כל התחנות, כל אחת במקום קבוע").first();
  const mainFold = page.getByRole("button", { name: /כל התהליך/ });
  const top = (await mainHint.boundingBox()).y - ((await mainFold.boundingBox()).y + (await mainFold.boundingBox()).height);
  assert.ok(top < 140, `no empty rows on the main board: ${top}px`);
  await fold(nos[0]).click();
  const line = page.getByText(/בחרו ניתוב|ממשיכה בתהליך/).first();
  const hint = page.getByText("כל התחנות, כל אחת במקום קבוע").last();
  const gap = (await hint.boundingBox()).y - ((await line.boundingBox()).y + (await line.boundingBox()).height);
  assert.ok(gap < 40, `no empty rows above the job's board: ${gap}px`);
  // מה שנבחר עולה מעל הלוח, והמעטפת של הפקע נשארת
  const box = page.locator("section").filter({ has: fold(nos[0]) });
  await box.getByRole("button", { name: "הדפסה", exact: true }).click();
  await box.getByText("ניתוב משלה").first().waitFor();
  // סיכום מפרט ארוך במקום פרטים: שתי שורות, לא קיר טקסט
  await sql`update orders set lot = '', details = ${"הזמנת רכש · קרטון 350 גרם · הדפסה 4/0 · ".repeat(12)} where id = ${ids[1]}`;
  await page.reload({ waitUntil: "networkidle" });
  const tall = await fold(nos[1]).boundingBox();
  assert.ok(tall.height < 120, `a long summary stays short: ${tall.height}px`);
  // on the release screen too
  await sql`update orders set lot = 'מכסה' where id = ${ids[1]}`;
  await page.goto(`${BASE}/release?wo=${merged.id}`, { waitUntil: "networkidle" });
  const parts = page.getByRole("group", { name: "הפקעות באיחוד" });
  await parts.getByText("תחתית").waitFor();
  await parts.getByText("מכסה").waitFor();
});

test("a slot plan that gives each job a sheet of its own (owner 4.11: 'שובץ ומיד נעלם - תקן את הבאג', 193361 + 193362): both jobs stay on the release screen as regular jobs, with their sheets and places, and don't go back to the open screen", async () => {
  const { page } = app;
  const parts = [];
  const nos = [];
  for (const [i, qty] of [6000, 5000].entries()) {
    const jobNo = String(880000 + Math.floor(Math.random() * 9999));
    const { id } = await app.call(API, "createOrder", { jobNo, orderNo: `SPLIT-${jobNo}`, customer: "לקוח שיבוץ", itemCode: `SPLIT-${i}-${jobNo}`, description: "מוצר", qty, gross: qty, dueDate: "2036-12-01" });
    parts.push({ orderId: id, qty, ups: 1 });
    nos.push(jobNo);
  }
  const merged = await app.call(API, "mergeOrders", { name: "", parts });
  await page.goto(`${BASE}/release?wo=${merged.id}`, { waitUntil: "networkidle" });
  const panel = page.getByRole("region", { name: "שיבוץ לפי מקומות" });
  await panel.waitFor();
  await panel.getByLabel("יחידות על הגיליון").fill("6");
  await panel.getByLabel("גיליונות בסט 2").waitFor();
  page.once("dialog", (d) => d.accept());
  await panel.getByRole("button", { name: /^החל שיבוץ/ }).click();
  await page.getByText(/שובץ לפי 6 מקומות/).waitFor();
  for (const no of nos) await page.locator(`#rel-${(await app.sql`select id from work_orders where wo_no = ${no} and status = 'draft'`)[0].id}`).waitFor();
  await page.goto(`${BASE}/open`, { waitUntil: "networkidle" });
  for (const no of nos) assert.equal(await page.getByRole("checkbox", { name: `בחירת פקע ${no}` }).count(), 0, `${no} isn't back on the open screen`);
});

test("combination panel: the name 'COMB/… · DGLW6583 · 3 תאריכים' keeps the 3 next to 'תאריכים' (direction by content, in the box and in table cells — the cell stays right-aligned); two-sided has no per-side choice — one copy box that says what side B gets", async () => {
  const { page, sql } = app;
  const rows = [];
  for (const due of ["2027-04-02", "2027-06-02", "2027-09-02"]) {
    const jobNo = String(880000 + Math.floor(Math.random() * 9999));
    const { id } = await app.call(API, "createOrder", { jobNo, orderNo: "UDO2602266", customer: "לקוח ט", itemCode: "PAC16002-D3", description: "PAC STAGE, WHITE - מבלט: DGLW6584", qty: 1000, gross: 1000, dueDate: due });
    await sql`update orders set due_date = ${due} where id = ${id}`;
    rows.push(jobNo);
  }
  await page.goto(`${BASE}/open`, { waitUntil: "networkidle" });
  for (const n of rows) await page.getByRole("checkbox", { name: `בחירת פקע ${n}` }).check();
  await page.getByRole("button", { name: "איחוד פקעות" }).click();
  await page.waitForFunction(() => [...document.querySelectorAll("input")].some((i) => / · 3 תאריכים$/.test(i.value)));
  const look = await page.evaluate(() => {
    const input = [...document.querySelectorAll("input")].find((i) => /תאריכים$/.test(i.value));
    const td = [...document.querySelectorAll("td")].find((c) => c.textContent.includes("PAC STAGE, WHITE"));
    return { input: getComputedStyle(input).unicodeBidi, td: getComputedStyle(td).unicodeBidi, tdAlign: getComputedStyle(td).textAlign, tdDir: getComputedStyle(td).direction };
  });
  assert.equal(look.input, "plaintext", "the name box orders by its content");
  assert.equal(look.td, "plaintext", "table cells order by their content");
  assert.equal(look.tdDir, "rtl");
  assert.ok(["right", "match-parent", "start"].includes(look.tdAlign), `cell alignment stays as the page: ${look.tdAlign}`);
  await page.getByText("דו צדדי (צד א׳").click();
  const panel = page.locator("section").filter({ hasText: "פקע אחת, כמה חלקים" }).first();
  await panel.getByText(/צד ב׳ \(נפתח עם D\): ממקור דו צדדי — כל צד מקבל את שלו; ממקור רגיל או קומבינציה — צד ב׳ מקבל תהליך ומאפיינים זהים/).waitFor();
  assert.equal(await panel.getByText("צד ב׳ · נפתח עם D").count(), 0, "no side B box to choose");
  assert.equal(await panel.getByText("העתקה לאיחוד", { exact: true }).count(), 1, "one copy box");
  // חץ החזרה: הפעולה האחרונה — סוגר את חלון האיחוד, בלי לצאת מהמסך (בעלים 3.11)
  await page.locator("header").getByRole("button", { name: "חזרה" }).click();
  await page.locator(".shell-top h1", { hasText: "פתיחת פקע חדשה" }).waitFor();
  assert.match(page.url(), /\/open/);
});

test("dies warehouse: 'מבלט חדש' — DOT and location are required (said in the window), saving opens the die's window with its place, and it is in the list", async () => {
  const { page, sql } = app;
  const no = String(Math.floor(Math.random() * 899999) + 100000);
  await page.goto(`${BASE}/dies`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "מבלט חדש" }).click();
  const box = page.getByRole("dialog", { name: "מבלט חדש" });
  await box.waitFor();
  await box.getByRole("button", { name: "שמירה במחסן" }).click();
  await box.getByRole("alert").filter({ hasText: "רשמו מספר DOT" }).waitFor();
  await box.getByLabel("DOT *").fill(`DOT${no}`);
  await box.getByRole("button", { name: "שמירה במחסן" }).click();
  await box.getByRole("alert").filter({ hasText: "רשמו איפה המבלט נשמר" }).waitFor();
  await box.getByLabel("מיקום המבלט *").fill("מדף 7");
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/die-new.png` });
  await box.getByRole("button", { name: "שמירה במחסן" }).click();
  await box.waitFor({ state: "detached" });
  const dlg = page.getByRole("dialog", { name: `מבלט DOT${no}` });
  await dlg.waitFor();
  assert.equal(await dlg.getByLabel("מיקום המבלט").inputValue(), "מדף 7");
  await page.getByText(new RegExp(`DOT ?${no} נקלט במחסן`)).waitFor();
  const [row] = await sql`select status, location from dies where dot = ${`DOT${no}`}`;
  assert.deepEqual([row.status, row.location], ["stock", "מדף 7"]);
});

test("waiting for a die: dies found in mail wait in their own section — 'קליטה במחסן' opens the new-die window with the DOT filled, a place saves it into stock; 'הסרה' removes one that is not ours", async () => {
  const { page, sql } = app;
  const [{ id: plantId }] = await sql`select id from plants limit 1`;
  const mk = async (dot) => {
    const id = crypto.randomUUID();
    await sql`insert into dies (id, plant_id, dot, dot_key, status, note) values (${id}, ${plantId}, ${dot}, ${dot}, 'ordered', 'זוהה במייל')`;
    await sql`insert into die_events (id, plant_id, die_id, kind, note) values (${crypto.randomUUID()}, ${plantId}, ${id}, 'mail', ${`נפתח ממייל — הספק user81@example.com: הזמנת מבלטים`})`;
    return id;
  };
  const a = `Q${String(Math.floor(Math.random() * 8999) + 1000)}`;
  const b = `R${String(Math.floor(Math.random() * 8999) + 1000)}`;
  await mk(a);
  await mk(b);
  await page.goto(`${BASE}/dies?tab=wait`, { waitUntil: "networkidle" });
  const section = page.getByRole("region", { name: "מבלטים שהוזמנו" });
  await section.getByText(a).first().waitFor();
  await section.getByRole("row").filter({ hasText: a }).getByRole("button", { name: "קליטה במחסן" }).click();
  const box = page.getByRole("dialog", { name: "מבלט חדש" });
  assert.equal(await box.getByLabel("DOT *").inputValue(), a);
  await box.getByLabel("מיקום המבלט *").fill("מדף 2");
  await box.getByRole("button", { name: "שמירה במחסן" }).click();
  await page.getByText(new RegExp(`${a} הגיע ונקלט במחסן`)).waitFor();
  assert.deepEqual(Object.values((await sql`select status, location from dies where dot = ${a}`)[0]), ["stock", "מדף 2"]);
  page.once("dialog", (d) => void d.accept());
  await section.getByRole("row").filter({ hasText: b }).getByRole("button", { name: "הסרה" }).click();
  await page.getByText(new RegExp(`${b} הוסר`)).waitFor();
  assert.equal((await sql`select count(*)::int as n from dies where dot = ${b}`)[0].n, 0);
});

test("two-sided job, side B's route (owner 11.11, 1003323D: 'צד b לא מגיע לממתין למשלוח, אלא מתחבר לצד A'): the route screen ends side B at mounting with no 'ממתין למשלוח', a station after mounting doesn't stick, and the saved route ends at mounting", async () => {
  const { page, sql } = app;
  const jobNo = String(860000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `DS-${jobNo}`, customer: "לקוח דו צדדי", itemCode: `DS-${jobNo}`, description: "מזוודה דו צדדית", qty: 1000, gross: 1000, dueDate: "2036-12-01" });
  await app.call(API, "advanceOrder", { orderId, qty: 1000, gross: 1000, jobType: "דו צדדי" });
  const [side] = await sql`select id from work_orders where wo_no = ${`${jobNo}D`}`;
  assert.ok(side, "side B opened with D");
  await app.call(API, "saveRoute", { woId: side.id, centers: ["print", "mount"] });
  const routeOf = async () => (await sql`select center_id from route_steps where work_order_id = ${side.id} order by seq`).map((r) => r.center_id);
  assert.deepEqual(await routeOf(), ["print", "mount"], "the server keeps side B up to mounting");

  await page.goto(`${BASE}/route/${side.id}`, { waitUntil: "networkidle" });
  const strip = page.getByRole("list", { name: /סדר התהליך/ });
  await strip.waitFor();
  const order = async () => (await strip.getByRole("button").allInnerTexts()).map((t) => t.replace(/^\d+\s*/, "").trim());
  assert.deepEqual(await order(), ["הדפסה", "הצמדה"]);
  assert.doesNotMatch(await strip.innerText(), /ממתין למשלוח/, "no shipping at the end of side B's order");
  assert.equal(await page.getByRole("button", { name: "ממתין למשלוח", exact: true, disabled: true }).count(), 0, "no shipping tile on the board");
  await page.getByText("ממתין למשלוח — לא בצד B, מתחבר לצד A בהצמדה").waitFor();
  // תחנה אחרי ההצמדה שייכת לצד A
  await page.getByRole("button", { name: "שטאנץ", exact: true }).click();
  assert.deepEqual(await order(), ["הדפסה", "הצמדה"], "a station after mounting doesn't stick");
  await page.getByRole("button", { name: "אישור" }).click();
  await page.waitForURL(/\/release/);
  assert.deepEqual(await routeOf(), ["print", "mount"]);
});

test("process order like the old system: the number on a station opens 'הכנס מספר לשינוי תהליך' — 3 moves prepress from 2 to 3 (print goes to 2); an empty square inserts a station at a number; a number too big is refused; dragging in the order strip moves too; the saved route keeps the order", async () => {
  const { page, sql } = app;
  const jobNo = String(870000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `RO-${jobNo}`, customer: "לקוח סדר", itemCode: `RO-${jobNo}`, description: "סדר תהליך", qty: 1000, gross: 1000, dueDate: "2026-12-01" });
  const { id: woId } = await app.call(API, "advanceOrder", { orderId, qty: 1000, gross: 1000 });
  await app.call(API, "saveRoute", { woId, centers: ["paper", "prepress", "print", "die"] });
  await page.goto(`${BASE}/route/${woId}`, { waitUntil: "networkidle" });
  const strip = page.getByRole("list", { name: /סדר התהליך/ });
  const order = async () => (await strip.getByRole("button").allInnerTexts()).map((t) => t.replace(/^\d+\s*/, "").trim());
  await strip.waitFor();
  assert.deepEqual(await order(), ["נייר", "קדם דפוס", "הדפסה", "שטאנץ"]);
  // המספר על האריח של קדם דפוס
  await page.getByRole("button", { name: "קדם דפוס במקום 2 — שינוי מקום" }).click();
  const box = page.getByRole("dialog", { name: "הכנס מספר לשינוי תהליך" });
  await box.getByLabel("מספר מקום").fill("3");
  await box.getByRole("button", { name: "העברה" }).click();
  assert.deepEqual(await order(), ["נייר", "הדפסה", "קדם דפוס", "שטאנץ"], "prepress to 3, print to 2");
  // ריבוע ריק: למינציה למקום 2
  await page.getByRole("button", { name: "הוספת למינציה במקום מסוים" }).click();
  await box.getByLabel("מספר מקום").fill("9");
  await box.getByRole("button", { name: "הוספה" }).click();
  await box.getByRole("alert").filter({ hasText: "אפשר עד 5" }).waitFor();
  await box.getByLabel("מספר מקום").fill("2");
  await box.getByRole("button", { name: "הוספה" }).click();
  assert.deepEqual(await order(), ["נייר", "למינציה", "הדפסה", "קדם דפוס", "שטאנץ"]);
  // גרירה: שטאנץ (5) אל המקום של הדפסה (3)
  const from = await strip.getByRole("button", { name: /^5\. שטאנץ/ }).boundingBox();
  const to = await strip.getByRole("button", { name: /^3\. הדפסה/ }).boundingBox();
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
  assert.deepEqual(await order(), ["נייר", "למינציה", "שטאנץ", "הדפסה", "קדם דפוס"], "dragged to 3");
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/route-order.png` });
  await page.getByRole("button", { name: "אישור" }).click();
  await page.waitForURL(/\/release/);
  const saved = (await sql`select center_id from route_steps where work_order_id = ${woId} order by seq`).map((r) => r.center_id);
  assert.deepEqual(saved.filter((c) => c !== "ship"), ["paper", "lam", "die", "print", "prepress"]);
});

test("cut mark (owner 2.11, job 193307: 'לחיצה על זה תחליף את מיקום ההכפלה לשלב 8'): a click on the marked pass moves it to the cut after the die, the tile and the words follow, it is saved and read back, and the station screen promises ×2 only where it happens; on the floor it is locked with the reason", async () => {
  const { page, sql } = app;
  const w = await job({ item: "CUT-MARK", due: "2026-12-01", centers: ["print", "cut", "die", "cut", "pack"] });
  const woId = w.id;
  await sql`update work_orders set status = 'draft', sheet_cut = 2, qty = 2778, gross_qty = 2778, qty_in_sheets = true where id = ${woId}`;
  await sql`update orders set per_sheet = 10 where id = (select order_id from work_orders where id = ${woId})`;
  await sql`update route_steps set cut_mult = false, status = case when seq = 1 then 'active' else 'pending' end where work_order_id = ${woId}`;
  await page.goto(`${BASE}/route/${woId}`, { waitUntil: "networkidle" });
  const first = page.getByRole("button", { name: /^מעבר 1 · שלב 2/ });
  const second = page.getByRole("button", { name: /^מעבר 2 · שלב 4 · אחרי הפיצול/ });
  await first.waitFor();
  assert.equal(await second.isDisabled(), false, "the cut after the split can be picked");
  assert.equal(await first.getAttribute("aria-pressed"), "true");
  await page.getByText(/הכפלה בשלב 2: ביציאה מהחיתוך 2,778 גיליונות הופכים ל־5,556/).waitFor();
  // לחיצה על המסומן מחליפה
  await first.click();
  assert.equal(await second.getAttribute("aria-pressed"), "true", "a click on the marked pass moves the mark");
  await page.getByText(/הכפלה בשלב 4: עד השטאנץ 2,778 גיליונות שלמים. ביציאה מהשטאנץ 27,780 יח׳/).waitFor();
  await page.getByRole("button", { name: /חיתוך במקום 4/ }).filter({ hasText: "×2" }).waitFor();
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/cut-mark.png`, fullPage: true });
  await second.click();
  assert.equal(await first.getAttribute("aria-pressed"), "true", "and back");
  await first.click();
  await page.getByRole("button", { name: "אישור" }).click();
  await page.waitForURL(/\/release/);
  const marks = await sql`select cut_mult from route_steps where work_order_id = ${woId} and center_id = 'cut' order by seq`;
  assert.deepEqual(marks.map((m) => m.cut_mult), [false, true], "saved on the later cut");
  await page.goto(`${BASE}/route/${woId}`, { waitUntil: "networkidle" });
  await second.waitFor();
  assert.equal(await second.getAttribute("aria-pressed"), "true", "read back after saving");
  // ברצפה: החיתוך הראשון לא מבטיח ×2 כשהסימון על השני, וחיתוך שכבר הוכפל נעול
  await sql`update work_orders set status = 'released' where id = ${woId}`;
  await sql`update route_steps set status = case when seq = 1 then 'done' when seq = 2 then 'active' else 'pending' end where work_order_id = ${woId}`;
  await page.goto(`${BASE}/station/${woId}`, { waitUntil: "networkidle" });
  await page.getByText("יתרה לייצור").first().waitFor();
  assert.equal(await page.getByText(/×2 · ביציאה/).count(), 0, "no ×2 promised at the cut that does not multiply");
  await sql`update route_steps set cut_mult = false where work_order_id = ${woId}`;
  await page.goto(`${BASE}/station/${woId}`, { waitUntil: "networkidle" });
  await page.getByText(/×2 · ביציאה 2,778 → 5,556/).waitFor();
  const cutStep = (await sql`select id from route_steps where work_order_id = ${woId} and seq = 2`)[0].id;
  await sql`update work_orders set cut_step_id = ${cutStep}, qty = 5556 where id = ${woId}`;
  await page.goto(`${BASE}/route/${woId}`, { waitUntil: "networkidle" });
  await page.getByText("הכמות כבר הוכפלה בחיתוך, ואי אפשר להזיז את ההכפלה").waitFor();
  assert.equal(await first.isDisabled(), true);
  assert.equal(await second.isDisabled(), true);
});

test("route change on the floor (owner 2.11, job 1003312: 'לאחר שינוי תהליך לפקע פתוחה - אישור - מוביל לתחנת נייר - אמור להחזיר לשאילתא'): confirm returns to the job's card in the lookup, with the new route saved; the first station's queue does not open", async () => {
  const { page, sql } = app;
  const w = await job({ item: "ROUTE-BACK", due: "2026-12-01", centers: ["paper", "prepress", "print", "cut", "pack"] });
  await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("link", { name: "שינוי ניתוב" }).click();
  await page.waitForURL(new RegExp(`/route/${w.id}`));
  // האישור נפתח כשהמסלול נטען: בחירה לפני כן נמחקת כשהוא מגיע (נפלה בעומס)
  await page.getByRole("button", { name: "אישור", disabled: false }).waitFor();
  await page.getByRole("button", { name: "UV", exact: true }).click();
  await page.getByRole("button", { name: "אישור" }).click();
  await page.waitForURL((url) => url.pathname !== `/route/${w.id}`);
  const url = new URL(page.url());
  assert.equal(url.pathname, "/lookup", `back to the lookup, not ${url.pathname}`);
  assert.equal(url.searchParams.get("wo"), w.id, "on the same job's card");
  await page.getByRole("link", { name: "שינוי ניתוב" }).waitFor();
  const steps = await sql`select center_id from route_steps where work_order_id = ${w.id} order by seq`;
  assert.ok(steps.some((s) => s.center_id === "uv"), "the new route is saved");
});

test("process and attributes show the same steps in the same places: the numbers from the right, one tile per pass, the other stations below; the job stays marked after confirm and back (owner 2.11)", async () => {
  const { page, sql } = app;
  const size = page.viewportSize();
  const jobNo = String(860000 + Math.floor(Math.random() * 9999));
  const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `SP-${jobNo}`, customer: "לקוח סידור", itemCode: `SP-${jobNo}`, description: "אותו סידור", qty: 1000, gross: 1000, dueDate: "2026-12-01" });
  const { id: woId } = await app.call(API, "advanceOrder", { orderId, qty: 1000, gross: 1000 });
  const steps = ["נייר", "קדם דפוס", "הדפסה", "חיתוך", "שטאנץ", "אריזה", "ממתין למשלוח"];
  await app.call(API, "saveRoute", { woId, centers: ["paper", "prepress", "print", "cut", "die", "pack"] });
  const centerX = (b) => b.x + b.width / 2;
  const centerY = (b) => b.y + b.height / 2;
  /** שורה וטור (0 = ימין) של כל אריח, לפי המיקום על המסך */
  const places = (boxes) => {
    const sorted = (vals) => [...vals].sort((a, b) => a - b).reduce((out, v) => (out.length && v - out.at(-1) < 40 ? out : [...out, v]), []);
    const rows = sorted(boxes.map(centerY));
    const cols = sorted(boxes.map(centerX)).reverse();
    const near = (list, v) => list.findIndex((x) => Math.abs(x - v) < 40);
    return boxes.map((b) => `${near(rows, centerY(b))}:${near(cols, centerX(b))}`);
  };
  const expected = steps.map((_, i) => `${Math.floor(i / 3)}:${i % 3}`);
  for (const width of [1280, 800]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(`${BASE}/route/${woId}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "נייר במקום 1 — שינוי מקום" }).waitFor();
    const tiles = [];
    for (const [i, name] of steps.entries()) {
      // ממתין למשלוח: מספר בלי כפתור, והשם כפתור נעול
      tiles.push(await page.getByRole("button", { name, exact: true }).first().boundingBox());
      if (i < steps.length - 1) {
        const chip = await page.getByRole("button", { name: `${name} במקום ${i + 1} — שינוי מקום` }).boundingBox();
        assert.ok(chip.x > tiles[i].x, `${name}: the number on the right of the name, like the attributes`);
      }
    }
    assert.deepEqual(places(tiles), expected, `process screen at ${width}`);
    // התחנות שלא בתהליך מתחת לתחנות שבתהליך
    const other = await page.getByRole("button", { name: "הוספת למינציה במקום מסוים" }).boundingBox();
    assert.ok(other.y > Math.max(...tiles.map((t) => t.y)), "the other stations are below");
    if (process.env.E2E_SHOTS && width === 1280) await page.screenshot({ path: `${process.env.E2E_SHOTS}/same-steps-route.png` });
    await page.goto(`${BASE}/traits/${woId}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "1 נייר" }).waitFor();
    const same = [];
    for (const [i, name] of steps.entries()) same.push(await page.getByRole("button", { name: `${i + 1} ${name}`, exact: true }).boundingBox());
    assert.deepEqual(places(same), expected, `attributes screen at ${width}`);
    if (process.env.E2E_SHOTS && width === 1280) await page.screenshot({ path: `${process.env.E2E_SHOTS}/same-steps-traits.png` });
  }
  await page.setViewportSize(size);

  // מקום קבוע (בעלים 2.11: "עדיף קבוע"): בחירה, הסרה וניקוי לא מזיזים אף תחנה בלוח
  await page.goto(`${BASE}/route/${woId}`, { waitUntil: "networkidle" });
  const slot = (name) => page.getByRole("button", { name: `הוספת ${name} במקום מסוים` });
  const at = async (name) => {
    const box = await slot(name).boundingBox();
    return `${Math.round(box.x)},${Math.round(box.y)}`;
  };
  const stay = ["חלונות", "למינציה", "הדבקה", "UV", "הצמדה", "קבלה"];
  const before = await Promise.all(stay.map(at));
  const foil = await at("פויל");
  const station = (name) => page.getByRole("button", { name, exact: true });
  await station("פויל").click();
  await page.getByRole("button", { name: "פויל במקום 7 — שינוי מקום" }).waitFor();
  assert.deepEqual(await Promise.all(stay.map(at)), before, "choosing a station moves none of the others");
  // נשארת במקומה מעומעמת, עם המספר; לחיצה שם מסירה, והיא חוזרת בדיוק לאותו מקום
  await page.getByRole("button", { name: /^פויל — בתהליך במקום 7/ }).click();
  await slot("פויל").waitFor();
  assert.equal(await at("פויל"), foil);
  assert.deepEqual(await Promise.all(stay.map(at)), before);
  // גם כשהתהליך מתרוקן וגם כשהוא מגיע ל־9 שלבים
  await page.getByRole("button", { name: "נקה" }).click();
  await slot("נייר").waitFor();
  assert.deepEqual(await Promise.all(stay.map(at)), before, "clearing the process moves nothing");
  for (const name of ["נייר", "קדם דפוס", "הדפסה", "חיתוך", "שטאנץ", "פויל", "אריזה", "הצמדה"]) await station(name).click();
  await page.getByRole("button", { name: "הצמדה במקום 8 — שינוי מקום" }).waitFor();
  const still = stay.filter((name) => name !== "הצמדה");
  assert.deepEqual(await Promise.all(still.map(at)), before.filter((_, i) => stay[i] !== "הצמדה"), "nine steps move nothing");
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/same-steps-fixed.png` });

  // מעבר נוסף: אריח משלו עם המספר שלו; ה־+ פעם אחת; לחיצה על השם מסירה רק אותו
  await page.goto(`${BASE}/route/${woId}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "מעבר נוסף בהדפסה" }).click();
  await page.getByRole("button", { name: "הדפסה במקום 7 — שינוי מקום" }).waitFor();
  assert.equal(await page.getByRole("button", { name: "מעבר נוסף בהדפסה" }).count(), 1);
  const print = page.getByRole("button", { name: "הדפסה", exact: true });
  assert.equal(await print.count(), 2);
  await print.nth(1).click();
  assert.equal(await print.count(), 1);
  await page.getByRole("button", { name: "הדפסה במקום 3 — שינוי מקום" }).waitFor();

  // נשארת מסומנת: חזרה מהתהליך, אישור בתהליך, חזרה מהמאפיינים, חזרה של הדפדפן
  const mark = page.locator(`tr#rel-${woId} input[type=checkbox]`);
  const marked = async () => {
    await page.waitForURL(/\/release/);
    await mark.waitFor();
    await page.waitForFunction((id) => document.querySelector(`tr[id="rel-${id}"] input`)?.checked, woId, { timeout: 5000 });
  };
  await page.goto(`${BASE}/release`, { waitUntil: "networkidle" });
  await mark.check();
  await page.getByRole("link", { name: "הצג תהליך" }).first().click();
  await page.waitForURL(/\/route\//);
  await page.locator(".shell-back").click();
  await marked();
  await page.getByRole("link", { name: "הצג תהליך" }).first().click();
  await page.waitForURL(/\/route\//);
  await page.getByRole("button", { name: "אישור" }).click();
  await marked();
  await page.getByRole("link", { name: "הצג מאפיינים" }).click();
  await page.waitForURL(/\/traits\//);
  await page.locator(".shell-back").click();
  await marked();
  await page.getByRole("link", { name: "הצג מאפיינים" }).click();
  await page.waitForURL(/\/traits\//);
  await page.goBack();
  await marked();
  // נכנסים למסך בלי לחזור ממסך התהליך: בלי סימון ישן
  await page.goto(`${BASE}/release`, { waitUntil: "networkidle" });
  await mark.waitFor();
  assert.equal(await mark.isChecked(), false);
  // אישור בתהליך שנפתח ממקום אחר: הפקע מסומנת ברשימה
  await page.goto(`${BASE}/route/${woId}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "אישור" }).click();
  await marked();
  assert.equal((await sql`select count(*)::int as n from route_steps where work_order_id = ${woId}`)[0].n, 7);
});

test("back arrow of the route screen (owner 2.11): a floor job opened from a link returns to its card in the lookup, not to release, where it isn't listed; opened from the lookup it returns there with the filter; a draft from a link still returns to release", async () => {
  const { page, sql } = app;
  const w = await job({ item: "ROUTE-ARROW", due: "2026-12-01", centers: ["print", "pack"] });
  const back = page.locator("button.shell-back");
  const leaveRoute = async () => {
    await back.click();
    await page.waitForURL((url) => url.pathname !== `/route/${w.id}`);
    return new URL(page.url());
  };
  await page.goto(`${BASE}/route/${w.id}`, { waitUntil: "networkidle" });
  let url = await leaveRoute();
  assert.equal(url.pathname, "/lookup", `from a link: the lookup, not ${url.pathname}`);
  assert.equal(url.searchParams.get("wo"), w.id, "on the job's card");
  await page.goto(`${BASE}/lookup?q=ROUTE-ARROW&wo=${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("link", { name: "שינוי ניתוב" }).click();
  await page.waitForURL(new RegExp(`/route/${w.id}`));
  url = await leaveRoute();
  assert.equal(url.pathname, "/lookup");
  assert.equal(url.searchParams.get("q"), "ROUTE-ARROW", "the lookup it came from, with the filter");
  assert.equal(url.searchParams.get("wo"), w.id);
  await sql`update work_orders set status = 'draft' where id = ${w.id}`;
  await page.goto(`${BASE}/route/${w.id}`, { waitUntil: "networkidle" });
  url = await leaveRoute();
  assert.equal(url.pathname, "/release", "a draft from a link stays with release");
});

test("final-station sign (glue — prints container labels): units per carton from the packing, cartons and total computed — 450 at 100 → 5 cartons, total 450, last carton 50; only A4 printers are offered for the sign (owner 1.11); the worker's correction that does not fit warns and the pallet quantity stays", async () => {
  const { page, sql } = app;
  const w = await job({ item: "CART-1", due: "2026-12-01", centers: ["glue", "pack"] });
  await sql`update orders set center_traits = ${JSON.stringify({ pack: { perCarton: "100" } })} where id = (select order_id from work_orders where id = ${w.id})`;
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 450, print: false });
  // the dialog starts on the station's sign printer, else the first in the list — which depends on the tests that ran
  // before (25.10: this test failed only in the full run, on the label). Both formats are picked here by name
  const a4 = await app.call(PRINTERS, "savePrinter", { name: "בדיקה A4 קרטונים", queueName: "Office A4 cartons", location: "", paper: "a4" });
  const label = await app.call(PRINTERS, "savePrinter", { name: "בדיקה תווית קרטונים", queueName: "10.255.255.9", location: "", paper: "label" });
  try {
    await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /שחזור שלט/ }).click();
    const box = page.getByRole("group", { name: "קרטונים בשלט" }).or(page.locator('[aria-label="קרטונים בשלט"]'));
    await box.first().waitFor();
    assert.equal(await box.first().getByLabel("יח׳ בקרטון").inputValue(), "100");
    assert.equal(await box.first().getByLabel("קרטונים", { exact: true }).inputValue(), "5");
    const printer = page.getByRole("combobox", { name: /^מדפסת/ });
    const textOf = async (sel) => (await page.locator(sel).first().innerText()).replace(/\s+/g, " ");
    // דף A4: הכמות פעם אחת, לידה קרטונים (עם האחרון) ויח׳ בקרטון
    await printer.selectOption({ label: "בדיקה A4 קרטונים · דף A4" });
    await page.locator(".pallet-sign-page").first().waitFor();
    const page4 = await textOf(".pallet-sign-page");
    assert.match(page4, /כמות במשטח 450 קרטונים · 4×100 - 1×50 5 יח׳ בקרטון 100/, page4.slice(0, 200));
    // owner 1.11 ("בהדפסת שלט הצגת המדפסות A4 בלבד ללא מדבקות"): the label printer is not offered for a sign — A4 only
    const offered = await printer.locator("option").allInnerTexts();
    assert.ok(!offered.some((o) => o.includes("בדיקה תווית קרטונים")), `no label printer for a sign: ${offered.join(" | ")}`);
    assert.ok(offered.length > 0 && offered.every((o) => o.includes("דף A4")), offered.join(" | "));
    await box.first().getByLabel("קרטונים", { exact: true }).fill("6");
    await page.getByRole("alert").filter({ hasText: "לא תואם לכמות המשטח (450)" }).waitFor();
    const [{ qty }] = await sql`select qty from pallets where source_wo_id = ${w.id} order by created_at desc limit 1`;
    assert.equal(Number(qty), 450, "the reported quantity stays");
    await page.getByRole("button", { name: "סגור" }).last().click().catch(() => undefined);
  } finally {
    await sql`delete from printers where id in (${a4.id}, ${label.id})`;
  }
});

test("worker screens in English (owner 2.11: \"תעבור על הכל ותבדוק\"): stations, queue, station, its windows, pallet scan, home and tasks show no Hebrew but what people typed; fixed values and the tab title too; Chrome is told not to translate them, and a manager screen stays open to it", async () => {
  const { page, sql } = app;
  const w = await job({ item: "EN-WALK", due: "2026-12-01", centers: ["glue", "pack"] });
  await sql`update orders set center_traits = ${JSON.stringify({ pack: { perCarton: "100", palletType: "יורו", cartonType: "N" }, paper: { grain: "קצר", gsm: "270" }, glue: { glue: "נקודתית" } })} where id = (select order_id from work_orders where id = ${w.id})`;
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 450, print: false });
  const a4 = await app.call(PRINTERS, "savePrinter", { name: "EN walk A4", queueName: "Office A4 walk", location: "", paper: "a4" });
  // מה שאנשים הקלידו נשאר כמו שהוזן: לקוח, תיאור, מכונה, עובד. כל השאר חייב להיות באנגלית
  const typed = async () => {
    const rows = await sql`
      select customer as v from orders union select description from orders union select item_code from orders union select details from orders union select lot from orders
      union select name from machines union select name from printers union select display_name from people_names union select name from plants union select title from tasks union select description from tasks`;
    return rows.map((r) => String(r.v ?? "").trim()).filter(Boolean).sort((a, b) => b.length - a.length);
  };
  const hebrewOn = async (where) => {
    const known = await typed();
    let text = await page.locator("body").innerText();
    for (const v of known) text = text.split(v).join(" ");
    // בורר השפות מציג את עברית בכתב שלה: המילה היחידה בעברית שנשארת במסך עובד
    return text.split("\n").filter((l) => l.trim() !== "עברית" && /[֐-׿]/.test(l)).map((l) => `${where}: ${l.trim().slice(0, 110)}`);
  };
  const found = [];
  try {
    await sql`update members set lang = 'en' where user_id = 'dev-user'`;
    for (const [where, path, ready] of [
      ["stations", "/centers", "Choose a work center"],
      ["queue", "/queue/glue", /Work orders for Gluing/],
    ]) {
      await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
      await page.getByRole("heading", { name: ready }).first().waitFor();
      found.push(...(await hebrewOn(where)));
      assert.equal(await page.evaluate(() => document.documentElement.getAttribute("translate")), "no", `${where}: Chrome stays out of a worker screen`);
      assert.equal(await page.evaluate(() => document.documentElement.lang), "en", `${where}: the page says its language`);
      assert.ok(!/[֐-׿]/.test(await page.title()), `${where}: tab title ${await page.title()}`);
    }
    await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "WO Instructions" }).waitFor();
    found.push(...(await hebrewOn("station")));
    await page.getByRole("button", { name: "WO Instructions" }).click();
    await page.getByRole("button", { name: "Close" }).first().waitFor();
    found.push(...(await hebrewOn("WO instructions")));
    await page.getByRole("button", { name: "Close" }).first().click();
    await page.getByRole("button", { name: /Reprint/ }).click();
    await page.getByRole("combobox", { name: /^Printer/ }).selectOption({ label: "EN walk A4 · A4 page" }).catch(() => undefined);
    await page.getByRole("dialog").waitFor();
    // השלט עצמו הולך לפי שפת המסמך של הלקוח, לא לפי העובד: לא נבדק כאן
    const dialogText = await page.getByRole("dialog").evaluate((el) => { const c = el.cloneNode(true); c.querySelectorAll(".pallet-sign-page, .pallet-sign").forEach((n) => n.remove()); return c.innerText; });
    let shown = dialogText;
    for (const v of await typed()) shown = shown.split(v).join(" ");
    for (const l of shown.split("\n")) if (/[֐-׿]/.test(l)) found.push(`tag window: ${l.trim().slice(0, 110)}`);
    await page.goto(`${BASE}/ship-scan`, { waitUntil: "networkidle" });
    await page.locator("h1").first().waitFor();
    found.push(...(await hebrewOn("pallet scan")));
    await sql`update members set role = 'operator' where user_id = 'dev-user'`;
    // הפרופיל מהפעם הקודמת עוד של מנהל ברגע הראשון: כמו בבדיקת מסגרת הניהול, קודם מחכים שהוא יתעדכן
    await page.goto(`${BASE}/centers`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => !document.querySelector(".admin-frame"));
    // עובד על "/" נכנס ישר לבחירת התחנה (בעלים 2.11)
    for (const [where, path, ready] of [["operator first screen", "/", "Choose a work center"], ["tasks", "/tasks", /Tasks/]]) {
      await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
      await page.getByRole("heading", { name: ready }).first().waitFor();
      found.push(...(await hebrewOn(where)));
    }
    await sql`update members set role = 'manager' where user_id = 'dev-user'`;
    await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
    await page.locator("h1").first().waitFor();
    assert.equal(await page.evaluate(() => document.documentElement.getAttribute("translate")), null, "a manager screen stays open to the browser's translation");
    assert.equal(await page.evaluate(() => document.documentElement.lang), "he");
    assert.deepEqual([...new Set(found)], [], "Hebrew left on worker screens in English");
  } finally {
    await sql`update members set role = 'manager', lang = 'he' where user_id = 'dev-user'`;
    await sql`delete from printers where id = ${a4.id}`;
  }
});

test("sign print window on a phone (owner 2.11, photo:\"לא ניתן לקרוא במסך טלפון\"): the printer, the logo box and the copies do not ride on each other, and the sign itself is closed to the browser's page translation, which printed פקע as \"burst\"", async () => {
  const { page, sql } = app;
  const w = await job({ item: "PHONE-SIGN", due: "2026-12-01", centers: ["glue", "pack"] });
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 650, print: false });
  const a4 = await app.call(PRINTERS, "savePrinter", { name: "מדפסת הקמה", queueName: "Office A4 phone", location: "", paper: "a4" });
  await page.setViewportSize({ width: 375, height: 812 });
  try {
    await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /שחזור שלט/ }).click();
    const printer = page.getByRole("combobox", { name: /^מדפסת/ });
    await printer.selectOption({ label: "מדפסת הקמה · דף A4" });
    await page.locator(".pallet-sign-page").first().waitFor();
    const dialog = page.getByRole("dialog", { name: /שלט/ });
    const logo = dialog.locator("label", { hasText: "עם לוגו" });
    const copies = dialog.getByRole("spinbutton", { name: "עותקים" });
    const [p, l, c, d] = await Promise.all([printer.boundingBox(), logo.boundingBox(), copies.boundingBox(), dialog.locator("> div").boundingBox()]);
    const apart = (a, b) => a.x + a.width <= b.x + 0.5 || b.x + b.width <= a.x + 0.5 || a.y + a.height <= b.y + 0.5 || b.y + b.height <= a.y + 0.5;
    assert.ok(apart(p, l), `printer and logo box ride on each other: ${JSON.stringify({ p, l })}`);
    assert.ok(apart(p, c), `printer and copies ride on each other: ${JSON.stringify({ p, c })}`);
    assert.ok(apart(l, c), `logo box and copies ride on each other: ${JSON.stringify({ l, c })}`);
    for (const [name, b] of [["printer", p], ["logo", l], ["copies", c]]) assert.ok(b.x >= d.x - 0.5 && b.x + b.width <= d.x + d.width + 0.5, `${name} stays inside the window: ${JSON.stringify({ b, d })}`);
    assert.ok(p.width >= 200, `the printer name has room to be read (${p.width}px)`);
    const perCarton = await dialog.getByRole("spinbutton", { name: "יח׳ בקרטון" }).boundingBox();
    const cartons = await dialog.getByRole("spinbutton", { name: "קרטונים", exact: true }).boundingBox();
    assert.ok(apart(perCarton, cartons), `the carton fields ride on each other: ${JSON.stringify({ perCarton, cartons })}`);
    for (const [name, b] of [["per carton", perCarton], ["cartons", cartons]]) assert.ok(b.x >= d.x - 0.5 && b.x + b.width <= d.x + d.width + 0.5, `${name} stays inside the window: ${JSON.stringify({ b, d })}`);
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/sign-dialog-phone.png` });
    const closed = await page.locator(".pallet-sign-page").first().evaluate((el) => {
      const shut = el.closest('[translate="no"]');
      return Boolean(shut) && shut.classList.contains("notranslate");
    });
    assert.ok(closed, "Chrome's translation must not reach the sign that gets printed");
    await dialog.getByRole("button", { name: "סגור" }).click();
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
    await sql`delete from printers where id = ${a4.id}`;
  }
});

test("delivery note — one customer (user, 14.10: two customers could be picked and the note button stayed on): after a row of one customer is picked, rows of another customer are locked with why; the button counts only that customer; unpicking frees them", async () => {
  const { page, sql } = app;
  const a = await job({ item: "ONECUST-A", due: "2026-12-01", centers: ["pack", "ship"] });
  const b = await job({ item: "ONECUST-B", due: "2026-12-01", centers: ["pack", "ship"] });
  await sql`update orders set customer = 'לקוח אחר בע"מ' where id = (select order_id from work_orders where id = ${b.id})`;
  for (const w of [a, b]) await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
  await page.goto(`${BASE}/ship?view=new`, { waitUntil: "networkidle" });
  const pickA = page.getByRole("checkbox", { name: `בחירת פקע ${a.jobNo}` });
  const pickB = page.getByRole("checkbox", { name: `בחירת פקע ${b.jobNo}` });
  await pickA.check();
  assert.equal(await pickB.isDisabled(), true, "the other customer's row is locked");
  assert.match(await pickB.getAttribute("title"), /תעודה אחת — לקוח אחד \(נבחר: לקוח דפדפן\)/);
  await page.getByText(/תעודה ללקוח דפדפן\. שורות של לקוחות אחרים נעולות/).waitFor();
  await page.getByRole("button", { name: "הפקת תעודה (1 שורות)" }).waitFor();
  await pickA.uncheck();
  assert.equal(await pickB.isDisabled(), false, "freed again");
});

test("'העבר לטיוטה' beside the note button (owner 5.11: 'הוסף כפתור העבר לטיוטה - ולאחר מכן כניסה לתוך מסך טיוטת התעודה'): off until a row is picked, right beside the note button at its height; it lands on the draft's own screen with no print window, the note stays a draft and 'הנפקה' waits there; the note button still opens the print window; the same on the warehouse phone", async () => {
  const { page, sql } = app;
  const shots = process.env.DRAFT_SHOTS;
  const jobs = [];
  for (const item of ["TO-DRAFT-A", "TO-DRAFT-B", "TO-DRAFT-C"]) {
    const w = await job({ item, due: "2026-12-01", centers: ["pack", "ship"] });
    await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
    jobs.push(w);
  }
  const toDraft = page.getByRole("button", { name: "העבר לטיוטה" });
  const issue = page.getByRole("button", { name: "הפקת תעודה (1 שורות)" });
  const printWindow = page.getByRole("heading", { name: "הדפסת תעודת משלוח" });
  const landedOnDraft = async () => {
    await page.waitForURL(/\/ship\/[^/?]+/);
    await page.getByRole("button", { name: "הנפקה" }).waitFor();
    assert.equal(await printWindow.count(), 0, "no print window");
    const id = new URL(page.url()).pathname.split("/").pop();
    const rows = await sql`select status from deliveries where id = ${id}`;
    assert.equal(rows[0].status, "draft", "nothing issued");
  };

  await page.goto(`${BASE}/ship?view=new`, { waitUntil: "networkidle" });
  assert.equal(await toDraft.isDisabled(), true, "nothing picked yet");
  await page.getByRole("checkbox", { name: `בחירת פקע ${jobs[0].jobNo}` }).check();
  const [draftBox, issueBox] = [await toDraft.boundingBox(), await issue.boundingBox()];
  assert.equal(draftBox.height, issueBox.height, "one line, one height");
  assert.equal(draftBox.y, issueBox.y, "on one line");
  assert.ok(draftBox.x >= issueBox.x + issueBox.width && draftBox.x - (issueBox.x + issueBox.width) <= 8, "right beside the note button, on its right");
  if (shots) await page.screenshot({ path: `${shots}/ship-new-desktop.png` });
  await toDraft.click();
  await landedOnDraft();
  if (shots) await page.screenshot({ path: `${shots}/ship-draft-screen.png` });

  await page.goto(`${BASE}/ship?view=new`, { waitUntil: "networkidle" });
  await page.getByRole("checkbox", { name: `בחירת פקע ${jobs[1].jobNo}` }).check();
  await issue.click();
  await printWindow.waitFor();

  await page.setViewportSize({ width: 375, height: 812 });
  try {
    await page.goto(`${BASE}/ship?view=new`, { waitUntil: "networkidle" });
    await page.getByRole("checkbox", { name: `בחירת פקע ${jobs[2].jobNo}` }).check();
    const [phoneDraft, phoneIssue] = [await toDraft.boundingBox(), await issue.boundingBox()];
    assert.equal(phoneDraft.height, phoneIssue.height, "neither wraps on the phone");
    assert.ok(Math.min(phoneDraft.x, phoneIssue.x) >= 0 && Math.max(phoneDraft.x + phoneDraft.width, phoneIssue.x + phoneIssue.width) <= 375, "both fit the phone");
    if (shots) await page.screenshot({ path: `${shots}/ship-new-phone.png` });
    await toDraft.click();
    await landedOnDraft();
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("export note from a draft (owner 5.11, P00001/26, against the good PKL_80300): Work Order with the jobs instead of Internal Order; Inco Terms from the card; on the draft a place from the card, boxes and weight; two lines on 'Pallet #1' and not two pallets; the window's title says Packing List; what was typed and not saved goes with הנפקה", async () => {
  const { page, sql } = app;
  const shots = process.env.DRAFT_SHOTS;
  const name = `Export Draft ${Math.floor(Math.random() * 9999)}`;
  const [{ id: plantId }] = await sql`select id from plants limit 1`;
  const customerId = crypto.randomUUID();
  await sql`insert into customers (id, plant_id, name, address, city, phone, foreign_customer, hs_code, incoterms) values (${customerId}, ${plantId}, ${name}, '132 W 36th Street 7th Floor', 'New York, NY', '212-465-1818', true, '49090000/8', 'EXW')`;
  await sql`insert into customer_ship_locations (id, plant_id, customer_id, seq, label, address, contact_name, contact_phone, hours, needs_coord, coord_hours, customer_doc) values (${crypto.randomUUID()}, ${plantId}, ${customerId}, 1, 'Delta', 'Industrial Zone New El Menia, EGYPT', 'Sameh', '', '', false, null, false)`;
  const jobs = [];
  for (const item of ["EXP-DRAFT-A", "EXP-DRAFT-B"]) {
    const w = await job({ item, due: "2026-12-01", centers: ["pack", "ship"] });
    await sql`update orders set customer = ${name} where id = (select order_id from work_orders where id = ${w.id})`;
    await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
    jobs.push(w);
  }
  jobs.sort((a, b) => String(a.jobNo).localeCompare(String(b.jobNo)));
  await page.goto(`${BASE}/ship?view=new`, { waitUntil: "networkidle" });
  for (const w of jobs) await page.getByRole("checkbox", { name: `בחירת פקע ${w.jobNo}` }).check();
  await page.getByRole("radio", { name: "English · P" }).and(page.locator("[aria-checked=true]")).waitFor();
  await page.getByRole("button", { name: "העבר לטיוטה" }).click();
  await page.waitForURL(/\/ship\/[^/?]+/);
  const id = new URL(page.url()).pathname.split("/").pop();
  const sheet = page.locator(".screen-only .delivery-sheet");
  await sheet.getByText(/Packing List/).waitFor();
  let text = await sheet.innerText();
  assert.doesNotMatch(text, /[֐-׿]/, "no Hebrew on the export note (owner 5.11: 'בכותרת המסמך רשום בעברית')");
  assert.match(text, /^Gold Letter Packaging Ind Ltd/);
  assert.doesNotMatch(text, /Internal Order/);
  assert.match(text, new RegExp(`Work Order\\s*:\\s*${jobs[0].jobNo}, ${jobs[1].jobNo}`));
  assert.match(text, /Inco Terms\s*:\s*EXW/);

  const panel = page.getByRole("region", { name: "פרטי הטיוטה" });
  const supply = panel.getByRole("group", { name: "פרטי אספקה" });
  await supply.getByRole("button", { name: "2 אפשרויות — בחירה" }).click();
  await panel.getByRole("listbox", { name: "מקומות אספקה" }).getByRole("option", { name: /Delta/ }).click();
  const pack = panel.getByRole("group", { name: "פירוט האריזה" });
  await pack.getByRole("button", { name: "כל השורות על משטח מספר 1" }).click();
  for (const w of jobs) {
    await pack.getByLabel(`יח׳ בקרטון לפקע ${w.jobNo}`).fill("10");
    await pack.getByLabel(`משקל קרטון לפקע ${w.jobNo}`).fill("15");
  }
  await pack.getByLabel("משקל כללי").filter({ hasText: "300" }).waitFor();
  await panel.getByRole("button", { name: "שמירת הפרטים" }).click();
  await sheet.getByText(/Pallet #1/).first().waitFor();
  text = await sheet.innerText();
  assert.equal((text.match(/10 boxes · Pallet #1/g) ?? []).length, 2, "both lines on the same pallet");
  assert.doesNotMatch(text, /\d pallets?\b/, "no count of pallets beside a number");
  assert.match(text, /Ship To :[\s\S]*Industrial Zone New El Menia, EGYPT[\s\S]*Att: Sameh/);
  assert.equal((text.match(/212-465-1818/g) ?? []).length, 1, "the customer's phone stays under To, not under the other place");
  assert.match(text, /Total Weight \(kg\):\s*300/);
  if (shots) await page.screenshot({ path: `${shots}/export-draft.png`, fullPage: true });

  await page.goto(`${BASE}/ship?doc=${id}`, { waitUntil: "networkidle" });
  await page.locator("#drawer-title").getByText("Packing List").waitFor();
  assert.doesNotMatch(await page.locator("#drawer-title").innerText(), /תעודת משלוח/);
  await page.getByRole("dialog").getByText("Sameh").waitFor();
  if (shots) await page.screenshot({ path: `${shots}/export-window.png` });

  await page.goto(`${BASE}/ship/${id}`, { waitUntil: "networkidle" });
  await pack.getByLabel(`מספר משטח לפקע ${jobs[1].jobNo}`).fill("2");
  await page.evaluate(() => {
    window.print = () => setTimeout(() => window.dispatchEvent(new Event("afterprint")), 10);
  });
  await page.getByRole("button", { name: "הנפקה", exact: true }).click();
  await page.getByRole("heading", { name: /התעודה הונפקה/ }).waitFor();
  const saved = await sql`select pallet_no from delivery_lines where delivery_id = ${id} order by job_no`;
  assert.deepEqual(saved.map((row) => row.pallet_no), ["1", "2"], "typed and not saved: goes with the issue");
  assert.equal(await panel.count(), 0, "the form is gone once issued");
  const [{ incoterms }] = await sql`select incoterms from deliveries where id = ${id}`;
  assert.equal(incoterms, "EXW");
});

test("a delivery note prints black and bold (owner 5.11, photo of M00024/26: 'תהפוך את כל הטקסט האפור לשחור. לא רואים את פסי ההפרדה. צריך להדגיש את הכל'): every text on the sheet in both languages is black and bold, the lines are black and thick, no pale backgrounds; an order confirmation keeps its colours", async () => {
  const { page } = app;
  const shots = process.env.DRAFT_SHOTS;
  const w = await job({ item: "BLACK-NOTE", due: "2026-12-01", centers: ["pack", "ship"] });
  const [{ order_id: orderId }] = await app.sql`select order_id from work_orders where id = ${w.id}`;
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 300, print: false });
  const look = () =>
    page.evaluate(() => {
      const sheet = document.querySelector(".screen-only .delivery-sheet");
      const out = { pale: [], light: [], lines: [], fills: [] };
      for (const el of sheet.querySelectorAll("*")) {
        const css = getComputedStyle(el);
        const text = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
        if (text && css.color !== "rgb(0, 0, 0)" && css.color !== "rgb(255, 255, 255)") out.pale.push(el.textContent.slice(0, 30) + " " + css.color);
        if (text && Number(css.fontWeight) < 700) out.light.push(el.textContent.slice(0, 30));
        for (const side of ["Top", "Bottom", "Left", "Right"]) {
          if (css["border" + side + "Style"] !== "none" && parseFloat(css["border" + side + "Width"]) > 0 && css["border" + side + "Color"] !== "rgb(0, 0, 0)") out.lines.push(el.tagName + " " + css["border" + side + "Color"]);
        }
        const bg = css.backgroundColor;
        if (bg !== "rgba(0, 0, 0, 0)" && bg !== "rgb(255, 255, 255)" && bg !== "rgb(0, 0, 0)") out.fills.push(el.tagName + " " + bg);
      }
      out.row = getComputedStyle(sheet.querySelector("tbody tr")).borderBottomWidth;
      return out;
    });
  for (const [lang, qty, name] of [["he", 100, "note-black-he"], ["en", 100, "note-black-en"]]) {
    const { id } = await app.call(API, "createDelivery", { lines: [{ orderId, qty, perCarton: 30 }], lang });
    await page.goto(`${BASE}/ship/${id}`, { waitUntil: "networkidle" });
    await page.locator(".screen-only .delivery-sheet").waitFor();
    const got = await look();
    assert.deepEqual(got.pale, [], `${lang}: all text black`);
    assert.deepEqual(got.light, [], `${lang}: all text bold`);
    assert.deepEqual(got.lines, [], `${lang}: all lines black`);
    assert.deepEqual(got.fills, [], `${lang}: no pale backgrounds`);
    if (lang === "he") assert.ok(parseFloat(got.row) >= 2, `row line ${got.row}: under 2px the browser draws one, and the print agent scales that`);
    if (shots) await page.locator(".screen-only .delivery-sheet").screenshot({ path: `${shots}/${name}.png` });
  }
});

test("an old job still at its stations on the delivery screen (owner 2.11): the warehouse says what reached shipping, the row stays with what's still at the stations, picking it offers what can go, and more than that is refused", async () => {
  const { page, sql } = app;
  const w = await job({ item: "OLD-STATIONS", due: "2026-12-01", centers: ["glue", "ship"] });
  // as the import writes it: open at glue and at shipping, nothing reported into shipping yet
  await sql`update work_orders set legacy_no = ${w.jobNo} where id = ${w.id}`;
  await sql`update route_steps set status = 'active' where work_order_id = ${w.id}`;
  const pickName = `בחירת פקע ${w.jobNo}`;
  await page.goto(`${BASE}/ship?view=new`, { waitUntil: "networkidle" });
  const pick = page.getByRole("checkbox", { name: pickName });
  await page.getByRole("row").filter({ has: pick }).getByText("במחסן 0 · מתוך 1,000 · עוד עד 1,000 בתחנות").waitFor();
  if (process.env.BALANCE_SHOTS) await page.screenshot({ path: `${process.env.BALANCE_SHOTS}/ship-stations-desktop.png` });
  await pick.check();
  const qty = page.getByLabel(`כמות לפקע ${w.jobNo}`);
  assert.equal(await qty.inputValue(), "1000", "0 in the warehouse can't start a note: it offers what can go");
  await qty.fill("1001");
  await page.getByRole("button", { name: "הפקת תעודה (1 שורות)" }).click();
  await page.getByText("הכמות גדולה ממה שיש בפקע").waitFor();
  // the same on the warehouse worker's phone
  await page.setViewportSize({ width: 375, height: 812 });
  try {
    await page.goto(`${BASE}/ship?view=new`, { waitUntil: "networkidle" });
    const cards = page.getByRole("list", { name: "ממתינות למשלוח" });
    const card = cards.getByRole("listitem").filter({ has: page.getByRole("checkbox", { name: pickName }) });
    await card.getByText("עוד עד 1,000 בתחנות").waitFor();
    await card.getByRole("checkbox", { name: pickName }).check();
    if (process.env.BALANCE_SHOTS) await card.screenshot({ path: `${process.env.BALANCE_SHOTS}/ship-stations-phone.png` });
    assert.equal(await card.getByLabel(`כמות לפקע ${w.jobNo}`).inputValue(), "1000");
    await card.getByRole("checkbox", { name: pickName }).uncheck();
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("customer card: delivery places (up to 9) — added in 'כרטיס' on the customers screen; on a delivery note the main address is the default, 'אפשרויות — בחירה' opens the places and a choice fills address, contact and phone (with 'X שעות לפני' for coordination)", async () => {
  const { page, sql } = app;
  const name = `לקוח מקומות ${Math.floor(Math.random() * 9999)}`;
  const [{ id: plantId }] = await sql`select id from plants limit 1`;
  await sql`insert into customers (id, plant_id, name, address, city, contact, phone) values (${crypto.randomUUID()}, ${plantId}, ${name}, 'הרצל 1', 'נתניה', 'דנה', '09-1111111')`;
  await page.goto(`${BASE}/customers`, { waitUntil: "networkidle" });
  await page.getByLabel("חיפוש לקוח").fill(name);
  await page.getByRole("button", { name: `כרטיס לקוח ${name}` }).click();
  const card = page.getByRole("dialog", { name: "כרטיס לקוח" });
  await card.getByRole("button", { name: "+ הוספת מקום אספקה" }).click();
  const place = card.getByRole("group", { name: "מקום אספקה 1" });
  await place.getByLabel("שם קצר", { exact: true }).fill("מחסן אשדוד");
  await place.getByLabel("כתובת", { exact: true }).fill("הנמל 5, אשדוד");
  await place.getByLabel("איש קשר", { exact: true }).fill("יוסי");
  await place.getByLabel("טלפון איש קשר", { exact: true }).fill("050-1234567");
  await place.getByLabel("תיאום מוקדם במקום 1").selectOption("yes");
  await place.getByLabel("כמה שעות לפני — מקום 1").fill("24");
  await card.getByRole("button", { name: "שמירה" }).click();
  await page.getByText(`נשמרו 1 מקומות אספקה ל${name}`).waitFor();
  // תעודת משלוח ללקוח הזה
  const w = await job({ item: "PLACE-1", due: "2026-12-01", centers: ["pack", "ship"] });
  await sql`update orders set customer = ${name} where id = (select order_id from work_orders where id = ${w.id})`;
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
  await page.goto(`${BASE}/ship?view=new`, { waitUntil: "networkidle" });
  await page.getByRole("checkbox", { name: `בחירת פקע ${w.jobNo}` }).check();
  await page.waitForFunction(() => [...document.querySelectorAll("input")].some((i) => i.value === "הרצל 1, נתניה"));
  const supply = page.getByRole("group", { name: "פרטי אספקה" });
  await supply.getByRole("button", { name: "2 אפשרויות — בחירה" }).click();
  const list = page.getByRole("listbox", { name: "מקומות אספקה" });
  await list.getByRole("option", { name: /מחסן אשדוד/ }).click();
  await page.waitForFunction(() => [...document.querySelectorAll("input")].some((i) => i.value === "הנמל 5, אשדוד"));
  assert.equal(await supply.getByLabel("איש קשר", { exact: true }).inputValue(), "יוסי");
  assert.equal(await supply.getByLabel("טלפון", { exact: true }).inputValue(), "050-1234567");
  await supply.getByText(/תיאום 24 שעות לפני/).waitFor();
});

test("delivery details at issue (owner 3.11: 'הוספת פרטי אספקה - בשורה למטה - ניתן לבחור מרשימה בהפקה אם קיימת - מתוך כרטיס הלקוח - אם לא קיים להכניס חדש'): a new place typed on the form prints on one line above the items, 'לכבוד' keeps the customer's main address, and the place is on the list for the next note", async () => {
  const { page, sql } = app;
  const name = `לקוח אספקה ${Math.floor(Math.random() * 9999)}`;
  const [{ id: plantId }] = await sql`select id from plants limit 1`;
  await sql`insert into customers (id, plant_id, name, address, city, contact, phone) values (${crypto.randomUUID()}, ${plantId}, ${name}, 'הרצל 1', 'נתניה', 'דנה', '09-1111111')`;
  const w = await job({ item: "SUPPLY-1", due: "2026-12-01", centers: ["pack", "ship"] });
  await sql`update orders set customer = ${name} where id = (select order_id from work_orders where id = ${w.id})`;
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
  const open = async () => {
    await page.goto(`${BASE}/ship?view=new`, { waitUntil: "networkidle" });
    await page.getByRole("checkbox", { name: `בחירת פקע ${w.jobNo}` }).check();
    await page.waitForFunction(() => [...document.querySelectorAll("input")].some((i) => i.value === "הרצל 1, נתניה"));
    return page.getByRole("group", { name: "פרטי אספקה" });
  };
  let supply = await open();
  await supply.getByRole("button", { name: "+ מקום אספקה חדש" }).click();
  assert.equal(await supply.getByRole("checkbox", { name: "לשמור בכרטיס הלקוח" }).isChecked(), true);
  await supply.getByRole("combobox").fill("הנמל 5, אשדוד");
  await supply.getByLabel("איש קשר", { exact: true }).fill("יוסי");
  await supply.getByLabel("טלפון", { exact: true }).fill("050-1234567");
  // השעות בשעון מאז 9.11 (HoursPicker, בעלים 4.11: "עדיף לבחור בשעון"): חלון חדש הוא א׳–ה׳ 7:00–14:00, ומשנים את שעת הסיום
  const hours = supply.getByRole("group", { name: "שעות אספקה" });
  await hours.getByRole("button", { name: "+ בחירת שעות" }).click();
  await hours.getByLabel("עד שעה, חלון 1").fill("13:30");
  await page.getByRole("button", { name: /^הפקת תעודה/ }).click();
  await page.waitForURL(/\/ship\/[^/?]+/);
  await page.getByRole("button", { name: "בלי הדפסה" }).click();
  const sheet = page.locator(".screen-only .delivery-sheet");
  await sheet.waitFor();
  const line = await sheet.getByText("פרטי אספקה:").locator("..").innerText();
  assert.match(line, /פרטי אספקה:\s*הנמל 5, אשדוד · יוסי · 050-1234567 · שעות קבלה א׳–ה׳ 7:00–13:30/);
  const to = await sheet.locator("section").first().innerText();
  assert.match(to, /הרצל 1/, "לכבוד: the customer's main address");
  assert.doesNotMatch(to, /הנמל 5|יוסי/, "the place is not repeated under לכבוד");
  const box = await sheet.getByText("פרטי אספקה:").boundingBox();
  const head = await sheet.locator("thead").boundingBox();
  assert.ok(box && head && box.y < head.y, "the line is above the items");
  if (process.env.E2E_SHOTS) await sheet.screenshot({ path: `${process.env.E2E_SHOTS}/supply-he.png` });
  await sql`update deliveries set status = 'cancelled' where id = ${new URL(page.url()).pathname.split("/").pop()}`;
  // בתעודה הבאה הוא ברשימה
  supply = await open();
  await supply.getByRole("button", { name: "2 אפשרויות — בחירה" }).click();
  await page.getByRole("listbox", { name: "מקומות אספקה" }).getByRole("option", { name: /הנמל 5, אשדוד/ }).click();
  const again = supply.getByRole("group", { name: "שעות אספקה" });
  assert.deepEqual([await again.getByLabel("משעה, חלון 1").inputValue(), await again.getByLabel("עד שעה, חלון 1").inputValue()], ["07:00", "13:30"], "the hours come back on the clock");
  assert.equal(await again.getByRole("button", { name: "חמישי" }).getAttribute("aria-pressed"), "true");
  assert.equal(await again.getByRole("button", { name: "שישי" }).getAttribute("aria-pressed"), "false");
  if (process.env.E2E_SHOTS) await supply.screenshot({ path: `${process.env.E2E_SHOTS}/supply-form.png` });
});

test("phone (user, 15.10): long customer names do not stretch the home screen sideways; on a phone only the daily screens — the management menu hides order/open/release, a desktop screen shows 'מותאם למחשב' with 'להציג בכל זאת', the die store opens with search and list (filters behind 'סינון וכלים')", async () => {
  const { page, sql } = app;
  // שמות ארוכים כמו באתר החי (בבדיקות הקודמות השמות קצרים, ולכן הבאג לא נראה)
  await sql`update orders set customer = customer || ' אריזות ופתרונות דפוס מתקדמים בע"מ' where customer not like '%מתקדמים%'`;
  await page.setViewportSize({ width: 375, height: 812 });
  try {
    await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await page.getByRole("region", { name: "מסך הבית לפי תפקיד" }).waitFor();
    // כל רכיב בדף שבורח מהמסך (חוץ ממה שבתוך מיכל שגולל בעצמו, כמו טבלה רחבה)
    const over = await page.evaluate(() => {
      const inScroller = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(p).overflowX)) return true; return false; };
      return [...document.querySelectorAll("body *")].filter((e) => { const r = e.getBoundingClientRect(); return r.width && getComputedStyle(e).position !== "fixed" && (r.right > innerWidth + 1 || r.left < -1) && !inScroller(e); }).map((e) => (e.textContent || "").trim().slice(0, 40));
    });
    assert.deepEqual(over, [], "nothing on the home screen sticks out of a 375px screen");
    // תפריט הניהול: רק מסכי היום־יום
    await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
    await page.getByRole("link", { name: /שאילתא לפקע/ }).waitFor();
    for (const hidden of ["פתיחת הזמנה", "פתיחת פקע", "שחרור פקע", "גאנט ייצור"]) assert.equal(await page.getByRole("link", { name: new RegExp(hidden) }).count(), 0, `${hidden} is not on the phone menu`);
    // מסך של מחשב — הסבר, ואפשר בכל זאת
    await page.goto(`${BASE}/release`, { waitUntil: "networkidle" });
    await page.getByText("המסך הזה מותאם למחשב").waitFor();
    await page.getByRole("button", { name: "להציג בכל זאת" }).click();
    await page.getByText("המסך הזה מותאם למחשב").waitFor({ state: "detached" });
    // מחסן מבלטים: חיפוש ורשימה; הסינון מוסתר עד שפותחים
    await page.evaluate(() => sessionStorage.removeItem("gf-phone-full"));
    await page.goto(`${BASE}/dies`, { waitUntil: "networkidle" });
    const filter = page.getByRole("button", { name: /^סינון וכלים/ });
    await filter.waitFor();
    assert.equal(await page.getByRole("button", { name: "מבלט חדש" }).isVisible(), false);
    await filter.click();
    assert.equal(await page.getByRole("button", { name: "מבלט חדש" }).isVisible(), true);
  } finally {
    await page.evaluate(() => sessionStorage.removeItem("gf-phone-full"));
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("training center (user, 16.10): 'מרכז הדרכה' in the management menu — the owner sees all six guides (his first), a production manager only his; the guide opens with its pictures, the PDF downloads, the film plays", async () => {
  const { page, sql } = app;
  // האריח בתפריט ב־‎/floor‎ — מתחת ל־1100 (מעל: «הדרכה» בלוח של «מפעל» במסגרת הניהול)
  await page.setViewportSize({ width: 1024, height: 900 });
  try {
    await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
    const tile = page.getByRole("link", { name: /מרכז הדרכה/ });
    await tile.waitFor();
    assert.equal(await tile.locator("svg").count() > 0, true, "the tile has an icon");
    await tile.click();
    await page.waitForURL(/\/learn$/);
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
  const guides = page.getByRole("region", { name: "מדריכים" }).getByRole("article");
  await guides.first().waitFor();
  assert.deepEqual(await guides.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label"))), ["מדריך הבעלים", "מדריך מנהל אדמיניסטרציה", "מדריך מנהל ייצור", "מדריך מנהל הדפסה", "מדריך מנהל קדם דפוס", "מדריך מנהל מכירות"]);
  const video = page.getByTestId("video-promo-film");
  const dur = await video.evaluate((v) => new Promise((ok) => (v.readyState >= 1 ? ok(v.duration) : v.addEventListener("loadedmetadata", () => ok(v.duration)))));
  assert.ok(dur > 190 && dur < 215, `film length ${dur}`);
  try {
    // מנהל ייצור: רק המדריך שלו (והסרט)
    await sql`update members set roles = 'production' where user_id = 'dev-user'`;
    await page.reload({ waitUntil: "networkidle" });
    const only = page.getByRole("region", { name: "מדריכים" }).getByRole("article");
    await page.getByRole("heading", { name: "מדריך מנהל ייצור" }).waitFor();
    assert.deepEqual(await only.evaluateAll((els) => els.map((e) => e.getAttribute("aria-label"))), ["מדריך מנהל ייצור"]);
    assert.equal(await only.getByRole("link", { name: /לקריאה באתר/ }).getAttribute("href"), "/guide/production.html");
    assert.equal(await only.getByRole("link", { name: /PDF להדפסה/ }).getAttribute("href"), "/guide/production.pdf");
    // אטלס האריזה — ספר קריאה לכל מנהל, באזור משלו
    assert.equal(await page.getByRole("region", { name: "ספר קריאה" }).getByRole("link", { name: /לקריאה באתר/ }).getAttribute("href"), "/guide/atlas.html");
  } finally {
    await sql`update members set roles = 'owner' where user_id = 'dev-user'`;
  }
  // המדריך עצמו: נפתח עם כל התמונות; ה־PDF קיים
  await page.goto(`${BASE}/guide/production.html`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: /פתיחת פקע — לעומק/ }).waitFor();
  const broken = await page.evaluate(() => [...document.images].filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.getAttribute("src")));
  assert.deepEqual(broken, [], "every screenshot loads");
  assert.equal((await page.request.get(`${BASE}/guide/production.pdf`)).status(), 200);
});

test("customers and items (owner 31.10): a click on a customer opens the whole intake card to edit, saved back to the list; suspected duplicates — one confirm merges every group where an item was chosen", async () => {
  const { page, sql } = app;
  const n = Math.floor(Math.random() * 99999);
  const name = `לקוח עריכה ${n}`;
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  const id = crypto.randomUUID();
  await sql`insert into customers (id, plant_id, name, address, city, contact, phone, payment_terms) values (${id}, ${plantId}, ${name}, 'הרצל 1', 'נתניה', 'דנה', '09-1111111', 'שוטף + 30')`;
  const items = [`DUPX${n}`, `DUPX${n}.`, `DUPY${n}`, `-DUPY${n}`].map((code) => ({ id: crypto.randomUUID(), code }));
  for (const it of items) await sql`insert into items (id, plant_id, item_code, description) values (${it.id}, ${plantId}, ${it.code}, 'פריט כפול')`;
  try {
    // לחיצה על הלקוח — הטופס של לקוח חדש, מלא בכרטיס שלו
    await page.goto(`${BASE}/customers`, { waitUntil: "networkidle" });
    await page.getByLabel("חיפוש לקוח").fill(name);
    await page.getByRole("button", { name: `עריכת ${name}` }).click();
    await page.waitForURL(new RegExp(`/customers/${id}$`));
    await page.getByRole("heading", { name, level: 1 }).waitFor();
    const company = page.getByRole("region", { name: "פרטי החברה" });
    assert.equal(await company.getByLabel("עיר").inputValue(), "נתניה");
    assert.equal(await company.getByLabel("שם (כמו ברשם)").isDisabled(), true, "the name stays");
    // owner 1.11: "לא ניתן יהיה לשנות את מספרו - זה שדה שנמשך אוטומטית" — the Hashavshevet number is not typed
    assert.equal(await company.getByLabel("מס׳ לקוח בחשבשבת").isDisabled(), true, "the Hashavshevet number is read-only");
    assert.equal(await page.getByLabel("שם איש קשר 1").inputValue(), "דנה");
    assert.equal(await page.getByRole("radio", { name: "שוטף + 30" }).getAttribute("aria-checked"), "true");
    assert.equal(await page.getByRole("region", { name: "איתור ברשם" }).count(), 0, "no registry search when editing");
    await company.getByLabel("עיר").fill("חדרה");
    await page.getByRole("button", { name: "שמירת הלקוח" }).first().click();
    await page.waitForURL(/\/customers$/);
    assert.equal((await sql`select city from customers where id = ${id}`)[0].city, "חדרה");

    // כפילויות: בוחרים בשתי קבוצות, ואישור אחד ממזג את שתיהן
    await page.goto(`${BASE}/items`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "בדיקה ומיזוג" }).click();
    const dups = page.getByRole("region", { name: "כפילויות" });
    await dups.getByRole("group", { name: new RegExp(`DUPX${n}`) }).getByRole("radio").first().check();
    await dups.getByRole("group", { name: new RegExp(`DUPY${n}`) }).getByRole("radio").first().check();
    await dups.getByRole("button", { name: /^מיזוג כל מה שנבחר \(2 מתוך/ }).click();
    await dups.getByText("למזג 2 קבוצות?").waitFor();
    await dups.getByRole("button", { name: "אישור", exact: true }).click();
    await page.getByText("מוזגו 2 קבוצות").waitFor();
    const left = await sql`select item_code, status from items where id = any(${items.map((it) => it.id)}) order by item_code`;
    assert.equal(left.filter((r) => r.status === "merged").length, 2, JSON.stringify(left));
  } finally {
    await sql`delete from items where id = any(${items.map((it) => it.id)})`;
    await sql`delete from customer_ship_locations where customer_id = ${id}`;
    await sql`delete from customer_contacts where plant_id = ${plantId} and customer = ${name}`;
    await sql`delete from customers where id = ${id}`;
  }
});

test("items and the order screen (owner 1.11): פרטים (LOT) in the item card — edit and view; edit offers 'מק״ט חדש אוטומטי (GL-…)' like opening; the order screen's 'פתיחת מק״ט חדש' starts on the automatic code and opens a GL item in פריטים with its details; typing a saved item's code on a line fills the line's פרטים", async () => {
  const { page, sql } = app;
  await page.setViewportSize({ width: 1920, height: 1080 });
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  const n = Math.floor(Math.random() * 99999);
  const code = `LOTX${n}`;
  const id = crypto.randomUUID();
  await sql`insert into items (id, plant_id, item_code, description) values (${id}, ${plantId}, ${code}, ${`קופסת פרטים ${n}`})`;
  try {
    // פריטים: עריכה עם מק״ט חדש אוטומטי ופרטים (LOT)
    await page.goto(`${BASE}/items`, { waitUntil: "networkidle" });
    await page.getByLabel("חיפוש פריטים").fill(code);
    await page.getByRole("button", { name: code, exact: true }).click();
    await page.getByRole("region", { name: `פריט ${code}` }).waitFor();
    await page.getByRole("complementary", { name: "כרטיס פריט" }).getByRole("button", { name: "עריכה", exact: true }).click();
    const form = page.getByRole("region", { name: "עריכת פריט" });
    assert.equal(await form.getByRole("radio", { name: "מק״ט — הקלדה" }).getAttribute("aria-checked"), "true", "editing keeps the code unless asked");
    await form.getByRole("radio", { name: "מק״ט חדש אוטומטי (GL-…)" }).click();
    await form.getByLabel("פרטים (LOT)").fill("וניל");
    await form.getByRole("button", { name: "שמירה" }).click();
    await page.getByText(/^נשמר GL-\d{5}$/).waitFor();
    const [saved] = await sql`select item_code, details from items where id = ${id}`;
    assert.match(saved.item_code, /^GL-\d{5}$/);
    assert.equal(saved.details, "וניל");
    await page.getByRole("region", { name: `פריט ${saved.item_code}` }).getByText("וניל", { exact: true }).waitFor();

    // מסך ההזמנה: פתיחת מק״ט חדש — אוטומטי, נפתח בפריטים עם הפרטים
    await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
    const lines = page.getByRole("region", { name: "שורות ההזמנה", exact: true });
    await lines.getByRole("button", { name: "פתיחת מק״ט חדש" }).click();
    const panel = lines.getByRole("group", { name: "פתיחת מק״ט חדש" });
    assert.equal(await panel.getByRole("radio", { name: "מק״ט חדש אוטומטי (GL-…)" }).getAttribute("aria-checked"), "true", "automatic first, like in פריטים");
    await panel.getByLabel("תיאור").fill(`מגש חדש ${n}`);
    await panel.getByLabel("פרטים (LOT) למק״ט החדש").fill("גרסה 2");
    await panel.getByRole("button", { name: "פתיחת הפריט והוספה לשורות" }).click();
    await panel.waitFor({ state: "detached" });
    const [fresh] = await sql`select item_code, details, origin from items where plant_id = ${plantId} and description = ${`מגש חדש ${n}`}`;
    assert.match(fresh.item_code, /^GL-\d{5}$/, "a GL item opened in פריטים");
    assert.deepEqual([fresh.details, fresh.origin], ["גרסה 2", "order"]);
    const rows = lines.locator("tbody tr");
    const last = rows.last();
    assert.equal(await last.locator("td").first().locator("input").inputValue(), fresh.item_code, "the new line has the GL code");
    assert.equal(await last.getByLabel("פרטים").inputValue(), "גרסה 2");

    // שורה: הקלדת מק״ט שמור ממלאת את הפרטים שלו
    await rows.first().locator("td").first().locator("input").fill(saved.item_code);
    assert.equal(await rows.first().getByLabel("פרטים").inputValue(), "וניל", "a saved item fills an empty פרטים");
    await sql`delete from items where plant_id = ${plantId} and description = ${`מגש חדש ${n}`}`;
  } finally {
    await sql`delete from item_changes where item_id = ${id}`;
    await sql`delete from items where id = ${id}`;
  }
});

test("order screen items (owner 1.11: \"תציג את 400 הפריטים האחרונים שהיו בשימוש · בחיפוש יוצג כל פריט\"): an old item that is not among the 400 loaded is found as its code is typed — the line gets its description and barcode", async () => {
  const { page, sql } = app;
  await page.setViewportSize({ width: 1920, height: 1080 });
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  const n = Math.floor(Math.random() * 99999);
  const code = `OLDBOX${n}`;
  const tag = `FILL${n}-`;
  await sql`insert into items (id, plant_id, item_code, description, barcode, updated_at) values (${crypto.randomUUID()}, ${plantId}, ${code}, ${`קופסה ישנה ${n}`}, ${`729${n}`}, now() - interval '400 days')`;
  // 400 פריטים חדשים יותר — הישן לא נטען עם המסך
  await sql`insert into items (id, plant_id, item_code, description, updated_at) select gen_random_uuid()::text, ${plantId}, ${tag} || g, 'מילוי', now() from generate_series(1, 400) g`;
  try {
    await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
    const lines = page.getByRole("region", { name: "שורות ההזמנה", exact: true });
    const first = lines.locator("tbody tr").first();
    await first.locator("td").first().locator("input").fill(code);
    await first.locator("td").nth(1).locator("input").and(page.locator(`[value="729${n}"]`)).waitFor();
    assert.equal(await first.locator("td").nth(4).locator("input").inputValue(), `קופסה ישנה ${n}`, "the description came from the search");
  } finally {
    await sql`delete from items where plant_id = ${plantId} and (item_code = ${code} or item_code like ${`${tag}%`})`;
  }
});

test("order screen items (owner 10.11: 'לא רואים את התיאור של המקטים'): the list shows the whole description, inside the screen, on a wide and a narrow window", async () => {
  const { page, sql } = app;
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  const n = Math.floor(Math.random() * 99999);
  const name = `לקוח תיאור ${n}`;
  const id = crypto.randomUUID();
  const long = `גליונות - הדפסת פרוצס + לכה מים מבריקה + לכה UV גבוהה + ריקוע נייר זהב מט ${n}`;
  await sql`insert into customers (id, plant_id, name) values (${id}, ${plantId}, ${name})`;
  await sql`insert into items (id, plant_id, customer_id, item_code, description) values (${crypto.randomUUID()}, ${plantId}, ${id}, ${`BOX${n}`}, ${long})`;
  try {
    await page.setViewportSize({ width: 1365, height: 800 });
    await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
    await page.getByLabel("שם לקוח").first().fill(name);
    const code = page.getByRole("region", { name: "שורות ההזמנה", exact: true }).locator("tbody tr").first().locator("td").first().getByRole("combobox");
    for (const width of [1365, 900]) {
      await page.evaluate(() => document.activeElement?.blur());
      await page.setViewportSize({ width, height: 800 });
      await page.waitForTimeout(400);
      await code.focus();
      const option = page.getByRole("option", { name: new RegExp(`BOX${n}`) });
      await option.waitFor();
      assert.ok((await option.innerText()).includes(long), `the whole description at ${width}`);
      const box = await option.locator("xpath=ancestor::*[@role='listbox']").evaluate((el) => {
        const r = el.getBoundingClientRect();
        const hint = [...el.querySelectorAll('[role="option"] span')].pop();
        return { left: r.left, right: r.right, clipped: hint.scrollWidth > hint.clientWidth + 1, sideScroll: el.scrollWidth > el.clientWidth + 1 };
      });
      assert.equal(box.clipped, false, `not cut at ${width}`);
      assert.equal(box.sideScroll, false, `no sideways scroll at ${width}`);
      assert.ok(box.left >= 0 && box.right <= width, `inside the screen at ${width}: ${box.left}-${box.right}`);
    }
  } finally {
    await page.setViewportSize({ width: 1280, height: 800 });
    await sql`delete from items where plant_id = ${plantId} and customer_id = ${id}`;
    await sql`delete from customers where id = ${id}`;
  }
});

test("order screen items (owner 3.11: \"התצוגה תראה רק מקטים של הלקוח. חיפוש יפתח מקטים נוספים\"): an empty field lists this customer's items, all of them; typing opens the others under their own heading; another customer gets their own list", async () => {
  const { page, sql } = app;
  await page.setViewportSize({ width: 1920, height: 1080 });
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  const n = Math.floor(Math.random() * 99999);
  const nameA = `לקוח מקטים א ${n}`;
  const nameB = `לקוח מקטים ב ${n}`;
  const idA = crypto.randomUUID();
  const idB = crypto.randomUUID();
  const tag = `CI${n}`;
  await sql`insert into customers (id, plant_id, name) values (${idA}, ${plantId}, ${nameA}), (${idB}, ${plantId}, ${nameB})`;
  // 12 פריטים ללקוח א׳ — יותר מ־8 השורות שהרשימה הציגה קודם
  await sql`insert into items (id, plant_id, customer_id, item_code, description, barcode) select gen_random_uuid()::text, ${plantId}, ${idA}, ${`${tag}-A`} || lpad(g::text, 2, '0'), ${`תיאור א ${n} `} || g, ${`71${n}`} || lpad(g::text, 2, '0') from generate_series(1, 12) g`;
  await sql`insert into items (id, plant_id, customer_id, item_code, description, barcode) values (${crypto.randomUUID()}, ${plantId}, ${idB}, ${`${tag}-B1`}, ${`תיאור ב ${n}`}, ${`72${n}`})`;
  // צד ב׳ של לקוח א׳: לא ברשימה. פריט בלי לקוח שהקוד שלו הוא תחילת הקודים של א׳. פריט של א׳ שהזמינו לאחרונה: ראשון
  await sql`insert into items (id, plant_id, customer_id, item_code, description) values (${crypto.randomUUID()}, ${plantId}, ${idA}, ${`${tag}-A01 - B צד`}, 'צד ב'), (${crypto.randomUUID()}, ${plantId}, null, ${`${tag}-A`}, ${`בלי לקוח ${n}`})`;
  await sql`update items set updated_at = now() + interval '1 hour' where plant_id = ${plantId} and item_code = ${`${tag}-A07`}`;
  const optionTexts = (list) => list.getByRole("option").allInnerTexts();
  // הרשימה של השדה הקודם נסגרת 120 מ״ש אחרי שעוזבים אותו: עד אז פתוחות שתי רשימות
  const openField = async (field) => {
    await field.focus();
    await page.waitForTimeout(200);
  };
  const leaveField = async () => {
    await page.evaluate(() => document.activeElement?.blur());
    await page.waitForTimeout(200);
  };
  try {
    await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
    const row = page.getByRole("region", { name: "שורות ההזמנה", exact: true }).locator("tbody tr").first();
    const code = row.locator("td").first().getByRole("combobox");
    const barcode = row.locator("td").nth(1).locator("input");
    const description = row.locator("td").nth(4).locator("input");
    const list = page.getByRole("listbox");

    // בלי לקוח: שדה ריק לא פותח רשימה של כל המפעל
    await code.focus();
    await page.waitForTimeout(400);
    assert.equal(await list.count(), 0, "no customer, no list until a search");
    await leaveField();

    // לקוח א׳: כל שלו, ורק שלו
    await page.getByLabel("שם לקוח").first().fill(nameA);
    await openField(code);
    await list.getByRole("option", { name: new RegExp(`${tag}-A12`) }).waitFor();
    let shown = await optionTexts(list);
    assert.equal(shown.length, 12, "all of the customer's items, not the first eight");
    assert.ok(shown.every((t) => t.includes(`${tag}-A`)), `only this customer's items: ${shown.join(" | ")}`);
    assert.ok(shown[0].includes(`${tag}-A07`), `the last used first: ${shown.slice(0, 3).join(" | ")}`);
    assert.ok(!shown.some((t) => t.includes("B צד")), "a side B code is not offered");
    assert.match(await list.innerText(), /מק״טים של הלקוח/);

    // ברקוד ותיאור באותו כלל
    await openField(barcode);
    await list.getByRole("option", { name: new RegExp(`71${n}12`) }).waitFor();
    assert.equal((await optionTexts(list)).length, 12);
    assert.match(await list.innerText(), /ברקודים של הלקוח/);
    await openField(description);
    await list.getByRole("option", { name: new RegExp(`תיאור א ${n} 12`) }).waitFor();
    assert.equal((await optionTexts(list)).length, 12);
    assert.match(await list.innerText(), /תיאורים של הלקוח/);

    // הקלדה מחפשת בכל הפריטים: של לקוח אחר, תחת כותרת משלו, והבחירה ממלאת את השורה
    await code.fill(`${tag}-B`);
    await page.waitForTimeout(200);
    const other = list.getByRole("option", { name: new RegExp(`${tag}-B1`) });
    await other.waitFor();
    assert.match(await list.innerText(), /מק״טים נוספים/);
    await other.click();
    await page.waitForFunction((v) => [...document.querySelectorAll("input")].some((i) => i.value === v), `תיאור ב ${n}`);
    assert.equal(await barcode.inputValue(), `72${n}`);

    // ריקון השדה מחזיר לרשימת הלקוח, גם אחרי שהחיפוש הביא פריט אחר
    await code.fill("");
    await list.getByRole("option", { name: new RegExp(`${tag}-A12`) }).waitFor();
    shown = await optionTexts(list);
    assert.ok(!shown.some((t) => t.includes(`${tag}-B1`)), "what a search found is not part of the customer's list");

    // קוד שהוקלד במלואו ו־Enter: הוא נשאר, גם כשאינו של הלקוח והלקוח יש לו קודים שמתחילים בו
    await code.fill(`${tag}-A`);
    await page.waitForTimeout(200);
    await list.getByRole("option", { name: new RegExp(`בלי לקוח ${n}`) }).waitFor();
    assert.ok((await optionTexts(list))[0].includes(`בלי לקוח ${n}`), "the exact code first");
    await code.press("Enter");
    assert.equal(await code.inputValue(), `${tag}-A`);
    await code.fill("");

    // הקלדה: קודם של הלקוח, אחר כך האחרים
    await code.fill(tag);
    await list.getByRole("option", { name: new RegExp(`${tag}-B1`) }).waitFor();
    shown = await optionTexts(list);
    assert.ok(shown.at(-1).includes(`${tag}-B1`), `the customer's items first: ${shown.join(" | ")}`);
    await code.fill("");
    await leaveField();

    // לקוח אחר: הרשימה שלו
    await page.getByLabel("שם לקוח").first().fill(nameB);
    await openField(code);
    await list.getByRole("option", { name: new RegExp(`${tag}-B1`) }).waitFor();
    shown = await optionTexts(list);
    assert.equal(shown.length, 1, `only the other customer's item: ${shown.join(" | ")}`);
  } finally {
    await sql`delete from order_drafts where customer in (${nameA}, ${nameB})`;
    await sql`delete from items where plant_id = ${plantId} and item_code like ${`${tag}-%`}`;
    await sql`delete from customers where id in (${idA}, ${idB})`;
  }
});

test("English delivery note (user, 14.10): a foreign customer in the card (HS CODE, Incoterms) gets English on the new note; pallets, units per carton and carton weight give the total weight (2 pallets, 10 × 10 units, 15 kg = 150); the note is a Packing List P…/26 with HS, Inco Terms and the packing summary", async () => {
  const { page, sql } = app;
  const name = `Export Corp ${Math.floor(Math.random() * 9999)}`;
  const [{ id: plantId }] = await sql`select id from plants limit 1`;
  await sql`insert into customers (id, plant_id, name, address, city, contact, phone) values (${crypto.randomUUID()}, ${plantId}, ${name}, '132 W 36th Street', 'NY 10018 USA', 'Sameh', '212-465-1818')`;
  await page.goto(`${BASE}/customers`, { waitUntil: "networkidle" });
  await page.getByLabel("חיפוש לקוח").fill(name);
  await page.getByRole("button", { name: `כרטיס לקוח ${name}` }).click();
  const card = page.getByRole("dialog", { name: "כרטיס לקוח" });
  const foreign = card.getByRole("group", { name: "לקוח חו״ל" });
  await foreign.getByLabel(/לקוח חו״ל — הזמנות בלי מע״מ/).check();
  // בלי HS — לא נשמר
  await card.getByRole("button", { name: "שמירה" }).click();
  await card.getByRole("alert").filter({ hasText: "HS CODE" }).waitFor();
  await foreign.getByLabel(/HS CODE/).fill("49090000/8");
  await foreign.getByLabel("תנאי מכר (Incoterms)").selectOption("EXW");
  await card.getByRole("button", { name: "שמירה" }).click();
  await card.waitFor({ state: "detached" });
  const w = await job({ item: "EXPORT-1", due: "2026-12-01", centers: ["pack", "ship"] });
  await sql`update orders set customer = ${name} where id = (select order_id from work_orders where id = ${w.id})`;
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
  await page.goto(`${BASE}/ship?view=new`, { waitUntil: "networkidle" });
  await page.getByRole("checkbox", { name: `בחירת פקע ${w.jobNo}` }).check();
  await page.getByRole("radio", { name: "English · P" }).and(page.locator("[aria-checked=true]")).waitFor();
  const pack = page.getByRole("group", { name: "פירוט האריזה" });
  await pack.getByLabel(`משטחים לפקע ${w.jobNo}`).fill("2");
  await pack.getByLabel(`יח׳ בקרטון לפקע ${w.jobNo}`).fill("10");
  await pack.getByLabel(`משקל קרטון לפקע ${w.jobNo}`).fill("15");
  await pack.getByLabel("משקל כללי").filter({ hasText: "150" }).waitFor();
  await page.getByRole("button", { name: /^הפקת תעודה/ }).click();
  await page.waitForURL(/\/ship\/[^/?]+/);
  await page.getByRole("button", { name: "בלי הדפסה" }).click();
  const sheet = page.locator(".screen-only .delivery-sheet");
  await sheet.getByText(/Packing List/).waitFor();
  const text = await sheet.innerText();
  assert.match(text, /P\d{5}\/\d{2}/, "series P");
  assert.match(text, /HS #\s*:\s*49090000\/8/);
  assert.match(text, /Inco Terms\s*:\s*EXW/);
  assert.match(text, /10 boxes · 2 pallets/);
  assert.match(text, /Total Weight \(kg\):\s*150/);
  assert.equal(await sheet.getAttribute("dir"), "ltr");
});

test("cartons next to each item (owner 2.11, M00009/26: 32870 at 320 = 102*320 + 1*230): on the new-note form each picked line has its own units per carton, the breakdown follows the quantity and the units with no typed carton count; the printed note in Hebrew and in English shows it inside each item's row; the page keeps its signature", async () => {
  const { page, sql } = app;
  const made = [];
  for (const [item, perCarton] of [["CTN-A", 320], ["CTN-B", 0]]) {
    const w = await job({ item, due: "2026-12-01", centers: ["pack", "ship"] });
    if (perCarton) await sql`update orders set center_traits = ${JSON.stringify({ pack: { perCarton: String(perCarton) } })}, lot = ${'שיש 86*68 2 ק"ג, פרטים ארוכים שלא נחתכים בהדפסה של התעודה'} where id = (select order_id from work_orders where id = ${w.id})`;
    await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 830, print: false });
    made.push(w);
  }
  const [a, b] = made;
  for (const lang of ["עברית · M", "English · P"]) {
    await page.goto(`${BASE}/ship?view=new`, { waitUntil: "networkidle" });
    await page.getByRole("checkbox", { name: `בחירת פקע ${a.jobNo}` }).check();
    await page.getByRole("checkbox", { name: `בחירת פקע ${b.jobNo}` }).check();
    await page.getByRole("radio", { name: lang }).click();
    const pack = page.getByRole("group", { name: "פירוט האריזה" });
    const split = (w) => pack.getByLabel(`פירוט קרטונים לפקע ${w.jobNo}`);
    // יח׳ בקרטון מהאריזה: מחושב מיד. בלי יח׳ בקרטון: אין מספר קרטונים, ואין סה״כ חלקי
    await split(a).getByText("2*320 + 1*190").waitFor();
    assert.equal(await pack.getByLabel(`יח׳ בקרטון לפקע ${a.jobNo}`).inputValue(), "320");
    await split(b).getByText("חסר יח׳ בקרטון").waitFor();
    assert.equal(await pack.getByLabel("קרטונים", { exact: true }).count(), 0, "no typed carton count");
    assert.equal(await pack.getByLabel("סה״כ קרטונים").count(), 0, "no sum of cartons between lines");
    assert.equal(await pack.getByLabel("משטחים", { exact: true }).count(), 0, "no pallets for the whole note");
    await pack.getByLabel(`משטחים לפקע ${a.jobNo}`).fill("3");
    await pack.getByLabel(`משטחים לפקע ${b.jobNo}`).fill("2");
    // מתעדכן כשמשנים כמות ויח׳ בקרטון
    await page.getByLabel(`כמות לפקע ${a.jobNo}`).fill("640");
    await split(a).getByText("2*320", { exact: true }).waitFor();
    await page.getByLabel(`כמות לפקע ${a.jobNo}`).fill("830");
    await split(a).getByText("2*320 + 1*190").waitFor();
    await pack.getByLabel(`יח׳ בקרטון לפקע ${b.jobNo}`).fill("100");
    await split(b).getByText("8*100 + 1*30").waitFor();
    await pack.getByLabel(`משקל קרטון לפקע ${a.jobNo}`).fill("10");
    await pack.getByLabel(`משקל קרטון לפקע ${b.jobNo}`).fill("4");
    // 2.59375 × 10 + 8.3 × 4
    await pack.getByLabel("משקל כללי").getByText("59.1").waitFor();
    // בטלפון (המחסנאי בחצר): השורות נכנסות לרוחב, בלי גלילה הצידה
    await page.setViewportSize({ width: 375, height: 812 });
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 375, "no sideways scroll on a phone");
    if (process.env.E2E_SHOTS) await pack.screenshot({ path: `${process.env.E2E_SHOTS}/carton-form-phone.png` });
    await page.setViewportSize({ width: 1400, height: 900 });
    if (process.env.E2E_SHOTS) await pack.screenshot({ path: `${process.env.E2E_SHOTS}/carton-form.png` });
    await page.getByRole("button", { name: /^הפקת תעודה/ }).click();
    await page.waitForURL(/\/ship\/[^/?]+/);
    await page.getByRole("button", { name: "בלי הדפסה" }).click();
    const sheet = page.locator(".screen-only .delivery-sheet");
    await sheet.waitFor();
    const row = (item) => sheet.locator("tbody tr", { hasText: item });
    assert.match(await row("CTN-A").innerText(), /2\*320 \+ 1\*190/, "next to the item");
    assert.match(await row("CTN-B").innerText(), /8\*100 \+ 1\*30/, "its own packing");
    assert.doesNotMatch(await row("CTN-A").innerText(), /8\*100/);
    // הפרטים של הפקע (בעלים 3.11, M00011: "הפרטים ריקים"), שלמים ולא חתוכים
    assert.match(await row("CTN-A").innerText(), /שיש 86\*68 2 ק"ג, פרטים ארוכים שלא נחתכים בהדפסה של התעודה/);
    if (!lang.startsWith("English")) {
      const clipped = await row("CTN-A").locator("td").nth(3).evaluate((td) => td.scrollWidth > td.clientWidth);
      assert.equal(clipped, false, "the details wrap, nothing cut");
    }
    const text = await sheet.innerText();
    if (lang.startsWith("English")) {
      assert.match(await row("CTN-A").innerText(), /3 boxes · 3 pallets/);
      assert.match(await row("CTN-B").innerText(), /9 boxes · 2 pallets/);
      assert.doesNotMatch(text, /No of boxes|No\. of Pallets|Quantity per Box/, "not summed between lines");
      assert.match(text, /Total Weight \(kg\):\s*59\.1/);
    } else {
      assert.match(await row("CTN-A").innerText(), /3 קרטונים · 3 משטחים/);
      assert.match(await row("CTN-B").innerText(), /9 קרטונים · 2 משטחים/);
      assert.doesNotMatch(text, /קרטונים:|משטחים:|יח׳ בקרטון:|סה״כ כמות/, "not summed between lines");
      assert.equal(await sheet.locator("tfoot").count(), 0, "no total row under the items");
      assert.match(text, /משקל כללי:\s*59\.1/);
    }
    // בסדר הנכון על הדף: הכפל מתחיל משמאל גם בעברית (ב־innerText לא רואים תיבה הפוכה)
    const lefts = await row("CTN-A").evaluate((tr) => {
      const walk = document.createTreeWalker(tr, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        if (!n.data.includes("2*320")) continue;
        const at = (i) => {
          const r = document.createRange();
          r.setStart(n, i);
          r.setEnd(n, i + 1);
          return r.getBoundingClientRect().left;
        };
        return [at(0), at(n.data.length - 1)];
      }
      return null;
    });
    assert.ok(lefts && lefts[0] < lefts[1], `2*320 + 1*190 reads left to right: ${JSON.stringify(lefts)}`);
    const fit = await sheet.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }));
    assert.ok(fit.scroll <= fit.client + 1, `the page is whole: ${JSON.stringify(fit)}`);
    if (process.env.E2E_SHOTS) await sheet.screenshot({ path: `${process.env.E2E_SHOTS}/carton-${lang.startsWith("English") ? "en" : "he"}.png` });
    const noteId = new URL(page.url()).pathname.split("/").pop();
    // תעודה מלפני 2.11 (M00009: 320 בכותרת, כלום בשורה): נשארת כמו שהייתה, בלי פירוט ליד הפריט (בעלים: "לא לגעת")
    await sql`update delivery_lines set per_carton = 0, cartons = 0, pallets = 0, pack_split = '', weight_kg = 0, pack_by_line = false where delivery_id = ${noteId}`;
    await sql`update deliveries set pallets = 5, per_carton = 320, cartons = 0, carton_kg = 0, weight_kg = 0 where id = ${noteId}`;
    await page.reload({ waitUntil: "networkidle" });
    const old = page.locator(".screen-only .delivery-sheet");
    await old.locator("tbody tr", { hasText: "CTN-A" }).waitFor();
    if (lang.startsWith("English")) assert.match(await old.locator("tbody tr", { hasText: "CTN-A" }).innerText(), /2x320 \+ 1x190/, "the English note printed this from the header before 2.11");
    else assert.doesNotMatch(await old.locator("tbody tr", { hasText: "CTN-A" }).innerText(), /\*320/);
    // והסיכום שלה נשאר בתחתית, כמו שהודפס
    assert.match(await old.innerText(), lang.startsWith("English") ? /No\. of Pallets:\s*5/ : /משטחים:\s*5/);
    if (!lang.startsWith("English")) assert.match(await old.innerText(), /סה״כ כמות\s*1,660/);
    // לא מנפיקים: הטיוטה מבוטלת, והשורות חוזרות לשפה הבאה
    await sql`update deliveries set status = 'cancelled' where id = ${noteId}`;
  }
});

test("scanned note in print (owner 2.11): 4 full pallets and one with a part carton on one row, a second part pallet on its own row, inside the item's row — Hebrew and English", async () => {
  const { page, sql } = app;
  for (const [lang, item] of [["he", "CTN-SCAN-HE"], ["en", "CTN-SCAN-EN"]]) {
    const jobNo = String(700000 + Math.floor(Math.random() * 99999));
    const pallets = [1600, 1600, 1600, 1600, 1060, 690];
    const qty = pallets.reduce((n, q) => n + q, 0);
    const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer: `לקוח סריקה ${lang}`, itemCode: item, description: item, qty, gross: qty, dueDate: "2026-12-01" });
    const { id } = await app.call(API, "advanceOrder", { orderId, qty, gross: qty });
    await app.call(API, "saveRoute", { woId: id, centers: ["pack", "ship"] });
    await app.call(API, "releaseWork", [id]);
    await sql`update orders set center_traits = ${JSON.stringify({ pack: { perCarton: "320" } })} where id = ${orderId}`;
    if (lang === "en") await sql`insert into customers (id, plant_id, name, foreign_customer, hs_code, doc_lang) select ${crypto.randomUUID()}, plant_id, ${`לקוח סריקה ${lang}`}, true, '4909', 'en' from orders where id = ${orderId}`;
    const subs = [];
    for (const q of pallets) subs.push((await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: id, qty: q, print: false })).destWoNo);
    for (const code of subs) await app.call(API, "scanPallet", { code, samePlace: false });
    const done = await app.call(API, "confirmScanDraft", { weights: { [item]: 8 } });
    assert.equal(done.kind, "done");
    await page.goto(`${BASE}/ship/${done.deliveryId}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "בלי הדפסה" }).click().catch(() => {});
    const sheet = page.locator(".screen-only .delivery-sheet");
    await sheet.waitFor();
    const rows = sheet.locator("tbody tr");
    assert.equal(await rows.count(), 1, "one line for the item");
    const text = await rows.first().innerText();
    assert.match(text, /4 X 5\*320 \+ 1 X \(3\*320 \+ 1\*100\)\s+1 X \(2\*320 \+ 1\*50\)/);
    assert.match(text, lang === "en" ? /27 boxes · 6 pallets/ : /27 קרטונים · 6 משטחים/, "4×5 + 4 + 3 cartons on the item's row");
    if (process.env.E2E_SHOTS) await sheet.screenshot({ path: `${process.env.E2E_SHOTS}/scan-${lang}.png` });
  }
});

test("QA rows that were manual only (qa-coverage): Ctrl+K jumps to the search; a click outside a window closes it; on a phone width (375) the main screens have no sideways scroll; a job whose printing finished shows in 'הודפסו'", async () => {
  const { page, sql } = app;
  // Ctrl+K
  await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
  await page.keyboard.press("Control+k");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "חיפוש פקע, לקוח או מק״ט");
  // לחיצה מחוץ לחלון
  const plant0 = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  await sql`insert into customers (id, plant_id, name, address, city) values (${crypto.randomUUID()}, ${plant0}, ${`לקוח חלון ${Math.floor(Math.random() * 9999)}`}, 'הרצל 2', 'נתניה')`;
  await page.goto(`${BASE}/customers`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /^כרטיס לקוח / }).first().click();
  const card = page.getByRole("dialog", { name: "כרטיס לקוח" });
  await card.waitFor();
  const box = await card.boundingBox();
  await page.mouse.click(box.x + 4, box.y + 4);
  await card.waitFor({ state: "detached" });
  // רוחב טלפון
  await page.setViewportSize({ width: 375, height: 800 });
  try {
    for (const path of ["/", "/floor", "/centers", "/release", "/ship", "/dies"]) {
      await page.goto(`${BASE}${path}`, { waitUntil: "networkidle" });
      const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert.ok(over <= 1, `${path}: ${over}px sideways`);
    }
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
  // הודפסו
  const [{ id: plantId }] = await sql`select id from plants limit 1`;
  const w = await job({ item: "PRINTED-1", due: "2026-12-01", centers: ["print", "die"] });
  await app.call(API, "startSetup", { woId: w.id, machineId: `${plantId}-kba` });
  await app.call(API, "startRun", w.id);
  await app.call(API, "finishStep", { woId: w.id });
  await page.goto(`${BASE}/printed`, { waitUntil: "networkidle" });
  await page.getByText(w.jobNo).first().waitFor();
});

test("back in the management frame (owner 3.11): on every screen; the first press returns to the last action, each further press goes down the hierarchy; Today with nothing behind has none", async () => {
  const { page, sql } = app;
  const w = await job({ item: "BACK-FRAME", due: "2026-12-01", centers: ["print", "die"] });
  const back = () => page.locator("header").getByRole("button", { name: "חזרה" });
  const to = (href) => page.evaluate((h) => window.__TSR_ROUTER__.navigate({ href: h }), href);
  // הכתובת זזה לפני שהמסך הבא נטען: לחיצה מוקדמת נופלת על החץ של המסך הקודם. מחכים לכותרת החדשה
  const press = async (where, sameScreen = false) => {
    const title = await page.locator(".shell-top h1").innerText();
    await back().click();
    await page.waitForURL(where, { timeout: 10_000 });
    if (!sameScreen) await page.waitForFunction((t) => document.querySelector(".shell-top h1")?.innerText !== t, title, { timeout: 30_000 });
  };
  await page.setViewportSize({ width: 1280, height: 900 });
  try {
    await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
    await page.getByRole("navigation", { name: "תפריט הניהול" }).waitFor();
    assert.equal(await back().count(), 0, "Today, nothing behind");
    // קופצים בין מסכים: הלחיצה הראשונה לאחרון שהיית בו, השנייה למטה בהיררכיה ולא עוד צעד אחורה
    await to("/gantt");
    await page.waitForURL(/\/gantt/);
    await to("/release");
    await page.waitForURL(/\/release/);
    await to("/centers");
    await page.waitForURL(/\/centers$/);
    await press(/\/release/);
    await press(/\/floor$/);
    assert.equal(await back().count(), 0, "the top of the hierarchy: no more");
    // פקע: תור → תחנה (בלי מסגרת) → חזרה לתור → בחירת תחנה → «היום», דרך "/" שמעביר הלאה
    await to("/queue/print");
    await page.waitForURL(/\/queue\/print/);
    await to(`/station/${w.id}`);
    await page.locator("h1", { hasText: w.jobNo }).waitFor();
    await press(/\/queue\/print/);
    // תחנה עם כמה מכונות: קודם בחירת המכונה
    await press(/\/centers(\/print)?$/);
    if (new URL(page.url()).pathname !== "/centers") await press(/\/centers$/);
    await press(/\/floor$/);
    await page.getByRole("navigation", { name: "תפריט הניהול" }).waitFor();
    assert.equal(await back().count(), 0, "'/' only passes on: not a screen to return to");
    // כרטיס פקע: החזרה סוגרת אותו לתוצאות, עם החיפוש; שוב — למטה
    await to("/lookup?q=BACK-FRAME");
    await page.waitForURL(/\/lookup/);
    await page.locator("button, a, td").filter({ hasText: w.jobNo }).first().waitFor();
    await to(`/lookup?q=BACK-FRAME&wo=${w.id}`);
    await page.getByRole("link", { name: "שינוי ניתוב" }).waitFor();
    await press((u) => u.pathname === "/lookup" && !u.searchParams.get("wo") && u.searchParams.get("q") === "BACK-FRAME", true);
    await press(/\/floor$/);
    // כרטיס שנפתח בכתובת ישירה: אין מאיפה באת — התוצאות, ואז למטה
    await page.goto(`${BASE}/lookup?q=BACK-FRAME&wo=${w.id}`, { waitUntil: "networkidle" });
    await page.getByRole("link", { name: "שינוי ניתוב" }).waitFor();
    await press((u) => u.pathname === "/lookup" && !u.searchParams.get("wo"), true);
    await press(/\/floor$/);
    // כרטיס מקישור ← "תוצאות": החזרה יורדת, לא פותחת אותו שוב
    await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /תוצאות/ }).click();
    await page.waitForURL((u) => u.pathname === "/lookup" && !u.searchParams.get("wo"));
    await press(/\/floor$/);
    // פקע מדויקת שנפתחת מעצמה ממסך אחר: החזרה לאותו מסך, לא לרשימה שלא ראית
    await to("/gantt");
    await page.waitForURL(/\/gantt/);
    await to(`/lookup?q=${w.jobNo}`);
    await page.getByRole("link", { name: "שינוי ניתוב" }).waitFor();
    assert.equal(new URL(page.url()).searchParams.get("wo"), w.id, "the card opened by itself");
    await press(/\/gantt/);
    // הלוגו בתחנה: "/" מעביר הלאה, ו«היום» חוזר לתחנה
    await to(`/station/${w.id}`);
    await page.locator("h1", { hasText: w.jobNo }).waitFor();
    await page.locator("header a.shell-brand").first().click();
    await page.waitForURL(/\/floor$/);
    await press(new RegExp(`/station/${w.id}`));
    // בתוך מסך: הפעולה האחרונה. הצעה פתוחה ← הרשימה, והטופס לא הולך לאיבוד
    await to("/quote");
    await page.getByRole("button", { name: "+ הצעה חדשה" }).click();
    await page.getByRole("button", { name: "כל ההצעות" }).waitFor();
    await back().click();
    await page.getByRole("button", { name: /חזרה להצעה/ }).waitFor();
    assert.match(page.url(), /\/quote/);
    // קליטת לקוח מתוך הצעה: החץ חוזר להצעה כמו שהייתה, עם מה שהוקלד
    await page.getByRole("button", { name: /חזרה להצעה/ }).click();
    const newName = `לקוח חזרה ${crypto.randomUUID().slice(0, 6)}`;
    await page.getByPlaceholder("שם הלקוח").fill(newName);
    await page.getByRole("button", { name: new RegExp(`לקוח חדש: ״${newName}״`) }).click();
    await page.waitForURL(/\/customers\/new/);
    await page.locator(".shell-top h1", { hasText: "לקוח חדש" }).waitFor();
    await back().click();
    await page.getByRole("button", { name: "כל ההצעות" }).waitFor();
    await page.waitForURL((u) => u.pathname === "/quote" && !u.search);
    assert.equal(await page.getByPlaceholder("שם הלקוח").inputValue(), newName, "the quote as it was");
    // הזמנה: טופס ריק לא שואל
    await to("/order");
    await page.getByRole("region", { name: "שורות ההזמנה", exact: true }).waitFor();
    await page.waitForLoadState("networkidle");
    const noAsk = () => assert.fail("a clean order form must not ask");
    page.once("dialog", noAsk);
    await page.locator(".shell-top h1", { hasText: "פתיחת הזמנה" }).waitFor();
    await back().click();
    await page.waitForURL((u) => u.pathname !== "/order", { timeout: 10_000 });
    page.off("dialog", noAsk);
    // טופס הזמנה שהוקלד: החץ שואל, וביטול נשאר במסך
    const cameToOrder = page.url();
    await to("/order");
    await page.getByRole("region", { name: "שורות ההזמנה", exact: true }).locator("tbody tr").first().locator("td").first().locator("input").fill("BACK-ORDER");
    const askLeave = page.getByRole("alertdialog", { name: "למחוק את הטיוטה?" });
    await back().click();
    await askLeave.waitFor();
    await askLeave.getByRole("button", { name: "חזרה להזמנה" }).click();
    await askLeave.waitFor({ state: "hidden" });
    assert.match(page.url(), /\/order/);
    // מי שנשאר בהזמנה ויצא אחר כך, חוזר למסך שממנו בא
    await back().click();
    await askLeave.waitFor();
    await askLeave.getByRole("button", { name: "למחוק את הטיוטה" }).click();
    await page.waitForURL((u) => u.href === cameToOrder, { timeout: 10_000 });
    // דוחות חשבשבת: הדוח הקודם, בית הדוחות, «היום»
    await to("/hash?v=customers");
    await page.waitForURL(/v=customers/);
    await to("/hash?v=reports");
    await page.waitForURL(/v=reports/);
    await press((u) => u.search === "?v=customers", true);
    await press((u) => u.pathname === "/hash" && !u.search, true);
    await press(/\/floor$/);
    // קפיצות בתפריט (1440: הלוח קבוע). «היום» בלוגו: יש לאן לחזור; שני מסכים הלוך וחזור: האחרון שהיית בו
    await page.setViewportSize({ width: 1440, height: 900 });
    const side = page.locator(".admin-side");
    await page.goto(`${BASE}/lookup`, { waitUntil: "networkidle" });
    const onScreen = (text) => page.locator(".shell-top h1", { hasText: text }).waitFor();
    await side.locator("a[data-frame-brand]").click();
    await onScreen("היום");
    await press((u) => u.pathname === "/lookup");
    await page.locator(".admin-panel").getByRole("link", { name: "שחרור", exact: true }).click();
    await onScreen("שחרור פקעות");
    await page.locator(".admin-panel").getByRole("link", { name: "שאילתא", exact: true }).click();
    await onScreen("שאילתא לפקע");
    await page.locator(".admin-panel").getByRole("link", { name: "שחרור", exact: true }).click();
    await onScreen("שחרור פקעות");
    await press(/\/lookup/);
    // חיפוש למעלה מפקע לפקע: הלחיצה הראשונה — הפקע הקודמת
    const w2 = await job({ item: "BACK-FRAME-2", due: "2026-12-01", centers: ["print", "die"] });
    const top = page.locator(".shell-search input");
    await top.fill(w.jobNo);
    await top.press("Enter");
    await page.waitForURL((u) => u.searchParams.get("wo") === w.id);
    await page.getByRole("link", { name: "שינוי ניתוב" }).waitFor();
    await top.fill(w2.jobNo);
    await top.press("Enter");
    await page.waitForURL((u) => u.searchParams.get("wo") === w2.id);
    await press((u) => u.searchParams.get("wo") === w.id, true);
    // מספר שהוקלד בחיפוש של השאילתא עצמה: הרשימה נשארת, והחזרה סוגרת אליה
    await page.locator(".admin-panel").getByRole("link", { name: "שאילתא", exact: true }).click();
    await page.waitForURL((u) => u.pathname === "/lookup" && !u.search);
    const own = page.getByLabel("חיפוש פקעות");
    await own.fill(w.jobNo);
    await own.press("Enter");
    await page.waitForURL((u) => u.searchParams.get("wo") === w.id);
    await press((u) => u.pathname === "/lookup" && !u.searchParams.get("wo") && u.searchParams.get("q")?.includes(w.jobNo), true);
    // שני פריטים של ‎/manage‎ בתפריט: הראשון הוא האחרון שהיית בו
    await page.goto(`${BASE}/manage?tab=inbox`, { waitUntil: "networkidle" });
    await page.locator('a[data-group="plant"]').click();
    await page.waitForURL((u) => u.pathname === "/manage" && !u.search);
    await back().click();
    await page.waitForURL((u) => u.searchParams.get("tab") === "inbox", { timeout: 10_000 });
    // רשימת ההצעות: שורה רגילה, עם המרווח והיישור שלה
    await to("/quote");
    await page.getByRole("button", { name: "+ הצעה חדשה" }).waitFor();
    const quoteRow = page.locator('section[aria-label="רשימת הצעות"] button.grid').first();
    if (await quoteRow.count()) {
      const look = await quoteRow.evaluate((el) => ({ pad: getComputedStyle(el).paddingTop, align: getComputedStyle(el).textAlign }));
      assert.deepEqual(look, { pad: "12px", align: "right" });
    }
    // מנהל מכירות בלבד: «היום» שלו הוא "/" — גם שם החץ מופיע כשיש מסך שממנו באת
    try {
      await sql`update members set roles = 'sales' where user_id = 'dev-user'`;
      await page.goto(`${BASE}/customers`, { waitUntil: "networkidle" });
      await side.locator("a[data-frame-brand]").click();
      await page.getByLabel("מסך הבית לפי תפקיד").waitFor();
      await press(/\/customers$/);
      await press((u) => u.pathname === "/");
      await page.getByLabel("מסך הבית לפי תפקיד").waitFor();
      assert.equal(await back().count(), 0, "home, nothing behind");
    } finally {
      await sql`update members set roles = 'owner' where user_id = 'dev-user'`;
      await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    if (process.env.E2E_SHOTS) {
      await to("/centers");
      await page.waitForURL(/\/centers$/);
      await back().waitFor();
      await page.screenshot({ path: `${process.env.E2E_SHOTS}/frame-back.png` });
    }
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("back from the pallet scan (owner 16.11: \"כפתור אחורה מעביר אותי ממסך 1 למסך 2\" — delivery notes back to the scan): first press to the notes, the next one down to Today; a screen under this one is never 'back'", async () => {
  const { page } = app;
  const back = () => page.locator("header").getByRole("button", { name: "חזרה" });
  const press = async (where) => {
    const title = await page.locator(".shell-top h1").innerText();
    await back().click();
    await page.waitForURL(where, { timeout: 10_000 });
    await page.waitForFunction((t) => document.querySelector(".shell-top h1")?.innerText !== t, title, { timeout: 30_000 });
  };
  const toScan = async () => {
    await page.getByRole("link", { name: "סריקת משטחים" }).click();
    await page.waitForURL(/\/ship-scan/);
    await page.locator(".shell-top h1").filter({ hasText: "סריקת" }).waitFor();
  };
  await page.setViewportSize({ width: 390, height: 844 });
  try {
    await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
    await page.goto(`${BASE}/ship`, { waitUntil: "networkidle" });
    // הדרך שבצילום: מהתעודות לסריקה, חזרה בחץ — ושוב בחץ
    await toScan();
    await press(/\/ship$/);
    await press(/\/floor$/);
    // "אחורה" של הטלפון מהסריקה, ואז החץ בתעודות
    await page.goto(`${BASE}/ship`, { waitUntil: "networkidle" });
    await toScan();
    await page.goBack();
    await page.waitForURL(/\/ship$/);
    await page.locator(".shell-top h1").filter({ hasText: "תעודות" }).waitFor();
    await press(/\/floor$/);
    // לשונית בתעודות, לסריקה וחזרה: לאותה לשונית, ואז למטה
    await page.goto(`${BASE}/ship`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /ממתינות למשלוח/ }).click();
    await page.waitForURL(/view=new/);
    await toScan();
    await press((u) => u.pathname === "/ship" && u.searchParams.get("view") === "new");
    await press(/\/floor$/);
    // הסריקה נטענה מחדש (קיצור בטלפון, עדכון גרסה) ו"אחורה" של הטלפון טוען את התעודות: החץ לא חוזר לסריקה שמתחתיו
    await page.goto(`${BASE}/ship`, { waitUntil: "networkidle" });
    await page.goto(`${BASE}/ship-scan`, { waitUntil: "networkidle" });
    await page.locator(".shell-top h1").filter({ hasText: "סריקת" }).waitFor();
    await page.goBack({ waitUntil: "networkidle" });
    await page.locator(".shell-top h1").filter({ hasText: "תעודות" }).waitFor();
    await press(/\/floor$/);
  } finally {
    await page.setViewportSize({ width: 1280, height: 900 });
  }
});

test("back on the tablet (owner 3.11): choosing a station is the bottom, no arrow; from the home queue the arrow goes down and stops there, no circle", async () => {
  const { page } = app;
  const ctx = await page.context().browser().newContext({
    viewport: { width: 1280, height: 800 },
    locale: "he-IL",
    timezoneId: "Asia/Jerusalem",
    userAgent: "Mozilla/5.0 (Linux; Android 13; SM-X200; wv) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36 GoldFlowTablet/1.0.0 (station; SM-X200; Android 13)",
  });
  await ctx.route((url) => url.hostname !== "localhost" && url.hostname !== "127.0.0.1", (route) => route.abort());
  const tab = await ctx.newPage();
  const back = () => tab.locator("header").getByRole("button", { name: "חזרה" });
  try {
    await tab.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await tab.waitForURL(/\/centers$/);
    await tab.getByRole("heading", { name: "בחר מרכז עבודה לדיווח" }).waitFor();
    assert.equal(await back().count(), 0, "no home station: the stations are the bottom");
    await tab.goto(`${BASE}/queue/print?machineId=`, { waitUntil: "networkidle" });
    await tab.getByRole("button", { name: "קביעה כתחנת הבית של הטאבלט" }).click();
    await tab.getByRole("button", { name: "תחנת הבית של הטאבלט ✓" }).waitFor();
    await tab.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await tab.waitForURL(/\/queue\/print/);
    await back().click();
    await tab.waitForURL(/\/centers(\/print)?$/);
    if (new URL(tab.url()).pathname !== "/centers") {
      await tab.waitForFunction(() => !/תור/.test(document.querySelector(".shell-top h1")?.innerText ?? ""));
      await back().click();
      await tab.waitForURL(/\/centers$/);
    }
    await tab.getByRole("heading", { name: "בחר מרכז עבודה לדיווח" }).waitFor();
    assert.equal(await back().count(), 0, "the stations are the bottom, no circle back to the queue");
  } finally {
    await ctx.close();
  }
});

test("queue on a phone (owner 3.11: \"כל שורה צריכה להכיל יותר פרטים קריאים במובייל. שם הלקוח, שם העבודה, פקע, מקט, כמות\"): a card with all five, the job name on two lines, nothing under 13 px, nothing sideways; a late job has a red date and a soft wash; scan and materials side by side, search below, count and sort above the list", async () => {
  const { page, sql } = app;
  const n = crypto.randomUUID().slice(0, 6);
  const customer = `לקוח ארוך מאוד בע״מ ושותפים לאריזה ${n}`;
  const description = `קופסה מודפסת שם עבודה ארוך מאוד עם הרבה מילים כדי לראות שתי שורות ${n}`;
  const item = `PCX-LONG-ITEM-CODE-${n}`;
  const w = await job({ item, due: "2020-01-01", centers: ["print", "die"], dot: "DOT 7788" });
  await sql`update orders o set customer = ${customer}, description = ${description}, due_date = '2020-01-01' from work_orders x where x.id = ${w.id} and o.id = x.order_id`;
  const other = await job({ item: "GL-00361", due: "2027-03-01", centers: ["print", "pack"] });
  await page.setViewportSize({ width: 390, height: 844 });
  try {
    await page.goto(`${BASE}/queue/print?machineId=`, { waitUntil: "networkidle" });
    const card = page.locator("button", { hasText: w.jobNo }).first();
    await card.waitFor();
    // הפקע והשלב בשורה אחת גם כשהאיחור ארוך; כרטיס רגיל בלי פרטים נוספים נשאר נמוך, שיכנסו כמה במסך
    const lined = await card.evaluate((el, no) => {
      const spans = [...el.querySelectorAll("span")];
      const number = spans.find((e) => e.textContent === no);
      const step = spans.find((e) => /^שלב /.test(e.textContent));
      return Math.abs(number.getBoundingClientRect().bottom - step.getBoundingClientRect().bottom) < 8;
    }, w.jobNo);
    assert.ok(lined, "the job number and its step on one line");
    const plain = await page.locator("button", { hasText: other.jobNo }).first().boundingBox();
    assert.ok(plain.height <= 130, `a plain card stays low: ${plain.height}`);
    for (const text of [w.jobNo, customer, description]) await card.getByText(text).first().waitFor();
    await card.getByText(item).waitFor();
    await card.getByText("1,000").waitFor();
    const look = await card.evaluate((el) => {
      const small = [...el.querySelectorAll("*")].filter((e) => e.children.length === 0 && e.textContent.trim() && getComputedStyle(e).display !== "none" && parseFloat(getComputedStyle(e).fontSize) < 13).map((e) => e.textContent.trim());
      const job = [...el.querySelectorAll("span")].find((e) => e.textContent.startsWith("קופסה מודפסת"));
      const lines = job.getBoundingClientRect().height / parseFloat(getComputedStyle(job).lineHeight);
      return { small, lines: Math.round(lines), width: el.scrollWidth - el.clientWidth, page: document.documentElement.scrollWidth - window.innerWidth };
    });
    assert.deepEqual(look.small, [], "nothing under 13 px");
    assert.equal(look.lines, 2, "the job name has room");
    assert.ok(look.width <= 0 && look.page <= 0, `nothing sideways: ${JSON.stringify(look)}`);
    // באיחור: תאריך אדום, ורקע רך ולא בלוק ורוד
    const late = await card.evaluate((el) => getComputedStyle(el).backgroundColor);
    assert.equal(late, "rgb(254, 246, 246)");
    await card.getByText(/באיחור/).waitFor();
    // הפס שלמעלה: סריקה וחומרי עזר זה ליד זה, החיפוש ברוחב מלא מתחתם
    const [scan, materials, search] = [await page.getByRole("button", { name: "סריקת ברקוד" }).boundingBox(), await page.getByRole("button", { name: "חומרי עזר" }).boundingBox(), await page.getByLabel("חיפוש בתור").boundingBox()];
    assert.ok(Math.abs(scan.y - materials.y) < 2 && scan.height === materials.height, "one line, one height");
    assert.ok(search.y > scan.y + scan.height - 1, "search below");
    // הכותרת: התחנה בלבד, והמיון זמין גם בלי כותרות העמודות
    assert.match(await page.locator(".shell-top h1").innerText(), /^הדפסה/);
    await page.getByRole("button", { name: "תאריך אספקה", exact: true }).waitFor();
    await page.getByRole("button", { name: "DOT", exact: true }).click();
    assert.equal(await page.getByRole("button", { name: "DOT", exact: true }).getAttribute("aria-pressed"), "true");
    await page.getByRole("button", { name: "תאריך אספקה", exact: true }).click();
    await page.getByText(/\d+ פקעות|פקע אחת/).first().waitFor();
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/queue-phone.png` });
    // הרוחב הצר, ושפה שמתחילה משמאל
    await page.setViewportSize({ width: 320, height: 700 });
    const narrow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    assert.ok(narrow <= 0, `320 px: nothing sideways (${narrow})`);
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/queue-phone-320.png` });
    // מילה ארוכה בלי רווחים ו־DOT ארוך: אף כרטיס בתור לא מתרחב מעבר למסך. "DOT" פעם אחת, ואצווה שהיא רק סימון צד לא משאירה תווית ריקה
    await page.setViewportSize({ width: 360, height: 800 });
    const token = `AW26_GLOBAL_WHITE_CARD_MASTER_CARTON_LABEL_41x60_FINAL_${n}`;
    const wide = await job({ item: "GL-00362", due: "2027-03-02", centers: ["print", "pack"], dot: "ABCDEFGHIJKLMNOPQRSTUVWXYZ1234567890ABCD" });
    await sql`update orders o set description = ${token} from work_orders x where x.id = ${wide.id} and o.id = x.order_id`;
    const sideLot = await job({ item: "GL-00363", due: "2027-03-03", centers: ["print", "pack"] });
    await sql`update orders o set lot = 'צד B', details = '' from work_orders x where x.id = ${sideLot.id} and o.id = x.order_id`;
    await page.goto(`${BASE}/queue/print?machineId=`, { waitUntil: "networkidle" });
    await page.locator("button", { hasText: wide.jobNo }).first().waitFor();
    const widths = await page.evaluate(() => ({
      cards: [...document.querySelectorAll("button")].filter((e) => /שלב /.test(e.textContent)).map((e) => e.getBoundingClientRect().width),
      page: document.documentElement.scrollWidth - window.innerWidth,
    }));
    assert.ok(widths.cards.length >= 3 && widths.cards.every((x) => x <= 360), `no card past the screen: ${JSON.stringify(widths)}`);
    assert.ok(widths.page <= 0, `nothing sideways with a long word: ${widths.page}`);
    assert.doesNotMatch(await card.innerText(), /DOT\s+DOT/, "DOT once");
    assert.match(await card.innerText(), /DOT 7788/);
    const labelled = page.locator("button", { hasText: sideLot.jobNo }).first();
    assert.doesNotMatch(await labelled.innerText(), /פרטים/, "a side mark alone leaves no empty label");
    // המק״ט ארוך והאספקה יורדת לשורה משלה: היא מתחילה מימין, לא נצמדת לשמאל
    const rightEdge = await card.evaluate((el) => {
      const due = [...el.querySelectorAll("span")].find((e) => e.textContent === "אספקה");
      return el.getBoundingClientRect().right - due.getBoundingClientRect().right;
    });
    assert.ok(rightEdge < 30, `the due date starts at the right: ${rightEdge}`);
    // במחשב — הטבלה כמו שהייתה: הכרטיס לא דולף
    await page.setViewportSize({ width: 1400, height: 900 });
    await page.locator(".shell-top h1", { hasText: "פקודות עבודה" }).waitFor();
    await page.getByRole("columnheader", { name: /תחנה הבאה/ }).waitFor();
    assert.equal(await page.getByRole("group", { name: "מיון" }).isVisible(), false, "the phone's sort is not on the computer");
    // לקוח ושם עבודה ברצף אחד בכיוון הדף, וכמות ארוכה גולשת בעמודה שלה
    const flow = await card.evaluate((el) => {
      const name = [...el.querySelectorAll("span")].find((e) => e.textContent.startsWith("קופסה מודפסת"));
      const qty = [...el.querySelectorAll("span")].find((e) => /^1,000/.test(e.textContent));
      return { bidi: getComputedStyle(name).unicodeBidi, wrap: getComputedStyle(qty).whiteSpace };
    });
    assert.equal(flow.bidi, "normal");
    assert.equal(flow.wrap, "normal");
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("back from management (user, 15.10): 'אנשים' on home opens management on the people tab; switching tabs is not a step — back returns home, not to the management menu; from the menu, back returns to the menu", async () => {
  const { page } = app;
  const back = () => page.locator("header").getByRole("button", { name: "חזרה" });
  // מתחת ל־1100: אריחי מסך הבית ו־‎/floor‎ — מעל, התפריט הוא הפס
  await page.setViewportSize({ width: 1024, height: 900 });
  try {
    await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /אנשים/ }).first().click();
    await page.waitForURL(/\/manage\?tab=people/);
    // מתחת ל־1100 (הבעלים 14.12): "כל ההגדרות" → הרשימה המקובצת → בחירה; גם זה מחליף את הכתובת, לא צעד
    await page.getByRole("button", { name: "כל ההגדרות" }).click();
    await page.getByRole("button", { name: "שלבים ומכונות", exact: true }).click();
    await page.waitForURL(/tab=stages/);
    await back().click();
    await page.waitForURL((u) => u.pathname === "/", { timeout: 10_000 });
    await page.getByLabel("מסך הבית לפי תפקיד").waitFor();
    // מתפריט הניהול → הגדרות → חזרה = התפריט
    await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
    await page.getByRole("link", { name: /^הגדרות/ }).click();
    await page.waitForURL(/\/manage/);
    await back().click();
    await page.waitForURL(/\/floor$/, { timeout: 10_000 });
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("open screen (owner 4.11: 'כל החלק האינפורמטיבי מיותר - לחיצה על V לא צריכה לפתוח שום דבר כרגע'): a V opens no card; only the copy from an earlier run stays, because it changes what the move to release does", async () => {
  const { page } = app;
  const item = `V-${crypto.randomUUID().slice(0, 6)}`;
  const order = async (itemCode) => {
    const jobNo = String(790000 + Math.floor(Math.random() * 99999));
    await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח V", itemCode, description: "קופסה", qty: 1000, gross: 1000, dueDate: "2027-03-01" });
    return jobNo;
  };
  const plain = await order(`${item}-new`);
  await job({ item, due: "2027-02-01", centers: ["print", "die"] });
  const repeat = await order(item);
  await page.goto(`${BASE}/open`, { waitUntil: "networkidle" });
  const mark = (no) => page.locator("tr", { hasText: no }).first().locator("input[type=checkbox]").first();
  await mark(plain).check();
  const move = page.getByRole("button", { name: "העבר לשחרור" });
  assert.equal(await move.isEnabled(), true, "the bar opens for the row");
  assert.equal(await page.locator("#order-detail").count(), 0);
  for (const gone of ["פירוט לפני העברה לשחרור", "תיאום", "לקוח ומשלוח", "סמנו שורה כדי"]) assert.equal(await page.getByText(gone).count(), 0, gone);
  // שורה חוזרת: מועתק בהעברה, אז רואים ממי ואפשר להחליף
  await mark(plain).uncheck();
  await mark(repeat).check();
  await page.getByText("העתק בהעברה לשחרור").waitFor();
  await page.getByText(/מקושרת אל פקע|בחרו מאיזו פקע להעתיק/).waitFor();
  assert.equal(await page.getByText("פירוט לפני העברה לשחרור").count(), 0);
});

test("order lines by keyboard (owner 5.11, approved sketch): Shift + the plus copies that row right under it with everything in it, a plain plus still adds an empty row at the end; F3 in a cell takes the cell above, overwrites, stays in the cell; nothing above does nothing; only that cell; outside the cells F3 stays the browser's", async () => {
  const { page } = app;
  await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
  const rows = page.locator("table:has(tfoot[aria-label='סיכום הזמנה']) > tbody > tr");
  const cell = (row, col) => rows.nth(row).locator("td").nth(col).locator("input:not([type=checkbox]), textarea").first();
  const rowValues = async (row) => {
    const out = [];
    for (const col of [0, 1, 2, 3, 4, 5]) out.push(await cell(row, col).inputValue());
    return out;
  };
  const plus = (row) => rows.nth(row).getByRole("button", { name: "הוספת שורת פריט" });
  await cell(0, 0).fill("BOX1635");
  await page.keyboard.press("Escape");
  await cell(0, 1).fill("7290011");
  await page.keyboard.press("Escape");
  await cell(0, 2).fill("5000");
  await cell(0, 4).fill("מגש 2 שורות");
  await page.keyboard.press("Escape");
  await cell(0, 5).fill("לבן");
  await page.getByLabel("מחיר יח׳ שורה 1").fill("1.25");
  const first = await rowValues(0);
  await plus(0).click({ modifiers: ["Shift"] });
  assert.equal(await rows.count(), 2, "one more row");
  assert.deepEqual(await rowValues(1), first, "everything in the row");
  await page.getByLabel("מחיר יח׳ שורה 2").focus();
  assert.equal(await page.getByLabel("מחיר יח׳ שורה 2").inputValue(), "1.25");
  // באמצע הרשימה: מיד מתחת לשורה שנלחצה
  await cell(1, 0).fill("BOX1619");
  await page.keyboard.press("Escape");
  await plus(0).click({ modifiers: ["Shift"] });
  assert.deepEqual([await cell(0, 0).inputValue(), await cell(1, 0).inputValue(), await cell(2, 0).inputValue()], ["BOX1635", "BOX1635", "BOX1619"], "right under the clicked row");
  // + רגיל: שורה ריקה בסוף, כמו קודם
  await plus(0).click();
  assert.equal(await rows.count(), 4);
  assert.equal(await cell(3, 0).inputValue(), "", "empty at the end");
  // F3: מהתא שמעל, דורס, והסמן נשאר
  await cell(3, 4).focus();
  await page.keyboard.press("F3");
  assert.equal(await cell(3, 4).inputValue(), await cell(2, 4).inputValue());
  assert.equal(await page.evaluate(() => document.activeElement?.tagName), "INPUT");
  assert.equal(await cell(3, 0).inputValue(), "", "only that cell");
  await cell(3, 2).fill("999");
  await page.keyboard.press("F3");
  assert.equal(await cell(3, 2).inputValue(), "5000", "overwrites");
  await cell(3, 5).focus();
  await page.keyboard.press("F3");
  assert.equal(await cell(3, 5).inputValue(), "לבן", "a text area too");
  await page.getByLabel("מחיר יח׳ שורה 4").focus();
  await page.keyboard.press("F3");
  assert.equal(await page.getByLabel("מחיר יח׳ שורה 4").inputValue(), "1.25", "price");
  // מק״ט: רק המק״ט
  await cell(3, 4).fill("");
  await cell(3, 0).focus();
  await page.keyboard.press("F3");
  assert.equal(await cell(3, 0).inputValue(), "BOX1619");
  await page.keyboard.press("Escape");
  assert.equal(await cell(3, 4).inputValue(), "", "the description stays empty");
  // שורה ראשונה, או תא ריק מעל: כלום
  await cell(0, 0).focus();
  await page.keyboard.press("F3");
  assert.equal(await cell(0, 0).inputValue(), "BOX1635");
  await cell(1, 4).fill("נשאר");
  await page.keyboard.press("Escape");
  await cell(0, 4).fill("");
  await page.keyboard.press("Escape");
  await cell(1, 4).focus();
  await page.keyboard.press("F3");
  assert.equal(await cell(1, 4).inputValue(), "נשאר", "an empty cell above doesn't erase");
  await page.getByText("F3: העתקה מהתא שמעל").waitFor();
});

test("opened order (user, 15.10): the order window prints (order confirmation) and changes — customer PO, a line's description and quantity are saved and shown; the delivery date opens the date-change window", async () => {
  const { page, sql } = app;
  const n = Math.floor(Math.random() * 899) + 100;
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  const code = `26/W${n}`;
  await sql`insert into orders (id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details, qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type, units_per_hour, created_by, spec, station_notes)
    values (${crypto.randomUUID()}, ${plantId}, ${`W${n}1`}, ${`PO-W${n}`}, ${60000 + n}, ${code}, ${`לקוח שינוי ${n}`}, 'WIT-1', 'דגניה', '', 1000, 1, 1000, 1000, '2026-12-01', 'רגיל', 0, 'dev-user', '{}', '[]')`;
  await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
  await page.getByRole("tab", { name: "הזמנות שנפתחו" }).click();
  const list = page.getByRole("region", { name: "הזמנות שנפתחו" });
  await list.getByLabel("חיפוש הזמנה").fill(`לקוח שינוי ${n}`);
  await list.getByRole("row", { name: new RegExp(`הזמנה ${code}`) }).click();
  const dlg = page.getByRole("dialog", { name: `הזמנה ${code}` });
  assert.equal(await dlg.getByRole("link", { name: "הדפסה" }).getAttribute("href"), `/order-print/${encodeURIComponent(code)}`);
  await dlg.getByRole("button", { name: "שינוי הזמנה" }).click();
  await dlg.getByLabel("הזמנת לקוח").fill(`PO-W${n}-B`);
  await dlg.getByLabel(`תיאור W${n}1`).fill("דגניה 861498 חדש");
  await dlg.getByLabel(`כמות W${n}1`).fill("1500");
  await dlg.getByRole("button", { name: `שינוי תאריך אספקה W${n}1` }).click();
  await page.getByRole("dialog").filter({ hasText: /תאריך/ }).last().getByRole("button", { name: /ביטול|סגור/ }).first().click();
  await dlg.getByRole("button", { name: "שמירת השינויים" }).click();
  await dlg.getByText(/ההזמנה עודכנה — עדכון 1./).waitFor();
  await dlg.getByText(`PO-W${n}-B`).first().waitFor();
  await dlg.getByRole("cell", { name: "דגניה 861498 חדש" }).waitFor();
  await dlg.getByRole("cell", { name: "1,500" }).waitFor();
  const row = await sql`select order_no, qty_ordered, qty_for_wo from orders where order_code = ${code}`;
  assert.deepEqual([row[0].order_no, Number(row[0].qty_ordered), Number(row[0].qty_for_wo)], [`PO-W${n}-B`, 1500, 1500]);
  // הדפסה — אישור פתיחת הזמנה
  await dlg.getByRole("link", { name: "הדפסה" }).click();
  await page.waitForURL(/\/order-print\//);
  await page.getByText(`PO-W${n}-B`).first().waitFor();
});

test("merging order lines (owner 10.11): on the open form the two stages of one item become one line in units, the total stays, and the merge can be undone", async () => {
  const { page } = app;
  await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
  const row = (i) => page.locator("table.order-items tbody tr").nth(i);
  const cell = (r, c) => row(r).locator("td").nth(c).locator("input, textarea").first();
  await page.getByRole("button", { name: "הוספת שורת פריט" }).first().click();
  for (const [i, price, op] of [[0, "0.77", "ציפוי מט"], [1, "1.096", "לכה UV"]]) {
    await cell(i, 0).fill("MERGE-1");
    await page.getByLabel(`כמות שורה ${i + 1}`).fill("2757");
    await cell(i, 4).fill("קשמיר מארז");
    await cell(i, 5).fill(op);
    await page.getByLabel(`מחיר יח׳ שורה ${i + 1}`).fill(price);
  }
  await page.getByLabel(`אספקה שורה 1`).fill("2027-03-11");
  await page.getByLabel(`אספקה שורה 2`).fill("2027-03-07");
  // ההצעה: אותו מק״ט ואותה כמות במחירים שונים
  await page.getByText("נראות כמו שלבים של פריט אחד").waitFor();
  await page.getByRole("button", { name: "איחוד", exact: true }).click();
  const dlg = page.getByRole("dialog", { name: "איחוד שורות" });
  assert.equal(await dlg.getByLabel("תיאור מאוחד").inputValue(), "קשמיר מארז");
  assert.equal(await dlg.getByLabel("פעולות").inputValue(), "ציפוי מט + לכה UV");
  assert.equal(await dlg.getByRole("button", { name: "איחוד לשורה אחת" }).isDisabled(), true, "no units yet");
  await dlg.getByLabel("כמות יחידות").fill("11028");
  await dlg.getByText("0.466 ליחידה").waitFor();
  await dlg.getByText("הפרש של").waitFor();
  await dlg.getByRole("button", { name: "איחוד לשורה אחת" }).click();
  await dlg.waitFor({ state: "detached" });
  assert.equal(await page.locator("table.order-items tbody tr").count(), 1);
  assert.equal(await page.getByLabel("כמות שורה 1").inputValue(), "11028");
  assert.equal(await page.getByLabel("אספקה שורה 1").inputValue(), "11/03/2027", "the later date, shown day first (the owner 16.12)");
  assert.match(await page.getByRole("contentinfo", { name: "סיכום הזמנה" }).or(page.locator("tfoot")).first().innerText(), /5,144\.56/);
  await page.getByRole("button", { name: "שורה מאוחדת · ביטול איחוד" }).click();
  assert.equal(await page.locator("table.order-items tbody tr").count(), 2);
  assert.equal(await page.getByLabel("כמות שורה 2").inputValue(), "2757");
  // סימון ידני של שורות
  await page.getByRole("button", { name: "להשאיר כך" }).click();
  assert.equal(await page.getByText("נראות כמו שלבים של פריט אחד").count(), 0);
  await page.getByLabel("סימון לאיחוד שורה 1").check();
  await page.getByLabel("סימון לאיחוד שורה 2").check();
  await page.getByRole("button", { name: "איחוד שורות (2)" }).click();
  await page.getByRole("dialog", { name: "איחוד שורות" }).getByRole("button", { name: "ביטול" }).click();
});

test("merging order lines (owner 10.11): on change order the free lines become one, a line on the floor can't be picked, and the merge is saved with the customer's lines kept", async () => {
  const { page, sql } = app;
  const n = Math.floor(Math.random() * 899) + 100;
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  const code = `26/L${n}`;
  const lines = [["1", "0.77", "ציפוי מט", "2027-03-11"], ["2", "1.096", "לכה UV", "2027-03-07"], ["3", "0.5", "ברצפה", "2027-03-07"]];
  const ids = [];
  for (const [i, price, op, due] of lines) {
    const id = crypto.randomUUID();
    ids.push(id);
    await sql`insert into orders (id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details, lot, qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type, units_per_hour, created_by, spec, station_notes)
      values (${id}, ${plantId}, ${`L${n}${i}`}, ${`PO-L${n}`}, ${70000 + n}, ${code}, ${`לקוח איחוד ${n}`}, 'LIT-1', 'קשמיר', '', ${op}, 2757, 1, 2757, 2757, ${due}, 'רגיל', 0, 'dev-user', ${JSON.stringify({ unitPrice: price })}, '[]')`;
  }
  await sql`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by) values (${crypto.randomUUID()}, ${plantId}, ${`L${n}3`}, ${ids[2]}, 2757, 2757, 'released', 'dev-user')`;
  await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
  await page.getByRole("tab", { name: "הזמנות שנפתחו" }).click();
  const list = page.getByRole("region", { name: "הזמנות שנפתחו" });
  await list.getByLabel("חיפוש הזמנה").fill(`לקוח איחוד ${n}`);
  await list.getByRole("row", { name: new RegExp(`הזמנה ${code}`) }).click();
  const dlg = page.getByRole("dialog", { name: `הזמנה ${code}` });
  await dlg.getByRole("button", { name: "שינוי הזמנה" }).click();
  assert.equal(await dlg.getByLabel(`סימון לאיחוד L${n}3`).count(), 0, "a job on the floor can't be picked");
  await dlg.getByText("נראות כמו שלבים של פריט אחד").waitFor();
  await dlg.getByRole("button", { name: "איחוד", exact: true }).click();
  const ask = page.getByRole("dialog", { name: "איחוד שורות" });
  await ask.getByLabel("כמות יחידות").fill("11028");
  await ask.getByRole("button", { name: "איחוד לשורה אחת" }).click();
  await ask.waitFor({ state: "detached" });
  // לפני השמירה אפשר לבטל, והשורה חוזרת
  await dlg.getByRole("button", { name: "שורה מאוחדת · ביטול איחוד" }).click();
  assert.equal(await dlg.getByLabel(`כמות L${n}1`).inputValue(), "2757");
  await dlg.getByLabel(`סימון לאיחוד L${n}1`).check();
  await dlg.getByLabel(`סימון לאיחוד L${n}2`).check();
  await dlg.getByRole("button", { name: "איחוד שורות (2)" }).click();
  await ask.getByLabel("כמות יחידות").fill("11028");
  await ask.getByRole("button", { name: "איחוד לשורה אחת" }).click();
  await ask.waitFor({ state: "detached" });
  await dlg.getByRole("button", { name: "שמירת השינויים" }).click();
  await dlg.getByText(/ההזמנה עודכנה — עדכון 1./).waitFor();
  await dlg.getByText(/אוחדה מ:/).waitFor();
  const rows = await sql`select job_no, qty_ordered, lot, due_date::text as due from orders where order_code = ${code} order by job_no`;
  assert.deepEqual(rows.map((r) => [r.job_no, Number(r.qty_ordered), r.lot]), [[`L${n}1`, 11028, "ציפוי מט + לכה UV"], [`L${n}3`, 2757, "ברצפה"]]);
  assert.equal(rows[0].due.slice(0, 10), "2027-03-11", "the job with the later date stays");
  await dlg.locator("summary", { hasText: "יומן שינויים" }).click();
  await dlg.getByText(/אוחדו שורות/).waitFor();
});

test("order form (owner 1.11): a foreign customer's form is in English with the delivery place on it; a repeat item in another spelling is marked in the open screen", async () => {
  const { page, sql } = app;
  const plant = (await sql`select id from plants limit 1`)[0].id;
  const owner = (await sql`select user_id from members where plant_id = ${plant} limit 1`)[0].user_id;
  const add = (no, code, item, spec) => sql`insert into orders (id, plant_id, job_no, order_no, order_code, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec) values (${crypto.randomUUID()}, ${plant}, ${no}, 'PO77', ${code}, 'Globe Tags Corp', ${item}, 'Tag', 1000, 1000, 1000, '2027-01-15', ${owner}, ${spec})`;
  const old = crypto.randomUUID();
  await sql`insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec) values (${old}, ${plant}, '88001', 'PO1', 'Globe Tags Corp', 'IM#255016/524509', 'Tag', 1000, 1000, 1000, '2026-01-15', ${owner}, '{}')`;
  await sql`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by) values (${crypto.randomUUID()}, ${plant}, 'W88001', ${old}, 1000, 1000, 'done', ${owner})`;
  await add("88002", "26/00777", "255016-524509", JSON.stringify({ foreign: "כן", currency: "USD", unitPrice: "0.0872", shipToName: "NILE TEXTILE", shipToContact: "NOUR", shipAddress: "INDUSTRIAL ZONE", shipToCity: "EL-MENIA, EGYPT" }));

  await page.goto(`${BASE}/order-print/${encodeURIComponent("26/00777")}`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "Order Confirmation" }).waitFor();
  await page.getByText("Ship to").waitFor();
  await page.getByText("NILE TEXTILE").waitFor();
  await page.getByText("EL-MENIA, EGYPT").waitFor();
  // מחיר היחידה המלא, כדי שמחיר × כמות ייתן את הסכום שעל הדף (בעלים 12.11): 0.0872 × 1,000 = 87.20, לא 0.087
  const priceRow = (await page.locator(".order-sheet tbody tr").first().innerText()).replace(/\s+/g, " ");
  assert.match(priceRow, /\$0\.0872 \$87\.20/, priceRow);
  assert.equal(await page.getByText("אישור הזמנה", { exact: true }).locator(".order-sheet *").count().catch(() => 0), 0);
  if (process.env.GF_SHOT) await page.locator(".order-sheet").first().screenshot({ path: process.env.GF_SHOT });

  await page.goto(`${BASE}/open`, { waitUntil: "networkidle" });
  const row = page.getByRole("row").filter({ hasText: "255016-524509" });
  await row.first().waitFor();
  await row.getByText("חוזר").first().waitFor();
});

test("the order window's button goes where the job is (owner 3.11, 26/00028: \"הפקע אינה נמצאת במסך הפתיחה למרות שנפתחה\"): waiting — the open screen, marked, with no 'saved' note; moved to release — the release screen; on the floor — its card; the open screen's old address says where the job is, not 'nothing waiting'", async () => {
  const { page, sql } = app;
  const n = Math.floor(Math.random() * 899) + 100;
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  const code = `26/Y${n}`;
  const job = `Y${n}1`;
  const other = `Y${n}2`;
  const customer = `לקוח מעבר ${n}`;
  const orderIds = [crypto.randomUUID(), crypto.randomUUID()];
  const insert = (id, jobNo, orderCode, orderNo) => sql`insert into orders (id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details, qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type, units_per_hour, created_by, spec, station_notes)
    values (${id}, ${plantId}, ${jobNo}, ${orderNo}, ${70000 + n}, ${orderCode}, ${customer}, 'YIT-1', 'קופסה', '', 1000, 1, 1000, 1000, '2026-12-01', 'רגיל', 0, 'dev-user', '{}', '[]')`;
  await insert(orderIds[0], job, code, `תם ${n}/11`);
  await insert(orderIds[1], other, `26/Z${n}`, `PO-Z${n}`);
  const openWindow = async () => {
    await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
    await page.getByRole("tab", { name: "הזמנות שנפתחו" }).click();
    const list = page.getByRole("region", { name: "הזמנות שנפתחו" });
    await list.getByLabel("חיפוש הזמנה").fill(customer);
    await list.getByRole("row", { name: new RegExp(`הזמנה ${code}`) }).click();
    return page.getByRole("dialog", { name: `הזמנה ${code}` });
  };
  try {
    // ממתינה: למסך הפתיחה, מסומנת. לא נשמר כאן כלום עכשיו
    await (await openWindow()).getByRole("link", { name: "לפקע במסך הפתיחה" }).click();
    await page.waitForURL(/\/open\?/);
    const box = page.getByRole("checkbox", { name: `בחירת פקע ${job}` });
    await box.waitFor();
    await page.waitForFunction((name) => document.querySelector(`input[aria-label="${name}"]`)?.checked, `בחירת פקע ${job}`);
    assert.equal(await page.getByText("ההזמנה נשמרה").count(), 0, "nothing was saved just now");

    // עברה לשחרור, ואותה כתובת של מסך הפתיחה (חלון ישן, חזרה אחורה)
    const oldAddress = page.url();
    await page.getByRole("button", { name: "העבר לשחרור" }).click();
    await page.waitForURL(/\/release\?wo=/);
    const woId = new URL(page.url()).searchParams.get("wo").replace(/"/g, "");
    await page.goto(oldAddress, { waitUntil: "networkidle" });
    const here = page.getByRole("group", { name: "לא ממתינות כאן" });
    await here.getByText(`פקע ${job} כבר במסך השחרור`).waitFor();
    assert.equal(await page.getByText("ההזמנה נשמרה").count(), 0);
    assert.equal(await page.getByText("אין הזמנות שממתינות לפתיחה").count(), 0, "others are waiting: it isn't true");
    await page.getByRole("button", { name: /הצגת כל \d+ השורות שממתינות/ }).click();
    await page.getByRole("checkbox", { name: `בחירת פקע ${other}` }).waitFor();
    await here.getByRole("link", { name: "למסך השחרור" }).click();
    await page.waitForURL(/\/release\?wo=/);

    // החיפוש שהוקלד במסך הפתיחה מוצא אותה גם כן
    await page.goto(`${BASE}/open`, { waitUntil: "networkidle" });
    await page.getByPlaceholder("חיפוש", { exact: true }).fill(job);
    await page.getByRole("group", { name: "לא ממתינות כאן" }).getByText(`פקע ${job} כבר במסך השחרור`).waitFor();
    await page.getByRole("group", { name: "לא ממתינות כאן" }).getByRole("link", { name: "כל התוצאות בשאילתא" }).waitFor();
    // החיפוש מוצא גם את מס׳ ההזמנה שבטבלה, בלי תלות באותיות גדולות וקטנות (הזמנה בלי מספר לקוח מגיעה מהשמירה כך)
    await page.getByPlaceholder("חיפוש", { exact: true }).fill(`26/z${n}`);
    await page.getByRole("checkbox", { name: `בחירת פקע ${other}` }).waitFor();

    // מנהלת משרד: מסך השחרור לא בתפקיד שלה, אז הכפתור והמשפט מובילים לכרטיס הפקע
    await sql`update members set roles = 'admin' where user_id = 'dev-user'`;
    const office = await openWindow();
    await office.getByRole("link", { name: "לכרטיס הפקע" }).click();
    await page.waitForURL(/\/lookup\?wo=/);
    await page.getByText(new RegExp(`^פקע ${job}$`)).first().waitFor();
    assert.equal(await page.getByText("המסך הזה לא בתפקיד שלך").count(), 0);
    await page.goto(oldAddress, { waitUntil: "networkidle" });
    await page.getByRole("group", { name: "לא ממתינות כאן" }).getByRole("link", { name: "לכרטיס הפקע" }).waitFor();
    await sql`update members set roles = 'owner' where user_id = 'dev-user'`;

    // הכפתור בחלון: למסך השחרור, והפקע שם. בטבלה רשום איפה היא
    let dlg = await openWindow();
    await dlg.getByRole("cell", { name: "במסך השחרור" }).waitFor();
    await dlg.getByRole("link", { name: "לפקע במסך השחרור" }).click();
    await page.waitForURL(/\/release\?wo=/);
    await page.getByText(job).first().waitFor();

    // ברצפה: לכרטיס הפקע
    await sql`update work_orders set status = 'released' where id = ${woId}`;
    dlg = await openWindow();
    await dlg.getByRole("link", { name: "לכרטיס הפקע" }).click();
    await page.waitForURL(/\/lookup\?wo=/);
    await page.getByText(new RegExp(`^פקע ${job}$`)).first().waitFor();
  } finally {
    await sql`update members set roles = 'owner' where user_id = 'dev-user'`;
    await sql`delete from work_orders where order_id = any(${orderIds})`;
    await sql`delete from orders where id = any(${orderIds})`;
  }
});

test("order change — lines (user, 15.10): in the order window add a line and delete a line, with a reason; the save is 'עדכון 1' with its log, the new job is in the list, and the printout says 'אישור הזמנה — עדכון 1'", async () => {
  const { page, sql } = app;
  const n = Math.floor(Math.random() * 899) + 100;
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  const code = `26/V${n}`;
  for (const i of [1, 2]) {
    await sql`insert into orders (id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details, qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type, units_per_hour, created_by, spec, station_notes)
      values (${crypto.randomUUID()}, ${plantId}, ${`V${n}${i}`}, ${`PO-V${n}`}, ${50000 + n}, ${code}, ${`לקוח שורות ${n}`}, ${`VIT-${i}`}, 'קופסה', '', 1000, 1, 1000, 1000, '2026-12-01', 'רגיל', 0, 'dev-user', '{}', '[]')`;
  }
  await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
  await page.getByRole("tab", { name: "הזמנות שנפתחו" }).click();
  const list = page.getByRole("region", { name: "הזמנות שנפתחו" });
  await list.getByLabel("חיפוש הזמנה").fill(`לקוח שורות ${n}`);
  await list.getByRole("row", { name: new RegExp(`הזמנה ${code}`) }).click();
  const dlg = page.getByRole("dialog", { name: `הזמנה ${code}` });
  await dlg.getByRole("button", { name: "שינוי הזמנה" }).click();
  await dlg.getByRole("button", { name: `מחיקת שורה V${n}2` }).click();
  await dlg.getByRole("button", { name: "+ הוספת שורה" }).click();
  await dlg.getByLabel("מק״ט שורה חדשה 1").fill("NEWBOX");
  await dlg.getByLabel("תיאור שורה חדשה 1").fill("קופסה חדשה");
  await dlg.getByLabel("כמות שורה חדשה 1").fill("700");
  await dlg.getByLabel("סיבת השינוי").fill("בקשת לקוח");
  await dlg.getByRole("button", { name: "שמירת השינויים" }).click();
  await dlg.getByText(/ההזמנה עודכנה — עדכון 1\. נוספה הפקע/).waitFor();
  await dlg.getByText("עדכון 1", { exact: true }).waitFor();
  await dlg.getByRole("cell", { name: "NEWBOX" }).waitFor();
  assert.equal(await dlg.getByText(`V${n}2`, { exact: true }).count(), 0, "the deleted line is gone");
  await dlg.getByText(/יומן שינויים \(1\)/).click();
  await dlg.getByText(new RegExp(`נמחקה שורה V${n}2`)).waitFor();
  await dlg.getByText(/בקשת לקוח/).first().waitFor();
  const rows = await sql`select job_no, item_code, qty_ordered from orders where order_code = ${code} order by job_no`;
  assert.equal(rows.length, 2);
  assert.ok(rows.some((r) => r.item_code === "NEWBOX" && Number(r.qty_ordered) === 700));
  await dlg.getByRole("link", { name: "הדפסה" }).click();
  await page.waitForURL(/\/order-print\//);
  await page.getByText("אישור הזמנה — עדכון 1").first().waitFor();
});

test("leaving prepress prints a job sign by itself (user, 15.10): 'קידום הפקע להדפסה' moves the whole job to printing and prints one sign — 'שילוט פקע', the whole job, from prepress to printing, no pallet number, no sub-job; back to the queue after it prints", async () => {
  const { page, sql } = app;
  // מדפסת השילוט של קדם־דפוס (משרדית), ומחשב הדפסה מחובר שרואה אותה
  const pr = await app.call(PRINTERS, "savePrinter", { name: "מדפסת קדם בדיקה", queueName: "win:Prepress-Test", location: "", paper: "a4" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "prepress", printerId: pr.id, kind: "sign" });
  const [{ plant_id: plantId }] = await sql`select plant_id from printers where id = ${pr.id}`;
  await sql`insert into print_agents (id, plant_id, name, token_hash, last_seen, discovered) values (${`ag-pp-${Date.now()}`}, ${plantId}, 'בדיקה', ${`h-pp-${Date.now()}`}, now(), ${JSON.stringify([{ target: "win:Prepress-Test" }])})`;
  const w = await job({ item: "PP-SIGN", due: "2026-12-01", centers: ["prepress", "print", "die"], dot: "DOT 132573" });
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "קידום הפקע להדפסה" }).click();
  // השלט מצויר ונשלח מיד — בלי לחיצה נוספת
  const sign = page.locator(".pallet-sign-page").first();
  await sign.waitFor();
  const text = (await sign.innerText()).replace(/\s+/g, " ");
  // סקיצה שאושרה (20.10): בלי כותרת; במקום מספר המשטח — "כל הפקע", והפק״ע בתיבה הגדולה
  assert.match(text, /משטח כל הפקע/);
  assert.match(text, new RegExp(`פק״ע ${w.jobNo} `));
  assert.match(text, /מתחנה קדם דפוס/);
  assert.match(text, /יעד הדפסה/);
  let rows = [];
  for (let i = 0; i < 60 && !rows.length; i++) {
    rows = await sql`select id from print_jobs where printer_id = ${pr.id} order by created_at desc limit 1`;
    if (!rows.length) await page.waitForTimeout(500);
  }
  assert.ok(rows[0], "the sign went to the prepress printer");
  await sql`update print_jobs set status = 'done' where id = ${rows[0].id}`;
  // הודפס — חוזרים לתור של קדם־דפוס
  await page.waitForURL(/\/queue\/prepress/, { timeout: 20_000 });
  const step = await sql`select center_id from route_steps where work_order_id = ${w.id} and status = 'active'`;
  assert.equal(step[0]?.center_id, "print", "the job moved to printing");
  const signs = await sql`select kind, pallet_no, qty, from_center, to_center, dest_wo_id from pallets where source_wo_id = ${w.id}`;
  assert.deepEqual(signs.map((p) => [p.kind, p.pallet_no, Number(p.qty), p.from_center, p.to_center, p.dest_wo_id]), [["job", "", 1000, "prepress", "print", null]], "one job sign: whole job, no pallet number, no sub-job");
  assert.equal(Number((await sql`select count(*)::int as n from work_orders where wo_no like ${w.jobNo + "/%"}`)[0].n), 0, "no sub-job");
});



test("print agents (user, 18.10: the NUC is a backup): 'להפוך לגיבוי' marks the agent 'גיבוי', and 'להפוך לראשי' turns it back", async () => {
  const { page } = app;
  const name = `NUC-${Math.floor(Math.random() * 9999)}`;
  await app.call("/src/lib/mes/print-agent.ts", "createPrintAgent", name);
  await page.goto(`${BASE}/manage?tab=printers`, { waitUntil: "networkidle" });
  const card = page.locator("li").filter({ hasText: name }).filter({ has: page.getByRole("button", { name: "ביטול מפתח" }) }).first();
  await card.waitFor();
  assert.equal(await card.getByText("גיבוי", { exact: true }).count(), 0, "a new agent is a main agent");
  await card.getByRole("button", { name: "להפוך לגיבוי" }).click();
  await card.getByText("גיבוי", { exact: true }).waitFor();
  await page.getByText(`"${name}" — גיבוי: מדפיס רק כשאין סוכן ראשי מחובר`).waitFor();
  await card.getByRole("button", { name: "להפוך לראשי" }).click();
  await card.getByRole("button", { name: "להפוך לגיבוי" }).waitFor();
});

test("print agents (live 18.10: both agents stayed on 1.0.0 and asked every 2 s): an old agent is marked 'ישנה, להתקין מחדש', an up-to-date one shows just its version", async () => {
  const { page, sql } = app;
  const name = `OLD-${Math.floor(Math.random() * 9999)}`;
  await app.call("/src/lib/mes/print-agent.ts", "createPrintAgent", name);
  await sql`update print_agents set version = '1.0.0', last_seen = now() where name = ${name}`;
  await page.goto(`${BASE}/manage?tab=printers`, { waitUntil: "networkidle" });
  const card = page.locator("li").filter({ hasText: name }).filter({ has: page.getByRole("button", { name: "ביטול מפתח" }) }).first();
  await card.getByText(/גרסה 1\.0\.0 — ישנה, להתקין מחדש \(1\.1\.0\)/).waitFor();
  await sql`update print_agents set version = '1.1.0' where name = ${name}`;
  await page.reload({ waitUntil: "networkidle" });
  await card.getByText("גרסה 1.1.0", { exact: true }).waitFor();
  assert.equal(await card.getByText(/ישנה/).count(), 0);
});

test("order screen (user, 19.10, by the mockup v17): blocks one under the other, label beside the field; a line with its own barcode and date, a foreign customer (no VAT, CUSTOMER PO), all the delivery fields and a foil instruction are saved; the print is A4 portrait, without buttons, tabs or upload, and the number is not editable", async () => {
  const { page, sql } = app;
  await page.setViewportSize({ width: 1920, height: 1080 });
  try {
    const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
    const n = Math.floor(Math.random() * 99999);
    const name = `Foreign Layout ${n}`;
    await sql`insert into customers (id, plant_id, name, tax_id, city, foreign_customer) values (${crypto.randomUUID()}, ${plantId}, ${name}, '', 'Cairo', true)`;
    await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
    // בלוק מתחת לבלוק, בסדר של ההדמיה; התווית ליד השדה
    const order = ["כותרת ההזמנה", "פרטי הלקוח", "פרטי ההזמנה", "שורות ההזמנה", "אספקה", "הוראות ייצור"];
    const boxes = [];
    for (const label of order) boxes.push(await page.getByRole("region", { name: label, exact: true }).boundingBox());
    for (let i = 1; i < boxes.length; i++) assert.ok(boxes[i].y >= boxes[i - 1].y + boxes[i - 1].height - 1, `${order[i]} under ${order[i - 1]}`);
    // כל הרוחב של המסך — של הכרטיס הלבן (במסגרת הניהול הפס והלוח לוקחים 264 מהחלון)
    const card = await page.locator(".shell-body").first().boundingBox();
    assert.ok(boxes.every((b) => b.width > card.width - 80), `each block takes the whole width (${boxes.map((b) => Math.round(b.width))} of ${Math.round(card.width)})`);
    const nameLabel = await page.getByText("שם לקוח", { exact: true }).boundingBox();
    const nameInput = await page.getByLabel("שם לקוח").boundingBox();
    assert.ok(Math.abs(nameLabel.y + nameLabel.height / 2 - (nameInput.y + nameInput.height / 2)) < 6 && nameLabel.x > nameInput.x, "label beside the field, on its right");
    // מספר ההזמנה — תצוגה בלבד
    const head = page.getByRole("region", { name: "כותרת ההזמנה" });
    assert.equal(await head.getByRole("heading").locator("input, [contenteditable]").count(), 0, "the number is not editable");
    // לקוח חו״ל מהכרטיס: בלי מע״מ, CUSTOMER PO באותה שורה עם האסמכתה
    await page.getByLabel("שם לקוח").fill(name);
    await page.getByLabel("CUSTOMER PO#").fill(`CPO-${n}`);
    const [cpo, ref] = [await page.getByLabel("CUSTOMER PO#").boundingBox(), await page.getByLabel("אסמכתה מהמסמך").boundingBox()];
    assert.ok(Math.abs(cpo.y - ref.y) < 2, "CUSTOMER PO and the reference on one row");
    const po = `PO-V17-${n}`;
    await page.getByLabel("מס׳ הזמנת לקוח").fill(po);
    // שורה עם ברקוד ותאריך משלה
    const row = page.locator("tbody tr").first();
    const typed = row.locator('input:not([type="checkbox"])');
    await typed.nth(0).fill(`V17-${n}`);
    await typed.nth(1).fill(`7290000${n}`);
    await page.getByLabel("כמות שורה 1").fill("400");
    await page.getByLabel("אספקה שורה 1").fill("2026-12-24");
    await typed.nth(4).fill("קופסת הדמיה");
    await page.getByLabel("מחיר יח׳ שורה 1").fill("2");
    const sums = page.locator("tfoot");
    assert.match((await sums.innerText()).replace(/\s+/g, " "), /בלי מע״מ/);
    // + בתוך תא המק״ט מוסיף שורה; × מוחק; את האחרונה אי אפשר
    await row.getByRole("button", { name: "הוספת שורת פריט" }).click();
    assert.equal(await page.locator("tbody tr").count(), 2);
    await page.getByRole("button", { name: "מחיקת שורה 2" }).click();
    assert.equal(await page.getByRole("button", { name: "מחיקת שורה 1" }).isDisabled(), true, "the last line cannot be deleted");
    // הסיכום מיושר לעמודת הסה״כ
    const totalHead = await page.getByRole("columnheader", { name: "סה״כ", exact: true }).boundingBox();
    const sumBox = await sums.locator("tr").last().locator("td").nth(2).boundingBox();
    assert.ok(Math.abs(totalHead.x - sumBox.x) < 2 && Math.abs(totalHead.width - sumBox.width) < 2, "summary under the total column");
    // אספקה: המקבל ראשון, כן/לא בשורת הכותרת
    const delivery = page.getByRole("region", { name: "אספקה", exact: true });
    await delivery.getByLabel("שם המקבל").fill("מחסן מרכזי — קבלה");
    await delivery.getByLabel("מקום האספקה").fill("מרלו״ג");
    await delivery.getByLabel("איש קשר").fill("סמיר");
    await delivery.getByLabel("טלפון").fill("02-5555555");
    await delivery.getByLabel("כתובת אספקה").fill("Industrial Zone 4");
    await delivery.getByLabel("עיר", { exact: true }).fill("Giza");
    await delivery.getByLabel("שעות קבלה").fill("08:00–14:00");
    await delivery.getByRole("group", { name: "קיימים אמצעי פריקה" }).getByLabel("כן").check();
    await delivery.getByRole("group", { name: "נדרש תיאום מוקדם" }).getByLabel("לא").check();
    const [title, unload] = [await delivery.getByRole("heading", { name: "אספקה" }).boundingBox(), await delivery.getByRole("group", { name: "קיימים אמצעי פריקה" }).boundingBox()];
    assert.ok(Math.abs(title.y + title.height / 2 - (unload.y + unload.height / 2)) < 10, "yes/no on the title row");
    // הוראה לפויל; מפרט מלא — מהצ׳קבוקס
    await page.getByRole("button", { name: "+ פויל" }).click();
    await page.getByLabel("הוראה לפויל").fill("פויל זהב בלוגו");
    assert.equal(await page.getByRole("group", { name: "מפרט מלא" }).count(), 0, "spec closed");
    await page.getByRole("checkbox", { name: /מפרט מלא/ }).check();
    await page.getByRole("group", { name: "מפרט מלא" }).getByLabel("גרם").fill("350");
    // הדפסה: A4 לאורך, בלי כפתורי הטופס, לשוניות והעלאת קובץ
    await page.emulateMedia({ media: "print" });
    const printed = await page.evaluate(() => {
      const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
      const buttons = [...document.querySelectorAll("button")].filter(shown).map((b) => b.textContent.trim());
      return {
        buttons,
        tabs: [...document.querySelectorAll('[role="tab"]')].filter(shown).length,
        upload: [...document.querySelectorAll("label")].filter((l) => shown(l) && /PDF או תמונה|החלפת קובץ/.test(l.textContent)).length,
        letterhead: shown([...document.querySelectorAll("header")].find((h) => h.textContent.includes("אות הזהב תעשיות")) ?? document.body),
      };
    });
    assert.deepEqual(printed.buttons, ["✓ פויל"], "only the chosen process prints, no form buttons");
    assert.deepEqual([printed.tabs, printed.upload, printed.letterhead], [0, 0, true]);
    const pdf = (await page.pdf({ preferCSSPageSize: true })).toString("latin1");
    assert.match(pdf, /\/MediaBox \[0 0 59[45]\.\d+ 84[12]\.\d+\]/, "A4 portrait");
    await page.emulateMedia({ media: "screen" });
    // שמירה
    await page.getByRole("button", { name: "פתיחת הזמנה" }).click();
    await page.waitForURL(/\/open/, { timeout: 30000 });
    const [saved] = await sql`select spec, station_notes, due_date::text as due from orders where order_no = ${po} limit 1`;
    assert.ok(saved, "the order was opened");
    const spec = JSON.parse(saved.spec);
    assert.equal(saved.due, "2026-12-24", "the line's own date");
    assert.deepEqual(
      [spec.foreign, spec.customerPo, spec.shipToName, spec.shipPlaceKind, spec.shipToContact, spec.shipToPhone, spec.shipAddress, spec.shipToCity, spec.shipHours, spec.shipUnload, spec.shipCoordinate, spec.gsm],
      ["כן", `CPO-${n}`, "מחסן מרכזי — קבלה", "מרלו״ג", "סמיר", "02-5555555", "Industrial Zone 4", "Giza", "08:00–14:00", "כן", "לא", "350"],
    );
    assert.match(String(saved.station_notes), /פויל זהב בלוגו/);
    const [item] = await sql`select barcode from items where plant_id = ${plantId} and item_code = ${`V17-${n}`}`;
    assert.equal(item?.barcode, `7290000${n}`, "the line's barcode");
    // מיד אחרי השמירה: ההודעה, השורה מסומנת וכפתור ההדפסה. מספר הפקע מספרים בלבד, כמו באתר החי
    const [{ job_no: savedJob }] = await sql`select job_no from orders where order_no = ${po} limit 1`;
    assert.match(savedJob, /^\d+$/);
    const marked = () => page.waitForFunction((name) => document.querySelector(`input[aria-label="${name}"]`)?.checked, `בחירת פקע ${savedJob}`);
    await page.getByText("ההזמנה נשמרה. הפקעות החדשות מסומנות.").waitFor();
    await page.getByRole("link", { name: "הדפסת אישור הזמנה" }).waitFor();
    await marked();
    // רענון (כמו חץ החזרה): אותה כתובת, אבל לא נשמר כאן כלום עכשיו. הסימון וההדפסה נשארים
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("link", { name: "הדפסת אישור הזמנה" }).waitFor();
    await marked();
    assert.equal(await page.getByText("ההזמנה נשמרה").count(), 0, "said once, right after the save");
  } finally {
    await page.emulateMedia({ media: "screen" });
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("management → backup (user, 19.10: a backup page with the relevant information and downloads): the owner sees last night's backup with a download link, the copy on the plant computer, the installer files and how to restore", async () => {
  const { page, sql } = app;
  const name = `BK-${Math.floor(Math.random() * 9999)}`;
  const agent = await app.call("/src/lib/mes/print-agent.ts", "createPrintAgent", name);
  const [{ plant_id }] = await sql`select plant_id from print_agents where id = ${agent.id}`;
  await sql`delete from backup_runs`;
  await sql`insert into backup_runs (id, day, made_at, status, db_bytes, code_bytes, run_url) values ('e2e-1', current_date, now() - interval '3 hours', 'ok', 53517396, 0, 'https://github.com/boshlatznik/GOLD_MES/actions/runs/123')`;
  await sql`insert into backup_copies (agent_id, plant_id, computer, reported_at, dir, kept, latest_day, total_bytes, free_bytes) values (${agent.id}, ${plant_id}, 'GOLD-SERVER', now() - interval '2 hours', 'D:/GOLD-FLOW-Backup', 4, to_char(current_date, 'YYYY-MM-DD'), 210000000, 300000000000)
            on conflict (agent_id) do nothing`;
  await page.goto(`${BASE}/manage?tab=backup`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: "גיבוי", exact: true }).waitFor();
  const status = page.getByRole("region", { name: "מצב הגיבוי" });
  await status.getByText(/הגיבוי תקין/).waitFor();
  const download = page.getByRole("link", { name: /^הורדת הגיבוי של/ }).first();
  assert.equal(await download.getAttribute("href"), "https://github.com/boshlatznik/GOLD_MES/actions/runs/123");
  await page.getByRole("region", { name: "עותק במחשב במפעל" }).getByText("GOLD-SERVER", { exact: true }).waitFor();
  assert.equal(await page.locator(`a[href="/backup/install-backup.cmd"]`).count(), 1, "the installer is downloadable");
  // שחזור (משתמש, 19.10: לחיצה אחת לכל גיבוי + סיסמה; לעותק נפרד): קובעים סיסמה, "שחזור" ליד הגיבוי, חלון עם הסיסמה
  await sql`delete from backup_settings`;
  await page.reload({ waitUntil: "networkidle" });
  const area = page.getByRole("region", { name: "שחזור" });
  await area.getByText(/בעותק נפרד/).waitFor();
  await area.getByLabel("סיסמת שחזור חדשה").fill("zahav-2026!");
  await area.getByRole("button", { name: "שמירת הסיסמה" }).click();
  await page.getByText("סיסמת השחזור נשמרה").waitFor();
  await page.getByRole("button", { name: /^שחזור הגיבוי של/ }).first().click();
  const dialog = page.getByRole("dialog", { name: /^שחזור הגיבוי של/ });
  await dialog.getByText(/האתר החי ממשיך לעבוד כרגיל/).waitFor();
  await dialog.getByLabel("סיסמת השחזור").fill("zahav-2026!");
  await dialog.getByRole("button", { name: "שחזור לעותק נפרד" }).click();
  // בבדיקה אין GITHUB_RESTORE_TOKEN — החלון אומר מה חסר, ושום דבר לא נשלח
  await dialog.getByText(/חסר GITHUB_RESTORE_TOKEN/).waitFor();
  await dialog.getByRole("button", { name: "ביטול" }).click();
  await sql`delete from backup_copies where agent_id = ${agent.id}`;
  await sql`delete from backup_settings`;
});

test("pallet scanning (user, 19.10): from 'ממתין למשלוח' to 'סריקת משטחים'; a typed pallet number goes into the draft, the same one again is refused; cancel asks on the page and 'לא' keeps the draft; confirm asks the carton weight once and issues one note with 2 pallets, 7 cartons, 35 kg", async () => {
  const { page, sql } = app;
  const item = `SCAN-${Math.floor(Math.random() * 99999)}`;
  const w = await job({ item, due: "2026-12-01", centers: ["pack", "ship"] });
  await sql`update orders set center_traits = ${JSON.stringify({ pack: { perCarton: "100" } })} where id = (select order_id from work_orders where id = ${w.id})`;
  const subs = [];
  for (const qty of [400, 300]) subs.push((await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty, print: false })).destWoNo);
  await page.goto(`${BASE}/ship?view=new`, { waitUntil: "networkidle" });
  await page.getByRole("link", { name: /סריקת משטחים/ }).click();
  await page.waitForURL(/\/ship-scan/);
  const box = page.getByLabel("מספר משטח או פקע");
  await box.waitFor();
  const status = page.getByRole("status");
  await box.fill(subs[0]);
  await box.press("Enter");
  await status.getByText(`פקע ${w.jobNo} · משטח 1 נכנס`).waitFor();
  await box.fill(subs[0]);
  await box.press("Enter");
  await status.getByText(`פקע ${w.jobNo} · משטח 1 כבר נסרק`).waitFor();
  await box.fill(subs[1]);
  await box.press("Enter");
  await status.getByText(`פקע ${w.jobNo} · משטח 2 נכנס`).waitFor();
  const draft = page.getByRole("region", { name: "הטיוטה" });
  assert.match(await draft.innerText(), /לקוח דפדפן/);
  // ביטול — שאלה בדף, "לא" משאיר
  await page.getByRole("button", { name: /בטל טיוטה/ }).click();
  const ask = page.getByRole("alertdialog", { name: "ביטול הטיוטה" });
  await ask.getByText(/2 המשטחים חוזרים לממתין למשלוח/).waitFor();
  await ask.getByRole("button", { name: "לא, להמשיך" }).click();
  await page.getByRole("button", { name: "אשר והפק תעודה · 2 משטחים" }).click();
  const need = page.getByRole("dialog", { name: "השלמה לפני ההפקה" });
  await need.getByLabel(`משקל קרטון ${item}`).fill("5");
  await need.getByRole("button", { name: "הפקה" }).click();
  await page.getByText(/תעודה .+ הופקה/).waitFor();
  const [doc] = await sql`select d.status, d.pallets, d.cartons, d.weight_kg::float as kg, (select count(*)::int from delivery_pallets p where p.delivery_id = d.id) as scanned
    from deliveries d join delivery_lines l on l.delivery_id = d.id where l.item_code = ${item}`;
  assert.deepEqual([doc.status, doc.pallets, doc.cartons, doc.kg, doc.scanned], ["issued", 2, 7, 35, 2]);
  await page.getByRole("link", { name: "לתעודה ולהדפסה" }).waitFor();
});

test("scanned note goes straight to the office printer (owner 9.11): the worker stays on the scan screen, one job per copy", async () => {
  const { page, sql } = app;
  const n = Math.floor(Math.random() * 99999);
  const queue = `win:Office-Scan-${n}`;
  const office = await app.call(PRINTERS, "savePrinter", { name: `מדפסת סריקה ${n}`, queueName: queue, location: "", paper: "a4" });
  const [{ plant_id: plantId }] = await sql`select plant_id from printers where id = ${office.id}`;
  const before = await sql`select printer_id from station_printers where plant_id = ${plantId} and center_id = 'ship' and kind = 'note'`;
  await app.call(PRINTERS, "setStationPrinter", { centerId: "ship", printerId: office.id, kind: "note" });
  const agentId = `ag-scan-${n}`;
  await sql`insert into print_agents (id, plant_id, name, token_hash, last_seen, discovered) values (${agentId}, ${plantId}, 'בדיקה', ${`h-scan-${n}`}, now(), ${JSON.stringify([{ target: queue }])})`;
  const w = await job({ item: `TO-OFFICE-${n}`, due: "2026-12-01", centers: ["pack", "ship"] });
  const { destWoNo } = await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 400, print: false });
  await page.setViewportSize({ width: 375, height: 800 });
  try {
    await page.goto(`${BASE}/ship-scan`, { waitUntil: "networkidle" });
    const box = page.getByLabel("מספר משטח או פקע");
    await box.fill(destWoNo);
    await box.press("Enter");
    await page.getByRole("button", { name: /אשר והפק תעודה/ }).click();
    await page.getByText(/תעודה .+ הופקה/).waitFor();
    let rows = [];
    for (let i = 0; i < 80 && rows.length < 2; i++) {
      rows = await sql`select format, payload from print_jobs where printer_id = ${office.id}`;
      if (rows.length < 2) await page.waitForTimeout(500);
    }
    assert.equal(rows.length, 2, "original and copy, each its own job");
    for (const row of rows) {
      assert.equal(row.format, "png-pages");
      assert.equal(JSON.parse(row.payload).pages.length, 1);
      assert.ok(JSON.parse(row.payload).pages[0].length > 20000, "a real page");
    }
    assert.match(page.url(), /\/ship-scan/, "still scanning");
    await page.getByRole("link", { name: "לתעודה", exact: true }).waitFor();
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
    await sql`delete from print_agents where id = ${agentId}`;
    await sql`delete from print_jobs where printer_id = ${office.id}`;
    await sql`delete from station_printers where plant_id = ${plantId} and center_id = 'ship' and kind = 'note'`;
    if (before[0]?.printer_id) await app.call(PRINTERS, "setStationPrinter", { centerId: "ship", printerId: before[0].printer_id, kind: "note" });
    await sql`delete from printers where id = ${office.id}`;
  }
});

test("a draft per order on the phone (owner 9.11): pallets of two orders scanned in a row show two cards, each with its order and number; issuing one leaves the other", async () => {
  const { page } = app;
  const n = Math.floor(Math.random() * 99999);
  const first = await job({ item: `PER-A-${n}`, due: "2026-12-01", centers: ["pack", "ship"] });
  const second = await job({ item: `PER-B-${n}`, due: "2026-12-01", centers: ["pack", "ship"] });
  const pallet = async (w) => (await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 400, print: false })).destWoNo;
  const [subA, subB] = [await pallet(first), await pallet(second)];
  await page.setViewportSize({ width: 375, height: 800 });
  try {
    await page.goto(`${BASE}/ship-scan`, { waitUntil: "networkidle" });
    const box = page.getByLabel("מספר משטח או פקע");
    for (const sub of [subA, subB]) {
      await box.fill(sub);
      await box.press("Enter");
      await page.getByRole("status").getByText(`הזמנה PO-${sub.split("/")[0]}`).waitFor();
    }
    const cardA = page.getByRole("region", { name: `הטיוטה של הזמנה PO-${first.jobNo}` });
    const cardB = page.getByRole("region", { name: `הטיוטה של הזמנה PO-${second.jobNo}` });
    await cardA.getByText(`PER-A-${n}`).first().waitFor();
    await cardB.getByText(`PER-B-${n}`).first().waitFor();
    assert.equal(await cardA.getByText(`PER-B-${n}`).count(), 0, "not mixed");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll");
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/scan-two-orders.png`, fullPage: true });
    await cardB.getByRole("button", { name: /אשר והפק תעודה/ }).click();
    await page.getByText(/תעודה .+ הופקה/).waitFor();
    assert.equal(await cardB.count(), 0, "issued");
    await cardA.getByText(`PER-A-${n}`).first().waitFor();
    await cardA.getByRole("button", { name: /בטל טיוטה/ }).click();
    await page.getByRole("alertdialog", { name: "ביטול הטיוטה" }).getByRole("button", { name: "כן, לבטל" }).click();
    await page.getByText(/סורקים משטח ראשון/).waitFor({ state: "attached" }).catch(() => undefined);
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("pallet sign A4 (user 20.10, approved sketch): no title and no date on top — the logo at the start and the pallet number; the job number once, in the big box next to the quantity; the customer right under the top row; from / to with the machine when the station has one, date and time, the worker; cells do not ride on each other or on the barcodes; the QR smaller at the bottom", async () => {
  const { page, sql } = app;
  const w = await job({ item: "SIGN-A4", due: "2026-12-01", centers: ["glue", "pack"] });
  await sql`update orders set center_traits = ${JSON.stringify({ pack: { perCarton: "70" } })}, customer = 'לקוח ט (1989) (ר"ג) בע"מ', description = 'PACK,PACKAGE FOR V700\SM70\P-7"\US7\V560' where id = (select order_id from work_orders where id = ${w.id})`;
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const packMachines = await sql`select name from machines where plant_id = ${plantId} and center_id = 'pack' and active`;
  const { destWoNo } = await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 700, print: false });
  // A4 by name: without it the dialog takes the first printer in the list — a label one after other tests (25.10)
  const a4 = await app.call(PRINTERS, "savePrinter", { name: "בדיקה A4 שלט", queueName: "Office A4 sign", location: "", paper: "a4" });
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /שחזור שלט/ }).click();
  await page.getByRole("combobox", { name: /^מדפסת/ }).selectOption({ label: "בדיקה A4 שלט · דף A4" });
  const sheet = page.locator(".pallet-sign-page").first();
  await sheet.waitFor();
  const check = await sheet.evaluate((el, no) => {
    const text = el.innerText.replace(/\s+/g, " ");
    const count = (t) => text.split(t).length - 1;
    const box = (n) => n.getBoundingClientRect();
    const header = el.querySelector("header");
    const big = el.querySelector('[aria-label="כמות במשטח · פק״ע"]');
    const codes = el.querySelector('[aria-label="ברקודים"]');
    const cells = [...el.querySelectorAll("div.overflow-hidden")];
    const lastCell = cells.at(-1);
    const qr = codes.firstElementChild;
    const logo = header.querySelector("img");
    return {
      kind: el.dataset.sign,
      title: /שילוט/.test(header.innerText),
      dateInHeader: /\d{2}\/\d{2}\/\d{4}/.test(header.innerText),
      logoAtStart: box(logo).right > box(header).right - 2,
      jobCount: count(no),
      jobInBig: big.innerText.includes(no) && big.innerText.includes("700"),
      qtyCount: (text.match(/(?<![A-Za-z0-9])700(?![0-9])/g) ?? []).length,
      customerAfterHeader: text.indexOf("לקוח ט") < text.indexOf("כמות במשטח"),
      fromTo: /מתחנה הדבקה/.test(text) && /יעד אריזה/.test(text),
      when: /תאריך ושעה \d{2}\/\d{2}\/\d{4} · \d{2}:\d{2}/.test(text),
      worker: /עובד \S+/.test(text),
      overflowing: cells.filter((c) => c.scrollHeight > c.clientHeight + 1).map((c) => c.innerText.slice(0, 20)),
      cellsAboveCodes: box(lastCell).bottom <= box(codes).top + 0.5,
      qrAtBottom: Math.abs(box(qr).bottom - box(codes).bottom) < 1.5,
      qrSmaller: box(qr).height < box(codes).height,
      toText: text.match(/יעד ([^\n]*?) תאריך ושעה/)?.[1] ?? "",
    };
  }, destWoNo);
  const toText = check.toText;
  delete check.toText;
  assert.deepEqual(check, { kind: "process", title: false, dateInHeader: false, logoAtStart: true, jobCount: 1, jobInBig: true, qtyCount: 1, customerAfterHeader: true, fromTo: true, when: true, worker: true, overflowing: [], cellsAboveCodes: true, qrAtBottom: true, qrSmaller: true });
  assert.equal(toText, packMachines.length === 1 ? `אריזה · ${packMachines[0].name}` : "אריזה", "the machine only when the station has one");
  await page.getByRole("button", { name: "סגור" }).last().click().catch(() => undefined);
  await sql`delete from printers where id = ${a4.id}`;
});

test("job flow (owner 29.10: the sign's QR leads to a pretty flow of what the pallet went through, with workers and machine times): /f?c=<pallet> opens on a phone — the card, the station strip, the stations with machine and worker, the pallet that left, 'המשטח הזה' before what is still ahead; no sideways scroll", async () => {
  const { page, sql } = app;
  const w = await job({ item: "FLOW-1", due: "2026-12-01", centers: ["print", "glue"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  const [kba] = await sql`select id, name from machines where plant_id = ${plantId} and center_id = 'print' and active order by name limit 1`;
  await app.call(API, "startSetup", { woId: w.id, machineId: kba.id });
  await app.call(API, "startRun", w.id);
  const { destWoNo } = await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 400, print: false });
  await page.setViewportSize({ width: 375, height: 800 });
  try {
    await page.goto(`${BASE}/f?c=${destWoNo}`, { waitUntil: "networkidle" });
    await page.getByText("המשטח הזה").waitFor();
    assert.equal(await page.getByText("המסך הזה מותאם למחשב").count(), 0, "a phone screen");
    const text = (await page.locator("main, body").first().innerText()).replace(/\s+/g, " ");
    for (const here of [destWoNo, "משטח 1", "הדפסה", kba.name, "הדבקה", "כאן עכשיו", "בהמשך", "ממתין למשלוח"]) assert.ok(text.includes(here), `${here} — ${text.slice(0, 300)}`);
    assert.ok(text.indexOf("המשטח הזה") < text.lastIndexOf("ממתין למשלוח"), "the flag before what is still ahead (the strip on top names it too)");
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, "no sideways scroll");
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/flow-phone.png`, fullPage: true });
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("pallet sign for shipping (user 20.10: from the last station, the one that moves to 'ממתין למשלוח'): no stations, machine, time or worker — the customer PO, the job number small and the production date; an English-language order prints the sign in English (in-process and shipping)", async () => {
  const { page, sql } = app;
  const w = await job({ item: "SIGN-SHIP", due: "2026-12-01", centers: ["pack", "ship"] });
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 400, print: false });
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /שחזור שלט/ }).click();
  const sheet = page.locator(".pallet-sign-page").first();
  await sheet.waitFor();
  assert.equal(await sheet.getAttribute("data-sign"), "shipping");
  const text = (await sheet.innerText()).replace(/\s+/g, " ");
  for (const gone of ["מתחנה", "יעד", "עובד", "תאריך ושעה"]) assert.ok(!text.includes(gone), `${gone} is not on the shipping sign`);
  for (const here of ["הזמנת לקוח", "תאריך ייצור", "פק״ע", "כמות במשטח"]) assert.ok(text.includes(here), here);
  await page.getByRole("button", { name: "סגור" }).last().click().catch(() => undefined);

  // the same job in English: the order's document language
  await sql`update orders set spec = jsonb_set(coalesce(nullif(spec, '')::jsonb, '{}'::jsonb), '{docLang}', '"en"')::text where id = (select order_id from work_orders where id = ${w.id})`;
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: /שחזור שלט/ }).click();
  const en = page.locator(".pallet-sign-page").first();
  await en.waitFor();
  assert.deepEqual([await en.getAttribute("lang"), await en.getAttribute("dir")], ["en", "ltr"]);
  const enText = (await en.innerText()).replace(/\s+/g, " ");
  for (const here of ["Customer", "Qty on pallet", "Customer PO", "Production date", "Gold Letter Packaging Ind Ltd"]) assert.ok(enText.includes(here), here);
  await page.getByRole("button", { name: "סגור" }).last().click().catch(() => undefined);
});

test("warehouse on the phone (user, 19.10: new note and pallet scanning are done on the phone, in the yard before the truck): /ship-scan opens on a phone (no 'מותאם למחשב'), a long description does not push the page sideways; 'ממתינות למשלוח' shows a card per job, picking opens the quantity and an issue button fixed at the bottom; the packing fields fit the screen; issuing opens the note", async () => {
  const { page, sql } = app;
  const item = `PHONE-${Math.floor(Math.random() * 99999)}`;
  const w = await job({ item, due: "2026-12-01", centers: ["pack", "ship"] });
  // a long customer name too (25.10: the customer filter was as wide as its longest name and pushed the phone sideways —
  // only when an earlier test had made the names long)
  await sql`update orders set description = ${"PACK,PACKAGE FOR V700\SM70\P-7\"\US7\V560 LONG LONG DESCRIPTION"}, customer = ${'לקוח טלפון אריזות ופתרונות דפוס מתקדמים בע"מ — סניף מרכז ומחסן ראשי'} where id = (select order_id from work_orders where id = ${w.id})`;
  const sub = (await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 400, print: false })).destWoNo;
  await page.setViewportSize({ width: 375, height: 800 });
  try {
    const sideways = () => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    await page.goto(`${BASE}/ship-scan`, { waitUntil: "networkidle" });
    assert.equal(await page.getByText("המסך הזה מותאם למחשב").count(), 0);
    const box = page.getByLabel("מספר משטח או פקע");
    await box.fill(sub);
    await box.press("Enter");
    await page.getByRole("status").getByText(/משטח 1 נכנס/).waitFor();
    assert.ok((await sideways()) <= 0, "no sideways scroll on the scan screen");
    await page.getByRole("button", { name: /בטל טיוטה/ }).click();
    await page.getByRole("alertdialog", { name: "ביטול הטיוטה" }).getByRole("button", { name: "כן, לבטל" }).click();
    await page.goto(`${BASE}/ship?view=new`, { waitUntil: "networkidle" });
    assert.equal(await page.getByText("המסך הזה מותאם למחשב").count(), 0);
    const cards = page.getByRole("list", { name: "ממתינות למשלוח" });
    await cards.waitFor();
    assert.equal(await page.locator("table").count(), 0, "cards, not the wide table");
    await cards.getByRole("checkbox", { name: `בחירת פקע ${w.jobNo}` }).check();
    await cards.getByLabel(`כמות לפקע ${w.jobNo}`).waitFor();
    const issue = page.getByRole("button", { name: "הפקת תעודה (1 שורות)" });
    const r = await issue.boundingBox();
    assert.ok(r && r.y + r.height > 800 - 80, `issue button at the bottom (y=${r?.y})`);
    const out = await page.evaluate(() => {
      const inScroller = (el) => { for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (/(auto|scroll|hidden|clip)/.test(getComputedStyle(p).overflowX)) return true; return false; };
      return [...document.querySelectorAll("body *")].filter((e) => { const r = e.getBoundingClientRect(); return r.width && (r.right > innerWidth + 1 || r.left < -1) && !inScroller(e); }).map((e) => `${e.tagName.toLowerCase()}.${String(e.className).split(/\s+/).slice(0, 4).join(".")} "${(e.textContent || "").trim().slice(0, 30)}" ${Math.round(e.getBoundingClientRect().left)}..${Math.round(e.getBoundingClientRect().right)}`).slice(0, 6);
    });
    for (const label of ["משטחים", "יח׳ בקרטון", "משקל קרטון"]) {
      const f = await page.getByRole("group", { name: "פירוט האריזה" }).getByLabel(`${label} לפקע ${w.jobNo}`, { exact: true }).boundingBox();
      assert.ok(f && f.x >= 0 && f.x + f.width <= 375, `${label} fits (${f?.x}..${(f?.x ?? 0) + (f?.width ?? 0)}): ${out.join(" | ")}`);
    }
    assert.ok((await sideways()) <= 0, `no sideways scroll on the new note: ${out.join(" | ")}`);
    await issue.click();
    await page.waitForURL(/\/ship\/[^/?]+/, { timeout: 20000 });
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("the owner issues a delivery note from the phone app's /m (the owner 6.12: \"אני הבעלים, למה לא נותן לי להוציא תעודה?\"): the owner tab has the 'הפקת תעודה' tile, it opens the scan, a typed pallet makes a draft, 'אשר והפק' issues it, at 390px with no sideways scroll", async () => {
  const { page, sql } = app;
  const w = await job({ item: `OWN-${Math.floor(Math.random() * 99999)}`, due: "2026-12-01", centers: ["pack", "ship"] });
  const sub = (await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 480, print: false })).destWoNo;
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  await sql`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) values (${plantId}, 'new_app', true, 'test') on conflict do nothing`;
  await page.setViewportSize({ width: 390, height: 844 });
  try {
    await page.goto(`${BASE}/m?as=owner`, { waitUntil: "networkidle" });
    await page.getByTestId("issue-note-tile").click();
    await page.waitForURL(/\/ship-scan/);
    const box = page.getByLabel("מספר משטח או פקע");
    await box.fill(sub);
    await box.press("Enter");
    await page.getByRole("status").getByText(/משטח 1 נכנס/).waitFor();
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, "no sideways scroll at 390px");
    await page.evaluate(() => {
      window.print = () => setTimeout(() => window.dispatchEvent(new Event("afterprint")), 10);
    });
    await page.getByRole("button", { name: /אשר והפק תעודה/ }).click();
    const need = page.getByRole("dialog", { name: "חסר להפקת התעודה" });
    if (await need.waitFor({ timeout: 3000 }).then(() => true, () => false)) {
      for (const f of await need.getByLabel(/^משקל קרטון של /).all()) await f.fill("4");
      await need.getByRole("button", { name: "הפקה", exact: true }).click();
    }
    await page.getByText(/תעודה .* הופקה/).waitFor({ timeout: 20000 });
    const [{ n }] = await sql`select count(*)::int as n from deliveries d join delivery_pallets p on p.delivery_id = d.id where d.status = 'issued' and p.wo_no = ${sub} and p.qty = 480`;
    assert.equal(n, 1, "the issued note holds the 480-unit pallet");
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("draft note while scanning (user, 19.10: 'a draft in the middle — I don't see it in the notes screen'): the first scanned pallet opens a draft note; the office list shows it with 'בסריקה · …'; the owner issues it from the note (owner 4.11), asked first what's missing, and the scan closes", async () => {
  const { page, context } = app;
  const w = await job({ item: `DRAFT-${Math.floor(Math.random() * 99999)}`, due: "2026-12-01", centers: ["pack", "ship"] });
  const sub = (await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 250, print: false })).destWoNo;
  // יש קרטונים, ולמק"ט הזה עוד לא נשמר משקל: גם במשרד שואלים
  await app.sql`update orders set center_traits = ${JSON.stringify({ pack: { perCarton: "50" } })} where id = (select order_id from work_orders where id = ${w.id})`;
  await page.goto(`${BASE}/ship-scan`, { waitUntil: "networkidle" });
  const box = page.getByLabel("מספר משטח או פקע");
  await box.fill(sub);
  await box.press("Enter");
  await page.getByRole("status").getByText(/משטח 1 נכנס/).waitFor();
  const docText = await page.getByRole("region", { name: "הטיוטה" }).getByText(/^טיוטה /).innerText();
  const docNo = docText.replace("טיוטה", "").trim();
  // המשרד: לשונית אחרת, מסך התעודות
  const office = await (context ?? page.context()).newPage();
  try {
    await office.goto(`${BASE}/ship`, { waitUntil: "networkidle" });
    const card = office.locator("li, article, div").filter({ hasText: docNo }).filter({ hasText: /בסריקה · / }).first();
    await card.waitFor();
  } finally {
    await office.close();
  }
  const [{ id }] = await app.sql`select d.id from deliveries d join ship_scans s on s.delivery_id = d.id where d.status = 'draft' limit 1`;
  await page.goto(`${BASE}/ship/${id}`, { waitUntil: "networkidle" });
  await page.getByText(/בסריקת משטחים אצל/).waitFor();
  // בעלים 4.11: "לאפשר למנהל אדמיניסטרציה - ולבעלים - להפיק כל תעודה מתוך טיוטות". קודם אומרים שהסריקה תיסגר, ושואלים מה שחסר
  await page.evaluate(() => {
    window.print = () => setTimeout(() => window.dispatchEvent(new Event("afterprint")), 10);
  });
  await page.getByRole("button", { name: "הנפקה", exact: true }).click();
  await page.getByText(/הסריקה של .* תיסגר, והתעודה תצא עם מה שנסרק עד עכשיו/).waitFor();
  await page.getByRole("button", { name: "הנפקה והדפסה" }).click();
  const need = page.getByRole("dialog", { name: "חסר להפקת התעודה" });
  await need.waitFor();
  await need.getByLabel(/^משקל קרטון של /).fill("4");
  await need.getByRole("button", { name: "הנפקה", exact: true }).click();
  await need.waitFor({ state: "detached" });
  for (let i = 0; i < 60; i++) {
    const [{ status }] = await app.sql`select status from deliveries where id = ${id}`;
    if (status === "issued") break;
    await page.waitForTimeout(250);
  }
  const [note] = await app.sql`select status, weight_kg::float as kg, (select count(*)::int from delivery_pallets p where p.delivery_id = d.id) as pallets, (select count(*)::int from ship_scans s where s.delivery_id = d.id) as scans from deliveries d where id = ${id}`;
  assert.deepEqual([note.status, note.pallets, note.scans, note.kg], ["issued", 1, 0, 20], "issued from the office, with the pallet and the weight, and the scan closed");
  await page.getByText(/בסריקת משטחים אצל/).waitFor({ state: "detached", timeout: 20000 });
  await page.goto(`${BASE}/ship-scan`, { waitUntil: "networkidle" });
  assert.equal(await page.getByRole("region", { name: "הטיוטה" }).count(), 0, "the one who scanned has no draft left");
});

test("a scan's draft in the office (owner 5.11, M00022/26): a pallet that left waiting stops the issue with no window over the message; it's marked in the list and removed from there; the rest is issued", async () => {
  const { page } = app;
  const w = await job({ item: `RMV-${Math.floor(Math.random() * 99999)}`, due: "2026-12-01", centers: ["pack", "ship"] });
  const first = (await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 200, print: false })).destWoNo;
  const stale = (await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false })).destWoNo;
  await app.sql`update orders set center_traits = ${JSON.stringify({ pack: { perCarton: "50" } })} where id = (select order_id from work_orders where id = ${w.id})`;
  await page.goto(`${BASE}/ship-scan`, { waitUntil: "networkidle" });
  const box = page.getByLabel("מספר משטח או פקע");
  for (const code of [first, stale]) {
    await box.fill(code);
    await box.press("Enter");
    await page.getByRole("status").getByText(new RegExp(`משטח ${code.split("/").pop()} נכנס`)).waitFor();
  }
  await app.sql`update route_steps set status = 'done' where status = 'active' and work_order_id = (select id from work_orders where wo_no = ${stale})`;
  const [{ id }] = await app.sql`select d.id from deliveries d join ship_scans s on s.delivery_id = d.id where d.status = 'draft' limit 1`;
  await page.goto(`${BASE}/ship/${id}`, { waitUntil: "networkidle" });
  await page.evaluate(() => {
    window.print = () => setTimeout(() => window.dispatchEvent(new Event("afterprint")), 10);
  });
  await page.getByRole("button", { name: "הנפקה", exact: true }).click();
  await page.getByRole("button", { name: "הנפקה והדפסה" }).click();
  await page.getByText(new RegExp(`פקע ${stale} כבר לא בממתין למשלוח`)).waitFor();
  assert.equal(await page.getByRole("button", { name: "הנפקה והדפסה" }).count(), 0, "no window over the message");

  const form = page.getByRole("region", { name: "פרטי הטיוטה" });
  await form.getByText("כבר לא בממתין למשלוח").waitFor();
  assert.equal(await form.getByRole("button", { name: /^הסרת .* מהטיוטה$/ }).count(), 2, "one item on the note: its pallets can go, the item itself can't");
  page.once("dialog", (d) => void d.accept());
  await form.getByRole("button", { name: `הסרת משטח ${stale} מהטיוטה` }).click();
  await form.getByRole("button", { name: `הסרת משטח ${stale} מהטיוטה` }).waitFor({ state: "detached" });
  await form.getByText("כבר לא בממתין למשלוח").waitFor({ state: "detached" });
  assert.equal(await page.getByText(new RegExp(`פקע ${stale} כבר לא בממתין למשלוח`)).count(), 0, "the message went with the pallet");
  const [draft] = await app.sql`select (select sum(qty)::int from delivery_lines l where l.delivery_id = d.id) as qty, (select count(*)::int from ship_scans s where s.delivery_id = d.id) as scans from deliveries d where d.id = ${id}`;
  assert.deepEqual([draft.qty, draft.scans], [200, 1], "the line follows, the scan stays open");

  await page.getByRole("button", { name: "הנפקה", exact: true }).click();
  await page.getByRole("button", { name: "הנפקה והדפסה" }).click();
  const need = page.getByRole("dialog", { name: "חסר להפקת התעודה" });
  await need.getByLabel(/^משקל קרטון של /).fill("4");
  await need.getByRole("button", { name: "הנפקה", exact: true }).click();
  await need.waitFor({ state: "detached" });
  for (let i = 0; i < 60; i++) {
    const [{ status }] = await app.sql`select status from deliveries where id = ${id}`;
    if (status === "issued") break;
    await page.waitForTimeout(250);
  }
  const [note] = await app.sql`select status, (select count(*)::int from delivery_pallets p where p.delivery_id = d.id) as pallets from deliveries d where d.id = ${id}`;
  assert.deepEqual([note.status, note.pallets], ["issued", 1], "issued with what's left");
});

test("quote with mounting (user, 19.10): the mounting tile picks the type and the flute (E / B); duplex with single-face ticks 'two-sided (side B)' and opens side B with its own paper, colours and finishes; their lines show 'צד B' in the cost; back to regular single-face closes side B. The ink list has no 'fifth colour'", async () => {
  const { page } = app;
  await page.goto(`${BASE}/quote`, { waitUntil: "networkidle" });
  await newQuote(page);
  await page.getByLabel("לקוח", { exact: true }).fill(`לקוח הצמדה ${Math.floor(Math.random() * 9999)}`);
  await page.getByLabel("כמות 1", { exact: true }).fill("5000");
  await page.getByLabel(/^יח׳ במבלט/).fill("4");
  await page.getByLabel("רוחב גיליון").fill("72");
  await page.getByLabel("אורך גיליון").fill("102");
  await page.getByLabel("משקל (גר׳)").fill("300");
  const inks = await page.getByRole("radiogroup", { name: "סוג צבע" }).getByRole("radio").allInnerTexts();
  assert.ok(!inks.some((t) => /חמישי/.test(t)), `no fifth colour in the ink list: ${inks.join(", ")}`);
  for (const st of ["הדפסה", "הצמדה", "שטאנץ"]) await page.getByRole("checkbox", { name: st, exact: true }).check();
  const type = page.getByLabel("סוג הצמדה");
  assert.equal(await type.inputValue(), "flute", "single-face by default");
  assert.equal(await page.getByLabel("סוג הגל").inputValue(), "E", "E flute by default");
  assert.equal(await page.getByRole("region", { name: "צד B" }).count(), 0);
  await type.selectOption("duplex");
  const side = page.getByRole("region", { name: "צד B" });
  await side.waitFor();
  assert.equal(await page.getByRole("checkbox", { name: "דו־צדדי (צד B)" }).isChecked(), true);
  await side.getByLabel("צבעים צד B").fill("1");
  await side.getByRole("checkbox", { name: "למינציה צד B" }).check();
  const cost = () => page.locator("table").filter({ hasText: "פירוט" }).first().innerText();
  await page.waitForFunction(() => document.body.innerText.includes("למינציה · צד B"));
  const text = await cost();
  for (const label of ["נייר · צד B", "הדפסה · צד B", "למינציה · צד B"]) assert.ok(text.includes(label), `${label} in the cost`);
  await type.selectOption("flute");
  await page.waitForFunction(() => !document.body.innerText.includes("למינציה · צד B"));
  assert.equal(await page.getByRole("checkbox", { name: "דו־צדדי (צד B)" }).isChecked(), false);
  assert.equal(await page.getByRole("region", { name: "צד B" }).count(), 0, "side B closed");
});

test("die file in the quote (GOLD-NEST, user 19.10): 'קליטה מקובץ סכין' — a unit from dimensions laid out on the quote sheet; applying sets the ups (source 'מקובץ הסכין'), keeps the layout with PDF / CF2, and the die-cut level says it comes from the layout", async () => {
  const { page } = app;
  await page.goto(`${BASE}/quote`, { waitUntil: "networkidle" });
  await newQuote(page);
  await page.getByLabel("לקוח", { exact: true }).fill(`לקוח סידור ${Math.floor(Math.random() * 9999)}`);
  await page.getByLabel("כמות 1", { exact: true }).fill("10000");
  await page.getByLabel("רוחב גיליון").fill("70");
  await page.getByLabel("אורך גיליון").fill("100");
  await page.getByLabel("משקל (גר׳)").fill("350");
  for (const st of ["הדפסה", "שטאנץ"]) await page.getByRole("checkbox", { name: st, exact: true }).check();
  await page.getByRole("button", { name: "קובץ סכין", exact: true }).click();
  const dlg = page.getByRole("dialog", { name: "קליטה מקובץ סכין" });
  await dlg.getByRole("tab", { name: "ממידות" }).click();
  await dlg.getByLabel(/^אורך L/).fill("80");
  await dlg.getByLabel(/^רוחב W/).fill("40");
  await dlg.getByLabel(/^עומק D|^גובה D/).fill("120");
  assert.equal(await dlg.getByLabel("רוחב גיליון (מ״מ)").inputValue(), "700", "the quote sheet in mm");
  await dlg.getByLabel("זמן חיפוש (שניות)").fill("5");
  await dlg.getByRole("button", { name: "סידור על הגיליון" }).click();
  const result = dlg.getByRole("region", { name: "תוצאת הסידור" });
  await result.waitFor({ timeout: 90_000 });
  const ups = Number((await result.locator("dd").first().innerText()).trim());
  assert.ok(ups >= 4, `ups ${ups}`);
  assert.match(await result.innerText(), /מורכבות השטאנץ/);
  await dlg.getByRole("button", { name: "החלה על ההצעה" }).click();
  await dlg.waitFor({ state: "detached" });
  assert.equal(await page.getByLabel(/^יח׳ במבלט/).inputValue(), String(ups));
  await page.getByText(/^יח׳ במבלט · מקובץ הסכין/).waitFor();
  // owner 25.10 ("מידת הנייר אם בוחרים קובץ או אטלס היא אופטימלית"): the known sheets are counted and the cheapest per
  // unit with at least 1000 runs goes into the quote by itself — laid out again on it
  const sheets = page.getByRole("radiogroup", { name: "גיליונות לסידור" });
  await sheets.waitFor({ timeout: 90_000 });
  await page.waitForFunction(() => !/בודק את הגיליונות|מסדר על/.test(document.body.innerText), null, { timeout: 90_000 });
  const picked = await sheets.getByRole("radio", { checked: true }).innerText();
  assert.match(picked, /^\d+×\d+ · \d+ יח׳ · אופטימלי$/, `the optimal sheet is picked: ${picked}`);
  const [w, l, shown] = picked.match(/^(\d+)×(\d+) · (\d+)/).slice(1).map(Number);
  assert.deepEqual([await page.getByLabel("רוחב גיליון").inputValue(), await page.getByLabel("אורך גיליון").inputValue()], [String(w), String(l)]);
  // the sheet button shows what was really laid out (the quick count can be more than a short full layout)
  const laid = Number(await page.getByLabel(/^יח׳ במבלט/).inputValue());
  assert.equal(laid, shown);
  const row = page.getByLabel("סידור הסכינים");
  const rowText = await row.innerText();
  assert.match(rowText, /סידור \(ממידות/);
  assert.equal(Number(rowText.match(/: (\d+) יחידות במבלט/)?.[1]), laid);
  assert.equal(await page.getByText("הגיליון בהצעה שונה מהגיליון של הסידור").count(), 0);
  assert.equal(await row.getByRole("link", { name: "PDF" }).count(), 1);
  assert.match((await page.getByLabel("דרגת קושי שטאנץ").getAttribute("title")) ?? "", /סידור: \d+ אאוטים/);
});

test("prepress die layout on the phone (user 19.10): the owner sees the 'קדם דפוס' tile; /die-layout opens on a phone without sideways scroll; two photos of boxes that disagree — a warning, the photos marked, nothing filled", async () => {
  const { page } = app;
  // האריח ב־‎/floor‎ — מתחת ל־1100 (מעל: «קדם דפוס» בלוח של «מפעל»)
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
  await page.getByRole("link", { name: /קדם דפוס/ }).first().waitFor();
  await page.setViewportSize({ width: 375, height: 800 });
  globalThis.__nativPhotoReply__ = {
    style: "tray", L: 129, W: 129, D: 35, caliper: 0.5, rulerFound: true, confidence: "medium", notes: "מגש", sameBox: true, mismatch: "",
    photos: [
      { photo: 1, style: "tray", L: 129, W: 129, D: 35, rulerFound: true, note: "כל המגש" },
      { photo: 2, style: "tray", L: 141, W: 129, D: 35, rulerFound: true, note: "זווית" },
    ],
  };
  try {
    await page.goto(`${BASE}/die-layout`, { waitUntil: "networkidle" });
    assert.equal(await page.getByText("המסך הזה מותאם למחשב").count(), 0);
    await page.getByRole("tab", { name: "מתמונה" }).click();
    const files = await page.evaluate(async () => {
      const mk = async (color) => {
        const c = document.createElement("canvas");
        c.width = 300;
        c.height = 200;
        const g = c.getContext("2d");
        g.fillStyle = color;
        g.fillRect(0, 0, 300, 200);
        return new File([await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9))], "p.jpg", { type: "image/jpeg" });
      };
      const dt = new DataTransfer();
      dt.items.add(await mk("#d9c49a"));
      dt.items.add(await mk("#c9b48a"));
      const input = document.querySelector('input[aria-label="תמונות קופסה"]');
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return dt.items.length;
    });
    assert.equal(files, 2);
    await page.locator('img[alt="תמונה 2"]').waitFor();
    assert.equal(await page.getByLabel("צילום קופסה").getAttribute("capture"), "environment", "the camera opens straight away on a phone");
    await page.getByRole("button", { name: "הצע מ־2 התמונות" }).click();
    const alert = page.getByRole("alert").filter({ hasText: "אי התאמה בין התמונות" });
    await alert.waitFor({ timeout: 30_000 });
    assert.match(await alert.innerText(), /L: תמונה 1 129, תמונה 2 141/);
    assert.equal(await page.locator('img[alt="תמונה 2"].border-late-ink, img[alt="תמונה 2"][class*="border-late-ink"]').count(), 1, "photo 2 marked");
    assert.equal(await page.getByRole("tab", { name: "מתמונה" }).getAttribute("aria-selected"), "true", "stays on the photos — nothing filled");
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, "no sideways scroll");
  } finally {
    delete globalThis.__nativPhotoReply__;
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("die layout tool (GOLD-NEST 1.3, 20.10): switching to a BIO style drops the tuck box's sizes for that die's own; 4 פינות shows its own fields; a photo of a box that is none of the styles, with no description of its blank, fills nothing and says briefly to photograph again (the model's notes folded)", async () => {
  const { page } = app;
  globalThis.__nativPhotoReply__ = { style: "none", L: 100, W: 80, D: 30, caliper: 0.5, rulerFound: true, confidence: "low", notes: "צורה לא מוכרת." };
  try {
    await page.goto(`${BASE}/die-layout`, { waitUntil: "networkidle" });
    await page.getByRole("tab", { name: "ממידות" }).click();
    const unit = page.locator('section[aria-label="יחידה ממידות"]');
    const style = unit.getByRole("button", { name: /^סגנון קופסה:/ });
    await unit.locator("input").first().waitFor();
    await unit.locator("input").first().fill("80");
    // GOLD-NEST 1.6: one BIO tile (the sizes pick the die maker's die)
    await style.click();
    assert.deepEqual(await unit.getByRole("radio", { name: /^BIO/ }).allInnerTexts(), ["BIO\nדופלקס"]);
    await unit.getByRole("radio", { name: /^BIO/ }).click();
    assert.equal(await unit.locator("input").first().inputValue(), "", "BIO starts from its own sizes (shown as placeholders)");
    await style.click();
    await unit.getByRole("radio", { name: /^4 פינות/ }).click();
    await unit.getByLabel("אורך L (בסיס, לאורך הדופן הקדמית)").waitFor();
    await page.getByRole("tab", { name: "מתמונה" }).click();
    await page.evaluate(async () => {
      const c = document.createElement("canvas");
      c.width = 300;
      c.height = 200;
      c.getContext("2d").fillRect(0, 0, 300, 200);
      const dt = new DataTransfer();
      dt.items.add(new File([await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9))], "p.jpg", { type: "image/jpeg" }));
      const input = document.querySelector('input[aria-label="תמונות קופסה"]');
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.locator('img[alt="תמונה 1"]').waitFor();
    await page.getByRole("button", { name: "הצע מהתמונה" }).click();
    const alert = page.getByRole("alert").filter({ hasText: "לא נבנה קו סכין מהתמונה" });
    await alert.waitFor({ timeout: 30_000 });
    assert.match(await alert.innerText(), /צלמו שוב מלמעלה, כל הפריסה בתמונה וסרגל לידה/);
    assert.match(await alert.locator("details").textContent(), /צורה לא מוכרת/);
    assert.equal(await alert.locator("details").getAttribute("open"), null, "the details stay folded");
    assert.equal(await page.getByRole("tab", { name: "מתמונה" }).getAttribute("aria-selected"), "true", "stays on the photos");
    await page.getByRole("tab", { name: "ממידות" }).click();
    assert.equal(await style.getAttribute("aria-label"), "סגנון קופסה: 4 פינות — החלפה", "the style is not changed");
  } finally {
    delete globalThis.__nativPhotoReply__;
  }
});

test("die tool style picker (owner 22.10: \"בחירה צריכה שמות מקוצרים, ותמונות של הפריסה\"): on a phone the style is a tile with the layout's picture and a short name; 'החלפה' opens a tile per style — picture, short name, boards — none with the long English name; picking one closes the tiles and shows it", async () => {
  const { page } = app;
  await page.setViewportSize({ width: 390, height: 844 });
  try {
    await page.goto(`${BASE}/die-layout`, { waitUntil: "networkidle" });
    await page.getByRole("tab", { name: "ממידות" }).click();
    const unit = page.locator('section[aria-label="יחידה ממידות"]');
    const style = unit.getByRole("button", { name: /^סגנון קופסה:/ });
    await style.locator("svg").waitFor();
    assert.equal(await style.getAttribute("aria-label"), "סגנון קופסה: טאק ישר — החלפה");
    assert.equal(await unit.getByRole("combobox", { name: "סגנון קופסה" }).count(), 0, "no long drop-down list");
    await style.click();
    const tiles = unit.getByRole("radiogroup", { name: "סגנון קופסה" }).getByRole("radio");
    assert.ok((await tiles.count()) >= 12, `tiles ${await tiles.count()}`);
    const names = await tiles.evaluateAll((els) => els.map((el) => el.querySelector("span.text-\\[13px\\]")?.textContent ?? ""));
    for (const n of names) assert.ok(n.length > 0 && n.length <= 18 && !/[()—]/.test(n), `short name "${n}"`);
    assert.ok(names.includes("טאק ישר") && names.includes("תחתית אוטומטית") && names.includes("קופסת משלוח") && names.includes("מארז אוזניים") && names.includes("BIO"), names.join(", "));
    assert.equal(await tiles.locator("svg").count(), await tiles.count(), "every tile has its layout's picture");
    // owner 25.10: a tall die was cut in its picture on the phone — the drawing is placed in its box, sized by the box
    const cut = await tiles.locator(".style-thumb svg").evaluateAll((svgs) =>
      svgs
        .filter((svg) => {
          const s = svg.getBoundingClientRect(), box = svg.parentElement.getBoundingClientRect();
          return getComputedStyle(svg).position !== "absolute" || Math.abs(s.height - box.height * 0.92) > 1.5 || s.top < box.top || s.bottom > box.bottom;
        })
        .map((svg) => svg.closest("[role=radio]").getAttribute("aria-label") ?? svg.closest("[role=radio]").textContent),
    );
    assert.deepEqual(cut, [], "every picture sized by its box");
    assert.equal(await unit.getByRole("radio", { name: /^טאק ישר/ }).getAttribute("aria-checked"), "true");
    // the tiles fit the phone: three in a row, no sideways scroll
    const boxes = await tiles.evaluateAll((els) => els.slice(0, 3).map((el) => el.getBoundingClientRect().top));
    assert.equal(new Set(boxes).size, 1, "three tiles in the first row");
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await unit.getByRole("radio", { name: /^קופסת משלוח/ }).click();
    assert.equal(await unit.getByRole("radiogroup", { name: "סגנון קופסה" }).count(), 0, "the tiles close");
    assert.equal(await style.getAttribute("aria-label"), "סגנון קופסה: קופסת משלוח — החלפה");
    await style.locator("svg").waitFor();
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("4 corners, two dies (owner 25.10: \"שני אלה הם אותו דבר, שניהם 4 פינות\"; GOLD-NEST 1.9.2): no lid-tray tile; picking 4 corners shows 'סכין' with both dies by name, die 2 draws a different blank; a photo answered as the lid tray opens 4 corners on die 2", async () => {
  const { page } = app;
  await page.goto(`${BASE}/die-layout`, { waitUntil: "networkidle" });
  await page.getByRole("tab", { name: "ממידות" }).click();
  const unit = page.locator('section[aria-label="יחידה ממידות"]');
  const style = unit.getByRole("button", { name: /^סגנון קופסה:/ });
  await style.locator("svg").waitFor();
  await style.click();
  const tiles = unit.getByRole("radiogroup", { name: "סגנון קופסה" }).getByRole("radio");
  await tiles.first().waitFor();
  assert.equal(await unit.getByRole("radio", { name: /מגש מכסה מחובר|משולשי גוסט/ }).count(), 0, "one tile for both");
  await unit.getByRole("radio", { name: /^4 פינות/ }).click();
  const die = unit.getByRole("combobox", { name: "סכין", exact: true });
  await die.waitFor();
  assert.deepEqual(await die.locator("option").allInnerTexts(), ["פינות מודבקות (המפעל)", "משולשי גוסט עם לשוניות (AKK156106)"]);
  // הפרטים המתקדמים בלי שדה מספר לסכין
  assert.equal(await unit.locator("details").getByText(/^סכין/).count(), 0);
  // a photo of the lid tray: the 4-corners tile on die 2
  await die.selectOption("1");
  await style.click();
  await unit.getByRole("radio", { name: /^טאק ישר/ }).click();
  globalThis.__nativPhotoReply__ = { features: ["מגש", "מכסה מחובר"], style: "lidTray", fit: "exact", unexplained: [], L: 279, W: 180, D: 55, caliper: 0.5, rulerFound: true, confidence: "high", notes: "מגש עם מכסה." };
  try {
    await page.getByRole("tab", { name: "מתמונה" }).click();
    await page.evaluate(async () => {
      const c = document.createElement("canvas");
      c.width = 300;
      c.height = 200;
      c.getContext("2d").fillRect(0, 0, 300, 200);
      const dt = new DataTransfer();
      dt.items.add(new File([await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9))], "p.jpg", { type: "image/jpeg" }));
      const input = document.querySelector('input[aria-label="תמונות קופסה"]');
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.locator('img[alt="תמונה 1"]').waitFor();
    await page.getByRole("button", { name: "הצע מהתמונה" }).click();
    await die.waitFor();
    assert.match(await style.getAttribute("aria-label"), /^סגנון קופסה: 4 פינות/, "the 4-corners tile");
    assert.equal(await die.inputValue(), "2", "on die 2");
  } finally {
    delete globalThis.__nativPhotoReply__;
  }
});

test("die tool: board material and lid from base (owner 22.10: \"שינוי בחומר הגלם ישנה את הפריסה\", \"הכנסת מידות בסיס יתן אוטומטית מכסה לפי העובי\"): the style list shows each style's boards; picking E-flute rebuilds the die at 1.6 mm; a tray with 'מכסה תואם' shows base and lid with the clearance; a quote mounted on B opens the tool in B", async () => {
  const { page } = app;
  await page.goto(`${BASE}/die-layout`, { waitUntil: "networkidle" });
  await page.getByRole("tab", { name: "ממידות" }).click();
  const unit = page.locator('section[aria-label="יחידה ממידות"]');
  const style = unit.getByRole("button", { name: /^סגנון קופסה:/ });
  await unit.getByLabel("חומר", { exact: true }).waitFor();
  assert.match(await style.innerText(), /טאק ישר\s+דופלקס \/ גל E/, "a tuck box lists duplex / E");
  assert.deepEqual(await unit.getByLabel("חומר", { exact: true }).locator("option").allInnerTexts(), ["דופלקס / קרטון", "גל E (מוצמד)", "גל B (מוצמד)"]);
  const board = unit.getByLabel("חומר ועובי");
  await board.filter({ hasText: "עובי 0.45" }).waitFor();
  await unit.getByLabel("חומר", { exact: true }).selectOption("E");
  await board.filter({ hasText: "חומר: גל E (מוצמד) · עובי 1.6 מ״מ" }).waitFor();
  assert.equal(await unit.getByLabel("עובי קרטון").getAttribute("placeholder"), "1.6", "the caliper follows the material");
  assert.equal(await unit.getByRole("checkbox", { name: "מכסה תואם (לפי העובי)" }).count(), 0, "a tuck box has no lid");
  await style.click();
  await unit.getByRole("radio", { name: /^מגש דופן כפולה/ }).click();
  await unit.getByLabel(/^אורך L/).fill("200");
  await unit.getByLabel(/^רוחב W/).fill("150");
  await unit.getByLabel(/^גובה דופן D|^עומק D|^גובה D/).fill("50");
  await unit.getByRole("checkbox", { name: "מכסה תואם (לפי העובי)" }).check();
  assert.equal(await unit.getByLabel("גובה המכסה").getAttribute("placeholder"), "52", "base D + 2");
  await board.filter({ hasText: "מכסה: מרווח 1.25 מ״מ לכל צד, גובה 52 מ״מ" }).waitFor();
  await unit.getByLabel("בסיס", { exact: true }).waitFor();
  await unit.getByLabel("מכסה", { exact: true }).waitFor();
  assert.equal(await unit.getByLabel(/^מידות בין ביג לביג — /).count(), 2, "dims of the base and of the lid");
  await unit.getByLabel("גובה המכסה").fill("30");
  await board.filter({ hasText: "גובה 30 מ״מ" }).waitFor();

  // a quote mounted on B flute: the tool starts in B, with the quote's thickness as a hint
  await page.goto(`${BASE}/quote`, { waitUntil: "networkidle" });
  await newQuote(page);
  await page.getByLabel("לקוח", { exact: true }).fill(`לקוח גל ${Math.floor(Math.random() * 9999)}`);
  await page.getByLabel("משקל (גר׳)").fill("220");
  for (const st of ["הדפסה", "הצמדה", "שטאנץ"]) await page.getByRole("checkbox", { name: st, exact: true }).check();
  await page.getByLabel("סוג הגל").selectOption("B");
  await page.getByRole("button", { name: "קובץ סכין", exact: true }).click();
  const dlg = page.getByRole("dialog", { name: "קליטה מקובץ סכין" });
  await dlg.getByRole("tab", { name: "ממידות" }).click();
  assert.equal(await dlg.getByLabel("חומר", { exact: true }).inputValue(), "B");
  await dlg.getByText(/^מההצעה: הצמדה על גל B \(עובי הגיליון בהצעה 2\.29 מ״מ/).waitFor();
  await dlg.getByLabel("חומר ועובי").filter({ hasText: "חומר: גל B (מוצמד) · עובי 3 מ״מ" }).waitFor();
});

// a blank that is none of the styles, as the model describes it (GOLD-NEST 1.5) — made up for the test, not a customer's box
const SQUARE = { type: "none", dx: 0, dy: 0 };
const blankCell = (id, kind, col, row) => ({ id, kind, col, row, colSpan: 1, rowSpan: 1, inset: { left: 0, right: 0, top: 0, bottom: 0 }, corners: { tl: SQUARE, tr: SQUARE, br: SQUARE, bl: SQUARE } });
const TRAY_BLANK = {
  cols: [40, 160, 40],
  rows: [40, 120, 40],
  cells: [blankCell("back", "wall", 1, 0), blankCell("left", "wall", 0, 1), blankCell("base", "base", 1, 1), blankCell("right", "wall", 2, 1), blankCell("front", "wall", 1, 2)],
  cutBetween: [],
  holes: [
    { cell: "base", shape: "oval", cx: 80, cy: 60, w: 50, h: 20, angle: 0, r: 0 },
    { cell: "front", shape: "slot", cx: 80, cy: 20, w: 40, h: 8, angle: 30, r: 0 },
  ],
  lines: [],
  notches: [],
};

test("a photo of a box that is none of the styles (owner 20.10, GOLD-NEST 1.5): its die is drawn from the photo with its holes — one short line instead of the long text, the model's notes folded — and laid out on the sheet straight from the photo tab", async () => {
  const { page } = app;
  globalThis.__nativPhotoReply__ = { features: ["בסיס", "ארבע דפנות", "חור ידית אובלי", "חריץ אוורור"], style: "tray", fit: "partial", unexplained: ["חור ידית אובלי", "חריץ אוורור"], L: 160, W: 120, D: 40, caliper: 0.5, rulerFound: true, confidence: "medium", notes: "מגש עם חור ידית.", blank: TRAY_BLANK };
  try {
    await page.goto(`${BASE}/die-layout`, { waitUntil: "networkidle" });
    await page.getByRole("tab", { name: "מתמונה" }).click();
    await page.evaluate(async () => {
      const c = document.createElement("canvas");
      c.width = 300;
      c.height = 200;
      c.getContext("2d").fillRect(0, 0, 300, 200);
      const dt = new DataTransfer();
      dt.items.add(new File([await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9))], "p.jpg", { type: "image/jpeg" }));
      const input = document.querySelector('input[aria-label="תמונות קופסה"]');
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await page.locator('img[alt="תמונה 1"]').waitFor();
    await page.getByRole("button", { name: "הצע מהתמונה" }).click();
    const unit = page.getByLabel("קו סכין מהתמונה");
    await unit.waitFor({ timeout: 30_000 });
    assert.match(await unit.getByRole("status").innerText(), /^קו סכין מהתמונה · 240 × 200 מ״מ · 2 חורים וחריצים\. המידות מוערכות מהתמונה \(ודאות בינונית\)/);
    assert.equal(await unit.locator("figure svg").count(), 1, "the die is drawn");
    assert.equal(await page.getByText("לא זוהתה כאחד הסגנונות").count(), 0, "no long text");
    assert.equal(await page.getByRole("alert").count(), 0);
    assert.equal(await unit.locator("details").getAttribute("open"), null, "the model's notes folded");
    assert.match(await unit.locator("details").textContent(), /נראית דומה ל״מגש[^״]*״, אבל יש בה מה שאין בסגנון הזה: חור ידית אובלי, חריץ אוורור\. מגש עם חור ידית/);
    await page.getByLabel("זמן חיפוש (שניות)").fill("5");
    await page.getByRole("button", { name: "סידור על הגיליון" }).click();
    const result = page.getByRole("region", { name: "תוצאת הסידור" });
    await result.waitFor({ timeout: 90_000 });
    const ups = Number((await result.locator("dd").first().innerText()).trim());
    assert.ok(ups >= 6, `ups ${ups}`);
    assert.equal(await page.getByRole("tab", { name: "מתמונה" }).getAttribute("aria-selected"), "true", "laid out from the photo tab");
  } finally {
    delete globalThis.__nativPhotoReply__;
  }
});

test("photo model (owner, 20.10): a blank that only resembles a style says so and fills nothing, and can be saved as a test photo; in ניהול → השוואת מודלים it waits for the die maker's file ('חסר PDF', no comparison); with the file — its truth, then the reverse check: answers first, then the file decides, and the winner becomes the photo model", async () => {
  const { page } = app;
  // the die maker's file for this test photo: the tray that is none of the styles, built by the engine and written as CF2
  const { generateJob } = await import("../../src/lib/nest/engine/generator/index.mjs");
  const { runLayout } = await import("../../src/lib/nest/engine/pipeline.mjs");
  const { cf2 } = await runLayout(generateJob("photoBlank", { description: TRAY_BLANK }), null, { sheetW: 400, sheetH: 400, gapX: 4, gapY: 4, gripper: "bottom", gripperMm: 12, antiGripperMm: 10, sideMm: 10, timeLimit: 2, jobName: "T", types: [{ type: 0, ratio: 1, rotations: [0] }] });
  const dieBuffer = Buffer.from(cf2.text, "latin1");
  // the fake AI: the closest style is a crash-lock box, but the blank has handle holes that style never has
  globalThis.__nativPhotoReply__ = { features: ["גוף", "שני חורי ידית"], style: "crash", fit: "partial", unexplained: ["שני חורי ידית"], L: 233, W: 80, D: 55, caliper: 0.5, rulerFound: true, confidence: "medium", notes: "מחזיק." };
  const addPhoto = (selector) =>
    page.evaluate(async (sel) => {
      const c = document.createElement("canvas");
      c.width = 300;
      c.height = 200;
      c.getContext("2d").fillRect(0, 0, 300, 200);
      const dt = new DataTransfer();
      dt.items.add(new File([await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9))], "p.jpg", { type: "image/jpeg" }));
      const input = document.querySelector(sel);
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    }, selector);
  try {
    await page.goto(`${BASE}/die-layout`, { waitUntil: "networkidle" });
    await page.getByRole("tab", { name: "מתמונה" }).click();
    await addPhoto('input[aria-label="תמונות קופסה"]');
    await page.locator('img[alt="תמונה 1"]').waitFor();
    await page.getByRole("button", { name: "הצע מהתמונה" }).click();
    const alert = page.getByRole("alert").filter({ hasText: "לא נבנה קו סכין מהתמונה" });
    await alert.waitFor({ timeout: 30_000 });
    assert.match(await alert.locator("details").textContent(), /נראית דומה ל״תחתית קריסה[^״]*״, אבל יש בה מה שאין בסגנון הזה: שני חורי ידית/);
    const save = page.getByLabel("תמונת בדיקה");
    assert.equal(await save.getByLabel("התשובה הנכונה").inputValue(), "none", "the right answer starts as 'not one of the styles'");
    await save.getByRole("button", { name: "שמור כתמונת בדיקה" }).click();
    await save.getByRole("status").filter({ hasText: "נשמרה כתמונת בדיקה, בלי קובץ סכין" }).waitFor();

    await page.goto(`${BASE}/manage?tab=ai`, { waitUntil: "networkidle" });
    const panel = page.getByRole("region", { name: "זיהוי קופסה מתמונה" });
    await panel.getByText("תמונות בדיקה (1) · 0 עם קובץ סכין").waitFor();
    const card = panel.getByRole("listitem", { name: "תמונת בדיקה 1", exact: true });
    await card.getByText("חסר PDF").waitFor();
    const runButton = panel.getByRole("button", { name: /^הרץ השוואה עכשיו/ });
    assert.equal(await runButton.isDisabled(), true, "no comparison without the die maker's file");
    await panel.getByText(/אין השוואה בלי קובץ סכין/).waitFor();
    // the file: its truth — none of the styles, 240 × 200
    await card.getByLabel("קובץ סכין לתמונה 1").setInputFiles({ name: "TRAY.cf2", mimeType: "application/octet-stream", buffer: dieBuffer });
    // GOLD-NEST 1.9.5: the die check counts every fold (20–75 s a die; the server allows 300) — under a full run it takes longer
    await card.getByText("TRAY.cf2").waitFor({ timeout: 180_000 });
    assert.match(await card.innerText(), /לפי הקובץ: לא אחד הסגנונות · 240 × 200 מ״מ/);
    await panel.getByText("תמונות בדיקה (1) · 1 עם קובץ סכין").waitFor();
    await runButton.click();
    const last = panel.getByLabel("השוואה אחרונה");
    await last.getByText("מנצח").waitFor({ timeout: 90_000 });
    assert.match(await last.innerText(), /תשובות מהתמונות: [\d:]+–[\d:]+ · בדיקה מול קבצי הסכין: [\d:]+/);
    await last.getByText(/— מה למד \(SKILL\)/).first().waitFor();
    await panel.getByText("בשימוש").waitFor();
    assert.match(await panel.getByLabel("המודל לתמונות").innerText(), /המודל עכשיו: \S+[\s\S]*נבחר בהשוואה/);
  } finally {
    delete globalThis.__nativPhotoReply__;
  }
});

test("order screen (user 20.10): every button on the bottom bar pops a short confirmation — draft saved, form cleared, the print window, a missing customer as an error — and it goes away by itself", async () => {
  const { page } = app;
  await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
  await page.evaluate(() => {
    window.print = () => {};
  });
  const toast = page.locator("[data-toast]");
  await page.getByRole("button", { name: "פתיחת הזמנה", exact: true }).click();
  await toast.filter({ hasText: "חסר שם לקוח" }).waitFor();
  assert.equal(await toast.getAttribute("data-toast"), "error");
  await page.getByRole("button", { name: "שמירת טיוטה" }).click();
  await toast.filter({ hasText: "הטיוטה נשמרה" }).waitFor();
  await page.getByRole("button", { name: "ניקוי טופס" }).click();
  await page.getByRole("alertdialog", { name: "למחוק את הטיוטה?" }).getByRole("button", { name: "למחוק את הטיוטה" }).click();
  await toast.filter({ hasText: "הטופס נוקה" }).waitFor();
  await page.getByRole("button", { name: "הדפס / שמור PDF" }).click();
  await toast.filter({ hasText: "נפתח חלון ההדפסה" }).waitFor();
  await toast.waitFor({ state: "detached", timeout: 5_000 });
});

test("customer details from the Hashavshevet index (owner 20.10): the index (RTF) is read, an active customer's empty fields are shown and filled after approval; what is there stays", async () => {
  const { page } = app;
  const sql = app.sql;
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  const id = `ci-${Date.now()}`;
  await sql`insert into customers (id, plant_id, name, customer_no, phone) values (${id}, ${plantId}, ${"לקוח אלפון בדיקה"}, ${"11913"}, ${"04-1234567"})`;
  await sql`insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by) values (${id}, ${plantId}, ${`J${Date.now()}`}, ${"X"}, ${"לקוח אלפון בדיקה"}, ${"X1"}, ${"פריט"}, 1, 1, 1, now()::date, ${"t"})`;
  const enc = (s) => [...s].map((ch) => { const n = ch.charCodeAt(0); const fb = n >= 0x5d0 && n <= 0x5ea ? (n - 0x5d0 + 0xe0).toString(16) : n < 128 ? n.toString(16).padStart(2, "0") : "3f"; return `\\uc1\\u${n}\\'${fb}`; }).join("");
  const stops = [1122, 3106, 4466, 6110, 6903, 8660, 10360];
  const head = ["עיר", "כתובת", "מס' ע.מורשה", "טלפון", "קוד", "מפתח חשבון", "שם החשבון"];
  const line = (vals) => `\\pard${stops.filter((_, i) => vals[i]).map((s) => `\\tqr\\tx${s}`).join("")}\\f4\\fs20\t${vals.filter(Boolean).map(enc).join("\t")}\\par\n`;
  const rtf = `{\\rtf1\\ansi{\\fonttbl {\\f0\\fnil Arial;}}${line(head)}${line(["חדרה", "משמר הים 26", "40012783", "09-1111111", "100", "11913", "קטן וטוב"])}}`;
  await page.goto(`${BASE}/manage?tab=hash`, { waitUntil: "networkidle" });
  const panel = page.getByRole("region", { name: "פרטי לקוחות מחשבשבת" });
  await panel.getByLabel("אלפון לקוחות מחשבשבת").setInputFiles({ name: "index.rtf", mimeType: "application/rtf", buffer: Buffer.from(rtf, "latin1") });
  const row = panel.getByRole("row").filter({ hasText: "לקוח אלפון בדיקה" });
  await row.waitFor({ timeout: 30_000 });
  assert.match(await row.innerText(), /כתובת: משמר הים 26[\s\S]*עיר: חדרה/);
  assert.match(await row.innerText(), /טלפון שונה בחשבשבת: 09-1111111 \(נשאר 04-1234567\)/);
  await panel.getByRole("button", { name: /^עדכן \d+ לקוחות/ }).click();
  await panel.getByRole("status").filter({ hasText: /עודכנו \d+ לקוחות/ }).waitFor();
  const [c] = await sql`select phone, address, city, tax_id from customers where id = ${id}`;
  assert.deepEqual(c, { phone: "04-1234567", address: "משמר הים 26", city: "חדרה", tax_id: "40012783" });
});

test("agents from Hashavshevet (owner 29.10: 'תשייך כל לקוח לסוכן שלו'): the agents file is read, 'סוכנת ב' is matched to the sales manager סוכנת ב, an agent who left is not, and 'שיוך' puts the customer on its agent", async () => {
  const { page, sql } = app;
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  const n = Date.now();
  const agentb = `ag-agentb-${n}`;
  await sql`insert into "user" (id, name, email, "emailVerified") values (${agentb}, ${"סוכנת ב"}, ${`${agentb}@t.test`}, true)`;
  await sql`insert into members (user_id, plant_id, display_name, role, roles) values (${agentb}, ${plantId}, ${"סוכנת ב"}, 'manager', 'sales')`;
  const card = `ag-card-${n}`;
  const card2 = `ag-card2-${n}`;
  await sql`insert into customers (id, plant_id, name, customer_no) values (${card}, ${plantId}, ${`לקוח סוכנים בדיקה ${n}`}, ${`77${n % 1000}`})`;
  await sql`insert into customers (id, plant_id, name, customer_no) values (${card2}, ${plantId}, ${`לקוח של אורן ${n}`}, ${`78${n % 1000}`})`;
  const csv = [
    '﻿"AccountKey","FullName","TaxFileNum","City","Agent","AgentName","AgentActive","LastDoc"',
    `"77${n % 1000}","לקוח סוכנים","","","8","סוכנת ב","1",""`,
    `"78${n % 1000}","לקוח של אורן","","","10","סוכן ג","1",""`,
    '"99901","לקוח של סוכנת שעזבה","","","2","סוכנת ד","0",""',
  ].join("\r\n");
  try {
    await page.goto(`${BASE}/manage?tab=hash`, { waitUntil: "networkidle" });
    const panel = page.getByRole("region", { name: "סוכנים מחשבשבת" });
    await panel.getByLabel("קובץ הסוכנים מחשבשבת").setInputFiles({ name: "gold-flow-hash-agents.csv", mimeType: "text/csv", buffer: Buffer.from(csv, "utf8") });
    const pick = panel.getByLabel("הסוכן ב־GOLD FLOW לסוכנת ב");
    await pick.waitFor({ timeout: 30_000 });
    assert.equal(await pick.locator("option:checked").innerText(), "סוכנת ב", "suggested by the name");
    // owner 30.10: an active agent with no user here is written on the card as the Hashavshevet agent
    assert.equal(await panel.getByLabel("הסוכן ב־GOLD FLOW לסוכן ג").locator("option:checked").innerText(), "סוכן חשבשבת בלבד (בלי משתמש)");
    assert.match(await panel.getByRole("row").filter({ hasText: "סוכנת ד סוכנת" }).innerText(), /לא פעיל בחשבשבת/);
    await panel.getByRole("button", { name: /^שיוך \d+ לקוחות$/ }).click();
    await panel.getByRole("status").filter({ hasText: /שויכו \d+ לקוחות/ }).waitFor();
    const [c] = await sql`select agent_user_id, hash_agent_name from customers where id = ${card}`;
    assert.deepEqual([c.agent_user_id, c.hash_agent_name], [agentb, "סוכנת ב"]);
    const [c2] = await sql`select agent_user_id, hash_agent_no, hash_agent_name from customers where id = ${card2}`;
    assert.deepEqual([c2.agent_user_id, c2.hash_agent_no, c2.hash_agent_name], [null, 10, "סוכן ג"]);
    // the customers screen shows him on his customer's row
    await page.goto(`${BASE}/customers`, { waitUntil: "networkidle" });
    const row = page.getByRole("row").filter({ hasText: `לקוח של אורן ${n}` });
    await row.waitFor();
    assert.match(await row.innerText(), /בחשבשבת: סוכן ג/);
  } finally {
    await sql`delete from customers where id in (${card}, ${card2})`;
    await sql`delete from members where user_id = ${agentb}`;
    await sql`delete from "user" where id = ${agentb}`;
  }
});

test("an opened order to the customer for approval by mail (user 20.10): from the order's window — the mail to the order's address, 'מצורפת הזמנה לאישורך – <customer>. נא להחזיר חתום.', the order as a PDF; a short confirmation after sending", async () => {
  const { page, sql } = app;
  const sent = globalThis.__nativMailSink__;
  sent.length = 0;
  const secret = await app.load("/src/lib/mes/mail/secret.server.ts");
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  await sql`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values (${`gmail-${plantId}`}, ${plantId}, 'gmail', 'orders@example.test', 'connected', 'gmail', ${secret.sealSecret("abcdabcdabcdabcd")}) on conflict (id) do nothing`;
  const n = Date.now() % 100000;
  const customer = `לקוח י לאישור ${n}`;
  const code = `26/A${String(n).padStart(5, "0")}`;
  await sql`insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, order_code, spec)
            values (${`oa-${n}`}, ${plantId}, ${`A${n}`}, ${"2026/1375"}, ${customer}, ${"שרוול"}, ${"מארז שרוול"}, 1000, 1000, 1000, ${"2026-11-17"}, ${"dev-user"}, ${code}, ${JSON.stringify({ email: "raz@supplierq.example", contact: "רז שטרית" })})`;
  await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
  await page.getByRole("tab", { name: "הזמנות שנפתחו" }).click();
  const list = page.getByRole("region", { name: "הזמנות שנפתחו" });
  await list.getByLabel("חיפוש הזמנה").fill(customer);
  await list.locator("tbody tr").filter({ hasText: customer }).first().click();
  await page.getByRole("dialog", { name: new RegExp(`^הזמנה ${code}`) }).getByRole("link", { name: "שליחה לאישור במייל" }).click();
  const box = page.getByRole("region", { name: "שליחה לאישור במייל" });
  await box.waitFor({ timeout: 30_000 });
  assert.equal(await box.getByLabel("מייל הלקוח").inputValue(), "raz@supplierq.example");
  assert.match(await box.innerText(), new RegExp(`מצורפת הזמנה לאישורך – ${customer}\\.\\s*נא להחזיר חתום\\.`));
  await box.getByRole("button", { name: "שליחה" }).click();
  await page.locator("[data-toast='ok']").filter({ hasText: "נשלחה לאישור אל raz@supplierq.example" }).waitFor({ timeout: 60_000 });
  const mail = sent.at(-1);
  assert.equal(mail.subject, `הזמנה ${code} לאישורך · ${customer}`);
  assert.equal(mail.attachments[0].contentType, "application/pdf");
  assert.equal(mail.attachments[0].content.subarray(0, 5).toString("latin1"), "%PDF-");
});

test("job-opening screen (user 20.10): no per-sheet / job qty / gross here (they are set on release); delivery and the order's opening date sit after the ordered qty; every column sorts, a second click reverses", async () => {
  const { page, sql } = app;
  const tag = `מיון ${Date.now() % 100000}`;
  const made = [];
  for (const [name, qty, opened] of [["ב לקוח", 300, "2026-10-01"], ["א לקוח", 900, "2026-10-15"], ["ג לקוח", 100, "2026-09-20"]]) {
    const jobNo = String(830000 + Math.floor(Math.random() * 99999));
    const { id } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer: `${name} ${tag}`, itemCode: `S-${jobNo}`, description: tag, qty, gross: qty, dueDate: "2026-12-01" });
    await sql`update orders set created_at = ${opened}::date where id = ${id}`;
    made.push({ jobNo, name, opened });
  }
  await page.goto(`${BASE}/open`, { waitUntil: "networkidle" });
  const heads = (await page.locator("thead th").allInnerTexts()).map((t) => t.replace(/[▲▼↕]/g, "").trim());
  for (const gone of ["לגליון", "כ.בפקע", "ברוטו"]) assert.ok(!heads.includes(gone), `${gone} is not on the opening screen`);
  const at = (h) => heads.indexOf(h);
  assert.ok(at("כ.מוזמנת") > 0 && at("אספקה") === at("כ.מוזמנת") + 1 && at("נפתחה") === at("אספקה") + 1, heads.join(" | "));
  const order = async () => (await page.locator("tbody tr").filter({ hasText: tag }).allInnerTexts()).map((t) => made.find((m) => t.includes(m.jobNo)).name);
  await page.getByRole("button", { name: /^לקוח/ }).click();
  assert.deepEqual(await order(), ["א לקוח", "ב לקוח", "ג לקוח"]);
  await page.getByRole("button", { name: /^לקוח/ }).click();
  assert.deepEqual(await order(), ["ג לקוח", "ב לקוח", "א לקוח"], "a second click reverses");
  await page.getByRole("button", { name: /^נפתחה/ }).click();
  assert.deepEqual(await order(), ["ג לקוח", "ב לקוח", "א לקוח"], "by the opening date");
  assert.equal(await page.locator("th[aria-sort='ascending']").innerText().then((t) => t.replace(/[▲▼↕]/g, "").trim()), "נפתחה");
  const row = page.locator("tbody tr").filter({ hasText: made[0].jobNo });
  assert.match(await row.innerText(), /01\/10\/2026/);
  assert.equal(await row.locator("input[inputmode='numeric']").count(), 0, "no quantity fields to fill here");
  // "העבר לשחרור" פעיל רק כשמסומנת פקע, כמו שאר הכפתורים (בעלים 2.11: "נשאר בבחירה לאחר שחרור ה־V")
  const move = page.getByRole("button", { name: "העבר לשחרור" });
  assert.equal(await move.isDisabled(), true, "nothing marked");
  await row.locator("input[type=checkbox]").check();
  assert.equal(await move.isDisabled(), false, "one job marked");
  await row.locator("input[type=checkbox]").uncheck();
  assert.equal(await move.isDisabled(), true, "the V taken off");
});

test("document language (user 20.10): a customer whose card says English opens orders in English — the order screen's 'שפת מסמכים' starts as English; the order confirmation of an English order is in English, left to right", async () => {
  const { page, sql } = app;
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  const name = `Buyer EN ${Date.now() % 100000}`;
  await sql`insert into customers (id, plant_id, name, doc_lang) values (${`en-${Date.now()}`}, ${plantId}, ${name}, 'en')`;
  await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
  const lang = page.getByLabel("שפת מסמכים");
  assert.equal(await lang.inputValue(), "he");
  await page.getByPlaceholder(/לקוח שמור/).fill(name);
  await page.getByPlaceholder(/לקוח שמור/).press("Tab");
  await page.waitForFunction(() => document.querySelector('select[aria-label="שפת מסמכים"]')?.value === "en", null, { timeout: 10_000 });

  const n = Date.now() % 100000;
  const code = `26/L${String(n).padStart(5, "0")}`;
  await sql`insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, order_code, spec)
            values (${`ol-${n}`}, ${plantId}, ${`L${n}`}, ${"PO-77"}, ${name}, ${"TAG-1"}, ${"NIKE TAG"}, 5000, 5000, 5000, ${"2026-11-17"}, ${"dev-user"}, ${code}, ${JSON.stringify({ docLang: "en" })})`;
  await page.goto(`${BASE}/order-print/${encodeURIComponent(code)}`, { waitUntil: "networkidle" });
  const sheet = page.locator(".order-sheet");
  await sheet.waitFor();
  assert.deepEqual([await sheet.getAttribute("lang"), await sheet.getAttribute("dir")], ["en", "ltr"]);
  const text = (await sheet.innerText()).replace(/\s+/g, " ");
  for (const here of ["Order Confirmation", "Customer PO", "Job No.", "Delivery", "Gold Letter Packaging Ind Ltd", "17/11/2026"]) assert.ok(text.includes(here), `${here}: ${text.slice(0, 200)}`);
});

test("deleting on the job-opening screen (owner 20.10: cancel the line in the order): a window asks for the reason — no browser confirm; the job leaves the list, the line stays in the order 'בוטלה' with the reason", async () => {
  const { page, sql } = app;
  const jobNo = String(860000 + Math.floor(Math.random() * 99999));
  const { id } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח מחיקה", itemCode: `DEL-${jobNo}`, description: "מארז", qty: 500, gross: 500, dueDate: "2026-12-01" });
  let browserConfirm = false;
  const onDialog = (d) => {
    browserConfirm = true;
    void d.dismiss();
  };
  page.on("dialog", onDialog);
  try {
    await page.goto(`${BASE}/open`, { waitUntil: "networkidle" });
    await page.getByRole("checkbox", { name: `בחירת פקע ${jobNo}` }).check();
    await page.getByRole("button", { name: "ביטול פקע", exact: true }).click();
    const dlg = page.getByRole("dialog", { name: "ביטול שורות בהזמנה" });
    await dlg.waitFor();
    assert.match(await dlg.innerText(), new RegExp(`ביטול פקע ${jobNo}[\\s\\S]*השורה שלה בהזמנה מסומנת "בוטלה"`));
    const go = dlg.getByRole("button", { name: "ביטול הפקע", exact: true });
    assert.equal(await go.isDisabled(), true, "a reason is required");
    await dlg.getByLabel("סיבת הביטול").fill("נפתחה פעמיים");
    await go.click();
    await page.getByRole("checkbox", { name: `בחירת פקע ${jobNo}` }).waitFor({ state: "detached" });
    assert.equal(browserConfirm, false, "no browser confirm");
    const [row] = await sql`select cancelled_at is not null as cancelled, cancel_reason from orders where id = ${id}`;
    assert.deepEqual(row, { cancelled: true, cancel_reason: "נפתחה פעמיים" });
    // יש דרך חזרה: הרשימה נפתחת מיד, והחזרה מביאה את השורה למסך (בעלים 2.11)
    const recent = page.getByRole("group", { name: "בוטלו לאחרונה" });
    await recent.getByText("נפתחה פעמיים").waitFor();
    await recent.getByRole("button", { name: `החזרת פקע ${jobNo} למסך הפתיחה` }).click();
    await page.getByRole("checkbox", { name: `בחירת פקע ${jobNo}` }).waitFor();
    const [back] = await sql`select cancelled_at is not null as cancelled, cancel_reason from orders where id = ${id}`;
    assert.deepEqual(back, { cancelled: false, cancel_reason: "" });
  } finally {
    page.off("dialog", onDialog);
  }
});

test("order window details and the way back (owner 2.11): the column after the description; from the open screen the order opens for changes with nothing cancelled; a cancelled line opens for editing as soon as it is restored", async () => {
  const { page, sql } = app;
  const n = Math.floor(Math.random() * 899) + 100;
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  const code = `26/D${n}`;
  const job = `D${n}1`;
  const orderId = crypto.randomUUID();
  await sql`insert into orders (id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details, lot, qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type, units_per_hour, created_by, spec, station_notes)
    values (${orderId}, ${plantId}, ${job}, ${`PO-D${n}`}, ${70000 + n}, ${code}, ${`לקוח פרטים ${n}`}, 'DIT-1', 'מארז עוגיות', '', 'גרסה א', 1000, 1, 1000, 1000, '2026-12-01', 'רגיל', 0, 'dev-user', '{}', '[]')`;
  await page.goto(`${BASE}/open`, { waitUntil: "networkidle" });
  const change = page.getByRole("button", { name: "שינוי הזמנה", exact: true });
  assert.equal(await change.isDisabled(), true, "nothing marked");
  await page.getByRole("checkbox", { name: `בחירת פקע ${job}` }).check();
  // חלון הביטול מציע את הדרך בלי לבטל
  await page.getByRole("button", { name: "ביטול פקע", exact: true }).click();
  const ask = page.getByRole("dialog", { name: "ביטול שורות בהזמנה" });
  await ask.getByRole("button", { name: "שינוי הזמנה במקום ביטול" }).click();
  const dlg = page.getByRole("dialog", { name: `הזמנה ${code}` });
  const details = dlg.getByLabel(`פרטים ${job}`);
  assert.equal(await details.inputValue(), "גרסה א", "opens for changes, with the line's details");
  const heads = await dlg.getByRole("columnheader").allInnerTexts();
  assert.equal(heads[heads.indexOf("תיאור") + 1], "פרטים", "details right after the description");
  assert.equal((await sql`select cancelled_at from orders where id = ${orderId}`)[0].cancelled_at, null, "nothing was cancelled");
  await details.fill("גרסה ב");
  await dlg.getByRole("button", { name: "+ הוספת שורה" }).click();
  await dlg.getByLabel("מק״ט שורה חדשה 1").fill("DIT-2");
  await dlg.getByLabel("תיאור שורה חדשה 1").fill("חבק");
  await dlg.getByLabel("פרטים שורה חדשה 1").fill("חבק זהב");
  await dlg.getByLabel("כמות שורה חדשה 1").fill("700");
  await dlg.getByRole("button", { name: "שמירת השינויים" }).click();
  await dlg.getByText(/ההזמנה עודכנה — עדכון 1\./).waitFor();
  await dlg.getByRole("cell", { name: "גרסה ב" }).waitFor();
  await dlg.getByRole("cell", { name: "חבק זהב" }).waitFor();
  await dlg.getByRole("button", { name: "סגור" }).click();
  // המסך מתעדכן: הפרטים החדשים והשורה החדשה
  await page.getByRole("row").filter({ hasText: job }).getByText("גרסה ב").waitFor();
  await page.getByRole("row").filter({ hasText: "DIT-2" }).getByText("חבק זהב").waitFor();

  // שורה שנמחקה בחלון יורדת גם מהסימון
  const [extra] = await sql`select job_no from orders where order_code = ${code} and item_code = 'DIT-2'`;
  await page.getByRole("checkbox", { name: `בחירת פקע ${job}` }).uncheck();
  await page.getByRole("checkbox", { name: `בחירת פקע ${extra.job_no}` }).check();
  await change.click();
  await dlg.getByRole("button", { name: `מחיקת שורה ${extra.job_no}` }).click();
  await dlg.getByRole("button", { name: "שמירת השינויים" }).click();
  await dlg.getByText(/ההזמנה עודכנה — עדכון 2\./).waitFor();
  await dlg.getByRole("button", { name: "סגור" }).click();
  await page.getByRole("checkbox", { name: `בחירת פקע ${extra.job_no}` }).waitFor({ state: "detached" });
  assert.equal(await page.getByRole("button", { name: "העבר לשחרור" }).isDisabled(), true, "the deleted line is not left marked");
  await page.getByRole("checkbox", { name: `בחירת פקע ${job}` }).check();

  // שורה שבוטלה: "החזרת השורה" פותחת אותה לעריכה באותו רגע
  await page.getByRole("button", { name: "ביטול פקע", exact: true }).click();
  await ask.getByLabel("סיבת הביטול").fill("חסר חבק");
  await ask.getByRole("button", { name: "ביטול הפקע", exact: true }).click();
  await page.getByRole("checkbox", { name: `בחירת פקע ${job}` }).waitFor({ state: "detached" });
  await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
  await page.getByRole("tab", { name: "הזמנות שנפתחו" }).click();
  const list = page.getByRole("region", { name: "הזמנות שנפתחו" });
  await list.getByLabel("חיפוש הזמנה").fill(`לקוח פרטים ${n}`);
  await list.getByRole("row", { name: new RegExp(`הזמנה ${code}`) }).click();
  const again = page.getByRole("dialog", { name: `הזמנה ${code}` });
  await again.getByRole("button", { name: "שינוי הזמנה" }).click();
  assert.equal(await again.getByLabel(`פרטים ${job}`).count(), 0, "a cancelled line is not editable");
  await again.getByRole("button", { name: "החזרת השורה" }).click();
  await again.getByLabel(`פרטים ${job}`).fill("גרסה ג");
  await again.getByLabel(`כמות ${job}`).fill("1200");
  if (process.env.E2E_SHOTS) await again.screenshot({ path: `${process.env.E2E_SHOTS}/order-window-details.png` });
  await again.getByRole("button", { name: "שמירת השינויים" }).click();
  await again.getByText(new RegExp(`הפקע ${job} חזרה למסך הפתיחה`)).waitFor();
  const [saved] = await sql`select cancelled_at, lot, qty_ordered from orders where id = ${orderId}`;
  assert.deepEqual([saved.cancelled_at, saved.lot, Number(saved.qty_ordered)], [null, "גרסה ג", 1200]);
});

test("trial plant documents (owner 20.10): the quote letter, job tickets and a sample pallet sign — in the buyer's plant name and language, never Gold Letter's; prices marked 'Example mill'; the sign is the plant's own design with 'SAMPLE'", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const docs = await app.load("/src/modules/trial_demo/ui/trial-docs.tsx");
  const text = (html) => html.replace(/<[^>]+>/g, " ").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, " ");
  const quote = { quoteNo: "Q-0007", date: "2026-10-20T10:00:00Z", customer: "Acme Foods", description: "Cereal box 250g", spec: ["Coated board", "350 g/m²", "4 colors", "6 up", "Gluing"], tiers: [{ qty: 10000, unit: 0.412, total: 4120 }, { qty: 20000, unit: 0.355, total: 7100 }] };
  const en = text(renderToStaticMarkup(createElement(docs.TrialQuoteSheet, { lang: "en", plant: "Nordic Pack AB", doc: quote })));
  for (const here of ["Nordic Pack AB", "Quotation", "Quote No.", "Q-0007", "Acme Foods", "Cereal box 250g", "350 g/m²", "10,000", "20,000", "Example mill. Not your price.", "20/10/2026", "Made with GOLD FLOW"]) assert.ok(en.includes(here), `${here}: ${en.slice(0, 300)}`);
  assert.ok(!/Gold Letter|אות הזהב/.test(en), "never the Gold Letter letterhead");
  const he = text(renderToStaticMarkup(createElement(docs.TrialQuoteSheet, { lang: "he", plant: "דפוס הצפון", doc: quote })));
  for (const here of ["דפוס הצפון", "הצעת מחיר", "מפעל לדוגמה. לא המחיר שלכם", "20/10/2026"]) assert.ok(he.includes(here), here);

  const tickets = text(renderToStaticMarkup(createElement(docs.TrialTicketSheet, {
    lang: "en",
    plant: "Nordic Pack AB",
    doc: { orderCode: "26/00003", date: "2026-10-20T10:00:00Z", customer: "Acme Foods", orderNo: "PO-991", machine: "Heidelberg CX 102", lines: [{ jobNo: "100004", itemCode: "CB-250", description: "Cereal box", qty: 12000, due: "2026-11-17" }] },
  })));
  for (const here of ["Order confirmation & job tickets", "26/00003", "PO-991", "Heidelberg CX 102", "100004", "CB-250", "12,000", "17/11/2026"]) assert.ok(tickets.includes(here), here);
  const slip = docs.sampleSlip("en", { jobNo: "100004", customer: "Acme Foods", orderNo: "PO-991", itemCode: "CB-250", description: "Cereal box", qty: 12000, machine: "Heidelberg CX 102", operator: "Erik" });
  const sign = text(renderToStaticMarkup(createElement(docs.TrialSignSheet, { lang: "en", plant: "Nordic Pack AB", slip })));
  for (const here of ["Nordic Pack AB", "SAMPLE", "Customer", "Acme Foods", "Qty on pallet", "Job No.", "100004/1", "Printing · Heidelberg CX 102", "Die-cut", "Operator", "Erik"]) assert.ok(sign.includes(here), `${here}: ${sign.slice(0, 400)}`);
  assert.ok(!/Gold Letter|אות הזהב|gold-letter/.test(sign), "no Gold Letter logo, name or footer on a trial sign");
});

test("learning centre (owner 21.10): \"אטלס האריזה\" — a reading book on packaging for every manager, with its chapters and the PDF; the book opens", async () => {
  const { page } = app;
  await page.goto(`${BASE}/learn`, { waitUntil: "networkidle" });
  const card = page.getByRole("article", { name: "אטלס האריזה" });
  const read = card.getByRole("link", { name: /לקריאה באתר/ });
  await read.waitFor();
  assert.equal(await read.getAttribute("href"), "/guide/atlas.html");
  assert.ok((await page.locator("a[href=\"/guide/atlas.pdf\"]").count()) >= 1, "the PDF");
  assert.ok((await page.locator("a[href=\"/guide/atlas.html#glossary\"]").count()) >= 1, "a chapter link");
  const res = await page.request.get(`${BASE}/guide/atlas.html`);
  assert.equal(res.status(), 200);
  assert.match(await res.text(), /אטלס האריזה/);
});

test("decimal point in numbers (owner 23.10: \"לא ניתן להוסיף נקודה במספרים\"): typed key by key, a price-book choice keeps 0.78 and is saved as 0.78, a grade's run keeps 0.6; in the quote the sheet width keeps 70.5 and the sale per unit 0.35 — the dot is never swallowed", async () => {
  const { page, sql } = app;
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  const before = await sql`select payload from quote_rules where plant_id = ${plantId}`;
  // מקלדת הטלפון שולחת תו אחר תו — fill שם את כל המספר בבת אחת ולא היה מגלה את הבעיה
  const typeIn = async (field, text) => {
    await field.click();
    await field.press("Control+a");
    await field.press("Backspace");
    await field.pressSequentially(text);
  };
  try {
    await page.goto(`${BASE}/manage?tab=price`, { waitUntil: "networkidle" });
    const openPrint = async () => {
      await page.getByRole("tab", { name: "תחנות ובחירות" }).click();
      await page.getByRole("article", { name: "הדפסה", exact: true }).getByRole("button", { expanded: false }).click();
    };
    await openPrint();
    const station = page.locator("article").filter({ has: page.getByRole("button", { name: "הוספת בחירה" }) }).first();
    await station.getByRole("button", { name: "הוספת בחירה" }).click();
    await station.getByPlaceholder("שם הבחירה").last().fill("בחירת נקודה");
    // בחירה עם מחיר לכל רמה (בעלים 31.10): ההכנה ברמה הרגילה
    const setup = station.getByLabel("בחירת נקודה: הכנה רגילה");
    await typeIn(setup, "0.78");
    assert.equal(await setup.inputValue(), "0.78", "the dot stays in a choice's price");
    const run = station.getByLabel("ריצה קלה");
    await typeIn(run, "0.6");
    assert.equal(await run.inputValue(), "0.6", "and in a grade's run");
    await page.getByRole("button", { name: "שמירה", exact: true }).click();
    for (let i = 0; i < 50; i++) {
      const [row] = await sql`select payload from quote_rules where plant_id = ${plantId}`;
      if (row && JSON.stringify(row.payload).includes("0.78")) break;
      if (i === 49) assert.fail("the price book was saved with 0.78");
      await new Promise((r) => setTimeout(r, 200));
    }
    await page.reload({ waitUntil: "networkidle" });
    await openPrint();
    assert.equal(await page.locator("article").filter({ has: page.getByRole("button", { name: "הוספת בחירה" }) }).first().getByLabel("בחירת נקודה: הכנה רגילה").inputValue(), "0.78", "read back as 0.78");

    await page.goto(`${BASE}/quote`, { waitUntil: "networkidle" });
    await newQuote(page);
    const width = page.getByLabel("רוחב גיליון");
    await typeIn(width, "70.5");
    assert.equal(await width.inputValue(), "70.5");
    await page.getByLabel("כמות 1", { exact: true }).fill("5000");
    const sale = page.getByLabel("מחיר מכירה ליחידה לכמות 5000");
    await typeIn(sale, "0.35");
    assert.equal(await sale.inputValue(), "0.35");
  } finally {
    if (before.length) await sql`update quote_rules set payload = ${before[0].payload} where plant_id = ${plantId}`;
    else await sql`delete from quote_rules where plant_id = ${plantId}`;
  }
});

test("letters to PDF keep the logo (owner 24.10: \"אין לוגו ב PDF\"): even when the picture is not ready or fetching it again fails while the page is captured, the logo is in the image", async () => {
  const { page } = app;
  await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
  // the capture fetches every picture again (cache-busting query); on the phone that fetch came back empty
  await page.route(/\/brand\/letter-mark\.jpg\?/, (route) => route.abort());
  try {
    const ink = await page.evaluate(async () => {
      const { sheetsToJpeg } = await import("/src/lib/mes/page-raster.ts");
      const box = document.createElement("div");
      box.style.cssText = "position:fixed;left:-5000px;top:0";
      // the letter is captured right after it is drawn — the logo may still be loading
      box.innerHTML = '<div class="sheet" style="width:210mm;height:60mm;background:#fff"><img src="/brand/letter-mark.jpg" style="height:30mm;width:auto"></div>';
      document.body.appendChild(box);
      const [jpeg] = await sheetsToJpeg(box, ".sheet");
      box.remove();
      const bmp = await createImageBitmap(new Blob([jpeg], { type: "image/jpeg" }));
      const c = new OffscreenCanvas(bmp.width, bmp.height);
      const g = c.getContext("2d");
      g.drawImage(bmp, 0, 0);
      const d = g.getImageData(0, 0, bmp.width, bmp.height).data;
      let n = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 600) n++;
      return n;
    });
    assert.ok(ink > 500, `the logo is in the image (${ink} dark pixels)`);
  } finally {
    await page.unroute(/\/brand\/letter-mark\.jpg\?/);
  }
});

test("agent pricing page (owner 22.10, sketch A): the owner makes a link in ניהול → מחירון; on a phone the link opens a page with no way into the system — photo → the known type and its sizes with its die drawn (or a type picked from the atlas thumbnails) → board, colours and finishes (gluing from the photo) → a price per quantity with the die drawn, another quantity added → 'שליחת הצעה ללקוח במייל' sends the PDF quote from the plant's mailbox and offers it for download", async () => {
  const { page, sql } = app;
  const sent = globalThis.__nativMailSink__;
  sent.length = 0;
  const secret = await app.load("/src/lib/mes/mail/secret.server.ts");
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  await sql`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values (${`gmail-${plantId}`}, ${plantId}, 'gmail', 'orders@example.test', 'connected', 'gmail', ${secret.sealSecret("abcdabcdabcdabcd")}) on conflict (id) do nothing`;
  await page.goto(`${BASE}/manage?tab=price`, { waitUntil: "networkidle" });
  await page.getByRole("tablist", { name: "חלקי המחירון" }).getByRole("tab", { name: "סוכנים" }).click();
  const panel = page.getByRole("region", { name: "קישורי סוכנים" });
  await panel.getByLabel("שם הקישור").fill("סוכן בדיקה");
  assert.equal(await panel.getByLabel("מרווח").inputValue(), "10", "+10% by default");
  await panel.getByRole("button", { name: "קישור חדש" }).click();
  const url = await panel.getByLabel("כתובת הקישור").inputValue();
  assert.match(url, /\/p\/[A-Za-z0-9_-]{32}$/);
  await panel.getByRole("table", { name: "הקישורים" }).getByText("סוכן בדיקה").waitFor();

  globalThis.__nativPhotoReply__ = { features: ["גוף", "לשוניות סגירה"], style: "ste", fit: "exact", unexplained: [], L: 80, W: 40, D: 120, caliper: 0.45, rulerFound: true, confidence: "high", notes: "תיבה רגילה." };
  await page.setViewportSize({ width: 390, height: 844 });
  // owner 23.10: "לאחר בחירה האתר לא מותאם למובייל. הכל זז הצידה" — checked at every step, not only the price
  const noSideways = async (where) => {
    const w = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(w <= 390, `no sideways scroll on a phone ${where} (${w})`);
  };
  try {
    await page.goto(url, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: "צלמו את הקופסה" }).waitFor();
    assert.equal(await page.locator('a[href^="/"]').count(), 0, "no link into the system");
    assert.equal(await page.getByRole("button", { name: "המשך" }).isDisabled(), true);
    // owner 23.10: "בחירה מגלריה צריכה לפתוח תצוגת גלריה ולא תקיית קבצים או מצלמה" — the gallery input names image
    // types (no image/*, no capture), so Android opens the photo picker; the camera button keeps the camera
    const gallery = page.locator('input[type=file][aria-label="תמונת קופסה"]');
    assert.equal(await gallery.getAttribute("capture"), null);
    assert.match(await gallery.getAttribute("accept"), /^image\/jpeg,image\/png,image\/webp,image\/heic/);
    assert.doesNotMatch(await gallery.getAttribute("accept"), /\*/);
    assert.equal(await page.locator('input[type=file][aria-label="צילום קופסה"]').getAttribute("capture"), "environment");

    // the atlas: thumbnails of every type with its die; a pick asks for the sizes
    await page.getByRole("button", { name: "בחירה מהאטלס", exact: true }).click();
    const atlas = page.getByRole("dialog", { name: "האטלס" });
    await atlas.waitFor();
    const cards = atlas.locator("button[aria-label] svg");
    assert.ok((await cards.count()) >= 10, `thumbnails: ${await cards.count()}`);
    // owner 23.10: "חלק מהסגנונות נראים חתוכים" — every drawing fits whole inside its thumbnail (tall dies too)
    const cut = await cards.evaluateAll((svgs) =>
      svgs
        .map((svg) => {
          const s = svg.getBoundingClientRect(), box = svg.parentElement.getBoundingClientRect();
          return s.top < box.top - 1 || s.bottom > box.bottom + 1 || s.left < box.left - 1 || s.right > box.right + 1 ? svg.closest("button").getAttribute("aria-label") : "";
        })
        .filter(Boolean),
    );
    assert.deepEqual(cut, [], "no thumbnail is cut");
    // owner 25.10 (phone screenshot: "חלק יצא חתוך, לא רואים את כל התמונה" — 4 פינות, מגש מכסה מחובר): the phone's browser
    // ignored height:100% inside the grid box, so a tall die took its own height and was cut. The drawing is placed in
    // the box (absolute, 90% of it) — sized by the box in every browser, never by its own proportions
    const placed = await cards.evaluateAll((svgs) =>
      svgs
        .map((svg) => {
          const s = svg.getBoundingClientRect(), box = svg.parentElement.getBoundingClientRect();
          const fits = getComputedStyle(svg).position === "absolute" && Math.abs(s.height - box.height * 0.9) < 1.5 && Math.abs(s.width - box.width * 0.9) < 1.5;
          return fits ? "" : svg.closest("button").getAttribute("aria-label");
        })
        .filter(Boolean),
    );
    assert.deepEqual(placed, [], "every drawing is sized by its thumbnail box");
    await atlas.getByRole("button", { name: /4 פינות/ }).first().click();
    const picked = page.getByRole("group", { name: "נבחר מהאטלס" });
    await picked.waitFor();
    assert.match(await picked.innerHTML(), /<svg/);
    await noSideways("after a pick from the atlas");
    // owner 23.10: "לא ניתן להכניס מידות. לא רואים את הכתיבה" — the size fields side by side, none over another, inside
    // the screen; what is typed shows in the field
    const fields = picked.locator("input");
    const boxes = await fields.evaluateAll((els) => els.map((el) => el.getBoundingClientRect()).map((r) => ({ l: r.left, r: r.right, t: r.top })));
    assert.ok(boxes.length >= 3, `size fields: ${boxes.length}`);
    for (let i = 0; i < boxes.length; i++) {
      assert.ok(boxes[i].l >= 0 && boxes[i].r <= 390, `field ${i + 1} inside the screen (${boxes[i].l}..${boxes[i].r})`);
      for (let j = i + 1; j < boxes.length; j++) if (Math.abs(boxes[i].t - boxes[j].t) < 5) assert.ok(boxes[i].r <= boxes[j].l + 1 || boxes[j].r <= boxes[i].l + 1, `fields ${i + 1} and ${j + 1} do not overlap`);
    }
    await fields.first().click();
    await fields.first().pressSequentially("250");
    assert.equal(await fields.first().inputValue(), "250");
    assert.ok(await fields.first().evaluate((el) => el.scrollWidth <= el.clientWidth + 1), "the typed number fits the field");
    await fields.first().fill("");
    assert.equal(await page.getByRole("button", { name: "המשך" }).isDisabled(), true, "sizes first");

    // a photo replaces the atlas pick — with the AI Gateway out of credit (402), so the xAI backup answers and the card
    // says so (GOLD-NEST 1.9.6, 26.10: the agent knows to check the sizes), with what the recognition said under it
    // the plant's own photo model (Claude through the Gateway) — the model comparison test may have made grok the
    // winner, and then a refusing Gateway just sends the same model straight to xAI, no backup to warn about
    const chosen = await sql`select plant_id, model, how, chosen_at, run_id from ai_photo_model`;
    await sql`delete from ai_photo_model`;
    process.env.AI_GATEWAY_API_KEY = "e2e-gateway";
    globalThis.__nativGatewayRefuses__ = true;
    await page.evaluate(async () => {
      const c = document.createElement("canvas");
      c.width = 400;
      c.height = 300;
      c.getContext("2d").fillRect(40, 40, 300, 200);
      const dt = new DataTransfer();
      dt.items.add(new File([await new Promise((r) => c.toBlob(r, "image/jpeg", 0.9))], "box.jpg", { type: "image/jpeg" }));
      const input = document.querySelector('input[aria-label="תמונת קופסה"]');
      input.files = dt.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const found = page.getByLabel("זוהתה");
    await Promise.race([found.waitFor({ timeout: 30_000 }), page.getByRole("alert").waitFor({ timeout: 30_000 })]);
    assert.equal(await page.getByRole("alert").count(), 0, (await page.getByRole("alert").allInnerTexts()).join(" | "));
    process.env.AI_GATEWAY_API_KEY = "";
    delete globalThis.__nativGatewayRefuses__;
    await sql`delete from tasks where title like 'נגמר הקרדיט%'`;
    for (const r of chosen) await sql`insert into ai_photo_model (plant_id, model, how, chosen_at, run_id) values (${r.plant_id}, ${r.model}, ${r.how}, ${r.chosen_at}, ${r.run_id}) on conflict (plant_id) do nothing`;
    assert.match(await found.innerText(), /זוהתה: .+\n[^]*80 × 40 × 120/);
    assert.equal(await found.getByRole("status").innerText(), "זוהה במודל הגיבוי (grok) — כדאי לבדוק את המידות.");
    assert.match(await found.innerText(), /תיבה רגילה\./, "what the recognition said");
    assert.match(await page.getByLabel("קו הסכין").innerHTML(), /<svg/, "the known type's die at the measured sizes");
    assert.equal(await page.getByRole("group", { name: "נבחר מהאטלס" }).count(), 0);
    await noSideways("with the box from the photo");
    await page.getByRole("button", { name: "המשך" }).click();
    await page.getByRole("heading", { name: "חומר הקופסה?" }).waitFor();
    await noSideways("on the board and finishes");
    // owner 24.10 (marked on the phone): each flute says how thick it is
    assert.match(await page.getByRole("radio", { name: /גל B/ }).innerText(), /מוצמד, למשלוח · 3 מ״מ/);
    assert.match(await page.getByRole("radio", { name: /גל E/ }).innerText(), /קשיח ודק · 1\.6 מ״מ/);
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/agent-board.png` });
    assert.match(await page.getByLabel("הדבקה").innerText(), /הדבקה: הדבקה ישרה — לפי הקופסה שבצילום/);
    // owner 24.10: "לחיצה על כל אחד תפתח אפשרות בחירה ... בחירת משקלי הנייר" — a board opens its weights in a window
    await page.getByRole("radio", { name: /גל E/ }).click();
    const weights = page.getByRole("dialog", { name: "גל E" });
    await weights.waitFor();
    await noSideways("with the weights window");
    await weights.getByRole("radio", { name: "300 גר׳" }).click();
    await weights.waitFor({ state: "detached" });
    assert.match(await page.getByRole("radio", { name: /גל E/ }).innerText(), /300 גר׳/, "the card shows the weight");
    // a finish opens its own choices: UV — regular or raised; lamination — matte / gloss / soft touch / anti-scratch
    await page.getByRole("button", { name: "UV" }).click();
    const uv = page.getByRole("dialog", { name: "UV" });
    assert.deepEqual(await uv.getByRole("radio").allInnerTexts(), ["רגיל", "מוגבה"]);
    await noSideways("with a finish's window");
    await uv.getByRole("radio", { name: "מוגבה" }).click();
    await uv.waitFor({ state: "detached" });
    const uvPill = page.getByRole("button", { name: /^UV/ });
    assert.deepEqual([await uvPill.innerText(), await uvPill.getAttribute("aria-pressed")], ["UV · מוגבה", "true"]);
    // opened again, "בלי UV" takes it off
    await uvPill.click();
    await page.getByRole("dialog", { name: "UV" }).getByRole("button", { name: "בלי UV" }).click();
    assert.deepEqual([await uvPill.innerText(), await uvPill.getAttribute("aria-pressed")], ["UV", "false"]);
    await page.getByRole("button", { name: "למינציה" }).click();
    const lam = page.getByRole("dialog", { name: "למינציה" });
    for (const name of ["מט", "מבריק", "סופט טאץ׳", "אנטי סקראץ׳"]) await lam.getByRole("radio", { name }).waitFor();
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/agent-lam.png` });
    await lam.getByRole("radio", { name: "מבריק" }).click();
    assert.equal(await page.getByRole("button", { name: /^למינציה/ }).getAttribute("aria-pressed"), "true");
    // owner 24.10: "בנוסף בחירת כמויות אחרות" — the quantities in a window: suggested ones on / off, and another typed
    await page.getByRole("button", { name: "שינוי כמויות" }).click();
    const qty = page.getByRole("dialog", { name: "כמויות" });
    await qty.getByRole("button", { name: "3,000" }).click();
    await qty.getByRole("button", { name: "20,000" }).click();
    await qty.getByLabel("כמות אחרת").fill("2500");
    await qty.getByRole("button", { name: "הוספת כמות" }).click();
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/agent-qty.png` });
    await noSideways("with the quantities window");
    await qty.getByRole("button", { name: "סיום" }).click();
    assert.match(await page.getByRole("button", { name: "שינוי כמויות" }).innerText(), /1,000[\s\S]*2,500[\s\S]*5,000[\s\S]*10,000[\s\S]*20,000/);
    assert.equal(await page.getByRole("group", { name: "פנטונים" }).getByRole("button", { name: "עוד פנטונים" }).isDisabled(), true, "Pantone closed until the engine prices it");
    await page.getByRole("button", { name: "חשב מחיר" }).click();
    const table = page.getByRole("table", { name: "מחיר לכל כמות" });
    await table.waitFor({ timeout: 90_000 });
    assert.equal(await table.locator("tr").count(), 5, "1,000 / 2,500 / 5,000 / 10,000 / 20,000");
    assert.match(await page.getByRole("region", { name: "מחיר" }).innerText(), /גל E 300 גר׳ · 4 צבעים · למינציה מבריק · הדבקה ישרה/);
    assert.match(await page.getByLabel("השרטוט").innerHTML(), /<svg/, "the die at the chosen sizes");
    await page.getByLabel("כמות נוספת").fill("2000");
    await page.getByRole("button", { name: "הוספה" }).click();
    await table.locator("tr").nth(5).waitFor({ timeout: 60_000 });
    assert.match(await table.locator("tr").nth(1).innerText(), /2,000 יח׳/);
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(width <= 390, `no sideways scroll on a phone (${width})`);

    await page.getByRole("button", { name: "שליחת הצעה ללקוח במייל" }).click();
    const form = page.getByRole("group", { name: "שליחה ללקוח" });
    await form.getByLabel("שם").fill("רונית");
    await form.getByLabel("חברה").fill("חברת בדיקה");
    await form.getByLabel("מייל הלקוח").fill("ronit@example.test");
    await noSideways("in the send form");
    // owner 25.10: a new customer picks payment terms — without them no quote goes out
    await form.getByRole("button", { name: "שליחה" }).click();
    await page.getByText("לקוח חדש — בוחרים תנאי תשלום").waitFor();
    await form.getByRole("combobox", { name: "תנאי תשלום" }).selectOption("שוטף + 30");
    await form.getByRole("button", { name: "שליחה" }).click();
    await page.getByRole("heading", { name: "ההצעה נשלחה" }).waitFor({ timeout: 90_000 });
    const done = await page.getByRole("region", { name: "נשלח" }).innerText();
    const no = done.match(/הצעה ([0-9]+\/Q[0-9]+) נשלחה/)?.[1];
    assert.ok(no, done);
    assert.equal(JSON.parse((await sql`select payload from quotes where quote_no = ${no}`)[0].payload).paymentTerms, "שוטף + 30", "the terms are on the quote");
    // to the customer — one mail; to the owner — a mail per pricing (checked below)
    const toCustomer = () => sent.filter((m) => m.to.includes("ronit@example.test"));
    assert.equal(toCustomer().length, 1, "one mail to the customer");
    const pdf = toCustomer()[0].attachments[0].content;
    assert.equal(Buffer.from(pdf).subarray(0, 5).toString("latin1"), "%PDF-");
    assert.ok(pdf.length > 20_000, `a rendered letter (${pdf.length} bytes)`);
    assert.equal((await sql`select customer from quotes where quote_no = ${no}`)[0]?.customer, "חברת בדיקה");
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "הורדת PDF" }).click();
    assert.match((await download).suggestedFilename(), /^הצעת מחיר \d+-Q\d+\.pdf$/);

    // owner 23.10: "הצעת מחיר לוואטסאפ יוצאת במלל במקום ב PDF. כל הצעת מחיר צריכה להיות PDF" — WhatsApp gets the PDF
    // file through the phone's share sheet, never a text
    await page.evaluate(() => {
      window.__shared = null;
      navigator.canShare = () => true;
      navigator.share = async (d) => {
        const f = d.files?.[0];
        window.__shared = f ? { name: f.name, type: f.type, head: new TextDecoder().decode((await f.arrayBuffer()).slice(0, 5)), size: f.size } : { text: d.text ?? "" };
      };
    });
    const sharedPdf = async () => (await page.waitForFunction(() => window.__shared)).jsonValue();
    await page.getByRole("button", { name: "שליחה בוואטסאפ" }).click();
    let shared = await sharedPdf();
    assert.deepEqual([shared.type, shared.head], ["application/pdf", "%PDF-"]);
    assert.match(shared.name, /^הצעת מחיר \d+-Q\d+\.pdf$/);

    // the WhatsApp path from the price: name and phone → a quote opens → its PDF → shared as a file; saved for sales
    await page.getByRole("button", { name: "תמחור קופסה נוספת" }).click();
    await page.getByRole("button", { name: "בחירה מהאטלס", exact: true }).click();
    await page.getByRole("dialog", { name: "האטלס" }).getByRole("button", { name: /4 פינות/ }).first().click();
    const again = page.getByRole("group", { name: "נבחר מהאטלס" }).locator("input");
    for (const [i, v] of ["150", "100", "40"].entries()) await again.nth(i).fill(v);
    await page.getByRole("button", { name: "המשך" }).click();
    await page.getByRole("heading", { name: "חומר הקופסה?" }).waitFor();
    await page.getByRole("button", { name: "חשב מחיר" }).click();
    await page.getByRole("table", { name: "מחיר לכל כמות" }).waitFor({ timeout: 90_000 });
    assert.equal(await page.locator('a[href*="wa.me"]').count(), 0, "no text-only WhatsApp link");
    await page.getByRole("button", { name: "שליחה בוואטסאפ (PDF)" }).click();
    const wa = page.getByRole("group", { name: "שליחה בוואטסאפ" });
    await wa.getByLabel("שם").fill("יוסי");
    await wa.getByLabel("חברה").fill("חברת וואטסאפ");
    await wa.getByLabel("טלפון").fill("050-1234567");
    await wa.getByRole("combobox", { name: "תנאי תשלום" }).selectOption("מזומן");
    await wa.getByRole("button", { name: "שליחה" }).click();
    await page.getByRole("heading", { name: "ההצעה מוכנה" }).waitFor({ timeout: 90_000 });
    const ready = await page.getByRole("region", { name: "נשלח" }).innerText();
    const waNo = ready.match(/הצעה ([0-9]+\/Q[0-9]+) מוכנה/)?.[1];
    assert.ok(waNo, ready);
    await page.evaluate(() => (window.__shared = null));
    await page.getByRole("button", { name: "שליחה בוואטסאפ" }).click();
    shared = await sharedPdf();
    assert.deepEqual([shared.type, shared.head], ["application/pdf", "%PDF-"]);
    assert.equal(shared.name, `הצעת מחיר ${waNo.replace("/", "-")}.pdf`);
    // owner 24.10: "וואטסאפ לא נפתח" — a browser that will not share the file (Samsung Internet): WhatsApp with a link
    // to the PDF, which opens without signing in
    await page.evaluate(() => {
      navigator.share = async () => {
        throw new DOMException("Permission denied", "NotAllowedError");
      };
    });
    await page.getByRole("button", { name: "שליחה בוואטסאפ" }).click();
    const waLink = page.getByRole("link", { name: "פתיחת וואטסאפ עם קישור ל־PDF" });
    await waLink.waitFor();
    const waText = new URL(await waLink.getAttribute("href")).searchParams.get("text");
    assert.match(waText, new RegExp(`הצעת מחיר ${waNo.replace("/", "\\/")}`));
    const pdfLink = waText.match(/https?:\/\/\S+\/api\/quote\/[A-Za-z0-9_-]{32}/)?.[0];
    assert.ok(pdfLink, waText);
    const linked = await page.request.get(pdfLink);
    assert.equal(linked.status(), 200);
    assert.equal(linked.headers()["content-type"], "application/pdf");
    assert.equal(Buffer.from(await linked.body()).subarray(0, 5).toString("latin1"), "%PDF-");
    assert.equal(sent.filter((m) => !/^תמחור מדף הסוכן/.test(m.subject)).length, 1, "nothing mailed to a customer on the WhatsApp path");
    // owner 23.10: "כל תמחור שבוצע תשלח הפריסה והתחשיב אלי למייל ... ההצעה תכנס גם לניהול ההצעות מחיר באתר" — a mail per
    // pricing with the sheet and the layout PDF; the WhatsApp quote is the quote that the pricing opened
    const pricingMails = sent.filter((m) => /^תמחור מדף הסוכן/.test(m.subject));
    assert.ok(pricingMails.length >= 2, `pricing mails: ${pricingMails.length}`);
    const last = pricingMails.at(-1);
    assert.ok(last.subject.endsWith(`הצעה ${waNo}`), last.subject);
    assert.match(last.text, /■ [\d,]+ יח׳ — גיליון \d+×\d+ ס״מ · \d+ יח׳ במבלט/);
    // owner 24.10 ("בטבלה בסגנון הצעות המחיר ... בקבצי ה אקסל"): the calc file for Excel comes first, then the layout PDF of each sheet
    const [calc, ...layouts] = last.attachments;
    assert.match(calc.filename, /^תחשיב \d+-Q\d+\.csv$/);
    assert.match(Buffer.from(calc.content).toString("utf8"), /^﻿/, "Excel reads the Hebrew");
    assert.ok(layouts.length >= 1, "a layout PDF per sheet");
    for (const pdf of layouts) assert.equal(Buffer.from(pdf.content).subarray(0, 5).toString("latin1"), "%PDF-", pdf.filename);
    const [q] = await sql`select customer, status from quotes where plant_id = (select plant_id from members where user_id = 'dev-user' limit 1) and quote_no = ${waNo}`;
    assert.deepEqual([q.customer, q.status], ["חברת וואטסאפ", "draft"], "in the quote list, with the customer");
    const [task] = await sql`select description from tasks where plant_id = (select plant_id from members where user_id = 'dev-user' limit 1) and title like ${`%הצעה ${waNo}`}`;
    assert.match(task.description, /בוואטסאפ כ־PDF/);
    assert.match(task.description, /ה־PDF לוואטסאפ: /, "the PDF is kept with the sales task");
  } finally {
    delete globalThis.__nativPhotoReply__;
    delete globalThis.__nativGatewayRefuses__;
    process.env.AI_GATEWAY_API_KEY = "";
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("pricing admin (owner 24.10: \"תאחד את הדפים למקום מנוהל אחד ... דף ניהול אחד שיהיה מסודר, קל לתפעול, אלגנטי, אינטואיטיבי\"): ניהול → תמחור is one page for all pricing — tabs for stations and choices, paper, inks, dies, general, shipping and the agents' links; a station is one summary line until opened; a change shows the save bar in every tab, 'ביטול השינויים' brings the book back; on a phone nothing scrolls sideways", async () => {
  const { page } = app;
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`${BASE}/manage?tab=price`, { waitUntil: "networkidle" });
  const tabs = page.getByRole("tablist", { name: "חלקי המחירון" });
  assert.deepEqual(await tabs.getByRole("tab").allInnerTexts(), ["תחנות ובחירות", "נייר", "צבע", "סכינים", "כללי", "משלוח", "סוכנים"]);
  await tabs.getByRole("tab", { name: "תחנות ובחירות" }).click();
  const uv = page.getByRole("article", { name: "UV משי" });
  assert.match(await uv.innerText(), /הכנה [\d,.]+ \/ [\d,.]+ \/ [\d,.]+ · ריצה .+ · 2 בחירות/, "the summary: setup and run by level, the choices");
  assert.equal(await uv.getByLabel("הכנה רגילה", { exact: true }).count(), 0, "closed until tapped");
  await uv.getByRole("button", { expanded: false }).click();
  assert.deepEqual(await uv.getByLabel("שם הבחירה").evaluateAll((els) => els.map((el) => el.value)), ["רגיל", "מוגבה"]);
  if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/pricing-desktop.png` });
  const bar = page.getByRole("region", { name: "שינויים שלא נשמרו" });
  assert.equal(await bar.count(), 0);
  const setup = uv.getByLabel("הכנה רגילה", { exact: true });
  const was = await setup.inputValue();
  await setup.fill("455");
  await bar.waitFor();
  // the agents are a tab of the same page; the unsaved change stays with its bar
  await tabs.getByRole("tab", { name: "סוכנים" }).click();
  await page.getByRole("region", { name: "קישורי סוכנים" }).waitFor();
  assert.equal(await bar.count(), 1, "the save bar in every tab");
  await bar.getByRole("button", { name: "ביטול השינויים" }).click();
  await bar.waitFor({ state: "detached" });
  await tabs.getByRole("tab", { name: "תחנות ובחירות" }).click();
  assert.equal(await page.getByRole("article", { name: "UV משי" }).getByLabel("הכנה רגילה", { exact: true }).inputValue(), was);
  // on a phone: the tabs scroll inside their strip, the page does not
  await page.setViewportSize({ width: 390, height: 844 });
  try {
    await page.reload({ waitUntil: "networkidle" });
    // ניהול בטלפון: "המסך הזה מותאם למחשב" — ואפשר להציג בכל זאת
    await page.getByRole("button", { name: "להציג בכל זאת" }).click();
    await page.getByRole("tablist", { name: "חלקי המחירון" }).waitFor();
    const w = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(w <= 390, `no sideways scroll on a phone (${w})`);
    await page.getByRole("article", { name: "למינציה" }).getByRole("button", { expanded: false }).click();
    await page.getByRole("article", { name: "למינציה" }).scrollIntoViewIfNeeded();
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/pricing-phone.png` });
    assert.ok((await page.evaluate(() => document.documentElement.scrollWidth)) <= 390, "an open station fits the phone too");
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("trial door from Grok's notes (owner 25.10): the Hebrew login screen has one English line 'Opening a plant? Start a trial' to /trial; the trial door's language button reads EN / HE with the current one marked; the example-mill line carries the currency (₪, not converted) so there is no second note", async () => {
  const { page } = app;
  // בבדיקות אין התחברות — הדף עובר מיד פנימה; השורה נבדקת בדף כפי שהשרת שולח אותו
  const login = await (await page.request.get(`${BASE}/login`)).text();
  assert.match(login, /<a(?=[^>]*href="\/trial")[^>]*>Opening a plant\? Start a trial<\/a>/, "the English line to the trial door");
  // כפתור השפה (הדלת והמפעל): "EN / HE", הנוכחית מסומנת, והתווית לקורא המסך בשפה הנוכחית
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const ui = await app.load("/src/modules/trial_demo/ui/trial-ui.tsx");
  for (const [lang, label, on] of [["en", "Language: English. Switch to Hebrew", "EN"], ["he", "שפה: עברית. מעבר לאנגלית", "HE"]]) {
    const html = renderToStaticMarkup(createElement(ui.LangButton, { lang, onChange() {} }));
    assert.equal(html.replace(/<[^>]+>/g, "").replace(/\s+/g, ""), "EN/HE");
    assert.match(html, new RegExp(`aria-label="${label}"`));
    assert.match(html, new RegExp(`<span class="text-title">${on}</span>`), `${on} marked`);
  }
  const texts = await app.load("/src/modules/trial_demo/rules/trial-text.ts");
  assert.equal(texts.trialText("en").exampleMill, "Example mill. Not your price. In ₪, not converted.");
  assert.equal(texts.trialText("he").exampleMill, "מפעל לדוגמה. לא המחיר שלכם. בשקלים, לא מומר.");
  assert.equal("inShekels" in texts.trialText("en"), false, "no separate currency note");
});

test("admin frame on the computer (owner + Grok 25.10): at 1440 a manager lands on Today — a rail of five icons without words and an open panel, the active one a white bubble, sand around a white card, brass only for the dot, the urgent mark and the one 'פתיחת הזמנה'; moving between screens keeps the same menu; at 1280 only the rail — the panel floats and closes on Esc, outside or a choice; at 1024, at the station and for a worker — no frame; in English the frame mirrors to the left", async () => {
  const { page, sql } = app;
  const [{ plant_id: plantId }] = await sql`select plant_id from members where user_id = 'dev-user' limit 1`;
  const w = await job({ item: "FRAME-1", due: "2026-12-01", centers: ["print", "die"] });
  // הזמנה מהמייל שממתינה לאישור — מדליקה את הנקודה על «היום» ונספרת ליד «ממתין לאישור»
  const mailbox = `frame-${crypto.randomUUID().slice(0, 8)}`;
  const message = crypto.randomUUID();
  await sql`insert into mailboxes (id, plant_id, user_id, address) values (${mailbox}, ${plantId}, 'u', 'frame@frame.test')`;
  await sql`insert into mail_messages (id, plant_id, mailbox_id, graph_id, subject, state) values (${message}, ${plantId}, ${mailbox}, 'g-frame', 'הזמנה', 'processed')`;
  await sql`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values (${crypto.randomUUID()}, ${plantId}, ${message}, 'new_order', 'הזמנה מהמייל', '{"order":null}', 'pending')`;
  const [{ n: waiting }] = await sql`select count(*)::int as n from mail_proposals where plant_id = ${plantId} and status = 'pending'`;
  const rail = page.getByRole("navigation", { name: "תפריט הניהול" });
  const panel = page.locator(".admin-panel");
  const back = () => page.locator("header").getByRole("button", { name: "חזרה" });
  await page.setViewportSize({ width: 1440, height: 900 });
  try {
    // 1440: "/" נוחת על «היום»; פס בלי מילים ולוח פתוח
    await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await page.waitForURL(/\/floor$/);
    const icons = rail.locator("a[data-group]");
    await icons.first().waitFor();
    assert.deepEqual(await icons.evaluateAll((els) => els.map((e) => e.dataset.group)), ["today", "jobs", "floor", "docs", "plant"]);
    assert.deepEqual(await icons.evaluateAll((els) => els.map((e) => e.innerText.trim())), ["", "", "", "", ""], "icons only — the words are in the panel");
    assert.deepEqual(await icons.evaluateAll((els) => els.map((e) => e.getAttribute("title"))), ["היום", "פקע", "רצפה", "מסמכים", "מפעל"]);
    await panel.waitFor();
    assert.equal(await panel.getAttribute("data-panel"), "today");
    assert.deepEqual(await panel.locator("li a > span:first-child").allInnerTexts(), ["פתיחת הזמנה", "ממתין לאישור", "משימות", "סיכון אספקה", "תיבת הזמנות"]);
    // הנקודה והספירה (נטענות עם המסך)
    await rail.locator('a[data-group="today"] [data-dot]').waitFor();
    assert.match(await rail.locator('a[data-group="today"]').getAttribute("aria-label"), /^היום · יש מה לבדוק$/);
    await panel.getByRole("link", { name: new RegExp(`^ממתין לאישור\\s*${waiting}$`) }).waitFor();
    // צבעים: חול סביב, כרטיס לבן, בועה לבנה על הפעיל; פליז רק לנקודה, לסימון הדחוף ולכפתור פתיחת ההזמנה — אחד.
    // בעלים 25.10: החול הובהר מעט, והחיפוש למעלה באותו גוון בטון בהיר יותר — לא האפור הקר של המסכים
    const look = await page.evaluate(() => {
      const bg = (el) => getComputedStyle(el).backgroundColor;
      const brass = [...document.querySelectorAll(".admin-frame *")].filter((e) => bg(e) === "rgb(176, 138, 78)");
      return {
        frame: bg(document.querySelector(".admin-frame")),
        panel: bg(document.querySelector(".admin-panel")),
        search: bg(document.querySelector('.shell-top form[role="search"]')),
        searchLine: getComputedStyle(document.querySelector('.shell-top form[role="search"]')).borderTopColor,
        card: bg(document.querySelector(".shell-body")),
        today: bg(document.querySelector('a[data-group="today"]')),
        jobs: bg(document.querySelector('a[data-group="jobs"]')),
        stray: brass.filter((e) => !e.matches(".frame-brass, [data-dot], .frame-urgent")).map((e) => e.outerHTML.slice(0, 80)),
        buttons: brass.filter((e) => e.matches(".frame-brass")).map((e) => e.textContent.trim()),
      };
    });
    assert.equal(look.frame, "rgb(245, 243, 239)");
    assert.equal(look.panel, "rgb(245, 243, 239)");
    assert.equal(look.search, "rgb(252, 251, 248)", "the search is a lighter sand, not the grey of the screens");
    assert.equal(look.searchLine, "rgb(232, 228, 219)");
    assert.equal(look.card, "rgb(255, 255, 255)");
    assert.equal(look.today, "rgb(255, 255, 255)", "the active icon is a white bubble");
    assert.equal(look.jobs, "rgba(0, 0, 0, 0)");
    assert.deepEqual(look.stray, [], "no other brass");
    assert.deepEqual(look.buttons, ["פתיחת הזמנה"]);
    // one line (owner 25.10: "שים לב כל דבר בגובה שונה"): the card, the first icon and the first panel item start together
    // under the top bar; the logo, the panel title and the screen title sit on the bar's middle
    const line = await page.evaluate(() => {
      const r = (sel) => document.querySelector(sel).getBoundingClientRect();
      const mid = (b) => Math.round(b.top + b.height / 2);
      return {
        card: Math.round(r(".shell-body").top),
        icon: Math.round(r('a[data-group="today"]').top),
        item: Math.round(r(".admin-panel li a").top),
        bar: mid(r(".shell-top h1")),
        brand: mid(r("[data-frame-brand] svg, [data-frame-brand] img, [data-frame-brand] > *")),
        title: mid(r(".admin-panel > a")),
      };
    });
    assert.ok(Math.abs(line.icon - line.card) <= 1 && Math.abs(line.item - line.card) <= 1, `card / icon / item tops: ${JSON.stringify(line)}`);
    assert.ok(Math.abs(line.brand - line.bar) <= 2 && Math.abs(line.title - line.bar) <= 2, `bar middles: ${JSON.stringify(line)}`);
    // «היום» בלי קיר האריחים ובלי לוגו / "חזרה" בפס העליון
    assert.equal(await page.getByRole("link", { name: /מרכז הדרכה/ }).count(), 0, "the tiles are gone — the rail replaces them");
    assert.equal(await page.locator("header .shell-brand").first().isVisible(), false);
    assert.equal(await back().count(), 0, "no 'back' on Today");
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/frame-today.png` });

    // מעבר בין מסכים — אותו תפריט (לא נבנה מחדש)
    await page.evaluate(() => {
      document.querySelector(".admin-side").__keep = 1;
    });
    await rail.locator('a[data-group="jobs"]').click();
    await page.waitForURL(/\/lookup$/);
    await page.locator('.admin-panel[data-panel="jobs"]').waitFor();
    assert.equal(await panel.getByRole("link", { name: "שאילתא", exact: true }).getAttribute("aria-current"), "page");
    assert.match(await rail.locator('a[data-group="jobs"]').getAttribute("aria-current"), /^(page|true)$/);
    await back().waitFor();
    // מסך עומק (ניתוב): הפקע עדיין מסומנת בתפריט
    await page.evaluate((woId) => window.__TSR_ROUTER__.navigate({ to: "/route/$woId", params: { woId } }), w.id);
    await page.waitForURL(new RegExp(`/route/${w.id}`));
    await back().waitFor();
    assert.equal(await panel.getByRole("link", { name: "שאילתא", exact: true }).getAttribute("aria-current"), "page");
    assert.equal(await page.evaluate(() => document.querySelector(".admin-side").__keep), 1, "the same menu node after three screens");
    assert.equal(await rail.locator('a[data-group="jobs"]').getAttribute("aria-current"), "true", "a deep screen marks its group");
    // המחירון (‎/manage?tab=price‎) שייך ל«מסמכים» — «מפעל» (‎/manage‎) לא מסומן
    await page.goto(`${BASE}/manage?tab=price`, { waitUntil: "networkidle" });
    await page.locator('.admin-panel[data-panel="docs"]').waitFor();
    assert.equal(await panel.getByRole("link", { name: "מחירון", exact: true }).getAttribute("aria-current"), "page");
    assert.equal(await rail.locator('a[data-group="plant"]').getAttribute("aria-current"), null);
    assert.equal(await page.locator(".admin-side [aria-current]").count(), 2, "only the documents icon and the price book");

    // 1280: רק הפס; האייקון פותח לוח צף (בלי לעבור מסך), שנסגר ב־Esc, בלחיצה בחוץ ובבחירה
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${BASE}/lookup`, { waitUntil: "networkidle" });
    await rail.waitFor();
    assert.equal(await panel.isVisible(), false, "1280: the rail only");
    const docs = rail.locator('a[data-group="docs"]');
    const float = page.locator(".admin-float");
    await docs.click();
    await float.waitFor();
    assert.equal(await float.getAttribute("data-panel"), "docs");
    assert.equal(await docs.getAttribute("aria-expanded"), "true");
    assert.match(page.url(), /\/lookup$/, "the icon opens the panel, it does not move");
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/frame-float.png` });
    await page.keyboard.press("Escape");
    await float.waitFor({ state: "detached" });
    await docs.click();
    await float.waitFor();
    await page.mouse.click(300, 500);
    await float.waitFor({ state: "detached" });
    assert.match(page.url(), /\/lookup$/);
    await docs.click();
    await float.getByRole("link", { name: "לקוחות", exact: true }).click();
    await page.waitForURL(/\/customers$/);
    await float.waitFor({ state: "detached" });

    // 1024: כמו היום — בלי פס, "/" נשאר מסך הבית, האריחים ב־‎/floor‎
    await page.setViewportSize({ width: 1024, height: 900 });
    await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await page.getByLabel("מסך הבית לפי תפקיד").waitFor();
    assert.equal(new URL(page.url()).pathname, "/");
    await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
    await page.getByRole("link", { name: /מרכז הדרכה/ }).waitFor();
    assert.equal(await rail.isVisible(), false, "no rail under 1100");

    // התחנה — בלי מסגרת גם ב־1440, ו"חזרה" במקומה
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
    await page.locator("h1", { hasText: w.jobNo }).waitFor();
    assert.equal(await page.locator(".admin-frame").count(), 0, "no menu at the station");
    await back().waitFor();

    // אנגלית: אותה מסגרת במראה — הפס משמאל, המילים באנגלית; מסך מנהל (עדיין בעברית) — המסגרת בעברית מימין
    await page.goto(`${BASE}/centers`, { waitUntil: "networkidle" });
    await page.getByRole("combobox", { name: "שפה" }).selectOption("en");
    await page.getByRole("heading", { name: "Choose a work center" }).waitFor();
    const en = page.getByRole("navigation", { name: "Management menu" });
    await en.waitFor();
    assert.equal(await page.locator(".admin-frame").getAttribute("dir"), "ltr");
    assert.deepEqual(await en.locator("a[data-group]").evaluateAll((els) => els.map((e) => e.getAttribute("title"))), ["Today", "Jobs", "Floor", "Documents", "Plant"]);
    assert.equal(await panel.getByRole("link", { name: "Queues", exact: true }).getAttribute("aria-current"), "page");
    const enRail = await en.boundingBox();
    const enPanel = await panel.boundingBox();
    assert.ok(enRail.x < 10, `English: the rail at the left edge (${enRail.x})`);
    assert.ok(enPanel.x >= enRail.x + enRail.width - 1, "English: the panel to the right of the rail");
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/frame-english.png` });
    await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
    await rail.waitFor();
    const heRail = await rail.boundingBox();
    const hePanel = await panel.boundingBox();
    assert.ok(heRail.x + heRail.width > 1400, `Hebrew: the rail at the right edge (${heRail.x})`);
    assert.ok(hePanel.x + hePanel.width <= heRail.x + 1, "Hebrew: the panel to the left of the rail");
    await sql`update members set lang = 'he' where user_id = 'dev-user'`;

    // עובד: אין מסגרת, ו"/" נפתח ישר בבחירת התחנה (בעלים 2.11: "במסכי העובדים אין צורך במסך המקדים מיד להכניס לבחירת התחנה")
    await sql`update members set role = 'operator' where user_id = 'dev-user'`;
    const [{ plant_id: workerPlant }] = await sql`select plant_id from members where user_id = 'dev-user'`;
    await sql`insert into machine_grants (user_id, machine_id) select 'dev-user', id from machines where plant_id = ${workerPlant} and center_id = 'ship' on conflict do nothing`;
    // הפרופיל שמור בדפדפן: קודם טעינה שמרעננת אותו
    await page.goto(`${BASE}/centers`, { waitUntil: "networkidle" });
    await page.waitForFunction(() => !document.querySelector(".admin-frame"));
    await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await page.waitForURL(/\/centers$/);
    await page.getByRole("heading", { name: "בחר מרכז עבודה לדיווח" }).waitFor();
    assert.equal(await page.locator(".admin-frame").count(), 0, "a worker has no menu");
    assert.equal(await page.locator("button.shell-back").count(), 0, "the first screen: nothing to go back to");
    await page.getByRole("link", { name: /סריקת משטחים/ }).waitFor();
    await page.getByRole("link", { name: "משימות" }).waitFor();
    assert.equal(await page.getByRole("link", { name: /חשבשבת/ }).count(), 0, "not a sales agent");
    await sql`update members set sales_agent = true where user_id = 'dev-user'`;
    await page.reload({ waitUntil: "networkidle" });
    await page.getByRole("link", { name: /חשבשבת/ }).waitFor();
    if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/worker-first-screen.png` });
    await sql`update members set sales_agent = false where user_id = 'dev-user'`;
    await sql`delete from machine_grants where user_id = 'dev-user'`;
  } finally {
    await sql`update members set role = 'manager', lang = 'he' where user_id = 'dev-user'`;
    await sql`delete from mail_proposals where message_id = ${message}`;
    await sql`delete from mail_messages where id = ${message}`;
    await sql`delete from mailboxes where id = ${mailbox}`;
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("purge window modes (owner 25.10: \"תאפשר את כל המצבים, יהיה בחירה\"): the old-orders purge offers four choices — without history, with history but without delivery notes, everything, archive only; picking one re-counts and the button says what it will do", async () => {
  const { page } = app;
  await page.setViewportSize({ width: 1024, height: 900 });
  try {
    // הגדרות חלופה A שלב 4 (14.12.2026): הניקוי — פריט משלו ב"מערכת ותחזוקה" (היה חלון מתוך לשונית ההזמנות)
    await page.goto(`${BASE}/manage?tab=purge`, { waitUntil: "networkidle" });
    const dlg = page.getByRole("region", { name: "ניקוי הזמנות ישנות" });
    const modes = dlg.getByRole("group", { name: "מה לעשות בהן" }).getByRole("radio");
    assert.equal(await modes.count(), 4);
    await dlg.getByRole("radio", { name: /גם עם היסטוריית ייצור/ }).check();
    await dlg.getByText(/עם כל ההיסטוריה שלהן/).waitFor();
    await dlg.getByRole("radio", { name: /ארכיון בלבד/ }).check();
    await dlg.getByRole("button", { name: /^העברה לארכיון של/ }).waitFor();
    await dlg.getByRole("radio", { name: /גם עם היסטוריית ייצור/ }).check();
    await dlg.getByRole("button", { name: /^מחיקת/ }).waitFor();
    if (process.env.E2E_SHOTS) await dlg.screenshot({ path: `${process.env.E2E_SHOTS}/purge-modes.png` });
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});


test("one line, one height (owner 25.10: \"שים לב כל דבר בגובה שונה - תעשה סקירה מלאה על האתר ... תמנע בטעויות כמו שקרה לך עכשיו\"): on every main screen, in the management frame (1440) and on a phone (390), controls on one line have one height and top, no field is squeezed, the card / first icon / first item start on one pixel, content starts 12 from the card, nothing runs off the phone — all measured (_test/e2e/align.mjs)", { timeout: 1_200_000 }, async () => {
  const { page } = app;
  const screens = ["/floor", "/order", "/tasks", "/open", "/release", "/lookup", "/centers", "/gantt", "/quote", "/customers", "/customers/new", "/items", "/ship", "/ship?view=new", "/dies", "/inks", "/die-layout", "/manage?tab=people", "/manage?tab=price", "/learn"];
  const found = [];
  try {
    for (const [w, h] of [[1440, 900], [390, 844]]) {
      await page.setViewportSize({ width: w, height: h });
      for (const path of screens) {
        await page.goto(`${BASE}${path}`, { waitUntil: "networkidle", timeout: 60_000 });
        await page.waitForTimeout(500);
        // הפס התחתון שצף מעל שדות הטופס (פתיחת הזמנה) — שכבות שונות, לא שורה אחת
        const bad = (await measureAlign(page, w >= 1100, w < 500)).filter((b) => !/^row: button「(פתיחת הזמנה|שמירת טיוטה|ניקוי טופס|הדפס)/.test(b));
        found.push(...bad.map((b) => `${w} ${path} — ${b}`));
      }
    }
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
  assert.deepEqual(found, []);
});


test("quote margins (owner 26.10): '+ הצעה חדשה' closes the list and opens a numbered draft at once; embossing brings clichés into the tools with the new die; a tier margin sets the price and holds when the cost moves; the die has its own margin; a typed price frees the margin", async () => {
  const { page, sql } = app;
  await page.goto(`${BASE}/quote`, { waitUntil: "networkidle" });
  await page.getByRole("region", { name: "רשימת הצעות" }).waitFor();
  await newQuote(page);
  assert.equal(await page.getByRole("region", { name: "רשימת הצעות" }).count(), 0, "the list is closed");
  const quoteNo = (await page.locator("main h1 bdi").first().innerText()).trim();
  assert.match(quoteNo, /^\d\d\/Q\d{5}$/);
  const [row] = await sql`select status, customer from quotes where quote_no = ${quoteNo}`;
  assert.deepEqual([row.status, row.customer], ["draft", ""], "a draft at once");
  await page.getByLabel("לקוח", { exact: true }).fill(`לקוח מרווחים ${Math.floor(Math.random() * 9999)}`);
  await page.getByLabel("כמות 1", { exact: true }).fill("5000");
  await page.getByLabel(/^יח׳ במבלט/).fill("4");
  await page.getByLabel("משקל (גר׳)").fill("300");
  await page.getByRole("checkbox", { name: "הבלטה", exact: true }).check();
  const tools = page.getByRole("group", { name: "כלים — מבלט וגלופות" });
  await tools.getByText("גלופות", { exact: true }).waitFor();
  await tools.getByText("מבלט חדש", { exact: true }).waitFor();
  const priceOf = () => page.getByLabel("מחיר מכירה ליחידה לכמות 5000").inputValue().then(Number);
  const priceAbove = (v) => page.waitForFunction((x) => Number(document.querySelector('[aria-label="מחיר מכירה ליחידה לכמות 5000"]').value) > x, v);
  const priceBelow = (v) => page.waitForFunction((x) => Number(document.querySelector('[aria-label="מחיר מכירה ליחידה לכמות 5000"]').value) < x, v);
  await page.getByLabel("מרווח לכמות 5000").fill("20");
  const at20 = await priceOf();
  assert.ok(at20 > 0, `a price from the margin: ${at20}`);
  // the die with its own margin: the tier keeps 20%, the price grows by the die's extra (a large one: the price rounds up to 0.1, owner 18.11)
  await tools.getByRole("checkbox", { name: /בתוך המחיר ליחידה/ }).check(); // since 15.11 the die is on its own line by default
  await page.getByLabel("מרווח מבלט חדש").fill("400");
  await priceAbove(at20);
  assert.equal(await page.getByLabel("מרווח לכמות 5000").inputValue(), "20");
  // the cost moves (more units per sheet — cheaper): the locked margin stays 20%, the price follows
  const before = await priceOf();
  await page.getByLabel(/^יח׳ במבלט/).fill("8");
  await priceBelow(before);
  assert.equal(await page.getByLabel("מרווח לכמות 5000").inputValue(), "20");
  // a typed price frees the margin: it is shown from the price
  await page.getByLabel("מחיר מכירה ליחידה לכמות 5000").fill("9");
  await page.waitForFunction(() => document.querySelector('[aria-label="מרווח לכמות 5000"]').value !== "20");
});

test("order currency (owner 1.11, PO 154157): a foreign customer's order is in the card's currency and can be changed; a local one stays in shekels", async () => {
  const { page, sql } = app;
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  const n = Math.floor(Math.random() * 99999);
  const name = `Euro Buyer ${n}`;
  await sql`insert into customers (id, plant_id, name, city, foreign_customer, currency) values (${crypto.randomUUID()}, ${plantId}, ${name}, 'Paris', true, 'EUR')`;
  await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
  await page.getByLabel("שם לקוח").fill(name);
  const currency = page.getByLabel("מטבע המחיר");
  await currency.waitFor();
  assert.equal(await currency.inputValue(), "EUR", "from the customer's card");
  await page.getByLabel("כמות שורה 1").fill("1000");
  await page.getByLabel("מחיר יח׳ שורה 1").fill("0.5");
  await page.getByRole("columnheader", { name: "מחיר יח׳ (EUR)" }).waitFor();
  await page.getByText("€500.00").first().waitFor();
  assert.equal(await page.locator("table").getByText("₪").count(), 0, "no shekels on a foreign order");
  await currency.selectOption("USD");
  await page.getByRole("columnheader", { name: "מחיר יח׳ (USD)" }).waitFor();
  await page.getByText("$500.00").first().waitFor();

  // לקוח מקומי: שקלים, בלי בחירת מטבע
  await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
  await page.getByLabel("כמות שורה 1").fill("1000");
  await page.getByLabel("מחיר יח׳ שורה 1").fill("0.5");
  await page.getByRole("columnheader", { name: "מחיר יח׳", exact: true }).waitFor();
  assert.equal(await page.getByLabel("מטבע המחיר").count(), 0);
  assert.ok((await page.locator("tfoot").innerText()).includes("₪"));
});

test("customer delete and merge (owner 1.11): a card with no history is deleted after a confirmation; one with history says what holds it and merges into the right customer", async () => {
  const { page, sql } = app;
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  const n = Math.floor(Math.random() * 99999);
  const [empty, dup, real] = [`Empty Card ${n}`, `Custr Test ${n}`, `Custr Test ${n}`];
  const dupId = crypto.randomUUID();
  await sql`insert into customers (id, plant_id, name) values (${crypto.randomUUID()}, ${plantId}, ${empty}), (${dupId}, ${plantId}, ${dup}), (${crypto.randomUUID()}, ${plantId}, ${real})`;
  await sql`insert into die_legacy_uses (plant_id, dot_key, poid, customer) values (${plantId}, ${`D${n}`}, ${String(n)}, ${dup})`;
  await page.goto(`${BASE}/customers`, { waitUntil: "networkidle" });

  await page.getByLabel("חיפוש לקוח").fill(empty);
  await page.getByRole("button", { name: `כרטיס לקוח ${empty}` }).click();
  const card = page.getByRole("dialog", { name: "כרטיס לקוח" });
  await card.getByRole("button", { name: "מחיקת לקוח" }).click();
  await card.getByRole("button", { name: "מחיקה סופית" }).click();
  await page.getByText(`הלקוח ${empty} נמחק`).waitFor();
  assert.equal((await sql`select id from customers where plant_id = ${plantId} and name = ${empty}`).length, 0);

  await page.getByLabel("חיפוש לקוח").fill(dup);
  await page.getByRole("button", { name: `כרטיס לקוח ${dup}` }).click();
  await card.getByRole("button", { name: "מחיקת לקוח" }).click();
  await card.getByText("1 שימושי מבלט ישנים").waitFor();
  assert.equal(await card.getByRole("button", { name: "מחיקה סופית" }).count(), 0, "history can't be deleted");
  await card.getByLabel("מיזוג אל").fill(real);
  await card.getByRole("button", { name: "מיזוג", exact: true }).click();
  await card.getByRole("button", { name: "כן, למזג" }).click();
  await page.getByText(`${dup} מוזג אל ${real}`).waitFor();
  assert.equal((await sql`select id from customers where id = ${dupId}`).length, 0);
  assert.equal((await sql`select poid from die_legacy_uses where plant_id = ${plantId} and customer = ${real}`).length, 1);

  // אותה אפשרות במסך העריכה (לחיצה על שם הלקוח)
  await page.goto(`${BASE}/customers`, { waitUntil: "networkidle" });
  await page.getByLabel("חיפוש לקוח").fill(real);
  await page.getByRole("button", { name: `עריכת ${real}` }).click();
  await page.getByRole("button", { name: "מחיקת לקוח" }).waitFor();
});

test("partner off and quote cancel (owner 1.11): a supplier moves to the off list and back; a quote is cancelled, its actions close, and it comes back", async () => {
  const { page, sql } = app;
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  const n = Math.floor(Math.random() * 99999);
  const supplier = `ספק ישן ${n}`;
  await sql`insert into partners (id, plant_id, name, role, decided_by) values (${crypto.randomUUID()}, ${plantId}, ${supplier}, 'supplier', 'manager')`;
  await page.goto(`${BASE}/manage?tab=partners`, { waitUntil: "networkidle" });
  await page.getByRole("button", { name: `השבתת ${supplier}` }).click();
  await page.getByRole("button", { name: `הפעלת ${supplier}` }).waitFor();
  assert.equal((await sql`select active from partners where plant_id = ${plantId} and name = ${supplier}`)[0].active, false);
  await page.getByRole("button", { name: `הפעלת ${supplier}` }).click();
  await page.getByRole("button", { name: `השבתת ${supplier}` }).waitFor();

  const customer = `לקוח ביטול ${n}`;
  const id = crypto.randomUUID();
  await sql`insert into quotes (id, plant_id, quote_no, customer, description, payload, status) values (${id}, ${plantId}, ${`Q-${n}`}, ${customer}, 'קופסה', ${JSON.stringify({ customer, description: "קופסה", qty: 1000, tiers: [1000], sale: [1] })}, 'draft')`;
  await page.goto(`${BASE}/quote`, { waitUntil: "networkidle" });
  await page.getByPlaceholder("חיפוש: מספר, לקוח, מק״ט, תאריך").fill(customer);
  await page.getByRole("button", { name: new RegExp(customer) }).first().click();
  await page.getByRole("button", { name: "ביטול ההצעה" }).click();
  await page.getByRole("button", { name: "החזרת ההצעה" }).waitFor();
  assert.equal((await sql`select status from quotes where id = ${id}`)[0].status, "cancelled");
  assert.equal(await page.getByRole("button", { name: "הפיכה להזמנה" }).isDisabled(), true);
  assert.equal(await page.getByRole("button", { name: "שמירה", exact: true }).isDisabled(), true);
  await page.getByRole("button", { name: "החזרת ההצעה" }).click();
  await page.getByRole("button", { name: "ביטול ההצעה" }).waitFor();
  assert.equal((await sql`select status from quotes where id = ${id}`)[0].status, "draft");
});

test("sales by agent on /hash (owner 5.11: 'תייצר דוח מכירות לסוכן ... תאפשר את זה בהרשאת הבעלים'): a free request opens it with the agent found, shekels and dollars stay apart, it prints, a name not found is a choice", async () => {
  const { page, sql } = app;
  const { createHash } = await import("node:crypto");
  const token = "nhs_" + "b2".repeat(24);
  const plant = (await sql`select id from plants limit 1`)[0].id;
  const before = (await sql`select token_hash from hash_sync where plant_id = ${plant}`)[0]?.token_hash;
  await sql`insert into hash_sync (plant_id, token_hash) values (${plant}, ${createHash("sha256").update(token).digest("hex")}) on conflict (plant_id) do update set token_hash = excluded.token_hash`;
  const call = (action, body) => fetch(`${BASE}/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
  const doc = (id, number, currency, total, net, agent) => ({ id, type: currency === "$" ? 35 : 1, typeName: "חשבונית מס", number, date: "2026-03-05T00:00:00", accountKey: "10611", accountName: "לקוח של דנה", total, net, currency, agent });
  const asked = [];
  let stop = false;
  const agent = (async () => {
    while (!stop) {
      const q = await call("next", { computer: "TEST", version: "x" }).catch(() => ({ requests: [] }));
      for (const r of q.requests ?? []) {
        asked.push({ kind: r.params.kind, agent: r.agent });
        const data =
          r.params.kind === "agents" ? { agents: [{ no: 8, name: "דנה ברק", active: 0 }, { no: 9, name: "משה לוי", active: 0 }] }
          : r.params.kind === "docs" ? { docs: [doc(1, 501, 'ש"ח', 1170, 1000, r.agent), doc(2, 502, 'ש"ח', 585, 500, 0), doc(3, 503, "$", 300, 300, r.agent)], lines: [] }
          : r.params.kind === "names" ? { accounts: [{ key: "10611", name: "דנה מייל", city: "", lastDate: "2026-10-01T00:00:00" }] }
          : { accounts: [] };
        await call("answer", { id: r.id, ok: true, data });
      }
      await new Promise((res) => setTimeout(res, 100));
    }
  })();
  try {
    await page.goto(`${BASE}/hash`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: "דוח לפי סוכן" }).first().waitFor({ timeout: 60000 });
    const box = page.getByRole("textbox", { name: "בקשה חופשית" });
    await box.fill("הפקת דוח חשבוניות של סוכנת דנה - מ 1 לינואר עד היום");
    await box.press("Enter");
    await page.getByText("סה״כ לפני מע״מ:").waitFor();
    assert.match(new URL(page.url()).search, /v=agentSales/);
    assert.match(await page.getByText("סה״כ לפני מע״מ:").innerText(), /₪ 1,500 · \$ 300/, "shekels and dollars apart");
    await page.getByText("על המסמך 2 · מכרטיס הלקוח 1").waitFor();
    const docsAsked = (no) => { const all = asked.filter((a) => a.kind === "docs"); return all.length > 0 && all.every((a) => a.agent === no); };
    assert.ok(docsAsked(8), "the agent's number went into the query");
    assert.equal(await page.getByRole("combobox", { name: "סוכן" }).inputValue(), "8");

    await page.evaluate(() => {
      window.print = () => {
        window.__printed = document.querySelector(".hash-print").innerText;
      };
    });
    await page.getByRole("button", { name: "הדפסה" }).click();
    await page.waitForFunction(() => Boolean(window.__printed));
    const printed = await page.evaluate(() => window.__printed);
    assert.match(printed, /סוכן: דנה ברק · 8/);
    assert.match(printed, /503/);
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));

    // a name that isn't an agent: nobody's report, a choice from the list
    asked.length = 0;
    await page.goto(`${BASE}/hash?v=agentSales&name=${encodeURIComponent('"אורי"')}&group=%22invoices%22&from=%222026-01-01%22&to=%222026-03-31%22`, { waitUntil: "domcontentloaded" });
    await page.getByText('לא מצאתי סוכן בשם "אורי"').waitFor();
    assert.equal(asked.some((a) => a.kind === "docs"), false, "no report ran");
    await page.getByRole("combobox", { name: "סוכן" }).selectOption("9");
    await page.getByRole("button", { name: "הפק דוח" }).click();
    await page.getByText("סה״כ לפני מע״מ:").waitFor();
    assert.ok(docsAsked(9));

    // owner 6.11: a name that is both an agent and a customer is asked, not guessed, also where the browser would have opened the customer by itself
    await page.goto(`${BASE}/hash`, { waitUntil: "domcontentloaded" });
    const again = page.getByRole("textbox", { name: "בקשה חופשית" });
    await again.fill("חשבוניות של דנה");
    await again.press("Enter");
    await page.getByText('"דנה" הוא גם סוכן וגם לקוח. למי התכוונתם?').waitFor();
    await page.getByRole("button", { name: /הלקוח דנה מייל/ }).click();
    await page.waitForURL(/v=reports/);
    assert.match(new URL(page.url()).search, /key=%2210611%22|key=10611/);
  } finally {
    stop = true;
    await agent;
    if (before) await sql`update hash_sync set token_hash = ${before} where plant_id = ${plant}`;
    else await sql`delete from hash_sync where plant_id = ${plant}`;
  }
});

test("big Hashavshevet report (owner 1.11: 'גרוע ממש. חייב להשתפר'): the first rows at once, print sheets only when asked for, everything in the print; the open page keeps the server agent awake", async () => {
  const { page, sql } = app;
  const { createHash } = await import("node:crypto");
  const token = "nhs_" + "a1".repeat(24);
  const plant = (await sql`select id from plants limit 1`)[0].id;
  const before = (await sql`select token_hash from hash_sync where plant_id = ${plant}`)[0]?.token_hash;
  await sql`insert into hash_sync (plant_id, token_hash) values (${plant}, ${createHash("sha256").update(token).digest("hex")}) on conflict (plant_id) do update set token_hash = excluded.token_hash`;
  const call = (action, body) => fetch(`${BASE}/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
  const docs = Array.from({ length: 450 }, (_, i) => ({ id: i + 1, type: 6, typeName: "הזמנה", number: 30000 + i, date: "2026-10-05T00:00:00", accountKey: "10611", accountName: "לקוח בדוח גדול", total: 0, net: 0 }));
  let stop = false;
  const agent = (async () => {
    while (!stop) {
      const q = await call("next", { computer: "TEST", version: "x" }).catch(() => ({ requests: [] }));
      for (const r of q.requests ?? []) await call("answer", { id: r.id, ok: true, data: { docs, lines: [] } });
      await new Promise((res) => setTimeout(res, 100));
    }
  })();
  const pings = [];
  const onRequest = (r) => {
    if (/hash-query\/awake/.test(r.url())) pings.push(r.url());
  };
  page.on("request", onRequest);
  try {
    await page.goto(`${BASE}/hash?v=reports&group=orders&from=%222026-10-01%22&to=%222026-10-31%22`, { waitUntil: "domcontentloaded" });
    await page.getByText("מוצגים 200 מתוך 450").waitFor();
    const rows = page.locator("button", { hasText: "לקוח בדוח גדול" });
    assert.equal(await rows.count(), 200, "the first rows");
    assert.equal(await page.locator(".hash-sheet").count(), 0, "no print sheets until asked for");
    await page.getByRole("button", { name: "עוד 200" }).click();
    await page.getByText("מוצגים 400 מתוך 450").waitFor();
    assert.equal(await rows.count(), 400);
    await page.getByRole("button", { name: "הכל", exact: true }).click();
    await page.getByText(/מוצגים \d+ מתוך/).waitFor({ state: "detached" });
    assert.equal(await rows.count(), 450);

    // the print has everything, even when the screen shows only part of it
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByText("מוצגים 200 מתוך 450").waitFor();
    await page.evaluate(() => {
      window.print = () => {
        window.__printed = document.querySelector(".hash-print").innerText;
      };
    });
    await page.getByRole("button", { name: "הדפסה" }).click();
    await page.waitForFunction(() => Boolean(window.__printed));
    const printed = await page.evaluate(() => window.__printed);
    assert.match(printed, /450 מסמכים/);
    assert.match(printed, /30449/, "the last row is in the print");
    await page.evaluate(() => window.dispatchEvent(new Event("afterprint")));

    // back to the page (a phone unlocked): the agent is told at once
    pings.length = 0;
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    for (let i = 0; i < 50 && !pings.length; i++) await new Promise((res) => setTimeout(res, 100));
    assert.equal(pings.length, 1, "the page says it is open");
  } finally {
    page.off("request", onRequest);
    stop = true;
    await agent;
    if (before) await sql`update hash_sync set token_hash = ${before} where plant_id = ${plant}`;
    else await sql`delete from hash_sync where plant_id = ${plant}`;
  }
});

test("a lost ring on the Hashavshevet page (owner 4.11: a report can wait up to 90 s instead of 15, and ntfy promises nothing): a report and a free request say they are still waiting, with no error, and the answer arrives when the agent comes", async () => {
  const { page, sql } = app;
  const { createHash } = await import("node:crypto");
  const token = "nhs_" + "b2".repeat(24);
  const plant = (await sql`select id from plants limit 1`)[0].id;
  const before = (await sql`select token_hash from hash_sync where plant_id = ${plant}`)[0]?.token_hash;
  await sql`insert into hash_sync (plant_id, token_hash) values (${plant}, ${createHash("sha256").update(token).digest("hex")}) on conflict (plant_id) do update set token_hash = excluded.token_hash`;
  const call = (action, body) => fetch(`${BASE}/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
  const account = { key: "12345", name: "זלמן הבדיקה", city: "", phone: "", balance: 0, agent: 0, agentName: "", terms: "", lastDate: null };
  const answers = {
    docs: { docs: [{ id: 7, type: 6, typeName: "הזמנה", number: 31555, date: "2026-10-05T00:00:00", accountKey: "12345", accountName: "לקוח שחיכה לצלצול", total: 0, net: 0 }], lines: [] },
    names: { accounts: [] },
    customers: { accounts: [account] },
    customer: { accounts: [account], docs: [], lines: [], scope: [{ full: 1 }] },
  };
  // the agent called once and sits in its long wait: nobody comes until the test says so
  let answering = false;
  let stop = false;
  await call("next", { computer: "TEST", version: "x" });
  const agent = (async () => {
    while (!stop) {
      if (answering) {
        const q = await call("next", { computer: "TEST", version: "x" }).catch(() => ({ requests: [] }));
        for (const r of q.requests ?? []) await call("answer", { id: r.id, ok: true, data: answers[r.params.kind] ?? {} });
      }
      await new Promise((res) => setTimeout(res, 100));
    }
  })();
  const waking = page.getByText("לפעמים זה לוקח עד דקה וחצי");
  try {
    await page.goto(`${BASE}/hash?v=reports&group=orders&from=%222026-10-01%22&to=%222026-10-31%22`, { waitUntil: "domcontentloaded" });
    await page.getByText("מביא מחשבשבת").waitFor();
    await waking.waitFor({ timeout: 20_000 });
    assert.equal(await page.getByRole("alert").count(), 0, "a longer wait, not an error");
    answering = true;
    await page.getByRole("button", { name: /לקוח שחיכה לצלצול/ }).waitFor({ timeout: 30_000 });
    assert.equal(await waking.count(), 0, "said only while it waits");

    // a free request about a customer only Hashavshevet knows: it waits past what used to be an error, and says so
    answering = false;
    await page.goto(`${BASE}/hash?v=ask`, { waitUntil: "domcontentloaded" });
    const box = page.getByLabel("בקשה חופשית");
    await box.fill("הזמנות של לקוח זלמן הבדיקה");
    await page.getByRole("button", { name: "בצע" }).click();
    await page.getByRole("button", { name: "מבין…" }).waitFor();
    await waking.waitFor({ timeout: 30_000 });
    assert.equal(await page.getByRole("alert").count(), 0);
    answering = true;
    await page.waitForURL(/v=customer/, { timeout: 30_000 });
    assert.match(page.url(), /key=(%22)?12345/);
  } finally {
    stop = true;
    await agent;
    if (before) await sql`update hash_sync set token_hash = ${before} where plant_id = ${plant}`;
    else await sql`delete from hash_sync where plant_id = ${plant}`;
  }
});

test("the line to the site breaks while a Hashavshevet screen waits (a long wait now spans a locked phone or a Wi-Fi drop): a report, a free request and a repeat order say so and can try again, and never stay on their spinner", async () => {
  const { page, sql } = app;
  const { createHash } = await import("node:crypto");
  const token = "nhs_" + "b3".repeat(24);
  const plant = (await sql`select id from plants limit 1`)[0].id;
  const before = (await sql`select token_hash from hash_sync where plant_id = ${plant}`)[0]?.token_hash;
  await sql`insert into hash_sync (plant_id, token_hash) values (${plant}, ${createHash("sha256").update(token).digest("hex")}) on conflict (plant_id) do update set token_hash = excluded.token_hash`;
  const call = (action, body) => fetch(`${BASE}/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
  const account = { key: "12346", name: "יעל הניתוק", city: "", phone: "", balance: 0, agent: 0, agentName: "", terms: "", lastDate: null };
  const answers = {
    docs: { docs: [{ id: 8, type: 6, typeName: "הזמנה", number: 31556, date: "2026-10-05T00:00:00", accountKey: "12346", accountName: "לקוח אחרי הניתוק", total: 0, net: 0 }], lines: [] },
    names: { accounts: [] },
    customers: { accounts: [account] },
    customer: { accounts: [account], docs: [{ id: 9, type: 6, typeName: "הזמנה", number: 31557, date: "2026-10-06T00:00:00", accountKey: "12346", accountName: "יעל הניתוק", total: 0, net: 0 }], lines: [{ id: 901, docId: 9, line: 1, itemKey: "CUT1", itemName: "קופסה", qty: 10, price: 1, total: 10 }], scope: [{ full: 1 }] },
  };
  let answering = false;
  let stop = false;
  await call("next", { computer: "TEST", version: "x" });
  const agent = (async () => {
    while (!stop) {
      if (answering) {
        const q = await call("next", { computer: "TEST", version: "x" }).catch(() => ({ requests: [] }));
        for (const r of q.requests ?? []) await call("answer", { id: r.id, ok: true, data: answers[r.params.kind] ?? {} });
      }
      await new Promise((res) => setTimeout(res, 100));
    }
  })();
  // a server function's address is its name in base64
  const serverFn = (url) => (/_serverFn\/([^/?]+)/.test(url) ? Buffer.from(/_serverFn\/([^/?]+)/.exec(url)[1], "base64url").toString() : "");
  let cut = "";
  const handler = (route) => (cut && serverFn(route.request().url()).includes(cut) ? route.abort("connectionreset") : route.continue());
  await page.route(/_serverFn/, handler);
  const noLine = page.getByText("אין קשר לאתר");
  try {
    // a report: the first call came back with "not yet", and the next one breaks
    cut = "hashWait";
    await page.goto(`${BASE}/hash?v=reports&group=orders&from=%222026-10-01%22&to=%222026-10-31%22`, { waitUntil: "domcontentloaded" });
    await page.getByText("מביא מחשבשבת").waitFor();
    await noLine.waitFor({ timeout: 40_000 });
    assert.equal(await page.getByText("מביא מחשבשבת").count(), 0, "off the spinner");
    cut = "";
    answering = true;
    await page.getByRole("button", { name: "נסה שוב" }).click();
    await page.getByRole("button", { name: /לקוח אחרי הניתוק/ }).waitFor({ timeout: 30_000 });

    // a free request
    answering = false;
    await page.goto(`${BASE}/hash?v=ask`, { waitUntil: "domcontentloaded" });
    await page.getByLabel("בקשה חופשית").waitFor();
    cut = "hashInterpret";
    await page.getByLabel("בקשה חופשית").fill("הזמנות של לקוח יעל הניתוק");
    await page.getByRole("button", { name: "בצע" }).click();
    await noLine.waitFor({ timeout: 15_000 });
    assert.equal(await page.getByRole("button", { name: "מבין…" }).count(), 0, "off the spinner");

    // a repeat order
    cut = "";
    answering = true;
    await page.goto(`${BASE}/hash?v=customer&key=%2212346%22&tab=items`, { waitUntil: "domcontentloaded" });
    await page.getByText("CUT1").first().waitFor({ timeout: 30_000 });
    await page.locator('input[type="checkbox"]').first().check();
    cut = "hashRepeat";
    const send = page.getByRole("button", { name: "שליחה לאדמיניסטרציה" });
    await send.click();
    await page.getByText("הקשר לאתר נותק").waitFor({ timeout: 15_000 });
    await send.waitFor({ timeout: 5000 });
    assert.equal(await page.getByRole("button", { name: "שולח…" }).count(), 0, "off the spinner");
  } finally {
    stop = true;
    await agent;
    await page.unroute(/_serverFn/, handler);
    if (before) await sql`update hash_sync set token_hash = ${before} where plant_id = ${plant}`;
    else await sql`delete from hash_sync where plant_id = ${plant}`;
  }
});

test("free request on the Hashavshevet page (owner 1.11: 'למקסם את מהירות הצגת הדוח - להשתמש בכמה שפחות כח מחשוב וקרדיט AI'): a known report opens at once with no server call, also with a customer from the list; several customers → a choice", async () => {
  const { page, sql } = app;
  const plant = (await sql`select id from plants limit 1`)[0].id;
  await sql`insert into customers (id, plant_id, name, customer_no) values (${crypto.randomUUID()}, ${plant}, 'נוגה מוצרים בדיקה', '77001'), (${crypto.randomUUID()}, ${plant}, 'טעם החודש צפון', '77002'), (${crypto.randomUUID()}, ${plant}, 'טעם החודש דרום', '77003')`;
  const asked = [];
  // a server function's address is its name in base64
  const serverFn = (url) => (/_serverFn\/([^/?]+)/.test(url) ? Buffer.from(/_serverFn\/([^/?]+)/.exec(url)[1], "base64url").toString() : "");
  const count = (r) => {
    if (serverFn(r.url()).includes("hashInterpret")) asked.push(r.url());
  };
  page.on("request", count);
  const open = async () => page.goto(`${BASE}/hash?v=ask`, { waitUntil: "networkidle" });
  const say = async (text) => {
    const box = page.getByLabel("בקשה חופשית");
    await box.fill(text);
    await box.press("Enter");
  };
  try {
    await open();
    await say("מי בפיגור");
    await page.waitForURL(/v=debts/);
    await open();
    await say("כל ההזמנות של BOX1640");
    await page.waitForURL(/v=item.*BOX1640/);
    await open();
    await say("תשלוף לי את ההזמנות של נוגה מוצרים בדיקה");
    await page.waitForURL(/key=(%22)?77001/);
    assert.match(page.url(), /v=customer/);
    assert.match(page.url(), /tab=orders/);
    await open();
    await say("כמה חייב טעם החודש");
    await page.getByRole("button", { name: /טעם החודש צפון/ }).waitFor();
    await page.getByRole("button", { name: /טעם החודש דרום/ }).click();
    await page.waitForURL(/key=(%22)?77003/);
    assert.match(page.url(), /tab=debt/);
    assert.deepEqual(asked, [], "all of it in the browser");
    // and the count does see a request that needs the server
    await open();
    await say("חשבוניות ומשלוחים של החודש");
    await page.getByRole("status").first().waitFor();
    await page.waitForTimeout(500);
    assert.equal(asked.length, 1, "this one goes to the server");

    // the customer list is kept: going back to the box inside the site doesn't download it again
    let lists = 0;
    const countList = (r) => {
      if (serverFn(r.url()).includes("hashCustomerNames")) lists++;
    };
    page.on("request", countList);
    await open();
    await page.getByLabel("בקשה חופשית").waitFor();
    await page.waitForTimeout(300);
    assert.equal(lists, 1, "downloaded once after a full load");
    await say("מי בפיגור");
    await page.waitForURL(/v=debts/);
    await page.goBack();
    await page.getByLabel("בקשה חופשית").waitFor();
    await page.waitForTimeout(300);
    assert.equal(lists, 1, "kept, not downloaded again");
    page.off("request", countList);

    // the owner reads what was learned
    await sql`insert into hash_intent_index (plant_id, template, report, tab, hits) values (${plant}, 'איך הולך עם {customer}', 'customer', 'orders', 3) on conflict do nothing`;
    await page.goto(`${BASE}/hash`, { waitUntil: "networkidle" });
    await page.getByText("ניסוחים שהמערכת למדה").click();
    await page.getByText("איך הולך עם [לקוח]").waitFor();

    // every request is in the log, also the ones answered in the browser; an example on the screen isn't a request
    await open();
    const logged = page.waitForResponse((r) => serverFn(r.url()).includes("hashLogAsk"));
    await say("תשלוף לי את החשבוניות של נוגה מוצרים בדיקה");
    await page.waitForURL(/key=(%22)?77001/);
    await logged;
    await open();
    await page.getByRole("button", { name: "לקוחות בפיגור" }).click();
    await page.waitForURL(/v=debts/);
    await page.goto(`${BASE}/hash`, { waitUntil: "networkidle" });
    await page.getByText("כל הבקשות", { exact: true }).click();
    await page.getByText("תשלוף לי את החשבוניות של נוגה מוצרים בדיקה").waitFor();
    await page.getByText("חשבוניות ומשלוחים של החודש").waitFor();
    assert.equal(await page.locator("details", { hasText: "כל הבקשות" }).getByText("לקוחות בפיגור", { exact: true }).count(), 0, "the example isn't logged");
  } finally {
    page.off("request", count);
  }
});

test("balance to supply (owner 2.11: \"יתרה לאספקה DOT166067 - הזמנה אחרונה\"): the free-text request opens the report with the last order, what was produced, every note and the balance; it prints, and a phone doesn't scroll sideways", async () => {
  const { page } = app;
  const { token } = await app.call(API, "createHashToken");
  const post = async (action, body) => {
    const res = await fetch(`${BASE}/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    return res.json();
  };
  const customer = "נייר ופתרונות בדיקה";
  const { id: orderId } = await app.call(API, "createOrder", { jobNo: "190814", orderNo: "מייל 23.9", customer, itemCode: "Dot166067", description: "המבורגר גנרי", qty: 48700, gross: 48700, dueDate: "2026-12-01" });
  const { id: woId } = await app.call(API, "advanceOrder", { orderId, qty: 111000, gross: 111000 });
  await app.call(API, "saveRoute", { woId, centers: ["die", "glue", "ship"] });
  await app.call(API, "releaseWork", [woId]);
  // what the old system reported, as the import writes it
  await app.sql`update work_orders set legacy_no = '190814', qty_in_sheets = true where id = ${woId}`;
  await app.sql`update orders set per_sheet = 6 where id = ${orderId}`;
  await app.sql`update route_steps set status = 'done' where work_order_id = ${woId} and center_id <> 'ship'`;
  await app.sql`update route_steps set status = 'active' where work_order_id = ${woId} and center_id = 'ship'`;
  const steps = await app.sql`select id, center_id from route_steps where work_order_id = ${woId}`;
  const machine = (await app.sql`select id from machines limit 1`)[0];
  const creator = (await app.sql`select created_by from work_orders where id = ${woId}`)[0].created_by;
  const plant = (await app.sql`select plant_id from work_orders where id = ${woId}`)[0].plant_id;
  for (const [center, scrap] of [["die", 2600], ["glue", 8770]]) {
    await app.sql`insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, scrap_qty, started_at, finished_at)
      values (${`lgr-${woId}-${center}`}, ${plant}, ${woId}, ${steps.find((s) => s.center_id === center).id}, ${machine.id}, ${creator}, 'done', 0, ${scrap}, now(), now())`;
  }
  for (const [n, text] of [["1", "העברה: שטאנץ → הדבקה · 15900 יח׳"], ["2", "העברה: הדבקה → ממתין למשלוח · 32870 יח׳"], ["3", "העברה: הדבקה → ממתין למשלוח · 53760 יח׳"]]) {
    await app.sql`insert into movements (id, plant_id, work_order_id, kind, summary, actor_id, snapshot) values (${`lgt-e2e-${n}`}, ${plant}, ${woId}, 'legacy', ${text}, ${creator}, '{}')`;
  }
  await app.sql`insert into deliveries (id, plant_id, doc_no, customer, status, doc_date, hash_doc_id) values ('e2e-m9', ${plant}, '26/M00009', ${customer}, 'issued', '2026-11-02', 98784)`;
  await app.sql`insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty, order_no, job_no) values ('e2e-m9-l', 'e2e-m9', ${orderId}, 'Dot166067', '', 32870, '', '190814')`;

  const doc = { typeName: "הזמנה", type: 6, due: null, accountKey: "11318", accountName: customer, reference: null, total: 0, net: 0, agent: 0, cancelled: 0, remarks: null, customerPo: "מייל 23.9" };
  const line = { line: 1, itemKey: "Dot166067", itemName: "המבורגר גנרי", price: 0.12, total: 0, baseId: 0, alterNum: "", due: null, supplied: 0, invoiced: 0, closedQty: 0, details: "חום" };
  const note = { typeName: "תעודת משלוח", type: 4, itemKey: "Dot166067", cancelled: 0, accountKey: "11318", accountName: customer, customerPo: "מייל 23.9", reference: 22392 };
  const answer = {
    items: [{ itemKey: "Dot166067", itemName: "המבורגר גנרי", alterNum: "", orders: 3, lastDate: "2026-09-24T00:00:00" }],
    keys: [{ key: "Dot166067" }],
    docs: [{ ...doc, id: 98476, number: 22392, date: "2026-09-24T00:00:00" }, { ...doc, id: 97379, number: 22392, date: "2026-09-24T00:00:00" }, { ...doc, id: 93344, number: 21957, date: "2026-07-01T00:00:00", customerPo: "מייל 30.6" }],
    lines: [{ ...line, id: 192726, docId: 98476, qty: 95000 }, { ...line, id: 190814, docId: 97379, qty: 48700 }, { ...line, id: 183352, docId: 93344, qty: 64000 }],
    children: [{ ...note, id: 192728, baseId: 192726, docId: 98478, qty: 38400, number: 83424, date: "2026-10-26T00:00:00" }, { ...note, id: 192839, baseId: 192726, docId: 98549, qty: 15360, number: 83439, date: "2026-10-28T00:00:00" }],
    returns: [],
    loose: [{ ...note, id: 193300, baseId: 0, docId: 98784, type: 10, typeName: "ת.מ. סוכן", qty: 32870, number: 2600009, date: "2026-11-02T00:00:00", reference: null }],
  };
  let on = true;
  const agent = (async () => {
    while (on) {
      const next = await post("next", { done: [] });
      for (const r of next.requests ?? []) await post("answer", { id: r.id, ok: true, data: r.params.kind === "balance" ? answer : {} });
      await new Promise((res) => setTimeout(res, 150));
    }
  })();
  try {
    await page.goto(`${BASE}/hash?v=ask`, { waitUntil: "domcontentloaded" });
    await page.getByRole("textbox", { name: /בקשה/ }).fill("יתרה לאספקה DOT166067 - הזמנה אחרונה");
    await page.getByRole("button", { name: "בצע" }).click();
    await page.waitForURL(/v=balance/);
    await page.getByRole("heading", { name: /יתרה לאספקה/ }).waitFor();
    const text = await page.locator("main, body").first().innerText();
    assert.match(text, /ההזמנה האחרונה: 22392/);
    assert.match(text, /86,630\s*יוצר/);
    assert.match(text, /86,630\s*סופק בתעודות/);
    assert.match(text, /0\s*יתרה לאספקה/);
    assert.match(text, /פקע\s*190814/);
    assert.match(text, /שוות/);
    for (const n of ["83424", "83439", "M00009/26", "2600009", "38,400", "15,360", "32,870"]) assert.ok(text.includes(n), n);
    await page.getByText("הזמנות קודמות של הפריט").waitFor();
    if (process.env.BALANCE_SHOTS) await page.screenshot({ path: `${process.env.BALANCE_SHOTS}/balance-desktop.png`, fullPage: true });
    // the same result prints
    await page.getByRole("button", { name: "PDF" }).first().waitFor();
    // a phone
    await page.setViewportSize({ width: 390, height: 800 });
    await page.getByRole("heading", { name: /יתרה לאספקה/ }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no sideways scroll");
    if (process.env.BALANCE_SHOTS) await page.screenshot({ path: `${process.env.BALANCE_SHOTS}/balance-phone.png`, fullPage: true });
  } finally {
    await page.setViewportSize({ width: 1280, height: 800 });
    on = false;
    await agent;
  }
});

test("Hashavshevet page, arrows between actions (owner 2.11: \"אפשרות חזרה פעולה אחורה וחזרה קדימה\"): back and forward move through what was done on this screen, a new action clears what was ahead, and going back to a free request shows what was written", async () => {
  const { page } = app;
  const back = page.getByRole("button", { name: "פעולה אחורה" });
  const forward = page.getByRole("button", { name: "פעולה קדימה" });
  const chip = (name) => page.getByRole("navigation", { name: "דוחות חשבשבת" }).getByRole("button", { name });
  const state = async () => [await back.isDisabled(), await forward.isDisabled()];
  await page.goto(`${BASE}/hash`, { waitUntil: "networkidle" });
  assert.deepEqual(await state(), [true, true], "nothing to go through when arriving");
  await chip("יתרות חוב").click();
  await page.waitForURL(/v=debts/);
  assert.deepEqual(await state(), [false, true]);
  await chip("לקוחות").click();
  await page.waitForURL(/v=customers/);
  await back.click();
  await page.waitForURL(/v=debts/);
  assert.deepEqual(await state(), [false, false]);
  await forward.click();
  await page.waitForURL(/v=customers/);
  assert.deepEqual(await state(), [false, true]);
  await back.click();
  await page.waitForURL(/v=debts/);
  // פעולה חדשה: מה שהיה קדימה נמחק
  await chip("דוח לפי תאריכים").click();
  await page.waitForURL(/v=reports/);
  assert.deepEqual(await state(), [false, true]);
  // אחורה עד הראשונה, ולא החוצה מהמסך
  await back.click();
  await page.waitForURL(/v=debts/);
  await back.click();
  await page.waitForFunction(() => !window.location.search.includes("v="));
  assert.deepEqual(await state(), [true, false]);
  // חזרה לבקשה חופשית: מה שנכתב עדיין שם
  await chip("בקשה חופשית").click();
  const box = page.getByLabel("בקשה חופשית");
  await box.fill("מי בפיגור");
  await box.press("Enter");
  await page.waitForURL(/v=debts/);
  await back.click();
  await page.waitForURL(/v=ask/);
  assert.equal(await box.inputValue(), "מי בפיגור");
  // בטלפון: החצים ושורת החיפוש באותה שורה, בלי גלילה הצידה
  await page.setViewportSize({ width: 375, height: 800 });
  try {
    await page.goto(`${BASE}/hash`, { waitUntil: "networkidle" });
    const [a, s] = [await back.boundingBox(), await page.getByLabel("חיפוש בחשבשבת").boundingBox()];
    assert.ok(Math.abs(a.y + a.height / 2 - (s.y + s.height / 2)) < 4, "same row");
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scroll");
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("Hashavshevet page, a dollar customer's debt (owner 2.11: \"CUSTR מוגדר כלקוח דולרי\"): the card, the debt tab, the ledger and the debts list say dollars, with the shekels in the books beside them", async () => {
  const { page } = app;
  const { token } = await app.call(API, "createHashToken");
  const post = async (action, body) => {
    const res = await fetch(`${BASE}/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    return res.json();
  };
  const account = { key: "99001", name: "Acme Export Inc", city: "NY", phone: "", taxId: "", agent: 0, agentName: "", balance: -775439.12, terms: "Net 30 days", lastDate: "2026-11-01T00:00:00", docCurr: "$", matchCurr: "$", balanceCur: -18002.5, curMoves: 90 };
  const move = (o) => ({ date: "2026-08-31T00:00:00", due: "2026-09-30T00:00:00", details: "", ref: "10301", docType: 35, dc: 1, amount: 31395, amountCur: 10465, matched: 0, ...o });
  const answers = {
    customer: () => ({ accounts: [account], docs: [], lines: [], scope: [{ full: 1 }] }),
    ledger: () => ({ accounts: [account], totals: [{ sum0: 0, sum1: 0, open0: 0, open1: 0, curOpen0: 0, curOpen1: 0 }], moves: [move({}), move({ ref: "10302", amount: 22614, amountCur: 7537.5 })] }),
    debts: () => ({ debts: [{ key: "99001", name: "Acme Export Inc", agentName: "", terms: "", balance: -775439.12, matchCurr: "$", docCurr: "$", overdue1: 618068, oldest1: "2026-08-31T00:00:00", cur0: 0, cur1: 18002.5, curOverdue1: 18002.5, curMoves: 90 }, { key: "10122", name: "לקוח מקומי", agentName: "", terms: "", balance: -3363, matchCurr: 'ש"ח', docCurr: 'ש"ח', overdue1: 3363, oldest1: "2026-09-01T00:00:00", cur0: 0, cur1: 0, curOverdue1: 0, curMoves: 0 }] }),
  };
  let on = true;
  const agent = (async () => {
    while (on) {
      const next = await post("next", { done: [] });
      for (const r of next.requests ?? []) await post("answer", { id: r.id, ok: true, data: answers[r.params.kind]?.(r.params) ?? {} });
      await new Promise((res) => setTimeout(res, 150));
    }
  })();
  try {
    await page.goto(`${BASE}/hash?v=customer&key=99001&tab=debt`, { waitUntil: "domcontentloaded" });
    await page.getByText("בספרים בשקלים").first().waitFor();
    const text = await page.locator("main, body").first().innerText();
    assert.match(text, /\$ 18,002\.50/, "the balance in dollars");
    assert.match(text, /₪ 775,439/, "the shekels in the books, marked as such");
    assert.match(text, /\$ 10,465/);
    assert.match(text, /\$ 7,537\.50/);
    assert.doesNotMatch(text, /₪ 31,395/, "an open invoice isn't in shekels");
    assert.equal((text.match(/₪/g) ?? []).length, 1, "shekels only beside the balance");
    if (process.env.BALANCE_SHOTS) await page.screenshot({ path: `${process.env.BALANCE_SHOTS}/debt-dollars.png`, fullPage: true });
    await page.getByRole("button", { name: "כרטסת מלאה מ־2020" }).click();
    await page.locator(".hash-sheet").getByText("בספרים בשקלים").waitFor();
    const ledger = await page.locator(".hash-sheet").innerText();
    assert.match(ledger, /\$ 10,465/);
    assert.match(ledger, /₪ 31,395/);

    await page.goto(`${BASE}/hash?v=debts`, { waitUntil: "domcontentloaded" });
    await page.getByRole("button", { name: /Acme Export Inc/ }).getByText("$ 18,002.50").first().waitFor();
    await page.getByRole("button", { name: /לקוח מקומי/ }).getByText("₪ 3,363").first().waitFor();
    await page.getByText("₪ 3,363 · $ 18,002.50").first().waitFor();
  } finally {
    on = false;
    await agent;
  }
});

test("the order window's price check (third review, 3.11): a cancelled line with a stored price of 1,250 doesn't stop a save; a price typed as 1,250 or 1,250.50 is refused with what to write; restoring that line asks for its price", async () => {
  const { page, sql } = app;
  const n = Math.floor(Math.random() * 899) + 100;
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  const code = `26/E${n}`;
  const kept = `E${n}1`;
  const gone = `E${n}2`;
  const insert = (job, price) => sql`insert into orders (id, plant_id, job_no, order_no, internal_no, order_code, customer, item_code, description, details, lot, qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type, units_per_hour, created_by, spec, station_notes)
    values (${crypto.randomUUID()}, ${plantId}, ${job}, ${`PO-E${n}`}, ${80000 + n}, ${code}, ${`לקוח מחיר ${n}`}, ${`PIT-${job}`}, 'מארז', '', '', 1000, 1, 1000, 1000, '2026-12-01', 'רגיל', 0, 'dev-user', ${JSON.stringify({ unitPrice: price })}, '[]')`;
  await insert(kept, "2");
  await insert(gone, "1,250");
  await sql`update orders set cancelled_at = now(), cancel_reason = 'בדיקה' where plant_id = ${plantId} and job_no = ${gone}`;
  const priceOf = async (job) => JSON.parse((await sql`select spec from orders where plant_id = ${plantId} and job_no = ${job}`)[0].spec).unitPrice;

  await page.goto(`${BASE}/open`, { waitUntil: "networkidle" });
  await page.getByRole("checkbox", { name: `בחירת פקע ${kept}` }).check();
  await page.getByRole("button", { name: "שינוי הזמנה", exact: true }).click();
  const dlg = page.getByRole("dialog", { name: `הזמנה ${code}` });
  const save = dlg.getByRole("button", { name: "שמירת השינויים" });
  await dlg.getByLabel(`פרטים ${kept}`).fill("גרסה ג");
  await save.click();
  await dlg.getByText(/ההזמנה עודכנה — עדכון 1\./).waitFor();
  assert.equal(await priceOf(gone), "1,250", "a line that isn't on screen is left as it is");

  await dlg.getByRole("button", { name: "שינוי הזמנה", exact: true }).click();
  const price = dlg.getByLabel(`מחיר ${kept}`);
  for (const typed of ["1,250", "1,250.50"]) {
    await price.fill(typed);
    await save.click();
    await dlg.getByText(`מחיר ${typed}: כותבים 1250 או 1.25`).waitFor();
  }
  assert.equal(await priceOf(kept), "2", "nothing was saved");
  await price.fill("1250");

  // שורה שמוחזרת: המחיר שלה עכשיו במסך, ואפשר לתקן אותו שם
  await dlg.getByRole("row").filter({ hasText: gone }).getByRole("button", { name: "החזרת השורה" }).click();
  await save.click();
  await dlg.getByText("מחיר 1,250: כותבים 1250 או 1.25").waitFor();
  await dlg.getByLabel(`מחיר ${gone}`).fill("1.25");
  await save.click();
  await dlg.getByText(/ההזמנה עודכנה — עדכון 2\./).waitFor();
  assert.equal(await priceOf(kept), "1250");
  assert.equal(await priceOf(gone), "1.25");
});

test("auxiliary items on the Hashavshevet tab of the notes (owner 2.11, SH02; review 3.11): a line with no price can't be charged and says why; with a price it asks first and makes a document; that charge can be cancelled from the same list, and the line waits again", async () => {
  const { page, sql } = app;
  const [{ plant_id: plantId }] = await sql`select plant_id from members where user_id = 'dev-user' limit 1`;
  const stamp = String(Math.floor(Math.random() * 90000) + 10000);
  const add = async (code, price, n) => {
    const id = crypto.randomUUID();
    const orderCode = `26/${stamp}${n}`;
    await sql`insert into orders (id, plant_id, job_no, order_no, order_code, customer, item_code, description, details, qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, job_type, units_per_hour, created_by, spec, station_notes, center_traits, aux)
      values (${id}, ${plantId}, ${`A${stamp}-${n}`}, ${`PO-${stamp}${code}`}, ${orderCode}, 'לקוח חומר עזר', ${code}, 'מבלט', '', 1, 1, 1, 1, '2026-12-01', 'רגיל', 0, 'dev-user', ${JSON.stringify({ unitPrice: price })}, '[]', '{}', true)`;
    return { id, orderCode };
  };
  await add(`AXN${stamp}`, "", 1);
  const paid = await add(`AXP${stamp}`, "500", 2);
  await page.goto(`${BASE}/ship?view=hash`, { waitUntil: "networkidle" });
  const box = page.getByLabel("חומרי עזר שממתינים לחיוב");
  await box.waitFor();
  const noPrice = box.locator("li").filter({ hasText: `AXN${stamp}` });
  assert.match(await noPrice.innerText(), /בלי מחיר: לא יחויב עד שיוקלד מחיר/);
  assert.equal(await noPrice.getByRole("button", { name: /חיוב בלי תעודה/ }).isDisabled(), true, "no price, no charge");

  // שואלים לפני שנוצר מסמך
  const priced = box.locator("li").filter({ hasText: `AXP${stamp}` });
  await priced.getByRole("button", { name: /חיוב בלי תעודה/ }).click();
  assert.match(await priced.getByRole("alert").innerText(), /ייווצר מסמך לחשבשבת בלי תעודה/);
  assert.equal((await sql`select aux_delivery_id from orders where id = ${paid.id}`)[0].aux_delivery_id, null, "nothing yet");
  await priced.getByRole("button", { name: "כן, לחייב" }).click();
  await box.getByText(/נוצר מסמך .*לחשבשבת, בלי הדפסה/).waitFor();
  const [{ doc_no: docNo }] = await sql`select d.doc_no from deliveries d join orders o on o.aux_delivery_id = d.id where o.id = ${paid.id}`;
  assert.match(docNo, /^\d{2}\/A\d{5}$/);

  // הביטול מאותה רשימה: אין לו מסך אחר
  const cancel = page.getByRole("button", { name: `ביטול חיוב ${docNo}` });
  await cancel.waitFor();
  await cancel.click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("heading", { name: /ביטול חיוב חומר עזר/ }).waitFor();
  assert.equal(/יחזרו למחסן|תעודת משלוח/.test(await dialog.innerText()), false, "no goods and no delivery note here");
  await dialog.locator("#cancel-reason").fill("נוצר בטעות");
  await dialog.getByRole("button", { name: "ביטול החיוב" }).click();
  await cancel.waitFor({ state: "detached" });
  await box.locator("li").filter({ hasText: `AXP${stamp}` }).waitFor();
  assert.equal((await sql`select aux_delivery_id from orders where id = ${paid.id}`)[0].aux_delivery_id, null, "waits again");
});

test("sent documents on the Hashavshevet tab (fourth review, 3.11): from a batch only what wasn't imported goes back; a hand-marked note goes back alone and after a question; a copy reconciled with Hashavshevet has no button; a document on its way can't be cancelled, and the window says why", async () => {
  const { page, sql } = app;
  const [{ plant_id: plantId }] = await sql`select plant_id from members where user_id = 'dev-user' limit 1`;
  const stamp = String(Math.floor(Math.random() * 90000) + 10000);
  const doc = async (suffix, fields) => {
    const id = crypto.randomUUID();
    const docNo = `26/T${stamp}${suffix}`;
    await sql`insert into deliveries (id, plant_id, doc_no, customer, status, kind, hash_sent_at, hash_sent_by, hash_batch, hash_status) values (${id}, ${plantId}, ${docNo}, 'לקוח לשונית חשבשבת', 'issued', ${fields.kind ?? "note"}, now(), 'בדיקה', ${fields.batch}, ${fields.status})`;
    return { id, docNo };
  };
  const batch = `auto-${stamp}`;
  const imported = await doc("1", { batch, status: "imported" });
  const failed = await doc("2", { batch, status: "failed" });
  const handOne = await doc("3", { batch: "", status: "" });
  const handTwo = await doc("4", { batch: "", status: "" });
  const copy = await doc("5", { batch: "", status: "imported" });
  const allIn = await doc("6", { batch: `${batch}-b`, status: "imported" });
  const charge = await doc("7", { batch: `${batch}-c`, status: "sent", kind: "charge" });
  const sentAt = async (id) => (await sql`select hash_sent_at from deliveries where id = ${id}`)[0].hash_sent_at;

  await page.goto(`${BASE}/ship?view=hash`, { waitUntil: "networkidle" });
  const groups = page.getByLabel("נשלחו לחשבשבת");
  const group = (name) => groups.locator("> div").filter({ has: page.getByText(name, { exact: true }) });
  await group(batch).waitFor();
  assert.equal(await group(`${batch}-b`).getByRole("button", { name: /^החזרה לממתינות/ }).count(), 0, "all of it was imported");
  await group(batch).getByRole("button", { name: "החזרה לממתינות (1)" }).click();
  await page.getByText("1 הוחזרו לממתינות").waitFor();
  assert.equal(await sentAt(failed.id), null, "the failed one is back");
  assert.notEqual(await sentAt(imported.id), null, "the imported one stays");

  // סומנו ביד: אחת אחת, אחרי שאלה. עותק שהותאם מול חשבשבת בלי כפתור
  const hand = group("סומנו ביד — כבר בחשבשבת");
  assert.equal(await hand.getByRole("button", { name: `החזרה לממתינות ${copy.docNo}` }).count(), 0);
  await hand.getByRole("button", { name: `החזרה לממתינות ${handOne.docNo}` }).click();
  assert.match(await hand.getByRole("alert").innerText(), /תישלח לחשבשבת בריצה הבאה/);
  assert.notEqual(await sentAt(handOne.id), null, "nothing yet");
  await hand.getByRole("button", { name: "לא", exact: true }).click();
  assert.equal(await hand.getByRole("alert").count(), 0);
  await hand.getByRole("button", { name: `החזרה לממתינות ${handOne.docNo}` }).click();
  await hand.getByRole("button", { name: "כן, להחזיר" }).click();
  await page.getByText("1 הוחזרו לממתינות").waitFor();
  await page.getByRole("button", { name: `החזרה לממתינות ${handOne.docNo}` }).waitFor({ state: "detached" });
  assert.equal(await sentAt(handOne.id), null);
  assert.notEqual(await sentAt(handTwo.id), null, "the other hand-marked note stays");
  assert.notEqual(await sentAt(copy.id), null);

  // אצווה שהקובץ שלה אולי עוד מחכה: שואלים לפני שהיא חוזרת (fifth review, 3.11)
  const waitingFile = group(`${batch}-c`);
  await waitingFile.getByRole("button", { name: "החזרה לממתינות" }).click();
  assert.match(await waitingFile.getByRole("alert").innerText(), /הקובץ של האצווה עוד מחכה לקליטה/);
  assert.notEqual(await sentAt(charge.id), null, "nothing yet");
  await waitingFile.getByRole("button", { name: "לא", exact: true }).click();
  assert.equal(await waitingFile.getByRole("alert").count(), 0);

  // קובץ בדרך: חלון הביטול אומר למה, ואין כפתור ביטול
  await page.getByRole("button", { name: `ביטול חיוב ${charge.docNo}` }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByText(/כבר בדרך לחשבשבת/).waitFor();
  assert.equal(await dialog.getByRole("button", { name: "ביטול החיוב" }).count(), 0);
  await dialog.locator("footer").getByRole("button", { name: "סגירה" }).click();
  assert.equal((await sql`select status from deliveries where id = ${charge.id}`)[0].status, "issued");
});

test("Hashavshevet page: an export document in its own currency, before VAT from the tax-free total; a local document as it was; a report splits its sums (owner 1.11)", async () => {
  const { page } = app;
  const { token } = await app.call(API, "createHashToken");
  const post = async (action, body) => {
    const res = await fetch(`${BASE}/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    return res.json();
  };
  const head = { date: "2026-10-29T00:00:00", due: null, accountKey: "99001", accountName: "Acme Export Inc", customerPo: "", reference: null, agent: 0, cancelled: 0, remarks: null, address: "", city: "", phone: "", details: "", weight: "" };
  const line = { line: 1, itemKey: "IM#1/2", itemName: "תווית", alterNum: "", baseId: 0, due: null, details: "", supplied: 0, invoiced: 0, closedQty: 0 };
  const exportDoc = { ...head, id: 5001, type: 35, typeName: "ח-ן יצוא", number: 777, currency: "$", total: 1298, net: 0, vatFree: 1297.5 };
  const exportLine = { ...line, id: 6001, docId: 5001, qty: 10000, price: 0.13, total: 1297.5, currency: "$" };
  const localDoc = { ...head, id: 5002, type: 1, typeName: "חשבונית מס", number: 41022, accountName: "לקוח מקומי", currency: 'ש"ח', total: 29429, net: 24940, vatFree: 0 };
  const localLine = { ...line, id: 6002, docId: 5002, qty: 72000, price: 0.26, total: 18720, currency: 'ש"ח' };
  const answers = {
    doc: (p) => (p.id === 5001 ? { doc: [exportDoc], lines: [exportLine], parents: [], children: [] } : { doc: [localDoc], lines: [localLine], parents: [], children: [] }),
    docs: () => ({ docs: [exportDoc, localDoc], lines: [exportLine, localLine] }),
  };
  // the server agent: answers with raw rows, as hash-query.ps1 does
  let on = true;
  const agent = (async () => {
    while (on) {
      const next = await post("next", { done: [] });
      for (const r of next.requests ?? []) await post("answer", { id: r.id, ok: true, data: answers[r.params.kind]?.(r.params) ?? {} });
      await new Promise((res) => setTimeout(res, 150));
    }
  })();
  try {
    await page.goto(`${BASE}/hash?v=doc&id=%225001%22`, { waitUntil: "domcontentloaded" });
    await page.locator(".hash-sheet").getByText("סה״כ לפני מע״מ").waitFor();
    const exported = await page.locator(".hash-sheet").innerText();
    assert.match(exported, /סה״כ לפני מע״מ:\s*\$ 1,297\.50/, "the tax-free total, not 0");
    assert.match(exported, /סה״כ כולל מע״מ:\s*\$ 1,298/);
    assert.match(exported, /\$ 0\.130/, "unit price with 3 decimals");
    assert.doesNotMatch(exported, /₪/);

    await page.goto(`${BASE}/hash?v=doc&id=%225002%22`, { waitUntil: "domcontentloaded" });
    await page.locator(".hash-sheet").getByText("סה״כ לפני מע״מ").waitFor();
    const local = await page.locator(".hash-sheet").innerText();
    assert.match(local, /סה״כ לפני מע״מ:\s*₪ 24,940/);
    assert.match(local, /סה״כ כולל מע״מ:\s*₪ 29,429/);
    assert.match(local, /₪ 18,720/);
    assert.match(local, /\b0\.260\b/, "3 decimals in every currency");
    assert.doesNotMatch(local, /\$/);

    await page.goto(`${BASE}/hash?v=reports&group=invoices&from=2026-10-01&to=2026-10-31`, { waitUntil: "domcontentloaded" });
    await page.getByText("₪ 24,940 · $ 1,297.50").first().waitFor();
    await page.getByRole("button", { name: /777/ }).getByText("$ 1,298").waitFor();
    await page.getByRole("button", { name: /41022/ }).getByText("₪ 29,429").waitFor();
  } finally {
    on = false;
    await agent;
  }
});

test("order screen: a total and a quantity make the unit price, whichever comes first — whole in the value, 3 decimals on screen (owner 1.11)", async () => {
  const { page } = app;
  await page.goto(`${BASE}/order`, { waitUntil: "networkidle" });
  const qty = page.getByLabel("כמות שורה 1");
  const price = page.getByLabel("מחיר יח׳ שורה 1");
  const total = page.getByLabel("סה״כ שורה 1");
  // the total first, the quantity after it
  await total.fill("100");
  await qty.fill("3");
  await qty.blur();
  assert.equal(await price.inputValue(), "33.333", "on screen: 3 decimals");
  await price.focus();
  assert.equal(await price.inputValue(), String(100 / 3), "the value is whole");
  await price.blur();
  assert.match(await total.inputValue(), /100/);
  // another quantity: the total stays, the unit price follows
  await qty.fill("8");
  await qty.blur();
  assert.equal(await price.inputValue(), "12.500");
  assert.match(await total.inputValue(), /100/);
  // typing a unit price takes over: now the total follows the quantity
  await price.fill("2");
  await price.blur();
  assert.equal(await price.inputValue(), "2.000");
  assert.match(await total.inputValue(), /16/);
  await qty.fill("10");
  await qty.blur();
  assert.equal(await price.inputValue(), "2.000");
  assert.match(await total.inputValue(), /20/);
});

test("Hashavshevet page: every result prints and has a PDF, also when a free request opened it; dates are columns, on a phone too (owner 1.11)", async () => {
  const { page, sql } = app;
  const plant = (await sql`select id from plants limit 1`)[0].id;
  await sql`insert into customers (id, plant_id, name, customer_no) values (${crypto.randomUUID()}, ${plant}, 'פלג אריזות בדיקה', '77010') on conflict do nothing`;
  const { token } = await app.call(API, "createHashToken");
  const post = async (action, body) => {
    const res = await fetch(`${BASE}/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    return res.json();
  };
  const account = { key: "77010", name: "פלג אריזות בדיקה", city: "חיפה", balance: -34000, agent: 0, agentName: "", terms: "שוטף + 60", lastDate: "2026-10-01T00:00:00" };
  const head = { due: null, accountKey: "77010", accountName: account.name, customerPo: "PO-9", reference: null, agent: 0, cancelled: 0, remarks: null, currency: 'ש"ח', vatFree: 0 };
  const line = { line: 1, itemName: "קופסה", alterNum: "", baseId: 0, due: null, details: "", supplied: 0, invoiced: 0, closedQty: 0, currency: 'ש"ח' };
  const docs = [
    { ...head, id: 7101, type: 6, typeName: "הזמנה", number: 22001, date: "2026-09-03T00:00:00", total: 1170, net: 1000 },
    { ...head, id: 7102, type: 4, typeName: "תעודת משלוח", number: 83001, date: "2026-09-10T00:00:00", total: 0, net: 0 },
    { ...head, id: 7103, type: 1, typeName: "חשבונית מס", number: 41001, date: "2026-09-12T00:00:00", total: 1170, net: 1000 },
  ];
  const lines = [{ ...line, id: 7201, docId: 7101, itemKey: "BOX77", qty: 500, price: 2, total: 1000 }];
  const moves = [
    { date: "2026-06-28T00:00:00", due: "2026-08-31T00:00:00", details: "83203", ref: "83203", docType: 1, dc: 1, amount: 11376, matched: 0 },
    { date: "2026-09-03T00:00:00", due: "2026-11-30T00:00:00", details: "83666", ref: "83666", docType: 1, dc: 1, amount: 22624, matched: 0 },
  ];
  const answers = {
    customer: () => ({ accounts: [account], docs, lines, scope: { full: 1 } }),
    ledger: () => ({ accounts: [account], totals: { open0: 0, open1: 0 }, moves }),
    customers: () => ({ accounts: [account] }),
    names: () => ({ accounts: [account] }),
    search: () => ({ accounts: [account], docs, lines, items: [{ itemKey: "BOX77", itemName: "קופסה", alterNum: "", orders: 1, lastDate: "2026-09-03T00:00:00" }] }),
    docs: () => ({ docs: docs.slice(2), lines: [] }),
    item: () => ({ docs: docs.slice(0, 1), lines }),
  };
  let on = true;
  const agent = (async () => {
    while (on) {
      const next = await post("next", { done: [] });
      for (const r of next.requests ?? []) await post("answer", { id: r.id, ok: true, data: answers[r.params.kind]?.(r.params) ?? {} });
      await new Promise((res) => setTimeout(res, 150));
    }
  })();
  /** a result has both buttons, and הדפסה builds its sheets with this text */
  const prints = async (text) => {
    await page.getByRole("button", { name: "PDF" }).first().waitFor();
    await page.evaluate(() => {
      window.print = () => {};
      document.querySelectorAll(".hash-print").forEach((n) => n.remove());
    });
    await page.getByRole("button", { name: "הדפסה" }).first().click();
    await page.locator(".hash-print .hash-sheet").first().waitFor({ state: "attached" });
    await page.waitForFunction((t) => document.querySelector(".hash-print").textContent.includes(t), text);
    await page.evaluate(() => {
      document.querySelectorAll(".hash-print").forEach((n) => n.remove());
      document.body.classList.remove("hash-printing");
    });
  };
  const open = async (query, wait) => {
    await page.goto(`${BASE}/hash?${query}`, { waitUntil: "domcontentloaded" });
    await wait.waitFor();
  };
  const noSideScroll = async () => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1), "no sideways scroll");
  const key = "key=%2277010%22";
  try {
    // the free request reaches the debt tab, and it has what a chosen report has
    await page.goto(`${BASE}/hash?v=ask`, { waitUntil: "networkidle" });
    const box = page.getByLabel("בקשה חופשית");
    await box.fill("כמה חייב פלג אריזות בדיקה");
    await box.press("Enter");
    await page.waitForURL(/tab=debt/);
    await page.getByRole("columnheader", { name: "פירעון" }).waitFor();
    await prints("83203");
    const row = page.getByRole("row", { name: /83203/ });
    assert.deepEqual(await row.getByRole("cell").allInnerTexts().then((c) => c.slice(0, 3)), ["83203", "28/06/2026", "31/08/2026"], "each date in its own column");

    for (const [tab, number] of [["orders", "22001"], ["notes", "83001"], ["invoices", "41001"]]) {
      await open(`v=customer&${key}&tab=${tab}`, page.getByRole("button", { name: new RegExp(number) }));
      await prints(number);
    }
    await open(`v=customer&${key}&tab=items`, page.getByRole("button", { name: /BOX77/ }).first());
    await prints("BOX77");
    await open(`v=customers`, page.getByRole("button", { name: /פלג אריזות בדיקה/ }));
    await prints("77010");
    await open(`v=search&q=%22BOX77%22`, page.getByRole("button", { name: /22001/ }));
    await prints("22001");
    await open(`v=reports&group=invoices&from=2026-09-01&to=2026-09-30`, page.getByRole("button", { name: /41001/ }));
    await prints("41001");

    // on a phone the columns stay, nothing runs off the screen
    await page.setViewportSize({ width: 375, height: 800 });
    await open(`v=customer&${key}&tab=debt`, page.getByRole("columnheader", { name: "פירעון" }));
    await noSideScroll();
    assert.ok(await page.locator("table").first().evaluate((t) => t.parentElement.scrollWidth <= t.parentElement.clientWidth + 1), "the debt table fits the phone");
    await open(`v=customer&${key}&tab=orders`, page.getByRole("button", { name: /22001/ }));
    await noSideScroll();
  } finally {
    on = false;
    await agent;
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("sizes (owner 2.11, no change in behaviour): a screen opened by itself doesn't load the Grok preview bridge, and inside a frame the bridge still answers; management loads only the open tab", async () => {
  const { page } = app;
  const loaded = [];
  const note = (req) => loaded.push(new URL(req.url()).pathname);
  const panels = ["manage-people", "manage-stages", "quote-pricing", "legacy-sync-panel", "hash-reconcile-panel", "gmail-inbox-panel", "customer-index-panel", "hash-agents-panel", "partners-panel", "ai-photo-panel", "ai-compare-panel", "backup-panel", "agent-links-panel"];
  const panelsLoaded = () => panels.filter((name) => loaded.some((p) => p.startsWith(`/src/components/${name}`)));
  page.on("request", note);
  try {
    // ההזמנות יצאו מההגדרות (שלב 4, /orders): לשונית שלא ברשימה למטה — טאבלטים
    await page.goto(`${BASE}/manage?tab=tablets`, { waitUntil: "networkidle" });
    // "מערכת ותחזוקה" מקופלת עד שפותחים אותה (הבעלים 14.12, rules/manage-nav.ts)
    await page.getByRole("button", { name: "מערכת ותחזוקה" }).click();
    await page.getByRole("button", { name: "גיבוי", exact: true }).waitFor();
    assert.deepEqual(loaded.filter((p) => p.startsWith("/src/lib/preview-host-bridge")), [], "no bridge on the site itself");
    assert.deepEqual(panelsLoaded(), [], "the tablets tab doesn't load the other tabs");

    // לשונית נפתחת כמו קודם: בלחיצה ומהכתובת, ורק היא נטענת
    loaded.length = 0;
    await page.getByRole("button", { name: "גיבוי", exact: true }).click();
    await page.getByRole("region", { name: "מצב הגיבוי" }).waitFor();
    assert.deepEqual(panelsLoaded(), ["backup-panel"]);
    await page.goto(`${BASE}/manage?tab=backup`, { waitUntil: "networkidle" });
    await page.getByRole("region", { name: "מצב הגיבוי" }).waitFor();

    // בתוך מסגרת של מארח מותר (localhost נחשב כזה) הגשר עונה, גם ללחיצת יד חוזרת
    const framed = await page.evaluate(async (base) => {
      const got = [];
      const listen = (e) => {
        if (e.data?.channel === "grok-preview-bridge") got.push(e.data.type);
      };
      window.addEventListener("message", listen);
      const frame = document.createElement("iframe");
      frame.src = `${base}/floor`;
      document.body.append(frame);
      const until = async () => {
        for (let i = 0; i < 300 && !got.includes("ready"); i++) await new Promise((r) => setTimeout(r, 200));
        return got.includes("ready");
      };
      const ready = await until();
      got.length = 0;
      frame.contentWindow.postMessage({ channel: "grok-preview-bridge", version: 1, type: "hello" }, base);
      const again = await until();
      frame.remove();
      window.removeEventListener("message", listen);
      return { ready, again };
    }, BASE);
    assert.deepEqual(framed, { ready: true, again: true });
  } finally {
    page.off("request", note);
  }
});

test("technical sheet QR (owner 5.11: 'להוסיף ברקוד לדף הטכני. כניסה לתוך הפקע'): in the header between the job number and the logo, it adds no height to the page, and its link opens that job's card", async () => {
  const { page } = app;
  const w = await job({ item: "TECH-QR", due: "2026-12-01", centers: ["pack", "ship"] });
  await app.call(API, "releaseWork", [w.id]);
  await page.goto(`${BASE}/sheet/${w.id}`, { waitUntil: "networkidle" });
  const qr = page.locator(".tech-sheet .tech-qr");
  await qr.waitFor();
  const box = await qr.locator("svg").boundingBox();
  const [no, logo] = [await page.locator(".tech-no").boundingBox(), await page.locator(".tech-logo").boundingBox()];
  assert.ok(box.x + box.width <= no.x && box.x >= logo.x + logo.width, "between the number and the logo");
  assert.ok(Math.abs(box.width - (18 / 25.4) * 96) < 2, `18 mm, got ${box.width}px`);
  if (process.env.DRAFT_SHOTS) await page.locator(".tech-sheet").screenshot({ path: `${process.env.DRAFT_SHOTS}/tech-sheet-qr.png` });
  const link = await qr.getAttribute("data-link");
  assert.ok(link.endsWith(`/lookup?q=${w.jobNo}`), link);
  await page.goto(link, { waitUntil: "networkidle" });
  await page.waitForURL((url) => url.searchParams.get("wo") === w.id);
});

test("technical sheet (owner 2.11: 'לחיצה על הדפסת מאפיינים תדפיס מיד למדפסת המשרד דף טכני'; 'תוסיף לוגו - ותבנה'): the card's button sends one A4 page with the logo to the office printer, no print dialog and no other screen; /sheet shows the same page; a full combination stays on one page", async () => {
  const { page, sql } = app;
  const office = await app.call(PRINTERS, "savePrinter", { name: "מדפסת משרד ב", queueName: "win:the former IT person-Tech", location: "", paper: "a4" });
  const other = await app.call(PRINTERS, "savePrinter", { name: "מדפסת הדבקה טכני", queueName: "win:Other-Tech", location: "", paper: "a4" });
  const [{ plant_id: plantId }] = await sql`select plant_id from printers where id = ${office.id}`;
  const agentId = `ag-tech-${Date.now()}`;
  await sql`insert into print_agents (id, plant_id, name, token_hash, last_seen, discovered) values (${agentId}, ${plantId}, 'בדיקה', ${`h-tech-${Date.now()}`}, now(), ${JSON.stringify([{ target: "win:the former IT person-Tech" }, { target: "win:Other-Tech" }])})`;
  const w = await job({ item: "TECH-SHEET", due: "2026-12-01", centers: ["paper", "prepress", "print", "lam", "die", "pack", "ship"], dot: "152821" });
  const [{ order_id }] = await sql`select order_id from work_orders where id = ${w.id}`;
  const traits = { paper: { material: "בריסטול SAPPI", gsm: "270", sheetSize: "72/102", grain: "קצר" }, print: { pantones: "שחור", varnish: "מט" }, prepress: { repeatPlates: "כן" }, lam: { type: "מט" }, die: { dot: "152821" }, pack: { carton: "N", perCarton: "להכניס נתונים" } };
  await sql`update orders set center_traits = ${JSON.stringify(traits)} where id = ${order_id}`;
  const parents = [];
  try {
    await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
    await page.evaluate(() => {
      window.__printed = 0;
      window.print = () => {
        window.__printed += 1;
      };
    });
    const before = page.url();
    await page.getByRole("button", { name: "הדפסת מאפיינים", exact: true }).click();
    let rows = [];
    for (let i = 0; i < 80 && !rows.length; i++) {
      rows = await sql`select id, format, payload, keep, printer_id, detail from print_jobs where printer_id in (${office.id}, ${other.id}) order by created_at desc limit 1`;
      if (!rows.length) await page.waitForTimeout(500);
    }
    assert.ok(rows[0], `a print job went out: ${(await page.locator("body").innerText()).replace(/\s+/g, " ").slice(0, 300)}`);
    assert.equal(rows[0].printer_id, office.id, "the office printer, as for an order confirmation");
    assert.equal(rows[0].format, "png-pages");
    assert.equal(rows[0].keep, true, "with no printer available it waits, it is not lost");
    assert.match(rows[0].detail, new RegExp(`דף טכני ${w.jobNo}`));
    const pages = JSON.parse(rows[0].payload).pages;
    assert.equal(pages.length, 1, "one page");
    assert.ok(pages[0].length > 20000, "a real A4 page");
    fs.mkdirSync("_test/.out", { recursive: true });
    fs.writeFileSync("_test/.out/tech-sheet-printed.png", Buffer.from(pages[0], "base64"));
    assert.equal(page.url(), before, "stays on the card");
    assert.equal(await page.evaluate(() => window.__printed), 0, "no browser print dialog");
    await sql`update print_jobs set status = 'done' where id = ${rows[0].id}`;

    // במסך: אותו דף, עם הלוגו, וחסר מסומן
    await page.goto(`${BASE}/sheet/${w.id}`, { waitUntil: "networkidle" });
    const sheet = page.locator(".tech-sheet");
    await sheet.waitFor();
    const shown = await sheet.innerText();
    assert.match(shown, new RegExp(w.jobNo));
    assert.match(shown, /חסר: יח׳ בקרטון/, "the placeholder 'להכניס נתונים' counts as missing");
    assert.doesNotMatch(shown, /להכניס נתונים/);
    assert.match(shown, /חסר: מיקום מבלט/);
    assert.equal(await page.locator(".tech-logo").evaluate((img) => img.complete && img.naturalWidth > 0), true, "the logo loaded");
    assert.deepEqual(await sheet.evaluate((el) => el.scrollHeight <= el.clientHeight + 1), true);
    assert.equal(await page.getByRole("button", { name: "הדפסה למשרד", exact: true }).count(), 1);

    // קומבינציה מלאה: 12 בנים ועוד 4 בכרטיס, 10 פנטונים, 4 הערות, כל התחנות — עמוד אחד
    const full = await job({ item: "TECH-FULL", due: "2026-12-01", centers: ["paper", "prepress", "print", "uv", "foil", "cut", "lam", "mount", "die", "windows", "glue", "pack", "ship"] });
    parents.push(full.id);
    const [{ order_id: fullOrder }] = await sql`select order_id from work_orders where id = ${full.id}`;
    const long = "הערה ארוכה מאוד שמתמשכת על פני כמעט שתי שורות שלמות בדף הטכני כדי לבדוק שהדף עדיין נכנס בעמוד אחד גם במקרה העמוס ביותר של פקע";
    const busy = {
      paper: { material: "דופלקס גב לבן", gsm: "350", sheetSize: "72/102", grain: "לאורך", supplier: "מלאי", vendor: "ספק יד", note: long },
      prepress: { repeatPlates: "לא", edition: "3", approval: "אושר", barcode: "7290000000000", note: long },
      print: { face: "4", back: "2", varnish: "לכה מים", process: "כן", pantones: "186 C, 485 C, 871 C, 032 U, 072 C, 347 C, 123 C, 266 C, 021 C, 877 C", pallet: "80/120", palletHeight: "140 - 102E", note: long },
      uv: { type: "ספוט", raised: "מתנפח", film: "חדשה" },
      foil: { type: "זהב", shade: "מט", width: "320", blockState: "הוזמנו" },
      cut: { size: "51/72" },
      lam: { type: "מט", width: "700" },
      mount: { type: 'ח"צ חום', flute: "קצר", size: "100/70", backToBack: "כן" },
      die: { dot: "DGLW0000", diePlace: "C-14", strip: "כן", stripPlace: "C-15", knife: "686/451" },
      windows: { type: "פילם PET שקוף" },
      glue: { type: "4 פינות", headState: "במלאי", pallet: "יורו" },
      pack: { cartonsPerPallet: "40", marking: "לפי לקוח", pallet: "יורו", palletHeight: "140", note: long },
    };
    await sql`update orders set center_traits = ${JSON.stringify(busy)}, description = ${"COMB/0000 · מעורב · שם ארוך מאוד של עבודה עם הרבה פריטים ופירוט שיורד לשורה שנייה בכותרת"} where id = ${fullOrder}`;
    await sql`update work_orders set sheet_ups = 24, qty = 6500, gross_qty = 6500, sheet_cut = 2 where id = ${full.id}`;
    for (let i = 0; i < 16; i++) {
      await sql`insert into wo_parts (id, plant_id, parent_wo_id, order_id, item_code, description, qty, ups) values (${crypto.randomUUID()}, ${plantId}, ${full.id}, ${fullOrder}, ${`SAMPLE-LONG-CODE-${i}`}, ${"בן"}, ${1500 + i * 100}, 2)`;
    }
    await page.goto(`${BASE}/sheet/${full.id}`, { waitUntil: "networkidle" });
    const big = page.locator(".tech-sheet");
    await big.waitFor();
    await page.waitForFunction(() => document.querySelector(".tech-sheet")?.dataset.fit !== undefined);
    const fit = await big.evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight, size: el.dataset.fit, foot: el.querySelector(".tech-foot").getBoundingClientRect().bottom <= el.getBoundingClientRect().bottom + 1 }));
    await big.screenshot({ path: "_test/.out/tech-sheet-full.png" });
    assert.ok(fit.scroll <= fit.client + 1, `one page: ${JSON.stringify(fit)}`);
    assert.equal(fit.foot, true, "the footer stays on the page");
    assert.match(await big.innerText(), /עוד 4 בנים בכרטיס הפקע/);
    const pdf = await page.pdf({ preferCSSPageSize: true, printBackground: true });
    assert.equal((pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) || []).length, 1, "the browser print is one page too");
  } finally {
    await sql`delete from wo_parts where parent_wo_id = any(${parents})`;
    await sql`delete from print_agents where id = ${agentId}`;
    await sql`delete from print_jobs where printer_id in (${office.id}, ${other.id})`;
    await sql`delete from printers where id in (${office.id}, ${other.id})`;
  }
});

// מהירות (בעלים 2.11: "להגיע לציון 100"). המספרים מ־Speed Insights של האתר החי
test("speed 2.11: the orders tab draws its rows in steps (4,186 orders were 54,000 page elements): the count says all of them, scrolling and the browser's find bring the rest, the columns stay put", async () => {
  const { page, sql } = app;
  const anchor = `SPEED-${Date.now()}`;
  const { id: firstId } = await app.call(API, "createOrder", { jobNo: anchor, orderNo: "PO-SPEED", customer: "לקוח מהירות", itemCode: "SP-1", description: "מהירות", qty: 100, gross: 100, dueDate: "2026-12-20" });
  const [{ plant_id: plantId }] = await sql`select plant_id from orders where id = ${firstId}`;
  // a very long description in one of the last rows: the column already has its width at the start
  await sql`
    insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, created_at)
    select 'speed-' || i, ${plantId}, 'S' || i, 'PO-S' || i, 'לקוח מהירות ' || i, 'SP-' || i,
           case when i = 640 then repeat('תיאור ארוך ', 30) else 'מארז ' || i end, 100 + i, 100 + i, 100 + i, '2026-12-20', 'dev-user', now() - (i || ' minutes')::interval
    from generate_series(1, 650) as s(i)
  `;
  try {
    // הזמנות — מסך משלו (הגדרות חלופה A שלב 4, 14.12.2026): אותה טבלה
    await page.goto(`${BASE}/orders`, { waitUntil: "networkidle" });
    const rows = page.locator(".orders-page tbody tr");
    await rows.first().waitFor();
    const count = await page.locator(".orders-page p").filter({ hasText: /\d הזמנות/ }).first().innerText();
    const total = Number(count.match(/([\d,]+) הזמנות/)[1].replace(/,/g, ""));
    assert.ok(total > 650, `the count says all of them: ${count}`);
    assert.equal(await rows.count(), 200, "only the start is drawn");
    const widths = () => page.locator(".orders-page thead th").evaluateAll((ths) => ths.map((th) => Math.round(th.getBoundingClientRect().width)));
    const before = await widths();

    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await page.waitForFunction(() => document.querySelectorAll(".orders-page tbody tr").length > 200);
    assert.deepEqual(await widths(), before, "scrolling brings more rows without moving the columns");

    // the browser's find sees everything, also with a Hebrew keyboard (e.key is then "כ"; the physical key is the same)
    await page.keyboard.press("Control+f");
    await page.waitForFunction((n) => document.querySelectorAll(".orders-page tbody tr").length === n, total);
    assert.ok(await page.getByText("לקוח מהירות 649", { exact: true }).count());
    const after = await widths();
    assert.ok(after.every((w, i) => Math.abs(w - before[i]) <= 3), `with all the rows the columns are the same: ${before} → ${after}`);
  } finally {
    await sql`delete from orders where id like 'speed-%' or id = ${firstId}`;
  }
});

test("speed 2.11: /hash doesn't jump when the connection state arrives (CLS 0.58 live): the pulsing placeholder was reused as the status and counted as moving across the whole screen", async () => {
  const found = await shiftsOn(["/hash"], { width: 1920, height: 950 });
  assert.equal(found.length, 0, found.join("\n"));
});

test("speed 2.11: content that pushes the footer down is not a jump (the most common source of CLS live: up to 0.035 on every screen); the footer stays where it was", async () => {
  const page = await app.page.context().newPage();
  try {
    await page.goto(`${BASE}/centers`, { waitUntil: "networkidle" });
    const y = () => page.locator("footer").evaluate((f) => Math.round(f.getBoundingClientRect().bottom));
    assert.equal(await y(), await page.evaluate(() => document.documentElement.clientHeight), "at the bottom of a short screen, as always");
    const shifts = await page.evaluate(async () => {
      const seen = [];
      const watch = new PerformanceObserver((l) => l.getEntries().forEach((e) => seen.push(e.value)));
      watch.observe({ type: "layout-shift" });
      const tall = document.createElement("div");
      tall.style.height = "3000px";
      document.querySelector(".shell-body").appendChild(tall);
      await new Promise((r) => setTimeout(r, 600));
      watch.disconnect();
      return seen;
    });
    assert.deepEqual(shifts, []);
    assert.ok((await y()) > 3000, "it did move down with the content");
  } finally {
    await page.close();
  }
});

test("speed 2.11: opening a screen directly has no redirect (307 and one more trip to the server on /open, /queue/…, /station/…), and an address that already has the empty values stays as it is", async () => {
  const w = await job({ item: "SPEED-R", due: "2026-12-01", centers: ["print", "pack"] });
  for (const path of ["/open", "/queue/print", `/station/${w.id}`, "/gantt", "/ship/x", "/ship/print", "/reset-password", "/open?jobs=&q=", "/queue/print?machineId=", `/station/${w.id}?machineId=`, "/gantt?station=", "/ship/x?print=", "/ship/print?ids="]) {
    const res = await fetch(`${BASE}${path}`, { redirect: "manual" });
    assert.equal(res.status, 200, `${path}: ${res.status} ${res.headers.get("location") ?? ""}`);
  }
  // the screens still work without them
  const { page } = app;
  await page.goto(`${BASE}/queue/print`, { waitUntil: "networkidle" });
  await page.getByText(w.jobNo).first().waitFor();
  await page.goto(`${BASE}/open`, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: /פתיחת פקע/ }).first().waitFor();
});

test("speed 2.11: a print button answers before the print window stops the page (INP 6–25 s live); it still prints once", async () => {
  const w = await job({ item: "SPEED-P", due: "2026-12-01", centers: ["print", "pack"] });
  const page = await app.page.context().newPage();
  await page.addInitScript(() => {
    window.__printed = 0;
    // the print window: the page stands still until it is closed
    window.print = () => {
      window.__printed += 1;
      const until = performance.now() + 1500;
      while (performance.now() < until);
    };
    window.__clicks = [];
    new PerformanceObserver((l) => {
      for (const e of l.getEntries()) if (e.name === "click") window.__clicks.push(Math.round(e.duration));
    }).observe({ type: "event", durationThreshold: 16 });
  });
  try {
    await page.goto(`${BASE}/sheet/${w.id}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "הדפסה מהדפדפן" }).click();
    await page.waitForFunction(() => window.__printed === 1);
    await page.waitForFunction(() => window.__clicks.length > 0);
    const [click] = await page.evaluate(() => window.__clicks);
    assert.ok(click < 700, `the click was stuck for ${click} ms`);
  } finally {
    await page.close();
  }
});

test("speed 2.11: /floor asks for its numbers once on opening (the profile refreshing in the background counted everything twice, also in the paid database)", async () => {
  const page = await app.page.context().newPage();
  const calls = new Map();
  page.on("request", (r) => {
    const { pathname } = new URL(r.url());
    if (pathname.startsWith("/_serverFn/")) calls.set(pathname, (calls.get(pathname) ?? 0) + 1);
  });
  try {
    await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
    await page.waitForTimeout(500);
    // the test server runs in StrictMode, which runs every effect twice (the site doesn't): twice here is once there
    const times = (name) => [...calls].filter(([f]) => atob(f.split("/").pop()).includes(name)).reduce((sum, [, n]) => sum + n, 0);
    assert.ok(times("floorStats") >= 1 && times("riskCounts") >= 1, "it did ask");
    assert.ok(times("floorStats") <= 2, `floorStats ${times("floorStats")} times`);
    assert.ok(times("riskCounts") <= 2, `riskCounts ${times("riskCounts")} times`);
  } finally {
    await page.close();
  }
});

test("speed 2.11: the home screen's shortcuts are there from the first paint, they don't arrive afterwards and move the section", async () => {
  const page = await app.page.context().newPage();
  await page.setViewportSize({ width: 1024, height: 800 });
  await page.addInitScript(() => {
    // the empty state, even for one commit: the section starts small and the tiles push it (h80→170 live)
    window.__empty = 0;
    new MutationObserver(() => {
      if (document.body?.textContent?.includes("אין קיצורים")) window.__empty += 1;
    }).observe(document, { childList: true, subtree: true });
  });
  try {
    await page.goto(`${BASE}/`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "ניהול קיצורי דרך" }).waitFor();
    await page.waitForTimeout(600);
    assert.ok(await page.locator("section.mt-auto a").count(), "the user has shortcuts");
    assert.equal(await page.evaluate(() => window.__empty), 0, "no empty state on the way");
  } finally {
    await page.close();
  }
});

test("a printer for one machine (owner 4.11: 'אפשר לי גם בחירת מדפסת למכונה ספציפית - אפשר אחת לכל השלב ללא בחירה למכונה אם רוצים'): each machine row in the stage offers 'כמו השלב' by default; a choice saves; the station on that machine starts on it, and on another machine on the stage's", async () => {
  const { page, sql } = app;
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user'`)[0].plant_id;
  const stagePr = await app.call(PRINTERS, "savePrinter", { name: "מדפסת שלב בדיקה", queueName: "win:Stage-Test", location: "", paper: "a4" });
  const ownPr = await app.call(PRINTERS, "savePrinter", { name: "מדפסת מכונה בדיקה", queueName: "win:Own-Test", location: "", paper: "a4" });
  await app.call(PRINTERS, "setStationPrinter", { centerId: "glue", printerId: stagePr.id, kind: "sign" });
  await app.call(API, "createMachine", { name: `מכונת בדיקה ${stagePr.id.slice(0, 5)}`, centerId: "glue" });
  const machines = await sql`select id, name from machines where plant_id = ${plantId} and center_id = 'glue' and active order by name`;
  const [one, two] = machines;
  assert.ok(two, "two machines at the stage");
  try {
    await page.goto(`${BASE}/manage?tab=stages`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: /^הדבקה/ }).first().click();
    const box = page.getByRole("combobox", { name: `מדפסת שילוט של ${one.name}` });
    await box.waitFor();
    assert.equal(await box.inputValue(), "", "by default, as the stage");
    assert.match(await box.locator("option:checked").innerText(), /כמו השלב \(מדפסת שלב בדיקה\)/);
    await box.selectOption({ label: "מדפסת מכונה בדיקה" });
    await page.getByText(new RegExp(`מדפסת שילוט של ${one.name} נשמרה`)).waitFor();
    assert.equal((await sql`select printer_id from machine_printers where machine_id = ${one.id} and kind = 'sign'`)[0].printer_id, ownPr.id);

    // משטח נפתח רק כשיש ריצה על מכונה: פקע על כל מכונה
    const open = async (machine) => {
      const w = await job({ item: "MACHINE-PR", due: "2036-12-01", centers: ["glue", "pack"] });
      await app.call(API, "startSetup", { woId: w.id, machineId: machine.id });
      await app.call(API, "startRun", w.id);
      await page.goto(`${BASE}/station/${w.id}?machineId=${machine.id}`, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "משטח חדש" }).click();
      await page.getByRole("heading", { name: "יצירת משטח" }).waitFor();
      return page.getByRole("combobox", { name: "מדפסת שילוט" }).inputValue();
    };
    assert.equal(await open(one), ownPr.id, "on this machine, its printer");
    assert.equal(await open(two), stagePr.id, "on another, the stage's");
  } finally {
    await sql`delete from runs where machine_id in (${one.id}, ${two.id}) and phase in ('setup', 'run')`;
    await sql`delete from machine_printers where printer_id = ${ownPr.id}`;
    await sql`delete from station_printers where printer_id = ${stagePr.id}`;
    await sql`delete from printers where id in (${stagePr.id}, ${ownPr.id})`;
  }
});

test("combination at the die, partial pallet (owner 4.11: 'העברה חלקית קורת בפועל בשוטף'): the window says what each child gets; each child at the next station with its own sign, one after the other; all that is left leaves the job", async () => {
  const { page, sql } = app;
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user'`)[0].plant_id;
  const order = async (item, qty) => {
    const jobNo = String(610000 + Math.floor(Math.random() * 29999));
    const { id } = await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח משטח", itemCode: `${item}-${jobNo}`, description: `מוצר ${item}`, qty, gross: qty, dueDate: "2036-12-01" });
    return { id, jobNo };
  };
  const a = await order("KA", 1000);
  const b = await order("KB", 500);
  const combo = await app.call(API, "mergeOrders", { name: "", parts: [{ orderId: a.id, qty: 1000, ups: 2 }, { orderId: b.id, qty: 500, ups: 1 }] });
  const detail = await app.call(API, "getWo", combo.id);
  await app.call(API, "saveRoute", { woId: combo.id, centers: ["print", "die"], parts: detail.parts.map((p) => ({ id: p.id, after: ["glue"] })) });
  await app.call(API, "releaseWork", [combo.id]);
  await sql`update route_steps set status = case center_id when 'print' then 'done' when 'die' then 'active' else status end where work_order_id = ${combo.id}`;
  await sql`update orders set center_traits = ${JSON.stringify({ die: { dot: `K${a.jobNo}`, diePlace: "O · אולם הדבקה" } })} where id in (${a.id}, ${b.id})`;
  await app.call(API, "startSetup", { woId: combo.id, machineId: `${plantId}-bobst` });
  await app.call(API, "startRun", combo.id);
  // כמו באתר: השלט מצויר במסך ועובר דרך סוכן ההדפסה, בעבודה אחת לכל שלט
  process.env.PRINT_VIA_AGENT = "true";
  const a4 = await app.call(PRINTERS, "savePrinter", { name: "בדיקה A4 שטאנץ", queueName: "win:Office-Die", location: "", paper: "a4" });
  await sql`insert into station_printers (plant_id, center_id, printer_id, kind) values (${plantId}, 'die', ${a4.id}, 'sign') on conflict (plant_id, center_id, kind) do update set printer_id = excluded.printer_id`;
  const other = await app.call(PRINTERS, "savePrinter", { name: "בדיקה A4 שנייה", queueName: "win:Office-Die2", location: "", paper: "a4" });
  const agentId = `ag-die-${Date.now()}`;
  await sql`insert into print_agents (id, plant_id, name, token_hash, last_seen, discovered) values (${agentId}, ${plantId}, 'בדיקה', ${`h-die-${Date.now()}`}, now(), ${JSON.stringify([{ target: "win:Office-Die" }, { target: "win:Office-Die2" }])})`;
  const openPallet = async (qty) => {
    await page.getByRole("button", { name: "משטח חדש" }).click();
    await page.getByRole("heading", { name: "יצירת משטח" }).waitFor();
    await page.getByLabel(/כמות להעברה לצעד הדבקה/).fill(String(qty));
  };
  const heading = page.getByRole("dialog", { name: "הדפסת שלט" }).getByRole("heading");
  // השלט יוצא לבד כשהחלון נפתח: מחכים לעבודת ההדפסה לפני שסוגרים
  const jobs = async (n) => {
    for (let i = 0; i < 360; i++) {
      if (Number((await sql`select count(*)::int as n from print_jobs where printer_id = ${a4.id}`)[0].n) >= n) return;
      await page.waitForTimeout(250);
    }
    const open = await page.getByRole("dialog", { name: "הדפסת שלט" }).innerText().catch(() => "(no window)");
    assert.fail(`${n} print jobs did not appear: ${open.replace(/\s+/g, " ").slice(-120)}`);
  };
  try {
    await page.goto(`${BASE}/station/${combo.id}?machineId=${plantId}-bobst`, { waitUntil: "networkidle" });
    // 200 מתוך 500 גיליונות: החלון אומר מה כל בן מקבל, עוד לפני האישור
    await openPallet(200);
    await page.getByText(new RegExp(`לבנים, לכל בן פקע ושלט משלו.*${a.jobNo} · 400.*${b.jobNo} · 200|לבנים, לכל בן פקע ושלט משלו.*${b.jobNo} · 200.*${a.jobNo} · 400`)).waitFor();
    await page.getByRole("button", { name: "אישור ללא הדפסה" }).click();
    await page.getByRole("heading", { name: "יצירת משטח" }).waitFor({ state: "detached" });
    await page.getByText(new RegExp(`נשארו 300 בתחנה\\. לבנים: .*${a.jobNo}/1 · 400`)).waitFor();
    const [sub] = await sql`select w.qty, w.status, s.center_id from work_orders w join route_steps s on s.work_order_id = w.id and s.status = 'active' where w.wo_no = ${`${a.jobNo}/1`}`;
    assert.deepEqual([Number(sub.qty), sub.status, sub.center_id], [400, "released", "glue"]);

    // עם הדפסה: שלט לבן הראשון, וכשנסגר — לשני. על השלט המספר והכמות של הבן
    await openPallet(100);
    await page.getByRole("combobox", { name: "מדפסת שילוט" }).selectOption({ label: "בדיקה A4 שטאנץ (win:Office-Die)" });
    await page.getByRole("button", { name: "הדפסה עם לוגו" }).click();
    const seen = [];
    for (let i = 0; i < 2; i++) {
      await heading.filter({ hasText: /\/2$/ }).waitFor();
      const title = (await heading.innerText()).trim();
      assert.ok(!seen.includes(title), `a new sign each time: ${seen.join(" | ")} | ${title}`);
      seen.push(title);
      const sign = (await page.locator(".pallet-sign-page").first().innerText()).replace(/\s+/g, " ");
      const child = title.includes(a.jobNo) ? [a, "200", "מוצר KA"] : [b, "100", "מוצר KB"];
      assert.match(sign, new RegExp(`${child[0].jobNo}/2`), sign.slice(0, 200));
      assert.match(sign, new RegExp(child[1]), sign.slice(0, 200));
      assert.match(sign, new RegExp(child[2]), sign.slice(0, 200));
      assert.doesNotMatch(sign, /כל הפקע/, "a part of the job is pallet 2, not the whole job");
      await jobs(i + 1);
      await page.getByRole("dialog", { name: "הדפסת שלט" }).getByRole("button", { name: "סגור" }).click();
      if (i === 0) await heading.filter({ hasText: new RegExp(title.includes(a.jobNo) ? b.jobNo : a.jobNo) }).waitFor();
    }
    await page.getByRole("dialog", { name: "הדפסת שלט" }).waitFor({ state: "detached" });
    assert.equal(seen.length, 2);
    await sql`update print_jobs set status = 'done' where printer_id = ${a4.id}`;
    await page.waitForTimeout(3500);
    assert.equal(await page.getByRole("dialog", { name: "הדפסת שלט" }).count(), 0, "a sign that was closed doesn't come back when its job finishes");
    assert.ok(seen.some((x) => x.includes(a.jobNo)) && seen.some((x) => x.includes(b.jobNo)), seen.join(" | "));

    // שחזור שלט בגיליון: השלטים של הבנים, בשמותיהם
    await page.getByRole("button", { name: /שחזור שלט/ }).click();
    const list = page.getByRole("radiogroup", { name: /איזה|שלט/ });
    await list.waitFor();
    const lines = await list.innerText();
    for (const no of [`${a.jobNo}/1`, `${b.jobNo}/1`, `${a.jobNo}/2`, `${b.jobNo}/2`]) assert.ok(lines.includes(no), `${no} in: ${lines}`);
    await page.getByRole("dialog", { name: "הדפסת שלט" }).getByRole("button", { name: "סגור" }).click();

    // כל מה שנשאר: הגיליון נסגר, שני השלטים, ואז חוזרים לתור
    await openPallet(200);
    await page.getByRole("combobox", { name: "מדפסת שילוט" }).selectOption({ label: "בדיקה A4 שטאנץ (win:Office-Die)" });
    await page.getByRole("button", { name: "הדפסה עם לוגו" }).click();
    // השלט הראשון נכשל במדפסת של התחנה. העובד בוחר אחרת ומדפיס: השלט יוצא, החלון נסגר, והבא נפתח לבד ויוצא באותה מדפסת
    await heading.waitFor();
    const before = (await heading.innerText()).trim();
    await jobs(3);
    await sql`update print_jobs set status = 'failed' where printer_id = ${a4.id} and status <> 'done'`;
    const signWindow = page.getByRole("dialog", { name: "הדפסת שלט" });
    await signWindow.getByText(/ההדפסה נכשלה/).waitFor();
    await signWindow.getByRole("combobox", { name: /^מדפסת/ }).selectOption({ label: "בדיקה A4 שנייה · דף A4" });
    await signWindow.getByRole("button", { name: "הדפסה", exact: true }).click();
    const onOther = async (n) => {
      for (let i = 0; i < 360; i++) {
        if (Number((await sql`select count(*)::int as n from print_jobs where printer_id = ${other.id}`)[0].n) >= n) return;
        await page.waitForTimeout(250);
      }
      assert.fail(`${n} jobs on the other printer did not appear`);
    };
    await onOther(1);
    await sql`update print_jobs set status = 'done' where printer_id = ${other.id}`;
    await page.waitForFunction((t) => [...document.querySelectorAll('[role=dialog] h2')].some((h) => h.textContent.trim() !== t), before);
    assert.equal(await signWindow.getByRole("combobox", { name: /^מדפסת/ }).inputValue(), other.id, "the next sign stays on the printer that worked");
    await onOther(2);
    await sql`update print_jobs set status = 'done' where printer_id = ${other.id}`;
    // המבלט בלי מיקום: השאלה הרגילה של סיום שטאנץ, אחרי השלטים ולא באמצעם
    // הפקע כבר נסגרה: גם "ביטול" יוצא ממנה, ולא משאיר את העובד על מסך של פקע סגורה
    await page.getByRole("dialog", { name: /^איפה מבלט/ }).getByRole("button", { name: "ביטול" }).click();
    await page.waitForURL(/\/queue\/die/, { timeout: 20000 });
    const rows = await sql`select wo_no, qty, status from work_orders where wo_no in (${a.jobNo}, ${b.jobNo}) order by wo_no`;
    assert.deepEqual(rows.map((r) => [r.wo_no, Number(r.qty), r.status]).sort((x, y) => String(x[0]).localeCompare(String(y[0]))), [[a.jobNo, 400, "released"], [b.jobNo, 200, "released"]].sort((x, y) => String(x[0]).localeCompare(String(y[0]))));
    assert.equal((await sql`select status from work_orders where id = ${combo.id}`)[0].status, "done");
    assert.equal(Number((await sql`select count(*)::int as n from print_jobs where printer_id = ${a4.id}`)[0].n), 3, "a job for each sign, not one for the sheet");
  } finally {
    delete process.env.PRINT_VIA_AGENT;
    await sql`delete from print_agents where id = ${agentId}`;
    await sql`delete from print_jobs where printer_id in (${a4.id}, ${other.id})`;
    await sql`delete from printers where id in (${a4.id}, ${other.id})`;
  }
});

test("the marked notes by mail (owner 12.11: \"בסימון מספר תעודות משלוח, להוסיף כפתור שליחה במייל... ניתן להוריד או להוסיף נמענים. לינק לחתימה... אחת אחת, או על כולן יחד\"): the bar's button, the recipients from the card edited for this send, one mail with both notes and a shared link; on the phone one note is signed alone, then the other", async () => {
  const { page, sql } = app;
  const sent = globalThis.__nativMailSink__;
  sent.length = 0;
  const secret = await app.load("/src/lib/mes/mail/secret.server.ts");
  const plantId = (await sql`select plant_id from members where user_id = 'dev-user' limit 1`)[0].plant_id;
  await sql`insert into mailboxes (id, plant_id, user_id, address, status, source, secret_enc) values (${`gmail-${plantId}`}, ${plantId}, 'gmail', 'orders@example.test', 'connected', 'gmail', ${secret.sealSecret("abcdabcdabcdabcd")}) on conflict (id) do nothing`;
  const customer = `לקוח מייל מרובה ${Date.now() % 100000}`;
  const ids = [];
  for (const item of ["MULTI-A", "MULTI-B"]) {
    const w = await job({ item, due: "2026-12-01", centers: ["pack", "ship"] });
    await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
    const [{ order_id }] = await sql`select order_id from work_orders where id = ${w.id}`;
    const note = await app.call(API, "createDelivery", { lines: [{ orderId: order_id, qty: 100 }] });
    await app.call(API, "issueDelivery", note.id);
    ids.push(note.id);
  }
  await sql`update deliveries set customer = ${customer} where id = any(${ids})`;
  const card = `cm-${Date.now()}`;
  await sql`insert into customers (id, plant_id, name, docs_emails) values (${card}, ${plantId}, ${customer}, 'old@buyer.example')`;
  const labels = (await sql`select doc_no from deliveries where id = any(${ids}) order by doc_no`).map((r) => { const [y, no] = r.doc_no.split("/"); return `${no}/${y}`; });
  try {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.goto(`${BASE}/ship?q=${encodeURIComponent(customer)}`, { waitUntil: "networkidle" });
    for (const label of labels) await page.getByLabel(`בחירת תעודה ${label}`).check();
    await page.getByRole("button", { name: "שליחה במייל" }).click();
    const dialog = page.getByRole("dialog", { name: "שליחת 2 תעודות במייל" });
    await dialog.waitFor();
    const group = dialog.locator(`[data-mail-group="${customer}"]`);
    await group.getByText("old@buyer.example").waitFor();
    assert.match(await group.innerText(), /קישור אחד לחתימה על 2 התעודות/);
    // מורידים את מה שבכרטיס ומוסיפים אחר — לשליחה הזו
    await group.getByRole("button", { name: "הסרת old@buyer.example" }).click();
    await group.getByLabel(`הוספת נמען · ${customer}`).fill("new@buyer.example");
    await group.getByRole("button", { name: "הוספה" }).click();
    await group.getByText("new@buyer.example").waitFor();
    await dialog.getByRole("button", { name: "שליחה", exact: true }).click();
    await page.getByText(`המייל נשלח ל${customer}`).waitFor({ timeout: 90_000 });
    const mail = sent.at(-1);
    assert.deepEqual(mail.to, ["new@buyer.example"]);
    assert.equal(mail.subject, `תעודות משלוח ${labels.join(", ")} מאות הזהב · ${customer}`);
    assert.equal(mail.attachments.length, 2);
    assert.ok(mail.attachments.every((f) => f.content.subarray(0, 5).toString("latin1") === "%PDF-"));
    assert.equal((await sql`select docs_emails from customers where id = ${card}`)[0].docs_emails, "old@buyer.example", "the card wasn't asked to change");
    const token = /\/s\/([0-9a-f]{48})/.exec(mail.text)[1];

    // הלקוח בטלפון: אחת לבד, ואחר כך השנייה
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/s/${token}`, { waitUntil: "networkidle" });
    const list = page.getByTestId("sign-notes");
    await list.waitFor();
    assert.match(await list.innerText(), /MULTI-A[\s\S]*MULTI-B|MULTI-B[\s\S]*MULTI-A/);
    const draw = async () => {
      const pad = await page.getByTestId("sign-pad").boundingBox();
      await page.mouse.move(pad.x + 20, pad.y + 20);
      await page.mouse.down();
      for (let i = 1; i <= 20; i++) await page.mouse.move(pad.x + 20 + i * 12, pad.y + 20 + (i % 5) * 15);
      await page.mouse.up();
    };
    await page.getByRole("checkbox", { name: labels[1] }).uncheck();
    await page.getByLabel("שם מלא").fill("דנה לוי");
    await draw();
    await page.getByRole("button", { name: "אישור התעודה המסומנת" }).click();
    await page.getByText(`נחתמו: ${labels[0]}. אפשר לחתום עכשיו על השאר.`).waitFor();
    const status = async () => (await sql`select doc_no, status from deliveries where id = any(${ids}) order by doc_no`).map((r) => r.status);
    assert.deepEqual(await status(), ["shipped", "issued"]);
    await draw();
    await page.getByRole("button", { name: "אישור התעודה המסומנת" }).click();
    await page.getByText("תודה, הקבלה נרשמה.").waitFor();
    assert.deepEqual(await status(), ["shipped", "shipped"]);
  } finally {
    await page.setViewportSize({ width: 1280, height: 900 });
    await sql`delete from customers where id = ${card}`;
  }
});

test("one signature in the mailed link, drawn with a mouse on a computer (owner 12.11: \"שליחה של מייל לחתימה (גם אם למספר תעודות) חתימה אחת בלינק - אפשר מהמייל ציור עם העכבר של חתימה - נכנסת החתימה לכל התעודות שנשלחו\"): the page says finger or mouse, every note starts ticked, one mouse signature closes them all with the same signature", async () => {
  const { page, sql } = app;
  const customer = `לקוח עכבר ${Date.now() % 100000}`;
  const ids = [];
  for (const item of ["MOUSE-A", "MOUSE-B"]) {
    const w = await job({ item, due: "2026-12-01", centers: ["pack", "ship"] });
    await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
    const [{ order_id }] = await sql`select order_id from work_orders where id = ${w.id}`;
    const note = await app.call(API, "createDelivery", { lines: [{ orderId: order_id, qty: 100 }] });
    await app.call(API, "issueDelivery", note.id);
    ids.push(note.id);
  }
  await sql`update deliveries set customer = ${customer} where id = any(${ids})`;
  // הקישור המשותף כמו שהמייל יוצר אותו (api/sign-link-batch): שורה לכל תעודה, אותו batch_hash
  const { hashToken } = await app.load("/src/lib/mes/print-agent.ts");
  const token = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const batch = await hashToken(token);
  const plantId = (await sql`select plant_id from deliveries where id = ${ids[0]}`)[0].plant_id;
  for (const id of ids) {
    const own = await hashToken(crypto.randomUUID());
    await sql`insert into delivery_sign_links (id, plant_id, delivery_id, token_hash, batch_hash, expires_at, sent_to, created_by_name) values (${crypto.randomUUID()}, ${plantId}, ${id}, ${own}, ${batch}, now() + interval '72 hours', 'buyer@example.test', 'בדיקה')`;
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/s/${token}`, { waitUntil: "networkidle" });
  await page.getByTestId("sign-notes").waitFor();
  await page.getByText("חתימה (באצבע או בעכבר)").waitFor();
  for (const box of await page.getByRole("checkbox").all()) assert.equal(await box.isChecked(), true, "every note starts ticked");
  await page.getByLabel("שם מלא").fill("אבי מהרכש");
  const ok = page.getByRole("button", { name: "אישור 2 התעודות המסומנות" });
  await ok.click();
  await page.getByText("צריך לחתום, באצבע או בעכבר").waitFor();
  const pad = await page.getByTestId("sign-pad").boundingBox();
  await page.mouse.move(pad.x + 30, pad.y + 40);
  await page.mouse.down();
  for (let i = 1; i <= 25; i++) await page.mouse.move(pad.x + 30 + i * 14, pad.y + 40 + (i % 4) * 18);
  await page.mouse.up();
  await ok.click();
  await page.getByText("תודה, הקבלה נרשמה.").waitFor();
  const rows = await sql`select status, pod_method, pod_signer, pod_data from deliveries where id = any(${ids})`;
  for (const r of rows) assert.deepEqual([r.status, r.pod_method, r.pod_signer], ["shipped", "link", "אבי מהרכש"]);
  assert.equal(rows[0].pod_data, rows[1].pod_data, "the same signature on every note");
  assert.ok(rows[0].pod_data.length > 200, "a real drawing, not an empty pad");
});

test("the signing pad is 3/4 of the phone (the owner 2.12: \"משטח החתימה בכל מסך הופך ל־3/4 ממסך הטלפון\"): on a 390×844 phone the pad takes 75% of the height, \"ביטול קו\" removes only the last line, the drawing survives turning the phone sideways, and the signature closes the note", async () => {
  const { sql } = app;
  const w = await job({ item: "PAD-34", due: "2026-12-01", centers: ["pack", "ship"] });
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 100, print: false });
  const [{ order_id }] = await sql`select order_id from work_orders where id = ${w.id}`;
  const note = await app.call(API, "createDelivery", { lines: [{ orderId: order_id, qty: 100 }] });
  await app.call(API, "issueDelivery", note.id);
  const { hashToken } = await app.load("/src/lib/mes/print-agent.ts");
  const token = [...crypto.getRandomValues(new Uint8Array(24))].map((b) => b.toString(16).padStart(2, "0")).join("");
  const plantId = (await sql`select plant_id from deliveries where id = ${note.id}`)[0].plant_id;
  await sql`insert into delivery_sign_links (id, plant_id, delivery_id, token_hash, expires_at, sent_to, created_by_name) values (${crypto.randomUUID()}, ${plantId}, ${note.id}, ${await hashToken(token)}, now() + interval '72 hours', '', 'בדיקה')`;

  const ctx = await phone({ viewport: { width: 390, height: 844 } });
  const tab = await ctx.newPage();
  await tab.goto(`${BASE}/s/${token}`, { waitUntil: "networkidle" });
  const padEl = tab.getByTestId("sign-pad");
  await padEl.waitFor();
  let pad = await padEl.boundingBox();
  assert.ok(pad.height >= 844 * 0.7, `the pad is 3/4 of the phone's height (${pad.height})`);
  assert.ok((await tab.evaluate(() => document.documentElement.scrollWidth)) <= 390, "nothing goes sideways");
  await padEl.scrollIntoViewIfNeeded();
  pad = await padEl.boundingBox();
  const draw = async (x0, y0, steps, dx, dy) => {
    await tab.mouse.move(pad.x + x0, pad.y + y0);
    await tab.mouse.down();
    for (let i = 1; i <= steps; i++) await tab.mouse.move(pad.x + x0 + i * dx, pad.y + y0 + (i % 4) * dy);
    await tab.mouse.up();
  };
  const inkAt = (x, y) => tab.evaluate(({ x, y }) => {
    const c = document.querySelector('[data-testid="sign-pad"]');
    const r = c.width / c.clientWidth;
    const [, , , a] = c.getContext("2d").getImageData(Math.round(x * r), Math.round(y * r), 1, 1).data;
    return a > 0;
  }, { x, y });
  await draw(40, 60, 24, 12, 16); // the signature
  await draw(40, 300, 24, 12, 0); // a second line, lower down
  assert.equal(await inkAt(40 + 12 * 12, 300), true, "the second line is drawn");
  await tab.getByRole("button", { name: "ביטול קו" }).click();
  assert.equal(await inkAt(40 + 12 * 12, 300), false, "undo removes the last line");
  assert.equal(await inkAt(40, 60), true, "and keeps the first");

  // לרוחב: המשטח עדיין 3/4 מהגובה (הקצר), בתוך רוחב המסך, והחתימה נשארת
  await tab.setViewportSize({ width: 844, height: 390 });
  await until(tab, async () => (await padEl.boundingBox()).height < 400, "the pad follows the turn");
  pad = await padEl.boundingBox();
  assert.ok(pad.height >= 390 * 0.7 && pad.width <= 844, `landscape: ${pad.width}×${pad.height}`);
  assert.equal(await inkAt(40, 60), true, "the drawing survives turning the phone");

  await tab.getByLabel("שם מלא").fill("נועה מהלקוח");
  await tab.getByRole("button", { name: "אישור", exact: true }).click();
  await tab.getByText("תודה, הקבלה נרשמה.").waitFor();
  const [row] = await sql`select status, pod_method, pod_signer from deliveries where id = ${note.id}`;
  assert.deepEqual([row.status, row.pod_method, row.pod_signer], ["shipped", "link", "נועה מהלקוח"]);
  await ctx.close();
});

test("the driver app's signing pad (public/driver-app/sign-pad.js, the owner 2.12: \"גם באפליקציית הנהג\"): 3/4 of the phone, undo one line, a name is required, and the PNG it hands to /api/driver/sign is cropped and at most 1000×500", async () => {
  const ctx = await phone({ viewport: { width: 390, height: 844 } });
  const tab = await ctx.newPage();
  await tab.setContent('<!doctype html><html dir="rtl"><body></body></html>');
  await tab.addScriptTag({ path: "public/driver-app/sign-pad.js" });
  await tab.evaluate(() => {
    window.GoldSignPad.open({ title: "חתימה על 2 תעודות · לקוח", sub: "M00001/26 · M00002/26", onDone: (png, name) => ((window.__done = { png, name }), true) });
  });
  const padEl = tab.getByTestId("sign-pad");
  const pad = await padEl.boundingBox();
  assert.ok(pad.height >= 844 * 0.7, `3/4 of the phone (${pad.height})`);
  const draw = async (x0, y0, dy) => {
    await tab.mouse.move(pad.x + x0, pad.y + y0);
    await tab.mouse.down();
    for (let i = 1; i <= 24; i++) await tab.mouse.move(pad.x + x0 + i * 12, pad.y + y0 + (i % 4) * dy);
    await tab.mouse.up();
  };
  await draw(30, 60, 16);
  await draw(30, 400, 0);
  await tab.getByRole("button", { name: "↶ ביטול קו" }).click();
  await tab.getByRole("button", { name: "אישור" }).click();
  await tab.getByText("כותבים את השם של מי שמקבל").waitFor();
  await tab.getByLabel("שם מלא של מי שמקבל").fill("משה מהלקוח");
  await tab.setViewportSize({ width: 844, height: 390 });
  await tab.waitForTimeout(100);
  assert.ok((await padEl.boundingBox()).height >= 390 * 0.7, "landscape: still 3/4 of the height");
  await tab.getByRole("button", { name: "אישור" }).click();
  await tab.waitForFunction(() => window.__done);
  const done = await tab.evaluate(() => window.__done);
  assert.equal(done.name, "משה מהלקוח");
  const size = await tab.evaluate(async (b64) => {
    const img = new Image();
    img.src = `data:image/png;base64,${b64}`;
    await img.decode();
    return { w: img.width, h: img.height };
  }, done.png);
  assert.ok(size.w <= 1000 && size.h <= 500, JSON.stringify(size));
  assert.ok(size.h < 200, `cropped to the first line only, the undone one is gone (${size.h})`);
  assert.equal(await tab.locator("#signPadDlg").count(), 0, "the pad closes after a confirmed signature");
  await ctx.close();
});

test("signing delivery notes by WhatsApp on the customer's phone (the owner 2.12: \"כשהלקוח פותח את דף החתימה הוא רואה את כל התעודות שלו. יש אפשרות לכמות חלקית\"): one link shows every open note, a partial quantity on one line, one 3/4 signature for both, and the POD is the WhatsApp one", async () => {
  const { sql } = app;
  const customer = `לקוח וואטסאפ ${Date.now() % 100000}`;
  const ids = [];
  for (const item of ["WA-A", "WA-B"]) {
    const w = await job({ item, due: "2026-12-01", centers: ["pack", "ship"] });
    await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 1000, print: false });
    const [{ order_id }] = await sql`select order_id from work_orders where id = ${w.id}`;
    const note = await app.call(API, "createDelivery", { lines: [{ orderId: order_id, qty: 1000 }] });
    await app.call(API, "issueDelivery", note.id);
    ids.push(note.id);
  }
  await sql`update deliveries set customer = ${customer} where id = any(${ids})`;
  const plantId = (await sql`select plant_id from deliveries where id = ${ids[0]}`)[0].plant_id;
  await sql`insert into customers (id, plant_id, name) values (${crypto.randomUUID()}, ${plantId}, ${customer}) on conflict do nothing`;
  await app.call(API, "waSignSettingsSave", { enabled: true, dryRun: true, linkHours: 72, batchMinutes: 10, quietFrom: "20:00", quietTo: "07:00", perSignerDay: 3 });
  await app.call(API, "waSignCustomerSave", { customer, on: true, when: "office", signers: [{ id: "", name: "דנה מהלקוח", role: "מחסן", phone: "050-000-0001" }] });
  const sent = await app.call(API, "waSignSend", { ids: [ids[0]], contacts: {}, resend: false });
  assert.equal(sent[0].sent.length, 1, JSON.stringify(sent));
  const [{ body }] = await sql`select j.body from wa_sign_links l join meal_wa_jobs j on j.id = l.wa_job_id where l.customer = ${customer} order by l.created_at desc limit 1`;
  const token = body.match(/\/w\/([A-Za-z0-9_-]{43})/)[1];

  const ctx = await phone({ viewport: { width: 390, height: 844 } });
  const tab = await ctx.newPage();
  await tab.goto(`${BASE}/w/${token}`, { waitUntil: "networkidle" });
  const list = tab.getByTestId("wa-notes");
  await list.waitFor();
  assert.equal(await list.getByRole("listitem").count(), 2, "the link shows both open notes, not only the one sent");
  for (const box of await list.getByRole("checkbox").all()) assert.equal(await box.isChecked(), true, "every open note starts ticked");
  assert.ok((await tab.evaluate(() => document.documentElement.scrollWidth)) <= 390, "nothing goes sideways");
  if (process.env.NOTE_SHOTS) await tab.screenshot({ path: `${process.env.NOTE_SHOTS}/wa-list.png` });

  // כמות חלקית בשורה של התעודה השנייה
  await list.getByRole("listitem").nth(1).getByRole("button", { name: "חתום" }).click();
  await tab.getByRole("button", { name: "קיבלתי כמות אחרת" }).click();
  await tab.getByLabel("כמות שהתקבלה").fill("800");
  await tab.getByRole("radio", { name: "חסר" }).click();
  await tab.getByText("התקבלו 800 מתוך 1,000 · חסר").waitFor();
  if (process.env.NOTE_SHOTS) await tab.screenshot({ path: `${process.env.NOTE_SHOTS}/wa-note.png` });
  await tab.getByRole("button", { name: "שמירה וחזרה לרשימה" }).click();
  await list.getByText("כמות חלקית").waitFor();

  await tab.getByRole("button", { name: "חתימה אחת על 2 תעודות" }).click();
  const padEl = tab.getByTestId("sign-pad");
  await padEl.waitFor();
  const pad = await padEl.boundingBox();
  assert.ok(pad.height >= 844 * 0.7, `the pad is 3/4 of the phone (${pad.height})`);
  await tab.mouse.move(pad.x + 40, pad.y + 60);
  await tab.mouse.down();
  for (let i = 1; i <= 24; i++) await tab.mouse.move(pad.x + 40 + i * 12, pad.y + 60 + (i % 4) * 16);
  await tab.mouse.up();
  assert.equal(await tab.getByLabel("שם מלא של מי שחותם").inputValue(), "דנה מהלקוח", "the signer's name comes from the link");
  if (process.env.NOTE_SHOTS) await tab.screenshot({ path: `${process.env.NOTE_SHOTS}/wa-pad.png` });
  await tab.getByRole("button", { name: "אישור", exact: true }).click();
  await tab.getByText("תודה, נרשמה קבלה של 2 תעודות").waitFor();
  if (process.env.NOTE_SHOTS) await tab.screenshot({ path: `${process.env.NOTE_SHOTS}/wa-done.png` });

  const rows = await sql`select id, status, pod_method, pod_signer, pod_gaps from deliveries where id = any(${ids}) order by id`;
  for (const r of rows) assert.deepEqual([r.status, r.pod_method, r.pod_signer], ["shipped", "whatsapp", "דנה מהלקוח"]);
  assert.equal(rows.filter((r) => r.pod_gaps.length === 1 && r.pod_gaps[0].received === 800).length, 1, "the partial quantity is the gap on one note");
  await ctx.close();
});

test("cartons with no pallet sign, and signing, in the same scan button (owner 16.11: \"לסרוק ארגזים ללא שילוט משטח לתעודת משלוח ... יסרוק את כל הקרטונים לתעודה אחת\"; \"באותו כפתור של סריקה קיים גם את האפשרות לחתימה (ומרוכזת)\"): a carton code goes to the cartons tab, a note QR to signing, the note leaves with the cartons and the pallet in waiting goes down", async () => {
  const { page, sql } = app;
  const n = Math.floor(Math.random() * 99999);
  const item = `CARTON-${n}`;
  const w = await job({ item, due: "2026-12-01", centers: ["pack", "ship"] });
  await app.call(API, "startSetup", { woId: w.id, machineId: await onlyMachine("pack") });
  await app.call(API, "startRun", w.id);
  await app.call("/src/lib/mes/box-api.ts", "createBoxLabels", { woId: w.id, totalQty: 300, unitsPerBox: 100, spool: false });
  const { destWoNo } = await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 300, print: false });
  const codes = (await sql`select code from box_labels where work_order_id = ${w.id} order by box_no`).map((r) => r.code);
  const [{ plant_id: plantId }] = await sql`select plant_id from work_orders where id = ${w.id}`;
  await sql`insert into pack_weights (plant_id, item_code, carton_kg, per_carton, gsm, set_by) values (${plantId}, ${item}, 4, 100, 0, 'בדיקה') on conflict do nothing`;
  // תעודה אחרת, לחתימה מלשונית החתימה
  const other = await job({ item: `SIGN-TAB-${n}`, due: "2026-12-01", centers: ["pack", "ship"] });
  await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: other.id, qty: 100, print: false });
  const [{ order_id: otherOrder }] = await sql`select order_id from work_orders where id = ${other.id}`;
  const note = await app.call(API, "createDelivery", { lines: [{ orderId: otherOrder, qty: 100 }] });
  await app.call(API, "issueDelivery", note.id);
  const [{ sign_code: signCode }] = await sql`select sign_code from deliveries where id = ${note.id}`;

  await page.setViewportSize({ width: 390, height: 844 });
  try {
    await page.goto(`${BASE}/ship-scan`, { waitUntil: "networkidle" });
    const tabs = page.getByRole("tablist", { name: "מה סורקים" });
    assert.deepEqual(await tabs.getByRole("tab").allInnerTexts(), ["משטחים", "קרטונים", "חתימה"]);
    const box = page.getByLabel("מספר משטח או פקע");
    const status = page.getByRole("status").first();
    // קוד של קרטון: הלשונית עוברת לקרטונים
    await box.fill(`קוד: ${codes[0]}`);
    await box.press("Enter");
    await until(page, async () => (await tabs.getByRole("tab", { name: "קרטונים" }).getAttribute("aria-selected")) === "true", "a carton code opens the cartons tab");
    await until(page, async () => /קרטון 1\/3 של פקע .* · 100 יח׳/.test(await status.innerText()), "the carton is in");
    await box.fill(codes[1]);
    await box.press("Enter");
    await page.getByRole("button", { name: "אשר והפק תעודה · 2 קרטונים" }).waitFor();
    // QR של תעודה: עוברים לחתימה, והתעודה ברשימה
    await box.fill(`https://gold-mes.vercel.app/n/${signCode}`);
    await box.press("Enter");
    await page.getByRole("region", { name: "התעודות לחתימה" }).waitFor();
    assert.equal(await tabs.getByRole("tab", { name: "חתימה" }).getAttribute("aria-selected"), "true");
    // חזרה לקרטונים: הטיוטה שם, והפקה
    await tabs.getByRole("tab", { name: "קרטונים" }).click();
    await page.getByRole("button", { name: "אשר והפק תעודה · 2 קרטונים" }).click();
    await page.getByText(/תעודה .+ הופקה/).waitFor();
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(width <= 390, `nothing goes sideways on the phone (${width})`);
    const [left] = await sql`select (qty + boxed_here)::int as n from work_orders where wo_no = ${destWoNo}`;
    assert.equal(left.n, 100, "the pallet in waiting has the third carton left");
    const [line] = await sql`select l.qty, l.cartons, l.pallets from delivery_lines l join deliveries d on d.id = l.delivery_id where l.item_code = ${item} and d.status = 'issued'`;
    assert.deepEqual([line.qty, line.cartons, line.pallets], [200, 2, 0]);
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("home shortcuts (owner 16.11: \"כל מנהל יוכל לבחור קיצורים לדף הבית. למנהל אדמיניסטרציה תוסיף במסך הראשי, פתיחת הזמנה, תעודות משלוח, חשבשבת, פתיחת פקע, שחרור, ארוחות ... סמל גדול וברור ... במקום הכי ברור ובולט באתר\"): six big tiles above the counters on «היום», remove, add and drag to reorder, saved for the user, a tile opens its screen, the phone shows only the daily ones", async () => {
  const { page, sql } = app;
  await app.call(API, "resetShortcuts");
  const clearCache = () => page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith("gf-last:shortcuts:")).forEach((k) => localStorage.removeItem(k)));
  await clearCache();
  const region = page.getByRole("region", { name: "הקיצורים שלי" });
  const tiles = () => region.getByRole("link").allInnerTexts();
  try {
    await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
    await region.waitFor();
    assert.deepEqual(await tiles(), ["פתיחת הזמנה", "תעודות משלוח", "חשבשבת", "פתיחת פקע", "שחרור", "ארוחות"]);
    // הבולט בדף: מעל פס המונים, אריח גדול עם סמל גדול, ששת האריחים בשורה אחת במחשב
    const counters = await page.getByLabel("מדדי רצפה").boundingBox();
    const box = await region.boundingBox();
    assert.ok(box.y + box.height <= counters.y, "the tiles sit above the counters row");
    const first = region.getByRole("link").first();
    const icon = await first.locator("svg").boundingBox();
    assert.ok(icon.width >= 36, `a big icon (${icon.width}px)`);
    const tops = await region.getByRole("link").evaluateAll((els) => els.map((e) => Math.round(e.getBoundingClientRect().top)));
    assert.equal(new Set(tops).size, 1, "one row on a computer");

    // עריכה: הסרה, הוספה וגרירה
    await region.getByRole("button", { name: "עריכת קיצורים" }).click();
    const dialog = page.getByRole("dialog", { name: "עריכת קיצורים" });
    await dialog.getByRole("button", { name: "הסרה: ארוחות" }).click();
    await dialog.getByRole("button", { name: "הוספה: שאילתא" }).click();
    const grip = await dialog.getByRole("button", { name: "גרירה: חשבשבת" }).boundingBox();
    const target = await dialog.getByRole("button", { name: "גרירה: פתיחת הזמנה" }).boundingBox();
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(target.x + target.width / 2, target.y + target.height / 2, { steps: 8 });
    await page.mouse.up();
    assert.deepEqual(
      await dialog.getByRole("list", { name: "קיצורים בדף הבית" }).getByRole("listitem").allInnerTexts(),
      ["חשבשבת", "פתיחת הזמנה", "תעודות משלוח", "פתיחת פקע", "שחרור", "שאילתא"],
    );
    await dialog.getByRole("button", { name: "שמירה" }).click();
    await dialog.waitFor({ state: "detached" });
    const order = ["חשבשבת", "פתיחת הזמנה", "תעודות משלוח", "פתיחת פקע", "שחרור", "שאילתא"];
    assert.deepEqual(await tiles(), order);
    const [row] = await sql`select ids from home_shortcuts where ids->>0 = 'hash' and ids->>5 = 'lookup'`;
    assert.ok(row, "saved in the database");

    // נשמר למשתמש: גם בלי ההעתקה בדפדפן
    await clearCache();
    await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
    await until(page, async () => JSON.stringify(await tiles()) === JSON.stringify(order), "the saved order comes back from the server");

    // אריח פותח את המסך שלו
    await region.getByRole("link", { name: "חשבשבת" }).click();
    await page.waitForURL(/\/hash/);

    // טלפון: רק מסכי היום־יום (פתיחת הזמנה, פתיחת פקע, שחרור — במחשב), בלי גלילה הצידה
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(`${BASE}/floor`, { waitUntil: "networkidle" });
    await region.waitFor();
    assert.deepEqual(await tiles(), ["חשבשבת", "תעודות משלוח", "שאילתא"]);
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(width <= 390, `nothing goes sideways on the phone (${width})`);
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
    await app.call(API, "resetShortcuts");
    await clearCache();
  }
});

test("scan and sign are one button, first on the phone home screen for whoever may sign (owner 16.11: 'שני אלה גם ככה נמצאים באותו מסך, אפשר לצמצם לאחד')", async () => {
  const ctx = await phone();
  const tab = await ctx.newPage();
  await tab.goto(`${BASE}/`, { waitUntil: "networkidle" });
  const main = tab;
  const tile = main.getByRole("link", { name: /סריקה וחתימה/ }).first();
  await tile.waitFor();
  // ראשון: מעל "ייצור" ו"ניהול"
  const top = await tile.boundingBox();
  const production = await main.getByRole("link", { name: /ייצור|רצפת/ }).first().boundingBox();
  assert.ok(top && production && top.y < production.y, "the scan-and-sign button is above the production tile");
  assert.equal(await main.getByRole("link", { name: "חתימה על תעודות" }).count(), 0, "no separate signing shortcut");
  await tile.click();
  await tab.waitForURL(/\/ship-scan/);
  await tab.getByRole("tab", { name: /חתימה/ }).waitFor();
  await ctx.close();
});

test("job instructions on a phone (owner 16.11: \"זה צריך לעבוד מצוין בכל המכשירים - טאבלט - טלפון - מחשב\", sketch ב׳): the station's tab is open and marked, the tabs scroll inside the window, nothing on the page goes sideways, the values read without opening a form", async () => {
  const { page, sql } = app;
  const w = await job({ item: "INSTR-PHONE", due: "2026-12-01", centers: ["prepress", "print", "die", "glue", "pack"], dot: "DOT 4455" });
  await sql`update orders o set center_traits = ${JSON.stringify({ print: { face: "4 + 1", pantones: "186 C, 485 C", varnish: "לכה מים", note: "לשים לב לרישום בכיתוב הקטן" } })} from work_orders x where x.id = ${w.id} and o.id = x.order_id`;
  await sql`update route_steps set status = case center_id when 'prepress' then 'done' when 'print' then 'active' else status end where work_order_id = ${w.id}`;
  for (const size of [{ width: 390, height: 844 }, { width: 820, height: 1180 }]) {
    await page.setViewportSize(size);
    try {
      await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "הוראות לפקע" }).click();
      const tabs = page.getByRole("tablist", { name: "שלבי הפקע" });
      await tabs.waitFor();
      const print = tabs.getByRole("tab", { name: /הדפסה/ });
      assert.equal(await print.getAttribute("aria-selected"), "true", `the station's tab (${size.width})`);
      assert.match(await print.innerText(), /התחנה שלך/);
      const panel = page.getByRole("region", { name: "הדפסה", exact: true });
      await panel.getByText("לשים לב לרישום בכיתוב הקטן").waitFor();
      await panel.locator("dd", { hasText: "4 + 1" }).waitFor();
      assert.equal(await panel.getByRole("textbox").count(), 0, "reading, not a form");
      const width = await page.evaluate(() => document.documentElement.scrollWidth);
      assert.ok(width <= size.width, `nothing goes sideways (${width} on ${size.width})`);
      const box = await tabs.boundingBox();
      assert.ok(box.x >= 0 && box.x + box.width <= size.width + 1, "the tabs stay inside the screen");
      if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/job-instructions-${size.width}.png` });
    } finally {
      await page.setViewportSize({ width: 1400, height: 900 });
    }
  }
});

test("job route in the lookup (owner 16.11, sketch 3: \"סכימה ציורית עם התפלגות ... מבתיחת ההזמנה עד חתימה על תעודת משלוח\", \"כתרשים זרימה\", \"מסך הטלפון\", \"איחודים\", \"כניסה לשאילתא של בן תכניס לפקע הראשית קודם\", \"להדפיס שילוט משאילתא\"): searching a sub-job opens the main job with the sub-job marked; order → job → stations → branches; the signed branch shows its note and signer; a sign prints from the branch; on a phone nothing goes sideways; a combination child shows both orders converging", async () => {
  const { page, sql } = app;
  const w = await job({ item: "FLOW-E2E", due: "2026-12-01", centers: ["glue", "pack"] });
  const subs = [];
  for (let i = 0; i < 3; i++) subs.push((await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 300, print: false })).destWoNo);
  const [{ id: firstId, plant_id: plantId }] = await sql`select id, plant_id from work_orders where wo_no = ${subs[0]}`;
  const [{ order_id: orderId }] = await sql`select order_id from work_orders where id = ${w.id}`;
  const noteId = `dn-${Date.now()}`;
  await sql`insert into deliveries (id, plant_id, doc_no, customer, status, issued_at, issued_by_name, pod_signed_at, pod_signer, pod_method) values (${noteId}, ${plantId}, '26/M00888', 'לקוח דפדפן', 'shipped', now(), 'אסנת', now(), 'משה כהן', 'qr')`;
  await sql`insert into delivery_pallets (delivery_id, wo_id, plant_id, wo_no, order_id, qty) values (${noteId}, ${firstId}, ${plantId}, ${subs[0]}, ${orderId}, 300)`;

  // חיפוש הבן: נפתח הכרטיס של הראשית, והבן מסומן במסלול
  await page.goto(`${BASE}/lookup?q=${encodeURIComponent(subs[1])}`, { waitUntil: "networkidle" });
  const flow = page.getByRole("region", { name: "מסלול הפקע" });
  await flow.waitFor({ timeout: 60_000 });
  await page.getByRole("heading", { name: new RegExp(`${w.jobNo}$`) }).first().waitFor();
  assert.match(page.url(), new RegExp(`wo=${w.id}`), "the main job's card");
  const nodes = await flow.locator("[data-flow-node]").allInnerTexts();
  assert.match(nodes[0], /הזמנה/, "starts at the order");
  assert.ok(nodes.some((t) => new RegExp(`פקע ${w.jobNo}`).test(t)), "then the job");
  assert.ok(nodes.some((t) => /הדבקה/.test(t)), "then the stations up to the split");
  assert.ok(!nodes.some((t) => /ממתין למשלוח/.test(t)), "the main job stops at the split; the branches carry on");
  assert.match(await flow.getByRole("article").first().innerText(), /\d{2}\.\d{2} \d{2}:\d{2}/, "dates are shown");
  const signed = flow.getByRole("article", { name: subs[0] });
  assert.match(await signed.innerText(), /M00888\/26[\s\S]*נחתמה ע״י משה כהן/);
  const focused = flow.locator("[data-flow-focus]");
  assert.match(await focused.innerText(), new RegExp(`כולל ${subs[1].replace("/", "\/")} שחיפשת`), "the searched sub-job is marked in its group");
  // שלט מהענף
  await signed.getByRole("button", { name: `הדפסת שלט ${subs[0]}` }).click();
  const signDlg = page.getByRole("dialog", { name: "הדפסת שלט" });
  await signDlg.waitFor();
  await signDlg.getByRole("button", { name: "סגור", exact: true }).click();
  await signDlg.waitFor({ state: "detached" });

  // טלפון: הכל בטור, בלי גלילה הצידה
  await page.setViewportSize({ width: 390, height: 844 });
  try {
    await page.goto(`${BASE}/lookup?wo=${w.id}&focus=${subs[2] ? (await sql`select id from work_orders where wo_no = ${subs[2]}`)[0].id : ""}`, { waitUntil: "networkidle" });
    await flow.waitFor();
    const width = await page.evaluate(() => document.documentElement.scrollWidth);
    assert.ok(width <= 390, `nothing goes sideways on the phone (${width})`);
    if (process.env.E2E_SHOTS) await flow.screenshot({ path: `${process.env.E2E_SHOTS}/job-flow-390.png` });
  } finally {
    await page.setViewportSize({ width: 1400, height: 900 });
  }
  // פתיחה ישירה של הפקע (בלי בן שחיפשו): הכרטיס כמו שהיה — בגובה המסך (בעלים 2.11); "מסלול הפקע" פותח את התרשים בחלון
  const showFlow = page.getByRole("button", { name: "מסלול הפקע", exact: true });
  await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
  await showFlow.waitFor();
  assert.equal(await flow.count(), 0, "not on the card at rest");
  await showFlow.click();
  await flow.locator("[data-flow-node]").first().waitFor();
  assert.match(await flow.getByLabel("המסלול בקצרה").innerText(), /הזמנה[\s\S]*פקע[\s\S]*3 משטחים[\s\S]*1 נחתמו/);
  if (process.env.E2E_SHOTS) await flow.screenshot({ path: `${process.env.E2E_SHOTS}/job-flow-1400.png` });
  await flow.getByRole("button", { name: "סגור", exact: true }).click();
  await flow.waitFor({ state: "detached" });

  // איחוד: שתי הזמנות מתכנסות, התחנות של האיחוד משותפות
  const order = async (itemCode, qty) => {
    const jobNo = String(640000 + Math.floor(Math.random() * 99999));
    return (await app.call(API, "createOrder", { jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח איחוד", itemCode, description: itemCode, qty, gross: qty, dueDate: "2026-12-01" })).id;
  };
  const a = await order(`FA-${Date.now()}`, 1000);
  const b = await order(`FB-${Date.now()}`, 500);
  const combo = await app.call(API, "mergeOrders", { name: "איחוד בדיקה", parts: [{ orderId: a, qty: 1000, ups: 2 }, { orderId: b, qty: 500, ups: 1 }] });
  await app.call(API, "saveRoute", { woId: combo.id, centers: ["print", "die", "glue"] });
  await app.call(API, "releaseWork", [combo.id]);
  const [{ child_wo_id: child }] = await sql`select child_wo_id from wo_parts where parent_wo_id = ${combo.id} and order_id = ${a}`;
  await page.goto(`${BASE}/lookup?wo=${child}`, { waitUntil: "networkidle" });
  await showFlow.click();
  await flow.locator("[data-flow-node]").first().waitFor();
  const comboNodes = await flow.locator("[data-flow-node]").allInnerTexts();
  assert.equal(comboNodes.filter((t) => /הזמנה/.test(t)).length, 2, "both orders");
  assert.ok(comboNodes.some((t) => /איחוד/.test(t) && /שלך/.test(t)), "the combination, this job marked");
  assert.ok(comboNodes.some((t) => /הדפסה/.test(t) && /משותף/.test(t)), "its stations are shared");
  if (process.env.E2E_SHOTS) await flow.screenshot({ path: `${process.env.E2E_SHOTS}/job-flow-combo.png` });
});

test("where everything is now (the owner 7.12, 1003353: \"זו אותה פקע. אני רוצה לראות איפה הכל עכשיו\"): the parent, /1 and /1/1 all show the one live piece at the top, the finished ones in one line, one status line; on a phone the details fold", async () => {
  const { page, sql } = app;
  const w = await job({ item: "WHERE-E2E", due: "2026-12-20", centers: ["print", "lam", "glue"] });
  const startAt = async (woId, center) => {
    const [{ plant_id: plantId }] = await sql`select plant_id from work_orders where id = ${woId}`;
    const [machine] = await sql`select id from machines where plant_id = ${plantId} and center_id = ${center} limit 1`;
    await sql`delete from runs where machine_id = ${machine.id} and phase in ('setup', 'run')`;
    await app.call(API, "startSetup", { woId, machineId: machine.id });
    await app.call(API, "startRun", woId);
  };
  await startAt(w.id, "print");
  const sub = (await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 1000, print: false })).destWoNo;
  const [{ id: subId }] = await sql`select id from work_orders where wo_no = ${sub}`;
  await startAt(subId, "lam");
  const grand = (await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: subId, qty: 1000, print: false })).destWoNo;
  const [{ id: grandId }] = await sql`select id from work_orders where wo_no = ${grand}`;

  const block = page.locator("[data-where-now]");
  const card = page.locator('section[aria-label^="כרטיס פקע"]');
  for (const size of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
  ]) {
    await page.setViewportSize(size);
    try {
      for (const id of [w.id, subId, grandId]) {
        await page.goto(`${BASE}/lookup?wo=${id}`, { waitUntil: "networkidle" });
        await block.waitFor({ timeout: 60_000 });
        const pieces = block.locator("[data-piece]");
        assert.deepEqual(await pieces.evaluateAll((xs) => xs.map((x) => x.getAttribute("data-piece"))), [grand], `${size.width}: one live piece from ${id}`);
        assert.match(await pieces.first().innerText(), /הדבקה[\s\S]*1,000 יח׳/, "its station, qty and unit");
        assert.match(await block.locator("[data-where-done]").innerText(), new RegExp(`הסתיימו: ${w.jobNo} · ${sub.replace("/", "\\/")}`), "the finished ones fold into one line");
        assert.match(await block.locator("[data-where-totals]").innerText(), /הוזמן 1,000[\s\S]*בתחנות 1,000 יח׳[\s\S]*ממתין למשלוח 0[\s\S]*נמסר 0/);
        const status = await card.locator("[data-status-line]").innerText();
        assert.match(status, id === grandId ? /^פקע משטח · ברצפה$/ : new RegExp(`· עכשיו: ${grand.replace(/\//g, "\\/")} · הדבקה$`), `one status line: ${status}`);
        const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        assert.ok(sideways <= 0, `nothing goes sideways (${sideways})`);
        if (size.width === 390) {
          assert.equal(await card.locator("table").count(), 0, "on a phone the details are folded");
          await card.locator("[data-details-toggle]").click();
          await card.locator("table").waitFor();
        } else {
          assert.equal(await card.locator("[data-details-toggle]").count(), 0, "on a computer nothing is folded");
          await card.locator("table").waitFor();
        }
        if (process.env.E2E_SHOTS) await page.screenshot({ path: `${process.env.E2E_SHOTS}/where-now-${size.width}-${id === w.id ? "parent" : id === subId ? "sub" : "grand"}.png` });
      }
      // מה"איפה הכל עכשיו" של האב — ישר לחלק החי
      await page.goto(`${BASE}/lookup?wo=${w.id}`, { waitUntil: "networkidle" });
      await block.getByRole("button", { name: grand }).click();
      await page.waitForURL(new RegExp(`wo=${grandId}`));
    } finally {
      await page.setViewportSize({ width: 1400, height: 900 });
    }
  }
});

test("movements on a phone (owner 17.11, 1003463: \"ככה זה נראה לי בסלולרי. לא ניתן לראות את התנועות\"): on a real phone profile a card with long unbroken values never makes the page wider than the screen, so the phone doesn't zoom out and the movements window covers the whole screen", async () => {
  const { sql } = app;
  const { devices } = await import("playwright");
  const long = "ISC00700011-PACKFORKEY9-LAMINATIONGLOSSYONESIDEHALFSHEET-7103616";
  const jobNo = String(1003000 + Math.floor(Math.random() * 900));
  const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo: `PO263049-${long}`, customer: "לקוח ג בע\"מ", itemCode: long, description: `ישקר ${long}`, qty: 2600, gross: 2600, dueDate: "2026-12-13" });
  await sql`update orders set lot = ${long} where id = ${orderId}`;
  const { id } = await app.call(API, "advanceOrder", { orderId, qty: 2600, gross: 2600 });
  await app.call(API, "saveRoute", { woId: id, centers: ["ship"] });
  await app.call(API, "releaseWork", [id]);
  const ctx = await app.page.context().browser().newContext({ ...devices["Galaxy S9+"], locale: "he-IL", timezoneId: "Asia/Jerusalem" });
  try {
    const phone = await ctx.newPage();
    await phone.goto(`${BASE}/lookup?wo=${id}`, { waitUntil: "networkidle", timeout: 120_000 });
    const moves = phone.getByRole("button", { name: /תנועות/ }).first();
    await moves.waitFor({ timeout: 60_000 });
    const wide = await phone.evaluate(() => [document.documentElement.scrollWidth, Math.round(visualViewport.width)]);
    assert.ok(wide[0] <= wide[1], `the page is not wider than the screen (${wide[0]} on ${wide[1]})`);
    await moves.tap();
    const dlg = phone.getByRole("dialog", { name: new RegExp(`תנועות פקע ${jobNo}`) });
    await dlg.waitFor();
    const box = await phone.evaluate(() => {
      const r = document.querySelector('[role="dialog"]').getBoundingClientRect();
      const o = document.querySelector('[role="dialog"]').parentElement.getBoundingClientRect();
      return { dlg: [r.left, r.right], over: [o.left, o.right], w: visualViewport.width };
    });
    assert.ok(box.over[0] >= 0 && box.over[1] >= box.w - 1, `the dark layer covers the screen: ${JSON.stringify(box)}`);
    assert.ok(box.dlg[0] >= 0 && box.dlg[1] <= box.w, `the window is whole on the screen: ${JSON.stringify(box)}`);
  } finally {
    await ctx.close();
  }
});

test("a worker at waiting-for-shipment (owner 17.11, Moti: \"בתפריט של מוטי אין חתימה על תעודות צריך להיות לו חתימה מרוכזת וכל האפשרויות\"): his home shows 'סריקה וחתימה', the scan button has pallets, cartons and signing; a worker at another station has no signing", async () => {
  const { page, sql } = app;
  const ship = await onlyMachine("ship");
  const pack = await onlyMachine("pack");
  await sql`update members set role = 'operator' where user_id = 'dev-user'`;
  await sql`insert into machine_grants (user_id, machine_id) values ('dev-user', ${ship}) on conflict do nothing`;
  try {
    await page.goto(`${BASE}/centers`, { waitUntil: "networkidle" });
    await page.getByRole("link", { name: /סריקה וחתימה/ }).waitFor();
    await page.goto(`${BASE}/ship-scan`, { waitUntil: "networkidle" });
    const tabs = page.getByRole("tablist", { name: "מה סורקים" }).getByRole("tab");
    await tabs.first().waitFor();
    assert.deepEqual((await tabs.allInnerTexts()).map((s) => s.trim()), ["משטחים", "קרטונים", "חתימה"]);
    await page.getByRole("tab", { name: "חתימה" }).click();
    await page.getByPlaceholder(/מספר תעודה|M00/).first().waitFor();
    // עובד בתחנה אחרת: סריקה לא, חתימה לא
    await sql`delete from machine_grants where user_id = 'dev-user' and machine_id = ${ship}`;
    await sql`insert into machine_grants (user_id, machine_id) values ('dev-user', ${pack}) on conflict do nothing`;
    await page.goto(`${BASE}/centers`, { waitUntil: "networkidle" });
    await page.getByText(/אריזה/).first().waitFor();
    assert.equal(await page.getByRole("link", { name: /סריקה וחתימה|סריקת משטחים/ }).count(), 0);
  } finally {
    await sql`update members set role = 'manager' where user_id = 'dev-user'`;
    await sql`delete from machine_grants where user_id = 'dev-user' and machine_id in (${ship}, ${pack})`;
  }
});

test("packing has no READY: 'משטח חדש' opens the pallet form and the work starts by itself (owner 17.11: \"באריזה אין מכונות - לא צריך SETUP וכו - רק דיווחים\"); waiting to ship has no READY, no scrap and no 'למחסן', only a new pallet (190397C/3)", async () => {
  const { page, sql } = app;
  await freeStation("pack");
  const w = await job({ item: "PACK-ONLY", due: "2026-12-01", centers: ["pack"] });
  await page.goto(`${BASE}/station/${w.id}`, { waitUntil: "networkidle" });
  await page.getByText("באריזה אין SETUP: מדווחים ישר", { exact: false }).waitFor();
  assert.equal(await page.getByRole("button", { name: "READY" }).count(), 0, "no READY at packing");
  await page.getByRole("button", { name: "משטח חדש" }).first().click();
  const title = page.getByRole("heading", { name: "יצירת משטח" });
  await title.waitFor();
  assert.equal(await page.getByRole("dialog", { name: "ממתי בעבודה" }).count(), 0, "no 'since when' question");
  const runs = await sql`select phase from runs where work_order_id = ${w.id}`;
  assert.deepEqual(runs.map((r) => r.phase), ["run"], "the report opened the work, straight in the run");
  await page.getByRole("button", { name: "סגירה" }).first().click();
  await title.waitFor({ state: "detached" });

  // a pallet of it waits to ship: nothing to start or close there
  const sub = await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: w.id, qty: 400, print: false });
  const subId = (await sql`select id from work_orders where wo_no = ${sub.destWoNo}`)[0].id;
  await page.goto(`${BASE}/station/${subId}`, { waitUntil: "networkidle" });
  await page.getByText("בממתין למשלוח לא עובדים על הפקע", { exact: false }).waitFor();
  assert.equal(await page.getByRole("button", { name: "READY" }).count(), 0, "no READY at waiting to ship");
  assert.equal(await page.getByRole("button", { name: /דיווח פחת/ }).count(), 0, "no scrap");
  assert.equal(await page.getByRole("button", { name: /^למחסן|קידום יתרה/ }).count(), 0, "no 'to the warehouse'");
  const pallet = page.getByRole("button", { name: "משטח חדש" }).first();
  assert.equal(await pallet.isDisabled(), false, "a new pallet still can be made");
  await pallet.click();
  await title.waitFor();
  await page.getByRole("button", { name: "סגירה" }).first().click();
  assert.equal((await sql`select count(*)::int as n from runs where work_order_id = ${subId}`)[0].n, 0, "nothing opened at waiting to ship");
});

/** a stand-in for MapLibre (no CDN in the tests): the container gets the library's class and stylesheet rule, pins go in its canvas container */
const FAKE_MAPLIBRE = `window.maplibregl = {
  Map: class { constructor(o) { this.c = o.container; this.c.classList.add("maplibregl-map"); this.k = document.createElement("div"); this.k.className = "maplibregl-canvas-container"; this.c.appendChild(this.k); }
    on() {} resize() {} fitBounds() {} remove() { this.k.remove(); } },
  Marker: class { constructor(o) { this.el = o.element; this.el.style.position = "absolute"; this.el.style.left = "40%"; this.el.style.top = "40%"; }
    setLngLat() { return this; } addTo(m) { m.k.appendChild(this.el); return this; } remove() { this.el.remove(); } },
};`;

test("owner tab on a phone (the owner 3.12: an empty white box, no truck and no route): the map box has its height and its pins show, today's route and every truck's last position are listed, and a map that does not load says so", async () => {
  const { page, sql } = app;
  const [{ plant_id: plantId, user_id: owner }] = await sql`select plant_id, user_id from members order by created_at limit 1`;
  await sql`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) values (${plantId}, 'new_app', true, 'בדיקה') on conflict (plant_id, module_id) do update set enabled = true`;
  const t1 = crypto.randomUUID();
  const t2 = crypto.randomUUID();
  await sql`insert into driver_devices (id, plant_id, name, created_by, kind) values (${t1}, ${plantId}, 'משאית מפה 1', ${owner}, 'vehicle'), (${t2}, ${plantId}, 'משאית מפה 2', ${owner}, 'vehicle')`;
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());
  const stop = (key, customer) => ({ key, noteIds: [key], docNos: [], customer, address: "רחוב 1", lat: 32.0, lng: 34.8, hours: "", windows: null, minutes: 20, warnings: [], blocked: false, skipped: false, eta: "", margin: null, estimated: false, pallets: 1, learned: false });
  await sql`insert into truck_day_plans (plant_id, device_id, day, status, stops, driver_name, depart_minute) values (${plantId}, ${t1}, ${today}::date, 'approved', ${JSON.stringify([stop("m-a", "לקוח מפה א"), stop("m-b", "לקוח מפה ב")])}::jsonb, 'נהג מפה', 450)`;
  await sql`insert into truck_points (device_id, plant_id, at, lat, lng) values (${t1}, ${plantId}, now() - interval '2 days', 32.0, 34.8)`;
  const lib = (route) => (route.request().url().endsWith(".css") ? route.fulfill({ status: 200, contentType: "text/css", body: ".maplibregl-map{position:relative;overflow:hidden}" }) : route.fulfill({ status: 200, contentType: "application/javascript", body: FAKE_MAPLIBRE }));
  const hang = () => undefined;
  await page.context().route(/maplibre-gl@/, lib);
  await page.setViewportSize({ width: 390, height: 844 });
  try {
    await page.goto(`${BASE}/m?as=owner`, { waitUntil: "domcontentloaded" });
    const todayPlan = page.getByTestId("today-plan");
    await todayPlan.getByText("לקוח מפה ב").waitFor({ timeout: 60_000 });
    assert.match(await todayPlan.innerText(), /נהג מפה[\s\S]*יציאה 07:30[\s\S]*לקוח מפה א[\s\S]*ממתין/, "truck, driver, departure and the stops in order with their status");
    const positions = page.getByTestId("positions");
    assert.match(await positions.innerText(), /משאית מפה 1[\s\S]*מיקום ישן/, "the stale position is listed");
    assert.match(await positions.innerText(), /משאית מפה 2[\s\S]*אין מיקום/, "a truck with no point is listed as no location");
    const map = page.getByTestId("owner-map");
    await map.locator(".maplibregl-map").waitFor({ state: "attached" });
    await map.scrollIntoViewIfNeeded();
    // the root cause: the library's `.maplibregl-map { position: relative }` beat the container's `absolute inset-0`, 0 px high, every pin clipped
    const seen = await map.evaluate((box) => {
      const inner = box.querySelector(".maplibregl-map");
      const pin = [...box.querySelectorAll(".maplibregl-canvas-container > div")].find((e) => e.textContent.includes("משאית מפה 1"));
      if (!inner || !pin) return { h: inner?.getBoundingClientRect().height ?? -1, visible: false };
      const r = pin.getBoundingClientRect();
      const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return { h: inner.getBoundingClientRect().height, visible: Boolean(top && pin.contains(top)) };
    });
    assert.ok(seen.h > 200, `the map fills its box (${seen.h} px)`);
    assert.equal(seen.visible, true, "the truck's pin is on the screen, not clipped");
    assert.match(await map.innerText(), /טוען מפה/, "until the map's first full draw the box says it is loading, never blank");
    // the library never answers (a WebView on a slow line): the message, and the lists stay
    await page.context().unroute(/maplibre-gl@/, lib);
    await page.context().route(/maplibre-gl@/, hang);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.getByTestId("owner-map-failed").waitFor({ timeout: 40_000 });
    assert.match(await page.getByTestId("positions").innerText(), /משאית מפה 1/);
  } finally {
    await page.context().unroute(/maplibre-gl@/, lib).catch(() => undefined);
    await page.context().unroute(/maplibre-gl@/, hang).catch(() => undefined);
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("phone /m for a dispatcher + warehouse user at 390px (the owner 7.12: the loading button did nothing): the gold 'load a truck' button opens the truck choice and then the scan, the missing list is one line per customer with a count, and the dispatcher tab shows the trucks' locations with the last-known time and the GPS note", async () => {
  const { page, sql } = app;
  const [{ plant_id: plantId, roles: before }] = await sql`select plant_id, roles from members where user_id = 'dev-user'`;
  await sql`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) values (${plantId}, 'new_app', true, 'test') on conflict (plant_id, module_id) do update set enabled = true`;
  await sql`update members set roles = 'production' where user_id = 'dev-user'`;
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem" }).format(new Date());
  const [t1, t2] = [crypto.randomUUID(), crypto.randomUUID()];
  await sql`insert into driver_devices (id, plant_id, name, created_by, kind) values (${t1}, ${plantId}, 'משאית מוטי', 'dev-user', 'vehicle'), (${t2}, ${plantId}, 'דוקאטו', 'dev-user', 'vehicle')`;
  await sql`insert into truck_points (device_id, plant_id, at, lat, lng) values (${t1}, ${plantId}, now() - interval '3 minutes', 32.0, 34.8)`;
  const w = await job({ item: `LD-${Math.floor(Math.random() * 99999)}`, due: day, centers: ["pack", "ship"] });
  const [{ order_id: orderId }] = await sql`select order_id from work_orders where id = ${w.id}`;
  await sql`update orders set customer = 'CUSTOMER TEXTILE SHAMAL EL SAEED EGYPT' where id = ${orderId}`;
  const stop = { key: `order:${orderId}`, noteIds: [`order:${orderId}`], docNos: [], customer: "CUSTOMER TEXTILE SHAMAL EL SAEED EGYPT", address: "חולון", lat: 32.01, lng: 34.78, hours: "", windows: null, minutes: 20, warnings: [], blocked: false, skipped: false, eta: new Date().toISOString(), margin: null, estimated: false, pallets: 12, learned: false };
  await sql`insert into truck_day_plans (plant_id, device_id, day, status, stops, driver_name, depart_minute, received_at) values (${plantId}, ${t1}, ${day}::date, 'approved', ${JSON.stringify([stop])}::jsonb, 'מוטי', 700, now())`;
  // the 12 planned pallets of the job, none scanned yet
  await sql`insert into truck_planned_jobs (plant_id, day, order_id, device_id, plan_pallets) values (${plantId}, ${day}::date, ${orderId}, ${t1}, 12)`;
  await page.setViewportSize({ width: 390, height: 844 });
  const noSideways = async (where) => assert.ok((await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)) <= 0, `no sideways scroll at 390px ${where}`);
  try {
    await page.goto(`${BASE}/m/warehouse`, { waitUntil: "networkidle" });
    const go = page.getByTestId("load-truck");
    await go.waitFor();
    assert.equal(await go.evaluate((el) => el.tagName), "BUTTON", "the gold tile is a button, not a span with no handler");
    await go.click();
    const choice = page.getByRole("group", { name: "באיזו משאית מעמיסים?" });
    await choice.waitFor();
    await choice.getByRole("button", { name: /משאית מוטי/ }).click();
    await page.waitForURL(/truck=/);
    await page.getByLabel("מספר משטח").waitFor();
    await noSideways("on the truck's scan");
    await page.getByRole("button", { name: /כל המשאיות/ }).click();
    const short = page.getByTestId("short-list").first();
    await short.waitFor();
    const lines = (await short.innerText()).split("\n").map((x) => x.trim()).filter(Boolean);
    assert.deepEqual(lines, ["חסרים:", "CUSTOMER TEXTILE SHAMAL EL SAEED EGYPT · 12"], "one line per customer with the count of what is missing");
    await noSideways("on the truck list");
    await page.goto(`${BASE}/m?as=dispatcher`, { waitUntil: "networkidle" });
    const where = page.getByTestId("truck-locations");
    await where.waitFor();
    await where.getByTestId("positions").getByText("משאית מוטי").waitFor();
    assert.match(await where.getByTestId("positions").innerText(), /דוקאטו[\s\S]*/, "the truck with no point is listed too");
    assert.match(await where.innerText(), /לא הוכחת מסירה/, "GPS is not proof of delivery");
    await noSideways("on the dispatcher tab");
  } finally {
    await sql`update members set roles = ${before} where user_id = 'dev-user'`;
    await page.setViewportSize({ width: 1400, height: 900 });
  }
});

test("nothing widens the page at 1400 (QA 13.12: an /approvals card 2,713px wide, a /quote row 198px off the screen): a mail with long unbroken text and a quote with a long item and description stay inside the page", async () => {
  const { page, sql } = app;
  const w = await job({ item: "WIDE-1", due: "2026-12-01", centers: ["print", "pack"] });
  const plantId = (await sql`select plant_id from work_orders where id = ${w.id}`)[0].plant_id;
  await sql`update members set can_approve_mail = true where plant_id = ${plantId}`;
  const owner = (await sql`select user_id from members where plant_id = ${plantId} order by user_id limit 1`)[0].user_id;
  const boxId = `e2e-box-${plantId}`;
  await sql`insert into mailboxes (id, plant_id, user_id, address) values (${boxId}, ${plantId}, ${owner}, ${`inbox-${Date.now()}@client.test`}) on conflict do nothing`;
  await sql`update mail_proposals set status = 'rejected' where plant_id = ${plantId} and status in ('pending', 'blocked')`;
  const long = `PO_${"X".repeat(40)}_${"https://files.client.test/attachments/2026/12/order-660409-".repeat(5)}final.pdf`;
  const mid = crypto.randomUUID();
  await sql`insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state)
            values (${mid}, ${plantId}, ${boxId}, ${`e2e-${mid}`}, ${`e2e-${mid}`}, ${`buyer.${"a".repeat(60)}@client.test`}, ${long}, ${`${long}\n${long}`}, 'processed')`;
  await sql`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status)
            values (${crypto.randomUUID()}, ${plantId}, ${mid}, 'status', ${`שאלת סטטוס ${long}`}, '{}', 'pending')`;
  const wide = () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  await page.goto(`${BASE}/approvals`, { waitUntil: "networkidle" });
  const card = page.getByTestId("approvals-list").locator(":scope > li").first();
  await card.waitFor();
  const box = await card.boundingBox();
  assert.ok(box && box.x >= 0 && box.x + box.width <= 1400, `the card is inside the page: ${JSON.stringify(box)}`);
  assert.ok((await wide()) <= 0, `no sideways scroll on /approvals (${await wide()}px)`);

  const quoteNo = `Q-WIDE-${Date.now()}`;
  await sql`insert into quotes (id, plant_id, quote_no, customer, item_code, description, payload, created_by)
            values (${crypto.randomUUID()}, ${plantId}, ${quoteNo}, ${`לקוח ${"ארוך".repeat(30)}`}, ${`ITEM-${"9".repeat(60)}`}, ${long}, '{}', ${owner})`;
  await page.goto(`${BASE}/quote`, { waitUntil: "networkidle" });
  const row = page.locator("li", { hasText: quoteNo }).first();
  await row.waitFor();
  const head = row.locator("span.justify-between").first();
  const r = await head.boundingBox();
  const rowBox = await row.boundingBox();
  assert.ok(r && rowBox && r.x >= rowBox.x - 1 && r.x + r.width <= rowBox.x + rowBox.width + 1, `the number and status stay inside the row: ${JSON.stringify({ r, rowBox })}`);
  assert.ok(r.x >= 0, `not off the screen: ${JSON.stringify(r)}`);
  assert.ok((await wide()) <= 0, `no sideways scroll on /quote (${await wide()}px)`);
});

test("ship scan, another tag on the same pallet (the owner 14.12: \"לחיצה על הכפתור תאפשר שתי אופציות או פתיחת מצלמה לבחירת המשטח הבא, או בחירת שלט שכבר נסרק מהרשימה\"): tags scanned with no station mark are ticked from the list and joined onto one pallet; one ticked tag waits for the next scan", async () => {
  const { page, sql } = app;
  const n = crypto.randomUUID().slice(0, 6);
  const orderNo = `PO-SAME-${n}`; // one order, one customer: one draft
  const subs = [];
  for (const item of ["SAME-A", "SAME-B", "SAME-C", "SAME-D"]) {
    const jobNo = String(800000 + Math.floor(Math.random() * 99999));
    const { id: orderId } = await app.call(API, "createOrder", { jobNo, orderNo, customer: `לקוח משטח ${n}`, itemCode: `${item}-${n}`, description: item, qty: 1000, gross: 1000, dueDate: "2026-12-20" });
    const { id } = await app.call(API, "advanceOrder", { orderId, qty: 1000, gross: 1000 });
    await app.call(API, "saveRoute", { woId: id, centers: ["pack"] });
    await app.call(API, "releaseWork", [id]);
    const p = await app.call("/src/lib/mes/pallet-api.ts", "createPallet", { woId: id, qty: 300, print: false });
    subs.push(p.destWoNo);
  }
  // a tag shows as "פקע 895297 · משטח 1" (palletName)
  const shown = (code) => `פקע ${code.split("/")[0]} · משטח ${code.split("/")[1]}`;
  await page.setViewportSize({ width: 390, height: 844 });
  try {
    await page.goto(`${BASE}/ship-scan`, { waitUntil: "networkidle" });
    const input = page.locator("form input").last();
    for (const code of subs) {
      await input.fill(code);
      await input.press("Enter");
      await page.getByText(shown(code)).first().waitFor();
    }
    // the button opens the list: the last scanned tag is ticked; joining needs two
    await page.getByRole("button", { name: "שלט נוסף על אותו משטח" }).click();
    const sheet = page.getByTestId("same-sheet");
    await sheet.waitFor();
    const box = (code) => sheet.locator("label").filter({ hasText: shown(code) }).getByRole("checkbox");
    assert.equal(await box(subs[3]).isChecked(), true, "the last scanned tag starts ticked");
    assert.equal(await sheet.getByRole("button", { name: /^לחבר/ }).isDisabled(), true, "one tag ticked: nothing to join yet");
    await box(subs[0]).check();
    await box(subs[1]).check();
    await sheet.getByRole("button", { name: "לחבר 3 שלטים למשטח אחד" }).click();
    await sheet.waitFor({ state: "detached" });
    const shared = await sql`select distinct pallet_no from delivery_lines where item_code in (${`SAME-A-${n}`}, ${`SAME-B-${n}`}, ${`SAME-D-${n}`})`;
    assert.equal(shared.length, 1, `three tags on one pallet number: ${JSON.stringify(shared)}`);
    // the second way: one tag ticked → "scan the next tag", and the next scan joins it
    await page.getByRole("button", { name: "שלט נוסף על אותו משטח" }).click();
    await sheet.waitFor();
    await box(subs[3]).uncheck();
    await box(subs[2]).check();
    await sheet.getByRole("button", { name: "סריקת השלט הבא" }).click();
    await sheet.waitFor({ state: "detached" });
    await page.getByText(/סורקים עכשיו את השלט השני/).first().waitFor();
    await input.fill(subs[0]);
    await input.press("Enter");
    await page.getByText(/על אותו משטח: בתעודה הם משטח אחד/).first().waitFor();
    const all = await sql`select distinct pallet_no from delivery_lines where item_code like ${`SAME-%-${n}`}`;
    assert.equal(all.length, 1, `the fourth tag joined the same pallet: ${JSON.stringify(all)}`);
  } finally {
    await page.setViewportSize({ width: 1280, height: 900 });
  }
});
