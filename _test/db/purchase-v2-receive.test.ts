// PURCHASING-V2, PR (c) — קבלה בסריקה (docs/specs/purchasing-v2.md §5.6, CTO 1.12: סריקה בלבד): מה נסרק (מספר ההזמנה, GS1, תווית),
// משטח לכל סריקה, תווית כפולה נדחית, תווית לא מוכרת נלמדת, קבלה חלקית דרך הקבלה של חלק 5, ח״צ עולה במלאי והדרישה "הגיע".
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as mods from "@/modules/api";
import * as v2 from "@/modules/purchasing/api-v2";
import { requireMember } from "@/lib/mes/api/core";
import { boardKey } from "@/modules/purchasing/rules/board";
import { labelKey, palletsToLines, parseGs1, poNumberOf, readScan, usualQty } from "@/modules/purchasing/rules/scan";
import * as rq from "@/modules/purchasing/server/requisitions.server";
import * as sup from "@/modules/purchasing/server/suppliers.server";
import { approveOrder } from "@/modules/purchasing/server/orders.server";
import { phoneScreen } from "@/lib/mes/rules/phone";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const err = (r: R<unknown>) => (r.ok ? "" : r.error);
const PHOTO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

test("what was scanned: our order number in any form, GS1 with GTIN / lot / qty, a plain label", () => {
  assert.equal(poNumberOf("26/R00012"), 26200012);
  assert.equal(poNumberOf(" 26/r12 "), 26200012);
  assert.equal(poNumberOf("26200012"), 26200012);
  assert.equal(poNumberOf("abc"), null);
  assert.deepEqual(readScan("26/R00041"), { poNumber: 26200041, code: "", gtin: "", lot: "", qty: null });
  const g = parseGs1("(01)07290000000017(10)LOT4471(30)500");
  assert.deepEqual(g, { "01": "07290000000017", "10": "LOT4471", "30": "500" });
  const GS = String.fromCharCode(29);
  assert.deepEqual(parseGs1(`010729000000001710LOT4471${GS}30500`), { "01": "07290000000017", "10": "LOT4471", "30": "500" }, "raw scanner output with GS");
  assert.deepEqual(readScan("(01)07290000000017(10)LOT4471(30)500"), { poNumber: null, code: "07290000000017", gtin: "07290000000017", lot: "LOT4471", qty: 500 });
  assert.equal(readScan(" gz-e-br-72102 ").code, "GZ-E-BR-72102");
  assert.equal(labelKey("gz e br 72102"), labelKey("GZEBR72102"), "spaces and case don't matter");
});

test("pallets → receipt lines: summed per line; a label twice, a line not on the order, a bad qty, nothing scanned — stop", () => {
  const ok = palletsToLines(
    [
      { lineId: 1, qty: 500, label: "A", lot: "" },
      { lineId: 1, qty: 520, label: "B", lot: "" },
      { lineId: 2, qty: 10, label: "", lot: "" },
    ],
    [1, 2],
  );
  assert.deepEqual(ok, { lines: [{ lineId: 1, qty: 1020 }, { lineId: 2, qty: 10 }], stop: [] });
  const bad = palletsToLines(
    [
      { lineId: 1, qty: 500, label: "A", lot: "" },
      { lineId: 1, qty: 500, label: " a ", lot: "" },
      { lineId: 9, qty: 0, label: "", lot: "" },
    ],
    [1],
  );
  assert.deepEqual(bad.stop, ["משטח 2: התווית כבר נסרקה", "משטח 3: לא שורה בהזמנה", "משטח 3: כמות לא תקינה"]);
  assert.deepEqual(palletsToLines([], [1]).stop, ["לא נסרק אף משטח"]);
  assert.equal(usualQty([500, 520, 500, 480]), 500);
  assert.equal(usualQty([]), null);
});

async function setup() {
  const owner = `pr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: "מפעל קבלה" }));
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  must(await api.createOperator({ name: "מחסנאי", username: `mk${crypto.randomUUID().slice(0, 4)}`, password: "12345678", role: "operator", machineIds: [] }));
  const keeper = ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = 'מחסנאי' and m.plant_id = $1`, [p.plantId]))[0] as { user_id: string }).user_id;
  must(await mods.setMemberGrant({ userId: keeper, grantId: "purchasing.receive", on: true }));
  return { p, owner, keeper, sql: await getSql() };
}

test("receive by scan: the order's QR opens it, a known label gives its line and qty, an unknown one is learned; partial receipt with the note photo; board stock up; the requisition arrives when the line is full", async () => {
  const { p, owner, keeper, sql } = await setup();
  const m = await requireMember(owner);
  const key = boardKey({ kind: "ח״צ", colour: "חום", flute: "E", w: 720, l: 1020 });
  await sup.createItem(sql, m, {
    name: "ח״צ חום E 72×102",
    unit: "גיליון",
    family: "board",
    packQty: 500,
    minQty: null,
    reorderPoint: null,
    materialKey: key,
    itemKey: "71020",
    suppliers: [{ supplierKey: "60245", supplierCode: "GZ-E-BR-72102", price: 1.84, leadDays: 6, preferred: true }],
  });
  // פקע שצריכה 1,030 גיליונות → טיוטה אוטומטית (ספק מועדף + מחיר) → אישור
  const orderId = crypto.randomUUID();
  const wo = crypto.randomUUID();
  await raw(
    `insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec, center_traits)
     values ($1, $2, '880001', 'PO1', 'לקוח', 'IT1', 'מגש', 1000, 1000, 1000, '2026-12-06', $3, '{}', $4)`,
    [orderId, p.plantId, owner, JSON.stringify({ paper: { sheetSize: "72/102" }, mount: { type: 'ח"צ חום' } })],
  );
  await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, qty_in_sheets, created_by) values ($1, $2, '880001', $3, 1000, 1000, 'released', true, $4)`, [wo, p.plantId, orderId, owner]);
  await raw(`insert into route_steps (id, work_order_id, seq, center_id, status) values ($1, $2, 1, 'mount', 'pending')`, [crypto.randomUUID(), wo]);
  await rq.raiseRequisitions(sql, p.plantId);
  const po = (await raw(`select id from purchase_orders where plant_id = $1 and auto = 'req'`, [p.plantId]))[0] as { id: string };
  const { number } = await approveOrder(sql, m, po.id);
  // הקריאה מחשבשבת: ההזמנה פתוחה, 1,500 גיליונות (מעוגל לאריזה)
  const line = { lineId: 501, docId: 77, number, date: "2026-12-01", accountKey: "60245", accountName: "גלי הצפון", line: 1, itemKey: "71020", itemName: "ח״צ חום E 72×102", details: "", qty: 1500, open: 1500, closed: 0, received: 0, receivedAt: null, due: "2026-12-06", price: 1.84, currency: 'ש"ח', docClosed: false };
  await raw(`insert into purchase_snapshot (plant_id, at, lines) values ($1, now(), $2::jsonb) on conflict (plant_id) do update set lines = excluded.lines`, [p.plantId, JSON.stringify([line])]);

  asUser(keeper);
  const home = must(await v2.receiveScanHome());
  assert.equal(home.length, 1);
  assert.deepEqual(home[0]!.jobs, ["880001"], "the jobs waiting for it");
  const opened = must(await v2.receiveScanResolve({ code: "26/R" + String(number % 1_000_000 - 200_000).padStart(5, "0") } as never));
  assert.equal(opened.kind, "po");
  const ctx = { poNumber: number, supplierKey: "60245" };
  const known = must(await v2.receiveScanResolve({ code: "gz-e-br-72102", ...ctx } as never));
  assert.equal(known.kind, "pallet");
  assert.ok(known.kind === "pallet" && known.known && known.lineId === 501, "the supplier's code on the item card");
  const unknown = must(await v2.receiveScanResolve({ code: "PAL-6/8-LOT4471", ...ctx } as never));
  assert.ok(unknown.kind === "pallet" && !unknown.known && unknown.lineId === 501, "one open line: proposed, a person confirms");
  // בלי צילום תעודה — עוצר (כמו קבלה רגילה)
  const pallets = [
    { lineId: 501, qty: 500, label: "GZ-E-BR-72102-0001", lot: "" },
    { lineId: 501, qty: 520, label: "PAL-6/8-LOT4471", lot: "4471" },
  ];
  assert.match(err(await v2.receiveScanSubmit({ ...ctx, pallets, noteNumber: "5512", photo: "", note: "" } as never)), /צילום/);
  assert.match(err(await v2.receiveScanSubmit({ ...ctx, pallets: [...pallets, pallets[0]!], noteNumber: "5512", photo: PHOTO, note: "" } as never)), /כבר נסרקה/);
  const done = must(await v2.receiveScanSubmit({ ...ctx, pallets, noteNumber: "5512", photo: PHOTO, note: "" } as never));
  assert.match(done.number, /\/K\d{5}$/);
  assert.ok(done.warn.length > 0, "partial: a warning, the line stays open");
  const rows = (await raw(`select label_code, lot, qty from purchase_receipt_pallets where receipt_id = $1 order by qty`, [done.id])) as any[];
  assert.deepEqual(rows.map((r) => [r.label_code, Number(r.qty)]), [["GZ-E-BR-72102-0001", 500], ["PAL-6/8-LOT4471", 520]]);
  const lines = (await raw(`select qty from purchase_receipt_lines where receipt_id = $1`, [done.id])) as any[];
  assert.equal(Number(lines[0].qty), 1020);
  assert.equal((await rq.boardStock(sql, p.plantId)).get(key), 1020, "board stock up at once");
  // התווית הלא מוכרת נלמדה
  const again = must(await v2.receiveScanResolve({ code: "pal-6/8-lot4471", ...ctx } as never));
  assert.ok(again.kind === "pallet" && again.known);
  assert.equal(((await raw(`select state from purchase_requisitions where wo_id = $1`, [wo]))[0] as any).state, "ordered", "partial: not arrived yet");
  // השאר: הקבלה שעוד לא נקראה מחשבשבת כבר נספרת (pendingByLine) — פתוחים 480; משטח אחד משלים
  assert.equal(must(await v2.receiveScanHome())[0]!.lines[0]!.open, 480);
  must(await v2.receiveScanSubmit({ ...ctx, pallets: [{ lineId: 501, qty: 480, label: "GZ-LAST", lot: "" }], noteNumber: "5530", photo: PHOTO, note: "" } as never));
  assert.equal(((await raw(`select state from purchase_requisitions where wo_id = $1`, [wo]))[0] as any).state, "arrived");
  assert.equal((await rq.boardStock(sql, p.plantId)).get(key), 1500);
  // תעודה כפולה של אותו ספק — עוצר
  assert.match(err(await v2.receiveScanSubmit({ ...ctx, pallets: [{ lineId: 501, qty: 1, label: "", lot: "" }], noteNumber: "5512", photo: PHOTO, note: "" } as never)), /כבר נקלטה|לא נמצאה|יתרה/);
  asUser(owner);
});

test("who receives by scan: the storekeeper grant, admin, production; not a plain worker; module off — nobody; it is a phone screen", async () => {
  assert.ok(phoneScreen("/receive/scan"), "opens on the phone without the 'made for a computer' screen");
  const { p, owner } = await setup();
  must(await api.createOperator({ name: "עובד", username: `wk${crypto.randomUUID().slice(0, 4)}`, password: "12345678", role: "operator", machineIds: [] }));
  const plain = ((await raw(`select m.user_id from members m join "user" u on u.id = m.user_id where u.name = 'עובד' and m.plant_id = $1`, [p.plantId]))[0] as { user_id: string }).user_id;
  asUser(plain);
  assert.match(err(await v2.receiveScanHome()), /למחסנאי/);
  asUser(owner);
  must(await v2.receiveScanHome());
  must(await mods.setModule({ id: "purchasing", enabled: false }));
  assert.ok(err(await v2.receiveScanHome()));
});
