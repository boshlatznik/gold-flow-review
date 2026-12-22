// סידור יום: מתעודות לתחנות, לבקשה לגוגל, ומהתשובה חזרה. בלי רשת.
import assert from "node:assert/strict";
import { test } from "node:test";
import { israelInstant } from "@/lib/mes/rules/dates";
import { buildRouteRequest, buildStops, decodePolyline, estimateOrder, loadingOrder, readRouteResponse, type PlanNote, type PlanSettings } from "@/lib/mes/rules/route-plan";

const SETTINGS: PlanSettings = { depotLat: 32.9, depotLng: 35.3, startMinute: 450, endMinute: 1020, unloadMinutes: 20, extraNoteMinutes: 5 };
const TUESDAY = "2026-11-10";
const note = (id: string, over: Partial<PlanNote> = {}): PlanNote => ({ id, docNo: `M${id}`, customer: `לקוח ${id}`, address: `רחוב ${id}`, lat: 32, lng: 34.8, quality: "", hours: "", needsCoord: false, coordHours: 0, ...over });
const EARLY = Date.parse("2026-11-10T01:00:00Z");

test("Israel time to a real instant, winter and summer", () => {
  assert.equal(israelInstant("2026-11-10", 450).toISOString(), "2026-11-10T05:30:00.000Z");
  assert.equal(israelInstant("2026-07-14", 450).toISOString(), "2026-07-14T04:30:00.000Z");
});

test("two notes to one place are one stop with more unloading time", () => {
  const stops = buildStops([note("1", { customer: "א", address: "הרצל 1" }), note("2", { customer: "א", address: "הרצל  1" }), note("3")], SETTINGS, TUESDAY);
  assert.equal(stops.length, 2);
  assert.deepEqual(stops[0]!.noteIds, ["1", "2"]);
  assert.equal(stops[0]!.minutes, 25);
});

test("a stop is flagged, never dropped: no place, closed that day, unread hours, coordination, approximate", () => {
  const [noPlace, closed, unread, coord, approx] = buildStops(
    [
      note("1", { lat: null, lng: null }),
      note("2", { hours: "ו׳ 7:00–12:00" }),
      note("3", { hours: "בוקר" }),
      note("4", { needsCoord: true, coordHours: 24 }),
      note("5", { quality: "approx" }),
    ],
    SETTINGS,
    TUESDAY,
  );
  assert.ok(noPlace!.blocked && noPlace!.warnings.includes("הכתובת לא נמצאה על המפה"));
  assert.ok(closed!.blocked && closed!.warnings.includes("סגור ביום הזה לפי שעות הקבלה"));
  assert.ok(!unread!.blocked && unread!.warnings[0]!.startsWith("שעות הקבלה לא נקראו"));
  assert.ok(!coord!.blocked && coord!.warnings.includes("דורש תיאום 24 שעות לפני"));
  assert.ok(!approx!.blocked && approx!.warnings.includes("המיקום בקירוב בלבד, כדאי לבדוק"));
});

test("the request: traffic on, one driving vehicle, unloading time, the window closes early enough to unload", () => {
  const stops = buildStops([note("1", { hours: "א׳–ה׳ 8:00–14:00" }), note("2")], SETTINGS, TUESDAY);
  const { body, sent } = buildRouteRequest({ ymd: TUESDAY, settings: SETTINGS, stops, nowMs: EARLY, vehicle: "משאית 1" });
  const model = body.model as any;
  assert.equal(body.considerRoadTraffic, true);
  assert.equal(body.populatePolylines, true);
  assert.equal(model.vehicles.length, 1);
  assert.equal(model.vehicles[0].travelMode, "DRIVING");
  assert.equal(model.globalStartTime, "2026-11-10T05:30:00.000Z");
  assert.equal(sent.length, 2);
  const d = model.shipments[0].deliveries[0];
  assert.equal(d.duration, "1200s");
  assert.deepEqual(d.timeWindows, [{ startTime: "2026-11-10T06:00:00.000Z", endTime: "2026-11-10T11:40:00.000Z" }]);
  assert.equal(model.shipments[1].deliveries[0].timeWindows, undefined);
  assert.ok(model.shipments.every((s: any) => s.penaltyCost > 0), "without a penalty one bad stop leaves no solution");
});

test("recalculating at midday: starts from where the truck is, and a window that has passed isn't sent", () => {
  const stops = buildStops([note("1", { hours: "8:00–10:00" }), note("2")], SETTINGS, TUESDAY);
  const nowMs = Date.parse("2026-11-10T10:00:00Z");
  const { body, sent, late } = buildRouteRequest({ ymd: TUESDAY, settings: SETTINGS, stops, nowMs, from: { lat: 32.1, lng: 34.9 }, vehicle: "משאית 1" });
  const model = body.model as any;
  assert.equal(model.globalStartTime, "2026-11-10T10:00:00.000Z");
  assert.deepEqual(model.vehicles[0].startLocation, { latitude: 32.1, longitude: 34.9 });
  assert.deepEqual(model.vehicles[0].endLocation, { latitude: 32.9, longitude: 35.3 });
  assert.deepEqual(sent.map((s) => s.noteIds[0]), ["2"]);
  assert.deepEqual(late.map((s) => s.noteIds[0]), ["1"]);
});

test("the answer: order by visits, a missing index means the first, what didn't fit stays with its reason", () => {
  const stops = buildStops([note("1", { hours: "8:00–14:00" }), note("2"), note("3"), note("4", { lat: null, lng: null })], SETTINGS, TUESDAY);
  const built = buildRouteRequest({ ymd: TUESDAY, settings: SETTINGS, stops, nowMs: EARLY, vehicle: "משאית 1" });
  const res = readRouteResponse(
    { ymd: TUESDAY, all: stops, sent: built.sent, late: built.late },
    {
      routes: [{ visits: [{ shipmentIndex: 1, startTime: "2026-11-10T07:00:00Z" }, { startTime: "2026-11-10T09:00:00Z" }], routePolyline: { points: "_p~iF~ps|U" }, hasTrafficInfeasibilities: true }],
      skippedShipments: [{ index: 2, reasons: [{ code: "CANNOT_BE_PERFORMED_WITHIN_VEHICLE_TIME_WINDOWS" }] }],
    },
  );
  assert.deepEqual(res.ordered.map((s) => s.noteIds[0]), ["2", "1", "3", "4"]);
  assert.equal(res.ordered[1]!.margin, 180, "9:00Z is 11:00 in Israel, and closing is 14:00");
  assert.ok(res.ordered[2]!.skipped);
  assert.ok(res.ordered[2]!.warnings.some((w) => w.startsWith("לא נכנסת בזמן")));
  assert.ok(res.ordered[3]!.blocked);
  assert.equal(res.trafficWarning, true);
});

test("a shipment the answer doesn't mention is reported, not lost", () => {
  const stops = buildStops([note("1"), note("2")], SETTINGS, TUESDAY);
  const built = buildRouteRequest({ ymd: TUESDAY, settings: SETTINGS, stops, nowMs: EARLY, vehicle: "משאית 1" });
  const res = readRouteResponse({ ymd: TUESDAY, all: stops, sent: built.sent, late: [] }, { routes: [{ visits: [{ shipmentIndex: 0, startTime: "2026-11-10T07:00:00Z" }] }] });
  assert.equal(res.ordered.length, 2);
  assert.ok(res.ordered[1]!.skipped);
});

test("a manual order: times are marked as an estimate, and arriving after closing warns; the warning leaves when the order is fixed", () => {
  const stops = buildStops([note("1", { lat: 32.9, lng: 35.31, hours: "7:00–7:40" }), note("2", { lat: 32.0, lng: 34.8 })], SETTINGS, TUESDAY);
  const bad = estimateOrder([stops[1]!, stops[0]!], SETTINGS, TUESDAY);
  assert.ok(bad.every((s) => s.estimated));
  assert.ok(bad[1]!.warnings.includes("לפי הסדר הזה ההגעה אחרי סוף שעות הקבלה"));
  const fixed = estimateOrder([bad[1]!, bad[0]!], SETTINGS, TUESDAY);
  assert.equal(fixed[0]!.warnings.length, 0);
});

test("loading order is the reverse of the driving order, only stops that are on the route", () => {
  const list = [{ n: 1, blocked: false, skipped: false }, { n: 2, blocked: false, skipped: false }, { n: 3, blocked: false, skipped: true }];
  assert.deepEqual(loadingOrder(list).map((s) => s.n), [2, 1]);
});

test("the encoded line from the map format", () => {
  assert.deepEqual(decodePolyline("_p~iF~ps|U_ulLnnqC"), [[-120.2, 38.5], [-120.95, 40.7]]);
});

test("after the working day there is nothing to send: the office is told, not Google", async () => {
  const { dayLeftProblem } = await import("@/lib/mes/rules/route-plan");
  const evening = Date.parse("2026-11-10T18:30:00Z");
  assert.match(dayLeftProblem(TUESDAY, SETTINGS, evening), /נגמר/);
  assert.equal(dayLeftProblem(TUESDAY, SETTINGS, EARLY), "");
  assert.equal(dayLeftProblem("2026-11-11", SETTINGS, evening), "", "tomorrow is fine");
  assert.match(dayLeftProblem(TUESDAY, SETTINGS, Date.parse("2026-11-10T14:45:00Z")), /נגמר/, "15 minutes left is not a day");
});

test("departure (owner 17.11): the day's own time, else the setting; today never before now, rounded up to 5 minutes", async () => {
  const { departureMinute } = await import("@/lib/mes/rules/route-plan");
  const at = (iso: string) => Date.parse(iso);
  // 10:02 בישראל (UTC+2 בנובמבר)
  const now = at("2026-11-17T08:02:00Z");
  assert.equal(departureMinute("2026-11-17", 450, null, now), 10 * 60 + 5, "today, setting 07:30 already passed: 10:05");
  assert.equal(departureMinute("2026-11-17", 450, 13 * 60, now), 13 * 60, "today, a later time set for the day");
  assert.equal(departureMinute("2026-11-17", 450, 9 * 60, now), 10 * 60 + 5, "a time set for today that already passed: now");
  assert.equal(departureMinute("2026-11-18", 450, null, now), 450, "tomorrow: the setting");
  assert.equal(departureMinute("2026-11-18", 450, 6 * 60, now), 360, "tomorrow: the day's own time");
});

test("calculating after the departure time (live 17.11: Google refused 'nanos must be unset'): every time sent to Google is a whole second, and the start is the next whole minute", () => {
  const stops = buildStops([note("1"), note("2", { hours: "8:00–16:00" })], SETTINGS, TUESDAY);
  const nowMs = Date.parse("2026-11-10T08:06:08.619Z");
  const { body } = buildRouteRequest({ ymd: TUESDAY, settings: SETTINGS, stops, nowMs, vehicle: "משאית 1" });
  const model = body.model as any;
  assert.equal(model.globalStartTime, "2026-11-10T08:07:00.000Z");
  const times = JSON.stringify(body).match(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g) ?? [];
  assert.ok(times.length > 2);
  for (const t of times) assert.ok(t.endsWith(".000Z"), `whole second: ${t}`);
});
