// תיאום עם הלקוח (בעלים 10.11): הודעה עם קישור, הלקוח מאשר או משנה, והתשובה נכנסת לתכנון ולאישור שלו.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { addDaysYmd, israelInstant, israelYmd } from "@/lib/mes/rules/dates";
import { applyConfirmation, confirmMail, confirmMessage } from "@/lib/mes/rules/stop-confirm";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const TOMORROW = addDaysYmd(israelYmd(), 1);
const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

test("the message says what is ready, when, and asks for arrival, address, contact, phone and hours", () => {
  const text = confirmMessage({ label: "פקע 190766", day: "2026-11-12", around: "09:40", url: "https://x/c/abc" });
  assert.match(text, /פקע 190766/);
  assert.match(text, /יום חמישי 12\.11, בסביבות 09:40/);
  assert.match(text, /הכתובת, איש הקשר, הטלפון ובין אילו שעות/);
  assert.ok(text.includes("https://x/c/abc"));
  assert.match(confirmMail(["user54@example.com"], { label: "פקע 1", day: "2026-11-12", around: "", url: "u" }), /^mailto:a@x\.co\.il\?subject=/);
});

test("what an answer does to a stop", () => {
  const cur = { address: "הרצל 1, נתניה", hours: "א׳–ה׳ 7:00–14:00" };
  assert.deepEqual(applyConfirmation(null, cur), { ...cur, warning: "", declined: false }, "nothing sent: nothing to say");
  assert.equal(applyConfirmation({ answer: "", address: "", contact: "", phone: "", fromMinute: null, toMinute: null, note: "" }, cur).warning, "הלקוח עוד לא אישר");
  const ok = applyConfirmation({ answer: "confirm", address: "", contact: "דנה", phone: "050", fromMinute: 480, toMinute: 720, note: "" }, cur);
  assert.deepEqual(ok, { address: cur.address, hours: "8:00–12:00", warning: "", declined: false });
  const moved = applyConfirmation({ answer: "change", address: "ויצמן 5, חולון", contact: "", phone: "", fromMinute: 600, toMinute: 660, note: "רק מהשער האחורי" }, cur);
  assert.equal(moved.address, "ויצמן 5, חולון");
  assert.equal(moved.warning, "הלקוח ביקש שינוי (כתובת, שעות): רק מהשער האחורי");
  assert.equal(applyConfirmation({ answer: "decline", address: "", contact: "", phone: "", fromMinute: null, toMinute: null, note: "סגור לחג" }, cur).declined, true);
});

async function plant() {
  const uid = `cf-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל תיאום", `${uid}@x.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל תיאום" }));
  return ((await raw(`select plant_id from members where user_id = $1`, [uid]))[0] as any).plant_id as string;
}

async function plannedJob(deviceId: string) {
  const jobNo = String(730000 + Math.floor(Math.random() * 60000));
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח תיאום", itemCode: `CF-${jobNo}`, description: "קופסה", qty: 100, dueDate: TOMORROW } as never));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty: 100, gross: 100 } as never));
  must(await api.saveRoute({ woId, centers: ["pack", "ship"] } as never));
  must(await api.releaseWork([woId] as never));
  await raw(`update orders set due_date = $2::date, spec = $3 where id = $1`, [orderId, TOMORROW, JSON.stringify({ shipAddress: "הרצל 1", shipToCity: "נתניה", shipHours: "7:00–14:00", shipToContact: "יוסי", shipToPhone: "050-1111111" })]);
  must(await api.planJob({ day: TOMORROW, orderId, deviceId } as never));
  return { orderId, jobNo };
}

function google() {
  const real = globalThis.fetch;
  const sent: any[] = [];
  const geocoded: string[] = [];
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const reply = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    if (u.includes("oauth2")) return reply({ access_token: "t", expires_in: 3600 });
    if (u.includes("geocode")) {
      geocoded.push(decodeURIComponent(u.split("/address/")[1]!.split("?")[0]!));
      return reply({ results: [{ location: { latitude: 32.3 + geocoded.length / 100, longitude: 34.86 }, granularity: "ROOFTOP" }] });
    }
    sent.push(JSON.parse(String(init?.body)));
    return reply({ routes: [{ visits: [{ shipmentLabel: "0", startTime: `${TOMORROW}T07:00:00Z` }] }] });
  }) as typeof fetch;
  process.env.GOOGLE_ROUTE_KEY_JSON = JSON.stringify({ client_email: "sa@x", project_id: "p", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) });
  return { sent, geocoded, done: () => ((globalThis.fetch = real), delete process.env.GOOGLE_ROUTE_KEY_JSON) };
}

test("a planned job: the link shows the order's details; until the customer answers the plan warns; a changed time and address go into the computation; approval needs a new computation", async () => {
  await plant();
  must(await api.addDriverDevice({ name: "משאית תיאום" } as never));
  must(await api.saveTruckSettings({ depot: "32.32, 34.88", startMinute: 0, endMinute: 1439, unloadMinutes: 20, extraNoteMinutes: 5 } as never));
  const deviceId = must(await api.dayPlanView({ day: TOMORROW } as never)).devices[0]!.id;
  const job = await plannedJob(deviceId);
  const { token, defaults } = must(await api.createStopConfirm({ kind: "order", id: job.orderId, day: TOMORROW, via: "whatsapp" } as never));
  assert.equal(defaults.contact, "יוסי");
  assert.equal(defaults.phone, "050-1111111");
  assert.equal(defaults.fromMinute, 420);
  const view = must(await api.stopConfirmView({ token } as never))!;
  assert.equal(view.customer, "לקוח תיאום");
  assert.equal(view.address, "הרצל 1, נתניה");
  assert.equal(JSON.stringify(view).includes("price"), false);

  const g = google();
  try {
    must(await api.computeDayPlan({ day: TOMORROW, deviceId } as never));
    let stop = must(await api.dayPlanView({ day: TOMORROW } as never)).plans[0]!.stops[0]!;
    assert.ok(stop.warnings.includes("הלקוח עוד לא אישר"));
    must(await api.approveDayPlan({ day: TOMORROW, deviceId } as never));

    const bad = await api.answerStopConfirm({ token, answer: "change", fromMinute: 700, toMinute: 600 } as never);
    assert.ok(!bad.ok, "the end comes after the start");
    must(await api.answerStopConfirm({ token, answer: "change", address: "ויצמן 5, חולון", contact: "רינה", phone: "052-2222222", fromMinute: 600, toMinute: 660, note: "רק מהשער האחורי" } as never));
    let day = must(await api.dayPlanView({ day: TOMORROW } as never));
    assert.equal(day.plans[0]!.stale, true, "an answer needs a new computation");
    assert.equal(day.plans[0]!.status, "draft");
    assert.equal(day.confirms[0]!.answer, "change");
    assert.ok(((await raw(`select count(*)::int as n from tasks where title like 'לקוח ביקש שינוי באספקה%'`))[0] as any).n >= 1);

    must(await api.computeDayPlan({ day: TOMORROW, deviceId } as never));
    day = must(await api.dayPlanView({ day: TOMORROW } as never));
    stop = day.plans[0]!.stops[0]!;
    assert.equal(stop.address, "ויצמן 5, חולון");
    assert.equal(stop.hours, "10:00–11:00");
    assert.equal(stop.contact, "רינה");
    assert.ok(stop.warnings.some((w) => w.startsWith("הלקוח ביקש שינוי")));
    assert.ok(g.geocoded.includes("ויצמן 5, חולון"), "the new address is looked up");
    const tw = g.sent.at(-1).model.shipments[0].deliveries[0].timeWindows[0];
    // 10:00 עד 11:00 בישראל, ומי שמגיע צריך לסיים לפרוק עד 11:00
    assert.equal(tw.startTime, israelInstant(TOMORROW, 600).toISOString());
    assert.equal(tw.endTime, israelInstant(TOMORROW, 640).toISOString());
  } finally {
    g.done();
  }
});

test("'not this day' takes the stop off the route with the reason; a new link keeps the answer; an expired link shows nothing", async () => {
  const plantId = await plant();
  must(await api.addDriverDevice({ name: "משאית סירוב" } as never));
  must(await api.saveTruckSettings({ depot: "32.32, 34.88", startMinute: 0, endMinute: 1439, unloadMinutes: 20, extraNoteMinutes: 5 } as never));
  const deviceId = must(await api.dayPlanView({ day: TOMORROW } as never)).devices[0]!.id;
  const job = await plannedJob(deviceId);
  const first = must(await api.createStopConfirm({ kind: "order", id: job.orderId, day: TOMORROW, via: "mail" } as never)).token;
  must(await api.answerStopConfirm({ token: first, answer: "decline", note: "סגור לחג" } as never));
  const second = must(await api.createStopConfirm({ kind: "order", id: job.orderId, day: TOMORROW, via: "whatsapp" } as never)).token;
  assert.equal(must(await api.stopConfirmView({ token: first } as never)), null, "the old link is cancelled");
  assert.equal(must(await api.stopConfirmView({ token: second } as never))!.answer, "decline", "the answer stays");
  const g = google();
  try {
    must(await api.computeDayPlan({ day: TOMORROW, deviceId } as never));
  } finally {
    g.done();
  }
  const stop = must(await api.dayPlanView({ day: TOMORROW } as never)).plans[0]!.stops[0]!;
  assert.ok(stop.blocked);
  assert.ok(stop.warnings.includes("הלקוח ביקש לא להגיע ביום הזה: סגור לחג"));
  assert.equal(g.sent.length, 0, "nothing to send to Google");
  await raw(`update stop_confirmations set expires_at = now() - interval '1 minute' where plant_id = $1`, [plantId]);
  assert.equal(must(await api.stopConfirmView({ token: second } as never)), null);
  assert.ok(!(await api.answerStopConfirm({ token: second, answer: "confirm", fromMinute: 400, toMinute: 500 } as never)).ok);
  assert.ok(!(await api.createStopConfirm({ kind: "order", id: job.orderId, day: addDaysYmd(israelYmd(), -1), via: "mail" } as never)).ok, "not for a day that passed");
});
