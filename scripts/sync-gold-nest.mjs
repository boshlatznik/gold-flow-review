#!/usr/bin/env node
/**
 * GOLD-NEST → GOLD FLOW: מעתיק את המנוע (engine/) ואת כלי הבדיקה, ומחיל את שני השינויים של GOLD FLOW.
 *   node scripts/sync-gold-nest.mjs [תיקיית GOLD-NEST]     (ברירת מחדל: Documents/gold-nest ליד netiv-test)
 *
 * • כל קובץ מנוע מתחיל ב־@ts-nocheck (JS כמו שהוא; ההתנהגות נבדקת בכלי ההשוואה ב־_test/nest).
 * • parallel.mjs: worker threads רק כשהקובץ רץ כמו שהוא (פיתוח, בדיקות). ארוז ל־Vercel — באותו תהליך, חיפוש אחד.
 * • generator/photo.mjs: בלי @anthropic-ai/sdk — הקריאה למודל עוברת ב־src/lib/nest/photo.server.ts דרך
 *   חיבור ה־AI של האתר (aiFetch), כ־call של suggestFromPhotos.
 * • כלי הבדיקה (_test/nest) קוראים את קבצי הייחוס של הסכינאי מתיקיית GOLD-NEST (refs/) — קבצי לקוחות לא נכנסים למאגר.
 * בסוף: gold-nest-snapshot.txt (sha1 של מה שהועתק) — לפיו המעקב היומי יודע אם GOLD-NEST השתנה.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const APP = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const SRC = path.resolve(process.argv[2] || path.join(APP, "..", "..", "gold-nest"));
const ENGINE_OUT = path.join(APP, "src", "lib", "nest", "engine");
const TOOLS_OUT = path.join(APP, "_test", "nest");
const HEADER = "// @ts-nocheck — מנוע GOLD-NEST כמו שהוא (JS), נבדק בכלי ההשוואה (_test/nest)\n";

if (!fs.existsSync(path.join(SRC, "engine", "pipeline.mjs"))) {
  console.error(`לא נמצא GOLD-NEST ב־${SRC}`);
  process.exit(1);
}

function must(text, find, file) {
  if (!text.includes(find)) throw new Error(`${file}: לא נמצא המקום לשינוי — "${find.slice(0, 60)}". GOLD-NEST השתנה; לעדכן את scripts/sync-gold-nest.mjs`);
}

/** parallel.mjs: חיפוש באותו תהליך כשהקוד ארוז (Vercel) */
function patchParallel(text) {
  const file = "parallel.mjs";
  const run = "function runWorker(data) {\n  return new Promise((resolve, reject) => {";
  must(text, run, file);
  text = text.replace(
    run,
    `// GOLD FLOW: worker threads only when this file runs as itself (dev, tests, CLI). Bundled for Vercel the
// module URL is the server chunk, not this file — there the same work runs in this thread (one search).
export const CAN_THREAD = import.meta.url.endsWith("/parallel.mjs") && process.env.NEST_THREADS !== "0";

function inline(data) {
  const { mode, types, opts, jobs } = data;
  if (mode === "nfp") {
    const hx = (opts.gapX ?? opts.gap ?? 0) / 2, hy = (opts.gapY ?? opts.gap ?? 0) / 2;
    const bases = new Map(types.map((t) => [t.type, baseVariants(t, hx, hy)]));
    return jobs.map(([ta, tb, d, va, vb]) => [baseKey(ta, tb, d, va), computeBaseNfp(bases.get(ta)[va], bases.get(tb)[vb], d)]);
  }
  return nest(types, opts);
}

function runWorker(data) {
  if (!CAN_THREAD) return Promise.resolve().then(() => inline(data));
  return new Promise((resolve, reject) => {`,
  );
  const threads = "threads = Math.max(1, Math.min(6, os.cpus().length))) {";
  must(text, threads, file);
  return text.replace(threads, "threads = CAN_THREAD ? Math.max(1, Math.min(6, os.cpus().length)) : 1) {");
}

/** photo.mjs: בלי ה־SDK של Anthropic — call תמיד מגיע מ־GOLD FLOW */
function patchPhoto(text) {
  const file = "generator/photo.mjs";
  const start = text.indexOf("async function anthropicCall(content, schema) {");
  must(text, "async function anthropicCall(content, schema) {", file);
  const end = text.indexOf("\n}\n", start);
  if (end < 0) throw new Error(`${file}: סוף anthropicCall לא נמצא`);
  return (
    text.slice(0, start) +
    `async function anthropicCall() {
  // GOLD FLOW: no Anthropic SDK here — src/lib/nest/photo.server.ts passes a call through the site AI connection
  throw new Error("זיהוי מתמונה עובר דרך חיבור ה־AI של האתר");` +
    text.slice(end)
  ).replace("export const photoConfigured = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);", "export const photoConfigured = () => false; // GOLD FLOW: always called with a call (photo.server.ts)");
}

function copyEngine() {
  const out = [];
  fs.rmSync(ENGINE_OUT, { recursive: true, force: true });
  for (const sub of ["", "generator"]) {
    const from = path.join(SRC, "engine", sub);
    const to = path.join(ENGINE_OUT, sub);
    fs.mkdirSync(to, { recursive: true });
    for (const name of fs.readdirSync(from)) {
      if (!name.endsWith(".mjs")) continue;
      let text = fs.readFileSync(path.join(from, name), "utf8");
      if (sub === "" && name === "parallel.mjs") text = patchParallel(text);
      if (sub === "generator" && name === "photo.mjs") text = patchPhoto(text);
      fs.writeFileSync(path.join(to, name), HEADER + text);
      out.push(path.posix.join("engine", sub, name));
    }
  }
  return out;
}

/** כלי הבדיקה: המנוע מ־src/lib/nest/engine, וקבצי הייחוס מתיקיית GOLD-NEST */
function copyTools() {
  // test-units: the splitter on real dies (owner 23.10: the ear box AKK160468 was cut in two) — runs where refs/ is
  const tools = ["compare-refs.mjs", "test-autocrease.mjs", "test-photo.mjs", "generator-check.mjs", "test-calibration.mjs", "test-units.mjs", "test-truth.mjs"];
  fs.mkdirSync(TOOLS_OUT, { recursive: true });
  for (const name of tools) {
    const from = path.join(SRC, "tools", name);
    if (!fs.existsSync(from)) continue;
    let text = fs.readFileSync(from, "utf8").split("../engine/").join("../../src/lib/nest/engine/");
    const root = "const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');";
    if (text.includes(root)) {
      text = text.replace(
        root,
        "// GOLD FLOW: the die-maker reference files (customer files) stay in the GOLD-NEST folder — not in this repo.\n// GOLD_NEST_DIR overrides; default: Documents/gold-nest next to the netiv-test folder\nconst ROOT = process.env.GOLD_NEST_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..', 'gold-nest');",
      );
    }
    // a fixture read by URL (test-photo: refs/photo-blank, a customer's box; test-units: '../refs/jobdata/' + f) — from
    // the GOLD-NEST folder too
    const byUrl = /new URL\('\.\.\/refs\/([^']*)'((?: \+ [^,)]+)?), import\.meta\.url\)/g;
    // ...and as a template string (test-photo 1.9.5: new URL(`../refs/photo-blank/${f}`, import.meta.url))
    const byTemplate = /new URL\(`\.\.\/refs\/([^`]*)`, import\.meta\.url\)/g;
    if (byUrl.test(text) || byTemplate.test(text)) {
      const firstImport = text.indexOf("\nimport ");
      const head =
        "\nimport { pathToFileURL as goldNestUrl } from 'node:url';\n// GOLD FLOW: the reference files (customer files) stay in the GOLD-NEST folder — not in this repo. GOLD_NEST_DIR overrides\nconst GOLD_NEST = process.env.GOLD_NEST_DIR ? goldNestUrl(`${process.env.GOLD_NEST_DIR}/`) : new URL('../../../../gold-nest/', import.meta.url);";
      text = text.slice(0, firstImport) + head + text.slice(firstImport);
      text = text.replace(byUrl, "new URL('refs/$1'$2, GOLD_NEST)").replace(byTemplate, "new URL(`refs/$1`, GOLD_NEST)");
    }
    fs.writeFileSync(path.join(TOOLS_OUT, name), text);
  }
}

/** sha1 של הקבצים ב־GOLD-NEST (כמו המעקב היומי) */
function snapshot() {
  const rows = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(path.join(SRC, dir))) {
      const rel = dir ? `${dir}/${name}` : name;
      const full = path.join(SRC, rel);
      if (fs.statSync(full).isDirectory()) {
        if (name !== "node_modules") walk(rel);
      } else if (/\.(mjs|js|html|md|json)$/.test(name)) rows.push(`${crypto.createHash("sha1").update(fs.readFileSync(full)).digest("hex")}  ${rel}`);
    }
  };
  for (const dir of ["engine", "tools", "public"]) walk(dir);
  for (const name of ["GOLD-FLOW-integration-brief.md", "README.md", "package.json"]) {
    const full = path.join(SRC, name);
    if (fs.existsSync(full)) rows.push(`${crypto.createHash("sha1").update(fs.readFileSync(full)).digest("hex")}  ${name}`);
  }
  rows.sort((a, b) => a.slice(42).localeCompare(b.slice(42)));
  fs.writeFileSync(path.join(TOOLS_OUT, "gold-nest-snapshot.txt"), rows.join("\n") + "\n");
}

/**
 * "אטלס האריזה" (בעלים, 21.10.2026: "תכניס את האטלס ללימוד באתר"): ספר הקריאה של GOLD-NEST (docs/atlas/dist — נבנה שם
 * ב־tools/build-atlas.mjs, הציורים מהמנוע) → public/guide/atlas.html + .pdf, והפרקים → rules/atlas.json למרכז ההדרכה
 */
function copyAtlas() {
  const dist = path.join(SRC, "docs", "atlas", "dist");
  if (!fs.existsSync(path.join(dist, "atlas.html"))) return false;
  for (const name of ["atlas.html", "atlas.pdf"]) fs.copyFileSync(path.join(dist, name), path.join(APP, "public", "guide", name));
  fs.copyFileSync(path.join(dist, "atlas.json"), path.join(APP, "src", "lib", "mes", "rules", "atlas.json"));
  return true;
}

const files = copyEngine();
copyTools();
copyAtlas();
snapshot();
const version = JSON.parse(fs.readFileSync(path.join(SRC, "package.json"), "utf8")).version;
console.log(`GOLD-NEST ${version}: ${files.length} קבצי מנוע הועתקו, כלי הבדיקה ב־_test/nest, snapshot עודכן`);
