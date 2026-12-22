// מיגרציה 0340 (בעלים 6.12.2026, 192380 / 73/051158 של לקוח ד): "תעביר הכל כמו שהספק הוציא ללא הבלאגן שעשה עובד!".
// 0339 נרשמה כמורצת ולא שינתה כלום: היא ציפתה ל־7 משטחים באיחוד של /1, ובפועל (db-read pallets-192380-merge, 6.12 13:25) עובד איחד
// את /2…/13 (12 × 252) לתוך /1 שהיו בו 252 → 3,276; אחרי זה "תחילת דיווח", "קידום" + ביטול, שישה משטחים של 252 (/1/1…/1/6, על M00366),
// ו"עצירה". הבדיקה בונה את המצב הזה בדרך שבה נוצר (שלב הספק s-2d82637e, מכונת אמג'ד של ג.ר. אריזות), ומריצה את 0339 (לא עושה כלום) ואת 0340.
// הבעלים, בסוף: "192380/7 לא אצלנו, הוא נשאר אצל אמג'ד. יש לנו רק מה שבתמונות (/8–/17). תתקן: לשנות ניתוב ולבטל אריזה לפקע הזאת."
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asUser, getSql, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet, mergePallets } from "@/lib/mes/pallet-api";
import { stockByOrder } from "@/lib/mes/api/stock";
import { ensureExtRoutes, routeExtCore } from "@/lib/mes/api/ext-route";
import { loadMember } from "@/lib/mes/api/core";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

/** a migration file's statements (outside the dollar-quoted bodies), run one by one as the runner does; `set local` needs its transaction */
async function runMigration(file: string) {
  const text = readFileSync(new URL(`../../migrations/${file}`, import.meta.url), "utf8");
  const parts = text.split(/\$f\$;\n/);
  for (const part of parts.slice(0, -1)) await raw(part.slice(part.indexOf("create or replace function")) + "$f$;");
  const last = parts.at(-1)!;
  await raw(last.slice(last.indexOf("do $$"), last.lastIndexOf("end $$;") + 6));
}

/** one 192380 order in the database, as live: an earlier test's order is renamed out of the way */
async function onlyThisOne() {
  await raw(`update orders set job_no = 'old-' || id where job_no = '192380'`);
}

async function setup() {
  await onlyThisOne();
  const uid = `w40-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@x.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל 192380 מיגרציה 0340" })) as { plantId: string };
  // the live outsource stage (ספק חיצוני, s-2d82637e) and the supplier's machine אמג'ד (ג.ר. אריזות)
  const EXT = "s-2d82637e";
  await raw(`insert into plant_stages (plant_id, id, name, col, position, outsource) values ($1, $2, 'ספק חיצוני', 1, 50, true)`, [plantId, EXT]);
  const partner = `part-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, 'ג.ר. אריזות', 'supplier')`, [partner, plantId]);
  const amjad = `${plantId}-amjad`;
  await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ($1, $2, $3, 'אמג''ד', $4)`, [amjad, plantId, EXT, partner]);
  const { id: orderId } = must(await api.createOrder({ jobNo: "192380", orderNo: "73/051158", customer: "לקוח ד", itemCode: "52290", description: "מגש", qty: 3000, price: 2, dueDate: israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 4350, gross: 4350 } as never));
  must(await api.saveRoute({ woId, centers: [EXT, "pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  // routed to אמג'ד; the pallets went "אל אריזה" (before #423), so not ישר ללקוח here
  const route = ((await raw(`select id from ext_routes where wo_id = $1`, [woId])) as { id: string }[])[0]!;
  await routeExtCore((await loadMember(uid))!, { routeId: route.id, allocations: [{ machineId: amjad, qty: 4350, after: "return" }] });
  must(await api.startSetup({ woId, machineId: amjad } as never));
  must(await api.startRun(woId as never));
  // the supplier's pallets, all "אל אריזה": /1…/16 of 252, /17 of 294
  for (let i = 1; i <= 16; i++) must(await createPallet({ woId, qty: 252, print: false } as never));
  must(await createPallet({ woId, qty: 294, print: false } as never));
  // as on production: a run at the same supplier stage on a plant machine too (later than אמג'ד's) — not the supplier, not counted
  const plantMachine = `${plantId}-ext-home`;
  await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ($1, $2, $3, 'קליטה במפעל', '')`, [plantMachine, plantId, EXT]);
  await raw(
    `insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, scrap_qty, started_at, finished_at)
     select $1, $2, $3, s.id, $4, $5, 'cleared', 0, 0, now() + interval '1 minute', now() + interval '2 minutes' from route_steps s where s.work_order_id = $3 and s.center_id = $6`,
    [`run-${crypto.randomUUID().slice(0, 8)}`, plantId, woId, plantMachine, uid, EXT],
  );
  // as on production: one cleared run, 0 good / 0 scrap, on another supplier's machine (ספק טז, 25.11 13:56:39–13:57:33) — a mis-click
  const mishakem = `part-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, 'ספק טז', 'supplier')`, [mishakem, plantId]);
  const mishakemMachine = `${plantId}-mishakem`;
  await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ($1, $2, $3, 'ספק טז', $4)`, [mishakemMachine, plantId, EXT, mishakem]);
  const misclick = `run-${crypto.randomUUID().slice(0, 8)}`;
  await raw(
    `insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, good_qty, scrap_qty, started_at, finished_at)
     select $1, $2, $3, s.id, $4, $5, 'cleared', 0, 0, now() + interval '3 minutes', now() + interval '4 minutes' from route_steps s where s.work_order_id = $3 and s.center_id = $6`,
    [misclick, plantId, woId, mishakemMachine, uid, EXT],
  );
  const id = async (no: string) => ((await raw(`select id from work_orders where plant_id = $1 and wo_no = $2`, [plantId, no]))[0] as { id: string }).id;
  const p1 = await id("192380/1");
  // 05:52:05 a worker merges /2…/13 into /1 at pack: 252 → 3,276
  const from = await Promise.all([2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13].map((i) => id(`192380/${i}`)));
  assert.equal((must(await mergePallets({ woId: p1, from } as never)) as { qty: number }).qty, 3276);
  // 05:52:25 start + advance, 05:52:57 the advance undone ("טעות"), 05:53:16 start again, six pallets of 252, 06:13 stop
  must(await api.startSetup({ woId: p1, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(p1 as never));
  must(await api.finishStep({ woId: p1 } as never));
  const fin = (await raw(`select id from movements where work_order_id = $1 and kind = 'finish' order by created_at desc limit 1`, [p1]))[0] as { id: string };
  must(await api.undoMovement({ id: fin.id, reason: "טעות" } as never));
  must(await api.startSetup({ woId: p1, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(p1 as never));
  for (let i = 0; i < 6; i++) must(await createPallet({ woId: p1, qty: 252, print: false } as never));
  must(await api.clearRun(p1 as never));
  // M00366 (issued) holds /1/1…/1/6
  const noteId = crypto.randomUUID();
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status) values ($1, $2, '26/M00366', 'לקוח ד', 'issued')`, [noteId, plantId]);
  for (let i = 1; i <= 6; i++) {
    await raw(`insert into delivery_pallets (delivery_id, wo_id, plant_id, wo_no, order_id, qty) values ($1, $2, $3, $4, $5, 252)`, [noteId, await id(`192380/1/${i}`), plantId, `192380/1/${i}`, orderId]);
  }
  const m366 = crypto.randomUUID();
  await raw(`insert into delivery_lines (id, delivery_id, order_id, job_no, item_code, description, qty) values ($1, $2, $3, '192380', '52290', 'מגש', 1512)`, [m366, noteId, orderId]);
  await raw(`insert into delivery_stock_moves (id, plant_id, delivery_id, line_id, order_id, job_no, item_code, qty, kind) values ($1, $2, $3, $4, $5, '192380', '52290', 1512, 'issue')`, [crypto.randomUUID(), plantId, noteId, m366, orderId]);
  // H192380 (1.11, the old system): 966 out
  const hId = crypto.randomUUID();
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status) values ($1, $2, 'H192380', 'לקוח ד', 'shipped')`, [hId, plantId]);
  const hLine = crypto.randomUUID();
  await raw(`insert into delivery_lines (id, delivery_id, order_id, job_no, item_code, description, qty) values ($1, $2, $3, '192380', '52290', 'מגש', 966)`, [hLine, hId, orderId]);
  await raw(`insert into delivery_stock_moves (id, plant_id, delivery_id, line_id, order_id, job_no, item_code, qty, kind) values ($1, $2, $3, $4, $5, '192380', '52290', 966, 'issue')`, [crypto.randomUUID(), plantId, hId, hLine, orderId]);
  // the parent as live: from the old system, done, its supplier step closed
  await raw(`update runs set phase = 'done', finished_at = now() where work_order_id = $1 and phase in ('setup', 'run')`, [woId]);
  await raw(`update work_orders set legacy_no = '192380', qty = 0, status = 'done' where id = $1`, [woId]);
  await raw(`update route_steps set status = 'done' where work_order_id = $1 and status = 'active'`, [woId]);
  return { plantId, orderId, woId, p1, id, amjad, partner, EXT, misclick };
}

const state = async (plantId: string, no: string) =>
  (await raw(
    `select w.qty, w.gross_qty, w.status, (select string_agg(s.center_id || ':' || s.status, ' > ' order by s.seq) from route_steps s where s.work_order_id = w.id) as route
     from work_orders w where w.plant_id = $1 and w.wo_no = $2`,
    [plantId, no],
  ))[0] as { qty: number; gross_qty: number; status: string; route: string };
const moveCount = async (plantId: string) => ((await raw(`select count(*)::int as n from movements where plant_id = $1`, [plantId]))[0] as { n: number }).n;

test("the live rows of 6.12: 0339 changes nothing; 0340 takes /7…/13 out of the merge, closes /1, removes pack — /8…/17 (2,562) at ממתין למשלוח, /7 back at the supplier", async () => {
  const s = await setup();
  // the live shape, as the db-read showed it
  assert.deepEqual(await state(s.plantId, "192380"), { qty: 0, gross_qty: 4350, status: "done", route: `${s.EXT}:done > pack:pending > ship:pending` });
  assert.deepEqual(await state(s.plantId, "192380/1"), { qty: 1764, gross_qty: 3276, status: "released", route: "pack:active > ship:pending" });
  for (const n of [2, 7, 13]) assert.deepEqual(await state(s.plantId, `192380/${n}`), { qty: 0, gross_qty: 0, status: "done", route: "pack:done > ship:pending" });
  assert.deepEqual(await state(s.plantId, "192380/17"), { qty: 294, gross_qty: 294, status: "released", route: "pack:active > ship:pending" });

  // the read-only query for the CTO runs on these rows and shows the supplier 0340 picks
  const read = (await raw(readFileSync(new URL("../../scripts/db-read/pallets-192380-stock.sql", import.meta.url), "utf8"))) as { part: string; name: string; status: string | null }[];
  assert.deepEqual(read.filter((r) => r.part === "sup").map((r) => [r.name, r.status]).sort(), [["אמג'ד", "ג.ר. אריזות"], ["ספק טז", "ספק טז"], ["קליטה במפעל", "(plant)"]].sort());
  const runs = (await raw(readFileSync(new URL("../../scripts/db-read/runs-192380-supplier.sql", import.meta.url), "utf8"))) as { part: string; machine: string; partner: string }[];
  assert.deepEqual([...new Set(runs.filter((r) => r.part === "run").map((r) => `${r.machine}/${r.partner}`))].sort(), ["אמג'ד/ג.ר. אריזות", "ספק טז/ספק טז", "קליטה במפעל/(plant)"].sort());
  assert.equal(read.filter((r) => r.part === "runs").length, 0);

  // 0339 (what ran live): the guard "7 pallets / 1,764 in /1's merge" sees 12 / 3,024 and changes nothing
  const before = await moveCount(s.plantId);
  await runMigration("0339_wo_192380_to_ship.sql");
  assert.equal(await moveCount(s.plantId), before, "0339 did nothing on these rows");
  assert.equal((await state(s.plantId, "192380/1")).qty, 1764);

  await runMigration("0340_wo_192380_unmerge_to_ship.sql");
  assert.deepEqual(await state(s.plantId, "192380"), { qty: 0, gross_qty: 4350, status: "done", route: `${s.EXT}:done > ship:pending` }, "the WO's route has no pack");
  assert.deepEqual(await state(s.plantId, "192380/1"), { qty: 0, gross_qty: 1512, status: "done", route: "pack:done > ship:pending" });
  for (let i = 8; i <= 17; i++) {
    const st = await state(s.plantId, `192380/${i}`);
    assert.deepEqual([st.qty, st.status, st.route], [i === 17 ? 294 : 252, "released", "ship:active"], `192380/${i}`);
  }
  // the owner: /7 stayed at אמג'ד — back at the supplier stage, then ship; a live "at the supplier" allocation, ישר ללקוח
  assert.deepEqual(await state(s.plantId, "192380/7"), { qty: 252, gross_qty: 252, status: "released", route: `${s.EXT}:active > ship:pending` });
  const id7 = await s.id("192380/7");
  const alloc = async () => (await raw(`select a.machine_id, a.partner_id, a.qty, a.after, a.status, r.status as route_status from ext_allocations a join ext_routes r on r.id = a.route_id where a.pallet_wo_id = $1`, [id7])) as Record<string, unknown>[];
  assert.deepEqual(await alloc(), [{ machine_id: s.amjad, partner_id: s.partner, qty: 252, after: "direct", status: "at_supplier", route_status: "routed" }]);
  for (let i = 2; i <= 6; i++) assert.deepEqual(await state(s.plantId, `192380/${i}`), { qty: 0, gross_qty: 0, status: "done", route: "pack:done > ship:pending" }, `192380/${i} stays merged`);
  // like unmergePallet: the donors' merge movements undone, an unmerge row per pallet on /1; /2…/6 still merged
  const live = (await raw(`select w.wo_no from movements m join work_orders w on w.id = m.work_order_id where w.plant_id = $1 and m.kind = 'merge' and m.undone_at is null order by length(w.wo_no), w.wo_no`, [s.plantId])) as { wo_no: string }[];
  assert.deepEqual(live.map((r) => r.wo_no), ["192380/1", "192380/2", "192380/3", "192380/4", "192380/5", "192380/6"]);
  const un = (await raw(`select summary from movements where work_order_id = $1 and kind = 'unmerge' order by created_at, id`, [s.p1])) as { summary: string }[];
  // one statement's now(): same timestamp, so the order is read from the text
  assert.deepEqual(
    un.map((u) => /של (192380\/\d+) חזרו אליה · ([\d,]+) → ([\d,]+)/.exec(u.summary)!.slice(1).join(" ")).sort(),
    ["192380/7 1,764 1,512", "192380/8 1,512 1,260", "192380/9 1,260 1,008", "192380/10 1,008 756", "192380/11 756 504", "192380/12 504 252", "192380/13 252 0"].sort(),
  );
  const routed = (await raw(`select count(*)::int as n from movements m where m.plant_id = $1 and m.id like 'fix-0340-route-%' and m.kind = 'route' and m.snapshot::jsonb -> 'steps' @> '[{"centerId": "pack"}]'::jsonb`, [s.plantId]))[0] as { n: number };
  assert.equal(routed.n, 12, "a route movement with the snapshot (pack still in) on /7…/17 and on 192380");

  // the plant's own pass over the supplier routings keeps /7 at the supplier (no "waiting for routing", not withdrawn)
  await ensureExtRoutes(await getSql(), s.plantId);
  assert.deepEqual(await alloc(), [{ machine_id: s.amjad, partner_id: s.partner, qty: 252, after: "direct", status: "at_supplier", route_status: "routed" }]);
  assert.equal(((await raw(`select count(*)::int as n from ext_routes where wo_id = $1 and status = 'pending_routing'`, [id7]))[0] as { n: number }).n, 0);

  // every one of the 10 photographed signs scans; the stock rule as it is, with M00366's 1,512 not yet signed
  const refused: string[] = [];
  for (let i = 8; i <= 17; i++) {
    const r = (await api.scanPallet({ code: `192380/${i}`, samePlace: true } as never)) as R<{ kind: string }>;
    if (!r.ok) refused.push(`192380/${i}: ${r.error}`);
  }
  const stock = (await stockByOrder(s.plantId, [s.orderId])).get(s.orderId)!;
  console.log(`[0340] stock: ready ${stock.ready}, taken ${stock.taken}, limit ${stock.limit}; refused: ${refused.length ? refused.join(" | ") : "none"}`);
  // the owner 6.12 "כן": all 2,562 can go out. Without the fix the rule gives 1,512 + 2,562 − 2,478 = 1,596; the fix is exactly the 966 blocked
  assert.deepEqual([stock.ready, stock.taken, stock.limit], [1512 + 2562 + 966, 2478, 2562]);
  const fix = (await raw(`select qty, reason from stock_fixes where order_id = $1 and undone_at is null`, [s.orderId])) as { qty: number; reason: string }[];
  assert.deepEqual(fix, [{ qty: 966, reason: "הבעלים 6.12: לשלוח מעבר לכמות ההזמנה" }]);
  assert.deepEqual(refused, [], "the 10 photographed signs scan onto a draft");

  // a second run: nothing
  const again = await moveCount(s.plantId);
  await runMigration("0340_wo_192380_unmerge_to_ship.sql");
  assert.equal(await moveCount(s.plantId), again);

  // when אמג'ד reports /7 at the supplier, the pallet goes to ממתין למשלוח (no pack in the route)
  must(await api.startSetup({ woId: id7, machineId: s.amjad } as never));
  must(await api.startRun(id7 as never));
  const label = must(await createPallet({ woId: id7, qty: 252, print: false } as never)) as { destWoNo: string };
  const st71 = await state(s.plantId, label.destWoNo);
  assert.equal(st71.route.split(" > ").at(-1), "ship:active", `${label.destWoNo}: ${st71.route}`);
  assert.ok(!st71.route.includes("pack"), st71.route);
});

test("0340 raises on any other state (here /1 holds one more unit), and changes nothing", async () => {
  const s = await setup();
  await raw(`update work_orders set qty = 1765 where id = $1`, [s.p1]);
  const before = await moveCount(s.plantId);
  await assert.rejects(runMigration("0340_wo_192380_unmerge_to_ship.sql"), /0340: 192380\/1 is qty 1765/);
  assert.equal(await moveCount(s.plantId), before);
  assert.equal((await state(s.plantId, "192380/9")).qty, 0);
});

test("0340 raises when another supplier's run at the stage has quantity (here the ספק טז run reported 1 good)", async () => {
  const s = await setup();
  await raw(`update runs set good_qty = 1 where id = $1`, [s.misclick]);
  const before = await moveCount(s.plantId);
  await assert.rejects(runMigration("0340_wo_192380_unmerge_to_ship.sql"), /0340: 192380 has 1 runs at s-2d82637e with quantity on another supplier/);
  assert.equal(await moveCount(s.plantId), before);
});

test("0340 on a database without 192380 does nothing", async () => {
  const uid = `w40b-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@x.test`]);
  asUser(uid);
  await onlyThisOne();
  await runMigration("0340_wo_192380_unmerge_to_ship.sql");
});
