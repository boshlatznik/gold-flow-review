// פורמט מספר לפי מפעל (the owner 9.12.2026: "בחירת סדרת מספור עם הצעות לדוגמא"): העיצוב, הדוגמאות, האיפוס השנתי, והמק״ט שמקבל את הפורמט שנבחר.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import {
  advance,
  CURRENT_FORMAT,
  FORMAT_SERIES,
  formatNumber,
  formatProblem,
  numberPattern,
  PRESETS,
  previewThree,
  readFormat,
  sameFormat,
  type NumberFormat,
} from "@/lib/mes/rules/numbering-format";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
function fails<T>(r: R<T>, re: RegExp) {
  assert.equal(r.ok, false, "expected failure, got ok");
  assert.match((r as { error: string }).error, re);
}
async function plant() {
  const uid = `nf-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מספור", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל פורמט" })).plantId as string;
}
const fmt = (over: Partial<NumberFormat>): NumberFormat => ({ prefix: "", year: "none", sep: "", digits: 4, reset: false, yearFirst: false, ...over });

test("the current format of every series is exactly what the code issues today", () => {
  assert.equal(formatNumber(CURRENT_FORMAT.order, 12, 2026), "26/00012");
  assert.equal(formatNumber(CURRENT_FORMAT.job, 245353, 2026), "245353");
  assert.equal(formatNumber(CURRENT_FORMAT.note, 412, 2026), "26/M00412");
  assert.equal(formatNumber(CURRENT_FORMAT.item, 12, 2026), "GL-00012");
  for (const s of FORMAT_SERIES) assert.equal(formatProblem(CURRENT_FORMAT[s]), "", s);
  // המצב הנוכחי הוא ההצעה הראשונה בכל סוג
  for (const s of FORMAT_SERIES) assert.ok(sameFormat(PRESETS[s][0]!.format, CURRENT_FORMAT[s]), `${s}: first preset is the current state`);
});

test("the ready-made examples format as shown to the plant", () => {
  const ex = (series: (typeof FORMAT_SERIES)[number], id: string, n: number, year = 2026) => formatNumber(PRESETS[series].find((p) => p.id === id)!.format, n, year);
  assert.equal(ex("order", "ord-year", 1), "ORD-2026-0001");
  assert.equal(ex("order", "short", 1), "26/0001");
  assert.equal(ex("order", "plain", 1), "0001");
  assert.equal(ex("job", "seven", 1003718), "1003718");
  assert.equal(ex("job", "j-year", 1), "J-26-0001");
  assert.equal(ex("job", "year-slash", 1), "26/001");
  assert.equal(ex("note", "dn", 1), "DN-0001");
  assert.equal(ex("note", "m-dash", 1), "M-0001");
  assert.equal(ex("item", "itm", 1), "ITM-0001");
  for (const s of FORMAT_SERIES) for (const p of PRESETS[s]) assert.equal(formatProblem(p.format), "", `${s}/${p.id}`);
});

test("formatting: prefix, year part (none / YY / YYYY), separator, digits, year before or after the prefix", () => {
  assert.equal(formatNumber(fmt({ prefix: "A", year: "yy", sep: "-", digits: 3 }), 7, 2026), "A26-007");
  assert.equal(formatNumber(fmt({ prefix: "A", year: "yyyy", sep: ".", digits: 3, yearFirst: true }), 7, 2026), "2026.A007");
  assert.equal(formatNumber(fmt({ year: "yyyy", sep: "", digits: 0 }), 7, 2031), "20317", "no padding, no separator");
  assert.equal(formatNumber(fmt({ digits: 3 }), 12345, 2026), "12345", "a number wider than the digits is never cut");
  assert.equal(formatNumber(fmt({ digits: 3 }), 0, 2026), "001", "never below 1");
  assert.equal(formatNumber(fmt({ year: "yy" }), 1, 2005), "050001", "two-digit year keeps its zero");
  assert.deepEqual(previewThree(CURRENT_FORMAT.note, 412, 2026), ["26/M00412", "26/M00413", "26/M00414"]);
});

test("year reset: restarts at 1 in a new year, only with a year part and only when asked", () => {
  const yearly = fmt({ prefix: "J-", year: "yy", sep: "-", reset: true });
  assert.deepEqual(advance(yearly, 57, 2026, 2026), { next: 58, year: 2026 }, "same year: counts on");
  assert.deepEqual(advance(yearly, 57, 2026, 2027), { next: 1, year: 2027 }, "new year: back to 1");
  assert.deepEqual(advance(yearly, 57, 2026, 2030), { next: 1, year: 2030 }, "a year skipped");
  assert.deepEqual(advance(fmt({ prefix: "J-", year: "yy", sep: "-", reset: false }), 57, 2026, 2027), { next: 58, year: 2026 }, "no reset: runs on");
  assert.deepEqual(advance(fmt({ reset: true }), 57, 2026, 2027), { next: 58, year: 2026 }, "no year part: nothing to reset");
  assert.equal(formatNumber(yearly, 1, 2027), "J-27-0001");
});

test("a bad format is named: prefix, separator, digits, year, reset without a year; a stored bad one reads as the current state", () => {
  assert.equal(formatProblem(fmt({ prefix: "TOOLONGX" })), "prefix");
  assert.equal(formatProblem(fmt({ prefix: "אב" })), "prefix");
  assert.equal(formatProblem(fmt({ sep: "##" })), "sep");
  assert.equal(formatProblem(fmt({ digits: 10 })), "digits");
  assert.equal(formatProblem(fmt({ digits: -1 })), "digits");
  assert.equal(formatProblem(fmt({ reset: true })), "reset");
  assert.equal(formatProblem(fmt({ year: "yy", reset: true })), "");
  assert.deepEqual(readFormat(undefined, "item"), CURRENT_FORMAT.item);
  assert.deepEqual(readFormat({ prefix: "ZZZZZZZZ" }, "order"), CURRENT_FORMAT.order);
  assert.deepEqual(readFormat({ prefix: "X-", year: "yy", sep: "/", digits: 3, reset: true, yearFirst: false }, "item"), { prefix: "X-", year: "yy", sep: "/", digits: 3, reset: true, yearFirst: false });
});

test("the pattern that finds existing numbers matches only this format, and this year when the year is part of it", () => {
  const re = (f: NumberFormat, year: number) => new RegExp(numberPattern(f, year));
  assert.equal("ITM-0042".replace(re(fmt({ prefix: "ITM-" }), 2026), "$1"), "0042");
  assert.ok(!re(fmt({ prefix: "ITM-" }), 2026).test("GL-0042"));
  assert.ok(re(fmt({ prefix: "J-", year: "yy", sep: "-" }), 2026).test("J-26-0042"));
  assert.ok(!re(fmt({ prefix: "J-", year: "yy", sep: "-" }), 2026).test("J-25-0042"), "another year");
  assert.ok(re(fmt({ prefix: "M", year: "yy", sep: "/", yearFirst: true }), 2026).test("26/M0042"));
  assert.ok(re(fmt({ prefix: "A.B", year: "none" }), 2026).test("A.B7"), "a dot in the prefix is a dot, not a wildcard");
  assert.ok(!re(fmt({ prefix: "A.B", year: "none" }), 2026).test("AXB7"));
});

test("item codes follow the chosen format; the guard counts only that format's numbers; a bad format changes nothing", async () => {
  const plantId = await plant();
  await raw(`insert into items (id, plant_id, item_code, description) values ($1, $2, 'ITM-0007', 'ישן')`, [crypto.randomUUID(), plantId]);
  const itm = PRESETS.item.find((p) => p.id === "itm")!.format;
  fails(await api.setNumbering({ series: "item", next: 5, format: itm }), /8/);
  fails(await api.setNumbering({ series: "item", next: 8, format: { ...itm, digits: 12 } }), /הפורמט/);
  fails(await api.setNumbering({ series: "item", next: 8, format: { ...itm, reset: true } }), /שנה/);
  assert.deepEqual((await raw(`select number_formats from plant_counters where plant_id = $1`, [plantId]))[0], { number_formats: {} }, "nothing saved by the refused ones");
  must(await api.setNumbering({ series: "item", next: 8, format: itm }));
  assert.equal(must(await api.createItem({ description: "ראשון" })).code, "ITM-0008");
  assert.equal(must(await api.createItem({ description: "שני" })).code, "ITM-0009");
  const shown = must(await api.getNumbering()).rows.find((r) => r.series === "item")!;
  assert.deepEqual(shown.format, itm);
  assert.equal(shown.preview, "ITM-0010");
  // לשנות רק את המספר, בלי לגעת בפורמט
  must(await api.setNumbering({ series: "item", next: 20, format: null }));
  assert.equal(must(await api.createItem({ description: "שלישי" })).code, "ITM-0020");
});

test("a yearly restart: the first item code of a new year is 1 again, and the same year counts on", async () => {
  const plantId = await plant();
  const y = new Date().getFullYear();
  const yy = String(y % 100).padStart(2, "0");
  const yearly = fmt({ prefix: "K-", year: "yy", sep: "-", reset: true });
  must(await api.setNumbering({ series: "item", next: 50, format: yearly }));
  assert.equal(must(await api.createItem({ description: "א" })).code, `K-${yy}-0050`);
  assert.equal(must(await api.createItem({ description: "ב" })).code, `K-${yy}-0051`);
  // השנה התחלפה: המונה זוכר שנה קודמת
  await raw(`update plant_counters set item_year = $2 where plant_id = $1`, [plantId, y - 1]);
  assert.equal(must(await api.getNumbering()).rows.find((r) => r.series === "item")!.next, 1, "the screen shows the restart");
  assert.equal(must(await api.createItem({ description: "ג" })).code, `K-${yy}-0001`);
  assert.equal(must(await api.createItem({ description: "ד" })).code, `K-${yy}-0002`);
  // בלי איפוס (המצב הנוכחי) שנה אחרת לא משנה כלום
  must(await api.setNumbering({ series: "item", next: 300, format: CURRENT_FORMAT.item }));
  await raw(`update plant_counters set item_year = $2 where plant_id = $1`, [plantId, y - 3]);
  assert.equal(must(await api.createItem({ description: "ה" })).code, "GL-00300");
});

test("order, job and note: the numbers move, the format stays the current one — another format is refused with a reason", async () => {
  await plant();
  const row = async (s: string) => must(await api.getNumbering()).rows.find((r) => r.series === s)!;
  for (const s of ["order", "job", "note"] as const) {
    const r = await row(s);
    assert.equal(r.applies, false, s);
    assert.deepEqual(r.format, CURRENT_FORMAT[s], s);
    must(await api.setNumbering({ series: s, next: r.next + 5, format: CURRENT_FORMAT[s] }));
    assert.equal((await row(s)).next, r.next + 5);
    fails(await api.setNumbering({ series: s, next: r.next + 6, format: fmt({ prefix: "ZZ-" }) }), /רק את הפורמט של המק״ט/);
  }
  assert.equal((await row("noteEn")).format, null);
  fails(await api.setNumbering({ series: "noteEn", next: 5, format: fmt({}) }), /אין פורמט/);
});
