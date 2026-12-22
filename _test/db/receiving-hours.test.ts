// שעות קבלה בשעון (בעלים 4.11: "עדיף לבחור בשעון"): הטקסט המודפס נשאר, טקסט ישן נקרא, ומה שלא נקרא לא מנוחש.
import assert from "node:assert/strict";
import { test } from "node:test";
import { formatHours, readHours, windowsOn } from "@/lib/mes/rules/receiving-hours";

const H = (h: number, m = 0) => h * 60 + m;

test("old text that is clear is read: days, a range of days, hours with and without minutes", () => {
  assert.deepEqual(readHours("א׳–ה׳ 7:00–14:00"), { ok: true, windows: [{ days: [0, 1, 2, 3, 4], from: H(7), to: H(14) }] });
  assert.deepEqual(readHours("א-ה 8-16"), { ok: true, windows: [{ days: [0, 1, 2, 3, 4], from: H(8), to: H(16) }] });
  assert.deepEqual(readHours("7:00–14:00"), { ok: true, windows: [{ days: [], from: H(7), to: H(14) }] });
  assert.deepEqual(readHours("ימים א'-ה' משעה 7:30 עד 15:45"), { ok: true, windows: [{ days: [0, 1, 2, 3, 4], from: H(7, 30), to: H(15, 45) }] });
});

test("two windows: another day, or a break in the same days", () => {
  assert.deepEqual(readHours("א׳–ה׳ 7:00–14:00, ו׳ 7:00–12:00"), {
    ok: true,
    windows: [
      { days: [0, 1, 2, 3, 4], from: H(7), to: H(14) },
      { days: [5], from: H(7), to: H(12) },
    ],
  });
  assert.deepEqual(readHours("א-ה 8-12, 13-16"), {
    ok: true,
    windows: [
      { days: [0, 1, 2, 3, 4], from: H(8), to: H(12) },
      { days: [0, 1, 2, 3, 4], from: H(13), to: H(16) },
    ],
  });
  assert.deepEqual(readHours("ראשון, שלישי 9-11"), { ok: true, windows: [{ days: [0, 2], from: H(9), to: H(11) }] });
});

test("what can't be read is not guessed", () => {
  for (const text of ["בוקר", "לפני הצהריים", "7:00", "א-ה", "א-ה 14-7", "25-26", "8:75-9", "א-ה 8-16 חוץ מערבי חג", "ה-א 8-16"]) {
    assert.deepEqual(readHours(text), { ok: false }, text);
  }
});

test("empty is simply no hours", () => {
  assert.deepEqual(readHours("  "), { ok: true, windows: [] });
  assert.equal(formatHours([]), "");
});

test("the clock writes the same line the note has always printed, and it reads back", () => {
  const cases = ["א׳–ה׳ 7:00–14:00", "7:00–14:00", "א׳–ה׳ 7:00–14:00, ו׳ 7:00–12:00", "א׳–ה׳ 8:00–12:00, 13:00–16:00", "א׳,ג׳ 9:00–11:30"];
  for (const text of cases) {
    const read = readHours(text);
    assert.ok(read.ok, text);
    assert.equal(formatHours(read.windows), text);
  }
});

test("hours for one day of the week: open, closed, every day, unreadable", () => {
  const text = "א׳–ה׳ 7:00–14:00, ו׳ 7:00–12:00";
  assert.deepEqual(windowsOn(text, 1), [{ from: H(7), to: H(14) }]);
  assert.deepEqual(windowsOn(text, 5), [{ from: H(7), to: H(12) }]);
  assert.deepEqual(windowsOn(text, 6), []);
  assert.deepEqual(windowsOn("7:00–14:00", 6), [{ from: H(7), to: H(14) }]);
  assert.equal(windowsOn("בוקר", 1), null);
  assert.equal(windowsOn("", 1), null);
});
