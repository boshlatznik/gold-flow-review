/**
 * DISPATCH-V2, decision 6 (the owner 1.12 via the CTO): a note already issued in the office, loaded by scan. When the scanned pallet is not
 * the one tied to the note, a tied pallet of the same WO with the same content that is not on the truck yet is swapped for it by
 * itself, while the note is unsigned. A different content changes the line quantity, and so what Hashavshevet gets: nothing is
 * changed, and a person decides (cancel and re-issue).
 */
export type TiedPallet = { deliveryId: string; woId: string; woNo: string; qty: number; loaded: boolean };

export type SwapPick = { kind: "swap"; from: TiedPallet } | { kind: "different"; deliveryId: string } | { kind: "none" };

/** scanned: the pallet that went on the truck. tied: the pallets of the same WO tied to unsigned notes on this truck and day */
export function pickSwap(scanned: { woId: string; qty: number }, tied: TiedPallet[]): SwapPick {
  if (!tied.length || tied.some((t) => t.woId === scanned.woId)) return { kind: "none" };
  const open = tied.filter((t) => !t.loaded);
  if (!open.length) return { kind: "none" };
  const same = open.find((t) => t.qty === scanned.qty);
  return same ? { kind: "swap", from: same } : { kind: "different", deliveryId: open[0]!.deliveryId };
}
