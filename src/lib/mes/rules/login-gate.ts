/**
 * Site login from the attendance clock (the owner 14.12.2026, the plan he approved): one flag per worker, "מורשה להתחבר". An entry punch grants
 * it, an exit punch revokes it, a manager can do either by hand. No timer and no periodic check anywhere: the flag is read with the
 * member on every server call (the same row, the same 30-second cache), and the browser learns of a revoke from its next call.
 * A revoke does not sign anyone out: a computer still signed in as that worker asks "להישאר מחובר בשם <שם>?" (the owner's window) and
 * signs out after 5 minutes with no answer. Pure, no imports, so node's own test runner reads it.
 */

/** what a member row carries for the gate (core.ts loadMember) */
export type ClockGate = {
  /** the plant's switch "כניסה לאתר רק עם הרשאה מהשעון" (attendance_settings.login_needs_punch) */
  on: boolean;
  /** members.login_allowed: granted by the last command */
  allowed: boolean;
  /** members.login_changed_at (ISO), "" = never */
  changedAt: string;
  /** members.clock_exempt: "פטור מהחתמת שעון" */
  exempt: boolean;
};

/** a session as the server sees it: its id and when it was opened */
export type GateSession = { id: string; createdAt: string };

/** "ok": works as always · "revoked": signed in before a revoke, asks "להישאר מחובר?" · "notIn": signed in with no permission (the phone's
 *  clock-QR sign-in on the way to the entry press, or a password sign-in before it): only the punch screens open */
export type GateState = "ok" | "revoked" | "notIn";

export type GateMember = {
  role: string;
  roles: readonly string[];
  trial?: unknown;
  partnerId?: string;
  /** punches on the GOLD FLOW clock (punch_source = 'goldflow'). A worker still on Adkanit's clock sends no commands, so is never gated */
  clockPunch?: boolean;
  /** the attendance module is active in the plant */
  attendance: boolean;
  clockGate?: ClockGate | null;
};

/** does the gate apply to this member at all: the switch is on, they punch on GOLD FLOW, and they are not an owner / exempt / supplier / trial */
export function gateApplies(m: GateMember): boolean {
  const g = m.clockGate;
  if (!g || !g.on || !m.attendance || !m.clockPunch) return false;
  if (g.exempt || m.trial || m.partnerId) return false;
  if (m.role === "manager" && m.roles.includes("owner")) return false;
  return true;
}

/**
 * This session's state. keptAt = when this session answered "להישאר מחובר" ("" = never): it counts only for the revoke it answered, so a
 * later revoke (a newer changedAt) asks again.
 */
export function gateState(m: GateMember, session: GateSession | null, keptAt = ""): GateState {
  if (!gateApplies(m)) return "ok";
  const g = m.clockGate as ClockGate;
  if (g.allowed) return "ok";
  const changed = g.changedAt ? Date.parse(g.changedAt) : Number.NEGATIVE_INFINITY;
  if (keptAt && Date.parse(keptAt) >= changed) return "ok";
  const opened = session?.createdAt ? Date.parse(session.createdAt) : Number.NaN;
  // signed in after the last revoke (or never granted): there was no permission to keep
  if (!Number.isFinite(changed) || (Number.isFinite(opened) && opened > changed)) return "notIn";
  return "revoked";
}

/** the error a gated server call throws; the browser reads the state and the name from it (start.ts → "gf-login-gate") */
export const GATE_PREFIX = "LoginGate:";
export function gateMessage(state: Exclude<GateState, "ok">, name: string): string {
  return `${GATE_PREFIX}${state}:${name.replace(/\s+/g, " ").trim().slice(0, 80)}`;
}
export function readGateMessage(error: unknown): { state: Exclude<GateState, "ok">; name: string } | null {
  const msg = error instanceof Error ? error.message : typeof error === "string" ? error : error && typeof error === "object" ? String((error as { message?: unknown }).message ?? "") : "";
  if (!msg.startsWith(GATE_PREFIX)) return null;
  const rest = msg.slice(GATE_PREFIX.length);
  const i = rest.indexOf(":");
  const state = i < 0 ? rest : rest.slice(0, i);
  if (state !== "revoked" && state !== "notIn") return null;
  return { state, name: i < 0 ? "" : rest.slice(i + 1) };
}

/** screens a "notIn" session may open: the punch and the phone's enrolment */
export function notInPath(path: string): boolean {
  return /^\/punch(\/|$)/.test(path);
}
