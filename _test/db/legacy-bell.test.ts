// הפעמון של סוכן המערכת הישנה (בעלים 4.11.2026: האתר מעל המכסה, והסוכן מצטרף לפעמון, בלי תוכנית בתשלום של ntfy).
// במצב עצמאי תשובת hello אומרת מתי לחזור ומה הנושא, ובקשה של מנהל מצלצלת. בשאר המצבים הכל כמו שהיה. הסוכן עצמו: legacy-bell-agent.test.ts
import * as legacyApi from "./legacy-api.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { revertToLegacy } from "./legacy-api.ts";
import { LEGACY_STANDALONE } from "@/lib/mes/legacy/mapping";
import { diagnoseJob } from "@/lib/mes/legacy/reconcile.server";
import { applyBatch, handleLegacySync, type LegacyBatch } from "@/modules/legacy/server/sync.server";
import { BellRefused, legacyBellTopic, setLegacyBellPublisher } from "@/lib/mes/legacy/bell.server";
import { PULL_LIMIT, setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { isWorkTime } from "@/lib/mes/rules/agent-wait";
import { BELL_POLL_WARN, LEGACY_NEXT, legacyAgentOverdue, legacyNextSeconds, type MailPull } from "@/lib/mes/rules/legacy-next";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
type Hello = { mode: string; refresh: string[]; reset: unknown; next?: number; bell?: string; bellSince?: number };

/** שעון ישראל בנובמבר (UTC+2). 4.11.2026 הוא יום רביעי */
const il = (hour: number, minute = 0, date = "2026-11-04") => new Date(`${date}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00+02:00`);
const ago = (now: Date, seconds: number) => new Date(now.getTime() - seconds * 1000);
const pulled = (lastPullAt: Date | null, more: Partial<MailPull> = {}): MailPull => ({ lastPullAt, pullStartedAt: null, backlog: false, ...more });

test("next: 15 minutes by day, an hour off hours; shorter so the agent is there when the mail pull is due, and when work starts", () => {
  const day = il(10);
  const night = il(2);
  assert.deepEqual(LEGACY_NEXT.work, 900);
  assert.deepEqual(LEGACY_NEXT.idle, 3600);
  // the wait is a little short of the promise, so the task's tick at the full 15 minutes finds it due (the next test)
  const dayWait = LEGACY_NEXT.work - LEGACY_NEXT.early;
  const nightWait = LEGACY_NEXT.idle - LEGACY_NEXT.early;
  assert.equal(legacyNextSeconds(day, null), dayWait, "no mailbox");
  assert.equal(legacyNextSeconds(night, null), nightWait, "no mailbox");
  assert.equal(legacyNextSeconds(il(10), pulled(ago(day, 1))), dayWait, "just pulled, by day");
  assert.equal(legacyNextSeconds(night, pulled(ago(night, 1))), 3599 + LEGACY_NEXT.margin, "just pulled, at night: the next hello is the next pull");

  // the hour ends in 14 minutes: the next hello lands just after it, not 15 minutes later
  assert.equal(legacyNextSeconds(day, pulled(ago(day, 46 * 60))), 14 * 60 + LEGACY_NEXT.margin);
  assert.equal(legacyNextSeconds(day, pulled(ago(day, 3600 - 30))), 60, "due in 30 s: the next minute of the task");
  assert.equal(legacyNextSeconds(day, pulled(ago(day, 2 * 3600))), 60, "already due");
  assert.equal(legacyNextSeconds(day, pulled(null)), 60, "a box never pulled is due now");

  // a backlog: the next pull after 2 minutes, day and night
  assert.equal(legacyNextSeconds(day, pulled(ago(day, 1), { backlog: true })), 119 + LEGACY_NEXT.margin);
  assert.equal(legacyNextSeconds(night, pulled(ago(night, 1), { backlog: true })), 119 + LEGACY_NEXT.margin);
  assert.equal(legacyNextSeconds(day, pulled(ago(day, 5 * 60), { backlog: true })), 60);

  // the pull falls just after the long wait: it waits for the pull, instead of one hello seconds before it and another a minute later
  assert.equal(legacyNextSeconds(day, pulled(ago(day, 45 * 60 - 20))), 15 * 60 + 20 + LEGACY_NEXT.margin);
  assert.equal(legacyNextSeconds(day, pulled(ago(day, 40 * 60))), dayWait, "further off: the long wait");

  // a pull that is still running holds the next one for 15 minutes from its start
  assert.equal(legacyNextSeconds(day, pulled(ago(day, 2 * 3600), { pullStartedAt: ago(day, 60) })), 14 * 60 + LEGACY_NEXT.margin);
  assert.equal(legacyNextSeconds(night, pulled(ago(night, 2 * 3600), { pullStartedAt: ago(night, 60) })), 14 * 60 + LEGACY_NEXT.margin);

  // work starts at 05:00: an agent told at 04:30 isn't asleep until 05:30
  assert.equal(legacyNextSeconds(il(4, 30), null), 30 * 60 + LEGACY_NEXT.margin);
  assert.equal(legacyNextSeconds(il(4, 30), pulled(ago(il(4, 30), 1))), 30 * 60 + LEGACY_NEXT.margin);
  // no work starts in the next hour: Friday after 15:00, Saturday, Saturday night
  assert.equal(legacyNextSeconds(il(15, 30, "2026-11-06"), null), nightWait);
  assert.equal(legacyNextSeconds(il(12, 0, "2026-11-07"), null), nightWait);
  assert.equal(legacyNextSeconds(il(23, 30, "2026-11-07"), null), nightWait);
  assert.equal(legacyNextSeconds(il(4, 30, "2026-11-08"), null), 30 * 60 + LEGACY_NEXT.margin, "Sunday morning");
  assert.equal(legacyNextSeconds(il(14, 50, "2026-11-06"), null), dayWait, "Friday before 15:00 is work");

  // whatever the state, never above what the agent believes (2 hours)
  for (let h = 0; h < 24; h++) for (const box of [null, pulled(null), pulled(ago(il(h), 10)), pulled(ago(il(h), 10), { backlog: true })]) assert.ok(legacyNextSeconds(il(h), box) <= 7200);
});

test("the real cadence, on the task's minutes: a hello every 15 minutes by day and every 60 off hours, not 16 and 61, whatever the reply took", () => {
  // the task starts on the minute and reaches the bell check about a second later. The hello's reply takes 0.5 s, 2 s, or 30 s with a mail pull inside
  const gaps = (from: Date, tookSeconds: number, count: number) => {
    const out: number[] = [];
    let last = from.getTime();
    let nextAt = last + tookSeconds * 1000 + legacyNextSeconds(new Date(last + tookSeconds * 1000), null) * 1000;
    for (let tick = last + 60_000; out.length < count; tick += 60_000) {
      if (tick + 1000 < nextAt) continue; // the agent's check: $left -le 0
      out.push((tick - last) / 60_000);
      last = tick;
      nextAt = tick + tookSeconds * 1000 + legacyNextSeconds(new Date(tick + tookSeconds * 1000), null) * 1000;
    }
    return out;
  };
  for (const took of [0.5, 2, 30]) {
    assert.deepEqual(gaps(il(10), took, 8), Array(8).fill(15), `by day, reply in ${took} s`);
    assert.deepEqual(gaps(il(0), took, 4), Array(4).fill(60), `at night, reply in ${took} s`);
  }
});

/**
 * יממה של הסוכן, בדקות של המשימה: בכל דקה הוא פונה רק אם הגיע הזמן שאמרו לו. המשיכה לפי התנאים של pullGmail.
 * helloEvery = פנייה כל דקה, כמו שהיה עד היום
 */
function simulate(from: Date, hours: number, opts: { helloEveryMinute?: boolean; mails?: number; mailsAt?: Date } = {}) {
  const LIMIT = 6;
  const PULL_TAKES = 20_000;
  let mails = 0;
  let lastPull = ago(from, 30 * 60);
  let backlog = false;
  let nextAt = 0;
  let hellos = 0;
  let worstAge = 0;
  let drained: Date | null = null;
  const pullsAt: Date[] = [];
  for (let minute = 0; minute < hours * 60; minute++) {
    const now = new Date(from.getTime() + minute * 60_000);
    if (opts.mailsAt && opts.mails && now.getTime() === opts.mailsAt.getTime()) {
      mails = opts.mails;
      backlog = false;
      lastPull = now; // "משוך עכשיו" שהשאיר תור
      backlog = true;
      nextAt = 0; // הצלצול של האתר
    }
    worstAge = Math.max(worstAge, now.getTime() - lastPull.getTime());
    if (!opts.helloEveryMinute && now.getTime() < nextAt) continue;
    hellos += 1;
    let answered = now.getTime() + 500;
    if (now.getTime() - lastPull.getTime() > 3_600_000 || (backlog && now.getTime() - lastPull.getTime() > 120_000)) {
      pullsAt.push(now);
      const hadBacklog = mails > 0;
      mails = Math.max(0, mails - LIMIT);
      backlog = mails > 0;
      if (hadBacklog && !mails) drained = now;
      lastPull = new Date(now.getTime() + PULL_TAKES);
      answered = lastPull.getTime() + 500;
    }
    nextAt = answered + legacyNextSeconds(new Date(answered), pulled(lastPull, { backlog })) * 1000;
  }
  return { hellos, worstAgeMinutes: worstAge / 60_000, pulls: pullsAt.length, drained };
}

test("a whole working day by the rules: about 78 hellos instead of 1,440, mail no later than today by more than a few minutes, and a backlog drains at today's pace", () => {
  const wed = il(0);
  const now = simulate(wed, 24);
  const today = simulate(wed, 24, { helloEveryMinute: true });
  assert.equal(today.hellos, 1440);
  assert.ok(now.hellos >= 76 && now.hellos <= 85, `about 78 hellos a working day: ${now.hellos}`);
  assert.ok(now.worstAgeMinutes <= 65, `the last pull is never older than about 65 minutes: ${now.worstAgeMinutes}`);
  assert.ok(now.worstAgeMinutes - today.worstAgeMinutes <= 3, `no later than today by more than a few minutes: ${now.worstAgeMinutes} against ${today.worstAgeMinutes}`);
  assert.ok(Math.abs(now.pulls - today.pulls) <= 1, `as many pulls: ${now.pulls} against ${today.pulls}`);

  // 60 mails waiting after a manual pull at 10:00: drained at the same pace, day and night
  for (const at of [il(10), il(1)]) {
    const before = simulate(ago(at, 3600), 4, { helloEveryMinute: true, mails: 60, mailsAt: at });
    const after = simulate(ago(at, 3600), 4, { mails: 60, mailsAt: at });
    assert.ok(before.drained && after.drained, "the backlog drained");
    const lateBy = (after.drained!.getTime() - before.drained!.getTime()) / 60_000;
    assert.ok(lateBy <= 3, `drained within a few minutes of today: ${lateBy}`);
  }
});

test("the window: between hellos it isn't overdue, day or night; past the promise it is", () => {
  const minutes = (m: number, now: Date) => ago(now, m * 60);
  const day = il(11);
  assert.equal(legacyAgentOverdue(null, day), false, "never connected isn't 'late'");
  assert.equal(legacyAgentOverdue(minutes(2, day), day), false);
  assert.equal(legacyAgentOverdue(minutes(16, day), day), false, "15 minutes + a minute of the task");
  assert.equal(legacyAgentOverdue(minutes(20, day), day), false, "and a mail pull inside the hello");
  assert.equal(legacyAgentOverdue(minutes(22, day), day), true);
  const night = il(2);
  assert.equal(legacyAgentOverdue(minutes(61, night), night), false, "an hour + a minute of the task");
  assert.equal(legacyAgentOverdue(minutes(65, night), night), false);
  assert.equal(legacyAgentOverdue(minutes(67, night), night), true);
  // the window is the one given when it was last seen: at 05:20 an agent last seen at 04:30 was told the night's wait
  assert.equal(legacyAgentOverdue(il(4, 30), il(5, 20)), false);
  // last seen at 22:50 with 15 minutes: at 23:05 it's fine, at 23:15 it's late although it's night now
  assert.equal(legacyAgentOverdue(il(22, 50), il(23, 5)), false);
  assert.equal(legacyAgentOverdue(il(22, 50), il(23, 15)), true);
  // last_seen is written before the mail pull, the reply after it: a hello at 22:59 may well have been told the night's wait. A healthy agent isn't called late at 23:30
  assert.equal(legacyAgentOverdue(il(22, 59), il(23, 30)), false);
  assert.equal(legacyAgentOverdue(il(14, 58, "2026-11-06"), il(15, 40, "2026-11-06")), false, "Friday, the same");
  assert.equal(legacyAgentOverdue(il(22, 59), il(0, 10, "2026-11-05")), true, "past the night's promise it is late");
});

async function setup() {
  const uid = `lb-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: `מפעל פעמון ${uid}` }));
  const { token } = must(await legacyApi.createLegacyToken());
  const tail = Math.floor(Math.random() * 90000) + 10000;
  const no = { job: `2${tail}`, other: `3${tail}` };
  const oldJob = (poid: string) => ({ POUID: `pu-${poid}`, POID: poid, CatalogID: "BOX1", RequestedQty: 1000, Status: "Created", Created: "2026-10-01T10:00:00", AvailTime: "2026-10-01T10:00:00", UserID: "tom", RequestedDate: "2026-12-01T00:00:00", CustomerName: "לקוח בדיקה" });
  await applyBatch(p.plantId, "live", {
    runId: "import",
    first: true,
    last: true,
    users: [{ UserUID: "u1", UserID: "tom", Description: "the owner" }],
    catalog: [{ CatalogUID: "c1", CatalogID: "BOX1", Description: "קופסה", Created: "2020-01-01T00:00:00" }],
    pos: [oldJob(no.job), oldJob(no.other)] as LegacyBatch["pos"],
  });
  await raw(`update legacy_sync set mode = $2 where plant_id = $1`, [p.plantId, LEGACY_STANDALONE]);
  const job = async (poid: string) => (await raw(`select id, legacy_sync from work_orders where plant_id = $1 and legacy_no = $2`, [p.plantId, poid]))[0] as { id: string; legacy_sync: boolean };
  const post = async (action: string, body: unknown = { computer: "T" }, key = token) => {
    const res = await handleLegacySync(new Request(`http://t/api/legacy-sync/${action}`, { method: "POST", headers: { authorization: `Bearer ${key}`, "content-type": "application/json" }, body: JSON.stringify(body) }), action);
    return { status: res.status, body: (await res.json()) as Hello };
  };
  const hello = async () => (await post("hello")).body;
  const mode = (m: string) => raw(`update legacy_sync set mode = $2 where plant_id = $1`, [p.plantId, m]);
  const tokenHash = async () => ((await raw(`select token_hash from legacy_sync where plant_id = $1`, [p.plantId]))[0] as { token_hash: string }).token_hash;
  return { plantId: p.plantId, uid, token, no, job, post, hello, mode, tokenHash };
}

/** מי שמקבל את הצלצול במקום ntfy */
function bell() {
  const rung: string[] = [];
  setLegacyBellPublisher((topic) => {
    rung.push(topic);
  });
  return rung;
}
/** הצלצול רץ ברקע: עוד פקודה למסד ועוד רגע, ואז רואים מה קרה */
const settle = async () => {
  for (let i = 0; i < 3; i++) await raw(`select 1`);
  await new Promise((r) => setTimeout(r, 60));
};

test("hello by mode: standalone carries next and the topic; any other mode is exactly as today", async () => {
  const s = await setup();
  for (const mode of ["live", "dry", "off"]) {
    await s.mode(mode);
    const reply = await s.hello();
    assert.deepEqual(Object.keys(reply).sort(), ["mode", "refresh", "reset"], mode);
    assert.equal(reply.mode, mode);
  }
  await s.mode(LEGACY_STANDALONE);
  const before = Math.floor(Date.now() / 1000);
  const reply = await s.hello();
  const after = Math.floor(Date.now() / 1000);
  assert.deepEqual(Object.keys(reply).sort(), ["bell", "bellSince", "mode", "next", "refresh", "reset"]);
  assert.deepEqual([reply.mode, reply.refresh, reply.reset], [LEGACY_STANDALONE, [], null]);
  const now = new Date();
  if (isWorkTime(now)) assert.equal(reply.next, LEGACY_NEXT.work - LEGACY_NEXT.early, "no mailbox, by day");
  else assert.ok(reply.next! > 0 && reply.next! <= 3600, `no mailbox, off hours: ${reply.next}`);
  // the topic: its own prefix, a hash of the agent's key, not the Hashavshevet agent's
  assert.match(reply.bell!, /^gf-legacy-[0-9a-f]{32}$/);
  assert.equal(reply.bell, await legacyBellTopic(await s.tokenHash()));
  assert.ok(!reply.bell!.includes(s.token.slice(4, 20)), "the key isn't in the topic");
  // a ring after this hello has a time from here on. A little before now, for the clock of the bell
  assert.ok(reply.bellSince! <= after - 5, `a little before now: ${after - reply.bellSince!} s`);
  assert.ok(reply.bellSince! >= before - 30);
});

test("a manager's request rings the agent, on every path that asks for a job, after the request is saved", async () => {
  const s = await setup();
  const rung = bell();
  try {
    const topic = (await s.hello()).bell!;
    assert.deepEqual(rung, [], "a hello rings nothing");
    const wo = await s.job(s.no.job);
    const seenAtRing: unknown[] = [];
    setLegacyBellPublisher(async (t) => {
      rung.push(t);
      seenAtRing.push(((await raw(`select count(*)::int as n from legacy_refresh where plant_id = $1`, [s.plantId]))[0] as { n: number }).n);
    });

    // from the compare screen: "לבקש אותה מהישנה עכשיו"
    must(await legacyApi.legacyReconcile({ kind: "fetch", woId: wo.id, orderId: "", poids: [s.no.job], note: "" }));
    await settle();
    assert.deepEqual(rung, [topic]);
    assert.deepEqual(seenAtRing, [1], "the request was already there when the bell rang");
    assert.deepEqual((await s.hello()).refresh, [s.no.job], "and the agent gets it");

    // "לחזור להיות כמו בישנה", from the compare and from its row button
    const other = await s.job(s.no.other);
    await raw(`update work_orders set legacy_sync = false where id = $1`, [other.id]);
    must(await legacyApi.legacyReconcile({ kind: "follow_old", woId: other.id, orderId: "", poids: [], note: "" }));
    await settle();
    assert.equal(rung.length, 2, "follow_old");
    await raw(`update work_orders set legacy_sync = false where id = $1`, [other.id]);
    must(await revertToLegacy({ kind: "resync", woId: other.id }));
    await settle();
    assert.equal(rung.length, 3, "resync");

    // "ליצור מחדש כמו בישנה"
    must(await legacyApi.legacyReconcile({ kind: "reimport", woId: "", orderId: "", poids: [`9${s.no.job}`], note: "" }));
    await settle();
    assert.equal(rung.length, 4, "reimport");

    // a decision that asks nothing of the agent doesn't ring
    must(await legacyApi.legacyReconcile({ kind: "keep", woId: wo.id, orderId: "", poids: [s.no.job], note: "" }));
    await settle();
    assert.equal(rung.length, 4, "keep");
    assert.ok(rung.every((t) => t === topic));
  } finally {
    setLegacyBellPublisher(null);
  }
});

test("no ring and no next outside standalone", async () => {
  const s = await setup();
  const rung = bell();
  try {
    const wo = await s.job(s.no.job);
    for (const mode of ["live", "dry", "off"]) {
      await s.mode(mode);
      must(await legacyApi.legacyReconcile({ kind: "fetch", woId: wo.id, orderId: "", poids: [s.no.job], note: "" }));
      await settle();
      assert.deepEqual(rung, [], mode);
      assert.equal((await s.hello()).next, undefined, mode);
    }
    // the same request in standalone does ring: the wait above was long enough to see it
    await s.mode(LEGACY_STANDALONE);
    must(await legacyApi.legacyReconcile({ kind: "fetch", woId: wo.id, orderId: "", poids: [s.no.job], note: "" }));
    await settle();
    assert.equal(rung.length, 1);
  } finally {
    setLegacyBellPublisher(null);
  }
});

test("the bell never fails or delays the request: a publisher that throws, rejects or hangs changes nothing", async () => {
  const s = await setup();
  const wo = await s.job(s.no.job);
  const ask = () => legacyApi.legacyReconcile({ kind: "fetch", woId: wo.id, orderId: "", poids: [s.no.job], note: "" });
  try {
    setLegacyBellPublisher(() => {
      throw new Error("ntfy down");
    });
    must(await ask());
    await settle();
    setLegacyBellPublisher(() => Promise.reject(new Error("ntfy down")));
    must(await ask());
    await settle();
    let hung = 0;
    setLegacyBellPublisher(() => {
      hung += 1;
      return new Promise(() => undefined);
    });
    const started = Date.now();
    must(await ask());
    assert.ok(Date.now() - started < 3000, `the request didn't wait for the bell: ${Date.now() - started} ms`);
    await settle();
    assert.equal(hung, 1, "the bell was tried");
    assert.deepEqual((await s.hello()).refresh, [s.no.job], "the request stands: the next hello brings it");
  } finally {
    setLegacyBellPublisher(null);
  }
});

test("the topic isn't logged and isn't on any screen; a new key replaces it", async () => {
  const s = await setup();
  const rung = bell();
  const logged: string[] = [];
  const real = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  for (const k of ["log", "warn", "error", "info"] as const) console[k] = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
  try {
    const topic = (await s.hello()).bell!;
    const wo = await s.job(s.no.job);
    const answer = must(await legacyApi.legacyReconcile({ kind: "fetch", woId: wo.id, orderId: "", poids: [s.no.job], note: "" }));
    await settle();
    assert.deepEqual(rung, [topic]);
    assert.ok(!JSON.stringify(answer).includes(topic), "not in the answer to the manager");
    assert.ok(!JSON.stringify(must(await legacyApi.getLegacySync())).includes(topic), "not on the old-system panel");
    assert.ok(!JSON.stringify(await diagnoseJob(s.plantId, { woId: wo.id })).includes(topic), "not in the job's check");
    assert.ok(!logged.some((l) => l.includes(topic)), "not in the server log");

    const { token } = must(await legacyApi.createLegacyToken());
    const fresh = (await s.post("hello", { computer: "T" }, token)).body;
    assert.notEqual(fresh.bell, topic, "a new key, a new topic");
    assert.equal(fresh.mode, LEGACY_STANDALONE, "a new key doesn't change the state");
    assert.equal((await s.post("hello")).status, 401, "the old key is gone");
  } finally {
    Object.assign(console, real);
    setLegacyBellPublisher(null);
  }
});

test("a bell that stays dead shows: the agent's failed polls reach the panel, by the hello; quiet again when they stop", async () => {
  const s = await setup();
  const say = (bellFails?: unknown) => s.post("hello", { computer: "T", bellFails });
  const trouble = async () => must(await legacyApi.getLegacySync()).bellTrouble;
  await s.hello();
  assert.deepEqual(await trouble(), []);
  await say(BELL_POLL_WARN - 1);
  assert.deepEqual(await trouble(), [], "a blip says nothing");
  await say(BELL_POLL_WARN);
  const [line] = await trouble();
  assert.match(line ?? "", /הפעמון לא עונה ל־Gold-server/);
  assert.match(line ?? "", /3 פעמים/);
  assert.match(line ?? "", /כל דקה/);
  // an old agent, or a manual run, sends nothing. Nonsense is nothing
  await say(50);
  await say();
  assert.deepEqual(await trouble(), []);
  for (const bad of ["many", -3, 1.5, null]) {
    await say(bad);
    assert.deepEqual(await trouble(), [], String(bad));
  }
  // only in standalone
  await say(50);
  await s.mode("live");
  assert.deepEqual(await trouble(), []);
  await s.mode(LEGACY_STANDALONE);
});

test("a ring ntfy refuses shows: its status on the panel and in the log, never the topic; the next ring that passes clears it", async () => {
  const s = await setup();
  const wo = await s.job(s.no.job);
  const ask = () => legacyApi.legacyReconcile({ kind: "fetch", woId: wo.id, orderId: "", poids: [s.no.job], note: "" });
  const trouble = async () => must(await legacyApi.getLegacySync()).bellTrouble;
  const logged: string[] = [];
  const real = { warn: console.warn };
  console.warn = (...a: unknown[]) => void logged.push(a.map(String).join(" "));
  const realFetch = globalThis.fetch;
  const hadVercel = process.env.VERCEL;
  const sent: { url: string; body: string }[] = [];
  let status = 429;
  try {
    const topic = (await s.hello()).bell!;
    // the real publisher, with ntfy's answer played here: nothing leaves this machine
    process.env.VERCEL = "1";
    setLegacyBellPublisher(null);
    globalThis.fetch = (async (url: string, init: { body: string }) => {
      sent.push({ url: String(url), body: init.body });
      return new Response("{}", { status });
    }) as unknown as typeof fetch;

    must(await ask());
    await settle();
    assert.equal(sent.length, 1, "it went to the bell");
    assert.equal(sent[0]!.url, "https://ntfy.sh/", "the topic isn't in the address");
    assert.equal(JSON.parse(sent[0]!.body).topic, topic);
    const [line] = await trouble();
    assert.match(line ?? "", /הצלצול האחרון לפעמון נכשל/);
    assert.match(line ?? "", /429/);
    assert.match(line ?? "", /כרבע שעה בשעות העבודה/);
    assert.ok(logged.some((l) => l.includes("429")), "and in the server log");
    assert.ok(!logged.some((l) => l.includes(topic)), "the topic isn't in the log");
    assert.ok(!JSON.stringify(must(await legacyApi.getLegacySync())).includes(topic), "or on the panel");

    status = 200;
    must(await ask());
    await settle();
    assert.equal(sent.length, 2);
    assert.deepEqual(await trouble(), [], "a ring that passes clears it");

    // no answer at all: a fixed text, not the error's, which could carry anything
    globalThis.fetch = (async () => {
      throw new Error(`connect failed ${topic}`);
    }) as unknown as typeof fetch;
    must(await ask());
    await settle();
    const [gone] = await trouble();
    assert.match(gone ?? "", /לא ענה/);
    assert.ok(!gone!.includes(topic));
    assert.ok(!logged.some((l) => l.includes(topic)));

    // what a test publisher throws is treated the same
    globalThis.fetch = realFetch;
    setLegacyBellPublisher(() => {
      throw new BellRefused(503);
    });
    must(await ask());
    await settle();
    assert.match((await trouble())[0] ?? "", /503/);
  } finally {
    globalThis.fetch = realFetch;
    if (hadVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = hadVercel;
    console.warn = real.warn;
    setLegacyBellPublisher(null);
  }
});

/** תיבה מדומה: כמה מיילים היא מחזירה, וכמה פעמים פתחו אותה. קריאת המייל עצמו נכשלת: כאן בודקים רק מתי המשיכה רצה */
function inbox() {
  const box = { opened: 0, waiting: 0 };
  const client: InboxClient = {
    uidValidity: 7,
    async listNew(_after, limit) {
      return Array.from({ length: Math.min(box.waiting, limit) }, (_, i) => i + 1);
    },
    async fetch() {
      throw new Error("not in this test");
    },
    async label() {},
    async findUid() {
      return null;
    },
    async trash() {},
    async close() {},
  };
  setInboxOpener(async () => {
    box.opened += 1;
    return client;
  });
  return box;
}

test("the mail pull is the hello's heartbeat: next follows the real pull, the hour and the backlog; a manual pull that leaves a backlog and connecting the box ring", async () => {
  const s = await setup();
  const box = inbox();
  const rung = bell();
  try {
    const topic = (await s.hello()).bell!;
    const ceiling = () => (isWorkTime(new Date()) ? 900 : 3600) + 120; // up to 2 minutes more, to land on the pull
    must(await api.connectGmail({ address: "user4@example.com", password: "abcdefghijklmnop" }));
    await settle();
    assert.deepEqual(rung, [topic], "a box just connected doesn't wait for the next hello");
    const setLast = (sql: string) => raw(`update mailboxes set last_pull_at = now() - ${sql}::interval, pull_started_at = null where plant_id = $1 and source = 'gmail'`, [s.plantId]);
    const opened = box.opened; // connecting opens the box to check the password

    // never pulled: this hello pulls. Six waiting is the hello's limit, so a backlog: the next one after 2 minutes
    box.waiting = 6;
    const first = await s.hello();
    assert.equal(box.opened, opened + 1, "the hello pulled");
    assert.ok(first.next! >= 120 && first.next! <= 125, `after 2 minutes: ${first.next}`);
    const again = await s.hello();
    assert.equal(box.opened, opened + 1, "not due yet");
    assert.ok(again.next! >= 115 && again.next! <= 125, `still about 2 minutes: ${again.next}`);

    // 3 minutes later the backlog goes on; nothing left: back to the long wait
    box.waiting = 0;
    await setLast("'3 minutes'");
    const drained = await s.hello();
    assert.equal(box.opened, opened + 2);
    assert.ok(drained.next! > 125 && drained.next! <= ceiling(), `the long wait: ${drained.next}`);

    // 59 minutes after the last pull: no pull, and the next hello lands just after the hour
    await setLast("'59 minutes'");
    const soon = await s.hello();
    assert.equal(box.opened, opened + 2, "not due");
    assert.ok(soon.next! >= 60 && soon.next! <= 65, `just after the hour: ${soon.next}`);
    // 61 minutes: it pulls
    await setLast("'61 minutes'");
    await s.hello();
    assert.equal(box.opened, opened + 3);

    // a pull still running holds the next one
    await raw(`update mailboxes set last_pull_at = now() - interval '2 hours', pull_started_at = now() - interval '1 minute' where plant_id = $1 and source = 'gmail'`, [s.plantId]);
    const held = await s.hello();
    assert.equal(box.opened, opened + 3, "one pull at a time");
    assert.ok(held.next! >= 835 && held.next! <= 845, `15 minutes from the start of the pull: ${held.next}`);

    // a disconnected box doesn't shorten anything
    await raw(`update mailboxes set status = 'disconnected', pull_started_at = null where plant_id = $1 and source = 'gmail'`, [s.plantId]);
    const off = await s.hello();
    assert.ok(off.next! > 125, `no box: ${off.next}`);
    await raw(`update mailboxes set status = 'connected', last_pull_at = now() - interval '5 minutes' where plant_id = $1 and source = 'gmail'`, [s.plantId]);

    // "משוך עכשיו" that leaves mail waiting: today's agent would go on in 3 minutes, so it rings. One that finishes doesn't
    rung.length = 0;
    box.waiting = 0;
    must(await api.pullGmailNow());
    await settle();
    assert.deepEqual(rung, [], "nothing left");
    box.waiting = PULL_LIMIT;
    must(await api.pullGmailNow());
    await settle();
    assert.deepEqual(rung, [topic], "a backlog");
    // a pull from the hello itself doesn't ring: the reply already says when
    rung.length = 0;
    await setLast("'61 minutes'");
    box.waiting = 6;
    await s.hello();
    await settle();
    assert.deepEqual(rung, []);
  } finally {
    setLegacyBellPublisher(null);
    setInboxOpener(null);
  }
});

test("the panel: not called late between hellos; late only past the promise, and only in standalone", async () => {
  const s = await setup();
  const seen = (sql: string) => raw(`update legacy_sync set last_seen = now() - ${sql}::interval where plant_id = $1`, [s.plantId]);
  assert.equal(must(await legacyApi.getLegacySync()).agentOverdue, false, "never connected");
  await s.hello();
  assert.equal(must(await legacyApi.getLegacySync()).agentOverdue, false, "just now");
  await seen("'14 minutes'");
  assert.equal(must(await legacyApi.getLegacySync()).agentOverdue, false, "between hellos, day or night");
  await seen("'3 hours'");
  assert.equal(must(await legacyApi.getLegacySync()).agentOverdue, true, "past any promise");
  await s.mode("live");
  assert.equal(must(await legacyApi.getLegacySync()).agentOverdue, false, "another mode: as today, no verdict");
  await s.mode(LEGACY_STANDALONE);
});

test("what the screen promises is true on the real path: the bell in about 2 minutes, and what happens if it doesn't work", async () => {
  const s = await setup();
  const wo = await s.job(s.no.job);
  const offer = (await diagnoseJob(s.plantId, { woId: wo.id })).actions.find((a) => a.kind === "fetch")!;
  assert.match(offer.effect, /בדרך כלל תוך 2 דקות/);
  // Friday from 15:00 until Sunday 05:00 is off hours too (isWorkTime), so "by day" and "at night" wouldn't be true
  const noBell = /עד כרבע שעה בשעות העבודה, עד כשעה מחוץ להן/;
  assert.match(offer.effect, noBell);
  assert.ok(!offer.effect.includes("תוך דקות"), "the old promise is gone");
  const answer = must(await legacyApi.legacyReconcile({ kind: "fetch", woId: wo.id, orderId: "", poids: [s.no.job], note: "" }));
  assert.match(answer.text, /בדרך כלל תוך 2 דקות/);
  assert.match(answer.text, noBell, "the reply says what a longer wait means, so nobody presses again");
  // the second way to ask: a row on the open screen with no job here
  const { id: rowId } = must(await api.createOrder({ jobNo: `7${s.no.job}`, orderNo: `PO-${s.no.job}`, customer: "לקוח בדיקה", itemCode: "BOX1", description: "קופסה", qty: 100, gross: 100, dueDate: "2026-12-01" }));
  const lgo = `lgo-${s.plantId}-7${s.no.job}`;
  await raw(`update orders set id = $2 where id = $1`, [rowId, lgo]);
  const rowOffer = (await diagnoseJob(s.plantId, { orderId: lgo })).actions.find((a) => a.kind === "fetch")!;
  assert.match(rowOffer.effect, /בדרך כלל תוך 2 דקות/);
  assert.match(rowOffer.effect, noBell);
  // while the sync writes, the agent still comes every minute
  await s.mode("live");
  const live = (await diagnoseJob(s.plantId, { woId: wo.id })).actions.find((a) => a.kind === "fetch")!;
  assert.match(live.effect, /תוך דקות/);
  await s.mode(LEGACY_STANDALONE);
});

test("update-agent.cmd: only the new agent passes, and nothing changes before the check; plain ASCII for cmd.exe; the agent file keeps its BOM", () => {
  const cmd = readFileSync("public/legacy/update-agent.cmd", "utf8");
  const agent = readFileSync("public/legacy/sync-agent.ps1");
  assert.deepEqual([...agent.subarray(0, 3)], [0xef, 0xbb, 0xbf], "BOM for Hebrew in PowerShell 5.1");
  const marker = cmd.match(/Select-String -Path sync-agent\.new\.ps1 -Pattern "([^"]+)"/)?.[1] ?? "";
  assert.notEqual(marker, "AddRefresh", "the agent on the site today has that one too");
  assert.ok(marker && agent.toString("utf8").includes(marker), `the new agent has the marker: ${marker}`);
  assert.ok(cmd.indexOf("Select-String") < cmd.indexOf("Copy-Item"), "the backup isn't touched before the check");
  assert.ok(cmd.indexOf("Select-String") < cmd.indexOf("Move-Item"));
  assert.ok([...cmd].every((c) => c.charCodeAt(0) < 128), "plain ASCII for cmd.exe");
  assert.match(cmd, /about every 15 minutes in work hours, about every hour off hours/, "what the window promises is what isWorkTime does");
  const panel = readFileSync("src/modules/legacy/ui/legacy-sync-panel.tsx", "utf8");
  assert.match(panel, /בערך כל רבע שעה בשעות העבודה ובערך כל שעה מחוץ להן/);
});

test("a reinstall with a new key forgets the old topic, before the task is registered: otherwise the agent waits up to an hour on a topic nobody rings", () => {
  const install = readFileSync("scripts/legacy/install-sync-agent.ps1");
  assert.deepEqual([...install.subarray(0, 3)], [0xef, 0xbb, 0xbf], "BOM for Hebrew in PowerShell 5.1");
  const text = install.toString("utf8");
  const forget = text.search(/Remove-Item \(Join-Path \$here "sync-agent\.bell\.json"\)/);
  assert.ok(forget > 0, "the installer removes the bell file");
  assert.ok(forget < text.indexOf("Register-ScheduledTask"));
});
