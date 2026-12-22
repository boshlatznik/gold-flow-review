// הסוכן עצמו (public/legacy/sync-agent.ps1) ב־Windows PowerShell 5.1 האמיתי, מול האתר האמיתי (PGlite), פעמון מדומה ו"SQL" שרק סופר חיבורים.
// שום בקשה לא יוצאת מהמחשב. בלי PowerShell (לינוקס ב־GitHub) הבדיקות מדולגות. על הפעמון האמיתי זה לא נבדק כאן (איסור: בדיקה מהמחשב הזה הביאה לחסימה ב־4.11). ההתנהגות של ntfy בפעמון המדומה לקוחה מהתיעוד ומבדיקה קודמת, והבדיקה האמיתית היא על החי: ראו דו"ח הענף.
import * as legacyApi from "./legacy-api.ts";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer as createHttp, type Server } from "node:http";
import { createServer as createTcp } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { LEGACY_STANDALONE } from "@/lib/mes/legacy/mapping";
import { handleLegacySync } from "@/modules/legacy/server/sync.server";
import { setLegacyBellPublisher } from "@/lib/mes/legacy/bell.server";

const skip = process.platform === "win32" ? false : "Windows PowerShell only";
const AGENT = "public/legacy/sync-agent.ps1";
const CMD = "public/legacy/update-agent.cmd";
/** הגרסה שרצה ב־GOLD-SERVER היום, מההיסטוריה של git */
const OLD_AGENT_COMMIT = "8523985";

function powershell(args: string[], cwd?: string): Promise<{ code: number; out: string; ms: number }> {
  const started = Date.now();
  return new Promise((resolve) => {
    execFile("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", ...args], { cwd, windowsHide: true, timeout: 120_000, encoding: "utf8" }, (error, stdout, stderr) => {
      const code = error ? (typeof error.code === "number" ? error.code : 1) : 0;
      resolve({ code, out: `${stdout}${stderr}`, ms: Date.now() - started });
    });
  });
}
function gitShow(ref: string): Promise<Buffer | null> {
  return new Promise((resolve) => {
    execFile("git", ["show", ref], { encoding: "buffer", maxBuffer: 1 << 24 }, (error, stdout) => resolve(error ? null : stdout));
  });
}
const listen = (server: Server | ReturnType<typeof createTcp>) => new Promise<number>((resolve) => server.listen(0, "127.0.0.1", () => resolve((server.address() as { port: number }).port)));
const nowS = () => Math.floor(Date.now() / 1000);

// ───── הפעמון המדומה: מתנהג כמו ntfy.sh, לפי התיעוד ולפי הערות של הסוכן הקודם (ריצה שלא חזרה על עצמה כאן) ─────
type Ring = { id: string; time: number; event: string; topic: string; message: string };
const bellState = { rings: [] as Ring[], asked: [] as string[], answer: null as null | { status: number; body: string } };
let ringCount = 0;
function ring(topic: string, time = nowS()) {
  ringCount += 1;
  bellState.rings.push({ id: `RING${String(ringCount).padStart(8, "0")}`, time, event: "message", topic, message: "wake" });
}
const bellServer = createHttp((req, res) => {
  const url = new URL(req.url ?? "/", "http://bell");
  bellState.asked.push(url.pathname + url.search);
  if (bellState.answer) {
    res.writeHead(bellState.answer.status, { "content-type": "text/html" });
    res.end(bellState.answer.body);
    return;
  }
  const match = url.pathname.match(/^\/([-_A-Za-z0-9]+)\/json$/);
  const since = url.searchParams.get("since") ?? "all";
  if (!match || url.searchParams.get("poll") !== "1") {
    res.writeHead(404);
    res.end("{}");
    return;
  }
  const mine = bellState.rings.filter((m) => m.topic === match[1]);
  let out = mine;
  if (/^\d+$/.test(since)) out = mine.filter((m) => m.time >= Number(since));
  else if (/^[A-Za-z0-9]{12}$/.test(since)) {
    // מה ש־ntfy.sh עושה: מה שאחרי המזהה, וגם כל מה שפורסם באותה שנייה ואחריה חוץ ממנו. מזהה שפג: הכל
    const at = mine.findIndex((m) => m.id === since);
    out = at < 0 ? mine : mine.filter((m, i) => i > at || (m.time >= mine[at]!.time && i !== at));
  } else if (since !== "all") {
    res.writeHead(400, { "content-type": "application/json" });
    res.end(JSON.stringify({ code: 40008, http: 400 }));
    return;
  }
  res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8" });
  res.end(out.map((m) => `${JSON.stringify(m)}\n`).join(""));
});

// ───── "SQL": סופר מי התחבר ומנתק. הסוכן מקבל שגיאה ורושם אותה, כמו כשהשרת הישן לא עונה ─────
const sqlState = { connects: 0 };
const sqlServer = createTcp((socket) => {
  sqlState.connects += 1;
  socket.on("error", () => undefined);
  socket.destroy();
});

// ───── האתר: handleLegacySync האמיתי, או תשובה קבועה (האתר הישן, תקלה) ─────
const siteState = { hellos: 0, batches: 0, replies: [] as Record<string, unknown>[], stub: null as null | ((action: string) => { status: number; body: unknown }) };
const siteServer = createHttp(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const action = (req.url ?? "").split("/").pop() ?? "";
  if (action === "hello") siteState.hellos += 1;
  if (action === "batch") siteState.batches += 1;
  let status = 200;
  let text = "";
  if (siteState.stub) {
    const out = siteState.stub(action);
    status = out.status;
    text = JSON.stringify(out.body);
  } else {
    const response = await handleLegacySync(new Request(`http://site${req.url}`, { method: "POST", headers: { authorization: String(req.headers.authorization ?? ""), "content-type": "application/json" }, body: Buffer.concat(chunks) }), action);
    status = response.status;
    text = await response.text();
  }
  if (action === "hello") siteState.replies.push(JSON.parse(text) as Record<string, unknown>);
  res.writeHead(status, { "content-type": "application/json" });
  res.end(text);
});

let ports = { bell: 0, sql: 0, site: 0, closed: 0 };
before(async () => {
  if (skip) return;
  const closed = createTcp();
  ports = { bell: await listen(bellServer), sql: await listen(sqlServer), site: await listen(siteServer), closed: await listen(closed) };
  await new Promise((r) => closed.close(r)); // פורט שאף אחד לא מאזין לו: "הפעמון לא זמין"
});
after(() => {
  bellServer.close();
  sqlServer.close();
  siteServer.close();
});

/** מפעל עם מפתח, ותיקיית סוכן כמו ב־GOLD-SERVER (המפתח מוצפן ב־DPAPI, כמו בהתקנה): מפתח של בדיקה בלבד */
async function world(agentFile?: Buffer) {
  const uid = `ba-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = (await api.bootstrap({ plantName: `מפעל סוכן ${uid}` })) as { ok: true; data: { plantId: string } };
  const made = (await legacyApi.createLegacyToken()) as { ok: true; data: { token: string } };
  await raw(`update legacy_sync set mode = $2 where plant_id = $1`, [p.data.plantId, LEGACY_STANDALONE]);
  const dir = mkdtempSync(join(tmpdir(), "bell-agent-"));
  const script = join(dir, "sync-agent.ps1");
  // מנעול משלו לכל סוכן של בדיקה: Global\\NativLegacySync הוא של כל המחשב, ושתי הרצות של הקובץ הזה בו־זמנית היו מדלגות זו על זו ("another run is active")
  const source = (agentFile ?? readFileSync(AGENT)).toString("utf8");
  writeFileSync(script, source.replace("Global\\NativLegacySync", `Global\\NativLegacySyncTest-${crypto.randomUUID().slice(0, 8)}`));
  const keyFile = join(dir, "sync-agent.token");
  const made2 = await powershell(["-Command", `'${made.data.token}' | ConvertTo-SecureString -AsPlainText -Force | ConvertFrom-SecureString | Set-Content -LiteralPath '${keyFile}' -Encoding ASCII`]);
  assert.equal(made2.code, 0, made2.out);
  const config = (bell = `http://127.0.0.1:${ports.bell}`) => writeFileSync(join(dir, "sync-agent.config.json"), JSON.stringify({ url: `http://127.0.0.1:${ports.site}`, server: `127.0.0.1,${ports.sql}`, database: "old", bell }));
  config();
  const bellFile = join(dir, "sync-agent.bell.json");
  const logFile = join(dir, "sync-agent.log");
  const log = () => (existsSync(logFile) ? readFileSync(logFile, "utf8") : "");
  const stored = () => JSON.parse(readFileSync(bellFile, "utf8").replace(/^﻿/, "")) as { nextAt: number; topic: string; since: number };
  /** ריצה אחת של המשימה (או הרצה ידנית), ומה היא נגעה */
  const run = async (...args: string[]) => {
    const before = { hellos: siteState.hellos, asked: bellState.asked.length, sql: sqlState.connects, log: log() };
    const out = await powershell(["-File", script, ...args]);
    return { ...out, hellos: siteState.hellos - before.hellos, bellAsked: bellState.asked.length - before.asked, sql: sqlState.connects - before.sql, logged: log().slice(before.log.length), lastQuestion: bellState.asked[bellState.asked.length - 1] ?? "" };
  };
  return { plantId: p.data.plantId, token: made.data.token, uid, dir, script, bellFile, stored, log, run, config, close: () => rmSync(dir, { recursive: true, force: true }) };
}
function reset() {
  siteState.stub = null;
  bellState.answer = null;
  setLegacyBellPublisher(null);
}

test("the file: Windows PowerShell 5.1 parses it, with the BOM", { skip }, async () => {
  const check = await powershell(["-Command", `$PSVersionTable.PSVersion.Major; $e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile((Resolve-Path '${AGENT}').Path, [ref]$null, [ref]$e); "errors=" + @($e).Count`]);
  assert.match(check.out, /^5\s/, "PowerShell 5");
  assert.match(check.out, /errors=0/, check.out);
  assert.deepEqual([...readFileSync(AGENT).subarray(0, 3)], [0xef, 0xbb, 0xbf]);
});

test("no ring: exits at once with no site call, no old SQL and no log line. A ring: a normal run, seen once. The real site says when", { skip }, async () => {
  reset();
  const w = await world();
  try {
    const first = await w.run();
    assert.equal(first.hellos, 1, first.out + first.logged);
    assert.equal(first.bellAsked, 0, "nothing stored yet: straight to the site");
    assert.ok(first.sql >= 1, "and the old SQL, as today");
    const state = w.stored();
    const reply = siteState.replies[siteState.replies.length - 1]!;
    assert.equal(state.topic, reply.bell);
    assert.equal(state.since, reply.bellSince, "from the moment of the hello, by the site's clock");
    const now = nowS();
    assert.ok(state.nextAt > now && state.nextAt <= now + Number(reply.next) + 1, `next hello time: ${state.nextAt - now} s from now, told ${reply.next}`);
    assert.ok(!w.log().includes(state.topic), "the topic isn't in the log");

    const logBefore = w.log();
    const quiet = await w.run();
    assert.deepEqual([quiet.hellos, quiet.sql, quiet.bellAsked, quiet.logged], [0, 0, 1, ""], quiet.out);
    assert.equal(quiet.code, 0);
    assert.equal(quiet.lastQuestion, `/${state.topic}/json?poll=1&since=${state.since}`);
    assert.equal(w.log(), logBefore);

    const rangAt = nowS();
    ring(state.topic, rangAt);
    const rang = await w.run();
    assert.equal(rang.hellos, 1, rang.out + rang.logged);
    assert.ok(rang.sql >= 1, "a normal run");
    assert.match(rang.logged, /bell rang/);
    assert.ok(!rang.logged.includes(state.topic), "the topic isn't in the log");
    assert.ok(w.stored().since > rangAt, "the ring is behind it");

    const after = await w.run();
    assert.deepEqual([after.hellos, after.sql, after.bellAsked, after.logged], [0, 0, 1, ""], "seen once, not again on the next run");

    // the time told has come: a hello without asking the bell
    const stored = w.stored();
    writeFileSync(w.bellFile, JSON.stringify({ ...stored, nextAt: nowS() - 1 }));
    const due = await w.run();
    assert.deepEqual([due.hellos, due.bellAsked], [1, 0]);
    assert.ok(w.stored().nextAt > nowS(), "told again");
  } finally {
    w.close();
  }
});

test("two rings in the same second, which ntfy.sh's since=<id> returns again and again until they expire: one run, and quiet after it. A ring written late, in a later second, still counts", { skip }, async () => {
  reset();
  const w = await world();
  try {
    await w.run();
    const { topic } = w.stored();
    const second = nowS() + 1; // an id would bounce between these two
    ring(topic, second);
    ring(topic, second);
    ring(topic, second - 3); // written late: the order of the answer isn't the order of time
    const rang = await w.run();
    assert.equal(rang.hellos, 1, rang.out + rang.logged);
    assert.equal(w.stored().since, second + 1);
    for (let i = 0; i < 3; i++) {
      const r = await w.run();
      assert.deepEqual([r.hellos, r.bellAsked], [0, 1], `quiet, run ${i}`);
      assert.match(r.lastQuestion, new RegExp(`since=${second + 1}$`), "by time, never by id");
    }
    // the hello doesn't move it back
    const stored = w.stored();
    writeFileSync(w.bellFile, JSON.stringify({ ...stored, nextAt: 1 }));
    assert.equal((await w.run()).hellos, 1);
    assert.equal((await w.run()).hellos, 0);
    // a ring in a later second: a new one
    ring(topic, nowS() + 5);
    assert.equal((await w.run()).hellos, 1);
    assert.equal((await w.run()).hellos, 0);
  } finally {
    w.close();
  }
});

test("each test's agent has its own lock, so two runs of this file don't skip each other", { skip }, async () => {
  reset();
  const w = await world();
  try {
    const text = readFileSync(w.script, "utf8");
    assert.ok(!text.includes('"Global\\NativLegacySync"'), "not the machine's lock");
    assert.ok(text.charCodeAt(0) === 0xfeff, "the BOM stays");
    assert.equal((await w.run()).hellos, 1);
  } finally {
    w.close();
  }
});

test("the agent's clock: seconds by floor, so a value it stores is never ahead of the clock it is compared with", { skip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "bell-now-"));
  try {
    const harness = join(dir, "harness.ps1");
    writeFileSync(harness, [
      "param([string]$Agent)",
      "$ast = [System.Management.Automation.Language.Parser]::ParseFile($Agent, [ref]$null, [ref]$null)",
      "foreach ($f in $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)) { if ($f.Name -eq 'NowSeconds') { Invoke-Expression $f.Extent.Text } }",
      "$ahead = 0",
      "$until = (Get-Date).AddSeconds(1.5)",
      "while ((Get-Date) -lt $until) { $n = NowSeconds; if ($n -gt [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()) { $ahead += 1 } }",
      '"ahead=$ahead"',
    ].join("\r\n"));
    const r = await powershell(["-File", harness, "-Agent", join(process.cwd(), AGENT)]);
    assert.match(r.out, /ahead=0/, r.out);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a clock moved back: the wait stored by a fast clock isn't believed, and a normal run comes at once", { skip }, async () => {
  reset();
  const w = await world();
  try {
    await w.run();
    const stored = w.stored() as ReturnType<typeof w.stored> & { at: number };
    assert.ok(stored.at > 0 && stored.at <= nowS(), "the time of the hello is kept");
    assert.ok(stored.nextAt > stored.at);
    // the clock ran 1:45 fast when it said hello, and has been corrected: the time left looks like 2 hours minus a bit, which on its own passes
    const fastBy = 105 * 60;
    writeFileSync(w.bellFile, JSON.stringify({ ...stored, at: nowS() + fastBy, nextAt: nowS() + fastBy + 840 - 60 }));
    const r = await w.run();
    assert.deepEqual([r.hellos, r.bellAsked], [1, 0], r.out + r.logged);
    assert.ok((w.stored() as { at: number }).at <= nowS(), "and it's right again");
    assert.equal((await w.run()).hellos, 0);
    // a file from before this field: no time of hello, the wait still holds
    const { at: _at, ...noAt } = w.stored() as ReturnType<typeof w.stored> & { at: number };
    writeFileSync(w.bellFile, JSON.stringify(noAt));
    assert.equal((await w.run()).hellos, 0);
  } finally {
    w.close();
  }
});

test("a bell that hangs holds a run about 5 s, not HttpWebRequest's 100 s: no answer at all, and headers followed by nothing", { skip }, async () => {
  reset();
  const held: { destroy(): void }[] = [];
  const silent = createTcp((socket) => {
    held.push(socket);
    socket.on("error", () => undefined);
  });
  const stalled = createHttp((_req, res) => {
    held.push(res.socket!);
    res.writeHead(200, { "content-type": "application/x-ndjson" });
    res.flushHeaders();
  });
  const silentPort = await listen(silent);
  const stalledPort = await listen(stalled);
  const w = await world();
  try {
    await w.run();
    const base = (await w.run()).ms; // a quiet run: what PowerShell itself takes on this machine now
    for (const port of [silentPort, stalledPort]) {
      w.config(`http://127.0.0.1:${port}`);
      const r = await w.run();
      assert.equal(r.hellos, 1, r.out + r.logged);
      assert.match(r.logged, /bell unreachable/);
      assert.ok(r.ms < base + 25_000, `port ${port}: ${r.ms} ms against ${base} ms`);
    }
  } finally {
    w.close();
    for (const socket of held) socket.destroy();
    silent.close();
    stalled.close();
  }
});

test("a bell that stays dead reaches the site: failed polls counted in a row, sent with the hello, back to none when it answers. A manual run sends nothing", { skip }, async () => {
  reset();
  const w = await world();
  const trouble = async () => {
    asUser(w.uid);
    return ((await legacyApi.getLegacySync()) as { ok: true; data: { bellTrouble: string[] } }).data.bellTrouble;
  };
  try {
    await w.run();
    assert.deepEqual(await trouble(), []);
    w.config(`http://127.0.0.1:${ports.closed}`);
    await w.run();
    await w.run();
    assert.deepEqual(await trouble(), [], "two in a row are a blip");
    assert.equal((w.stored() as unknown as { fails: number }).fails, 2);
    await w.run();
    assert.match((await trouble())[0] ?? "", /3 פעמים/);
    // the sync goes on as it did: each of those was a normal run
    assert.ok((w.stored() as unknown as { fails: number }).fails === 3);
    // a manual run asks no bell and doesn't speak for it; its hello reports nothing
    const file = readFileSync(w.bellFile, "utf8");
    await w.run("-Once");
    assert.equal(readFileSync(w.bellFile, "utf8"), file);
    assert.deepEqual(await trouble(), []);
    await w.run();
    assert.equal((w.stored() as unknown as { fails: number }).fails, 4);
    assert.match((await trouble())[0] ?? "", /4 פעמים/);
    // the bell is back: quiet, the count is gone, and the next hello says so
    w.config();
    assert.equal((await w.run()).hellos, 0);
    assert.equal((w.stored() as unknown as { fails: number }).fails, 0);
    writeFileSync(w.bellFile, JSON.stringify({ ...w.stored(), nextAt: 1 }));
    assert.equal((await w.run()).hellos, 1);
    assert.deepEqual(await trouble(), []);
  } finally {
    w.close();
  }
});

test("the bell unreachable, refusing or talking nonsense: a normal run every time, so a failed bell costs exactly today's load", { skip }, async () => {
  reset();
  const w = await world();
  try {
    await w.run();
    w.config(`http://127.0.0.1:${ports.closed}`);
    for (let i = 0; i < 2; i++) {
      const r = await w.run();
      assert.equal(r.hellos, 1, r.out + r.logged);
      assert.ok(r.sql >= 1);
      assert.match(r.logged, /bell unreachable/);
      assert.ok(!r.logged.includes(w.stored().topic), "the topic isn't in the log");
    }
    w.config();
    for (const answer of [{ status: 429, body: "{}" }, { status: 500, body: "{}" }, { status: 200, body: "<html>a proxy page</html>" }]) {
      bellState.answer = answer;
      const r = await w.run();
      assert.equal(r.bellAsked, 1);
      assert.equal(r.hellos, 1, JSON.stringify(answer));
    }
    bellState.answer = null;
    assert.equal((await w.run()).hellos, 0, "back to quiet when the bell is back");
  } finally {
    bellState.answer = null;
    w.close();
  }
});

test("manual runs always go, ask no bell and leave its file alone: -Once, -Full, -DiesOnly, -PantonesOnly", { skip }, async () => {
  reset();
  const w = await world();
  try {
    await w.run();
    const file = readFileSync(w.bellFile, "utf8");
    assert.ok(w.stored().nextAt > nowS(), "the next hello hasn't come");
    for (const args of [["-Once"], ["-Full"], ["-DiesOnly"], ["-PantonesOnly"], ["-Once", "-Full"]]) {
      const r = await w.run(...args);
      assert.equal(r.hellos, 1, `${args.join(" ")}: ${r.out}`);
      assert.equal(r.bellAsked, 0, args.join(" "));
      assert.equal(readFileSync(w.bellFile, "utf8"), file, `${args.join(" ")} didn't touch the bell file`);
    }
  } finally {
    w.close();
  }
});

test("never trusts a next above 2 hours, and survives a broken or missing state file", { skip }, async () => {
  reset();
  const w = await world();
  try {
    await w.run();
    const stored = w.stored();

    // stored: too far ahead, a clock that jumped, a file someone edited
    writeFileSync(w.bellFile, JSON.stringify({ ...stored, nextAt: nowS() + 2 * 3600 + 60 }));
    const far = await w.run();
    assert.deepEqual([far.hellos, far.bellAsked], [1, 0], far.out);
    // exactly what's allowed is believed
    writeFileSync(w.bellFile, JSON.stringify({ ...stored, nextAt: nowS() + 2 * 3600 - 60 }));
    assert.deepEqual([(await w.run()).hellos], [0]);

    // broken in every way: a normal run, and the file is good again
    const brokenFiles = ["{broken", "", "null", "[]", "123", JSON.stringify({ nextAt: "soon", topic: stored.topic, since: stored.since }), JSON.stringify({ nextAt: nowS() + 600, topic: "bad topic/..", since: stored.since }), JSON.stringify({ nextAt: nowS() + 600, topic: stored.topic }), JSON.stringify({ nextAt: nowS() + 600, topic: stored.topic, since: "AAAAAAAAAAAA" })];
    for (const broken of brokenFiles) {
      writeFileSync(w.bellFile, broken);
      const r = await w.run();
      assert.deepEqual([r.hellos, r.bellAsked], [1, 0], `broken: ${broken} ${r.out}`);
      assert.ok(w.stored().nextAt > nowS(), `written again after: ${broken}`);
    }
    rmSync(w.bellFile);
    const missing = await w.run();
    assert.deepEqual([missing.hellos, missing.bellAsked], [1, 0]);
    assert.ok(existsSync(w.bellFile));

    // told too much: not believed, and every minute as today. Nonsense is the same
    for (const next of [7201, 999999, 0, -5, "soon", null]) {
      siteState.stub = (action) => ({ status: 200, body: action === "hello" ? { mode: LEGACY_STANDALONE, refresh: [], reset: null, next, bell: stored.topic, bellSince: nowS() } : { mode: LEGACY_STANDALONE, report: {} } });
      writeFileSync(w.bellFile, JSON.stringify({ ...stored, nextAt: 1 }));
      const told = await w.run();
      assert.equal(told.hellos, 1, `next=${next} ${told.out}`);
      assert.equal(existsSync(w.bellFile), false, `next=${next} isn't stored`);
      const r = await w.run();
      assert.deepEqual([r.hellos, r.bellAsked], [1, 0], `next=${next}: every minute`);
    }
    // 2 hours is the most it believes
    siteState.stub = (action) => ({ status: 200, body: action === "hello" ? { mode: LEGACY_STANDALONE, refresh: [], reset: null, next: 7200, bell: stored.topic, bellSince: nowS() } : {} });
    await w.run();
    assert.ok(w.stored().nextAt <= nowS() + 7200);
    assert.equal((await w.run()).hellos, 0);
    siteState.stub = null;

    // the sync's own state file broken: the hello (the mail's heartbeat) still goes, and the next time is kept
    rmSync(w.bellFile);
    writeFileSync(join(w.dir, "sync-agent.state.json"), "{broken");
    const broken = await w.run();
    assert.equal(broken.hellos, 1, broken.out + broken.logged);
    assert.match(broken.logged, /state file/);
    assert.ok(existsSync(w.bellFile), "told when to come back");
  } finally {
    siteState.stub = null;
    w.close();
  }
});

test("the sync's state file, the function on its own: standalone goes on from an hour ago with no full run, whether it's missing or broken; any other mode as before", { skip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "bell-state-"));
  try {
    const stateFile = join(dir, "state.json");
    const harness = join(dir, "harness.ps1");
    writeFileSync(harness, [
      "param([string]$Agent, [string]$stateFile, [string]$Mode)",
      "$ErrorActionPreference = 'Stop'",
      "function Log([string]$text) { Write-Host \"LOG: $text\" }",
      "$ast = [System.Management.Automation.Language.Parser]::ParseFile($Agent, [ref]$null, [ref]$null)",
      "foreach ($f in $ast.FindAll({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] }, $true)) { if ($f.Name -eq 'ReadState') { Invoke-Expression $f.Extent.Text } }",
      "ReadState $Mode | ConvertTo-Json -Compress",
    ].join("\r\n"));
    const read = async (mode: string) => {
      const r = await powershell(["-File", harness, "-Agent", join(process.cwd(), AGENT), "-stateFile", stateFile, "-Mode", mode]);
      const line = r.out.split(/\r?\n/).find((l) => l.startsWith("{"));
      return { code: r.code, out: r.out, state: line ? (JSON.parse(line) as { watermark: string; lastFullAt: string; cutoff?: string }) : null };
    };
    const hourAgo = (s: { watermark: string } | null) => Math.abs(Date.now() - 3_600_000 - Date.parse(s?.watermark ?? "")) < 120_000;

    // missing
    assert.ok(hourAgo((await read("standalone")).state), "standalone: a changes run from an hour ago, not a full run of the old system");
    assert.equal((await read("live")).state?.watermark, "", "live: a full run, as before");
    // broken
    writeFileSync(stateFile, "{broken");
    const broken = await read("standalone");
    assert.ok(hourAgo(broken.state));
    assert.match(broken.out, /LOG: state file is broken/);
    const live = await read("live");
    assert.notEqual(live.code, 0, "live: an error, as before: a lost watermark there means a full run with its own cutoff");
    assert.equal(live.state, null);
    // no watermark in it
    writeFileSync(stateFile, JSON.stringify({ watermark: "", cutoff: "2022-01-01" }));
    assert.ok(hourAgo((await read("standalone")).state));
    assert.equal((await read("live")).state?.cutoff, "2022-01-01", "live: what's in the file");
    // a good file is what's read
    writeFileSync(stateFile, JSON.stringify({ watermark: "2026-11-04T10:00:00", lastFullAt: "2026-11-04T02:00:00", cutoff: "2022-01-01" }));
    assert.deepEqual((await read("standalone")).state, { watermark: "2026-11-04T10:00:00", lastFullAt: "2026-11-04T02:00:00", cutoff: "2022-01-01" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a run that fails doesn't lose a job: the ring run whose hello fails, and a run asked for a job whose SQL fails, go again on the next minute. A failed SQL with nothing asked keeps the wait", { skip }, async () => {
  reset();
  const w = await world();
  try {
    setLegacyBellPublisher((topic) => ring(topic));
    await w.run();
    const stored = w.stored();
    assert.ok(stored.nextAt > nowS());

    // the old SQL doesn't answer here, and nothing was asked: the hello did its work, and the agent waits as told
    const quiet = await w.run();
    assert.deepEqual([quiet.hellos, quiet.sql], [0, 0]);

    // the ring comes, the site fails at that moment
    ring(stored.topic);
    siteState.stub = () => ({ status: 500, body: { error: "down" } });
    const failed = await w.run();
    assert.equal(failed.hellos, 1, failed.out + failed.logged);
    assert.match(failed.logged, /error/);
    assert.equal(w.stored().nextAt, 0, "not waiting");
    siteState.stub = null;

    // the next minute goes again, and the real site answers
    const retry = await w.run();
    assert.deepEqual([retry.hellos, retry.bellAsked], [1, 0], retry.out);
    assert.ok(w.stored().nextAt > nowS());
    assert.equal((await w.run()).hellos, 0, "seen once");

    // a manager asks, on the real site, with the real ring: the agent comes. The old SQL fails here, so the job didn't arrive: it goes again on the next minute
    const poid = `9${Math.floor(Math.random() * 900000)}`;
    await new Promise((r) => setTimeout(r, 1100)); // the ring has a later second than the one before
    const ringsBefore = bellState.rings.length;
    const asked = (await legacyApi.legacyReconcile({ kind: "reimport", woId: "", orderId: "", poids: [poid], note: "" })) as { ok: boolean };
    assert.equal(asked.ok, true, JSON.stringify(asked));
    for (let i = 0; i < 100 && bellState.rings.length === ringsBefore; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(bellState.rings.length, ringsBefore + 1, "the site rang the topic the agent listens to");
    assert.equal(bellState.rings[bellState.rings.length - 1]!.topic, stored.topic);
    const woken = await w.run();
    assert.equal(woken.hellos, 1, woken.out + woken.logged);
    assert.deepEqual(siteState.replies[siteState.replies.length - 1]!.refresh, [poid], "the hello brings the request");
    assert.ok(woken.sql >= 1);
    assert.equal(w.stored().nextAt, 0, "the job didn't arrive: not waiting");
    const again = await w.run();
    assert.deepEqual([again.hellos, again.bellAsked], [1, 0], "the next minute goes again");
    assert.equal(w.stored().nextAt, 0);

    // the request is gone (arrived, or expired): the failed SQL no longer holds the minute
    await raw(`delete from legacy_refresh where plant_id = $1`, [w.plantId]);
    const done = await w.run();
    assert.equal(done.hellos, 1);
    assert.ok(w.stored().nextAt > nowS(), "back to waiting");
    assert.equal((await w.run()).hellos, 0);
  } finally {
    reset();
    w.close();
  }
});

test("a new agent with the old site: no next, so every minute as today, and no bell at all", { skip }, async () => {
  reset();
  const w = await world();
  try {
    await w.run();
    assert.ok(existsSync(w.bellFile));
    // what the site answers today, byte for byte
    siteState.stub = (action) => ({ status: 200, body: action === "hello" ? { mode: LEGACY_STANDALONE, refresh: [], reset: null } : { mode: LEGACY_STANDALONE, report: {} } });
    writeFileSync(w.bellFile, JSON.stringify({ ...w.stored(), nextAt: 1 }));
    for (let i = 0; i < 3; i++) {
      const r = await w.run();
      assert.deepEqual([r.hellos, r.bellAsked], [1, 0], r.out + r.logged);
      assert.ok(r.sql >= 1);
    }
    assert.equal(existsSync(w.bellFile), false, "nothing stored");
    // and the mode the site isn't standalone in: the same
    await raw(`update legacy_sync set mode = 'live' where plant_id = $1`, [w.plantId]);
    siteState.stub = null;
    for (let i = 0; i < 2; i++) assert.deepEqual([(await w.run()).hellos], [1]);
    assert.equal(existsSync(w.bellFile), false);
  } finally {
    siteState.stub = null;
    w.close();
  }
});

test("an old agent with the new site: it ignores next and runs as today", { skip }, async () => {
  reset();
  const old = await gitShow(`${OLD_AGENT_COMMIT}:${AGENT}`);
  if (!old) return; // היסטוריה רדודה
  assert.ok(!old.toString("utf8").includes("BellQuiet"), "that's the agent from before");
  const w = await world(old);
  try {
    for (let i = 0; i < 3; i++) {
      const r = await w.run();
      assert.deepEqual([r.hellos, r.bellAsked], [1, 0], r.out + r.logged);
      assert.ok(r.sql >= 1);
    }
    assert.equal(typeof siteState.replies[siteState.replies.length - 1]!.next, "number", "the new site does say next");
    assert.equal(existsSync(w.bellFile), false);
  } finally {
    w.close();
  }
});

test("update-agent.cmd, its real text: before the upload a double-click changes nothing and says so; after it the new agent is in place, the old one backed up, and the window says DONE", { skip }, async () => {
  const dir = mkdtempSync(join(tmpdir(), "bell-cmd-"));
  try {
    const old = await gitShow(`${OLD_AGENT_COMMIT}:${AGENT}`);
    const oldAgent = old ?? Buffer.from("# old agent\r\nfunction AddRefresh() {}\r\n");
    const installed = join(dir, "sync-agent.ps1");
    const site = join(dir, "site.ps1");
    // Get-ScheduledTask ו־Invoke-WebRequest מדומים: בלי משימה אמיתית ובלי לגשת לאתר החי
    const harness = join(dir, "harness.ps1");
    writeFileSync(harness, [
      "param([string]$Cmd, [string]$Dir, [string]$SiteFile)",
      "function Get-ScheduledTask { [pscustomobject]@{ TaskName = 'Nativ legacy sync'; TaskPath = '\\'; Actions = [pscustomobject]@{ Arguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"' + (Join-Path $Dir 'sync-agent.ps1') + '\"' } } }",
      "function Invoke-WebRequest { param($Uri, $OutFile, [switch]$UseBasicParsing) if ($Uri -ne 'https://gold-mes.vercel.app/legacy/sync-agent.ps1') { throw \"unexpected $Uri\" }; Copy-Item -LiteralPath $SiteFile -Destination (Join-Path (Get-Location).Path $OutFile) }",
      "$s = Get-Content -LiteralPath $Cmd -Raw",
      "Invoke-Expression ($s.Substring($s.LastIndexOf('#PS-START#') + 10))",
    ].join("\r\n"));
    const runCmd = () => powershell(["-File", harness, "-Cmd", join(process.cwd(), CMD), "-Dir", dir, "-SiteFile", site], dir);

    // before the upload: the site still has the old agent
    writeFileSync(installed, oldAgent);
    writeFileSync(site, oldAgent);
    const early = await runCmd();
    assert.match(early.out, /not the new one yet/, early.out);
    assert.match(early.out, /Nothing was changed/);
    assert.ok(readFileSync(installed).equals(oldAgent), "the agent is untouched");
    assert.equal(existsSync(join(dir, "sync-agent.new.ps1")), false, "no leftover");
    assert.equal(existsSync(join(dir, "sync-agent.ps1.bak")), false, "the backup isn't touched either");

    // after the upload
    const fresh = readFileSync(AGENT);
    writeFileSync(site, fresh);
    const done = await runCmd();
    assert.match(done.out, /DONE/, done.out);
    assert.ok(readFileSync(installed).equals(fresh), "the new agent, byte for byte, BOM included");
    assert.ok(readFileSync(join(dir, "sync-agent.ps1.bak")).equals(oldAgent), "the old one is the backup");
    assert.equal(existsSync(join(dir, "sync-agent.new.ps1")), false);
    assert.ok(statSync(installed).size > 1000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
