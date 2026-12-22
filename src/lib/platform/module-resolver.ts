/**
 * Module dependency resolver — GF-PLAT-004 (#158), first Stage B increment.
 *
 * A pure, deterministic function: given typed module manifests, the module ids a plant asks for and the ids it already
 * has installed, it returns the ordered list of modules to install (required dependencies before their dependents,
 * each prerequisite once, already-installed ones left out) or one structured error that names the ids to fix.
 *
 * What it is NOT: no authorization, licensing, entitlement or activation authority; no I/O; no DB; nothing registers it
 * on app startup and no legacy caller uses it. Design: docs/platform/03-modules-and-dependencies.md, 07 §1, ADR-004
 * (PR #160 at 4d5b3176).
 *
 * Supported manifest version: "module-manifest/v1", subset {schema, id, version, requiredModules, optionalModules}.
 * Version ranges: only "*" (or no range) in this version. Any other range is refused explicitly
 * (`unsupported_version_constraint`) instead of being ignored.
 * Optional dependencies never enter the plan and never order it; an optional id may be absent from the catalog.
 */

export const SUPPORTED_MANIFEST_SCHEMA = "module-manifest/v1" as const;

export type ModuleDependency = { id: string; range?: string };

export type ManifestSubset = {
  schema: string;
  id: string;
  version: string;
  requiredModules: ModuleDependency[];
  optionalModules?: ModuleDependency[];
};

export type ResolveInput = {
  manifests: readonly ManifestSubset[];
  /** module ids the plant asks to install (repeats are allowed and ignored) */
  requested: readonly string[];
  /** module ids already installed in the plant */
  installed: readonly string[];
};

export type ResolveError =
  | { code: "invalid_manifest"; index: number; moduleId: string | null; reason: string }
  | { code: "unsupported_manifest_schema"; moduleId: string; schema: string; supported: typeof SUPPORTED_MANIFEST_SCHEMA }
  | { code: "duplicate_module_id"; moduleIds: string[] }
  | { code: "unknown_required_module"; missing: { moduleId: string; requires: string }[] }
  | { code: "unsupported_version_constraint"; constraints: { moduleId: string; dependencyId: string; range: string }[] }
  | { code: "dependency_cycle"; cycle: string[] }
  | { code: "invalid_request"; reason: string }
  | { code: "unknown_requested_module"; moduleIds: string[] }
  | { code: "unknown_installed_module"; moduleIds: string[] }
  | { code: "inconsistent_installed_state"; missing: { moduleId: string; requires: string }[] };

export type ResolveResult = { ok: true; plan: string[] } | { ok: false; error: ResolveError };

const ID_RE = /^[a-z][a-z0-9_]*$/;
const isAnyRange = (range: string | undefined) => range === undefined || range.trim() === "*";
const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const uniqSorted = (ids: Iterable<string>) => [...new Set(ids)].sort(byId);

/** Checks run in a fixed order, so the same bad input always yields the same error. */
export function resolveInstallPlan(input: ResolveInput): ResolveResult {
  const fail = (error: ResolveError): ResolveResult => ({ ok: false, error });

  // 1. shape of each manifest
  for (const [index, m] of input.manifests.entries()) {
    const moduleId = m && typeof m.id === "string" ? m.id : null;
    if (!m || typeof m !== "object") return fail({ code: "invalid_manifest", index, moduleId, reason: "not an object" });
    if (!moduleId || !ID_RE.test(moduleId)) return fail({ code: "invalid_manifest", index, moduleId, reason: "id must match [a-z][a-z0-9_]* (dots are rollout switches, not modules)" });
    if (typeof m.version !== "string" || !m.version.trim()) return fail({ code: "invalid_manifest", index, moduleId, reason: "version is missing" });
    if (!Array.isArray(m.requiredModules)) return fail({ code: "invalid_manifest", index, moduleId, reason: "requiredModules must be an array" });
    if (m.optionalModules !== undefined && !Array.isArray(m.optionalModules)) return fail({ code: "invalid_manifest", index, moduleId, reason: "optionalModules must be an array" });
    for (const d of [...m.requiredModules, ...(m.optionalModules ?? [])]) {
      if (!d || typeof d.id !== "string" || !ID_RE.test(d.id)) return fail({ code: "invalid_manifest", index, moduleId, reason: "a dependency id is malformed" });
      if (d.range !== undefined && typeof d.range !== "string") return fail({ code: "invalid_manifest", index, moduleId, reason: `range of ${d.id} must be a string` });
    }
  }

  // 2. supported manifest version
  for (const m of [...input.manifests].sort((a, b) => byId(a.id, b.id))) {
    if (m.schema !== SUPPORTED_MANIFEST_SCHEMA) return fail({ code: "unsupported_manifest_schema", moduleId: m.id, schema: String(m.schema), supported: SUPPORTED_MANIFEST_SCHEMA });
  }

  // 3. duplicate ids
  const seen = new Map<string, number>();
  for (const m of input.manifests) seen.set(m.id, (seen.get(m.id) ?? 0) + 1);
  const dupes = uniqSorted([...seen].filter(([, n]) => n > 1).map(([id]) => id));
  if (dupes.length) return fail({ code: "duplicate_module_id", moduleIds: dupes });

  const catalog = new Map(input.manifests.map((m) => [m.id, m]));
  const required = (id: string) => uniqSorted(catalog.get(id)!.requiredModules.map((d) => d.id));

  // 4. every required dependency exists in the catalog (optional ones may be absent)
  const missing = [...catalog.values()]
    .flatMap((m) => m.requiredModules.filter((d) => !catalog.has(d.id)).map((d) => ({ moduleId: m.id, requires: d.id })))
    .sort((a, b) => byId(a.moduleId, b.moduleId) || byId(a.requires, b.requires));
  if (missing.length) return fail({ code: "unknown_required_module", missing: dedupePairs(missing) });

  // 5. version constraints this version can honor
  const constraints = [...catalog.values()]
    .flatMap((m) => [...m.requiredModules, ...(m.optionalModules ?? [])].filter((d) => !isAnyRange(d.range)).map((d) => ({ moduleId: m.id, dependencyId: d.id, range: d.range! })))
    .sort((a, b) => byId(a.moduleId, b.moduleId) || byId(a.dependencyId, b.dependencyId));
  if (constraints.length) return fail({ code: "unsupported_version_constraint", constraints });

  // 6. the required graph is a DAG (whole catalog, not only the requested part)
  const cycle = findCycle([...catalog.keys()].sort(byId), required);
  if (cycle) return fail({ code: "dependency_cycle", cycle });

  // 7. the request
  if (!Array.isArray(input.requested) || !Array.isArray(input.installed) || [...input.requested, ...input.installed].some((x) => typeof x !== "string")) {
    return fail({ code: "invalid_request", reason: "requested and installed must be arrays of module ids" });
  }
  const unknownRequested = uniqSorted(input.requested.filter((id) => !catalog.has(id)));
  if (unknownRequested.length) return fail({ code: "unknown_requested_module", moduleIds: unknownRequested });
  const unknownInstalled = uniqSorted(input.installed.filter((id) => !catalog.has(id)));
  if (unknownInstalled.length) return fail({ code: "unknown_installed_module", moduleIds: unknownInstalled });

  // 8. what is installed must already satisfy its own required dependencies
  const installed = new Set(input.installed);
  const broken = [...installed]
    .sort(byId)
    .flatMap((id) => required(id).filter((dep) => !installed.has(dep)).map((dep) => ({ moduleId: id, requires: dep })));
  if (broken.length) return fail({ code: "inconsistent_installed_state", missing: broken });

  // 9. the plan: closure of required dependencies of the requested modules, minus installed, in dependency order
  const need = new Set<string>();
  const visit = (id: string) => {
    if (installed.has(id) || need.has(id)) return;
    need.add(id);
    for (const dep of required(id)) visit(dep);
  };
  for (const id of uniqSorted(input.requested)) visit(id);

  return { ok: true, plan: topoOrder(need, required) };
}

/** Kahn's algorithm inside `need`; among modules ready at the same time the smallest id goes first (stable output). */
function topoOrder(need: Set<string>, required: (id: string) => string[]): string[] {
  const pending = new Map<string, number>();
  const dependents = new Map<string, string[]>();
  for (const id of need) {
    const deps = required(id).filter((d) => need.has(d));
    pending.set(id, deps.length);
    for (const d of deps) dependents.set(d, [...(dependents.get(d) ?? []), id]);
  }
  const ready = [...need].filter((id) => pending.get(id) === 0).sort(byId);
  const plan: string[] = [];
  while (ready.length) {
    const id = ready.shift()!;
    plan.push(id);
    for (const next of dependents.get(id) ?? []) {
      const left = pending.get(next)! - 1;
      pending.set(next, left);
      if (left === 0) {
        ready.push(next);
        ready.sort(byId);
      }
    }
  }
  return plan;
}

/** First cycle found by a DFS over sorted ids, rotated to start at its smallest id: ["a","b"] means a → b → a. */
function findCycle(ids: string[], required: (id: string) => string[]): string[] | null {
  const state = new Map<string, "open" | "done">();
  const stack: string[] = [];
  const dfs = (id: string): string[] | null => {
    state.set(id, "open");
    stack.push(id);
    for (const dep of required(id)) {
      if (state.get(dep) === "open") {
        const loop = stack.slice(stack.indexOf(dep));
        const start = loop.indexOf([...loop].sort(byId)[0]!);
        return [...loop.slice(start), ...loop.slice(0, start)];
      }
      if (!state.has(dep)) {
        const found = dfs(dep);
        if (found) return found;
      }
    }
    stack.pop();
    state.set(id, "done");
    return null;
  };
  for (const id of ids) {
    if (state.has(id)) continue;
    const found = dfs(id);
    if (found) return found;
  }
  return null;
}

function dedupePairs<T extends { moduleId: string; requires: string }>(rows: T[]): T[] {
  const keys = new Set<string>();
  return rows.filter((r) => {
    const k = `${r.moduleId}\u0000${r.requires}`;
    if (keys.has(k)) return false;
    keys.add(k);
    return true;
  });
}
