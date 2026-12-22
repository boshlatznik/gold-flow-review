// קליטת תעודות משלוח של ספקים לכל חומר (CTO, הבעלים 30.11.2026: "קליטת תעודות משלוח ספק"): השורה בתעודה ← שורה בהזמנה —
// קודם הזיכרון של הספק (נלמד מתיקונים), אחר כך מק"ט / שם, בלי AI. תיקון מלמד, אישור מחזק, "לא בהזמנה" שוכח. תעודה כפולה נחסמת.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as mods from "@/modules/api";
import * as pu from "@/modules/purchasing/api";
import * as pp from "@/modules/purchasing/api-paper";
import { useDocAi } from "@/modules/purchasing/server/doc-read.server";
import { docKey, learnFrom, noteKey, pairNote } from "@/modules/purchasing/rules/note-memory";
import { noteAgainstPo, openPos } from "@/modules/purchasing/rules/receipt";
import type { PurchaseLine } from "@/modules/purchasing/rules/status";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const err = (r: R<unknown>) => (r.ok ? "" : r.error);
const PHOTO = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

const line = (o: Partial<PurchaseLine>): PurchaseLine => ({
  lineId: 501,
  docId: 9001,
  number: 26200021,
  date: israelYmd(),
  accountKey: "21728",
  accountName: "לקוח ז",
  line: 1,
  itemKey: "MIT429",
  itemName: "דבק אוקלין",
  details: "",
  qty: 10,
  open: 10,
  closed: 0,
  received: 0,
  receivedAt: null,
  due: "2026-12-10",
  price: 7.6,
  currency: "אירו",
  docClosed: false,
  ...o,
});
const LINES = [line({}), line({ lineId: 502, line: 2, itemKey: "INK-55", itemName: "צבע שחור", qty: 4, open: 4 })];
const doc = (code: string, name: string, qty: number) => ({ code, name, qty, unit: "", price: 0, total: 0 });

test("memory first: a supplier code we learned wins over the name; what is not in memory is matched by code / name, with no AI", () => {
  const items = openPos(LINES)[0]!.lines;
  // הספק כותב "X-77 אוקלין פלוס" — בלי הזיכרון השם מתאים לשורה 501 רק אם יש חפיפת מילים
  const noMemory = pairNote([doc("X-77", "חומר הדבקה", 10), doc("", "צבע שחור", 4)], items, new Map());
  assert.deepEqual(noMemory.map((l) => [l.lineId, l.by]), [[null, ""], [502, "match"]]);
  const withMemory = pairNote([doc("X-77", "חומר הדבקה", 10), doc("", "צבע שחור", 4)], items, new Map([[docKey(doc("X-77", "", 0)), "MIT429"]]));
  assert.deepEqual(withMemory.map((l) => [l.lineId, l.by]), [[501, "memory"], [502, "match"]]);
  // הזיכרון גובר גם על התאמת שם לשורה אחרת
  const over = pairNote([doc("Q1", "צבע שחור", 4)], items, new Map([["Q1", "MIT429"]]));
  assert.deepEqual(over.map((l) => l.lineId), [501]);
  assert.equal(docKey(doc("", "צבע  שחור!", 1)), "צבעשחור", "no code: the name is the key");
  assert.equal(noteKey("ת.מ. 005512"), "5512");
  assert.equal(noteKey("5512"), noteKey("00-5512"));
});

test("learning: memory takes its line first; changed = set, kept = hit, 'not on the order' on a remembered line = forget", () => {
  const items = openPos(LINES)[0]!.lines;
  const auto = pairNote([doc("", "צבע שחור", 4), doc("M9", "", 1)], items, new Map([["M9", "INK-55"]]));
  assert.deepEqual(auto.map((l) => [l.lineId, l.by]), [[null, ""], [502, "memory"]]);
  const changes = learnFrom(auto, [502, null], items);
  assert.deepEqual(
    changes.map((c) => [c.docKey, c.itemKey, c.kind]),
    [
      ["צבעשחור", "INK-55", "set"],
      ["M9", "", "forget"],
    ],
  );
  const kept = learnFrom(auto, [null, 502], items);
  assert.deepEqual(kept.map((c) => [c.docKey, c.kind]), [["M9", "hit"]]);
  // the note against the order carries the lines for the screen
  const note = noteAgainstPo(openPos(LINES)[0]!, { supplierName: "לקוח ז", supplierTaxId: "", noteNumber: "77", date: "", orderRefs: [], lines: [doc("M9", "", 1)] }, new Map([["M9", "INK-55"]]));
  assert.deepEqual([note.qty, note.lines?.[0]?.by], [{ 502: 1 }, "memory"]);
});

async function setup() {
  const owner = `nm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: "מפעל תעודות" }));
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  const apply = await import("@/modules/purchasing/server/apply.server");
  await apply.applyPurchasing(p.plantId, LINES, { at: new Date().toISOString() });
  return { p, owner };
}

test("a note read, a line paired by hand, saved: the memory learns, the next note of that supplier is paired from memory; the same note again is blocked, also as a paper receipt; another plant has its own memory", async () => {
  const f = await setup();
  let answer = { supplierName: "לקוח ז", noteNumber: "005512", lines: [{ code: "X-77", name: "חומר הדבקה", qty: 10 }, { code: "", name: "צבע שחור", qty: 4 }] };
  useDocAi(async () => JSON.stringify(answer));
  try {
    asUser(f.owner);
    const read = must(await pu.receiveReadNote({ photo: PHOTO, poNumber: 26200021, supplierKey: "21728" }));
    assert.deepEqual(read.lines!.map((l) => [l.lineId, l.by]), [[null, ""], [502, "match"]]);
    assert.equal(read.duplicate, undefined);
    // המחסנאי משייך את X-77 לדבק, ושומר
    must(await pu.receiveSubmit({ poNumber: 26200021, supplierKey: "21728", lines: [{ lineId: 501, qty: 10 }, { lineId: 502, qty: 4 }], noteNumber: "005512", note: "", photo: PHOTO, noteRead: read, pairs: [501, 502] }));
    const mem = (await raw(`select doc_key, item_key, hits, corrections from purchase_note_memory where plant_id = $1 order by doc_key`, [f.p.plantId])) as any[];
    assert.deepEqual(
      mem.map((m) => [m.doc_key, m.item_key, m.hits, m.corrections]),
      [
        ["X77", "MIT429", 0, 1],
        ["צבעשחור", "INK-55", 1, 0],
      ],
    );
    const warn = (await raw(`select note_warn from purchase_receipts where plant_id = $1`, [f.p.plantId]))[0] as any;
    assert.equal(warn.note_warn, "", "after the pairing the note says what arrived: no warning");

    // התעודה הבאה של אותו ספק: X-77 מהזיכרון
    const apply = await import("@/modules/purchasing/server/apply.server");
    await apply.applyPurchasing(f.p.plantId, [line({ lineId: 601, docId: 9002, number: 26200022 }), line({ lineId: 602, docId: 9002, number: 26200022, line: 2, itemKey: "INK-55", itemName: "צבע שחור", qty: 4, open: 4 })], { at: new Date().toISOString() });
    answer = { ...answer, noteNumber: "5600" };
    const next = must(await pu.receiveReadNote({ photo: PHOTO, poNumber: 26200022, supplierKey: "21728" }));
    assert.deepEqual(next.lines!.map((l) => [l.lineId, l.by]), [[601, "memory"], [602, "memory"]]);

    // אותה תעודה שוב ("5512" = "005512"): נאמר כבר בקריאה, ונחסם בשמירה
    answer = { ...answer, noteNumber: "5512" };
    const again = must(await pu.receiveReadNote({ photo: PHOTO, poNumber: 26200022, supplierKey: "21728" }));
    assert.match(again.duplicate ?? "", /26\/K00001/);
    assert.match(err(await pu.receiveSubmit({ poNumber: 26200022, supplierKey: "21728", lines: [{ lineId: 601, qty: 10 }], noteNumber: "5512", note: "", photo: PHOTO })), /כבר נקלטה/);
    // גם כקליטת נייר בלי הזמנה מאותו ספק (לפי השם)
    assert.match(err(await pp.paperReceiveSubmit({ poId: null, supplierName: "לקוח ז", noteNumber: "5512", note: "", photo: PHOTO, lines: [{ poLineId: null, material: "דופלקס", gsm: 350, w: 700, l: 1000, qty: 10, unit: "sheets" }] })), /כבר נקלטה/);
    // תעודה אחרת — עוברת
    must(await pu.receiveSubmit({ poNumber: 26200022, supplierKey: "21728", lines: [{ lineId: 601, qty: 10 }, { lineId: 602, qty: 4 }], noteNumber: "5600", note: "", photo: PHOTO, noteRead: next }));
    assert.equal(((await raw(`select hits from purchase_note_memory where plant_id = $1 and doc_key = 'X77'`, [f.p.plantId]))[0] as any).hits, 1, "kept = a hit");

    // מפעל אחר: זיכרון משלו, ותעודה באותו מספר לא כפולה אצלו
    const other = await setup();
    asUser(other.owner);
    answer = { ...answer, noteNumber: "005512" };
    const o = must(await pu.receiveReadNote({ photo: PHOTO, poNumber: 26200021, supplierKey: "21728" }));
    assert.deepEqual([o.lines![0]!.by, o.duplicate], ["", undefined]);
  } finally {
    useDocAi(null);
  }
});
