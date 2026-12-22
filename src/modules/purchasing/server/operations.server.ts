/**
 * קטלוג הפעולות של קבלני משנה (CTO + הבעלים 29.11, END166) — רשימה, שמירה, מחיקה, רשימת הספקים, וייבוא מהיסטוריית הרכש בחשבשבת.
 * הייבוא קורא רק את תמונת ההזמנות שכבר נקראה מחשבשבת (purchase_snapshot, קריאה בלבד) — שום דבר לא נכתב לחשבשבת.
 * הכללים עצמם (איזו פעולה לשורה, מה אפשר לייבא): rules/operations.ts.
 */
import type { Sql } from "@/lib/db";
import { MesError } from "@/lib/mes/api/core";
import { fmtDate } from "@/lib/mes/rules/dates";
import { currencyOf } from "@/modules/purchasing/rules/order";
import { operationCandidates, type OperationCandidate, type PurchaseOperation } from "@/modules/purchasing/rules/operations";

export type OpSupplier = { supplierKey: string; name: string };
export type OperationsView = { ops: PurchaseOperation[]; suppliers: OpSupplier[] };

type OpRow = {
  id: string;
  code: string;
  name: string;
  supplier_keys: string[] | string;
  center_id: string;
  last_price: number | string;
  currency: string;
  last_order: string;
  source: "manual" | "import";
  active: boolean;
};

const shape = (r: OpRow): PurchaseOperation => ({
  id: r.id,
  code: r.code,
  name: r.name,
  supplierKeys: typeof r.supplier_keys === "string" ? (JSON.parse(r.supplier_keys) as string[]) : r.supplier_keys,
  centerId: r.center_id,
  lastPrice: Number(r.last_price),
  currency: r.currency,
  lastOrder: r.last_order,
  source: r.source,
  active: r.active,
});

export async function listOperations(sql: Sql, plantId: string): Promise<PurchaseOperation[]> {
  const rows = await sql<OpRow>`
    select id, code, name, supplier_keys, center_id, last_price, currency, last_order, source, active from purchase_operations
    where plant_id = ${plantId} order by active desc, code
  `;
  return rows.map(shape);
}

export async function opSuppliers(sql: Sql, plantId: string): Promise<OpSupplier[]> {
  const rows = await sql<{ supplier_key: string; name: string }>`select supplier_key, name from purchase_op_suppliers where plant_id = ${plantId} order by name, supplier_key`;
  return rows.map((r) => ({ supplierKey: r.supplier_key, name: r.name }));
}

export async function operationsView(sql: Sql, plantId: string): Promise<OperationsView> {
  const [ops, suppliers] = await Promise.all([listOperations(sql, plantId), opSuppliers(sql, plantId)]);
  return { ops, suppliers };
}

export type OpInput = { id: string; code: string; name: string; supplierKeys: string[]; centerId: string; lastPrice: number; currency: string; active: boolean };

export async function saveOperation(sql: Sql, plantId: string, by: string, o: OpInput): Promise<void> {
  const code = o.code.trim();
  if (!code) throw new MesError("פעולה בלי מק״ט");
  if (!Number.isFinite(o.lastPrice) || o.lastPrice < 0) throw new MesError("מחיר לא תקין");
  const keys = [...new Set(o.supplierKeys.map((k) => k.trim()).filter(Boolean))];
  const clash = (await sql<{ id: string }>`select id from purchase_operations where plant_id = ${plantId} and upper(code) = upper(${code}) and id <> ${o.id}`)[0];
  if (clash) throw new MesError(`הפעולה ${code} כבר בקטלוג`);
  const id = o.id || crypto.randomUUID();
  await sql`
    insert into purchase_operations (id, plant_id, code, name, supplier_keys, center_id, last_price, currency, active, updated_by_name)
    values (${id}, ${plantId}, ${code}, ${o.name.trim()}, ${JSON.stringify(keys)}::jsonb, ${o.centerId}, ${o.lastPrice}, ${currencyOf(o.currency)}, ${o.active}, ${by})
    on conflict (id) do update set code = excluded.code, name = excluded.name, supplier_keys = excluded.supplier_keys, center_id = excluded.center_id,
      last_price = excluded.last_price, currency = excluded.currency, active = excluded.active, updated_by_name = excluded.updated_by_name, updated_at = now()
  `;
}

export async function deleteOperation(sql: Sql, plantId: string, id: string): Promise<void> {
  await sql`delete from purchase_operations where plant_id = ${plantId} and id = ${id}`;
}

export async function saveOpSupplier(sql: Sql, plantId: string, s: OpSupplier): Promise<void> {
  const key = s.supplierKey.trim();
  if (!key) throw new MesError("ספק בלי מפתח בחשבשבת");
  await sql`
    insert into purchase_op_suppliers (plant_id, supplier_key, name) values (${plantId}, ${key}, ${s.name.trim()})
    on conflict (plant_id, supplier_key) do update set name = excluded.name, updated_at = now()
  `;
}

export async function deleteOpSupplier(sql: Sql, plantId: string, supplierKey: string): Promise<void> {
  await sql`delete from purchase_op_suppliers where plant_id = ${plantId} and supplier_key = ${supplierKey}`;
}

/** מה אפשר לייבא מהרכש בחשבשבת לספקים שברשימה (קריאה בלבד) */
export async function importPreview(sql: Sql, plantId: string): Promise<{ candidates: OperationCandidate[]; at: string | null }> {
  const { snapshotLines } = await import("@/modules/purchasing/server/receive.server");
  const [snap, suppliers, ops] = await Promise.all([snapshotLines(sql, plantId), opSuppliers(sql, plantId), listOperations(sql, plantId)]);
  return {
    candidates: operationCandidates(
      snap.lines,
      suppliers.map((s) => s.supplierKey),
      ops.map((o) => o.code),
      fmtDate,
    ),
    at: snap.at,
  };
}

/** ייבוא המק״טים שנבחרו. פעולה שכבר בקטלוג מקבלת את המחיר וההזמנה האחרונים בלבד (השם והשלב שנערכו נשארים) */
export async function importOperations(sql: Sql, plantId: string, by: string, codes: string[]): Promise<number> {
  const want = new Set(codes.map((c) => c.trim().toUpperCase()).filter(Boolean));
  if (!want.size) return 0;
  const { candidates } = await importPreview(sql, plantId);
  let n = 0;
  for (const c of candidates) {
    if (!want.has(c.code.toUpperCase())) continue;
    await sql`
      insert into purchase_operations (id, plant_id, code, name, supplier_keys, last_price, currency, last_order, source, updated_by_name)
      values (${crypto.randomUUID()}, ${plantId}, ${c.code}, ${c.name}, ${JSON.stringify(c.supplierKeys)}::jsonb, ${c.lastPrice}, ${c.currency}, ${c.lastOrder}, 'import', ${by})
      on conflict (plant_id, code) do update set last_price = case when excluded.last_price > 0 then excluded.last_price else purchase_operations.last_price end,
        currency = excluded.currency, last_order = excluded.last_order, updated_by_name = excluded.updated_by_name, updated_at = now()
    `;
    n++;
  }
  return n;
}

/** הפעולה לשורה של קבלן משנה (המסד): הפעולות הפעילות והספקים שברשימה */
export async function operationFor(sql: Sql, plantId: string, supplierKey: string, centerId: string): Promise<PurchaseOperation | null> {
  const { pickOperation } = await import("@/modules/purchasing/rules/operations");
  const [ops, suppliers] = await Promise.all([listOperations(sql, plantId), opSuppliers(sql, plantId)]);
  return pickOperation(
    ops,
    supplierKey,
    centerId,
    suppliers.map((s) => s.supplierKey),
  );
}
