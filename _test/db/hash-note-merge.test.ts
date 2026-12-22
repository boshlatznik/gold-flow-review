// תעודה אחת בחשבשבת = מסמך אחד כאן (בעלים 3.11: "תאחד למסמך אחד את כל המסמכים המיותרים")
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { planNoteMerge, notesInText, type MergeDoc } from "@/lib/mes/rules/hash-note-merge";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const doc = (no: string, note: string, job: string, qty: number, itemCode = "BOX1480"): MergeDoc => ({
  id: no,
  docNo: no,
  customer: "נהג לדוגמה",
  internalNote: note,
  attached: "",
  lines: [{ id: `l-${no}`, itemCode, jobNo: job, qty }],
});
const say = (n: string, q: number) => `יצא בחשבשבת: ${n} (${q.toLocaleString("en-US")}, 02.11.26)`;

async function plant(name: string) {
  const uid = `nm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  const jobs = (await raw(`select w.wo_no, o.job_no from work_orders w join orders o on o.id = w.order_id where w.plant_id = $1 and o.job_no in ('241101', '241107')`, [p.plantId])) as { wo_no: string; job_no: string }[];
  // בנתוני הדוגמה הן של לקוחות שונים, ומסמך אחד הוא של לקוח אחד
  await raw(`update orders set customer = 'נהג לדוגמה' where plant_id = $1 and job_no in ('241101', '241107')`, [p.plantId]);
  return { uid, plantId: p.plantId, a: jobs.find((j) => j.job_no === "241101")!.wo_no, b: jobs.find((j) => j.job_no === "241107")!.wo_no };
}

test("merge plan: only what is one note beyond doubt", () => {
  const box = (qty: number, details: string, base: string, key = "BOX1480") => ({ key, qty, details, base });
  // 83482: מכסה + תחתית
  const clean = planNoteMerge({ n: "83482", d: "20261102", lines: [box(10475, "HONEY SWEET - מכסה", "191163"), box(10550, "HONEY SWEET - תחתית", "191164")] }, [doc("H191163", say("83482", 10475), "191163", 10475), doc("H191164", say("83482", 10550), "191164", 10550)], false);
  assert.equal(clean.action, "merge");
  if (clean.action === "merge") {
    assert.equal(clean.docNo, "H83482");
    assert.equal(clean.note, "יצא בחשבשבת: 83482 (21,025, 02.11.26)");
    assert.deepEqual(clean.lines.map((l) => l.details), ["HONEY SWEET - מכסה", "HONEY SWEET - תחתית"]);
    assert.deepEqual(clean.extra, []);
  }
  // 83462: שורה אחת של 3,660 בחשבשבת, ושתי פקעות שרשומות עליה — כמות שנרשמה פעמיים, לא שתי שורות
  const twice = planNoteMerge({ n: "83462", d: "20261029", lines: [box(3660, "הוודי", "187197", "BOX1198")] }, [doc("H187197", say("83462", 3660), "187197", 3660, "BOX1198"), doc("H187197Z1", say("83462", 3660), "187197Z1", 3660, "BOX1198")], false);
  assert.equal(twice.action, "blocked");
  // H163491: מחזיק כמה תעודות
  const many = planNoteMerge({ n: "83400", d: "20261025", lines: [box(5000, "", "163491"), box(9600, "", "180052")] }, [doc("H163491", "יצא בחשבשבת: 83096 (2,500, 28.09.26) · 83400 (5,000, 25.10.26)", "163491", 5000), doc("H180052", say("83400", 9600), "180052", 9600)], false);
  assert.equal(many.action, "blocked");
  // 83370: מסמכי C על שתיים מארבע השורות, הפקע בלי ה־C
  const combo = planNoteMerge({ n: "83370", d: "20261021", lines: [box(1210, "BOX-REV.08", "191990", "YO-1"), box(1210, "STAGE-REV.08", "191991", "YO-1"), box(168, "BOX-REV.07", "191992", "YO-2"), box(168, "STAGE-REV.07", "191993", "YO-2")] }, [doc("H191990C", say("83370", 1210), "191990C", 1210, "YO-1C"), doc("H191992C", say("83370", 168), "191992C", 168, "YO-2C")], false);
  assert.equal(combo.action, "merge");
  if (combo.action === "merge") {
    assert.deepEqual(combo.lines.map((l) => l.details), ["BOX-REV.08", "BOX-REV.07"]);
    assert.equal(combo.extra.length, 2, "the rest of the note is shown");
  }
  // 80299: השורה בחשבשבת על מספר אחר, אותו פריט ואותה כמות
  const custr = planNoteMerge({ n: "80299", d: "20261029", lines: [box(50000, "", "192353", "IM#254872/524206"), box(30000, "", "192355", "IM#328269/688108")] }, [doc("H191744", say("80299", 50000), "191744", 50000, "IM#254872"), doc("H191748", say("80299", 30000), "191748", 30000, "IM#328269/688108")], false);
  assert.equal(custr.action, "merge");
  // הערה שנערכה ביד, מספר תפוס, לקוח אחר, מסמך אחד
  assert.equal(notesInText("להתקשר לפני הגעה"), null);
  assert.equal(planNoteMerge({ n: "9", d: "20261102", lines: [box(5, "", "1"), box(5, "", "2")] }, [doc("H1", "להתקשר", "1", 5), doc("H2", say("9", 5), "2", 5)], false).action, "blocked");
  const two = [doc("H1", say("9", 5), "1", 5), doc("H2", say("9", 5), "2", 5)];
  const lines = [box(5, "", "1"), box(5, "", "2")];
  assert.equal(planNoteMerge({ n: "9", d: "20261102", lines }, two, true).action, "blocked");
  assert.equal(planNoteMerge({ n: "9", d: "20261102", lines }, [two[0]!, { ...two[1]!, customer: "אחר" }], false).action, "blocked");
  assert.equal(planNoteMerge({ n: "9", d: "20261102", lines }, [two[0]!], false).action, "alone");
  assert.equal(planNoteMerge({ n: "9", d: "20261102", lines }, [{ ...two[0]!, attached: "יש לו אישור מסירה" }, two[1]!], false).action, "blocked");
});

test("reconcile: two jobs on one Hashavshevet note make one document with two lines and their details; the same file twice records once", async () => {
  const { plantId, a, b } = await plant("מפעל תעודה אחת");
  const rows = [
    { job: a, cat: "part", qty: 7, details: "HONEY SWEET - מכסה", docs: [{ n: "83482", q: 7, d: "20261102" }] },
    { job: b, cat: "part", qty: 3, details: "HONEY SWEET - תחתית", docs: [{ n: "83482", q: 3, d: "20261102" }] },
  ];
  must(await api.hashReconcile({ apply: true, rows } as never));
  const docs = (await raw(`select id, doc_no, hash_note_no, internal_note, hash_status from deliveries where plant_id = $1`, [plantId])) as { id: string; doc_no: string; hash_note_no: string; internal_note: string; hash_status: string }[];
  assert.deepEqual(docs.map((d) => d.doc_no), ["H83482"], "one note, one document");
  assert.equal(docs[0]!.hash_note_no, "83482");
  assert.equal(docs[0]!.internal_note, "יצא בחשבשבת: 83482 (10, 02.11.26)");
  assert.equal(((await raw(`select count(*)::int as n from delivery_stock_moves where delivery_id = $1`, [docs[0]!.id]))[0] as { n: number }).n, 2);

  const again = must(await api.hashReconcile({ apply: true, rows } as never));
  assert.deepEqual(again.lines.map((l) => l.action), ["done", "done"]);
  assert.equal(((await raw(`select count(*)::int as n from delivery_lines where delivery_id = $1`, [docs[0]!.id]))[0] as { n: number }).n, 2);

  const desk = must(await api.getDeliveryDesk(docs[0]!.id as never));
  assert.deepEqual(desk.lines.map((l) => [l.qty, l.details]), [[7, "HONEY SWEET - מכסה"], [3, "HONEY SWEET - תחתית"]], "the drawer shows them");
  const printed = must(await api.getDelivery(docs[0]!.id as never));
  assert.deepEqual(printed.lines.map((l) => l.details), ["HONEY SWEET - מכסה", "HONEY SWEET - תחתית"], "the print shows them");
});

test("merge: one document, stock and what's left don't move, nothing goes to Hashavshevet, the old job can't be recorded again, and it all comes back", async () => {
  const { plantId, a, b } = await plant("מפעל איחוד תעודות");
  // כמו על האתר החי: מסמך H<פקע> לכל פקע, עם המספר רק בהערה. שתי תעודות בקובץ שומרות על H<פקע>, ואז ההערה מצטמצמת למספר אחד
  must(await api.hashReconcile({ apply: true, rows: [
    { job: a, cat: "part", qty: 7, docs: [{ n: "83482", q: 7, d: "20261102" }, { n: "1", q: 0, d: "20261102" }] },
    { job: b, cat: "part", qty: 3, docs: [{ n: "83482", q: 3, d: "20261102" }, { n: "1", q: 0, d: "20261102" }] },
  ] } as never));
  await raw(`update deliveries set internal_note = regexp_replace(internal_note, ' · 1 .*$', ''), doc_date = '2026-11-02' where plant_id = $1`, [plantId]);

  const docsNow = async () => (await raw(`select id, doc_no, internal_note, hash_status, hash_sent_at is not null as sent, status from deliveries where plant_id = $1 order by doc_no`, [plantId])) as { id: string; doc_no: string; internal_note: string; hash_status: string; sent: boolean; status: string }[];
  const stockNow = async () => raw(`select order_id, job_no, sum(qty)::int as q from delivery_stock_moves where plant_id = $1 group by 1, 2 order by 2`, [plantId]);
  const waiting = async () => must(await api.listShipCandidates()).map((r) => [r.jobNo, r.qty, r.remaining]);
  const before = { docs: await docsNow(), stock: await stockNow(), waiting: await waiting() };
  assert.equal(before.docs.length, 2);

  const notes = [{ n: "83482", d: "20261102", lines: [{ key: "x", qty: 7, details: "מכסה", base: a }, { key: "x", qty: 3, details: "תחתית", base: b }] }];
  const merge = (apply: boolean) => api.hashNoteMerge({ apply, notes, details: [] } as never);
  const preview = must(await merge(false));
  assert.deepEqual(preview.lines.map((l) => [l.action, l.docNo]), [["merge", "H83482"]]);
  assert.equal((await docsNow()).length, 2, "a preview writes nothing");

  must(await merge(true));
  const merged = await docsNow();
  assert.deepEqual(merged.map((d) => [d.doc_no, d.status, d.hash_status, d.sent, d.internal_note]), [["H83482", "shipped", "imported", true, "יצא בחשבשבת: 83482 (10, 02.11.26)"]]);
  const desk = must(await api.getDeliveryDesk(merged[0]!.id as never));
  assert.deepEqual(desk.lines.map((l) => [l.qty, l.details]), [[7, "מכסה"], [3, "תחתית"]]);
  assert.equal(desk.moves.length, 2, "the stock moves came along");
  assert.ok(desk.events.some((e) => e.action === "merge" && e.detail.includes(`H${a}`)), "the history says what was merged");
  assert.deepEqual(await stockNow(), before.stock, "the stock journal is the same");
  assert.deepEqual(await waiting(), before.waiting, "the waiting list and what's left are the same");
  const { pendingHashNotes } = await import("@/lib/mes/hash-sync.server");
  assert.deepEqual(await pendingHashNotes(await getSql(), plantId), [], "nothing goes to Hashavshevet");

  // the old file again: recorded once
  const again = must(await api.hashReconcile({ apply: true, rows: [{ job: a, cat: "part", qty: 7, docs: [{ n: "83482", q: 7, d: "20261102" }] }] } as never));
  assert.deepEqual(again.lines.map((l) => l.action), ["done"]);
  assert.deepEqual(must(await merge(true)).lines.map((l) => l.action), ["done"]);
  assert.equal((await docsNow()).length, 1);

  // undo
  const log = must(await api.hashNoteMergeLog());
  assert.equal(log.length, 1);
  must(await api.hashNoteMergeUndo(log[0]!.id as never));
  const back = await docsNow();
  assert.deepEqual(back.map((d) => [d.id, d.doc_no, d.internal_note]), before.docs.map((d) => [d.id, d.doc_no, d.internal_note]));
  assert.deepEqual(await stockNow(), before.stock);
  assert.deepEqual(await waiting(), before.waiting);
  for (const d of back) {
    const one = must(await api.getDeliveryDesk(d.id as never));
    assert.equal(one.lines.length, 1);
    assert.equal(one.moves.length, 1);
    assert.equal(((await raw(`select details from delivery_lines where id = $1`, [one.lines[0]!.id]))[0] as { details: string }).details, "");
  }
  assert.equal((await api.hashNoteMergeUndo(log[0]!.id as never)).ok, false, "only once");
  // and it can be merged again
  must(await merge(true));
  assert.equal((await docsNow()).length, 1);
});

test("undo of a merge saved before migration 0297: the snapshot has no delivery_method, and the restored documents get 'delivery', never null", async () => {
  const { plantId, a, b } = await plant("מפעל תמונת מצב ישנה");
  must(await api.hashReconcile({ apply: true, rows: [
    { job: a, cat: "part", qty: 7, docs: [{ n: "83482", q: 7, d: "20261102" }, { n: "1", q: 0, d: "20261102" }] },
    { job: b, cat: "part", qty: 3, docs: [{ n: "83482", q: 3, d: "20261102" }, { n: "1", q: 0, d: "20261102" }] },
  ] } as never));
  await raw(`update deliveries set internal_note = regexp_replace(internal_note, ' · 1 .*$', ''), doc_date = '2026-11-02' where plant_id = $1`, [plantId]);
  const notes = [{ n: "83482", d: "20261102", lines: [{ key: "x", qty: 7, details: "מכסה", base: a }, { key: "x", qty: 3, details: "תחתית", base: b }] }];
  must(await api.hashNoteMerge({ apply: true, notes, details: [] } as never));
  // a snapshot as it was written before the column existed: no delivery_method in any original
  await raw(
    `update hash_note_merges set snapshot = jsonb_set(snapshot, '{originals}', (select coalesce(jsonb_agg(o - 'delivery_method'), '[]'::jsonb) from jsonb_array_elements(snapshot->'originals') o)) where plant_id = $1`,
    [plantId],
  );
  const snap = ((await raw(`select snapshot from hash_note_merges where plant_id = $1`, [plantId]))[0] as { snapshot: { originals: Record<string, unknown>[] } }).snapshot;
  assert.ok(snap.originals.length >= 2 && snap.originals.every((o) => !("delivery_method" in o)), "the snapshot has no delivery_method");
  must(await api.hashNoteMergeUndo(must(await api.hashNoteMergeLog())[0]!.id as never));
  const back = (await raw(`select doc_no, delivery_method from deliveries where plant_id = $1 order by doc_no`, [plantId])) as { doc_no: string; delivery_method: string | null }[];
  assert.equal(back.length, 2, "both documents are back");
  assert.deepEqual(back.map((d) => d.delivery_method), ["delivery", "delivery"], "restored with 'delivery', never null");
});

test("merge: a sales manager can't; details for a document that doesn't merge, and their undo", async () => {
  const { uid, plantId, a } = await plant("מפעל פרטים");
  must(await api.hashReconcile({ apply: true, rows: [{ job: a, cat: "part", qty: 1, docs: [{ n: "70001", q: 1, d: "20261101" }, { n: "70002", q: 0, d: "20261101" }] }] } as never));
  const line = (await raw(`select l.id, l.job_no from delivery_lines l join deliveries d on d.id = l.delivery_id where d.plant_id = $1`, [plantId]))[0] as { id: string; job_no: string };
  const input = { apply: true, notes: [], details: [{ job: line.job_no, details: "BOX-REV.08" }] } as never;
  const sales = `nm-s-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'מוכר', $2, true)`, [sales, `${sales}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, 'מוכר', 'manager', 'sales,admin')`, [sales, plantId]);
  asUser(sales);
  assert.equal((await api.hashNoteMerge(input)).ok, false);
  asUser(uid);
  assert.equal(must(await api.hashNoteMerge(input)).detailsFilled, 1);
  const details = async () => ((await raw(`select details from delivery_lines where id = $1`, [line.id]))[0] as { details: string }).details;
  assert.equal(await details(), "BOX-REV.08");
  must(await api.hashNoteMergeUndo(must(await api.hashNoteMergeLog())[0]!.id as never));
  assert.equal(await details(), "");
});

test("migration: a document holding one note gets its number; a number on two documents waits for the merge", async () => {
  const { plantId, a, b } = await plant("מפעל מילוי מספרים");
  const fs = await import("node:fs");
  const m = /with single as[\s\S]*?where d\.id = named\.id;/.exec(fs.readFileSync("migrations/0152_hash_note_merge.sql", "utf8"))!;
  const rows = [
    { job: a, cat: "part", qty: 1, docs: [{ n: "5", q: 1, d: "20261102" }, { n: "0", q: 0, d: "20261102" }] },
    { job: b, cat: "part", qty: 1, docs: [{ n: "5", q: 1, d: "20261102" }, { n: "0", q: 0, d: "20261102" }] },
  ];
  must(await api.hashReconcile({ apply: true, rows } as never));
  await raw(`update deliveries set internal_note = regexp_replace(internal_note, ' · 0 .*$', '') where plant_id = $1`, [plantId]);
  const rest = (await raw(`select w.wo_no from work_orders w where w.plant_id = $1 and w.wo_no not in ($2, $3) limit 2`, [plantId, a, b])) as { wo_no: string }[];
  must(await api.hashReconcile({ apply: true, rows: [{ job: rest[0]!.wo_no, cat: "part", qty: 1, docs: [{ n: "6", q: 1, d: "20261102" }] }] } as never));
  await raw(`update deliveries set hash_note_no = '', doc_no = 'H-one' where plant_id = $1 and hash_note_no = '6'`, [plantId]);
  await raw(m[0]);
  const docs = (await raw(`select doc_no, hash_note_no from deliveries where plant_id = $1 order by doc_no`, [plantId])) as { doc_no: string; hash_note_no: string }[];
  assert.deepEqual(docs.map((d) => [d.doc_no.startsWith("H-one") ? "one" : "two", d.hash_note_no]).sort(), [["one", "6"], ["two", ""], ["two", ""]]);
});
