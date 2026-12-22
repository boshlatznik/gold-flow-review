/**
 * DISPATCH-V2, decision 6: the same-content pallet swap at loading (rules/note-swap.ts). Call it inside a transaction (scanOntoTruck does).
 * Only an unsigned note (status issued, no signature) changes; the line quantity stays, so nothing changes for Hashavshevet.
 */
import type { Sql } from "@/lib/db";
import { pickSwap, type SwapPick, type TiedPallet } from "@/lib/mes/rules/note-swap";

export type SwapResult = { kind: "swap"; fromWoNo: string; deliveryId: string } | { kind: "different"; deliveryId: string } | { kind: "none" };

export async function swapOnLoad(sql: Sql, plantId: string, day: string, deviceId: string, scanned: { id: string; wo_no: string; order_id: string }, by: string): Promise<SwapResult> {
  // a pallet is a work order of its own (wo_no), its qty is what it holds — as delivery_pallets.qty is filled at issue (linkWaitingPallets)
  const qty = Number((await sql<{ qty: number }>`select qty from work_orders where id = ${scanned.id} and plant_id = ${plantId}`)[0]?.qty ?? 0);
  // the scanned pallet is tied to another live note: not ours to move
  const tiedElsewhere = (await sql`
    select 1 from delivery_pallets dp join deliveries d on d.id = dp.delivery_id and d.plant_id = ${plantId} where dp.wo_id = ${scanned.id} and dp.plant_id = ${plantId} and d.status <> 'cancelled' limit 1
  `).length > 0;
  if (tiedElsewhere) return { kind: "none" };
  const rows = await sql<{ delivery_id: string; wo_id: string; wo_no: string; qty: number; loaded: boolean }>`
    select dp.delivery_id, dp.wo_id, dp.wo_no, dp.qty,
           exists (select 1 from pallet_loads pl where pl.day = ${day}::date and pl.wo_id = dp.wo_id and pl.device_id = ${deviceId}) as loaded
    from delivery_pallets dp
    join deliveries d on d.id = dp.delivery_id
    join truck_assignments a on a.delivery_id = d.id and a.day = ${day}::date and a.device_id = ${deviceId}
    where dp.plant_id = ${plantId} and dp.order_id = ${scanned.order_id} and d.status = 'issued' and d.pod_name = ''
    order by dp.wo_no
    for update of dp
  `;
  const tied: TiedPallet[] = rows.map((r) => ({ deliveryId: r.delivery_id, woId: r.wo_id, woNo: r.wo_no, qty: Number(r.qty), loaded: r.loaded === true }));
  const pick: SwapPick = pickSwap({ woId: scanned.id, qty }, tied);
  if (pick.kind !== "swap") return pick;
  const { from } = pick;
  await sql`
    update delivery_pallets set wo_id = ${scanned.id}, wo_no = ${scanned.wo_no}
    where delivery_id = ${from.deliveryId} and wo_id = ${from.woId}
  `;
  // the shadow claim follows the pallet: the old one is released, the note claims the new one (switch off = nothing to do)
  await sql`
    update pallet_reservations set released_at = now(), released_by = ${by}, release_reason = 'הוחלף בהעמסה במשטח עם אותו תוכן'
    where plant_id = ${plantId} and kind = 'note' and delivery_id = ${from.deliveryId} and pallet_id = ${from.woId} and released_at is null
  `;
  const { claimPalletsAfter } = await import("@/lib/mes/pallet-reserve.server");
  await claimPalletsAfter(sql, plantId, { kind: "note", deliveryId: from.deliveryId }, by);
  return { kind: "swap", fromWoNo: from.woNo, deliveryId: from.deliveryId };
}
