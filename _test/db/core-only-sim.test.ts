// the owner 9.12.2026: "תעשה סימולציה מלאה של תפקוד המערכת אם מפעילים רק את הליבה ששום דבר לא נפגע, או נתקע".
// One plant opened like the /start wizard with nothing optional (core-plant.ts), and the whole day of a factory run on it, step by step:
// customer + item by hand → order → release → every station → pallets / labels with no printer → ship → note → signed by hand → done →
// every list screen → the cron jobs. As owner, manager and worker. The steps share the plant and run in order.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pallet from "@/lib/mes/pallet-api";
import * as box from "@/lib/mes/box-api";
import { openCorePlant, optionalLeftovers, type CorePlant } from "./core-plant.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>, what = ""): T {
  if (!r.ok) throw new Error(`${what ? `${what}: ` : ""}expected ok, got: ${r.error}`);
  return r.data;
}

let P: CorePlant;
const S: { customer: string; item: string; jobNo: string; woId: string; orderId: string; pallets: string[]; deliveryId: string } = {
  customer: "לקוח ליבה בע״מ", item: "CORE-100", jobNo: "", woId: "", orderId: "", pallets: [], deliveryId: "",
};
const steps = async (woId: string) => (await raw(`select center_id, status from route_steps where work_order_id = $1 order by seq`, [woId])) as { center_id: string; status: string }[];
const wo = async (id: string) => ((await raw(`select * from work_orders where id = $1`, [id])) as any[])[0];

test("0. the plant is core only: no module, printer, mailbox, key, agent", async () => {
  P = await openCorePlant();
  assert.deepEqual(await optionalLeftovers(P.plantId), []);
  const profile = must(await api.bootstrap({ plantName: "" }));
  assert.equal(profile.plantId, P.plantId, "the owner lands in the plant, no demo plant is opened");
  assert.deepEqual(profile.modules?.filter?.((m: string) => !["gantt", "ops_center"].includes(m)) ?? [], []);
  const orders = (await raw(`select count(*)::int as n from orders where plant_id = $1`, [P.plantId])) as { n: number }[];
  assert.equal(orders[0]!.n, 0, "no demo rows");
});

test("1. customer and item by hand", async () => {
  asUser(P.admin);
  must(await api.createCustomer({ name: S.customer, taxId: "", address: "רחוב התעשייה 1", city: "חולון", phone: "03-5555555", paymentTerms: "שוטף + 30", contacts: [{ name: "דנה", phone: "050-0000000" }] }), "createCustomer");
  must(await api.createItem({ code: S.item, description: "קופסה ליבה", customer: S.customer } as never), "createItem");
});

test("2. an order opened on the order screen", async () => {
  asUser(P.admin);
  const r = must(
    await api.createPurchaseOrder({
      customer: S.customer, orderNo: "PO-CORE-1", dueDate: "2027-01-20", orderSource: "הזמנת רכש", sourceRef: "", spec: {},
      lines: [{ itemCode: S.item, description: "קופסה ליבה", qty: 2000, unitPrice: "1.20", due: "", details: "" }], registerCustomer: false,
    } as never),
    "createPurchaseOrder",
  );
  assert.equal(r.jobNos.length, 1);
  S.jobNo = r.jobNos[0]!;
  const open = must(await api.listOpenOrders());
  const row = (open as any[]).find((o) => o.jobNo === S.jobNo) ?? (open as any).rows?.find?.((o: any) => o.jobNo === S.jobNo);
  assert.ok(row, "the job waits on the open screen");
  S.orderId = row.id ?? row.orderId;
});

test("3. release with a route from the plant's stages", async () => {
  asUser(P.production);
  const { id } = must(await api.advanceOrder({ orderId: S.orderId, qty: 2000, gross: 2100 }), "advanceOrder");
  S.woId = id;
  must(await api.saveRoute({ woId: id, centers: ["prepress", "paper", "print", "die", "glue", "pack", "ship"] }), "saveRoute");
  must(await api.releaseWork([id]), "releaseWork");
  assert.equal((await steps(id)).find((s) => s.status === "active")?.center_id, "prepress", "released: waits at prepress");
});

test("4. prepress passes the job on with no printer: the job moves, the screen says why nothing printed", async () => {
  asUser(P.production);
  const r = must(await api.passPrepress(S.woId), "passPrepress");
  assert.equal(r.sign, null);
  assert.match(r.signNote, /אין מדפסת/);
  assert.equal((await steps(S.woId)).find((s) => s.status === "active")?.center_id, "print", "paper skipped, waits at print");
});

test("5. print: queue, setup, run, a partial pallet with no printer, the rest advances", async () => {
  asUser(P.worker);
  const q = must(await api.listQueue("print"), "listQueue print");
  assert.ok((q as any[]).some((r) => r.woId === S.woId || r.id === S.woId), "the job is in the print queue");
  must(await api.getStation({ woId: S.woId, center: "print" } as never), "getStation print");
  must(await api.startSetup({ woId: S.woId, machineId: P.machine.print! }), "startSetup print");
  must(await api.startRun(S.woId), "startRun print");
  // no printer: the window sends print:false, the pallet is recorded and can be printed later from "שחזור שלט"
  const p1 = must(await pallet.createPallet({ woId: S.woId, qty: 800, print: false, kind: "split" }), "partial pallet print");
  S.pallets.push(p1.destWoId ?? p1.destWoNo);
  must(await api.finishStep({ woId: S.woId, good: null, scrap: 0 } as never), "finishStep print (advance the rest)");
  assert.equal((await steps(S.woId)).find((s) => s.status === "active")?.center_id, "die");
});

test("6. die-cut in a plant that does not use the die store: no DOT does not stop the floor", async () => {
  asUser(P.worker);
  const st = must(await api.getStation({ woId: S.woId, center: "die" } as never), "getStation die");
  assert.equal((st as any).dieProblem ?? "", "", "no red 'waiting for a die' line");
  must(await api.startSetup({ woId: S.woId, machineId: P.machine.die! }), "startSetup die");
  must(await api.startRun(S.woId), "startRun die");
  must(await api.finishStep({ woId: S.woId, good: null, scrap: 20 } as never), "finishStep die");
  assert.equal((await steps(S.woId)).find((s) => s.status === "active")?.center_id, "glue");
});

test("7. glue: container labels with no printer are recorded, a reprint works, the labelled goods leave on a pallet", async () => {
  asUser(P.worker);
  must(await api.startSetup({ woId: S.woId, machineId: P.machine.glue! }), "startSetup glue");
  must(await api.startRun(S.woId), "startRun glue");
  const batch = must(await box.createBoxLabels({ woId: S.woId, totalQty: 400, unitsPerBox: 100, spool: false } as never), "createBoxLabels");
  assert.ok((batch as any).boxes?.length || (batch as any).count, "labels recorded");
  must(await box.reprintLabel({ woId: S.woId, spool: false } as never), "reprint labels");
  const p2 = must(await pallet.createPallet({ woId: S.woId, qty: 400, print: false, kind: "split" }), "pallet of labelled goods");
  S.pallets.push(p2.destWoNo);
  const signs = must(await pallet.listPallets(S.woId), "listPallets (restore sign)");
  assert.ok(signs.length >= 1, "the sign can be printed later");
  must(await api.finishStep({ woId: S.woId, good: null, scrap: 0 } as never), "finishStep glue");
  assert.equal((await steps(S.woId)).find((s) => s.status === "active")?.center_id, "pack");
});

test("8. pack: report only, the last pallet goes to shipping", async () => {
  asUser(P.worker);
  const left = Number((await wo(S.woId)).qty);
  const p3 = must(await pallet.createPallet({ woId: S.woId, qty: left, print: false, kind: "split" }), "pack pallet");
  S.pallets.push(p3.destWoNo);
  const mine = (await raw(`select w.wo_no, rs.center_id from work_orders w join route_steps rs on rs.work_order_id = w.id and rs.status = 'active' where w.plant_id = $1 and w.wo_no like $2`, [P.plantId, `${S.jobNo}/%`])) as { wo_no: string; center_id: string }[];
  assert.ok(mine.some((r) => r.center_id === "ship"), `a pallet waits for shipping: ${JSON.stringify(mine)}`);
});

/** a sub-job through the rest of its route, station by station, by the worker */
async function runThrough(woNo: string) {
  for (let i = 0; i < 8; i++) {
    const row = ((await raw(`select w.id, rs.center_id from work_orders w join route_steps rs on rs.work_order_id = w.id and rs.status = 'active' where w.plant_id = $1 and w.wo_no = $2`, [P.plantId, woNo])) as { id: string; center_id: string }[])[0];
    if (!row || row.center_id === "ship") return row;
    asUser(P.worker);
    if (row.center_id === "pack") {
      const left = Number((await wo(row.id)).qty);
      must(await pallet.createPallet({ woId: row.id, qty: left, print: false, kind: "split" }), `pack ${woNo}`);
      return row;
    }
    must(await api.startSetup({ woId: row.id, machineId: P.machine[row.center_id]! }), `setup ${woNo} at ${row.center_id}`);
    must(await api.startRun(row.id), `run ${woNo}`);
    must(await api.finishStep({ woId: row.id, good: null, scrap: 0 } as never), `finish ${woNo} at ${row.center_id}`);
  }
}

test("9. the pallets that left early run the rest of the route", async () => {
  for (const no of S.pallets.slice(0, 2)) await runThrough(no);
  const waiting = (await raw(`select w.wo_no from work_orders w join route_steps rs on rs.work_order_id = w.id and rs.status = 'active' and rs.center_id = 'ship' where w.plant_id = $1`, [P.plantId])) as { wo_no: string }[];
  assert.ok(waiting.length >= 3, `pallets at shipping: ${waiting.map((w) => w.wo_no).join(", ")}`);
});

test("10. ship: the warehouse keeper scans the pallets and issues one note, no printer, no Hashavshevet", async () => {
  asUser(P.admin);
  must(await api.listShipCandidates(), "listShipCandidates");
  asUser(P.shipWorker);
  const waiting = (await raw(`select w.wo_no from work_orders w join route_steps rs on rs.work_order_id = w.id and rs.status = 'active' and rs.center_id = 'ship' where w.plant_id = $1 order by w.wo_no`, [P.plantId])) as { wo_no: string }[];
  let scanId = "";
  for (const w of waiting) {
    const r = must(await api.scanPallet({ code: w.wo_no, samePlace: true } as never), `scan ${w.wo_no}`) as any;
    scanId = r.scanId ?? r.draft?.id ?? r.scan?.id ?? scanId;
  }
  if (!scanId) scanId = ((await raw(`select id from ship_scans where plant_id = $1 and closed_at is null`, [P.plantId])) as { id: string }[])[0]!.id;
  // the screen asks the carton weight once per item (a question, not a block), then issues
  const ask = must(await api.confirmScanDraft({ scanId, weights: {}, hsCode: "" } as never), "confirmScanDraft") as any;
  const done = ask.kind === "need" ? (must(await api.confirmScanDraft({ scanId, weights: { [S.item]: 4.5 }, hsCode: "" } as never), "confirm with weight") as any) : ask;
  assert.equal(done.kind, "done", JSON.stringify(done).slice(0, 300));
  S.deliveryId = done.deliveryId;
  const d = ((await raw(`select status, hash_status from deliveries where id = $1`, [S.deliveryId])) as any[])[0];
  assert.equal(d.status, "issued");
});

test("11. signed by hand (no driver app, no WhatsApp): the job is done", async () => {
  asUser(P.admin);
  const doc = must(await api.getDelivery(S.deliveryId), "getDelivery");
  assert.ok(doc);
  const reasons = (await import("@/lib/mes/dispatch.server")).DELIVERED_REASONS as readonly string[];
  must(await api.markDelivered({ ids: [S.deliveryId], reason: reasons[1] }), "markDelivered");
  const d = ((await raw(`select status, pod_method from deliveries where id = $1`, [S.deliveryId])) as any[])[0];
  assert.equal(d.status, "shipped");
  const jobs = (await raw(`select wo_no, status from work_orders where plant_id = $1 and (wo_no = $2 or wo_no like $3) and status not in ('done', 'cancelled')`, [P.plantId, S.jobNo, `${S.jobNo}/%`])) as any[];
  assert.deepEqual(jobs, [], "every part of the job is closed");
});

/** one more order line, by the admin, on the order screen; returns its order row id */
async function orderLine(item: string, qty: number, po: string) {
  asUser(P.admin);
  const r = must(
    await api.createPurchaseOrder({
      customer: S.customer, orderNo: po, dueDate: "2027-01-25", orderSource: "הזמנת רכש", sourceRef: "", spec: {},
      lines: [{ itemCode: item, description: `מוצר ${item}`, qty, unitPrice: "2", due: "", details: "" }], registerCustomer: false,
    } as never),
    `order ${item}`,
  );
  const row = ((await raw(`select id from orders where plant_id = $1 and job_no = $2`, [P.plantId, r.jobNos[0]])) as { id: string }[])[0]!;
  return row.id;
}

test("12. a combination: two lines on one sheet, split at the die (no DOT, no die store)", async () => {
  const a = await orderLine("CORE-A", 1000, "PO-CORE-2");
  const b = await orderLine("CORE-B", 1000, "PO-CORE-3");
  asUser(P.production);
  const comb = must(await api.mergeOrders({ name: "", parts: [{ orderId: a, qty: 1000, ups: 1 }, { orderId: b, qty: 1000, ups: 1 }] }), "mergeOrders");
  must(await api.saveRoute({ woId: comb.id, centers: ["print", "die", "pack", "ship"] }), "saveRoute combo");
  must(await api.releaseWork([comb.id]), "release combo");
  asUser(P.worker);
  must(await api.startSetup({ woId: comb.id, machineId: P.machine.print! }), "combo print setup");
  must(await api.startRun(comb.id));
  must(await api.finishStep({ woId: comb.id, good: null, scrap: 0 } as never), "combo print finish");
  must(await api.startSetup({ woId: comb.id, machineId: P.machine.die! }), "combo die setup");
  must(await api.startRun(comb.id));
  must(await api.finishStep({ woId: comb.id, good: null, scrap: 0 } as never), "combo die finish (split)");
  const kids = (await raw(`select w.wo_no, rs.center_id from wo_parts p join work_orders w on w.id = p.child_wo_id join route_steps rs on rs.work_order_id = w.id and rs.status = 'active' where p.parent_wo_id = $1`, [comb.id])) as { wo_no: string; center_id: string }[];
  assert.equal(kids.length, 2, `both children left the die: ${JSON.stringify(kids)}`);
  assert.ok(kids.every((k) => k.center_id === "pack"));
});

test("13. a two-sided job opens both sides and releases (the plant has no mounting stage)", async () => {
  const id = await orderLine("CORE-2S", 500, "PO-CORE-4");
  asUser(P.production);
  const { id: woA } = must(await api.advanceOrder({ orderId: id, qty: 500, gross: 500, jobType: "דו צדדי" }), "advance two-sided");
  const sideB = ((await raw(`select id, wo_no from work_orders where plant_id = $1 and wo_no like '%D' and linked <> ''`, [P.plantId])) as { id: string; wo_no: string }[])[0];
  assert.ok(sideB, "side B opened");
  must(await api.saveRoute({ woId: woA, centers: ["print", "die", "pack", "ship"] }), "route side A");
  must(await api.saveRoute({ woId: sideB!.id, centers: ["print"] }), "route side B");
  must(await api.releaseWork([woA, sideB!.id]), "release both sides");
});

test("14. over-report at the first station asks, and undo goes back one step", async () => {
  const id = await orderLine("CORE-OV", 1000, "PO-CORE-5");
  asUser(P.production);
  const { id: woId } = must(await api.advanceOrder({ orderId: id, qty: 1000, gross: 1000 }));
  must(await api.saveRoute({ woId, centers: ["print", "pack", "ship"] }));
  must(await api.releaseWork([woId]));
  asUser(P.worker);
  must(await api.startSetup({ woId, machineId: P.press2 }), "the second press");
  must(await api.startRun(woId));
  const over = await pallet.createPallet({ woId, qty: 1300, print: false, kind: "split" });
  assert.equal(over.ok, false, "30% over is asked first");
  must(await pallet.createPallet({ woId, qty: 1300, print: false, kind: "split", overOk: true } as never), "approved over-report");
  const moves = must(await api.getInquiry(woId)).movements;
  const last = moves.find((m) => m.kind === "pallet")!;
  asUser(P.production);
  must(await api.undoMovement({ id: last.id, reason: "בדיקה" }), "undo the pallet");
  assert.equal((await steps(woId))[0]!.status, "active", "back at the press");
});

type Call = { name: string; run: () => Promise<R<unknown>>; who: ("owner" | "admin" | "production" | "worker" | "shipWorker")[] };

/** every screen's first read, by who opens it. Each must answer, and none may write Gold Letter's setup into the new plant */
async function screenCalls(): Promise<Call[]> {
  const brief = await import("@/lib/mes/brief-api");
  const printer = await import("@/lib/mes/printer-api");
  const control = await import("@/lib/mes/control-api");
  const lookup = await import("@/lib/mes/api/lookup");
  const home = await import("@/lib/mes/api/home");
  const people = await import("@/lib/mes/api/people");
  const stages = await import("@/lib/mes/api/stages");
  const desk = await import("@/lib/mes/api/delivery-desk");
  const mail = await import("@/lib/mes/api/mail");
  const hq = await import("@/lib/mes/api/hash-query");
  const tasks = await import("@/lib/mes/api/tasks");
  const live = await import("@/lib/mes/api/live");
  const ops = await import("@/modules/ops_center/api");
  const gantt = await import("@/modules/gantt/api");
  const dies = await import("@/lib/mes/api/dies");
  const quotes = await import("@/lib/mes/quote-api");
  const mats = await import("@/lib/mes/api/materials");
  const mgr = ["owner", "admin", "production"] as Call["who"];
  const any: any = (f: unknown) => f as (x?: unknown) => Promise<R<unknown>>;
  return [
    { name: "home roleHome", run: () => any(home.roleHome)(), who: mgr },
    { name: "today floorStats", run: () => any(home.floorStats)(), who: mgr },
    { name: "today dot", run: () => any(home.todayDot)(), who: mgr },
    { name: "bell taskBadge", run: () => any(tasks.taskBadge)(), who: [...mgr, "worker", "shipWorker"] },
    { name: "tasks list", run: () => any(tasks.listTasks)({}), who: [...mgr, "worker"] },
    { name: "my reminders", run: () => any(mail.myReminders)(), who: [...mgr, "worker"] },
    { name: "live board", run: () => any(live.liveBoard)(), who: mgr },
    { name: "live stations", run: () => any(live.liveStations)(), who: mgr },
    { name: "brief", run: () => any(brief.dailyBrief)(), who: mgr },
    { name: "open screen", run: () => any(api.listOpenOrders)(), who: ["owner", "admin", "production"] },
    { name: "release screen", run: () => any(api.listRelease)(), who: ["owner", "admin", "production"] },
    { name: "lookup search", run: () => any(lookup.searchJobs)({ q: S.jobNo }), who: mgr },
    { name: "job card", run: () => any(lookup.getJobCard)(S.woId), who: [...mgr, "worker"] },
    { name: "inquiry", run: () => any(api.getInquiry)(S.woId), who: [...mgr, "worker"] },
    { name: "chart", run: () => any(api.loadChart)(), who: mgr },
    { name: "ship candidates", run: () => any(api.listShipCandidates)(), who: ["owner", "admin"] },
    { name: "notes list", run: () => any(desk.searchDeliveries)({}), who: ["owner", "admin"] },
    { name: "note screen", run: () => any(api.getDelivery)(S.deliveryId), who: ["owner", "admin"] },
    { name: "customers", run: () => any(api.listCustomers)(), who: ["owner", "admin"] },
    { name: "items", run: () => any(api.listItemsPage)({}), who: ["owner", "admin"] },
    { name: "opened orders", run: () => any(api.listOpenedOrders)({}), who: ["owner", "admin"] },
    { name: "approvals (no mailbox)", run: () => any(mail.listProposals)({}), who: ["owner"] },
    { name: "mailboxes (none)", run: () => any(mail.listMailboxes)(), who: ["owner"] },
    { name: "hash info (not connected)", run: () => any(hq.hashInfo)(), who: ["owner"] },
    { name: "people", run: () => any(people.listPeople)(), who: ["owner", "admin"] },
    { name: "stages", run: () => any(stages.listStageSetup)(), who: ["owner"] },
    { name: "printer setup (none)", run: () => any(printer.listPrinterSetup)(), who: ["owner"] },
    { name: "floor printers (none)", run: () => any(printer.listFloorPrinters)(), who: [...mgr, "worker"] },
    { name: "office printer (none)", run: () => any(printer.officePrinter)(), who: ["owner", "admin"] },
    { name: "control board", run: () => any(control.loadControl)(), who: ["owner"] },
    { name: "ops center", run: () => any(ops.getOpsCenter)(), who: ["owner", "admin"] },
    { name: "gantt", run: () => any(gantt.loadGantt)({}), who: ["owner", "production"] },
    { name: "die store (empty)", run: () => any(dies.listDies)({}), who: ["owner", "production"] },
    { name: "waiting for a die", run: () => any(dies.waitingForDie)(), who: ["owner", "production"] },
    { name: "quotes", run: () => any(quotes.listQuotes)({}), who: ["owner", "admin"] },
    { name: "station materials", run: () => any(mats.listMaterials)("glue"), who: ["worker", "production"] },
    { name: "worker queue print", run: () => any(api.listQueue)("print"), who: ["worker", "production"] },
    { name: "worker queue die", run: () => any(api.listQueue)("die"), who: ["worker", "production"] },
  ];
}

test("15. every screen opens, for each role, with nothing optional; and opening them writes no setup into the plant", async () => {
  const ids = { owner: P.owner, admin: P.admin, production: P.production, worker: P.worker, shipWorker: P.shipWorker } as const;
  const bad: string[] = [];
  for (const c of await screenCalls()) {
    for (const who of c.who) {
      asUser(ids[who]);
      try {
        const r = await c.run();
        if (!r.ok) bad.push(`${c.name} as ${who}: ${r.error}`);
      } catch (e) {
        bad.push(`${c.name} as ${who}: threw ${e instanceof Error ? e.message : String(e)}`);
      }
    }
  }
  assert.deepEqual(bad, []);
  assert.deepEqual(await optionalLeftovers(P.plantId), [], "no printer / module / key appeared by opening screens");
  // the note screen of a plant with no Hashavshevet says nothing about Hashavshevet
  asUser(P.admin);
  const doc = must(await api.getDelivery(S.deliveryId));
  assert.deepEqual([doc.hashOn, doc.hashPreview, doc.hashDoc, doc.hashPrm], [false, null, "", ""]);
  // and the notes screen has no "חשבשבת" tab (the flag comes with the tab counts the screen already reads)
  assert.equal(must(await api.stockCounts()).hashOn, false);
});

test("15a. a module that is off answers with a clear refusal, not an error", async () => {
  asUser(P.owner);
  const purchasing = await import("@/modules/purchasing/api");
  const r = (await (purchasing.purchaseSettingsGet as unknown as () => Promise<R<unknown>>)()) as R<unknown>;
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /מודול .* לא פעיל במפעל/);
});

test("15b. a material request with no mailbox: saved, in the office tasks, and the screen says so (no red error, no dead resend)", async () => {
  asUser(P.worker);
  const r = must(await api.requestMaterial({ centerId: "glue", materialId: "", name: "דבק פלסטי", photo: "data:image/png;base64,iVBORw0KGgo=", qty: 3 } as never), "requestMaterial");
  assert.deepEqual([r.sent, r.error, (r as { tasked?: boolean }).tasked, r.view.mail], [false, "", true, false]);
  const t = (await raw(`select count(*)::int as n from tasks where plant_id = $1 and id like 'material-%'`, [P.plantId])) as { n: number }[];
  assert.equal(t[0]!.n, 1, "the office got the task");
});

test("15c. a plant connected to Hashavshevet still sees it on the note screen (אות הזהב unchanged)", async () => {
  const { plantUsesHash } = await import("@/lib/mes/api/delivery");
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  assert.equal(await plantUsesHash(sql, P.plantId), false);
  const other = await openCorePlant("מפעל עם חשבשבת");
  await raw(`insert into hash_sync (plant_id, token_hash) values ($1, $2)`, [other.plantId, `h-${crypto.randomUUID()}`]);
  assert.equal(await plantUsesHash(sql, other.plantId), true, "a key");
  const third = await openCorePlant("מפעל ייצוא ידני");
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status, hash_sent_at) values ($1, $2, '26/M99999', 'x', 'issued', now())`, [crypto.randomUUID(), third.plantId]).catch(() => undefined);
  const exported = ((await raw(`select count(*)::int as n from deliveries where plant_id = $1`, [third.plantId])) as { n: number }[])[0]!.n;
  if (exported) assert.equal(await plantUsesHash(sql, third.plantId), true, "a note already exported by hand");
  asUser(P.owner);
});

test("16. the cron jobs run with this plant among the others: nothing fails, nothing is written into it", async () => {
  const before = async () => Object.fromEntries(
    await Promise.all(["tasks", "alerts_log", "plant_modules", "printers", "mail_events", "purchase_orders", "meal_orders", "notify_events", "control_snapshots"].map(async (t) => [t, ((await raw(`select count(*)::int as n from ${t} where plant_id = $1`, [P.plantId]).catch(() => [{ n: -1 }])) as { n: number }[])[0]!.n])),
  );
  const was = await before();
  const errors: string[] = [];
  const step = async (name: string, fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      errors.push(`${name}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const control = await import("@/lib/mes/control-api");
  const ids = await control.regularPlantIds();
  assert.ok(ids.includes(P.plantId), "a core plant is a regular plant for the nightly jobs");
  await step("nightly snapshot", () => control.nightlySnapshot());
  await step("photo bench", async () => (await import("@/lib/mes/ai/photo-bench.server")).nightlyPhotoBench(P.plantId));
  // release-1209: trial care moved into the trial_demo module (#466); the cron reaches it through the hook
  await step("trial care", async () => (await import("@/lib/mes/trial-hook")).trialHousekeepingTick(new Date(), "https://example.test"));
  await step("sentry digest", async () => (await import("@/lib/mes/alerts/sentry.server")).sentryDigest(new Date()));
  await step("purchase req (full)", async () => (await import("@/lib/mes/purchase-req-hook")).purchaseReqTick(ids, true));
  await step("purchase req (tick)", async () => (await import("@/lib/mes/purchase-req-hook")).purchaseReqTick(ids, false));
  await step("model reeval", async () => (await import("@/lib/mes/ai/model-reeval.server")).nightlyReeval(ids, new Date(), 2_000));
  await step("mail pull", async () => (await import("@/lib/mes/mail/cron-pull.server")).cronMailPull());
  await step("meals tick", async () => (await import("@/modules/meals/server/automation.server")).tick());
  await step("notify tick", async () => (await import("@/modules/notify/server/notify.server")).notifyTick());
  // the batch's new crons (release-1209): support issues (#479) and attendance alerts (#461), as api/control runs them
  await step("support tick", async () => (await import("@/lib/mes/support-mail.server")).supportTick({ scan: true }));
  await step("attendance tick", async () => (await import("@/modules/attendance/server/alerts-tick.server")).attendanceTick());
  await step("wa-sign flush", async () => (await import("@/lib/mes/wa-sign.server")).flushPending(await (await import("@/lib/db")).getSql(), "https://example.test"));
  assert.deepEqual(errors, []);
  const now = await before();
  // the nightly snapshot of the control board is the one row a plant is meant to get
  delete (now as Record<string, number>).control_snapshots;
  delete (was as Record<string, number>).control_snapshots;
  assert.deepEqual(now, was, "the jobs wrote nothing into the core plant");
});

