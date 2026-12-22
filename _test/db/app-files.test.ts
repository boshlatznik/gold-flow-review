// The one app, S3 (docs/specs/one-app-bridge.md §5.2–5.3): uploads, then the actions that carry files — notes.sign, pod.photo, receive.scan.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleAppApi } from "@/lib/mes/app-api.server";
import { docLabel } from "@/lib/mes/rules/delivery-status";

function must<T>(r: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
async function owner(newApp = true) {
  const uid = `af-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל קבצים" }));
  if (newApp) await raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) select plant_id, 'new_app', true, 'בדיקה' from members where user_id = $1 on conflict do nothing`, [uid]);
  return uid;
}
// a real 1×1 PNG and a JPEG header (the type comes from the bytes)
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]), Buffer.alloc(200, 1)]);
const deps = (uid: string | null) => ({ userId: async () => uid });
const upload = (uid: string | null, bytes: Buffer, local: string, kind = "photo") =>
  handleAppApi(new Request("http://x/api/app/upload", { method: "POST", headers: { "x-goldapp-file": `local:${local}`, "x-goldapp-kind": kind }, body: bytes }), "upload", deps(uid));
const action = (uid: string, body: unknown) =>
  handleAppApi(new Request("http://x/api/app/action", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), "action", deps(uid));
const read = async (r: Response) => ({ status: r.status, body: JSON.parse(await r.text()) });
const cid = () => crypto.randomUUID();
const fileId = async (uid: string, bytes: Buffer, kind = "photo") => (await read(await upload(uid, bytes, cid(), kind))).body.fileId as string;

test("upload: off 404, signed out 401, bad headers 400, not an image 415; the same local id again gives the same fileId, in this plant only", async () => {
  const off = await owner(false);
  assert.equal((await upload(off, PNG, cid())).status, 404);
  const uid = await owner();
  assert.equal((await upload(null, PNG, cid())).status, 401);
  assert.equal((await upload(uid, PNG, "x")).status, 400);
  assert.equal((await upload(uid, PNG, cid(), "video")).status, 400);
  assert.equal((await upload(uid, Buffer.from("not an image at all"), cid())).status, 415);
  const local = cid();
  const a = await read(await upload(uid, JPEG, local));
  assert.equal(a.status, 200);
  assert.match(a.body.fileId, /^f_[0-9a-f]{32}$/);
  assert.deepEqual(await read(await upload(uid, JPEG, local)), a);
  const row = (await raw(`select mime, bytes, kind from app_files where file_id = $1`, [a.body.fileId]))[0];
  assert.deepEqual(row, { mime: "image/jpeg", bytes: JPEG.length, kind: "photo" });
  const other = await owner();
  const b = await read(await upload(other, JPEG, local));
  assert.notEqual(b.body.fileId, a.body.fileId, "another plant's same local id is its own file");
  // a file of another plant is not found for this plant's action
  const r = await read(await action(uid, { clientId: cid(), action: "pod.photo", files: [b.body.fileId], body: { code: "M00001" } }));
  assert.deepEqual([r.status, r.body.code], [422, "file_lost"]);
});

async function issuedNote(customer: string) {
  const jobNo = String(480000 + Math.floor(Math.random() * 19000));
  const qty = 100;
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer, itemCode: "APP-1", description: "קופסה", qty, gross: qty, dueDate: "2026-12-01" } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as { plant_id: string }).plant_id;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  must(await createPallet({ woId, qty, print: false } as never));
  const id = must(await api.createDelivery({ lines: [{ orderId, qty }] } as never)).id;
  must(await api.issueDelivery({ id } as never));
  const doc = must(await api.getDelivery(id));
  return { id, code: doc.signCode as string, docNo: docLabel(doc.docNo) };
}

test("notes.sign: one signature closes the scanned notes once; the replay signs nothing again; a JPEG is not a signature", async () => {
  const uid = await owner();
  const a = await issuedNote("לקוח חתימה");
  const b = await issuedNote("לקוח חתימה");
  const notPng = await fileId(uid, JPEG, "signature");
  assert.equal((await read(await action(uid, { clientId: cid(), action: "notes.sign", files: [notPng], body: { codes: [a.code], name: "רון" } }))).body.code, "signature_required");
  const sig = await fileId(uid, PNG, "signature");
  const id = cid();
  const first = await read(await action(uid, { clientId: id, action: "notes.sign", files: [sig], body: { codes: [a.code, b.code], name: "רון" } }));
  assert.equal(first.status, 200, JSON.stringify(first.body));
  assert.deepEqual([...first.body.result.signed].sort(), [a.docNo, b.docNo].sort());
  const rows = (await raw(`select status, pod_signer, pod_method from deliveries where id = any($1::text[]) order by id`, [[a.id, b.id]])) as { status: string; pod_signer: string; pod_method: string }[];
  assert.ok(rows.every((r) => r.status === "shipped" && r.pod_signer === "רון" && r.pod_method === "warehouse"));
  const events = async () => ((await raw(`select count(*)::int as n from delivery_events where delivery_id = $1 and action = 'ship'`, [a.id]))[0] as { n: number }).n;
  assert.equal(await events(), 1);
  assert.deepEqual(await read(await action(uid, { clientId: id, action: "notes.sign", files: [sig], body: { codes: [a.code, b.code], name: "רון" } })), first);
  assert.equal(await events(), 1, "no second signature");
  // a new clientId for a signed note: the site's own refusal
  const again = await read(await action(uid, { clientId: cid(), action: "notes.sign", files: [sig], body: { codes: [a.code], name: "רון" } }));
  assert.equal(again.status, 422);
  // an unknown note
  assert.equal((await read(await action(uid, { clientId: cid(), action: "notes.sign", files: [sig], body: { codes: ["NOPE-1"], name: "רון" } }))).body.code, "not_found");
});

test("pod.photo: the photos go onto the note once; the replay adds nothing", async () => {
  const uid = await owner();
  const n = await issuedNote("לקוח צילום");
  const f1 = await fileId(uid, JPEG);
  const f2 = await fileId(uid, JPEG);
  const id = cid();
  const body = { clientId: id, action: "pod.photo", at: "2026-12-02T10:47:00.000Z", files: [f1, f2], body: { code: n.code, kind: "pod" } };
  const r = await read(await action(uid, body));
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.result.added, 2);
  const count = async () => ((await raw(`select jsonb_array_length(pod_photos) as n from deliveries where id = $1`, [n.id]))[0] as { n: number }).n;
  assert.equal(await count(), 2);
  await action(uid, body);
  assert.equal(await count(), 2);
  assert.equal((await read(await action(uid, { clientId: cid(), action: "pod.photo", files: [], body: { code: n.code } }))).body.code, "photo_required");
});

test("receive.scan: needs the supplier note photo; with purchasing off it is the module's own refusal", async () => {
  const uid = await owner();
  assert.equal((await read(await action(uid, { clientId: cid(), action: "receive.scan", files: [], body: { poNumber: 1 } }))).body.code, "photo_required");
  const photo = await fileId(uid, JPEG, "document");
  const r = await read(await action(uid, { clientId: cid(), action: "receive.scan", files: [photo], body: { poNumber: 26200001, supplierKey: "1", pallets: [] } }));
  assert.equal(r.status, 422);
  assert.match(r.body.message, /רכש/);
});
