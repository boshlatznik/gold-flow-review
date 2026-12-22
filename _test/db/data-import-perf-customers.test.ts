// /setup/import: a 20,000-row customers file as 40 batches of 500 — every row lands once, the timing is printed (one file per kind: each stays well under the per-file limit).
import { test } from "node:test";
import { perf } from "./import-perf-helper.ts";

test("a 20,000-row customers file goes in as 40 batches of 500: every row lands once, a second run adds nothing", async () => {
  await perf("customers");
});
