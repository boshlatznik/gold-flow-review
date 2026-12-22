// התראות Sentry בתוך האתר (the owner 25.11 07:25; מפרט ה־CTO): ה־webhook נבדק בחתימה, כל משלוח נרשם, התראה מיידית רק ל־issue חדש
// עם יותר מ־20 אירועים בשעה (פעם אחת), והשאר בתקציר יומי אחד. כבוי כברירת מחדל.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { handleSentryWebhook, IMMEDIATE_PER_HOUR, needsImmediate, parseSentry, sentryDigest, verifySentrySignature } from "@/lib/mes/alerts/sentry.server";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const SECRET = "test-webhook-secret";
const sign = (body: string, secret = SECRET) => createHmac("sha256", secret).update(body, "utf8").digest("hex");
const deliver = (resource: string, payload: unknown, signature?: string) => {
  const body = JSON.stringify(payload);
  return handleSentryWebhook(new Request("https://example.test/api/alerts/sentry", { method: "POST", body, headers: { "sentry-hook-resource": resource, "sentry-hook-signature": signature ?? sign(body) } }));
};
const issue = (id: string, firstSeen: string, count = 1) => ({ action: "created", data: { issue: { id, title: `TypeError in ${id}`, level: "error", project: { slug: "gold-mes" }, web_url: `https://sentry.example/issues/${id}/`, firstSeen, count: String(count) } } });
const error = (issueId: string) => ({ action: "created", data: { error: { issue_id: issueId, title: `TypeError in ${issueId}`, level: "error", project: "gold-mes", web_url: `https://sentry.example/issues/${issueId}/events/x/` } } });
const logged = async () => Number(((await raw(`select count(*)::int as n from alerts_log`)) as { n: number }[])[0]!.n);
const sentryTasks = async () => (await raw(`select title, description, assignee_role from tasks where title like 'Sentry:%' order by title`)) as { title: string; description: string; assignee_role: string }[];

async function plant() {
  const uid = `sa-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  return must(await api.bootstrap({ plantName: "מפעל התראות" }));
}

test("rules: the signature is HMAC-SHA256 of the raw body; an issue is immediate only when it is new and passes 20 events an hour", () => {
  const body = '{"a":1}';
  assert.equal(verifySentrySignature(body, sign(body), SECRET), true);
  assert.equal(verifySentrySignature(body, sign(body, "other"), SECRET), false);
  assert.equal(verifySentrySignature(body + " ", sign(body), SECRET), false, "the raw body, byte for byte");
  assert.equal(verifySentrySignature(body, null, SECRET), false);
  assert.equal(verifySentrySignature(body, sign(body), ""), false, "no secret, no trust");
  const now = new Date("2026-11-25T10:00:00Z");
  assert.equal(needsImmediate({ firstSeen: new Date("2026-11-25T09:30:00Z"), lastHour: IMMEDIATE_PER_HOUR + 1, now }), true);
  assert.equal(needsImmediate({ firstSeen: new Date("2026-11-25T09:30:00Z"), lastHour: IMMEDIATE_PER_HOUR, now }), false, "more than 20, not 20");
  assert.equal(needsImmediate({ firstSeen: new Date("2026-11-22T09:30:00Z"), lastHour: 500, now }), false, "an old issue goes to the digest");
  assert.deepEqual(parseSentry("installation", { action: "created" }).ref, "");
  assert.equal(parseSentry("error", error("77")).ref, "77");
  assert.equal(parseSentry("issue", issue("78", "2026-11-25T09:00:00Z", 5)).count, 5);
});

test("off by default: the address answers 404 and nothing is logged; on, a bad or missing signature is 401 and nothing is logged either", async () => {
  await plant();
  delete process.env.SENTRY_ALERTS;
  process.env.SENTRY_WEBHOOK_SECRET = SECRET;
  assert.equal((await deliver("issue", issue("1", new Date().toISOString()))).status, 404);
  assert.equal(await logged(), 0);
  process.env.SENTRY_ALERTS = "1";
  assert.equal((await deliver("issue", issue("1", new Date().toISOString()), "0".repeat(64))).status, 401);
  assert.equal((await deliver("issue", issue("1", new Date().toISOString()), sign("{}"))).status, 401);
  assert.equal(await logged(), 0);
  delete process.env.SENTRY_WEBHOOK_SECRET;
  assert.equal((await deliver("issue", issue("1", new Date().toISOString()))).status, 503, "no secret configured: nothing is accepted");
  process.env.SENTRY_WEBHOOK_SECRET = SECRET;
  const ok = await deliver("issue", issue("1", new Date().toISOString()));
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { ok: true, immediate: false });
  assert.equal(await logged(), 1);
  await raw(`delete from alerts_log`);
});

test("a new issue past 20 events in the hour opens ONE owner task, once; an old issue with many events does not — it waits for the digest", async () => {
  process.env.SENTRY_ALERTS = "1";
  process.env.SENTRY_WEBHOOK_SECRET = SECRET;
  await raw(`delete from alerts_log`);
  await raw(`delete from tasks where title like 'Sentry:%'`);
  const fresh = new Date(Date.now() - 10 * 60_000).toISOString();
  await deliver("issue", issue("new-1", fresh));
  let immediate = 0;
  for (let i = 0; i < IMMEDIATE_PER_HOUR + 5; i++) if (((await (await deliver("error", error("new-1"))).json()) as { immediate: boolean }).immediate) immediate += 1;
  assert.equal(immediate, 1, "the 21st event opens it, the ones after do not");
  const tasks = await sentryTasks();
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0]!.assignee_role, "owner");
  assert.match(tasks[0]!.title, /^Sentry: תקלה חדשה — 21 אירועים בשעה/);
  assert.match(tasks[0]!.description, /TypeError in new-1/);
  assert.match(tasks[0]!.description, /sentry\.example\/issues\/new-1/);
  // an old issue: never immediate
  await deliver("issue", issue("old-1", new Date(Date.now() - 5 * 86_400_000).toISOString(), 900));
  for (let i = 0; i < IMMEDIATE_PER_HOUR + 5; i++) await deliver("error", error("old-1"));
  assert.equal((await sentryTasks()).length, 1);
  // Sentry's own counter of an issue born this hour counts too (when only the issue delivery arrived)
  assert.equal(((await (await deliver("issue", issue("burst-1", new Date(Date.now() - 5 * 60_000).toISOString(), 40))).json()) as { immediate: boolean }).immediate, true);
});

test("the daily digest: one owner task a day with what came in the last 24 hours, the busiest first; nothing came, no task; twice the same day, one task", async () => {
  process.env.SENTRY_ALERTS = "1";
  await raw(`delete from alerts_log`);
  await raw(`delete from tasks where title like 'Sentry:%'`);
  assert.deepEqual(await sentryDigest(), { issues: 0, deliveries: 0, tasks: 0 });
  await deliver("error", error("a"));
  await deliver("error", error("b"));
  await deliver("error", error("b"));
  await raw(`insert into alerts_log (id, source, kind, ref, title, received_at) values ('old', 'sentry', 'error', 'z', 'yesterday', now() - interval '2 days')`);
  const d = await sentryDigest();
  assert.deepEqual([d.issues, d.deliveries, d.tasks], [2, 3, 1]);
  const [task] = await sentryTasks();
  assert.match(task!.title, /^Sentry: תקציר יומי \d{4}-\d{2}-\d{2} — 2 תקלות, 3 אירועים$/);
  assert.ok(task!.description.indexOf("TypeError in b — 2") < task!.description.indexOf("TypeError in a — 1"), "the busiest first");
  assert.doesNotMatch(task!.description, /yesterday/);
  assert.equal((await sentryDigest()).tasks, 0, "the same day: the open task stays one");
  delete process.env.SENTRY_ALERTS;
  assert.deepEqual(await sentryDigest(), { issues: 0, deliveries: 0, tasks: 0 }, "off: no digest");
});
