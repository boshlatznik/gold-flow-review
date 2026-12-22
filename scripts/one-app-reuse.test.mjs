// The one app (the owner 2.12: "תתבסס על הקוד הקיים - כל הפונקציות קיימות - אל תבנה קוד כפול!"): the app's screens and endpoints CALL the
// existing flows; the native bridge only supplies input (a code, a signature image, a photo, a place). This test fails when a second
// implementation of an existing flow appears.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync, existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const ROOT = new URL("..", import.meta.url).pathname;
function files(dir, out = []) {
  for (const name of readdirSync(join(ROOT, dir))) {
    const rel = join(dir, name);
    const st = statSync(join(ROOT, rel));
    if (st.isDirectory()) files(rel, out);
    else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith(".gen.ts")) out.push(rel);
  }
  return out;
}
const SRC = files("src").map((f) => ({ f, text: readFileSync(join(ROOT, f), "utf8") }));

/** each flow is defined once. A name listed as optional may not exist yet (it lands with its stage), but never twice */
const ONCE = ["scanPalletCore", "scanPallet", "scanOntoTruck", "scanCarton", "signNotesTogether", "storePod", "findNoteId", "submitScan", "CameraScan", "SignPad", "ReceiveScan"];
const AT_MOST_ONCE = ["samePalletCore", "scanOntoTruckCore", "scanCartonCore", "signNotesCore", "addNotePhoto", "receiveForApp", "NativeScan"];
const defs = (name) => SRC.filter(({ text }) => new RegExp(`export (async )?(function|const|class) ${name}\\b`).test(text)).map(({ f }) => f);

test("every scan / sign / carton / receive / POD flow is defined exactly once", () => {
  for (const name of ONCE) assert.equal(defs(name).length, 1, `${name}: ${defs(name).join(", ") || "missing"}`);
  for (const name of AT_MOST_ONCE) assert.ok(defs(name).length <= 1, `${name} defined twice: ${defs(name).join(", ")}`);
});

/** the one app's own files: they call the flows above and keep only their own bookkeeping */
const APP_FILES = ["src/lib/app-bridge.ts", "src/lib/mes/app-api.server.ts", "src/lib/mes/app-receive-hook.ts", "src/components/native-scan.tsx", "src/routes/_app/m.queue.tsx"].filter((f) => existsSync(join(ROOT, f)));

test("the app's files write only their own tables (app_actions, app_files), never a flow's tables", () => {
  for (const f of APP_FILES) {
    const text = readFileSync(join(ROOT, f), "utf8");
    for (const m of text.matchAll(/\b(insert\s+into|update|delete\s+from)\s+([a-z_]+)/gi)) {
      const table = m[2].toLowerCase();
      if (["set", "on"].includes(table)) continue;
      assert.ok(["app_actions", "app_files"].includes(table), `${f} writes ${table}: call the existing flow instead`);
    }
  }
});

test("no second scanner, signing pad or code parser in the app's files", () => {
  for (const f of APP_FILES) {
    const text = readFileSync(join(ROOT, f), "utf8");
    assert.doesNotMatch(text, /getUserMedia|BarcodeDetector|makeDetector/, `${f}: the web camera lives in components/camera-scan.tsx`);
    assert.doesNotMatch(text, /<canvas|getContext\(\s*["']2d/, `${f}: the signing pad lives in components/sign-pad.tsx`);
    assert.doesNotMatch(text, /function\s+(parsePalletCode|jobFromScan|scanKind|parseBoxCode)\b/, `${f}: codes are parsed by the existing rules`);
  }
});

test("the app's server actions call the existing cores (no copy of their logic)", () => {
  const f = "src/lib/mes/app-api.server.ts";
  if (!existsSync(join(ROOT, f))) return;
  const text = readFileSync(join(ROOT, f), "utf8");
  const uses = { "truck.load": "scanOntoTruckCore", "ship.pallet": "scanPalletCore", "ship.carton": "scanCartonCore", "notes.sign": "signNotesCore", "pod.photo": "addNotePhoto", "receive.scan": "appReceive" };
  for (const [action, core] of Object.entries(uses)) {
    if (!text.includes(`"${action}"`)) continue;
    assert.ok(text.includes(core), `${action} must call ${core}`);
  }
});
