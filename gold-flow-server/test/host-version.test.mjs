// One version for the whole program (docs/specs/gold-flow-server.md §12: "Each stage raises the version in gold-flow-server/version.json"):
// the C# host's assembly version and the Node bundle both say what version.json says. scripts/agent-gate.mjs makes every change raise it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const version = JSON.parse(readFileSync(join(root, "version.json"), "utf8")).version;

test("version.json is a plain x.y.z, written without a BOM", () => {
  assert.match(version, /^\d+\.\d+\.\d+$/);
  assert.notEqual(readFileSync(join(root, "version.json"))[0], 0xef);
});

test("the C# host carries the same version", () => {
  const csproj = readFileSync(join(root, "host", "GoldFlowServer.Host.csproj"), "utf8");
  assert.equal(/<Version>([^<]+)<\/Version>/.exec(csproj)?.[1], version);
});

test("NuGet restores from lock files only, and the only package is Microsoft's reference assemblies", () => {
  for (const dir of ["host", join("host", "tests")]) {
    const lock = JSON.parse(readFileSync(join(root, dir, "packages.lock.json"), "utf8"));
    const names = Object.values(lock.dependencies).flatMap((d) => Object.entries(d).filter(([, v]) => v.type !== "Project").map(([n]) => n));
    assert.deepEqual([...new Set(names)].sort(), ["Microsoft.NETFramework.ReferenceAssemblies", "Microsoft.NETFramework.ReferenceAssemblies.net48"], dir);
  }
});
