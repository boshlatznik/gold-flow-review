// כתובת המשלוח בתעודה שכבר הונפקה (CTO 26.11, אישור הבעלים; P00005/26 יצאה לכרמיאל במקום למצרים).
// משתנה רק תמונת הכתובת של התעודה, עם רישום בהיסטוריה (מי, מתי, לפני, אחרי). השורות, הכמות, המחיר, התאריך, המספר וסטטוס חשבשבת לא זזים.
// אחרי שינוי: ההדפסה הבאה היא "מקור מתוקן" + העתק, פעם אחת; אחריה העתקים.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { noteMarks } from "@/lib/mes/rules/delivery-status";
const copyMarks = (d: { status: string; wasIssued: boolean; printed: boolean }) => noteMarks(d.status, d.wasIssued, d.printed);
import { cleanShipTo, englishMarkLabel, markLabel, shipToChangeText, shipToEditProblem } from "@/lib/mes/rules/ship-to-edit";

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

const EGYPT = "CUSTOMER TEXTILE SHAMAL EL-SAEED\nInsustrial Zone New El Menia\nEGYPT";

async function exportNote() {
  const uid = `st-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהלת אדמיניסטרציה", `${uid}@t.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל יצוא" }));
  const ord = (await raw(`select id, customer from orders where plant_id = $1 and job_no = '241101'`, [plantId]))[0] as { id: string; customer: string };
  const cardId = crypto.randomUUID();
  await raw(`insert into customers (id, plant_id, name, address, city, contact, phone) values ($1, $2, $3, '132 W 36th Street', 'NY 10018 USA', 'Sameh', '212-465-1818')`, [cardId, plantId, ord.customer]);
  must(await api.saveCustomerSites({ customerId: cardId, docsAddress: "", locations: [], foreign: true, hsCode: "49090000/8", currency: "USD", incoterms: "EXW" } as never));
  const note = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 100 }], lang: "en", pallets: 1, perCarton: 50, shipAddress: "לקוח ל היוצרים 1 כרמיאל", shipContact: "" } as never));
  must(await api.issueDelivery(note.id));
  return { uid, plantId, id: note.id as string };
}

const snapshot = async (id: string) =>
  (await raw(
    `select doc_no, status, doc_date::text as doc_date, hash_status, hash_sent_at::text as hash_sent_at, hash_doc, hash_batch,
            (select json_agg(json_build_object('qty', qty, 'order', order_id) order by id) from delivery_lines where delivery_id = d.id)::text as lines
     from deliveries d where id = $1`,
    [id],
  ))[0];

test("rules: cleaned input, who may be edited, the history line, and the reissued mark", () => {
  assert.deepEqual(cleanShipTo({ address: ` ${EGYPT.replaceAll("\n", " \r\n ")}\n\n`, contact: "  Sameh  Abdel - Meniem ", phone: "+20 (86) 123", info: "" }), {
    address: EGYPT,
    contact: "Sameh Abdel - Meniem",
    phone: "+20 (86) 123",
    info: "",
  });
  assert.equal(shipToEditProblem({ status: "issued", kind: "note" }), "");
  assert.equal(shipToEditProblem({ status: "shipped", kind: "note" }), "", "a signed note too: the address is what was wrong");
  assert.match(shipToEditProblem({ status: "draft", kind: "note" }), /טיוטה/);
  assert.match(shipToEditProblem({ status: "cancelled", kind: "note" }), /מבוטלת/);
  assert.match(shipToEditProblem({ status: "issued", kind: "charge" }), /לא תעודת משלוח/);
  const before = { address: "לקוח ל היוצרים 1 כרמיאל", contact: "", phone: "", info: "" };
  const after = { address: EGYPT, contact: "Sameh Abdel - Meniem", phone: "", info: "" };
  assert.equal(shipToChangeText(before, before), null);
  assert.equal(shipToChangeText(before, after), "כתובת המשלוח שונתה. לפני: לקוח ל היוצרים 1 כרמיאל | אחרי: CUSTOMER TEXTILE SHAMAL EL-SAEED / Insustrial Zone New El Menia / EGYPT · Att: Sameh Abdel - Meniem");
  assert.equal(markLabel("מקור", true), "מקור מתוקן");
  assert.equal(markLabel("מקור", false), "מקור");
  assert.equal(markLabel("העתק", true), "העתק");
  assert.equal(englishMarkLabel("מקור", true), "ORIGINAL (REISSUED)");
  assert.equal(englishMarkLabel("העתק", true), "COPY");
});

test("an issued Packing List gets the Egypt address: only its snapshot changes, the history keeps before/after, Hashavshevet and the lines stay as they were", async () => {
  const n = await exportNote();
  must(await api.logDeliveryPrint({ ids: [n.id], what: "מקור + העתק" } as never));
  assert.deepEqual(copyMarks(must(await api.getDelivery(n.id))), ["העתק", "העתק"], "printed once: copies from now on");
  const held = await snapshot(n.id);

  assert.deepEqual(must(await api.editShipTo({ id: n.id, address: EGYPT, contact: "Sameh Abdel - Meniem", phone: "", info: "" } as never)), { changed: true });
  const doc = must(await api.getDelivery(n.id));
  assert.equal(doc.shipAddress, EGYPT);
  assert.equal(doc.contact, "Sameh Abdel - Meniem");
  assert.equal(doc.reissued, true);
  assert.deepEqual(copyMarks(doc), ["מקור", "העתק"], "after the change the next print is an original again");
  assert.deepEqual(await snapshot(n.id), held, "number, status, date, lines and every Hashavshevet field are untouched");

  const ev = (await raw(`select detail, user_name from delivery_events where delivery_id = $1 and action = 'ship_to'`, [n.id])) as { detail: string; user_name: string }[];
  assert.equal(ev.length, 1);
  assert.match(ev[0]!.detail, /לפני: לקוח ל היוצרים 1 כרמיאל \| אחרי: CUSTOMER TEXTILE SHAMAL EL-SAEED \/ Insustrial Zone New El Menia \/ EGYPT · Att: Sameh Abdel - Meniem/);
  assert.equal(ev[0]!.user_name, "מנהלת אדמיניסטרציה");

  // the same address again: nothing changes and nothing is logged
  assert.deepEqual(must(await api.editShipTo({ id: n.id, address: EGYPT, contact: "Sameh Abdel - Meniem", phone: "", info: "" } as never)), { changed: false });
  assert.equal(((await raw(`select count(*)::int as n from delivery_events where delivery_id = $1 and action = 'ship_to'`, [n.id]))[0] as { n: number }).n, 1);

  // the reissued original is printed once; after it, copies
  must(await api.logDeliveryPrint({ ids: [n.id], what: "מקור מתוקן + העתק" } as never));
  const after = must(await api.getDelivery(n.id));
  assert.deepEqual([after.reissued, after.printed, copyMarks(after)], [true, true, ["העתק", "העתק"]]);
});

test("who and what: a production manager is refused; a draft and a cancelled note are refused; an empty address is refused", async () => {
  const n = await exportNote();
  fails(await api.editShipTo({ id: n.id, address: "", contact: "", phone: "", info: "" } as never), /חסרה כתובת/);
  const prod = `st-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'מנהל ייצור', $2, true)`, [prod, `${prod}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'מנהל ייצור', 'manager', 'production')`, [prod, n.plantId]);
  asUser(prod);
  fails(await api.editShipTo({ id: n.id, address: EGYPT, contact: "", phone: "", info: "" } as never));
  asUser(n.uid);
  const ord = (await raw(`select id from orders where plant_id = $1 and job_no = '241101'`, [n.plantId]))[0] as { id: string };
  const draft = must(await api.createDelivery({ lines: [{ orderId: ord.id, qty: 10 }], lang: "en" } as never));
  fails(await api.editShipTo({ id: draft.id, address: EGYPT, contact: "", phone: "", info: "" } as never), /טיוטה/);
  await raw(`update deliveries set status = 'cancelled' where id = $1`, [n.id]);
  fails(await api.editShipTo({ id: n.id, address: EGYPT, contact: "", phone: "", info: "" } as never), /מבוטלת/);
});

test("the screens: the edit box on the note page, the reissued mark on both layouts, the corrected Ship To without the order's city, a multi-line place address", () => {
  const page = readFileSync("src/routes/_app/ship.$id.tsx", "utf8");
  assert.match(page, /<ShipToEdit doc=\{doc\}/);
  assert.match(readFileSync("src/components/delivery-docs.tsx", "utf8"), /markLabel\(mark, Boolean\(doc\.reissued\)\)/);
  const pl = readFileSync("src/components/packing-list.tsx", "utf8");
  assert.match(pl, /englishMarkLabel\(mark, Boolean\(doc\.reissued\)\)/);
  assert.match(pl, /doc\.reissued \? "" : \(spec\?\.shipToCity \?\? ""\)/);
  const sites = readFileSync("src/components/customer-sites.tsx", "utf8");
  assert.match(sites, /<textarea\s+rows=\{3\}\s+value=\{p\.address\}/);
  assert.match(readFileSync("src/lib/mes/api/customer-sites.ts", "utf8"), /address: cleanAddress\(l\.address\)/);
  // nothing here asks Hashavshevet to send again
  const code = readFileSync("src/lib/mes/api/ship-to-edit.ts", "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
  assert.doesNotMatch(code, /wantHashSync|hash_status|hash_sent_at|hash_doc|resendHash|delivery_lines/);
});
