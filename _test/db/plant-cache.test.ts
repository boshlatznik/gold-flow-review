// מפרט 06: מטמון קצר לקריאות ייחוס ברמת המפעל — פעם אחת בדקה, לא נופל, לא מערבב מפעלים, ובלי מטמון מחוץ ל־Vercel.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { cachedForPlant, clearPlantCache } from "@/lib/mes/plant-cache.server";

test("outside Vercel there is no cache: every call loads (tests and local runs see their own writes)", async () => {
  delete process.env.GF_PLANT_CACHE;
  let n = 0;
  await cachedForPlant("t", "p1", async () => ++n);
  await cachedForPlant("t", "p1", async () => ++n);
  assert.equal(n, 2);
});

test("with the cache on: one load per plant and key within the window, plants do not mix, a throwing load is not cached, concurrent calls share one load", async () => {
  process.env.GF_PLANT_CACHE = "1";
  clearPlantCache();
  try {
    let n = 0;
    const load = async () => ({ n: ++n, list: ["a", "b"] });
    const [x, y] = await Promise.all([cachedForPlant("ref", "p1", load), cachedForPlant("ref", "p1", load)]);
    assert.deepEqual([x.n, y.n], [1, 1], "concurrent calls share one load");
    assert.deepEqual((await cachedForPlant("ref", "p1", load)).list, ["a", "b"]);
    assert.equal(n, 1, "second call within the window did not load");
    assert.equal((await cachedForPlant("ref", "p2", load)).n, 2, "another plant has its own entry");
    assert.equal((await cachedForPlant("other", "p1", load)).n, 3, "another key has its own entry");
    await assert.rejects(cachedForPlant("bad", "p1", async () => { throw new Error("db down"); }), /db down/);
    assert.equal((await cachedForPlant("bad", "p1", async () => "recovered")), "recovered", "an error is not cached");
    // zero ttl: expires at once
    assert.equal((await cachedForPlant("short", "p1", async () => 1, 0)), 1);
    assert.equal((await cachedForPlant("short", "p1", async () => 2, 0)), 2);
  } finally {
    delete process.env.GF_PLANT_CACHE;
    clearPlantCache();
  }
});

test("listOpenOrders: the 'repeat' flag comes from the cached history lists, and the cache hides a new release for at most the window — never the order list itself", async () => {
  process.env.GF_PLANT_CACHE = "1";
  clearPlantCache();
  try {
    const uid = `pc-${crypto.randomUUID().slice(0, 8)}`;
    await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'מנהל', $2, true)`, [uid, `${uid}@t.test`]);
    asUser(uid);
    const plantId = (await api.bootstrap({ plantName: "מפעל מטמון" } as never) as { ok: true; data: { plantId: string } }).data.plantId;
    const order = async (item: string, jobNo: string, made = false) => {
      const id = crypto.randomUUID();
      await raw(`insert into orders (id, plant_id, job_no, order_no, customer, item_code, description, qty_ordered, qty_for_wo, gross_qty, due_date, created_by, spec) values ($1, $2, $3, 'PO1', 'לקוח', $4, 'קופסה', 1000, 1000, 1000, '2026-12-01', $5, '{}')`, [id, plantId, jobNo, item, uid]);
      if (made) await raw(`insert into work_orders (id, plant_id, wo_no, order_id, qty, gross_qty, status, created_by) values ($1, $2, $3, $4, 1000, 1000, 'done', $5)`, [crypto.randomUUID(), plantId, `W${jobNo}`, id, uid]);
      return id;
    };
    const list = async () => { const r = await api.listOpenOrders(); if (!r.ok) throw new Error(r.error); return r.data; };
    await order("ITEM-REP-1", "710001");
    const mine = async () => (await list()).filter((o) => o.jobNo.startsWith("7100"));
    assert.deepEqual((await mine()).map((o) => o.repeat), [false], "nothing made yet (the history lists are read and cached now)");
    // the same item gets made (history grows) and a new line with that item arrives
    await order("ITEM-REP-1", "710002", true);
    await order("ITEM-REP-1", "710003");
    const cached = await mine();
    assert.equal(cached.length, 2, "the order list itself is live: both waiting lines are there");
    assert.deepEqual(cached.map((o) => o.repeat), [false, false], "…while the repeat flag lags the newly made item by up to a window");
    await order("ITEM-NEW", "710004");
    const lagging = await list();
    assert.equal(lagging.find((o) => o.jobNo === "710004")!.repeat, false);
    clearPlantCache();
    assert.deepEqual((await mine()).filter((o) => o.jobNo !== "710004").map((o) => o.repeat), [true, true], "after the window both lines are repeats of the made item");
  } finally {
    delete process.env.GF_PLANT_CACHE;
    clearPlantCache();
  }
});
