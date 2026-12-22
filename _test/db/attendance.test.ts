// Attendance, stage 1 (module attendance, the owner 8.12.2026; docs/gold-app/plan-v3.md), against the database on a fixed clock:
// the punch from the phone (a genuine code of the member's plant's device, inside ±2 steps, a GOLD FLOW worker, not a replay, a rate
// limit; the device's clock measured from every genuine scan), the manager's corrections (reason, log, never a hard delete, no fixing
// your own punches unless owner), and adclock.dat for Adkanit (byte-exact, Israel time across DST and midnight UTC, only GOLD FLOW
// workers with a number, one batch per punch unless re-exported, the corrected values). Role checks on the server functions.
// No real employee numbers or names; the device secrets are made by the code under test.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { loadMember } from "@/lib/mes/api/core";
import { punchUrl, STEP_S, stepOf } from "@/modules/attendance/rules/code";
import { fillKioskHtml, kioskTxt } from "@/modules/attendance/rules/kiosk";
import { dayRows } from "@/modules/attendance/rules/punch";
import { IMPORT_KEYS, importPayload, matchRows, nameKey, parseEmployeesCsv, parseEmployeesJson } from "@/modules/attendance/rules/adkanit-import";
import { assertion, registration, softKey } from "./webauthn-soft.ts";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const srv = () => import("@/modules/attendance/server/attendance.server");
const code = () => import("@/modules/attendance/server/code.server");
const attApi = () => import("@/modules/attendance/api");

/** 8.12.2026 08:00 Israel (UTC+2) */
const T0 = new Date("2026-12-08T06:00:00Z");
const plus = (d: Date, s: number) => new Date(d.getTime() + s * 1000);

async function user(id: string, name: string) {
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, name, `${id}@t.test`]);
}

async function plant(name: string, opts: { module?: boolean; phone?: boolean } = {}) {
  const owner = `at-${crypto.randomUUID().slice(0, 8)}`;
  await user(owner, "בעלים");
  asUser(owner);
  const p = must(await api.bootstrap({ plantName: name }));
  const plantId = p.plantId as string;
  if (opts.module !== false) await raw(`insert into plant_modules (plant_id, module_id, enabled) values ($1, 'attendance', true) on conflict do nothing`, [plantId]);
  // the phone's identification is the default; most tests check the code path with it off, the passkey tests turn it on
  if (!opts.phone) await raw(`insert into attendance_settings (plant_id, require_passkey) values ($1, false)`, [plantId]);
  // card = the Adkanit card (positions 3–9), the employee number is another number (the owner: employee 33057 holds card 3057)
  const add = async (label: string, role: "operator" | "manager", roles: string, source: "lumen" | "goldflow", card: number | null) => {
    const id = `at-${crypto.randomUUID().slice(0, 8)}`;
    await user(id, label);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles, punch_source, adkanit_emp_no, adkanit_card_no) values ($1, $2, $3, $4, $5, $6, $7, $8)`, [
      id, plantId, label, role, roles, source, card === null ? null : card + 30000, card,
    ]);
    return id;
  };
  const w1 = await add("עובד א", "operator", "", "goldflow", 3057);
  const w2 = await add("עובד ב", "operator", "", "goldflow", 41);
  const lumen = await add("עובד לומן", "operator", "", "lumen", 77);
  const noNo = await add("עובד בלי מספר", "operator", "", "goldflow", null);
  const admin = await add("מנהלת", "manager", "admin", "goldflow", 900);
  const prod = await add("מנהל ייצור", "manager", "production", "lumen", null);
  const sql = await getSql();
  const ownerM = (await loadMember(owner))!;
  const deviceId = await (await srv()).createDevice(sql, ownerM, "כניסה", "203.0.113.7");
  const { secret } = await (await srv()).deviceSecret(sql, plantId, deviceId);
  return { plantId, owner, w1, w2, lumen, noNo, admin, prod, deviceId, secret, sql };
}

type P = Awaited<ReturnType<typeof plant>>;
const member = async (id: string) => (await loadMember(id))!;
async function linkAt(p: P, at: Date, stepOffset = 0, deviceId = p.deviceId, secret = p.secret) {
  const t = stepOf(at.getTime()) + stepOffset;
  return { k: deviceId, c: (await code()).codeAt(secret, t), t };
}
async function punchAs(p: P, who: string, at: Date, direction: "in" | "out", opts: { stepOffset?: number; ip?: string } = {}) {
  return (await srv()).punch(p.sql, await member(who), { ...(await linkAt(p, at, opts.stepOffset)), direction }, { now: at, ip: opts.ip ?? "198.51.100.9" });
}

/** resolve every open alert of the range by acknowledgement, so an export test checks only the file (the blocking has its own tests) */
async function ackAll(p: P, from: string, to: string) {
  const h = await import("@/modules/attendance/server/hours.server");
  const d = await h.hoursData(p.sql, p.plantId, from, to, T0);
  const owner = await member(p.owner);
  for (const x of [...d.days.flatMap((y) => y.alerts), ...d.plantAlerts]) if (!x.acked && x.kind !== "noCard") await h.ackAlert(p.sql, owner, x.key, "בדיקת קובץ");
}

test("a genuine code inside the window is a punch: server time, device, drift, IP and the Wi-Fi sign; the next button is the opposite", async () => {
  const p = await plant("נוכחות א");
  const s = await srv();
  const first = await s.checkPunch(p.sql, await member(p.w1), await linkAt(p, T0), { now: T0, ip: "" });
  assert.equal(first.ok, true);
  assert.equal(first.ok && first.suggested, "in");
  const r = await punchAs(p, p.w1, plus(T0, 3), "in", { ip: "203.0.113.7" });
  assert.deepEqual(r, { ok: true, direction: "in", at: plus(T0, 3).toISOString(), name: "עובד א" });
  const [e] = (await raw(`select source, device_id, step, drift_s, ip, plant_wifi, to_json(at)#>>'{}' as at, cur_dir from attendance_events where user_id = $1`, [p.w1])) as any[];
  assert.equal(e.source, "qr");
  assert.equal(e.device_id, p.deviceId);
  assert.equal(Number(e.step), stepOf(T0.getTime()));
  assert.equal(e.drift_s, 0);
  assert.equal(e.ip, "203.0.113.7");
  assert.equal(e.plant_wifi, true);
  assert.equal(new Date(e.at).toISOString(), plus(T0, 3).toISOString());
  // not from the plant's address: a sign only, still a punch
  const other = await punchAs(p, p.w2, plus(T0, 5), "in", { ip: "198.51.100.1" });
  assert.equal(other.ok, true);
  const [e2] = (await raw(`select plant_wifi from attendance_events where user_id = $1`, [p.w2])) as any[];
  assert.equal(e2.plant_wifi, false);
  // the next scan suggests out
  const next = await s.checkPunch(p.sql, await member(p.w1), await linkAt(p, plus(T0, 3600)), { now: plus(T0, 3600), ip: "" });
  assert.equal(next.ok && next.suggested, "out");
  assert.equal(next.ok && next.last?.direction, "in");
});

test("expired and future steps are refused (±2 steps accepted); the device's clock is measured from the genuine code", async () => {
  const p = await plant("נוכחות ב");
  const s = await srv();
  const m = await member(p.w1);
  // the XP clock 30 s behind: still accepted, drift -30
  const edge = await s.checkPunch(p.sql, m, await linkAt(p, T0, -2), { now: T0, ip: "" });
  assert.equal(edge.ok, true);
  assert.equal(edge.ok && edge.driftS, -2 * STEP_S);
  const old = await s.punch(p.sql, m, { ...(await linkAt(p, T0, -3)), direction: "in" }, { now: T0, ip: "" });
  assert.deepEqual(old, { ok: false, error: "expired", driftS: -3 * STEP_S });
  const ahead = await s.punch(p.sql, m, { ...(await linkAt(p, T0, 8)), direction: "in" }, { now: T0, ip: "" });
  assert.equal(!ahead.ok && ahead.error, "future");
  const [d] = (await raw(`select last_drift_s from attendance_devices where id = $1`, [p.deviceId])) as any[];
  assert.equal(d.last_drift_s, 8 * STEP_S, "the admin screen shows the XP clock 2 minutes ahead");
  assert.equal(Number(((await raw(`select count(*)::int as n from attendance_events where user_id = $1`, [p.w1])) as any[])[0].n), 0);
});

test("a replayed code is refused for the same worker; another worker may use the same code on the screen", async () => {
  const p = await plant("נוכחות ג");
  const s = await srv();
  const link = await linkAt(p, T0);
  assert.equal((await s.punch(p.sql, await member(p.w1), { ...link, direction: "in" }, { now: T0, ip: "" })).ok, true);
  assert.deepEqual(await s.punch(p.sql, await member(p.w1), { ...link, direction: "out" }, { now: plus(T0, 5), ip: "" }), { ok: false, error: "replay", driftS: 0 });
  assert.equal((await s.punch(p.sql, await member(p.w2), { ...link, direction: "in" }, { now: plus(T0, 6), ip: "" })).ok, true);
});

test("wrong code, unknown / other-plant / revoked device are refused; a new secret revokes the old page", async () => {
  const a = await plant("נוכחות ד");
  const b = await plant("נוכחות ה");
  const s = await srv();
  const m = await member(a.w1);
  const link = await linkAt(a, T0);
  const bad = { ...link, c: link.c === "00000000" ? "11111111" : "00000000" };
  assert.deepEqual(await s.checkPunch(a.sql, m, bad, { now: T0, ip: "" }), { ok: false, error: "badCode" });
  assert.deepEqual(await s.checkPunch(a.sql, m, { ...link, k: "zzzzzzzzzz" }, { now: T0, ip: "" }), { ok: false, error: "unknownKiosk" });
  assert.deepEqual(await s.checkPunch(a.sql, m, { ...link, c: "1234" }, { now: T0, ip: "" }), { ok: false, error: "badLink" });
  const otherPlant = await linkAt(b, T0);
  assert.deepEqual(await s.checkPunch(a.sql, m, otherPlant, { now: T0, ip: "" }), { ok: false, error: "otherPlant" });
  const ownerA = await member(a.owner);
  const fresh = await s.regenerateDevice(a.sql, ownerA, a.deviceId);
  assert.notEqual(fresh, a.deviceId);
  assert.deepEqual(await s.checkPunch(a.sql, m, link, { now: T0, ip: "" }), { ok: false, error: "revoked" });
  const { secret } = await s.deviceSecret(a.sql, a.plantId, fresh);
  assert.notEqual(secret, a.secret);
  assert.equal((await s.checkPunch(a.sql, m, await linkAt(a, T0, 0, fresh, secret), { now: T0, ip: "" })).ok, true);
  // the old secret does not make codes for the new device
  assert.deepEqual(await s.checkPunch(a.sql, m, { ...link, k: fresh }, { now: T0, ip: "" }), { ok: false, error: "badCode" });
  await s.revokeDevice(a.sql, ownerA, fresh);
  assert.deepEqual(await s.checkPunch(a.sql, m, await linkAt(a, T0, 0, fresh, secret), { now: T0, ip: "" }), { ok: false, error: "revoked" });
  await assert.rejects(s.deviceSecret(a.sql, a.plantId, fresh), /בוטל/);
});

test("a worker who punches on Lumen is refused; scans are rate limited", async () => {
  const p = await plant("נוכחות ו");
  const s = await srv();
  assert.deepEqual(await punchAs(p, p.lumen, T0, "in"), { ok: false, error: "lumen", driftS: 0 });
  const m = await member(p.w2);
  for (let i = 0; i < 10; i++) await s.checkPunch(p.sql, m, { k: "x", c: "1", t: 1 }, { now: plus(T0, i), ip: "" });
  assert.deepEqual(await s.checkPunch(p.sql, m, await linkAt(p, plus(T0, 20)), { now: plus(T0, 20), ip: "" }), { ok: false, error: "rate" });
  assert.equal((await s.checkPunch(p.sql, m, await linkAt(p, plus(T0, 90)), { now: plus(T0, 90), ip: "" })).ok, true, "a minute later it works");
});

test("the code contract: the golden vectors (server); kiosk.txt and the kiosk page's config block", async () => {
  const { codeAt, codeMatches } = await code();
  const secret = Buffer.from([...Array(32).keys()]).toString("base64url");
  assert.equal(secret, "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8");
  for (const [unix, step, c] of [[1796745600, 119783040, "61676527"], [1796745614, 119783040, "61676527"], [1796745615, 519000020, "74237817"], [1797000000, 119800000, "47613178"]] as const) {
    assert.equal(stepOf(unix * 1000), step);
    assert.equal(codeAt(secret, step), c);
    assert.ok(codeMatches(secret, step, c));
  }
  assert.equal(punchUrl("https://gold-mes.vercel.app/punch", "k1test0000", 119783040, "61676527"), "https://gold-mes.vercel.app/punch?k=k1test0000&t=119783040&c=61676527");
  const cfg = { id: "k1test0000", secret, url: "https://gold-mes.vercel.app/punch", plant: "אות הזהב Gold" };
  assert.equal(kioskTxt(cfg), "id=k1test0000\r\nsecret=AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8\r\nurl=https://gold-mes.vercel.app/punch\r\nplant=Gold\r\n");
  const html = '<script>\n/*KIOSK_CONFIG*/ var KIOSK = {id:"",secret:"",url:"",plant:""}; /*END*/\nGO();</script>';
  const filled = fillKioskHtml(html, cfg);
  assert.equal(filled, '<script>\n/*KIOSK_CONFIG*/ var KIOSK = {id:"k1test0000",secret:"AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8",url:"https://gold-mes.vercel.app/punch",plant:"Gold"}; /*END*/\nGO();</script>');
  assert.throws(() => fillKioskHtml("<p>no block</p>", cfg));
});

test("adclock.dat from the database is byte-exact for the example: card 3057 (employee 33057), 07/12/26 in 08:58, out 18:26, CRLF after the last line", async () => {
  const p = await plant("נוכחות דוגמה");
  const s = await srv();
  const owner = await member(p.owner);
  assert.equal((await punchAs(p, p.w1, new Date("2026-12-07T06:58:00Z"), "in")).ok, true);
  assert.equal((await punchAs(p, p.w1, new Date("2026-12-07T16:26:00Z"), "out")).ok, true);
  await ackAll(p, "2026-12-07", "2026-12-07");
  const r = await s.exportAdclock(p.sql, owner, { from: "2026-12-07", to: "2026-12-07", again: false }, T0);
  assert.equal(r.file, "0100030570000007-12-260010858B\r\n0100030570000007-12-260011826E\r\n");
  assert.ok([...r.file].every((ch) => ch.charCodeAt(0) < 128) && !r.file.startsWith("\uFEFF"));
  // summer time and midnight UTC, through the shared builder (rules/adkanit.ts)
  await s.addPunch(p.sql, owner, { userId: p.w2, at: "2026-10-24T22:30:00Z", direction: "in", reason: "בדיקת שעון קיץ" }, T0);
  await s.addPunch(p.sql, owner, { userId: p.w2, at: "2026-12-07T23:30:00Z", direction: "out", reason: "חצות UTC" }, T0);
  await ackAll(p, "2026-10-25", "2026-12-08");
  assert.equal((await s.exportAdclock(p.sql, owner, { from: "2026-10-25", to: "2026-10-25", again: false }, T0)).file, "0100000410000025-10-260010130B\r\n");
  assert.equal((await s.exportAdclock(p.sql, owner, { from: "2026-12-08", to: "2026-12-08", again: false }, T0)).file, "0100000410000008-12-260010130E\r\n");
});

test("the card is frozen on the punch: a recycled card does not move old punches", async () => {
  const p = await plant("נוכחות כרטיס");
  const s = await srv();
  const owner = await member(p.owner);
  assert.equal((await punchAs(p, p.w1, new Date("2026-12-07T06:00:00Z"), "in")).ok, true);
  // worker 1 gets card 12; card 3057 goes to worker 2, who punches with it
  await s.setMemberAttendance(p.sql, owner, { userId: p.w1, empNo: 33057, cardNo: 12 });
  await assert.rejects(s.setMemberAttendance(p.sql, owner, { userId: p.w2, empNo: 30041, cardNo: 12 }), /מספר הכרטיס כבר של עובד א/);
  await s.setMemberAttendance(p.sql, owner, { userId: p.w2, empNo: 30041, cardNo: 3057 });
  assert.equal((await punchAs(p, p.w2, new Date("2026-12-07T07:00:00Z"), "in")).ok, true);
  assert.equal((await punchAs(p, p.w1, new Date("2026-12-07T15:00:00Z"), "out")).ok, true);
  await ackAll(p, "2026-12-07", "2026-12-07");
  const r = await s.exportAdclock(p.sql, owner, { from: "2026-12-07", to: "2026-12-07", again: false }, T0);
  assert.equal(r.file, "0100030570000007-12-260010800B\r\n" + "0100030570000007-12-260010900B\r\n" + "0100000120000007-12-260011700E\r\n");
});

test("ייבוא מספרים מעדכנית: only name, EmpNum, CardNum, status and department are kept; matching by number, then by name", async () => {
  // a file with personal details the import must never keep (made-up values)
  const csv = [
    "EmpNum,CardNum,Name,IdNumber,Address,Phone,Department,Status",
    '33057,3057,"כהן משה",000000018,"רחוב הבדיקה 1, עיר",050-0000000,דפוס,פעיל',
    "41041,41,עובד ב,000000026,כתובת,050-0000001,אריזה,1",
    "51000,,עובד ג,000000034,כתובת,050-0000002,אריזה,לא פעיל",
    "61000,610,שם כפול,000000042,כתובת,050-0000003,מחסן,פעיל",
    "bad,1,שורה שבורה,,,,,",
  ].join("\r\n");
  const r = parseEmployeesCsv(csv);
  assert.ok(r.ok);
  assert.equal(r.ok && r.skipped, 1);
  const rows = r.ok ? r.rows : [];
  for (const row of rows) assert.deepEqual(Object.keys(row).sort(), [...IMPORT_KEYS].sort());
  const text = JSON.stringify(rows);
  for (const secret of ["000000018", "050-0000000", "רחוב הבדיקה"]) assert.ok(!text.includes(secret), secret);
  assert.deepEqual(rows[0], { name: "כהן משה", empNo: 33057, cardNo: 3057, status: "פעיל", department: "דפוס" });
  assert.deepEqual(parseEmployeesCsv("Name;Something\r\nא;1"), { ok: false, error: "noColumns" });
  const json = parseEmployeesJson(JSON.stringify([{ empnum: "7", CARDNUM: 8, name: "עובד ז", idNumber: "000000059", address: "x" }]));
  assert.ok(json.ok && Object.keys(json.rows[0]!).sort().join() === [...IMPORT_KEYS].sort().join() && !JSON.stringify(json.rows).includes("000000059"));
  // matching: the EmpNum already set wins; then the name, Hebrew normalised and in any word order; two of a name → the admin picks
  assert.equal(nameKey("משה כהן"), nameKey("כהן  מֹשֶׁה"));
  const members = [
    { userId: "u1", name: "משה כהן", empNo: null, cardNo: null },
    { userId: "u2", name: "מישהו אחר", empNo: 41041, cardNo: null },
    { userId: "u3", name: "שם כפול", empNo: null, cardNo: null },
    { userId: "u4", name: "שם  כפול", empNo: null, cardNo: null },
  ];
  assert.deepEqual(matchRows(rows, members).map((m) => [m.by, m.candidates]), [["name", ["u1"]], ["emp", ["u2"]], ["none", []], ["ambiguous", ["u3", "u4"]]]);
  const body = importPayload([{ userId: "u1", ...rows[0]!, ...({ idNumber: "000000018", phone: "050-0000000" } as object) } as never]);
  assert.deepEqual(Object.keys(body[0]!).sort(), ["userId", ...IMPORT_KEYS].sort());

  // the server function reads only those keys and saves only the numbers; no member is created
  const p = await plant("נוכחות ייבוא");
  const a = await attApi();
  asUser(p.admin);
  const before = ((await raw(`select count(*)::int as n from members where plant_id = $1`, [p.plantId])) as any[])[0].n;
  const saved = must(await a.importAdkanitNumbers({ rows: [{ userId: p.w1, name: "עובד א", empNo: 99001, cardNo: 77, status: "", department: "", idNumber: "000000018", address: "x", phone: "0501234567", email: "w1@x.test" }, { userId: p.lumen, name: "עובד לומן", empNo: 99002, cardNo: 3057, status: "", department: "" }] } as never));
  assert.equal(saved.saved, 2);
  assert.deepEqual(saved.members.filter((x) => x.userId === p.w1 || x.userId === p.lumen).map((x) => [x.userId, x.empNo, x.cardNo]).sort(), [[p.w1, 99001, 77], [p.lumen, 99002, 3057]].sort(), "card 3057 moves within one import");
  assert.equal(((await raw(`select count(*)::int as n from members where plant_id = $1`, [p.plantId])) as any[])[0].n, before);
  assert.deepEqual(
    saved.members.filter((x) => x.userId === p.w1).map((x) => [x.mobile, x.email]),
    [["", ""]],
    "the report's destinations are never imported from Adkanit: a phone / e-mail in the row is ignored",
  );
  asUser(p.w2);
  assert.equal((await a.importAdkanitNumbers({ rows: [] } as never)).ok, false, "a worker cannot import");
});

test("a night shift belongs to the day it started; a day that ends with an in has a missing exit", () => {
  const rows = dayRows([
    { at: new Date("2026-12-07T20:00:00Z"), direction: "in" },
    { at: new Date("2026-12-08T04:00:00Z"), direction: "out" },
    { at: new Date("2026-12-09T06:00:00Z"), direction: "in" },
  ]);
  assert.deepEqual(rows.map((r) => [r.date, r.missingExit]), [["2026-12-07", false], ["2026-12-09", true]]);
});

test("export: only GOLD FLOW workers with a number, sorted by time, corrected values, voided left out, no double export, re-export on request, missing numbers listed", async () => {
  const p = await plant("נוכחות ז");
  const s = await srv();
  const owner = await member(p.owner);
  // 07.12.2026 in 08:58 / out 18:26 for worker 3057 (scanned), worker 41 in 07:00 (scanned) and out by hand
  const day = new Date("2026-12-07T06:58:00Z");
  assert.equal((await punchAs(p, p.w1, day, "in")).ok, true);
  assert.equal((await punchAs(p, p.w2, new Date("2026-12-07T05:00:00Z"), "in")).ok, true);
  assert.equal((await punchAs(p, p.lumen, day, "in")).ok, false);
  assert.equal((await punchAs(p, p.noNo, day, "in")).ok, true);
  // a wrong out at 18:40, fixed to 18:26
  const wrong = await punchAs(p, p.w1, new Date("2026-12-07T16:40:00Z"), "out");
  assert.equal(wrong.ok, true);
  const wrongId = ((await raw(`select id from attendance_events where user_id = $1 and direction = 'out'`, [p.w1])) as any[])[0].id;
  await assert.rejects(s.fixPunch(p.sql, owner, { eventId: wrongId, at: "2026-12-07T16:26:00Z", direction: "out", reason: "" }, T0), /סיבה/);
  await s.fixPunch(p.sql, owner, { eventId: wrongId, at: "2026-12-07T16:26:00Z", direction: "out", reason: "השעון של הטלפון" }, T0);
  await s.addPunch(p.sql, owner, { userId: p.w2, at: "2026-12-07T15:00:00Z", direction: "out", reason: "שכח טלפון" }, T0);
  // a double punch, marked deleted
  assert.equal((await punchAs(p, p.w2, new Date("2026-12-07T05:01:00Z"), "in")).ok, true);
  const dup = ((await raw(`select id from attendance_events where user_id = $1 order by at limit 1 offset 1`, [p.w2])) as any[])[0].id;
  await s.voidPunch(p.sql, owner, { eventId: dup, reason: "כפול" }, T0);
  await assert.rejects(s.addPunch(p.sql, owner, { userId: p.lumen, at: "2026-12-07T15:00:00Z", direction: "out", reason: "x y" }, T0), /לומן/);

  // before the alerts are resolved: the export stops and lists the day (worker without a card: missing exit)
  const stopped = await s.exportAdclock(p.sql, owner, { from: "2026-12-07", to: "2026-12-07", again: false }, T0);
  assert.equal(stopped.lines, 0);
  assert.deepEqual(stopped.blocked.map((b) => [b.name, b.kinds]), [["עובד בלי מספר", ["missingExit"]]], "the network is only a sign: it holds back nothing");
  await ackAll(p, "2026-12-07", "2026-12-07");
  const r = await s.exportAdclock(p.sql, owner, { from: "2026-12-07", to: "2026-12-07", again: false }, T0);
  assert.equal(
    r.file,
    "0100000410000007-12-260010700B\r\n" + "0100030570000007-12-260010858B\r\n" + "0100000410000007-12-260011700E\r\n" + "0100030570000007-12-260011826E\r\n",
  );
  assert.equal(r.lines, 4);
  assert.deepEqual(r.missing.map((x) => [x.name, x.punches]), [["עובד בלי מספר", 1]]);
  // the batch is kept as sent
  assert.equal(await s.exportFile(p.sql, p.plantId, r.id), r.file);
  // the same range again: nothing new (the missing worker still listed)
  await assert.rejects(s.exportAdclock(p.sql, owner, { from: "2026-12-07", to: "2026-12-07", again: false }, T0), /אין מספר כרטיס/);
  // the worker gets a number: only their punch goes out, in a new batch
  await raw(`update members set adkanit_card_no = 512 where user_id = $1`, [p.noNo]);
  const late = await s.exportAdclock(p.sql, owner, { from: "2026-12-07", to: "2026-12-07", again: false }, T0);
  assert.equal(late.file, "0100005120000007-12-260010858B\r\n");
  await assert.rejects(s.exportAdclock(p.sql, owner, { from: "2026-12-07", to: "2026-12-07", again: false }, T0), /אין החתמות חדשות/);
  // explicit re-export: everything in the range, in one new batch
  const again = await s.exportAdclock(p.sql, owner, { from: "2026-12-07", to: "2026-12-07", again: true }, T0);
  assert.equal(again.lines, 5);
  const batches = (await raw(`select count(*)::int as n from attendance_export_items i join attendance_events e on e.id = i.event_id where e.id = $1`, [wrongId])) as any[];
  assert.equal(batches[0].n, 2, "in two batches only because the manager re-exported");
  // the events themselves keep what was received
  const [orig] = (await raw(`select to_json(at)#>>'{}' as at, to_json(cur_at)#>>'{}' as cur_at from attendance_events where id = $1`, [wrongId])) as any[];
  assert.equal(new Date(orig.at).toISOString(), "2026-12-07T16:40:00.000Z");
  assert.equal(new Date(orig.cur_at).toISOString(), "2026-12-07T16:26:00.000Z");
  const log = (await raw(`select kind, reason, by_user from attendance_fixes where plant_id = $1 order by id`, [p.plantId])) as any[];
  assert.deepEqual(log.map((x) => x.kind), ["fix", "add", "void"]);
  assert.ok(log.every((x) => x.by_user === p.owner && x.reason));
  // the screen
  const h = await import("@/modules/attendance/server/hours.server");
  const dv = h.dayView(await h.hoursData(p.sql, p.plantId, "2026-12-07", "2026-12-07", T0), "2026-12-07", "2026-12-08");
  assert.deepEqual(dv.rows.map((w) => w.name).sort(), ["מנהלת", "עובד א", "עובד ב", "עובד בלי מספר"].sort(), "GOLD FLOW workers only");
  assert.equal(dv.rows.find((w) => w.userId === p.w1)!.pairs.length, 1);
  assert.equal(dv.rows.find((w) => w.userId === p.noNo)!.pairs[0]!.out, "");
  assert.ok(dv.punches.find((x) => x.id === dup)!.voided);
});

test("December 2026 (the owner 14.12): the month's export carries every punch, the manual ones of the Lumen import, the daily fill-in and the Adkanit alignment included; none counts as exported before", async () => {
  const p = await plant("נוכחות דצמבר");
  const s = await srv();
  const owner = await member(p.owner);
  const reasons = ["ייבוא חד-פעמי משעון לומן", "השלמה יומית משעון לומן", "השלמה לפי עדכנית (תוקן שם ידנית)", "תיקון לפי עדכנית: כיוון", "שחזור: סומנה כמחוקה בטעות"];
  // one in / out pair a day, 1.12 to 5.12, each day with another reason
  for (const [i, reason] of reasons.entries()) {
    const d = `2026-12-0${i + 1}`;
    await s.addPunch(p.sql, owner, { userId: p.w1, at: `${d}T05:00:00Z`, direction: "in", reason }, T0);
    await s.addPunch(p.sql, owner, { userId: p.w1, at: `${d}T14:00:00Z`, direction: "out", reason }, T0);
  }
  // a row written straight into the table by an import (not through addPunch), with its own created_by
  await raw(
    `insert into attendance_events (id, plant_id, user_id, direction, at, source, created_by, reason, cur_at, cur_dir) values ('lumen-x', $1, $2, 'in', '2026-12-06T05:00:00Z', 'manual', 'lumen-import', 'ייבוא חד-פעמי משעון לומן', '2026-12-06T05:00:00Z', 'in')`,
    [p.plantId, p.w1],
  );
  const before = (await raw(`select count(*)::int as n from attendance_export_items i join attendance_events e on e.id = i.event_id where e.plant_id = $1`, [p.plantId])) as any[];
  assert.equal(before[0].n, 0, "nothing is marked exported before the export");
  await ackAll(p, "2026-12-01", "2026-12-31");
  const r = await s.exportAdclock(p.sql, owner, { from: "2026-12-01", to: "2026-12-31", again: false }, T0);
  assert.equal(r.lines, 11, "10 hand punches + the imported row");
  assert.equal(r.file.split("\r\n").filter(Boolean).length, 11);
  for (const d of ["01-12-26", "02-12-26", "03-12-26", "04-12-26", "05-12-26", "06-12-26"]) assert.ok(r.file.includes(d), d);
});

test("roles: only the owner and the administration manager; an administrator does not fix their own punches; the module off refuses everything", async () => {
  const p = await plant("נוכחות ח");
  const a = await attApi();
  for (const who of [p.w1, p.prod]) {
    asUser(who);
    assert.equal((await a.getHoursDay({ date: "2026-12-07" } as never)).ok, false);
    assert.equal((await a.exportAttendance({ from: "2026-12-07", to: "2026-12-07", again: false } as never)).ok, false);
    assert.equal((await a.createAttendanceDevice({ name: "x", wifiIps: "" } as never)).ok, false);
    assert.equal((await a.attendanceKioskConfig({ id: p.deviceId } as never)).ok, false);
    assert.equal((await a.setMemberAttendance({ userId: p.w2, empNo: "5", cardNo: "5", source: "goldflow" } as never)).ok, false);
  }
  asUser(p.admin);
  assert.equal((await a.getHoursDay({ date: "2026-12-07" } as never)).ok, true);
  const kiosk = must(await a.attendanceKioskConfig({ id: p.deviceId } as never));
  assert.ok(kiosk.txt.includes(`secret=${p.secret}\r\n`) && kiosk.txt.startsWith(`id=${p.deviceId}\r\n`));
  assert.match(kiosk.config.url, /\/punch$/);
  // the number is unique in the plant, 1–7 digits
  const taken = await a.setMemberAttendance({ userId: p.w2, empNo: "", cardNo: "3057", source: "goldflow" } as never);
  assert.equal(taken.ok, false);
  assert.match(!taken.ok ? taken.error : "", /עובד א/);
  assert.equal((await a.setMemberAttendance({ userId: p.w2, empNo: "12345678", cardNo: "", source: "goldflow" } as never)).ok, false);
  const saved = must(await a.setMemberAttendance({ userId: p.lumen, empNo: "", cardNo: "", source: "goldflow" } as never));
  assert.deepEqual(saved.find((x) => x.userId === p.lumen), { userId: p.lumen, empNo: null, cardNo: null, source: "goldflow", mobile: "", email: "", phones: [] });
  // separation of duties: the administrator adds a punch for a worker, not for herself; the owner may
  assert.equal((await a.addAttendancePunch({ userId: p.w1, at: "2026-12-07T05:00:00Z", direction: "in", reason: "שכח טלפון" } as never)).ok, true);
  const self = await a.addAttendancePunch({ userId: p.admin, at: "2026-12-07T05:00:00Z", direction: "in", reason: "שכחתי" } as never);
  assert.equal(self.ok, false);
  assert.match(!self.ok ? self.error : "", /הבעלים/);
  asUser(p.owner);
  assert.equal((await a.addAttendancePunch({ userId: p.admin, at: "2026-12-07T05:00:00Z", direction: "in", reason: "שכחה" } as never)).ok, true);
  // a worker of another plant is not here
  const b = await plant("נוכחות ט");
  asUser(p.owner);
  assert.equal((await a.addAttendancePunch({ userId: b.w1, at: "2026-12-07T05:00:00Z", direction: "in", reason: "x y" } as never)).ok, false);
  assert.equal((await a.attendanceKioskConfig({ id: b.deviceId } as never)).ok, false, "another plant's device");
  // the punch through the server function, on the real clock
  asUser(p.w1);
  const now = Date.now();
  const t = stepOf(now);
  const link = { k: p.deviceId, c: (await code()).codeAt(p.secret, t), t: String(t) };
  const check = must(await a.checkPunchLink(link as never));
  assert.equal(check.ok, true);
  assert.equal(must(await a.punchNow({ ...link, direction: "out" } as never)).ok, true);
  assert.deepEqual(must(await a.punchNow({ ...link, direction: "sideways" } as never)), { ok: false, error: "badLink" });
  // module off: the phone says so, the screens refuse
  const off = await plant("נוכחות י", { module: false });
  asUser(off.w1);
  assert.deepEqual(must(await a.checkPunchLink(link as never)), { ok: false, error: "moduleOff" });
  asUser(off.owner);
  const refused = await a.getHoursDay({ date: "2026-12-07" } as never);
  assert.equal(refused.ok, false);
  assert.match(!refused.ok ? refused.error : "", /לא פעיל/);
});

const RP = { origin: "https://gold-mes.vercel.app", rpID: "gold-mes.vercel.app" };
const keys = () => import("@/modules/attendance/server/passkey.server");

/** enrol a software key on a worker's phone through the one-time link, as the phone would */
async function enrol(p: P, who: string, key = softKey(), opts: { uv?: boolean; now?: Date } = {}) {
  const k = await keys();
  const now = opts.now ?? T0;
  const { token } = await k.createEnrollLink(p.sql, await member(p.owner), who, now);
  const start = await k.enrollOptions(p.sql, await member(who), token, RP, now);
  assert.ok(start.ok, JSON.stringify(start));
  const response = registration(key, { challenge: start.ok ? start.options.challenge : "", ...RP, uv: opts.uv });
  return { key, token, done: await k.enrollFinish(p.sql, await member(who), token, response as never, "Android", RP, now) };
}

/** a full punch with the phone's identification: challenge for this kiosk / step / direction, then the signed answer */
async function phonePunch(p: P, who: string, at: Date, direction: "in" | "out", key: ReturnType<typeof softKey>, opts: { counter: number; uv?: boolean; id?: Buffer; reuse?: unknown } = { counter: 1 }) {
  const s = await srv();
  const link = await linkAt(p, at);
  const ch = await s.punchChallenge(p.sql, await member(who), { ...link, direction }, { now: at, ip: "", rp: RP });
  if (!ch.ok) return { ch, done: null, answer: null };
  const answer = opts.reuse ?? assertion(key, { challenge: ch.options.challenge, ...RP, counter: opts.counter, uv: opts.uv, id: opts.id });
  return { ch, answer, done: await s.punch(p.sql, await member(who), { ...link, direction, assertion: answer as never }, { now: at, ip: "", rp: RP }) };
}

test("phone identification (WebAuthn): enrol through a one-time link, punch with UV; only the public key is kept", async () => {
  const p = await plant("נוכחות טלפון", { phone: true });
  const s = await srv();
  const k = await keys();
  // no phone yet: the worker is told to ask the manager
  assert.deepEqual(await s.checkPunch(p.sql, await member(p.w1), await linkAt(p, T0), { now: T0, ip: "" }), { ok: false, error: "noPasskey", driftS: 0 });
  // the link is for this worker only, single use, 15 minutes
  const { token } = await k.createEnrollLink(p.sql, await member(p.owner), p.w1, T0);
  assert.deepEqual(await k.enrollOptions(p.sql, await member(p.w2), token, RP, T0), { ok: false, error: "enrollOther" });
  assert.deepEqual(await k.enrollOptions(p.sql, await member(p.w1), token, RP, plus(T0, 16 * 60)), { ok: false, error: "enrollExpired" });
  await assert.rejects(k.createEnrollLink(p.sql, await member(p.owner), p.lumen, T0), /לומן/);
  // a registration without user verification is refused
  const noUv = await enrol(p, p.w1, softKey(), { uv: false });
  assert.deepEqual(noUv.done, { ok: false, error: "passkeyFailed" });
  const { key, token: used, done } = await enrol(p, p.w1);
  assert.deepEqual(done, { ok: true });
  assert.deepEqual(await k.enrollOptions(p.sql, await member(p.w1), used, RP, T0), { ok: false, error: "enrollUsed" });
  const [row] = (await raw(`select id, public_key, counter, label from attendance_passkeys where user_id = $1`, [p.w1])) as any[];
  assert.equal(row.id, key.id.toString("base64url"));
  assert.equal(row.label, "Android");
  assert.ok(Buffer.from(row.public_key, "base64url").length < 100, "a COSE public key, nothing else");
  // the punch: the check asks for the phone, the answer is verified
  const check = await s.checkPunch(p.sql, await member(p.w1), await linkAt(p, T0), { now: T0, ip: "" });
  assert.equal(check.ok && check.needsPhone, true);
  const ok = await phonePunch(p, p.w1, T0, "in", key, { counter: 5 });
  assert.equal(ok.done?.ok, true);
  const [e] = (await raw(`select passkey_id from attendance_events where user_id = $1`, [p.w1])) as any[];
  assert.equal(e.passkey_id, row.id);
  // without an answer the punch is refused
  const bare = await s.punch(p.sql, await member(p.w1), { ...(await linkAt(p, plus(T0, 60))), direction: "out" }, { now: plus(T0, 60), ip: "", rp: RP });
  assert.deepEqual(bare, { ok: false, error: "passkeyFailed" });
});

test("phone identification refuses: no UV, another worker's or a revoked phone, a replayed challenge, a counter that goes back, a challenge for another direction", async () => {
  const p = await plant("נוכחות טלפון ב", { phone: true });
  const k = await keys();
  const { key } = await enrol(p, p.w1);
  const { key: key2 } = await enrol(p, p.w2);
  assert.deepEqual((await phonePunch(p, p.w1, T0, "in", key, { counter: 3, uv: false })).done, { ok: false, error: "passkeyFailed" });
  // worker 1 answers with worker 2's phone
  assert.deepEqual((await phonePunch(p, p.w1, plus(T0, 15), "in", key2, { counter: 3 })).done, { ok: false, error: "passkeyFailed" });
  const first = await phonePunch(p, p.w1, plus(T0, 30), "in", key, { counter: 10 });
  assert.equal(first.done?.ok, true);
  // the same signed answer again (a new code, the old challenge): refused
  const again = await phonePunch(p, p.w1, plus(T0, 60), "out", key, { counter: 11, reuse: first.answer });
  assert.equal(again.done?.ok, false);
  // a counter lower than the last one: a cloned key
  assert.deepEqual((await phonePunch(p, p.w1, plus(T0, 90), "out", key, { counter: 4 })).done, { ok: false, error: "passkeyFailed" });
  // the challenge is bound to in / out: asked for "out", answered and sent as "in"
  const s = await srv();
  const link = await linkAt(p, plus(T0, 120));
  const ch = await s.punchChallenge(p.sql, await member(p.w1), { ...link, direction: "out" }, { now: plus(T0, 120), ip: "", rp: RP });
  assert.ok(ch.ok);
  const ans = assertion(key, { challenge: ch.ok ? ch.options.challenge : "", ...RP, counter: 20 });
  assert.deepEqual(await s.punch(p.sql, await member(p.w1), { ...link, direction: "in", assertion: ans as never }, { now: plus(T0, 120), ip: "", rp: RP }), { ok: false, error: "passkeyChallenge" });
  // revoked: refused, and the worker is back to "ask the manager"
  const owner = await member(p.owner);
  await k.revokePhone(p.sql, owner, key.id.toString("base64url"));
  assert.equal((await phonePunch(p, p.w1, plus(T0, 150), "out", key, { counter: 30 })).ch.ok, false);
  // two phones at most
  await enrol(p, p.w2);
  await assert.rejects(k.createEnrollLink(p.sql, owner, p.w2, T0), /שני טלפונים/);
  // the plant switch: off = the code alone is enough again
  await k.setRequirePasskey(p.sql, owner, false);
  assert.equal((await punchAs(p, p.w1, plus(T0, 200), "out")).ok, true);
});

test("the rate limit counts scans and punches, not the re-checks of one punch: five full punches a minute pass", async () => {
  const p = await plant("נוכחות קצב");
  const s = await srv();
  const m = await member(p.w1);
  // five scans + punches within 48 s, each on its own code (the next step, inside the window)
  for (let i = 0; i < 5; i++) {
    const at = plus(T0, i * 12);
    const off = i === 0 ? 0 : 1;
    assert.equal((await s.checkPunch(p.sql, m, await linkAt(p, at, off), { now: at, ip: "" })).ok, true, `scan ${i}`);
    assert.equal((await punchAs(p, p.w1, at, i % 2 ? "out" : "in", { stepOffset: off })).ok, true, `punch ${i}`);
  }
  // the next scan in the same minute is the 11th row: too many
  assert.deepEqual(await s.checkPunch(p.sql, m, await linkAt(p, plus(T0, 50), 1), { now: plus(T0, 50), ip: "" }), { ok: false, error: "rate" });
});

test("plant scope: another plant's enrol link, punch, clock and export are never reached", async () => {
  const a = await plant("נוכחות מפעל א", { phone: true });
  const b = await plant("נוכחות מפעל ב", { phone: true });
  const k = await keys();
  const s = await srv();
  // plant A's link opened by a worker of plant B: not a link there
  const { token } = await k.createEnrollLink(a.sql, await member(a.owner), a.w1, T0);
  assert.deepEqual(await k.enrollOptions(b.sql, await member(b.w1), token, RP, T0), { ok: false, error: "enrollBad" });
  // plant A's owner cannot fix, mark deleted or regenerate plant B's rows
  await s.addPunch(b.sql, await member(b.owner), { userId: b.w1, at: "2026-12-07T05:00:00Z", direction: "in", reason: "בדיקה" }, T0);
  const [e] = (await raw(`select id from attendance_events where plant_id = $1`, [b.plantId])) as any[];
  const ownerA = await member(a.owner);
  await assert.rejects(s.fixPunch(a.sql, ownerA, { eventId: e.id, at: "2026-12-07T06:00:00Z", direction: "in", reason: "ניסיון" }, T0), /לא נמצאה/);
  await assert.rejects(s.voidPunch(a.sql, ownerA, { eventId: e.id, reason: "ניסיון" }, T0), /לא נמצאה/);
  await assert.rejects(s.regenerateDevice(a.sql, ownerA, b.deviceId), /לא נמצא/);
  await assert.rejects(s.exportFile(a.sql, a.plantId, "nope"), /לא נמצא/);
  const [row] = (await raw(`select revoked_at, cur_at, voided_at from attendance_events e join attendance_devices d on d.plant_id = e.plant_id where e.id = $1 and d.id = $2`, [e.id, b.deviceId])) as any[];
  assert.equal(row.revoked_at, null);
  assert.equal(row.voided_at, null);
  // plant B's clock scanned by plant A's worker: refused before anything is written for it
  assert.deepEqual(await s.checkPunch(a.sql, await member(a.w1), await linkAt(b, T0), { now: T0, ip: "" }), { ok: false, error: "otherPlant" });
  const [dev] = (await raw(`select last_scan_at from attendance_devices where id = $1`, [b.deviceId])) as any[];
  assert.equal(dev.last_scan_at, null);
});

test("own punches (the owner 15.12.2026, the office worker): the owner's grant attendance.selfFix lets an administrator correct her own; only the owner gives it", async () => {
  const p = await plant("נוכחות תיקון עצמי");
  const a = await attApi();
  const mods = await import("@/modules/api");
  const mine = { userId: p.admin, at: "2026-12-07T05:00:00Z", direction: "in", reason: "שכחתי להחתים" };
  // without the grant: refused, and the message says who can open it
  asUser(p.admin);
  const before = await a.addAttendancePunch(mine as never);
  assert.equal(before.ok, false);
  assert.match(!before.ok ? before.error : "", /תיקון ההחתמות של עצמו/);
  // she cannot give it to herself, and does not see it on the worker card
  const selfGrant = await mods.setMemberGrant({ userId: p.admin, grantId: "attendance.selfFix", on: true } as never);
  assert.equal(selfGrant.ok, false);
  assert.match(!selfGrant.ok ? selfGrant.error : "", /רק הבעלים/);
  // the owner gives it
  asUser(p.owner);
  assert.equal((await mods.setMemberGrant({ userId: p.admin, grantId: "attendance.selfFix", on: true } as never)).ok, true);
  asUser(p.admin);
  const id = must(await a.addAttendancePunch(mine as never));
  assert.equal(must(await a.fixAttendancePunch({ eventId: id, at: "2026-12-07T05:10:00Z", direction: "in", reason: "השעה הנכונה" } as never)), true);
  const log = (await raw(`select kind as action, by_user from attendance_fixes where event_id = $1 order by id`, [id])) as { action: string; by_user: string }[];
  assert.deepEqual(log.map((r) => [r.action, r.by_user]), [["add", p.admin], ["fix", p.admin]], "every own correction is in the log with who did it");
  // the grant gives nothing else: a production manager with it still cannot open the hours screen
  asUser(p.owner);
  assert.equal((await mods.setMemberGrant({ userId: p.prod, grantId: "attendance.selfFix", on: true } as never)).ok, true);
  asUser(p.prod);
  assert.equal((await a.getHoursDay({ date: "2026-12-07" } as never)).ok, false);
  // the owner takes it back: refused again
  asUser(p.owner);
  assert.equal((await mods.setMemberGrant({ userId: p.admin, grantId: "attendance.selfFix", on: false } as never)).ok, true);
  asUser(p.admin);
  assert.equal((await a.voidAttendancePunch({ eventId: id, reason: "כפול" } as never)).ok, false);
});
