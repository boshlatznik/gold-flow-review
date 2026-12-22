// Dies PR A3 (23.11.2026): חיפוש עבודות והזמנות לפי מספר מבלט — /lookup (searchJobs), searchWos, ספר ההזמנות (listOpenedOrders).
// jobDotKeys (JS) ו־mes_job_dot_keys (SQL, מיגרציה 0307) מוסכמות על אותן שורות; ההתאמה נשענת על מפתח אחד לכל כתיב (dotKey).
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { jobDotKeys } from "@/lib/mes/api/dies";
import { dieSearchKeys } from "@/lib/mes/rules/die-search";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("search keys: a die number in any spelling is one key; digits-only also finds the lettered spelling (5+ digits, or a letter and 4 digits); words and short numbers never turn into a die search", () => {
  assert.deepEqual(dieSearchKeys("167333"), ["167333"]);
  assert.deepEqual(dieSearchKeys("DOT167333"), ["167333"]);
  assert.deepEqual(dieSearchKeys(" dot 167333 "), ["167333"]);
  assert.deepEqual(dieSearchKeys("167-333"), ["167333"]);
  assert.deepEqual(dieSearchKeys("X3695"), ["X3695"]);
  assert.deepEqual(dieSearchKeys("x-3695"), ["X3695"]);
  assert.deepEqual(dieSearchKeys("DGLX3695"), ["DGLX3695", "X3695"]);
  assert.deepEqual(dieSearchKeys("MY171593"), ["MY171593", "171593"]);
  assert.deepEqual(dieSearchKeys("3695"), ["3695"], "exact only: 3695 is not asked to find X3695");
  for (const none of ["", "לקוח ג", "570", "ab", "BOX"]) assert.deepEqual(dieSearchKeys(none), [], none);
});

const jobNo = () => String(800000 + Math.floor(Math.random() * 99999));
type Fix = { orderId: string; woId: string | null; no: string };

async function setup() {
  const owner = `js-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: "מפעל חיפוש מבלט" }));
  const make = async (o: { customer?: string; description?: string; itemCode?: string; traitsDot?: string; dieTool?: string; details?: string; job?: boolean; status?: string }): Promise<Fix> => {
    const no = jobNo();
    const { id: orderId } = must(await api.createOrder({ jobNo: no, orderNo: `PO-${no}`, customer: o.customer ?? "לקוח חיפוש", itemCode: o.itemCode ?? `IT-${no}`, description: o.description ?? "מוצר", qty: 1000, gross: 1000, dueDate: "2026-12-01" }));
    if (o.traitsDot) await raw(`update orders set center_traits = $2 where id = $1`, [orderId, JSON.stringify({ die: { dot: o.traitsDot } })]);
    if (o.dieTool) await raw(`update orders set spec = $2 where id = $1`, [orderId, JSON.stringify({ dieTool: o.dieTool })]);
    if (o.details) await raw(`update orders set details = $2 where id = $1`, [orderId, o.details]);
    let woId: string | null = null;
    if (o.job !== false) {
      woId = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000 })).id;
      must(await api.saveRoute({ woId, centers: ["print", "die"] }));
      must(await api.releaseWork([woId]));
      if (o.status) await raw(`update work_orders set status = $2 where id = $1`, [woId, o.status]);
    }
    return { orderId, woId, no };
  };
  return { p, make };
}

test("/lookup, searchWos and the order book find every job and order by die number — any spelling, any of several dies — open first, then history; a job without that die is not found", async () => {
  const { make } = await setup();
  const a = await make({ traitsDot: "DOT167333" }); // the die on the station trait
  const b = await make({ details: "מבלט X3695 חדש" }); // a die in the order line's details (the #99 path)
  const c = await make({ traitsDot: "DOT170001", description: "קופסה, מבלט שני DOT167333" }); // two dies: either finds it
  const closed = await make({ traitsDot: "DOT167333", status: "done" }); // history
  const cancelled = await make({ traitsDot: "167333", status: "cancelled" });
  const orderOnly = await make({ traitsDot: "Dot 167333", job: false }); // an order that is not opened yet: no work order
  const spelled = await make({ dieTool: "167-333" }); // the spec's tool field, a hyphen
  const lettered = await make({ traitsDot: "MY167333" }); // lettered spelling: found by the digits
  const dotItem = await make({ itemCode: "DOT167333" }); // item code is a DOT: match
  const other = await make({ traitsDot: "DOT555555" });
  const plain = await make({});

  const jobs = async (q: string) => must(await api.searchJobs({ q, page: 1 }));
  const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
  const hits167 = await jobs("167333");
  const found = new Set(hits167.rows.map((r) => r.woNo));
  for (const f of [a, c, closed, cancelled, spelled, dotItem, lettered]) assert.ok(found.has(f.no) || (f.woId && ids(hits167.rows).includes(f.woId)), `167333 finds ${f.no}`);
  assert.ok(hits167.rows.some((r) => r.orderOnly && r.woNo === orderOnly.no), "the order with no work order yet");
  for (const f of [b, other, plain]) assert.equal(hits167.rows.some((r) => r.id === f.woId || r.woNo === f.no), false, `167333 does not find ${f.no}`);
  // open first, then history (done / cancelled)
  const firstClosed = hits167.rows.findIndex((r) => r.status === "done" || r.status === "cancelled");
  assert.ok(firstClosed > 0, "there is history");
  assert.equal(hits167.rows.slice(firstClosed).every((r) => r.status === "done" || r.status === "cancelled"), true, "no open job after the first closed one");
  // every spelling is the same search
  for (const q of ["DOT167333", "dot 167333", "Dot-167333", "167-333", " 167333 "]) assert.deepEqual(ids((await jobs(q)).rows), ids(hits167.rows), q);
  // the other die of a two-die job
  assert.ok((await jobs("170001")).rows.some((r) => r.id === c.woId));
  // a letter and four digits: the full key; 3695 alone is not asked to find it
  for (const q of ["X3695", "x3695", "x-3695"]) assert.deepEqual(ids((await jobs(q)).rows), [b.woId], q);
  assert.equal((await jobs("3695")).rows.some((r) => r.id === b.woId), false);
  // the digits finds a lettered spelling
  const lettered2 = await make({ traitsDot: "MY171593" });
  assert.deepEqual(ids((await jobs("171593")).rows), [lettered2.woId]);
  // each hit that has a die says which, and links to the warehouse card when there is one
  must(await api.addDie({ dot: "DOT167333", location: "מדף 4", strip: "", stripLocation: "", arrivedOn: "", knife: "", note: "" }));
  const again = await jobs("167333");
  const row = again.rows.find((r) => r.id === a.woId)!;
  assert.equal(row.dot, "DOT167333");
  assert.ok(row.dieId, "the die card exists");
  assert.equal(again.rows.find((r) => r.id === plain.woId), undefined);
  // the older searches still work
  assert.deepEqual(ids((await jobs(plain.no)).rows), [plain.woId]);

  // searchWos (the same lookup behind the floor / tablet search)
  const wos = must(await api.searchWos("167333"));
  assert.ok([a, c, closed, cancelled, spelled, dotItem].every((f) => wos.some((h) => h.id === f.woId)));
  assert.equal(wos.some((h) => h.id === b.woId || h.id === other.woId), false);
  const firstClosedWo = wos.findIndex((h) => h.status === "done" || h.status === "cancelled");
  assert.equal(wos.slice(firstClosedWo).every((h) => h.status === "done" || h.status === "cancelled"), true);
  assert.ok(must(await api.searchWos("X3695")).some((h) => h.id === b.woId));
  assert.equal(must(await api.searchWos("100%")).length, 0);

  // the order book: the die in any line of the order, including an order that is not opened as a job
  const book = must(await api.listOpenedOrders({ q: "X3695", page: 1 }));
  const bOrder = ((await raw(`select order_code from orders where id = $1`, [b.orderId])) as { order_code: string }[])[0]!.order_code;
  assert.deepEqual(book.rows.map((r) => r.orderCode), [bOrder]);
  const bookTwo = must(await api.listOpenedOrders({ q: "170001", page: 1 }));
  assert.equal(bookTwo.rows.some((r) => r.jobNos.includes(c.no)), true);
});

test("JS jobDotKeys and SQL mes_job_dot_keys agree on the same rows — traits, tool, descriptions, details, item codes, broken JSON", async () => {
  const rows: { item_code: string; description: string; details: string; center_traits: string; spec: string }[] = [
    { item_code: "IT-1", description: "מוצר", details: "", center_traits: JSON.stringify({ die: { dot: "DOT167333" } }), spec: "{}" },
    { item_code: "IT-2", description: "מוצר", details: "", center_traits: "{}", spec: JSON.stringify({ dieTool: " x-3695 " }) },
    { item_code: "IT-3", description: "קופסה Dot 164433 ו־DOT-12345a", details: "מבלט: PAC STAGE, V1210\\V1040\\US10,WHITE - DGLW6583", center_traits: "{}", spec: "{}" },
    { item_code: "DOT68997", description: "x", details: "", center_traits: "{}", spec: "{}" },
    { item_code: "dot -  12345", description: "x", details: "", center_traits: "{}", spec: "{}" },
    { item_code: "IT-6", description: "מבלט DGLW6583", details: "MY171593B ועוד", center_traits: JSON.stringify({ die: { dot: "" } }), spec: JSON.stringify({ dieTool: "LBL-12" }) },
    { item_code: "IT-7", description: "dot 123 קצר", details: "מבלט 4567", center_traits: "not json", spec: "{broken" },
    { item_code: "IT-8", description: "מבלטdot123456", details: "mydot123456", center_traits: JSON.stringify({ die: { dot: 5 } }), spec: JSON.stringify({ dieTool: 77777 }) },
    { item_code: "IT-9", description: "", details: "", center_traits: "", spec: "" },
    { item_code: "IT-10", description: "dgly1234x ושם מבלט מוזר - W9206", details: "מבלט: 161567 / DGLX2542", center_traits: JSON.stringify({ other: { dot: "DOT999999" } }), spec: "{}" },
    { item_code: "IT-11", description: "DOT 0570 ו־DOT137159*", details: "DOT:167203", center_traits: JSON.stringify({ die: { dot: "dot 0570" } }), spec: "{}" },
  ];
  for (const r of rows) {
    const js = [...jobDotKeys(r)].sort();
    const sql = (((await raw(`select mes_job_dot_keys($1, $2, $3, $4, $5) as k`, [r.center_traits, r.spec, r.description, r.details, r.item_code])) as { k: string[] }[])[0]!.k ?? []).slice().sort();
    assert.deepEqual(sql, js, JSON.stringify(r));
  }
  // null columns
  assert.deepEqual((((await raw(`select mes_job_dot_keys(null, null, null, null, null) as k`)) as { k: string[] }[])[0]!.k ?? []), []);
  // the search keys: the keys, and the die digits of each
  const sk = ((await raw(`select mes_job_search_keys($1, '{}', 'מבלט DGLX3695', 'MY171593', 'IT') as k`, ["{}"])) as { k: string[] }[])[0]!.k.slice().sort();
  assert.deepEqual(sk, ["171593", "DGLX3695", "MY171593", "X3695"]);
});

test("a few hundred orders: the die search answers in under a second, and the index on the same expression exists", async () => {
  const { p } = await setup();
  const rowsSql = Array.from({ length: 400 }, (_, i) => `('perf-${i}', '${p.plantId}', '${900000 + i}', 'PO-${900000 + i}', 'לקוח ${i % 20}', 'IT-${i}', 'מוצר ${i}', 100, 1, 100, 100, '2026-12-01', 'x', '${JSON.stringify({ die: { dot: `DOT${100000 + (i % 50)}` } })}')`).join(",");
  await raw(
    `insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, per_sheet, qty_for_wo, gross_qty, due_date, created_by, center_traits) values ${rowsSql}`,
  );
  const started = Date.now();
  const res = must(await api.searchJobs({ q: "100007", page: 1 }));
  assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`);
  assert.equal(res.rows.length, 8, "400 orders / 50 dies");
  const book = must(await api.listOpenedOrders({ q: "100007", page: 1 }));
  assert.ok(book.rows.length <= 8);
  // the index exists, on the same expression the query uses
  const idx = (await raw(`select indexdef from pg_indexes where indexname = 'orders_die_search_idx'`)) as { indexdef: string }[];
  assert.equal(idx.length, 1);
  assert.match(idx[0]!.indexdef, /gin .*mes_job_search_keys\(center_traits, spec, description, details, item_code\)/);
});
