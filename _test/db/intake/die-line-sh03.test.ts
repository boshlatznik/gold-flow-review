// שורת מבלט בהזמנת לקוח (בעלים, 23.11.2026): חומר עזר על SH03, מספר המבלט ב"פרטים", סימון חומר עזר — לא פקע, לא פתיחה, לא רצפה.
// הצעות נשארות על SH02. לקוח לה, 13/019801, שורה 2: "DOT167203 דגניה 8614028 מבלט" × 1 → SH03, פרטים DOT167203, חומר עזר.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { finishPulled } from "@/lib/mes/order-read.server";
import type { PulledLine, PulledOrder } from "@/lib/mes/po-read";
import { QUOTE_CHARGE_ITEM } from "@/lib/mes/rules/aux-item";
import { asDieLine, DIE_ORDER_ITEM, dieRefInLine, isDieLine, withDieLines } from "@/lib/mes/rules/die-line";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const line = (over: Partial<PulledLine>): PulledLine => ({ itemCode: "", barcode: "", description: "", qty: "1", unitPrice: "", due: "", details: "", ...over });
const order = (lines: PulledLine[]): PulledOrder => ({
  customer: "לקוח לה הצפון", taxId: "", contact: "", phone: "", email: "", address: "", city: "", orderNo: "13/019801", openedOn: "", dueDate: "", supplierNo: "", docTitle: "",
  endCustomer: "", notes: "", lines, shipToName: "", shipToContact: "", shipToAddress: "", shipToCity: "", shipToPhone: "", supplierContact: "", supplierEmail: "", registryNote: "",
});

test("the pure rule: the Arizot line is a die line → SH03, details DOT167203, aux; the price and quantity stay; quotes keep SH02", () => {
  const die = line({ itemCode: "", description: "DOT167203 דגניה 8614028 מבלט", qty: "1", unitPrice: "2500" });
  assert.equal(isDieLine(die), true);
  assert.equal(dieRefInLine(die), "DOT167203");
  const moved = asDieLine(die);
  assert.deepEqual([moved.itemCode, moved.details, moved.aux, moved.qty, moved.unitPrice], [DIE_ORDER_ITEM, "DOT167203", true, "1", "2500"]);
  assert.equal(DIE_ORDER_ITEM, "SH03");
  assert.equal(QUOTE_CHARGE_ITEM, "SH02", "quotes stay on SH02");
  // other spellings
  assert.equal(isDieLine(line({ description: "סכין חדש למוצר 5551", qty: "1" })), true);
  assert.equal(isDieLine(line({ description: "Cutting die DGLW6583", qty: "2" })), true);
  assert.equal(dieRefInLine(line({ description: "Cutting die DGLW6583" })), "DGLW6583");
  assert.equal(isDieLine(line({ description: "המבלט של הקופסה", qty: "1" })), true, "a Hebrew prefix letter");
  // not die lines: a product with a thousand units whose text says die, a word that only contains the letters, a line with no die word
  assert.equal(isDieLine(line({ itemCode: "BOX-1", description: "קופסה עם מבלט חדש", qty: "5000" })), false);
  assert.equal(isDieLine(line({ description: "קרטון מבלטרי", qty: "1" })), false);
  assert.equal(isDieLine(line({ itemCode: "BOX-2", description: "קופסת פיצה", qty: "2000" })), false);
  assert.equal(isDieLine(line({ description: "Studied", qty: "1" })), false);
  // the die text in the details/spec of a product does not make it a die line
  assert.equal(isDieLine({ itemCode: "BOX-3", description: "קופסה 20x30", qty: "1" } as PulledLine), false);
});

test("withDieLines: only the die lines move — also one that carries the product's own code (13/019801: 8614028); the product line stays; a note says which; twice changes nothing more", () => {
  const input = order([
    line({ itemCode: "8614028", description: "קופסת דגניה", qty: "2500", unitPrice: "1.2", details: "מבלט 163005" }),
    line({ itemCode: "8614028", description: "DOT167203 דגניה 8614028 מבלט", qty: "1", unitPrice: "2500" }),
    line({ itemCode: "KEEP-9", description: "מבלט מיוחד", qty: "1" }),
  ]);
  const out = withDieLines(input);
  assert.deepEqual(out.lines.map((l) => [l.itemCode, Boolean(l.aux)]), [["8614028", false], ["SH03", true], ["SH03", true]]);
  assert.equal(out.lines[0]!.details, "מבלט 163005", "the product line is untouched");
  assert.equal(out.lines[1]!.details, "DOT167203 · מק״ט 8614028", "the die number, and the original code next to it");
  assert.equal(out.lines[2]!.details, "מק״ט KEEP-9", "no die number written: the original code only");
  assert.equal((out.layoutNotes ?? []).filter((n) => n.startsWith("שורת מבלט הועברה")).length, 1);
  assert.match((out.layoutNotes ?? [])[0]!, /שורה 2 \(DOT167203 · מק״ט 8614028\)/);
  const again = withDieLines(out);
  assert.deepEqual(again.lines, out.lines);
  assert.equal((again.layoutNotes ?? []).length, 1, "one note, not two");
  // details written on the line stay after the reference; the code is not repeated when it is the die number itself
  const withText = withDieLines(order([line({ itemCode: "DOT167203", description: "מבלט DOT167203", details: "לאישור מראש" })]));
  assert.equal(withText.lines[0]!.details, "DOT167203 · לאישור מראש");
});

async function plant() {
  const uid = `dl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל מבלט" })).plantId as string;
}

test("intake: finishPulled moves the die line to SH03 even when it carries the product's code (aux, die number + original code in the details); the product line stays a job; the order opens with SH03 as an auxiliary line (no job number, shared card created aux)", async () => {
  const plantId = await plant();
  // the product has a real card under the code the die line also carries (13/019801: 8614028)
  await raw(`insert into items (id, plant_id, item_code, description, origin, aux) values ($1, $2, '8614028', 'קופסת דגניה', 'manual', false)`, [crypto.randomUUID(), plantId]);
  const read = await finishPulled(plantId, order([
    line({ itemCode: "8614028", description: "קופסת דגניה", qty: "5000", unitPrice: "0.9" }),
    line({ itemCode: "8614028", description: "DOT167203 דגניה 8614028 מבלט", qty: "1", unitPrice: "2500" }),
  ]));
  assert.deepEqual(read.pulled.lines.map((l) => [l.itemCode, Boolean(l.aux)]), [["8614028", false], ["SH03", true]]);
  assert.equal(read.pulled.lines[1]!.details, "DOT167203 · מק״ט 8614028");
  assert.ok((read.pulled.layoutNotes ?? []).some((n) => n.includes("SH03")));

  // opening the order from the draft: SH03 has no card yet → created as an auxiliary item by a non-admin too, shared (no customer), the line takes no job number
  const lines = read.pulled.lines.map((l) => ({ itemCode: l.itemCode, barcode: "", description: l.description, qty: Number(l.qty), unitPrice: l.unitPrice, due: "2026-12-30", requested: "", details: l.details, mergedFrom: "", customerPo: "", aux: Boolean(l.aux), spec: {} }));
  must(await api.createPurchaseOrder({ customer: "לקוח לה הצפון", orderNo: "13/019801", dueDate: "2026-12-30", orderSource: "הזמנת רכש", sourceRef: "", spec: {}, lines, registerCustomer: false } as never));
  const rows = (await raw(`select item_code, aux, job_no, lot, qty_ordered from orders where plant_id = $1 and order_no = '13/019801' order by item_code`, [plantId])) as { item_code: string; aux: boolean; job_no: string; lot: string; qty_ordered: number }[];
  const sh03 = rows.find((r) => r.item_code === "SH03")!;
  assert.equal(sh03.aux, true);
  assert.match(sh03.job_no, /^A\d+-\d+$/, "an auxiliary number, not a job number");
  assert.equal(sh03.lot, "DOT167203 · מק״ט 8614028");
  const product = rows.find((r) => r.item_code === "8614028")!;
  assert.equal(product.aux, false, "the product line stays a job");
  assert.doesNotMatch(product.job_no, /^A/, "with a job number");
  const card = (await raw(`select aux, customer_id from items where plant_id = $1 and item_code = 'SH03'`, [plantId]))[0] as { aux: boolean; customer_id: string | null };
  assert.equal(card.aux, true);
  assert.equal(card.customer_id, null, "SH03 is shared by every customer");
  // and an item card that is not auxiliary, on a line whose text says die, no longer keeps it a product
  const again = await finishPulled(plantId, order([line({ itemCode: "8614028", description: "מבלט", qty: "1" })]));
  assert.equal(again.pulled.lines[0]!.itemCode, "SH03");
});
