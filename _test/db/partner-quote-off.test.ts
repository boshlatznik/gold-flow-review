// בעלים, 1.11.2026: "השבתה לספקים וביטול להצעות, כדי לא לאבד היסטוריה". בנוסף: הזמנת חו״ל בייצוא לחשבשבת.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as quotes from "@/lib/mes/quote-api";
import { emptyQuote, type QuoteInput } from "@/lib/mes/quote";
import { buildHashMove } from "@/lib/mes/hashavshevet";
import { pendingHashNotes } from "@/lib/mes/hash-sync.server";
import { getSql } from "@/lib/db";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re: RegExp) {
  assert.equal(r.ok, false, "expected failure, got ok");
  assert.match((r as { error: string }).error, re);
}

async function plant(name: string) {
  const uid = `po-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: name }));
}

const quoteInput = (customer: string): QuoteInput => {
  const q = emptyQuote();
  return { ...q, customer, itemCode: "BOX-9", description: "קופסה", qty: 5000, ups: 4, sheetW: 70, sheetL: 100, gsm: 300, steps: { ...q.steps, print: true, die: true, glue: true, ship: true }, prices: { glue: 100 }, tiers: [5000], sale: [1.25], paymentTerms: "שוטף + 60", shipCity: "נתניה" };
};

test("partner off: stays on the list as off with its history, isn't offered as a supplier, a new mail doesn't reopen it, and it can be turned back on", async () => {
  const { plantId } = await plant("מפעל השבתה");
  const list = must(await api.savePartner({ id: "", name: "ספק ישן", role: "supplier", taxId: "", domains: "old-supplier.test" } as never));
  const row = list.find((p) => p.name === "ספק ישן")!;
  assert.equal(row.active, true);

  const off = must(await api.setPartnerActive({ id: row.id, active: false } as never));
  assert.equal(off.find((p) => p.id === row.id)!.active, false, "still listed, marked off");

  const { loadPartners, notePartner } = await import("@/lib/mes/mail/partners.server");
  assert.equal((await loadPartners(plantId)).partners.some((p) => p.id === row.id), false, "mail routing doesn't know it");
  assert.equal((await loadPartners(plantId, { all: true })).partners.some((p) => p.id === row.id), true);
  const seen = await notePartner(plantId, { name: "ספק ישן", role: "supplier", by: "מייל" });
  assert.equal(seen!.id, row.id, "no second row for the same supplier");
  assert.equal(must(await api.listPartners()).find((p) => p.id === row.id)!.active, false, "a mail doesn't turn it back on");

  const back = must(await api.setPartnerActive({ id: row.id, active: true } as never));
  assert.equal(back.find((p) => p.id === row.id)!.active, true);
  fails(await api.setPartnerActive({ id: "no-such", active: false } as never), /לא נמצא/);
});

test("quote cancel: stays on the list as cancelled, can't be saved, sent or turned into an order, the undo restores it; an order isn't cancelled here", async () => {
  const { plantId } = await plant("מפעל ביטול הצעות");
  const customer = `לקוח ביטול ${crypto.randomUUID().slice(0, 4)}`;
  const saved = must(await quotes.saveQuote({ input: quoteInput(customer), id: "" }));
  must(await quotes.cancelQuote({ id: saved.id }));
  assert.equal(must(await quotes.getQuote(saved.id)).quote.status, "cancelled");

  const search = async (status: string) => must(await quotes.searchQuotes({ q: customer, status, offset: 0 } as never)).rows.map((r) => r.id);
  assert.deepEqual(await search("cancelled"), [saved.id]);
  assert.deepEqual(await search(""), [saved.id], "still in the full list");
  assert.deepEqual(await search("draft"), [], "not a draft any more");

  fails(await quotes.saveQuote({ input: quoteInput(customer), id: saved.id }), /בוטלה/);
  fails(await quotes.sendQuote({ id: saved.id, to: ["a@b.test"], contactId: "", pdf: "x" }), /בוטלה/);
  fails(await quotes.convertQuote(saved.id), /בוטלה/);
  const board = must(await api.customerBoard()).find((c) => c.name === customer);
  assert.equal(board?.quotes ?? 0, 0, "the customer board doesn't count it");

  must(await quotes.cancelQuote({ id: saved.id, undo: true }));
  assert.equal(must(await quotes.getQuote(saved.id)).quote.status, "draft");

  // נשלחה ובוטלה: ההחזרה מחזירה ל"נשלחה"
  await raw(`update quotes set status = 'sent', sent_at = now() where id = $1`, [saved.id]);
  must(await quotes.cancelQuote({ id: saved.id }));
  must(await quotes.cancelQuote({ id: saved.id, undo: true }));
  assert.equal(must(await quotes.getQuote(saved.id)).quote.status, "sent");

  // הפכה להזמנה: לא מתבטלת כאן
  const ordered = must(await quotes.convertQuote(saved.id));
  assert.ok(ordered.orderCode);
  fails(await quotes.cancelQuote({ id: saved.id }), /הזמנה/);
  assert.equal(((await raw(`select count(*)::int as n from quotes where plant_id = $1 and status = 'cancelled'`, [plantId]))[0] as { n: number }).n, 0);
});

test("Hashavshevet file (owner 1.11, read from Custr's documents): a foreign line has no VAT and is written in the order's currency (Masofon2 refuses an export document in the leading currency, Stock.023, 25.11); a local one stays shekels with 18%", () => {
  const base = { customerKey: "12009", customerName: "Custr", address: "", city: "", phone: "", email: "", contact: "", docNo: 7, orderRef: 0, customerOrder: "", date: "2026-11-01", details: "", itemCode: "A", altKey: "", itemName: "x", qty: 100, price: 0.126, jobNo: "1", lineNo: 1 };
  const field = (prm: string, doc: string, row: number) => {
    const [from, to] = prm.split("\r\n")[row - 1]!.split(" ").map(Number) as [number, number];
    return doc.slice(from - 1, to).trim();
  };
  const usd = buildHashMove([{ ...base, currency: "USD" }], "2026-11-01");
  assert.deepEqual([18, 20, 25].map((r) => field(usd.prm, usd.doc, r)), ["0.00", "$", "$"]);
  const eur = buildHashMove([{ ...base, currency: "EUR" }], "2026-11-01");
  assert.deepEqual([18, 20, 25].map((r) => field(eur.prm, eur.doc, r)), ["0.00", "אירו", "אירו"]);
  for (const local of [buildHashMove([{ ...base, currency: "ILS" }], "2026-11-01"), buildHashMove([base], "2026-11-01")]) {
    assert.deepEqual([18, 20, 25].map((r) => field(local.prm, local.doc, r)), ["18.00", 'ש"ח', 'ש"ח']);
  }
});

test("foreign delivery note (owner 2.11: 'תעודת ייצוא סוכן'): goes through the automatic import, where the rate comes from Hashavshevet; by hand it is skipped with the reason and doesn't hold up local notes", async () => {
  const { plantId } = await plant("מפעל ייצוא");
  // הפקע המוכנה במחסן בנתוני המפעל החדש: שתי תעודות ממנה, והמקומית עוברת להזמנה אחרת שנשארת מקומית
  const ready = (await raw(`select id, spec from orders where plant_id = $1 and job_no = '241101'`, [plantId]))[0] as { id: string; spec: string };
  const other = (await raw(`select id from orders where plant_id = $1 and job_no <> '241101' limit 1`, [plantId]))[0] as { id: string };
  const foreignId = must(await api.createDelivery({ lines: [{ orderId: ready.id, qty: 50 }] } as never)).id;
  const localId = must(await api.createDelivery({ lines: [{ orderId: ready.id, qty: 50 }] } as never)).id;
  must(await api.issueDelivery(localId as never));
  await raw(`update delivery_lines set order_id = $1 where delivery_id = $2`, [other.id, localId]);
  await raw(`update orders set spec = $1 where id = $2`, [JSON.stringify({ ...JSON.parse(ready.spec), foreign: "כן", currency: "USD" }), ready.id]);
  must(await api.issueDelivery(foreignId as never));

  const saved = (await raw(`select hash_doc, hash_prm from deliveries where id = $1`, [foreignId]))[0] as { hash_doc: string; hash_prm: string };
  const [from, to] = saved.hash_prm.split("\r\n")[19]!.split(" ").map(Number) as [number, number];
  assert.equal(saved.hash_doc.slice(from - 1, to).trim(), "$", "the file kept with the note is in the order's currency (Stock.023, 25.11)");

  const pending = await pendingHashNotes(await getSql(), plantId);
  assert.deepEqual(pending.map((n) => [n.id, n.foreign]).sort(), [[foreignId, true], [localId, false]].sort(), "automatic sending takes both");

  const view = must(await api.listHashExport());
  assert.match(view.pending.find((r) => r.id === foreignId)!.problems.join(" "), /135/);
  const file = must(await api.exportHash({ ids: [foreignId, localId] } as never));
  assert.equal(file.count, 1);
  assert.equal(file.skipped.length, 1);
  assert.match(file.skipped[0]!.why, /135/);
  fails(await api.exportHash({ ids: [foreignId] } as never), /135/);
  assert.equal(((await raw(`select hash_sent_at from deliveries where id = $1`, [foreignId]))[0] as { hash_sent_at: string | null }).hash_sent_at, null, "not marked as sent");
});
