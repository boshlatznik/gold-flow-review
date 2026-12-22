// The customer accounts study through GOLD FLOW Server (the owner 13.12.2026: "זה יכול להיפתר היום עם תוכנת השרת!"). The site asks by itself,
// once, only a plant that sends to Hashavshevet and only its own ERP server; the real watch turn of the module answers it read only and
// posts the text to /api/server/erp-study; the text is kept on the command; another server or another plant can't post it; a server
// without the Hashavshevet module can't call the path; an answered study is not asked again.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleServerApi, tokenMessage } from "@/lib/mes/gold-server.server";
import { ensureAccountsStudy } from "@/lib/mes/erp-read.server";
import { checkCommand, serverMayCall } from "@/lib/mes/rules/gold-server";
import { store } from "@/lib/mes/hash-wake.server";
// the module's own code, as the GoldFlowErp service runs it
import { LIST_COMPANIES } from "../../gold-flow-server/app/src/erp-hashavshevet/erp-read.mjs";
import { createQueriesWatch } from "../../gold-flow-server/app/src/erp-hashavshevet/watch.mjs";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const SECRET = "e".repeat(48);
let ipSeq = 0;
const serverCall = async (action: string, o: { body?: unknown; token?: string } = {}) => {
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": `10.8.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}` };
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  const res = await handleServerApi(new Request(`http://x/api/server/${action}`, { method: "POST", headers, body: JSON.stringify(o.body ?? {}) }), action, new Date());
  return { status: res.status, body: (await res.json()) as any };
};

async function plant(name: string) {
  process.env.GOLD_SERVER_TOKEN_SECRET = SECRET;
  const owner = `er-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: name })).plantId as string;
  return { owner, plantId };
}

async function server(profile: string, modules: string[], partnerId = "") {
  const { code } = must(await api.createServerCode({ profile, name: "MAIN", partnerId }));
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pair = await serverCall("pair", { body: { code, publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"), computer: "MAIN_SERVER", os: "Windows Server 2019", version: "0.12.0" } });
  assert.equal(pair.status, 200, JSON.stringify(pair.body));
  const serverId = pair.body.serverId as string;
  const n = await serverCall("token", { body: { serverId } });
  const signature = cryptoSign("sha256", tokenMessage(serverId, n.body.nonce), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64");
  const t = await serverCall("token", { body: { serverId, nonce: n.body.nonce, signature } });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  const token = t.body.token as string;
  const h = await serverCall("hello", { token, body: { version: "0.12.0", roles: ["erp"], modules, status: { host: "0.12.0", modules: {}, disk: { freeGb: 50 } } } });
  assert.equal(h.status, 200, JSON.stringify(h.body));
  return { serverId, token };
}

/** a recorded SQL side: one company with customers; every other statement answers no rows */
const fakeQ = async (sql: string) => (sql === LIST_COMPANIES ? [{ name: "OT2016" }] : sql.startsWith("select count(*) as n from [OT2016].dbo.Accounts") ? [{ n: 812 }] : []);
const studies = (serverId: string) => raw<{ id: string; status: string; args: Record<string, string>; result: Record<string, unknown> | null }>(`select id, status, args, result from server_commands where server_id = $1 and args->>'kind' = 'accounts-study' order by created_at`, [serverId]);
const clearFlags = async (serverId: string) => {
  await store().set(`as:${serverId}`, null, 1);
};

test("the study command: plant only, args rebuilt from kind and company; only a server with the Hashavshevet module may post it", () => {
  assert.deepEqual(checkCommand("plant", "erp-read", { kind: "accounts-study", sql: "drop table Accounts" }), { verb: "erp-read", args: { kind: "accounts-study" } });
  assert.deepEqual(checkCommand("plant", "erp-read", { kind: "accounts-study", company: "OT2016" }), { verb: "erp-read", args: { kind: "accounts-study", company: "OT2016" } });
  assert.deepEqual(checkCommand("plant", "erp-read", { kind: "accounts-study", company: "OT2016]; --" }), { error: "company" });
  assert.deepEqual(checkCommand("supplier", "erp-read", { kind: "accounts-study" }), { error: "kind" });
  assert.equal(serverMayCall({ kind: "plant", modules: ["erp-hashavshevet"] }, "/api/server/erp-study"), true);
  assert.equal(serverMayCall({ kind: "plant", modules: ["files"] }, "/api/server/erp-study"), false);
  assert.equal(serverMayCall({ kind: "supplier", modules: ["erp-hashavshevet"] }, "/api/server/erp-study"), false);
});

test("end to end: asked by itself once, answered by the module's watch turn, the text kept; not asked again; a plant without Hashavshevet is never asked", async () => {
  const a = await plant("מפעל בדיקת לקוחות");
  const sql = await getSql();
  const { serverId, token } = await server("main-server", ["erp-hashavshevet"]);
  // the plant doesn't send to Hashavshevet: nothing is asked
  assert.equal(await ensureAccountsStudy(sql, { serverId, plantId: a.plantId }), "skipped");
  assert.equal((await studies(serverId)).length, 0);
  await clearFlags(serverId);
  await raw(`insert into hash_sync (plant_id, token_hash, mode) values ($1, $2, 'live')`, [a.plantId, `t-${crypto.randomUUID()}`]);
  const posted: string[] = [];
  const call = async (path: string, body: object) => {
    posted.push(path);
    const r = await serverCall(path.replace("/api/server/", ""), { token, body });
    if (r.status !== 200) throw new Error(`${path}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  };
  const logs: string[] = [];
  const w = createQueriesWatch({ call, q: fakeQ, version: "0.17.0", log: (c: string, t: string) => logs.push(`${c} ${t}`) });
  await w.turn();
  assert.deepEqual(posted, ["/api/server/hash-query/watch", "/api/server/erp-study"]);
  assert.equal(logs.length, 1);
  assert.match(logs[0]!, /^ERP_STUDY accounts study of OT2016: \d+ lines$/);
  const rows = await studies(serverId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.status, "done");
  assert.equal(rows[0]!.result?.company, "OT2016");
  assert.match(String(rows[0]!.result?.text), /company OT2016: 812 customer accounts/);
  assert.match(String(rows[0]!.result?.text), /=== G\. procedures/);
  // answered: the next turns ask nothing, even after the temporary flag is gone
  posted.length = 0;
  await clearFlags(serverId);
  await w.turn();
  assert.deepEqual(posted, ["/api/server/hash-query/watch"]);
  assert.equal((await studies(serverId)).length, 1);
});

test("a study can be posted only by the server it was handed to, of its own plant, and only once", async () => {
  const a = await plant("מפעל בדיקה ב");
  const sql = await getSql();
  await raw(`insert into hash_sync (plant_id, token_hash, mode) values ($1, $2, 'live')`, [a.plantId, `t-${crypto.randomUUID()}`]);
  const mine = await server("main-server", ["erp-hashavshevet"]);
  assert.equal(await ensureAccountsStudy(sql, { serverId: mine.serverId, plantId: a.plantId }), "asked");
  const id = (await studies(mine.serverId))[0]!.id;
  // another server of the same plant without the module: refused by the path rule
  const files = await server("main-server", ["files"]);
  const no = await serverCall("erp-study", { token: files.token, body: { id, ok: true, company: "OT2016", text: "x" } });
  assert.notEqual(no.status, 200);
  // another plant's Hashavshevet server: an unknown study for it
  await plant("מפעל אחר");
  const other = await server("main-server", ["erp-hashavshevet"]);
  const o = await serverCall("erp-study", { token: other.token, body: { id, ok: true, company: "OT2016", text: "x" } });
  assert.equal(o.status, 404);
  // its own server: kept; a second post is refused
  const ok = await serverCall("erp-study", { token: mine.token, body: { id, ok: true, company: "OT2016", text: "the study" } });
  assert.equal(ok.status, 200);
  const again = await serverCall("erp-study", { token: mine.token, body: { id, ok: true, company: "OT2016", text: "changed" } });
  assert.equal(again.status, 404);
  assert.equal((await studies(mine.serverId))[0]!.result?.text, "the study");
});
