// GF-PLAT-004 (#158): the module dependency resolver. Synthetic manifests only; the ids are the real catalog ids from
// docs/platform/03-modules-and-dependencies.md and src/modules/registry.ts, so the pilot graph is the one under test.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolveInstallPlan, SUPPORTED_MANIFEST_SCHEMA, type ManifestSubset, type ResolveResult } from "./module-resolver.ts";

const m = (id: string, required: string[] = [], optional: string[] = []): ManifestSubset => ({
  schema: SUPPORTED_MANIFEST_SCHEMA,
  id,
  version: "1.0.0",
  requiredModules: required.map((d) => ({ id: d })),
  optionalModules: optional.map((d) => ({ id: d })),
});

/** The pilot catalog's required graph (03 §2): core at the root, LOGIX switches over dispatch, optional integrations */
const PILOT: ManifestSubset[] = [
  m("core"),
  m("printing", ["core"]),
  m("dispatch", ["core"], ["printing"]),
  m("logix_ops", ["dispatch"]),
  m("logix_blocks", ["dispatch"]),
  m("logix_agent_notify", ["dispatch"]),
  m("logistics_bot", ["dispatch"], ["connector_hashavshevet"]),
  m("connector_hashavshevet", ["core"]),
  m("purchasing", ["core"], ["connector_hashavshevet"]),
  m("meals", ["core"], ["printing"]),
];

function plan(r: ResolveResult): string[] {
  if (!r.ok) throw new Error(`expected a plan, got ${JSON.stringify(r.error)}`);
  return r.plan;
}
function error(r: ResolveResult) {
  if (r.ok) throw new Error(`expected an error, got plan ${JSON.stringify(r.plan)}`);
  return r.error;
}
/** deterministic shuffle (no Math.random in tests) */
function shuffled<T>(xs: readonly T[], seed: number): T[] {
  const out = [...xs];
  let s = seed;
  for (let i = out.length - 1; i > 0; i--) {
    s = (s * 1103515245 + 12345) % 2147483648;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

describe("resolveInstallPlan — plans", () => {
  it("happy path: a module with a chain of required dependencies comes after them, core first", () => {
    assert.deepEqual(plan(resolveInstallPlan({ manifests: PILOT, requested: ["logix_ops"], installed: [] })), ["core", "dispatch", "logix_ops"]);
  });

  it("diamond: two requested modules share prerequisites, which are emitted once", () => {
    const manifests = [m("core"), m("left", ["core"]), m("right", ["core"]), m("top", ["left", "right"])];
    assert.deepEqual(plan(resolveInstallPlan({ manifests, requested: ["top"], installed: [] })), ["core", "left", "right", "top"]);
    // pilot: three LOGIX switches over dispatch → dispatch and core once
    assert.deepEqual(plan(resolveInstallPlan({ manifests: PILOT, requested: ["logix_ops", "logix_blocks", "logix_agent_notify"], installed: [] })), [
      "core",
      "dispatch",
      "logix_agent_notify",
      "logix_blocks",
      "logix_ops",
    ]);
  });

  it("the same answer for any order of manifests, requested ids and installed ids", () => {
    const expected = plan(resolveInstallPlan({ manifests: PILOT, requested: ["logistics_bot", "purchasing", "meals"], installed: ["core"] }));
    for (let seed = 1; seed <= 25; seed++) {
      const r = resolveInstallPlan({ manifests: shuffled(PILOT, seed), requested: shuffled(["logistics_bot", "purchasing", "meals"], seed + 100), installed: ["core"] });
      assert.deepEqual(plan(r), expected, `seed ${seed}`);
    }
    assert.deepEqual(expected, ["dispatch", "logistics_bot", "meals", "purchasing"]);
  });

  it("repeated requests give the same plan as a single request", () => {
    const once = plan(resolveInstallPlan({ manifests: PILOT, requested: ["purchasing"], installed: [] }));
    const many = plan(resolveInstallPlan({ manifests: PILOT, requested: ["purchasing", "purchasing", "purchasing"], installed: [] }));
    assert.deepEqual(many, once);
    assert.deepEqual(once, ["core", "purchasing"]);
  });

  it("already-installed prerequisites are left out", () => {
    assert.deepEqual(plan(resolveInstallPlan({ manifests: PILOT, requested: ["logix_ops"], installed: ["core", "dispatch"] })), ["logix_ops"]);
  });

  it("an installed requested module on a consistent graph gives an empty plan", () => {
    assert.deepEqual(plan(resolveInstallPlan({ manifests: PILOT, requested: ["dispatch"], installed: ["core", "dispatch"] })), []);
    assert.deepEqual(plan(resolveInstallPlan({ manifests: PILOT, requested: [], installed: [] })), []);
  });

  it("optional dependencies never become required: not in the plan, and they may be absent from the catalog", () => {
    // purchasing optionally uses the Hashavshevet connector: not pulled in
    assert.deepEqual(plan(resolveInstallPlan({ manifests: PILOT, requested: ["purchasing"], installed: [] })), ["core", "purchasing"]);
    // an optional integration that is not in the catalog at all is fine
    const manifests = [m("core"), m("meals", ["core"], ["fax_gateway"])];
    assert.deepEqual(plan(resolveInstallPlan({ manifests, requested: ["meals"], installed: [] })), ["core", "meals"]);
  });

  it("does not change its input", () => {
    const manifests = structuredClone(PILOT);
    const requested = ["logix_ops", "meals"];
    const installed = ["core"];
    resolveInstallPlan({ manifests, requested, installed });
    assert.deepEqual(manifests, PILOT);
    assert.deepEqual(requested, ["logix_ops", "meals"]);
    assert.deepEqual(installed, ["core"]);
  });
});

describe("resolveInstallPlan — errors name the ids to fix", () => {
  it("unknown requested module", () => {
    assert.deepEqual(error(resolveInstallPlan({ manifests: PILOT, requested: ["warehouse", "purchasing", "crm"], installed: [] })), {
      code: "unknown_requested_module",
      moduleIds: ["crm", "warehouse"],
    });
  });

  it("unknown required module (listed per dependent, sorted)", () => {
    const manifests = [m("core"), m("purchasing", ["core", "suppliers"]), m("dispatch", ["core", "fleet"])];
    assert.deepEqual(error(resolveInstallPlan({ manifests, requested: ["core"], installed: [] })), {
      code: "unknown_required_module",
      missing: [
        { moduleId: "dispatch", requires: "fleet" },
        { moduleId: "purchasing", requires: "suppliers" },
      ],
    });
  });

  it("duplicate manifest id", () => {
    const manifests = [m("core"), m("meals", ["core"]), m("meals", ["core"]), m("printing", ["core"]), m("printing")];
    assert.deepEqual(error(resolveInstallPlan({ manifests, requested: ["meals"], installed: [] })), { code: "duplicate_module_id", moduleIds: ["meals", "printing"] });
  });

  it("self-cycle", () => {
    const manifests = [m("core"), m("dispatch", ["core", "dispatch"])];
    assert.deepEqual(error(resolveInstallPlan({ manifests, requested: ["core"], installed: [] })), { code: "dependency_cycle", cycle: ["dispatch"] });
  });

  it("multi-node cycle, reported from its smallest id, even when the request does not touch it", () => {
    const manifests = [m("core"), m("purchasing", ["core"]), m("zeta", ["beta"]), m("beta", ["gamma"]), m("gamma", ["zeta"])];
    const err = error(resolveInstallPlan({ manifests, requested: ["purchasing"], installed: [] }));
    assert.deepEqual(err, { code: "dependency_cycle", cycle: ["beta", "gamma", "zeta"] });
    for (let seed = 1; seed <= 10; seed++) {
      assert.deepEqual(error(resolveInstallPlan({ manifests: shuffled(manifests, seed), requested: ["purchasing"], installed: [] })), err, `seed ${seed}`);
    }
  });

  it("a version range other than * is refused explicitly, never ignored", () => {
    const manifests: ManifestSubset[] = [
      m("core"),
      { ...m("dispatch", []), requiredModules: [{ id: "core", range: ">=1.2.0 <2" }], optionalModules: [{ id: "printing", range: "^1" }] },
      m("printing", ["core"]),
    ];
    assert.deepEqual(error(resolveInstallPlan({ manifests, requested: ["dispatch"], installed: [] })), {
      code: "unsupported_version_constraint",
      constraints: [
        { moduleId: "dispatch", dependencyId: "core", range: ">=1.2.0 <2" },
        { moduleId: "dispatch", dependencyId: "printing", range: "^1" },
      ],
    });
    // "*" is the supported range
    const star: ManifestSubset[] = [m("core"), { ...m("dispatch"), requiredModules: [{ id: "core", range: "*" }] }];
    assert.deepEqual(plan(resolveInstallPlan({ manifests: star, requested: ["dispatch"], installed: [] })), ["core", "dispatch"]);
  });

  it("an unsupported manifest version is named", () => {
    const manifests: ManifestSubset[] = [m("core"), { ...m("meals", ["core"]), schema: "module-manifest/v2" }];
    assert.deepEqual(error(resolveInstallPlan({ manifests, requested: ["meals"], installed: [] })), {
      code: "unsupported_manifest_schema",
      moduleId: "meals",
      schema: "module-manifest/v2",
      supported: "module-manifest/v1",
    });
  });

  it("a dotted id is a rollout switch, not a module (logix.shadow)", () => {
    const err = error(resolveInstallPlan({ manifests: [m("core"), m("logix.shadow", ["core"])], requested: [], installed: [] }));
    assert.equal(err.code, "invalid_manifest");
    assert.deepEqual(err.code === "invalid_manifest" && [err.index, err.moduleId], [1, "logix.shadow"]);
  });

  it("an installed set that misses its own required dependency is rejected", () => {
    assert.deepEqual(error(resolveInstallPlan({ manifests: PILOT, requested: ["logix_ops"], installed: ["dispatch"] })), {
      code: "inconsistent_installed_state",
      missing: [{ moduleId: "dispatch", requires: "core" }],
    });
  });

  it("an installed id outside the catalog is rejected", () => {
    assert.deepEqual(error(resolveInstallPlan({ manifests: PILOT, requested: [], installed: ["core", "old_module"] })), {
      code: "unknown_installed_module",
      moduleIds: ["old_module"],
    });
  });
});
