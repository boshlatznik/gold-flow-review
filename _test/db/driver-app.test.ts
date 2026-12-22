// אפליקציית הנהג מול השרת (בעלים 4.11: "תבנה אם צריך נתקן"): חיבור טלפון, תעודה בלי מחירים, חתימה שסוגרת, ביטול קבלה, נקודות מיקום.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPallet } from "@/lib/mes/pallet-api";
import { handleDriverApp } from "@/lib/mes/driver-app.server";
import { splitTrips, wazeLink } from "@/lib/mes/rules/truck-trips";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

async function plant() {
  const uid = `dr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל משלוחים", `${uid}@x.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל נהג" }));
}

let seq = 0;
/** מספר פקע לבדיקה: אקראי כמו קודם, אבל לא אחד שהקובץ כבר לקח — שני מספרים אקראיים זהים באותו מפעל נדחו ("מספר הפקע כבר קיים במפעל", CI 25.11).
 *  לא מונה רץ: המערכת עצמה פותחת פקע במספר הבא אחרי הגבוה, ומונה רץ היה נופל עליו */
const usedJobNos = new Set<string>();
function freshJobNo(base: number, range: number): string {
  let no: string;
  do no = String(base + Math.floor(Math.random() * range) + ++seq);
  while (usedJobNos.has(no));
  usedJobNos.add(no);
  return no;
}
async function issuedNote(item: string, qty = 100) {
  const jobNo = freshJobNo(410000, 60000);
  const { id: orderId } = must(await api.createOrder({ jobNo, orderNo: `PO-${jobNo}`, customer: "לקוח נהג", itemCode: item, description: `קופסה ${item}`, qty, gross: qty, dueDate: "2026-12-01" }));
  const { id: woId } = must(await api.advanceOrder({ orderId, qty, gross: qty }));
  must(await api.saveRoute({ woId, centers: ["pack"] }));
  must(await api.releaseWork([woId]));
  const plantId = ((await raw(`select plant_id from work_orders where id = $1`, [woId]))[0] as any).plant_id as string;
  must(await api.startSetup({ woId, machineId: `${plantId}-pack` }));
  must(await api.startRun(woId));
  must(await createPallet({ woId, qty, print: false } as never));
  const id = must(await api.createDelivery({ lines: [{ orderId, qty }] } as never)).id;
  must(await api.issueDelivery({ id } as never));
  return { id, orderId, woId, code: must(await api.getDelivery(id)).signCode };
}

const call = async (action: string, body: object = {}, token = "") =>
  handleDriverApp(new Request(`http://x/api/driver/${action}`, { method: "POST", headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) }), action);

async function pairedPhone(name = "משאית 1") {
  const { pairCode } = must(await api.addDriverDevice({ name } as never));
  const res = await call("pair", { code: pairCode });
  assert.equal(res.status, 200);
  const { token } = (await res.json()) as { token: string };
  assert.match(token, /^ndr_[0-9a-f]{48}$/);
  return token;
}

const PNG = "iVBORw0KGgo=";
const signBody = (query: string, at: string, signer = "ישראל ישראלי") => ({ query, signer, png: PNG, at, lat: 32.33, lng: 34.85, accuracy: 12, method: "qr" });

test("pairing: the code works once and expires; a wrong or used code gets nothing; a cut-off phone stops at once", async () => {
  await plant();
  const { pairCode } = must(await api.addDriverDevice({ name: "משאית 1" } as never));
  assert.equal((await call("pair", { code: "AAAAAA" })).status, 400);
  const token = ((await (await call("pair", { code: pairCode })).json()) as { token: string }).token;
  assert.equal((await call("pair", { code: pairCode })).status, 400);
  assert.equal((await call("hello", {}, token)).status, 200);
  assert.equal((await call("hello", {}, "ndr_" + "0".repeat(48))).status, 401);
  assert.equal((await call("hello")).status, 401);
  const expired = must(await api.addDriverDevice({ name: "משאית 2" } as never));
  await raw(`update driver_devices set pair_expires = now() - interval '1 minute' where pair_code = $1`, [expired.pairCode]);
  assert.equal((await call("pair", { code: expired.pairCode })).status, 400);
  const id = must(await api.trucksView()).find((t) => t.name === "משאית 1")!.id;
  must(await api.revokeDriverDevice({ id } as never));
  assert.equal((await call("hello", {}, token)).status, 401);
});

test("office code (owner 19.11: the app asks for it, the office had nowhere to see it): a waiting truck gets a fresh code, it shows in the list, pairs once; a replacement phone takes over", async () => {
  await plant();
  const first = must(await api.addDriverDevice({ name: "תם" } as never));
  await raw(`update driver_devices set pair_expires = now() - interval '1 minute' where pair_code = $1`, [first.pairCode]);
  let truck = must(await api.trucksView()).find((t) => t.name === "תם")!;
  assert.equal(truck.pairCode, "", "an expired code is not shown");
  assert.equal(truck.paired, false);
  const { pairCode } = must(await api.newPairCode({ deviceId: truck.id } as never));
  assert.match(pairCode, /^[0-9]{6}$/);
  truck = must(await api.trucksView()).find((t) => t.name === "תם")!;
  assert.equal(truck.pairCode, pairCode);
  assert.ok(Date.parse(truck.pairExpires) > Date.now() + 25 * 60_000, "valid about 30 minutes");
  const token = ((await (await call("pair", { code: pairCode })).json()) as { token: string }).token;
  assert.equal((await call("hello", {}, token)).status, 200);
  truck = must(await api.trucksView()).find((t) => t.name === "תם")!;
  assert.equal(truck.pairCode, "", "used once");
  assert.equal(truck.paired, true);
  // טלפון חלופי: הקוד מוצג גם למשאית מחוברת; הישן עובד עד שהחדש מתחבר
  const again = must(await api.newPairCode({ deviceId: truck.id } as never)).pairCode;
  assert.equal(must(await api.trucksView()).find((t) => t.name === "תם")!.pairCode, again);
  assert.equal((await call("hello", {}, token)).status, 200);
  const token2 = ((await (await call("pair", { code: again })).json()) as { token: string }).token;
  assert.equal((await call("hello", {}, token2)).status, 200);
  assert.equal((await call("hello", {}, token)).status, 401);
  // משאית שנותקה או של מפעל אחר: אין קוד
  must(await api.revokeDriverDevice({ id: truck.id } as never));
  const r = await api.newPairCode({ deviceId: truck.id } as never);
  assert.equal(r.ok, false);
});

test("app version (owner 22.11): hello with beat stores the phone's version for the truck card; an old phone sends none; junk is ignored", async () => {
  await plant();
  const token = await pairedPhone("משאית גרסה");
  const ver = async () => must(await api.trucksView()).find((t) => t.name === "משאית גרסה")!.appVersion;
  assert.equal(await ver(), "", "before any report");
  assert.equal((await call("hello", { beat: true }, token)).status, 200);
  assert.equal(await ver(), "", "1.0.16 sends no version");
  assert.equal((await call("hello", { beat: true, version: "1.0.17" }, token)).status, 200);
  assert.equal(await ver(), "1.0.17");
  await call("hello", { beat: true }, token);
  assert.equal(await ver(), "1.0.17", "a beat without a version keeps the last one");
  await call("hello", { beat: true, version: "<b>x</b>" }, token);
  assert.equal(await ver(), "1.0.17", "junk is ignored");
});

test("the note by scan or by number, without prices, and only inside the phone's plant", async () => {
  await plant();
  const n = await issuedNote("DRV-NOTE");
  const token = await pairedPhone();
  const res = (await (await call("note", { query: `https://gold-mes.vercel.app/n/${n.code}` }, token)).json()) as any;
  assert.equal(res.customer, "לקוח נהג");
  assert.equal(res.lines[0].qty, 100);
  assert.doesNotMatch(JSON.stringify(res), /price|מחיר/i);
  const number = (await raw(`select doc_no from deliveries where id = $1`, [n.id]))[0] as any;
  assert.equal(((await (await call("note", { query: number.doc_no.split("/")[1] }, token)).json()) as any).id, n.id);
  assert.equal((await call("note", { query: "K7M2QXPA9TRB" }, token)).status, 404);
  await plant();
  const other = await pairedPhone("משאית אחרת");
  assert.equal((await call("note", { query: n.code }, other)).status, 404);
});

test("a signature closes the note the same way as the office, keeps who, when and where, and sending it again changes nothing", async () => {
  await plant();
  const n = await issuedNote("DRV-SIGN");
  const token = await pairedPhone();
  const at = new Date().toISOString();
  const first = (await (await call("sign", signBody(n.code, at), token)).json()) as any;
  assert.equal(first.ok, true);
  const doc = must(await api.getDelivery(n.id));
  assert.equal(doc.status, "shipped");
  assert.equal(doc.podPhone?.signer, "ישראל ישראלי");
  assert.equal(doc.podPhone?.lat, 32.33);
  assert.equal(doc.podMime, "image/png");
  const closed = ((await raw(`select pod_closed_wos from deliveries where id = $1`, [n.id]))[0] as any).pod_closed_wos as string[];
  assert.ok(closed.length > 0, "the signature closed a job");
  assert.equal(((await raw(`select status from work_orders where id = $1`, [closed[0]]))[0] as any).status, "done");
  assert.equal(((await (await call("sign", signBody(n.code, at), token)).json()) as any).again, true);
  const events = await raw(`select count(*)::int as n from delivery_events where delivery_id = $1 and action = 'ship'`, [n.id]);
  assert.equal((events[0] as any).n, 1);
  // חתימה אחרת על תעודה שכבר נחתמה: לא נקלטת, ונשארת ביומן
  const other = (await (await call("sign", signBody(n.code, at, "מישהו אחר"), token)).json()) as any;
  assert.deepEqual([other.ok, other.reason], [false, "already"]);
  assert.equal(must(await api.getDelivery(n.id)).podPhone?.signer, "ישראל ישראלי");
});

test("a signature with no location still closes; a cancelled note does not", async () => {
  await plant();
  const a = await issuedNote("DRV-NOLOC");
  const token = await pairedPhone();
  const noPlace = { ...signBody(a.code, new Date().toISOString()), lat: null, lng: null, accuracy: null };
  assert.equal(((await (await call("sign", noPlace, token)).json()) as any).ok, true);
  assert.equal(must(await api.getDelivery(a.id)).podPhone?.lat, null);
  const b = await issuedNote("DRV-CANCEL");
  must(await api.cancelDelivery({ id: b.id, reason: "בדיקה" } as never));
  const res = (await (await call("sign", signBody(b.code, new Date().toISOString()), token)).json()) as any;
  assert.deepEqual([res.ok, res.reason], [false, "cancelled"]);
});

test("ביטול קבלה: the note is back to issued, the job it closed is open again, the note can be signed again, and the log says who and why", async () => {
  await plant();
  const n = await issuedNote("DRV-UNDO");
  const token = await pairedPhone();
  assert.equal(((await (await call("sign", signBody(n.code, new Date().toISOString()), token)).json()) as any).ok, true);
  const closed = ((await raw(`select pod_closed_wos from deliveries where id = $1`, [n.id]))[0] as any).pod_closed_wos as string[];
  assert.ok(closed.length > 0);
  const undo = await api.undoSignature({ id: n.id, reason: "" } as never);
  assert.equal(undo.ok, false);
  assert.equal(must(await api.undoSignature({ id: n.id, reason: "נחתם בטעות" } as never)).reopened, 1);
  const doc = must(await api.getDelivery(n.id));
  assert.equal(doc.status, "issued");
  assert.equal(doc.podPhone, null);
  assert.equal(doc.podName, "");
  assert.equal(((await raw(`select status from work_orders where id = $1`, [closed[0]]))[0] as any).status, "released");
  assert.equal(((await (await call("sign", signBody(n.code, new Date().toISOString()), token)).json()) as any).ok, true);
  const log = await raw(`select detail from delivery_events where delivery_id = $1 and detail like 'ביטול קבלה%'`, [n.id]);
  assert.match((log[0] as any).detail, /נחתם בטעות/);
});

test("לא נמסר: the note stays open, the reason is in its log, the office gets one task, and sending it again adds nothing", async () => {
  await plant();
  const n = await issuedNote("DRV-MISSED");
  const token = await pairedPhone();
  const at = new Date().toISOString();
  const body = { query: n.code, reason: "המקום סגור", at, lat: 32.1, lng: 34.8 };
  assert.equal((await call("missed", { ...body, reason: "סיבה אחרת" }, token)).status, 400);
  assert.equal(((await (await call("missed", body, token)).json()) as any).ok, true);
  assert.equal(((await (await call("missed", body, token)).json()) as any).ok, true);
  assert.equal(must(await api.getDelivery(n.id)).status, "issued");
  const log = await raw(`select detail from delivery_events where delivery_id = $1 and detail like 'לא נמסר%'`, [n.id]);
  assert.equal(log.length, 1);
  assert.match((log[0] as any).detail, /המקום סגור/);
  const plantId = ((await raw(`select plant_id from deliveries where id = $1`, [n.id]))[0] as any).plant_id;
  const tasks = await raw(`select title, description from tasks where plant_id = $1 and title like 'לא נמסר%'`, [plantId]);
  assert.equal(tasks.length, 1);
  assert.match((tasks[0] as any).description, /המקום סגור/);
  // אחר כך אפשר לחתום כרגיל
  assert.equal(((await (await call("sign", signBody(n.code, new Date().toISOString()), token)).json()) as any).ok, true);
});

test("location points: a point sent twice is kept once, bad points are dropped, and the screen shows km, time and the last place", async () => {
  await plant();
  const token = await pairedPhone();
  // "today" is the day in Israel: in its first 10 minutes, points of the last 10 minutes would be yesterday's (red at 00:0x, CI 24.11).
  // Then the points start at midnight instead, up to 10 minutes ahead, which the server still takes (at most 10 minutes in the future)
  const { israelInstant, israelYmd } = await import("@/lib/mes/rules/dates");
  const sinceMidnight = Date.now() - israelInstant(israelYmd(), 0).getTime();
  const now = Date.now() + Math.max(0, 10 * 60_000 - sinceMidnight);
  const point = (minAgo: number, lat: number) => ({ at: new Date(now - minAgo * 60_000).toISOString(), lat, lng: 34.85, accuracy: 10, speed: 15, battery: 80 });
  const list = [point(10, 32.3), point(5, 32.35), point(0, 32.4), { at: "לא תאריך", lat: 1, lng: 1 }, { at: new Date(now).toISOString(), lat: 999, lng: 1 }];
  assert.equal(((await (await call("points", { points: list }, token)).json()) as any).saved, 3);
  await call("points", { points: list }, token);
  assert.equal(((await raw(`select count(*)::int as n from truck_points`))[0] as any).n >= 3, true);
  const t = must(await api.trucksView())[0]!;
  assert.equal(t.route.length, 3);
  assert.ok(Math.abs(t.today.km - 11.1) < 0.5, `km ${t.today.km}`);
  assert.equal(t.today.minutes, 10);
  assert.equal(t.last?.lat, 32.4);
  assert.equal(t.trips.length, 1);
});

test("a stop splits trips, and a GPS jump is not counted as distance", () => {
  const p = (min: number, lat: number) => ({ at: min * 60_000, lat, lng: 34.85 });
  assert.equal(splitTrips([p(0, 32), p(5, 32.05), p(30, 32.05), p(35, 32.1)]).length, 2);
  assert.ok(splitTrips([p(0, 32), p(5, 40), p(10, 32.01)])[0]!.km < 2);
  assert.equal(wazeLink(32.3, 34.8), "https://waze.com/ul?ll=32.3,34.8&navigate=yes");
});

/** מפעל חדש, והמזהה שלו (המפעל האחרון שנוצר) */
async function newPlantId(): Promise<string> {
  await plant();
  return ((await raw(`select id from plants order by created_at desc limit 1`))[0] as any).id as string;
}

test("pairing from the phone (owner 16.11): a request waits, the office approves as a new truck or in place of a truck's phone, rejects; the key comes once", async () => {
  await raw(`delete from driver_pair_requests`);
  const plantId = await newPlantId();
  const ask = async (name: string) => {
    const res = await call("request", { name, model: "samsung SM-A155F" });
    assert.equal(res.status, 200);
    const { secret, match } = (await res.json()) as { secret: string; match: string };
    assert.match(secret, /^ndq_[0-9a-f]{48}$/);
    assert.match(match, /^[1-9][0-9]{3}$/, "a 4-digit match code for the office");
    return secret;
  };
  const claim = async (secret: string) => (await (await call("claim", { secret })).json()) as { status: string; token?: string; name?: string };
  const firstOpen = async () => must(await api.pairRequestsView())[0]!.id;
  assert.equal((await call("request", { name: "" })).status, 400);
  assert.equal((await call("claim", { secret: "nope" })).status, 400);

  // משאית חדשה, בשם שהמנהל תיקן
  const a = await ask("איסוזו");
  assert.equal((await claim(a)).status, "waiting");
  const open = must(await api.pairRequestsView());
  assert.deepEqual(open.map((r) => [r.name, r.model]), [["איסוזו", "samsung SM-A155F"]]);
  assert.match(open[0]!.match, /^[1-9][0-9]{3}$/, "the office sees the code the phone shows");
  // הפעמון: משימה אחת לבקשה, גם כשהוא נטען שוב
  must(await api.taskBadge());
  must(await api.taskBadge());
  assert.equal(((await raw(`select count(*)::int as n from tasks where plant_id = $1 and title = 'טלפון מבקש להתחבר: איסוזו'`, [plantId]))[0] as any).n, 1);
  must(await api.decidePairRequest({ id: open[0]!.id, approve: true, deviceId: "", name: "ISUZU" } as never));
  const got = await claim(a);
  assert.equal(got.status, "approved");
  assert.equal(got.name, "ISUZU");
  assert.equal((await call("hello", {}, got.token)).status, 200);
  assert.equal((await claim(a)).status, "expired", "the key is handed out once");
  const isuzu = must(await api.trucksView()).find((t) => t.name === "ISUZU")!;
  assert.equal(isuzu.paired, true);
  assert.equal(must(await api.pairRequestsView()).length, 0);
  assert.equal((await api.decidePairRequest({ id: open[0]!.id, approve: false, deviceId: "", name: "" } as never)).ok, false);

  // טלפון חדש לאותה משאית: הקודם מתנתק, המשאית והשם נשארים
  const b = await ask("טלפון חדש");
  must(await api.decidePairRequest({ id: await firstOpen(), approve: true, deviceId: isuzu.id, name: "" } as never));
  assert.equal((await call("hello", {}, got.token)).status, 401);
  const second = await claim(b);
  assert.equal(second.name, "ISUZU");
  assert.equal((await call("hello", {}, second.token)).status, 200);
  assert.equal(must(await api.trucksView()).filter((t) => t.name === "ISUZU").length, 1);

  // דחייה, ובקשה שפג תוקפה
  const c = await ask("זר");
  must(await api.decidePairRequest({ id: await firstOpen(), approve: false, deviceId: "", name: "" } as never));
  assert.equal((await claim(c)).status, "rejected");
  const d = await ask("ישן");
  await raw(`update driver_pair_requests set expires_at = now() - interval '1 minute' where name = 'ישן'`);
  assert.equal((await claim(d)).status, "expired");
  assert.equal(must(await api.pairRequestsView()).length, 0);

  // מפעל ניסיון לא רואה בקשות ולא מאשר
  const e = await ask("של מישהו");
  const id = await firstOpen();
  const trialPlant = await newPlantId();
  const uid = ((await raw(`select user_id from members where plant_id = $1`, [trialPlant]))[0] as any).user_id as string;
  await raw(`insert into trial_plants (plant_id, user_id, contact_name, email, country) values ($1, $2, 'x', 'x@x.test', 'IL')`, [trialPlant, uid]);
  const seen = await api.pairRequestsView();
  assert.ok(!seen.ok || seen.data.length === 0);
  assert.equal((await api.decidePairRequest({ id, approve: true, deviceId: "", name: "גנב" } as never)).ok, false);
  assert.equal((await claim(e)).status, "waiting");

  // יותר מ־20 בקשות בשעה: לא נפתחות
  for (let i = 0; i < 20; i++) await raw(`insert into driver_pair_requests (id, secret_hash, name, expires_at) values ($1, $2, 'x', now() + interval '1 hour')`, [crypto.randomUUID(), crypto.randomUUID()]);
  assert.equal((await call("request", { name: "עוד" })).status, 429);
});

test("every 'not delivered' reason the app sends is accepted (app 1.0.10 added two; a reason the server doesn't know was refused)", async () => {
  await plant();
  const token = await pairedPhone("משאית סיבות");
  // הרשימה של האפליקציה (strings.xml, missed_reasons) נכון ל־1.0.11, ו"לא הספקתי" של גרסאות ישנות
  for (const reason of ["אין מי שיקבל", "המקום סגור", "הלקוח סירב", "כתובת שגויה", "נדחה – אין זמן היום", "נמסר בלי חתימה (הלקוח לא חתם)", "אחר", "לא הספקתי"]) {
    const n = await issuedNote(`DRV-WHY-${Math.floor(Math.random() * 1e6)}`);
    const res = await call("missed", { query: n.code, reason, at: new Date().toISOString() }, token);
    assert.equal(res.status, 200, reason);
  }
});

test("skipping a stop (Grok P2): the reason is in each note's log, no task, the note stays open; an unknown reason is refused", async () => {
  await plant();
  const token = await pairedPhone("משאית דילוג");
  const n = await issuedNote(`DRV-SKIP-${Math.floor(Math.random() * 1e6)}`);
  assert.equal((await call("skip", { codes: [n.code], reason: "סתם" }, token)).status, 400);
  const res = (await (await call("skip", { codes: [n.code], reason: "הלקוח ביקש מאוחר יותר" }, token)).json()) as { logged: number };
  assert.equal(res.logged, 1);
  const log = (await raw(`select detail from delivery_events where delivery_id = $1 and detail like 'הנהג דילג%'`, [n.id])) as any[];
  assert.equal(log[0].detail, "הנהג דילג על התחנה: הלקוח ביקש מאוחר יותר");
  assert.equal(((await raw(`select status from deliveries where id = $1`, [n.id]))[0] as any).status, "issued");
});

test("signature files (spec 04 §5): a signature from the phone goes to Blob once per note; a signature on several notes gives each its own object, and a Blob that throws keeps base64", async () => {
  const { useBlobStore } = await import("@/lib/mes/files/blob.server");
  const objects = new Map<string, Buffer>();
  let failPut = false;
  const before = process.env.BLOB_READ_WRITE_TOKEN;
  process.env.BLOB_READ_WRITE_TOKEN = "test-token";
  useBlobStore({
    put: async (p, body) => {
      if (failPut) throw new Error("blob down");
      objects.set(p, body);
      return p;
    },
    get: async (p) => (objects.has(p) ? { bytes: objects.get(p)!, contentType: "image/png" } : null),
    remove: async (p) => void objects.delete(p),
  });
  try {
    await plant();
    const token = await pairedPhone();
    const [a, b] = [await issuedNote("DRV-S1"), await issuedNote("DRV-S2")];
    const body = { queries: [a.code, b.code], signer: "ישראל ישראלי", png: PNG, at: new Date().toISOString(), lat: 32.33, lng: 34.85, accuracy: 12, method: "qr" };
    const res = (await (await call("sign", body, token)).json()) as any;
    assert.equal(res.ok, true);
    const refs = (await raw(`select id, pod_data from deliveries where id = any($1::text[])`, [[a.id, b.id]])) as { id: string; pod_data: string }[];
    assert.ok(refs.every((r) => r.pod_data.startsWith("blob:plants/")), "references, not base64");
    assert.notEqual(refs[0]!.pod_data, refs[1]!.pod_data, "one object per note");
    assert.equal(objects.size, 2);
    failPut = true;
    const c = await issuedNote("DRV-S3");
    assert.equal((((await (await call("sign", { ...body, queries: undefined, query: c.code, at: new Date().toISOString() }, token)).json()) as any).ok), true);
    assert.equal(((await raw(`select pod_data from deliveries where id = $1`, [c.id]))[0] as any).pod_data, PNG, "the upload threw: base64");
  } finally {
    useBlobStore(null);
    if (before === undefined) delete process.env.BLOB_READ_WRITE_TOKEN;
    else process.env.BLOB_READ_WRITE_TOKEN = before;
  }
});

test("GPS points past 30 days go in the nightly run, not on every upload (code review 13.12)", async () => {
  const { pruneTruckPoints } = await import("@/lib/mes/driver-app.server");
  const { readFileSync } = await import("node:fs");
  const upload = readFileSync("src/lib/mes/driver-app.server.ts", "utf8");
  assert.equal((upload.match(/delete from truck_points/g) ?? []).length, 1, "one delete, in pruneTruckPoints");
  assert.match(readFileSync("src/lib/mes/control-api.ts", "utf8"), /pruneTruckPoints\(sql\)/, "the nightly run prunes");
  const dev = crypto.randomUUID();
  const plantId = ((await raw(`select id from plants limit 1`)) as { id: string }[])[0]!.id;
  await raw(`insert into driver_devices (id, plant_id, name, created_by) values ($1, $2, 'prune', 'test')`, [dev, plantId]);
  await raw(`insert into truck_points (device_id, plant_id, at, lat, lng) values ($1, $2, now() - interval '31 days', 32, 34.8), ($1, $2, now() - interval '29 days', 32, 34.8)`, [dev, plantId]);
  assert.ok((await pruneTruckPoints(await getSql())) >= 1);
  const left = (await raw(`select (now() - at > interval '30 days') as old from truck_points where device_id = $1`, [dev])) as { old: boolean }[];
  assert.deepEqual(left.map((r) => r.old), [false], "the 29-day point stays");
});
