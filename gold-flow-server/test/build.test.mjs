// esbuild bundling (docs/specs/gold-flow-server.md §1, §9): one self-contained file per module, reproducible, and refused when a
// native addon or a source other than the npm registry gets in. Needs `npm ci --ignore-scripts` in gold-flow-server/app first.
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { build, checkBundleText, checkLock, checkManifest } from "../app/build.mjs";

const appDir = join(dirname(fileURLToPath(import.meta.url)), "..", "app");
const realLock = JSON.parse(readFileSync(join(appDir, "package-lock.json"), "utf8"));
const realPkg = JSON.parse(readFileSync(join(appDir, "package.json"), "utf8"));
const tmp = () => mkdtempSync(join(tmpdir(), "gf-build-"));

const lockWith = (path, entry) => ({ ...realLock, packages: { ...realLock.packages, [path]: entry } });
const good = { version: "1.0.0", resolved: "https://registry.npmjs.org/x/-/x-1.0.0.tgz", integrity: "sha512-abc" };

test("the repository's own package.json and lockfile pass", () => {
  assert.deepEqual(checkManifest(realPkg), []);
  assert.deepEqual(checkLock(realLock), []);
});

test("a dependency from git, GitHub, a URL, a local path or an alias is refused in package.json", () => {
  for (const spec of ["git+https://github.com/x/y.git", "github:x/y", "https://example.com/x.tgz", "file:../x", "npm:other@1.0.0", "latest", "*"]) {
    assert.equal(checkManifest({ dependencies: { x: spec } }).length, 1, spec);
  }
  assert.deepEqual(checkManifest({ dependencies: { x: "1.2.3", y: "^2.0.0", z: "~3.1.4" } }), []);
  assert.match(checkManifest({ scripts: { postinstall: "node x" } })[0], /install script/);
});

test("the lockfile: a non-registry source, a missing integrity, a linked package are refused, dev or not", () => {
  assert.match(checkLock(lockWith("node_modules/x", { ...good, resolved: "git+ssh://user1@example.com/x/y.git#abc" }))[0], /not https:\/\/registry\.npmjs\.org\//);
  assert.match(checkLock(lockWith("node_modules/x", { ...good, resolved: "https://evil.example/x.tgz", dev: true }))[0], /not https:\/\/registry/);
  assert.match(checkLock(lockWith("node_modules/x", { ...good, integrity: undefined }))[0], /no sha512 integrity/);
  assert.match(checkLock(lockWith("node_modules/x", { link: true, resolved: "../x" }))[0], /linked local package/);
  assert.deepEqual(checkLock(lockWith("node_modules/x", good)), []);
});

test("native addons are refused in what is bundled: an install script, binding.gyp, or a loader package", () => {
  assert.match(checkLock(lockWith("node_modules/x", { ...good, hasInstallScript: true }))[0], /install script/);
  assert.match(checkLock(lockWith("node_modules/x", { ...good, gypfile: true }))[0], /native addon/);
  assert.match(checkLock(lockWith("node_modules/node-gyp-build", good))[0], /native addon loader/);
  assert.match(checkLock(lockWith("node_modules/x", { ...good, dependencies: { bindings: "^1.5.0" } }))[0], /depends on bindings/);
  // a dev tool with an install script (esbuild itself) is never shipped: installed with --ignore-scripts, allowed
  assert.deepEqual(checkLock(lockWith("node_modules/x", { ...good, hasInstallScript: true, dev: true })), []);
  assert.equal(checkManifest({ dependencies: { "node-addon-api": "8.0.0" } }).length, 1);
  assert.deepEqual(checkBundleText("process.dlopen(module, file)"), ["calls process.dlopen (a native addon)"]);
  assert.deepEqual(checkBundleText('const b = require("./build/Release/addon.node")'), ["requires a .node file (a native addon)"]);
  assert.deepEqual(checkBundleText("const x = 1; // nothing native"), []);
});

/** a copy of the app with one extra source file in a module */
function appWith(moduleText) {
  const dir = tmp();
  cpSync(join(appDir, "src"), join(dir, "src"), { recursive: true });
  for (const f of ["package.json", "package-lock.json"]) cpSync(join(appDir, f), join(dir, f));
  writeFileSync(join(dir, "src", "modules", "bad.mjs"), moduleText);
  return dir;
}

test("a module that imports a .node file or a native loader fails the build", async () => {
  const dir1 = appWith('import addon from "./addon.node";\nconsole.log(addon);\n');
  writeFileSync(join(dir1, "src", "modules", "addon.node"), "");
  await assert.rejects(build({ appDir: dir1, srcDir: join(dir1, "src"), outDir: join(dir1, "dist"), version: "0.0.1" }), /native addon refused: \.\/addon\.node/);
  const dir2 = appWith('import bindings from "bindings";\nbindings("x");\n');
  await assert.rejects(build({ appDir: dir2, srcDir: join(dir2, "src"), outDir: join(dir2, "dist"), version: "0.0.1" }), /native addon loader refused: bindings/);
});

test("the build: one self-contained file per module, only node: built-ins left to import, the version inside, and the same bytes twice", async () => {
  const a = await build({ outDir: join(tmp(), "a") });
  const b = await build({ outDir: join(tmp(), "b") });
  const modules = readdirSync(join(appDir, "src", "modules")).filter((f) => f.endsWith(".mjs")).map((f) => `modules/${f}`);
  assert.deepEqual(Object.keys(a.files).sort(), ["core.mjs", ...modules].sort(), "one file for the core and one per module, no shared chunks");
  assert.deepEqual(a.files, b.files, "reproducible: two builds, the same sha256 for every file");
  const version = JSON.parse(readFileSync(join(appDir, "..", "version.json"), "utf8")).version;
  const { LEFT_OUT } = await import("../app/build.mjs");
  for (const rel of Object.keys(a.files)) {
    // block comments out first: a library's doc comment may show "import x from 'y'" as an example
    const text = readFileSync(join(a.outDir, rel), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const imports = [...text.matchAll(/^\s*import\s[^;]*?from\s+["']([^"']+)["']/gm), ...text.matchAll(/\bimport\(\s*["']([^"']+)["']\s*\)/g)].map((m) => m[1]);
    // the only bare names left: Baileys' optional peers, left out on purpose (build.mjs LEFT_OUT: Baileys catches their absence)
    for (const spec of imports) if (!LEFT_OUT.includes(spec)) assert.match(spec, /^node:/, `${rel} imports ${spec}: the bundle must be self-contained`);
    assert.ok(!/\.\.\/(config|log|redact|supervisor|module-runtime)\.mjs/.test(text), `${rel} still points at a source file`);
  }
  assert.match(readFileSync(join(a.outDir, "core.mjs"), "utf8"), new RegExp(`"${version.replace(/\./g, "\\.")}"`));
  assert.deepEqual(JSON.parse(readFileSync(join(a.outDir, "files.json"), "utf8")), { version, files: a.files });
});
