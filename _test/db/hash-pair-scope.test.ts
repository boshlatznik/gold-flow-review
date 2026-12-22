// חיבור שרת חשבשבת שייך למפעל אחד בלבד (GF-PLAT-001, #158, RISK-01). בקשת חיבור נפתחת בשרת לפני שידוע לאיזה מפעל הוא שייך,
// ולכן ההוכחה היחידה שהמאשר עומד מול השרת היא הקוד שמוצג במסך שלו. לפני התיקון: כל בעלים של מפעל רגיל ראו את הקודים של כל
// המפעלים (hashPairs) ויכלו לאשר כל בקשה לפי המזהה שלה — והשרת של מפעל אחר היה מקבל מפתח של המפעל שלהם.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re?: RegExp): string {
  assert.equal(r.ok, false, "expected failure, got ok");
  const e = (r as { error: string }).error;
  if (re) assert.match(e, re);
  return e;
}
const hex64 = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) => b.toString(16).padStart(2, "0")).join("");

async function ownerOfNewPlant(name: string) {
  const uid = `hps-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  return { uid, plantId: p.plantId };
}

test("a Hashavshevet server pairs only into the plant whose owner typed the code shown on it: another plant's owner never sees the code, cannot approve by request id, and is stopped after a few wrong codes", async () => {
  const { handleHashQuery, useHashStore } = await import("@/lib/mes/hash-query.server");
  useHashStore("memory");
  const post = async (action: string, body: unknown, auth = "") => {
    const res = await handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: auth ? { authorization: `Bearer ${auth}` } : {}, body: JSON.stringify(body) }), action);
    return { status: res.status, body: (await res.json()) as Record<string, any> };
  };
  const a = await ownerOfNewPlant("מפעל א — חיבור שרת");
  const b = await ownerOfNewPlant("מפעל ב — חיבור שרת");

  // plant A's server asks to pair and shows a code on its own screen
  const nonceA = hex64();
  const askA = await post("pair", { nonce: nonceA, computer: "SERVER_A" });
  assert.equal(askA.body.status, "pending");
  const codeA = String(askA.body.code);
  assert.match(codeA, /^\d{6}$/);
  const reqA = (await raw(`select id from hash_pairings where code = $1 and approved_at is null`, [codeA]))[0] as { id: string };

  // plant B's owner: no list of other plants' requests or codes exists at all
  asUser(b.uid);
  assert.equal("hashPairs" in api, false, "no server function lists pending pairing requests (it showed every plant's codes)");
  // approving by request id (what the old screen did) is refused, and A's request stays unbound
  fails(await api.hashPairApprove(reqA.id), /קוד/);
  // wrong codes: refused, and after a few tries B is stopped even with the right code (the request id above was try 1 of 5)
  const wrong = codeA === "100000" ? "100001" : "100000";
  for (let i = 0; i < 4; i++) fails(await api.hashPairApprove(wrong), /הקוד לא נמצא/);
  fails(await api.hashPairApprove(codeA), /יותר מדי ניסיונות/);
  const still = (await raw(`select plant_id, approved_at from hash_pairings where id = $1`, [reqA.id]))[0] as { plant_id: string | null; approved_at: string | null };
  assert.equal(still.plant_id, null, "A's request is not bound to plant B");
  assert.equal(still.approved_at, null);
  assert.equal((await post("pair", { nonce: nonceA })).body.status, "pending", "A's server is still waiting");

  // B's tries do not count against A: A's owner types the code from the server screen and it binds to A
  asUser(a.uid);
  assert.deepEqual(must(await api.hashPairApprove(` ${codeA} `)), { computer: "SERVER_A" });
  fails(await api.hashPairApprove(codeA), /הקוד לא נמצא/, "a code works once");
  const done = await post("pair", { nonce: nonceA, computer: "SERVER_A" });
  assert.equal(done.body.status, "approved");
  const bound = (await raw(`select plant_id from hash_sync where computer = 'SERVER_A'`, []))[0] as { plant_id: string };
  assert.equal(bound.plant_id, a.plantId, "the key belongs to plant A");
  assert.equal((await raw(`select 1 from hash_sync where plant_id = $1`, [b.plantId])).length, 0, "plant B got no Hashavshevet key");

  // only an owner approves (unchanged)
  const sales = `hps-s-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'מוכר', $2, true)`, [sales, `${sales}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'מוכר', 'manager', 'sales')`, [sales, a.plantId]);
  const askA2 = await post("pair", { nonce: hex64(), computer: "SERVER_A2" });
  asUser(sales);
  fails(await api.hashPairApprove(String(askA2.body.code)), /רק הבעלים/);
});
