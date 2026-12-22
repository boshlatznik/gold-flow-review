// Two signs on one physical pallet (the owner 2.12, the one app: "סריקת שלט ראשון וסימון באפליקציה של שלט נוסף על אותו משטח - בתעודה שני המקטים
// יסומנו על אותו המשטח"). It reuses the draft's own pallet-number field (delivery_lines.pallet_no): the note shows one physical pallet.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet, palletLabelsOf, samePalletAtStation, type PalletLabel } from "@/lib/mes/pallet-api";
import { getSql } from "@/lib/db";
import { sharedPalletNo, sharedPalletLines } from "@/lib/mes/rules/delivery-pack";
import { physicalPallets } from "@/lib/mes/rules/packing-list";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails(r: R<unknown>, re: RegExp) {
  assert.equal(r.ok, false, "expected a refusal");
  if (!r.ok) assert.match(r.error, re);
}
let seq = 0;
async function plant() {
  const uid = `sp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל משטח משותף" }));
}
async function shipJob(customer: string, item: string, pallets: number[], orderNo: string) {
  const jobNo = String(740000 + Math.floor(Math.random() * 30000) + ++seq);
  const qty = pallets.reduce((a, b) => a + b, 0);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo, customer, itemCode: item, description: `קופסה ${item}`, qty, gross: qty, dueDate: "2026-12-01" } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty } as never));
  must(await api.saveRoute({ woId, centers: ["pack"] } as never));
  must(await api.releaseWork([woId] as never));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as { plant_id: string }).plant_id;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(woId as never));
  const subs: string[] = [];
  for (const q of pallets) subs.push(must(await createPallet({ woId, qty: q, print: false } as never)).destWoNo);
  return { orderId, subs };
}
const scan = (code: string) => api.scanPallet({ code, samePlace: false } as never) as Promise<R<api.ScanReply>>;
const same = (woNo: string, withWoNo: string, undo = false) => api.samePallet({ woNo, withWoNo, undo } as never) as Promise<R<api.ScanDraft[]>>;
const draftLines = async (docId: string) =>
  ((await raw(`select item_code, pallet_no, pallets from delivery_lines where delivery_id = $1 order by item_code`, [docId])) as { item_code: string; pallet_no: string; pallets: number }[]).map((l) => `${l.item_code}:${l.pallet_no}`);

test("rule: the first line's own single number, else the next after the highest on the note", () => {
  assert.equal(sharedPalletNo("3", ["1", "2"]), "3");
  assert.equal(sharedPalletNo("", []), "1");
  assert.equal(sharedPalletNo("", ["1-2", "4"]), "5");
  assert.equal(sharedPalletNo("1-2", ["1-2"]), "3", "a range is not one pallet");
});

test("two signs of one order on one pallet: both lines get the same number, the note shows one shared pallet; a later scan keeps it; undo clears the second", async () => {
  await plant();
  const a = await shipJob("לקוח משותף", "A-1", [300], "PO-SAME");
  const b = await shipJob("לקוח משותף", "B-1", [200], "PO-SAME");
  must(await scan(a.subs[0]!));
  must(await scan(b.subs[0]!));
  const drafts = must(await same(a.subs[0]!, b.subs[0]!));
  const d = drafts[0]!;
  assert.deepEqual(await draftLines(d.docId), ["A-1:1", "B-1:1"]);
  const lines = (await raw(`select pallet_no as "palletNo", pallets from delivery_lines where delivery_id = $1`, [d.docId])) as { palletNo: string; pallets: number }[];
  assert.deepEqual(sharedPalletLines(lines), [true, true]);
  assert.equal(physicalPallets(lines.map((l) => ({ ...l, pallets: Number(l.pallets), packByLine: true, palletRows: [] }))), 1, "one physical pallet on the note");
  const event = (await raw(`select detail from delivery_events where delivery_id = $1 and action = 'note' order by created_at desc limit 1`, [d.docId]))[0] as { detail: string };
  assert.match(event.detail, /שלט נוסף על אותו משטח/);
  // a third item scanned later: the shared number stays (the scan keeps what the draft holds)
  const c = await shipJob("לקוח משותף", "C-1", [100], "PO-SAME");
  must(await scan(c.subs[0]!));
  assert.deepEqual(await draftLines(d.docId), ["A-1:1", "B-1:1", "C-1:"]);
  // undo the second sign's link
  must(await same(b.subs[0]!, "", true));
  assert.deepEqual(await draftLines(d.docId), ["A-1:1", "B-1:", "C-1:"]);
  // issue: the note keeps what the draft has
  const done = must(await api.confirmScanDraft({ weights: { "A-1": 1, "B-1": 1, "C-1": 1 } } as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
  assert.equal(done.kind, "done");
});

test("a new sign joins a pallet that already holds two (the owner 14.12: tick one, scan the next): the new sign takes the group's number, the old sign never leaves its group", async () => {
  await plant();
  const a = await shipJob("לקוח שלושה", "A-3", [300], "PO-THREE");
  const b = await shipJob("לקוח שלושה", "B-3", [200], "PO-THREE");
  const c = await shipJob("לקוח שלושה", "C-3", [100], "PO-THREE");
  const e = await shipJob("לקוח שלושה", "E-3", [100], "PO-THREE");
  for (const x of [a, b, c, e]) must(await scan(x.subs[0]!));
  const d = must(await same(a.subs[0]!, b.subs[0]!))[0]!;
  assert.deepEqual(await draftLines(d.docId), ["A-3:1", "B-3:1", "C-3:", "E-3:"]);
  // the new sign first (the screen sends the ticked one, then the scanned one): before 14.12 A moved to a new pallet 2 and left B
  must(await same(c.subs[0]!, a.subs[0]!));
  assert.deepEqual(await draftLines(d.docId), ["A-3:1", "B-3:1", "C-3:1", "E-3:"]);
  // and the other way round too
  must(await same(b.subs[0]!, e.subs[0]!));
  assert.deepEqual(await draftLines(d.docId), ["A-3:1", "B-3:1", "C-3:1", "E-3:1"]);
});

test("refused: another customer (another draft), the same item, a line of several pallets, a sign not in my draft", async () => {
  await plant();
  const a = await shipJob("לקוח א", "A-1", [300, 300], "PO-A");
  const b = await shipJob("לקוח ב", "B-1", [200], "PO-B");
  const a2 = await shipJob("לקוח א", "A-2", [100], "PO-A");
  must(await scan(a.subs[0]!));
  must(await scan(b.subs[0]!));
  fails(await same(a.subs[0]!, b.subs[0]!), /טיוטות שונות/);
  must(await scan(a.subs[1]!));
  fails(await same(a.subs[0]!, a.subs[1]!), /אותו פריט/);
  must(await scan(a2.subs[0]!));
  fails(await same(a.subs[0]!, a2.subs[0]!), /כמה משטחים/);
  fails(await same(a2.subs[0]!, "999999/1"), /לא בטיוטה/);
  fails(await same(a2.subs[0]!, a2.subs[0]!), /שני שלטים שונים/);
});

test("issued while linked: the note's two lines stay on one pallet, and the issued note can no longer be changed this way", async () => {
  await plant();
  const a = await shipJob("לקוח הנפקה", "A-1", [300], "PO-ISS");
  const b = await shipJob("לקוח הנפקה", "B-1", [200], "PO-ISS");
  must(await scan(a.subs[0]!));
  must(await scan(b.subs[0]!));
  must(await same(a.subs[0]!, b.subs[0]!));
  const done = must(await api.confirmScanDraft({ weights: { "A-1": 1, "B-1": 1 } } as never)) as Extract<api.ConfirmReply, { kind: "done" }>;
  const doc = must(await api.getDelivery(done.deliveryId));
  assert.deepEqual(doc.lines.map((l) => l.palletNo).sort(), ["1", "1"]);
  assert.equal(physicalPallets(doc.lines.map((l) => ({ pallets: l.pallets, palletNo: l.palletNo, packByLine: true, palletRows: [] }))), 1);
  fails(await same(b.subs[0]!, "", true), /לא בטיוטה/);
});

test("the app's queued scan carries the link (samePalletAs): the pallet enters and is linked in one action; a refused link is reported beside the pallet", async () => {
  const uid = `sp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל משטח באפליקציה" }));
  await raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) select plant_id, 'new_app', true, 'בדיקה' from members where user_id = $1 on conflict do nothing`, [uid]);
  const { handleAppApi } = await import("@/lib/mes/app-api.server");
  const action = async (body: unknown) => {
    const r = await handleAppApi(new Request("http://x/api/app/action", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), "action", { userId: async () => uid });
    return { status: r.status, body: JSON.parse(await r.text()) };
  };
  const a = await shipJob("לקוח אפליקציה", "A-1", [300], "PO-APP");
  const b = await shipJob("לקוח אפליקציה", "B-1", [200], "PO-APP");
  const other = await shipJob("לקוח אחר", "Z-1", [100], "PO-Z");
  assert.equal((await action({ clientId: crypto.randomUUID(), action: "ship.pallet", body: { code: a.subs[0] } })).status, 200);
  const linked = await action({ clientId: crypto.randomUUID(), action: "ship.pallet", body: { code: b.subs[0], samePalletAs: a.subs[0] } });
  assert.equal(linked.status, 200);
  assert.deepEqual(linked.body.result.samePallet, { ok: true, with: a.subs[0] });
  const docId = (linked.body.result.draft as { docId: string }).docId;
  assert.deepEqual(await draftLines(docId), ["A-1:1", "B-1:1"]);
  const refused = await action({ clientId: crypto.randomUUID(), action: "ship.pallet", body: { code: other.subs[0], samePalletAs: a.subs[0] } });
  assert.equal(refused.status, 200, "the pallet itself entered its own draft");
  assert.equal(refused.body.result.kind, "added");
  assert.equal(refused.body.result.samePallet.ok, false);
  assert.match(refused.body.result.samePallet.error, /טיוטות שונות/);
});

test("the scan screen shows the shared pallet (the owner 13.12: 'לא מציגה גם כמו שצריך'): each linked line carries the shared number and the draft counts physical pallets; undo shows them apart again", async () => {
  await plant();
  const a = await shipJob("לקוח תצוגה", "SA-1", [300], "PO-SHOW");
  const b = await shipJob("לקוח תצוגה", "SB-1", [200], "PO-SHOW");
  const c = await shipJob("לקוח תצוגה", "SC-1", [100], "PO-SHOW");
  for (const j of [a, b, c]) must(await scan(j.subs[0]!));
  // the worker scanned all three signs first, then linked a with b (the second sign is already in the draft)
  const d = must(await same(a.subs[0]!, b.subs[0]!))[0]!;
  const shared = Object.fromEntries(d.lines.map((l) => [l.itemCode, l.sharedNo ?? ""]));
  assert.deepEqual(shared, { "SA-1": "1", "SB-1": "1", "SC-1": "" }, "the linked lines show the shared pallet number");
  assert.equal(d.totals.pallets, 2, "three signs on two physical pallets");
  // a third sign onto the same pallet (chained from b, as on M00386)
  const d2 = must(await same(b.subs[0]!, c.subs[0]!))[0]!;
  assert.deepEqual(d2.lines.map((l) => l.sharedNo ?? ""), ["1", "1", "1"]);
  assert.equal(d2.totals.pallets, 1);
  const d3 = must(await same(c.subs[0]!, "", true))[0]!;
  assert.deepEqual(d3.lines.map((l) => l.sharedNo ?? ""), ["1", "1", ""]);
  assert.equal(d3.totals.pallets, 2);
});

test("the workers' report (the owner 13.12: 'אפשרות שלט נוסף על אותו משטח בדיווחי העובדים'): two pallets marked on one pallet at the station are linked by the ship scan by themselves; refusals; undo; not a mixed sign", async () => {
  await plant();
  const a = await shipJob("לקוח תחנה", "TA-1", [300], "PO-ST");
  const b = await shipJob("לקוח תחנה", "TB-1", [200], "PO-ST");
  const c = await shipJob("לקוח תחנה", "TC-1", [100], "PO-ST");
  const row = async (sub: string) => (await raw(`select id, source_wo_id, plant_id, group_id from pallets where dest_wo_no = $1 and kind = 'split'`, [sub]))[0] as { id: string; source_wo_id: string; plant_id: string; group_id: string | null };
  const ra = await row(a.subs[0]!);
  const station = (palletId: string, woId: string, withCode: string, undo = false) =>
    samePalletAtStation({ woId, palletId, withCode, undo } as never) as Promise<R<PalletLabel[]>>;
  // refused: the same pallet, a number that is no pallet
  fails(await station(ra.id, ra.source_wo_id, a.subs[0]!), /אותו משטח/);
  fails(await station(ra.id, ra.source_wo_id, "999999/9"), /לא מצאתי משטח/);
  // a with b: the job's pallet list shows it
  const listA = must(await station(ra.id, ra.source_wo_id, b.subs[0]!));
  assert.deepEqual(listA.find((l) => l.id === ra.id)?.sameAs, [b.subs[0]]);
  const rb = await row(b.subs[0]!);
  assert.ok(rb.group_id && rb.group_id === (await row(a.subs[0]!)).group_id, "one group for both");
  // still each its own sign, never the die's mixed sign
  const labels = await palletLabelsOf(await getSql(), ra.plant_id, ra.source_wo_id);
  assert.ok(labels.every((l) => l.kind !== "mixed"), "a shared pallet from the station is not a mixed sign");
  // the ship scan: b enters after a and the two lines get the shared number by themselves
  must(await scan(a.subs[0]!));
  const added = must(await scan(b.subs[0]!)) as Extract<api.ScanReply, { kind: "added" }>;
  assert.deepEqual(added.mates, [a.subs[0]]);
  assert.deepEqual(await draftLines(added.draft.docId), ["TA-1:1", "TB-1:1"]);
  assert.equal(added.draft.totals.pallets, 1);
  // a third joins through b; undo c leaves a and b; undo b leaves a alone, so the group is gone
  const rc = await row(c.subs[0]!);
  must(await station(rc.id, rc.source_wo_id, b.subs[0]!));
  assert.equal((await row(c.subs[0]!)).group_id, rb.group_id);
  must(await station(rc.id, rc.source_wo_id, "", true));
  assert.equal((await row(c.subs[0]!)).group_id, null);
  must(await station(rb.id, rb.source_wo_id, "", true));
  assert.deepEqual([(await row(a.subs[0]!)).group_id, (await row(b.subs[0]!)).group_id], [null, null]);
});
