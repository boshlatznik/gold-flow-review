// תעודת משלוח באנגלית (Packing List, סדרה P), לקוח חו״ל בכרטיס (HS CODE חובה, בלי מע״מ, מטבע, Incoterms),
// ופירוט משטחים / קרטונים / משקל בשתי השפות (משתמש, 14.10.2026; לפי PKL_80289 מחשבשבת).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { hashDocNumber } from "@/lib/mes/hashavshevet";
import { ourDeliveryNote } from "@/lib/mes/po-read";
import { packBreakdown, packedLine, packTotals } from "@/lib/mes/rules/delivery-pack";
import { docLabel } from "@/lib/mes/rules/delivery-status";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, `expected failure, got ok: ${JSON.stringify((r as { data: unknown }).data)?.slice(0, 200)}`);
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}

async function newPlant() {
  const uid = `en-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל משלוחים", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל יצוא" }));
}

/** הזמנה מוכנה במחסן מהנתונים של המפעל החדש, וכרטיס הלקוח שלה */
async function readyOrder(plantId: string) {
  const ord = (await raw(`select id, customer, order_no from orders where plant_id = $1 and job_no = '241101'`, [plantId]))[0] as any;
  let card = (await raw(`select id from customers where plant_id = $1 and name = $2`, [plantId, ord.customer]))[0] as any;
  if (!card) {
    await raw(`insert into customers (id, plant_id, name, address, city, contact, phone) values ($1, $2, $3, '132 W 36th Street 7th Floor', 'NY 10018 USA', 'Sameh', '212-465-1818')`, [crypto.randomUUID(), plantId, ord.customer]);
    card = (await raw(`select id from customers where plant_id = $1 and name = $2`, [plantId, ord.customer]))[0] as any;
  }
  return { ord, card };
}

const year = () => String(new Date(new Date().toLocaleString("en-US", { timeZone: "Asia/Jerusalem" })).getFullYear() % 100).padStart(2, "0");

test("packing rules: 66,000 at 2,000 and 15 kg = 33 cartons, 495 kg; 65,000 at 2,000 a carton = 32*2000 + 1*1000; P numbers have their own label and Hashavshevet number", () => {
  assert.equal(packedLine(66000, 2000, 15).weightKg, 495);
  assert.equal(packedLine(66000, 2000, 0).weightKg, 0, "no carton weight — no total");
  assert.equal(packBreakdown(65000, 2000), "32*2000 + 1*1000");
  assert.equal(packBreakdown(66000, 2000), "33*2000");
  const totals = (lines: [number, number][]) => packTotals(lines.map(([qty, per]) => ({ ...packedLine(qty, per), cartonKg: 0 })));
  assert.deepEqual([totals([[65000, 2000]]).cartons, totals([[65000, 2000]]).perCarton], [33, 2000]);
  assert.deepEqual([totals([[1000, 100], [500, 250]]).cartons, totals([[1000, 100], [500, 250]]).perCarton], [0, 0], "two lines: no sum of cartons, different per-carton — no single 'per box'");
  assert.deepEqual([totals([[1000, 0]]).cartons, totals([[1000, 0]]).perCarton], [0, 0], "unknown per-carton — the user fills it in");
  assert.equal(docLabel("26/P00001"), "P00001/26");
  assert.equal(docLabel("26/M00001"), "M00001/26");
  assert.equal(hashDocNumber("26/M00001"), 2600001);
  assert.equal(hashDocNumber("26/P00001"), 26100001, "not the same Hashavshevet number as 26/M00001");
  assert.equal(ourDeliveryNote("Packing List No: P00003/26\nGold Letter · www.plant.example"), "P00003/26", "our own English note is not read as a customer order");
});

test("foreign customer card: HS CODE is required; currency and Incoterms are kept; a new order of a foreign customer is without VAT", async () => {
  const p = await newPlant();
  const { card } = await readyOrder(p.plantId);
  fails(await api.saveCustomerSites({ customerId: card.id, docsAddress: "", locations: [], foreign: true, hsCode: "", currency: "USD", incoterms: "EXW" }), /HS CODE/);
  must(await api.saveCustomerSites({ customerId: card.id, docsAddress: "", locations: [], foreign: true, hsCode: "49090000/8", currency: "USD", incoterms: "EXW" }));
  const sites = must(await api.customerSites({ id: card.id, name: "" }))!;
  assert.deepEqual([sites.foreign, sites.hsCode, sites.currency, sites.incoterms], [true, "49090000/8", "USD", "EXW"]);
  const listed = must(await api.listCustomers()).find((c) => c.id === card.id)!;
  assert.equal(listed.foreign, true, "the order screen sees it and opens the order without VAT");
});

test("English delivery note: series P (26/P00001, then P00002), Packing List fields — HS, Incoterms, To address — and 2 pallets, 100 at 3 a carton of 15 kg = 34 cartons, 500 kg; the Hebrew note (M) also keeps pallets, cartons and weight", async () => {
  const p = await newPlant();
  const { ord, card } = await readyOrder(p.plantId);
  must(await api.saveCustomerSites({ customerId: card.id, docsAddress: "", locations: [], foreign: true, hsCode: "49090000/8", currency: "USD", incoterms: "EXW" }));
  const candidate = must(await api.listShipCandidates()).find((c) => c.id === ord.id)!;
  assert.equal(typeof candidate.perCarton, "number", "the panel gets units per carton to suggest the cartons");
  const en = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 100 }], lang: "en", pallets: 2, perCarton: 3, cartonKg: 15, shipAddress: "Insustrial Zone New El Menia, EGYPT", shipContact: "Sameh Abdel - Meniem" }));
  const doc = must(await api.getDelivery(en.id));
  assert.equal(doc.docNo, `${year()}/P00001`);
  assert.equal(doc.lang, "en");
  assert.deepEqual([doc.pallets, doc.cartons, doc.perCarton, doc.cartonKg, doc.weightKg], [2, 34, 3, 15, 500]);
  assert.deepEqual([doc.hsCode, doc.incoterms], ["49090000/8", "EXW"]);
  assert.equal(doc.billAddress, "132 W 36th Street 7th Floor", "To: is the customer's main address");
  assert.equal(doc.contact, "Sameh Abdel - Meniem");
  const en2 = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 50 }], lang: "en" }));
  assert.equal(must(await api.getDelivery(en2.id)).docNo, `${year()}/P00002`);
  // הנפקה: קובץ חשבשבת עם האסמכתא של סדרה P (לא מתנגש ב־M)
  must(await api.issueDelivery(en.id));
  const hash = ((await raw(`select hash_doc from deliveries where id = $1`, [en.id]))[0] as any).hash_doc as string;
  assert.ok(hash.includes(String(hashDocNumber(`${year()}/P00001`))), "the P number goes to Hashavshevet");
  // עברית: סדרה M, עם אותו פירוט
  const he = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 10 }], pallets: 1, perCarton: 2, cartonKg: 12.5 }));
  const heDoc = must(await api.getDelivery(he.id));
  assert.match(heDoc.docNo, new RegExp(`^${year()}/M\\d{5}$`));
  assert.equal(heDoc.lang, "he");
  assert.deepEqual([heDoc.pallets, heDoc.cartons, heDoc.weightKg], [1, 5, 62.5]);
});

test("a foreign customer without HS CODE: no delivery note until the card is completed", async () => {
  const p = await newPlant();
  const { ord, card } = await readyOrder(p.plantId);
  // כרטיס ישן שסומן חו״ל בלי HS (לפני שהשדה היה חובה)
  await raw(`update customers set foreign_customer = true, hs_code = '' where id = $1`, [card.id]);
  fails(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 100 }], lang: "en" }), /HS CODE/);
  fails(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 100 }] }), /HS CODE/);
  await raw(`update customers set hs_code = '49090000/8' where id = $1`, [card.id]);
  must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 100 }], lang: "en" }));
});
