// ממתין למשלוח מול חשבשבת (the owner 1.12.2026): "כל מה שבטוח יצא תסמן כנשלח ותוציא מהתחנה".
// הסיווג (rules/ship-hash-recon.ts) על תשובות "יתרה לאספקה" מחשבשבת, והסגירה דרך ההתאמה הקיימת עם שמירה: הפקע עוד בתחנה ועם אותה כמות.
// אף בדיקה כאן לא שולחת לחשבשבת, ובסוף אין שום תעודה שמחכה לשליחה לשם.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import type { BalanceJob, BalanceOrder, BalanceReport, SupplyRow } from "@/lib/mes/rules/hash-balance";
import { classifyShipJobs, pairKey, reconcileRowsOf, SHIP_RECON_REASON, type OrderFacts, type ShipJob } from "@/lib/mes/rules/ship-hash-recon";
import { checkColumns, checkStatement } from "../../scripts/db-read.mjs";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const job = (woNo: string, qty: number, over: Partial<ShipJob> = {}): ShipJob => ({
  woId: `w-${woNo}`,
  woNo,
  legacyNo: woNo,
  orderId: `o-${woNo.split("/")[0]}`,
  qty,
  itemCode: "MY169772",
  customer: "לקוח בדיקה",
  customerKey: "11001",
  orderNo: "PO-1",
  ...over,
});
const bjob = (j: { woId: string; woNo: string; legacyNo?: string; orderId: string }, status = "released"): BalanceJob => ({
  woId: j.woId,
  woNo: j.woNo,
  legacyNo: j.legacyNo ?? j.woNo,
  orderId: j.orderId,
  customer: "לקוח בדיקה",
  itemCode: "MY169772",
  description: "",
  orderNo: "PO-1",
  orderCode: "",
  orderDate: "2026-10-01",
  ordered: 0,
  status,
  stations: [],
  output: { produced: 0, inProcess: 0, finished: true, how: "none", moved: 0, figured: 0 },
});
const supply = (label: string, net: number, over: Partial<SupplyRow> = {}): SupplyRow => ({
  key: `h${label}`,
  label,
  hashNumber: null,
  typeName: "תעודת משלוח",
  date: "2026-11-20",
  qty: net,
  returned: 0,
  net,
  source: "hash",
  unlinked: false,
  docId: Number(label),
  onLines: [],
  orderId: "",
  ...over,
});
const order = (lines: number[], jobs: BalanceJob[], rows: SupplyRow[]): BalanceOrder => ({
  source: "hash",
  number: "22501",
  date: "2026-10-01",
  customer: "לקוח בדיקה",
  customerPo: "PO-1",
  docIds: [1],
  lines: lines.map((id) => ({ id, docId: 1, qty: 0, details: "", jobNo: "" })),
  ordered: 0,
  jobs,
  supply: rows,
  produced: null,
  supplied: 0,
  balance: null,
  over: 0,
  inProcess: 0,
});
const report = (o: BalanceOrder): BalanceReport => ({ asked: "MY169772", itemKey: "MY169772", itemName: "", choices: [], last: o, earlier: [] });
const one = (jobs: ShipJob[], o: BalanceOrder | null, facts: OrderFacts[] = []) =>
  classifyShipJobs(jobs, new Map([[pairKey(jobs[0]!), o ? report(o) : null]]), facts);

test("ship queue vs Hashavshevet: sure only when a note on the job's order line covers what waits; less is partial; doubtful matches never close", () => {
  // sure: a note on the job's line covers it (126,000 out of 126,000), and the closing records what left
  const a = job("162125", 126000);
  const [sure] = one([a], order([162125], [bjob(a)], [supply("83901", 126000, { onLines: [{ lineId: 162125, net: 126000 }] })]));
  assert.deepEqual([sure!.cls, sure!.reason, sure!.record, sure!.hashOrder], ["sure", "covered", 126000, "22501"]);
  assert.deepEqual(sure!.docs, [{ n: "83901", q: 126000, d: "20261120" }]);
  // within the usual ~10%: 115,000 of 126,000 is still sure (91%)
  assert.equal(one([a], order([162125], [bjob(a)], [supply("83901", 115000)]))[0]!.cls, "sure");
  // less: partial, nothing to record
  const [less] = one([a], order([162125], [bjob(a)], [supply("83901", 60000)]));
  assert.deepEqual([less!.cls, less!.reason, less!.record], ["partial", "less", 0]);
  // matched only by customer, item and date: doubt
  assert.deepEqual(one([a], order([162125], [bjob(a)], [supply("83901", 126000, { unlinked: true })])).map((v) => [v.cls, v.reason]), [["doubt", "unlinked-only"]]);
  // nothing in Hashavshevet: none
  assert.deepEqual(one([a], order([162125], [bjob(a)], [])).map((v) => [v.cls, v.reason]), [["none", "nothing"]]);
  // the note is already recorded here as an H document: not counted again → none
  assert.equal(one([a], order([162125], [bjob(a)], [supply("83901", 126000)]), [{ orderId: a.orderId, recorded: [83901], hasNote: true }])[0]!.cls, "none");
  // a GOLD FLOW note that is in Hashavshevet (source both) was already taken off here: not new supply
  assert.equal(one([a], order([162125], [bjob(a)], [supply("M00012", 126000, { source: "both" })]))[0]!.cls, "none");
  // no answer for the item / the job is not on the item's orders: doubt
  assert.deepEqual(one([a], null).map((v) => v.reason), ["no-report"]);
  assert.deepEqual(one([a], order([1], [], [supply("83901", 126000)])).map((v) => [v.cls, v.reason]), [["doubt", "not-on-order"]]);
  // the owner said not to touch א. לקוח יא item 85681
  const bis = job("185000", 1000, { customer: "א. לקוח יא בע״מ", itemCode: "85681" });
  assert.deepEqual(one([bis], order([185000], [bjob(bis)], [supply("83902", 1000)])).map((v) => [v.cls, v.reason]), [["doubt", "excluded"]]);
  // … also by its job number 190453 (and its parts), whatever the customer's name looks like (CTO 1.12: hard rule)
  for (const no of ["190453", "190453/2"]) {
    const b = job(no, 1000, { customer: "לקוח", itemCode: "X1" });
    assert.deepEqual(one([b], order([190453], [bjob(b)], [supply("83903", 1000, { onLines: [{ lineId: 190453, net: 1000 }] })])).map((v) => [v.cls, v.reason]), [["doubt", "excluded"]]);
  }
  // an order already fully delivered before (191598/1: 252,970 of 250,000): the part still at ship may be leftover stock → doubt, even with a new note
  const left = job("191598/1", 137770, { orderId: "o-191598" });
  const done = { woId: "w-191598", woNo: "191598", orderId: "o-191598x" };
  const over = order([191598], [bjob(left), bjob(done, "done")], [supply("M00090", 252970, { source: "both" }), supply("84100", 137770)]);
  over.lines[0]!.qty = 250000;
  assert.deepEqual(one([left], over).map((v) => [v.cls, v.reason]), [["doubt", "over-delivered"]]);
  // … and with nothing new it is a doubt too, not "none"
  over.supply.pop();
  assert.deepEqual(one([left], over).map((v) => [v.cls, v.reason]), [["doubt", "over-delivered"]]);
  // not yet fully delivered: the check does not fire (100,000 out of 250,000 before, 137,770 new covers the part)
  const under = order([191598], [bjob(left)], [supply("M00090", 100000, { source: "both" }), supply("84100", 137770)]);
  under.lines[0]!.qty = 250000;
  assert.equal(one([left], under)[0]!.cls, "sure");
});

test("ship queue vs Hashavshevet: split jobs share their line's note once; a sibling closed without any note makes it a doubt; several notes for several jobs is a doubt", () => {
  // 187352/2/1/1 and 187352/3/1 sit on line 187352; one note of 9,000 covers both (4,000 + 5,000): each records its own, nothing twice
  const p1 = job("187352/2/1/1", 4000, { orderId: "o-187352" });
  const p2 = job("187352/3/1", 5000, { orderId: "o-187352" });
  const lines = [187352, 187353];
  const v = one([p1, p2], order(lines, [bjob(p1), bjob(p2)], [supply("84010", 9000, { onLines: [{ lineId: 187352, net: 9000 }] })]));
  assert.deepEqual(v.map((x) => [x.cls, x.record]), [["sure", 4000], ["sure", 5000]]);
  assert.deepEqual(v[0]!.group, ["187352/2/1/1", "187352/3/1"]);
  const rows = reconcileRowsOf([p1, p2], v);
  assert.deepEqual(rows.map((r) => [r.job, r.qty, r.docs.map((d) => [d.n, d.q]), r.expect]), [
    ["187352/2/1/1", 4000, [["84010", 4000]], { center: "ship", qty: 4000 }],
    ["187352/3/1", 5000, [["84010", 5000]], { center: "ship", qty: 5000 }],
  ]);
  // a note on the other line of the order is not theirs
  assert.deepEqual(one([p1, p2], order(lines, [bjob(p1), bjob(p2)], [supply("84011", 9000, { onLines: [{ lineId: 187353, net: 9000 }] })])).map((x) => x.cls), ["none", "none"]);
  // a sibling on the same line closed here with no note at all: the Hashavshevet note may be its own
  const closed = { woId: "w-187352/1", woNo: "187352/1", orderId: "o-187352b" };
  assert.deepEqual(
    one([p1, p2], order([187352], [bjob(p1), bjob(p2), bjob(closed, "done")], [supply("84010", 9000)])).map((x) => x.reason),
    ["sibling-closed", "sibling-closed"],
  );
  // … but with its own note recorded here it is accounted
  assert.deepEqual(
    one([p1, p2], order([187352], [bjob(p1), bjob(p2), bjob(closed, "done")], [supply("84010", 9000)]), [{ orderId: "o-187352b", recorded: [], hasNote: true }]).map((x) => x.cls),
    ["sure", "sure"],
  );
  // two jobs and two notes on one line: which note is whose is not known
  assert.deepEqual(one([p1, p2], order([187352], [bjob(p1), bjob(p2)], [supply("84010", 4000), supply("84012", 5000)])).map((x) => x.reason), ["many-to-many", "many-to-many"]);
  // one job, several notes: all of them, sure
  const s = one([p1], order([187352], [bjob(p1)], [supply("84010", 2000), supply("84012", 2000)]))[0]!;
  assert.deepEqual([s.cls, s.record, s.docs.map((d) => d.n)], ["sure", 4000, ["84010", "84012"]]);
});

test("ship queue vs Hashavshevet, closing: a sure job leaves the ship station as shipped and marked already in Hashavshevet; a job that changed since the check is skipped and untouched; nothing is queued for Hashavshevet", async () => {
  const uid = `shr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל ממתין למשלוח" }));
  // two seed jobs, both at the ship step
  const seedWo = async (jobNo: string) =>
    (await raw(`select w.id, w.wo_no, w.order_id from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and o.job_no = $2`, [p.plantId, jobNo]))[0] as { id: string; wo_no: string; order_id: string };
  const [x, y] = await Promise.all([seedWo("241101"), seedWo("241107")]);
  for (const w of [x, y]) {
    await raw(`update route_steps set status = 'done' where work_order_id = $1 and center_id <> 'ship'`, [w.id]);
    await raw(`update route_steps set status = 'active' where work_order_id = $1 and center_id = 'ship'`, [w.id]);
    await raw(`update work_orders set status = 'released' where id = $1`, [w.id]);
  }

  // the GOLD FLOW side lists both, with the quantity at the station
  const side = must(await api.shipHashJobs());
  const jx = side.jobs.find((j) => j.woId === x.id)!;
  const jy = side.jobs.find((j) => j.woId === y.id)!;
  assert.ok(jx && jy, "both jobs are at the ship station");

  // the db-read query (scripts/db-read/ship-queue-docs.sql) passes the guard and lists them too
  const checked = checkStatement(readFileSync("scripts/db-read/ship-queue-docs.sql", "utf8")) as { ok: boolean; reason?: string; statement?: string };
  assert.ok(checked.ok, checked.reason);
  const listed = (await raw(checked.statement!)) as Record<string, unknown>[];
  checkColumns(Object.keys(listed[0]!));
  const mine = listed.filter((r) => r.plant_id === p.plantId).map((r) => r.wo_no);
  assert.ok(mine.includes(x.wo_no) && mine.includes(y.wo_no));

  // Hashavshevet (as the agent answers): a note on each job's order covers it
  // one order per job; two jobs of the same item and customer are two orders of one answer
  const reports = new Map<string, BalanceReport | null>();
  for (const [j, n] of [[jx, "83950"], [jy, "83951"]] as const) {
    const o = order([], [bjob(j)], [supply(n, j.qty, { date: "2026-11-25" })]);
    const prev = reports.get(pairKey(j));
    reports.set(pairKey(j), prev ? { ...prev, earlier: [...prev.earlier, o] } : report(o));
  }
  const verdicts = classifyShipJobs([jx, jy], reports, side.facts);
  assert.deepEqual(verdicts.map((v) => v.cls), ["sure", "sure"]);
  const rows = reconcileRowsOf([jx, jy], verdicts).map((r) => ({ ...r, reason: SHIP_RECON_REASON }));

  // after the check, y's quantity changed at the station: its row must be skipped, never forced
  await raw(`update work_orders set qty = qty + 1 where id = $1`, [y.id]);
  const preview = must(await api.hashReconcile({ apply: false, rows } as never));
  assert.deepEqual(preview.lines.map((l) => l.action), ["close", "changed"]);
  assert.equal(((await raw(`select count(*)::int as n from deliveries where plant_id = $1`, [p.plantId]))[0] as { n: number }).n, 0, "preview writes nothing");

  const done = must(await api.hashReconcile({ apply: true, rows } as never));
  assert.deepEqual(done.lines.map((l) => l.action), ["close", "changed"]);

  // x: out of the ship station, shipped, on H<note> marked already in Hashavshevet
  const wx = (await raw(`select status from work_orders where id = $1`, [x.id]))[0] as { status: string };
  assert.equal(wx.status, "done");
  const sx = (await raw(`select status from route_steps where work_order_id = $1 and center_id = 'ship'`, [x.id])) as { status: string }[];
  assert.ok(sx.every((s) => s.status === "done"));
  const docs = (await raw(`select d.doc_no, d.status, d.hash_status, d.hash_sent_at, l.order_id from deliveries d join delivery_lines l on l.delivery_id = d.id where d.plant_id = $1`, [p.plantId])) as { doc_no: string; status: string; hash_status: string; hash_sent_at: string | null; order_id: string }[];
  assert.deepEqual(docs.map((d) => [d.doc_no, d.status, d.hash_status, Boolean(d.hash_sent_at), d.order_id]), [["H83950", "shipped", "imported", true, x.order_id]]);
  const mv = (await raw(`select kind, summary from movements where work_order_id = $1 order by created_at desc limit 1`, [x.id]))[0] as { kind: string; summary: string };
  assert.equal(mv.kind, "shipped");
  assert.match(mv.summary, /83950/);
  assert.ok(mv.summary.includes(SHIP_RECON_REASON), "the audit line says why");
  const ev = (await raw(`select detail from delivery_events where plant_id = $1`, [p.plantId])) as { detail: string }[];
  assert.ok(ev.some((e) => e.detail.includes("83950") && e.detail.includes(SHIP_RECON_REASON)));

  // y: untouched, still waiting at the ship step
  const wy = (await raw(`select status from work_orders where id = $1`, [y.id]))[0] as { status: string };
  assert.equal(wy.status, "released");
  const sy = (await raw(`select status from route_steps where work_order_id = $1 and center_id = 'ship'`, [y.id]))[0] as { status: string };
  assert.equal(sy.status, "active");
  assert.ok(must(await api.shipHashJobs()).jobs.some((j) => j.woId === y.id) && !must(await api.shipHashJobs()).jobs.some((j) => j.woId === x.id));

  // hard rule on the server too: a row for the excluded order is refused, whatever the screen sent (job 190453 / א. לקוח יא 85681)
  await raw(`update orders set job_no = '190453' where id = $1`, [y.order_id]);
  await raw(`update work_orders set qty = qty - 1 where id = $1`, [y.id]);
  const refused = must(await api.hashReconcile({ apply: true, rows: [{ job: y.wo_no, cat: "full", qty: jy.qty, docs: [{ n: "83999", q: jy.qty, d: "20261125" }], expect: { center: "ship", qty: jy.qty } }] } as never));
  assert.deepEqual(refused.lines.map((l) => l.action), ["excluded"]);
  assert.equal((await raw(`select status from work_orders where id = $1`, [y.id]))[0]!.status, "released");
  // a draft note is shown, never counted as delivered
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status) values ('d-draft-shr', $1, 'D-SHR', 'x', 'draft')`, [p.plantId]);
  await raw(`insert into delivery_lines (id, delivery_id, order_id, item_code, description, qty) values ('l-draft-shr', 'd-draft-shr', $1, 'i', 'd', 700)`, [y.order_id]);
  const withDraft = must(await api.shipHashJobs()).facts.find((f) => f.orderId === y.order_id)!;
  assert.deepEqual([withDraft.draftQty, withDraft.hasNote, withDraft.recorded], [700, false, []]);

  // nothing waits to go to Hashavshevet, and the H document can't be re-sent
  const { pendingHashNotes } = await import("@/lib/mes/hash-sync.server");
  assert.deepEqual(await pendingHashNotes(await getSql(), p.plantId), []);
  // the GOLD FLOW side now knows the note: a second check of the same item counts it as recorded, not new
  await raw(`update orders set item_code = (select item_code from orders where id = $1) where id = $2`, [x.order_id, y.order_id]);
  const again = must(await api.shipHashJobs());
  assert.ok(again.facts.some((f) => f.orderId === x.order_id && f.recorded.includes(83950)));
});
