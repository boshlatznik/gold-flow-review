// הגדרות מדינה למפעל (CTO 9.12, מיגרציה 0354): אות הזהב נשאר 0.18 / ILS / Asia/Jerusalem; מפעל אחר מקבל את שלו
import assert from "node:assert/strict";
import { test } from "node:test";
import { COUNTRY_VAT, countrySelectable, currencyLabel, currencySymbolOf, currencyWordHe, localeOf, REFERENCE_LOCALE, SELECTABLE_COUNTRIES, vatOfCountry, vatRateFor, vatRateOf } from "./plant-locale.ts";

test("a plant row with nothing set (Gold Letter, trials, a database before 0354) is exactly the reference plant", () => {
  assert.deepEqual(localeOf(null), REFERENCE_LOCALE);
  assert.deepEqual(localeOf({}), REFERENCE_LOCALE);
  assert.deepEqual(localeOf({ country: "", vat_rate: null, currency: "", time_zone: "" }), REFERENCE_LOCALE);
  assert.deepEqual(REFERENCE_LOCALE, { country: "IL", vatRate: 0.18, currency: "ILS", timeZone: "Asia/Jerusalem", dateFormat: "dd/mm/yyyy" });
});

test("a plant's own settings win; a numeric string from the database is read, a bad value falls back to the reference rate (never 'no VAT')", () => {
  assert.deepEqual(localeOf({ country: "GB", vat_rate: "0.2000", currency: "GBP", time_zone: "Europe/London" }), { country: "GB", vatRate: 0.2, currency: "GBP", timeZone: "Europe/London", dateFormat: "dd/mm/yyyy" });
  assert.equal(vatRateOf("0.1800"), 0.18);
  assert.equal(vatRateOf(0), 0, "a real 0% plant stays 0");
  for (const bad of ["abc", "", null, undefined, -0.1, 0.9, NaN, "1.5"]) assert.equal(vatRateOf(bad), 0.18, `bad value ${String(bad)}`);
});

test("a foreign customer pays no VAT; a domestic one pays the plant's rate", () => {
  assert.equal(vatRateFor({ vatRate: 0.17 }, true), 0);
  assert.equal(vatRateFor({ vatRate: 0.17 }, false), 0.17);
  assert.equal(vatRateFor(REFERENCE_LOCALE, false), 0.18);
});

test("only Israel can be picked in the wizard for now; the other countries keep their rate for later", () => {
  assert.deepEqual([...SELECTABLE_COUNTRIES], ["IL"]);
  assert.equal(countrySelectable("IL"), true);
  for (const id of ["US", "GB", "DE", "CY", "GR", "TH", "IN", "", "XX"]) assert.equal(countrySelectable(id), false, id);
  assert.equal(vatOfCountry("IL"), 0.18);
  assert.equal(vatOfCountry("GB"), 0.2);
  assert.equal(vatOfCountry("??"), 0.18, "unknown → reference rate");
  assert.ok(Object.values(COUNTRY_VAT).every((v) => v >= 0 && v <= 0.5));
});

test("currency words: shekel as before, others by code", () => {
  assert.equal(currencyWordHe("ILS"), "בשקלים");
  assert.equal(currencyWordHe("USD"), "בדולרים");
  assert.equal(currencyWordHe("THB"), "ב־THB");
  assert.equal(currencySymbolOf(undefined), "₪");
  assert.equal(currencySymbolOf("ILS"), "₪");
  assert.equal(currencySymbolOf("EUR"), "€");
  assert.equal(currencySymbolOf("THB"), "THB ");
  assert.equal(currencyLabel("ILS"), 'ש"ח');
  assert.equal(currencyLabel("GBP"), "ליש");
  assert.equal(currencyLabel("INR"), "INR");
});
