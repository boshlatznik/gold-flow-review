#!/usr/bin/env node
// esbuild bundling of the GOLD FLOW Server Node core (docs/specs/gold-flow-server.md §1, §9): one self-contained file per module,
// no node_modules on the server, so the registry is never reached at runtime and no install script ever runs there.
//   dist/core.mjs, dist/modules/<name>.mjs, dist/files.json (every file's sha256: the input of the signed manifest, stage 4)
// The build refuses (and test/build.test.mjs proves it):
//   - a native addon: a `.node` file, or the loaders that fetch one (bindings, node-gyp-build, prebuild-install, …);
//   - a dependency from anywhere but the npm registry (git, GitHub, a tarball URL, a local path), or without an integrity hash;
//   - an install script in anything that is bundled (dev tools such as esbuild are installed with --ignore-scripts and never shipped).
// The output is reproducible: two builds of the same source give the same bytes (the CI job builds twice and compares).
//   node build.mjs [outDir]
import { createHash } from "node:crypto";
import { builtinModules } from "node:module";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const REGISTRY = "https://registry.npmjs.org/";
/** packages whose only job is to load a compiled addon */
export const NATIVE_LOADERS = ["bindings", "node-gyp-build", "node-gyp-build-optional-packages", "prebuild-install", "node-pre-gyp", "@mapbox/node-pre-gyp", "node-addon-api", "nan", "cmake-js"];
const SPEC_OK = /^(?:[~^]?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?|\d+\.\d+\.x|\d+\.x)$/;

/** problems in package.json: every dependency must be a plain version from the registry */
export function checkManifest(pkg) {
  const problems = [];
  for (const field of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    for (const [name, spec] of Object.entries(pkg[field] ?? {})) {
      if (!SPEC_OK.test(String(spec))) problems.push(`${field}.${name} = "${spec}": only a version from the npm registry (no git, GitHub, URL, file or alias)`);
      if (field !== "devDependencies" && NATIVE_LOADERS.includes(name)) problems.push(`${field}.${name}: a native addon loader; native addons are refused`);
    }
  }
  if (pkg.scripts && Object.keys(pkg.scripts).some((s) => /^(pre|post)?install$|^prepare$/.test(s))) problems.push("package.json has an install script of its own");
  return problems;
}

/**
 * Install scripts of bundled packages, allowed by name with the reason. None of them ever runs: every install is --ignore-scripts
 * (CI, server-release.yml), and only the bundled JS reaches a server. Any other package with an install script is refused.
 */
export const INSTALL_SCRIPT_OK = {
  "@whiskeysockets/baileys": "preinstall only checks that Node is 20 or later (engine-requirements.js)",
  protobufjs: "postinstall only prints a notice for old protobufjs CLI users (scripts/postinstall)",
};

/**
 * Optional peers of Baileys that load native code (sharp) or are not needed by the meals standby (image thumbnails, link previews,
 * audio). Left out of the bundle: Baileys catches their absence. Never installed (--legacy-peer-deps, as host 1.2.3).
 */
export const LEFT_OUT = ["sharp", "jimp", "link-preview-js", "audio-decode"];

/** problems in package-lock.json: registry sources with integrity only; no native addon or install script in what is bundled */
export function checkLock(lock) {
  const problems = [];
  if (!lock || lock.lockfileVersion < 2 || typeof lock.packages !== "object") return ["package-lock.json must be lockfileVersion 2 or 3"];
  for (const [path, p] of Object.entries(lock.packages)) {
    if (path === "") continue;
    const name = path.replace(/^.*node_modules\//, "");
    if (p.link) {
      problems.push(`${path}: a linked local package`);
      continue;
    }
    if (!String(p.resolved ?? "").startsWith(REGISTRY)) problems.push(`${path}: resolved from "${p.resolved ?? "nowhere"}", not ${REGISTRY}`);
    if (!/^sha512-/.test(String(p.integrity ?? ""))) problems.push(`${path}: no sha512 integrity`);
    if (p.dev) continue;
    if (p.hasInstallScript && !INSTALL_SCRIPT_OK[name]) problems.push(`${path}: has an install script and would be bundled`);
    if (LEFT_OUT.includes(name)) problems.push(`${path}: ${name} is left out of the bundle and must not be installed (--legacy-peer-deps)`);
    if (p.gypfile) problems.push(`${path}: builds a native addon (binding.gyp)`);
    if (NATIVE_LOADERS.includes(name)) problems.push(`${path}: a native addon loader`);
    for (const dep of Object.keys({ ...(p.dependencies ?? {}), ...(p.optionalDependencies ?? {}) }))
      if (NATIVE_LOADERS.includes(dep)) problems.push(`${path}: depends on ${dep}, a native addon loader`);
  }
  return problems;
}

/** esbuild plugin: a bundle that would load a native addon fails the build */
export const nativeGuard = {
  name: "gf-native-guard",
  setup(b) {
    b.onResolve({ filter: /\.node$/ }, (args) => ({ errors: [{ text: `native addon refused: ${args.path} (imported from ${args.importer})` }] }));
    const loaders = new RegExp(`^(?:${NATIVE_LOADERS.map((n) => n.replace(/[/.]/g, "\\$&")).join("|")})$`);
    b.onResolve({ filter: loaders }, (args) => ({ errors: [{ text: `native addon loader refused: ${args.path} (imported from ${args.importer})` }] }));
  },
};

/**
 * Host 1.2.3's files run their own main when started directly ("am I the entry file?"). Inside a bundle that check is true, because
 * the bundle IS the entry file, so they would start 1.2.3's loop and connect, bypassing the module's watch mode. The guard of each file
 * below is turned off in the bundle (the source is not touched). A file whose guard is not found exactly once fails the build: if 1.2.3
 * ever changed, nothing would silently run.
 */
export const MAIN_GUARDS = {
  "public/gold-host/whatsapp/whatsapp.mjs": "if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {",
  "public/gold-host/whatsapp/worker.mjs": "if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) await start();",
};
const OFF = { "public/gold-host/whatsapp/whatsapp.mjs": "if (false) {", "public/gold-host/whatsapp/worker.mjs": "if (false) await start();" };

export function noMain(repoRoot) {
  return {
    name: "gf-no-main",
    setup(b) {
      b.onLoad({ filter: /[\\/]public[\\/]gold-host[\\/]whatsapp[\\/][^\\/]+\.mjs$/ }, (args) => {
        const rel = relative(repoRoot, args.path).split(sep).join("/");
        const guard = MAIN_GUARDS[rel];
        if (!guard) return { errors: [{ text: `${rel}: a file of host 1.2.3 with no known main guard` }] };
        const text = readFileSync(args.path, "utf8").replace(/\r\n/g, "\n");
        const n = text.split(guard).length - 1;
        if (n !== 1) return { errors: [{ text: `${rel}: its main guard was found ${n} times, not once` }] };
        return { contents: text.replace(guard, OFF[rel]), loader: "js" };
      });
    },
  };
}

/** a Node built-in imported without "node:" (util, crypto, … in CommonJS dependencies) is imported as node:<name>, so a bundle names only node: */
export const nodePrefix = {
  name: "gf-node-prefix",
  setup(b) {
    const names = new Set(builtinModules.filter((n) => !n.startsWith("_")));
    b.onResolve({ filter: /^[a-z_/]+$/ }, (args) => (names.has(args.path) ? { path: `node:${args.path}`, external: true } : undefined));
  },
};

/** a bundle's text must not open a compiled addon by itself either */
export function checkBundleText(text) {
  const problems = [];
  if (/process\.dlopen\s*\(/.test(text)) problems.push("calls process.dlopen (a native addon)");
  if (/require\s*\(\s*["'`][^"'`]*\.node["'`]\s*\)/.test(text)) problems.push("requires a .node file (a native addon)");
  return problems;
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

const listFiles = (dir) =>
  readdirSync(dir, { withFileTypes: true })
    .flatMap((e) => (e.isDirectory() ? listFiles(join(dir, e.name)) : [join(dir, e.name)]))
    .sort();

/**
 * Build the bundles.
 * @param {{ srcDir?: string, outDir?: string, version?: string, appDir?: string }} [opts]
 * @returns {Promise<{ files: Record<string, string>, outDir: string }>} published path → sha256
 */
export async function build({ appDir = here, srcDir = join(appDir, "src"), outDir = join(appDir, "dist"), version } = {}) {
  const problems = [
    ...checkManifest(JSON.parse(readFileSync(join(appDir, "package.json"), "utf8"))).map((p) => `package.json: ${p}`),
    ...checkLock(JSON.parse(readFileSync(join(appDir, "package-lock.json"), "utf8"))).map((p) => `package-lock.json: ${p}`),
  ];
  if (problems.length) throw new Error(`build refused:\n- ${problems.join("\n- ")}`);
  const v = version ?? JSON.parse(readFileSync(join(appDir, "..", "version.json"), "utf8")).version;
  const { build: esbuild } = await import("esbuild");
  const entryPoints = [join(srcDir, "core.mjs"), ...readdirSync(join(srcDir, "modules")).filter((f) => f.endsWith(".mjs")).sort().map((f) => join(srcDir, "modules", f))];
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  const result = await esbuild({
    entryPoints,
    outbase: srcDir,
    outdir: outDir,
    outExtension: { ".js": ".mjs" },
    bundle: true,
    splitting: false,
    platform: "node",
    format: "esm",
    target: "node22",
    charset: "utf8",
    legalComments: "eof",
    sourcemap: false,
    minify: false,
    logLevel: "silent",
    absWorkingDir: appDir,
    define: { __GF_VERSION__: JSON.stringify(v) },
    // CommonJS dependencies (Baileys and its tree, later) still call require inside an ES module bundle
    banner: { js: 'import { createRequire as __gfRequire } from "node:module";\nconst require = __gfRequire(import.meta.url);' },
    external: LEFT_OUT,
    // host 1.2.3's WhatsApp code (public/gold-host/whatsapp, frozen) is bundled as it is; its bare imports resolve from this folder
    nodePaths: [join(appDir, "node_modules")],
    plugins: [nativeGuard, nodePrefix, noMain(join(appDir, "..", ".."))],
    write: true,
  });
  if (result.errors.length) throw new Error(result.errors.map((e) => e.text).join("\n"));
  const files = {};
  for (const file of listFiles(outDir)) {
    const rel = relative(outDir, file).split(sep).join("/");
    const buf = readFileSync(file);
    if (rel.endsWith(".node")) throw new Error(`build refused: ${rel} is a native addon`);
    const bad = checkBundleText(buf.toString("utf8"));
    if (bad.length) throw new Error(`build refused: ${rel} ${bad.join("; ")}`);
    files[rel] = sha256(buf);
  }
  writeFileSync(join(outDir, "files.json"), `${JSON.stringify({ version: v, files }, null, 2)}\n`);
  return { files, outDir };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  build(process.argv[2] ? { outDir: process.argv[2] } : {}).then(
    ({ files, outDir }) => console.log(`built ${Object.keys(files).length} file(s) in ${outDir}:\n${Object.entries(files).map(([f, h]) => `  ${h}  ${f}`).join("\n")}`),
    (e) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    },
  );
}
