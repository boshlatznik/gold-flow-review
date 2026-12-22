// תעודת ייצוא → חשבון יצוא, שלב B (22.11.2026): קובץ תעודת חו"ל נושא את הקישור לשורת הזמנת היצוא (שורות 61 ו־55) ואת המשקל (שורה 46). תעודה מקומית וקובץ חו"ל בלי קישור
// נשארים בדיוק כמו שהיו (SNAPSHOT: הפלט של הקוד לפני השינוי, נשמר כאן כמו שהוא). מה שלא אומת (קרטונים, משטחים) לא נשלח, ושני הדגלים (אסמכתא 2, Ship To) כבויים עד אישור של הבעלים.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { applyExportLinks, buildHashMove, EXPORT_FIELDS, hashOrderRef, type HashLine } from "@/lib/mes/hashavshevet";
import { compareImported, guardNote } from "@/lib/mes/rules/hash-guard";
import { safeCut } from "@/lib/mes/rules/hash-limits";
import { asExportAtZero, EXPORT_RATE_ROWS } from "./hash-export-shekel.ts";
import { withLineDetails } from "./hash-line-details-layout.ts";
// תעודת יצוא מוחזקת מאז CTO 25.11 (hash-missing-item.test.ts); הבדיקות כאן בודקות את הקובץ שלה כשהיא משוחררת
process.env.HASH_EXPORT_SEND = "1";

// הפלט של buildHashMove לפני שלב B (נלקח מ־main ב־c01e9f16, אחרי #106 ו־#115): a = שתי שורות מקומיות, b = שורת חו"ל אחת בלי קישור
const BEFORE = {
 "a": {
  "doc": "11104            260006221לקוח                                              כתובת                                             עיר                                                    123410/11/202610/11/2026        1תעודת משלוח 26/M00062                                                                                                                                                                                                                                     18.00 1ש\"ח A1                    4500.000    0.0872ש\"ח פריט                                                                                                Dot123              יח   003                            PO-1234                                                   1a@b.c                                             איש                                               1003398             \r\n11104            260006221לקוח                                              כתובת                                             עיר                                                    123410/11/202610/11/2026        1תעודת משלוח 26/M00062                                                                                                                                                                                                                                     18.00 1ש\"ח A2                    4500.000     2.500ש\"ח פריט                                                                                                Dot123              יח   003                            PO-1234                                                   2a@b.c                                             איש                                               1003398             \r\n",
  "prm": "854\r\n1 15\r\n16 24\r\n25 26\r\n27 76\r\n77 126\r\n127 176\r\n177 185\r\n186 195\r\n196 205\r\n0  0\r\n206 214\r\n215 464\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n465 469\r\n470 471\r\n472 475\r\n0  0\r\n476 495\r\n496 505\r\n506 515\r\n516 519\r\n0  0\r\n0  0\r\n520 619\r\n640 644\r\n0  0\r\n620 639\r\n0  0\r\n0  0\r\n645 645\r\n646 675\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n676 725\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n726 734\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n735 784\r\n0  0\r\n0  0\r\n0  0\r\n785 834\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n835 854\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n"
 },
 "b": {
  "doc": "11104           26100001135לקוח                                              כתובת                                             עיר                                                    123410/11/202610/11/2026        1תעודת משלוח 26/M00062                                                                                                                                                                                                                                      0.00 1$       3.2500A1                    4500.000    0.0872$       3.2500פריט                                                                                                Dot123              יח   003                            PO-1234                                                   1a@b.c                                             איש                                               1003398             ש\"ח  3.250\r\n",
  "prm": "885\r\n1 15\r\n16 24\r\n25 27\r\n28 77\r\n78 127\r\n128 177\r\n178 186\r\n187 196\r\n197 206\r\n0  0\r\n207 215\r\n216 465\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n466 470\r\n471 472\r\n473 476\r\n477 486\r\n487 506\r\n507 516\r\n517 526\r\n527 530\r\n0  0\r\n531 540\r\n541 640\r\n661 665\r\n0  0\r\n641 660\r\n0  0\r\n0  0\r\n666 666\r\n667 696\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n697 746\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n747 755\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n756 805\r\n0  0\r\n0  0\r\n0  0\r\n806 855\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n856 875\r\n0  0\r\n876 880\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n881 885\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n0  0\r\n"
 }
} as { a: { doc: string; prm: string }; b: { doc: string; prm: string } };
const ISO = "2026-11-10T12:00:00Z";
const LOCAL: HashLine = {
  customerKey: "11104", customerName: "לקוח", address: "כתובת", city: "עיר", phone: "03", email: "a@b.c", contact: "איש", docNo: 2600062, orderRef: 1234, customerOrder: "PO-1234",
  date: "2026-11-10T12:00:00Z", details: "תעודת משלוח 26/M00062", itemCode: "A1", altKey: "Dot123", itemName: "פריט", qty: 4500, price: 0.0872, jobNo: "1003398", lineNo: 1,
};
const ABROAD: HashLine = { ...LOCAL, foreign: true, currency: "USD", rate: 3.25, docNo: 26100001 };

/** שדה לפי שורת ה־PRM: מיקום התחלה וסוף, ומה שיושב בשורה הראשונה של המסמך */
function reader(file: { doc: string; prm: string }, row = 0) {
  const prm = file.prm.split("\r\n");
  const line = file.doc.split("\r\n")[row]!;
  return (n: number) => {
    const [from, to] = prm[n - 1]!.split(/\s+/).map(Number) as [number, number];
    return from ? line.slice(from - 1, to) : null;
  };
}

// since the owner 25.11 row 71 holds the line's details (none here) instead of the job number: withLineDetails does only that to the snapshot
const BEFORE_A = withLineDetails(BEFORE.a);
const BEFORE_B = () => withLineDetails(asExportAtZero(BEFORE.b));

test("a local note and a foreign file with no link are byte for byte what they were before step B", () => {
  const a = buildHashMove([LOCAL, { ...LOCAL, lineNo: 2, price: 2.5, itemCode: "A2" }], ISO);
  assert.deepEqual(a, BEFORE_A);
  const b = buildHashMove([ABROAD], ISO);
  // the foreign file is the one from before 24.11 (order currency, Bank of Israel rate) at price 0 (the owner 24.11 23:31); every other byte as before
  assert.deepEqual(b, BEFORE_B());
  // the new fields on a local line are ignored: weight, link and ship-to belong to the foreign file only
  const withExtras = buildHashMove([{ ...LOCAL, weight: "400", baseMoveId: 193250, baseLineNo: 1, shipTo: "Egypt" }, { ...LOCAL, lineNo: 2, price: 2.5, itemCode: "A2" }], ISO);
  assert.deepEqual(withExtras, BEFORE_A);
});

test("a linked foreign file: the base line goes in rows 61 (StockMoves.ID of the export order line) and 55 (its line number), the weight in row 46, with the widths of the spec and consistent positions", () => {
  const linked: HashLine = { ...ABROAD, baseMoveId: 193250, baseLineNo: 1, exportOrderNo: 140, weight: "400" };
  const file = buildHashMove([linked], ISO);
  const at = reader(file);
  assert.equal(at(61), "   193250", "rows 61 and 55 are 9 wide, as in the purchase receipt file proven on 15-16.11");
  assert.equal(at(55), "        1");
  assert.equal(at(46)!.length, 50);
  assert.equal(at(46)!.trim(), "400", "Stock.ExtraText2: the total weight, as on 80310 and 10344");
  assert.equal(at(45)!.trim(), "PO-1234", "the customer's order stays in row 45");
  assert.equal(at(8)!.trim(), "1234", "buildHashMove writes orderRef as given: the export order number is put there by applyExportLinks");
  assert.equal(at(74), null, "no Ship To: not confirmed");
  // the record length in the PRM is the real length of every line, and no field overlaps another
  const prm = file.prm.split("\r\n");
  const length = Number(prm[0]);
  for (const line of file.doc.split("\r\n").filter(Boolean)) assert.equal(line.length, length);
  const spans = prm.slice(1, 87).map((s) => s.split(/\s+/).map(Number) as [number, number]).filter(([from]) => from > 0).sort((x, y) => x[0] - y[0]);
  for (let i = 1; i < spans.length; i++) assert.ok(spans[i]![0] > spans[i - 1]![1], `fields ${i - 1} and ${i} overlap`);
  // nothing else moved: every field of the unlinked file is still where it was, only the wider record is new
  const before = reader(BEFORE_B());
  for (const row of [2, 3, 4, 5, 6, 7, 8, 9, 10, 20, 22, 23, 24, 25, 26, 28, 45, 71, ...EXPORT_RATE_ROWS]) assert.equal(at(row), before(row), `row ${row}`);
  for (const row of EXPORT_RATE_ROWS) assert.notEqual(at(row), null, `rate field (row ${row}) in the export file (Stock.023, 25.11)`);
});

test("a line that was not linked in a file that has links carries 0 in rows 61 and 55 (no base), and the weight stays on the lines of its own note only", () => {
  const linked: HashLine = { ...ABROAD, baseMoveId: 193250, baseLineNo: 1, weight: "400" };
  const free: HashLine = { ...ABROAD, lineNo: 2, itemCode: "A2", docNo: 26100002 };
  const file = buildHashMove([linked, free], ISO);
  assert.equal(reader(file, 1)(61), "        0");
  assert.equal(reader(file, 1)(55), "        0");
  assert.equal(reader(file, 1)(46)!.trim(), "");
  // a file whose lines have only a weight has no link fields, and the other way round
  const onlyWeight = buildHashMove([{ ...ABROAD, weight: "12.5" }], ISO);
  assert.equal(reader(onlyWeight)(46)!.trim(), "12.5");
  assert.equal(reader(onlyWeight)(61), null);
  const onlyLink = buildHashMove([{ ...ABROAD, baseMoveId: 5, baseLineNo: 2 }], ISO);
  assert.equal(reader(onlyLink)(46), null);
  assert.equal(reader(onlyLink)(61), "        5");
});

test("Ship To (row 74, 250 wide) goes in only when a line carries it — and hashLinesFor gives it only while the flag is on, which it is not; row 8 is on (the owner, 23.11 13:49)", () => {
  const withShipTo = buildHashMove([{ ...ABROAD, shipTo: "CUSTOMER TEXTILE, EL-MENIA, EGYPT" }], ISO);
  assert.equal(reader(withShipTo)(74)!.length, 250);
  assert.equal(reader(withShipTo)(74)!.trim(), "CUSTOMER TEXTILE, EL-MENIA, EGYPT");
  assert.deepEqual({ ...EXPORT_FIELDS }, { refFromExportOrder: true, shipTo: false }, "row 8 is the export order number (the owner's own answer); Ship To waits for the docfull run to confirm the field");
});

test("links are applied by note, item and job; a line with no unique match stays unlinked; a local note, an aux line and a link with baseId 0 are never touched", () => {
  const other: HashLine = { ...ABROAD, itemCode: "254994-524464", jobNo: "1003529", lineNo: 2 };
  const aux: HashLine = { ...ABROAD, itemCode: "SH02", jobNo: "1003528", lineNo: 3, aux: true };
  const links = [
    { id: "note-1", code: "254866-524191", jobNo: "1003528", baseId: 194177, baseLine: 1, orderNo: 145 },
    { id: "note-1", code: "254994-524464", jobNo: "1003529", baseId: 0, baseLine: 0, orderNo: 0, why: "no order line" },
    { id: "note-1", code: "SH02", jobNo: "1003528", baseId: 999, baseLine: 9, orderNo: 145 },
    { id: "note-2", code: "254866-524191", jobNo: "1003528", baseId: 555, baseLine: 5, orderNo: 7 },
  ];
  const mine: HashLine = { ...ABROAD, itemCode: "254866-524191", jobNo: "1003528", lineNo: 1 };
  const off = applyExportLinks("note-1", [mine, other, aux], links, { refFromExportOrder: false });
  assert.deepEqual(off.map((l) => [l.baseMoveId ?? 0, l.baseLineNo ?? 0, l.exportOrderNo ?? 0]), [[194177, 1, 145], [0, 0, 0], [0, 0, 0]], "another note's link and an aux line don't attach");
  assert.deepEqual(off.map((l) => l.orderRef), [1234, 1234, 1234], "flag off: row 8 untouched");
  assert.equal(applyExportLinks("note-1", [LOCAL], [{ id: "note-1", code: "A1", jobNo: "1003398", baseId: 1, baseLine: 1, orderNo: 1 }], { refFromExportOrder: true })[0], LOCAL, "a local note comes back as it is");
  // flag on (the default; the owner, 23.11 13:49): a linked line gets the export order number in row 8. An unlinked line keeps the customer order number as before and is NEVER given the job number (CTO review)
  const on = applyExportLinks("note-1", [mine, other, aux], links);
  assert.deepEqual(on.map((l) => l.orderRef), [145, 1234, 1234]);
  assert.equal(on[0]!.customerOrder, "PO-1234", "the customer's PO stays in row 45 either way");
  assert.equal(on[1]!.orderRef, hashOrderRef("PO-1234"), "unlinked: today's value");
  assert.notEqual(on[1]!.orderRef, hashOrderRef("1003529"), "never the job number");
  // a link whose export order has no number (0) leaves row 8 as it was
  const noNumber = applyExportLinks("note-1", [mine], [{ id: "note-1", code: "254866-524191", jobNo: "1003528", baseId: 7, baseLine: 1, orderNo: 0 }]);
  assert.equal(noNumber[0]!.baseMoveId, 7);
  assert.equal(noNumber[0]!.orderRef, 1234);
});

test("the guard warns (never stops) on a foreign line with no export order line; a linked line, an aux line and a local note don't warn", () => {
  const warns = (l: HashLine) => guardNote([l], {}).warn.filter((w) => w.includes("קושרה"));
  assert.equal(warns(ABROAD).length, 1);
  assert.deepEqual(guardNote([ABROAD], {}).stop, []);
  assert.equal(warns({ ...ABROAD, baseMoveId: 193250 }).length, 0);
  assert.equal(warns({ ...ABROAD, aux: true }).length, 0);
  assert.equal(warns(LOCAL).length, 0);
});

const BOI_CSV = `SERIES_CODE,FREQ,BASE_CURRENCY,COUNTER_CURRENCY,UNIT_MEASURE,DATA_TYPE,DATA_SOURCE,TIME_COLLECT,CONF_STATUS,PUB_WEBSITE,UNIT_MULT,COMMENTS,TIME_PERIOD,OBS_VALUE,RELEASE_STATUS
RER_USD_ILS,D,USD,ILS,ILS,OF00,BOI_MRKT,V,F,Y,0,,2026-10-19,3.11,YP
RER_USD_ILS,D,USD,ILS,ILS,OF00,BOI_MRKT,V,F,Y,0,,2026-10-20,3.106,YP
`;

test("end to end: pending carries the job and quantity of each line; the files call links the note's line to the export order line the agent found, adds the weight, warns on the one it couldn't link, and a local note is as before", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(BOI_CSV)) as typeof fetch;
  try {
    const uid = `hx-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
    asUser(uid);
    const must = <T,>(r: { ok: true; data: T } | { ok: false; error: string }): T => {
      if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
      return r.data;
    };
    const p = must(await api.bootstrap({ plantName: "מפעל קישור הזמנת יצוא" }));
    const { handleHashSync } = await import("@/lib/mes/hash-sync.server");
    const { token } = must(await api.createHashToken());
    const call = async (action: string, body: unknown) => {
      const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
      return (await res.json()) as Record<string, any>;
    };
    const decode = (b64: string) => [...Buffer.from(b64, "base64")].map((b) => (b >= 0xe0 && b <= 0xfa ? String.fromCharCode(0x5d0 + b - 0xe0) : String.fromCharCode(b))).join("");
    const old = (await raw(`select id, spec from orders where plant_id = $1 and job_no = '241107'`, [p.plantId]))[0] as { id: string; spec: string };
    const abroad = "לקוח מחו״ל קישור";
    const spec = JSON.parse(old.spec || "{}");
    delete spec.foreign;
    await raw(`update orders set customer = $1, item_code = '254866-524191', order_no = '0154333', spec = $2 where id = $3`, [abroad, JSON.stringify({ ...spec, unitPrice: 0.0872, poRef: "0154333" }), old.id]);
    await raw(`insert into customers (id, plant_id, name, customer_no, foreign_customer, currency, hs_code) values ($1, $2, $3, '12009', true, 'USD', '4819')`, [crypto.randomUUID(), p.plantId, abroad]);
    const note = must(await api.createDelivery({ lines: [{ orderId: old.id, qty: 50 }] }));
    must(await api.issueDelivery(note.id));
    await raw(`update deliveries set doc_date = '2026-10-20', weight_kg = 400 where id = $1`, [note.id]);
    const jobNo = ((await raw(`select job_no from delivery_lines where delivery_id = $1`, [note.id]))[0] as { job_no: string }).job_no;

    const pending = (await call("pending", {})).notes as { id: string; foreign: boolean; items: { code: string; jobNo: string; qty: number; order: string }[] }[];
    const mine = pending.find((n) => n.id === note.id)!;
    assert.equal(mine.foreign, true);
    assert.deepEqual([mine.items[0]!.code, mine.items[0]!.jobNo, mine.items[0]!.qty], ["254866-524191", jobNo, 50], "the script needs the job and the quantity to find the line it closes");

    const ask = { items: ["IM#254866/524191"], itemKeys: { "254866-524191": "IM#254866/524191" } };
    // an old agent, or a line the agent couldn't match: no link, a warning on the note, and the file is the one that went before
    const none = await call("files", { ...ask, baseLines: [{ id: note.id, code: "254866-524191", jobNo, baseId: 0, baseLine: 0, orderNo: 0, why: "no order line" }] });
    const noneAt = reader({ doc: decode(none.files.imovein.doc), prm: none.files.imovein.prm });
    assert.equal(noneAt(61), null, "no link field in the file");
    assert.equal(noneAt(8)!.trim(), "154333", "unlinked: row 8 is the customer order number as before, never the job number");
    assert.equal(noneAt(46)!.trim(), "400", "the weight goes (typed when the labels were printed), once the note is foreign");
    assert.match(none.guard[0].warn.join(" "), /לא קושרה להזמנת יצוא בחשבשבת: IM#254866\/524191/);
    assert.equal(none.guard[0].stop.length, 0, "a missing link never stops the note");

    // the agent found exactly one open line in export order 145: the file carries it
    const linked = await call("files", { ...ask, baseLines: [{ id: note.id, code: "254866-524191", jobNo, baseId: 194177, baseLine: 1, orderNo: 145 }] });
    const at = reader({ doc: decode(linked.files.imovein.doc), prm: linked.files.imovein.prm });
    assert.equal(at(61), "   194177");
    assert.equal(at(55), "        1");
    assert.equal(at(46)!.trim(), "400");
    assert.equal(at(8)!.trim(), "145", "row 8 of a linked line is the export order number (the owner, 23.11 13:49)");
    assert.equal(at(45)!.trim(), "0154333");
    assert.equal(at(74), null);
    assert.equal(at(4), "135");
    assert.deepEqual(linked.guard.filter((g: { warn: string[] }) => g.warn.some((w) => w.includes("קושרה"))), [], "no warning when the line is linked");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the server script (hash-sync.ps1) looks up the export order line read-only: a SELECT, customer + customer order without leading zeros + item; one line, or the first open line of one export order (the owner 25.11), never across orders", async () => {
  const { readFileSync } = await import("node:fs");
  const script = readFileSync("public/hashavshevet/hash-sync.ps1", "utf8");
  assert.equal(script.charCodeAt(0), 0xfeff, "BOM");
  const queries = [...script.matchAll(/Query\s+"([^"]+)"/g)].map((m) => m[1]!);
  for (const q of queries) assert.match(q, /^select\s/i, q);
  const block = script.slice(script.indexOf("$baseLines = @()"), script.indexOf("# תעודה שכבר יש בחשבשבת מסמך מופק"));
  assert.ok(block.length > 500, "the lookup is there");
  assert.match(block, /if \(-not \$n\.foreign\) \{ continue \}/, "foreign notes only");
  assert.match(block, /s\.DocumentID = 36 and isnull\(s\.Status, 1\) <> 0 and isnull\(s\.DocCancel, 0\) = 0/, "an issued, uncancelled export order");
  assert.match(block, /s\.AccountKey = @key/, "the customer's account");
  assert.match(block, /replace\(ltrim\(replace\(ltrim\(rtrim\(s\.ExtraText1\)\), '0', ' '\)\), ' ', '0'\) = @po/, "the customer's order, leading zeros off both sides");
  assert.match(block, /TrimStart\('0'\)/);
  assert.match(block, /m\.ItemKey = @code/);
  assert.match(block, /cs\.DocumentID in \(4, 10, 119, 135\)/, "supplied = what the notes took, issued and not cancelled");
  assert.match(block, /\$pick = Select-ExportLine \$rows \$want \$taken/, "the choice is Select-ExportLine's");
  assert.match(block, /\$taken\[\[string\]\$pick\.line\.lineId\] = \[double\]\$taken\[\[string\]\$pick\.line\.lineId\] \+ \$want/, "what a line gave is counted for the next note in the run");
  assert.doesNotMatch(block, /order lines match"/, "no more 'several lines: never linked'");
  const choose = script.slice(script.indexOf("function Select-ExportLine"), script.indexOf("# הממצאים של ההרצה האחרונה"));
  assert.match(choose, /open balance is less than the note/);
  assert.match(choose, /if \(\$orders\.Count -ne 1\) \{ return @\{ line = \$null;/, "lines in several export orders: no link, nothing guessed");
  assert.match(choose, /Sort-Object \{ \[int\]\$_\.lineNum \}/, "the first by line number");
  assert.match(choose, /- \[double\]\$taken\[\[string\]\$r\.lineId\]/, "minus what this run already took");
  assert.match(block, /\(\[string\]\$it\.code\) -match '\^\(\\d\+\)-\\d\+\$'/, "IM#254994 for 254994-524464: only when it is the one line");
  assert.match(script, /existing = \$existing; baseLines = \$baseLines;/);
  // a failed lookup is no link and a log line, never a stopped run (CTO review, 23.11): the whole lookup of a line is in try / catch
  assert.match(block, /try \{[\s\S]*\$link\.why = "lookup failed: \$\(\$_\.Exception\.Message\)"/);
  assert.match(block, /\} catch \{\r?\n\s+\$link\.baseId = 0;/);
  assert.doesNotMatch(block, /\b(insert\s+into|update\s+dbo|delete\s+from|ExecuteNonQuery)\b/i);
});

test("the footer in the file (owner 24.11, the spec's rows): pallets in row 49 (ExtraText5, text), boxes and units per box in rows 81 and 82 (ExtraNum1 / ExtraNum2, 13 wide, 9.3), weight in row 46; a file with none of them is as before", () => {
  const file = buildHashMove([{ ...ABROAD, weight: "400", footer: { boxes: 24, perBox: 2500, pallets: 1 } }], ISO);
  const at = reader(file);
  assert.equal(at(49)!.length, 50);
  assert.equal(at(49)!.trim(), "1");
  assert.equal(at(81), "       24.000");
  assert.equal(at(82), "     2500.000");
  assert.equal(at(46)!.trim(), "400");
  // the record length is the real length of every line, and no field overlaps another
  const prm = file.prm.split("\r\n");
  for (const line of file.doc.split("\r\n").filter(Boolean)) assert.equal(line.length, Number(prm[0]));
  const spans = prm.slice(1, 87).map((s) => s.split(/\s+/).map(Number) as [number, number]).filter(([from]) => from > 0).sort((x, y) => x[0] - y[0]);
  for (let i = 1; i < spans.length; i++) assert.ok(spans[i]![0] > spans[i - 1]![1]);
  // per box 0 is written as 0 (invoice 10343 prints 0)
  assert.equal(reader(buildHashMove([{ ...ABROAD, footer: { boxes: 26, perBox: 0, pallets: 1 } }], ISO))(82), "        0.000");
  // unknown pallets: row 49 is not in the file; unknown boxes: neither 81 nor 82
  const noPallets = reader(buildHashMove([{ ...ABROAD, footer: { boxes: 26, perBox: 0, pallets: 0 } }], ISO));
  assert.equal(noPallets(49), null);
  assert.equal(noPallets(81), "       26.000");
  const nothing = reader(buildHashMove([{ ...ABROAD, footer: { boxes: 0, perBox: 0, pallets: 0 } }], ISO));
  assert.deepEqual([nothing(49), nothing(81), nothing(82)], [null, null, null]);
  assert.deepEqual(buildHashMove([{ ...ABROAD, footer: { boxes: 0, perBox: 0, pallets: 0 } }], ISO), BEFORE_B(), "no footer values: byte for byte as before (order currency and rate, at price 0)");
  // a local note never carries them
  assert.deepEqual(buildHashMove([{ ...LOCAL, footer: { boxes: 24, perBox: 2500, pallets: 1 } }, { ...LOCAL, lineNo: 2, price: 2.5, itemCode: "A2" }], ISO), BEFORE_A);
});

test("read-back of the footer: what Hashavshevet saved against what was sent; a missing or different value is reported, a matching one is not, an old agent without it is not an error", () => {
  const sent = [{ ...ABROAD, weight: "400", footer: { boxes: 24, perBox: 2500, pallets: 1 } }];
  const doc = { count: 1, status: 1, documentId: 135, lines: [{ item: "A1", qty: 4500, price: 0.0872 }] };
  const ok = compareImported(sent, { ...doc, extra: { weight: "400", pallets: "1", boxes: 24, perBox: 2500 } });
  assert.deepEqual(ok.filter((m) => /פוטר|משקל|משטחים/.test(m)), []);
  const bad = compareImported(sent, { ...doc, extra: { weight: "", pallets: "", boxes: 0, perBox: 0 } });
  assert.ok(bad.some((m) => m.includes("משקל")));
  assert.ok(bad.some((m) => m.includes("קרטונים בפוטר 0 במקום 24")));
  assert.ok(bad.some((m) => m.includes("יח׳ בקרטון בפוטר 0 במקום 2500")));
  assert.ok(bad.some((m) => m.includes("משטחים בפוטר ריק במקום 1")));
  assert.deepEqual(compareImported(sent, doc).filter((m) => /פוטר|משקל|משטחים/.test(m)), [], "an old agent sends no footer: nothing to compare");
});

test("the server script reads the footer back for a foreign note: a SELECT of ExtraText2, ExtraText5, ExtraNum1, ExtraNum2, in try/catch so a failed read never loses the report", async () => {
  const { readFileSync } = await import("node:fs");
  const script = readFileSync("public/hashavshevet/hash-sync.ps1", "utf8");
  const queries = [...script.matchAll(/Query\s+"([^"]+)"/g)].map((m) => m[1]!);
  for (const q of queries) assert.match(q, /^select\s/i, q);
  assert.ok(queries.includes("select ExtraText2, ExtraText5, ExtraNum1, ExtraNum2 from dbo.Stock where ID = @id"));
  const at = script.indexOf("select ExtraText2, ExtraText5, ExtraNum1, ExtraNum2");
  const block = script.slice(script.lastIndexOf("$extra = $null", at), at + 700);
  assert.match(block, /if \(\$documentId -eq 135\)/, "foreign notes only");
  assert.match(block, /try \{/);
  assert.match(block, /catch \{ Log "קריאת פוטר היצוא נכשלה/);
  assert.match(script, /balance = \$balance; extra = \$extra \}/);
});

test("P00005/26 in the file: row 81 = 75 boxes, row 82 = 2,000 per box, row 49 = 3 pallets (numbers 1-2 / 3), row 46 = 750 kg (the footer from noteFooter, through buildHashMove)", async () => {
  const { noteFooter } = await import("@/lib/mes/rules/packing-list");
  const r = (woNo: string) => ({ woNo, qty: 50000, cartons: 25 });
  const footer = noteFooter([
    { qty: 100000, perCarton: 2000, cartons: 50, pallets: 2, palletNo: "1-2", packSplit: "", packByLine: true, palletRows: [r("193305/1/1/1"), r("193305/1/1/2")] },
    { qty: 50000, perCarton: 2000, cartons: 25, pallets: 1, palletNo: "3", packSplit: "", packByLine: true, palletRows: [r("193306/1/1/1")] },
  ]);
  const p5 = (item: string, qty: number, jobNo: string, lineNo: number): HashLine => ({ ...ABROAD, customerKey: "12009", customerName: "Custr International Corp", docNo: 26100005, orderRef: 154158, customerOrder: "154158", itemCode: item, qty, jobNo, lineNo, weight: "750", footer });
  const file = buildHashMove([p5("IM#310650/648794", 100000, "193305", 1), p5("IM#310660/648814", 50000, "193306", 2)], ISO);
  for (const row of [0, 1]) {
    const at = reader(file, row);
    assert.equal(at(81), "       75.000");
    assert.equal(at(82), "     2000.000");
    assert.equal(at(49)!.trim(), "3");
    assert.equal(at(46)!.trim(), "750");
  }
});

test("shared pallets in the file (the owner via CTO, 24.11, #s1b58z): row 49 = the distinct physical pallets, not the sum — '1' + '1' → 1, '1' on two pallets + '2' → 2, no number → each line's own pallets field", async () => {
  const { noteFooter } = await import("@/lib/mes/rules/packing-list");
  const r = (woNo: string, qty = 50000) => ({ woNo, qty, cartons: qty / 2000 });
  const line = { perCarton: 2000, packSplit: "", packByLine: true };
  const row49 = (lines: Parameters<typeof noteFooter>[0]) => {
    const footer = noteFooter(lines);
    const file = buildHashMove(lines.map((l, i): HashLine => ({ ...ABROAD, lineNo: i + 1, qty: l.qty, footer })), ISO);
    return lines.map((_, i) => reader(file, i)(49)!.trim());
  };
  assert.deepEqual(
    row49([
      { ...line, qty: 20000, cartons: 10, pallets: 1, palletNo: "1", palletRows: [r("a/1", 20000)] },
      { ...line, qty: 30000, cartons: 15, pallets: 1, palletNo: "1", palletRows: [r("b/1", 30000)] },
    ]),
    ["1", "1"],
  );
  assert.deepEqual(
    row49([
      { ...line, qty: 100000, cartons: 50, pallets: 2, palletNo: "1", palletRows: [r("a/1"), r("a/2")] },
      { ...line, qty: 50000, cartons: 25, pallets: 1, palletNo: "2", palletRows: [r("b/1")] },
    ]),
    ["2", "2"],
  );
  assert.deepEqual(
    row49([
      { ...line, qty: 100000, cartons: 50, pallets: 2, palletNo: "", palletRows: [] },
      { ...line, qty: 50000, cartons: 25, pallets: 1, palletNo: "", palletRows: [] },
    ]),
    ["3", "3"],
  );
});

test("a ship-to address in several lines (the owner 24.11, #164; CTO #m8cwth): no \\n ever reaches the fixed-width Hashavshevet file — the address row and row 74 get one line joined by commas, and the file has one record per line", async () => {
  const typed = "CUSTOMER TEXTILE SHAMAL EL-SAEED\nInsustrial Zone New El Menia\nEGYPT";
  const oneLine = "CUSTOMER TEXTILE SHAMAL EL-SAEED, Insustrial Zone New El Menia, EGYPT";
  // the builder itself, row 74 on: even a raw multi-line value can't break a record
  const raw2 = buildHashMove([{ ...ABROAD, address: typed, shipTo: typed }, { ...ABROAD, address: typed, shipTo: typed, lineNo: 2 }], ISO);
  assert.equal(raw2.doc.split("\r\n").length, 3, "two records and the closing CRLF, nothing else");
  assert.doesNotMatch(raw2.doc.replace(/\r\n/g, ""), /[\r\n]/);

  // end to end, from a real foreign note with a 3-line address
  const uid = `hx-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const must = <T,>(r: { ok: true; data: T } | { ok: false; error: string }): T => {
    if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
    return r.data;
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => new Response(BOI_CSV)) as typeof fetch;
  try {
    const p = must(await api.bootstrap({ plantName: "מפעל כתובת בכמה שורות" }));
    const { handleHashSync } = await import("@/lib/mes/hash-sync.server");
    const { token } = must(await api.createHashToken());
    const call = async (action: string, body: unknown) => {
      const res = await handleHashSync(new Request(`http://t/api/hash-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
      return (await res.json()) as Record<string, any>;
    };
    const decode = (b64: string) => [...Buffer.from(b64, "base64")].map((b) => (b >= 0xe0 && b <= 0xfa ? String.fromCharCode(0x5d0 + b - 0xe0) : String.fromCharCode(b))).join("");
    const old = (await raw(`select id, spec from orders where plant_id = $1 and job_no = '241107'`, [p.plantId]))[0] as { id: string; spec: string };
    const abroad = "לקוח מחו״ל כתובת";
    const spec = JSON.parse(old.spec || "{}");
    delete spec.foreign;
    await raw(`update orders set customer = $1, item_code = '254866-524191', order_no = '0154333', spec = $2 where id = $3`, [abroad, JSON.stringify({ ...spec, unitPrice: 0.0872, poRef: "0154333" }), old.id]);
    await raw(`insert into customers (id, plant_id, name, customer_no, foreign_customer, currency, hs_code) values ($1, $2, $3, '12009', true, 'USD', '4819')`, [crypto.randomUUID(), p.plantId, abroad]);
    const note = must(await api.createDelivery({ lines: [{ orderId: old.id, qty: 50 }], shipAddress: `${typed}\r\n\r\n` }));
    const saved = ((await raw(`select ship_address from deliveries where id = $1`, [note.id]))[0] as { ship_address: string }).ship_address;
    assert.equal(saved, typed, "saved with its lines (cleanAddress): the print shows them one under the other");
    must(await api.issueDelivery(note.id));
    await raw(`update deliveries set doc_date = '2026-10-20', weight_kg = 400 where id = $1`, [note.id]);
    const files = await call("files", { items: ["IM#254866/524191"], itemKeys: { "254866-524191": "IM#254866/524191" } });
    const doc = decode(files.files.imovein.doc);
    assert.doesNotMatch(doc.replace(/\r\n/g, ""), /[\r\n]/, "no line break inside any record");
    assert.equal(doc.split("\r\n").filter(Boolean).length, 1, "one note line = one record");
    const at = reader({ doc, prm: files.files.imovein.prm });
    assert.equal(at(5)!.trim(), abroad.replace("״", "\""), "row 5 is the customer name, as before");
    // longer than 50: cut at a word on the way, with a remark (rules/hash-fit, CTO 24.11 plan A), never inside a word
    assert.equal(at(6)!.trim(), safeCut(oneLine, 50), "the address row (6, 50 wide) holds the lines joined by commas");
    assert.equal(safeCut(oneLine, 50), "CUSTOMER TEXTILE SHAMAL EL-SAEED, Insustrial Zone");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("the owner 13.12, 26/P00014: a line linked by the first number only (IM#254994 in the export order for 254994-524464) goes with the order line's item, never with another card: the agent reads the order line's ItemKey, keeps it in exportKeys and sends it as items / itemKeys on every files call, also after a cards step", async () => {
  const { readFileSync } = await import("node:fs");
  const script = readFileSync("public/hashavshevet/hash-sync.ps1", "utf8");
  const block = script.slice(script.indexOf("$baseLines = @()"), script.indexOf("# תעודה שכבר יש בחשבשבת מסמך מופק"));
  assert.match(block, /select s\.DocNumber as orderNo, m\.ItemKey as itemKey, m\.ID as lineId,[^"]*\(m\.ItemKey = @im or m\.ItemKey like @imslash\)/, "the fallback lookup returns the order line's item");
  assert.match(block, /\$exportKeys = @\{\}/);
  assert.match(block, /\$orderKey = \(\[string\]\$pick\.line\.itemKey\)\.Trim\(\)\r?\n\s+if \(\$orderKey -and \$orderKey -ne \$itemKey\) \{\r?\n\s+\$exportKeys\[\[string\]\$it\.code\] = \$orderKey/);
  const ask = script.slice(script.indexOf("function Ask-Files"), script.indexOf("function Log-Guard"));
  assert.match(ask, /foreach \(\$k in \$exportKeys\.Keys\) \{ \$keys\[\$k\] = \$exportKeys\[\$k\] \}/, "the order's item wins over the card read back");
  assert.match(ask, /\$items = @\(@\(\$have\) \+ @\(\$exportKeys\.Values\)/, "so the site asks for no new card");
  assert.match(ask, /items = \$items;[^}]*itemKeys = \$keys;/);
});
