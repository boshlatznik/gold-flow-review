// משיכת המייל מה־cron בלילה (המשך ל־#88): ה־gate של שעה והמשיכה של ה־cron שבשלה כבר אחרי 50 (dueAfterMinutes) נותנים משיכה כל ~60 דקות,
// ולא כל ~100. ה־cron בלבד משתמש ב־dueAfterMinutes: משיכה ידנית / ה־UI / הסוכן נשארים על שעה, ו"כפה" (force) תמיד מושכת.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { pullGmail, pullGmailIfDue, setInboxOpener, type InboxClient } from "@/lib/mes/mail/gmail.server";
import { CRON_JITTER_MS, CRON_PULL_DUE_AFTER_MIN, OFF_HOURS_MAIL_PULL_MS, shouldRunMailPull } from "@/lib/mes/rules/cron-gate";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

let opened = 0;
const inbox: InboxClient = {
  uidValidity: 4,
  async listNew() {
    return [];
  },
  async fetch() {
    throw new Error("none");
  },
  async label() {},
  async findUid() {
    return null;
  },
  async trash() {},
  async close() {},
};
setInboxOpener(async () => {
  opened += 1;
  return inbox;
});

async function plant(name: string) {
  const uid = `da-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  must(await api.connectGmail({ address: "user4@example.com", password: "abcdefghijklmnop" }));
  return p.plantId as string;
}
const setLastPull = (plantId: string, minutesAgo: number) =>
  raw(`update mailboxes set last_pull_at = now() - make_interval(mins => $2), pull_started_at = null, pull_backlog = false where plant_id = $1 and source = 'gmail'`, [plantId, minutesAgo]);
const boxRow = async (plantId: string) =>
  (await raw(`select last_pull_at::text as last_pull_at, pull_started_at::text as pull_started_at from mailboxes where plant_id = $1 and source = 'gmail'`, [plantId]))[0] as { last_pull_at: string; pull_started_at: string | null };

test("cron: a pull that is not due (49 minutes since the last one, asked after 50) opens no Gmail connection and writes nothing; at 51 minutes it pulls", async () => {
  const id = await plant("מפעל cron");
  await setLastPull(id, 49);
  const before = await boxRow(id);
  opened = 0;
  const notDue = await pullGmailIfDue(id, undefined, { dueAfterMinutes: CRON_PULL_DUE_AFTER_MIN });
  assert.equal(notDue?.ran, false);
  assert.equal(notDue?.skipped, "not-due");
  assert.equal(opened, 0, "no Gmail call");
  assert.deepEqual(await boxRow(id), before, "the mailbox row was not touched");

  await setLastPull(id, 51);
  const due = await pullGmailIfDue(id, undefined, { dueAfterMinutes: CRON_PULL_DUE_AFTER_MIN });
  assert.equal(due?.ran, true);
  assert.equal(opened, 1, "one Gmail call");
});

test("only the cron shortens the wait: the default pull, the agent's pullGmailIfDue without the option and a UI call stay at an hour; a manual pull (force) always pulls, even right after a pull", async () => {
  const id = await plant("מפעל ידני");
  await setLastPull(id, 55);
  opened = 0;
  assert.equal((await pullGmail(id, { limit: 6 })).ran, false, "55 minutes: not due for the default pull");
  assert.equal((await pullGmailIfDue(id))?.ran, false, "pullGmailIfDue without dueAfterMinutes (the legacy agent path): still an hour");
  assert.equal(opened, 0);
  await setLastPull(id, 0);
  assert.equal((await pullGmail(id, { force: true })).ran, true, "'pull now' ignores the wait");
  assert.equal((await pullGmail(id, { force: true, dueAfterMinutes: CRON_PULL_DUE_AFTER_MIN })).ran, true, "and the option does not change that");
  assert.equal(opened, 2);
  // the option cannot make a pull wait longer than an hour or run at once
  await setLastPull(id, 61);
  assert.equal((await pullGmail(id, { dueAfterMinutes: 500 })).ran, true, "capped at an hour");
  await setLastPull(id, 0);
  assert.equal((await pullGmail(id, { dueAfterMinutes: 0 })).ran, false, "at least a minute");
});

test("a pull that ended 59 minutes ago is due on the cron path and not due by default (the agent, the UI)", async () => {
  const id = await plant("מפעל 59");
  await setLastPull(id, 59);
  opened = 0;
  assert.equal((await pullGmailIfDue(id))?.ran, false, "default: an hour");
  assert.equal((await pullGmail(id, { limit: 6 })).ran, false, "default pull: an hour");
  assert.equal(opened, 0);
  assert.equal((await pullGmailIfDue(id, undefined, { dueAfterMinutes: CRON_PULL_DUE_AFTER_MIN }))?.ran, true, "cron: due after 50");
  assert.equal(opened, 1);
  const cron = readFileSync("src/lib/mes/mail/cron-pull.server.ts", "utf8");
  assert.match(cron, /pullGmailIfDue\(p\.plant_id, failure, \{ dueAfterMinutes: cronPullDueAfterMin\(now\) \}\)/, "the cron passes it");
  assert.equal(CRON_PULL_DUE_AFTER_MIN, 50);
  for (const file of ["src/lib/mes/api/gmail.ts", "src/modules/legacy/server/sync.server.ts"]) assert.doesNotMatch(readFileSync(file, "utf8"), /dueAfterMinutes/, `${file} keeps the hour`);
});

test("night cadence with 10-minute ticks (the cron calls, at :x0:17, a few seconds early or late): gate an hour, due after 50 → one pass an hour, every pass is due, a pull every 60 minutes; the settings before gave 100–120", () => {
  /** gate: marked on every tick that passes it; the pull ends 40 s after its tick and is due when more than dueAfter minutes have passed since that end */
  function simulate(gateMin: number, dueAfterMin: number, jitterSec: (k: number) => number, tolerance: number, hours = 12) {
    let lastMark: number | null = null;
    let lastPullEnd: number | null = null;
    const pulls: number[] = [];
    let passes = 0;
    let notDue = 0;
    for (let k = 0; k <= hours * 6; k++) {
      const t = k * 600 + 17 + jitterSec(k);
      if (lastMark !== null && t - lastMark < gateMin * 60 - tolerance) continue; // skipped without a database
      passes += 1;
      if (lastPullEnd === null || t > lastPullEnd + dueAfterMin * 60) {
        pulls.push(t);
        lastPullEnd = t + 40;
      } else notDue += 1;
      lastMark = t;
    }
    const gaps = [...new Set(pulls.slice(1).map((p, i) => Math.round((p - pulls[i]!) / 60)))];
    return { gaps, passesPerHour: passes / hours, notDue };
  }
  const gate = OFF_HOURS_MAIL_PULL_MS / 60_000;
  const tolerance = CRON_JITTER_MS / 1000;
  for (const jitter of [() => 0, (k: number) => (k % 3 === 0 ? 3 : 0), (k: number) => (k % 2 === 0 ? -3 : 4), (k: number) => ((k * 7) % 11) - 5]) {
    const r = simulate(gate, CRON_PULL_DUE_AFTER_MIN, jitter, tolerance);
    assert.deepEqual(r.gaps, [60]);
    assert.ok(r.passesPerHour <= 1.1, `passes ${r.passesPerHour}`);
    assert.equal(r.notDue, 0, "every pass is due");
  }
  assert.deepEqual(simulate(50, 60, () => 0, 0).gaps, [100], "gate 50 alone (#88 before this change)");
  assert.deepEqual(simulate(60, 60, () => 0, 0).gaps, [120], "main today");
  assert.notDeepEqual(simulate(60, CRON_PULL_DUE_AFTER_MIN, (k) => (k % 12 < 6 ? 1 : -1), 0).gaps, [60], "without the jitter tolerance a tick a second early is skipped and the pull slips to 70 (23.11, 00:20)");
  // and the gate itself: marked at a tick, the ticks 10–50 minutes later skip, the 60-minute one passes
  const t0 = new Date("2026-11-24T00:00:00Z");
  assert.equal(shouldRunMailPull(new Date(t0.getTime() + 50 * 60_000), t0.getTime()), false);
  assert.equal(shouldRunMailPull(new Date(t0.getTime() + 60 * 60_000), t0.getTime()), true);
});
