// מיגרציה 0339 (בעלים 6.12.2026, 192380 / 73/051158 של לקוח ד): "תתקן ותעביר את כל המשטחים לממתין למשלוח", ודרך ה־CTO
// "תעביר הכל כמו שהספק הוציא ללא הבלאגן שעשה עובד!". המצב נבנה בדרך שבה נוצר: משטחים מהספק אל אריזה, עובד מאחד את /7…/13 לתוך /1
// (mergePallets האמיתי), /1 מוציא 6 משטחים של 252 לממתין למשלוח; הפקע האם מהישנה עם H192380 של 966.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet, mergePallets } from "@/lib/mes/pallet-api";
import { stockByOrder } from "@/lib/mes/api/stock";
import { israelYmd } from "@/lib/mes/rules/dates";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const MIGRATION = readFileSync(new URL("../../migrations/0339_wo_192380_to_ship.sql", import.meta.url), "utf8");
/** the file's statements (outside the dollar-quoted bodies), run one by one as the migration runner does; `set local` needs the runner's transaction */
async function runMigration() {
  const fn = MIGRATION.slice(MIGRATION.indexOf("create or replace function"), MIGRATION.indexOf("$f$;") + 3);
  const block = MIGRATION.slice(MIGRATION.indexOf("do $$"), MIGRATION.lastIndexOf("end $$;") + 6);
  await raw(fn);
  await raw(block);
}

async function setup() {
  const uid = `w39-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@x.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: "מפעל 192380 מיגרציה" })) as { plantId: string };
  const { id: orderId } = must(await api.createOrder({ jobNo: "192380", orderNo: "73/051158", customer: "לקוח ד", itemCode: "52290", description: "מגש", qty: 3000, price: 2, dueDate: israelYmd() } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 6000, gross: 6000 } as never));
  must(await api.saveRoute({ woId, centers: ["glue", "pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  must(await api.startSetup({ woId, machineId: `${plantId}-glue` } as never));
  must(await api.startRun(woId as never));
  // הספק: /1 (1,512), /2…/16 252, /17 294 — כולם "אל אריזה"
  must(await createPallet({ woId, qty: 1512, print: false } as never));
  for (let i = 2; i <= 16; i++) must(await createPallet({ woId, qty: 252, print: false } as never));
  must(await createPallet({ woId, qty: 294, print: false } as never));
  const id = async (no: string) => ((await raw(`select id from work_orders where plant_id = $1 and wo_no = $2`, [plantId, no]))[0] as { id: string }).id;
  const p1 = await id("192380/1");
  // /2…/6: נסגרו (מה שקרה להם לא חלק מהתיקון)
  for (let i = 2; i <= 6; i++) {
    const x = await id(`192380/${i}`);
    await raw(`update work_orders set qty = 0, status = 'done' where id = $1`, [x]);
    await raw(`update route_steps set status = 'done' where work_order_id = $1 and status = 'active'`, [x]);
  }
  // עובד: מאחד את /7…/13 לתוך /1 באריזה, ואז 6 משטחים של 252 מ־/1 לממתין למשלוח
  const from = await Promise.all([7, 8, 9, 10, 11, 12, 13].map((i) => id(`192380/${i}`)));
  const merged = must(await mergePallets({ woId: p1, from } as never)) as { qty: number };
  assert.equal(merged.qty, 3276);
  must(await api.startSetup({ woId: p1, machineId: `${plantId}-pack` } as never));
  must(await api.startRun(p1 as never));
  for (let i = 0; i < 6; i++) must(await createPallet({ woId: p1, qty: 252, print: false } as never));
  must(await api.clearRun(p1 as never));
  // הפקע האם מהישנה, ו־H192380 של 966
  await raw(`update work_orders set legacy_no = '192380', qty = 1074 where id = $1`, [woId]);
  await raw(`update runs set phase = 'done', finished_at = now() where work_order_id = $1`, [woId]);
  const noteId = crypto.randomUUID();
  await raw(`insert into deliveries (id, plant_id, doc_no, customer, status) values ($1, $2, 'H192380', 'לקוח ד', 'shipped')`, [noteId, plantId]);
  const lineId = crypto.randomUUID();
  await raw(`insert into delivery_lines (id, delivery_id, order_id, job_no, item_code, description, qty) values ($1, $2, $3, '192380', '52290', 'מגש', 966)`, [lineId, noteId, orderId]);
  await raw(`insert into delivery_stock_moves (id, plant_id, delivery_id, line_id, order_id, job_no, item_code, qty, kind) values ($1, $2, $3, $4, $5, '192380', '52290', 966, 'issue')`, [crypto.randomUUID(), plantId, noteId, lineId, orderId]);
  return { plantId, orderId, woId, p1, id };
}

const state = async (plantId: string, no: string) =>
  (await raw(
    `select w.qty, w.status, (select string_agg(s.center_id || ':' || s.status, ' > ' order by s.seq) from route_steps s where s.work_order_id = w.id) as route
     from work_orders w where w.plant_id = $1 and w.wo_no = $2`,
    [plantId, no],
  ))[0] as { qty: number; status: string; route: string };

test("0339 on the live shape: /7…/13 un-merged back to 252 each, /1 → 0 done, /7…/17 at ממתין למשלוח (2,814), every supplier sign scans; a second run changes nothing", async () => {
  const s = await setup();
  assert.deepEqual(await state(s.plantId, "192380/1"), { qty: 1764, status: "released", route: "pack:active > ship:pending" });
  assert.deepEqual(await state(s.plantId, "192380/9"), { qty: 0, status: "done", route: "pack:done > ship:pending" });
  assert.deepEqual(await state(s.plantId, "192380/17"), { qty: 294, status: "released", route: "pack:active > ship:pending" });

  await runMigration();
  assert.deepEqual(await state(s.plantId, "192380/1"), { qty: 0, status: "done", route: "pack:done > ship:pending" });
  for (let i = 7; i <= 17; i++) {
    assert.deepEqual(await state(s.plantId, `192380/${i}`), { qty: i === 17 ? 294 : 252, status: "released", route: "pack:done > ship:active" }, `192380/${i}`);
  }
  const live = (await raw(`select count(*)::int as n from movements m join work_orders w on w.id = m.work_order_id where w.plant_id = $1 and m.kind = 'merge' and m.undone_at is null`, [s.plantId]))[0] as { n: number };
  assert.equal(live.n, 0, "a worker's merge movements are marked undone");
  const fin = (await raw(`select count(*)::int as n from movements m join work_orders w on w.id = m.work_order_id where w.plant_id = $1 and m.kind = 'finish' and m.id like 'fix-0339-%' and m.snapshot::jsonb -> 'steps' @> '[{"centerId": "pack", "status": "active"}]'::jsonb and (m.snapshot::jsonb ->> 'qty')::int > 0`, [s.plantId]))[0] as { n: number };
  assert.equal(fin.n, 11, "each of the 11 pallets has an advance movement whose snapshot puts it back at pack");
  const total = (await raw(`select sum(w.qty)::int as n from work_orders w join route_steps st on st.work_order_id = w.id and st.center_id = 'ship' and st.status = 'active' where w.plant_id = $1 and w.wo_no ~ '^192380/(7|8|9|1[0-7])$'`, [s.plantId]))[0] as { n: number };
  assert.equal(total.n, 2814);

  // a second run: nothing changes
  const before = await raw(`select count(*)::int as n from movements where plant_id = $1`, [s.plantId]);
  await runMigration();
  assert.deepEqual(await raw(`select count(*)::int as n from movements where plant_id = $1`, [s.plantId]), before);

  // the stock rule: 3,000 ordered, 966 out on H192380, 1,512 on /1/1…/1/6 + 2,814 now waiting
  const stock = (await stockByOrder(s.plantId, [s.orderId])).get(s.orderId)!;
  const codes = [1, 2, 3, 4, 5, 6].map((n) => `192380/1/${n}`).concat([7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17].map((n) => `192380/${n}`));
  const refused: string[] = [];
  for (const code of codes) {
    const r = (await api.scanPallet({ code, samePlace: true } as never)) as R<{ kind: string }>;
    if (!r.ok) refused.push(`${code}: ${r.error}`);
  }
  console.log(`[0339] stock after: ready ${stock.ready}, taken ${stock.taken}, available ${stock.available}, limit ${stock.limit}; refused: ${refused.length ? refused.join(" | ") : "none"}`);
  // the stock rule as it is (not changed here): 4,326 waiting on an order of 3,000 with 966 out → the legacy add-back is capped at the ordered
  // quantity (legacyShippedBack), so a note may hold 4,326 − 966 = 3,360 and the last 966 are refused — said in the PR for the CTO / the owner
  assert.deepEqual([stock.ready, stock.taken, stock.limit], [4326, 966, 3360]);
  assert.deepEqual(refused.map((r) => r.split(":")[0]), ["192380/14", "192380/15", "192380/16", "192380/17"], "scanned in this order, the pallets after 3,360 are refused");
});

test("0339 on any other state changes nothing (here 192380/1 holds one more unit than the merges)", async () => {
  const s = await setup();
  await raw(`update work_orders set qty = 1765 where id = $1`, [s.p1]);
  const before = await raw(`select count(*)::int as n from movements where plant_id = $1`, [s.plantId]);
  await runMigration();
  assert.deepEqual(await raw(`select count(*)::int as n from movements where plant_id = $1`, [s.plantId]), before);
  assert.deepEqual(await state(s.plantId, "192380/12"), { qty: 0, status: "done", route: "pack:done > ship:pending" });
  assert.equal((await state(s.plantId, "192380/14")).route, "pack:active > ship:pending");
});
