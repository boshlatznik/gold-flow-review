// Phone registration with no sign-in for a worker who only punches (the owner 16.12.2026: "משתמש שאין לו כניסה והרשאה למכונות לאחר סריקת
// הברקוד יגיע לרישום הטלפון מיידית. אין מסך נוסף"), against the database: the manager's one-time link alone registers the phone of a
// GOLD FLOW clock worker with no machine / role / grant, through the public server functions; a worker with a machine, a manager, a used
// link, another plant's or a made-up link get no registration without signing in. No real names or numbers.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { loadMember } from "@/lib/mes/api/core";
import { registration, softKey } from "./webauthn-soft.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const keys = () => import("@/modules/attendance/server/passkey.server");
const attApi = () => import("@/modules/attendance/api");
// the server functions take the site's address from the request; with none (a test) it is the live site
const RP = { origin: "https://gold-mes.vercel.app", rpID: "gold-mes.vercel.app" };

async function user(id: string, name: string) {
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, name, `${id}@t.test`]);
}

async function plant(name: string) {
  const owner = `ge-${crypto.randomUUID().slice(0, 8)}`;
  await user(owner, "בעלים");
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: name })).plantId as string;
  await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'attendance', true) on conflict do nothing`, [plantId]);
  const add = async (label: string, role: "operator" | "manager", roles: string) => {
    const id = `ge-${crypto.randomUUID().slice(0, 8)}`;
    await user(id, label);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles, punch_source) values ($1, $2, $3, $4, $5, 'goldflow')`, [id, plantId, label, role, roles]);
    return id;
  };
  const clockOnly = await add("עובד שעון", "operator", "");
  const onMachine = await add("עובד מכונה", "operator", "");
  const admin = await add("מנהלת", "manager", "admin");
  const machine = crypto.randomUUID();
  await raw(`insert into machines (id, plant_id, name, center_id, active) values ($1, $2, 'מכונה', 'print', true)`, [machine, plantId]);
  await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [onMachine, machine]);
  return { plantId, owner, clockOnly, onMachine, admin, sql: await getSql() };
}

async function linkFor(p: Awaited<ReturnType<typeof plant>>, who: string) {
  return (await (await keys()).createEnrollLink(p.sql, (await loadMember(p.owner))!, who, new Date())).token;
}

test("a worker who only punches registers the phone from the link alone, with no sign-in", async () => {
  const p = await plant("רישום בלי כניסה");
  const a = await attApi();
  asUser(null as never);
  const token = await linkFor(p, p.clockOnly);
  assert.deepEqual(must(await a.phoneEnrollGuestCheck({ token } as never)), { ok: true, name: "עובד שעון" });
  const start = must(await a.phoneEnrollGuestStart({ token } as never));
  assert.ok(start.ok, JSON.stringify(start));
  const key = softKey();
  const response = registration(key, { challenge: start.ok ? JSON.parse(start.options).challenge : "", ...RP });
  const done = must(await a.phoneEnrollGuestFinish({ token, label: "Android", response, mobile: "", email: "" } as never));
  assert.deepEqual(done, { ok: true });
  const rows = (await raw(`select user_id, label from attendance_passkeys where plant_id = $1`, [p.plantId])) as { user_id: string; label: string }[];
  assert.deepEqual(rows, [{ user_id: p.clockOnly, label: "Android" }]);
  // the link is single use, also on this path
  assert.deepEqual(must(await a.phoneEnrollGuestCheck({ token } as never)), { ok: false, error: "enrollUsed" });
  // no session was opened: the registration is the phone's only, the punch still scans the entrance clock
  assert.equal(((await raw(`select count(*)::int as n from session where "userId" = $1`, [p.clockOnly])) as { n: number }[])[0]!.n, 0);
});

test("anyone who uses the site still signs in first; a bad link registers nothing", async () => {
  const p = await plant("רישום עם כניסה");
  const a = await attApi();
  for (const who of [p.onMachine, p.admin]) {
    const token = await linkFor(p, who);
    assert.deepEqual(must(await a.phoneEnrollGuestCheck({ token } as never)), { ok: false, error: "enrollSignIn" });
    assert.deepEqual(must(await a.phoneEnrollGuestStart({ token } as never)), { ok: false, error: "enrollSignIn" });
    assert.deepEqual(must(await a.phoneEnrollGuestFinish({ token, label: "x", response: {}, mobile: "", email: "" } as never)), { ok: false, error: "enrollSignIn" });
  }
  assert.deepEqual(must(await a.phoneEnrollGuestCheck({ token: "made-up" } as never)), { ok: false, error: "enrollBad" });
  assert.deepEqual(must(await a.phoneEnrollGuestStart({ token: "" } as never)), { ok: false, error: "enrollBad" });
  assert.equal(((await raw(`select count(*)::int as n from attendance_passkeys where plant_id = $1`, [p.plantId])) as { n: number }[])[0]!.n, 0);
});
