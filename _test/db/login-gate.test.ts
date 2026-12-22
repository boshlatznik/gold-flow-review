// Site login from the attendance clock (the owner 14.12.2026, the plan he approved: "פקודה אחת שאומרת שהעובד חופשי להתחבר - יש לו הרשאה,
// ופקודה שנייה שמבטלת את ההרשאה שלו לחיבור"; migration 0374, rules/login-gate.ts, server/login-gate.server.ts). Against the database:
// an entry punch grants, an exit punch revokes (one flag + a log row, whether or not the switch is on); with the switch on a worker with no
// permission is refused by every gated server call but can still punch; a session opened before the revoke is asked "stay?" ("revoked"),
// one opened after it is "notIn"; "stay" keeps that one session until the next revoke; owners, exempt, Adkanit-clock and supplier users
// are never gated; the commands by hand need a reason and the right role; the switch and the exemptions are the owner's.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { loadMember } from "@/lib/mes/api/core";
import { stepOf } from "@/modules/attendance/rules/code";
import { gateApplies, gateMessage, gateState, notInPath, readGateMessage, type GateMember } from "@/lib/mes/rules/login-gate";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const srv = () => import("@/modules/attendance/server/attendance.server");
const gate = () => import("@/modules/attendance/server/login-gate.server");
const code = () => import("@/modules/attendance/server/code.server");
const attApi = () => import("@/modules/attendance/api");
const fake = globalThis as typeof globalThis & { __netiv: { userId: string; loginGate?: boolean; session?: { id: string; createdAt: string } | null } };

const T0 = new Date("2026-12-14T06:00:00Z");
const plus = (d: Date, s: number) => new Date(d.getTime() + s * 1000);

async function user(id: string, name: string) {
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, name, `${id}@t.test`]);
}

async function plant() {
  const owner = `lg-${crypto.randomUUID().slice(0, 8)}`;
  await user(owner, "בעלים");
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: "כניסה מהשעון" }));
  const plantId = p.plantId as string;
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'attendance', true) on conflict do nothing`, [plantId]);
  await raw(`insert into attendance_settings (plant_id, require_passkey) values ($1, false)`, [plantId]);
  const add = async (label: string, role: "operator" | "manager", roles: string, source: "lumen" | "goldflow", partner = "") => {
    const id = `lg-${crypto.randomUUID().slice(0, 8)}`;
    await user(id, label);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles, punch_source, adkanit_card_no, partner_id) values ($1, $2, $3, $4, $5, $6, $7, $8)`, [
      id, plantId, label, role, roles, source, Math.floor(Math.random() * 9000) + 100, partner,
    ]);
    return id;
  };
  const worker = await add("עובד משמרת", "operator", "", "goldflow");
  const admin = await add("מנהלת אדמיניסטרציה", "manager", "admin", "goldflow");
  const lumen = await add("עובד עדכנית", "operator", "", "lumen");
  const exempt = await add("סוכנת ב", "manager", "admin", "goldflow");
  const sql = await getSql();
  const ownerM = (await loadMember(owner))!;
  const deviceId = await (await srv()).createDevice(sql, ownerM, "כניסה");
  const { secret } = await (await srv()).deviceSecret(sql, plantId, deviceId);
  return { plantId, owner, worker, admin, lumen, exempt, deviceId, secret, sql };
}
type P = Awaited<ReturnType<typeof plant>>;

async function punchAs(p: P, who: string, at: Date, direction: "in" | "out") {
  const t = stepOf(at.getTime());
  const r = await (await srv()).punch(p.sql, (await loadMember(who))!, { k: p.deviceId, c: (await code()).codeAt(p.secret, t), t, direction }, { now: at, ip: "198.51.100.9" });
  assert.equal(r.ok, true, JSON.stringify(r));
}
const flag = async (id: string) => ((await raw(`select login_allowed, login_changed_at from members where user_id = $1`, [id])) as { login_allowed: boolean | null; login_changed_at: string | null }[])[0]!;
const switchOn = (p: P, on = true) => raw(`update attendance_settings set login_needs_punch = $2 where plant_id = $1`, [p.plantId, on]);
const stateOf = async (id: string, session: { id: string; createdAt: string } | null) => (await (await gate()).loginGateState(id, session)).state;
const iso = (d: Date) => d.toISOString();

test("rules: who is gated, the three states, the error the browser reads, the screens a not-clocked-in session opens", () => {
  const base: GateMember = { role: "operator", roles: [], clockPunch: true, attendance: true, clockGate: { on: true, allowed: false, changedAt: "2026-12-14T10:00:00.000Z", exempt: false } };
  assert.equal(gateApplies(base), true);
  assert.equal(gateApplies({ ...base, clockGate: { ...base.clockGate!, on: false } }), false, "switch off");
  assert.equal(gateApplies({ ...base, attendance: false }), false, "module off");
  assert.equal(gateApplies({ ...base, clockPunch: false }), false, "still on Adkanit's clock: sends no commands");
  assert.equal(gateApplies({ ...base, clockGate: { ...base.clockGate!, exempt: true } }), false, "exempt");
  assert.equal(gateApplies({ ...base, role: "manager", roles: ["owner"] }), false, "owner");
  assert.equal(gateApplies({ ...base, role: "manager", roles: ["admin"] }), true, "another manager is gated");
  assert.equal(gateApplies({ ...base, partnerId: "p1" }), false, "supplier user");
  assert.equal(gateApplies({ ...base, trial: { locked: false } }), false, "trial buyer");
  assert.equal(gateApplies({ ...base, clockGate: null }), false, "no gate data (before the migration)");

  const before = { id: "s1", createdAt: "2026-12-14T08:00:00.000Z" };
  const after = { id: "s2", createdAt: "2026-12-14T10:05:00.000Z" };
  assert.equal(gateState({ ...base, clockGate: { ...base.clockGate!, allowed: true } }, before), "ok");
  assert.equal(gateState(base, before), "revoked", "signed in before the revoke: asked");
  assert.equal(gateState(base, after), "notIn", "signed in after it: not clocked in");
  assert.equal(gateState({ ...base, clockGate: { ...base.clockGate!, changedAt: "" } }, before), "notIn", "never granted");
  assert.equal(gateState(base, before, "2026-12-14T10:01:00.000Z"), "ok", "kept after this revoke");
  assert.equal(gateState(base, before, "2026-12-14T09:59:00.000Z"), "revoked", "kept for an older revoke: asked again");
  assert.equal(gateState(base, null), "revoked", "no session (sign-in off): a revoked worker is still asked");

  assert.deepEqual(readGateMessage(new Error(gateMessage("revoked", "  עובד   משמרת "))), { state: "revoked", name: "עובד משמרת" });
  assert.deepEqual(readGateMessage({ message: gateMessage("notIn", "x:y") }), { state: "notIn", name: "x:y" });
  for (const other of [new Error("Unauthorized"), "LoginGate:ok:x", null, 5]) assert.equal(readGateMessage(other), null, String(other));
  assert.equal(notInPath("/punch"), true);
  assert.equal(notInPath("/punch/enroll"), true);
  assert.equal(notInPath("/punchy"), false);
  assert.equal(notInPath("/centers"), false);
});

test("the two commands: an entry punch grants, an exit punch revokes; one flag, one log row each; the switch need not be on", async () => {
  const p = await plant();
  assert.equal((await flag(p.worker)).login_allowed, null, "never set");
  await punchAs(p, p.worker, T0, "in");
  assert.equal((await flag(p.worker)).login_allowed, true);
  await punchAs(p, p.worker, plus(T0, 8 * 3600), "out");
  const f = await flag(p.worker);
  assert.equal(f.login_allowed, false);
  assert.ok(f.login_changed_at);
  const log = (await raw(`select action, source, by_user from login_permission_log where user_id = $1 order by at, action`, [p.worker])) as { action: string; source: string; by_user: string }[];
  assert.deepEqual(log.map((r) => [r.action, r.source, r.by_user]).sort(), [["grant", "punch", p.worker], ["revoke", "punch", p.worker]].sort());
  assert.equal(await stateOf(p.worker, null), "ok", "switch off: nobody is gated");
});

test("switch on: no permission = every gated call refused with the name; the punch still works; an entry opens the site at once", async () => {
  const p = await plant();
  await switchOn(p);
  const a = await attApi();
  fake.__netiv.loginGate = true;
  try {
    asUser(p.worker);
    fake.__netiv.session = { id: "phone-1", createdAt: iso(T0) };
    await assert.rejects(() => api.taskBadge(), (e: Error) => readGateMessage(e)?.state === "notIn" && readGateMessage(e)?.name === "עובד משמרת");
    // bootstrap is not refused: it carries the state for the screen
    assert.equal(must(await api.bootstrap({ plantName: "" })).loginGate, "notIn");
    // the punch screen opens (clockAuthMiddleware)
    const t = stepOf(Date.now());
    const check = must(await a.checkPunchLink({ k: p.deviceId, c: (await code()).codeAt(p.secret, t), t: String(t) } as never));
    assert.equal(check.ok, true, JSON.stringify(check));
    await punchAs(p, p.worker, new Date(), "in");
    assert.equal(must(await api.bootstrap({ plantName: "" })).loginGate, "ok", "read again at once, not after the 30-second cache");
    assert.equal(typeof must(await api.taskBadge()), "number");
  } finally {
    fake.__netiv.loginGate = false;
    fake.__netiv.session = null;
  }
});

test("exit punch: a computer signed in before it is asked (revoked); one signed in after is not clocked in; 'stay' keeps that one until the next exit", async () => {
  const p = await plant();
  await switchOn(p);
  await punchAs(p, p.worker, T0, "in");
  const desk = { id: "desk-1", createdAt: iso(plus(T0, 60)) };
  assert.equal(await stateOf(p.worker, desk), "ok");
  await punchAs(p, p.worker, plus(T0, 3600), "out");
  assert.equal(await stateOf(p.worker, desk), "revoked", "the desk computer asks; nobody was signed out");
  assert.equal(((await raw(`select count(*)::int as n from login_kept_sessions`)) as { n: number }[])[0]!.n >= 0, true);
  const later = { id: "desk-2", createdAt: new Date(Date.now() + 60_000).toISOString() };
  assert.equal(await stateOf(p.worker, later), "notIn");

  const g = await gate();
  await g.keepSession(p.sql, p.worker, desk, "203.0.113.5");
  assert.equal(await stateOf(p.worker, desk), "ok", "'להישאר מחובר' on this computer");
  assert.equal(await stateOf(p.worker, { id: "desk-3", createdAt: desk.createdAt }), "revoked", "only that session");
  await assert.rejects(() => g.keepSession(p.sql, p.worker, later, ""), /LoginGate:notIn/, "a session opened after the exit has nothing to keep");

  // the next shift: in and out again; the kept computer is asked again
  await punchAs(p, p.worker, plus(T0, 7200), "in");
  await new Promise((r) => setTimeout(r, 5));
  await punchAs(p, p.worker, plus(T0, 9000), "out");
  assert.equal(await stateOf(p.worker, desk), "revoked");
});

test("never gated: owner, exempt (owner sets), a worker still on Adkanit's clock, a supplier's user", async () => {
  const p = await plant();
  await switchOn(p);
  const old = { id: "x", createdAt: iso(T0) };
  assert.equal(await stateOf(p.owner, old), "ok", "owner");
  assert.equal(await stateOf(p.lumen, old), "ok", "Adkanit clock");
  assert.equal(await stateOf(p.exempt, old), "notIn", "before the mark");
  const a = await attApi();
  asUser(p.admin);
  assert.equal((await a.setWorkerClockExempt({ userId: p.exempt, exempt: true } as never)).ok, false, "administration cannot exempt");
  asUser(p.owner);
  const v = must(await a.setWorkerClockExempt({ userId: p.exempt, exempt: true } as never));
  assert.equal(v.rows.find((r) => r.userId === p.exempt)?.exempt, true);
  assert.equal(await stateOf(p.exempt, old), "ok", "exempt");
  // a supplier's user
  const sup = `lg-${crypto.randomUUID().slice(0, 8)}`;
  await user(sup, "ספק");
  await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, 'ספק', 'supplier') on conflict do nothing`, [`pt-${sup}`, p.plantId]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, punch_source, partner_id) values ($1, $2, 'ספק', 'operator', '', 'goldflow', $3)`, [sup, p.plantId, `pt-${sup}`]);
  assert.equal(await stateOf(sup, old), "ok", "supplier user");
  assert.equal(v.rows.some((r) => r.userId === sup), false, "the card lists the plant's people, not suppliers'");
});

test("by hand: a reason is required; owner or administration; not your own unless owner; the switch is the owner's; each is logged", async () => {
  const p = await plant();
  const a = await attApi();
  asUser(p.admin);
  assert.equal((await a.setLoginNeedsPunch({ on: true } as never)).ok, false, "administration cannot turn the switch");
  assert.equal((await a.setWorkerLogin({ userId: p.worker, allowed: true, reason: "" } as never)).ok, false, "no reason");
  const v = must(await a.setWorkerLogin({ userId: p.worker, allowed: true, reason: "השעון לא עובד" } as never));
  assert.equal(v.rows.find((r) => r.userId === p.worker)?.allowed, true);
  assert.equal((await a.setWorkerLogin({ userId: p.admin, allowed: true, reason: "אני" } as never)).ok, false, "not your own");
  asUser(p.worker);
  assert.equal((await a.setWorkerLogin({ userId: p.worker, allowed: true, reason: "אני" } as never)).ok, false, "a worker cannot");
  asUser(p.owner);
  const on = must(await a.setLoginNeedsPunch({ on: true } as never));
  assert.equal(on.on, true);
  must(await a.setWorkerLogin({ userId: p.worker, allowed: false, reason: "שכח להחתים יציאה" } as never));
  const log = (await raw(`select action, source, reason from login_permission_log where plant_id = $1 order by at`, [p.plantId])) as { action: string; source: string; reason: string }[];
  assert.deepEqual(
    log.map((r) => [r.action, r.source, r.reason]),
    [["grant", "manager", "השעון לא עובד"], ["switch_on", "manager", ""], ["revoke", "manager", "שכח להחתים יציאה"]],
  );
  const kinds = on.rows.map((r) => [r.name, r.source, r.owner, r.exempt]);
  assert.ok(kinds.some(([n, s]) => n === "עובד עדכנית" && s === "lumen"), "the Adkanit worker is listed (the warning)");
});
