// Dead code is caught as it appears (audit 2026-12, PR-8). The scan is scripts/dead-code-scan.mjs; read only.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { unreachableFiles, unusedExports, unusedI18nKeys } from "./dead-code-scan.mjs";

/**
 * Exports nothing imports, that were already there when the guard was added. Not in the audit list the CTO confirmed for deletion,
 * so they stay until it says so; delete the line with the symbol. A NEW unused export fails the test.
 */
const KNOWN_UNUSED_EXPORTS = [
  "src/lib/mes/catalog.ts: FOILS",
  "src/lib/mes/catalog.ts: GRAINS",
  "src/lib/mes/catalog.ts: LAMINATIONS",
  "src/lib/mes/catalog.ts: MATERIAL_SOURCES",
  "src/lib/mes/catalog.ts: PRIORITIES",
  "src/lib/mes/catalog.ts: PRODUCT_KINDS",
  "src/lib/mes/catalog.ts: wasteFromGross",
  "src/lib/mes/mail/ingest.ts: duplicateOrder",
  "src/lib/mes/mail/ingest.ts: isOrderFile",
  "src/lib/mes/mail/triage-shadow.server.ts: TRIAGE_MODES",
  "src/lib/mes/print-wake.server.ts: mainAliveInCache",
  "src/lib/mes/quote-rules.ts: runUnitOf",
  "src/lib/mes/quote-rules.ts: stationRule",
  "src/lib/mes/quote.ts: chargesTotal",
  "src/lib/mes/quote.ts: dieFromUps",
  "src/lib/mes/quote.ts: quoteTiers",
  "src/lib/mes/rules/agent.ts: AgentBlank",
  "src/lib/mes/rules/dies.ts: DEFAULT_SHEET_LIMIT",
  "src/lib/mes/rules/hash-query.ts: ALL_DOC_TYPES",
  "src/lib/mes/rules/intake-item-memory.ts: INDEX_FIELDS",
  "src/lib/mes/rules/intake-item-memory.ts: MEMORY_MODES",
  "src/modules/trial_demo/rules/trial.ts: exampleUps",
  "src/lib/mes/scan-read.ts: readOrderImages",
  "src/modules/meals/rules/fax.ts: FaxStatus",
  "src/modules/meals/rules/relay-watch.ts: testTarget",
  "src/modules/purchasing/rules/order.ts: isOurNumber",
  "src/modules/purchasing/server/apply.server.ts: statusHe",
  "src/modules/registry.ts: moduleOfPath",
  "src/lib/mes/rules/gold-server.ts: criticalBlocked",
];

/** Vendored from GOLD-NEST by scripts/sync-gold-nest.mjs: a local edit is overwritten by the next sync, so these stay. */
const VENDORED = [
  "src/lib/nest/engine/generator/template.mjs: zoneSizes",
  "src/lib/nest/engine/geom.mjs: invert",
  "src/lib/nest/engine/parse.mjs: parsePdf",
];

test("every code file under src is reachable from a route, start.ts, router.tsx, server/, a test or a script", () => {
  assert.deepEqual(unreachableFiles(), []);
});

test("no export that nothing imports and its own file does not use (beyond the listed baseline)", () => {
  const known = new Set([...KNOWN_UNUSED_EXPORTS, ...VENDORED]);
  const found = unusedExports();
  assert.deepEqual(found.filter((x) => !known.has(x)), [], "a new unused export: delete it, or use it");
  assert.deepEqual([...known].filter((x) => !found.includes(x)), [], "stale entry in the baseline: remove it from this test");
});

test("every Hebrew-book key is named somewhere in the code (a `prefix.${x}` template counts for its prefix)", () => {
  assert.deepEqual(unusedI18nKeys(), []);
});

test("the scan itself finds a planted unreachable file, unused export and unused key", () => {
  const root = mkdtempSync(join(tmpdir(), "dead-"));
  const put = (f, text) => {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), text);
  };
  put("src/router.tsx", 'import { used } from "@/lib/used";\nimport "@/lib/i18n/he";\nimport "@/lib/i18n/en";\nimport "@/lib/screen";\nconsole.log(used);\n');
  put("src/lib/used.ts", "export const used = 1;\nexport const nobody = 2;\n");
  put("src/lib/orphan.ts", "export const orphan = 3;\n");
  put("src/lib/i18n/he.ts", 'export const he = {\n  "a.live": "x",\n  "a.dead": "y",\n};\n');
  put("src/lib/i18n/en.ts", "export const en = {};\n");
  put("src/lib/screen.ts", 't("a.live");\n');
  assert.deepEqual(unreachableFiles(root), ["src/lib/orphan.ts"]);
  assert.deepEqual(unusedExports(root).filter((x) => !x.includes("orphan")), ["src/lib/used.ts: nobody"]);
  assert.deepEqual(unusedI18nKeys(root), ["a.dead"]);
  rmSync(root, { recursive: true });
});
