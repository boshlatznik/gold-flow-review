// משטח מהתחנה האחרונה במסלול עובר לממתין למשלוח (בעלים 15.11: "המשטחים אמורים להיות ממתינים למשלוח").
// 191625/1/1/1: משטח שדווח בממתין למשלוח עצמו נסגר "אל מחסן"; 192482/1/1, /1/2: מסלול מהישנה שנגמר באריזה, בלי שלב משלוח.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

let seq = 0;
/** מספר פקע לבדיקה: אקראי כמו קודם, אבל לא אחד שהקובץ כבר לקח — שני מספרים אקראיים זהים באותו מפעל נדחו ("מספר הפקע כבר קיים במפעל", CI 25.11).
 *  לא מונה רץ: המערכת עצמה פותחת פקע במספר הבא אחרי הגבוה, ומונה רץ היה נופל עליו */
const usedJobNos = new Set<string>();
function freshJobNo(base: number, range: number): string {
  let no: string;
  do no = String(base + Math.floor(Math.random() * range) + ++seq);
  while (usedJobNos.has(no));
  usedJobNos.add(no);
  return no;
}
async function job(centers: string[], qty: number) {
  const jobNo = freshJobNo(870000, 20000);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `13/0${jobNo}`, customer: "לקוח לה", itemCode: "8614029", description: "דגניה", qty, gross: qty, dueDate: "2026-12-01" }));
  const { id } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
  must(await api.saveRoute({ woId: id, centers }));
  must(await api.releaseWork([id]));
  return id;
}

async function start(woId: string, center: string) {
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as { plant_id: string }).plant_id;
  const machine = (await raw(`select id from machines where plant_id = $1 and center_id = $2 limit 1`, [plantId, center]))[0] as { id: string };
  await raw(`delete from runs where machine_id = $1 and phase in ('setup', 'run')`, [machine.id]);
  must(await api.startSetup({ woId, machineId: machine.id }));
  must(await api.startRun(woId));
}

async function state(woNo: string) {
  const w = (await raw(`select id, qty, status from work_orders where wo_no = $1`, [woNo]))[0] as { id: string; qty: number; status: string };
  const at = ((await raw(`select center_id from route_steps where work_order_id = $1 and status = 'active'`, [w.id])) as { center_id: string }[]).map((s) => s.center_id).join();
  const to = ((await raw(`select to_center from pallets where dest_wo_id = $1`, [w.id]))[0] as { to_center: string } | undefined)?.to_center ?? "";
  return `${w.status}:${Number(w.qty)}:${at}:${to}`;
}

const scan = (code: string) => api.scanPallet({ code, samePlace: false } as never) as Promise<R<api.ScanReply>>;

test("a pallet from the last station on the route waits for shipping (owner 15.11, 191625 + 192482: 'המשטחים אמורים להיות ממתינים למשלוח'): at shipping itself, and on an old route that ends at pack; it scans, and the pallet still undoes", async () => {
  const uid = `ts-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מחסנאי", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל משלוח" }));

  // 192482/1: מסלול מהישנה שנגמר באריזה (בלי שלב משלוח)
  const old = await job(["pack"], 3000);
  await raw(`delete from route_steps where work_order_id = $1 and center_id = 'ship'`, [old]);
  await start(old, "pack");
  const a = must(await createPallet({ woId: old, qty: 2000, print: false } as never));
  assert.equal(await state(a.destWoNo), "released:2000:ship:ship", "to shipping, not closed 'to the warehouse'");
  const b = must(await createPallet({ woId: old, qty: 1000, print: false } as never));
  assert.equal(await state(b.destWoNo), "released:1000:ship:ship");
  const moves = must(await api.getJobCard(old)).movements.filter((m) => m.kind === "pallet");
  assert.ok(moves.every((m) => /אל ממתין למשלוח/.test(m.summary)), moves.map((m) => m.summary).join(" | "));
  const got = must(await scan(a.destWoNo));
  assert.ok(JSON.stringify(got).includes(a.destWoNo), "the pallet scans into a draft");

  // 191625/1/1: משטח שדווח בממתין למשלוח עצמו
  const parent = await job(["pack"], 1840);
  await start(parent, "pack");
  const atShip = must(await createPallet({ woId: parent, qty: 1840, print: false } as never)).destWoNo;
  assert.equal(await state(atShip), "released:1840:ship:ship");
  const shipId = ((await raw(`select id from work_orders where wo_no = $1`, [atShip]))[0] as { id: string }).id;
  // בממתין למשלוח אין SETUP (בעלים 17.11): משטח חדש בלי לפתוח עבודה
  const again = must(await createPallet({ woId: shipId, qty: 1840, print: false } as never)).destWoNo;
  assert.equal(await state(again), "released:1840:ship:ship", "a pallet at shipping stays at shipping");
  assert.equal(await state(atShip), "done:0::ship");

  // undo of that pallet: the child goes, the goods are back at shipping
  const pal = must(await api.getJobCard(shipId)).movements.find((m) => m.kind === "pallet")!;
  assert.equal(pal.canUndo, true);
  must(await api.undoMovement({ id: pal.id, reason: "בדיקה" } as never));
  assert.equal(await state(atShip), "released:1840:ship:ship");
  assert.equal(((await raw(`select count(*)::int as n from work_orders where wo_no = $1`, [again]))[0] as { n: number }).n, 0);
});

test("migration 0200: 191625/1/1/1, 192482/1/1 and 192482/1/2, closed 'to the warehouse', go to shipping; only on the exact state, once; a pallet on a note stays", async () => {
  const uid = `tm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל 0200" }));
  // the state before the fix: the pallet's job closed, no station, pallets.to_center 'מחסן'
  const closed = async (qty: number, no: string) => {
    const w = await job(["pack"], qty);
    await start(w, "pack");
    const sub = must(await createPallet({ woId: w, qty, print: false } as never)).destWoNo;
    const id = ((await raw(`select id from work_orders where wo_no = $1`, [sub]))[0] as { id: string }).id;
    await raw(`delete from route_steps where work_order_id = $1`, [id]);
    await raw(`update work_orders set status = 'done', wo_no = $2 where id = $1`, [id, no]);
    await raw(`update pallets set to_center = 'מחסן', dest_wo_no = $2 where dest_wo_id = $1`, [id, no]);
    return id;
  };
  await closed(1840, "191625/1/1/1");
  await closed(2000, "192482/1/1");
  const two = await closed(1000, "192482/1/2");
  await closed(500, "192482/1/3");
  // 192482/1/2 not as checked (another quantity): stays
  await raw(`update work_orders set qty = 999 where id = $1`, [two]);

  const file = readFileSync(fileURLToPath(new URL("../../migrations/0200_pallets_to_ship.sql", import.meta.url)), "utf8");
  await raw(file);
  assert.equal(await state("191625/1/1/1"), "released:1840:ship:ship");
  assert.equal(await state("192482/1/1"), "released:2000:ship:ship");
  assert.equal(await state("192482/1/2"), "done:999::מחסן", "not as checked: untouched");
  assert.equal(await state("192482/1/3"), "done:500::מחסן", "another job number: untouched");
  await raw(`update work_orders set qty = 1000 where id = $1`, [two]);
  await raw(file);
  assert.equal(await state("192482/1/2"), "released:1000:ship:ship");
  await raw(file);
  assert.equal(((await raw(`select count(*)::int as n from route_steps where work_order_id = $1`, [two]))[0] as { n: number }).n, 1, "running again changes nothing");

  const card = must(await api.getJobCard(two));
  assert.ok(card.movements.some((m) => m.kind === "fix" && /עבר לממתין למשלוח/.test(m.summary)));
  assert.ok(JSON.stringify(must(await scan("192482/1/2"))).includes("192482/1/2"), "scans now");
});

test("waiting to ship has no SETUP and no step finish, the pallet leaves on a note (owner 17.11, 190397C/3 closed 'to the warehouse' by a finish there); packing has no SETUP, the first report opens the work by itself", async () => {
  const uid = `ts-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל בלי SETUP" }));
  const machine = async (center: string) => ((await raw(`select id from machines where plant_id = $1 and center_id = $2 limit 1`, [p.plantId, center]))[0] as { id: string }).id;
  const { asksSinceWhen } = await import("@/lib/mes/rules/station-print");
  assert.equal(asksSinceWhen("pack", false), false, "packing doesn't ask 'since when'");

  // packing: a report opens the work straight in the run, no SETUP line
  const parent = await job(["pack"], 1000);
  const fails = await api.startSetup({ woId: parent, machineId: await machine("glue"), report: true } as never);
  assert.equal(fails.ok, false, "another station's machine: refused");
  must(await api.startSetup({ woId: parent, machineId: await machine("pack"), report: true } as never));
  const card = must(await api.getJobCard(parent));
  assert.equal(must(await api.getStation(parent as never)).wo.activeRun?.phase, "run");
  assert.deepEqual(card.movements.filter((m) => m.kind === "setup").length, 0, "no SETUP is recorded");
  assert.match(card.movements.find((m) => m.kind === "start")?.summary ?? "", /תחילת דיווח · אריזה/);
  const pal = must(await createPallet({ woId: parent, qty: 400, print: false } as never)).destWoNo;
  const palId = ((await raw(`select id from work_orders where wo_no = $1`, [pal]))[0] as { id: string }).id;
  assert.equal(await state(pal), "released:400:ship:ship");

  // at waiting to ship: no SETUP, no report run, and no finish even with a run left open from before
  const setup = (await api.startSetup({ woId: palId, machineId: await machine("ship") } as never)) as R<unknown>;
  assert.equal(setup.ok, false);
  assert.match((setup as { error: string }).error, /בממתין למשלוח אין SETUP ואין סיום שלב/);
  assert.equal(((await api.startSetup({ woId: palId, machineId: await machine("ship"), report: true } as never)) as R<unknown>).ok, false);
  const step = ((await raw(`select id from route_steps where work_order_id = $1 and status = 'active'`, [palId]))[0] as { id: string }).id;
  await raw(`insert into runs (id, plant_id, work_order_id, step_id, machine_id, operator_id, phase, started_at, setup_done_at) values ($1, $2, $3, $4, $5, $6, 'run', now(), now())`, [crypto.randomUUID(), p.plantId, palId, step, await machine("ship"), uid]);
  const finish = (await api.finishStep({ woId: palId } as never)) as R<unknown>;
  assert.equal(finish.ok, false);
  assert.match((finish as { error: string }).error, /המשטח יוצא בסריקה לתעודת משלוח/);
  assert.equal(await state(pal), "released:400:ship:ship", "still waiting to ship");
});

test("a pallet is written whole or not at all (audit 10.12 #10): the connection drops after the split job was made, and nothing is left behind, not even when the cleanup can't write either", async () => {
  const uid = `ts-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מחסנאי", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל משטח שלם" }));
  const woId = await job(["pack"], 3000);
  await start(woId, "pack");
  const wo = (await raw(`select wo_no, plant_id from work_orders where id = $1`, [woId]))[0] as { wo_no: string; plant_id: string };
  const run = async () => (await raw(`select phase, good_qty from runs where work_order_id = $1`, [woId]))[0] as { phase: string; good_qty: number };
  const runBefore = await run();
  // a dropped connection: the pallet's movement fails after the split job, its route step and the pallet row were written, and from
  // then on every write fails too (a sequence is not rolled back, so it keeps the "dead" mark across statements)
  await raw(`create sequence if not exists _dead_db`);
  await raw(`create or replace function _dead_db_now() returns trigger language plpgsql as $$
    begin
      if tg_table_name = 'movements' and tg_op = 'INSERT' and to_jsonb(new)->>'kind' = 'pallet' then perform nextval('_dead_db'); raise exception 'connection lost (injected)'; end if;
      if (select is_called from _dead_db) then raise exception 'connection lost (injected)'; end if;
      return coalesce(new, old);
    end $$`);
  const tables = ["movements", "work_orders", "route_steps", "pallets", "runs"];
  for (const t of tables) await raw(`create trigger _dead_db_${t} before insert or update or delete on ${t} for each row execute function _dead_db_now()`);
  let r: R<unknown>;
  let dropped = false;
  try {
    r = (await createPallet({ woId, qty: 2000, print: false } as never)) as R<unknown>;
    dropped = Boolean(((await raw(`select is_called from _dead_db`))[0] as { is_called: boolean }).is_called);
  } finally {
    for (const t of tables) await raw(`drop trigger _dead_db_${t} on ${t}`);
    await raw(`drop sequence _dead_db`);
  }
  assert.equal(r.ok, false, "the pallet failed");
  assert.ok(dropped, "it failed at the pallet's movement, after the split job was written, not before");
  const parent = (await raw(`select qty::int as qty, status from work_orders where id = $1`, [woId]))[0] as { qty: number; status: string };
  assert.deepEqual(parent, { qty: 3000, status: "released" }, "the job keeps its whole remainder");
  assert.equal(((await raw(`select count(*)::int as n from work_orders where plant_id = $1 and wo_no like $2`, [wo.plant_id, `${wo.wo_no}/%`]))[0] as { n: number }).n, 0, "no split job");
  assert.equal(((await raw(`select count(*)::int as n from pallets where source_wo_id = $1`, [woId]))[0] as { n: number }).n, 0, "no pallet");
  assert.equal(((await raw(`select count(*)::int as n from movements where work_order_id = $1 and kind = 'pallet'`, [woId]))[0] as { n: number }).n, 0, "no movement");
  assert.equal(((await raw(`select center_id from route_steps where work_order_id = $1 and status = 'active'`, [woId]))[0] as { center_id: string }).center_id, "pack");
  assert.deepEqual(await run(), runBefore, "the open run is as it was");
  // and the same pallet goes through once the database is back
  const ok = must(await createPallet({ woId, qty: 2000, print: false } as never));
  assert.equal(await state(ok.destWoNo), "released:2000:ship:ship");
});
