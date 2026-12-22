// צד B שנשלח ללקוח (the owner 7.12, הזמנה 32837, BOX10012 - B צד: "בעבודה הזו אני צריך לספק גם צד B. זה לא ברירת המחדל, אבל לפעמים צריך").
// בחירה מפורשת בניתוב: כל הכמות של צד B נשלחת כפקע גמורה משלה, וצד A לא מחכה לו בהצמדה. בלי הבחירה — צד B נגמר בהצמדה כמו תמיד.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, getSql, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { jobPackHost } from "@/lib/mes/api/pack-host";
import { israelYmd } from "@/lib/mes/rules/dates";
import { sideBShipRoute, sideBShips } from "@/lib/mes/rules/two-sided";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function setup(jobNo: string) {
  const uid = `sbs-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [uid, `${uid}@x.test`]);
  asUser(uid);
  const { plantId } = must(await api.bootstrap({ plantName: `מפעל ${jobNo}` })) as { plantId: string };
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `OR-${jobNo}`, customer: "לקוח קופסאות", itemCode: "BOX10012", description: "גליונות - הדפסת פרוצס + הצמדה", qty: 1000, price: 2, dueDate: israelYmd() } as never));
  const { id: sideA } = must(await api.advanceOrder({ orderId, qty: 1000, gross: 1000, jobType: "דו צדדי" } as never)) as { id: string };
  const side = (await raw(`select id from work_orders where plant_id = $1 and wo_no = $2`, [plantId, `${jobNo}D`]))[0] as { id: string } | undefined;
  assert.ok(side, "side B opened with D");
  return { plantId, orderId, sideA, sideB: side.id };
}
const routeOf = async (woId: string) => ((await raw(`select center_id from route_steps where work_order_id = $1 order by seq`, [woId])) as { center_id: string }[]).map((r) => r.center_id);

test("side B ships rule: explicit, ends at shipping, never the default", () => {
  assert.deepEqual(sideBShipRoute(["prepress", "print"]), ["prepress", "print", "ship"]);
  assert.deepEqual(sideBShipRoute(["print", "ship", "pack"]), ["print", "pack", "ship"], "shipping once, last");
  assert.equal(sideBShips(["prepress", "print", "mount"]), false);
  assert.equal(sideBShips(["prepress", "print", "ship"]), true);
});

test("side B without the option (default): shipping is dropped, it ends at mounting, side A's mount still expects it, side B doesn't pack", async () => {
  const s = await setup("32836");
  must(await api.saveRoute({ woId: s.sideA, centers: ["print", "mount", "pack"] } as never));
  must(await api.saveRoute({ woId: s.sideB, centers: ["print", "mount", "pack", "ship"] } as never));
  assert.deepEqual(await routeOf(s.sideB), ["print", "mount"], "the old rule: side B ends at mounting, no shipping");
  assert.equal(must(await api.getWo(s.sideA as never)).sideBShips, false, "side A's mount waits for side B");
  assert.equal(must(await api.getWo(s.sideB as never)).sideBShips, false);
  assert.equal((await jobPackHost(await getSql(), s.plantId, s.sideB)).center, "", "side B joins A: it doesn't pack");
  // צד B מהישנה: הניתוב הועתק משם, וממתין למשלוח בו הוא לא הבחירה לשלוח
  await raw(`update work_orders set legacy_no = '32836D' where id = $1`, [s.sideB]);
  await raw(`insert into route_steps (id, work_order_id, seq, center_id, status) values ($1, $2, 9, 'ship', 'pending')`, [crypto.randomUUID(), s.sideB]);
  assert.equal(must(await api.getWo(s.sideA as never)).sideBShips, false, "an old-system side B with shipping in its copied route still joins A");
  assert.equal((await jobPackHost(await getSql(), s.plantId, s.sideB)).center, "");
});

test("side B with the option (the owner 7.12, 32837): ships on its own, logged, side A no longer waits for it, a side-A re-route keeps it, its pallet waits for shipping and a note issues", async () => {
  const s = await setup("32837");
  must(await api.saveRoute({ woId: s.sideA, centers: ["print", "mount", "pack"] } as never));
  // the owner's route: prepress, print — and side B to the customer
  must(await api.saveRoute({ woId: s.sideB, centers: ["print"], sideBShips: true } as never));
  assert.deepEqual(await routeOf(s.sideB), ["print", "ship"], "side B ends at shipping");
  const moves = (await raw(`select summary from movements where work_order_id = $1 and kind = 'route' order by created_at`, [s.sideB])) as { summary: string }[];
  assert.ok(moves.some((m) => m.summary.includes("צד B נשלח ללקוח (לא מוצמד לצד A)")), JSON.stringify(moves));
  assert.equal(must(await api.getWo(s.sideA as never)).sideBShips, true, "side A: mounting no longer waits for side B");
  assert.equal(must(await api.getWo(s.sideB as never)).sideBShips, true);
  assert.equal((await jobPackHost(await getSql(), s.plantId, s.sideB)).center, "print", "a finished job of its own: packs at its last station");
  // שינוי ניתוב בצד A לא מחזיר את צד B להצמדה
  must(await api.saveRoute({ woId: s.sideA, centers: ["print", "mount", "die", "pack"] } as never));
  assert.deepEqual(await routeOf(s.sideB), ["print", "ship"], "side A's re-route doesn't reset side B's choice");

  // לייצור בבדיקה: אריזה ← ממתין למשלוח (בלי סטאפ של דפוס)
  must(await api.saveRoute({ woId: s.sideB, centers: ["pack"], sideBShips: true } as never));
  assert.deepEqual(await routeOf(s.sideB), ["pack", "ship"]);
  must(await api.releaseWork([s.sideA] as never));
  assert.equal(((await raw(`select status from work_orders where id = $1`, [s.sideB]))[0] as { status: string }).status, "released", "side B releases with side A");
  must(await api.startSetup({ woId: s.sideB, machineId: `${s.plantId}-pack` } as never));
  must(await api.startRun(s.sideB as never));
  const pallet = must(await createPallet({ woId: s.sideB, qty: 1000, print: false } as never)) as { destWoNo: string };
  assert.equal(pallet.destWoNo, "32837D/1");
  const scan = (await api.scanPallet({ code: "32837D/1", samePlace: true } as never)) as R<{ kind: string }>;
  assert.ok(scan.ok, `side B's pallet scans at shipping: ${scan.ok ? "" : scan.error}`);
  const draft = (await raw(`select id from deliveries where plant_id = $1 and status = 'draft'`, [s.plantId])) as { id: string }[];
  assert.equal(draft.length, 1);
  const issued = (await api.issueDelivery(draft[0]!.id as never)) as R<unknown>;
  assert.ok(issued.ok, `the note for side B issues: ${issued.ok ? "" : issued.error}`);
});

test("turning the option off puts side B back to mounting, logged; a request without the option never adds shipping", async () => {
  const s = await setup("32838");
  must(await api.saveRoute({ woId: s.sideA, centers: ["print", "mount", "pack"] } as never));
  must(await api.saveRoute({ woId: s.sideB, centers: ["print", "mount"], sideBShips: true } as never));
  assert.deepEqual(await routeOf(s.sideB), ["print", "mount", "ship"]);
  must(await api.saveRoute({ woId: s.sideB, centers: ["print", "mount", "ship"] } as never));
  assert.deepEqual(await routeOf(s.sideB), ["print", "mount"], "back to the default");
  const moves = (await raw(`select summary from movements where work_order_id = $1 and kind = 'route' order by created_at`, [s.sideB])) as { summary: string }[];
  assert.ok(moves.some((m) => m.summary.includes("צד B חוזר להצטרף לצד A בהצמדה")), JSON.stringify(moves));
  assert.equal(must(await api.getWo(s.sideA as never)).sideBShips, false);
});
