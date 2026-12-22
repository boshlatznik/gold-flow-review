// GOLD FLOW Server, שלב 18 (offline 7a): GET /api/server/offline, התמונה לקריאה בלבד שהשרת במפעל מציג ברשת המקומית כשאין אינטרנט
// (docs/specs/gold-flow-server.md §12, gold-server-host.md §8). הוכחות: רק מחשב של המפעל שהמודול offline דולק בו (בלי מודול, ספק,
// בלי טוקן — סירוב, והסירוב נרשם); רק הפקעות שברצפה של המפעל של הטוקן, עם המסלול והתור של כל תחנה; רק תעודות היום (לא טיוטה ולא
// מבוטלת); רשימת שדות סגורה — בלי מחיר, בלי סוד ובלי שום עמודה אחרת של השורה; ושום דבר לא נכתב.
import assert from "node:assert/strict";
import { generateKeyPairSync, sign as cryptoSign, type KeyObject } from "node:crypto";
import { test } from "node:test";
import { asUser, getSql, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleServerApi, tokenMessage } from "@/lib/mes/gold-server.server";
import { serverMayCall } from "@/lib/mes/rules/gold-server";
import { OFFLINE_KEYS, buildOfflineSnapshot } from "@/lib/mes/rules/gold-server-offline";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
const must = <T>(r: R<T>): T => {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
};

process.env.GOLD_SERVER_TOKEN_SECRET = "o".repeat(48);
let ipSeq = 0;
const call = async (action: string, o: { body?: unknown; token?: string; method?: string; now?: Date } = {}) => {
  const method = o.method ?? "POST";
  const headers: Record<string, string> = { "content-type": "application/json", "x-forwarded-for": `10.9.0.${++ipSeq % 250}` };
  if (o.token) headers.authorization = `Bearer ${o.token}`;
  return handleServerApi(new Request(`http://x/api/server/${action}`, { method, headers, body: method === "POST" ? JSON.stringify(o.body ?? {}) : undefined }), action, o.now ?? new Date());
};
const json = async (res: Response) => (await res.json()) as any;

async function pairedPlant(modules: string[], profile = "main-server", partnerId = "") {
  const owner = `gf-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "מפעל לא מקוון" })).plantId as string;
  if (partnerId) await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, 'ספק', 'supplier')`, [partnerId, plantId]);
  const { code } = must(await api.createServerCode({ profile, name: "מחשב", partnerId }));
  const { publicKey, privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const p = await json(await call("pair", { body: { code, publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64"), computer: "PC", os: "Windows", version: "0.10.0" } }));
  assert.equal(p.ok, true, JSON.stringify(p));
  const serverId = p.serverId as string;
  const sign = (priv: KeyObject, nonce: string) => cryptoSign("sha256", tokenMessage(serverId, nonce), { key: priv, dsaEncoding: "ieee-p1363" }).toString("base64");
  const n = await json(await call("token", { body: { serverId } }));
  const t = await json(await call("token", { body: { serverId, nonce: n.nonce, signature: sign(privateKey, n.nonce) } }));
  const token = t.token as string;
  await call("hello", { token, body: { version: "0.10.0", roles: [], modules, status: {} } });
  return { plantId, serverId, token, owner };
}

let seq = 0;
async function job(plantId: string, owner: string, o: { status: string; due: string; steps: [string, string][]; customer?: string }) {
  const n = ++seq;
  const orderId = `ord-${plantId.slice(0, 6)}-${n}`;
  await raw(
    `insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, details, qty_ordered, qty_for_wo, gross_qty, due_date, created_by)
     values ($1, $2, $3, $4, $5, 'GL-1', 'קופסה', 'פרטים', 100, 100, 110, $6, $7)`,
    [orderId, plantId, `J${n}`, `O${n}`, o.customer ?? "לקוח", o.due, owner],
  );
  const woId = `wo-${plantId.slice(0, 6)}-${n}`;
  await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by) values ($1, $2, $3, $4, 100, 110, $5, $6)`, [woId, plantId, `W${n}`, orderId, o.status, owner]);
  let i = 0;
  for (const [center, status] of o.steps) await raw(`insert into route_steps (id, work_order_id, seq, center_id, status) values ($1, $2, $3, $4, $5)`, [`${woId}-s${i}`, woId, i++, center, status]);
  return { orderId, wo: `W${n}` };
}

async function note(plantId: string, orderId: string, o: { doc: string; status: string; day: string }) {
  const id = `dn-${plantId.slice(0, 6)}-${o.doc}`;
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, ship_address, status, doc_date) values ($1, $2, $3, 'לקוח', 'רחוב 1', $4, $5)`, [id, plantId, o.doc, o.status, o.day]);
  await raw(`insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty, order_no, job_no) values ($1, $2, $3, 'GL-1', 'קופסה', 40, 'O', 'J')`, [`${id}-l1`, id, orderId]);
}

test("rules: the endpoint needs the offline module of a plant computer; a supplier never; the snapshot keeps only its own fields", () => {
  assert.equal(serverMayCall({ kind: "plant", modules: ["offline"] }, "/api/server/offline"), true);
  assert.equal(serverMayCall({ kind: "plant", modules: ["backup", "cache", "files"] }, "/api/server/offline"), false, "offline module not on");
  assert.equal(serverMayCall({ kind: "supplier", modules: ["offline", "supplier-print"] }, "/api/server/offline"), false, "a supplier never");

  const s = buildOfflineSnapshot({
    at: new Date("2026-12-08T08:00:00Z"),
    day: "2026-12-08",
    plant: "P",
    stages: [{ id: "print", name: "הדפסה" }],
    jobs: [{ id: "w1", wo_no: "W1", job_no: "J1", order_no: "O1", customer: "C", item_code: "I", description: "D", details: "x".repeat(5000), qty: "12", due_date: "2026-12-09", job_type: "רגיל", status: "released", price: 99, token: "t" } as never],
    steps: [
      { work_order_id: "w1", seq: 1, center_id: "die", status: "pending" },
      { work_order_id: "w1", seq: 0, center_id: "print", status: "active" },
    ],
    notes: [{ id: "n1", doc_no: "26/1", customer: "C", ship_address: "A", delivery_method: "delivery", status: "issued", total: 500 } as never],
    lines: [{ delivery_id: "n1", job_no: "J1", order_no: "O1", item_code: "I", description: "D", qty: 4, unit_price: 3 } as never],
  });
  assert.deepEqual(Object.keys(s.jobs[0]!).sort(), [...OFFLINE_KEYS.job].sort());
  assert.deepEqual(Object.keys(s.notes[0]!).sort(), [...OFFLINE_KEYS.note].sort());
  assert.deepEqual(Object.keys(s.notes[0]!.lines[0]!).sort(), [...OFFLINE_KEYS.line].sort());
  assert.equal(s.jobs[0]!.details.length, 2000, "long text is cut");
  assert.equal(s.jobs[0]!.qty, 12);
  assert.deepEqual(s.jobs[0]!.steps.map((x) => x.center), ["print", "die"], "the route in its order");
  assert.equal(s.jobs[0]!.at, "print");
  assert.deepEqual(s.queues, { print: ["W1"] });
  assert.ok(!JSON.stringify(s).includes("99") && !JSON.stringify(s).includes("unit_price") && !JSON.stringify(s).includes('"t"'), "no price, no secret");
});

test("a plant computer with the offline module gets its own plant's floor jobs, queues and today's notes, and nothing else", async () => {
  const a = await pairedPlant(["backup", "cache", "files", "offline"]);
  const b = await pairedPlant(["offline"]);
  const j1 = await job(a.plantId, a.owner, { status: "released", due: "2026-12-10", steps: [["print", "done"], ["die", "active"], ["ship", "pending"]] });
  const j2 = await job(a.plantId, a.owner, { status: "released", due: "2026-12-09", steps: [["die", "active"], ["ship", "pending"]] });
  await job(a.plantId, a.owner, { status: "held", due: "2026-12-11", steps: [["print", "active"]] });
  await job(a.plantId, a.owner, { status: "done", due: "2026-12-01", steps: [["ship", "done"]] });
  await job(a.plantId, a.owner, { status: "draft", due: "2026-12-01", steps: [["print", "pending"]] });
  await job(b.plantId, b.owner, { status: "released", due: "2026-12-01", steps: [["print", "active"]], customer: "של מפעל אחר" });
  // 23:30 UTC on the 7th is already the 8th in Israel: the day is the plant's, not UTC's
  const now = new Date("2026-12-07T23:30:00Z");
  await note(a.plantId, j1.orderId, { doc: "26/0001", status: "issued", day: "2026-12-08" });
  await note(a.plantId, j1.orderId, { doc: "26/0002", status: "draft", day: "2026-12-08" });
  await note(a.plantId, j1.orderId, { doc: "26/0003", status: "cancelled", day: "2026-12-08" });
  await note(a.plantId, j1.orderId, { doc: "26/0004", status: "shipped", day: "2026-12-07" });
  await note(a.plantId, j2.orderId, { doc: "26/0005", status: "shipped", day: "2026-12-08" });
  await note(b.plantId, j2.orderId, { doc: "26/0006", status: "issued", day: "2026-12-08" });

  const sql = await getSql();
  const before = await sql<{ n: number }>`select (select count(*) from work_orders)::int + (select count(*) from deliveries)::int + (select count(*) from route_steps)::int as n`;
  const res = await call("offline", { method: "GET", token: a.token, now });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("cache-control"), "no-store");
  const s = await res.json();
  assert.equal(s.ok, true, JSON.stringify(s));
  assert.equal(s.v, 1);
  assert.equal(s.day, "2026-12-08");
  assert.equal(s.at, now.toISOString());
  assert.equal(s.plant, "מפעל לא מקוון");
  // the plant's own demo jobs (bootstrap) are on the floor too: only the W… jobs of this test are compared
  const mine = (list: string[]) => list.filter((w) => w.startsWith("W"));
  assert.deepEqual(mine(s.jobs.map((j: { wo: string }) => j.wo)).sort(), [j1.wo, j2.wo, `W${seq - 3}`].sort(), "released and held only, this plant only");
  assert.ok(!JSON.stringify(s).includes("של מפעל אחר"));
  assert.deepEqual(mine(s.queues.die), [j2.wo, j1.wo], "the station's queue by due date");
  assert.ok(s.stages.some((x: { id: string }) => x.id === "die"), "the plant's stages");
  assert.deepEqual(s.notes.map((n: { docNo: string }) => n.docNo), ["26/0001", "26/0005"], "the notes dated today in Israel, this plant's, not draft, not cancelled");
  assert.equal(s.notes[0].lines[0].qty, 40);
  for (const j of s.jobs) assert.deepEqual(Object.keys(j).sort(), [...OFFLINE_KEYS.job].sort());
  const after = await sql<{ n: number }>`select (select count(*) from work_orders)::int + (select count(*) from deliveries)::int + (select count(*) from route_steps)::int as n`;
  assert.equal(after[0]!.n, before[0]!.n, "reading writes nothing");
});

test("refused: no token, no offline module, a supplier's token, and POST; the refusal of a missing module is audited", async () => {
  const noOffline = await pairedPlant(["backup", "cache", "files"]);
  assert.equal((await call("offline", { method: "GET" })).status, 401);
  assert.equal((await call("offline", { method: "GET", token: noOffline.token })).status, 403);
  const sql = await getSql();
  const ev = await sql<{ n: number }>`select count(*)::int as n from server_events where server_id = ${noOffline.serverId} and kind = 'token_refused' and detail->>'path' = '/api/server/offline'`;
  assert.equal(ev[0]!.n, 1);
  const sup = await pairedPlant(["supplier-print", "printers", "cache"], "external-supplier", `part-${crypto.randomUUID().slice(0, 8)}`);
  await call("hello", { token: sup.token, body: { version: "0.10.0", roles: [], modules: ["supplier-print", "offline"], status: {} } });
  assert.equal((await call("offline", { method: "GET", token: sup.token })).status, 403, "a supplier, even when it names the module");
  const on = await pairedPlant(["offline"]);
  assert.equal((await call("offline", { method: "POST", token: on.token })).status, 405, "read only");
});
