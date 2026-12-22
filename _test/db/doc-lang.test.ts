// שפת המסמכים (משתמש, 20.10.2026: "וורסיה באנגלית שנבחרת עם פתיחת הלקוח וההזמנה, ונוסעת לכל אורך חיי העבודה"):
// הלקוח בוחר (או לפי חו״ל), ההזמנה שומרת, ואישור ההזמנה והמייל לאישור יוצאים בשפה של ההזמנה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { customerLang, orderLang, stationEn } from "@/lib/mes/rules/doc-lang";
import { fakeGmailOut, resetGmailOut } from "./gmail-out.ts";
import type { OutMail } from "@/lib/mes/mail/send.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("the language rules: the customer's choice wins, otherwise a foreign customer is English; the order keeps its own; built-in stations by id or Hebrew name in English, a plant's own station stays as it is", () => {
  assert.deepEqual([customerLang({ docLang: "", foreign: true }), customerLang({ docLang: "", foreign: false }), customerLang({ docLang: "he", foreign: true }), customerLang({ docLang: "en", foreign: false }), customerLang(null)], ["en", "he", "he", "en", "he"]);
  assert.deepEqual([orderLang({ docLang: "en" }), orderLang({ docLang: "" }), orderLang(undefined)], ["en", "he", "he"]);
  assert.deepEqual([stationEn("glue"), stationEn("שטאנץ"), stationEn("ממתין למשלוח"), stationEn("מכונת ריצה מיוחדת")], ["Gluing", "Die-cut", "Awaiting shipment", "מכונת ריצה מיוחדת"]);
});

test("customer card: 'שפת מסמכים' is saved and comes back with the customer list; an English order's confirmation and approval mail are in English ('Please find attached our order for your approval – <customer>. Please return it signed.')", async () => {
  const uid = `dl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "תם", `${uid}@t.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל שפות" }));
  const jobNo = String(710000 + Math.floor(Math.random() * 99999));
  const { id } = must(await api.createOrder({ jobNo, orderNo: "154030", customer: "Custr International Corp", itemCode: "NIKE-TAG", description: "NIKE TAG", qty: 50000, gross: 50000, dueDate: "2026-11-15" } as never));
  const customerId = ((await raw(`select id from customers where plant_id = $1 and name = 'Custr International Corp'`, [plantId]))[0] as { id: string } | undefined)?.id;
  const cid = customerId ?? crypto.randomUUID();
  if (!customerId) await raw(`insert into customers (id, plant_id, name) values ($1, $2, 'Custr International Corp')`, [cid, plantId]);
  must(await api.saveCustomerSites({ customerId: cid, docsAddress: "", foreign: false, hsCode: "", currency: "", incoterms: "", docLang: "en", locations: [] } as never));
  assert.equal(must(await api.customerSites({ id: cid } as never))!.docLang, "en");
  assert.equal(must(await api.listCustomers({} as never)).find((c) => c.id === cid)?.docLang, "en");

  // the order itself (opened in English): the confirmation and the mail follow it
  const code = ((await raw(`select order_code from orders where id = $1`, [id]))[0] as { order_code: string }).order_code;
  assert.equal(must(await api.getOrderConfirmation(code as never)).lang, "he", "an order opened before the choice stays Hebrew");
  await raw(`update orders set spec = $1 where id = $2`, [JSON.stringify({ docLang: "en" }), id]);
  assert.equal(must(await api.getOrderConfirmation(code as never)).lang, "en");
  const sent: { mail?: OutMail }[] = [];
  await fakeGmailOut(plantId, sent);
  try {
    must(await api.sendOrderForApproval({ code, to: ["buyer@custr.example"], pdf: Buffer.from("%PDF-1.4").toString("base64") } as never));
  } finally {
    resetGmailOut();
  }
  const mail = sent[0]!.mail!;
  assert.equal(mail.subject, `Order ${code} for your approval · Custr International Corp`);
  assert.match(mail.text, /^Please find attached our order for your approval – Custr International Corp\.\nPlease return it signed\./);
  assert.equal(mail.attachments?.[0]?.filename, `Order ${code.replace(/\//g, "-")}.pdf`);
});
