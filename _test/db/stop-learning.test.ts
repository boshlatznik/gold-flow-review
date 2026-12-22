// הערכת זמנים שמשתפרת (בעלים 10.11: "לפי כמות המשטחים לנקודה ולמידת הנקודות"). בלי רשת ובלי מסד.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fitService, observeVisit, serviceMinutes, travelFactor } from "@/lib/mes/rules/stop-learning";

const FALLBACK = { base: 20, perPallet: 0 };
const T0 = Date.parse("2026-11-10T07:00:00Z");
const min = (m: number) => T0 + m * 60_000;
const at = (m: number, lat: number, lng: number) => ({ at: min(m), lat, lng });
const STOP = { lat: 32.2, lng: 34.95 };
const FAR = { lat: 32.3, lng: 34.88 };

test("a visit: from the first point at the place before the signature to the first point away after it", () => {
  const points = [at(0, FAR.lat, FAR.lng), at(30, 32.2005, 34.9502), at(35, STOP.lat, STOP.lng), at(50, STOP.lat, STOP.lng), at(55, FAR.lat, FAR.lng)];
  assert.deepEqual(observeVisit(points, STOP, min(48)), { arriveMs: min(30), leaveMs: min(55), minutes: 25 });
});

test("no point at the place, or no point after leaving: nothing is learned rather than a guess", () => {
  assert.equal(observeVisit([at(0, FAR.lat, FAR.lng), at(60, FAR.lat, FAR.lng)], STOP, min(30)), null);
  assert.equal(observeVisit([at(30, STOP.lat, STOP.lng)], STOP, min(35)), null, "still there, the end is unknown");
  assert.equal(observeVisit([at(0, STOP.lat, STOP.lng), at(400, FAR.lat, FAR.lng)], STOP, min(10)), null, "over 4 hours is not a delivery");
});

test("too few visits keep the settings; enough visits learn a base and a time per pallet", () => {
  assert.deepEqual(fitService([{ pallets: 2, minutes: 30, place: "a" }], FALLBACK), { base: 20, perPallet: 0, samples: 1, places: {} });
  const obs = [1, 2, 3, 4, 5, 6].flatMap((p) => [{ pallets: p, minutes: 10 + 4 * p, place: `p${p}` }]);
  const m = fitService(obs, FALLBACK);
  assert.equal(m.samples, 6);
  assert.ok(Math.abs(m.base - 10) < 0.01 && Math.abs(m.perPallet - 4) < 0.01, JSON.stringify(m));
  assert.equal(serviceMinutes(m, "new place", 3), 22);
});

test("a place that is always slower gets its own correction, held back while it has few visits", () => {
  const obs = [
    ...[1, 2, 3, 4, 5, 6].map((p) => ({ pallets: p, minutes: 10 + 4 * p, place: "normal" })),
    ...[2, 2, 2].map((p) => ({ pallets: p, minutes: 10 + 4 * p + 20, place: "slow" })),
  ];
  const m = fitService(obs, FALLBACK);
  const slow = serviceMinutes(m, "slow", 2);
  const normal = serviceMinutes(m, "normal", 2);
  assert.ok(slow > normal + 5, `${slow} vs ${normal}`);
  assert.ok(slow < 10 + 8 + 20 + 5, "three visits do not count fully");
});

test("all visits with the same number of pallets: no slope is invented", () => {
  const m = fitService([3, 3, 3, 3, 3].map(() => ({ pallets: 3, minutes: 30, place: "x" })), { base: 20, perPallet: 2 });
  assert.equal(m.perPallet, 2);
  assert.equal(Math.round(m.base + m.perPallet * 3), 30);
});

test("the road factor: how much slower the truck is than Google's car, from enough legs, within limits", () => {
  assert.equal(travelFactor([{ planned: 30, actual: 40 }]), 1, "one leg proves nothing");
  assert.equal(travelFactor([30, 40, 50, 20, 25].map((p) => ({ planned: p, actual: p * 1.25 }))), 1.25);
  assert.equal(travelFactor([30, 40, 50, 20, 25].map((p) => ({ planned: p, actual: p * 5 }))), 1.8);
});
