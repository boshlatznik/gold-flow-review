/**
 * Site login from the attendance clock (the owner 14.12.2026; rules: lib/mes/rules/login-gate.ts; migration 0374).
 * - the two commands: setLoginPermission (an entry punch grants, an exit punch revokes; a manager by hand, with a reason).
 * - assertLoginGate: every server call of a gated member (auth middleware). No extra query for a member who is allowed or not gated:
 *   the flag comes with the member row (the 30-second cache). Only a "kept" computer reads its one row.
 * - Signing in is never refused: a session with no permission opens only the punch screens ("notIn"), so a worker can still sign in on the
 *   phone to punch or to register the phone (/punch/enroll), and a computer shows "לא החתמת כניסה" with what to do.
 * - keepSession: "להישאר מחובר בשם <שם>" on a computer asked after a revoke.
 * Nothing here signs anyone out and nothing runs on a timer.
 */
import type { Sql } from "@/lib/db";
import { getSql } from "@/lib/db";
import { MesError, loadMember, memberOf, requireRole, type Member } from "@/lib/mes/api/core";
import { hasRole } from "@/lib/mes/rules/roles";
import { moduleActive } from "@/lib/platform/module-registry";
import { gateApplies, gateMessage, gateState, type GateSession, type GateState } from "@/lib/mes/rules/login-gate";

const newId = () => crypto.randomUUID();

/** the rules' view of a member */
export function gateMember(m: Member) {
  return { role: m.role, roles: m.roles, trial: m.trial, partnerId: m.partnerId, clockPunch: m.clockPunch, attendance: moduleActive(m, "attendance"), clockGate: m.clockGate };
}

/** a gated computer that answered "stay": when ("" = never) */
async function keptAt(sql: Sql, plantId: string, sessionId: string): Promise<string> {
  if (!sessionId) return "";
  const r = await sql<{ kept_at: string | Date }>`select kept_at from login_kept_sessions where session_id = ${sessionId} and plant_id = ${plantId}`;
  return r[0] ? new Date(r[0].kept_at).toISOString() : "";
}

/** this session's state; a member who is not "ok" in the 30-second cache is read again, so a punch a moment ago counts at once */
export async function loginGateState(userId: string, session: GateSession | null, cached?: Member | null): Promise<{ state: GateState; member: Member | null }> {
  let member = cached ?? (await memberOf(userId));
  if (!member || !gateApplies(gateMember(member))) return { state: "ok", member };
  const sql = await getSql();
  const kept = await keptAt(sql, member.plantId, session?.id ?? "");
  let state = gateState(gateMember(member), session, kept);
  if (state !== "ok") {
    member = await loadMember(userId);
    state = member ? gateState(gateMember(member), session, kept) : "ok";
  }
  return { state, member };
}

/** a gated server call: refused with "LoginGate:<state>:<name>" (the browser shows the question or the not-clocked-in screen) */
export async function assertLoginGate(userId: string, session: GateSession | null, cached?: Member | null): Promise<void> {
  const { state, member } = await loginGateState(userId, session, cached);
  if (state !== "ok") throw new MesError(gateMessage(state, member?.displayName ?? ""));
}

export type PermissionSource = "punch" | "manager";

/** the two commands. Writes the flag, when it changed, and one log row. Runs whether or not the plant's switch is on, so turning it on starts true */
export async function setLoginPermission(
  sql: Sql,
  input: { plantId: string; userId: string; allowed: boolean; source: PermissionSource; byUser: string; byName: string; reason?: string },
): Promise<void> {
  const r = await sql<{ user_id: string }>`
    update members set login_allowed = ${input.allowed}, login_changed_at = now()
    where user_id = ${input.userId} and plant_id = ${input.plantId}
    returning user_id
  `;
  if (!r[0]) throw new MesError("העובד לא נמצא במפעל");
  await sql`
    insert into login_permission_log (id, plant_id, user_id, action, source, by_user, by_name, reason)
    values (${newId()}, ${input.plantId}, ${input.userId}, ${input.allowed ? "grant" : "revoke"}, ${input.source}, ${input.byUser}, ${input.byName.slice(0, 120)}, ${(input.reason ?? "").slice(0, 300)})
  `;
}

/** by hand (the worker card): owner or administration; a reason is required. Not on yourself unless you are the owner (like punch fixes) */
export async function managerSetPermission(sql: Sql, m: Member, input: { userId: string; allowed: boolean; reason: string }): Promise<void> {
  requireRole(m, "admin");
  const reason = input.reason.trim();
  if (reason.length < 2) throw new MesError("חובה לכתוב סיבה");
  if (input.userId === m.userId && !hasRole(m, "owner")) throw new MesError("את ההרשאה שלך פותח או סוגר הבעלים");
  await setLoginPermission(sql, { plantId: m.plantId, userId: input.userId, allowed: input.allowed, source: "manager", byUser: m.userId, byName: m.displayName, reason });
}

/** "פטור מהחתמת שעון": the owner only */
export async function setClockExempt(sql: Sql, m: Member, input: { userId: string; exempt: boolean }): Promise<void> {
  requireRole(m, "owner");
  const r = await sql<{ user_id: string }>`update members set clock_exempt = ${input.exempt} where user_id = ${input.userId} and plant_id = ${m.plantId} returning user_id`;
  if (!r[0]) throw new MesError("העובד לא נמצא במפעל");
  await sql`
    insert into login_permission_log (id, plant_id, user_id, action, source, by_user, by_name)
    values (${newId()}, ${m.plantId}, ${input.userId}, ${input.exempt ? "exempt" : "not_exempt"}, 'manager', ${m.userId}, ${m.displayName.slice(0, 120)})
  `;
}

/** the plant's switch: the owner only */
export async function setLoginNeedsPunch(sql: Sql, m: Member, on: boolean): Promise<void> {
  requireRole(m, "owner");
  await sql`
    insert into attendance_settings (plant_id, login_needs_punch, updated_by, updated_at) values (${m.plantId}, ${on}, ${m.userId}, now())
    on conflict (plant_id) do update set login_needs_punch = excluded.login_needs_punch, updated_by = excluded.updated_by, updated_at = now()
  `;
  await sql`
    insert into login_permission_log (id, plant_id, user_id, action, source, by_user, by_name)
    values (${newId()}, ${m.plantId}, ${m.userId}, ${on ? "switch_on" : "switch_off"}, 'manager', ${m.userId}, ${m.displayName.slice(0, 120)})
  `;
}

export type GateRow = { userId: string; name: string; source: "goldflow" | "lumen"; exempt: boolean; owner: boolean; allowed: boolean; changedAt: string };
export type GateView = { on: boolean; rows: GateRow[] };

/** the switch's card: every member of the plant who is not a supplier's user, whether the gate applies, and whether they may sign in now */
export async function loginGateView(sql: Sql, plantId: string): Promise<GateView> {
  const on = Boolean((await sql<{ login_needs_punch: boolean | null }>`select login_needs_punch from attendance_settings where plant_id = ${plantId}`)[0]?.login_needs_punch);
  const rows = await sql<{ user_id: string; display_name: string; punch_source: string | null; clock_exempt: boolean | null; role: string; roles: string; login_allowed: boolean | null; login_changed_at: string | Date | null }>`
    select user_id, display_name, punch_source, clock_exempt, role, roles, login_allowed, login_changed_at
    from members where plant_id = ${plantId} and (partner_id is null or partner_id = '')
    order by display_name
  `;
  return {
    on,
    rows: rows.map((r) => ({
      userId: r.user_id,
      name: r.display_name,
      source: r.punch_source === "goldflow" ? "goldflow" : "lumen",
      exempt: Boolean(r.clock_exempt),
      owner: r.role === "manager" && String(r.roles ?? "").split(",").map((x) => x.trim()).includes("owner"),
      allowed: Boolean(r.login_allowed),
      changedAt: r.login_changed_at ? new Date(r.login_changed_at).toISOString() : "",
    })),
  };
}

/** "להישאר מחובר": only for this session, only while it is the "revoked" one asking */
export async function keepSession(sql: Sql, userId: string, session: GateSession, ip: string): Promise<void> {
  const { state, member } = await loginGateState(userId, session);
  if (state === "ok") return;
  if (state !== "revoked" || !member) throw new MesError(gateMessage(state, member?.displayName ?? ""));
  await sql`
    insert into login_kept_sessions (session_id, plant_id, user_id, kept_at, ip) values (${session.id}, ${member.plantId}, ${userId}, now(), ${ip.slice(0, 60)})
    on conflict (session_id) do update set kept_at = now(), ip = excluded.ip
  `;
}
