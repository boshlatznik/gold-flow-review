// ספק חיצוני שאורז בעצמו (בעלים 6.12, 192380 של לקוח ד, ג.ר. אריזות על מכונת אמג'ד): משטח שדווח בשלב "ספק חיצוני" והשלב הבא אריזה —
// "משטח 17 · דווח 294 יח׳ אל אריזה · 192380/17", והשלט של הספק לא נסרק לתעודה. "תתקן ותעביר את כל המשטחים לממתין למשלוח".
// עכשיו: המשטח הולך לממתין למשלוח, האריזה במשטח סגורה (done), והמשטח שומר את מספר הפקע שלו. משטח שדווח על מכונה של המפעל — כמו קודם.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { supplierPackRest } from "@/lib/mes/rules/ext-route";
import { routeExtCore } from "@/lib/mes/api/ext-route";
import { loadMember } from "@/lib/mes/api/core";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function setup() {
  const owner = `epk-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "מפעל ספק אורז" })).plantId;
  const stage = must(await api.createStage({ name: "ספק חיצוני", column: 1 })).id;
  must(await api.updateStage({ id: stage, outsource: true } as never));
  const pid = `part-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into partners (id, plant_id, name, role) values ($1, $2, 'ג.ר. אריזות', 'supplier')`, [pid, plantId]);
  const amjad = `${plantId}-amjad`;
  await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ($1, $2, $3, 'אמג''ד', $4)`, [amjad, plantId, stage, pid]);
  const home = `${plantId}-home`;
  await raw(`insert into machines (id, plant_id, center_id, name, partner_id) values ($1, $2, $3, 'הקמה במפעל', '')`, [home, plantId, stage]);
  return { owner, plantId, stage, amjad, home };
}

async function job(s: Awaited<ReturnType<typeof setup>>, jobNo: string, machineId: string, centers: string[], after?: "return" | "direct") {
  asUser(s.owner);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: "73/051158", customer: "לקוח ד", itemCode: "52290", description: "מגש", qty: 2000, gross: 2000, dueDate: "2026-12-20" } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 2000, gross: 2000 } as never));
  must(await api.saveRoute({ woId, centers } as never));
  must(await api.releaseWork([woId] as never));
  const route = ((await raw(`select id from ext_routes where wo_id = $1`, [woId])) as { id: string }[])[0]!;
  await routeExtCore((await loadMember(s.owner))!, { routeId: route.id, allocations: [{ machineId, qty: 2000, ...(after ? { after } : {}) }] });
  must(await api.startSetup({ woId, machineId } as never));
  must(await api.startRun(woId as never));
  return woId;
}

async function sub(plantId: string, woNo: string) {
  const w = (await raw(`select id, status from work_orders where plant_id = $1 and wo_no = $2`, [plantId, woNo]))[0] as { id: string; status: string };
  const route = ((await raw(`select center_id, status from route_steps where work_order_id = $1 order by seq`, [w.id])) as { center_id: string; status: string }[]).map((r) => `${r.center_id}:${r.status}`).join(" > ");
  const p = (await raw(`select to_center, ship_no from pallets where dest_wo_id = $1`, [w.id]))[0] as { to_center: string; ship_no: number | null };
  return { ...w, route, toCenter: p.to_center, shipNo: p.ship_no };
}

test("supplierPackRest: pack then ship (or nothing) → pack done, ship active; anything else is not this rule", () => {
  assert.deepEqual(supplierPackRest(["pack", "ship"]), [{ centerId: "pack", status: "done" }, { centerId: "ship", status: "active" }]);
  assert.deepEqual(supplierPackRest(["pack"]), [{ centerId: "pack", status: "done" }, { centerId: "ship", status: "active" }]);
  assert.equal(supplierPackRest(["ship"]), null);
  assert.equal(supplierPackRest(["glue", "pack", "ship"]), null);
  assert.equal(supplierPackRest(["pack", "glue", "ship"]), null, "another plant station after pack: the goods really come back");
});

test("192380: a pallet reported on the supplier's machine (אמג'ד) at ספק חיצוני, routed ישר ללקוח, next step pack → ממתין למשלוח, pack done, own WO number, scannable", async () => {
  const s = await setup();
  const woId = await job(s, "192380", s.amjad, [s.stage, "pack", "ship"], "direct");
  const label = must(await createPallet({ woId, qty: 294, print: false } as never)) as { destWoNo: string };
  assert.equal(label.destWoNo, "192380/1", "the pallet keeps its own WO number, as on the supplier's sign");
  const p = await sub(s.plantId, "192380/1");
  assert.equal(p.toCenter, "ship");
  assert.equal(p.route, "pack:done > ship:active");
  assert.equal(p.status, "released");
  assert.ok(p.shipNo, "a shipping sign number");
  const mv = (await raw(`select summary from movements where work_order_id = $1 and kind = 'pallet' order by created_at desc limit 1`, [woId]))[0] as { summary: string };
  assert.match(mv.summary, /אל ממתין למשלוח/);
  const r = (await api.scanPallet({ code: "192380/1", samePlace: true } as never)) as R<{ kind: string; woNo: string }>;
  assert.ok(r.ok, `the supplier's sign scans onto a note: ${r.ok ? "" : r.error}`);
});

test("the same stage on a plant machine: the pallet still goes to pack, as before", async () => {
  const s = await setup();
  const woId = await job(s, "192381", s.home, [s.stage, "pack", "ship"]);
  must(await createPallet({ woId, qty: 300, print: false } as never));
  const p = await sub(s.plantId, "192381/1");
  assert.equal(p.toCenter, "pack");
  assert.equal(p.route, "pack:active > ship:pending");
});

test("the supplier routed 'חוזר אלינו' (the default before pack): the goods come back to our pack, as before", async () => {
  const s = await setup();
  const woId = await job(s, "192382", s.amjad, [s.stage, "pack", "ship"]);
  must(await createPallet({ woId, qty: 300, print: false } as never));
  const p = await sub(s.plantId, "192382/1");
  assert.equal(p.toCenter, "pack");
  assert.equal(p.route, "pack:active > ship:pending");
});
