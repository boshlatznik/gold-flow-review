// Neon נרדם (מפרט 03a, 22.11.2026): cron המייל פעם בשעה מחוץ לשעות העבודה, לשוניות ברקע לא שואלות את השרת, ויומן [db-night] מראה מי עוד מעיר את המסד.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createNightLogger, nightRoute } from "@/lib/db-night";
import { CRON_JITTER_MS, OFF_HOURS_MAIL_PULL_MS, shouldRunMailPull, skipLine } from "@/lib/mes/rules/cron-gate";

// שעון ישראל בחורף = UTC+2
const tuesdayDay = new Date("2026-11-24T08:00:00Z"); // שלישי 10:00
const tuesdayNight = new Date("2026-11-24T00:00:00Z"); // שלישי 02:00
const fridayEvening = new Date("2026-11-27T14:00:00Z"); // שישי 16:00
const saturdayNoon = new Date("2026-11-28T10:00:00Z");

test("mail pull cron: every 10 minutes in work hours; off hours at most once an hour; unknown last run runs (fail open)", () => {
  assert.equal(shouldRunMailPull(tuesdayDay, tuesdayDay.getTime() - 60_000), true, "work hours: always");
  for (const night of [tuesdayNight, fridayEvening, saturdayNoon]) {
    assert.equal(shouldRunMailPull(night, null), true, "last run unknown");
    assert.equal(shouldRunMailPull(night, night.getTime() - 10 * 60_000), false, "10 minutes ago");
    assert.equal(shouldRunMailPull(night, night.getTime() - (OFF_HOURS_MAIL_PULL_MS - 2 * CRON_JITTER_MS)), false, "two minutes under an hour");
    assert.equal(shouldRunMailPull(night, night.getTime() - (OFF_HOURS_MAIL_PULL_MS - 1000)), true, "a second under an hour: the cron's own jitter, not a new hour");
    assert.equal(shouldRunMailPull(night, night.getTime() - OFF_HOURS_MAIL_PULL_MS), true, "an hour");
    assert.equal(shouldRunMailPull(night, Number.NaN), true, "garbage");
  }
});

test("mail pull cron: outside Vercel the gate runs the pull as before, and the route decides before it imports the pull or touches the database", async () => {
  const { mailPullGate } = await import("@/lib/mes/cron-gate.server");
  const gate = await mailPullGate(tuesdayNight);
  assert.equal(gate.run, true, "no runtime cache: fail open");
  await gate.mark();
  const route = readFileSync("src/routes/api/control/$.ts", "utf8");
  assert.ok(route.indexOf("mailPullGate()") > 0 && route.indexOf("mailPullGate()") < route.indexOf('import("@/lib/mes/mail/cron-pull.server")'), "the gate comes first");
  assert.match(route, /skipped: "off-hours"/);
});

test("three screens left open overnight poll only while visible (startPolling), not on a raw interval", () => {
  for (const f of ["src/components/trucks-panel.tsx", "src/routes/_app/ship.tsx", "src/routes/_app/ship-scan.tsx"]) {
    const src = readFileSync(f, "utf8");
    assert.doesNotMatch(src, /setInterval\(/, `${f} still has a raw setInterval`);
    assert.match(src, /startPolling\(/, f);
  }
});

test("[db-night]: nothing in work hours; one line per request at night with the path only; no request is throttled to once a minute", () => {
  const lines: string[][] = [];
  const log = createNightLogger((...a) => lines.push(a.map(String)));
  const req = { url: "https://gold-mes.vercel.app/api/print-agent/jobs?token=secret&x=1" };
  log(tuesdayDay, req);
  assert.deepEqual(lines, [], "work hours");
  log(tuesdayNight, req);
  log(tuesdayNight, req);
  assert.deepEqual(lines, [["[db-night]", "/api/print-agent/jobs"]], "once for the same request, no query string");
  log(tuesdayNight, { url: "https://gold-mes.vercel.app/_serverFn/abc123def" });
  assert.equal(lines.length, 2);
  assert.deepEqual(lines[1], ["[db-night]", "/_serverFn/abc123def"], "a server function keeps its id: that is what we are looking for");
  log(tuesdayNight, null);
  log(new Date(tuesdayNight.getTime() + 30_000), null);
  assert.equal(lines.filter((l) => l[1] === "(no-request)").length, 1, "throttled");
  log(new Date(tuesdayNight.getTime() + 61_000), null);
  assert.equal(lines.filter((l) => l[1] === "(no-request)").length, 2);
});

test("[db-night]: a link token or an id never reaches the log", () => {
  assert.equal(nightRoute("https://x.test/s/Zm9vYmFyYmF6MTIz?x=1"), "/s/:x");
  assert.equal(nightRoute("https://x.test/p/ABCDEF123456"), "/p/:x");
  assert.equal(nightRoute("https://x.test/lookup?q=190814"), "/lookup");
  assert.equal(nightRoute("https://x.test/ship/1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed"), "/ship/:x");
});

test("the Neon query runner announces night queries, and the PGlite path never does", () => {
  const db = readFileSync("src/lib/db.ts", "utf8");
  const neon = db.slice(db.indexOf("function createNeonSql"), db.indexOf("async function createPgliteSql"));
  assert.match(neon, /noteNightQuery\(\)/);
  assert.doesNotMatch(db.slice(db.indexOf("async function createPgliteSql")), /noteNightQuery/);
});

test("mail pull cron (CTO decision on #88): a skip writes one [mail-pull] line without touching the database; a tick that passes always marks the gate, on 'not due' and on an error too", () => {
  const line = skipLine(tuesdayNight);
  assert.ok(line.startsWith("[mail-pull] {") && !line.includes("\n"));
  assert.deepEqual(JSON.parse(line.slice("[mail-pull] ".length)), { at: "2026-11-24T00:00:00.000Z", plants: 0, results: [], skipped: "off-hours" });

  // the gate interval is an hour (CTO), less a minute of cron jitter: the tick that is 60 minutes after the last pass passes even when it arrives a second early
  assert.equal(OFF_HOURS_MAIL_PULL_MS, 60 * 60_000);
  // 'not due' (or an error) marks the gate at the tick: the next ticks, 10 to 50 minutes later, are skipped without a database hit; 60 minutes later one passes
  const tick = tuesdayNight.getTime();
  for (const minutes of [10, 20, 30, 40, 50, 58]) assert.equal(shouldRunMailPull(new Date(tick + minutes * 60_000), tick), false, `${minutes} min after a marked tick`);
  assert.equal(shouldRunMailPull(new Date(tick + 60 * 60_000), tick), true, "60 minutes");
  assert.equal(shouldRunMailPull(new Date(tick + 60 * 60_000 - 800), tick), true, "800 ms early (the 23.11 case)");

  const route = readFileSync("src/routes/api/control/$.ts", "utf8");
  // an error marks the gate: the mark is in a finally, not after the pull
  assert.match(route, /try \{\s*plants = await run\.step\("pull", [^\n]*\.cronMailPull\(\)[^\n]*\n\s*\} finally \{\s*await gate\.mark\(\);\s*\}/);
  assert.doesNotMatch(route, /shouldMarkRan/, "no conditional mark");
  // the skip answers before the pull module (and with it the database) is imported
  const skipAt = route.indexOf("console.log(skipLine(");
  assert.ok(skipAt > 0 && skipAt < route.indexOf('import("@/lib/mes/mail/cron-pull.server")'), "the skip is logged and returned before the pull is imported");
  const rules = readFileSync("src/lib/mes/rules/cron-gate.ts", "utf8");
  assert.doesNotMatch(rules, /from "@\/lib\/db"|getSql|\.server"/, "the gate rules and the skip line never reach the database");
});
