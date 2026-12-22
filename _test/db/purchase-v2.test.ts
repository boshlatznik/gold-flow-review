// PURCHASING-V2 (הבעלים 1.12.2026, docs/specs/purchasing-v2.md, תשובות ה־CTO 1.12): ח״צ להצמדה מתוך הפקע, דרישות רכש, טיוטה לכל ספק,
// משימות למנהל הדפוס / הייצור / התחנה, מעבר למשרד, פריטים וספקים חדשים במק״ט זמני, הפריטים של כל ספק וביצועים.
// הכללים הטהורים (rules/board.ts, rules/supplier-kpi.ts) והזרימה במסד. שום דבר לא נשלח לספק ולא נכתב לחשבשבת.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as mods from "@/modules/api";
import * as v2 from "@/modules/purchasing/api-v2";
import { requireMember } from "@/lib/mes/api/core";
import { autoRoute, boardFromTraits, boardKey, boardName, boardSheets, escalateAt, fluteOf, isTempKey, netNeeds, orderQty, qtyReason, tempKey } from "@/modules/purchasing/rules/board";
import { leadDays, onTime, priceChange, qtyAccuracy, type KpiLine } from "@/modules/purchasing/rules/supplier-kpi";
import { checkOrder } from "@/modules/purchasing/rules/order";
import * as rq from "@/modules/purchasing/server/requisitions.server";
import * as sup from "@/modules/purchasing/server/suppliers.server";
import { approveOrder, cancelOrder, loadOrder } from "@/modules/purchasing/server/orders.server";
import type { PurchaseLine } from "@/modules/purchasing/rules/status";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const err = (r: R<unknown>) => (r.ok ? "" : r.error);

test("board from the mount traits: kind and colour, flute E unless B is written, size from the mount or the paper sheet, one key per physical sheet", () => {
  const paper = { w: 720, l: 1020 };
  const a = boardFromTraits({ type: 'ח"צ חום', flute: "ארוך" }, paper);
  assert.ok(a.spec);
  assert.deepEqual(a.spec, { kind: "ח״צ", colour: "חום", flute: "E", w: 720, l: 1020 });
  assert.equal(boardName(a.spec!), "ח״צ חום E 72×102");
  const b = boardFromTraits({ type: "ח״צ חום", size: "102/72" }, null);
  assert.equal(boardKey(a.spec!), boardKey(b.spec!), "same sheet in another spelling and order = same key");
  assert.equal(boardFromTraits({ type: 'ח"צ לבן', note: "גל B" }, paper).spec?.flute, "B", "B only when written");
  assert.equal(fluteOf("ח״צ חום", "", "בלי הערות"), "E");
  assert.equal(boardFromTraits({ type: "לא" }, paper).why, "none");
  assert.equal(boardFromTraits({ type: "" }, paper).why, "none");
  assert.equal(boardFromTraits({ type: "כן" }, paper).why, "kind", "'כן' does not say which board: a person completes it");
  assert.equal(boardFromTraits({ type: 'ח"צ' }, paper).why, "kind", "ח״צ without a colour is not orderable");
  assert.equal(boardFromTraits({ type: 'ח"צ חום' }, null).why, "size");
  assert.equal(boardFromTraits({ type: "קרטון דחוס" }, paper).spec?.flute, "", "pressed board has no flute");
  assert.equal(boardFromTraits({ type: "לוח" }, paper).spec?.kind, "לוח");
  assert.notEqual(boardKey(a.spec!), boardKey(boardFromTraits({ type: 'ח"צ לבן' }, paper).spec!), "another colour is another board");
});

test("quantities: printed sheets after print waste + mount waste (3% default), rounded to the pack and the minimum, with the reason", () => {
  assert.equal(boardSheets(4060, 3), 4182);
  assert.equal(boardSheets(1000, 0), 1000);
  assert.equal(boardSheets(1000, Number.NaN), 1030, "a broken setting falls back to 3%");
  assert.equal(boardSheets(0, 3), 0);
  assert.equal(orderQty(7130, 500, null), 7500);
  assert.equal(orderQty(1240, 500, 500), 1500);
  assert.equal(orderQty(120, 500, 1000), 1000, "the minimum, in whole packs");
  assert.equal(orderQty(980, null, null), 980);
  assert.equal(orderQty(0, 500, 500), 0);
  assert.equal(qtyReason(7130, 7500, 500, null), "עוגל לאריזה של 500");
  assert.equal(qtyReason(120, 1000, 500, 1000), "מינימום להזמנה 1,000");
  assert.equal(qtyReason(980, 980, null, null), "");
});

test("auto route (CTO 1.12): preferred supplier + known price + real item key → straight to a draft; anything else → requisition + task", () => {
  assert.equal(autoRoute({ preferredSupplier: "60245", price: 1.84, itemKey: "71020" }), "draft");
  assert.equal(autoRoute({ preferredSupplier: "", price: 1.84, itemKey: "71020" }), "proposed");
  assert.equal(autoRoute({ preferredSupplier: "60245", price: 0, itemKey: "71020" }), "proposed");
  assert.equal(autoRoute({ preferredSupplier: "60245", price: 2, itemKey: "NEW-0007" }), "proposed");
  assert.equal(autoRoute({ preferredSupplier: "60245", price: 2, itemKey: "" }), "proposed");
  assert.ok(isTempKey(tempKey(7)) && tempKey(7) === "NEW-0007" && !isTempKey("71020"));
});

test("escalation time: today at the hour (Israel), else the next workday at that hour", () => {
  // 1.12.2026 07:00 Israel (05:00Z) → 10:00 Israel the same day = 08:00Z
  assert.equal(escalateAt(new Date("2026-12-01T05:00:00Z"), 10).toISOString(), "2026-12-01T08:00:00.000Z");
  // 11:00 Israel → tomorrow 10:00
  assert.equal(escalateAt(new Date("2026-12-01T09:00:00Z"), 10).toISOString(), "2026-12-02T08:00:00.000Z");
  // Friday 4.12.2026 after the hour, Saturday is not a workday → Sunday 6.12
  const workday = (d: Date) => d.getUTCDay() !== 5 && d.getUTCDay() !== 6;
  assert.equal(escalateAt(new Date("2026-12-03T12:00:00Z"), 10, workday).toISOString(), "2026-12-06T08:00:00.000Z");
  // summer time (UTC+3): 1.7.2026 06:00Z = 09:00 Israel → 10:00 Israel = 07:00Z
  assert.equal(escalateAt(new Date("2026-07-01T06:00:00Z"), 10).toISOString(), "2026-07-01T07:00:00.000Z");
});

test("netting: free stock to the nearest job first, the rest is missing", () => {
  const c = netNeeds(
    [
      { woId: "late", key: "k", need: 3000, due: "2026-12-20" },
      { woId: "soon", key: "k", need: 2000, due: "2026-12-05" },
      { woId: "other", key: "x", need: 100, due: null },
    ],
    new Map([["k", 2500]]),
    [],
  );
  const by = Object.fromEntries(c.map((x) => [x.woId, x]));
  assert.deepEqual([by.soon!.fromStock, by.soon!.missing], [2000, 0]);
  assert.deepEqual([by.late!.fromStock, by.late!.missing], [500, 2500]);
  assert.equal(by.other!.missing, 100);
});

test("supplier KPIs: on time against the confirmed date else the requested one; open and past due = late; median lead time; price change weighted; qty accuracy", () => {
  const L = (o: Partial<KpiLine>): KpiLine => ({ itemKey: "a", date: "2026-11-01", due: "2026-11-10", confirmed: null, receivedAt: "2026-11-09", qty: 100, open: 0, received: 100, price: 2, ...o });
  const lines = [
    L({}),
    L({ receivedAt: "2026-11-12" }),
    L({ confirmed: "2026-11-15", receivedAt: "2026-11-12" }),
    L({ open: 100, received: 0, receivedAt: null, due: "2026-11-20" }),
    L({ open: 100, received: 0, receivedAt: null, due: "2026-12-20" }),
    L({ due: null }),
  ];
  const r = onTime(lines, "2026-12-01");
  assert.deepEqual([r.onTime, r.total, r.late, r.pct], [2, 4, 1, 50]);
  assert.equal(leadDays([L({ receivedAt: "2026-11-05" }), L({ receivedAt: "2026-11-07" }), L({ receivedAt: "2026-11-11" })]), 6);
  assert.equal(leadDays([L({ received: 0, receivedAt: null })]), null);
  assert.equal(priceChange([L({ date: "2026-07-01", price: 2 }), L({ date: "2026-11-01", price: 2.1 })], "2026-06-01"), 5);
  assert.equal(priceChange([L({ price: 2 })], "2026-06-01"), null, "one price is no change");
  assert.equal(qtyAccuracy([L({}), L({ received: 90 })]), 50);
});

test("a temporary item key stops approval (the office opens it in Hashavshevet first)", () => {
  const head = { supplierKey: "60245", supplierName: "ספק", due: null, note: "", internalNote: "", urgency: "regular" as const };
  const line = { itemKey: "NEW-0007", itemName: "ח״צ", details: "", qty: 10, unit: "גיליון", price: 2, currency: 'ש"ח', due: null, requestId: null, jobNo: "", lastPrice: null, lastCurrency: null, lastNumber: null, lastDate: null };
  const c = checkOrder(head as never, [line as never]);
  assert.ok(c.stop.some((s) => s.includes("מק\"ט זמני NEW-0007")), c.stop.join(" | "));
  assert.equal(checkOrder(head as never, [{ ...line, itemKey: "71020" } as never]).stop.length, 0);
});

// ───────────── במסד ─────────────

async function setup() {
  const owner = `pv-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: "מפעל הצמדה" }));
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  const mount = ((await raw(`select id from machines where plant_id = $1 and center_id = 'mount' limit 1`, [p.plantId]))[0] as { id: string } | undefined)?.id;
  assert.ok(mount, "the seeded plant has a mount machine");
  const u = `sl${crypto.randomUUID().slice(0, 4)}`;
  must(await api.createOperator({ name: "עובד הצמדה", username: u, password: "12345678", role: "operator", machineIds: [mount] }));
  const worker = ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = 'עובד הצמדה' and m.plant_id = $1`, [p.plantId]))[0] as { user_id: string }).user_id;
  const pm = `pm-${crypto.randomUUID().slice(0, 6)}@t.test`;
  must(await api.createOperator({ name: "מנהל דפוס", email: pm, password: "12345678", role: "manager", roles: ["print"] } as never));
  const printMgr = ((await raw(`select id from "user" where email = $1`, [pm]))[0] as { id: string }).id;
  let n = 0;
  /** פקע עם שלב הדפסה והצמדה; הכמות בגיליונות (qty_in_sheets) */
  const wo = async (o: { sheets: number; due: string; mount?: Record<string, string>; status?: string; mountStatus?: string }) => {
    n++;
    const orderId = crypto.randomUUID();
    const id = crypto.randomUUID();
    const jobNo = `${Math.floor(Math.random() * 1e6)}${n}`;
    await raw(
      `insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec, center_traits)
       values ($1, $2, $3, 'PO1', 'לקוח', 'IT1', 'מגש', $4, $4, $4, $5, $6, '{}', $7)`,
      [orderId, p.plantId, jobNo, o.sheets, o.due, owner, JSON.stringify({ paper: { material: "בריסטול", gsm: "300", sheetSize: "72/102" }, mount: o.mount ?? { type: 'ח"צ חום', flute: "ארוך" } })],
    );
    // הברוטו גבוה מהנטו: הח״צ מחושב מהנטו (אחרי פחת הדפוס)
    await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, qty_in_sheets, created_by) values ($1, $2, $3, $4, $5, $6, $7, true, $8)`, [
      id,
      p.plantId,
      jobNo,
      orderId,
      o.sheets,
      Math.round(o.sheets * 1.1),
      o.status ?? "released",
      owner,
    ]);
    await raw(`insert into route_steps (id, work_order_id, seq, center_id, status) values ($1, $2, 1, 'print', 'active'), ($3, $2, 2, 'mount', $4)`, [crypto.randomUUID(), id, crypto.randomUUID(), o.mountStatus ?? "pending"]);
    return { id, no: jobNo };
  };
  const sql = await getSql();
  const member = () => requireMember(owner);
  return { p, owner, worker, printMgr, wo, sql, member };
}

const tasksOf = async (plantId: string, like: string) =>
  (await raw(`select id, title, description, admin_note, assignee_role, status, priority from tasks where plant_id = $1 and id like $2 order by id`, [plantId, like])) as {
    id: string;
    title: string;
    description: string;
    admin_note: string | null;
    assignee_role: string;
    status: string;
    priority: string;
  }[];

test("a shortage with no preferred supplier: one requisition per job + board, a task to print+production and one to the mount station (no price, no supplier), no draft; the press at the station is the same row and goes to a draft", async () => {
  const { p, owner, worker, wo, sql } = await setup();
  const j = await wo({ sheets: 4060, due: "2026-12-06" });
  const r1 = await rq.raiseRequisitions(sql, p.plantId, undefined, new Date("2026-12-01T05:00:00Z"));
  assert.equal(r1.raised, 1);
  assert.equal(r1.drafted, 0);
  const reqs = (await raw(`select * from purchase_requisitions where plant_id = $1`, [p.plantId])) as any[];
  assert.equal(reqs.length, 1);
  assert.equal(reqs[0].state, "proposed");
  assert.equal(Number(reqs[0].qty), 4182, "net printed sheets (4,060, not the gross 4,466) + 3%");
  assert.equal(reqs[0].item_name, "ח״צ חום E 72×102");
  assert.equal(new Date(reqs[0].escalate_at).toISOString(), "2026-12-01T08:00:00.000Z", "today 10:00 Israel");
  const tasks = await tasksOf(p.plantId, "purchase-req-%");
  assert.deepEqual(tasks.map((t) => t.assignee_role).sort(), ["center:mount", "print_production"]);
  for (const t of tasks) {
    assert.match(t.title, /להזמין חומר לפקע/);
    assert.ok(t.title.includes(j.no) && t.description.includes("4,182"), t.description);
    assert.doesNotMatch(`${t.title} ${t.description} ${t.admin_note ?? ""}`, /₪|ש"ח|מחיר|ספק:/, "no price and no supplier in a task");
  }
  assert.equal(((await raw(`select count(*)::int as n from purchase_orders where plant_id = $1`, [p.plantId]))[0] as any).n, 0, "nothing reaches a draft without production");
  // ריצה שנייה לא פותחת דרישה כפולה
  assert.equal((await rq.raiseRequisitions(sql, p.plantId)).raised, 0);

  // העובד בתחנת ההצמדה לוחץ "להזמין" בכמות אחרת: אותה דרישה, לטיוטה, והמשימות נסגרות
  asUser(worker);
  const pressed = must(await v2.purchaseReqPress({ woId: j.id, qty: 4200, source: "station" } as never));
  assert.equal(pressed.id, reqs[0].id, "the press is the same row as the automatic one");
  assert.equal(pressed.state, "drafted");
  assert.equal(pressed.qty, 4200);
  assert.equal(pressed.supplierName, "", "a worker never sees the supplier");
  const order = (await raw(`select id, auto, status, supplier_key from purchase_orders where plant_id = $1`, [p.plantId]))[0] as any;
  assert.equal(order.auto, "req");
  assert.equal(order.status, "draft");
  assert.ok((await tasksOf(p.plantId, "purchase-req-%")).every((t) => t.status === "done"), "decided → the tasks close");
  assert.equal((await tasksOf(p.plantId, "purchase-draft-%"))[0]?.assignee_role, "admin", "one task for the office per draft");
  // החישוב האוטומטי לא דורס כמות שאדם קבע
  asUser(owner);
  await rq.raiseRequisitions(sql, p.plantId);
  assert.equal(Number(((await raw(`select qty from purchase_requisitions where id = $1`, [pressed.id]))[0] as any).qty), 4200);
  // והאישור נעצר: אין ספק ואין מק״ט
  const o = await loadOrder(sql, p.plantId, order.id);
  const m = await requireMember(owner);
  await assert.rejects(() => approveOrder(sql, m, o.id), /חסר ספק|חסר מק"ט/);
});

test("preferred supplier + price → straight to the supplier's draft; two jobs of the same board = one line linked to both, rounded to the pack; approval → ordered and the tasks close; an approved order is never changed", async () => {
  const { p, owner, wo, sql, member } = await setup();
  const m = await member();
  const item = await sup.createItem(sql, m, {
    name: "ח״צ חום E 72×102",
    unit: "גיליון",
    family: "board",
    packQty: 500,
    minQty: null,
    reorderPoint: null,
    materialKey: boardKey({ kind: "ח״צ", colour: "חום", flute: "E", w: 720, l: 1020 }),
    itemKey: "71020",
    suppliers: [{ supplierKey: "60245", supplierCode: "GZ-E-BR-72102", price: 1.84, leadDays: 6, preferred: true }],
  });
  assert.deepEqual(item, { itemKey: "71020", temp: false });
  const a = await wo({ sheets: 4060, due: "2026-12-06" });
  const b = await wo({ sheets: 2864, due: "2026-12-08" });
  const r = await rq.raiseRequisitions(sql, p.plantId);
  assert.deepEqual([r.raised, r.drafted], [2, 2]);
  const orders = (await raw(`select id, supplier_key, auto, status from purchase_orders where plant_id = $1`, [p.plantId])) as any[];
  assert.equal(orders.length, 1, "one draft per supplier");
  assert.equal(orders[0].supplier_key, "60245");
  const lines = (await raw(`select id, item_key, qty, price, details, due_date::text as due from purchase_lines where order_id = $1`, [orders[0].id])) as any[];
  assert.equal(lines.length, 1, "same board = one line");
  // 4,182 + 2,950 = 7,132 → 7,500
  assert.equal(Number(lines[0].qty), 7500);
  assert.equal(Number(lines[0].price), 1.84);
  assert.ok(lines[0].details.includes(a.no) && lines[0].details.includes(b.no), lines[0].details);
  assert.equal(lines[0].due, "2026-12-06", "the nearest job's date");
  const links = (await raw(`select count(*)::int as n from purchase_requisition_links where line_id = $1`, [lines[0].id]))[0] as any;
  assert.equal(links.n, 2);
  // המשימה לייצור יוצאת גם כשזה ישר לטיוטה (CTO 1.12)
  const t = await tasksOf(p.plantId, "purchase-req-%");
  assert.equal(t.filter((x) => x.status !== "done").length, 4);
  assert.ok(t.every((x) => /בטיוטת הזמנה/.test(x.title)));

  // אישור (המשרד): הדרישות → הוזמן, המשימות נסגרות
  await approveOrder(sql, m, orders[0].id);
  const st = (await raw(`select state from purchase_requisitions where plant_id = $1`, [p.plantId])) as any[];
  assert.ok(st.every((x) => x.state === "ordered"));
  assert.ok((await tasksOf(p.plantId, "purchase-%")).every((x) => x.status === "done"));
  // פקע השתנתה אחרי האישור: ההזמנה המאושרת לא משתנה, ולא נפתחת דרישה כפולה
  await raw(`update work_orders set qty = 6000 where id = $1`, [a.id]);
  const again = await rq.raiseRequisitions(sql, p.plantId);
  assert.equal(again.raised, 0);
  assert.equal(Number(((await raw(`select qty from purchase_lines where id = $1`, [lines[0].id]))[0] as any).qty), 7500);
  // המחיר האחרון אצל הספק נלמד מההזמנה שאושרה
  const si = (await raw(`select last_price, last_number, supplier_code from purchase_supplier_items where plant_id = $1 and item_key = '71020'`, [p.plantId]))[0] as any;
  assert.equal(Number(si.last_price), 1.84);
  assert.ok(Number(si.last_number) > 0);
  assert.equal(si.supplier_code, "GZ-E-BR-72102", "a person's field is kept");
  asUser(owner);
});

test("escalation at the hour: a requisition production did not answer goes to the office's draft, its task moves to admin and the station's closes; once", async () => {
  const { p, wo, sql } = await setup();
  await wo({ sheets: 1000, due: "2026-12-06" });
  await rq.raiseRequisitions(sql, p.plantId, undefined, new Date("2026-12-01T05:00:00Z"));
  assert.equal(await rq.escalateDue(sql, p.plantId, new Date("2026-12-01T07:59:00Z")), 0, "not before 10:00");
  assert.equal(await rq.escalateDue(sql, p.plantId, new Date("2026-12-01T08:01:00Z")), 1);
  const r = (await raw(`select state, escalated_at, confirmed_by_name from purchase_requisitions where plant_id = $1`, [p.plantId]))[0] as any;
  assert.equal(r.state, "drafted");
  assert.ok(r.escalated_at);
  const t = await tasksOf(p.plantId, "purchase-req-%");
  const main = t.find((x) => !x.id.includes("-st-"))!;
  assert.equal(main.assignee_role, "admin");
  assert.match(main.title, /^לא אושר בייצור/);
  assert.equal(t.find((x) => x.id.includes("-st-"))!.status, "done");
  assert.equal(await rq.escalateDue(sql, p.plantId, new Date("2026-12-02T09:00:00Z")), 0, "once");
});

test("'יש במלאי' by a person stays; a cancelled job's automatic requisition is cancelled and leaves the draft (an emptied draft without a number is deleted)", async () => {
  const { p, printMgr, owner, wo, sql, member } = await setup();
  const j1 = await wo({ sheets: 1000, due: "2026-12-06" });
  const j2 = await wo({ sheets: 1000, due: "2026-12-07", mount: { type: 'ח"צ לבן' } });
  await rq.raiseRequisitions(sql, p.plantId);
  const rows = (await raw(`select id, wo_id from purchase_requisitions where plant_id = $1`, [p.plantId])) as any[];
  const r1 = rows.find((r) => r.wo_id === j1.id)!;
  const r2 = rows.find((r) => r.wo_id === j2.id)!;
  // מנהל הדפוס רואה את המשימה כשלו, ואומר "יש במלאי"
  asUser(printMgr);
  const mine = must(await api.listTasks({ scope: "mine", open: true } as never)) as { rows: { id: string }[] };
  assert.ok(mine.rows.some((x) => x.id === `purchase-req-${r1.id}`), "the print manager sees the task as his");
  must(await v2.purchaseReqDismiss({ id: r1.id, why: "stock" } as never));
  await rq.raiseRequisitions(sql, p.plantId);
  assert.equal(((await raw(`select count(*)::int as n from purchase_requisitions where plant_id = $1 and wo_id = $2`, [p.plantId, j1.id]))[0] as any).n, 1, "not raised again");
  // הדרישה השנייה לטיוטה, ואז הפקע מתבטלת
  asUser(owner);
  await rq.confirmReq(sql, p.plantId, r2.id, { id: owner, name: "בעלים" });
  // אושרה ע״י אדם — לכן היא לא מתבטלת לבד; דרישה אוטומטית שאדם לא נגע בה כן
  const j3 = await wo({ sheets: 500, due: "2026-12-09", mount: { type: 'ח"צ לבן' } });
  await rq.raiseRequisitions(sql, p.plantId);
  const r3 = ((await raw(`select id from purchase_requisitions where wo_id = $1`, [j3.id]))[0] as any).id;
  await rq.escalateDue(sql, p.plantId, new Date(Date.now() + 3 * 86_400_000));
  const drafted3 = (await raw(`select state, order_id, line_id from purchase_requisitions where id = $1`, [r3]))[0] as any;
  assert.equal(drafted3.state, "drafted");
  await raw(`update work_orders set status = 'cancelled' where id = $1`, [j3.id]);
  const res = await rq.raiseRequisitions(sql, p.plantId);
  assert.equal(res.cancelled, 1);
  assert.equal(((await raw(`select state from purchase_requisitions where id = $1`, [r3]))[0] as any).state, "cancelled");
  const left = ((await raw(`select coalesce(sum(qty), 0) as q from purchase_requisition_links where requisition_id = $1`, [r3]))[0] as any).q;
  assert.equal(Number(left), 0, "left the draft");
  // ביטול הטיוטה כולה: הדרישה של j2 חוזרת ל"אושרה" בלי טיוטה
  const orderId = ((await raw(`select order_id from purchase_requisitions where id = $1`, [r2.id]))[0] as any).order_id;
  await cancelOrder(sql, await member(), orderId, "בדיקה");
  const back = (await raw(`select state, order_id from purchase_requisitions where id = $1`, [r2.id]))[0] as any;
  assert.deepEqual([back.state, back.order_id], ["confirmed", null]);
});

test("new item with a temporary key: the draft holds it, approval stops, linking the real key fixes the line; a new supplier card without a key, linked later", async () => {
  const { p, wo, sql, member } = await setup();
  const m = await member();
  const key = boardKey({ kind: "ח״צ", colour: "חום", flute: "E", w: 800, l: 1100 });
  const item = await sup.createItem(sql, m, { name: "ח״צ חום E 80×110", unit: "גיליון", family: "board", packQty: null, minQty: null, reorderPoint: null, materialKey: key, itemKey: "", suppliers: [] });
  assert.equal(item.temp, true);
  assert.ok(isTempKey(item.itemKey));
  const sc = await sup.createSupplier(sql, m, { name: "גל-עד אריזות", supplierKey: "", taxId: "", phone: "", contact: "", email: "", sendPref: "phone", leadDays: 5 });
  await sup.saveSupplierItem(sql, m, { supplierKey: "", cardId: sc.id, itemKey: item.itemKey, supplierCode: "", price: 2.05, leadDays: 5, preferred: true });
  await assert.rejects(() => sup.createSupplier(sql, m, { name: "גל-עד אריזות", supplierKey: "", taxId: "", phone: "", contact: "", email: "", sendPref: "mail", leadDays: null }), /כבר יש כרטיס/);
  const j = await wo({ sheets: 950, due: "2026-12-11", mount: { type: 'ח"צ חום', size: "80/110" } });
  await rq.raiseRequisitions(sql, p.plantId);
  const r = ((await raw(`select id, state, item_key from purchase_requisitions where wo_id = $1`, [j.id]))[0] as any);
  assert.equal(r.state, "proposed", "a temporary key never goes straight to a draft");
  assert.equal(r.item_key, item.itemKey);
  await rq.confirmReq(sql, p.plantId, r.id, { id: m.userId, name: m.displayName });
  const orderId = ((await raw(`select order_id from purchase_requisitions where id = $1`, [r.id]))[0] as any).order_id;
  const o = await loadOrder(sql, p.plantId, orderId);
  assert.equal(o.head.supplierName, "גל-עד אריזות");
  assert.equal(o.head.supplierKey, "", "a new supplier has no key yet");
  await assert.rejects(() => approveOrder(sql, m, orderId), /מק"ט זמני|חסר ספק/);
  // המשרד פתח בחשבשבת: מחברים את הפריט ואת הספק
  await sup.linkItemKey(sql, m, item.itemKey, "71024");
  await sup.linkSupplierKey(sql, m, sc.id, "61100");
  const o2 = await loadOrder(sql, p.plantId, orderId);
  assert.equal(o2.lines[0]!.itemKey, "71024");
  assert.equal(o2.head.supplierKey, "61100");
  await approveOrder(sql, m, orderId);
  assert.equal(((await raw(`select state from purchase_requisitions where id = $1`, [r.id]))[0] as any).state, "ordered");
  await assert.rejects(() => sup.linkItemKey(sql, m, "71024", "71025"), /לא מק״ט זמני/);
});

test("supplier items from the read: price / date / last order only, a person's fields kept; list and card show KPIs, prices only for the office", async () => {
  const { p, owner, printMgr, sql, member } = await setup();
  const L = (o: Partial<PurchaseLine>): PurchaseLine =>
    ({ lineId: 1, docId: 1, number: 14001, date: "2026-11-01", accountKey: "60245", accountName: "גלי הצפון", line: 1, itemKey: "71020", itemName: "ח״צ חום E 72×102", details: "", qty: 1000, open: 0, closed: 0, received: 1000, receivedAt: "2026-11-06", due: "2026-11-07", price: 1.8, currency: 'ש"ח', docClosed: false, ...o }) as PurchaseLine;
  const lines = [
    L({}),
    L({ lineId: 2, number: 14002, date: "2026-11-20", price: 1.84, due: "2026-11-26", receivedAt: null, received: 0, open: 1000 }),
    L({ lineId: 3, number: 14003, itemKey: "71021", itemName: "ח״צ לבן", date: "2026-10-01", receivedAt: "2026-10-12", due: "2026-10-08", price: 2.1 }),
  ];
  await raw(`insert into purchase_snapshot (plant_id, at, lines) values ($1, now(), $2::jsonb) on conflict (plant_id) do update set lines = excluded.lines`, [p.plantId, JSON.stringify(lines)]);
  const m = await member();
  await sup.saveSupplierItem(sql, m, { supplierKey: "60245", itemKey: "71020", supplierCode: "GZ-1", packQty: 500, leadDays: 6, preferred: true });
  await sup.seedSupplierItems(sql, p.plantId);
  const si = (await raw(`select * from purchase_supplier_items where plant_id = $1 and item_key = '71020'`, [p.plantId]))[0] as any;
  assert.equal(Number(si.last_price), 1.84, "the newest line's price");
  assert.equal(Number(si.last_number), 14002);
  assert.deepEqual([si.supplier_code, Number(si.pack_qty), si.lead_days, si.preferred], ["GZ-1", 500, 6, true], "a person's fields survive the seed");
  // מועדף אחד לפריט
  await sup.saveSupplierItem(sql, m, { supplierKey: "60999", itemKey: "71020", supplierCode: "", leadDays: null, preferred: true });
  assert.equal(((await raw(`select count(*)::int as n from purchase_supplier_items where plant_id = $1 and item_key = '71020' and preferred`, [p.plantId]))[0] as any).n, 1);

  asUser(owner);
  const list = must(await v2.purchaseSuppliers());
  const g = list.find((s) => s.key === "60245")!;
  assert.equal(g.openLines, 1);
  assert.equal(g.openValue, 1840);
  assert.ok(g.items >= 2);
  const card = must(await v2.purchaseSupplierCard({ key: "60245" } as never));
  assert.equal(card.name, "גלי הצפון");
  assert.equal(card.kpi.late, 1, "open and past the requested date");
  assert.equal(card.open.length, 1);
  assert.equal(card.items.find((i) => i.itemKey === "71020")!.lastPrice, 1.84);
  // מנהל הדפוס רואה בלי מחירים
  asUser(printMgr);
  const list2 = must(await v2.purchaseSuppliers());
  assert.equal(list2.find((s) => s.key === "60245")!.openValue, null);
  const card2 = must(await v2.purchaseSupplierCard({ key: "60245" } as never));
  assert.ok(card2.items.every((i) => i.lastPrice === null && i.prices.length === 0));
  assert.equal(card2.kpi.openValue, null);
  assert.match(err(await v2.purchaseItemCreate({ name: "x", family: "other" } as never)), /לבעלים ולאדמיניסטרציה/);
  asUser(owner);
});

test("board stock: a receipt covers the job (no requisition); the mount step done issues the sheets once, and an ordered requisition becomes arrived", async () => {
  const { p, wo, sql, member } = await setup();
  const m = await member();
  const key = boardKey({ kind: "ח״צ", colour: "חום", flute: "E", w: 720, l: 1020 });
  await rq.boardMove(sql, p.plantId, { kind: "receipt", key, sheets: 5000, by: { id: m.userId, name: m.displayName } });
  const j = await wo({ sheets: 1000, due: "2026-12-06" });
  assert.equal((await rq.raiseRequisitions(sql, p.plantId)).raised, 0, "in stock");
  const jb = await rq.jobBoard(sql, p.plantId, j.id);
  assert.deepEqual([jb.state, jb.need, jb.inStock], ["stock", 1030, 5000]);
  // שני: חוסר שהוזמן
  const k = await wo({ sheets: 6000, due: "2026-12-09" });
  await rq.raiseRequisitions(sql, p.plantId);
  const rk = ((await raw(`select id from purchase_requisitions where wo_id = $1`, [k.id]))[0] as any).id;
  await raw(`update purchase_requisitions set state = 'ordered' where id = $1`, [rk]);
  // ההצמדה של שתיהן הסתיימה
  await raw(`update route_steps set status = 'done' where work_order_id = any($1) and center_id = 'mount'`, [[j.id, k.id]]);
  assert.equal(await rq.issueBoardForJobs(sql, p.plantId, [j.id, k.id]), 2);
  assert.equal(await rq.issueBoardForJobs(sql, p.plantId, [j.id, k.id]), 0, "once per job");
  assert.equal((await rq.boardStock(sql, p.plantId)).get(key), 0, "never below zero");
  assert.equal(((await raw(`select state from purchase_requisitions where id = $1`, [rk]))[0] as any).state, "arrived");
});

test("module off: nothing on the station card, the press is refused; the station card never shows a supplier", async () => {
  const { p, worker, wo, owner } = await setup();
  const j = await wo({ sheets: 1000, due: "2026-12-06" });
  asUser(worker);
  const jb = must(await v2.purchaseJobBoard(j.id as never));
  assert.equal(jb?.state, "short");
  assert.equal(jb?.req, null);
  asUser(owner);
  must(await mods.setModule({ id: "purchasing", enabled: false }));
  asUser(worker);
  assert.equal(must(await v2.purchaseJobBoard(j.id as never)), null);
  assert.ok(err(await v2.purchaseReqPress({ woId: j.id, source: "station" } as never)));
  asUser(owner);
  assert.equal(((await raw(`select count(*)::int as n from purchase_requisitions where plant_id = $1`, [p.plantId]))[0] as any).n, 0);
});

test("the office's server functions: new supplier and item, supplier item, similar items, link the real key, settings (owner only), the full run; the print manager confirms a requisition", async () => {
  const { p, owner, printMgr, wo, sql } = await setup();
  asUser(owner);
  const sc = must(await v2.purchaseSupplierCreate({ name: "ספק בדיקה", supplierKey: "", taxId: "", phone: "", contact: "", email: "", sendPref: "phone", leadDays: 4 } as never));
  assert.equal(sc.supplierKey, "");
  await raw(`insert into material_items (plant_id, item_key, item_name, last_order) values ($1, '71099', 'ח"צ חום E 90×120', '{}'::jsonb)`, [p.plantId]);
  const item = must(await v2.purchaseItemCreate({ name: 'ח"צ חום E 90×120', unit: "גיליון", family: "board", itemKey: "", suppliers: [{ cardId: sc.id, supplierCode: "X-1", price: 2, leadDays: 4, preferred: true }] } as never));
  assert.ok(item.temp);
  assert.ok(must(await v2.purchaseSimilarItems('ח"צ חום E 90×120' as never)).some((x) => x.itemKey === "71099"));
  must(await v2.purchaseSupplierItemSave({ cardId: sc.id, itemKey: item.itemKey, supplierCode: "X-2", leadDays: 5, preferred: true } as never));
  // the read already knows an item by that exact name: proposed as the link
  assert.deepEqual((await sup.linkSuggestions(sql, p.plantId)).find((x) => x.kind === "item")?.real, "71099");
  must(await v2.purchaseLinkTemp({ kind: "item", temp: item.itemKey, real: "71099" } as never));
  must(await v2.purchaseLinkTemp({ kind: "supplier", cardId: sc.id, real: "61200" } as never));
  const si = (await raw(`select supplier_key, supplier_code, lead_days from purchase_supplier_items where plant_id = $1 and item_key = '71099'`, [p.plantId]))[0] as any;
  assert.deepEqual([si.supplier_key, si.supplier_code, si.lead_days], ["61200", "X-2", 5]);
  must(await v2.purchaseReqSettingsSave({ wastePct: 4, escalateHour: 9 } as never));
  assert.deepEqual(await rq.reqSettings(sql, p.plantId), { wastePct: 4, escalateHour: 9 });
  const j = await wo({ sheets: 1000, due: "2026-12-06" });
  assert.equal(must(await v2.purchaseReqRaise()).raised, 1);
  const r = (await raw(`select id from purchase_requisitions where wo_id = $1`, [j.id]))[0] as { id: string };
  asUser(printMgr);
  assert.match(err(await v2.purchaseReqSettingsSave({ wastePct: 5, escalateHour: 9 } as never)), /לבעלים בלבד/);
  const done = must(await v2.purchaseReqConfirm({ id: r.id, qty: 1100 } as never));
  assert.deepEqual([done.state, done.qty, done.supplierName], ["drafted", 1100, ""]);
  asUser(owner);
});
