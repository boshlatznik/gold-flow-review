// ניקוי מערכת הניסוי: רואים קודם מה יימחק, מוחקים רק עם האישור הנכון, ומה שיובא מהישנה נשאר.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as wipe from "@/lib/mes/api/trial-wipe";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("trial wipe: exact preview, confirmation by count, legacy work orders, customers and items stay", async () => {
  const uid = `tw-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל ניסוי למחיקה" }));
  const make = async (no: string) => must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: "לקוח קבוע", itemCode: `IT-${no}`, description: "מוצר", qty: 100, gross: 100, dueDate: "2026-12-01" })).id;
  const trialOrder = await make(String(680000 + Math.floor(Math.random() * 9999)));
  const { id: trialWo } = must(await api.advanceOrder({ orderId: trialOrder, qty: 100, gross: 100 }));
  must(await api.saveRoute({ woId: trialWo, centers: ["print"] }));
  must(await api.releaseWork([trialWo]));
  // פקע "מהישנה"
  const legacyOrder = await make(String(690000 + Math.floor(Math.random() * 9999)));
  const { id: legacyWo } = must(await api.advanceOrder({ orderId: legacyOrder, qty: 100, gross: 100 }));
  await raw(`update work_orders set legacy_no = 'OLD-1' where id = $1`, [legacyWo]);

  const keep = async () => ["customers", "items", "machines", "members"].map(async (t) => ((await raw(`select count(*)::int as n from ${t} where plant_id = $1`, [p.plantId]))[0] as any).n);
  const kept = await Promise.all(await keep());
  const total = ((await raw(`select count(*)::int as n from orders where plant_id = $1`, [p.plantId]))[0] as any).n;
  const preview = must(await wipe.previewTrialWipe());
  assert.equal(preview[0]!.label, "הזמנות");
  assert.equal(preview[0]!.count, total - 1, "every order except the imported one");
  assert.ok(preview.find((r) => r.label === "תנועות")!.count > 0);

  const r = await wipe.runTrialWipe({ confirm: 1 });
  assert.equal(r.ok, false, "wrong confirmation deletes nothing");
  assert.equal(((await raw(`select count(*)::int as n from orders where plant_id = $1`, [p.plantId]))[0] as any).n, total);

  const after = must(await wipe.runTrialWipe({ confirm: total - 1 }));
  assert.equal(after[0]!.count, 0);
  const left = await raw(`select o.id from orders o where o.plant_id = $1`, [p.plantId]);
  assert.deepEqual(left.map((x: any) => x.id), [legacyOrder]);
  assert.equal(((await raw(`select count(*)::int as n from work_orders where id = $1`, [trialWo]))[0] as any).n, 0);
  assert.equal(((await raw(`select count(*)::int as n from runs where work_order_id = $1`, [trialWo]))[0] as any).n, 0);
  assert.deepEqual(await Promise.all(await keep()), kept, "customers, items, machines and people stay");
});
