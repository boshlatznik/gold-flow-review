// לוח ימי העבודה בלי ספריית הלוח העברי בדפדפן (בעלים 2.11: "תעשה כל מה שממליץ"; בלי שינוי התנהגות): הטבלה המחושבת זהה לספרייה בכל יום
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { addBusinessDays, businessDue, ensureBusinessDay, isBusinessDay, isoDate, notBeforeDue } from "@/lib/mes/rules/business-days";
import { REST_FIRST_YEAR, REST_LAST_YEAR, restDatesFor, restRow } from "../../scripts/gen-rest-days.mjs";

const day = (s: string) => new Date(`${s}T00:00:00`);

test("every day from the table's first year to its last: a working day exactly as the calendar library says, and Friday and Saturday never are", () => {
  let checked = 0;
  for (let year = REST_FIRST_YEAR; year <= REST_LAST_YEAR; year++) {
    const rest = new Set(restDatesFor(year));
    for (let d = new Date(year, 0, 1); d.getFullYear() === year; d.setDate(d.getDate() + 1)) {
      const weekend = d.getDay() === 5 || d.getDay() === 6;
      assert.equal(isBusinessDay(d), !weekend && !rest.has(isoDate(d)), isoDate(d));
      checked++;
    }
  }
  assert.ok(checked > 13_000, `${checked} days`);
});

test("delivery dates stay what they were: 20 working days over a normal month and over the holidays", () => {
  for (const [from, due] of [
    ["2026-11-01", "2026-11-29"],
    ["2026-09-01", "2026-10-08"],
    ["2027-03-25", "2027-04-29"],
    ["2027-09-20", "2027-10-27"],
    ["2028-04-01", "2028-05-07"],
  ] as const) {
    assert.equal(addBusinessDays(day(from), 20), due, from);
    assert.equal(businessDue(day(from)), due, from);
  }
  // יום כיפור 21.9.2026 (שני), חול המועד 1.10.2026 (חמישי), פורים 23.3.2027 (שלישי), יום העצמאות 22.4.2026 (רביעי), תשעה באב 23.7.2026 (חמישי)
  for (const rest of ["2026-09-21", "2026-10-01", "2027-03-23", "2026-04-22", "2026-07-23"]) assert.equal(isBusinessDay(day(rest)), false, rest);
  assert.equal(ensureBusinessDay("2026-09-21"), "2026-09-22");
  assert.equal(ensureBusinessDay("2026-10-02"), "2026-10-04", "Friday, then Saturday, then Sunday");
  assert.equal(notBeforeDue("2099-01-01"), ensureBusinessDay("2099-01-01"), "a later date stays");
});

test("the table in the site is the one the script makes, and reaches at least five years ahead", async () => {
  const { REST_DAYS } = await import("@/lib/mes/rules/rest-days");
  for (let year = REST_FIRST_YEAR; year <= REST_LAST_YEAR; year++) assert.equal(REST_DAYS[year], restRow(year), String(year));
  assert.ok(REST_LAST_YEAR >= new Date().getFullYear() + 5, "time to extend the table: npm run gen:rest-days");
});

test("the calendar library stays out of the site: nothing under src imports it, and it's only a development dependency", () => {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx|mjs|js)$/.test(name) && readFileSync(path, "utf8").includes("@hebcal/")) found.push(path);
    }
  };
  walk("src");
  assert.deepEqual(found, []);
  const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { dependencies: Record<string, string>; devDependencies: Record<string, string> };
  assert.equal(pkg.dependencies["@hebcal/core"], undefined);
  assert.ok(pkg.devDependencies["@hebcal/core"]);
});
