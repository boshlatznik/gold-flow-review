import assert from "node:assert/strict";
import { test } from "node:test";
import { adkanitLine, buildAdclockFile, ilParts } from "./adkanit.ts";

// 2026-12-07 is in Israel winter time (UTC+2): 08:58 local = 06:58Z, 18:26 local = 16:26Z.
const IN_0858 = new Date("2026-12-07T06:58:00Z");
const OUT_1826 = new Date("2026-12-07T16:26:00Z");

test("adkanitLine: the two spec example lines, exact", () => {
  assert.equal(adkanitLine({ cardNo: 3057, at: IN_0858, type: "in" }), "0100030570000007-12-260010858B");
  assert.equal(adkanitLine({ cardNo: 3057, at: OUT_1826, type: "out" }), "0100030570000007-12-260011826E");
});

test("buildAdclockFile: full bytes, sorted, CRLF after every line including the last, ASCII, no BOM", () => {
  const file = buildAdclockFile([
    { cardNo: 3057, at: OUT_1826, type: "out" },
    { cardNo: 3057, at: IN_0858, type: "in" },
  ]);
  assert.equal(file, "0100030570000007-12-260010858B\r\n0100030570000007-12-260011826E\r\n");
  assert.equal(file.length, 64);
  assert.equal(file.charCodeAt(0), 0x30, "no BOM");
  assert.ok([...file].every((c) => c.charCodeAt(0) < 128), "ASCII only");
  assert.ok(file.endsWith("E\r\n"));
});

test("zero-padding: card 1 and 33213", () => {
  assert.equal(adkanitLine({ cardNo: 1, at: IN_0858, type: "out" }), "0100000010000007-12-260010858E");
  assert.equal(adkanitLine({ cardNo: 33213, at: IN_0858, type: "in" }), "0100332130000007-12-260010858B");
});

test("card number: 8 digits, 0, negative, fraction, junk and empty throw", () => {
  const bad: (number | string)[] = [12345678, "12345678", 0, "0", -1, 1.5, "", "12a", " 3057"];
  for (const cardNo of bad) {
    assert.throws(() => adkanitLine({ cardNo, at: IN_0858, type: "in" }), /bad card number/, `cardNo ${JSON.stringify(cardNo)}`);
  }
});

test("card number: a string works and equals the number", () => {
  assert.equal(adkanitLine({ cardNo: "3057", at: IN_0858, type: "in" }), adkanitLine({ cardNo: 3057, at: IN_0858, type: "in" }));
  assert.equal(adkanitLine({ cardNo: "3057", at: IN_0858, type: "in" }), "0100030570000007-12-260010858B");
});

test("bad type, bad time and bad line throw", () => {
  assert.throws(() => adkanitLine({ cardNo: 3057, at: IN_0858, type: "x" as unknown as "in" }), /bad punch type/);
  assert.throws(() => adkanitLine({ cardNo: 3057, at: new Date("not a date"), type: "in" }), /bad punch time/);
});

test("buildAdclockFile: sorts unsorted input, earliest first, mixed cards", () => {
  const file = buildAdclockFile([
    { cardNo: 3057, at: new Date("2026-12-07T16:26:00Z"), type: "out" }, // 18:26
    { cardNo: 1, at: new Date("2026-12-07T10:00:00Z"), type: "in" }, // 12:00
    { cardNo: 3057, at: new Date("2026-12-07T06:58:00Z"), type: "in" }, // 08:58
  ]);
  assert.deepEqual(file.split("\r\n"), [
    "0100030570000007-12-260010858B",
    "0100000010000007-12-260011200B",
    "0100030570000007-12-260011826E",
    "",
  ]);
});

test("buildAdclockFile: empty list gives an empty string", () => {
  assert.equal(buildAdclockFile([]), "");
});

test("ilParts: winter instant 2026-12-07 22:30Z is 08-12-26 00:30 Israel time", () => {
  assert.deepEqual(ilParts(new Date("2026-12-07T22:30:00Z")), { dd: "08", mm: "12", yy: "26", hh: "00", mi: "30" });
  assert.equal(adkanitLine({ cardNo: 3057, at: new Date("2026-12-07T22:30:00Z"), type: "in" }), "0100030570000008-12-260010030B");
});

test("ilParts: midnight is hour 00, not 24", () => {
  assert.equal(ilParts(new Date("2026-12-07T22:00:00Z")).hh, "00");
});

test("ilParts: summer instant 2026-07-01 05:00Z is 08:00 (UTC+3)", () => {
  assert.deepEqual(ilParts(new Date("2026-07-01T05:00:00Z")), { dd: "01", mm: "07", yy: "26", hh: "08", mi: "00" });
});

test("ilParts: spring DST day 2026-03-27 (switch at 02:00 local, 00:00Z)", () => {
  assert.deepEqual(ilParts(new Date("2026-03-26T23:30:00Z")), { dd: "27", mm: "03", yy: "26", hh: "01", mi: "30" });
  assert.deepEqual(ilParts(new Date("2026-03-27T00:30:00Z")), { dd: "27", mm: "03", yy: "26", hh: "03", mi: "30" });
});

test("ilParts: autumn DST day 2026-10-25 (01:00-02:00 local happens twice)", () => {
  // 22:30Z is still summer time: 01:30 IDT on 25th. 23:30Z is winter time: 01:30 IST on 25th.
  assert.deepEqual(ilParts(new Date("2026-10-24T22:30:00Z")), { dd: "25", mm: "10", yy: "26", hh: "01", mi: "30" });
  assert.deepEqual(ilParts(new Date("2026-10-24T23:30:00Z")), { dd: "25", mm: "10", yy: "26", hh: "01", mi: "30" });
  assert.equal(adkanitLine({ cardNo: 3057, at: new Date("2026-10-24T22:30:00Z"), type: "in" }), "0100030570000025-10-260010130B");
  assert.equal(adkanitLine({ cardNo: 3057, at: new Date("2026-10-24T23:30:00Z"), type: "in" }), "0100030570000025-10-260010130B");
});
