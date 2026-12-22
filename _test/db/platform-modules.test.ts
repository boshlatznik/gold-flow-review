// Module split, stage B PR 3: the Gantt (/gantt) and the ops center (/ops) moved out of the core into the modules `gantt` and
// `ops_center` (src/modules/gantt, src/modules/ops_center). Nothing changes for any plant: both are on by default (registry defaultOn,
// no row in plant_modules = on, no migration). The owner can now switch them off in ניהול ← מודולים: then the screen does not open
// (by address too), the menu entry is gone and every server function refuses; switched on again, everything is back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as mods from "@/modules/api";
import * as gantt from "@/modules/gantt/api";
import * as ops from "@/modules/ops_center/api";
import { loadMember, plantHasModule } from "@/lib/mes/api/core";
import { navFor } from "@/lib/mes/rules/admin-nav";
import { canOpen } from "@/lib/mes/rules/roles";
import { DEFAULT_ON_IDS } from "@/modules/registry";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const call = (fn: unknown, arg?: unknown) =>
  (fn as (o?: unknown) => Promise<R<unknown>>)(
    arg === undefined ? undefined : { data: arg },
  );
const menu = (who: Parameters<typeof navFor>[0]) =>
  navFor(who).flatMap((g) => g.items.map((i) => i.id));

async function plant() {
  const uid = `pm-${crypto.randomUUID().slice(0, 8)}`;
  await raw(
    `insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`,
    [uid, `${uid}@t.test`],
  );
  asUser(uid);
  const { plantId } = must(
    await api.bootstrap({ plantName: `מפעל מודולים ${uid}` }),
  );
  return { uid, plantId };
}

test("the moved areas are on by default: a plant with no rows has the Gantt and the ops center, as before", async () => {
  assert.deepEqual([...DEFAULT_ON_IDS].sort(), ["gantt", "ops_center", "quotes"]);
  const p = await plant();
  assert.equal(
    (
      (await raw(
        `select count(*)::int as n from plant_modules where plant_id = $1`,
        [p.plantId],
      )) as unknown as { n: number }[]
    )[0]!.n,
    0,
    "no row was written",
  );
  const me = (await loadMember(p.uid))!;
  // Profile.modules keeps its shape (only rows switched on); on by default = not switched off
  assert.deepEqual([me.modules, me.modulesOff], [[], []]);
  assert.equal(await plantHasModule(p.plantId, "gantt"), true);
  assert.equal(await plantHasModule(p.plantId, "ops_center"), true);
  assert.ok(canOpen(me, "/gantt") && canOpen(me, "/ops"));
  assert.ok(
    menu({ ...me, machines: [] }).includes("gantt") &&
      menu({ ...me, machines: [] }).includes("ops"),
  );
  assert.equal(must(await call(gantt.loadGantt, "week")) !== null, true);
  assert.ok(must(await call(ops.getOpsCenter)));
  const rows = must(await mods.listModules());
  for (const id of ["gantt", "ops_center"])
    assert.equal(
      rows.find((r) => r.id === id)!.enabled,
      true,
      `${id} shows as on`,
    );
});

test("switched off by the owner: screen, menu entry and server functions are gone; data stays; switched on again it is all back", async () => {
  const p = await plant();
  must(await mods.setModule({ id: "gantt", enabled: false }));
  must(await mods.setModule({ id: "ops_center", enabled: false }));
  const me = (await loadMember(p.uid))!;
  assert.deepEqual([me.modules, me.modulesOff], [[], ["gantt", "ops_center"]]);
  assert.equal(await plantHasModule(p.plantId, "gantt"), false);
  assert.equal(await plantHasModule(p.plantId, "ops_center"), false);
  assert.equal(canOpen(me, "/gantt"), false, "by address too");
  assert.equal(canOpen(me, "/gantt?station=print"), false);
  assert.equal(canOpen(me, "/ops"), false);
  const shown = menu({ ...me, machines: [] });
  assert.ok(
    !shown.includes("gantt") && !shown.includes("ops"),
    shown.join(","),
  );
  for (const [name, r] of [
    ["loadGantt", await call(gantt.loadGantt, "week")],
    [
      "savePlan",
      await call(gantt.savePlan, {
        woId: "x",
        start: "2026-12-01",
        end: "2026-12-02",
        reason: "",
        note: "",
      }),
    ],
  ] as const) {
    assert.equal(r.ok, false, name);
    assert.match(
      (r as { error: string }).error,
      /מודול גאנט לא פעיל במפעל/,
      name,
    );
  }
  const refused = await call(ops.getOpsCenter);
  assert.equal(refused.ok, false);
  assert.match(
    (refused as { error: string }).error,
    /מודול מרכז תפעול לא פעיל במפעל/,
  );
  const rows = must(await mods.listModules());
  for (const id of ["gantt", "ops_center"])
    assert.equal(
      rows.find((r) => r.id === id)!.enabled,
      false,
      `${id} shows as off`,
    );

  must(await mods.setModule({ id: "gantt", enabled: true }));
  must(await mods.setModule({ id: "ops_center", enabled: true }));
  const back = (await loadMember(p.uid))!;
  assert.deepEqual(
    [back.modules, back.modulesOff],
    [["gantt", "ops_center"], []],
  );
  assert.ok(canOpen(back, "/gantt") && canOpen(back, "/ops"));
  assert.ok(must(await call(gantt.loadGantt, "week")));
  assert.ok(must(await call(ops.getOpsCenter)));
});

test("switching one off leaves the other and the rest of the plant as they were", async () => {
  const p = await plant();
  must(await mods.setModule({ id: "meals", enabled: true }));
  must(await mods.setModule({ id: "gantt", enabled: false }));
  const me = (await loadMember(p.uid))!;
  assert.deepEqual([me.modules, me.modulesOff], [["meals"], ["gantt"]]);
  assert.ok(
    canOpen(me, "/ops") &&
      canOpen(me, "/live") &&
      canOpen(me, "/chart") &&
      !canOpen(me, "/gantt"),
  );
});
