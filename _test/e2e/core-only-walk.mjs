// The browser walk of the core-only simulation (the owner 9.12.2026; the DB side is _test/db/core-only-sim.test.ts). Not a test file of
// test:e2e; run by hand:  E2E_BROWSER=chromium [SHOTS=<dir>] node _test/e2e/core-only-walk.mjs
// The page's user (dev-user, no sign-in in the harness) becomes the owner of a plant opened like /start with nothing optional: no module,
// no printer, no mailbox, no Hashavshevet key. The day runs through the same server functions the screens call, then every screen is opened
// at desktop and phone width, as owner, as a manager (admin + production) and as a floor worker. Each screen must load with no page error,
// no "משהו השתבש", no "לא נמצא", and no sideways scroll on the phone.
import { BASE, startApp } from "./harness.mjs";

const API = "/src/lib/mes/api.ts";
const PALLET = "/src/lib/mes/pallet-api.ts";
const out = process.env.SHOTS || "";
const app = await startApp();
const problems = [];
try {
  const { sql, page, call } = app;
  // the harness's first page opened a demo plant for dev-user: move dev-user into a core plant instead
  await sql`delete from members where user_id = 'dev-user'`;
  const plantId = crypto.randomUUID();
  await sql`insert into plants (id, name) values (${plantId}, ${"מפעל ליבה"})`;
  await sql`update plants set intake_auto_triage = 'off', intake_rules_mode = 'off', intake_item_memory = 'off', intake_model_choice = 'off', intake_learning_capture = false where id = ${plantId}`;
  await sql`insert into members (user_id, plant_id, display_name, role, roles, can_approve_mail) values ('dev-user', ${plantId}, ${"בעלת המפעל"}, 'manager', 'owner', true)`;
  const { BUILTIN_CENTERS } = await app.load("/src/lib/mes/catalog.ts");
  const off = ["windows", "mount", "uv", "recv"];
  const machine = {};
  let i = 0;
  for (const c of BUILTIN_CENTERS) {
    const active = !off.includes(c.id);
    await sql`insert into plant_stages (plant_id, id, name, col, position, active, builtin, box_labels, outsource) values (${plantId}, ${c.id}, ${c.name}, ${c.column}, ${i++}, ${active}, true, ${Boolean(c.boxLabels)}, false)`;
    if (!active) continue;
    machine[c.id] = crypto.randomUUID();
    await sql`insert into machines (id, plant_id, center_id, name, active) values (${machine[c.id]}, ${plantId}, ${c.id}, ${`${c.name} 1`}, true)`;
  }
  const as = async (role, roles) => {
    await sql`update members set role = ${role}, roles = ${roles} where user_id = 'dev-user'`;
    await sql`delete from machine_grants where user_id = 'dev-user'`;
    if (role === "operator") for (const m of Object.values(machine)) await sql`insert into machine_grants (user_id, machine_id) values ('dev-user', ${m})`;
  };

  // ── the day, through the screens' server functions
  await call(API, "createCustomer", { name: "לקוח ליבה בע״מ", address: "התעשייה 1", city: "חולון", paymentTerms: "שוטף + 30", contacts: [] });
  const order = await call(API, "createPurchaseOrder", {
    customer: "לקוח ליבה בע״מ", orderNo: "PO-WALK-1", dueDate: "2027-01-20", orderSource: "הזמנת רכש", sourceRef: "", spec: {},
    lines: [{ itemCode: "WALK-1", description: "קופסה", qty: 1000, unitPrice: "1.5", due: "", details: "" }], registerCustomer: false,
  });
  const [{ id: orderId }] = await sql`select id from orders where plant_id = ${plantId} and job_no = ${order.jobNos[0]}`;
  const { id: woId } = await call(API, "advanceOrder", { orderId, qty: 1000, gross: 1000 });
  await call(API, "saveRoute", { woId, centers: ["prepress", "print", "die", "glue", "ship"] });
  await call(API, "releaseWork", [woId]);
  await call(API, "passPrepress", woId);
  for (const c of ["print", "die"]) {
    await call(API, "startSetup", { woId, machineId: machine[c] });
    await call(API, "startRun", woId);
    await call(API, "finishStep", { woId, good: null, scrap: 0 });
  }
  await call(API, "startSetup", { woId, machineId: machine.glue });
  await call(API, "startRun", woId);
  const p = await call(PALLET, "createPallet", { woId, qty: 1000, print: false, kind: "split" });
  const scan = await call(API, "scanPallet", { code: p.destWoNo, samePlace: true });
  const [{ id: scanId }] = await sql`select id from ship_scans where plant_id = ${plantId} order by created_at desc limit 1`;
  let done = await call(API, "confirmScanDraft", { scanId: scan.scanId ?? scanId, weights: {}, hsCode: "" });
  if (done.kind === "need") done = await call(API, "confirmScanDraft", { scanId: scan.scanId ?? scanId, weights: { "WALK-1": 4 }, hsCode: "" });
  const deliveryId = done.deliveryId;
  console.log("day done: job", order.jobNos[0], "note", deliveryId);

  // ── every screen, by role and width
  const screens = {
    owner: ["/", "/floor", "/order", "/open", "/release", "/lookup", `/lookup?wo=${woId}`, "/tasks", "/customers", "/items", "/ship", `/ship/${deliveryId}`, "/ship-scan", "/dies", "/quote", "/brief", "/live", "/gantt", "/ops", "/approvals", "/hash", "/dispatch", "/manage", "/manage?tab=people", "/manage?tab=stages", "/manage?tab=printers", "/manage?tab=modules", "/centers", "/learn"],
    manager: ["/", "/floor", "/open", "/release", "/lookup", "/tasks", "/ship", `/ship/${deliveryId}`, "/live", "/centers", `/queue/print`],
    worker: ["/", "/centers", "/queue/print", "/queue/die", "/queue/glue", "/tasks", "/ship-scan"],
  };
  const roles = { owner: ["manager", "owner"], manager: ["manager", "admin,production"], worker: ["operator", ""] };
  page.on("pageerror", (e) => problems.push(`pageerror on ${page.url()}: ${e.message}`));
  for (const [who, paths] of Object.entries(screens)) {
    await as(...roles[who]);
    for (const [w, h, tag] of [[1400, 900, "desk"], [390, 844, "phone"]]) {
      await page.setViewportSize({ width: w, height: h });
      for (const path of paths) {
        const res = await page.goto(`${BASE}${path}`, { waitUntil: "networkidle", timeout: 60_000 }).catch((e) => ({ status: () => 0, err: e }));
        await page.waitForTimeout(400);
        const body = await page.evaluate(() => document.body.innerText);
        const sideways = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        const line = `${who} ${tag} ${path}`;
        if (!res || res.status?.() >= 400 || res.err) problems.push(`${line}: status ${res?.status?.()} ${res?.err?.message ?? ""}`);
        if (/משהו השתבש|Something went wrong/.test(body)) problems.push(`${line}: error screen`);
        if (/^\s*(Not Found|404)\b/m.test(body)) problems.push(`${line}: not found`);
        if (tag === "phone" && sideways > 1) problems.push(`${line}: sideways scroll ${sideways}px`);
        if (out) await page.screenshot({ path: `${out}/${who}-${tag}-${path.replace(/[^\w]+/g, "_") || "home"}.png`, fullPage: false });
      }
    }
  }
  const printers = await sql`select count(*)::int as n from printers where plant_id = ${plantId}`;
  if (printers[0].n) problems.push(`printers appeared in the plant: ${printers[0].n}`);
} finally {
  await app.close();
}
console.log(problems.length ? `PROBLEMS (${problems.length}):\n${problems.join("\n")}` : "core-only walk: every screen opened, no problem");
process.exit(problems.length ? 1 : 0);
