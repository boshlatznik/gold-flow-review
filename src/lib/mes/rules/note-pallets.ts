/**
 * How many physical pallets a note holds, for dispatch (the owner 15.12.2026, M00478 לקוח ה: 8 lines on pallets 1, 2 and 3 were planned as 8 pallets;
 * "זה באג, כי המשטחים אוחדו"; CTO END196: option a). The owner's rule of 5.11 (rules/delivery-pack.ts): two lines on "משטח מספר 1" are one
 * pallet. The printed note and the Hashavshevet file already count this way (physicalPallets); the plan, the dispatch screen, the bot's day and the
 * driver app counted lines. This is the one rule for all of them.
 * A note with no typed pallet number on any line: null — the caller keeps its own count, exactly as before.
 */
import { physicalPallets } from "./packing-list";

export type NotePalletLine = { pallets: number; palletNo: string };

export function notePhysicalPallets(lines: NotePalletLine[]): number | null {
  if (!lines.some((l) => (l.palletNo ?? "").trim())) return null;
  return physicalPallets(lines.map((l) => ({ pallets: Number(l.pallets) || 0, palletNo: l.palletNo ?? "", packByLine: false, palletRows: [] })));
}
