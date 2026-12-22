// Packing List באנגלית (בעלים 24.11, צילום מסומן באדום): בכל שורה "pallet #1 25*2000  pallet #2 25*2000" — לכל משטח פיזי מספר משלו, גם לשני משטחים של אותו מק״ט —
// במקום "2 X 25*2000" ו"50 boxes · Pallet #1"; ובתחתית סך הקרטונים של כל התעודה פעם אחת ("Total Boxes") ליד המשקל. הבדיקות: הכללים, טעינת המשטחים מהסריקה, וההדפסה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { numberPallets, packCounts, palletNosText, palletRowsText, parsePalletNos, totalBoxes } from "@/lib/mes/rules/delivery-pack";
import { packingLineViews, packingTotalBoxes } from "@/lib/mes/rules/packing-list";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("pallet numbers: a typed list or range is read as typed; a line with two pallets and no number gets 1-2 and the next line 3; one number on a two-pallet line is its first", () => {
  assert.deepEqual(parsePalletNos("1"), [1]);
  assert.deepEqual(parsePalletNos("1-3"), [1, 2, 3]);
  assert.deepEqual(parsePalletNos("1,3-4"), [1, 3, 4]);
  assert.deepEqual(parsePalletNos("x, ,2"), [2], "what is not a number is dropped");
  assert.deepEqual(parsePalletNos(""), []);
  // the owner's example: line 1 on two pallets, line 2 on one
  assert.deepEqual(numberPallets([{ palletNo: "", count: 2 }, { palletNo: "", count: 1 }]), [[1, 2], [3]]);
  // typed on the first line: "1" on two pallets is 1 and 2, and the next line goes on from there
  assert.deepEqual(numberPallets([{ palletNo: "1", count: 2 }, { palletNo: "", count: 1 }]), [[1, 2], [3]]);
  assert.deepEqual(numberPallets([{ palletNo: "1-2", count: 2 }, { palletNo: "3", count: 1 }]), [[1, 2], [3]]);
  // typed numbers are law (the owner 24.11 18:27, #infppd): printed as typed, in the typed order, repeats across lines allowed — one physical pallet can hold two items
  assert.deepEqual(numberPallets([{ palletNo: "1", count: 1 }, { palletNo: "1", count: 1 }]), [[1], [1]]);
  assert.deepEqual(numberPallets([{ palletNo: "1", count: 2 }, { palletNo: "2", count: 1 }]), [[1, 2], [2]], "a typed 2 stays 2, even after a line that took 1-2");
  assert.deepEqual(numberPallets([{ palletNo: "3,5", count: 2 }, { palletNo: "7", count: 1 }]), [[3, 5], [7]]);
  assert.deepEqual(numberPallets([{ palletNo: "5,3", count: 2 }]), [[5, 3]], "in the typed order");
  assert.deepEqual(numberPallets([{ palletNo: "2-3", count: 2 }, { palletNo: "1", count: 1 }]), [[2, 3], [1]], "not in the order of the note");
  // an empty line is the only one numbered automatically: after the highest number used so far
  assert.deepEqual(numberPallets([{ palletNo: "1", count: 1 }, { palletNo: "1", count: 1 }, { palletNo: "", count: 1 }]), [[1], [1], [2]]);
  assert.deepEqual(numberPallets([{ palletNo: "7", count: 1 }, { palletNo: "", count: 2 }, { palletNo: "1", count: 1 }]), [[7], [8, 9], [1]]);
  // a typed start above the run is kept, and the next line goes on after it
  assert.deepEqual(numberPallets([{ palletNo: "5", count: 2 }, { palletNo: "", count: 1 }]), [[5, 6], [7]]);
  // a line with no pallet rows still moves the counter by what was typed on it
  assert.deepEqual(numberPallets([{ palletNo: "4", count: 0 }, { palletNo: "", count: 1 }]), [[], [5]]);
  assert.equal(palletNosText([1, 2]), "1-2");
  assert.equal(palletNosText([1, 3, 4, 7]), "1,3-4,7");
});

test("the line text: each pallet with its own number and cartons; a part-carton pallet shows its parts; no units per carton falls back to the counted boxes, then to the number alone", () => {
  const two = [{ woNo: "193305/1/1/1", qty: 50000, cartons: 25 }, { woNo: "193305/1/1/2", qty: 50000, cartons: 25 }];
  assert.equal(palletRowsText(two, [1, 2], 2000), "Pallet #1 25*2000, Pallet #2 25*2000");
  assert.equal(palletRowsText([{ woNo: "x/1", qty: 50000, cartons: 25 }], [3], 2000), "Pallet #3 25*2000");
  assert.equal(palletRowsText([{ woNo: "x/1", qty: 32100, cartons: 17 }], [1], 2000), "Pallet #1 16*2000 + 1*100");
  assert.equal(palletRowsText([{ woNo: "x/1", qty: 50000, cartons: 25 }], [1], 0), "Pallet #1 25 boxes");
  assert.equal(palletRowsText([{ woNo: "x/1", qty: 50000, cartons: 0 }], [1], 0), "Pallet #1");
  // no carton count per line any more in the English line text
  assert.doesNotMatch(packCounts({ cartons: 0, pallets: 2, palletNo: "" }, "en"), /box/);
});

test("total boxes: one count for the whole note, only when every line has its cartons (a partial sum would read as the whole shipment)", () => {
  assert.equal(totalBoxes([{ cartons: 50 }, { cartons: 25 }]), 75);
  assert.equal(totalBoxes([{ cartons: 50 }, { cartons: 0 }]), 0);
  assert.equal(totalBoxes([]), 0);
});

test("a scanned English note: the pallets of each line come with it, in order, with their quantities; they print as the owner drew it; total boxes and weight at the bottom", async () => {
  const uid = `pl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל משלוחים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל Packing List" }));
  const ord = (await raw(`select id, customer, job_no from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as { id: string; customer: string; job_no: string };
  const other = (await raw(`select id, customer, job_no from orders where plant_id = $1 and job_no = '241107'`, [p.plantId]))[0] as { id: string; customer: string; job_no: string };
  await raw(`update orders set customer = $1 where id = $2`, [ord.customer, other.id]);
  await raw(`insert into customers (id, plant_id, name, address, city, customer_no, foreign_customer, currency, hs_code, incoterms) values ($1, $2, $3, '132 W 36th Street', 'NY', '12009', true, 'USD', '49090000/8', 'EXW') on conflict (plant_id, name) do update set foreign_customer = true, hs_code = '49090000/8', incoterms = 'EXW'`, [crypto.randomUUID(), p.plantId, ord.customer]);
  const note = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 20 }, { orderId: other.id, qty: 10 }], lang: "en", perCarton: 2, cartonKg: 10 }));
  const wos = (await raw(`select id from work_orders where plant_id = $1 order by wo_no limit 3`, [p.plantId])) as { id: string }[];
  const jobOf = (orderId: string) => (orderId === ord.id ? ord.job_no : other.job_no);
  const rows: [string, string, number, number][] = [
    [wos[0]!.id, `${ord.job_no}/1/1/2`, 10, 5],
    [wos[1]!.id, `${ord.job_no}/1/1/1`, 10, 5],
    [wos[2]!.id, `${other.job_no}/1/1/1`, 10, 5],
  ];
  for (const [woId, woNo, qty, cartons] of rows) {
    await raw(`insert into delivery_pallets (delivery_id, wo_id, plant_id, wo_no, order_id, qty, cartons) values ($1, $2, $3, $4, $5, $6, $7)`, [note.id, woId, p.plantId, woNo, woNo.startsWith(ord.job_no) ? ord.id : other.id, qty, cartons]);
  }
  await raw(`update delivery_lines set pallets = 2 where delivery_id = $1 and order_id = $2`, [note.id, ord.id]);
  await raw(`update delivery_lines set pallets = 1 where delivery_id = $1 and order_id = $2`, [note.id, other.id]);
  void jobOf;
  const doc = must(await api.getDelivery(note.id));
  const one = doc.lines.find((l) => l.orderId === ord.id)!;
  const two = doc.lines.find((l) => l.orderId === other.id)!;
  assert.deepEqual(one.palletRows.map((r) => [r.woNo, r.qty, r.cartons]), [[`${ord.job_no}/1/1/1`, 10, 5], [`${ord.job_no}/1/1/2`, 10, 5]], "in pallet order, not in scan order");
  assert.equal(two.palletRows.length, 1);

  // pallets that don't add up to the line's quantity are not used (the print stays as it was, no invented pallet)
  await raw(`update delivery_pallets set qty = 8 where delivery_id = $1 and wo_id = $2`, [note.id, wos[0]!.id]);
  assert.deepEqual(must(await api.getDelivery(note.id)).lines.find((l) => l.orderId === ord.id)!.palletRows, []);
  await raw(`update delivery_pallets set qty = 10 where delivery_id = $1 and wo_id = $2`, [note.id, wos[0]!.id]);
  // a pallet count that differs from the pallets found: not used either
  await raw(`update delivery_lines set pallets = 3 where delivery_id = $1 and order_id = $2`, [note.id, ord.id]);
  assert.deepEqual(must(await api.getDelivery(note.id)).lines.find((l) => l.orderId === ord.id)!.palletRows, []);
  await raw(`update delivery_lines set pallets = 2 where delivery_id = $1 and order_id = $2`, [note.id, ord.id]);

  // the print: pallet rows with numbers 1-2 and 3, no "N boxes" per line, total boxes once
  must(await api.issueDelivery(note.id));
  const issued = must(await api.getDelivery(note.id));
  const views = packingLineViews(issued.lines, issued.perCarton);
  const by = (orderId: string) => views[issued.lines.findIndex((l) => l.orderId === orderId)]!;
  assert.equal(by(ord.id).pallets, "Pallet #1 5*2, Pallet #2 5*2");
  assert.equal(by(other.id).pallets, "Pallet #3 5*2");
  for (const v of views) assert.deepEqual([v.rows, v.counts, v.before], [[], "", ""], "nothing else under the item: no '2 X 5*2', no '10 boxes · Pallet #1'");
  assert.equal(packingTotalBoxes(issued.lines), 15, "5 + 5 + 5 cartons, once for the whole note");
  assert.equal(issued.weightKg, 150);
});

test("a line with no pallet breakdown keeps its packing text and pallet label, without a carton count; a note from before 2.11 prints exactly as it did; no total boxes unless every line has one", () => {
  const base = { qty: 65000, perCarton: 2000, cartons: 33, pallets: 2, palletNo: "", packSplit: "1 X 16*2000 + 1*1000\n1 X (16*2000)", packByLine: true, palletRows: [] };
  const [now] = packingLineViews([base], 0);
  assert.deepEqual([now!.pallets, now!.rows, now!.counts, now!.before], ["", ["1 X 16*2000 + 1*1000", "1 X (16*2000)"], "2 pallets", ""], "no '33 boxes'");
  assert.equal(packingLineViews([{ ...base, palletNo: "1" }], 0)[0]!.counts, "Pallet #1");
  const [old] = packingLineViews([{ ...base, packByLine: false, packSplit: "", cartons: 0, pallets: 0 }], 2000);
  assert.deepEqual([old!.pallets, old!.rows, old!.counts, old!.before], ["", [], "", "32x2000 + 1x1000"], "a note from before 2.11: the header's breakdown, in the old spelling");
  assert.equal(packingTotalBoxes([{ cartons: 33, packByLine: true }, { cartons: 12, packByLine: true }]), 45);
  assert.equal(packingTotalBoxes([{ cartons: 33, packByLine: true }, { cartons: 12, packByLine: false }]), 0, "an old line: no total");
  assert.equal(packingTotalBoxes([{ cartons: 33, packByLine: true }, { cartons: 0, packByLine: true }]), 0, "a line with unknown cartons: no total");
});

import { noteFooter } from "@/lib/mes/rules/packing-list";

test("the footer of the whole note: total boxes; units per box only when every line has the same; pallets = the DISTINCT physical pallets (the owner via CTO, 24.11, #s1b58z / #xn21l4, replaces the sum of #s35hbd)", () => {
  const line = { qty: 25000, perCarton: 2000, cartons: 13, pallets: 1, palletNo: "5", packSplit: "", packByLine: true, palletRows: [] as { woNo: string; qty: number; cartons: number }[] };
  // two lines both on pallet 5 (invoice 10343): one physical pallet
  assert.deepEqual(noteFooter([line, { ...line }]), { boxes: 26, perBox: 2000, pallets: 1 });
  // different per-carton: 0, as Hashavshevet printed on invoice 10343
  assert.deepEqual(noteFooter([line, { ...line, perCarton: 2500 }]), { boxes: 26, perBox: 0, pallets: 1 });
  assert.equal(noteFooter([{ ...line, pallets: 2 }, { ...line, pallets: 0 }]).pallets, 2, "'5' on a two-pallet line is 5 and 6; the line on 5 adds nothing");
  assert.equal(noteFooter([{ ...line, pallets: 2, palletNo: "" }, { ...line, pallets: 0, palletNo: "" }]).pallets, 2, "no number: its own pallets field; a line with none adds nothing");
  assert.equal(noteFooter([{ ...line, pallets: 0, palletNo: "" }]).pallets, 0, "no pallets anywhere: unknown, not sent");
  // a line with unknown cartons: no boxes, no per box
  assert.deepEqual(noteFooter([line, { ...line, cartons: 0 }]).boxes, 0);
  assert.equal(noteFooter([line, { ...line, cartons: 0 }]).perBox, 0);
});

test("shared pallets (the owner via CTO, 24.11, #s1b58z): the same typed number is one physical pallet; each line still prints its own 'Pallet #n qty'; No. of Pallets on the print and in row 49 = the distinct numbers", async () => {
  const { packingTotalPallets, physicalPallets } = await import("@/lib/mes/rules/packing-list");
  const r = (woNo: string, qty = 50000) => ({ woNo, qty, cartons: qty / 2000 });
  const base = { perCarton: 2000, packSplit: "", packByLine: true };
  const check = (lines: Parameters<typeof noteFooter>[0], pallets: number, printed: string[]) => {
    assert.equal(physicalPallets(lines), pallets);
    assert.equal(packingTotalPallets(lines), pallets, "the print");
    assert.equal(noteFooter(lines).pallets, pallets, "row 49");
    assert.deepEqual(packingLineViews(lines, 0).map((v) => v.pallets), printed);
  };
  // '1' + '1': both lines on the same pallet → 1
  check(
    [
      { ...base, qty: 20000, cartons: 10, pallets: 1, palletNo: "1", palletRows: [r("a/1", 20000)] },
      { ...base, qty: 30000, cartons: 15, pallets: 1, palletNo: "1", palletRows: [r("b/1", 30000)] },
    ],
    1,
    ["Pallet #1 10*2000", "Pallet #1 15*2000"],
  );
  // '1-2' + '3' (P00005/26) → 3
  check(
    [
      { ...base, qty: 100000, cartons: 50, pallets: 2, palletNo: "1-2", palletRows: [r("a/1"), r("a/2")] },
      { ...base, qty: 50000, cartons: 25, pallets: 1, palletNo: "3", palletRows: [r("b/1")] },
    ],
    3,
    ["Pallet #1 25*2000, Pallet #2 25*2000", "Pallet #3 25*2000"],
  );
  // '1' on a two-pallet line + '2' → #1, #2 / #2, and 2 pallets
  check(
    [
      { ...base, qty: 100000, cartons: 50, pallets: 2, palletNo: "1", palletRows: [r("a/1"), r("a/2")] },
      { ...base, qty: 50000, cartons: 25, pallets: 1, palletNo: "2", palletRows: [r("b/1")] },
    ],
    2,
    ["Pallet #1 25*2000, Pallet #2 25*2000", "Pallet #2 25*2000"],
  );
  // no pallet rows: the typed numbers decide ('1' + '1' → 1, '1-2' + '3' → 3); a line with no number counts by its own pallets field
  const bare = { ...base, qty: 1000, cartons: 1, palletRows: [] };
  assert.equal(physicalPallets([{ ...bare, pallets: 1, palletNo: "1" }, { ...bare, pallets: 1, palletNo: "1" }]), 1);
  assert.equal(physicalPallets([{ ...bare, pallets: 2, palletNo: "1-2" }, { ...bare, pallets: 1, palletNo: "3" }]), 3);
  assert.equal(physicalPallets([{ ...bare, pallets: 1, palletNo: "1" }, { ...bare, pallets: 2, palletNo: "" }]), 3, "the line with no number: 2 of its own");
  assert.equal(physicalPallets([{ ...bare, pallets: 0, palletNo: "4" }]), 1, "a typed number with an empty pallets field is still one pallet");
  // a note from before 2.11 prints no total; row 49 still counts it
  assert.equal(packingTotalPallets([{ ...bare, pallets: 1, palletNo: "1", packByLine: false }]), 0);
});

test("P00005/26 (the owner 24.11, #g8mg39 / #infppd): scanned pallets only (no delivery_pallets before issue), pallet numbers typed 1-2 and 3 → line 1 'Pallet #1 25*2000, Pallet #2 25*2000', line 2 'Pallet #3 25*2000', 75 boxes, 3 pallets", async () => {
  const { notePalletsOfScan, packingTotalPallets } = await import("@/lib/mes/rules/packing-list");
  // what draftPalletsOfNote returns for the scan of P00005/26: three pallet signs, 50,000 each, nothing written to delivery_pallets yet
  const scan = [
    { woNo: "193305/1/1/2", orderId: "o-193305", qty: 50000, cartons: 25 },
    { woNo: "193305/1/1/1", orderId: "o-193305", qty: 50000, cartons: 25 },
    { woNo: "193306/1/1/1", orderId: "o-193306", qty: 50000, cartons: 25 },
    { woNo: "193306/1/1/1/1", orderId: "o-193306", qty: 100, cartons: 1, loose: true },
  ];
  const rowsOf = (orderId: string) =>
    notePalletsOfScan(scan)
      .filter((r) => r.order_id === orderId)
      .sort((a, b) => a.wo_no.localeCompare(b.wo_no, "en", { numeric: true }))
      .map((r) => ({ woNo: r.wo_no, qty: r.qty, cartons: r.cartons }));
  assert.equal(notePalletsOfScan(scan).length, 3, "cartons taken out of a pallet are not a pallet");
  const lines = [
    { qty: 100000, perCarton: 2000, cartons: 50, pallets: 2, palletNo: "1-2", packSplit: "2 X 25*2000", packByLine: true, palletRows: rowsOf("o-193305") },
    { qty: 50000, perCarton: 2000, cartons: 25, pallets: 1, palletNo: "3", packSplit: "25*2000", packByLine: true, palletRows: rowsOf("o-193306") },
  ];
  // the numbers typed as they are in the draft today ("1" and "2") print as typed: #1, #2 / #2 (the owner: "אני ממספר איך שאני רוצה")
  const typed = [{ ...lines[0]!, palletNo: "1" }, { ...lines[1]!, palletNo: "2" }];
  assert.equal(packingLineViews(typed, 0)[1]!.pallets, "Pallet #2 25*2000");
  assert.equal(packingTotalPallets(typed), 2, "#2 is one physical pallet shared by both lines (#s1b58z)");
  const views = packingLineViews(lines, 0);
  assert.equal(views[0]!.pallets, "Pallet #1 25*2000, Pallet #2 25*2000");
  assert.equal(views[1]!.pallets, "Pallet #3 25*2000");
  for (const v of views) assert.deepEqual([v.rows, v.counts], [[], ""], "not the old '2 X 25*2000 / Pallet #1'");
  assert.equal(packingTotalBoxes(lines), 75);
  assert.equal(packingTotalPallets(lines), 3, "the print's No. of Pallets = row 49 in the file");
  assert.deepEqual(noteFooter(lines), { boxes: 75, perBox: 2000, pallets: 3 });
});
