/**
 * Attendance, stage 1 (the owner 8.12.2026; plan-v3 §8, §10): the punch from the worker's phone, the manager's corrections and the export to
 * Adkanit (adclock.dat). Every function takes the time and the request's IP from its caller, so the tests run on a fixed clock.
 * - The phone proves who: the signed-in member. The device proves where: a genuine code of a device of the member's plant, inside the
 *   window. IP and plant Wi-Fi are stored as signs only, never a block.
 * - Only a worker whose punch source is GOLD FLOW punches here, and only their punches are exported (Lumen keeps the others).
 * - A punch is never deleted or changed in place: `at` / `direction` stay as received, the current values move with a fix row
 *   (who, when, why, before / after).
 * server-only.
 */
import { incident } from "@/lib/incidents/hook";
import type { Sql } from "@/lib/db";
import { withTransaction } from "@/lib/db";
import { MesError, type Member } from "@/lib/mes/api/core";
import { driftOf, isCode, isDeviceId, windowOf } from "@/modules/attendance/rules/code";
import { buildAdclockFile } from "@/lib/mes/rules/adkanit";
import { dayRows, israelDate, isDirection, mayFixOwn, OWN_FIX_REFUSED, RATE_PER_MIN, suggestedDirection, type DayRow, type Direction, type PunchError, type PunchSource } from "@/modules/attendance/rules/punch";
import { codeMatches, newDeviceId, newSecret, openDeviceSecret, sealDeviceSecret } from "@/modules/attendance/server/code.server";
import { hasPhone, punchBound, punchOptions, requirePasskey, verifyPunchAssertion, type Rp } from "@/modules/attendance/server/passkey.server";
import type { AuthenticationResponseJSON, PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/server";

const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : "");
const newId = () => crypto.randomUUID();

// ---------------------------------------------------------------- devices

/** a kiosk clock this far from the server's is an incident (seconds) */
export const KIOSK_DRIFT_ALERT_S = 120;

export type DeviceRow = {
  id: string;
  name: string;
  createdAt: string;
  revokedAt: string;
  wifiIps: string;
  lastScanAt: string;
  lastDriftS: number | null;
};

export async function listDevices(sql: Sql, plantId: string): Promise<DeviceRow[]> {
  const rows = await sql<{ id: string; name: string; created_at: string; revoked_at: string | null; wifi_ips: string; last_scan_at: string | null; last_drift_s: number | null }>`
    select id, name, to_json(created_at)#>>'{}' as created_at, to_json(revoked_at)#>>'{}' as revoked_at, wifi_ips,
      to_json(last_scan_at)#>>'{}' as last_scan_at, last_drift_s
    from attendance_devices where plant_id = ${plantId} order by revoked_at is not null, created_at desc limit 50
  `;
  return rows.map((r) => ({ id: r.id, name: r.name, createdAt: iso(r.created_at), revokedAt: iso(r.revoked_at), wifiIps: r.wifi_ips, lastScanAt: iso(r.last_scan_at), lastDriftS: r.last_drift_s === null ? null : Number(r.last_drift_s) }));
}

const cleanIps = (raw: string) =>
  raw
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter((s) => /^[0-9a-fA-F:.]{3,45}$/.test(s))
    .slice(0, 10)
    .join(",");

export async function createDevice(sql: Sql, m: Member, name: string, wifiIps = ""): Promise<string> {
  const clean = name.trim().slice(0, 60);
  if (!clean) throw new MesError("חסר שם לשעון");
  const id = newDeviceId();
  await sql`
    insert into attendance_devices (id, plant_id, name, secret_sealed, wifi_ips, created_by)
    values (${id}, ${m.plantId}, ${clean}, ${sealDeviceSecret(newSecret())}, ${cleanIps(wifiIps)}, ${m.userId})
  `;
  return id;
}

async function deviceOfPlant(sql: Sql, plantId: string, id: string) {
  const r = await sql<{ id: string; name: string; wifi_ips: string; revoked_at: string | null; secret_sealed: string }>`
    select id, name, wifi_ips, to_json(revoked_at)#>>'{}' as revoked_at, secret_sealed from attendance_devices where id = ${id} and plant_id = ${plantId}
  `;
  if (!r[0]) throw new MesError("השעון לא נמצא");
  return r[0];
}

/** A new secret: the old device is revoked (its page stops working at once) and a new one takes its name */
export async function regenerateDevice(sql: Sql, m: Member, id: string): Promise<string> {
  return withTransaction(async (tx) => {
    const d = await deviceOfPlant(tx, m.plantId, id);
    if (d.revoked_at) throw new MesError("השעון כבר בוטל");
    await tx`update attendance_devices set revoked_at = now(), revoked_by = ${m.userId} where id = ${id} and plant_id = ${m.plantId} and revoked_at is null`;
    return createDevice(tx, m, d.name, d.wifi_ips);
  });
}

export async function revokeDevice(sql: Sql, m: Member, id: string): Promise<void> {
  await deviceOfPlant(sql, m.plantId, id);
  await sql`update attendance_devices set revoked_at = now(), revoked_by = ${m.userId} where id = ${id} and plant_id = ${m.plantId} and revoked_at is null`;
}

export async function setDeviceWifi(sql: Sql, m: Member, id: string, wifiIps: string): Promise<void> {
  await deviceOfPlant(sql, m.plantId, id);
  await sql`update attendance_devices set wifi_ips = ${cleanIps(wifiIps)} where id = ${id} and plant_id = ${m.plantId}`;
}

/** The secret, for the downloaded page only */
export async function deviceSecret(sql: Sql, plantId: string, id: string): Promise<{ name: string; secret: string }> {
  const d = await deviceOfPlant(sql, plantId, id);
  if (d.revoked_at) throw new MesError("השעון בוטל. יוצרים חדש");
  return { name: d.name, secret: openDeviceSecret(d.secret_sealed) };
}

// ---------------------------------------------------------------- the punch

export type PunchInput = { k: string; c: string; t: number };
export type PunchContext = { now: Date; ip: string };
export type PunchCheck =
  | {
      ok: true;
      deviceId: string;
      deviceName: string;
      step: number;
      driftS: number;
      suggested: Direction;
      last: { direction: Direction; at: string } | null;
      name: string;
      /** the phone's identification (passkey) is asked before the punch */
      needsPhone: boolean;
    }
  | { ok: false; error: PunchError; driftS?: number };

async function memberPunch(sql: Sql, m: Member): Promise<{ source: PunchSource }> {
  const r = await sql<{ punch_source: string }>`select punch_source from members where user_id = ${m.userId} and plant_id = ${m.plantId}`;
  return { source: r[0]?.punch_source === "goldflow" ? "goldflow" : "lumen" };
}

async function lastPunch(sql: Sql, plantId: string, userId: string): Promise<{ direction: Direction; at: string } | null> {
  const r = await sql<{ cur_dir: Direction; cur_at: string }>`
    select cur_dir, to_json(cur_at)#>>'{}' as cur_at from attendance_events
    where plant_id = ${plantId} and user_id = ${userId} and voided_at is null order by cur_at desc limit 1
  `;
  return r[0] ? { direction: r[0].cur_dir, at: iso(r[0].cur_at) } : null;
}

async function logAttempt(sql: Sql, m: Member, input: PunchInput, result: string, driftS: number | null, ip: string, now: Date) {
  await sql`
    insert into attendance_attempts (plant_id, user_id, device_id, step, result, drift_s, ip, at)
    values (${m.plantId}, ${m.userId}, ${String(input.k).slice(0, 20)}, ${Number.isSafeInteger(input.t) ? input.t : null}, ${result}, ${driftS}, ${ip.slice(0, 60)}, ${now.toISOString()})
  `;
}

/**
 * Everything the server checks before a punch, in order: the link's shape, the scan rate, the device (exists, of the member's plant, not
 * revoked), the code is genuine for the step in the link (then the device's clock is measured, whatever the window says), the step is in
 * the window, the worker punches on GOLD FLOW, and the code was not used by them already.
 */
/** `recheck`: the same scan checked again on the button press (challenge, punch): its success is not one more scan for the rate limit */
export async function checkPunch(sql: Sql, m: Member, input: PunchInput, ctx: PunchContext, recheck = false): Promise<PunchCheck> {
  const fail = async (error: PunchError, driftS: number | null = null): Promise<PunchCheck> => {
    await logAttempt(sql, m, input, error, driftS, ctx.ip, ctx.now);
    return driftS === null ? { ok: false, error } : { ok: false, error, driftS };
  };
  if (!isDeviceId(input.k) || !isCode(input.c) || !Number.isSafeInteger(input.t) || input.t <= 0) return fail("badLink");
  const recent = await sql<{ n: number }>`
    select count(*)::int as n from attendance_attempts where user_id = ${m.userId} and plant_id = ${m.plantId} and at > ${new Date(ctx.now.getTime() - 60_000).toISOString()} and at <= ${ctx.now.toISOString()}
  `;
  if (Number(recent[0]?.n) >= RATE_PER_MIN) return fail("rate");
  // the one read before the plant is known: by the clock id in the QR, only to tell "another plant's clock" from "unknown"
  // (scripts/plant-scope-allow.json); nothing of the row is used unless it is the member's plant, and every statement after it is bound to it
  const d = (
    await sql<{ id: string; plant_id: string; name: string; revoked_at: string | null; secret_sealed: string }>`
      select id, plant_id, name, to_json(revoked_at)#>>'{}' as revoked_at, secret_sealed from attendance_devices where id = ${input.k}
    `
  )[0];
  if (!d) return fail("unknownKiosk");
  if (d.plant_id !== m.plantId) return fail("otherPlant");
  if (d.revoked_at) return fail("revoked");
  if (!codeMatches(openDeviceSecret(d.secret_sealed), input.t, input.c)) return fail("badCode");
  const driftS = driftOf(input.t, ctx.now.getTime());
  await sql`update attendance_devices set last_scan_at = ${ctx.now.toISOString()}, last_drift_s = ${driftS} where id = ${d.id} and plant_id = ${m.plantId}`;
  // a kiosk whose clock drifted (2+ minutes): punches start failing for everyone at that clock (the owner 10.12.2026: an incident, not a surprise)
  if (Math.abs(driftS) >= KIOSK_DRIFT_ALERT_S)
    await incident({ plantId: m.plantId, area: "attendance", kind: "kiosk-drift", severity: "normal", key: `attendance:drift:${d.id}`, message: `שעון הנוכחות "${d.name}" זז ב־${driftS} שניות`, detail: { device: d.id, driftS }, fixHint: "כוונו את השעון של מכשיר הנוכחות (סנכרון זמן אוטומטי)" });
  const w = windowOf(input.t, ctx.now.getTime());
  if (w !== "ok") return fail(w, driftS);
  if ((await memberPunch(sql, m)).source !== "goldflow") return fail("lumen", driftS);
  const used = await sql<{ n: number }>`select count(*)::int as n from attendance_events where plant_id = ${m.plantId} and user_id = ${m.userId} and device_id = ${d.id} and step = ${input.t} and source = 'qr'`;
  if (Number(used[0]?.n) > 0) return fail("replay", driftS);
  const needsPhone = await requirePasskey(sql, m.plantId);
  if (needsPhone && !(await hasPhone(sql, m))) return fail("noPasskey", driftS);
  if (!recheck) await logAttempt(sql, m, input, "check", driftS, ctx.ip, ctx.now);
  const last = await lastPunch(sql, m.plantId, m.userId);
  return { ok: true, deviceId: d.id, deviceName: d.name, step: input.t, driftS, suggested: suggestedDirection(last?.direction ?? null), last, name: m.displayName, needsPhone };
}

export type PunchDone = { ok: true; direction: Direction; at: string; name: string } | { ok: false; error: PunchError };

/** the phone's identification for this punch: options for navigator.credentials.get, bound to the kiosk, step and in/out */
export async function punchChallenge(
  sql: Sql,
  m: Member,
  input: PunchInput & { direction: Direction },
  ctx: PunchContext & { rp: Rp },
): Promise<{ ok: true; options: PublicKeyCredentialRequestOptionsJSON } | { ok: false; error: PunchError }> {
  if (!isDirection(input.direction)) return { ok: false, error: "badLink" };
  const c = await checkPunch(sql, m, input, ctx, true);
  if (!c.ok) return { ok: false, error: c.error };
  const options = await punchOptions(sql, m, punchBound(c.deviceId, c.step, input.direction), ctx.rp, ctx.now);
  return options ? { ok: true, options } : { ok: false, error: "noPasskey" };
}

export async function punch(
  sql: Sql,
  m: Member,
  input: PunchInput & { direction: Direction; assertion?: AuthenticationResponseJSON | null },
  ctx: PunchContext & { rp?: Rp },
): Promise<PunchDone> {
  if (!isDirection(input.direction)) return { ok: false, error: "badLink" };
  const c = await checkPunch(sql, m, input, ctx, true);
  if (!c.ok) return c;
  let passkeyId: string | null = null;
  if (c.needsPhone) {
    if (!ctx.rp) return { ok: false, error: "passkeyFailed" };
    const v = await verifyPunchAssertion(sql, m, punchBound(c.deviceId, c.step, input.direction), input.assertion ?? null, ctx.rp, ctx.now);
    if (!v.ok) {
      await logAttempt(sql, m, input, v.error, c.driftS, ctx.ip, ctx.now);
      return { ok: false, error: v.error };
    }
    passkeyId = v.passkeyId;
  }
  const card = (await sql<{ adkanit_card_no: number | null }>`select adkanit_card_no from members where user_id = ${m.userId} and plant_id = ${m.plantId}`)[0]?.adkanit_card_no ?? null;
  const wifi = (await sql<{ wifi_ips: string }>`select wifi_ips from attendance_devices where id = ${c.deviceId} and plant_id = ${m.plantId}`)[0]?.wifi_ips ?? "";
  const ips = wifi.split(",").filter(Boolean);
  const plantWifi = ips.length && ctx.ip ? ips.includes(ctx.ip) : null;
  const at = ctx.now.toISOString();
  const r = await sql<{ id: string }>`
    insert into attendance_events (id, plant_id, user_id, direction, at, source, device_id, step, drift_s, ip, plant_wifi, created_by, cur_at, cur_dir, card_no, passkey_id)
    values (${newId()}, ${m.plantId}, ${m.userId}, ${input.direction}, ${at}, 'qr', ${c.deviceId}, ${c.step}, ${c.driftS}, ${ctx.ip.slice(0, 60)}, ${plantWifi},
      ${m.userId}, ${at}, ${input.direction}, ${card}, ${passkeyId})
    on conflict (user_id, device_id, step) where source = 'qr' do nothing
    returning id
  `;
  if (!r[0]) return { ok: false, error: "replay" };
  await logAttempt(sql, m, input, `punch:${input.direction}`, c.driftS, ctx.ip, ctx.now);
  // site login from the clock (the owner 14.12.2026): entry = "free to sign in", exit = "permission revoked". Signs no one out (rules/login-gate.ts)
  const { setLoginPermission } = await import("@/modules/attendance/server/login-gate.server");
  await setLoginPermission(sql, { plantId: m.plantId, userId: m.userId, allowed: input.direction === "in", source: "punch", byUser: m.userId, byName: m.displayName });
  return { ok: true, direction: input.direction, at, name: m.displayName };
}

// ---------------------------------------------------------------- corrections (the screen itself: server/hours.server.ts)

const dayOk = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v);

/** plan §8 separation of duties (rules/punch mayFixOwn): the owner, or the owner's grant "attendance.selfFix" (the owner 15.12.2026, the office worker) */
function assertMayFix(m: Member, userId: string) {
  if (userId === m.userId && !mayFixOwn(m)) throw new MesError(OWN_FIX_REFUSED);
}

const needReason = (reason: string) => {
  const r = reason.trim().slice(0, 300);
  if (r.length < 2) throw new MesError("חובה לכתוב סיבה");
  return r;
};

const parseAt = (v: string): Date => {
  const d = new Date(v);
  if (!v || Number.isNaN(d.getTime())) throw new MesError("שעה לא תקינה");
  return d;
};

export async function addPunch(sql: Sql, m: Member, input: { userId: string; at: string; direction: string; reason: string }, now: Date): Promise<string> {
  const reason = needReason(input.reason);
  if (!isDirection(input.direction)) throw new MesError("כניסה או יציאה?");
  const at = parseAt(input.at);
  if (at.getTime() > now.getTime() + 5 * 60_000) throw new MesError("אי אפשר להחתים בעתיד");
  assertMayFix(m, input.userId);
  const who = await sql<{ punch_source: string; adkanit_card_no: number | null }>`
    select punch_source, adkanit_card_no from members where user_id = ${input.userId} and plant_id = ${m.plantId}
  `;
  if (!who[0]) throw new MesError("העובד לא נמצא במפעל");
  if (who[0].punch_source !== "goldflow") throw new MesError("העובד מחתים בשעון לומן");
  const id = newId();
  await withTransaction(async (tx) => {
    await tx`
      insert into attendance_events (id, plant_id, user_id, direction, at, source, created_by, reason, cur_at, cur_dir, card_no)
      values (${id}, ${m.plantId}, ${input.userId}, ${input.direction}, ${at.toISOString()}, 'manual', ${m.userId}, ${reason}, ${at.toISOString()}, ${input.direction},
        ${who[0].adkanit_card_no})
    `;
    await tx`
      insert into attendance_fixes (plant_id, event_id, kind, before, after, reason, by_user, at)
      values (${m.plantId}, ${id}, 'add', null, ${JSON.stringify({ at: at.toISOString(), direction: input.direction })}::jsonb, ${reason}, ${m.userId}, ${now.toISOString()})
    `;
  });
  return id;
}

async function eventOfPlant(sql: Sql, plantId: string, id: string) {
  const r = await sql<{ id: string; user_id: string; cur_at: string; cur_dir: Direction; voided_at: string | null }>`
    select id, user_id, to_json(cur_at)#>>'{}' as cur_at, cur_dir, to_json(voided_at)#>>'{}' as voided_at from attendance_events where id = ${id} and plant_id = ${plantId} for update
  `;
  if (!r[0]) throw new MesError("ההחתמה לא נמצאה");
  return r[0];
}

export async function fixPunch(sql: Sql, m: Member, input: { eventId: string; at: string; direction: string; reason: string }, now: Date): Promise<void> {
  const reason = needReason(input.reason);
  if (!isDirection(input.direction)) throw new MesError("כניסה או יציאה?");
  const at = parseAt(input.at);
  if (at.getTime() > now.getTime() + 5 * 60_000) throw new MesError("אי אפשר להחתים בעתיד");
  await withTransaction(async (tx) => {
    const e = await eventOfPlant(tx, m.plantId, input.eventId);
    assertMayFix(m, e.user_id);
    if (e.voided_at) throw new MesError("ההחתמה סומנה כמחוקה");
    const before = { at: iso(e.cur_at), direction: e.cur_dir };
    const after = { at: at.toISOString(), direction: input.direction };
    if (before.at === after.at && before.direction === after.direction) throw new MesError("לא שונה דבר");
    await tx`update attendance_events set cur_at = ${after.at}, cur_dir = ${after.direction} where id = ${e.id} and plant_id = ${m.plantId}`;
    await tx`
      insert into attendance_fixes (plant_id, event_id, kind, before, after, reason, by_user, at)
      values (${m.plantId}, ${e.id}, 'fix', ${JSON.stringify(before)}::jsonb, ${JSON.stringify(after)}::jsonb, ${reason}, ${m.userId}, ${now.toISOString()})
    `;
  });
}

/** "delete" = marked deleted with a reason; the row stays */
export async function voidPunch(sql: Sql, m: Member, input: { eventId: string; reason: string }, now: Date): Promise<void> {
  const reason = needReason(input.reason);
  await withTransaction(async (tx) => {
    const e = await eventOfPlant(tx, m.plantId, input.eventId);
    assertMayFix(m, e.user_id);
    if (e.voided_at) throw new MesError("ההחתמה כבר סומנה כמחוקה");
    await tx`update attendance_events set voided_at = ${now.toISOString()} where id = ${e.id} and plant_id = ${m.plantId}`;
    await tx`
      insert into attendance_fixes (plant_id, event_id, kind, before, after, reason, by_user, at)
      values (${m.plantId}, ${e.id}, 'void', ${JSON.stringify({ at: iso(e.cur_at), direction: e.cur_dir })}::jsonb, null, ${reason}, ${m.userId}, ${now.toISOString()})
    `;
  });
}

// ---------------------------------------------------------------- export to Adkanit

export type ExportBlocked = { userId: string; name: string; date: string; kinds: string[] };
export type ExportResult = { id: string; file: string; lines: number; missing: { userId: string; name: string; punches: number }[]; blocked: ExportBlocked[] };

/**
 * adclock.dat for a range of Israel dates: the current (corrected) values of the punches that are not marked deleted, of the workers who
 * punch on GOLD FLOW. Positions 3–9 are the Adkanit CARD number (the owner 8.12): the card frozen on the punch when it was recorded (cards are
 * recycled), else — no card then — the card the worker holds at export time. A worker with no card is refused and listed (their punches
 * stay for a later batch). A punch already in a batch is left out, unless the manager asks to export the range again.
 */
export async function exportAdclock(sql: Sql, m: Member, input: { from: string; to: string; again: boolean; anyway?: boolean }, now: Date): Promise<ExportResult> {
  if (!dayOk(input.from) || !dayOk(input.to) || input.to < input.from) throw new MesError("טווח תאריכים לא תקין");
  // a worker's day with an open alert (double entry, missing exit, …) does not go to Adkanit until it is corrected or acknowledged. "לייצא
  // בכל זאת" exports the clean days; the others stay for the next export (the owner 9.12, sketch "ייצוא לעדכנית")
  const { hoursData } = await import("@/modules/attendance/server/hours.server");
  const { blocksExport } = await import("@/modules/attendance/rules/alerts");
  const hd = await hoursData(sql, m.plantId, input.from, input.to, now);
  const blockedDays = hd.days.filter((x) => x.alerts.some((a) => !a.acked && blocksExport(a.kind)));
  const blocked: ExportBlocked[] = blockedDays.map((x) => ({
    userId: x.userId,
    name: hd.workers.find((w) => w.userId === x.userId)?.name ?? "",
    date: x.date,
    kinds: [...new Set(x.alerts.filter((a) => !a.acked && blocksExport(a.kind)).map((a) => a.kind))],
  }));
  if (blocked.length && !input.anyway) return { id: "", file: "", lines: 0, missing: [], blocked };
  const held = new Set(blockedDays.flatMap((x) => x.pairs.flatMap((p) => [p.inId, p.outId])).filter((v): v is string => Boolean(v)));
  return withTransaction(async (tx) => {
    // one export at a time per plant: a second press waits and then sees the first one's punches as exported
    await tx`select id from plants where id = ${m.plantId} for update`;
    const rows = await tx<{ id: string; user_id: string; display_name: string; card_no: number | null; cur_at: string; cur_dir: Direction }>`
      select e.id, e.user_id, mb.display_name, coalesce(e.card_no, mb.adkanit_card_no) as card_no, to_json(e.cur_at)#>>'{}' as cur_at, e.cur_dir
      from attendance_events e join members mb on mb.user_id = e.user_id and mb.plant_id = e.plant_id
      where e.plant_id = ${m.plantId} and e.voided_at is null and mb.punch_source = 'goldflow'
        and (e.cur_at at time zone 'Asia/Jerusalem')::date between ${input.from}::date and ${input.to}::date
        and (${input.again} or not exists (select 1 from attendance_export_items i where i.event_id = e.id))
      order by e.cur_at
    `;
    const withNo = rows.filter((r) => r.card_no !== null && !held.has(r.id));
    const missing = new Map<string, { userId: string; name: string; punches: number }>();
    for (const r of rows.filter((x) => x.card_no === null)) {
      const x = missing.get(r.user_id) ?? { userId: r.user_id, name: r.display_name, punches: 0 };
      x.punches += 1;
      missing.set(r.user_id, x);
    }
    if (!withNo.length) {
      if (blocked.length) return { id: "", file: "", lines: 0, missing: [...missing.values()], blocked };
      if (missing.size) throw new MesError(`אין מספר כרטיס בעדכנית: ${[...missing.values()].map((x) => x.name).join(", ")}`);
      throw new MesError("אין החתמות חדשות לייצוא בטווח הזה");
    }
    const file = buildAdclockFile(withNo.map((r) => ({ cardNo: Number(r.card_no), at: new Date(r.cur_at), type: r.cur_dir })));
    const id = newId();
    await tx`
      insert into attendance_exports (id, plant_id, date_from, date_to, again, lines, file, created_by, created_at)
      values (${id}, ${m.plantId}, ${input.from}::date, ${input.to}::date, ${input.again}, ${withNo.length}, ${file}, ${m.userId}, ${now.toISOString()})
    `;
    for (const r of withNo) await tx`insert into attendance_export_items (export_id, event_id) values (${id}, ${r.id})`;
    return { id, file, lines: withNo.length, missing: [...missing.values()], blocked };
  });
}

export async function exportFile(sql: Sql, plantId: string, id: string): Promise<string> {
  const r = await sql<{ file: string }>`select file from attendance_exports where id = ${id} and plant_id = ${plantId}`;
  if (!r[0]) throw new MesError("הייצוא לא נמצא");
  return r[0].file;
}

// ---------------------------------------------------------------- the worker card

export type MemberAttendance = { userId: string; empNo: number | null; cardNo: number | null; source: PunchSource; mobile: string; email: string; phones: { id: string; label: string; createdAt: string; lastUsedAt: string }[] };

export async function memberAttendance(sql: Sql, plantId: string): Promise<MemberAttendance[]> {
  const [r, phones] = await Promise.all([
    sql<{ user_id: string; adkanit_emp_no: number | null; adkanit_card_no: number | null; punch_source: string; phone: string; contact_email: string }>`
      select user_id, adkanit_emp_no, adkanit_card_no, punch_source, phone, contact_email from members where plant_id = ${plantId}
    `,
    (await import("@/modules/attendance/server/passkey.server")).livePhones(sql, plantId),
  ]);
  const n = (v: number | null) => (v === null ? null : Number(v));
  return r.map((x) => ({
    userId: x.user_id,
    empNo: n(x.adkanit_emp_no),
    cardNo: n(x.adkanit_card_no),
    source: x.punch_source === "goldflow" ? "goldflow" : "lumen",
    // the report's destinations: entered in GOLD FLOW by a manager or by the worker at enrollment, never imported from Adkanit
    mobile: x.phone ?? "",
    email: x.contact_email ?? "",
    phones: phones.filter((p) => p.userId === x.user_id).map((p) => ({ id: p.id, label: p.label, createdAt: p.createdAt, lastUsedAt: p.lastUsedAt })),
  }));
}

/** EmpNum is unique in the plant; the card is unique among the plant's current members (a recycled card moves: take it off the old holder first) */
export async function setMemberAttendance(sql: Sql, m: Member, input: { userId: string; empNo: number | null; cardNo: number | null; source?: PunchSource }): Promise<void> {
  const who = await sql<{ n: number }>`select count(*)::int as n from members where user_id = ${input.userId} and plant_id = ${m.plantId}`;
  if (!Number(who[0]?.n)) throw new MesError("העובד לא נמצא במפעל");
  if (input.empNo !== null) {
    const taken = await sql<{ display_name: string }>`
      select display_name from members where plant_id = ${m.plantId} and adkanit_emp_no = ${input.empNo} and user_id <> ${input.userId}
    `;
    if (taken[0]) throw new MesError(`מספר העובד כבר של ${taken[0].display_name}`);
  }
  if (input.cardNo !== null) {
    const taken = await sql<{ display_name: string }>`
      select display_name from members where plant_id = ${m.plantId} and adkanit_card_no = ${input.cardNo} and user_id <> ${input.userId}
    `;
    if (taken[0]) throw new MesError(`מספר הכרטיס כבר של ${taken[0].display_name}`);
  }
  if (input.source)
    await sql`update members set adkanit_emp_no = ${input.empNo}, adkanit_card_no = ${input.cardNo}, punch_source = ${input.source} where user_id = ${input.userId} and plant_id = ${m.plantId}`;
  else await sql`update members set adkanit_emp_no = ${input.empNo}, adkanit_card_no = ${input.cardNo} where user_id = ${input.userId} and plant_id = ${m.plantId}`;
}

