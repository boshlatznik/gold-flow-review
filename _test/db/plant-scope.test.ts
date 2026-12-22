// Two plants in one database (multi-plant push, the owner 8.12.2026: outside factories as plants before any outside customer). Plant A has a
// job, order, customer, quote, die, pallet, delivery note, purchase order, lunch menu and a Hashavshevet batch. Every role of plant B
// (owner, sales, print, production, admin, prepress, worker) calls a representative server function of every area with plant A's ids:
// each one is refused or answers with nothing of A, and nothing of A changes. The static half of the same rule is
// scripts/plant-scope-audit.mjs (every SQL statement on a plant table is bound to the caller's plant, or reviewed).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as quotes from "@/lib/mes/quote-api";
import * as pu from "@/modules/purchasing/api";
import * as meals from "@/modules/meals/api";
import { createPallet, listPallets } from "@/lib/mes/pallet-api";
import { emptyQuote } from "@/lib/mes/quote";
import * as legacyApi from "@/modules/legacy/api";
import * as relay from "@/modules/meals/automation-api";
import { homePlantId } from "@/lib/mes/api/core";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { SIDE_B_MARK } from "@/lib/mes/rules/two-sided";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const id8 = () => crypto.randomUUID().slice(0, 8);

/** what only plant A has: none of it may reach plant B, in any answer or error */
const A = {
  customer: "לקוח סודי של מפעל א",
  taxId: "514700991",
  contact: "איש קשר סודי א",
  phone: "058-0000007",
  po: "PA-PO-90911",
  item: "PA-ITEM-77",
  description: "תיאור סודי של מפעל א",
  quote: "מארז סודי של א",
  die: "PA-DOT-4411",
  meal: "שניצל סודי של א",
  material: "דבק סודי של א",
  batch: "PA-BATCH-0091",
  note: "הערה סודית בתעודה של א",
};
const SECRETS = Object.values(A);

function leaks(out: unknown): string[] {
  const text = JSON.stringify(out) ?? "";
  return SECRETS.filter((s) => text.includes(s));
}

async function user(prefix: string, name: string): Promise<string> {
  const id = `${prefix}-${id8()}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, name, `${id}@plants.test`]);
  return id;
}

/** a plant with its owner, the lunch and purchasing modules on */
async function plant(prefix: string, name: string) {
  const owner = await user(prefix, `בעלים ${name}`);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: name }));
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'meals', true), ($1, 'purchasing', true) on conflict do nothing`, [p.plantId]);
  return { owner, plantId: p.plantId as string };
}

/** a manager with these roles, or a worker on the plant's first machine, created by the plant's owner */
async function member(plantId: string, owner: string, who: string, roles: string[] | "operator"): Promise<string> {
  asUser(owner);
  const machine = ((await raw(`select id from machines where plant_id = $1 and active order by name limit 1`, [plantId]))[0] as { id: string }).id;
  if (roles === "operator") must(await api.createOperator({ name: who, username: `w${id8()}`, password: "1234", role: "operator", machineIds: [machine] } as never));
  else must(await api.createOperator({ name: who, email: `${id8()}@plants.test`, password: "12345678", role: "manager", roles: roles as never } as never));
  return ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = $1 and m.plant_id = $2`, [who, plantId]))[0] as { user_id: string }).user_id;
}

test("two plants: every role of plant B, with plant A's ids, is refused or gets nothing of A in every area, and nothing of A changes", async () => {
  // ── plant A: one of everything, through its own owner ──
  const a = await plant("pa", "מפעל א");
  asUser(a.owner);
  const customer = must(await api.saveCustomer({ customer: A.customer, taxId: A.taxId, contact: A.contact, phone: A.phone, email: "secret@plant-a.test", address: "רחוב סודי 9", city: "חדרה" } as never)) as { id: string };
  const order = must(
    await api.createPurchaseOrder({
      customer: A.customer,
      taxId: A.taxId,
      orderNo: A.po,
      dueDate: "2026-12-30",
      lines: [{ itemCode: A.item, description: A.description, qty: 1000 }],
      spec: {},
    } as never),
  ) as { orderCode: string; jobNos: string[] };
  const aOrder = (await raw(`select id from orders where plant_id = $1 and order_code = $2 limit 1`, [a.plantId, order.orderCode]))[0] as { id: string };
  const wo = (await raw(`select id, wo_no from work_orders where plant_id = $1 order by wo_no limit 1`, [a.plantId]))[0] as { id: string; wo_no: string };
  assert.ok(wo && aOrder, "plant A has a job on the floor and an order");
  const quote = must(await quotes.saveQuote({ input: { ...emptyQuote(), customer: A.customer, description: A.quote, itemCode: A.item }, id: "" } as never)) as { id: string };
  const dieId = crypto.randomUUID();
  await raw(`insert into dies (id, plant_id, dot, dot_key, location) values ($1, $2, $3, $4, 'מדף סודי')`, [dieId, a.plantId, A.die, A.die.replace(/-/g, "")]);
  const pallet = crypto.randomUUID();
  await raw(`insert into pallets (id, plant_id, source_wo_id, pallet_no, qty, from_center, to_center, customer, order_no, wo_no) values ($1, $2, $3, 1, 40, 'print', 'die', $4, $5, $6)`, [pallet, a.plantId, wo.id, A.customer, A.po, wo.wo_no]);
  const deliveryId = crypto.randomUUID();
  await raw(`insert into deliveries (id, plant_id, doc_no, status, customer, internal_note, hash_batch) values ($1, $2, 990091, 'issued', $3, $4, $5)`, [deliveryId, a.plantId, A.customer, A.note, A.batch]);
  const mat = crypto.randomUUID();
  await raw(`insert into station_materials (id, plant_id, center_id, name) values ($1, $2, 'die', $3)`, [mat, a.plantId, A.material]);
  const req = crypto.randomUUID();
  const hashItem = { status: "found", at: new Date().toISOString(), item: { itemKey: "MAT-A", itemName: A.material, details: "", number: 1, date: "2026-11-03", accountKey: "21728", accountName: "ספק", price: 7, currency: 'ש"ח', qty: 4 } };
  await raw(`insert into material_requests (id, plant_id, center_id, material_id, qty, requested_by, requested_by_name, sent_at, hash_item) values ($1, $2, 'die', $3, 3, $4, 'מבקש', now(), $5::jsonb)`, [req, a.plantId, mat, a.owner, JSON.stringify(hashItem)]);
  asUser(a.owner);
  const po = must(await pu.purchaseDraft({ requestIds: [req] } as never)) as { id: string };
  const mealsView = must(await meals.saveMealCategory({ name: "בשר", maxPicks: 1 } as never)) as { menu: { id: string }[] };
  const cat = mealsView.menu[0]!.id;
  const withItem = must(await meals.saveMealItem({ categoryId: cat, name: A.meal } as never)) as { menu: { id: string; items: { id: string; name: string }[] }[] };
  const mealItem = withItem.menu.flatMap((c) => c.items).find((i) => i.name === A.meal)!.id;

  // plant A sees its own (the probes below are real)
  assert.equal(must(await api.getJobCard(wo.id)).wo.woNo, wo.wo_no);
  assert.equal(must(await quotes.getQuote(quote.id)).quote.description, A.quote);
  assert.ok(JSON.stringify(must(await api.dieDetail(dieId))).includes(A.die));
  assert.ok(JSON.stringify(must(await pu.purchaseOrder(po.id))).includes(A.material));

  const shape = async () =>
    JSON.stringify([
      await raw(`select status, qty, gross_qty, due_date::text from work_orders where id = $1`, [wo.id]),
      await raw(`select seq, status from route_steps where work_order_id = $1 order by seq`, [wo.id]),
      await raw(`select count(*)::int as n from runs where work_order_id = $1`, [wo.id]),
      await raw(`select count(*)::int as n, count(undone_at)::int as u from movements where work_order_id = $1`, [wo.id]),
      await raw(`select id, qty from pallets where plant_id = $1 order by id`, [a.plantId]),
      await raw(`select due_date::text, cancelled_at from orders where id = $1`, [aOrder.id]),
      await raw(`select name, tax_id, phone from customers where id = $1`, [customer.id]),
      await raw(`select description from quotes where id = $1`, [quote.id]),
      await raw(`select dot, status, location from dies where id = $1`, [dieId]),
      await raw(`select status, internal_note, hash_batch from deliveries where id = $1`, [deliveryId]),
      await raw(`select status from purchase_orders where id = $1`, [po.id]),
      await raw(`select name, off_day from meal_menu_items where id = $1`, [mealItem]),
    ]);
  let before = await shape();
  const original = before;

  // ── plant B: every role ──
  const b = await plant("pb", "מפעל ב");
  const roles: [string, string][] = [
    ["owner", b.owner],
    ["sales", await member(b.plantId, b.owner, "מכירות ב", ["sales"])],
    ["print", await member(b.plantId, b.owner, "הדפסה ב", ["print"])],
    ["production", await member(b.plantId, b.owner, "ייצור ב", ["production"])],
    ["admin", await member(b.plantId, b.owner, "אדמין ב", ["admin"])],
    ["prepress", await member(b.plantId, b.owner, "קדם דפוס ב", ["prepress"])],
    ["worker", await member(b.plantId, b.owner, "עובד ב", "operator")],
  ];
  const day = new Date().toISOString().slice(0, 10);
  /** reads: refused (thrown / ok:false) or an answer with nothing of A */
  const reads: [string, () => Promise<unknown>][] = [
    ["work orders · job card", () => api.getJobCard(wo.id)],
    ["work orders · get", () => api.getWo(wo.id)],
    ["work orders · search", () => api.searchJobs({ q: A.po } as never)],
    ["orders · opened order", () => api.getOpenedOrder(order.orderCode)],
    ["orders · confirmation", () => api.getOrderConfirmation(order.orderCode)],
    ["orders · list", () => api.listOrders({} as never)],
    ["stations · station", () => api.getStation(wo.id)],
    ["pallets · list", () => listPallets(wo.id)],
    ["quotes · get", () => quotes.getQuote(quote.id)],
    ["quotes · search", () => quotes.searchQuotes({ q: "" } as never)],
    ["customers · list", () => api.listCustomers()],
    ["customers · sites", () => api.customerSites({ id: customer.id, name: A.customer } as never)],
    ["dies · detail", () => api.dieDetail(dieId)],
    ["dies · list", () => api.listDies({} as never)],
    ["notes · get", () => api.getDelivery(deliveryId)],
    ["notes · list", () => api.listDeliveries({} as never)],
    ["purchasing · order", () => pu.purchaseOrder(po.id)],
    ["purchasing · today", () => pu.purchaseToday({} as never)],
    ["meals · admin", () => meals.mealsAdmin()],
    ["meals · today", () => meals.mealToday({} as never)],
    ["dispatch · live", () => api.dispatchLive({ day } as never)],
    ["hash export · batch file", () => api.downloadHashBatch({ batch: A.batch } as never)],
    ["hash export · list", () => api.listHashExport({} as never)],
  ];
  /** writes with A's ids: refused or a no-op, nothing of A changes and nothing of A is in the answer */
  const writes: [string, () => Promise<unknown>][] = [
    ["stations · start run", () => api.startRun(wo.id)],
    ["stations · set qty", () => api.setQty({ woId: wo.id, good: 5, scrap: 0 } as never)],
    ["pallets · create", () => createPallet({ woId: wo.id, qty: 10, print: false, kind: "split" } as never)],
    ["orders · delete open", () => api.deleteOpenOrders({ ids: [aOrder.id], reason: "probe" } as never)],
    ["work orders · delete", () => api.deleteWo(wo.id)],
    ["quotes · overwrite", () => quotes.saveQuote({ input: { ...emptyQuote(), customer: "B", description: "overwritten by B" }, id: quote.id } as never)],
    ["customers · overwrite", () => api.saveCustomer({ id: customer.id, customer: "B renamed", taxId: "", contact: "", phone: "", email: "", address: "", city: "" } as never)],
    ["dies · dismiss", () => api.dismissDie(dieId)],
    ["dies · save", () => api.saveDie({ id: dieId, location: "B's shelf" } as never)],
    ["notes · cancel", () => api.cancelDelivery({ id: deliveryId, reason: "probe" } as never)],
    ["dispatch · mark delivered", () => api.markDelivered({ ids: [deliveryId], reason: "יצא במערכת הישנה" } as never)],
    ["purchasing · cancel", () => pu.purchaseCancel({ id: po.id, reason: "probe" } as never)],
    ["meals · delete item", () => meals.deleteMealItem(mealItem)],
    ["meals · item off", () => meals.setMealItemOff({ id: mealItem, off: true } as never)],
    ["hash export · mark sent", () => api.markHashSent({ batch: A.batch } as never)],
  ];
  const problems: string[] = [];
  for (const [role, uid] of roles) {
    asUser(uid);
    const me = must(await api.bootstrap({ plantName: "" }));
    assert.equal(me.plantId, b.plantId, `${role} is a member of plant B`);
    for (const [what, call] of reads) {
      let out: unknown;
      try {
        out = await call();
      } catch (e) {
        out = { threw: String(e) };
      }
      const got = leaks(out);
      if (got.length) problems.push(`${role} · ${what}: got ${got.join(", ")}`);
      // a read by id answers "not found" (or refuses); a list answers without A
      const byId = /job card|get$|opened order|confirmation|station|detail|purchasing · order/.test(what);
      if (byId && (out as { ok?: boolean })?.ok === true) problems.push(`${role} · ${what}: answered ok with plant A's id`);
    }
    for (const [what, call] of writes) {
      let out: unknown;
      try {
        out = await call();
      } catch (e) {
        out = { ok: false, threw: String(e) };
      }
      // refused, or a no-op on B's own rows (deleteMealItem … and plant_id = member's): either way plant A is exactly as it was
      if ((await shape()) !== before) {
        problems.push(`${role} · ${what}: changed plant A`);
        before = await shape();
      }
      const got = leaks(out);
      if (got.length) problems.push(`${role} · ${what}: answer has ${got.join(", ")}`);
    }
  }
  assert.deepEqual(problems, []);
  assert.equal(await shape(), original, "nothing of plant A changed: job, route, runs, movements, pallets, order, customer, quote, die, note, purchase order, menu");
});

/** the error text of a refused call ("" when it answered ok) */
async function errorOf(call: () => Promise<unknown>): Promise<string> {
  try {
    const r = (await call()) as { ok: boolean; error?: string };
    return r.ok ? "" : String(r.error ?? "");
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
}

test("hole: copying a process from a job (applySharedProcess, mode job) with plant A's side-B job does not tell plant B A's job numbers", async () => {
  const a = await plant("pa", "מפעל א");
  asUser(a.owner);
  const wo = (await raw(`select id, wo_no, order_id from work_orders where plant_id = $1 order by wo_no limit 1`, [a.plantId]))[0] as { id: string; wo_no: string; order_id: string };
  await raw(`update orders set description = $2 where id = $1`, [wo.order_id, `קופסה${SIDE_B_MARK}`]);
  await raw(`update work_orders set linked = 'PA-LINK-551' where id = $1`, [wo.id]);
  const b = await plant("pb", "מפעל ב");
  const prod = await member(b.plantId, b.owner, "ייצור ב׳", ["production"]);
  asUser(prod);
  const error = await errorOf(() => api.applySharedProcess({ woIds: ["any"], mode: "job", sourceWoId: wo.id, sourceQuoteId: "", centers: [] } as never));
  assert.ok(!error.includes(wo.wo_no) && !error.includes("PA-LINK-551"), `plant A's job numbers in the answer: ${error}`);
  // in plant A itself the side-B check still works
  asUser(a.owner);
  assert.match(await errorOf(() => api.applySharedProcess({ woIds: ["any"], mode: "job", sourceWoId: wo.id, sourceQuoteId: "", centers: [] } as never)), /צד ב׳/);
});

test("hole: the old-system fix 'drop_open' (legacyReconcile) with plant A's order id deletes nothing of plant A", async () => {
  const a = await plant("pa", "מפעל א");
  const wo = (await raw(`select id, order_id from work_orders where plant_id = $1 order by wo_no limit 1`, [a.plantId]))[0] as { id: string; order_id: string };
  // a draft combination of A with a part of another order of A (no job of its own)
  const other = (await raw(`select id from orders where plant_id = $1 and id <> $2 and not exists (select 1 from work_orders w where w.order_id = orders.id) limit 1`, [a.plantId, wo.order_id]))[0] as { id: string } | undefined;
  const orderId = other?.id ?? wo.order_id;
  await raw(`update work_orders set status = 'draft' where id = $1`, [wo.id]);
  const part = crypto.randomUUID();
  await raw(`insert into wo_parts (id, plant_id, parent_wo_id, order_id, child_wo_id, item_code, description, qty, ups) values ($1, $2, $3, $4, null, 'PA-IT', 'part', 100, 1)`, [part, a.plantId, wo.id, orderId]);
  const b = await plant("pb", "מפעל ב");
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'legacy', true) on conflict do nothing`, [b.plantId]);
  asUser(b.owner);
  await errorOf(() => legacyApi.legacyReconcile({ kind: "drop_open", woId: "", orderId, poids: ["999"], note: "" } as never));
  assert.equal((await raw(`select count(*)::int as n from wo_parts where id = $1`, [part]))[0]!.n, 1, "plant A's combination part is still there");
  assert.equal((await raw(`select count(*)::int as n from orders where id = $1`, [orderId]))[0]!.n, 1, "plant A's order is still there");
});

test("hole: the nightly backup is of the whole database: a second plant's owner sees no backup runs or restores and can't restore", async () => {
  const first = await plant("pa", "מפעל א");
  const home = await homePlantId();
  const b = await plant("pb", "מפעל ב");
  assert.notEqual(home, b.plantId, "plant B is not the home plant");
  const runId = `run-${id8()}`;
  await raw(`insert into backup_runs (id, day, status, run_url) values ($1, current_date, 'ok', 'https://github.com/o/r/actions/runs/77001')`, [runId]);
  await raw(`insert into backup_restores (id, plant_id, day, backup_run_id, requested_by, status, branch_name) values ($1, '', current_date, '77001', 'PA-RESTORER', 'done', 'restore-PA-BRANCH')`, [crypto.randomUUID()]);
  asUser(b.owner);
  const seen = await api.backupStatus();
  const text = JSON.stringify(seen);
  assert.ok(!text.includes(runId) && !text.includes("PA-RESTORER") && !text.includes("restore-PA-BRANCH"), `plant B sees the install's backups: ${text.slice(0, 300)}`);
  must(await api.setRestorePassword({ password: "restore-pass-b1", current: "" } as never));
  assert.match(await errorOf(() => api.restoreBackup({ id: runId, password: "restore-pass-b1" } as never)), /המפעל הראשי/);
  assert.equal((await raw(`select count(*)::int as n from backup_restores where backup_run_id = '77001'`))[0]!.n, 1, "no restore was requested");
  void first;
});

test("hole: the shared WhatsApp relay of the lunch module: a second plant with lunch on sees no relay computer or code to scan and can't replace its key", async () => {
  await plant("pa", "מפעל א");
  const b = await plant("pb", "מפעל ב");
  await raw(`insert into meal_relay_workers (worker_id, role, token_hash, token_created_at, seen_at, ok_at, wa_state, wa_state_at, qr, qr_at, version, computer)
             values ('pa-relay', 'primary', 'hash-a', now(), now(), now(), 'waiting_qr', now(), 'PA-QR-CODE', now(), '1', 'PA-COMPUTER')
             on conflict (worker_id) do update set wa_state = 'waiting_qr', qr = 'PA-QR-CODE', qr_at = now(), seen_at = now(), computer = 'PA-COMPUTER'`);
  await raw(`insert into meal_relay_workers (worker_id, role, token_hash, token_created_at) values ('gold-server', 'standby', 'standby-hash-a', now())
             on conflict (worker_id) do update set token_hash = 'standby-hash-a'`);
  asUser(b.owner);
  const view = await relay.mealsWorkers();
  assert.ok(!JSON.stringify(view).includes("PA-QR-CODE") && !JSON.stringify(view).includes("PA-COMPUTER"), `plant B sees the relay: ${JSON.stringify(view).slice(0, 300)}`);
  await errorOf(() => relay.createMealsWorkerKey());
  assert.equal((await raw(`select token_hash from meal_relay_workers where worker_id = 'gold-server'`))[0]!.token_hash, "standby-hash-a", "the shared standby key is unchanged");
});

test("an unpaired driver phone asking for the office number gets the home plant's, never another plant's", async () => {
  await plant("pa", "מפעל א");
  const home = await homePlantId();
  const b = await plant("pb", "מפעל ב");
  await raw(`insert into truck_settings (plant_id, office_phone) values ($1, '03-5550016') on conflict (plant_id) do update set office_phone = excluded.office_phone`, [home]);
  await raw(`insert into truck_settings (plant_id, office_phone) values ($1, '03-5550017') on conflict (plant_id) do update set office_phone = excluded.office_phone`, [b.plantId]);
  const res = await handleDriverApp(new Request("http://x/api/driver/office", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }), "office");
  assert.deepEqual(await res.json(), { phone: "03-5550016" });
});
