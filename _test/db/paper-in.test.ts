// קליטת נייר במחסן והזמנת נייר אוטומטית מתוך הפקע (הבעלים 30.11.2026: "קליטת נייר, הזמנה אוטומטית של חומרים מתוך הג'וב עצמו").
// הכללים הטהורים (rules/paper.ts): גודל, ק״ג/טון ↔ גיליונות, הצורך מול המלאי ומול מה שהוזמן, קיבוץ לפי ספק וסוג, קליטה חלקית ופער.
// והזרימה במסד: פקע → טיוטה מקושרת → אישור → קליטה חלקית במחסן → המלאי עולה, השורה נשארת פתוחה → סיום שלב הנייר מוריד מהמלאי.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as mods from "@/modules/api";
import * as pp from "@/modules/purchasing/api-paper";
import * as pu from "@/modules/purchasing/api";
import { canOpen } from "@/lib/mes/rules/roles";
import { checkPaperReceipt, fromSheets, linkFlags, paperKey, paperSpec, parseSheetSize, planPaper, sheetKg, supplierOf, toSheets, unitOf, type JobNeed, type PaperPo } from "@/modules/purchasing/rules/paper";
import type { PurchaseLine } from "@/modules/purchasing/rules/status";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const err = (r: R<unknown>) => (r.ok ? "" : r.error);
const PHOTO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

const DUPLEX = paperSpec("דופלקס גב לבן", 350, 700, 1000)!;
const BRISTOL = paperSpec("בריסטול", 300, 720, 1020)!;
const job = (o: Partial<JobNeed>): JobNeed => ({ woId: "w1", woNo: "1001", due: "2026-12-10", sheets: 1000, spec: DUPLEX, supplier: "ספק יד", ...o });

test("sheet size, paper key and kg/ton ↔ sheets", () => {
  assert.deepEqual(parseSheetSize("72/102"), { w: 720, l: 1020 }, "cm → mm");
  assert.deepEqual(parseSheetSize("102 x 72"), { w: 720, l: 1020 }, "the short side first");
  assert.deepEqual(parseSheetSize("700/1000"), { w: 700, l: 1000 }, "mm stay mm");
  assert.deepEqual(parseSheetSize("72,5/102"), { w: 725, l: 1020 });
  assert.equal(parseSheetSize("גיליון סטנדרטי"), null);
  assert.equal(paperKey(paperSpec("Duplex ", 350, 1000, 700)!), paperKey(paperSpec("duplex", "350", 700, 1000)!), "same physical sheet = same key");
  assert.notEqual(paperKey(DUPLEX), paperKey(paperSpec("דופלקס גב לבן", 300, 700, 1000)!), "another grammage is another paper");
  assert.equal(paperSpec("x", 0, 700, 1000), null, "no grammage, no paper");
  // 70×100 350 גרם = 0.245 ק״ג לגיליון
  assert.ok(Math.abs(sheetKg(DUPLEX) - 0.245) < 1e-9);
  assert.equal(toSheets(245, "kg", DUPLEX), 1000);
  assert.equal(toSheets(1.225, "ton", DUPLEX), 5000);
  assert.equal(toSheets(1234.4, "sheets", DUPLEX), 1234);
  assert.equal(fromSheets(5000, "ton", DUPLEX), 1.225);
  assert.equal(unitOf('ק"ג'), "kg");
  assert.equal(unitOf("טון"), "ton");
  assert.equal(unitOf("גיליון"), "sheets");
  assert.equal(supplierOf("", "ספק יד"), "ספק יד");
  assert.equal(supplierOf("", "להזמנה"), "", "an option of the combo is not a supplier's name");
  assert.equal(supplierOf("ספק כט", "להזמנה"), "ספק כט");
});

test("the need: free stock first, then what is already on open orders, by delivery date; the shortage goes to a draft per supplier and material", () => {
  const jobs = [
    job({ woId: "late", woNo: "1003", due: "2026-12-20", sheets: 3000 }),
    job({ woId: "soon", woNo: "1001", due: "2026-12-05", sheets: 2000 }),
    job({ woId: "mid", woNo: "1002", due: "2026-12-10", sheets: 1500 }),
    job({ woId: "bri", woNo: "1004", spec: BRISTOL, sheets: 800, supplier: "ספק כט" }),
    job({ woId: "bri2", woNo: "1005", spec: BRISTOL, sheets: 200, supplier: "" }),
    job({ woId: "none", woNo: "1006", spec: null }),
  ];
  const stock = new Map([[paperKey(DUPLEX), 2500]]);
  const open = [{ lineId: "L1", key: paperKey(DUPLEX), open: 1000 }];
  const plan = planPaper(jobs, stock, open);
  const of = (id: string) => plan.jobs.find((j) => j.woId === id)!;
  assert.deepEqual([of("soon").state, of("soon").fromStock], ["stock", 2000], "the nearest date takes the stock first");
  assert.deepEqual([of("mid").fromStock, of("mid").fromOrder, of("mid").missing, of("mid").state], [500, 1000, 0, "ordered"]);
  assert.deepEqual([of("late").missing, of("late").state], [3000, "missing"]);
  assert.equal(of("none").state, "nodata");
  const d = plan.keys.find((k) => k.key === paperKey(DUPLEX))!;
  assert.deepEqual([d.need, d.onHand, d.onOrder, d.short], [6500, 2500, 1000, 3000], "need − stock − on order = short");
  assert.deepEqual(
    plan.groups.map((g) => [g.supplier, g.key === paperKey(DUPLEX) ? "duplex" : "bristol", g.sheets, g.jobs.map((j) => j.woNo)]),
    [
      ["", "bristol", 200, ["1005"]],
      ["ספק יד", "duplex", 3000, ["1003"]],
      ["ספק כט", "bristol", 800, ["1004"]],
    ],
    "one draft line per supplier and material, linked to its jobs",
  );
  assert.equal(plan.groups.find((g) => g.supplier === "ספק יד")!.due, "2026-12-20");
  // מלאי שמכסה הכל — אין טיוטה
  assert.deepEqual(planPaper([job({})], new Map([[paperKey(DUPLEX), 5000]]), []).groups, []);
  // יתרה שלילית במלאי לא נחשבת
  assert.equal(planPaper([job({})], new Map([[paperKey(DUPLEX), -50]]), []).jobs[0]!.missing, 1000);
});

test("a changed or cancelled job flags its order line", () => {
  const flags = linkFlags([{ woId: "a", woNo: "1", sheets: 1000 }, { woId: "b", woNo: "2", sheets: 500 }], new Map([["a", 1000]]));
  assert.deepEqual(flags, [{ woId: "b", woNo: "2", was: 500, now: 0 }]);
});

test("receiving paper: photo and quantity required; partial keeps the line open (warning), size / grammage / material mismatch is a warning to the manager; without an order is marked", () => {
  const po: PaperPo = {
    id: "o1",
    number: 26200010,
    supplierKey: "300",
    supplierName: "ספק יד",
    due: null,
    lines: [{ lineId: "l1", lineNo: 1, name: "דופלקס", spec: DUPLEX, ordered: 5000, unit: "sheets", received: 0, open: 5000 }],
  };
  const line = { poLineId: "l1", material: "דופלקס גב לבן", gsm: 350, w: 700, l: 1000, qty: 3000, unit: "sheets" as const };
  assert.deepEqual(checkPaperReceipt(po, [line], false).stop, ["חסר צילום של תעודת המשלוח של הספק"]);
  assert.deepEqual(checkPaperReceipt(po, [{ ...line, qty: 0 }], true).stop, ["לא הוזנה כמות שהגיעה"]);
  assert.deepEqual(checkPaperReceipt(po, [{ ...line, gsm: 0 }], true).stop, ["דופלקס: חסרים משקל וגודל גיליון"]);
  const part = checkPaperReceipt(po, [line], true);
  assert.deepEqual(part.stop, []);
  assert.deepEqual(part.warn, ["דופלקס: הגיעו 3,000 מתוך 5,000 גיליונות — חסרים 2,000, השורה נשארת פתוחה"]);
  assert.equal(part.lines[0]!.sheets, 3000);
  const kg = checkPaperReceipt(po, [{ ...line, qty: 1225, unit: "kg" }], true);
  assert.deepEqual([kg.lines[0]!.sheets, kg.warn], [5000, []], "1,225 kg of 70×100 350 = 5,000 sheets, all that was open");
  const wrong = checkPaperReceipt(po, [{ ...line, qty: 5000, gsm: 300, w: 720, l: 1020, material: "בריסטול" }], true);
  assert.deepEqual(wrong.warn, ["דופלקס: גודל 72×102, בהזמנה 70×100", "דופלקס: 300 גרם, בהזמנה 350", "דופלקס: בריסטול, בהזמנה דופלקס גב לבן"]);
  assert.deepEqual(checkPaperReceipt(po, [{ ...line, poLineId: "nope" }], true).stop, ["שורה שלא בהזמנה"]);
  const free = checkPaperReceipt(null, [{ ...line, poLineId: null }], true);
  assert.deepEqual([free.stop, free.warn], [[], ["קבלת נייר בלי הזמנת רכש — לבדיקת המנהל"]]);
});

test("the screens open like receiving: the paper receive screen to the storekeeper, the needs screen to the office and production, only while the module is on", () => {
  const keeper = { role: "operator" as const, modules: ["purchasing"], grants: ["purchasing.receive"] };
  assert.equal(canOpen(keeper, "/receive/paper"), true);
  assert.equal(canOpen(keeper, "/purchasing/paper"), false);
  assert.equal(canOpen({ ...keeper, modules: [] }, "/receive/paper"), false);
  assert.equal(canOpen({ role: "manager", roles: ["production"], modules: ["purchasing"] }, "/purchasing/paper"), true);
  assert.equal(canOpen({ role: "manager", roles: ["sales"], modules: ["purchasing"] }, "/purchasing/paper"), false);
});

async function setup() {
  const owner = `pp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: "מפעל נייר" }));
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  must(await api.createOperator({ name: "מחסנאי נייר", username: `mn${crypto.randomUUID().slice(0, 4)}`, password: "12345678", role: "operator", machineIds: [] }));
  const keeper = ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = 'מחסנאי נייר' and m.plant_id = $1`, [p.plantId]))[0] as any).user_id as string;
  must(await mods.setMemberGrant({ userId: keeper, grantId: "purchasing.receive", on: true }));
  let n = 0;
  /** פקע עם שלב נייר ושלב הדפסה; הגיליונות = הכמות בגיליונות (qty_in_sheets) */
  const wo = async (o: { sheets: number; due: string; traits?: Record<string, string>; status?: string; spec?: Record<string, string> }) => {
    n++;
    const orderId = crypto.randomUUID();
    const id = crypto.randomUUID();
    const jobNo = `${Math.floor(Math.random() * 1e6)}${n}`;
    await raw(
      `insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec, center_traits)
       values ($1, $2, $3, 'PO1', 'לקוח', 'IT1', 'קופסה', $4, $4, $4, $5, $6, $7, $8)`,
      [orderId, p.plantId, jobNo, o.sheets, o.due, owner, JSON.stringify(o.spec ?? {}), JSON.stringify({ paper: o.traits ?? { material: "דופלקס גב לבן", gsm: "350", sheetSize: "70/100", vendor: "ספק יד" } })],
    );
    await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, qty_in_sheets, created_by) values ($1, $2, $3, $4, $5, $5, $6, true, $7)`, [
      id,
      p.plantId,
      jobNo,
      orderId,
      o.sheets,
      o.status ?? "released",
      owner,
    ]);
    await raw(`insert into route_steps (id, work_order_id, seq, center_id, status) values ($1, $2, 1, 'paper', 'active'), ($3, $2, 2, 'print', 'pending')`, [crypto.randomUUID(), id, crypto.randomUUID()]);
    return { id, no: jobNo };
  };
  return { p, owner, keeper, wo };
}

test("from the jobs to a draft: free stock and open orders are subtracted, one draft per supplier linked to the jobs; a cancelled job updates the draft; nothing is approved or sent", async () => {
  const f = await setup();
  asUser(f.owner);
  const a = await f.wo({ sheets: 3000, due: "2026-12-05" });
  const b = await f.wo({ sheets: 2000, due: "2026-12-12" });
  await f.wo({ sheets: 500, due: "2026-12-08", traits: { material: "בריסטול", gsm: "300", sheetSize: "72/102", vendor: "" }, spec: { supplier: "ספק כט" } });
  // עבודה שכבר עברה את הנייר — לא נספרת
  const past = await f.wo({ sheets: 9999, due: "2026-12-01" });
  await raw(`update route_steps set status = 'done' where work_order_id = $1 and center_id = 'paper'`, [past.id]);
  await raw(`update route_steps set status = 'active' where work_order_id = $1 and center_id = 'print'`, [past.id]);
  // מלאי: 1,000 גיליונות דופלקס (ספירה)
  must(await pp.paperCount({ material: "דופלקס גב לבן", gsm: 350, w: 700, l: 1000, sheets: 1000, note: "ספירה" }));

  let v = must(await pp.paperNeeds());
  const duplex = v.keys.find((k) => k.key === paperKey(DUPLEX))!;
  assert.deepEqual([duplex.need, duplex.onHand, duplex.onOrder, duplex.short], [5000, 1000, 0, 4000]);
  assert.equal(v.stale, true, "nothing in drafts yet");
  assert.equal(must(await pp.paperJob(a.id))!.state, "missing");

  const s = must(await pp.paperSyncDrafts());
  assert.deepEqual([s.orders, s.lines], [2, 2], "one draft for ספק יד, one for ספק כט");
  const orders = (await raw(`select id, supplier_name, status, auto, number from purchase_orders where plant_id = $1 order by supplier_name`, [f.p.plantId])) as any[];
  assert.deepEqual(orders.map((o) => [o.supplier_name, o.status, o.auto, o.number]), [["ספק יד", "draft", "paper", null], ["ספק כט", "draft", "paper", null]]);
  const lines = (await raw(`select l.id, l.qty, l.unit, l.paper, l.item_name, l.details from purchase_lines l where l.order_id = $1`, [orders[0].id])) as any[];
  assert.equal(lines.length, 1);
  assert.equal(Number(lines[0].qty), 4000);
  assert.equal(lines[0].unit, "גיליון");
  assert.match(lines[0].details, new RegExp(a.no));
  const links = (await raw(`select wo_id, sheets from paper_need_links where po_line_id = $1 order by sheets`, [lines[0].id])) as any[];
  // 1,000 מהמלאי הולכים ל־a (הקרובה): a חסרה 2,000, b חסרה 2,000
  assert.deepEqual(links.map((l) => [l.wo_id, Number(l.sheets)]).sort(), [[a.id, 2000], [b.id, 2000]].sort());
  v = must(await pp.paperNeeds());
  assert.equal(v.stale, false);
  assert.equal(must(await pp.paperJob(a.id))!.state, "draft");
  assert.equal(must(await pp.paperSyncDrafts()).lines, 2, "running again changes nothing");
  assert.equal(((await raw(`select count(*)::int as n from purchase_orders where plant_id = $1`, [f.p.plantId]))[0] as any).n, 2);

  // הפקע b בוטלה: הטיוטה מסומנת, ועדכון מוריד את הכמות
  await raw(`update work_orders set status = 'cancelled' where id = $1`, [b.id]);
  v = must(await pp.paperNeeds());
  assert.equal(v.stale, true);
  assert.deepEqual(v.lines.find((l) => l.lineId === lines[0].id)!.flags.map((x) => [x.woNo, x.was, x.now]), [[b.no, 2000, 0]]);
  must(await pp.paperSyncDrafts());
  assert.equal(Number(((await raw(`select qty from purchase_lines where id = $1`, [lines[0].id]))[0] as any).qty), 2000, "the same line, now 2,000");

  // נשמר במסך ההזמנה: השורה נשארת אותה שורה עם נתוני הנייר (הקליטה והקישור לפי השורה)
  const page = must(await pu.purchaseOrder(orders[0].id));
  must(await pu.purchaseOrderSave({ id: orders[0].id, head: { ...page.head, supplierKey: "300" }, lines: page.lines.map((l) => ({ ...l, itemKey: "PAP350", price: 1.2 })) }));
  const after = (await raw(`select id, paper, item_key from purchase_lines where order_id = $1`, [orders[0].id])) as any[];
  assert.deepEqual([after[0].id, after[0].item_key, Boolean(after[0].paper)], [lines[0].id, "PAP350", true]);
  // ההזמנה מאושרת (במסך ההזמנה): מה שהוזמן יורד מהחסר, ואין טיוטה חדשה; כלום לא נשלח לספק
  await raw(`update purchase_orders set status = 'approved', number = 26200010 where id = $1`, [orders[0].id]);
  v = must(await pp.paperNeeds());
  assert.deepEqual(v.groups.filter((g) => g.key === paperKey(DUPLEX)), [], "nothing short: 1,000 in stock + 2,000 ordered");
  assert.equal(must(await pp.paperJob(a.id))!.state, "ordered");
  assert.equal(((await raw(`select count(*)::int as n from purchase_orders where plant_id = $1 and sent_at is not null`, [f.p.plantId]))[0] as any).n, 0);
});

test("paper receiving: partial against the order (line stays open, stock up, task to the manager), the rest later; without an order is marked; the paper step done issues the job's sheets once; another plant sees nothing", async () => {
  const f = await setup();
  asUser(f.owner);
  const a = await f.wo({ sheets: 3000, due: "2026-12-05" });
  must(await pp.paperSyncDrafts());
  const order = (await raw(`select id from purchase_orders where plant_id = $1 and auto = 'paper'`, [f.p.plantId]))[0] as any;
  await raw(`update purchase_orders set status = 'approved', number = 26200011, supplier_key = '300' where id = $1`, [order.id]);
  const line = (await raw(`select id from purchase_lines where order_id = $1`, [order.id]))[0] as any;

  asUser(f.keeper);
  let today = must(await pp.paperReceiveToday());
  assert.equal(today.pos.length, 1);
  assert.deepEqual(today.pos[0]!.lines.map((l) => [l.ordered, l.open]), [[3000, 3000]]);
  assert.ok(!JSON.stringify(today.pos).includes("price"), "no prices for the storekeeper");
  const input = { poId: order.id, supplierName: "", noteNumber: "TM-1", note: "", photo: PHOTO };
  const l = { poLineId: line.id, material: "דופלקס גב לבן", gsm: 350, w: 700, l: 1000 };
  assert.match(err(await pp.paperReceiveSubmit({ ...input, photo: "", lines: [{ ...l, qty: 1000, unit: "sheets" }] })), /חסר צילום/);
  // 245 ק״ג = 1,000 גיליונות: קבלה חלקית
  const first = must(await pp.paperReceiveSubmit({ ...input, lines: [{ ...l, qty: 245, unit: "kg" }] }));
  assert.deepEqual(first.warn, ["דופלקס גב לבן 350 גר׳ 70×100: הגיעו 1,000 מתוך 3,000 גיליונות — חסרים 2,000, השורה נשארת פתוחה"]);
  assert.equal(first.hash, "", "the order was not read from Hashavshevet yet");
  const rec = (await raw(`select without_po, hash_note from paper_receipts where id = $1`, [first.id]))[0] as any;
  assert.equal(rec.without_po, false);
  assert.match(rec.hash_note, /עוד לא נקראה מחשבשבת/);
  const task = (await raw(`select assignee_role from tasks where id = $1`, [`paper-receipt-${first.id}`]))[0] as any;
  assert.equal(task.assignee_role, "admin");
  today = must(await pp.paperReceiveToday());
  assert.deepEqual(today.pos[0]!.lines.map((x) => [x.received, x.open]), [[1000, 2000]], "the line stays open for the rest");
  assert.equal(today.stock.find((s) => s.key === paperKey(DUPLEX))!.sheets, 1000, "stock went up");

  // היתרה מגיעה, וההזמנה כבר נקראה מחשבשבת: גם ת.מ. רכש (26/K) על אותה שורה, ביחידה של ההזמנה
  const hashLine: PurchaseLine = {
    lineId: 777001, docId: 88001, number: 26200011, date: israelYmd(), accountKey: "300", accountName: "ספק יד", line: 1, itemKey: "PAP350", itemName: "דופלקס",
    details: "", qty: 3000, open: 3000, closed: 0, received: 0, receivedAt: null, due: "2026-12-01", price: 1.2, currency: 'ש"ח', docClosed: false,
  };
  const apply = await import("@/modules/purchasing/server/apply.server");
  await apply.applyPurchasing(f.p.plantId, [hashLine], { at: new Date().toISOString() });
  const second = must(await pp.paperReceiveSubmit({ ...input, noteNumber: "TM-2", lines: [{ ...l, qty: 2000, unit: "sheets" }] }));
  assert.deepEqual(second.warn, []);
  assert.match(second.hash, /\/K\d{5}$/);
  const hr = (await raw(`select r.po_number, l.base_line_id, l.qty from purchase_receipts r join purchase_receipt_lines l on l.receipt_id = r.id where r.plant_id = $1`, [f.p.plantId])) as any[];
  assert.deepEqual(hr.map((x) => [Number(x.po_number), Number(x.base_line_id), Number(x.qty)]), [[26200011, 777001, 2000]]);
  today = must(await pp.paperReceiveToday());
  assert.equal(today.pos.length, 0, "fully received: off the list");

  // בלי הזמנה: מסומן, ועובר למנהל
  const free = must(await pp.paperReceiveSubmit({ poId: null, supplierName: "ספק כט", noteNumber: "", note: "", photo: PHOTO, lines: [{ poLineId: null, material: "בריסטול", gsm: 300, w: 720, l: 1020, qty: 0.5, unit: "ton" }] }));
  assert.deepEqual(free.warn, ["קבלת נייר בלי הזמנת רכש — לבדיקת המנהל"]);
  asUser(f.owner);
  let v = must(await pp.paperNeeds());
  const freeRow = v.receipts.find((r) => r.id === free.id)!;
  assert.deepEqual([freeRow.withoutPo, freeRow.reviewed, freeRow.sheets], [true, "", Math.round(500 / (0.72 * 1.02 * 0.3))]);
  must(await pp.paperReview({ id: free.id }));
  assert.match(err(await pp.paperReview({ id: free.id })), /כבר נבדקה/);

  // סיום שלב הנייר: 3,000 גיליונות יוצאים מהמלאי, פעם אחת
  const { afterStepMove } = await import("@/lib/mes/subcontract-hook");
  await raw(`update route_steps set status = 'done' where work_order_id = $1 and center_id = 'paper'`, [a.id]);
  await raw(`update route_steps set status = 'active' where work_order_id = $1 and center_id = 'print'`, [a.id]);
  await afterStepMove(f.p.plantId, a.id);
  await afterStepMove(f.p.plantId, a.id);
  v = must(await pp.paperNeeds());
  assert.equal(v.stock.find((s) => s.key === paperKey(DUPLEX))!.sheets, 0);
  assert.equal(((await raw(`select count(*)::int as n from paper_moves where wo_id = $1 and kind = 'issue'`, [a.id]))[0] as any).n, 1);
  assert.equal(must(await pp.paperJob(a.id))!.state, "none", "the job no longer needs paper");

  // מפעל אחר לא רואה כלום
  const other = await setup();
  asUser(other.owner);
  const ov = must(await pp.paperNeeds());
  assert.deepEqual([ov.stock.length, ov.receipts.length, ov.keys.length], [0, 0, 0]);
  asUser(other.keeper);
  assert.match(err(await pp.paperReceiveSubmit({ ...input, lines: [{ ...l, qty: 10, unit: "sheets" }] })), /לא נמצאה/);
  assert.equal(must(await pp.paperJob(a.id))!.state, "none");
});

test("module off: no paper screens and nothing on the job card", async () => {
  const f = await setup();
  asUser(f.owner);
  const a = await f.wo({ sheets: 100, due: "2026-12-05" });
  must(await mods.setModule({ id: "purchasing", enabled: false }));
  assert.equal(must(await pp.paperJob(a.id)), null);
  assert.match(err(await pp.paperNeeds()), /לא פעיל/);
  asUser(f.keeper);
  assert.ok(err(await pp.paperReceiveToday()));
});
