// לקוח ג 192319–192321 (בעלים 17.11: "שלושת הפקעות של לקוח ג סופקו. שחרר וסמן סופק. מהמערכת הישנה").
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("migration 0225 closes Custc's three jobs as supplied in the old system: done, legacy_shipped, route done, a movement; only on an exact match, once; other jobs untouched", async () => {
  const uid = `dk-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל לקוח ג" }));
  const make = async (no: string, customer: string) => {
    const { id: orderId } = must(await api.createOrder({ jobNo: `8${no}`, orderNo: "PO262746", customer, itemCode: `ITM-${no}`, description: "ציפוי למינציה", qty: 1075, gross: 1075, dueDate: "2026-10-18" }));
    const { id } = must(await api.advanceOrder({ orderId, qty: 1075, gross: 1075 }));
    await raw(`update work_orders set wo_no = $1 where id = $2`, [no, id]);
    must(await api.saveRoute({ woId: id, centers: ["lam", "ship"] }));
    must(await api.releaseWork([id]));
    return id;
  };
  const ids = [await make("192319", 'לקוח ג בע"מ'), await make("192320", 'לקוח ג בע"מ'), await make("192321", 'לקוח ג בע"מ')];
  const other = await make("192322", "לקוח אחר");
  const state = async (id: string) => {
    const w = (await raw(`select status, qty, legacy_shipped from work_orders where id = $1`, [id]))[0] as { status: string; qty: number; legacy_shipped: boolean };
    const open = ((await raw(`select center_id from route_steps where work_order_id = $1 and status <> 'done' order by seq`, [id])) as { center_id: string }[]).map((s) => s.center_id);
    return [w.status, Number(w.qty), w.legacy_shipped, open];
  };
  assert.deepEqual(await state(ids[0]!), ["released", 1075, false, ["lam", "ship"]], "as on live: waiting at lamination");

  const file = readFileSync(fileURLToPath(new URL("../../migrations/0225_custc_192319_supplied_old.sql", import.meta.url)), "utf8");
  // one of them not as checked (a different quantity): nothing done to any
  await raw(`update work_orders set qty = 1000 where id = $1`, [ids[2]]);
  await raw(file);
  assert.deepEqual(await state(ids[0]!), ["released", 1075, false, ["lam", "ship"]], "not all three match: untouched");
  await raw(`update work_orders set qty = 1075 where id = $1`, [ids[2]]);

  await raw(file);
  for (const id of ids) assert.deepEqual(await state(id), ["done", 1075, true, []], "closed as supplied in the old system, quantity kept");
  assert.deepEqual(await state(other), ["released", 1075, false, ["lam", "ship"]], "another customer's job untouched");
  const moves = (await raw(`select id, kind from movements where work_order_id = any($1::text[]) and id like 'fix-custc-%' order by id`, [ids])) as { id: string; kind: string }[];
  assert.deepEqual(moves.map((m) => m.id), ["fix-custc-192319", "fix-custc-192320", "fix-custc-192321"]);

  await raw(file);
  const again = (await raw(`select count(*)::int as n from movements where id like 'fix-custc-%'`)) as { n: number }[];
  assert.equal(again[0]!.n, 3, "running again changes nothing");
});
