#!/usr/bin/env node
/**
 * The nightly full DB suite in shards (CI plan PR3, .github/workflows/nightly-tests.yml): every test in package.json `test:db`,
 * split by recorded per-file time (scripts/ci-timings.json). foreign-order runs too since 13.12: its one fixture (_test/fixtures/PO_153545.pdf) is in git.
 *
 *   node scripts/ci-nightly-shards.mjs      prints "shards=<json>" for $GITHUB_OUTPUT
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dbTestUniverse, SHARDS, shardTests } from "./ci-select-tests.mjs";

/** what the nightly runs: the whole test:db list */
export function nightlyTests(universe) {
  return [...universe];
}

/** the matrix rows: { shard, of, seconds, tests } */
export function nightlyShards(universe, timings, n = SHARDS) {
  const shards = shardTests(nightlyTests(universe), n, timings);
  return shards.map((s, i) => ({ shard: i + 1, of: shards.length, seconds: s.seconds, tests: s.tests.join(" ") }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const universe = dbTestUniverse(JSON.parse(readFileSync("package.json", "utf8")));
  let timings = {};
  try {
    timings = JSON.parse(readFileSync("scripts/ci-timings.json", "utf8"));
  } catch {
    timings = {};
  }
  console.log(`shards=${JSON.stringify(nightlyShards(universe, timings))}`);
}
