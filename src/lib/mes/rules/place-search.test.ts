import assert from "node:assert/strict";
import { test } from "node:test";
import { createLimiter } from "./mail-contact-form.ts";
import { cleanCoord, mapPlaces, placeAddressText, PLACE_LIMITS, placeQueryKey, placesRequest, PLACES_FIELD_MASK, splitAddress, wazePlaceLink } from "./place-search.ts";

test("mapPlaces keeps name, address and location, drops places without a valid location, caps at 5", () => {
  const body = {
    places: [
      { displayName: { text: "ג.ר אריזות" }, formattedAddress: "רעי 5, קדומים, ישראל", location: { latitude: 32.2, longitude: 35.15 } },
      { displayName: { text: "בלי מיקום" }, formattedAddress: "x" },
      { displayName: { text: "מחוץ לישראל" }, formattedAddress: "y", location: { latitude: 48.8, longitude: 2.3 } },
      ...Array.from({ length: 8 }, (_, i) => ({ displayName: { text: `p${i}` }, formattedAddress: `a${i}`, location: { latitude: 32, longitude: 34.8 } })),
    ],
  };
  const got = mapPlaces(body);
  assert.deepEqual(got[0], { name: "ג.ר אריזות", address: "רעי 5, קדומים, ישראל", lat: 32.2, lng: 35.15 });
  assert.equal(got.length, 5);
  assert.ok(!got.some((p) => p.name === "בלי מיקום" || p.name === "מחוץ לישראל"));
  assert.deepEqual(mapPlaces(null), []);
  assert.deepEqual(mapPlaces({}), []);
  assert.deepEqual(mapPlaces({ places: "x" }), []);
});

test("the Google request asks only for name, address and location, Hebrew, Israel", () => {
  assert.equal(PLACES_FIELD_MASK, "places.displayName,places.formattedAddress,places.location");
  const r = placesRequest("אמג'ד");
  assert.equal(r.textQuery, "אמג'ד");
  assert.equal(r.languageCode, "he");
  assert.equal(r.regionCode, "IL");
  assert.ok(r.locationBias);
});

test("wazePlaceLink: name only, name with coordinates, coordinates only, nothing", () => {
  assert.equal(wazePlaceLink({ name: "ג.ר אריזות" }), `https://waze.com/ul?q=${encodeURIComponent("ג.ר אריזות")}&navigate=yes`);
  assert.equal(wazePlaceLink({ name: "ג.ר  אריזות ", lat: 32.2, lng: 35.15 }), `https://waze.com/ul?q=${encodeURIComponent("ג.ר אריזות")}&ll=32.2,35.15&navigate=yes`);
  assert.equal(wazePlaceLink({ address: "רעי 5, קדומים" }), `https://waze.com/ul?q=${encodeURIComponent("רעי 5, קדומים")}&navigate=yes`);
  assert.equal(wazePlaceLink({ lat: 32.2, lng: 35.15 }), "https://waze.com/ul?ll=32.2,35.15&navigate=yes");
  assert.equal(wazePlaceLink({}), "");
  assert.equal(wazePlaceLink({ name: "a&b=c" }), "https://waze.com/ul?q=a%26b%3Dc&navigate=yes");
  assert.equal(wazePlaceLink({ name: "x", lat: 1, lng: 2 }), "https://waze.com/ul?q=x&navigate=yes");
});

test("splitAddress / placeAddressText drop the country and take the last part as the city", () => {
  assert.deepEqual(splitAddress("רעי 5, קדומים, ישראל"), { street: "רעי 5", city: "קדומים" });
  assert.deepEqual(splitAddress("הברזל 3, תל אביב-יפו, Israel"), { street: "הברזל 3", city: "תל אביב-יפו" });
  assert.deepEqual(splitAddress("קדומים, ישראל"), { street: "קדומים", city: "" });
  assert.equal(placeAddressText("רעי 5, קדומים, ישראל"), "רעי 5, קדומים");
});

test("cleanCoord and placeQueryKey", () => {
  assert.deepEqual(cleanCoord("32.1", 34.8), { lat: 32.1, lng: 34.8 });
  assert.equal(cleanCoord(null, 34.8), null);
  assert.equal(cleanCoord(0, 0), null);
  assert.equal(placeQueryKey("  ג.ר   אריזות "), placeQueryKey("ג.ר אריזות"));
  assert.equal(placeQueryKey("ABC"), "abc");
});

test("the per-user limiter stops the 21st search in a minute, and frees after it", () => {
  const l = createLimiter(PLACE_LIMITS);
  for (let i = 0; i < 20; i++) assert.equal(l.take("u1", 1000 + i), true);
  assert.equal(l.take("u1", 1100), false);
  assert.equal(l.take("u2", 1100), true);
  assert.equal(l.take("u1", 1000 + 61_000), true);
});

import { runPlaceSearch, type PlaceSearchDeps } from "./place-search.ts";

class Boom extends Error {}
const mk = (over: Partial<PlaceSearchDeps> = {}): PlaceSearchDeps => ({
  ready: () => true,
  limiter: createLimiter(PLACE_LIMITS),
  now: () => 1000,
  search: async () => [{ name: "ג.ר אריזות", address: "רעי 5, קדומים", lat: 32.2, lng: 35.15 }],
  isGoogleError: (e) => e instanceof Boom,
  ...over,
});

test("runPlaceSearch: no key, API not enabled, and short text are states, never a crash", async () => {
  assert.deepEqual(await runPlaceSearch(mk({ ready: () => false }), "u", "אמג'ד"), { state: "disabled", places: [] });
  assert.deepEqual(await runPlaceSearch(mk({ search: async () => { throw new Boom("places 403"); } }), "u", "אמג'ד"), { state: "disabled", places: [] });
  assert.deepEqual(await runPlaceSearch(mk(), "u", "א"), { state: "ok", places: [] });
  assert.equal((await runPlaceSearch(mk(), "u", "אמג'ד")).places.length, 1);
  await assert.rejects(runPlaceSearch(mk({ search: async () => { throw new Error("network"); } }), "u", "אמג'ד"), /network/);
});

test("runPlaceSearch: the 21st search of one user returns the limit state without calling Google", async () => {
  let calls = 0;
  const d = mk({ search: async () => (calls++, []) });
  for (let i = 0; i < 20; i++) await runPlaceSearch(d, "u", "אמג'ד");
  assert.deepEqual(await runPlaceSearch(d, "u", "אמג'ד"), { state: "limit", places: [] });
  assert.equal(calls, 20);
});
