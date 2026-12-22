// the owner 8.12.2026: "שים לב לפירוט של מספר המשטח ה packaging list בשורת ה item description, אני צריך שהיא תכנס לחשבונית, כמו invoice 10353 בשורת
// ה item name ... את תעודות אלה לא צריך לשנות". החשבונית שאיש ה־IT לשעבר מפיק מתעודת היצוא (מסמך 135) מעתיקה את שם השורה מהתעודה (חשבונית 10343), וזה שדה
// "שם פריט" בתנועה: שורה 28 במפרט (stockfromtext.pdf), 100 תווים. מה שנכנס: התיאור, רווח, ומה שה־Packing List מדפיס מתחתיו (packingLineViews,
// אותו מנסח, packingLineText). רק בתעודת יצוא מ־PALLET_NAME_FROM; תעודה קודמת ותעודה מקומית בייט־בייט כמו קודם. ה־PRM והרשומה לא משתנים.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asUser, getSql, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { hashLinesFor } from "@/lib/mes/api/delivery";
import { buildHashMove, palletsInName, PALLET_NAME_FROM, type HashLine } from "@/lib/mes/hashavshevet";
import { MIN_NAME_BEFORE_PALLETS, nameWithPallets, prepareNote } from "@/lib/mes/rules/hash-fit";
import { compareImported, guardNote, NAME_CUT } from "@/lib/mes/rules/hash-guard";
import { FIXED_PREFIX, IMOVEIN } from "@/lib/mes/rules/hash-limits";
import { packingLineText, packingLineViews } from "@/lib/mes/rules/packing-list";
import { CASES } from "./hash-pallet-name-cases.ts";
import { withBlankPerBox, withItemNames } from "./hash-pallet-name-layout.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
type File = { doc: string; prm: string };
const GOLDEN = JSON.parse(readFileSync("_test/golden/hash-export-pallets.json", "utf8")) as Record<keyof typeof CASES, File>;
const span = (prm: string, row: number) => prm.split("\r\n")[row - 1]!.trim().split(/\s+/).map(Number) as [number, number];
const fieldOf = (f: File, row: number, record = 0) => {
  const [from, to] = span(f.prm, row);
  return from ? f.doc.split("\r\n")[record]!.slice(from - 1, to) : null;
};
/** Quant. per box blank (the owner 8.12 via the CTO, option b): more than one item or more than one quantity per box — the rule of hashLinesFor */
const BLANK: Record<keyof typeof CASES, boolean> = { oneItem: false, severalItems: true, severalQtys: true };
/** the file of a case as the new code builds it: each line's name from nameWithPallets over the printed text, row 82 blank where BLANK says */
function built(key: keyof typeof CASES) {
  const c = CASES[key];
  const views = packingLineViews(c.pack, 0);
  const lines = c.lines.map((l, i): HashLine => ({
    ...l,
    itemName: nameWithPallets(l.itemName, packingLineText(views[i]!)).name,
    ...(BLANK[key] ? { footer: { ...l.footer!, perBox: 0, perBoxBlank: true } } : {}),
  }));
  return { file: buildHashMove(lines, c.iso), names: lines.map((l) => l.itemName) };
}
const expected = (key: keyof typeof CASES, names: string[]) => (BLANK[key] ? withBlankPerBox(withItemNames(GOLDEN[key], names)) : withItemNames(GOLDEN[key], names));

test("row 28 is the field: 'שם פריט' of the movement, 100 wide, the one invoice 10343 copied its line text from", () => {
  assert.deepEqual(IMOVEIN.itemName, { row: 28, len: 100 });
});

test("the printed text under the item, on one line, from the packing list's own views: rows, pallets, number — in the print's order", () => {
  const [scanned, typed] = packingLineViews(CASES.severalQtys.pack, 0);
  assert.equal(packingLineText(scanned!), "Pallet #1 2*3000 + 1*500");
  assert.equal(packingLineText(typed!), "1 X 4*2500 Pallet #2", "no scanned pallets: the typed breakdown and the pallet number, as printed");
  assert.equal(packingLineText({ rows: [], pallets: "", counts: "" }), "");
});

test("the name: fits whole; too long cuts the description at a word and keeps the breakdown whole; a very long breakdown keeps 30 chars of the name and cuts at a pallet", () => {
  assert.deepEqual(nameWithPallets("Sample label 50x30 white", "Pallet #2 2*3000 + 1*500"), { name: "Sample label 50x30 white Pallet #2 2*3000 + 1*500", remark: "" }, "as the owner typed on invoice 10353: name, space, breakdown");
  assert.deepEqual(nameWithPallets("Sample label", ""), { name: "Sample label", remark: "" }, "no breakdown: the description untouched");
  const long = "Sample folding carton 210x148x40 with window, matt varnish, two colours, glued side seam, flat";
  const cut = nameWithPallets(long, "Pallet #1 2*3000 + 1*500");
  assert.equal(cut.name, "Sample folding carton 210x148x40 with window, matt varnish, two colours Pallet #1 2*3000 + 1*500");
  assert.ok(cut.name.length <= 100);
  assert.match(cut.remark, /קוצר/);
  const many = Array.from({ length: 8 }, (_, i) => `Pallet #${i + 1} 25*2000`).join(", ");
  const most = nameWithPallets(long, many);
  assert.ok(most.name.length <= 100, `${most.name.length}`);
  assert.ok(most.name.startsWith(long.slice(0, 21)), "the item is still named");
  assert.ok(most.name.split(" Pallet #1 ")[0]!.length >= MIN_NAME_BEFORE_PALLETS - 10, "at least the first words of the name (cut at a word)");
  assert.match(most.name, /Pallet #3 25\*2000$/, "cut after a whole pallet, never in the middle of one");
  assert.match(most.remark, /לא נכנס כולו/);
  // the guard's 100-character warning never fires on a composed name: the file never cuts it blindly
  for (const n of [cut.name, most.name]) assert.equal(guardNote([{ ...CASES.oneItem.lines[0]!, itemName: n }], {}).warn.filter((w) => w.startsWith(NAME_CUT)).length, 0);
});

test("golden export notes (one item / several items / several quantities per box): only row 28 changes, and row 82 goes blank when the note has several items or quantities; every other byte as before; PRM and record length the same", () => {
  for (const key of Object.keys(CASES) as (keyof typeof CASES)[]) {
    const { file, names } = built(key);
    assert.deepEqual(file, expected(key, names), key);
    assert.equal(file.prm, GOLDEN[key].prm, `${key}: the PRM is the one the automatic import already applies`);
    // byte positions: every field of the golden is in the same place with the same text, rows 28 and 82 apart
    for (let row = 2; row <= 87; row++) {
      assert.deepEqual(span(file.prm, row), span(GOLDEN[key].prm, row), `${key} row ${row} position`);
      if (row !== 28 && row !== 82) for (let r = 0; r < CASES[key].lines.length; r++) assert.equal(fieldOf(file, row, r), fieldOf(GOLDEN[key], row, r), `${key} row ${row} record ${r}`);
    }
  }
  assert.equal(fieldOf(built("oneItem").file, 28)!.trimEnd(), "Sample label 50x30 white Pallet #1 1*3000 + 1*2000, Pallet #2 1*3000 + 1*500");
  assert.equal(fieldOf(built("severalItems").file, 28, 1)!.trimEnd(), "Sample sleeve 120x80 back Pallet #3 1*2000 + 1*1000", "numbered across the note, as printed");
  // Quant. per box (row 82, Stock.ExtraNum2, 13 wide): one item, one quantity → the value as today; several → 13 spaces on every record (was 0.000 / 2000.000)
  assert.equal(fieldOf(built("oneItem").file, 82), "     3000.000");
  assert.equal(fieldOf(GOLDEN.severalQtys, 82), "        0.000", "before: 0, as on invoice 10343");
  assert.equal(fieldOf(GOLDEN.severalItems, 82), "     2000.000", "before: the shared value of two different items");
  for (const key of ["severalItems", "severalQtys"] as const) {
    for (let r = 0; r < CASES[key].lines.length; r++) assert.equal(fieldOf(built(key).file, 82, r), " ".repeat(13), `${key} record ${r}`);
    assert.equal(fieldOf(built(key).file, 81), fieldOf(GOLDEN[key], 81), "Number of Boxes unchanged");
  }
  // read-back after the import: a blank row 82 has nothing of ours to compare, so whatever Hashavshevet saved there is not a difference
  const sent = built("severalQtys");
  const lines = CASES.severalQtys.lines.map((l) => ({ ...l, footer: { ...l.footer!, perBox: 0, perBoxBlank: true } }));
  const doc = { count: 1, status: 1, documentId: 135, lines: lines.map((l) => ({ item: l.itemCode, qty: l.qty, price: 0 })), extra: { weight: "420", pallets: "2", boxes: 7, perBox: 0 } };
  assert.deepEqual(compareImported(lines, doc as never), [], `nothing to report (${sent.names.length} lines)`);
  assert.deepEqual(compareImported(lines, { ...doc, extra: { ...doc.extra, perBox: 3000 } } as never), []);
});

test("the date gate: notes dated before PALLET_NAME_FROM are never changed (the owner: 'את תעודות אלה לא צריך לשנות')", () => {
  assert.equal(PALLET_NAME_FROM, "2026-12-10");
  assert.equal(palletsInName("2026-12-09T12:00:00Z"), false);
  assert.equal(palletsInName("2026-12-10T00:00:00Z"), true);
  assert.equal(palletsInName(""), false);
});

test("a real export note through hashLinesFor: the pallet text goes into row 28 from the gate date on; an older note and a local note are byte for byte as before", async () => {
  const uid = `pn-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל משלוחים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל שם שורה" }));
  const ord = (await raw(`select id, customer, job_no, description from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as { id: string; customer: string; job_no: string };
  const other = (await raw(`select id, customer, job_no from orders where plant_id = $1 and job_no = '241107'`, [p.plantId]))[0] as { id: string; customer: string; job_no: string };
  await raw(`update orders set customer = $1 where id = $2`, [ord.customer, other.id]);
  await raw(
    `insert into customers (id, plant_id, name, address, city, customer_no, foreign_customer, currency, hs_code, incoterms) values ($1, $2, $3, '1 Sample Road', 'Testville', '19001', true, 'USD', '00000000/0', 'EXW')
     on conflict (plant_id, name) do update set foreign_customer = true, customer_no = '19001', currency = 'USD', hs_code = '00000000/0'`,
    [crypto.randomUUID(), p.plantId, ord.customer],
  );
  const note = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 20 }, { orderId: other.id, qty: 10 }], lang: "en", perCarton: 3, cartonKg: 10 }));
  const wos = (await raw(`select id from work_orders where plant_id = $1 order by wo_no limit 3`, [p.plantId])) as { id: string }[];
  for (const [woId, woNo, orderId, qty, cartons] of [
    [wos[0]!.id, `${ord.job_no}/1/1/1`, ord.id, 12, 4],
    [wos[1]!.id, `${ord.job_no}/1/1/2`, ord.id, 8, 3],
    [wos[2]!.id, `${other.job_no}/1/1/1`, other.id, 10, 4],
  ] as [string, string, string, number, number][]) {
    await raw(`insert into delivery_pallets (delivery_id, wo_id, plant_id, wo_no, order_id, qty, cartons) values ($1, $2, $3, $4, $5, $6, $7)`, [note.id, woId, p.plantId, woNo, orderId, qty, cartons]);
  }
  await raw(`update delivery_lines set pallets = 2 where delivery_id = $1 and order_id = $2`, [note.id, ord.id]);
  await raw(`update delivery_lines set pallets = 1, per_carton = 2 where delivery_id = $1 and order_id = $2`, [note.id, other.id]);
  must(await api.issueDelivery(note.id));

  const fileOn = async (date: string) => {
    await raw(`update deliveries set doc_date = $1 where id = $2`, [date, note.id]);
    const prepared = prepareNote(await hashLinesFor(await getSql(), p.plantId, note.id));
    return { prepared, file: buildHashMove(prepared.lines, `${date}T12:00:00Z`) };
  };
  const old = await fileOn("2026-12-09");
  const now = await fileOn("2026-12-10");
  const descriptions = (await raw(`select description from delivery_lines where delivery_id = $1 order by job_no`, [note.id])) as { description: string }[];
  // the print, from the same views the packing list draws
  const printed = must(await api.getDelivery(note.id));
  const views = packingLineViews(printed.lines, printed.perCarton).map(packingLineText);
  assert.deepEqual(views, ["Pallet #1 4*3, Pallet #2 2*3 + 1*2", "Pallet #3 5*2"]);

  // before the gate: the description alone, exactly as before this change
  assert.deepEqual(old.prepared.lines.map((l) => l.itemName), descriptions.map((d) => d.description));
  assert.ok(old.prepared.lines.every((l) => l.cardName === undefined));
  // from the gate: description + the printed text, in row 28; the item card keeps the plain name
  assert.deepEqual(
    now.prepared.lines.map((l) => l.itemName),
    descriptions.map((d, i) => `${d.description} ${views[i]}`),
  );
  assert.deepEqual(now.prepared.lines.map((l) => l.cardName), descriptions.map((d) => d.description), "a new item card is opened with the item's own name");
  assert.deepEqual(
    now.file.doc.split("\r\n").filter(Boolean).map((_, r) => fieldOf(now.file, 28, r)!.trimEnd()),
    descriptions.map((d, i) => `${d.description} ${views[i]}`),
  );
  // nothing else moved: the new file is the old one with row 28 replaced and row 82 blank, apart from the date rows of the note itself
  const sameDate = { doc: old.file.doc.replaceAll("09/12/2026", "10/12/2026"), prm: old.file.prm };
  assert.deepEqual(now.file, withBlankPerBox(withItemNames(sameDate, now.prepared.lines.map((l) => l.itemName))));
  // footer: two items, units per box 3 and 2 → row 82 blank from the gate; before it 0.000 as always
  assert.equal(fieldOf(old.file, 82), "        0.000");
  assert.equal(fieldOf(now.file, 82), " ".repeat(13));
  assert.equal(fieldOf(now.file, 82, 1), " ".repeat(13));
  // two items with the same units per box: still blank (more than one item)
  await raw(`update delivery_lines set per_carton = 3 where delivery_id = $1 and order_id = $2`, [note.id, other.id]);
  assert.equal(fieldOf((await fileOn("2026-12-10")).file, 82), " ".repeat(13));
  // one item, one quantity per box (both lines the same item code and 3 per box): the value, as today
  await raw(`update delivery_lines set item_code = (select item_code from delivery_lines where delivery_id = $1 and order_id = $2) where delivery_id = $1 and order_id = $3`, [note.id, ord.id, other.id]);
  assert.equal(fieldOf((await fileOn("2026-12-10")).file, 82), "        3.000");
  assert.equal(fieldOf((await fileOn("2026-12-09")).file, 82), "        3.000");
  assert.ok(!now.prepared.fixed.some((f) => f.startsWith(FIXED_PREFIX) && /שם השורה/.test(f)), "a name that fits carries no remark");

  // a local note (document 21) of the same lines never carries it
  await raw(`update customers set foreign_customer = false, currency = 'ILS' where plant_id = $1 and name = $2`, [p.plantId, ord.customer]);
  const local = await fileOn("2026-12-10");
  assert.deepEqual(local.prepared.lines.map((l) => l.itemName), descriptions.map((d) => d.description));
});
