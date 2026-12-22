/**
 * Where the next label goes on an A4 label sheet, as this page last saw it (release-1209 review of #475). The station loads its printers
 * once; after a print the server moves printers.sheet_next (setSheetNext), but the station's list still holds the old value, so the next
 * pallet's labels started on cells already printed and peeled. Every print in this page remembers the server's answer here, and the next
 * dialog starts from it.
 */
const seen = new Map<string, number>();

export function sheetStart(printer: { id: string; next?: number | null } | null | undefined): number {
  if (!printer) return 1;
  return seen.get(printer.id) ?? printer.next ?? 1;
}

export function rememberSheetNext(printerId: string, next: number): void {
  if (printerId && Number.isFinite(next) && next >= 1) seen.set(printerId, Math.round(next));
}
