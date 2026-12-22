// סביבת ניהול לפי תפקיד: בעלים רואה הכל; מכירות — רק לקוחות שהוא הסוכן שלהם; הדפסה — מחסן צבע ולא מבלטים;
// ייצור — מבלטים ולא הצעות מחיר; כמה תפקידים — האיחוד. מה שלא בתפקיד לא נפתח (גם לא בכתובת / בשרת).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as quotes from "@/lib/mes/quote-api";
import { emptyQuote } from "@/lib/mes/quote";
import { canOpen, type ManagerRole } from "@/lib/mes/rules/roles";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, "expected failure, got ok");
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

/** מפעל עם בעלים, ומנהלים בתפקידים; מחזיר את המזהים */
async function plant() {
  const uid = `ro-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const owner = must(await api.bootstrap({ plantName: "מפעל תפקידים" }));
  assert.deepEqual(owner.roles, ["owner"], "the plant's first manager is the owner");
  const manager = async (name: string, roles: ManagerRole[]) => {
    const email = `${name}-${crypto.randomUUID().slice(0, 6)}@t.test`;
    asUser(uid);
    must(await api.createOperator({ name, email, password: "12345678", role: "manager", roles }));
    const row = (await raw(`select u.id from "user" u where u.email = $1`, [email]))[0] as any;
    return row.id as string;
  };
  return { owner: uid, plantId: owner.plantId, manager };
}

async function jobFor(customer: string) {
  const jobNo = String(780000 + Math.floor(Math.random() * 99999));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: `I-${jobNo}`, description: "קופסה", qty: 100, gross: 100, dueDate: "2026-12-01" }));
  const { id } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 }));
  return { id, jobNo };
}

test("screens by role: print sees the ink store and not dies; production sees dies and not quotes; owner sees everything; several roles — the union; a worker as today", () => {
  const print = { role: "manager" as const, roles: ["print"] as ManagerRole[] };
  const production = { role: "manager" as const, roles: ["production"] as ManagerRole[] };
  const sales = { role: "manager" as const, roles: ["sales"] as ManagerRole[] };
  const owner = { role: "manager" as const, roles: ["owner"] as ManagerRole[] };
  const both = { role: "manager" as const, roles: ["print", "sales"] as ManagerRole[] };
  const worker = { role: "operator" as const, roles: [] as ManagerRole[] };
  assert.equal(canOpen(print, "/inks"), true);
  assert.equal(canOpen(print, "/dies"), false);
  assert.equal(canOpen(production, "/dies"), true);
  assert.equal(canOpen(production, "/quote"), false);
  assert.equal(canOpen(production, "/release"), true);
  assert.equal(canOpen(sales, "/quote"), true);
  assert.equal(canOpen(sales, "/dies"), false);
  assert.equal(canOpen(sales, "/station/x"), false, "sales sees his jobs in the lookup, not the floor");
  for (const p of ["/inks", "/dies", "/quote", "/release", "/manage", "/ship", "/approvals", "/lookup"]) assert.equal(canOpen(owner, p), true, p);
  assert.equal(canOpen(both, "/inks") && canOpen(both, "/quote"), true, "the union");
  assert.equal(canOpen(both, "/dies"), false);
  for (const r of [print, production, sales]) assert.equal(canOpen(r, "/lookup"), true, "lookup is shared");
  assert.equal(canOpen(worker, "/station/abc"), true);
  assert.equal(canOpen(worker, "/dies"), false);
  assert.equal(canOpen(worker, "/quote"), false);
});

test("a sales manager does not see another agent's customer — not in customers, not in the job search, not the job card, not the quotes", async () => {
  const p = await plant();
  const s1 = await p.manager("סוכן א", ["sales"]);
  const s2 = await p.manager("סוכן ב", ["sales"]);
  asUser(p.owner);
  const c1 = must(await api.saveCustomer({ name: "לקוח של א", agentUserId: s1 }));
  must(await api.saveCustomer({ name: "לקוח של ב", agentUserId: s2 }));
  const j1 = await jobFor("לקוח של א");
  const j2 = await jobFor("לקוח של ב");
  const q2 = must(await quotes.saveQuote({ input: { ...emptyQuote(), customer: "לקוח של ב", qty: 100, sheetW: 70, sheetL: 100, gsm: 300 }, id: "" }));

  asUser(s1);
  assert.deepEqual(must(await api.listCustomers()).map((c) => c.name), ["לקוח של א"]);
  const hits = must(await api.searchJobs({ q: "" })).rows.map((r) => r.woNo);
  assert.ok(hits.includes(j1.jobNo) && !hits.includes(j2.jobNo), JSON.stringify(hits));
  must(await api.getJobCard(j1.id));
  fails(await api.getJobCard(j2.id), /לא שלך/);
  fails(await api.getInquiry(j2.id), /לא שלך/);
  assert.equal(must(await quotes.searchQuotes({})).rows.length, 0, "not the other agent's quote");
  fails(await quotes.getQuote(q2.id));
  // הצעה ללקוח שלו — שלו; לקוח חדש שהוא פותח נרשם עליו
  const mine = must(await quotes.saveQuote({ input: { ...emptyQuote(), customer: "לקוח של א", qty: 100, sheetW: 70, sheetL: 100, gsm: 300 }, id: "" }));
  assert.deepEqual(must(await quotes.searchQuotes({})).rows.map((r) => r.id), [mine.id]);
  const fresh = must(await api.saveCustomer({ name: "לקוח חדש של א" }));
  assert.equal(fresh.agentUserId, s1);
  fails(await api.saveCustomer({ name: "לקוח של ב", phone: "050" }), /סוכן אחר/);
  assert.deepEqual(must(await api.customerBoard()).map((c) => c.name).sort(), ["לקוח חדש של א", "לקוח של א"]);
  // הבעלים רואה הכל
  asUser(p.owner);
  assert.equal(must(await api.listCustomers()).length, 3);
  must(await api.getJobCard(j2.id));
  assert.equal(must(await quotes.searchQuotes({})).rows.length, 2);
  void c1;
});

test("the pallet-sign / label QR page /f (job flow) opens for workers and floor managers, not only the owner (QA 13.12: no SCREENS entry made it owner-only, while jobFlow serves any member)", () => {
  const worker = { role: "operator" as const, roles: [] as ManagerRole[] };
  const production = { role: "manager" as const, roles: ["production"] as ManagerRole[] };
  const admin = { role: "manager" as const, roles: ["admin"] as ManagerRole[] };
  const sales = { role: "manager" as const, roles: ["sales"] as ManagerRole[] };
  for (const who of [worker, production, admin]) assert.equal(canOpen(who, "/f"), true, who.roles.join(",") || "worker");
  assert.equal(canOpen(sales, "/f"), false, "sales-only sees his jobs in the lookup, like /trace");
});

test("print manager: the ink store, not dies; production: dies, not quotes; admin: shipping, not quotes; owner: all — enforced in the server too", async () => {
  const p = await plant();
  const print = await p.manager("הדפסה", ["print"]);
  const production = await p.manager("ייצור", ["production"]);
  const admin = await p.manager("אדמיניסטרציה", ["admin"]);
  asUser(print);
  must(await api.listPantones({}));
  fails(await api.listDies({ q: "", status: "" }), /תפקיד/);
  fails(await api.listRelease(), /תפקיד/);
  asUser(production);
  must(await api.listDies({ q: "", status: "" }));
  must(await api.listRelease());
  fails(await quotes.searchQuotes({}), /תפקיד/);
  fails(await api.listPantones({}), /תפקיד/);
  asUser(admin);
  must(await api.listShipCandidates());
  must(await api.listPeople());
  fails(await quotes.searchQuotes({}), /תפקיד/);
  fails(await api.listDies({ q: "", status: "" }), /תפקיד/);
  asUser(p.owner);
  must(await api.listDies({ q: "", status: "" }));
  must(await api.listPantones({}));
  must(await quotes.searchQuotes({}));
  must(await api.listShipCandidates());
});

test("roles are set by the owner only; several roles; the last owner stays", async () => {
  const p = await plant();
  const m = await p.manager("מנהל", ["print"]);
  asUser(m);
  fails(await api.setMemberRoles({ userId: m, roles: ["owner"] }), /תפקיד/, "not by himself");
  asUser(p.owner);
  assert.deepEqual(must(await api.setMemberRoles({ userId: m, roles: ["print", "production"] })), ["print", "production"]);
  asUser(m);
  must(await api.listDies({ q: "", status: "" }));
  must(await api.listPantones({}));
  asUser(p.owner);
  fails(await api.setMemberRoles({ userId: p.owner, roles: ["sales"] }), /הבעלים האחרון/);
  fails(await api.setMemberRoles({ userId: m, roles: [] }), /לפחות תפקיד/);
  fails(await api.createOperator({ name: "בלי תפקיד", email: `n-${crypto.randomUUID().slice(0, 5)}@t.test`, password: "12345678", role: "manager" }), /תפקיד/);
});

test("existing managers when roles arrive: the plant's founder (first manager) is the owner; every other manager has no role until the owner picks one", async () => {
  const p = await plant();
  const second = await p.manager("מנהל ותיק", ["print"]);
  const third = await p.manager("מנהלת ותיקה", ["sales"]);
  // כמו לפני התפקידים: לכל המנהלים אין תפקיד; המייסד הצטרף ראשון
  await raw(`update members set roles = '' where plant_id = $1`, [p.plantId]);
  await raw(`update members set created_at = now() - interval '2 years' where user_id = $1`, [p.owner]);
  const fs = await import("node:fs");
  const migration = fs.readFileSync("migrations/0072_manager_roles.sql", "utf8");
  const update = migration.slice(migration.indexOf("update members m set roles = 'owner'"), migration.indexOf(");", migration.indexOf("update members m")) + 2);
  await raw(update);
  await raw(update); // פעמיים — עדיין בעלים אחד
  const roles = Object.fromEntries(((await raw(`select user_id, roles from members where plant_id = $1`, [p.plantId])) as any[]).map((r) => [r.user_id, r.roles]));
  assert.equal(roles[p.owner], "owner", "the founder");
  assert.equal(roles[second], "", "no role until the owner picks one");
  assert.equal(roles[third], "");
  // מנהל בלי תפקיד: מסך הבית והרצפה, בלי מסכי ניהול ובלי הפעולות שלהם
  const none = { role: "manager" as const, roles: [] as ManagerRole[] };
  assert.equal(canOpen(none, "/"), true);
  assert.equal(canOpen(none, "/centers"), true);
  for (const path of ["/quote", "/dies", "/inks", "/release", "/manage", "/lookup", "/ship"]) assert.equal(canOpen(none, path), false, path);
  asUser(second);
  fails(await api.listDies({ q: "", status: "" }), /תפקיד/);
  fails(await quotes.searchQuotes({}), /תפקיד/);
});

test("prepress manager in the ink store (user, 16.10): the screen opens and the server lists, opens and saves pantones; production still cannot", async () => {
  const p = await plant();
  const prepressOnly = { role: "manager" as const, roles: ["prepress"] as ManagerRole[] };
  const productionOnly = { role: "manager" as const, roles: ["production"] as ManagerRole[] };
  assert.equal(canOpen(prepressOnly, "/inks"), true);
  assert.equal(canOpen(productionOnly, "/inks"), false);
  const pre = await p.manager("קדם", ["prepress"]);
  const prod = await p.manager("ייצור", ["production"]);
  asUser(pre);
  const list = must(await api.listPantones({ q: "", used: "" }));
  assert.ok(Array.isArray(list));
  asUser(prod);
  fails(await api.listPantones({ q: "", used: "" }));
});

test("setup is the owner's (user, 16.10: stages, printers and system-level setup — only the owner): production / admin managers do not see the stages, printers or model-comparison tabs and the server refuses them, print computers and the mailbox connection too; the owner can; admin keeps the order inbox tab", async () => {
  const { canTab } = await import("@/lib/mes/rules/roles");
  const { savePrinter, listPrinterSetup } = await import("@/lib/mes/printer-api");
  const { createPrintAgent } = await import("@/lib/mes/print-agent");
  const production = { role: "manager" as const, roles: ["production"] as ManagerRole[] };
  const admin = { role: "manager" as const, roles: ["admin"] as ManagerRole[] };
  const owner = { role: "manager" as const, roles: ["owner"] as ManagerRole[] };
  for (const tab of ["stages", "printers", "ai"]) {
    assert.equal(canTab(production, tab) || canTab(admin, tab), false, tab);
    assert.equal(canTab(owner, tab), true, tab);
  }
  // "מערכת ישנה" היא לשונית של מודול (MODULES-1, 26.11.2026): לבעלים בלבד, ורק במפעל שהמודול דולק בו
  const withLegacy = { modules: ["legacy"] };
  assert.equal(canTab({ ...production, ...withLegacy }, "legacy") || canTab({ ...admin, ...withLegacy }, "legacy"), false, "legacy");
  assert.equal(canTab({ ...owner, ...withLegacy }, "legacy"), true, "legacy, module on");
  assert.equal(canTab(owner, "legacy"), false, "legacy, module off: not even the owner");
  assert.equal(canTab(admin, "inbox"), true, "the order inbox (filtered mail) stays with admin");
  assert.equal(canTab(production, "wos"), true);
  const p = await plant();
  const prod = await p.manager("ייצור", ["production"]);
  const adm = await p.manager("אדמין", ["admin"]);
  for (const who of [prod, adm]) {
    asUser(who);
    fails(await api.createStage({ name: "תחנה חדשה", column: 0 }), /לבעלים|לא בתפקיד שלך/);
    fails(await api.listStageSetup(), /לבעלים|לא בתפקיד שלך/);
    fails(await (listPrinterSetup as any)(), /לבעלים|לא בתפקיד שלך/);
    fails(await (savePrinter as any)({ name: "מדפסת", queueName: "win:X", location: "", paper: "a4" }), /לבעלים|לא בתפקיד שלך/);
    fails(await (createPrintAgent as any)("מחשב"), /לבעלים|לא בתפקיד שלך/);
    fails(await api.listCompareSources(), /לבעלים|לא בתפקיד שלך/);
    fails(await api.connectGmail({ address: "a@b.test", password: "x" }), /לבעלים|לא בתפקיד שלך/);
  }
  asUser(p.owner);
  must(await api.createStage({ name: "תחנה של הבעלים", column: 0 }));
  must(await (listPrinterSetup as any)());
});

test("prepress manager in the stages tab (owner 2.11: \"מנהל קדם דפוס יראה גם את שלבים\"): the management screen opens with the stages tab only; the server lets them add and move stages, add machines, set a stage's printer and edit stage fields; the printers themselves stay the owner's", async () => {
  const { canTab } = await import("@/lib/mes/rules/roles");
  const { listTraitFields, saveTraitFields } = await import("@/lib/mes/api/trait-fields");
  const { listPrinterSetup, setStationPrinter } = await import("@/lib/mes/printer-api");
  const prepressOnly = { role: "manager" as const, roles: ["prepress"] as ManagerRole[] };
  assert.equal(canOpen(prepressOnly, "/manage"), true);
  const tabs = ["orders", "wos", "people", "stages", "printers", "price", "legacy", "inbox", "partners", "ai", "backup", "tablets"];
  assert.deepEqual(tabs.filter((tab) => canTab(prepressOnly, tab)), ["stages"]);
  const p = await plant();
  const pre = await p.manager("קדם", ["prepress"]);
  asUser(pre);
  const before = must(await api.listStageSetup());
  const { id } = must(await api.createStage({ name: "תחנה של קדם דפוס", column: 1 }));
  must(await api.reorderStages({ order: [{ id, column: 0 }] }));
  const after = must(await api.listStageSetup());
  assert.equal(after.stages.length, before.stages.length + 1);
  assert.equal(after.stages.find((s) => s.id === id)?.column, 0, "moved to the right column");
  must(await api.createMachine({ name: "מכונה של קדם דפוס", centerId: id }));
  must(await (setStationPrinter as any)({ centerId: id, printerId: "", kind: "sign" }));
  // מדפסת תעודות המשלוח נשארת לבעלים
  fails(await (setStationPrinter as any)({ centerId: "ship", printerId: "", kind: "note" }), /לבעלים/);
  const fields = must(await (listTraitFields as any)()) as { centerId: string; fields: unknown[] }[];
  const die = fields.find((c) => c.centerId === "die")!;
  must(await (saveTraitFields as any)({ centerId: "die", fields: die.fields }));
  fails(await (listPrinterSetup as any)(), /לבעלים/);
});

test("prepress manager opens jobs (user, 16.10): the open-job screen, and the quotes list for 'העתק מהצעה'; since 17.11 also the release screen (owner: \"מנהל קדם דפוס יראה גם מסך שחרור\")", async () => {
  const prepressOnly = { role: "manager" as const, roles: ["prepress"] as ManagerRole[] };
  assert.equal(canOpen(prepressOnly, "/open"), true);
  assert.equal(canOpen(prepressOnly, "/release"), true, "owner 17.11");
  const p = await plant();
  const pre = await p.manager("קדם", ["prepress"]);
  asUser(pre);
  must(await quotes.listQuotes());
  must(await api.listOpenOrders());
});

test("administration manager releases jobs (owner 16.11: \"לפתוח לו את מסך השחרור?\" — \"כן\"): the release screen and the screens it leads to (route, sheet, stage instructions), and the server lets him list, route and release; sales still doesn't", async () => {
  const adminOnly = { role: "manager" as const, roles: ["admin"] as ManagerRole[] };
  for (const path of ["/release", "/route/abc", "/sheet/abc", "/traits/abc"]) assert.equal(canOpen(adminOnly, path), true, path);
  const salesOnly = { role: "manager" as const, roles: ["sales"] as ManagerRole[] };
  assert.equal(canOpen(salesOnly, "/release"), false);
  const p = await plant();
  const admin = await p.manager("אדמין שחרור", ["admin"]);
  asUser(p.owner);
  const { id } = await jobFor("לקוח שחרור");
  asUser(admin);
  must(await api.listRelease());
  must(await api.saveRoute({ woId: id, centers: ["pack"] }));
  must(await api.releaseWork([id]));
  const [row] = (await raw(`select status from work_orders where id = $1`, [id])) as any[];
  assert.notEqual(row.status, "draft", "released");
  const sales = await p.manager("מכירות שחרור", ["sales"]);
  asUser(sales);
  fails(await api.listRelease(), /לא בתפקיד/);
});

test("/dies is not silently opened to every admin (Dies PR A): by role only production, prepress and the owner; an admin needs the dies.read grant, and it opens no write", () => {
  const admin = { role: "manager" as const, roles: ["admin" as const] };
  assert.equal(canOpen(admin, "/dies"), false);
  assert.equal(canOpen({ role: "manager", roles: ["admin", "sales"] }, "/dies"), false);
  assert.equal(canOpen({ role: "manager", roles: ["owner"] }, "/dies"), true);
  assert.equal(canOpen({ role: "manager", roles: ["prepress"] }, "/dies"), true);
  assert.equal(canOpen({ ...admin, grants: ["dies.read"] }, "/dies"), true);
});

test("open / release / combination actions check the screen's role in the server (QA F2): a print-only or sales-only manager is refused removing a draft, routing, leaving a combination and listing the open lines; a production manager still can", async () => {
  const p = await plant();
  const print = await p.manager("דפוס בלבד", ["print"]);
  const sales = await p.manager("מכירות בלבד", ["sales"]);
  const prod = await p.manager("ייצור", ["production"]);
  asUser(p.owner);
  const { id } = await jobFor("לקוח תפקידים");
  const [a, b] = await Promise.all(
    ["א", "ב"].map(async (n) => {
      const jobNo = String(880000 + Math.floor(Math.random() * 99999));
      return must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח איחוד", itemCode: `C-${n}-${jobNo}`, description: `קופסה ${n}`, qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
    }),
  );
  must(await api.mergeOrders({ name: "", parts: [a!, b!].map((row) => ({ orderId: row.id, qty: 1000, ups: 1 })) }));
  for (const who of [print, sales]) {
    asUser(who);
    fails(await api.removeDraft({ woId: id, mode: "delete" }), /לא בתפקיד/);
    fails(await api.saveRoute({ woId: id, centers: ["pack"] }), /לא בתפקיד/);
    fails(await api.leaveCombo(a!.id), /לא בתפקיד/);
    fails(await api.listOpenOrders(), /לא בתפקיד/);
  }
  const [still] = (await raw(`select count(*)::int as n from work_orders where id = $1`, [id])) as any[];
  assert.equal(still.n, 1, "the refused delete changed nothing");
  asUser(prod);
  must(await api.listOpenOrders());
  must(await api.saveRoute({ woId: id, centers: ["pack"] }));
  must(await api.leaveCombo(a!.id));
  must(await api.removeDraft({ woId: id, mode: "delete" }));
  const [gone] = (await raw(`select count(*)::int as n from work_orders where id = $1`, [id])) as any[];
  assert.equal(gone.n, 0, "production deletes the draft");
});
