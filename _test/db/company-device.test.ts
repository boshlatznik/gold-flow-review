// The company device in the vehicle (the owner 2.12: "אני רוצה לראות בתור בעלים כל הזמן איפה נמצא הנהג ... מכשיר של החברה - נשאר תמיד ברכב - ישדר
// מיקום כל הזמן"): a third phone kind, behind new_app; the owner and dispatcher maps (trucksLive / ownerMapOf) show it always.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { handleAppApi } from "@/lib/mes/app-api.server";
import { trucksLive, stopAlerts } from "@/lib/mes/dispatch.server";
import { israelYmd } from "@/lib/mes/rules/dates";
import { kmh, phoneKindOf, phoneTracking, SILENT_WARN_MIN, silentMinutes, silentWarn } from "@/lib/mes/rules/company-device";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const DAY = israelYmd();

test("rule: vehicle tracks all day only with the new app on; otherwise exactly a work phone; the silent warning from 15 minutes", () => {
  assert.deepEqual(phoneTracking("vehicle", true), { kind: "vehicle", autoTrack: true, fromMinute: 0, toMinute: 1440 });
  assert.deepEqual(phoneTracking("vehicle", false), { kind: "work", autoTrack: true, fromMinute: 420, toMinute: 1140 });
  assert.deepEqual(phoneTracking("work", true), { kind: "work", autoTrack: true, fromMinute: 420, toMinute: 1140 }, "a work phone as before");
  assert.deepEqual(phoneTracking("personal", true), { kind: "personal", autoTrack: false, fromMinute: 420, toMinute: 1140 });
  assert.equal(phoneKindOf("x"), "personal");
  const now = Date.parse("2026-12-02T12:00:00Z");
  assert.equal(silentMinutes("vehicle", "2026-12-02T11:44:00Z", now), 16);
  assert.equal(silentMinutes("work", "2026-12-02T11:00:00Z", now), null, "only a company device");
  assert.equal(silentWarn(SILENT_WARN_MIN - 1), false);
  assert.equal(silentWarn(SILENT_WARN_MIN), true);
  assert.equal(kmh(10), 36);
});

async function plant(newApp: boolean) {
  const uid = `cd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל מכשיר חברה" }));
  const plantId = ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as { plant_id: string }).plant_id;
  if (newApp) await raw(`insert into plant_modules (plant_id, module_id, enabled, updated_by_name) values ($1, 'new_app', true, 'בדיקה') on conflict do nothing`, [plantId]);
  return { uid, plantId };
}
async function truck(name: string) {
  const { pairCode } = must(await api.addDriverDevice({ name } as never));
  const r = JSON.parse(await (await handleDriverApp(new Request("http://x/api/driver/pair", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code: pairCode }) }), "pair")).text());
  const id = must(await api.dayPlanView({ day: DAY } as never)).devices.find((d) => d.name === name)!.id;
  return { id, token: String(r.token) };
}
const point = (plantId: string, deviceId: string, minutesAgo: number, lat = 32.5, lng = 35.2, speed: number | null = 0) =>
  raw(`insert into truck_points (device_id, plant_id, at, lat, lng, speed) values ($1, $2, now() - make_interval(mins => $3), $4, $5, $6)`, [deviceId, plantId, minutesAgo, lat, lng, speed]);

test("only the owner / administration set it, and only with the new app on", async () => {
  await plant(false);
  const t = await truck("משאית כבוי");
  const off = await api.setPhoneKind({ deviceId: t.id, kind: "vehicle" } as never);
  assert.equal(off.ok, false, "module off");
  const { plantId } = await plant(true);
  const t2 = await truck("משאית דלוק");
  must(await api.setPhoneKind({ deviceId: t2.id, kind: "vehicle" } as never));
  assert.equal(((await raw(`select phone_kind from driver_devices where id = $1`, [t2.id]))[0] as { phone_kind: string }).phone_kind, "vehicle");
  // a production manager may set work / personal, not vehicle
  const pm = `cd-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [pm, "מנהל ייצור", `${pm}@x.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, $3, 'manager', 'production')`, [pm, plantId, "מנהל ייצור"]);
  asUser(pm);
  const refused = await api.setPhoneKind({ deviceId: t2.id, kind: "vehicle" } as never);
  assert.ok(!refused.ok && /לבעלים ולאדמיניסטרציה/.test(refused.error));
  must(await api.setPhoneKind({ deviceId: t2.id, kind: "work" } as never));
});

test("the map: a company device's last point shows however old, with minutes silent; a personal phone's old point does not (as before)", async () => {
  const { plantId } = await plant(true);
  const company = await truck("רכב חברה");
  const personal = await truck("רכב אישי");
  must(await api.setPhoneKind({ deviceId: company.id, kind: "vehicle" } as never));
  await point(plantId, company.id, 3 * 24 * 60, 32.1, 34.9, 12);
  await point(plantId, personal.id, 3 * 24 * 60);
  const live = await trucksLive(await (await import("@/lib/db")).getSql(), plantId, DAY);
  const c = live.find((l) => l.deviceId === company.id)!;
  const p = live.find((l) => l.deviceId === personal.id)!;
  assert.equal(c.phoneKind, "vehicle");
  assert.ok(c.last && c.last.lat === 32.1);
  assert.ok(c.silentMin !== null && c.silentMin >= 3 * 24 * 60 - 1 && silentWarn(c.silentMin));
  assert.equal(p.last, null, "a personal phone: 18 hours, unchanged");
  assert.equal(p.silentMin, null);
  // the owner home: the same truck carries its company line
  const owner = must(await api.ownerDayView());
  const m = owner.map.trucks.find((x) => x.deviceId === company.id)!;
  assert.ok(m.company && silentWarn(m.company.silentMin) && m.company.kmh === 43);
  assert.equal(owner.map.trucks.find((x) => x.deviceId === personal.id)!.company, null);
});

test("the stop alert stays for a route only: a company device standing far away with no stops today raises nothing", async () => {
  const { plantId } = await plant(true);
  const t = await truck("רכב חברה עומד");
  must(await api.setPhoneKind({ deviceId: t.id, kind: "vehicle" } as never));
  for (let m = 60; m >= 1; m -= 5) await point(plantId, t.id, m, 31.0, 34.5);
  const sql = await (await import("@/lib/db")).getSql();
  assert.deepEqual(await stopAlerts(sql, plantId, DAY), []);
  // the same points on a work phone: the alert as before
  must(await api.setPhoneKind({ deviceId: t.id, kind: "work" } as never));
  assert.equal((await stopAlerts(sql, plantId, DAY)).length, 1);
});

test("the driver plan and the app config: vehicle with the module on; with the module off the plan says work, as before", async () => {
  const { plantId } = await plant(true);
  const t = await truck("רכב תצורה");
  must(await api.setPhoneKind({ deviceId: t.id, kind: "vehicle" } as never));
  const plan = async () => JSON.parse(await (await handleDriverApp(new Request("http://x/api/driver/plan", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${t.token}` }, body: "{}" }), "plan")).text());
  assert.deepEqual((await plan()).phone, { kind: "vehicle", autoTrack: true, fromMinute: 0, toMinute: 1440 });
  const cfg = JSON.parse(await (await handleAppApi(new Request("http://x/api/app/config", { headers: { authorization: `Bearer ${t.token}` } }), "config", { userId: async () => null })).text());
  assert.equal(cfg.companyDevice, true);
  await raw(`update plant_modules set enabled = false where plant_id = $1 and module_id = 'new_app'`, [plantId]);
  assert.deepEqual((await plan()).phone, { kind: "work", autoTrack: true, fromMinute: 420, toMinute: 1140 });
});
