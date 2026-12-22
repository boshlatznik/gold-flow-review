// GOLD FLOW Server, stage 14 (docs/specs/gold-flow-server.md §10): the Hashavshevet queries in watch mode, compared with the old
// script (public/hashavshevet/hash-query.ps1). Both are stand-ins here, with made-up customers and items: the old one asks /next and
// answers /answer as the script does; the module is the real watch loop of gold-flow-server (createQueriesWatch) over a fake SQL.
// הוכחות: רק בקשות שהועתקו כשהמודול צופה; רק התשובה של הסקריפט הישן מגיעה למשתמש; לאתר מגיעים רק hash וספירות (לא שורה);
// זהה ושונה נספרים ונרשמים כ־parity אחד לכל אצווה; תשובה שמגיעה לפני הישנה מחכה לה; sync משווה לזמן שהישן קיבל; רק שרת מפעל
// עם erp-hashavshevet; ניתוק סוגר מיד גם כשהבדיקה במטמון; המסך מראה ספירות, הבדל אחרון, סוגים שלא נראו והרף.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleServerApi, revokeServer, serverViews, tokenMessage } from "@/lib/mes/gold-server.server";
import { digestAnswer } from "@/lib/mes/hash-parity.server";
import { canonical, cleanReport, compareSides, paritySummary, PARITY_KINDS, syncMatches, workingDaysBetween } from "@/lib/mes/rules/hash-parity";
import { serverMayCall } from "@/lib/mes/rules/gold-server";
// the module's own code, as the GoldFlowErp service runs it
import { digest as moduleDigest, canonical as moduleCanonical } from "../../gold-flow-server/app/src/erp-hashavshevet/parity.mjs";
import { createQueriesWatch } from "../../gold-flow-server/app/src/erp-hashavshevet/watch.mjs";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const SECRET = "p".repeat(48);
let ipSeq = 0;
const serverCall = async (action: string, o: { body?: unknown; token?: string; method?: string } = {}) => {
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": `10.9.${Math.floor(++ipSeq / 250)}.${ipSeq % 250}` };
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  const method = o.method ?? "POST";
  const res = await handleServerApi(new Request(`http://x/api/server/${action}`, { method, headers, body: method === "POST" ? JSON.stringify(o.body ?? {}) : undefined }), action, new Date());
  return { status: res.status, body: (await res.json()) as any };
};

async function plant(name: string) {
  process.env.GOLD_SERVER_TOKEN_SECRET = SECRET;
  const owner = `hp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: name })).plantId as string;
  return { owner, plantId };
}

async function server(profile: string, modules: string[], partnerId = "") {
  const { code } = must(await api.createServerCode({ profile, name: "MAIN", partnerId }));
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const pair = await serverCall("pair", { body: { code, publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"), computer: "MAIN_SERVER", os: "Windows Server 2019", version: "0.10.0" } });
  assert.equal(pair.status, 200, JSON.stringify(pair.body));
  const serverId = pair.body.serverId as string;
  const n = await serverCall("token", { body: { serverId } });
  const signature = cryptoSign("sha256", tokenMessage(serverId, n.body.nonce), { key: privateKey, dsaEncoding: "ieee-p1363" }).toString("base64");
  const t = await serverCall("token", { body: { serverId, nonce: n.body.nonce, signature } });
  assert.equal(t.status, 200, JSON.stringify(t.body));
  const token = t.body.token as string;
  const h = await serverCall("hello", { token, body: { version: "0.10.0", roles: ["erp"], modules, status: { host: "0.10.0", modules: {}, disk: { freeGb: 50 } } } });
  assert.equal(h.status, 200, JSON.stringify(h.body));
  return { serverId, token };
}

/** made-up Hashavshevet answers, as the old script returns them (PowerShell's JSON: dates as "s", decimals as numbers) */
const CUSTOMERS = {
  accounts: [
    { key: "19001", name: "קרטונים לדוגמה בע\"מ", city: "עיר בדיקה", phone: "03-0000000", taxId: "000000000", agent: 3, agentName: "סוכן א", balance: -1234.5, terms: "שוטף+30", lastDate: "2026-11-30T00:00:00", docCurr: "", matchCurr: "", balanceCur: null, curMoves: null },
    { key: "19002", name: "אריזות מומצאות", city: "עיר אחרת", phone: null, taxId: null, agent: 0, agentName: null, balance: 0, terms: null, lastDate: null, docCurr: "$", matchCurr: "", balanceCur: 10465.25, curMoves: 4 },
  ],
};
const AGENTS = { agents: [{ no: 1, name: "סוכן א", active: true }, { no: 2, name: "סוכן ב", active: false }] };
const DOCFULL = { header: [{ ID: 98000, DocumentID: 4, typeName: "תעודת משלוח" }], lines: [], definitions: [], exportAddress: [], columns: [], errors: ['ExportAdress.ID: Exception calling "ExecuteReader" with "0" argument(s): "Invalid column name \'ID\'."'] };

test("the same answer gives the same hash on the site and in the module; keys in any order; docfull's error texts by count only; a report carries no rows", () => {
  const reordered = { accounts: CUSTOMERS.accounts.map((a) => Object.fromEntries(Object.entries(a).reverse())) };
  const site = digestAnswer("customers", CUSTOMERS);
  assert.deepEqual(moduleDigest("customers", reordered), site, "the module's digest = the site's, whatever the key order");
  assert.equal(moduleCanonical(CUSTOMERS), canonical(CUSTOMERS), "one canonical form");
  // PowerShell writes some numbers its own way (1E+16, 1234.50): parsed, they are the same numbers and the same hash
  const ps = JSON.parse('{"accounts":[{"balance":1E+16,"x":1234.50,"y":-0.0}]}');
  assert.equal(digestAnswer("customers", ps).hash, moduleDigest("customers", { accounts: [{ balance: 1e16, x: 1234.5, y: -0 }] }).hash);
  const other = { ...DOCFULL, errors: ["ExportAdress.ID: Invalid column name 'ID'."] };
  assert.equal(digestAnswer("docfull", DOCFULL).hash, moduleDigest("docfull", other).hash, "docfull: the error is counted, not worded");
  assert.notEqual(digestAnswer("docfull", DOCFULL).hash, moduleDigest("docfull", { ...DOCFULL, errors: [] }).hash, "but a missing error differs");
  assert.deepEqual(site.parts.accounts!.n, 2, "per part: the rows");
  const changed = digestAnswer("customers", { accounts: [{ ...CUSTOMERS.accounts[0], balance: -1234.51 }, CUSTOMERS.accounts[1]] });
  assert.notEqual(changed.hash, site.hash, "one agorot apart is a difference");

  const id = crypto.randomUUID();
  const clean = cleanReport({ id, kind: "customers", ok: true, hash: site.hash, parts: { ...site.parts, rows: { n: 1, h: "zz" } }, ms: 12, rows: CUSTOMERS.accounts, data: CUSTOMERS })!;
  assert.deepEqual(Object.keys(clean).sort(), ["hash", "id", "kind", "ms", "ok", "parts"], "only the allowed fields");
  assert.ok(!JSON.stringify(clean).includes("קרטונים"), "no row rides along");
  assert.equal(cleanReport({ id, kind: "update", ok: true, hash: site.hash }), null, "an unknown kind");
  assert.equal(cleanReport({ id: "x", kind: "customers", ok: true, hash: site.hash }), null, "a made-up id");
  assert.equal(compareSides({ ok: false, hash: "", parts: {}, ms: 0 }, { ok: false, hash: "", parts: {}, ms: 0 }), "match", "both failed: the same");
  assert.equal(compareSides({ ok: true, hash: site.hash, parts: {}, ms: 0 }, { ok: false, hash: "", parts: {}, ms: 0 }), "diff");
  assert.deepEqual(syncMatches(["2026-12-08T08:01:00.000Z", "2026-12-08T09:00:00.000Z"], [Date.parse("2026-12-08T08:00:10Z")]), { match: 1, diff: 1 });
  assert.equal(workingDaysBetween(new Date("2026-12-03T10:00:00Z"), new Date("2026-12-08T11:00:00Z")), 2, "Thu → Tue: Sunday and Monday; Friday and Saturday out, and today is not over");
});

test("the call rule: only a plant server with erp-hashavshevet reaches /api/server/hash-query/watch; never /api/hash-* with a server token", () => {
  assert.equal(serverMayCall({ kind: "plant", modules: ["erp-hashavshevet"] }, "/api/server/hash-query/watch"), true);
  assert.equal(serverMayCall({ kind: "plant", modules: ["files", "backup"] }, "/api/server/hash-query/watch"), false);
  assert.equal(serverMayCall({ kind: "plant", modules: ["erp-hashavshevet"] }, "/api/server/hash-query/next"), false, "only the one path");
  assert.equal(serverMayCall({ kind: "supplier", modules: ["erp-hashavshevet"] }, "/api/server/hash-query/watch"), false, "a supplier never");
  assert.equal(serverMayCall({ kind: "plant", modules: ["erp-hashavshevet"] }, "/api/hash-query/next"), false, "the old script's own path stays nhs_ only");
});

test("watch mode end to end: copies only while the module watches, the old answer is the one used, hashes compared, one parity row per batch, the screen shows it", async () => {
  const { handleHashQuery, useHashStore, enqueueHashQuery, awaitHashAnswer } = await import("@/lib/mes/hash-query.server");
  const { wantHashSync } = await import("@/lib/mes/hash-sync-flag");
  useHashStore("memory");
  const { owner, plantId } = await plant("מפעל השוואת שאילתות");
  const { serverId, token } = await server("main-server", ["erp-hashavshevet"]);
  const { token: nhs } = must(await api.createHashToken());
  const oldCall = async (action: string, body: unknown) => {
    const res = await handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${nhs}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  const events = async () => (await raw(`select detail from server_events where server_id = $1 and kind = 'parity' order by at`, [serverId])) as { detail: any }[];

  // before the module ever watched: the old script's requests are not copied
  const early = await enqueueHashQuery(plantId, owner, { kind: "agents" }, { all: true });
  const n0 = await oldCall("next", { computer: "MAIN_SERVER", version: "1.15.0" });
  assert.ok(n0.requests.some((r: any) => r.id === early));
  await oldCall("answer", { id: early, ok: true, data: AGENTS });

  // the module (the real loop of gold-flow-server, over a fake SQL that gives made-up rows)
  const asked: string[] = [];
  let agentsRows = AGENTS.agents;
  const moduleSql = async (sql: string) => {
    asked.push(sql);
    if (/from AgentWarehouseNames where Sort = 1 order by NameID/.test(sql)) return agentsRows;
    if (/select top 400 a\.AccountKey as \[key\]/.test(sql)) return CUSTOMERS.accounts.map((a) => ({ ...a }));
    return [];
  };
  const reportsSent: any[] = [];
  const watch = createQueriesWatch({
    call: async (path: string, body: any) => {
      reportsSent.push(body);
      const r = await serverCall(path.replace("/api/server/", ""), { token, body });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      return r.body;
    },
    q: moduleSql,
    version: "0.10.0",
  });
  const first = await watch.turn();
  assert.equal(watch.counts.answered, 0, "nothing was copied before it watched");
  assert.ok(first >= 30_000, "a quiet turn waits");
  assert.equal((await events()).length, 0, "and a quiet turn writes nothing to the database");

  // now it watches: two requests from users, the old script takes them
  const idCust = await enqueueHashQuery(plantId, owner, { kind: "customers", q: "" }, { all: true });
  const idAgents = await enqueueHashQuery(plantId, owner, { kind: "agents" }, { all: true });
  const n1 = await oldCall("next", { computer: "MAIN_SERVER", version: "1.15.0" });
  assert.deepEqual(n1.requests.map((r: any) => r.id).filter((x: string) => x === idCust || x === idAgents).sort(), [idCust, idAgents].sort());
  // the old script answers both; one of the module's answers will differ (a made-up agent renamed between the two reads)
  await oldCall("answer", { id: idCust, ok: true, data: CUSTOMERS, ms: 40 });
  await oldCall("answer", { id: idAgents, ok: true, data: AGENTS, ms: 9 });
  agentsRows = [{ no: 1, name: "סוכן א", active: true }, { no: 2, name: "סוכן ב (שונה)", active: false }];

  const wait = await watch.turn();
  assert.equal(wait, 0, "it answered: it calls again at once with the reports");
  assert.equal(watch.counts.answered, 2);
  assert.ok(asked.every((s) => /^\s*select\b/i.test(s)), "only SELECT reached the SQL stand-in");
  await watch.turn();
  const sent = JSON.stringify(reportsSent);
  for (const word of ["קרטונים", "19001", "סוכן ב", "אריזות"]) assert.ok(!sent.includes(word), `no row value went to the site: ${word}`);

  const ev = await events();
  assert.equal(ev.length, 1, "one parity row for the batch");
  assert.equal(ev[0]!.detail.part, "hash-query");
  assert.equal(ev[0]!.detail.mode, "watch");
  assert.deepEqual(ev[0]!.detail.results, { customers: { match: 1, diff: 0 }, agents: { match: 0, diff: 1 } });
  assert.deepEqual(ev[0]!.detail.diffs[0].parts, [{ part: "agents", old: 2, new: 2 }], "where: the part and its rows, not the rows");
  assert.ok(!JSON.stringify(ev[0]!.detail).includes("סוכן"), "no Hashavshevet value in the event");

  // only the old script's answer reaches the user
  const got = await awaitHashAnswer(idAgents, owner, 100);
  assert.deepEqual(got.answer, { ok: true, data: AGENTS, ms: 9 }, "the user gets the old script's answer, untouched");

  // the module answers before the old script does: its side waits, and is compared once the old answer comes
  const idLate = await enqueueHashQuery(plantId, owner, { kind: "agents" }, { all: true });
  await oldCall("next", { computer: "MAIN_SERVER", version: "1.15.0", done: [idCust, idAgents] });
  agentsRows = AGENTS.agents;
  await watch.turn();
  await watch.turn();
  assert.equal((await events()).length, 1, "nothing to compare yet: no row");
  await oldCall("answer", { id: idLate, ok: true, data: AGENTS });
  await watch.turn();
  const ev2 = await events();
  assert.equal(ev2.length, 2);
  assert.deepEqual(ev2[1]!.detail.results, { agents: { match: 1, diff: 0 } }, "compared when the old answer came");

  // a report for a request this plant never copied is not compared; a failure on both sides is the same
  const stray = await serverCall("hash-query/watch", { token, body: { reports: [{ id: crypto.randomUUID(), kind: "agents", ok: true, hash: "a".repeat(64), parts: {} }] } });
  assert.equal(stray.body.compared, 0);

  // the sync trigger: the site told the old script; the module says when it would have started the import
  await wantHashSync(plantId);
  const n3 = await oldCall("next", { computer: "MAIN_SERVER", version: "1.15.0" });
  assert.equal(n3.sync, true);
  await watch.turn();
  assert.equal(watch.counts.syncWould, 1, "it would start the import once (the old script does)");
  await watch.turn();
  const ev3 = await events();
  assert.deepEqual(ev3[ev3.length - 1]!.detail.results.sync, { match: 1, diff: 0 }, "the same moment as the old script");

  // the screen: per kind, the last difference, kinds not seen yet, and the bar not met
  const view = (await serverViews(await (await import("@/lib/db")).getSql(), plantId)).find((s) => s.id === serverId)!;
  assert.ok(view.hashParity, "a server with the ERP module shows the parity");
  assert.deepEqual(view.hashParity!.kinds.customers, { match: 1, diff: 0 });
  assert.deepEqual(view.hashParity!.kinds.agents, { match: 1, diff: 1 });
  assert.ok(view.hashParity!.lastDiffAt, "the last difference");
  assert.ok(view.hashParity!.unseen.includes("ledger") && !view.hashParity!.unseen.includes("agents"));
  assert.equal(view.hashParity!.barMet, false);
  assert.equal(view.hashParity!.diffs[0]!.kind, "agents");
});

test("who may call it: without the ERP module 403 and logged; a supplier's token refused; 'נתק שרת' closes it at once even with the check in the store", async () => {
  const { useHashStore } = await import("@/lib/mes/hash-query.server");
  useHashStore("memory");
  const { owner, plantId } = await plant("מפעל הרשאות השוואה");
  const plain = await server("main-server", ["files", "backup"]);
  const no = await serverCall("hash-query/watch", { token: plain.token, body: {} });
  assert.equal(no.status, 403);
  const refused = (await raw(`select detail from server_events where server_id = $1 and kind = 'token_refused'`, [plain.serverId])) as { detail: any }[];
  assert.equal(refused[0]?.detail.path, "/api/server/hash-query/watch", "logged as every other refusal");
  assert.equal((await serverCall("hash-query/watch", { body: {} })).status, 401, "no token");
  assert.equal((await serverCall("hash-query/watch", { token: plain.token, method: "GET" })).status, 405);

  const erp = await server("main-server", ["erp-hashavshevet"]);
  assert.equal((await serverCall("hash-query/watch", { token: erp.token, body: {} })).status, 200, "the check is in the store now");
  await revokeServer(await (await import("@/lib/db")).getSql(), { plantId, userId: owner, serverId: erp.serverId });
  const after = await serverCall("hash-query/watch", { token: erp.token, body: {} });
  assert.equal(after.status, 401, "disconnected: refused at once");
  assert.equal(after.body.revoked, true);

  const partnerId = `part-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, 'ספק בדיקה', 'supplier')`, [partnerId, plantId]);
  const sup = await server("external-supplier", ["erp-hashavshevet", "printers"], partnerId);
  assert.equal((await serverCall("hash-query/watch", { token: sup.token, body: {} })).status, 403, "a supplier's computer never");
});

test("the bar: every kind seen and 3 working days without a difference", () => {
  const now = new Date("2026-12-14T09:00:00Z");
  const all = PARITY_KINDS.map((kind) => ({ kind, match: 2, diff: 0, firstAt: "2026-12-08T08:00:00Z", lastDiffAt: null }));
  assert.equal(paritySummary(all, [], now).barMet, true);
  assert.equal(paritySummary(all.slice(1), [], now).barMet, false, "a kind never seen");
  assert.deepEqual(paritySummary(all.slice(1), [], now).unseen, [PARITY_KINDS[0]]);
  const recent = all.map((r, i) => (i === 3 ? { ...r, diff: 1, lastDiffAt: "2026-12-13T08:00:00Z" } : r));
  assert.equal(paritySummary(recent, [], now).barMet, false, "a difference yesterday");
});
