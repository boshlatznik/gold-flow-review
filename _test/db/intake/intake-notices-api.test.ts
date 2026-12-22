// תור ההודעות לעובדת המשרד (מיון הקליטה, שלב 2; CTO 24.11.2026): המפתח של בוט הוואטסאפ (gfn_, בעלים בלבד, מוצג פעם אחת, רק sha256),
// ה־API שהבוט מושך ממנו (GET /api/intake-notices/pending, POST /api/intake-notices/ack): 401 אחד, 405, 404, 429, רק המפעל של המפתח,
// הוותיקה קודם, עד 50, אישור שליחה פעם אחת, no-store — והטקסט של ההודעה. בשלב הזה אף אחד לא כותב לתור: הבדיקות מכניסות שורות ישירות.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleIntakeNotices, INTAKE_NOTICES_PAGE, INTAKE_NOTICES_RATE_PER_MINUTE, resetIntakeNoticesRate } from "@/lib/mes/mail/intake-notices.server";
import { noticeText } from "@/lib/mes/rules/intake-notice";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const anyApi = api as any;
type Key = { active: boolean; keyAt: string; seenAt: string; createdBy: string; token: string };
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const body = async (res: Response) => (await res.json()) as Record<string, any>;

async function plant(name: string) {
  const uid = `in-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name })) as { plantId: string };
  return { plantId: p.plantId, owner: uid };
}
const key = async (owner: string) => {
  asUser(owner);
  return (must(await anyApi.intakeNoticesKey({ action: "create" })) as Key).token;
};
let seq = 0;
async function notice(plantId: string, createdAt: string, extra: { sent?: boolean; cancelled?: boolean } = {}): Promise<string> {
  const id = `n-${++seq}-${crypto.randomUUID().slice(0, 6)}`;
  await raw(
    `insert into intake_notices (id, plant_id, proposal_id, text, link, created_at, sent_at, cancelled_at) values ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [id, plantId, `prop-${id}`, `הודעה ${id}`, `https://gold-mes.vercel.app/order?draft=d-${id}`, createdAt, extra.sent ? createdAt : null, extra.cancelled ? createdAt : null],
  );
  return id;
}
const call = (token: string | null, path: string, method = "GET", payload?: unknown) =>
  handleIntakeNotices(
    new Request(`http://t/api/intake-notices/${path}`, {
      method,
      headers: { ...(token === null ? {} : { authorization: `Bearer ${token}` }), ...(payload === undefined ? {} : { "content-type": "application/json" }) },
      ...(payload === undefined ? {} : { body: typeof payload === "string" ? payload : JSON.stringify(payload) }),
    }),
    path,
  );

test("the migration: the switch is off by default and only off / shadow / on are allowed; the notices table holds one notice per proposal", async () => {
  const f = await plant("מפעל מיגרציה 0298");
  const mode = (await raw(`select intake_auto_triage from plants where id = $1`, [f.plantId]))[0] as { intake_auto_triage: string };
  assert.equal(mode.intake_auto_triage, "off");
  await assert.rejects(raw(`update plants set intake_auto_triage = 'yes' where id = $1`, [f.plantId]));
  await raw(`insert into intake_notices (id, plant_id, proposal_id, text) values ('u1', $1, 'p1', 'x')`, [f.plantId]);
  await assert.rejects(raw(`insert into intake_notices (id, plant_id, proposal_id, text) values ('u2', $1, 'p1', 'y')`, [f.plantId]), "one notice per proposal");
  const row = (await raw(`select kind, draft_id, link, sent_at, cancelled_at, attempts from intake_notices where id = 'u1'`))[0] as Record<string, unknown>;
  assert.deepEqual(row, { kind: "draft", draft_id: "", link: "", sent_at: null, cancelled_at: null, attempts: 0 });
  await assert.rejects(raw(`insert into intake_notices (id, plant_id, proposal_id, kind, text) values ('u3', $1, 'p3', 'other', 'x')`, [f.plantId]));
});

test("the key: only the owner makes it, it is shown once and only its hash is stored, a new key replaces the old one, revoking stops it", async () => {
  resetIntakeNoticesRate();
  const f = await plant("מפעל מפתח הודעות");
  const office = `in-o-${crypto.randomUUID().slice(0, 6)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'משרד', $2, true)`, [office, `${office}@t.test`]);
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, can_approve_mail) values ($1, $2, 'משרד', 'manager', 'admin', true)`, [office, f.plantId]);
  asUser(office);
  for (const action of ["status", "create", "revoke"]) assert.equal((await anyApi.intakeNoticesKey({ action })).ok, false, `non-owner: ${action}`);

  asUser(f.owner);
  const none = must(await anyApi.intakeNoticesKey({ action: "status" })) as Key;
  assert.deepEqual([none.active, none.token], [false, ""]);
  assert.equal((await anyApi.intakeNoticesKey({ action: "revoke" })).ok, false, "nothing to revoke");
  const made = must(await anyApi.intakeNoticesKey({ action: "create" })) as Key;
  assert.match(made.token, /^gfn_[0-9a-f]{48}$/);
  const stored = (await raw(`select key_hash from intake_notice_bot where plant_id = $1`, [f.plantId]))[0] as { key_hash: string };
  assert.equal(stored.key_hash, createHash("sha256").update(made.token).digest("hex"));
  const again = must(await anyApi.intakeNoticesKey({ action: "status" })) as Key;
  assert.equal(again.token, "", "shown once");
  assert.ok(!JSON.stringify(again).includes(made.token));
  assert.equal((await call(made.token, "pending")).status, 200);
  assert.ok((must(await anyApi.intakeNoticesKey({ action: "status" })) as Key).seenAt, "the owner sees when it was last used");
  const second = must(await anyApi.intakeNoticesKey({ action: "create" })) as Key;
  assert.equal((await call(made.token, "pending")).status, 401, "the replaced key stops working");
  assert.equal((await call(second.token, "pending")).status, 200);
  must(await anyApi.intakeNoticesKey({ action: "revoke" }));
  assert.equal((await call(second.token, "pending")).status, 401, "revoked");
  // an intake-health key (gfi_) is not a notices key
  const gfi = (must(await anyApi.intakeBotKey({ action: "create" })) as Key).token;
  assert.equal((await call(gfi, "pending")).status, 401);
});

test("the API: one bare 401, the wrong method 405, an unknown path 404, no-store, and only the key's own plant", async () => {
  resetIntakeNoticesRate();
  const a = await plant("מפעל א הודעות");
  const b = await plant("מפעל ב הודעות");
  const ta = await key(a.owner);
  const tb = await key(b.owner);
  const mine = await notice(a.plantId, "2026-11-24T08:00:00Z");
  const theirs = await notice(b.plantId, "2026-11-24T07:00:00Z");
  for (const bad of [null, "", "gfn_short", `gfn_${"0".repeat(48)}`, `Basic ${ta}`]) {
    const res = await call(bad, "pending");
    assert.equal(res.status, 401, String(bad));
    assert.deepEqual(await body(res), { ok: false, error: "unauthorized" });
  }
  const get = await call(ta, "pending");
  assert.equal(get.headers.get("cache-control"), "no-store");
  assert.deepEqual((await body(get)).notices.map((n: { id: string }) => n.id), [mine], "only plant A's notices");
  assert.equal((await call(ta, "", "GET")).status, 200, "the bare path lists too");
  assert.equal((await call(ta, "pending", "POST")).status, 405);
  assert.equal((await call(ta, "pending", "POST")).headers.get("allow"), "GET");
  assert.equal((await call(ta, "ack", "GET")).status, 405);
  assert.equal((await call(ta, "other")).status, 404);
  // A cannot ack B's notice
  const cross = await call(ta, "ack", "POST", { id: theirs });
  assert.equal(cross.status, 404);
  assert.equal(((await raw(`select sent_at from intake_notices where id = $1`, [theirs]))[0] as { sent_at: unknown }).sent_at, null);
  assert.deepEqual((await body(await call(tb, "pending"))).notices.map((n: { id: string }) => n.id), [theirs]);
});

test("the list: pending only (not sent, not cancelled), oldest first, at most 50; ack marks a notice sent once, a second ack says already", async () => {
  resetIntakeNoticesRate();
  const f = await plant("מפעל תור הודעות");
  const token = await key(f.owner);
  const base = Date.parse("2026-11-24T06:00:00Z");
  const ids: string[] = [];
  for (let i = 0; i < INTAKE_NOTICES_PAGE + 5; i++) ids.push(await notice(f.plantId, new Date(base + (INTAKE_NOTICES_PAGE + 5 - i) * 60_000).toISOString()));
  await notice(f.plantId, "2026-11-23T00:00:00Z", { sent: true });
  await notice(f.plantId, "2026-11-23T00:00:00Z", { cancelled: true });
  const list = (await body(await call(token, "pending"))).notices as { id: string; createdAt: string; text: string; link: string; kind: string }[];
  assert.equal(list.length, INTAKE_NOTICES_PAGE, "at most 50");
  assert.deepEqual(list.map((n) => n.id), [...ids].reverse().slice(0, INTAKE_NOTICES_PAGE), "oldest first");
  assert.deepEqual(Object.keys(list[0]!).sort(), ["createdAt", "id", "kind", "link", "text"]);
  assert.match(list[0]!.createdAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);

  const first = list[0]!.id;
  const ack = await call(token, "ack", "POST", { id: first, ref: "wa-msg-1" });
  assert.equal(ack.status, 200);
  assert.deepEqual(await body(ack), { ok: true, id: first, already: false });
  const row = (await raw(`select sent_at, sent_ref, attempts from intake_notices where id = $1`, [first]))[0] as { sent_at: unknown; sent_ref: string; attempts: number };
  assert.ok(row.sent_at);
  assert.deepEqual([row.sent_ref, row.attempts], ["wa-msg-1", 1]);
  const twice = await body(await call(token, "ack", "POST", { id: first }));
  assert.deepEqual(twice, { ok: true, id: first, already: true, cancelled: false }, "idempotent");
  assert.equal(((await raw(`select attempts from intake_notices where id = $1`, [first]))[0] as { attempts: number }).attempts, 1, "not counted twice");
  assert.ok(!((await body(await call(token, "pending"))).notices as { id: string }[]).some((n) => n.id === first), "a sent notice leaves the list");
  assert.equal((await call(token, "ack", "POST", "{not json")).status, 400);
  assert.equal((await call(token, "ack", "POST", {})).status, 400);
  assert.equal((await call(token, "ack", "POST", { id: "nope" })).status, 404);
});

test("the rate limit: 30 requests a minute per plant, then 429", async () => {
  resetIntakeNoticesRate();
  const f = await plant("מפעל קצב הודעות");
  const token = await key(f.owner);
  const now = new Date("2026-11-24T10:00:00Z");
  const at = (ms: number) => handleIntakeNotices(new Request("http://t/api/intake-notices/pending", { headers: { authorization: `Bearer ${token}` } }), "pending", new Date(now.getTime() + ms));
  for (let i = 0; i < INTAKE_NOTICES_RATE_PER_MINUTE; i++) assert.equal((await at(i)).status, 200);
  assert.equal((await at(100)).status, 429);
  assert.equal((await at(61_000)).status, 200, "a minute later it works again");
});

test("the notice text: says it is from a bot, customer, PO, lines, the link and that the link needs login", () => {
  const text = noticeText({ customer: "לקוח לה הצפון", orderNo: "13/019801", lines: 2, link: "https://gold-mes.vercel.app/order?draft=abc" });
  assert.equal(text, "🤖 הודעה אוטומטית מבוט הקליטה · טיוטת הזמנה: לקוח לה הצפון · הזמנה 13/019801 · 2 שורות · https://gold-mes.vercel.app/order?draft=abc (הקישור דורש התחברות ל־GOLD FLOW)");
  assert.equal(noticeText({ customer: "", orderNo: "", lines: 1, link: "" }), "🤖 הודעה אוטומטית מבוט הקליטה · טיוטת הזמנה: לקוח לא ידוע · בלי מספר הזמנה · 1 שורה");
  assert.ok(!noticeText({ customer: "a\nb", orderNo: "x", lines: 1, link: "l" }).includes("\n"), "one line");
});
