/**
 * GOLD FLOW Server, the Lumen bridge (module `lumen` in the role "attendance", the owner 15.12.2026): POST /api/server/lumen-punches. The token
 * already passed serverMayCall (a plant computer with the `lumen` module); here only its own plant, and only while the plant's attendance
 * module is on. The rules and the write are in the attendance module (server/lumen.server.ts), loaded only now that the module is on.
 */
import { plantHasModule } from "@/lib/mes/api/core";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });

export async function handleServerLumen(claims: { pid: string; kind: string }, input: unknown, now: Date): Promise<Response> {
  if (claims.kind !== "plant" || !claims.pid) return json({ ok: false, error: "forbidden" }, 403);
  if (!(await plantHasModule(claims.pid, "attendance"))) return json({ ok: false, error: "attendance module off" }, 409);
  const { cleanLumenBody, lumenPunches } = await import("@/modules/attendance/server/lumen.server");
  const punches = cleanLumenBody(input);
  if (!punches) return json({ ok: false, error: "punches: a list of up to 1000 {user, at, dir}" }, 400);
  return json(await lumenPunches(claims.pid, punches, now));
}
