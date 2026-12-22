// מפרט 06 (Neon egress): שורות וגודל תשובה לכל פעולת שרת — דגימה, סיכום בחלון, ו־5 הגדולות מהיומן.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { approxBytes, approxRows, createByteTally, topFromLogs } from "@/lib/error-report/fn-bytes";

test("approxRows counts list items (also inside an object, one level), anything else is 0; approxBytes is the JSON length, capped, and never throws", () => {
  assert.equal(approxRows([1, 2, 3]), 3);
  assert.equal(approxRows({ ok: true, data: [1, 2], other: [3] }), 3);
  assert.equal(approxRows({ ok: true, data: { rows: [1, 2, 3] } }), 0, "only the top level of an object");
  assert.equal(approxRows("x"), 0);
  assert.equal(approxRows(null), 0);
  assert.equal(approxBytes({ a: "abc" }), JSON.stringify({ a: "abc" }).length);
  assert.equal(approxBytes("x".repeat(100), 10), 10, "capped");
  const loop: Record<string, unknown> = {};
  loop.self = loop;
  assert.equal(approxBytes(loop), null, "a cycle is not measured and does not throw");
  assert.equal(approxBytes(undefined), 0);
});

test("the tally samples every Nth call per function (the first always), sums per function, and writes one JSON line per window", () => {
  let now = 0;
  const tally = createByteTally({ every: 3, windowMs: 1000, clock: () => now });
  const picks = Array.from({ length: 7 }, () => tally.shouldSample("a.fn"));
  assert.deepEqual(picks, [true, false, true, false, false, true, false], "first, then every third (n % 3 === 0)");
  assert.equal(tally.shouldSample("b.fn"), true);
  assert.equal(tally.record("a.fn", { rows: 100, bytes: 5000 }), null);
  assert.equal(tally.record("a.fn", null), null);
  assert.equal(tally.record("a.fn", { rows: 300, bytes: 7000 }), null);
  assert.equal(tally.record("b.fn", { rows: 2, bytes: 100 }), null);
  now = 1500;
  const line = tally.record("a.fn", null)!;
  const o = JSON.parse(line) as { t: string; fns: { fn: string; calls: number; sampled: number; rows: number; bytes: number; maxBytes: number }[] };
  assert.equal(o.t, "fn-bytes");
  assert.deepEqual(o.fns.map((f) => [f.fn, f.calls, f.sampled, f.rows, f.bytes, f.maxBytes]), [["a.fn", 4, 2, 400, 12000, 7000], ["b.fn", 1, 1, 2, 100, 100]], "biggest estimated traffic first");
  // the window restarts and the counters are cleared
  now = 1600;
  assert.equal(tally.record("a.fn", { rows: 1, bytes: 1 }), null);
});

test("topFromLogs ranks functions by estimated bytes (mean of the sample × calls) across instances and windows, ignoring other lines and broken ones", () => {
  const line = (fns: object[]) => `2026-11-23T10:00:00Z ${JSON.stringify({ t: "fn-bytes", every: 3, fns })}`;
  const lines = [
    "noise",
    line([{ fn: "orders.listOpenOrders", calls: 30, sampled: 10, rows: 120_000, bytes: 30_000_000, maxBytes: 3_500_000 }, { fn: "x.small", calls: 500, sampled: 150, rows: 150, bytes: 150_000, maxBytes: 2000 }]),
    line([{ fn: "orders.listOpenOrders", calls: 30, sampled: 10, rows: 120_000, bytes: 30_000_000, maxBytes: 3_000_000 }]),
    '{"t":"fn-bytes","fns":[{"fn":"cut',
    line([{ fn: "delivery.listShipCandidates", calls: 46, sampled: 15, rows: 60_000, bytes: 40_000_000, maxBytes: 3_000_000 }]),
  ];
  const top = topFromLogs(lines, 5);
  assert.deepEqual(top.map((r) => r.fn), ["orders.listOpenOrders", "delivery.listShipCandidates", "x.small"]);
  assert.deepEqual([top[0]!.calls, top[0]!.rowsPerCall, top[0]!.bytesPerCall], [60, 12_000, 3_000_000]);
  assert.equal(topFromLogs(lines, 1).length, 1);
  assert.deepEqual(topFromLogs(["nothing here"]), []);
});

test("scripts/fn-bytes-top.mjs prints the top table from log lines on stdin", () => {
  const input = JSON.stringify({ t: "fn-bytes", every: 3, fns: [{ fn: "orders.listOpenOrders", calls: 10, sampled: 4, rows: 48_000, bytes: 12_000_000, maxBytes: 3_100_000 }] }) + "\n";
  const out = execFileSync(process.execPath, ["--import", "./_test/db/register.mjs", "scripts/fn-bytes-top.mjs", "5"], { input, encoding: "utf8" });
  assert.match(out, /orders\.listOpenOrders\s+10\s+12000\s+3000000\s+30\.0/);
});
