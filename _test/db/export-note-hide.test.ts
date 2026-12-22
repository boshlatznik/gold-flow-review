/**
 * תעודות ייצוא (הבעלים 17.12.2026, תכנית "תעודות משלוח ייצוא", אושרה "כן, כמו שהומלץ"):
 *   • "אני רוצה שליטה האם יופיע המידע no of pallets כן או לא יסומן V" — V בכרטיס הלקוח (ברירת מחדל) ובטיוטה; גם לקרטונים ולמשקל (note_hide, 0379).
 *     מה שלא מסומן לא מודפס ולא עובר לחשבונית בחשבשבת (הפוטר והמשקל).
 *   • Country of Origin בתעודה.
 *   • "ייצור ה PDF (לא להדפסה) יהיה PDF עם טקסט שניתן לעריכה" — PDF מהשרת עם טקסט אמיתי ושדות טופס, לא צילום.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { PDFDocument, PDFTextField } from "pdf-lib";
import { asUser, getSql, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { hashLinesFor } from "@/lib/mes/api/delivery";
import { cleanNoteHide, hashFooterShown, originCountry, packingSummary } from "@/lib/mes/rules/packing-list";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const line = (over: object = {}) => ({ qty: 50000, perCarton: 2000, cartons: 25, pallets: 1, palletNo: "1", packSplit: "", packByLine: true, palletRows: [], ...over });

test("the summary: everything as before by default; an unticked row is not printed (pallets / boxes / weight)", () => {
  const input = { lines: [line(), line({ palletNo: "2" })], cartons: 50, perCarton: 2000, pallets: 2, weightKg: 400 };
  assert.deepEqual(packingSummary({ ...input, hide: [] }), [["Total Boxes:", "50"], ["No. of Pallets:", "2"], ["Total Weight (kg):", "400"]]);
  assert.deepEqual(packingSummary({ ...input, hide: ["pallets"] }), [["Total Boxes:", "50"], ["Total Weight (kg):", "400"]]);
  assert.deepEqual(packingSummary({ ...input, hide: ["boxes", "weight"] }), [["No. of Pallets:", "2"]]);
  // a note from before 2.11 (header breakdown): the pallets row there goes too
  const old = { ...input, lines: [line({ packByLine: false })] };
  assert.deepEqual(packingSummary({ ...old, hide: [] }).map(([l]) => l), ["No of boxes:", "Quantity per Box:", "No. of Pallets:", "Total Weight (kg):"]);
  assert.deepEqual(packingSummary({ ...old, hide: ["pallets"] }).map(([l]) => l), ["No of boxes:", "Quantity per Box:", "Total Weight (kg):"]);
});

test("clean list from the db / the form; the Hashavshevet footer drops what the note hides; Country of Origin from the plant", () => {
  assert.deepEqual(cleanNoteHide(["weight", "pallets", "x", "pallets"]), ["pallets", "weight"]);
  assert.deepEqual(cleanNoteHide("{pallets,boxes}"), ["pallets", "boxes"]);
  assert.deepEqual(cleanNoteHide(null), []);
  const footer = { boxes: 50, perBox: 2000, pallets: 2 };
  assert.deepEqual(hashFooterShown(footer, "400", []), { footer, weight: "400" });
  assert.deepEqual(hashFooterShown(footer, "400", ["pallets"]), { footer: { boxes: 50, perBox: 2000, pallets: 0 }, weight: "400" });
  assert.deepEqual(hashFooterShown(footer, "400", ["boxes", "weight"]), { footer: { boxes: 0, perBox: 0, pallets: 2 }, weight: "" });
  assert.equal(originCountry(""), "Israel");
  assert.equal(originCountry("IL"), "Israel");
  assert.equal(originCountry("us"), "United States");
});

test("V on the customer card → a new export note starts with it; the draft can change it; print, Hashavshevet and the text PDF all follow", async () => {
  const uid = `nh-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל משלוחים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל ייצוא" }));
  const ord = (await raw(`select id, customer, job_no from orders where plant_id = $1 and job_no = '241101'`, [p.plantId]))[0] as { id: string; customer: string; job_no: string };
  const cardId = crypto.randomUUID();
  await raw(
    `insert into customers (id, plant_id, name, address, city, customer_no, foreign_customer, currency, hs_code, incoterms) values ($1, $2, $3, '1 Sample Road', 'Testville', '19001', true, 'USD', '49090000/8', 'EXW')
     on conflict (plant_id, name) do update set foreign_customer = true, customer_no = '19001', currency = 'USD', hs_code = '49090000/8', incoterms = 'EXW'`,
    [cardId, p.plantId, ord.customer],
  );
  const realId = ((await raw(`select id from customers where plant_id = $1 and name = $2`, [p.plantId, ord.customer]))[0] as { id: string }).id;

  // the card: [] by default, saved, read back; an old tab without the field leaves it
  const cur = must(await api.customerSites({ id: realId, name: "" } as never))!;
  assert.deepEqual(cur.noteHide, []);
  must(await api.saveCustomerSites({ ...cur, customerId: realId, noteHide: ["pallets"] } as never));
  assert.deepEqual(must(await api.customerSites({ id: realId, name: "" } as never))!.noteHide, ["pallets"]);
  must(await api.saveCustomerSites({ ...cur, customerId: realId, noteHide: undefined } as never));
  assert.deepEqual(must(await api.customerSites({ id: realId, name: "" } as never))!.noteHide, ["pallets"]);

  // a new export note takes the card's choice; a Hebrew note never does
  const note = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 20 }], lang: "en", perCarton: 2, cartonKg: 10 }));
  await raw(`update delivery_lines set pallets = 1, pallet_no = '1' where delivery_id = $1`, [note.id]);
  let doc = must(await api.getDelivery(note.id));
  assert.deepEqual(doc.noteHide, ["pallets"]);
  assert.equal(doc.originCountry, "Israel");
  const hidden = packingSummary({ lines: doc.lines, cartons: doc.cartons, perCarton: doc.perCarton, pallets: doc.pallets, weightKg: doc.weightKg, hide: doc.noteHide });
  assert.ok(!hidden.some(([l]) => l.startsWith("No. of Pallets")), "not printed");

  // Hashavshevet: no row-49 pallets while hidden
  must(await api.issueDelivery(note.id));
  let lines = await hashLinesFor(await getSql(), p.plantId, note.id);
  assert.equal(lines[0]!.footer?.pallets, 0, "not sent to the invoice");
  assert.ok(Number(lines[0]!.footer?.boxes) > 0, "the boxes still go");
  assert.notEqual(lines[0]!.weight, "", "the weight still goes");

  // the text PDF: real text, editable fields, no No. of Pallets
  const pdf = must(await api.deliveryPdf({ id: note.id, mark: "העתק" } as never));
  assert.match(pdf.fileName, /^Packing-List-P\d+-26\.pdf$/);
  const loaded = await PDFDocument.load(Buffer.from(pdf.base64, "base64"));
  const fields = loaded.getForm().getFields();
  assert.ok(fields.length >= 10, `editable fields: ${fields.length}`);
  const text = (name: string) => (loaded.getForm().getField(name) as PDFTextField).getText();
  assert.equal(text("fact_Inco_Terms"), "EXW");
  assert.equal(text("fact_HS__"), "49090000/8");
  assert.equal(text("fact_Country_of_Origin"), "Israel");
  assert.equal(text("qty_1"), "20");
  assert.ok(fields.some((f) => f.getName().startsWith("sum_Total_Weight")), "weight row is a field");
  assert.ok(!fields.some((f) => f.getName().includes("Pallets")), "no No. of Pallets field");
  // the field can be changed (what a reader does), and it keeps the new text
  (loaded.getForm().getField("fact_Inco_Terms") as PDFTextField).setText("FOB");
  const again = await PDFDocument.load(await loaded.save());
  assert.equal((again.getForm().getField("fact_Inco_Terms") as PDFTextField).getText(), "FOB");
  // it is text, not a picture: no embedded JPEG page image
  assert.ok(!Buffer.from(pdf.base64, "base64").toString("latin1").includes("/DCTDecode"), "no JPEG raster of the page");

  // a draft on another note: V back on → No. of Pallets printed and sent again
  const second = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 10 }], lang: "en", perCarton: 2, cartonKg: 10 }));
  await raw(`update delivery_lines set pallets = 1, pallet_no = '1' where delivery_id = $1`, [second.id]);
  must(await api.updateDeliveryDraft({ id: second.id, shipAddress: "1 Sample Road", shipNote: "", shipContact: "", shipPhone: "", shipInfo: "", incoterms: "EXW", noteHide: [], lines: [] } as never));
  doc = must(await api.getDelivery(second.id));
  assert.deepEqual(doc.noteHide, []);
  must(await api.issueDelivery(second.id));
  lines = await hashLinesFor(await getSql(), p.plantId, second.id);
  assert.equal(lines[0]!.footer?.pallets, 1);
  const pdf2 = await PDFDocument.load(Buffer.from(must(await api.deliveryPdf({ id: second.id, mark: "העתק" } as never)).base64, "base64"));
  assert.ok(pdf2.getForm().getFields().some((f) => f.getName().includes("Pallets")), "No. of Pallets is back");

  // a draft save without the field (an old screen) keeps what the note has
  const third = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 5 }], lang: "en", perCarton: 2, cartonKg: 10 }));
  must(await api.updateDeliveryDraft({ id: third.id, shipAddress: "x", shipNote: "", shipContact: "", shipPhone: "", shipInfo: "", incoterms: "EXW", lines: [] } as never));
  assert.deepEqual(must(await api.getDelivery(third.id)).noteHide, ["pallets"]);

  // a Hebrew note: never hidden, and no text PDF (the screen keeps the picture PDF)
  const he = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 5 }], lang: "he", perCarton: 2, cartonKg: 10 }));
  assert.deepEqual(must(await api.getDelivery(he.id)).noteHide, []);
  const refused = (await api.deliveryPdf({ id: he.id, mark: "העתק" } as never)) as R<unknown>;
  assert.equal(refused.ok, false);
});
