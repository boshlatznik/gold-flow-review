/**
 * the owner 16.12 11:07 (owner home, "הסידור של היום"): the truck ran 104 min late, its GPS was seen at 11:03, and the stops still showed the
 * plan's 09:22 / 10:10 / 11:10 and the finish 12:39. The times of the pending stops and the finish must follow the truck.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { liveEtas } from "./live-eta";
import { dayRoutesOf } from "./owner-map";

const iso = (hhmm: string) => new Date(`2026-12-16T${hhmm}:00+02:00`).toISOString();
const hm = (s: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit" }).format(new Date(s));
// the route of the screenshot: Haifa (delivered), Tzipori, Nof HaGalil, Gan Ner; the truck near Lavi at 11:03
const stop = (key: string, eta: string, lat: number, lng: number, noteIds: string[]) => ({ key, customer: key, address: "", eta: iso(eta), lat, lng, skipped: false, blocked: false, noteIds });
const stops = [stop("derech", "08:18", 32.79, 35.0, ["n1"]), stop("custf", "09:22", 32.74, 35.28, ["n2"]), stop("custe", "10:10", 32.7, 35.32, ["n3"]), stop("dolce", "11:10", 32.53, 35.33, ["n4"])];
const truckAt = { lat: 32.78, lng: 35.43 };
const NOW = Date.parse(iso("11:06"));

test("16.12: a truck 104 min late — the next stop is now + the drive from its GPS point, later stops keep their planned gaps, the finish moves", () => {
  const r = liveEtas({ stops, done: new Set(["derech"]), at: truckAt, nowMs: NOW, endAt: iso("12:39") });
  assert.equal(r.etas.has("derech"), false, "a delivered stop keeps its time");
  const next = Date.parse(r.etas.get("custf")!);
  assert.ok(next > NOW && next < NOW + 40 * 60_000, `next stop after now, within the drive: ${hm(r.etas.get("custf")!)}`);
  // 48 min planned from Custf to Custe, 60 min to Dolce: kept
  assert.equal(Date.parse(r.etas.get("custe")!) - next, 48 * 60_000);
  assert.equal(Date.parse(r.etas.get("dolce")!) - Date.parse(r.etas.get("custe")!), 60 * 60_000);
  assert.equal(Date.parse(r.endAt) - Date.parse(iso("12:39")), Date.parse(r.etas.get("dolce")!) - Date.parse(iso("11:10")));
  assert.ok(r.delayMin > 100);
});

test("on time: never earlier than the plan; no GPS point: no earlier than now", () => {
  const early = Date.parse(iso("07:40"));
  const r = liveEtas({ stops, done: new Set(), at: { lat: 32.79, lng: 35.0 }, nowMs: early, endAt: iso("12:39") });
  for (const s of stops) assert.equal(r.etas.get(s.key), s.eta);
  assert.equal(r.endAt, iso("12:39"));
  assert.equal(r.delayMin, 0);
  const blind = liveEtas({ stops, done: new Set(["derech"]), at: null, nowMs: NOW });
  assert.equal(blind.etas.get("custf"), new Date(NOW).toISOString());
});

test("owner home (dayRoutesOf): today's approved route shows the live times and the plan's time beside them; tomorrow stays as planned", () => {
  const base = { day: "2026-12-16", devices: [{ deviceId: "t1", name: "מכשיר משרד - משאית" }], assigned: [], closedIds: new Set(["n1"]) };
  const plans = [{ deviceId: "t1", driver: "", status: "approved", endAt: iso("12:39"), stops }];
  const [today] = dayRoutesOf({ ...base, plans, live: { nowMs: NOW, at: () => truckAt } });
  assert.equal(today!.stops[0]!.status, "delivered");
  assert.equal(today!.stops[0]!.eta, iso("08:18"));
  const w = today!.stops[1]!;
  assert.equal(w.planned, iso("09:22"));
  assert.ok(Date.parse(w.eta) > NOW, `the stop shows the live time, not 09:22: ${hm(w.eta)}`);
  assert.ok(Date.parse(today!.endAt!) > Date.parse(iso("12:39")) + 100 * 60_000, `the finish moved: ${hm(today!.endAt!)}`);
  const [plain] = dayRoutesOf({ ...base, plans });
  assert.equal(plain!.stops[1]!.eta, iso("09:22"));
  assert.equal(plain!.stops[1]!.planned, undefined);
  const [draft] = dayRoutesOf({ ...base, plans: [{ ...plans[0]!, status: "draft" }], live: { nowMs: NOW, at: () => truckAt } });
  assert.equal(draft!.stops[1]!.eta, iso("09:22"), "a draft is not running");
});
