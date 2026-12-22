// Module split, stage B PR 2: screens, ניהול tabs, the menu and the server's module guard go through the platform registry
// (src/lib/platform/module-registry.ts). The core (today's app) is the default module, so today's plant must see exactly what it saw:
// the fixture was written from `main` before the wiring (canOpen / canTab / navFor for 13 people × 6 module sets).
// To change it on purpose (a PR that moves the menu): regenerate with allViews() from platform-parity-view.ts and say why in the PR.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as mods from "@/modules/api";
import { loadMember, plantHasModule, requireModule } from "@/lib/mes/api/core";
import { NAV, navFor } from "@/lib/mes/rules/admin-nav";
import { canOpen, canTab } from "@/lib/mes/rules/roles";
import { DEFAULT_ON_IDS, MODULE_IDS } from "@/modules/registry";
import { plantModules, PLATFORM_MODULES } from "@/lib/platform/module-registry";
import { allViews } from "./platform-parity-view.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

test("today's plant sees exactly what it saw before the wiring: every screen, tab and menu entry, for every person and module set", () => {
  const before = JSON.parse(
    readFileSync("_test/db/fixtures/platform-parity.json", "utf8"),
  ) as Record<string, unknown>;
  const now = allViews();
  assert.deepEqual(Object.keys(now), Object.keys(before));
  for (const k of Object.keys(before)) assert.deepEqual(now[k], before[k], k);
});

test("every menu entry a module claims is the one its route or tab leads to (no stray claims)", () => {
  const items = NAV.flatMap((g) => g.items);
  for (const m of PLATFORM_MODULES.filter((x) => !x.alwaysOn)) {
    for (const id of m.nav) {
      const item = items.find((i) => i.id === id);
      assert.ok(item, `${m.id}: menu entry ${id} does not exist`);
      const viaRoute = m.routes.some(
        (p) => item.to === p || item.to.startsWith(`${p}/`),
      );
      const viaTab = Boolean(item.tab && m.tabs.includes(item.tab));
      assert.ok(
        viaRoute || viaTab,
        `${m.id}: menu entry ${id} leads to ${item.to}${item.tab ? `?tab=${item.tab}` : ""}, not to the module`,
      );
    }
  }
});

test("a module that is off: its screens, tabs and menu entries disappear for the owner, and come back when it is on", () => {
  for (const m of PLATFORM_MODULES.filter((x) => !x.alwaysOn)) {
    const off = {
      role: "manager" as const,
      roles: ["owner" as const],
      machines: [],
      modules: [] as string[],
      // switched off by the owner (a row enabled = false): needed for a module that is on by default (registry defaultOn)
      modulesOff: [m.id] as string[],
    };
    const on = { ...off, modules: [m.id], modulesOff: [] as string[] };
    for (const r of m.routes) {
      assert.equal(canOpen(off, r), false, `${m.id} off: ${r} opens`);
      assert.equal(canOpen(on, r), true, `${m.id} on: ${r} is closed`);
    }
    for (const t of m.tabs) {
      assert.equal(canTab(off, t), false, `${m.id} off: tab ${t}`);
      assert.equal(canTab(on, t), true, `${m.id} on: tab ${t}`);
    }
    const shown = (who: typeof off) =>
      navFor(who).flatMap((g) => g.items.map((i) => i.id));
    for (const id of m.nav) {
      assert.ok(!shown(off).includes(id), `${m.id} off: menu entry ${id}`);
      assert.ok(shown(on).includes(id), `${m.id} on: menu entry ${id}`);
    }
  }
});

test("the server's guard follows the active set: every module refuses while off and answers while on", () => {
  for (const id of MODULE_IDS) {
    assert.throws(
      () => requireModule({ modules: [], modulesOff: [id] }, id),
      /לא פעיל במפעל/,
      id,
    );
    assert.throws(
      () =>
        requireModule(
          { modules: ["nope", "logix.report"], modulesOff: [id] },
          id,
        ),
      /לא פעיל במפעל/,
      id,
    );
    assert.doesNotThrow(() => requireModule({ modules: [id] }, id), id);
    // no row at all: only a module that is on by default answers
    if (DEFAULT_ON_IDS.includes(id))
      assert.doesNotThrow(() => requireModule({ modules: [] }, id), id);
    else
      assert.throws(
        () => requireModule({ modules: [] }, id),
        /לא פעיל במפעל/,
        id,
      );
  }
});

test("Profile.modules is the active set: switched-on modules and rollout switches, sorted; an unknown row in plant_modules is not a module", async () => {
  const uid = `pp-${crypto.randomUUID().slice(0, 8)}`;
  await raw(
    `insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`,
    [uid, `${uid}@t.test`],
  );
  asUser(uid);
  const { plantId } = must(
    await api.bootstrap({ plantName: `מפעל פלטפורמה ${uid}` }),
  );
  assert.deepEqual((await loadMember(uid))!.modules, []);
  must(await mods.setModule({ id: "meals", enabled: true }));
  must(await mods.setModule({ id: "logix.report", enabled: true }));
  must(await mods.setModule({ id: "purchasing", enabled: false }));
  await raw(
    `insert into plant_modules (plant_id, module_id, enabled, updated_by, updated_by_name) values ($1, 'retired_module', true, $2, 'בדיקה')`,
    [plantId, uid],
  );
  const me = (await loadMember(uid))!;
  assert.deepEqual(me.modules, ["logix.report", "meals"]);
  assert.deepEqual(me.modulesOff, ["purchasing"]);
  assert.deepEqual(
    me.modules,
    plantModules(["meals", "logix.report", "retired_module"], ["purchasing"]),
  );
  assert.equal(await plantHasModule(plantId, "meals"), true);
  assert.equal(await plantHasModule(plantId, "purchasing"), false);
  assert.equal(canTab(me, "meals"), true);
  assert.equal(canOpen(me, "/purchasing"), false);
});
