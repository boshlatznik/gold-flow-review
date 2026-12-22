/**
 * Physical pallets per note (rules/note-pallets.ts), read for many notes at once. Only notes whose lines carry a typed pallet number are in the
 * map; every other note keeps the count its caller already had. One query, plant-scoped. Never writes.
 */
import type { Sql } from "@/lib/db";
import { notePhysicalPallets } from "@/lib/mes/rules/note-pallets";

export async function notePallets(sql: Sql, plantId: string, noteIds: string[]): Promise<Map<string, number>> {
  const ids = [...new Set(noteIds.filter(Boolean))];
  if (!ids.length) return new Map();
  const rows = await sql<{ delivery_id: string; pallets: number; pallet_no: string | null }>`
    select l.delivery_id, l.pallets, l.pallet_no from delivery_lines l join deliveries d on d.id = l.delivery_id
    where d.plant_id = ${plantId} and l.delivery_id in (select jsonb_array_elements_text(${JSON.stringify(ids)}::jsonb))
  `;
  const byNote = new Map<string, { pallets: number; palletNo: string }[]>();
  for (const r of rows) byNote.set(r.delivery_id, [...(byNote.get(r.delivery_id) ?? []), { pallets: Number(r.pallets) || 0, palletNo: r.pallet_no ?? "" }]);
  const out = new Map<string, number>();
  for (const [id, lines] of byNote) {
    const n = notePhysicalPallets(lines);
    if (n !== null) out.set(id, n);
  }
  return out;
}

/** rows with { id, pallets }: the pallets of a note with typed pallet numbers become its physical count, in place */
export async function withNotePallets<T extends { id: string; pallets: number }>(sql: Sql, plantId: string, rows: T[]): Promise<T[]> {
  const physical = await notePallets(sql, plantId, rows.map((r) => r.id));
  for (const r of rows) {
    const n = physical.get(r.id);
    if (n !== undefined) r.pallets = n;
  }
  return rows;
}
