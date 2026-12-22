// audit 2026-12, PR-7: the dashboards (/ops, /brief, the floor's counts) are computed at most once a minute per plant instead of on
// every open, the /brief board's own actions clear it at once, and another plant never sees this plant's numbers.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, control } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as opsApi from "@/modules/ops_center/api";
import { loadRisk, setProductKind } from "@/lib/mes/risk-api";
import { cachedForPlant, clearPlantCache, forgetForPlant } from "@/lib/mes/plant-cache.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
async function plant(name: string) {
  const uid = `dc-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const plantId = must(await api.bootstrap({ plantName: name })).plantId as string;
  return { uid, plantId };
}
async function counted<T>(run: () => Promise<T>): Promise<{ value: T; queries: number }> {
  let queries = 0;
  control.onRows = () => {
    queries += 1;
  };
  try {
    return { value: await run(), queries };
  } finally {
    control.onRows = undefined;
  }
}
// the plant cache is off outside Vercel (what is written shows at once); this test turns it on for itself, like plant-cache.test.ts
function withCache() {
  process.env.GF_PLANT_CACHE = "1";
  clearPlantCache();
  return () => {
    delete process.env.GF_PLANT_CACHE;
    clearPlantCache();
  };
}

test("/ops: the second open within a minute does not compute again; another plant gets its own", async () => {
  const off = withCache();
  try {
    const a = await plant("מפעל לוח א");
    const call = () => (opsApi.getOpsCenter as unknown as () => Promise<R<{ at: string }>>)();
    const first = await counted(async () => must(await call()));
    const second = await counted(async () => must(await call()));
    assert.ok(first.queries > second.queries + 5, `computed once: ${first.queries} queries, then ${second.queries} (the member only)`);
    assert.equal(second.value.at, first.value.at, "the same computation, with its own time");
    const b = await plant("מפעל לוח ב");
    const other = await counted(async () => must(await call()));
    assert.ok(other.queries > second.queries + 5, "plant B computes its own");
    asUser(a.uid);
    assert.equal(must(await call()).at, first.value.at, "plant A still has its own");
    assert.ok(b.plantId !== a.plantId);
  } finally {
    off();
  }
});

test("/brief: the board is computed once a minute, and changing a product kind on it clears it at once", async () => {
  const off = withCache();
  try {
    const { plantId } = await plant("מפעל סיכון");
    const first = await counted(async () => must(await loadRisk()));
    const second = await counted(async () => must(await loadRisk()));
    assert.ok(first.queries > second.queries, `${first.queries} then ${second.queries}`);
    // a work order on the board, then a change from the board itself
    const orderNo = `DC-${Date.now()}`;
    must(await api.createPurchaseOrder({ customer: "לקוח לוח", orderNo, dueDate: "2099-12-01", orderSource: "הזמנת רכש", sourceRef: "", spec: {}, registerCustomer: false, lines: [{ itemCode: "DC1", description: "DC1", qty: 100, due: "", details: "", unitPrice: "" }] } as never));
    const orderId = ((await raw(`select id from orders where order_no = $1`, [orderNo])) as { id: string }[])[0]!.id;
    const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 } as never)) as { id: string };
    const fresh = await counted(async () => must(await loadRisk()));
    assert.ok(fresh.queries <= second.queries, "a new order does not clear the board by itself: it shows within the minute");
    must(await (setProductKind as unknown as (d: unknown) => Promise<R<unknown>>)({ woId, kind: "קופסה" }));
    const third = await counted(async () => must(await loadRisk()));
    assert.ok(third.queries > second.queries, `after the change the board is computed again: ${third.queries} vs ${second.queries}`);
    assert.ok(plantId);
  } finally {
    off();
  }
});

test("the floor's counts: once per 30 s; forgetForPlant drops exactly one plant's key", async () => {
  const off = withCache();
  try {
    await plant("מפעל רצפה");
    const first = await counted(async () => must(await api.floorStats()));
    const second = await counted(async () => must(await api.floorStats()));
    assert.equal(first.value.onFloor, second.value.onFloor);
    assert.equal(first.queries - second.queries, 2, "the two counts run once");

    let loads = 0;
    const load = async () => ++loads;
    await cachedForPlant("t-ns", "p1", load);
    await cachedForPlant("t-ns", "p2", load);
    await cachedForPlant("t-ns", "p1", load);
    assert.equal(loads, 2);
    await forgetForPlant("t-ns", "p1");
    await cachedForPlant("t-ns", "p1", load);
    await cachedForPlant("t-ns", "p2", load);
    assert.equal(loads, 3, "p1 loads again, p2 is still cached");
  } finally {
    off();
  }
});

test("code review 13.12: the menu's «today» dot counts late orders once a minute; the owner phone's OTIF once per 15 min and per day", async () => {
  const off = withCache();
  try {
    const { uid } = await plant("מפעל נקודה");
    const dot = await counted(async () => must(await api.todayDot()));
    const dotAgain = await counted(async () => must(await api.todayDot()));
    assert.deepEqual(dotAgain.value, dot.value);
    assert.ok(dotAgain.queries < dot.queries, `the late count runs once: ${dot.queries} then ${dotAgain.queries}`);

    await raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) select plant_id, 'new_app', true, 'בדיקה' from members where user_id = $1 on conflict do nothing`, [uid]);
    const owner = await counted(async () => must(await api.ownerDayView()));
    const ownerAgain = await counted(async () => must(await api.ownerDayView()));
    assert.ok(ownerAgain.queries < owner.queries, `two weeks of OTIF lines are read once: ${owner.queries} then ${ownerAgain.queries}`);
  } finally {
    off();
  }
});
