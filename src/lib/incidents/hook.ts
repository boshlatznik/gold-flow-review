/**
 * The one line a failure point calls (the owner 10.12.2026): `await incident({...})`. It loads the incident pipeline only when something
 * failed (no top-level import of a *.server module, so any server file may import this without pulling the pipeline into every
 * function), and it never throws: the caller's own behaviour stays exactly as it was. See incidents.server.ts for what happens next.
 */
import type { Sql } from "@/lib/db";
import type { IncidentInput, Reported } from "./incidents.server";

/** `sql`: the caller's transaction, when it runs inside one (a second connection would wait for it: PGlite has one) */
export async function incident(input: IncidentInput, opts: { sql?: Sql } = {}): Promise<Reported | null> {
  try {
    return await (await import("@/lib/incidents/incidents.server")).reportIncident(input, opts);
  } catch {
    return null;
  }
}

/** the problem is gone (a later run worked): resolve the open incident of this key */
export async function incidentClear(plantId: string | null, key: string, why: string): Promise<void> {
  try {
    const [{ clearIncident }, { getSql }] = await Promise.all([import("@/lib/incidents/incidents.server"), import("@/lib/db")]);
    await clearIncident(await getSql(), plantId, key, new Date(), why);
  } catch {
    // nothing to clear, or the database is down: the incident stays open until someone resolves it
  }
}
