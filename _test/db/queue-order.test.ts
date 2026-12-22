import assert from "node:assert/strict";
import { test } from "node:test";
import { orderQueue } from "@/lib/mes/rules/queue-order";

const r = (woNo: string, dueDate: string, dueWaiting = false) => ({ woNo, dueDate, dueWaiting });
const rows = [
  r("184204", "", true),
  r("100", "2026-12-05"),
  r("179694", "2026-01-01", true), // ממתין ללא תאריך, נשאר תאריך ישן
  r("101", "2026-12-01"),
  r("190735", ""),
  r("102", "2026-12-05"),
];
const ids = (x: { woNo: string }[]) => x.map((v) => v.woNo);

test("queue: undated rows go last, ascending; dated keep their order", () => {
  assert.deepEqual(ids(orderQueue(rows, "due")), ["101", "100", "102", "179694", "184204", "190735"]);
});

test("queue: undated rows go last, descending; dated keep their order", () => {
  assert.deepEqual(ids(orderQueue(rows, "due", "desc")), ["100", "102", "101", "179694", "184204", "190735"]);
});

test("queue: dot sort also keeps undated groups last", () => {
  const d = [{ ...r("1", "", true), dot: "A" }, { ...r("2", "2026-12-02"), dot: "B" }];
  assert.deepEqual(ids(orderQueue(d, "dot")), ["2", "1"]);
});
