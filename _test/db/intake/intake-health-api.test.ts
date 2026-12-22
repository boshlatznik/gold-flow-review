// בוט הקליטה, קריאה בלבד (מנהל הפיתוח, 22.11.2026): ל־GROK אין can_approve_mail ואסור להעניק לו, והוא צריך לראות את מצב משיכת המייל ואת
// בדיקת התור בלי לסגור. GET /api/intake-health עם מפתח ייעודי (gfi_…, נוצר על ידי הבעלים, נשמר רק ה־sha256): 401 בלי פירוט למפתח חסר /
// שגוי / מבוטל; שיטה שאינה GET נדחית; התוכן נקרא בלבד (שום טבלה לא משתנה חוץ מ־seen_at של המפתח עצמו); בלי גוף מייל, בלי סודות, בלי
// מפעל אחר. הנתונים כאן בדויים.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleIntakeHealth, INTAKE_BOT_RATE_PER_MINUTE, resetIntakeBotRate } from "@/lib/mes/mail/intake-bot.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyApi = api as any;
type Key = { active: boolean; keyAt: string; seenAt: string; createdBy: string; token: string };

// ראשון 22.11.2026, 10:00 שעון ישראל: שעות העבודה של ההתראה
const NOW = new Date("2026-11-22T08:00:00Z");

async function plant(name: string) {
  const uid = `ih-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name })) as { plantId: string };
  await raw(`update members set can_approve_mail = true where plant_id = $1`, [p.plantId]);
  const boxId = `box-${p.plantId}`;
  // משכה תקינה לפני 3 שעות: בשעות העבודה זו תיבה שנתקעה
  await raw(
    `insert into mailboxes (id, plant_id, user_id, address, source, status, secret_enc, last_ok_pull_at, last_pull_at, last_test_at, last_error)
     values ($1, $2, 'gmail', 'orders@gmail.test', 'gmail', 'connected', 'ENC-SECRET-VALUE', $3, $3, $3, 'imap timeout')`,
    [boxId, p.plantId, new Date(NOW.getTime() - 3 * 3_600_000).toISOString()],
  );
  return { plantId: p.plantId, boxId, owner: uid };
}
function due(): string {
  const d = new Date();
  d.setDate(d.getDate() + 30);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
const open = async (customer: string, orderNo: string, itemCode: string) =>
  must(await api.createPurchaseOrder({ customer, orderNo, dueDate: due(), spec: {}, lines: [{ itemCode, description: itemCode, qty: 1000 }], registerCustomer: false })) as { jobNos: string[]; orderCode: string };

async function proposal(f: { plantId: string; boxId: string }, subject: string, order: { customer: string; orderNo: string; itemCode?: string }, status = "pending"): Promise<string> {
  const mid = crypto.randomUUID();
  const id = crypto.randomUUID();
  await raw(
    `insert into mail_messages (id, plant_id, mailbox_id, graph_id, internet_message_id, from_address, subject, excerpt, state, attachments, received_at)
     values ($1, $2, $3, $4, $4, 'user73@example.com', $5, 'BODY-SECRET-TEXT של המייל', 'processed', '[{"name":"po-secret-file.pdf"}]', '2026-11-20T09:30:00Z')`,
    [mid, f.plantId, f.boxId, `g-${mid}`, subject],
  );
  const full = { customer: order.customer, taxId: "", orderNo: order.orderNo, lines: [{ itemCode: order.itemCode ?? `IT-${id.slice(0, 6)}`, description: "קופסה", qty: "1000" }] };
  await raw(`insert into mail_proposals (id, plant_id, message_id, kind, summary, payload, status) values ($1, $2, $3, 'new_order', $4, $5, $6)`, [id, f.plantId, mid, subject, JSON.stringify({ order: full }), status]);
  return id;
}

const call = (token: string | null, method = "GET", now = NOW) =>
  handleIntakeHealth(new Request("http://t/api/intake-health", { method, headers: token === null ? {} : { authorization: `Bearer ${token}` } }), now);
const body = async (res: Response) => (await res.json()) as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** כל מה שהקריאה אסור לה לגעת בו: הצעות, יומן, הודעות, תיבות, הזמנות, משימות, מתגים */
async function snapshot(plantId: string): Promise<string> {
  const q = async (sql: string) => raw(sql, [plantId]);
  return JSON.stringify({
    props: await q(`select id, status, reason, decided_by_name, payload, ambiguity, summary, kind from mail_proposals where plant_id = $1 order by id`),
    events: await q(`select id, action, detail from mail_events where plant_id = $1 order by id`),
    msgs: await q(`select id, state, skip_reason, excerpt from mail_messages where plant_id = $1 order by id`),
    boxes: await q(`select id, status, last_ok_pull_at, last_pull_at, last_error, stale_alert_day, stale_task_id, last_uid from mailboxes where plant_id = $1 order by id`),
    orders: await q(`select id, order_no, cancelled_at from orders where plant_id = $1 order by id`),
    tasks: await q(`select id, status from tasks where plant_id = $1 order by id`),
    plant: await q(`select intake_auto_close_duplicates from plants where id = $1`),
  });
}

test("the key: only the owner makes it, it is shown once and only its hash is stored, a new key replaces the old one, revoking stops it, and nobody else can read or make one", async () => {
  const f = await plant("מפעל מפתח בוט קליטה");
  // מי שמאשר מיילים אך אינו בעלים
  const office = `ih-o-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'משרד', $2, true)`, [office, `${office}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, can_approve_mail) values ($1, $2, 'משרד', 'manager', 'admin', true)`, [office, f.plantId]);
  asUser(office);
  for (const action of ["status", "create", "revoke"]) assert.equal((await anyApi.intakeBotKey({ action })).ok, false, `non-owner: ${action}`);

  asUser(f.owner);
  const none = must(await anyApi.intakeBotKey({ action: "status" })) as Key;
  assert.deepEqual([none.active, none.token], [false, ""]);
  assert.equal((await anyApi.intakeBotKey({ action: "revoke" })).ok, false, "nothing to revoke");

  const made = must(await anyApi.intakeBotKey({ action: "create" })) as Key;
  assert.match(made.token, /^gfi_[0-9a-f]{48}$/);
  assert.equal(made.active, true);
  // רק ה־sha256 נשמר, והמפתח לא חוזר בשום קריאה אחרי היצירה
  const stored = (await raw(`select key_hash from intake_bot where plant_id = $1`, [f.plantId])) as { key_hash: string }[];
  assert.equal(stored[0]!.key_hash, createHash("sha256").update(made.token).digest("hex"));
  assert.notEqual(stored[0]!.key_hash, made.token);
  const again = must(await anyApi.intakeBotKey({ action: "status" })) as Key;
  assert.equal(again.token, "");
  assert.ok(!JSON.stringify(again).includes(made.token));

  assert.equal((await call(made.token)).status, 200);
  assert.ok((must(await anyApi.intakeBotKey({ action: "status" })) as Key).seenAt, "the owner sees when the key was last used");

  // מפתח חדש מחליף
  const second = must(await anyApi.intakeBotKey({ action: "create" })) as Key;
  assert.notEqual(second.token, made.token);
  assert.equal((await call(made.token)).status, 401, "the replaced key stops working");
  assert.equal((await call(second.token)).status, 200);

  // ביטול
  must(await anyApi.intakeBotKey({ action: "revoke" }));
  assert.equal((await call(second.token)).status, 401, "a revoked key");
  assert.equal(((must(await anyApi.intakeBotKey({ action: "status" })) as Key).active), false);
});

test("auth and method: no key, a malformed key, an unknown key and a revoked key all get the same bare 401; anything but GET is refused before the key is even looked at; nothing is written by a refused call", async () => {
  resetIntakeBotRate();
  const f = await plant("מפעל אימות בוט קליטה");
  asUser(f.owner);
  const token = (must(await anyApi.intakeBotKey({ action: "create" })) as Key).token;
  const before = await snapshot(f.plantId);

  const unknown = `gfi_${"0".repeat(48)}`;
  for (const t of [null, "", "nope", "gfl_" + "a".repeat(48), unknown]) {
    const res = await call(t);
    assert.equal(res.status, 401, String(t));
    assert.deepEqual(await body(res), { ok: false, error: "unauthorized" }, "no detail");
  }
  for (const method of ["POST", "PUT", "PATCH", "DELETE"]) {
    const res = await call(token, method);
    assert.equal(res.status, 405, method);
    assert.equal(res.headers.get("allow"), "GET");
  }
  assert.equal(await snapshot(f.plantId), before, "refused calls change nothing");
  // ... והבקשה הנכונה
  const ok = await call(token);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get("cache-control"), "no-store");
});

test("the content on invented data: the mail-pull health per mailbox (stale after 2 working hours), the queue counts, and the re-check as a dry run item by item; the whole call writes nothing and leaks no mail body, file name, secret or key hash", async () => {
  resetIntakeBotRate();
  const f = await plant("מפעל תוכן בוט קליטה");
  const custr = await open("Custr", "154333", "PCX-25486");
  await open("לקוח ב", "5383", "BOX1374");
  const a = await proposal(f, "PO 0154333", { customer: "Custr", orderNo: "0154333" });
  const b = await proposal(f, "הזמנת טובין:5383", { customer: "לקוח ב", orderNo: "" });
  await proposal(f, "הזמנה 880001", { customer: "לקוח ב", orderNo: "880001" });
  await proposal(f, "הזמנה חסומה 880002", { customer: "לקוח ב", orderNo: "880002" }, "blocked");
  // מתג הסגירה האוטומטית דולק: בקריאה בלבד זה לא משנה כלום, והבוט רואה רק את מצבו
  must(await anyApi.intakeAutoClose({ on: true }));
  asUser(f.owner);
  const token = (must(await anyApi.intakeBotKey({ action: "create" })) as Key).token;

  const before = await snapshot(f.plantId);
  const res = await call(token);
  assert.equal(res.status, 200);
  const raw1 = await res.text();
  assert.equal(await snapshot(f.plantId), before, "nothing was written: no proposal, event, card text, mailbox or order changed");
  const j = JSON.parse(raw1);
  assert.deepEqual([j.ok, j.readOnly, j.plant, j.autoClose], [true, true, "מפעל תוכן בוט קליטה", true]);
  assert.equal(j.now, NOW.toISOString());

  // משיכה: תיבה אחת, לפני 180 דקות, בשעות העבודה: נתקעה
  assert.equal(j.mailboxes.length, 1);
  const box = j.mailboxes[0];
  assert.deepEqual([box.address, box.source, box.connected, box.minutesSinceOk, box.stale, box.lastError], ["orders@gmail.test", "gmail", true, 180, true, "imap timeout"]);
  assert.deepEqual(box.aiDown, null);
  // אותה תיבה בלילה (שישי): לא "נתקעה" לפי כלל ההתראה, ואין טקסט שגיאה
  const night = await body(await call(token, "GET", new Date("2026-11-20T21:00:00Z")));
  assert.deepEqual([night.mailboxes[0].stale, night.mailboxes[0].lastError], [false, ""]);
  // תור
  assert.deepEqual(j.queue, { pending: 3, blocked: 1, approvedLast7Days: 0, rejectedLast7Days: 0, closedBySystemLast7Days: 0 });

  // בדיקה בלי לסגור
  assert.deepEqual([j.recheck.dryRun, j.recheck.checked, j.recheck.sure, j.recheck.weak], [true, 4, 2, 0]);
  const item = (id: string) => j.recheck.items.find((i: { id: string }) => i.id === id);
  assert.deepEqual([item(a).sure, item(a).orderCode, item(a).orderNo, item(a).customer, item(a).jobs, item(a).status], [true, custr.orderCode, "154333", "Custr", custr.jobNos, "pending"]);
  assert.deepEqual([item(a).sender, item(a).receivedAt.slice(0, 10), item(a).subject, item(a).number, item(a).numberFrom], ["user73@example.com", "2026-11-20", "PO 0154333", "0154333", "document"]);
  assert.equal(item(b).numberFrom, "subject", "the number came from the subject");
  assert.ok(Array.isArray(item(a).matched) && item(a).matched.length > 0);
  assert.ok(!("closed" in item(a)), "the bot's view has no 'closed' state to act on");
  // הפריט שלא נמצא לו כלום לא מופיע
  assert.ok(!j.recheck.items.some((i: { subject: string }) => i.subject === "הזמנה 880001"));

  // בלי דליפות
  for (const secret of ["BODY-SECRET-TEXT", "po-secret-file.pdf", "ENC-SECRET-VALUE", token, createHash("sha256").update(token).digest("hex"), "key_hash"]) {
    assert.ok(!raw1.includes(secret), `the response must not contain: ${secret}`);
  }
  // וגם אחרי הקריאה: סטטוס המפתח מראה שנקרא (הכתיבה היחידה)
  assert.ok((must(await anyApi.intakeBotKey({ action: "status" })) as Key).seenAt);
});

test("a key sees only its own plant: two plants, two keys, each response holds only its own mailbox, queue and items", async () => {
  resetIntakeBotRate();
  const a = await plant("מפעל א׳ בוט קליטה");
  await open("לקוח א", "7001", "A-1");
  await proposal(a, "הזמנה 7001 של א", { customer: "לקוח א", orderNo: "7001" });
  const tokenA = (must(await anyApi.intakeBotKey({ action: "create" })) as Key).token;
  const b = await plant("מפעל ב׳ בוט קליטה");
  await open("לקוח ב", "8001", "B-1");
  await proposal(b, "הזמנה 8001 של ב", { customer: "לקוח ב", orderNo: "8001" });
  await proposal(b, "הזמנה 8002 של ב", { customer: "לקוח ב", orderNo: "8002" });
  const tokenB = (must(await anyApi.intakeBotKey({ action: "create" })) as Key).token;

  const ja = await body(await call(tokenA));
  const jb = await body(await call(tokenB));
  assert.deepEqual([ja.plant, jb.plant], ["מפעל א׳ בוט קליטה", "מפעל ב׳ בוט קליטה"]);
  assert.deepEqual([ja.queue.pending, jb.queue.pending], [1, 2]);
  assert.deepEqual(ja.recheck.items.map((i: { subject: string }) => i.subject), ["הזמנה 7001 של א"]);
  assert.deepEqual(jb.recheck.items.map((i: { subject: string }) => i.subject), ["הזמנה 8001 של ב"]);
  assert.ok(!JSON.stringify(ja).includes("8001") && !JSON.stringify(jb).includes("7001"));
  assert.equal(ja.mailboxes.length, 1);
  assert.equal(jb.mailboxes.length, 1);
});

test("a modest rate limit: after the allowed number of calls in a minute the next one gets 429, and the call is still read-only", async () => {
  resetIntakeBotRate();
  const f = await plant("מפעל קצב בוט קליטה");
  asUser(f.owner);
  const token = (must(await anyApi.intakeBotKey({ action: "create" })) as Key).token;
  for (let i = 0; i < INTAKE_BOT_RATE_PER_MINUTE; i++) assert.equal((await call(token)).status, 200, `call ${i + 1}`);
  const before = await snapshot(f.plantId);
  const res = await call(token);
  assert.equal(res.status, 429);
  assert.match((await body(res)).error as string, /rate limit/);
  assert.equal(await snapshot(f.plantId), before);
  // דקה אחרי: שוב אפשר
  assert.equal((await call(token, "GET", new Date(NOW.getTime() + 61_000))).status, 200);
});
