// התאמת כמויות מול חשבשבת (בעלים 1.11.2026: "תתאים את הכמויות", "מאשר הכל"): פקעות שהתעודות שלהן כבר יצאו בחשבשבת.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("reconcile with Hashavshevet: preview writes nothing; a fully delivered job closes and leaves the waiting list (also from another station), a partly delivered one keeps the rest; nothing goes back to Hashavshevet; applying twice records once; owner only", async () => {
  const uid = `hr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל התאמה לחשבשבת" }));
  const woOf = async (jobNo: string) =>
    (await raw(`select w.id, w.wo_no, w.qty, w.status, w.legacy_shipped, w.order_id, o.qty_ordered from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and o.job_no = $2`, [p.plantId, jobNo]))[0] as { id: string; wo_no: string; qty: number; status: string; legacy_shipped: boolean; order_id: string; qty_ordered: number };
  const waiting = async () => must(await api.listShipCandidates());
  const steps = async (woId: string) => ((await raw(`select status from route_steps where work_order_id = $1`, [woId])) as { status: string }[]).map((s) => s.status);

  const [full, part] = await Promise.all([woOf("241101"), woOf("241107")]);
  // כמו פקע מהמערכת הישנה, שהסנכרון עוד רץ עליה
  await raw(`update work_orders set legacy_sync = true where id = $1`, [full.id]);
  // פקע בתחנה אחרת (לא במשלוח)
  const atStation = (await raw(`select w.id, w.wo_no from work_orders w join route_steps s on s.work_order_id = w.id where w.plant_id = $1 and w.status = 'released' and s.status = 'active' and s.center_id <> 'ship' limit 1`, [p.plantId]))[0] as { id: string; wo_no: string };
  assert.ok(atStation, "seed has a job on the floor");
  const before = await waiting();
  const partRow = before.find((r) => r.jobNo === "241107")!;
  assert.ok(before.some((r) => r.jobNo === "241101"));
  assert.ok(partRow.qty > 10, `stock at ship: ${partRow.qty}`);

  const docs = [{ n: "83406", q: 540, d: "20261025" }, { n: "83413", q: 540, d: "20261026" }];
  const rows = [
    { job: full.wo_no, cat: "full", qty: Number(full.qty_ordered), docs },
    { job: part.wo_no, cat: "part", qty: 10, docs: [{ n: "83500", q: 10, d: "20261027" }] },
    { job: atStation.wo_no, cat: "full", qty: 100, docs: [{ n: "83501", q: 100, d: "20261028" }] },
    { job: "999999", cat: "full", qty: 5, docs: [] },
  ];

  // a sales manager can't
  const sales = `hr-s-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'מוכר', $2, true)`, [sales, `${sales}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'מוכר', 'manager', 'sales,admin')`, [sales, p.plantId]);
  asUser(sales);
  assert.equal((await api.hashReconcile({ apply: false, rows } as never)).ok, false);
  asUser(uid);

  // preview: says what will happen, changes nothing
  const preview = must(await api.hashReconcile({ apply: false, rows } as never));
  assert.equal(preview.applied, false);
  assert.deepEqual(preview.lines.map((l) => l.action), ["close", "update", "close", "missing"]);
  assert.equal(preview.lines[0]!.after.available, 0);
  assert.equal(((await raw(`select count(*)::int as n from deliveries where plant_id = $1`, [p.plantId]))[0] as { n: number }).n, 0);
  assert.equal((await waiting()).length, before.length);
  assert.deepEqual(await steps(atStation.id).then((s) => s.includes("active")), true);

  // apply
  const done = must(await api.hashReconcile({ apply: true, rows } as never));
  assert.equal(done.applied, true);
  assert.deepEqual(done.lines.map((l) => l.action), ["close", "update", "close", "missing"]);

  const after = await waiting();
  assert.ok(!after.some((r) => r.jobNo === "241101"), "fully delivered — out of the waiting list");
  const closed = await woOf("241101");
  assert.deepEqual([closed.status, closed.legacy_shipped], ["done", true]);
  const synced = (await raw(`select legacy_sync from work_orders where id = $1`, [closed.id]))[0] as { legacy_sync: boolean };
  assert.equal(synced.legacy_sync, false, "the old-system sync (still running) must not reopen a job closed here");
  assert.ok((await steps(closed.id)).every((s) => s === "done"));
  const moved = (await raw(`select kind, summary from movements where work_order_id = $1 order by created_at desc limit 1`, [closed.id]))[0] as { kind: string; summary: string };
  assert.equal(moved.kind, "shipped");
  assert.match(moved.summary, /83406/);
  assert.match(moved.summary, /83413/);

  const left = after.find((r) => r.jobNo === "241107")!;
  assert.equal(left.qty, partRow.qty - 10, "the stock went down by what left");
  assert.equal(left.remaining, partRow.remaining - 10, "the rest still to deliver");
  assert.equal((await woOf("241107")).status, part.status, "stays open");

  const st = (await raw(`select status, legacy_shipped from work_orders where id = $1`, [atStation.id]))[0] as { status: string; legacy_shipped: boolean };
  assert.deepEqual([st.status, st.legacy_shipped], ["done", true], "closed from another station too");
  assert.ok((await steps(atStation.id)).every((s) => s === "done"));

  // the records: shipped, already in Hashavshevet — never sent there again
  const docsRows = (await raw(`select doc_no, status, hash_status, hash_sent_at, internal_note, to_char(doc_date, 'YYYY-MM-DD') as doc_date from deliveries where plant_id = $1 order by doc_no`, [p.plantId])) as { doc_no: string; status: string; hash_status: string; hash_sent_at: string | null; internal_note: string; doc_date: string }[];
  assert.equal(docsRows.length, 3);
  assert.ok(docsRows.every((d) => d.status === "shipped" && d.hash_status === "imported" && d.hash_sent_at));
  const first = docsRows.find((d) => d.doc_no === `H${full.wo_no}`)!;
  assert.equal(first.doc_date, "2026-10-26", "the last note's date");
  assert.match(first.internal_note, /83406 .*83413/);
  const { pendingHashNotes } = await import("@/lib/mes/hash-sync.server");
  const { getSql } = await import("@/lib/db");
  assert.deepEqual(await pendingHashNotes(await getSql(), p.plantId), [], "nothing waits to go to Hashavshevet");

  // twice: nothing new
  const again = must(await api.hashReconcile({ apply: true, rows } as never));
  assert.deepEqual(again.lines.map((l) => l.action), ["done", "done", "done", "missing"]);
  assert.equal(((await raw(`select count(*)::int as n from deliveries where plant_id = $1`, [p.plantId]))[0] as { n: number }).n, 3);
  assert.equal((await waiting()).find((r) => r.jobNo === "241107")!.qty, partRow.qty - 10);
});

test("reconcile: more left in Hashavshevet than the warehouse shows (job 188788: 23,000 in stock, 45,210 out of 50,000) — the job stays waiting with what is really left", async () => {
  const uid = `hq-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מחסן חסר" }));
  const wo = (await raw(`select w.id, w.wo_no, w.order_id from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and o.job_no = '241107'`, [p.plantId]))[0] as { id: string; wo_no: string; order_id: string };
  await raw(`update orders set qty_ordered = 50000 where id = $1`, [wo.order_id]);
  await raw(`update work_orders set qty = 23000 where id = $1`, [wo.id]);
  const res = must(await api.hashReconcile({ apply: true, rows: [{ job: wo.wo_no, cat: "part", qty: 45210, docs: [{ n: "83207", q: 45210, d: "20261006" }] }] } as never));
  assert.equal(res.lines[0]!.raised, true);
  assert.deepEqual(res.lines[0]!.after, { available: 4790, remaining: 4790 });
  const row = must(await api.listShipCandidates()).find((r) => r.jobNo === "241107")!;
  assert.deepEqual([row.qty, row.remaining], [4790, 4790]);
});

test("reconcile: a quantity with no note of its own (\"on another line of the same order\") records nothing — job 191911 (owner 15.11) showed 4,850 delivered that Hashavshevet never issued", async () => {
  const uid = `hr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל בלי תעודה" }));
  const wo = (await raw(`select w.id, w.wo_no, w.status from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and o.job_no = '241107'`, [p.plantId]))[0] as { id: string; wo_no: string; status: string };
  const before = must(await api.listShipCandidates()).find((r) => r.jobNo === "241107");
  const res = must(await api.hashReconcile({ apply: true, rows: [{ job: wo.wo_no, cat: "part", qty: 5, docs: [] }, { job: wo.wo_no, cat: "full", qty: 5, docs: [] }] } as never));
  assert.deepEqual(res.lines.map((l) => l.action), ["nodoc", "nodoc"]);
  assert.equal(((await raw(`select count(*)::int as n from deliveries where plant_id = $1`, [p.plantId]))[0] as { n: number }).n, 0);
  assert.equal(((await raw(`select count(*)::int as n from movements where work_order_id = $1 and kind in ('delivered', 'shipped')`, [wo.id]))[0] as { n: number }).n, 0);
  assert.equal(((await raw(`select status from work_orders where id = $1`, [wo.id]))[0] as { status: string }).status, wo.status);
  const after = must(await api.listShipCandidates()).find((r) => r.jobNo === "241107");
  assert.deepEqual([after?.qty, after?.remaining], [before?.qty, before?.remaining]);
});
