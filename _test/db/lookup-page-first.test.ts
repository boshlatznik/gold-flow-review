// מסך השאילתא (בעלים 4.11, "בצע הכל חוץ מ 4"): קודם בוחרים את הדף, ורק לשורות שלו מחשבים סוג, תחנה ופותח. אותן שורות באותו סדר, ואינדקס על linked.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { JOB_PAGE, jobWhere, KIND_SQL, parseJobFilters, queryJobs } from "@/lib/mes/api/lookup";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

/** הקריאה הישנה כלשונה (lookup.ts, עד 4.11): הבסיס להשוואה */
const OLD_QUERY = (clause: string, limit: number, offset: number) => `
    select j.*, count(*) over () as total from (
      select w.id, w.wo_no, ${KIND_SQL} as kind, w.status,
             (select s.center_id from route_steps s where s.work_order_id = w.id and s.status = 'active' limit 1) as station,
             o.customer, o.order_no, o.order_code, coalesce(nullif(w.comb_code, ''), o.item_code) as item_code, o.description,
             (w.qty + w.boxed_here) as qty, coalesce(w.due_date, o.due_date)::text as due_date, (w.due_date is null and o.due_waiting) as due_waiting, o.original_due_date::text as original_due_date, w.created_at::text as created_at, w.created_at as created_ts,
             (select m.display_name from people_names m where m.user_id = w.created_by and m.plant_id = w.plant_id) as created_by,
             w.linked, w.legacy_no, o.lot
      from work_orders w
      join orders o on o.id = w.order_id
      where ${clause}
      union all
      select w.id, w.wo_no, 'regular' as kind, w.status, null as station,
             o.customer, o.order_no, o.order_code, o.item_code, o.description,
             w.qty, o.due_date::text as due_date, o.due_waiting, o.original_due_date::text as original_due_date, w.created_at::text as created_at, w.created_at as created_ts,
             (select m.display_name from people_names m where m.user_id = w.created_by and m.plant_id = w.plant_id) as created_by,
             w.linked, w.legacy_no, o.lot
      from orders o
      cross join lateral (
        select o.id, o.plant_id, o.job_no as wo_no, ''::text as legacy_no, ''::text as comb_code, ''::text as linked, 0 as sheet_ups,
               (case when o.cancelled_at is not null then 'cancelled' else 'open' end)::text as status, o.qty_ordered as qty, o.created_at, o.created_by
      ) w
      where ${clause}
        and not exists (select 1 from work_orders x where x.order_id = o.id and not (x.status = 'cancelled' and x.sheet_ups > 0 and coalesce(x.legacy_no, '') = ''))
        and not exists (select 1 from wo_parts p join work_orders pw on pw.id = p.parent_wo_id where p.order_id = o.id and pw.status = 'draft')
        and not o.aux
    ) j
    order by j.created_ts desc, j.wo_no desc
    limit ${limit} offset ${offset}
`;

/** is_job נוסף 8.11 (שורת הזמנה בלי פקע, בלי כרטיס): שאר העמודות כמו בשאילתה הישנה */
const withoutIsJob = (rows: unknown[]) => (rows as Record<string, unknown>[]).map(({ is_job: _, ...row }) => row);

/** מפעל עם כל סוגי השורות של הרשימה, יותר משלושה דפים */
async function fill(tag: string, jobs = 130, waiting = 30) {
  const uid = `lq-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const plantId = must(await api.bootstrap({ plantName: `מפעל ${tag}` })).plantId;
  const past = `past-${tag}`;
  await raw(`insert into past_users (user_id, plant_id, display_name, username, source) values ($1, $2, 'עובד עבר', $3, 'legacy')`, [past, plantId, past]);
  const creator = (g: string) => `case when ${g} % 3 = 0 then '${uid}' when ${g} % 3 = 1 then '${past}' else 'gone-${tag}' end`;
  // הזמנות: הראשונות עם פקע, השאר ממתינות לפתיחה
  await raw(
    `insert into orders (id, plant_id, job_no, order_no, order_code, customer, item_code, description, lot, qty_ordered, qty_for_wo, gross_qty, due_date, original_due_date, due_waiting, created_by, created_at, per_sheet)
     select '${tag}-o' || g, $1, (800000 + g)::text, 'PO' || (g % 17), '26/' || lpad(g::text, 5, '0'), 'לקוח ' || (g % 5), 'ITEM-' || (g % 11), 'תיאור ' || g, 'lot' || (g % 3),
            1000 + g, 1000 + g, 1000 + g, current_date + (g % 40 - 20), current_date + (g % 30 - 10), g % 13 = 0,
            ${creator("g")}, now() - ((g / 2) || ' hours')::interval, 1
     from generate_series(1, ${jobs + waiting}) g`,
    [plantId],
  );
  await raw(
    `insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by, created_at, sheet_ups, legacy_no, due_date, boxed_here)
     select '${tag}-w' || g, $1, (800000 + g)::text, '${tag}-o' || g, 500 + g, 500 + g,
            (array['done', 'released', 'draft', 'held', 'cancelled'])[1 + g % 5], ${creator("g")}, now() - ((g / 2) || ' hours')::interval,
            case when g % 19 = 0 then 2 else 0 end, case when g % 7 = 0 then (800000 + g)::text else '' end,
            case when g % 11 = 0 then current_date + 3 end, case when g % 23 = 0 then 5 else 0 end
     from generate_series(1, ${jobs}) g`,
    [plantId],
  );
  // סוגים: צד ב, בן, אב (מישהו מקושר אליו), בן של קומבינציה, פקע משטח
  await raw(`update work_orders set wo_no = wo_no || 'D', linked = wo_no where id in (select '${tag}-w' || g from generate_series(1, ${jobs}) g where g % 31 = 0)`);
  await raw(`update work_orders w set linked = (800000 + g - 1)::text from generate_series(1, ${jobs}) g where w.id = '${tag}-w' || g and g % 29 = 0`);
  await raw(
    `insert into wo_parts (id, plant_id, parent_wo_id, order_id, child_wo_id, item_code, description, qty, ups)
     select '${tag}-part' || g, $1, '${tag}-w' || 19, '${tag}-o' || g, '${tag}-w' || g, 'ITEM', 'חלק', 100, 1 from generate_series(1, ${jobs}) g where g % 41 = 0`,
    [plantId],
  );
  await raw(
    `insert into pallets (id, plant_id, source_wo_id, dest_wo_id, pallet_no, qty, from_center, to_center)
     select '${tag}-pal' || g, $1, '${tag}-w' || 38, '${tag}-w' || g, (800000 + g)::text || '/1', 100, 'print', 'die' from generate_series(1, ${jobs}) g where g % 37 = 0`,
    [plantId],
  );
  // שלבים: תחנה פעילה לפתוחות, הדפסה ואז שטאנץ
  await raw(
    `insert into route_steps (id, work_order_id, seq, center_id, status)
     select '${tag}-s' || g || '-1', '${tag}-w' || g, 1, 'print', case when g % 5 = 1 and g % 2 = 0 then 'active' else 'done' end from generate_series(1, ${jobs}) g`,
  );
  await raw(
    `insert into route_steps (id, work_order_id, seq, center_id, status)
     select '${tag}-s' || g || '-2', '${tag}-w' || g, 2, 'die', case when g % 5 = 1 and g % 2 = 1 then 'active' else 'pending' end from generate_series(1, ${jobs}) g`,
  );
  // שורות שלא פקע רגילה: הזמנה שבוטלה, חומר עזר (לא ברשימה), איחוד שפורק (השורה חזרה להמתין, והפקע הבטלה ברשימה)
  await raw(`update orders set cancelled_at = now() where id in ('${tag}-o${jobs + 1}', '${tag}-o${jobs + 2}')`);
  await raw(`update orders set aux = true where id = '${tag}-o${jobs + 3}'`);
  await raw(
    `insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by, sheet_ups, comb_code) values
       ('${tag}-dissolved', $1, 'COMB/${tag}', '${tag}-o${jobs + 4}', 100, 100, 'cancelled', $2, 2, 'COMB/${tag}')`,
    [plantId, uid],
  );
  await raw(
    `insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by, sheet_ups, legacy_no) values
       ('${tag}-oldcancel', $1, 'OLD/${tag}', '${tag}-o${jobs + 5}', 100, 100, 'cancelled', $2, 2, '700')`,
    [plantId, uid],
  );
  return { uid, plantId };
}

async function scans(): Promise<Map<string, { seq: number; idx: number }>> {
  await raw(`select pg_stat_force_next_flush()`);
  const rows = (await raw(`select relname, coalesce(seq_scan, 0)::float8 as seq, coalesce(idx_scan, 0)::float8 as idx from pg_stat_user_tables`)) as { relname: string; seq: number; idx: number }[];
  return new Map(rows.map((r) => [r.relname, { seq: Number(r.seq), idx: Number(r.idx) }]));
}

test("an unfiltered search computes kind, station and who opened only for the rows of the page", async () => {
  await fill("cnt");
  const total = must(await api.searchJobs({})).total;
  assert.ok(total > JOB_PAGE * 3, `more than 3 pages (${total})`);
  const a = await scans();
  must(await api.searchJobs({}));
  const b = await scans();
  const grew = (table: string) => (b.get(table)?.seq ?? 0) + (b.get(table)?.idx ?? 0) - (a.get(table)?.seq ?? 0) - (a.get(table)?.idx ?? 0);
  // החיפוש צמוד לשורה רץ ל־40 שורות, ועוד מעט בשביל המשתמש והרשימה עצמה
  assert.ok(grew("members") <= JOB_PAGE + 5, `members looked up per page row, not per job (${grew("members")} of ${total})`);
  assert.ok(grew("past_users") <= JOB_PAGE + 5, `past_users likewise (${grew("past_users")})`);
  assert.ok(grew("route_steps") <= JOB_PAGE + 5, `route_steps likewise (${grew("route_steps")})`);
  const wholeTable = (b.get("work_orders")?.seq ?? 0) - (a.get("work_orders")?.seq ?? 0);
  assert.ok(wholeTable <= JOB_PAGE + 5, `work_orders scanned at most once per page row (${wholeTable})`);
});

test("the search for who linked to this job has its index, on plant and linked", async () => {
  const rows = (await raw(`select indexdef from pg_indexes where indexname = 'work_orders_linked_idx'`)) as { indexdef: string }[];
  assert.equal(rows.length, 1, "the index exists");
  assert.match(rows[0]!.indexdef, /work_orders[^(]*\(plant_id, linked\)$/, "plain, not partial: c.linked = w.wo_no can't prove a partial one");
  await raw(`set enable_seqscan = off`);
  try {
    const plan = (await raw(`explain select 1 from work_orders c where c.plant_id = 'p' and c.linked = '123' and c.id <> 'x'`)) as { "QUERY PLAN": string }[];
    assert.match(plan.map((p) => p["QUERY PLAN"]).join("\n"), /work_orders_linked_idx/, "the kind's last branch can use it");
  } finally {
    await raw(`reset enable_seqscan`);
  }
});

test("the same rows in the same order as the old query: first page, third page, a status filter and every other filter", async () => {
  const { uid, plantId } = await fill("same");
  await raw(`insert into customers (id, plant_id, name, agent_user_id) values ($1, $2, 'לקוח 2', $3)`, ["same-c", plantId, uid]);
  await raw(`insert into box_labels (id, plant_id, work_order_id, batch_id, box_no, box_count, qty, units_per_box, center_id, code) values ('same-b', $1, 'same-w7', 'same-batch', 1, 1, 10, 10, 'glue', 'BOXCODE7')`, [plantId]);

  const cases: [string, Record<string, unknown>, number, number][] = [
    ["page 1, no filter", {}, JOB_PAGE, 0],
    ["page 2, no filter", {}, JOB_PAGE, JOB_PAGE],
    ["page 3, no filter", {}, JOB_PAGE, JOB_PAGE * 2],
    ["past the last page", {}, JOB_PAGE, JOB_PAGE * 500],
    ["export, everything", {}, 5000, 0],
    ["status released", { status: ["released"] }, JOB_PAGE, 0],
    ["status released, page 2", { status: ["released"] }, 10, 10],
    ["status open", { status: ["open"] }, JOB_PAGE, 0],
    ["status cancelled and open", { status: ["cancelled", "open"] }, JOB_PAGE, 0],
    ["status draft and held", { status: ["draft", "held"] }, JOB_PAGE, 0],
    ["free text", { q: "ITEM-3" }, JOB_PAGE, 0],
    ["free text on a job number", { q: "8000" }, JOB_PAGE, 0],
    ["job number", { woNo: "80002" }, JOB_PAGE, 0],
    ["relation combination", { relation: "combo" }, JOB_PAGE, 0],
    ["relation child", { relation: "child" }, JOB_PAGE, 0],
    ["relation parent", { relation: "parent" }, JOB_PAGE, 0],
    ["relation plain", { relation: "plain" }, JOB_PAGE, 0],
    ["customer", { customer: "לקוח 2" }, JOB_PAGE, 0],
    ["order number", { orderNo: "PO3" }, JOB_PAGE, 0],
    ["item", { item: "ITEM-5" }, JOB_PAGE, 0],
    ["description", { description: "תיאור 1" }, JOB_PAGE, 0],
    ["station", { station: "die" }, JOB_PAGE, 0],
    ["pallet code", { code: "800037/1" }, JOB_PAGE, 0],
    ["box label code", { code: "BOXCODE7" }, JOB_PAGE, 0],
    ["from a date", { from: new Date(Date.now() - 20 * 3_600_000).toISOString().slice(0, 10) }, JOB_PAGE, 0],
    ["until a date", { to: new Date(Date.now() - 24 * 3_600_000).toISOString().slice(0, 10) }, JOB_PAGE, 0],
    ["who opened", { user: "עובד עבר" }, JOB_PAGE, 0],
    ["several together", { q: "ITEM", status: ["released", "done"], customer: "לקוח" }, JOB_PAGE, 0],
  ];
  const kinds = new Set<string>();
  const stations = new Set<string>();
  const statuses = new Set<string>();
  const openers = new Set<string>();
  let nonEmpty = 0;
  for (const [name, input, limit, offset] of cases) {
    const f = parseJobFilters(input);
    const { clause, params } = jobWhere(plantId, f);
    const before = (await raw(OLD_QUERY(clause, limit, offset), params)) as Record<string, unknown>[];
    const after = withoutIsJob(await queryJobs(plantId, f, limit, offset));
    assert.deepEqual(after, before, name);
    if (before[0]) assert.deepEqual(Object.keys(after[0]!), Object.keys(before[0]), `${name}: the same columns in the same order`);
    if (before.length) nonEmpty += 1;
    for (const r of after) {
      kinds.add(String(r.kind));
      stations.add(String(r.station));
      statuses.add(String(r.status));
      openers.add(String(r.created_by));
    }
  }
  assert.ok(nonEmpty >= cases.length - 1, `the filters found rows (${nonEmpty} of ${cases.length})`);
  // הקבועה מכסה את כל השורות, אחרת ההשוואה לא אומרת כלום
  assert.deepEqual([...kinds].sort(), ["child", "combo", "combo-child", "pallet", "parent", "regular", "side-b"]);
  assert.deepEqual([...statuses].sort(), ["cancelled", "done", "draft", "held", "open", "released"]);
  assert.ok(stations.has("print") && stations.has("die") && stations.has("null"), `stations (${[...stations]})`);
  assert.ok(openers.has("עובד עבר") && openers.has("null"), `who opened (${[...openers]})`);

  // חיפוש של סוכן מכירות: רק הלקוחות שלו
  const f = { ...parseJobFilters({}), agent: uid };
  const { clause, params } = jobWhere(plantId, f);
  const before = (await raw(OLD_QUERY(clause, JOB_PAGE, 0), params)) as Record<string, unknown>[];
  assert.ok(before.length > 0);
  assert.deepEqual(withoutIsJob(await queryJobs(plantId, f, JOB_PAGE, 0)), before, "agent scope");

  // מפעל אחר לא נכנס
  const other = await fill("other", 3, 5);
  const mine = (await queryJobs(plantId, parseJobFilters({}), 5000, 0)) as unknown as { id: string }[];
  assert.ok(!mine.some((r) => r.id.startsWith("other-")));
  asUser(other.uid);
  const theirs = must(await api.searchJobs({}));
  assert.ok(theirs.rows.every((r) => !r.id.startsWith("same-")));
});

test("the screen's search: pages, total and the row of a waiting order stay as they were", async () => {
  await fill("api");
  const first = must(await api.searchJobs({}));
  assert.equal(first.rows.length, JOB_PAGE);
  assert.equal(first.page, 1);
  assert.equal(first.pageSize, JOB_PAGE);
  const third = must(await api.searchJobs({ page: 3 }));
  assert.equal(third.page, 3);
  assert.equal(third.total, first.total, "the same total on every page");
  assert.equal(third.rows.length, JOB_PAGE);
  const seen = new Set(first.rows.map((r) => r.id));
  assert.ok(third.rows.every((r) => !seen.has(r.id)), "another page, other rows");
  const all = must(await api.exportJobs({}));
  assert.equal(all.length, first.total, "the export has everything");
  const waiting = all.find((r) => r.id === "api-o140")!;
  assert.equal(waiting.status, "open");
  assert.equal(waiting.kind, "regular");
  assert.equal(waiting.station, "");
  assert.equal(all.find((r) => r.id === "api-o133"), undefined, "an auxiliary item isn't in the list");
  assert.equal(all.find((r) => r.id === "api-o131")?.status, "cancelled", "a cancelled order is");
  assert.equal(all.find((r) => r.id === "api-dissolved")?.status, "cancelled");
  assert.equal(all.find((r) => r.id === "api-o134")?.status, "open", "a dissolved combination's line is waiting again");
  assert.equal(all.find((r) => r.id === "api-o135"), undefined, "a cancelled copy from the old system still holds its line");
  const sheet = all.find((r) => r.woNo === "800019")!;
  assert.equal(sheet.kind, "combo");
  const side = all.find((r) => r.woNo === "800031D")!;
  assert.equal(side.kind, "side-b");
});
