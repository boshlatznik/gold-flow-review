/**
 * The core's socket to site login from the clock (attendance module, the owner 14.12.2026; rules/login-gate.ts). The session middleware and
 * bootstrap call it on every server call: it reads the member (the same 30-second cache), and loads the module only when the attendance
 * module is on in the plant and its switch "כניסה לאתר רק עם הרשאה מהשעון" is on. Otherwise nothing is loaded and nothing is asked.
 */
import type { Member } from "@/lib/mes/api/core";
import type { GateSession, GateState } from "@/lib/mes/rules/login-gate";
import { moduleActive } from "@/lib/platform/module-registry";

const armed = (m: Member | null): m is Member => !!m && moduleActive(m, "attendance") && !!m.clockGate?.on;

/** a gated server call: refused with "LoginGate:<state>:<name>" (the browser shows the question or the not-clocked-in screen) */
export async function assertLoginGate(userId: string, session: GateSession | null): Promise<void> {
  const { memberOf } = await import("@/lib/mes/api/core");
  const member = await memberOf(userId);
  if (!armed(member)) return;
  await (await import("@/modules/attendance/server/login-gate.server")).assertLoginGate(userId, session, member);
}

/** this session's state for the profile (bootstrap) */
export async function loginGateState(userId: string, session: GateSession | null, cached: Member | null): Promise<{ state: GateState; member: Member | null }> {
  if (!armed(cached)) return { state: "ok", member: cached };
  return (await import("@/modules/attendance/server/login-gate.server")).loginGateState(userId, session, cached);
}
