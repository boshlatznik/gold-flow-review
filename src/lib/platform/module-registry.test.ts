// Module split, stage B PR 1: the platform module registry (src/lib/platform/module-registry.ts). The catalog is checked with the
// resolver (#173), every ownership claim against the files on disk, and the active set against today's behavior.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import {
  DEFAULT_ON_IDS,
  MODULE_IDS,
  MODULES,
  SWITCH_IDS,
} from "../../modules/registry.ts";
import { resolveInstallPlan } from "./module-resolver.ts";
import {
  activeModuleIds,
  activeModules,
  moduleActive,
  plantModules,
  catalogManifests,
  CORE_MODULE_ID,
  dependencyOrder,
  ownerOfNav,
  ownerOfRoute,
  ownerOfTab,
  PLATFORM_MODULES,
  REST,
  type PlatformModule,
} from "./module-registry.ts";

const nonCore = PLATFORM_MODULES.filter((m) => !m.alwaysOn);

/** table → the migration files that `create table` it */
function createdIn(): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const f of readdirSync("migrations")
    .filter((n) => n.endsWith(".sql"))
    .sort()) {
    const sql = readFileSync(`migrations/${f}`, "utf8");
    for (const m of sql.matchAll(
      /create table (?:if not exists )?"?([a-z_][a-z0-9_]*)"?/gi,
    ))
      out.set(m[1]!.toLowerCase(), [
        ...(out.get(m[1]!.toLowerCase()) ?? []),
        f,
      ]);
  }
  return out;
}

describe("platform module registry — the catalog", () => {
  it("the core plus exactly the registered modules, ids unique", () => {
    const ids = PLATFORM_MODULES.map((m) => m.id);
    assert.deepEqual(ids, [CORE_MODULE_ID, ...MODULES.map((m) => m.id)]);
    assert.equal(new Set(ids).size, ids.length);
    assert.deepEqual([...MODULE_IDS].sort(), nonCore.map((m) => m.id).sort());
  });

  it("only the core is always on, and it requires nothing", () => {
    assert.deepEqual(
      PLATFORM_MODULES.filter((m) => m.alwaysOn).map((m) => m.id),
      [CORE_MODULE_ID],
    );
    assert.deepEqual(PLATFORM_MODULES[0]!.dependsOn, []);
    for (const m of nonCore)
      assert.ok(m.dependsOn.length > 0, `${m.id} requires at least the core`);
  });

  it("the resolver accepts the catalog: known dependencies, no cycle, core first", () => {
    const r = resolveInstallPlan({
      manifests: catalogManifests(),
      requested: PLATFORM_MODULES.map((m) => m.id),
      installed: [],
    });
    assert.ok(r.ok, JSON.stringify(!r.ok && r.error));
    assert.equal(dependencyOrder()[0], CORE_MODULE_ID);
    assert.deepEqual(
      [...dependencyOrder()].sort(),
      PLATFORM_MODULES.map((m) => m.id).sort(),
    );
  });

  it("routes and tabs come from src/modules/registry.ts unchanged", () => {
    for (const def of MODULES) {
      const m = PLATFORM_MODULES.find((x) => x.id === def.id)!;
      assert.deepEqual(m.routes, def.screens, def.id);
      assert.deepEqual(m.tabs, def.tabs ?? [], def.id);
    }
  });

  it("no two modules claim the same route, tab, menu entry, table or migration; only the core says '*'", () => {
    for (const field of [
      "routes",
      "tabs",
      "nav",
      "tables",
      "migrations",
      "settings",
    ] as const) {
      const seen = new Map<string, string>();
      for (const m of nonCore) {
        for (const v of m[field]) {
          assert.notEqual(
            v,
            REST,
            `${m.id}.${field}: only the core owns the rest`,
          );
          assert.ok(
            !seen.has(v),
            `${field} ${v}: claimed by ${seen.get(v)} and ${m.id}`,
          );
          seen.set(v, m.id);
        }
      }
    }
  });

  it("settings are tables the module owns", () => {
    for (const m of nonCore)
      for (const s of m.settings)
        assert.ok(
          m.tables.includes(s),
          `${m.id}: setting table ${s} is not in its tables`,
        );
  });

  it("server-function files exist, and the module's files name it (the guard that refuses while it is off)", () => {
    for (const m of nonCore) {
      for (const f of m.serverFunctions)
        assert.ok(existsSync(f), `${m.id}: ${f} is missing`);
      assert.ok(
        m.serverFunctions.some((f) =>
          readFileSync(f, "utf8").includes(`"${m.id}"`),
        ),
        `${m.id}: none of ${m.serverFunctions.join(", ")} names the module`,
      );
    }
  });

  it("tables and migrations: each owned table is created by one of the module's migrations, each migration creates one of its tables", () => {
    const created = createdIn();
    for (const m of nonCore) {
      for (const f of m.migrations)
        assert.ok(
          existsSync(`migrations/${f}`),
          `${m.id}: migrations/${f} is missing`,
        );
      for (const t of m.tables) {
        const files = created.get(t) ?? [];
        assert.ok(files.length, `${m.id}: no migration creates ${t}`);
        assert.ok(
          files.some((f) => m.migrations.includes(f)),
          `${m.id}: ${t} is created in ${files.join(", ")}, not in its migrations`,
        );
      }
      for (const f of m.migrations)
        assert.ok(
          m.tables.some((t) => (created.get(t) ?? []).includes(f)),
          `${m.id}: ${f} creates none of its tables`,
        );
    }
  });

  it("every table in a module's namespace is owned by it (purchase_*, meal_*, legacy_*, logix_*)", () => {
    const prefix: Record<string, string> = {
      purchase_: "purchasing",
      meal_: "meals",
      legacy_: "legacy",
      logix_: "logix_ops",
    };
    for (const t of createdIn().keys()) {
      const p = Object.keys(prefix).find((x) => t.startsWith(x));
      if (!p) continue;
      const owner = PLATFORM_MODULES.find((m) => m.id === prefix[p])!;
      assert.ok(
        owner.tables.includes(t),
        `${t} is in the ${owner.id} namespace but not in its tables`,
      );
    }
  });

  it("owners: claimed routes, tabs and menu entries map to their module, the rest to the core", () => {
    assert.equal(ownerOfRoute("/purchasing"), "purchasing");
    assert.equal(ownerOfRoute("/purchasing/abc?x=1"), "purchasing");
    assert.equal(ownerOfRoute("/receive.paper"), "purchasing");
    assert.equal(ownerOfRoute("/receiver"), CORE_MODULE_ID);
    assert.equal(ownerOfRoute("/dispatch"), CORE_MODULE_ID);
    assert.equal(ownerOfRoute("/"), CORE_MODULE_ID);
    assert.equal(ownerOfTab("meals"), "meals");
    assert.equal(ownerOfTab("legacy"), "legacy");
    assert.equal(ownerOfTab("people"), CORE_MODULE_ID);
    assert.equal(ownerOfNav("receive"), "purchasing");
    assert.equal(ownerOfNav("meals"), "meals");
    assert.equal(ownerOfNav("lookup"), CORE_MODULE_ID);
  });
});

describe("platform module registry — the active set", () => {
  it("nothing switched on: only the core", () => {
    assert.deepEqual(activeModules([]), [CORE_MODULE_ID]);
    assert.deepEqual(activeModules(undefined), [CORE_MODULE_ID]);
    assert.deepEqual(activeModuleIds([]), []);
  });

  it("switched-on modules join the core; unknown ids are ignored; switches are not modules", () => {
    assert.deepEqual(
      activeModules(["meals", "purchasing", "nope", "logix.report"]),
      [CORE_MODULE_ID, "meals", "purchasing"],
    );
    assert.deepEqual(
      activeModuleIds(["meals", "purchasing", "nope", "logix.report"]),
      ["logix.report", "meals", "purchasing"],
    );
  });

  it("today's plants see exactly what they see now: for every combination of modules and switches, Profile.modules is unchanged", () => {
    const ids = [...MODULE_IDS, ...SWITCH_IDS];
    for (let mask = 0; mask < 1 << ids.length; mask++) {
      const enabled = ids.filter((_, i) => mask & (1 << i)).sort();
      assert.deepEqual(activeModuleIds(enabled), enabled, enabled.join(","));
      assert.deepEqual(
        activeModuleIds([...enabled].reverse().concat(enabled)),
        enabled,
        "order and repeats do not matter",
      );
    }
  });

  it("a module whose required module is off is not active, and neither are its dependents (synthetic catalog)", () => {
    const mod = (id: string, dependsOn: string[], alwaysOn = false) =>
      ({
        id,
        version: "1.0.0",
        alwaysOn,
        dependsOn,
        optional: [],
        routes: [],
        tabs: [],
        nav: [],
        serverFunctions: [],
        settings: [],
        tables: [],
        migrations: [],
      }) as unknown as PlatformModule;
    const catalog = [
      mod("core", [], true),
      mod("dispatch", ["core"]),
      mod("logix_ops", ["dispatch"]),
      mod("logix_blocks", ["logix_ops"]),
      mod("meals", ["core"]),
    ];
    assert.deepEqual(
      activeModules(["logix_ops", "logix_blocks", "meals"], catalog),
      ["core", "meals"],
    );
    assert.deepEqual(
      activeModules(["dispatch", "logix_ops", "logix_blocks"], catalog),
      ["core", "dispatch", "logix_ops", "logix_blocks"],
    );
    assert.deepEqual(activeModules(["dispatch", "logix_blocks"], catalog), [
      "core",
      "dispatch",
    ]);
    // the always-on core cannot be switched off by leaving it out
    assert.deepEqual(activeModules([], catalog), ["core"]);
  });

  it("areas moved out of the core are on by default: no row = on, a row switched off = off (stage B PR 3)", () => {
    assert.deepEqual([...DEFAULT_ON_IDS].sort(), ["gantt", "ops_center", "quotes"]);
    // Profile.modules keeps its shape (only switched-on rows); the default-on ones are resolved by moduleActive
    assert.deepEqual(plantModules([]), []);
    assert.deepEqual(plantModules(["meals"], ["gantt"]), ["meals"]);
    // a profile that does not know about them (no modulesOff) behaves as before they left the core
    assert.equal(moduleActive({ modules: [] }, "gantt"), true);
    assert.equal(moduleActive({}, "ops_center"), true);
    assert.equal(
      moduleActive({ modules: [], modulesOff: ["gantt"] }, "gantt"),
      false,
    );
    assert.equal(
      moduleActive({ modules: [], modulesOff: ["gantt"] }, "ops_center"),
      true,
    );
    // the sold modules stay off without a row
    assert.equal(moduleActive({ modules: [] }, "meals"), false);
    assert.equal(moduleActive({ modules: ["meals"] }, "meals"), true);
    assert.equal(moduleActive({ modules: [] }, "core"), true);
  });
});
