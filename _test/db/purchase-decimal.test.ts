// PO-DECIMAL (בעלים 29.11.2026: "לא ניתן להכניס מחיר 0.5 רק שלמים"): מחיר וכמות עשרוניים בהזמנת רכש נשמרים, חוזרים אחרי טעינה,
// והסכום נכון — בלי חיתוך לשלם בשום שלב (שמירה, קריאה, סכום, קובץ חשבשבת).
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as pu from "@/modules/purchasing/api";
import * as mods from "@/modules/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("a purchase order line with price 0.5 / 0.125 and qty 2.5 is saved, read back as is, and the total is exact", async () => {
  const owner = `pd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  must(await api.bootstrap({ plantName: "מפעל עשרוני" }));
  must(await mods.setModule({ id: "purchasing", enabled: true }));
  const { id } = must(await pu.purchaseDraft({ requestIds: [] }));
  const mk = (itemKey: string, qty: number, price: number) => ({
    itemKey, itemName: itemKey, details: "", qty, unit: "", price, currency: 'ש"ח', due: null, jobNo: "", requestId: null,
    lastPrice: null, lastCurrency: null, lastNumber: null, lastDate: null,
  });
  const saved = must(
    await pu.purchaseOrderSave({
      id,
      head: { supplierKey: "21728", supplierName: "ספק", due: null, note: "", internalNote: "", urgency: "regular" },
      lines: [mk("A1", 10, 0.5), mk("A2", 2.5, 0.125)],
    } as never),
  );
  assert.deepEqual(saved.lines.map((l) => [l.qty, l.price]), [[10, 0.5], [2.5, 0.125]]);
  const again = must(await pu.purchaseOrder(id));
  assert.deepEqual(again.lines.map((l) => [l.qty, l.price]), [[10, 0.5], [2.5, 0.125]]);
  assert.deepEqual(again.totals, [{ currency: 'ש"ח', total: 5.31 }]);
});
