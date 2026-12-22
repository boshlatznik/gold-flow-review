// פורמט התאריך של המפעל (הבעלים 16.12.2026: "בישראל קוראים תאריך יום/חודש/שנה"): תצוגה וקלט לפי המפעל, לעולם לא לפי הדפדפן
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_DATE_FORMAT, fmtDate, fmtDateTime, getDateFormat, parseShownDate, parseTime24, setDateFormat, ymdShort, ymdShown } from "./dates.ts";
import { dateFormatOf, localeOf } from "./plant-locale.ts";
import { shortWhen } from "./intake-inbox.ts";

test("Israel shows DD/MM/YYYY and 24-hour time by default (the server and a plant that never chose)", () => {
  setDateFormat(undefined);
  assert.equal(DEFAULT_DATE_FORMAT, "dd/mm/yyyy");
  assert.equal(fmtDate("2026-12-16"), "16/12/2026");
  // 14:05 בישראל = 12:05 UTC בחורף
  assert.equal(fmtDateTime("2026-12-16T12:05:00Z"), "16/12/2026 14:05");
  assert.equal(ymdShown("2026-03-04"), "04/03/2026");
  assert.equal(ymdShort("2026-03-04"), "04/03");
  assert.equal(localeOf(null).dateFormat, "dd/mm/yyyy");
  assert.equal(localeOf({ country: "IL", date_format: "" }).dateFormat, "dd/mm/yyyy");
});

test("a plant's chosen format wins; empty or unknown falls back to its country", () => {
  assert.equal(dateFormatOf("dd.mm.yyyy", "IL"), "dd.mm.yyyy");
  assert.equal(dateFormatOf("", "US"), "mm/dd/yyyy");
  assert.equal(dateFormatOf("nonsense", "GB"), "dd/mm/yyyy");
  assert.equal(dateFormatOf(null, "IL"), "dd/mm/yyyy");
  try {
    setDateFormat("dd.mm.yyyy");
    assert.equal(getDateFormat(), "dd.mm.yyyy");
    assert.equal(fmtDate("2026-12-16"), "16.12.2026");
    setDateFormat("yyyy-mm-dd");
    assert.equal(fmtDate("2026-12-16"), "2026-12-16");
    setDateFormat("mm/dd/yyyy");
    assert.equal(fmtDate("2026-12-16"), "12/16/2026");
    setDateFormat("bad");
    assert.equal(getDateFormat(), "dd/mm/yyyy");
  } finally {
    setDateFormat(undefined);
  }
});

test("a typed date is read day-first in Israel, never month-first; ISO is always accepted", () => {
  assert.equal(parseShownDate("04/03/2026", "dd/mm/yyyy"), "2026-03-04", "4 March, not April 3rd");
  assert.equal(parseShownDate("4.3.26", "dd/mm/yyyy"), "2026-03-04");
  assert.equal(parseShownDate("04032026", "dd/mm/yyyy"), "2026-03-04");
  assert.equal(parseShownDate("2026-03-04", "dd/mm/yyyy"), "2026-03-04");
  assert.equal(parseShownDate("16/12/2026", "dd/mm/yyyy"), "2026-12-16");
  assert.equal(parseShownDate("12/16/2026", "dd/mm/yyyy"), "", "month 16 is not a date");
  assert.equal(parseShownDate("31/02/2026", "dd/mm/yyyy"), "", "no 31 February");
  assert.equal(parseShownDate("12/16/2026", "mm/dd/yyyy"), "2026-12-16");
  assert.equal(parseShownDate("", "dd/mm/yyyy"), "");
  assert.equal(parseShownDate("abc", "dd/mm/yyyy"), "");
});

test("a typed time is 24-hour HH:MM", () => {
  assert.equal(parseTime24("14:05"), "14:05");
  assert.equal(parseTime24("8:30"), "08:30");
  assert.equal(parseTime24("0830"), "08:30");
  assert.equal(parseTime24("08.30"), "08:30");
  assert.equal(parseTime24("8"), "08:00");
  assert.equal(parseTime24("24:00"), "");
  assert.equal(parseTime24("12:60"), "");
  assert.equal(parseTime24("2:30 PM"), "", "no AM/PM");
});

test("the inbox's short time keeps day first in any separator", () => {
  assert.equal(shortWhen("16/12/2026 14:05"), "16/12/26 14:05");
  assert.equal(shortWhen("16.12.2026 14:05"), "16.12.26 14:05");
});
