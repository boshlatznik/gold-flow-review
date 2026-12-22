// M00478/26 (לקוח ה, the owner 15.12.2026: "זה באג, כי המשטחים אוחדו"; CTO END196 option a): 8 lines, one per job, each on its own production pallet,
// merged on the note into 3 physical pallets (pallet_no 1: two jobs, 2: three, 3: three). The plan, the dispatch screen, the bot's day and the
// driver app counted 8; the printed note and the Hashavshevet file already count 3 (physicalPallets, owner 5.11: two lines on "משטח מספר 1" are
// one pallet). One rule now (rules/note-pallets.ts, note-pallets.server.ts). A note with no typed pallet number counts as before.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { notePhysicalPallets } from "@/lib/mes/rules/note-pallets";
import { notePallets } from "@/lib/mes/note-pallets.server";
import { loadingRows } from "@/lib/mes/rules/loading-list";
import { readFileSync } from "node:fs";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const DAY = "2026-12-16";

test("rules: 8 lines on pallets 1,1,2,2,2,3,3,3 are 3 pallets; ranges and lines with no number; no number at all = null (the caller's count stays)", () => {
  const nos = ["1", "2", "3", "1", "2", "3", "2", "3"];
  assert.equal(notePhysicalPallets(nos.map((palletNo) => ({ pallets: 1, palletNo }))), 3, "M00478");
  assert.equal(notePhysicalPallets([{ pallets: 2, palletNo: "1-2" }, { pallets: 1, palletNo: "2" }]), 2, "a range shares pallet 2");
  assert.equal(notePhysicalPallets([{ pallets: 1, palletNo: "1" }, { pallets: 2, palletNo: "" }]), 3, "a line with no number keeps its own pallets");
  assert.equal(notePhysicalPallets([{ pallets: 1, palletNo: "" }, { pallets: 1, palletNo: " " }]), null);
});

test("M00478 shape: the dispatch screen, the plan's notes and the loading list count 3 physical pallets, not 8; a note with no pallet numbers counts as before", async () => {
  const uid = `npp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@x.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל לקוח ה" })) as { plantId: string };
  const orders: string[] = [];
  for (let i = 0; i < 8; i++) {
    const jobNo = String(1003640 + i + Math.floor(Math.random() * 1000) * 10);
    const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "חברת לקוח ה", itemCode: `TEA-${i}`, description: `תה ${i}`, qty: 100, gross: 100, dueDate: DAY } as never));
    const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 } as never));
    must(await api.saveRoute({ woId, centers: ["pack"] } as never));
    must(await api.releaseWork([woId] as never));
    must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
    must(await api.startRun(woId as never));
    must(await createPallet({ woId, qty: 100, print: false } as never));
    orders.push(orderId);
  }
  const doc = must(await api.createDelivery({ lines: orders.map((orderId) => ({ orderId, qty: 100, pallets: 1 })), shipAddress: "הגביש 9", shipNote: "", docDate: "", lang: "he" } as never)) as { id: string };
  // the three physical pallets, as מוטי typed them (1003641+1003643 / 1003640+1003644+1003647 / 1003642+1003645+1003646)
  const nos = ["2", "1", "3", "1", "2", "3", "3", "2"];
  const lines = (await raw(`select id from delivery_lines where delivery_id = $1 order by job_no`, [doc.id])) as { id: string }[];
  for (const [i, l] of lines.entries()) await raw(`update delivery_lines set pallets = 1, pallet_no = $2 where id = $1`, [l.id, nos[i]]);
  const first = must(await api.issueDelivery(doc.id as never)) as api.ConfirmReply | true;
  if (first !== true) must(await api.issueDelivery({ id: doc.id, weights: Object.fromEntries((first as Extract<api.ConfirmReply, { kind: "need" }>).weights.map((w) => [w.itemCode, 3])) } as never));
  // the issue may set each line's count from its linked pallets; the typed numbers stay
  assert.deepEqual(((await raw(`select pallet_no from delivery_lines where delivery_id = $1 order by job_no`, [doc.id])) as { pallet_no: string }[]).map((r) => r.pallet_no), nos);

  // a second note with no pallet numbers: its count does not change
  const jobNo = String(1009000 + Math.floor(Math.random() * 900));
  const { id: o2 } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח אחר", itemCode: "X1", description: "קופסה", qty: 200, gross: 200, dueDate: DAY } as never));
  const { id: w2 } = must(await api.advanceOrder({ orderId: o2, qty: 200, gross: 200 } as never));
  must(await api.saveRoute({ woId: w2, centers: ["pack"] } as never));
  must(await api.releaseWork([w2] as never));
  must(await api.startSetup({ woId: w2, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(w2 as never));
  must(await createPallet({ woId: w2, qty: 100, print: false } as never));
  must(await createPallet({ woId: w2, qty: 100, print: false } as never));
  const doc2 = must(await api.createDelivery({ lines: [{ orderId: o2, qty: 200, pallets: 2 }], shipAddress: "רחוב 1", shipNote: "", docDate: "", lang: "he" } as never)) as { id: string };
  const r2 = must(await api.issueDelivery(doc2.id as never)) as api.ConfirmReply | true;
  if (r2 !== true) must(await api.issueDelivery({ id: doc2.id, weights: Object.fromEntries((r2 as Extract<api.ConfirmReply, { kind: "need" }>).weights.map((w) => [w.itemCode, 3])) } as never));

  const sql = await getSql();
  const physical = await notePallets(sql, plantId, [doc.id, doc2.id]);
  assert.equal(physical.get(doc.id), 3);
  assert.equal(physical.has(doc2.id), false, "no typed number: the caller's count stays");

  // the dispatch screen
  const view = must(await api.dayPlanView({ day: DAY } as never));
  assert.equal(view.notes.find((n) => n.id === doc.id)?.pallets, 3, "dispatch screen: 3, not 8");
  assert.equal(view.notes.find((n) => n.id === doc2.id)?.pallets, 2, "a note without numbers: as before");

  // the plan's notes (stops, capacity, driver count) for a truck with both notes
  const dev = `dev-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into driver_devices (id, plant_id, name, created_by) values ($1, $2, 'משאית', 'test')`, [dev, plantId]);
  for (const id of [doc.id, doc2.id]) await raw(`insert into truck_assignments (plant_id, day, delivery_id, device_id) values ($1, $2, $3, $4)`, [plantId, DAY, id, dev]);
  const planned = await (await import("@/lib/mes/truck-plan.server")).plannedNotes(sql, plantId, DAY, dev);
  const pallets = (id: string) => (planned as unknown as { id?: string; noteIds?: string[]; pallets?: number }[]).filter((p) => p.id === id || p.noteIds?.includes(id)).reduce((n, p) => n + Number(p.pallets ?? 0), 0);
  assert.equal(pallets(doc.id), 3, "plan: 3");
  assert.equal(pallets(doc2.id), 2);

  // the read-only before/after query for the CTO (scripts/db-read/note-physical-pallets.sql) runs and agrees with the code
  const docNo = ((await raw(`select doc_no from deliveries where id = $1`, [doc.id])) as { doc_no: string }[])[0]!.doc_no;
  const report = (await raw(readFileSync("scripts/db-read/note-physical-pallets.sql", "utf8"))) as { doc_no: string; before: number; after: number }[];
  const mine = report.find((r) => r.doc_no === docNo);
  assert.deepEqual([Number(mine?.before), Number(mine?.after)], [8, 3], "the query: 8 before, 3 after");
  assert.equal(report.some((r) => r.doc_no !== docNo && Number(r.before) !== Number(r.after)), false, "the note with no numbers is not listed as changed");

  // the loading list: 8 signs to tick, 3 pallets counted
  const stop = { key: doc.id, noteIds: [doc.id], pallets: undefined } as never;
  const row = loadingRows([stop], [{ id: doc.id, pallets: 3, palletNos: ["a/4", "b/4", "c/4", "d/4", "e/4", "f/4", "g/4", "h/4"] }], [])[0]!;
  assert.deepEqual([row.pallets.length, row.count], [8, 3]);
});
