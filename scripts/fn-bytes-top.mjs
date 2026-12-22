#!/usr/bin/env node
/**
 * מפרט 06: 5 פעולות השרת הגדולות לפי בתים, מיומן Vercel (שורות {"t":"fn-bytes"} ש־timeServerFns כותב כל 5 דקות למופע).
 *   vercel logs <deployment> --json | node --import ./_test/db/register.mjs scripts/fn-bytes-top.mjs [N]
 *   node --import ./_test/db/register.mjs scripts/fn-bytes-top.mjs [N] < logs.txt
 * מדפיס טבלה: פעולה, קריאות, שורות לקריאה, בתים לקריאה, בתים מוערכים.
 */
import { readFileSync } from "node:fs";
import { topFromLogs } from "../src/lib/error-report/fn-bytes.ts";

const n = Number(process.argv[2]) || 5;
const lines = readFileSync(0, "utf8").split("\n");
const rows = topFromLogs(lines, n);
if (!rows.length) {
  console.log("no fn-bytes lines found");
  process.exit(0);
}
const pad = (v, w) => String(v).padStart(w);
console.log(`${"function".padEnd(52)}${pad("calls", 8)}${pad("rows/call", 11)}${pad("bytes/call", 12)}${pad("est. total MB", 15)}`);
for (const r of rows) console.log(`${r.fn.padEnd(52)}${pad(r.calls, 8)}${pad(r.rowsPerCall, 11)}${pad(r.bytesPerCall, 12)}${pad((r.estBytes / 1e6).toFixed(1), 15)}`);
