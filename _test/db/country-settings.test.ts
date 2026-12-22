// הגדרות מדינה למפעל (CTO 9.12, מיגרציה 0354): המע״מ והמטבע של המפעל בהצעות ובהזמנות רכש. כל בדיקה כאן נכשלת בלי השינוי
// (poDoc / checkInvoice / quoteDocNotes / orderCurrency לא מקבלים שיעור או מטבע של מפעל). אות הזהב — בדיוק כמו קודם.
import assert from "node:assert/strict";
import { test } from "node:test";
import { poDoc, VAT_RATE } from "@/modules/purchasing/rules/po-doc";
import { checkInvoice, type InvoiceHead, type InvoiceLine } from "@/modules/purchasing/rules/invoice";
import { quoteDocFromQuote, quoteDocNotes } from "@/lib/mes/rules/quote-doc";
import { orderCurrency } from "@/lib/mes/rules/order-currency";
import { emptyQuote } from "@/lib/mes/quote";

const lines = [{ itemKey: "A1", itemName: "נייר", details: "", qty: 100, unit: "ק״ג", price: 10, currency: 'ש"ח', due: null }];
const day = (d: string) => d;

test("purchase order totals: the plant's VAT; no rate given = Gold Letter's 18%", () => {
  assert.equal(VAT_RATE, 0.18);
  assert.deepEqual(poDoc(lines, day).totals[0], { currency: 'ש"ח', net: "₪ 1,000.00", vat: "₪ 180.00", gross: "₪ 1,180.00" });
  assert.deepEqual(poDoc(lines, day, 0.18).totals, poDoc(lines, day).totals);
  assert.deepEqual(poDoc(lines, day, 0.17).totals[0], { currency: 'ש"ח', net: "₪ 1,000.00", vat: "₪ 170.00", gross: "₪ 1,170.00" });
  assert.equal(poDoc(lines, day, 0).totals[0]!.vat, "₪ 0.00");
});

const head: InvoiceHead = { kind: "order", supplierKey: "S1", supplierName: "ספק", invoiceNumber: "1", invoiceDate: "2026-12-01", allocation: "x", currency: 'ש"ח', subtotal: 1000, vat: 170, total: 1170 };
const invLine: InvoiceLine = { itemKey: "A1", itemName: "נייר", readText: "", qty: 100, price: 10, unit: "", baseKind: "order", baseLineId: 1, baseLineNo: 1, baseDocNumber: 1, baseQty: 100, basePrice: 10, baseCurrency: 'ש"ח' };

test("supplier invoice check: VAT is compared with the plant's rate, and the message names it", () => {
  const ctx = { duplicate: "", today: "2026-12-09" };
  assert.ok(checkInvoice(head, [invLine], ctx).warn.some((w) => w.includes("18%")), "Gold Letter: 17% is not 18%");
  assert.deepEqual(checkInvoice(head, [invLine], { ...ctx, vatRate: 0.17 }).warn.filter((w) => w.startsWith('מע"מ')), [], "a 17% plant: the same invoice is right");
  assert.ok(checkInvoice({ ...head, vat: 180, total: 1180 }, [invLine], { ...ctx, vatRate: 0.17 }).warn.some((w) => w.includes("17%")));
  assert.deepEqual(checkInvoice({ ...head, vat: 180, total: 1180 }, [invLine], ctx).warn.filter((w) => w.startsWith('מע"מ')), []);
});

test("quote letter: the plant's VAT and currency; a foreign customer pays none; no setting = Gold Letter's letter", () => {
  const base = { quoteNo: "Q1", date: "2026-12-09", version: 1, description: "קופסה", input: emptyQuote(), book: null, seller: "מוכר", newDie: false, validDays: 14 };
  const ref = quoteDocFromQuote(base);
  assert.equal(ref.vatRate, 0.18);
  assert.equal(ref.currency, undefined);
  assert.ok(ref.notes[0]!.startsWith("המחירים בשקלים, לפני מע״מ."));
  const mine = quoteDocFromQuote({ ...base, vatRate: 0.2, currency: "GBP" });
  assert.equal(mine.vatRate, 0.2);
  assert.equal(mine.currency, "GBP");
  assert.ok(mine.notes[0]!.startsWith("המחירים בלירות שטרלינג, לפני מע״מ."));
  assert.equal(quoteDocFromQuote({ ...base, vatRate: 0.2, card: { foreign: true } }).vatRate, 0, "foreign customer: 0");
  const notes = (n: Partial<Parameters<typeof quoteDocNotes>[0]>) => quoteDocNotes({ vatRate: 0.18, terms: "", newDie: false, shipIncluded: true, fromPhotoOrSizes: false, validDays: 14, ...n })[0];
  assert.equal(notes({ vatRate: 0 }), "המחירים בשקלים, ללא מע״מ.");
  assert.equal(notes({ currency: "USD" }), "המחירים בדולרים, לפני מע״מ.");
});

test("an order in the plant's own currency: domestic orders take it (Gold Letter: ILS); foreign orders keep the chosen currency", () => {
  assert.equal(orderCurrency({}), "ILS");
  assert.equal(orderCurrency({}, "EUR"), "EUR");
  assert.equal(orderCurrency({ foreign: "כן", currency: "USD" }, "EUR"), "USD");
  assert.equal(orderCurrency({ foreign: "כן", currency: "??" }, "EUR"), "USD");
});
