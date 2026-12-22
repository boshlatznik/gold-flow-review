// משטחים לכל שורה בתעודת משלוח (the owner 1.12, M00317/26: "כמות המשטחים רשומה לא נכונה! תקן דחוף" — שתי שורות, כל אחת "3 משטחים").
// הטופס הציע לשורה את כל המשטחים שהגיעו למחסן להזמנה אי פעם (listShipCandidates.pallets), גם כאלה שיצאו בתעודה קודמת, וההנפקה שמרה את זה.
// עכשיו ההנפקה קובעת את מספר המשטחים של כל שורה מהמשטחים שנקשרו לתעודה (delivery_pallets), ומשטח משותף לשתי שורות מסומן "משותף".
// אף בדיקה כאן לא שולחת לחשבשבת.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { linePalletCell, linkedPalletCounts, packCounts, sharedPalletLines } from "@/lib/mes/rules/delivery-pack";
import { packingLineViews, physicalPallets } from "@/lib/mes/rules/packing-list";
import { checkColumns, checkStatement } from "../../scripts/db-read.mjs";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const usedJobNos = new Set<string>();
let seq = 0;
function freshJobNo(): string {
  let no: string;
  do no = String(730000 + Math.floor(Math.random() * 40000) + ++seq);
  while (usedJobNos.has(no));
  usedJobNos.add(no);
  return no;
}

async function plant() {
  const uid = `nlp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל משטחים" }));
}

/** הזמנה עם משטחים שהגיעו לממתין למשלוח, בגדלים שנתנו */
async function orderWithPallets(customer: string, item: string, pallets: number[]) {
  const qty = pallets.reduce((n, q) => n + q, 0);
  const jobNo = freshJobNo();
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: item, description: `פריט ${item}`, qty, gross: qty, dueDate: "2026-12-01" } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as { plant_id: string }).plant_id;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  for (const q of pallets) must(await createPallet({ woId, qty: q, print: false } as never));
  return { orderId, jobNo };
}

/** מה שטופס /ship שלח לפני התיקון: מספר המשטחים של השורה = listShipCandidates.pallets */
async function candidate(orderId: string) {
  return must(await api.listShipCandidates()).find((r) => r.id === orderId)!;
}

const linePallets = async (id: string) =>
  ((await raw(`select l.item_code, l.pallets from delivery_lines l where l.delivery_id = $1 order by l.item_code`, [id])) as { item_code: string; pallets: number }[]).map((l) => `${l.item_code}:${Number(l.pallets)}`);

test("rules: a line counts only its own linked pallets; unknown stays unknown; a shared pallet number is marked, never counted twice", () => {
  const lines = [
    { order_id: "a", job_no: "1001", qty: 200 },
    { order_id: "b", job_no: "1002", qty: 50 },
  ];
  const linked = [
    { wo_no: "1001/1/1", order_id: "a", qty: 100 },
    { wo_no: "1001/1/2", order_id: "a", qty: 100 },
    { wo_no: "1002/1/1", order_id: "b", qty: 50 },
  ];
  assert.deepEqual(linkedPalletCounts(lines, linked), [2, 1], "each line its own pallets, no sum between lines");
  assert.deepEqual(linkedPalletCounts(lines, linked.slice(0, 1).concat(linked.slice(2))), [null, 1], "pallets that do not add up to the line: unknown, the stored count stays");
  assert.deepEqual(linkedPalletCounts(lines, []), [null, null], "no linked pallet (old system goods): unknown");
  assert.deepEqual(linkedPalletCounts([...lines, { order_id: "a", job_no: "1001", qty: 0 }], linked)[0], null, "two lines of one order and job: no guess");

  assert.deepEqual(sharedPalletLines([{ palletNo: "1" }, { palletNo: "1" }, { palletNo: "2" }]), [true, true, false]);
  assert.deepEqual(sharedPalletLines([{ palletNo: "1-2" }, { palletNo: "2,3" }]), [true, true]);
  assert.deepEqual(sharedPalletLines([{ palletNo: "" }, { palletNo: "" }]), [false, false], "no number: nothing to know");
  assert.equal(packCounts({ cartons: 22, pallets: 1, palletNo: "1", shared: true }, "he"), "22 קרטונים · משטח מספר 1 (משותף)");
  assert.equal(packCounts({ cartons: 22, pallets: 2 }, "he"), "22 קרטונים · 2 משטחים");
  assert.equal(packCounts({ cartons: 0, pallets: 1, palletNo: "1", shared: true }, "en"), "Pallet #1 (shared)");
  const en = [
    { qty: 10, perCarton: 0, cartons: 0, pallets: 1, palletNo: "1", packSplit: "", packByLine: true, palletRows: [] },
    { qty: 10, perCarton: 0, cartons: 0, pallets: 1, palletNo: "1", packSplit: "", packByLine: true, palletRows: [] },
  ];
  assert.equal(physicalPallets(en), 1, "a shared pallet is one pallet in the note total");
  assert.deepEqual(packingLineViews(en, 0).map((v) => v.counts), ["Pallet #1 (shared)", "Pallet #1 (shared)"]);
});

test("M00317/26: two lines with their own pallets print each line's pallets on this note, not every pallet the order ever sent to shipping", async () => {
  await plant();
  const customer = "תה לבדיקה בע\"מ";
  // כמו בתעודה החיה (צילום המגירה ב־/ship, 1.12): 204185 על משטח 3 בלבד (8,625), 204186 על משטחים 2 ו־3 (1,400 + 750).
  // לכל הזמנה הגיעו 3 משטחים למחסן, והקודמים יצאו בתעודה קודמת — הטופס הציע 3 לשתי השורות
  const a = await orderWithPallets(customer, "204185", [1000, 1000, 8625]);
  const b = await orderWithPallets(customer, "204186", [500, 1400, 750]);
  const first = must(await api.createDelivery({ lines: [{ orderId: a.orderId, qty: 2000 }, { orderId: b.orderId, qty: 500 }] } as never)).id;
  must(await api.issueDelivery({ id: first } as never));

  const rowA = await candidate(a.orderId);
  const rowB = await candidate(b.orderId);
  assert.equal(rowA.pallets, 3, "the waiting list still shows every pallet that reached shipping");
  assert.equal(rowB.pallets, 3);
  assert.deepEqual([rowA.palletsLeft, rowB.palletsLeft], [1, 2], "and what is left");
  // מה שהטופס הישן שלח: row.pallets
  const id = must(await api.createDelivery({ lines: [{ orderId: a.orderId, qty: 8625, pallets: rowA.pallets }, { orderId: b.orderId, qty: 2150, pallets: rowB.pallets }] } as never)).id;
  must(await api.issueDelivery({ id } as never));
  const woNos = ((await raw(`select wo_no from delivery_pallets where delivery_id = $1 order by wo_no`, [id])) as { wo_no: string }[]).map((r) => r.wo_no.split("/").pop());
  assert.deepEqual(woNos.sort(), ["2", "3", "3"], "pallet #3 of 204185, pallets #2 and #3 of 204186");
  assert.deepEqual(await linePallets(id), ["204185:1", "204186:2"], "a line on pallet #3 counts 1, a line on pallets #2 and #3 counts 2 — a count, never the pallet number");
  const doc = must(await api.getDelivery(id as never));
  assert.deepEqual(Object.fromEntries(doc.lines.map((l) => [l.itemCode, packCounts(l, "he").split(" · ").pop()])), { "204185": "משטח אחד", "204186": "2 משטחים" });
  assert.equal(Number((await raw(`select pallets from deliveries where id = $1`, [id]))[0]!.pallets), 0, "no note total on a two-line Hebrew note (owner 2.11)");

  // the note itself (screen, print and the mail's copy draw the same sheet): a "משטחים" column on the left of each row, this line's count only
  assert.deepEqual(Object.fromEntries(doc.lines.map((l) => [l.itemCode, linePalletCell(l)])), { "204185": "1", "204186": "2" });
  const sheet = readFileSync("src/components/delivery-docs.tsx", "utf8");
  assert.match(sheet, />כמות<\/th>\s*\{[^\n]*\n\s*\{placeLine \? <th[^>]*>משטחים<\/th>/, "a 'משטחים' header right after the quantity's (RTL: on its left)");
  assert.match(sheet, /\{heNum\(line\.qty\)\}<\/td>\s*\n\s*\{placeLine \? <td[^>]*>\{linePalletCell\(line\)\}<\/td>/, "each row's cell is linePalletCell, next to its quantity");

  // the read-only query for the live note (scripts/db-read/note-pallets-m00317.sql) passes the guard and reads this note the same way
  const query = readFileSync("scripts/db-read/note-pallets-m00317.sql", "utf8");
  const checked = checkStatement(query) as { ok: boolean; reason?: string; statement?: string };
  assert.ok(checked.ok, checked.reason);
  const statement = checked.statement!;
  const docNo = String(doc.docNo);
  const here = statement.replace("d.doc_no in ('26/M00317', 'M00317/26') and d.customer like '%לקוח ו%'", `d.id = '${id}'`);
  assert.notEqual(here, statement, "the note filter is where the test expects it");
  const rows = (await raw(here)) as Record<string, unknown>[];
  checkColumns(Object.keys(rows[0]!));
  const of = (item: string) => rows.filter((r) => r.item_code === item);
  assert.equal(of("204185").length, 1, `${docNo}: one row per linked pallet`);
  assert.equal(of("204186").length, 2);
  assert.equal(Number(of("204185")[0]!.stored_line_pallets), 1);
  assert.equal(Number(of("204186")[0]!.stored_line_pallets), 2);
  assert.equal(Number(of("204185")[0]!.order_pallets_ever_at_ship), 3, "what the form offered before the fix");
  assert.ok(rows.every((r) => Number(r.linked_on_other_line) === 0 && r.pallet_order_matches_line === true));
});

test("two lines that share a pallet: each keeps its own count, both are marked 'משותף', the note's physical pallets count it once", async () => {
  await plant();
  const customer = "לקוח משטח משותף";
  const a = await orderWithPallets(customer, "SH-A", [300]);
  const b = await orderWithPallets(customer, "SH-B", [200]);
  const rowA = await candidate(a.orderId);
  const id = must(await api.createDelivery({ lines: [{ orderId: a.orderId, qty: 300, pallets: rowA.pallets + 2, palletNo: "1" }, { orderId: b.orderId, qty: 200, palletNo: "1" }] } as never)).id;
  must(await api.issueDelivery({ id } as never));
  assert.deepEqual(await linePallets(id), ["SH-A:1", "SH-B:1"], "a typed count that is not what left is corrected by the linked pallets");
  const doc = must(await api.getDelivery(id as never));
  const shared = sharedPalletLines(doc.lines);
  assert.deepEqual(doc.lines.map((l, i) => packCounts({ ...l, shared: shared[i] }, "he").split(" · ").pop()), ["משטח מספר 1 (משותף)", "משטח מספר 1 (משותף)"]);
  assert.equal(physicalPallets(doc.lines.map((l) => ({ pallets: l.pallets, palletNo: l.palletNo, packByLine: l.packByLine, palletRows: [] }))), 1);
});
