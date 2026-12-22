/**
 * Attendance, stage 1 (module "attendance", the owner 8.12.2026; plan-v3) — the screens' server functions. Every function refuses while the
 * module is off in the plant.
 * - /punch (any member of the plant, from their own phone): checkPunchLink, punchNow. A refusal comes back as a code the phone shows in
 *   the worker's language (rules/punch PUNCH_ERRORS), not as a thrown Hebrew message.
 * - ניהול → שעון נוכחות, /attendance, the worker card: owner and administration manager (requireRole "admin", like the workers screen).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware, clockAuthMiddleware, publicMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { MesError, obj, requireMember, requireRole, settle, str, type Member, type Result } from "@/lib/mes/api/core";
import { punchOnly } from "@/modules/attendance/rules/punch-only";
import { moduleActive } from "@/lib/platform/module-registry";
import { isPunchSource, parseAdkanitNo, type PunchError } from "@/modules/attendance/rules/punch";
import { IMPORT_KEYS, type ImportPick } from "@/modules/attendance/rules/adkanit-import";
import type { KioskConfig } from "@/modules/attendance/rules/kiosk";
import type { KioskServer } from "@/lib/mes/gold-server-kiosk.server";
import type { ExportRow, HoursDay, HoursMonth } from "@/modules/attendance/server/hours.server";
import type { LumenStatus } from "@/modules/attendance/server/lumen.server";
import type { DeviceRow, ExportResult, MemberAttendance, PunchCheck, PunchDone } from "@/modules/attendance/server/attendance.server";
import type { AuthenticationResponseJSON, PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON } from "@simplewebauthn/server";

const srv = () => import("@/modules/attendance/server/attendance.server");
const keys = () => import("@/modules/attendance/server/passkey.server");
type HoursServer = typeof import("@/modules/attendance/server/hours.server");

async function manager(userId: string): Promise<Member> {
  const m = await requireMember(userId);
  if (!moduleActive(m, "attendance")) throw new MesError("מודול נוכחות לא פעיל במפעל");
  requireRole(m, "admin");
  return m;
}

async function origin(): Promise<{ ip: string; site: string }> {
  try {
    const { getRequest } = await import("@tanstack/react-start/server");
    const req = getRequest();
    const h = req?.headers;
    const ip = ((h?.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || h?.get("x-real-ip")?.trim() || "").slice(0, 60);
    const host = h?.get("x-forwarded-host") || h?.get("host") || "";
    const proto = h?.get("x-forwarded-proto") || (req ? new URL(req.url).protocol.replace(":", "") : "https");
    return { ip, site: host ? `${proto}://${host}` : "https://gold-mes.vercel.app" };
  } catch {
    return { ip: "", site: "https://gold-mes.vercel.app" };
  }
}

async function rp() {
  const { rpOf } = await keys();
  return rpOf((await origin()).site);
}

const punchInput = (input: unknown) => {
  const o = obj(input);
  return { k: str(o.k, 20), c: str(o.c, 12), t: Number(str(o.t, 16)) };
};

// ---------------------------------------------------------------- the phone

type Refused = { ok: false; error: PunchError };
async function punchMember(userId: string): Promise<Member | Refused> {
  const m = await requireMember(userId);
  if (!moduleActive(m, "attendance")) return { ok: false, error: "moduleOff" };
  return m;
}

/** The link from the QR, checked without punching: the button pre-selected by the worker's last punch */
export const checkPunchLink = createServerFn({ method: "POST" })
  .validator(punchInput)
  .middleware([clockAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<PunchCheck>> =>
    settle(async () => {
      const m = await punchMember(context.userId);
      if ("ok" in m) return m;
      const { ip } = await origin();
      return (await srv()).checkPunch(await getSql(), m, data, { now: new Date(), ip });
    }),
  );

/** the phone's identification for this punch (navigator.credentials.get options), bound to the kiosk, step and in/out */
export const punchChallengeFor = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ ...punchInput(input), direction: str(obj(input).direction, 4) as "in" | "out" }))
  .middleware([clockAuthMiddleware])
  // the options go as JSON text (their WebAuthn types are not the server functions' serializable shapes); the page parses them
  .handler(async ({ data, context }): Promise<Result<{ ok: true; options: string } | { ok: false; error: PunchError }>> =>
    settle(async () => {
      const m = await punchMember(context.userId);
      if ("ok" in m) return m;
      const { ip } = await origin();
      const r = await (await srv()).punchChallenge(await getSql(), m, data, { now: new Date(), ip, rp: await rp() });
      return r.ok ? { ok: true as const, options: JSON.stringify(r.options satisfies PublicKeyCredentialRequestOptionsJSON) } : r;
    }),
  );

export const punchNow = createServerFn({ method: "POST" })
  // an unknown direction passes as is and the server refuses it (badLink); the assertion is checked by the WebAuthn library
  .validator((input: unknown) => {
    const a = obj(input).assertion;
    return { ...punchInput(input), direction: str(obj(input).direction, 4) as "in" | "out", assertion: a && typeof a === "object" ? (a as AuthenticationResponseJSON) : null };
  })
  .middleware([clockAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<PunchDone>> =>
    settle(async () => {
      const m = await punchMember(context.userId);
      if ("ok" in m) return m;
      const { ip } = await origin();
      return (await srv()).punch(await getSql(), m, data, { now: new Date(), ip, rp: await rp() });
    }),
  );

// ---------------------------------------------------------------- the worker's phone (רישום טלפון)

export type EnrollRefusal = { ok: false; error: string };

/** the manager makes the one-time link for one worker (15 minutes) */
export const createPhoneLink = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ userId: str(obj(input).userId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ url: string; expiresAt: string }>> =>
    settle(async () => {
      const m = await manager(context.userId);
      const r = await (await keys()).createEnrollLink(await getSql(), m, data.userId, new Date());
      return { url: `${(await origin()).site}/punch/enroll?token=${r.token}`, expiresAt: r.expiresAt };
    }),
  );

async function enrollStartFor(m: Member, token: string): Promise<{ ok: true; options: string } | EnrollRefusal> {
  if (!moduleActive(m, "attendance")) return { ok: false, error: "moduleOff" };
  const r = await (await keys()).enrollOptions(await getSql(), m, token, await rp(), new Date());
  return r.ok ? { ok: true as const, options: JSON.stringify(r.options satisfies PublicKeyCredentialCreationOptionsJSON) } : r;
}

export const phoneEnrollStart = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ token: str(obj(input).token, 80) }))
  .middleware([clockAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ ok: true; options: string } | EnrollRefusal>> =>
    settle(async () => enrollStartFor(await requireMember(context.userId), data.token)),
  );

type EnrollFinishInput = { token: string; label: string; response: RegistrationResponseJSON; mobile: string; email: string };

function enrollFinishInput(input: unknown): EnrollFinishInput {
  const o = obj(input);
  return {
    token: str(o.token, 80),
    label: str(o.label, 80),
    response: (o.response && typeof o.response === "object" ? o.response : {}) as RegistrationResponseJSON,
    // optional: the worker's own phone / e-mail for the hours report, given at enrollment (the only way besides a manager)
    mobile: str(o.mobile, 40),
    email: str(o.email, 200),
  };
}

async function enrollFinishFor(m: Member, data: EnrollFinishInput): Promise<{ ok: true } | EnrollRefusal> {
  if (!moduleActive(m, "attendance")) return { ok: false, error: "moduleOff" };
  const rs = await report();
  const { waMobile } = await import("@/lib/mes/rules/wa-sign");
  const email = data.email.trim().toLowerCase();
  if (data.mobile && !waMobile(data.mobile)) throw new MesError("מספר נייד לא תקין (05X…)");
  if (email && !rs.emailOk(email)) throw new MesError("כתובת מייל לא תקינה");
  const sql = await getSql();
  const done = await (await keys()).enrollFinish(sql, m, data.token, data.response, data.label, await rp(), new Date());
  if (done.ok && data.mobile) await sql`update members set phone = ${data.mobile.trim()} where user_id = ${m.userId} and plant_id = ${m.plantId}`;
  if (done.ok && email) await sql`update members set contact_email = ${email} where user_id = ${m.userId} and plant_id = ${m.plantId}`;
  return done;
}

export const phoneEnrollFinish = createServerFn({ method: "POST" })
  .validator(enrollFinishInput)
  .middleware([clockAuthMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ ok: true } | EnrollRefusal>> => settle(async () => enrollFinishFor(await requireMember(context.userId), data)));

/**
 * The phone registration with no sign-in (the owner 16.12.2026): for a worker who only punches (rules/punch-only.ts) the manager's one-time link
 * is the whole permission, so the phone opens the registration at once. Anyone else gets "enrollSignIn" and the page sends them to the
 * sign-in first, as before. No session is opened here: after the registration the worker punches by scanning the entrance clock.
 */
export async function guestEnrollMember(token: string): Promise<Member | EnrollRefusal> {
  const who = token ? await (await keys()).enrollLinkUser(await getSql(), token) : null;
  if (!who) return { ok: false, error: "enrollBad" };
  // requireMember: also sets the request's plant scope (RLS), as for a signed-in call. A trial buyer / supplier's user is refused there
  const m = await requireMember(who.userId).catch(() => null);
  if (!m) return { ok: false, error: "enrollSignIn" };
  if (m.plantId !== who.plantId) return { ok: false, error: "enrollBad" };
  if (!punchOnly(m)) return { ok: false, error: "enrollSignIn" };
  return m;
}

const refused = (m: Member | EnrollRefusal): m is EnrollRefusal => "ok" in m;

export const phoneEnrollGuestCheck = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ token: str(obj(input).token, 80) }))
  .middleware([publicMiddleware])
  .handler(async ({ data }): Promise<Result<{ ok: true; name: string } | EnrollRefusal>> =>
    settle(async () => {
      const m = await guestEnrollMember(data.token);
      if (refused(m)) return m;
      if (!moduleActive(m, "attendance")) return { ok: false, error: "moduleOff" };
      const r = await (await keys()).enrollLinkOk(await getSql(), m, data.token, new Date());
      return r.ok ? { ok: true as const, name: m.displayName } : r;
    }),
  );

export const phoneEnrollGuestStart = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ token: str(obj(input).token, 80) }))
  .middleware([publicMiddleware])
  .handler(async ({ data }): Promise<Result<{ ok: true; options: string } | EnrollRefusal>> =>
    settle(async () => {
      const m = await guestEnrollMember(data.token);
      return refused(m) ? m : enrollStartFor(m, data.token);
    }),
  );

export const phoneEnrollGuestFinish = createServerFn({ method: "POST" })
  .validator(enrollFinishInput)
  .middleware([publicMiddleware])
  .handler(async ({ data }): Promise<Result<{ ok: true } | EnrollRefusal>> =>
    settle(async () => {
      const m = await guestEnrollMember(data.token);
      return refused(m) ? m : enrollFinishFor(m, data);
    }),
  );

export const revokeWorkerPhone = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 400) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MemberAttendance[]>> =>
    settle(async () => {
      const m = await manager(context.userId);
      const sql = await getSql();
      await (await keys()).revokePhone(sql, m, data.id);
      return (await srv()).memberAttendance(sql, m.plantId);
    }),
  );

// ---------------------------------------------------------------- devices (ניהול → שעון נוכחות)

export type DevicesView = { devices: DeviceRow[]; myIp: string; requirePasskey: boolean; lanServers: KioskServer[] };

async function devicesView(m: Member): Promise<DevicesView> {
  const sql = await getSql();
  const [devices, requirePasskey, lanServers] = await Promise.all([
    (await srv()).listDevices(sql, m.plantId),
    (await keys()).requirePasskey(sql, m.plantId),
    // GOLD FLOW Server computers with the entrance clock role (the owner 13.12): their LAN links on this screen
    (await import("@/lib/mes/gold-server-kiosk.server")).kioskServers(sql, m.plantId),
  ]);
  return { devices, myIp: (await origin()).ip, requirePasskey, lanServers };
}

/** "חובה זיהוי בטלפון" (default on): off when a phone model fails, so the code alone is enough */
export const setAttendancePhoneRequired = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ on: obj(input).on !== false }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<DevicesView>> =>
    settle(async () => {
      const m = await manager(context.userId);
      await (await keys()).setRequirePasskey(await getSql(), m, data.on);
      return devicesView(m);
    }),
  );

export const getAttendanceDevices = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<DevicesView>> => settle(async () => devicesView(await manager(context.userId))));

export const createAttendanceDevice = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ name: str(obj(input).name, 60), wifiIps: str(obj(input).wifiIps, 400) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<DevicesView>> =>
    settle(async () => {
      const m = await manager(context.userId);
      await (await srv()).createDevice(await getSql(), m, data.name, data.wifiIps);
      return devicesView(m);
    }),
  );

export const regenerateAttendanceDevice = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 20) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<DevicesView>> =>
    settle(async () => {
      const m = await manager(context.userId);
      await (await srv()).regenerateDevice(await getSql(), m, data.id);
      return devicesView(m);
    }),
  );

export const revokeAttendanceDevice = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 20) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<DevicesView>> =>
    settle(async () => {
      const m = await manager(context.userId);
      await (await srv()).revokeDevice(await getSql(), m, data.id);
      return devicesView(m);
    }),
  );

export const setAttendanceDeviceWifi = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 20), wifiIps: str(obj(input).wifiIps, 400) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<DevicesView>> =>
    settle(async () => {
      const m = await manager(context.userId);
      await (await srv()).setDeviceWifi(await getSql(), m, data.id, data.wifiIps);
      return devicesView(m);
    }),
  );

/** kiosk.txt and the config of kiosk.html for one live device (the files themselves are public/attendance-kiosk/, the same for every kiosk) */
export const attendanceKioskConfig = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 20) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ config: KioskConfig; txt: string }>> =>
    settle(async () => {
      const m = await manager(context.userId);
      const d = await (await srv()).deviceSecret(await getSql(), m.plantId, data.id);
      const { kioskTxt } = await import("@/modules/attendance/rules/kiosk");
      const config: KioskConfig = { id: data.id, secret: d.secret, url: `${(await origin()).site}/punch`, plant: m.plantName };
      return { config, txt: kioskTxt(config) };
    }),
  );

// ---------------------------------------------------------------- /attendance

const hours = () => import("@/modules/attendance/server/hours.server");
const ymd = (v: unknown) => {
  const t = str(v, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(t) ? t : "";
};

/** /hours, the day: every GOLD FLOW worker's pairs, minutes and alerts, the counters, the punches for corrections */
export const getHoursDay = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ date: ymd(obj(input).date) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<HoursDay>> =>
    settle(async () => {
      const m = await manager(context.userId);
      const now = new Date();
      const { israelYmd } = await import("@/lib/mes/rules/dates");
      const today = israelYmd(now);
      const date = data.date || today;
      const h = await hours();
      return h.dayView(await h.hoursData(await getSql(), m.plantId, date, date, now), date, today);
    }),
  );

/** /hours, the alerts of a range (default: the last 14 days) with the counts per kind and the alert settings */
export const getHoursAlerts = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ from: ymd(obj(input).from), to: ymd(obj(input).to) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ReturnType<HoursServer["alertsView"]> & { lumen: LumenStatus[] }>> =>
    settle(async () => {
      const m = await manager(context.userId);
      const now = new Date();
      const { addDaysYmd, israelYmd } = await import("@/lib/mes/rules/dates");
      const to = data.to || israelYmd(now);
      const from = data.from && data.from <= to ? data.from : addDaysYmd(to, -13);
      const h = await hours();
      const sql = await getSql();
      const { lumenStatus } = await import("@/modules/attendance/server/lumen.server");
      const [d, lumen] = await Promise.all([h.hoursData(sql, m.plantId, from, to, now), lumenStatus(sql, m.plantId)]);
      return { ...h.alertsView(d, from, to), lumen };
    }),
  );

const monthOk = (v: unknown) => {
  const t = str(v, 7);
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(t) ? t : "";
};

/** the month: the calendar's day colours (one read for the month), the summary per worker, one worker's days */
export const getHoursMonth = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ month: monthOk(obj(input).month), userId: str(obj(input).userId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<HoursMonth>> =>
    settle(async () => {
      const m = await manager(context.userId);
      const now = new Date();
      const { israelYmd } = await import("@/lib/mes/rules/dates");
      const today = israelYmd(now);
      const month = data.month || today.slice(0, 7);
      const h = await hours();
      const { from, to } = h.monthRange(month);
      return h.monthView(await h.hoursData(await getSql(), m.plantId, from, to, now), month, today, data.userId);
    }),
  );

/** the monthly summary as CSV (one line per worker), headers in the screen's language */
export const getHoursMonthCsv = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ month: monthOk(obj(input).month), headers: Array.isArray(obj(input).headers) ? (obj(input).headers as unknown[]).slice(0, 7).map((x) => str(x, 40)) : [] }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<string>> =>
    settle(async () => {
      const m = await manager(context.userId);
      if (!data.month) throw new MesError("חודש לא תקין");
      const now = new Date();
      const { israelYmd } = await import("@/lib/mes/rules/dates");
      const h = await hours();
      const { from, to } = h.monthRange(data.month);
      const v = h.monthView(await h.hoursData(await getSql(), m.plantId, from, to, now), data.month, israelYmd(now), "");
      return h.monthCsv(v, data.headers.length === 7 ? data.headers : ["name", "employee no", "card no", "days", "hours", "open alerts", "exported"]);
    }),
  );

/** the Adkanit batches (download again) */
export const getHoursExports = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<ExportRow[]>> =>
    settle(async () => {
      const m = await manager(context.userId);
      return (await hours()).exportBatches(await getSql(), m.plantId);
    }),
  );

/** "אישור" of an alert with a reason */
export const ackHoursAlert = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ key: str(obj(input).key, 220), reason: str(obj(input).reason, 300) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> =>
    settle(async () => {
      const m = await manager(context.userId);
      await (await hours()).ackAlert(await getSql(), m, data.key, data.reason);
      return true;
    }),
  );

export const saveHoursAlertSettings = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const tr = obj(o.triggers);
    return {
      longShiftHours: Number(o.longShiftHours),
      workFrom: str(o.workFrom, 5),
      workTo: str(o.workTo, 5),
      noPunchBy: str(o.noPunchBy, 5),
      waEnabled: o.waEnabled === true,
      waTarget: str(o.waTarget, 60),
      digestAt: str(o.digestAt, 5),
      waMode: (o.waMode === "instant" ? "instant" : "daily") as "daily" | "instant",
      autoExport: o.autoExport !== false,
      lumenLive: o.lumenLive === true,
      triggers: { long_shift: tr.long_shift === true, missing_exit: tr.missing_exit === true, no_punch: tr.no_punch === true, double: tr.double === true, outside: tr.outside === true, kiosk_offline: tr.kiosk_offline === true },
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> =>
    settle(async () => {
      const m = await manager(context.userId);
      await (await hours()).saveHoursSettings(await getSql(), m, data);
      return true;
    }),
  );

export const addAttendancePunch = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { userId: str(o.userId, 80), at: str(o.at, 40), direction: str(o.direction, 4), reason: str(o.reason, 300) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<string>> =>
    settle(async () => {
      const m = await manager(context.userId);
      return (await srv()).addPunch(await getSql(), m, data, new Date());
    }),
  );

export const fixAttendancePunch = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { eventId: str(o.eventId, 40), at: str(o.at, 40), direction: str(o.direction, 4), reason: str(o.reason, 300) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> =>
    settle(async () => {
      const m = await manager(context.userId);
      await (await srv()).fixPunch(await getSql(), m, data, new Date());
      return true;
    }),
  );

export const voidAttendancePunch = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ eventId: str(obj(input).eventId, 40), reason: str(obj(input).reason, 300) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> =>
    settle(async () => {
      const m = await manager(context.userId);
      await (await srv()).voidPunch(await getSql(), m, data, new Date());
      return true;
    }),
  );

export const exportAttendance = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ from: str(obj(input).from, 10), to: str(obj(input).to, 10), again: obj(input).again === true, anyway: obj(input).anyway === true }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<ExportResult>> =>
    settle(async () => {
      const m = await manager(context.userId);
      return (await srv()).exportAdclock(await getSql(), m, data, new Date());
    }),
  );

export const attendanceExportFile = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ id: str(obj(input).id, 40) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<string>> =>
    settle(async () => {
      const m = await manager(context.userId);
      return (await srv()).exportFile(await getSql(), m.plantId, data.id);
    }),
  );

// ---------------------------------------------------------------- the worker card (ניהול → עובדים)

export const getMemberAttendance = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<MemberAttendance[]>> =>
    settle(async () => {
      const m = await manager(context.userId);
      return (await srv()).memberAttendance(await getSql(), m.plantId);
    }),
  );

export const setMemberAttendance = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { userId: str(o.userId, 80), empNo: str(o.empNo, 12), cardNo: str(o.cardNo, 12), source: str(o.source, 10) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MemberAttendance[]>> =>
    settle(async () => {
      const m = await manager(context.userId);
      const empNo = parseAdkanitNo(data.empNo);
      const cardNo = parseAdkanitNo(data.cardNo);
      if (empNo === "bad" || cardNo === "bad") throw new MesError("מספר בעדכנית: 1 עד 7 ספרות");
      if (!isPunchSource(data.source)) throw new MesError("איפה העובד מחתים?");
      const sql = await getSql();
      await (await srv()).setMemberAttendance(sql, m, { userId: data.userId, empNo, cardNo, source: data.source });
      return (await srv()).memberAttendance(sql, m.plantId);
    }),
  );

/**
 * "ייבוא מספרים מעדכנית": the rows the admin ticked, parsed in the browser. Only the five kept fields of each row are read here
 * (IMPORT_KEYS); the numbers go on the chosen members, one transaction, and no member is created.
 */
export const importAdkanitNumbers = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const rows = Array.isArray(obj(input).rows) ? (obj(input).rows as unknown[]).slice(0, 2000) : [];
    return {
      rows: rows.map((r): ImportPick => {
        const o = obj(r);
        const pick = Object.fromEntries(IMPORT_KEYS.map((k) => [k, o[k]]));
        return { userId: str(o.userId, 80), name: str(pick.name, 80), empNo: Number(pick.empNo), cardNo: pick.cardNo === null ? null : Number(pick.cardNo), status: str(pick.status, 30), department: str(pick.department, 60) };
      }),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ saved: number; members: MemberAttendance[] }>> =>
    settle(async () => {
      const m = await manager(context.userId);
      for (const r of data.rows) {
        if (parseAdkanitNo(String(r.empNo)) === "bad" || parseAdkanitNo(String(r.empNo)) === null) throw new MesError(`מספר עובד לא תקין: ${r.name}`);
        if (r.cardNo !== null && parseAdkanitNo(String(r.cardNo)) === "bad") throw new MesError(`מספר כרטיס לא תקין: ${r.name}`);
      }
      const { withTransaction } = await import("@/lib/db");
      const s = await srv();
      await withTransaction(async (tx) => {
        // the cards move first: a recycled card may go from one ticked member to another
        const ids = data.rows.map((r) => r.userId);
        if (ids.length) await tx`update members set adkanit_card_no = null where plant_id = ${m.plantId} and user_id = any(${ids})`;
        for (const r of data.rows) await s.setMemberAttendance(tx, m, { userId: r.userId, empNo: r.empNo, cardNo: r.cardNo });
      });
      return { saved: data.rows.length, members: await s.memberAttendance(await getSql(), m.plantId) };
    }),
  );


// ---------------------------------------------------------------- the worker's hours report: Excel, PDF, send, print

const report = () => import("@/modules/attendance/server/report.server");
const MAX_RANGE_DAYS = 62;
const rangeInput = (input: unknown) => {
  const o = obj(input);
  return { from: ymd(o.from), to: ymd(o.to) };
};
async function checkedRange(r: { from: string; to: string }): Promise<{ from: string; to: string }> {
  const { daysBetweenYmd } = await import("@/lib/mes/rules/dates");
  if (!r.from || !r.to || r.from > r.to) throw new MesError("טווח תאריכים לא תקין");
  if (daysBetweenYmd(r.from, r.to) > MAX_RANGE_DAYS) throw new MesError(`עד ${MAX_RANGE_DAYS} ימים בדוח אחד`);
  return r;
}
const ids = (v: unknown) => (Array.isArray(v) ? [...new Set(v.slice(0, 500).map((x) => str(x, 80)).filter(Boolean))] : []);
const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");

/** the Excel book: the summary and a sheet per worker, for the range (the export screen) or one worker (the worker's page) */
export const getHoursXlsx = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ ...rangeInput(input), userId: str(obj(input).userId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ name: string; base64: string }>> =>
    settle(async () => {
      const m = await manager(context.userId);
      const { from, to } = await checkedRange(data);
      const d = await (await hours()).hoursData(await getSql(), m.plantId, from, to, new Date());
      if (data.userId && !d.workers.some((w) => w.userId === data.userId)) throw new MesError("העובד לא נמצא במפעל");
      const bytes = await (await report()).hoursXlsx(d, from, to, m.plantName, data.userId ? [data.userId] : null);
      return { name: `hours-${from}-${to}.xlsx`, base64: b64(bytes) };
    }),
  );

/** the worker's PDF (download, or print: printing is logged) */
export const getHoursReportPdf = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ ...rangeInput(input), userId: str(obj(input).userId, 80), print: obj(input).print === true }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ name: string; base64: string }>> =>
    settle(async () => {
      const m = await manager(context.userId);
      const { from, to } = await checkedRange(data);
      const sql = await getSql();
      const rs = await report();
      const r = rs.workerReport(await (await hours()).hoursData(sql, m.plantId, from, to, new Date()), data.userId, from, to, m.plantName);
      if (!r) throw new MesError("העובד לא נמצא במפעל");
      const pdf = await rs.hoursPdf(r);
      if (data.print) await rs.logPrint(sql, m, r);
      return { name: rs.reportFileName(r, "pdf"), base64: b64(pdf) };
    }),
  );

const channelOk = (v: unknown) => (v === "email" ? ("email" as const) : ("whatsapp" as const));

/** before a send: where each worker's report would go (masked); '' = GOLD FLOW has no destination for them */
export const getReportTargets = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ ...rangeInput(input), userIds: ids(obj(input).userIds), channel: channelOk(obj(input).channel) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<Awaited<ReturnType<Awaited<ReturnType<typeof report>>["reportTargets"]>>>> =>
    settle(async () => {
      const m = await manager(context.userId);
      const sql = await getSql();
      let userIds = data.userIds;
      // none named (the export screen's "send each worker their report"): every worker with punches in the range
      if (!userIds.length) {
        const { from, to } = await checkedRange(data);
        const d = await (await hours()).hoursData(sql, m.plantId, from, to, new Date());
        userIds = [...new Set(d.days.filter((x) => x.punches > 0 && x.date >= from && x.date <= to).map((x) => x.userId))];
      }
      return (await report()).reportTargets(sql, m.plantId, userIds, data.channel);
    }),
  );

/** sends each worker their own report (after the confirm dialog). One worker with no destination → an error, nothing sent */
export const sendHoursReports = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ ...rangeInput(input), userIds: ids(obj(input).userIds), channel: channelOk(obj(input).channel) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<Awaited<ReturnType<Awaited<ReturnType<typeof report>>["sendReports"]>>>> =>
    settle(async () => {
      const m = await manager(context.userId);
      const { from, to } = await checkedRange(data);
      if (!data.userIds.length) throw new MesError("לא נבחרו עובדים");
      const sql = await getSql();
      const d = await (await hours()).hoursData(sql, m.plantId, from, to, new Date());
      const out = await (await report()).sendReports(sql, m, d, { userIds: data.userIds, from, to, channel: data.channel });
      if (data.userIds.length === 1 && out[0]?.state === "noDest")
        throw new MesError(data.channel === "email" ? "אין לעובד כתובת מייל ב־GOLD FLOW (כרטיס העובד)" : "אין לעובד מספר נייד ב־GOLD FLOW (כרטיס העובד)");
      if (data.userIds.length === 1 && out[0]?.state === "notFound") throw new MesError("העובד לא נמצא במפעל");
      return out;
    }),
  );

/** the worker's sends and prints (the log) */
export const getReportLog = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ userId: str(obj(input).userId, 80) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<Awaited<ReturnType<Awaited<ReturnType<typeof report>>["sendLog"]>>>> =>
    settle(async () => {
      const m = await manager(context.userId);
      return (await report()).sendLog(await getSql(), m.plantId, data.userId);
    }),
  );

/** the worker's phone and e-mail for the report (the worker card); entered here, never imported */
export const setWorkerContact = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ userId: str(obj(input).userId, 80), phone: str(obj(input).phone, 40), email: str(obj(input).email, 200) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<MemberAttendance[]>> =>
    settle(async () => {
      const m = await manager(context.userId);
      const sql = await getSql();
      await (await report()).setWorkerContact(sql, m.plantId, data);
      return (await srv()).memberAttendance(sql, m.plantId);
    }),
  );

// ---------------------------------------------------------------- site login from the clock (the owner 14.12.2026, rules/login-gate.ts)

const gate = () => import("@/modules/attendance/server/login-gate.server");
type GateView = import("@/modules/attendance/server/login-gate.server").GateView;

/** "להישאר מחובר בשם <שם>": this computer, asked after the worker clocked out */
export const keepThisSession = createServerFn({ method: "POST" })
  .middleware([clockAuthMiddleware])
  .handler(async ({ context }): Promise<Result<boolean>> =>
    settle(async () => {
      if (!context.session) return true;
      await (await gate()).keepSession(await getSql(), context.userId, context.session, (await origin()).ip);
      return true;
    }),
  );

/** the switch's card (ניהול → שעון נוכחות): who the gate applies to and who may sign in now */
export const getLoginGate = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<GateView>> =>
    settle(async () => {
      const m = await manager(context.userId);
      return (await gate()).loginGateView(await getSql(), m.plantId);
    }),
  );

/** "כניסה לאתר רק עם הרשאה מהשעון": the owner only */
export const setLoginNeedsPunch = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ on: obj(input).on === true }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<GateView>> =>
    settle(async () => {
      const m = await manager(context.userId);
      const sql = await getSql();
      await (await gate()).setLoginNeedsPunch(sql, m, data.on);
      return (await gate()).loginGateView(sql, m.plantId);
    }),
  );

/** the two commands by hand ("פתיחת הרשאה" / "ביטול הרשאה"), with a reason: owner or administration */
export const setWorkerLogin = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { userId: str(o.userId, 80), allowed: o.allowed === true, reason: str(o.reason, 300) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<GateView>> =>
    settle(async () => {
      const m = await manager(context.userId);
      const sql = await getSql();
      await (await gate()).managerSetPermission(sql, m, data);
      return (await gate()).loginGateView(sql, m.plantId);
    }),
  );

/** "פטור מהחתמת שעון": the owner only */
export const setWorkerClockExempt = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ userId: str(obj(input).userId, 80), exempt: obj(input).exempt === true }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<GateView>> =>
    settle(async () => {
      const m = await manager(context.userId);
      const sql = await getSql();
      await (await gate()).setClockExempt(sql, m, data);
      return (await gate()).loginGateView(sql, m.plantId);
    }),
  );
