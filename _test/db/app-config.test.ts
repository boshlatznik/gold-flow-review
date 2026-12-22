// The one app (the owner 2.12; docs/specs/one-app-bridge.md §5.1): GET /api/app/config, and 404 for everything else in stage S1.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { handleAppApi } from "@/lib/mes/app-api.server";

function must<T>(r: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
async function owner(newApp: boolean) {
  const uid = `ac-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל אפליקציה" }));
  if (newApp) await raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) select plant_id, 'new_app', true, 'בדיקה' from members where user_id = $1 on conflict do nothing`, [uid]);
  return uid;
}
const get = (path: string, opts: { uid?: string | null; token?: string; method?: string } = {}) =>
  handleAppApi(
    new Request(`http://x/api/app/${path}`, { method: opts.method ?? "GET", headers: opts.token ? { authorization: `Bearer ${opts.token}` } : {} }),
    path,
    { userId: async () => opts.uid ?? null },
  );
const body = async (r: Response) => JSON.parse(await r.text());

test("nobody signed in: newApp false, nothing else", async () => {
  const r = await get("config");
  assert.equal(r.status, 200);
  assert.deepEqual(await body(r), { newApp: false });
});

test("module off: the owner gets only newApp false (the shell stays v1.0.21)", async () => {
  const uid = await owner(false);
  assert.deepEqual(await body(await get("config", { uid })), { newApp: false });
});

test("module on: the owner gets user mode, the owner home first, and no push", async () => {
  const uid = await owner(true);
  const c = await body(await get("config", { uid }));
  assert.equal(c.newApp, true);
  assert.equal(c.mode, "user");
  assert.equal(c.home, "/m");
  assert.deepEqual(c.roles, ["owner", "dispatcher", "warehouse", "office"]);
  assert.equal(c.push, null);
  assert.equal(c.minProtocol, 1);
});

test("a truck phone: off → newApp false; on → truck mode with no home; a bad key → 401", async () => {
  const uid = await owner(false);
  const { pairCode } = must(await api.addDriverDevice({ name: "משאית א" } as never));
  const paired = await body(await handleDriverApp(new Request("http://x/api/driver/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: pairCode }) }), "pair"));
  const token = String(paired.token ?? paired.key ?? "");
  assert.match(token, /^ndr_/);
  assert.deepEqual(await body(await get("config", { token })), { newApp: false });
  await raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) select plant_id, 'new_app', true, 'בדיקה' from members where user_id = $1 on conflict do nothing`, [uid]);
  const c = await body(await get("config", { token }));
  assert.equal(c.mode, "truck");
  assert.equal(c.home, null);
  assert.equal((await get("config", { token: "ndr_" + "0".repeat(48) })).status, 401);
});

test("session + truck token: a signed-in user gets user mode, whatever the Bearer token is (revoked, unknown or valid); a truck token alone is unchanged", async () => {
  const uid = await owner(true);
  const { pairCode } = must(await api.addDriverDevice({ name: "משאית ב" } as never));
  const paired = await body(await handleDriverApp(new Request("http://x/api/driver/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: pairCode }) }), "pair"));
  const token = String(paired.token ?? paired.key ?? "");
  // valid truck token + session -> user
  const valid = await body(await get("config", { uid, token }));
  assert.equal(valid.mode, "user");
  assert.equal(valid.home, "/m");
  // unknown token + session -> user, not 401
  const unknown = await get("config", { uid, token: "ndr_" + "0".repeat(48) });
  assert.equal(unknown.status, 200);
  assert.equal((await body(unknown)).mode, "user");
  // revoked token + session -> user, not 401
  await raw(`update driver_devices set revoked_at = now() where token_hash is not null and revoked_at is null`);
  const revoked = await get("config", { uid, token });
  assert.equal(revoked.status, 200);
  assert.equal((await body(revoked)).mode, "user");
  // the revoked token alone is still 401
  assert.equal((await get("config", { token })).status, 401);
});

test("an unknown path or the wrong method is 404", async () => {
  const uid = await owner(true);
  assert.equal((await get("nope", { uid, method: "POST" })).status, 404);
  assert.equal((await get("upload", { uid })).status, 404, "GET upload");
  assert.equal((await get("action", { uid })).status, 404, "GET action");
  assert.equal((await get("config", { uid, method: "POST" })).status, 404);
});

test("the queue screen /m/queue: anyone on the floor with the module on (a worker too, as /m/warehouse), nobody with it off", async () => {
  const { canOpen } = await import("@/lib/mes/rules/roles");
  const on = { modules: ["new_app"] };
  assert.equal(canOpen({ role: "operator", ...on }, "/m/queue"), true);
  assert.equal(canOpen({ role: "manager", roles: ["admin"], ...on }, "/m/queue"), true);
  assert.equal(canOpen({ role: "operator" }, "/m/queue"), false);
  assert.equal(canOpen({ role: "manager", roles: ["owner"] }, "/m/queue"), false);
});
