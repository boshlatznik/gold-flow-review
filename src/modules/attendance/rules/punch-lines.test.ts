import { test } from "node:test";
import assert from "node:assert/strict";
import { punchLines, type LinePunch } from "./punch-lines.ts";

const p = (
  id: string,
  userId: string,
  direction: "in" | "out",
  hhmm: string,
  voided = false,
): LinePunch => ({
  id,
  userId,
  direction,
  at: `2026-12-13T${hhmm}:00+02:00`,
  voided,
});

test("the owner's day 13.12: entry 12:58 and exit 12:59 are one line, not two", () => {
  const punches = [p("a", "tom", "in", "12:58"), p("b", "tom", "out", "12:59")];
  const lines = punchLines(
    [{ userId: "tom", pairs: [{ inId: "a", outId: "b", open: false }] }],
    punches,
  );
  assert.equal(lines.length, 1);
  assert.equal(lines[0].in?.id, "a");
  assert.equal(lines[0].out?.id, "b");
  assert.equal(lines[0].open, false);
});

test("an open pair is the entry with an empty exit; an exit with no entry has an empty entry", () => {
  const punches = [p("x", "w", "out", "07:00"), p("a", "w", "in", "08:00")];
  const lines = punchLines(
    [
      {
        userId: "w",
        pairs: [
          { inId: "", outId: "x", open: false },
          { inId: "a", outId: "", open: true },
        ],
      },
    ],
    punches,
  );
  assert.deepEqual(
    lines.map((l) => [l.in?.id ?? null, l.out?.id ?? null, l.open]),
    [
      [null, "x", false],
      ["a", null, true],
    ],
  );
});

test("a voided punch stays on its own line on its side; lines run by worker then time", () => {
  const punches = [
    p("a", "w1", "in", "08:00"),
    p("v", "w1", "out", "08:01", true),
    p("b", "w1", "out", "16:00"),
    p("c", "w2", "in", "07:00"),
    p("d", "w2", "out", "15:00"),
  ];
  const rows = [
    { userId: "w1", pairs: [{ inId: "a", outId: "b", open: false }] },
    { userId: "w2", pairs: [{ inId: "c", outId: "d", open: false }] },
  ];
  const lines = punchLines(rows, punches);
  assert.deepEqual(
    lines.map((l) => l.key),
    ["a|b", "v", "c|d"],
  );
  assert.equal(lines[1].out?.id, "v");
  assert.equal(lines[1].in, null);
});

test("the fix popup of a pair (the owner 16.12, the office worker 08:00→16:15 + 16:45→): each side is a punch to fix or a missing one to add at the other side's time", async () => {
  const { pairSides } = await import("./punch-lines.ts");
  const at = (hhmm: string) => `2026-12-14T${hhmm}:00+02:00`;
  assert.deepEqual(pairSides({ inId: "a", outId: "b", in: at("08:00"), out: at("16:15") }, "2026-12-14"), [
    { direction: "in", fix: "a" },
    { direction: "out", fix: "b" },
  ]);
  assert.deepEqual(pairSides({ inId: "c", outId: "", in: at("16:45"), out: "" }, "2026-12-14"), [
    { direction: "in", fix: "c" },
    { direction: "out", add: at("16:45") },
  ], "an open pair: add the exit, starting from the entry's time");
  assert.deepEqual(pairSides({ inId: "", outId: "d", in: "", out: at("16:39") }, "2026-12-14"), [
    { direction: "in", add: at("16:39") },
    { direction: "out", fix: "d" },
  ], "an exit with no entry: add the entry");
});

test("Israeli date and 24-hour time in the fix fields (the owner 16.12: DD/MM/YYYY)", async () => {
  const { ilDate, parseIlDate, parseHm } = await import("./punch-lines.ts");
  assert.equal(ilDate("2026-12-16"), "16/12/2026");
  assert.equal(parseIlDate("16/12/2026"), "2026-12-16");
  assert.equal(parseIlDate("1.2.2026"), "2026-02-01", "day first, also with dots");
  assert.equal(parseIlDate("12/16/2026"), "", "month 16 does not exist: the American order is refused");
  assert.equal(parseIlDate("31/02/2026"), "");
  assert.equal(parseHm("16:45"), 16 * 60 + 45);
  assert.equal(parseHm("7:05"), 7 * 60 + 5);
  assert.equal(parseHm("24:00"), null);
  assert.equal(parseHm("4:45 PM"), null);
});
