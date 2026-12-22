// הפעמון של סוכן חשבשבת: הסוכן לא שואל כל 15 שניות ביום ו־30 בלילה. הוא מאזין לפעמון (ntfy), והאתר מצלצל כשיש בקשה או תעודה.
// בעלים 4.11: "כן" לסוכן הזה בפעמון, אחרי ששמע שכשהפעמון נכשל דוח יכול לחכות עד 90 שניות במקום 15; "לא" לתוכנית בתשלום של ntfy.
// ntfy לא מבטיח זמינות, ולכן הכל נופל לבד: צלצול שאבד נראה למי ששאל כמו המתנה ארוכה, אף פעם לא כמו תקלה.
// הבדיקה מול ntfy האמיתי נעשית ידנית (הדיווח של הענף): כאן הפעמון מדומה, עם אותה התנהגות, והסוכן הוא הקובץ האמיתי ב־PowerShell.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as flag from "@/lib/mes/hash-sync-flag";
import * as rules from "@/lib/mes/rules/hash-query";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}
const sleep = (ms: number) => new Promise<void>((res) => setTimeout(res, ms));
/** מחכים לתנאי. performance.now: הבדיקות כאן מזיזות את Date.now */
async function until(check: () => boolean, ms = 3000, what = "the condition") {
  const started = performance.now();
  while (!check()) {
    if (performance.now() - started > ms) assert.fail(`timed out waiting for ${what}`);
    await sleep(10);
  }
}

const realNow = Date.now;
/** רק פעולות בזיכרון בזמן שהשעון זז: Postgres בתוך PGlite קורא את אותו שעון */
const clockAt = (ms: number) => {
  Date.now = () => realNow() + ms;
};

async function rig(plantName: string) {
  const hq = await import("@/lib/mes/hash-query.server");
  hq.useHashStore("memory");
  const uid = `bl-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName }));
  const { token } = must(await api.createHashToken());
  const post = async (action: string, body: unknown) => {
    const res = await hq.handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action);
    return (await res.json()) as Record<string, any>;
  };
  const woken: string[] = [];
  hq.useWakePublisher((topic) => woken.push(topic));
  const next = () => post("next", {});
  /** הסוכן בהמתנה ארוכה: הוא פנה, ואף דף לא פתוח */
  const asleep = async () => {
    hq.useHashStore("memory");
    const { wake } = await next();
    woken.length = 0;
    return wake as string;
  };
  /** עונה על מה שבתור, עד שהעבודה נגמרת */
  const whileAgent = async <T,>(work: Promise<T>, data: (kind: string) => unknown): Promise<T> => {
    let done = false;
    const loop = (async () => {
      while (!done) {
        for (const r of (await next()).requests as { id: string; params: { kind: string } }[]) await post("answer", { id: r.id, ok: true, data: data(r.params.kind) });
        await sleep(20);
      }
    })();
    try {
      return await work;
    } finally {
      done = true;
      await loop;
    }
  };
  const close = () => {
    Date.now = realNow;
    hq.useWakePublisher(null);
    hq.useHashStore(null);
  };
  return { hq, uid, plantId: p.plantId, post, next, woken, asleep, whileAgent, close };
}

test("rules: when to ring — an awake agent never, a sleeping one yes, and again when the last ring got no answer, but not while it is on its way", () => {
  const now = 1_000_000_000;
  const awake = now - 30_000; // הסימן "ער" פתוח
  const stale = now - (rules.AWAKE_SECONDS + 1) * 1000;
  // never rang: only the window decides
  assert.equal(rules.shouldRing(now, null, null, now - 50_000), true, "no window: asleep");
  assert.equal(rules.shouldRing(now, stale, null, now - 50_000), true, "the window closed");
  assert.equal(rules.shouldRing(now, awake, null, now - 500), false, "the agent calls every second");
  // it answered the last ring
  assert.equal(rules.shouldRing(now, awake, now - 20_000, now - 500), false, "awake and it answered: no ring");
  assert.equal(rules.shouldRing(now, stale, now - 200_000, now - 150_000), true, "it answered, long ago, and went back to the long wait");
  assert.equal(rules.shouldRing(now, awake, now - 20_000, now - 20_000), false, "a call at the same moment counts as an answer");
  // it did not answer the last ring
  assert.equal(rules.shouldRing(now, awake, now - 1000, now - 40_000), false, "the ring is on its way");
  assert.equal(rules.shouldRing(now, awake, now - rules.RING_AGAIN_SECONDS * 1000, now - 40_000), true, "the ring was lost: again, also with the window open");
  assert.equal(rules.shouldRing(now, stale, now - 1000, now - 40_000), false, "on its way, whatever the window says");
});

test("the wait: 90 s is below the queue's life, a full wait never reads as 'not connected' (the owner would get the pairing card), and a dead agent still shows", () => {
  assert.equal(rules.HASH_WAIT.awake, 1, "the 1 s mode stays in this branch");
  assert.ok(rules.HASH_WAIT.idle * 1000 < rules.HASH_QUEUE_LIFE_S * 1000);
  const now = new Date("2026-11-04T10:00:00Z");
  assert.equal(rules.hashAgentOnline(now, now.getTime() - (rules.HASH_WAIT.idle + 5) * 1000), true, "a full wait");
  assert.equal(rules.hashAgentOnline(now, now.getTime() - (rules.HASH_WAIT.idle + 40) * 1000), true, "and a slow report on top of it");
  assert.equal(rules.hashAgentOnline(now, now.getTime() - (rules.HASH_WAIT.idle * 2 + 20) * 1000), false, "two waits with no call");
  assert.equal(rules.hashAgentOnline(now, null), false);
});

test("a note rings (owner 1.11: 'בכל פעם שמופקת תעודה, נוצר שידור'): the flag is up first, so the woken agent starts hash-sync in seconds; an awake agent needs no ring; a broken or stuck bell never delays or fails the note", async () => {
  const f = await rig("מפעל צלצול תעודה");
  try {
    const order = ((await raw(`select id from orders where plant_id = $1 and job_no = '241101'`, [f.plantId]))[0] as { id: string }).id;
    const issue = async (qty: number) => must(await api.issueDelivery(must(await api.createDelivery({ lines: [{ orderId: order, qty }] })).id));

    const wake = await f.asleep();
    let upAtRing: boolean | null = null;
    f.hq.useWakePublisher(async (topic) => {
      upAtRing = await flag.hashSyncWanted(f.plantId);
      f.woken.push(topic);
    });
    await issue(10);
    await until(() => f.woken.length === 1, 3000, "the note's ring");
    assert.deepEqual(f.woken, [wake], "the plant's own topic");
    assert.equal(upAtRing, true, "woken before the flag it would find nothing, and wait 90 s");
    const told = await f.next();
    assert.equal(told.sync, true, "the agent starts hash-sync");
    assert.notEqual(told.wait, rules.HASH_WAIT.awake, "a note doesn't put the agent in the 1 s mode: 120 calls for nothing");

    // another note while the agent is in its long wait: it rings again
    f.woken.length = 0;
    await issue(10);
    await until(() => f.woken.length === 1, 3000, "the second note's ring");

    // the page is open and the agent answered: it calls every second and sees the flag. No ring
    must(await api.hashInfo());
    await f.next();
    f.woken.length = 0;
    await issue(10);
    await sleep(150);
    assert.deepEqual(f.woken, [], "already awake");

    // a bell that fails, or never answers: the note goes out, and the flag is up for the regular call
    for (const bad of [() => Promise.reject(new Error("ntfy down")), () => new Promise(() => {}), () => { throw new Error("no bell"); }] as (() => unknown)[]) {
      await f.asleep();
      let tried = false;
      f.hq.useWakePublisher(() => {
        tried = true;
        return bad();
      });
      const issued = await Promise.race([issue(10).then(() => "issued"), sleep(8000).then(() => "stuck")]);
      assert.equal(issued, "issued");
      await until(() => tried, 3000, "the attempt to ring");
      assert.equal((await f.next()).sync, true);
    }
  } finally {
    f.close();
  }
});

test("wantHashSync itself: returns without waiting for the bell, and with no agent known there is nobody to ring", async () => {
  const f = await rig("מפעל דגל");
  try {
    let rang = 0;
    f.hq.useWakePublisher(() => {
      rang++;
      return new Promise(() => {});
    });
    await flag.wantHashSync(f.plantId);
    await sleep(50);
    assert.equal(rang, 0, "the agent never called: no topic");
    assert.equal(await flag.hashSyncWanted(f.plantId), true);
    await f.asleep();
    await Promise.race([flag.wantHashSync(f.plantId), sleep(3000).then(() => assert.fail("the flag waited for the bell"))]);
    await until(() => rang === 1, 3000, "the ring");
  } finally {
    f.close();
  }
});

test("a question rings once it is in the queue, so the woken agent finds it; an agent that answered gets no more rings; nothing goes through the bell but the word", async () => {
  const f = await rig("מפעל שאלה");
  try {
    const wake = await f.asleep();
    let foundOnRing = -1;
    const said: unknown[] = [];
    f.hq.useWakePublisher(async (...args: unknown[]) => {
      said.push(args);
      f.woken.push(args[0] as string);
      foundOnRing = ((await f.next()).requests as unknown[]).length;
    });
    await f.hq.enqueueHashQuery(f.plantId, f.uid, { kind: "agents" }, { all: true });
    await until(() => foundOnRing >= 0, 3000, "the ring");
    assert.equal(foundOnRing, 1, "woken before the question is in the queue, it would find nothing");
    assert.deepEqual(said, [[wake]], "only the topic");
    // the memory store is too quick to show the race: the order itself
    const server = readFileSync("src/lib/mes/hash-query.server.ts", "utf8");
    const enqueue = server.slice(server.indexOf("export async function enqueueHashQuery"));
    assert.ok(enqueue.indexOf("await add();") > 0 && enqueue.indexOf("await add();") < enqueue.indexOf("ringIfAsleep"), "the ring after the queue");

    // it answered and calls every second: questions and page pings don't ring
    f.hq.useWakePublisher((topic) => f.woken.push(topic));
    assert.equal((await f.next()).wait, rules.HASH_WAIT.awake);
    await f.hq.enqueueHashQuery(f.plantId, f.uid, { kind: "debts" }, { all: true });
    await f.hq.enqueueHashQuery(f.plantId, f.uid, { kind: "names" }, { all: true });
    await f.hq.markAwake(f.plantId);
    assert.equal(f.woken.length, 1, "no second ring when the agent is already awake");
  } finally {
    f.close();
  }
});

test("a lost ring: the page opened and nobody came. A page ping doesn't ring again, a question right after it doesn't either (it is on its way), a real question after that does, and once the agent calls the rings stop", async () => {
  const f = await rig("מפעל צלצול שאבד");
  try {
    await f.asleep();
    const info = must(await api.hashInfo());
    assert.equal(f.woken.length, 1, "the page opening");
    const ask = () => f.hq.enqueueHashQuery(f.plantId, f.uid, { kind: "agents" }, { all: true });
    // the page's own first question, a moment later
    await ask();
    assert.equal(f.woken.length, 1, "a page with several questions is one ring");
    clockAt(60_000);
    assert.equal((await f.post("awake", { token: info.awakeToken })).ok, true);
    assert.equal(f.woken.length, 1, "a page ping never rings inside the window");
    // the agent sat in its long wait the whole time: this question rings
    await ask();
    assert.equal(f.woken.length, 2, "a second ring when it did not answer");
    await ask();
    assert.equal(f.woken.length, 2, "repeated questions right away: one ring");
    clockAt(60_000 + rules.RING_AGAIN_SECONDS * 1000);
    await ask();
    assert.equal(f.woken.length, 3, "still silent: again");
    await f.next();
    await ask();
    await f.hq.markAwake(f.plantId);
    assert.equal(f.woken.length, 3, "it called: awake, no more");
    // its window closed and it went back to the long wait: a question rings, as always
    clockAt(60_000 + (rules.AWAKE_SECONDS + 10) * 1000);
    await f.next();
    await ask();
    assert.equal(f.woken.length, 4);
  } finally {
    f.close();
  }
});

test("a question that waits while the agent stays silent rings once more by itself, a few seconds in; nobody rings for an agent that calls, or one long gone", async () => {
  const f = await rig("מפעל בקשה מחכה");
  try {
    await f.asleep();
    const id = await f.hq.enqueueHashQuery(f.plantId, f.uid, { kind: "agents" }, { all: true });
    assert.equal(f.woken.length, 1);
    const waiting = f.hq.awaitHashAnswer(id, f.uid, 60_000);
    await sleep(50);
    assert.equal(f.woken.length, 1, "not yet");
    clockAt(9000);
    // the ring comes on the loop's next look (~200 ms); the budget only has to survive a loaded runner (failed at 3 s on 27.11 nightly and 30.11 ci)
    await until(() => f.woken.length === 2, 20_000, "the second ring");
    await sleep(300);
    assert.equal(f.woken.length, 2, "once per round, not on every look at the store");
    // the regular call comes: the question is still there, and the answer reaches who waits
    clockAt(40_000);
    const { requests } = await f.next();
    assert.equal(requests[0].id, id, "alive in the queue");
    await f.post("answer", { id, ok: true, data: { agents: [] } });
    assert.equal((await waiting).answer?.ok, true);
    assert.equal(f.woken.length, 2);
    Date.now = realNow;

    // an awake agent, busy with something else, is not rung
    await f.asleep();
    must(await api.hashInfo());
    await f.next();
    f.woken.length = 0;
    const second = await f.hq.enqueueHashQuery(f.plantId, f.uid, { kind: "debts" }, { all: true });
    const held = f.hq.awaitHashAnswer(second, f.uid, 60_000);
    clockAt(7000);
    await f.next();
    clockAt(9000);
    await sleep(300);
    assert.deepEqual(f.woken, [], "it called 2 s ago");
    clockAt(40_000);
    await sleep(300);
    assert.deepEqual(f.woken, [], "it called after the last ring, and the window is open: a long query, not a lost ring");
    await f.post("answer", { id: second, ok: true, data: { debts: [] } });
    await held;
    Date.now = realNow;

    // silent for longer than 'connected' means: gone. No rings to nobody
    await f.asleep();
    const third = await f.hq.enqueueHashQuery(f.plantId, f.uid, { kind: "debts" }, { all: true });
    f.woken.length = 0;
    clockAt(1000 * (rules.HASH_WAIT.idle * 2 + 30));
    const late = f.hq.awaitHashAnswer(third, f.uid, 60_000);
    clockAt(1000 * (rules.HASH_WAIT.idle * 2 + 40));
    await sleep(300);
    assert.deepEqual(f.woken, []);
    await f.post("answer", { id: third, ok: true, data: { debts: [] } });
    await late;
  } finally {
    f.close();
  }
});

test("a long wait doesn't eat the savings: past 20 s a question reads the store once a second, also when the screen goes on waiting in a new call (hashWait)", async () => {
  const f = await rig("מפעל קריאות");
  const realGet = Map.prototype.get;
  try {
    await f.asleep();
    const id = await f.hq.enqueueHashQuery(f.plantId, f.uid, { kind: "agents" }, { all: true });
    let looks = 0;
    Map.prototype.get = function (key: unknown) {
      if (key === `a:${id}`) looks++;
      return realGet.call(this, key);
    };
    await f.hq.awaitHashAnswer(id, f.uid, 1000);
    const young = looks;
    assert.ok(young >= 4, `a new question: about five a second, as today (${young})`);
    looks = 0;
    clockAt(25_000);
    await f.hq.awaitHashAnswer(id, f.uid, 2500);
    assert.ok(looks <= 4, `an old question: about one a second (${looks})`);
  } finally {
    Map.prototype.get = realGet;
    f.close();
  }
});

test("every path that queues a question rings: a report, a repeat order, the customer list, a customer in a free request, and the material lookup goes through the same door", async () => {
  const f = await rig("מפעל כל הדרכים");
  const ai = await import("@/lib/mes/ai/hash-intent.server");
  ai.useIntentAsk(async () => {
    throw new Error("no AI here");
  });
  try {
    const answers = (kind: string) => (kind === "lines" ? { lines: [] } : { accounts: [] });
    const paths: [string, () => Promise<unknown>][] = [
      ["a report", () => api.hashAsk({ kind: "customers", params: {} })],
      ["a repeat order", () => api.hashRepeat({ ids: [501], mode: "send" })],
      ["the customer list", () => api.hashCustomerNames()],
      ["a customer in a free request", () => api.hashInterpret({ text: "הזמנות של לקוח זלמן הבדיקה" })],
    ];
    for (const [name, path] of paths) {
      await f.asleep();
      await f.whileAgent(path(), answers);
      assert.equal(f.woken.length >= 1, true, name);
    }
    // one door: whatever enters the queue passes enqueueHashQuery, and the ring is inside it
    for (const file of ["src/lib/mes/api/hash-query.ts", "src/lib/mes/material-item.server.ts"]) assert.doesNotMatch(readFileSync(file, "utf8"), /qKey|s\.set\(/, file);
    const server = readFileSync("src/lib/mes/hash-query.server.ts", "utf8");
    const enqueue = server.slice(server.indexOf("export async function enqueueHashQuery"), server.indexOf("רשימת הלקוחות מחשבשבת"));
    assert.ok(enqueue.length > 100);
    assert.match(enqueue, /ringIfAsleep/);
    assert.equal([...server.matchAll(/\.items\.push\(/g)].length, 1, "one place puts a question in the queue");
  } finally {
    ai.useIntentAsk(null);
    f.close();
  }
});

test("a lost ring looks like a longer wait, never an error: the repeat order and the free request keep waiting past what they gave up at (25 and 20 s), while the question lives; an agent that isn't connected gets the old short wait", async () => {
  const f = await rig("מפעל המתנה ארוכה");
  const ai = await import("@/lib/mes/ai/hash-intent.server");
  ai.useIntentAsk(async () => {
    throw new Error("no AI here");
  });
  try {
    // connected: nearly the question's whole life, and more than a full wait of the agent
    await f.asleep();
    const budget = await f.hq.answerWaitMs(f.plantId);
    assert.ok(budget > (rules.HASH_WAIT.idle + 10) * 1000, "a regular call plus the query");
    assert.ok(budget <= rules.HASH_QUEUE_LIFE_S * 1000, "no point waiting for a question that left the queue");
    // not connected: the person hears that soon, as today
    clockAt(1000 * (rules.HASH_WAIT.idle * 2 + 30));
    assert.ok((await f.hq.answerWaitMs(f.plantId)) <= 25_000);
    Date.now = realNow;

    const nextRequest = async () => {
      for (let i = 0; i < 100; i++) {
        const { requests } = await f.next();
        if (requests.length) return requests[0] as { id: string };
        await sleep(20);
      }
      throw new Error("no request reached the agent");
    };
    const asked: [string, number, () => Promise<R<unknown>>, unknown, RegExp | null][] = [
      ["the repeat order", 26_000, () => api.hashRepeat({ ids: [501], mode: "send" }) as Promise<R<unknown>>, { lines: [] }, /השורות לא נמצאו/],
      ["the free request", 21_000, () => api.hashInterpret({ text: "הזמנות של לקוח זלמן הבדיקה" }) as Promise<R<unknown>>, { accounts: [{ key: "12345", name: "זלמן הבדיקה" }] }, null],
    ];
    for (const [name, past, ask, data, expected] of asked) {
      await f.asleep();
      const reply = ask();
      const { id } = await nextRequest();
      await sleep(100);
      // only the store is touched in here: the call is inside its wait
      clockAt(past);
      await sleep(500);
      Date.now = realNow;
      await f.post("answer", { id, ok: true, data });
      const r = await reply;
      if (expected) assert.match(r.ok ? "" : r.error, expected, name);
      else assert.equal(r.ok, true, `${name}: ${r.ok ? "" : r.error}`);
    }

    // the material lookup and the screens: the same wait, and no fixed give-up left
    const material = readFileSync("src/lib/mes/material-item.server.ts", "utf8");
    assert.match(material, /awaitHashAnswer\(id, userId, await hq\.answerWaitMs\(plantId\)\)/);
    const screen = readFileSync("src/lib/mes/api/hash-query.ts", "utf8");
    // aa171ca3 (17.11) added the dispatch board's Hashavshevet check as a third waiter
    assert.equal([...screen.matchAll(/answerWaitMs/g)].length, 3, "the repeat order, the customer lookup and the dispatch Hashavshevet check");
    assert.match(screen, /awaitHashAnswer\(id, member\.userId, 6000\)/, "the customer list has a fallback of its own: the table, with no error");
    assert.match(screen, /awaitHashAnswer\(id, member\.userId, 18_000\)/, "a report keeps waiting on the screen, with hashWait");
    assert.match(readFileSync("src/components/hash-reports.tsx", "utf8"), /עד דקה וחצי/, "the screen says it plainly");
  } finally {
    ai.useIntentAsk(null);
    f.close();
  }
});

test("the site's own side of the bell: ntfy refuses or doesn't answer the publish, so the agent comes every 15 s by itself, nobody publishes into the refusal for 10 minutes, and then one try tells whether it is back", async () => {
  const f = await rig("מפעל פעמון שמסרב");
  const realFetch = globalThis.fetch;
  const realVercel = process.env.VERCEL;
  const sent: string[] = [];
  let bell: () => Promise<Response> = async () => new Response("", { status: 429 });
  // the real postWake, with fetch stubbed before VERCEL is set: nothing here can reach ntfy.sh
  globalThis.fetch = (async (url: string | URL | Request) => {
    sent.push(String(url));
    return bell();
  }) as typeof fetch;
  process.env.VERCEL = "1";
  try {
    await f.asleep();
    f.hq.useWakePublisher(null);
    assert.equal(rules.HASH_WAIT.noBell, 15, "what the agent does when it can't hear the bell");

    // a refusal: the ring doesn't reach the agent, and it hears that from the next call
    await flag.wantHashSync(f.plantId);
    await until(() => sent.length === 1, 3000, "the publish");
    assert.match(sent[0]!, /^https:\/\/ntfy\.sh\/gf-wake-/);
    await sleep(50);
    assert.equal((await f.next()).wait, 15, "not 90: nobody can ring it");

    // no publishing into the refusal: a note, a question, and a question that waits
    await flag.wantHashSync(f.plantId);
    const id = await f.hq.enqueueHashQuery(f.plantId, f.uid, { kind: "agents" }, { all: true });
    const waiting = f.hq.awaitHashAnswer(id, f.uid, 60_000);
    clockAt(9000);
    await sleep(300);
    clockAt(30_000);
    await sleep(300);
    assert.equal(sent.length, 1, "repeated refusals are what got the plant's address blocked");
    assert.equal((await f.next()).wait, rules.HASH_WAIT.awake, "someone asked: the 1 s mode, as always");
    await f.post("answer", { id, ok: true, data: { agents: [] } });
    await waiting;
    clockAt(1000 * (rules.AWAKE_SECONDS + 40));
    assert.equal((await f.next()).wait, 15, "the window closed and the mark still holds");

    // the mark ends: back to the long wait, and one try
    clockAt(1000 * (rules.BELL_REFUSED_SECONDS + 10));
    assert.equal((await f.next()).wait, rules.HASH_WAIT.idle);
    bell = async () => new Response("", { status: 200 });
    await flag.wantHashSync(f.plantId);
    await until(() => sent.length === 2, 3000, "the try after the mark");
    await sleep(50);
    assert.equal((await f.next()).wait, rules.HASH_WAIT.idle, "ntfy took it: the long wait stays");
    Date.now = realNow;

    // no answer at all: the same mark
    await f.asleep();
    f.hq.useWakePublisher(null);
    sent.length = 0;
    bell = () => Promise.reject(new DOMException("timed out", "TimeoutError"));
    await flag.wantHashSync(f.plantId);
    await until(() => sent.length === 1, 3000, "the publish");
    await sleep(50);
    assert.equal((await f.next()).wait, 15);
  } finally {
    if (realVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = realVercel;
    globalThis.fetch = realFetch;
    f.close();
  }
});

test("returning notes to pending rings only after the commit: hash-sync woken before it would lower the flag and find nothing, and a return that rolled back rings for nothing", async () => {
  const f = await rig("מפעל החזרה לממתינות");
  try {
    const order = ((await raw(`select id from orders where plant_id = $1 and job_no = '241101'`, [f.plantId]))[0] as { id: string }).id;
    const note = must(await api.createDelivery({ lines: [{ orderId: order, qty: 10 }] })).id;
    must(await api.issueDelivery(note));
    must(await api.markHashSent({ ids: [note], sent: true }));
    await flag.hashSyncTaken(f.plantId);
    await f.asleep();
    // the last step of the transaction fails
    await raw(`create function bell_test_no_event() returns trigger language plpgsql as $$ begin raise exception 'no event'; end $$`);
    await raw(`create trigger bell_test_no_event before insert on delivery_events for each row execute function bell_test_no_event()`);
    try {
      assert.equal((await api.markHashSent({ ids: [note], sent: false })).ok, false);
    } finally {
      await raw(`drop trigger bell_test_no_event on delivery_events`);
      await raw(`drop function bell_test_no_event()`);
    }
    await sleep(100);
    assert.deepEqual(f.woken, [], "nothing changed: no ring");
    assert.equal(await flag.hashSyncWanted(f.plantId), false, "and no flag");

    // the real thing: flag and ring
    must(await api.markHashSent({ ids: [note], sent: false }));
    await until(() => f.woken.length === 1, 3000, "the ring");
    assert.equal(await flag.hashSyncWanted(f.plantId), true);
  } finally {
    f.close();
  }
});

test("a repeat order sent again after the line broke (a long wait, a locked phone, a reload) is the same order: one draft and one task for administration. Other lines, another mode, or later, are a new one", async () => {
  const f = await rig("מפעל הזמנה חוזרת פעמיים");
  const line = { id: 501, docId: 7001, line: 1, itemKey: "BOX1", itemName: "קופסה", qty: 100, price: 1, total: 100, details: "", alterNum: "", baseId: 0, docNumber: 22390, docDate: "2026-10-27T00:00:00", docCurrency: 'ש"ח', accountKey: "10611", accountName: "לקוח חוזר" };
  const ask = async (ids: number[], mode: "send" | "open", note = "דחוף") => must((await f.whileAgent(api.hashRepeat({ ids, mode, note }), () => ({ lines: ids.map((id) => ({ ...line, id })) }))) as R<{ draftId: string; sent: boolean }>);
  const count = async (table: string, where: string) => Number(((await raw(`select count(*) as n from ${table} where plant_id = $1 and ${where}`, [f.plantId]))[0] as { n: string }).n);
  try {
    await f.asleep();
    const first = await ask([501], "send");
    const again = await ask([501], "send");
    assert.equal(again.draftId, first.draftId, "the first run went on at the server after the person left it");
    assert.equal(again.sent, true);
    assert.equal(await count("order_drafts", "title like 'הזמנה חוזרת%'"), 1);
    assert.equal(await count("tasks", "title like 'הזמנה חוזרת לפתיחה%'"), 1, "administration hears once");

    assert.notEqual((await ask([501, 502], "send")).draftId, first.draftId, "other lines");
    assert.notEqual((await ask([501], "send", "הערה אחרת")).draftId, first.draftId, "another note");
    assert.notEqual((await ask([501], "open")).draftId, first.draftId, "opening it, not sending it");
    await raw(`update order_drafts set created_at = now() - interval '6 minutes' where id = $1`, [first.draftId]);
    assert.notEqual((await ask([501], "send")).draftId, first.draftId, "later: a real new order");
  } finally {
    f.close();
  }
});

test("no import in a cycle: the flag rings through a module that knows neither the flag nor the relay", () => {
  const file = (spec: string, from: string) => {
    const base = spec.startsWith("@/") ? join("src", spec.slice(2)) : join(dirname(from), spec);
    return [`${base}.ts`, `${base}.tsx`, join(base, "index.ts"), base].find((p) => existsSync(p) && p.match(/\.tsx?$/)) ?? null;
  };
  const reach = (start: string) => {
    const seen = new Set<string>();
    const walk = (at: string) => {
      for (const m of readFileSync(at, "utf8").matchAll(/(?:from\s+|import\(\s*)"(@\/[^"]+|\.{1,2}\/[^"]+)"/g)) {
        const to = file(m[1]!, at);
        if (to && !seen.has(to)) {
          seen.add(to);
          walk(to);
        }
      }
    };
    walk(start);
    return seen;
  };
  const flagFile = join("src", "lib", "mes", "hash-sync-flag.ts");
  const relay = join("src", "lib", "mes", "hash-query.server.ts");
  const wake = join("src", "lib", "mes", "hash-wake.server.ts");
  assert.ok(existsSync(wake));
  assert.ok(reach(flagFile).has(wake), "the flag rings through it");
  assert.ok(!reach(flagFile).has(relay), "the flag doesn't reach the relay, which imports the flag");
  assert.ok(!reach(flagFile).has(flagFile));
  assert.ok(!reach(wake).has(flagFile));
  assert.ok(!reach(relay).has(relay));
});

test("the agent's file: a version above what is live, encoding as it was, the stream with an id and never the computer's clock, 15 s when the bell is down, the self-update as it was", async () => {
  const { HASH_QUERY_VERSION } = await import("@/lib/mes/hash-query.server");
  assert.notEqual(HASH_QUERY_VERSION, "1.9.0", "the live agent has 1.9.0: with the same number it would never download this");
  const bytes = readFileSync("public/hashavshevet/hash-query.ps1");
  assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], "UTF-8 BOM: Windows PowerShell 5.1 misreads Hebrew without it");
  const ps = bytes.toString("utf8");
  assert.equal(ps.split("\n").length, ps.split("\r\n").length, "CRLF, as it was");
  assert.ok(ps.includes(`$Version = "${HASH_QUERY_VERSION}"`));
  assert.match(ps, /\/json\?since=/);
  assert.doesNotMatch(ps, /\/raw\?/, "a line on the raw stream can't say which ring it was");
  assert.doesNotMatch(ps, /UtcNow/, "the computer's clock isn't part of this");
  assert.match(ps, /\$BellRetry = 15\r?\n/);
  assert.match(ps, /\$SyncEvery = 60\r?\n/);
  // the self-update (since 1.16.0, audit 10.12.2026 #7): checked before it is installed, the running copy kept as prev, restarted by the task
  for (const stays of ['Move-Item -LiteralPath $new -Destination $SelfFile -Force', "Copy-Item -LiteralPath $SelfFile -Destination $PrevFile -Force", '$next.latest -ne $Version', "Update-Agent ([string]$next.latest)"]) assert.ok(ps.includes(stays), stays);
});

// ───────────── הסוכן האמיתי מול פעמון ואתר מדומים ─────────────

const TOPIC = "bell-test-topic";

/**
 * הפעמון מתנהג כמו ntfy, לפי מה שנראה מולו ב־4.11: open, מה שנשמר אחרי since, ואז בזמן אמת; keepalive שאינו צלצול.
 * since=<מזהה> מחזיר גם את מי שבאותה שנייה של המזהה, חוץ ממנו: שלושה צלצולים ברצף, ואחרי since=השלישי ntfy החזיר את השני, ואחרי since=השני את השלישי.
 * צלצול נשמר רק אחרי רגע (cache-batch-timeout: שנייה בדוגמת ההגדרות של ntfy.sh): מי שמתחבר ברגע הזה לא שומע אותו בהאזנה הזו.
 * מזהה שכבר לא נשמר: לא כתוב בתיעוד ולא נבדק מולו, כי הבדיקה הישירה היא זו שהביאה לחסימה (4.11). לכן state.unknown מריץ את שלוש האפשרויות.
 */
async function fakeBellAndSite(version: string) {
  const messages: { id: string; at: number }[] = [];
  const listeners = new Set<ServerResponse>();
  const nexts: number[] = [];
  const sinces: string[] = [];
  const opens: number[] = [];
  const state = { bell: "up" as "up" | "refuse" | "break", wait: 120, wake: TOPIC, sync: false, hold: null as null | (() => Promise<void>), unknown: "all" as "all" | "none" | "refuse", ringOnOpen: false };
  const line = (m: { id: string; at: number }) => `${JSON.stringify({ id: m.id, time: Math.floor(m.at / 1000), event: "message", topic: TOPIC, message: "wake" })}\n`;
  /** clockBack: השעון של ntfy חזר אחורה */
  const publish = (clockBack = 0) => {
    const m = { id: crypto.randomUUID().replaceAll("-", "").slice(0, 12), at: Date.now() - clockBack };
    messages.push(m);
    for (const res of listeners) res.write(line(m));
  };
  const keepalive = setInterval(() => {
    for (const res of listeners) res.write(`${JSON.stringify({ id: "keepalive-id", time: Math.floor(Date.now() / 1000), event: "keepalive", topic: TOPIC })}\n`);
  }, 700);
  const saved = () => messages.filter((m) => m.at <= Date.now() - 1000);
  const after = (since: string) => {
    if (/^\d+s$/.test(since)) return saved().filter((m) => m.at >= Date.now() - Number(since.slice(0, -1)) * 1000);
    const known = messages.find((m) => m.id === since);
    if (!known) return state.unknown === "all" ? saved() : [];
    return saved().filter((m) => m.id !== since && Math.floor(m.at / 1000) >= Math.floor(known.at / 1000));
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, "http://x");
    req.resume();
    if (url.pathname.startsWith("/api/hash-query/")) {
      if (url.pathname.endsWith("/next")) nexts.push(performance.now());
      const hold = state.hold;
      state.hold = null;
      if (hold) await hold();
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ wait: state.wait, latest: version, store: "test", requests: [], sync: state.sync, wake: state.wake }));
      return;
    }
    if (state.bell === "refuse") return void req.socket.destroy();
    const since = url.searchParams.get("since") ?? "";
    sinces.push(since);
    opens.push(performance.now());
    if (state.unknown === "refuse" && !/^\d+s$/.test(since) && !messages.some((m) => m.id === since)) {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ code: 40000, http: 400, error: "invalid request" }));
      return;
    }
    // צלצול ברגע שלפני החיבור: הזרם הזה עוד לא היה שם, ו־ntfy עוד לא שמר אותו
    if (state.ringOnOpen) {
      state.ringOnOpen = false;
      publish();
    }
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.write(`${JSON.stringify({ id: "open-event-id", time: Math.floor(Date.now() / 1000), event: "open", topic: TOPIC })}\n`);
    for (const m of after(since)) res.write(line(m));
    if (state.bell === "break") {
      setTimeout(() => req.socket.destroy(), 200);
      return;
    }
    listeners.add(res);
    res.on("close", () => listeners.delete(res));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const close = () => {
    clearInterval(keepalive);
    server.closeAllConnections();
    server.close();
  };
  return { messages, nexts, sinces, opens, state, publish, base, close };
}

test("the agent on a fake bell: a ring wakes it once, one sent in the gap between two listens is heard at the next listen, also before it ever heard one and also when the call to the site is slow; several waiting are one wake; a full wait is normal; a bell that won't open or breaks means asking every 15 s (here shorter), logged once, and back again logged once; a sync blocked by the limit calls when the limit ends; a ring in the moment before the stream opens, a ring with an older time and an id the bell no longer has break none of this", { skip: process.platform !== "win32", timeout: 600_000 }, async (t) => {
  const source = readFileSync("public/hashavshevet/hash-query.ps1", "utf8");
  const version = /\$Version = "(.+?)"/.exec(source)![1]!;
  const bell = await fakeBellAndSite(version);
  const { nexts, sinces, state, publish } = bell;
  const dir = mkdtempSync(join(tmpdir(), "hash-bell-"));
  const script = join(dir, "hash-query.ps1");
  // אותו קובץ, עם כתובת הפעמון וזמנים קצרים. המספרים האמיתיים נבדקים בבדיקה של הקובץ למעלה
  writeFileSync(script, source.replaceAll("https://ntfy.sh", bell.base).replace("$BellRetry = 15", "$BellRetry = 1.5").replace("$SyncEvery = 60", "$SyncEvery = 5"));
  const config = join(dir, "hash-sync.json");
  writeFileSync(config, JSON.stringify({ token: `nhs_${"ab".repeat(24)}` }));
  const logFile = join(dir, "hash-query.log");
  const runner = join(dir, "run.ps1");
  // המשימה המתוזמנת: מדומה כאן. הסוכן לא מפעיל שום דבר על המחשב הזה
  writeFileSync(runner, `function global:Start-ScheduledTask { param([string]$TaskName) Write-Host "task: $TaskName" }\r\n& '${script}' -Site '${bell.base}' -ConfigFile '${config}' -LogFile '${logFile}'\r\n`);
  const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", resolve(runner)], { stdio: ["ignore", "pipe", "ignore"] });
  // מה שהסוכן כותב ליומן הוא כותב גם למסך, וממנו קוראים. קריאה חוזרת של קובץ היומן איבדה לו שורות: ב־Windows Add-Content נכשל כשמישהו מחזיק את הקובץ פתוח, ו־Log בולע את זה
  let said = "";
  child.stdout.on("data", (chunk) => (said += chunk));
  const logged = (word: string) => said.split(/\r?\n/).filter((l) => l.includes(word)).length;
  const taskRuns = () => logged("task: GOLD FLOW hash-sync");
  // האתר אומר לו לחכות 120 שניות: פנייה תוך הזמן הזה היא בגלל הצלצול. נדיב: במחשב משותף תחת עומס נמדדו עד 28 שניות עד הפנייה הראשונה. כשהכל תקין זה לא מאריך את הבדיקה
  const HEARD = 45_000;
  const call = (n: number, ms: number, what: string) => until(() => nexts.length >= n, ms, what);
  /** הזרם נפתח אחרי הפנייה האחרונה: צלצול מכאן הוא חי, ולא ברגע שלפני החיבור */
  const inStream = () => until(() => (bell.opens.at(-1) ?? 0) > (nexts.at(-1) ?? 0), HEARD, "an open stream");
  /** פנייה שמקבלת את ההמתנה הארוכה, והזרם שאחריה */
  const longWait = async (what: string) => {
    state.wait = 120;
    await call(nexts.length + 1, HEARD, what);
    await inStream();
  };
  /** הסוכן מאזין אחרי הצלצול האחרון, ואף פנייה נוספת בזמן הזה: צלצול אחד, השכמה אחת */
  const oneWake = async (what: string) => {
    await until(() => sinces.at(-1) === bell.messages.at(-1)!.id, HEARD, "a listen after the last ring: its id");
    const had = nexts.length;
    await sleep(2500);
    assert.equal(nexts.length, had, what);
    assert.equal(sinces.at(-1), bell.messages.at(-1)!.id, what);
  };
  /** הפנייה נמשכת זמן, וצלצול נשלח בתוכה: אף אחד לא מאזין. ארוך מ־3 השניות שהסוכן הישן הסתכל אחורה */
  const slowCall = (rings = 1) => async () => {
    await sleep(200);
    for (let i = 0; i < rings; i++) publish();
    await sleep(3400);
  };
  try {
    // before it ever heard a ring: a slow first call with a ring in it
    state.hold = slowCall();
    await call(1, 120_000, "the first call");
    await call(2, 3600 + HEARD, "the ring sent during the first slow call");
    assert.match(sinces[0]!, /^\d+s$/, "the first listen looks back by a duration: ntfy's clock, not this computer's");
    assert.ok(Number(sinces[0]!.slice(0, -1)) >= 4, "at least back to the start of the call");
    await oneWake("one ring, one wake, and from here on the id of the last ring");

    // a ring while listening
    let had = nexts.length;
    publish();
    await call(had + 1, HEARD, "a live ring");
    await oneWake("one ring, one wake");

    // a ring in the gap, with an id
    had = nexts.length;
    state.hold = slowCall();
    publish();
    await call(had + 1, HEARD, "the ring that starts a slow call");
    await call(had + 2, 3600 + HEARD, "the ring sent while nobody listened");
    await oneWake("one ring, one wake");

    // several rings waiting: one wake
    had = nexts.length;
    state.hold = slowCall(3);
    publish();
    await call(had + 1, HEARD, "the ring that starts a slow call");
    await call(had + 2, 3600 + HEARD, "the rings that waited");
    await oneWake("three rings that waited together are one wake, and all of them were read: ntfy gives back the others of the same second, and they don't wake it over and over");

    // a full wait: the read times out at the end. Normal. Below 3 s the agent sleeps and doesn't listen, so 4 s here
    state.wait = 4;
    had = nexts.length;
    publish();
    await call(had + 1, HEARD, "the ring");
    const quietFrom = nexts.length;
    await call(quietFrom + 2, HEARD, "two full waits");
    const gap = (nexts[quietFrom + 1]! - nexts[quietFrom]!) / 1000;
    assert.ok(gap >= 3.5 && gap < 20, `a full wait, not less and not much more (${gap} s)`);
    assert.equal(logged("bell:"), 0, "a read timeout at the end of a full wait isn't a failure");

    // the bell won't open: asks by itself, not after the site's long wait
    state.wait = 120;
    state.bell = "refuse";
    had = nexts.length;
    await call(had + 4, HEARD, "calls every 15 s (here 1.5)");
    assert.equal(logged("bell: down"), 1, "logged once, not every round");
    // it opens and breaks a moment later: the same
    state.bell = "break";
    had = nexts.length;
    await call(had + 3, HEARD, "calls every 15 s (here 1.5)");
    assert.equal(logged("bell: down"), 1);
    assert.equal(logged("bell: back"), 0);

    // it came back: a full wait holds, that's logged once, and it waits as the site says again. A short wait here: a stream that holds waits all of it, also 120 s
    state.wait = 4;
    had = nexts.length;
    await call(had + 1, HEARD, "a call that hears the short wait");
    state.bell = "up";
    await until(() => logged("bell: back") === 1, HEARD, "the line that it is back");
    const backFrom = nexts.length;
    await call(backFrom + 2, HEARD, "two full waits");
    const backGap = (nexts[backFrom + 1]! - nexts[backFrom]!) / 1000;
    assert.ok(backGap >= 3.5, `the site's wait again, not 1.5 s (${backGap} s)`);
    assert.equal(logged("bell: back"), 1, "logged once");
    assert.equal(logged("bell: down"), 1);
    await longWait("a call that hears the long wait");
    had = nexts.length;
    publish();
    await call(had + 1, HEARD, "a ring after the bell came back");
    await oneWake("one ring, one wake");

    // ntfy's clock went back: a ring is still a ring, and it wakes once
    had = nexts.length;
    publish(60_000);
    await call(had + 1, HEARD, "a ring with an older time than the one before it");
    await oneWake("one ring, one wake");

    // a ring in the moment before the stream opens: this stream wasn't there, and ntfy hasn't saved it. A full wait, and it is heard at the next listen, once
    state.wait = 4;
    publish();
    await until(() => sinces.at(-1) === bell.messages.at(-1)!.id, HEARD, "listens of 4 s");
    state.ringOnOpen = true;
    await until(() => !state.ringOnOpen, HEARD, "a stream opening");
    const opened = performance.now();
    had = nexts.length;
    const hole = bell.messages.at(-1)!;
    state.wait = 120;
    await call(had + 1, HEARD, "the regular call after the full wait");
    assert.ok(nexts[had]! - opened >= 1500, `not heard in this listen (${Math.round(nexts[had]! - opened)} ms)`);
    await until(() => sinces.at(-1) === hole.id, HEARD, "heard at the next listen");
    await oneWake("one ring, one wake");

    // the last ring left ntfy's cache: no ring for 12 h, every night. What ntfy does with an id it no longer has isn't documented, and wasn't measured. Whichever it is: no repeated wake from the older rings, and the bell goes on
    for (const unknown of ["all", "none", "refuse"] as const) {
      state.unknown = unknown;
      const [down, back] = [logged("bell: down"), logged("bell: back")];
      state.wait = 4;
      publish();
      await until(() => sinces.at(-1) === bell.messages.at(-1)!.id, HEARD, `a listen with the id of the ring about to be forgotten (${unknown})`);
      const forgotten = bell.messages.pop()!;
      await until(() => sinces.filter((s) => s === forgotten.id).length >= 2, HEARD, `a listen with the forgotten id (${unknown})`);
      if (unknown === "refuse") {
        await until(() => /^\d+s$/.test(sinces.at(-1)!), HEARD, "the next listen by a duration: a refused id isn't stuck");
        await until(() => logged("bell: back") === back + 1, HEARD, "and the bell is back");
        assert.equal(logged("bell: down"), down + 1, "logged once");
      } else {
        const from = nexts.length;
        await call(from + 2, HEARD, `two full waits (${unknown})`);
        const quiet = (nexts[from + 1]! - nexts[from]!) / 1000;
        assert.ok(quiet >= 3.2, `${unknown}: older rings in the replay wake nobody (${quiet} s)`);
        assert.equal(logged("bell: down"), down, unknown);
      }
      await longWait("a call that hears the long wait");
      had = nexts.length;
      publish();
      await call(had + 1, HEARD, `a live ring afterwards (${unknown})`);
      await oneWake("one ring, one wake");
    }
    state.unknown = "all";

    // a sync the limit blocked: the next call when the limit ends, not after the long wait
    state.sync = true;
    had = nexts.length;
    publish();
    await call(had + 1, HEARD, "the ring of the first note");
    await until(() => taskRuns() === 1, HEARD, "hash-sync starts");
    await inStream();
    had = nexts.length;
    publish();
    await call(had + 1, HEARD, "the ring of the second note");
    assert.equal(taskRuns(), 1, "at most once a minute (here 5 s)");
    await call(had + 2, 5000 + HEARD, "the call when the limit ends");
    await until(() => taskRuns() === 2, HEARD, "hash-sync starts again");
    state.sync = false;

    // no topic from the site: no bell to wait for, so it doesn't sleep through the long wait
    await inStream();
    had = nexts.length;
    publish();
    await call(had + 1, HEARD, "the ring");
    await inStream();
    state.wake = "";
    had = nexts.length;
    publish();
    await call(had + 1, HEARD, "the last ring");
    await call(had + 3, HEARD, "calls every 15 s (here 1.5)");
  } catch (e) {
    t.diagnostic(JSON.stringify({ nexts: nexts.length, sinces, log: said }));
    throw e;
  } finally {
    child.kill();
    bell.close();
  }
});

// הגדרות ← חשבשבת (שלב 2, 14.12.2026) מציגות את מצב החיבור: hashInfo({ quiet }) קורא בלבד — לא מצלצל ולא מנפיק אסימון "ער".
// דוחות חשבשבת (hashInfo בלי quiet) — כמו קודם: פתיחת הדף מעירה את הסוכן
test("the settings page only shows the connection: hashInfo({ quiet }) never rings the agent nor issues an awake token; the reports page still wakes it", async () => {
  const f = await rig("מפעל שקט");
  try {
    await f.asleep();
    const quiet = must(await api.hashInfo({ quiet: true } as never));
    assert.equal(quiet.online, true, "it called just now");
    assert.equal(quiet.awakeToken, "");
    await sleep(100);
    assert.deepEqual(f.woken, [], "quiet: no ring");
    const loud = must(await api.hashInfo());
    assert.ok(loud.awakeToken, "the reports page gets its token");
    await until(() => f.woken.length === 1, 3000, "the reports page's ring");
  } finally {
    f.close();
  }
});
