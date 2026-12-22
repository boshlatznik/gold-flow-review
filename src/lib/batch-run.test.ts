// עצירת לולאת בדיקה: הפריט שרץ מסתיים, אחריו לא נשלח כלום; אישור מציין כמות גדולה מעל 20.
import assert from "node:assert/strict";
import { test } from "node:test";
import { batchConfirmKey, runBatch, type BatchStop } from "./batch-run.ts";

test("stop flag halts the loop before the next item; the running one finishes", async () => {
  const stop: BatchStop = { current: false };
  const sent: number[] = [];
  const res = await runBatch([1, 2, 3, 4, 5], stop, async (n) => {
    sent.push(n);
    if (n === 2) stop.current = true; // המשתמש לחץ עצור בזמן שמייל 2 רץ
  });
  assert.deepEqual(sent, [1, 2]);
  assert.deepEqual(res, { done: 2, total: 5, stopped: true });
});

test("a flag set before the start sends nothing; a full run reports not stopped", async () => {
  const sent: number[] = [];
  const before = await runBatch([1, 2], { current: true }, async (n) => void sent.push(n));
  assert.equal(sent.length, 0);
  assert.deepEqual(before, { done: 0, total: 2, stopped: true });
  const full = await runBatch([1, 2, 3], { current: false }, async (n) => void sent.push(n));
  assert.deepEqual(full, { done: 3, total: 3, stopped: false });
});

test("onItem returning false ends the loop; confirm text says so above 20", async () => {
  const res = await runBatch([1, 2, 3], { current: false }, async (n) => n < 2);
  assert.deepEqual(res, { done: 2, total: 3, stopped: true });
  assert.equal(batchConfirmKey(20), "batch.confirm");
  assert.equal(batchConfirmKey(21), "batch.confirmMany");
});
