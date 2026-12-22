// שעון השרת בדפדפן: הפרש, serverNow, סף האזהרה, וה"ממתי בעבודה" שנשלח בזמן שרת כששעון ה־PC +20 יום / −שעה
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import { estimateOffset, resetServerClock, runElapsed, serverNow, setOffset, skewParts, skewWarn, syncServerClock } from "./server-clock.ts";
import { sinceAt, sinceHeld, sinceProblem, SINCE_BACK_DEFAULT } from "../lib/mes/rules/station-print.ts";

const SERVER = Date.UTC(2026, 11, 9, 10, 0, 0);
const DAY = 86_400_000;
afterEach(() => {
  resetServerClock();
  mock.timers.reset();
});

test("estimateOffset: RTT/2 and mid-second of the Date header", () => {
  // לקוח: 1000..1200 (RTT 200), שרת (Date מעוגל לשנייה) 5000 → אמצע השנייה 5500, אמצע הבקשה 1100
  assert.equal(estimateOffset(1000, 1200, 5000), 5500 - 1100);
  assert.equal(estimateOffset(1000, 1000, 1000), 500);
});

test("serverNow = client clock + offset; falls back to the client clock before the first measure", () => {
  mock.timers.enable({ apis: ["Date"], now: SERVER + 20 * DAY });
  assert.equal(serverNow(), SERVER + 20 * DAY);
  setOffset(-20 * DAY);
  assert.equal(serverNow(), SERVER);
  mock.timers.tick(5000);
  assert.equal(serverNow(), SERVER + 5000);
});

test("skewWarn threshold is 2 minutes, either direction", () => {
  assert.equal(skewWarn(0), false);
  assert.equal(skewWarn(120_000), false);
  assert.equal(skewWarn(120_001), true);
  assert.equal(skewWarn(-120_001), true);
  assert.equal(skewWarn(-20 * DAY), true);
  assert.deepEqual(skewParts(20 * DAY), { n: 20, unit: "d" });
  assert.deepEqual(skewParts(-3 * 3_600_000), { n: 3, unit: "h" });
  assert.deepEqual(skewParts(150_000), { n: 3, unit: "m" });
});

test("syncServerClock reads the Date header; a failed read keeps the old offset", async () => {
  let t = 1_000;
  const clock = () => (t += 100);
  const ok = (async () => new Response("{}", { headers: { date: new Date(SERVER).toUTCString() } })) as typeof fetch;
  assert.equal(await syncServerClock(ok, clock), true);
  const off = estimateOffset(1100, 1200, SERVER);
  const bad = (async () => new Response("x", { status: 500 })) as typeof fetch;
  assert.equal(await syncServerClock(bad, clock), false);
  const boom = (async () => {
    throw new Error("net");
  }) as typeof fetch;
  assert.equal(await syncServerClock(boom, clock), false);
  mock.timers.enable({ apis: ["Date"], now: 0 });
  assert.equal(serverNow(), off);
});

for (const [name, skew] of [["PC +20 days", 20 * DAY], ["PC −1 hour", -3_600_000]] as const) {
  test(`since value sent is server time when ${name}`, () => {
    mock.timers.enable({ apis: ["Date"], now: SERVER + skew });
    setOffset(-skew);
    const now = serverNow();
    assert.equal(now, SERVER);
    const picked = sinceAt(SINCE_BACK_DEFAULT, now);
    const sent = new Date(sinceHeld(picked, serverNow())).toISOString();
    assert.equal(sent, new Date(SERVER - 3_600_000).toISOString());
    assert.equal(sinceProblem(new Date(sent), new Date(SERVER)), "");
    // בלי התיקון (שעון ה־PC) הערך היה שגוי: +20 יום נדחה כ"בעתיד", −שעה נרשם שעתיים אחורה
    const raw = new Date(sinceHeld(sinceAt(SINCE_BACK_DEFAULT, Date.now()), Date.now()));
    assert.notEqual(raw.toISOString(), sent);
    if (skew > 0) assert.equal(sinceProblem(raw, new Date(SERVER)), "השעה בעתיד");
  });
}

test("runElapsed: normal, negative and over 24h are marked", () => {
  assert.deepEqual(runElapsed(SERVER, SERVER + 3_725_000), { text: "1:02:05", odd: false });
  assert.equal(runElapsed(SERVER, SERVER - 5000).odd, true);
  assert.equal(runElapsed(SERVER, SERVER - 5000).text, "0:00:00");
  assert.equal(runElapsed(SERVER, SERVER + 20 * DAY).odd, true);
  assert.equal(runElapsed(SERVER, SERVER + DAY).odd, false);
  assert.equal(runElapsed(NaN, SERVER).odd, true);
});
