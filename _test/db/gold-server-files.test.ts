// GOLD FLOW Server, שלב 10: GET /api/server/files, כתובת הקריאה היחידה של מראה הקבצים והייצוא (docs/specs/gold-flow-server.md §5).
// הוכחות: רק מחשב של המפעל שהמודול files דולק בו (בלי מודול, ספק, בלי טוקן — סירוב); רק קבצי המפעל של הטוקן (מפעל אחר, .., קידוד כפול —
// סירוב); רשימה בעמודים עם cursor ו־since; קובץ אחד בבתים שלו; ייצוא רק מהרשימה הסגורה, רק של המפעל, בלי עמודות סוד; ובלי שום כתיבה.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign, type KeyObject } from "node:crypto";
import { test } from "node:test";
import { asUser, getSql, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { useBlobStore, type BlobStore } from "@/lib/mes/files/blob.server";
import { handleServerApi, tokenMessage } from "@/lib/mes/gold-server.server";
import { storageFacts, serverMayCall, statusSummary } from "@/lib/mes/rules/gold-server";
import { EXPORT_TABLES, SECRET_COLUMN, exportRow, parseFilesQuery, pathOfPlant } from "@/lib/mes/rules/gold-server-files";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
const must = <T>(r: R<T>): T => {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
};

process.env.GOLD_SERVER_TOKEN_SECRET = "f".repeat(48);
let ipSeq = 0;
const call = async (action: string, o: { body?: unknown; token?: string; method?: string } = {}) => {
  const method = o.method ?? "POST";
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": `10.8.0.${++ipSeq % 250}` };
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  const path = action.split("?")[0]!;
  return handleServerApi(new Request(`http://x/api/server/${action}`, { method, headers, body: method === "POST" ? JSON.stringify(o.body ?? {}) : undefined }), path.startsWith("files") ? "files" : path);
};
const json = async (res: Response) => (await res.json()) as any;

const objects = new Map<string, { bytes: Buffer; contentType: string; uploadedAt: string }>();
const writes: string[] = [];
const store: BlobStore = {
  put: async (p, bytes, contentType) => (writes.push(p), objects.set(p, { bytes, contentType, uploadedAt: "2026-12-01T00:00:00.000Z" }), p),
  get: async (p) => objects.get(p) ?? null,
  remove: async (p) => void writes.push(`del ${p}`),
  list: async (prefix, cursor, limit) => {
    const all = [...objects.entries()].filter(([p]) => p.startsWith(prefix)).sort(([a], [b]) => (a < b ? -1 : 1));
    const start = cursor ? Number(cursor) : 0;
    const page = all.slice(start, start + limit);
    return { items: page.map(([pathname, o]) => ({ pathname, size: o.bytes.length, uploadedAt: o.uploadedAt })), cursor: start + limit < all.length ? String(start + limit) : null };
  },
};
// eslint-disable-next-line react-hooks/rules-of-hooks -- not a hook: swaps the in-memory store in
useBlobStore(store);

async function pairedPlant(modules: string[], profile = "main-server", partnerId = "") {
  const owner = `gf-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "מפעל קבצים" })).plantId as string;
  if (partnerId) await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, 'ספק', 'supplier')`, [partnerId, plantId]);
  return { plantId, ...(await pair(plantId, modules, profile, partnerId)) };
}

async function pair(plantId: string, modules: string[], profile: string, partnerId: string) {
  const { code } = must(await api.createServerCode({ profile, name: "מחשב", partnerId }));
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const p = await json(await call("pair", { body: { code, publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"), computer: "PC", os: "Windows", version: "0.8.0" } }));
  assert.equal(p.ok, true, JSON.stringify(p));
  const serverId = p.serverId as string;
  const sign = (priv: KeyObject, nonce: string) => cryptoSign("sha256", tokenMessage(serverId, nonce), { key: priv, dsaEncoding: "ieee-p1363" }).toString("base64");
  const n = await json(await call("token", { body: { serverId } }));
  const t = await json(await call("token", { body: { serverId, nonce: n.nonce, signature: sign(privateKey, n.nonce) } }));
  const token = t.token as string;
  await call("hello", { token, body: { version: "0.8.0", roles: [], modules, status: {} } });
  return { serverId, token, plantIdOfPair: plantId };
}

test("rules: the endpoint needs the files module of a plant computer; a supplier never; the query is parsed closed", () => {
  assert.equal(serverMayCall({ kind: "plant", modules: ["files"] }, "/api/server/files"), true);
  assert.equal(serverMayCall({ kind: "plant", modules: ["files"] }, "/api/server/files?path=x"), true);
  assert.equal(serverMayCall({ kind: "plant", modules: ["backup", "cache", "print"] }, "/api/server/files"), false, "files module not on");
  assert.equal(serverMayCall({ kind: "supplier", modules: ["files", "supplier-print"] }, "/api/server/files"), false, "a supplier never");
  assert.equal(serverMayCall({ kind: "plant", modules: ["files"] }, "/api/hash-sync/next"), false);

  assert.equal(pathOfPlant("p1", "plants/p1/pod/a.png"), "plants/p1/pod/a.png");
  for (const bad of ["plants/p2/pod/a.png", "plants/p1/../p2/a", "plants/p1/%2e%2e/p2/a", "plants/p1/a\\b", "/plants/p1/a", "plants/p1", "", 7, null]) assert.equal(pathOfPlant("p1", bad as never), null, String(bad));
  assert.equal(pathOfPlant("p1/x", "plants/p1/x/a"), null, "a plant id with a slash");

  assert.deepEqual(parseFilesQuery("p1", new URLSearchParams("")), { mode: "list", cursor: "", limit: 500, since: "" });
  assert.equal((parseFilesQuery("p1", new URLSearchParams("limit=99999")) as { limit: number }).limit, 500, "at most 500 a page");
  assert.deepEqual(parseFilesQuery("p1", new URLSearchParams("export=orders&limit=5000")), { mode: "export", table: "orders", after: "", limit: 1000 });
  for (const bad of ["export=pg_user", "export=orders;drop table orders", "export=users", "export=orders&path=plants/p1/a", "path=plants/p2/a", "since=garbage"]) assert.ok("error" in parseFilesQuery("p1", new URLSearchParams(bad)), bad);

  assert.ok(SECRET_COLUMN.test("token") && SECRET_COLUMN.test("pin_hash") && SECRET_COLUMN.test("api_key") && SECRET_COLUMN.test("password_hash") && SECRET_COLUMN.test("pin"));
  assert.ok(!SECRET_COLUMN.test("item_code") && !SECRET_COLUMN.test("pinned") && !SECRET_COLUMN.test("customer_name"));
  const e = exportRow({ id: "a", item_code: "X", token: "t", api_key: "k", photo: `data:image/png;base64,${"A".repeat(30000)}`, note: "data:small" });
  assert.deepEqual(Object.keys(e.row).sort(), ["id", "item_code", "note"]);
  assert.deepEqual(e.skipped.sort(), ["api_key", "photo", "token"]);
  assert.deepEqual([...EXPORT_TABLES].sort(), ["customers", "deliveries", "items", "machines", "movements", "orders", "pallets", "partners"]);
});

test("a plant computer with the files module lists its own plant's files in pages, and only those", async () => {
  const a = await pairedPlant(["backup", "cache", "files"]);
  const b = await pairedPlant(["backup", "cache", "files"]);
  for (let i = 0; i < 7; i++) objects.set(`plants/${a.plantId}/pod/f${i}.png`, { bytes: Buffer.from(`a${i}`), contentType: "image/png", uploadedAt: i < 4 ? "2026-11-01T00:00:00.000Z" : "2026-12-02T00:00:00.000Z" });
  objects.set(`plants/${b.plantId}/pod/secret.png`, { bytes: Buffer.from("other plant"), contentType: "image/png", uploadedAt: "2026-12-02T00:00:00.000Z" });
  const writesBefore = writes.length;

  const seen: string[] = [];
  let cursor = "";
  let pages = 0;
  do {
    const page = await json(await call(`files?limit=3&cursor=${cursor}`, { method: "GET", token: a.token }));
    assert.equal(page.ok, true, JSON.stringify(page));
    for (const it of page.items) seen.push(it.pathname);
    cursor = page.cursor ?? "";
    pages++;
  } while (cursor);
  assert.equal(seen.length, 7);
  assert.equal(pages, 3, "7 files, 3 a page");
  assert.ok(seen.every((p) => p.startsWith(`plants/${a.plantId}/`)), "nothing of another plant");

  const fresh = await json(await call("files?since=2026-12-01T00:00:00.000Z", { method: "GET", token: a.token }));
  assert.deepEqual(fresh.items.map((i: { pathname: string }) => i.pathname.split("/").pop()).sort(), ["f4.png", "f5.png", "f6.png"], "only what was uploaded since");
  assert.equal(writes.length, writesBefore, "listing writes nothing to the store");
});

test("one file: its own bytes; another plant's, a path out of the plant, and a missing one are refused", async () => {
  const a = await pairedPlant(["files"]);
  const b = await pairedPlant(["files"]);
  objects.set(`plants/${a.plantId}/mail/m1/x.pdf`, { bytes: Buffer.from("%PDF-mine"), contentType: "application/pdf", uploadedAt: "2026-12-01T00:00:00.000Z" });
  objects.set(`plants/${b.plantId}/mail/m1/y.pdf`, { bytes: Buffer.from("%PDF-theirs"), contentType: "application/pdf", uploadedAt: "2026-12-01T00:00:00.000Z" });
  const ok = await call(`files?path=${encodeURIComponent(`plants/${a.plantId}/mail/m1/x.pdf`)}`, { method: "GET", token: a.token });
  assert.equal(ok.status, 200);
  assert.equal(Buffer.from(await ok.arrayBuffer()).toString(), "%PDF-mine");
  assert.equal(ok.headers.get("content-type"), "application/pdf");
  assert.equal(ok.headers.get("x-content-type-options"), "nosniff");
  assert.equal(ok.headers.get("cache-control"), "no-store");
  for (const p of [`plants/${b.plantId}/mail/m1/y.pdf`, `plants/${a.plantId}/../${b.plantId}/mail/m1/y.pdf`, `plants/${a.plantId}/%2e%2e/${b.plantId}/mail/m1/y.pdf`, `plants/${a.plantId}/mail/none.pdf`]) {
    const res = await call(`files?path=${encodeURIComponent(p)}`, { method: "GET", token: a.token });
    assert.ok([400, 404].includes(res.status), `${p}: ${res.status}`);
    assert.ok(!(await res.text()).includes("theirs"));
  }
});

test("refused: no token, no files module, a supplier's token; the refusal of a missing module is audited", async () => {
  const noFiles = await pairedPlant(["backup", "cache"]);
  assert.equal((await call("files", { method: "GET" })).status, 401);
  const refused = await call("files", { method: "GET", token: noFiles.token });
  assert.equal(refused.status, 403);
  const sql = await getSql();
  const ev = await sql<{ n: number }>`select count(*)::int as n from server_events where server_id = ${noFiles.serverId} and kind = 'token_refused' and detail->>'path' = '/api/server/files'`;
  assert.equal(ev[0]!.n, 1);
  const sup = await pairedPlant(["supplier-print", "printers", "cache"], "external-supplier", `part-${crypto.randomUUID().slice(0, 8)}`);
  assert.equal((await call("files", { method: "GET", token: sup.token })).status, 403);
  assert.equal((await call("files", { method: "POST", token: noFiles.token })).status, 403, "the module check comes before the method");
});

test("export: only the closed list, only this plant's rows, no secret columns, paged by id, and nothing is written", async () => {
  const a = await pairedPlant(["files"]);
  const b = await pairedPlant(["files"]);
  for (const [plant, name] of [[a.plantId, "a"], [b.plantId, "b"]] as const) {
    for (let i = 1; i <= 5; i++) await raw(`insert into customers (id, plant_id, name) values ($1, $2, $3)`, [`${name}-c${i}`, plant, `לקוח ${name}${i}`]);
  }
  const writesBefore = writes.length;
  const got: string[] = [];
  let after = "";
  let pages = 0;
  const skippedSeen = new Set<string>();
  do {
    const page = await json(await call(`files?export=customers&limit=2&after=${encodeURIComponent(after)}`, { method: "GET", token: a.token }));
    assert.equal(page.ok, true, JSON.stringify(page));
    for (const row of page.items) {
      got.push(row.id);
      assert.equal(row.plant_id, a.plantId);
    }
    for (const k of page.skipped) skippedSeen.add(k);
    after = page.cursor ?? "";
    pages++;
  } while (after);
  assert.deepEqual(got, ["a-c1", "a-c2", "a-c3", "a-c4", "a-c5"]);
  assert.equal(pages, 3);
  assert.equal(writes.length, writesBefore);

  for (const t of ["user", "session", "servers", "server_pair_codes", "pg_shadow", "orders where 1=1"]) assert.equal((await call(`files?export=${encodeURIComponent(t)}`, { method: "GET", token: a.token })).status, 400, t);

  // every table of the closed list exists, has plant_id and id, and an export page of it works (empty is fine)
  for (const t of EXPORT_TABLES) {
    const page = await json(await call(`files?export=${t}&limit=1`, { method: "GET", token: a.token }));
    assert.equal(page.ok, true, `${t}: ${JSON.stringify(page)}`);
    for (const row of page.items) for (const k of Object.keys(row)) assert.ok(!SECRET_COLUMN.test(k), `${t}.${k}`);
  }
});

test("the screen's summary of a storage module: only numbers, a date and a short clean line", () => {
  // eslint-disable-next-line no-control-regex
  const control = /[\u0000-\u001f]/;
  const f = storageFacts({ mode: "live", files: 12.4, bytes: 5e9, capBytes: 1e11, remoteFiles: 20, remoteBytes: 6e9, lastSyncAt: "2026-12-07T10:00:00Z", exportDay: "2026-12-07", why: "disk:\u0000 full\n" + "x".repeat(500) });
  assert.equal(f?.files, 12);
  assert.equal(f?.lastSyncAt, "2026-12-07T10:00:00.000Z");
  assert.equal(f?.exportDay, "2026-12-07");
  assert.ok((f?.error.length ?? 0) <= 120 && !control.test(f?.error ?? ""));
  const bad = storageFacts({ mode: "<script>", files: -3, bytes: "x", lastSyncAt: "yesterday", exportDay: "../../etc" });
  assert.deepEqual([bad?.mode, bad?.files, bad?.bytes, bad?.lastSyncAt, bad?.exportDay], ["", 0, 0, null, null]);
  assert.equal(storageFacts(null), null);
  const s = statusSummary({ modules: { files: { state: "watch", mode: "watch", remoteFiles: 9, remoteBytes: 3 }, cache: { state: "running", bytes: 10, capBytes: 20 } } });
  assert.equal(s.files?.remoteFiles, 9);
  assert.equal(s.cache?.capBytes, 20);
  assert.equal(statusSummary({}).files, null);
});
