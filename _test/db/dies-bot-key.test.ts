// Dies PR A2 (23.11.2026): בוט קריאת מחסן המבלטים — מפתח gfd_ נפרד, היקף dies:read, קריאה בלבד, אין כתיבה, מפתח לוגיסטיקה לא פותח.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleDiesBot, stripMoney } from "@/lib/mes/dies-bot.server";
import { handleLogisticsBot } from "@/lib/mes/logistics-bot.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function setup() {
  const owner = `db-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [owner, "בעלים", `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: "מפעל בוט מבלטים" }));
  must(await api.addDie({ dot: "DOT167333", location: "מדף 4", strip: "", stripLocation: "", arrivedOn: "", knife: "", note: "" }));
  const { key } = must(await api.createDiesBotKey());
  const call = async (token: string | null, action: string, query = "", method = "GET") => {
    const res = await handleDiesBot(new Request(`http://x/api/bot/${action}${query ? `?${query}` : ""}`, { method, headers: token ? { authorization: `Bearer ${token}` } : {} }), action);
    return { status: res.status, body: (await res.json()) as any };
  };
  return { owner, plantId: p.plantId, key, call };
}

test("the owner mints a gfd_ key, shown once; only the sha256 is stored; whoami lists dies:read; list / detail / waiting / ordered return what a production manager sees, with no price fields", async () => {
  const f = await setup();
  assert.match(f.key, /^gfd_[0-9a-f]{48}$/);
  const row = ((await raw(`select key_hash, scopes from dies_bot where plant_id = $1`, [f.plantId])) as { key_hash: string; scopes: string[] }[])[0]!;
  assert.match(row.key_hash, /^[0-9a-f]{64}$/);
  assert.equal(row.key_hash.includes(f.key), false);
  assert.deepEqual(row.scopes, ["dies:read"]);
  const who = await f.call(f.key, "whoami");
  assert.equal(who.status, 200);
  assert.deepEqual([who.body.ok, who.body.name, who.body.scopes, who.body.timezone], [true, "בוט מבלטים", ["dies:read"], "Asia/Jerusalem"]);
  const list = await f.call(f.key, "dies", "q=167333");
  assert.equal(list.status, 200);
  const mine = must(await api.listDies({ q: "167333" }));
  assert.deepEqual(list.body.rows.map((r: { id: string }) => r.id), mine.rows.map((r) => r.id), "the same rows as the screen");
  assert.equal(list.body.limit, mine.limit);
  assert.equal(JSON.stringify(list.body).match(/price|cost|מחיר/i), null, "no money in the payload");
  const id = list.body.rows[0].id;
  const detail = await f.call(f.key, "dies/detail", `id=${id}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.die.dot, "DOT167333");
  assert.equal((await f.call(f.key, "dies/detail", "id=nope")).status, 404);
  assert.equal((await f.call(f.key, "dies/detail")).status, 400);
  assert.deepEqual((await f.call(f.key, "dies/waiting")).body.waiting, must(await api.waitingForDie()));
  assert.deepEqual((await f.call(f.key, "dies/ordered")).body.ordered, must(await api.orderedDies()));
  assert.deepEqual(stripMoney({ a: 1, price: 5, nested: [{ unitPrice: 2, keep: 3 }] }), { a: 1, nested: [{ keep: 3 }] });
});

test("no Bearer, a bad token, a revoked key or a logistics gfl_ key fail with 401; a gfd_ key without dies:read gets 403; there is no write route and POST is 405; a new key kills the old one", async () => {
  const f = await setup();
  assert.equal((await f.call(null, "dies")).status, 401);
  assert.equal((await f.call("gfd_" + "0".repeat(48), "dies")).status, 401);
  assert.equal((await f.call("nonsense", "dies")).status, 401);
  // the logistics key, even with read and hash:write, opens none of it
  const { key: logistics } = must(await api.createLogisticsBotKey());
  must(await api.setLogisticsBotHashScope({ on: true } as never));
  assert.equal((await f.call(logistics, "dies")).status, 401, "a gfl_ key is not a dies key");
  const viaLogistics = await handleLogisticsBot(new Request("http://x/api/bot/dies", { headers: { authorization: `Bearer ${logistics}` } }), "dies");
  assert.equal(viaLogistics.status, 404, "the logistics handler does not know dies");
  // and the dies key does not open the logistics routes
  const other = await handleLogisticsBot(new Request("http://x/api/bot/whoami", { headers: { authorization: `Bearer ${f.key}` } }), "whoami");
  assert.equal(other.status, 401);
  // scope
  await raw(`update dies_bot set scopes = '[]'::jsonb where plant_id = $1`, [f.plantId]);
  const noScope = await f.call(f.key, "dies");
  assert.equal(noScope.status, 403);
  assert.equal(noScope.body.error, "this key has no 'dies:read' scope");
  assert.equal((await f.call(f.key, "whoami")).status, 403);
  await raw(`update dies_bot set scopes = '["dies:read"]'::jsonb where plant_id = $1`, [f.plantId]);
  // no write, no POST
  assert.equal((await f.call(f.key, "dies", "", "POST")).status, 405);
  assert.equal((await f.call(f.key, "dies/save", "", "POST")).status, 404);
  assert.equal((await f.call(f.key, "dies/detail", "id=x", "DELETE")).status, 405);
  assert.equal((await f.call(f.key, "orders")).status, 404, "a logistics path is unknown to the dies bot");
  // rotating: the old key dies
  const { key: next } = must(await api.createDiesBotKey());
  assert.equal((await f.call(f.key, "dies")).status, 401);
  assert.equal((await f.call(next, "dies")).status, 200);
  // revoking
  must(await api.revokeDiesBotKey());
  assert.equal((await f.call(next, "dies")).status, 401);
  assert.equal(must(await api.diesBotView()).connected, false);
});

test("only the owner mints, rotates or revokes the key; 60 calls a minute", async () => {
  const f = await setup();
  const admin = `db-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'אדמין', $2, true)`, [admin, `${admin}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'אדמין', 'manager', 'admin')`, [admin, f.plantId]);
  asUser(admin);
  for (const r of [await api.createDiesBotKey(), await api.revokeDiesBotKey(), await api.diesBotView()]) {
    assert.equal(r.ok, false);
    assert.match((r as { error: string }).error, /רק לבעלים/);
  }
  asUser(f.owner);
  assert.equal(must(await api.diesBotView()).connected, true);
  let last = 200;
  for (let i = 0; i < 61 && last === 200; i++) last = (await f.call(f.key, "whoami")).status;
  assert.equal(last, 429, "the 61st call in a minute");
  // the route hands only gfd_ tokens to the dies handler
  const route = readFileSync("src/routes/api/bot/$.ts", "utf8");
  assert.match(route, /diesBotToken\(request\) \? handleDiesBot\(request, action\) : handleLogisticsBot\(request, action\)/);
  assert.match(readFileSync("migrations/0306_dies_bot.sql", "utf8"), /scopes jsonb not null default '\["dies:read"\]'/);
});
