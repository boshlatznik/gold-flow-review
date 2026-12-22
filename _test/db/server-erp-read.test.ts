// GOLD FLOW Server, the Hashavshevet import read (stage 14 slice; the owner 9.12: a new plant imports its customers and items "מחשבשבת או
// מקובץ"). The server is the real watch loop of gold-flow-server over a recorded fake of SQL (invented customers and items; no real
// Hashavshevet). Proofs: the verb is the closed list and its args are rebuilt from kind / page / company only; a supplier's computer
// never runs it; only the plant's own online Hashavshevet server gets it (no server, no role, silent → a clear refusal); hello never
// hands it to the main service; the rows come back as a page for the caller's plant only and go to the import pipeline with the
// default mapping; another plant can neither read it nor post a page for it; a server without the role cannot post a page.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleServerApi, queueCommand, tokenMessage } from "@/lib/mes/gold-server.server";
import { ERP_DEFAULT_MAPPING, ErpReadError, erpImportAvailable, erpReadState, importErpPage, queueErpRead } from "@/lib/mes/erp-read.server";
import { checkCommand, cleanErpRows, serverMayCall } from "@/lib/mes/rules/gold-server";
import { erpSourceOptions } from "@/lib/mes/rules/gold-server";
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

/** a recorded SQL side: the company list, then one page of customers (invented) */
const COMPANIES = [{ name: "OT2016" }];
const CUSTOMERS = [
  { key: "19001", name: "קרטונים לדוגמה בע\"מ", taxId: "514000001", address: "רחוב הבדיקה 1", city: "עיר בדיקה", phone: "03-0000000", email: "a@example.test", agent: 3, agentName: "סוכן א", terms: "שוטף+30", balance: -1234.5 },
  { key: "19002", name: "אריזות מומצאות", taxId: null, address: null, city: "עיר אחרת", phone: null, email: null, agent: 0, agentName: null, terms: null },
];
const fakeQ = async (sql: string, params: Record<string, unknown>) => (sql === LIST_COMPANIES ? COMPANIES : CUSTOMERS.slice(Number(params.offset), Number(params.offset) + Number(params.limit)));

test("erp-read: the closed list, args rebuilt from kind / page / company only; a supplier's computer never runs it", () => {
  assert.deepEqual(checkCommand("plant", "erp-read", { kind: "customers", page: 3, company: "OT2016", sql: "drop table Accounts", agent: 0 }), { verb: "erp-read", args: { kind: "customers", page: "3", company: "OT2016" } });
  assert.deepEqual(checkCommand("plant", "erp-read", { kind: "items" }), { verb: "erp-read", args: { kind: "items", page: "0" } });
  assert.deepEqual(checkCommand("supplier", "erp-read", { kind: "items" }), { error: "kind" });
  for (const [a, e] of [
    [{ kind: "orders" }, "erp-kind"],
    [{ kind: "items", page: -1 }, "page"],
    [{ kind: "items", page: 200 }, "page"],
    [{ kind: "items", page: "1; drop" }, "page"],
    [{ kind: "items", company: "OT2016]; --" }, "company"],
  ] as const)
    assert.deepEqual(checkCommand("plant", "erp-read", a), { error: e }, JSON.stringify(a));
  // only the module may post a page; a supplier never; and /api/hash-* stays closed to every server token
  assert.equal(serverMayCall({ kind: "plant", modules: ["erp-hashavshevet"] }, "/api/server/erp-rows"), true);
  assert.equal(serverMayCall({ kind: "plant", modules: ["files"] }, "/api/server/erp-rows"), false);
  assert.equal(serverMayCall({ kind: "supplier", modules: ["erp-hashavshevet"] }, "/api/server/erp-rows"), false);
  assert.equal(serverMayCall({ kind: "plant", modules: ["erp-hashavshevet"] }, "/api/hash-query/next"), false);
  // a page keeps only its kind's columns, as strings
  assert.deepEqual(cleanErpRows("items", [{ key: "A1", name: "x", price: 2.5, secret: "no", alterNum: { o: 1 } }]), [{ key: "A1", name: "x", alterNum: "", currency: "", price: "2.5" }]);
});

test("only the plant's own online Hashavshevet server: none, no role, silent → a clear refusal; the admin screen's command path refuses it", async () => {
  const a = await plant("מפעל קריאה א");
  const sql = await getSql();
  await assert.rejects(queueErpRead(sql, { plantId: a.plantId, userId: a.owner, kind: "customers" }), (e: unknown) => e instanceof ErpReadError && e.code === "no-server");
  assert.deepEqual(await erpImportAvailable(sql, a.plantId), { available: false });
  assert.deepEqual(erpSourceOptions(await erpImportAvailable(sql, a.plantId)), ["file"], "the wizard shows only מקובץ");
  const r = await api.erpReadStart({ kind: "customers", page: 0, company: "" });
  assert.equal(r.ok, false);
  assert.match((r as { error: string }).error, /אין למפעל שרת עם תפקיד חשבשבת/);
  // a server of the plant without the role is not one
  await server("main-server", ["files", "backup"]);
  await assert.rejects(queueErpRead(sql, { plantId: a.plantId, userId: a.owner, kind: "customers" }), (e: unknown) => e instanceof ErpReadError && e.code === "no-server");
  // with the role, but silent (no hello for an hour): offline, with the words the screen shows
  const erp = await server("main-server", ["erp-hashavshevet"]);
  await raw(`update servers set last_hello_at = now() - interval '1 hour' where id = $1`, [erp.serverId]);
  await assert.rejects(queueErpRead(sql, { plantId: a.plantId, userId: a.owner, kind: "customers" }), (e: unknown) => e instanceof ErpReadError && e.code === "offline");
  const off = await api.erpReadStart({ kind: "customers", page: 0, company: "" });
  assert.match((off as { error: string }).error, /השרת של חשבשבת לא מחובר עכשיו/);
  // and the generic command path never queues it (one path only)
  await assert.rejects(queueCommand(sql, { plantId: a.plantId, userId: a.owner, serverId: erp.serverId, verb: "erp-read", args: { kind: "items" } }));
});

test("end to end: queued for the plant's server, not in hello, taken by the module's watch, its page goes to the pipeline with the default mapping", async () => {
  const a = await plant("מפעל קריאה ב");
  const sql = await getSql();
  const { serverId, token } = await server("main-server", ["erp-hashavshevet"]);
  assert.deepEqual(await erpImportAvailable(sql, a.plantId), { available: true, serverName: "MAIN" });
  assert.deepEqual(erpSourceOptions({ available: true }), ["file", "hashavshevet"], "and now מחשבשבת too");
  const { id } = must(await api.erpReadStart({ kind: "customers", page: 0, company: "" }));
  const row = (await raw<{ server_id: string; args: Record<string, string> }>(`select server_id, args from server_commands where id = $1`, [id]))[0]!;
  assert.equal(row.server_id, serverId);
  assert.deepEqual(row.args, { kind: "customers", page: "0" });
  // the main service's hello never carries it
  const h = await serverCall("hello", { token, body: { version: "0.12.0" } });
  assert.deepEqual(h.body.commands, []);
  assert.deepEqual(must(await api.erpReadPoll({ id })), { state: "waiting" });
  // the ERP module: the real watch turn over the recorded SQL, its calls to the site with this server's token
  const posted: string[] = [];
  const call = async (path: string, body: object) => {
    posted.push(path);
    const r = await serverCall(path.replace("/api/server/", ""), { token, body });
    if (r.status !== 200) throw new Error(`${path}: ${r.status}`);
    return r.body;
  };
  const logs: string[] = [];
  const w = createQueriesWatch({ call, q: fakeQ, version: "0.12.0", log: (c: string, t: string) => logs.push(`${c} ${t}`) });
  await w.turn();
  assert.deepEqual(posted, ["/api/server/hash-query/watch", "/api/server/erp-rows"]);
  assert.deepEqual(logs, ["ERP_READ customers page 0: 2 rows (last)"], "the log has the count, never a row");
  const st = must(await api.erpReadPoll({ id }));
  assert.equal(st.state, "done");
  if (st.state !== "done") return;
  assert.equal(st.nextPage, null, "a short page is the last");
  assert.equal(st.batch.source, "hashavshevet");
  assert.deepEqual(st.batch.mapping, ERP_DEFAULT_MAPPING.customers);
  assert.deepEqual(st.batch.rows[0], { key: "19001", name: "קרטונים לדוגמה בע\"מ", taxId: "514000001", address: "רחוב הבדיקה 1", city: "עיר בדיקה", phone: "03-0000000", email: "a@example.test", agent: "3", agentName: "סוכן א", terms: "שוטף+30" });
  assert.ok(!JSON.stringify(st.batch).includes("1234.5"), "a column the read did not ask for never arrives");
  // builder C's pipeline (stubbed: importRows({ kind, source, rows, mapping })) gets the page as it is
  const got: unknown[] = [];
  const res = await importErpPage(sql, { plantId: a.plantId, id }, async (batch) => (got.push(batch), { added: batch.rows.length }));
  assert.deepEqual(res, { result: { added: 2 }, nextPage: null });
  assert.equal((got[0] as { kind: string }).kind, "customers");
  // a second page post for the same read is refused (answered once)
  const again = await serverCall("erp-rows", { token, body: { id, ok: true, rows: CUSTOMERS } });
  assert.equal(again.status, 404);
});

test("plant scoping: another plant can neither poll the read nor post its page; a server without the role cannot post", async () => {
  const a = await plant("מפעל קריאה ג");
  const sql = await getSql();
  const { token: tokenA } = await server("main-server", ["erp-hashavshevet"]);
  const { id } = await queueErpRead(sql, { plantId: a.plantId, userId: a.owner, kind: "items" });
  const plainA = await server("main-server", ["files"]);
  const noRole = await serverCall("erp-rows", { token: plainA.token, body: { id, ok: true, rows: [] } });
  assert.equal(noRole.status, 403, "a server of the same plant without the Hashavshevet role");

  const b = await plant("מפעל קריאה ד");
  const { token: tokenB } = await server("main-server", ["erp-hashavshevet"]);
  const posted = await serverCall("erp-rows", { token: tokenB, body: { id, ok: true, rows: [{ key: "X1", name: "x" }] } });
  assert.equal(posted.status, 404, "another plant's server cannot answer this plant's read");
  await assert.rejects(erpReadState(sql, { plantId: b.plantId, id }), (e: unknown) => e instanceof ErpReadError && e.code === "unknown");
  const poll = await api.erpReadPoll({ id });
  assert.equal(poll.ok, false, "plant B's admin (signed in now) does not see plant A's read");
  // and plant A's own server answers it
  asUser(a.owner);
  const ok = await serverCall("erp-rows", { token: tokenA, body: { id, ok: true, rows: [{ key: "BOX0001", name: "קופסה", alterNum: "DOT100001" }] } });
  assert.equal(ok.status, 200);
  const st = must(await api.erpReadPoll({ id }));
  assert.equal(st.state === "done" && st.batch.rows[0]!.key, "BOX0001");
  const pages = await raw<{ plant_id: string }>(`select plant_id from erp_read_pages where command_id = $1`, [id]);
  assert.deepEqual(pages.map((p) => p.plant_id), [a.plantId]);
});

test("a failed read (several companies, none chosen) comes back with the list to choose from", async () => {
  const a = await plant("מפעל קריאה ה");
  const { token } = await server("main-server", ["erp-hashavshevet"]);
  const { id } = must(await api.erpReadStart({ kind: "customers", page: 0, company: "" }));
  const two = async (sql: string) => (sql === LIST_COMPANIES ? [{ name: "OT2016" }, { name: "DEMO2017" }] : []);
  const w = createQueriesWatch({ call: async (path: string, body: object) => (await serverCall(path.replace("/api/server/", ""), { token, body })).body, q: two, version: "0.12.0" });
  await w.turn();
  assert.deepEqual(must(await api.erpReadPoll({ id })), { state: "failed", error: "choose-company", companies: ["OT2016", "DEMO2017"] });
  void a;
});
