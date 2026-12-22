// The driver app showed the name cached at pairing ("אוטו עובד") instead of the device's current name (the owner 2.12).
// The plan answer now carries `name`, the same value as hello's: rename the device and the very next plan has the new name.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const call = async (action: string, token: string) =>
  JSON.parse(await (await handleDriverApp(new Request(`http://x/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: "{}" }), action)).text());

test("plan carries the device's current name, and follows a rename (no plan for today, and hello agrees)", async () => {
  const uid = `dn-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל שם מכשיר" }));
  const { pairCode } = must(await api.addDriverDevice({ name: "אוטו עובד" } as never));
  const paired = JSON.parse(await (await handleDriverApp(new Request("http://x/api/driver/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: pairCode }) }), "pair")).text());
  const token = String(paired.token);
  assert.equal((await call("plan", token)).name, "אוטו עובד");
  await raw(`update driver_devices set name = $1 where name = $2 and plant_id = (select plant_id from members where user_id = $3 limit 1)`, ["מכשיר משרד - משאית", "אוטו עובד", uid]);
  const after = await call("plan", token);
  assert.equal(after.name, "מכשיר משרד - משאית", "the next plan fetch has the new name");
  assert.equal((await call("hello", token)).name, after.name, "same value as hello");
});
