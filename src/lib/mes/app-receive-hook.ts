/**
 * Socket (registry.ts): the one app's receive.scan → the purchasing module's receipt (docs/specs/one-app-bridge.md §5.3).
 * Module off = refused before anything of the module loads.
 */
import { MesError, type Member } from "@/lib/mes/api/core";
import { moduleActive } from "@/lib/platform/module-registry";

export type AppReceive = { poNumber: number; supplierKey: string; pallets: { lineId: number; qty: number; label: string; lot: string }[]; noteNumber: string; photo: string; note: string };

export async function appReceive(member: Member, data: AppReceive): Promise<{ id: string; number: string; warn: string[] }> {
  if (!moduleActive(member, "purchasing")) throw new MesError("מודול רכש לא פעיל במפעל");
  const { receiveForApp } = await import("@/modules/purchasing/server/receive-scan.server");
  return receiveForApp(member, data);
}
