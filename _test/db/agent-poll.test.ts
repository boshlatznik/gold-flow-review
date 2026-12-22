// כמה פעמים מכשירים שואלים את האתר (14.10.2026: סוכן ההדפסה שאל כל 2 שניות יום ולילה, מסכים ברקע כל 8 שניות —
// המסד לא נרדם ומכסת החודש ב־Neon נגמרה אחרי 11 יום). האתר אומר לסוכן כמה לחכות, הסוכן מתעדכן לבד, ומסך ברקע לא שואל.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPrintAgent, listPrintAgents, setPrintAgentBackup, wakePrintAgents } from "@/lib/mes/print-agent";
import { listA4Printers } from "@/lib/mes/printer-api";
import { AGENT_VERSION, handlePrintAgent } from "@/lib/mes/print-agent.server";
import { AGENT_WAIT, agentOnlineMinutes, agentWait, isWorkTime, secondsToWork } from "@/lib/mes/rules/agent-wait";
import { startPolling } from "@/lib/poll";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
function must<T>(r: R<T>): T {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
}

const call = async (token: string, action: string, body: object = {}) =>
  (await handlePrintAgent(
    new Request(`http://x/api/print-agent/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }),
    action,
  ).then((r) => r.json())) as any;

test("print agent wait: 2 s right after printing, 10 s in work hours (Israel time; user 19.10 — Vercel quota), 5.5 min at night and on Shabbat so Neon sleeps (owner 25.10)", () => {
  assert.deepEqual(AGENT_WAIT, { busy: 2, work: 10, idle: 330 });
  assert.ok(AGENT_WAIT.idle > 5 * 60, "Neon suspends after 5 idle minutes — a shorter night wait keeps it awake all night");
  // 14.10.2026 יום ד׳. 10:00 בישראל = 07:00 UTC
  const wedMorning = new Date("2026-10-14T07:00:00Z");
  const wedNight = new Date("2026-10-14T21:30:00Z"); // 00:30 בלילה בישראל (כבר יום ה׳)
  const friAfternoon = new Date("2026-10-16T13:00:00Z"); // ו׳ 16:00
  const shabbat = new Date("2026-10-17T08:00:00Z"); // שבת 11:00
  assert.equal(isWorkTime(wedMorning), true);
  assert.equal(isWorkTime(wedNight), false);
  assert.equal(isWorkTime(friAfternoon), false);
  assert.equal(isWorkTime(shabbat), false);
  assert.equal(agentWait(wedMorning, null), AGENT_WAIT.work);
  assert.equal(agentWait(wedNight, null), AGENT_WAIT.idle);
  assert.equal(agentWait(shabbat, 3600), AGENT_WAIT.idle);
  // הודפס משהו לפני דקה — גם בלילה, ברצף (משמרת לילה)
  assert.equal(agentWait(wedNight, 60), AGENT_WAIT.busy);
  // משתמש, 18.10: מהר רק כשמדפיסים בפועל — שלוש דקות בלי הדפסה כבר לא "מדפיסים עכשיו"
  assert.equal(agentWait(wedMorning, 3 * 60), AGENT_WAIT.work);
  assert.equal(agentWait(wedNight, 3 * 60), AGENT_WAIT.idle);
  // מתעוררים בתחילת שעות העבודה: א׳ 04:57 בישראל (01:57 UTC) — ההמתנה עד 05:00, לא 5.5 דקות
  const sunBeforeWork = new Date("2026-10-18T01:57:00Z");
  assert.equal(isWorkTime(sunBeforeWork), false);
  assert.equal(secondsToWork(sunBeforeWork), 180);
  assert.equal(agentWait(sunBeforeWork, null), 180);
  assert.equal(secondsToWork(wedNight), null);
  // מחובר: ביום 3 דקות, בלילה 8 — יותר מההמתנה, אחרת סוכן תקין נראה מנותק והגיבוי לוקח עבודות
  assert.equal(agentOnlineMinutes(wedMorning), 3);
  assert.equal(agentOnlineMinutes(wedNight), 8);
  assert.ok(agentOnlineMinutes(wedNight) * 60 > AGENT_WAIT.idle);
});

test("print agent (user, 18.10: 'check only if someone actually prints'): only the agent that just printed asks every 2 s; the other agent in the plant keeps the normal wait", async () => {
  const uid = `ab-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל שני סוכנים" }));
  const server = must(await createPrintAgent({ data: "GOLD-SERVER" } as never));
  const nuc = must(await createPrintAgent({ data: "NUC" } as never));
  const printer = must(await listA4Printers())[0]!;
  const id = crypto.randomUUID();
  await raw(`insert into print_jobs (id, plant_id, printer_id, center_id, copies, status, detail, target, format, payload) values ($1, $2, $3, 'pack', 1, 'queued', 't', '10.20.30.9', 'raw', 'eA==')`, [id, p.plantId, printer.id]);
  assert.equal((await call(server.token, "jobs")).job?.id, id);
  assert.equal((await call(server.token, "jobs")).wait, AGENT_WAIT.busy, "the agent that printed — 2 s");
  assert.equal((await call(nuc.token, "jobs")).wait, agentWait(new Date(), null), "the other agent did not print — normal wait");
  // הדפסה לפני שלוש דקות — כבר לא מדפיסים עכשיו
  await raw(`update print_jobs set claimed_at = now() - interval '3 minutes', status = 'done' where id = $1`, [id]);
  assert.equal((await call(server.token, "jobs")).wait, agentWait(new Date(), null));
});

test("print agent (owner 3.11: \"יש איטיות בהדפסה של המדבקות\"): a worker opens a window that prints, and the plant's agent asks every 2 s for two minutes", async () => {
  const uid = `aw-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל מתעורר" }));
  const agent = must(await createPrintAgent({ data: "GOLD-SERVER" } as never));
  assert.equal((await call(agent.token, "jobs")).wait, agentWait(new Date(), null));
  must(await wakePrintAgents());
  assert.equal((await call(agent.token, "jobs")).wait, AGENT_WAIT.busy);
  assert.equal(agentWait(new Date("2026-10-14T07:00:00Z"), null, true), AGENT_WAIT.busy);
  await raw(`update print_agents set wake_until = now() - interval '1 second' where token_hash is not null and plant_id = (select plant_id from members where user_id = $1)`, [uid]);
  assert.equal((await call(agent.token, "jobs")).wait, agentWait(new Date(), null), "after that, back to the normal wait");
});

test("print agent: the site tells it how long to wait; a stuck job returns to the queue from hello, not from every poll; hello names the latest agent version", async () => {
  const uid = `ap-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל המתנה" }));
  const agent = must(await createPrintAgent({ data: "מחשב הדפסה" } as never));
  const hello = await call(agent.token, "hello", { computer: "GOLD-SERVER", version: "1.0.0", printers: [] });
  assert.equal(hello.latest, AGENT_VERSION);
  // אין עבודות במפעל בכלל — ההמתנה לפי השעה
  const empty = await call(agent.token, "jobs");
  assert.equal(empty.job, null);
  assert.equal(empty.wait, agentWait(new Date(), null));
  // עבודה בתור: נלקחת, ומיד שואלים שוב (אולי יש עוד)
  const printer = must(await listA4Printers())[0]!;
  const id = crypto.randomUUID();
  await raw(`insert into print_jobs (id, plant_id, printer_id, center_id, copies, status, detail, target, format, payload) values ($1, $2, $3, 'pack', 1, 'queued', 't', '10.20.30.9', 'raw', 'eA==')`, [id, p.plantId, printer.id]);
  const got = await call(agent.token, "jobs");
  assert.equal(got.job?.id, id);
  assert.equal(got.wait, 0);
  // הודפס עכשיו — 2 שניות עד הפנייה הבאה, גם בלילה
  const after = await call(agent.token, "jobs");
  assert.equal(after.job, null);
  assert.equal(after.wait, AGENT_WAIT.busy);
  // סוכן שנפל באמצע: העבודה תקועה ב"מדפיס". פנייה לעבודה לא מחזירה אותה לתור (שתי שאילתות בלבד בכל פנייה) — ה־hello כן
  await raw(`update print_jobs set claimed_at = now() - interval '5 minutes' where id = $1`, [id]);
  assert.equal((await call(agent.token, "jobs")).job, null);
  await call(agent.token, "hello", { computer: "GOLD-SERVER", version: AGENT_VERSION, printers: [] });
  assert.equal((await call(agent.token, "jobs")).job?.id, id, "back in the queue after hello");
});

test("the agent file on the site is the version the site announces, and it obeys wait", () => {
  const script = readFileSync("public/print-agent/netiv-print-agent.ps1", "utf8");
  assert.ok(script.includes(`$Version = "${AGENT_VERSION}"`), "netiv-print-agent.ps1 $Version = AGENT_VERSION — otherwise agents update forever");
  assert.match(script, /\$reply\.wait/);
  assert.match(script, /Start-Sleep -Seconds \$wait/);
  assert.match(script, /Update-Agent/);
  // התקנה מחדש של סוכן קיים (1.0.0 לא מתעדכן לבד): לוקחים את המפתח שנשמר במחשב, בלי לשאול — הוא מוצג באתר רק פעם אחת
  const install = readFileSync("public/print-agent/install.ps1", "utf8");
  assert.ok(install.includes('$saved = Join-Path $Target "config.json"'), "reads the saved key");
  assert.ok(install.includes("if ($script:SavedToken) { $tokenBox.Text = $script:SavedToken }"), "the saved key is filled in the window — a new key pasted there replaces it (19.10: new keys stayed unused)");
  assert.equal(install.charCodeAt(0), 0xfeff, "BOM for Hebrew in PowerShell 5.1");
});

test("a screen refreshes only while it is shown: none in a background tab, at once when it comes back", () => {
  let state: DocumentVisibilityState = "visible";
  const listeners: (() => void)[] = [];
  const doc = {
    get visibilityState() {
      return state;
    },
    addEventListener: (_: string, fn: () => void) => listeners.push(fn),
    removeEventListener: (_: string, fn: () => void) => listeners.splice(listeners.indexOf(fn), 1),
  } as unknown as Document;
  let tick: (() => void) | null = null;
  let cleared = false;
  const timers = { setInterval: (fn: () => void) => ((tick = fn), 1), clearInterval: () => void (cleared = true) };
  let loads = 0;
  const stop = startPolling(() => loads++, 8000, doc, timers);
  assert.equal(loads, 1, "loads when opened");
  tick!();
  assert.equal(loads, 2);
  state = "hidden";
  tick!();
  tick!();
  assert.equal(loads, 2, "no requests from a background tab");
  state = "visible";
  listeners.forEach((fn) => fn());
  assert.equal(loads, 3, "back on screen — loads at once");
  stop();
  assert.equal(cleared, true);
  assert.equal(listeners.length, 0);
});

test("print agent (user, 15.10: a sign printed by itself at an unrelated moment): a job that waited more than 15 minutes is not printed late — queued it expires, stuck in 'printing' it is not sent again; both say why; a fresh one still prints", async () => {
  const uid = `as-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל שלט ישן" }));
  const agent = must(await createPrintAgent({ data: "מחשב הדפסה" } as never));
  const printer = must(await listA4Printers())[0]!;
  const job = async (status: string, minutesAgo: number, claimedAgo: number | null = null) => {
    const id = crypto.randomUUID();
    await raw(
      `insert into print_jobs (id, plant_id, printer_id, center_id, copies, status, detail, target, format, payload, created_at, claimed_at)
       values ($1, $2, $3, 'pack', 1, $4, 't', '10.20.30.9', 'raw', 'eA==', now() - make_interval(mins => $5), case when $6::int is null then null else now() - make_interval(mins => $6::int) end)`,
      [id, p.plantId, printer.id, status, minutesAgo, claimedAgo],
    );
    return id;
  };
  const oldQueued = await job("queued", 120);
  const oldStuck = await job("printing", 60, 55);
  const freshStuck = await job("printing", 5, 4);
  // לפני hello: הישנה בתור לא נלקחת
  assert.equal((await call(agent.token, "jobs")).job, null, "a sign queued two hours ago is not printed now");
  await call(agent.token, "hello", { computer: "GOLD-SERVER", version: AGENT_VERSION, printers: [] });
  const rows = (await raw(`select id, status, error from print_jobs where plant_id = $1`, [p.plantId])) as any[];
  const by = (id: string) => rows.find((r) => r.id === id);
  assert.equal(by(oldQueued).status, "failed");
  assert.match(by(oldQueued).error, /לא הודפס בזמן/);
  assert.equal(by(oldStuck).status, "failed", "not sent again — it may have printed");
  assert.match(by(oldStuck).error, /לא ידוע אם הודפס/);
  assert.equal(by(freshStuck).status, "queued", "a fresh stuck job goes back to the queue");
  assert.equal((await call(agent.token, "jobs")).job?.id, freshStuck);
});

test("backup agent (user, 18.10: 'the NUC stays as backup — all printing, labels included, goes out from GOLD-SERVER'): while the main agent is connected the backup takes nothing and asks once a minute; main gone for 3 minutes — the backup prints", async () => {
  const uid = `bk-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל גיבוי" }));
  const main = must(await createPrintAgent({ data: "מחשב הדפסה" } as never));
  const nuc = must(await createPrintAgent({ data: "NUC" } as never));
  assert.equal(must(await setPrintAgentBackup({ id: nuc.id, backup: true } as never)), true);
  assert.equal(must(await listPrintAgents()).find((a) => a.id === nuc.id)?.backup, true, "shown as backup");
  await call(main.token, "hello", { computer: "GOLD-SERVER", version: AGENT_VERSION, printers: [] });
  await call(nuc.token, "hello", { computer: "TOMS_NUC", version: AGENT_VERSION, printers: [] });
  const printer = must(await listA4Printers())[0]!;
  const id = crypto.randomUUID();
  // מדבקה לפי IP — כל סוכן יכול להדפיס אותה, אבל היא של הראשי
  await raw(`insert into print_jobs (id, plant_id, printer_id, center_id, copies, status, detail, target, format, payload) values ($1, $2, $3, 'pack', 1, 'queued', 't', '10.20.30.252', 'raw', 'eA==')`, [id, p.plantId, printer.id]);
  const fromNuc = await call(nuc.token, "jobs");
  assert.equal(fromNuc.job, null, "the backup leaves it to the main agent");
  assert.equal(fromNuc.wait, AGENT_WAIT.idle, "and asks again only in a minute");
  assert.equal((await call(main.token, "jobs")).job?.id, id, "the main agent prints it");
  // הראשי נפל: 4 דקות בלי hello
  // ביום 3 דקות, בלילה 8 (rules/agent-wait) — דקה יותר מהחלון של עכשיו, כדי שהבדיקה תעבור בכל שעה
  await raw(`update print_agents set last_seen = now() - make_interval(mins => $2) where id = $1`, [main.id, agentOnlineMinutes(new Date()) + 1]);
  const id2 = crypto.randomUUID();
  await raw(`insert into print_jobs (id, plant_id, printer_id, center_id, copies, status, detail, target, format, payload) values ($1, $2, $3, 'pack', 1, 'queued', 't', '10.20.30.252', 'raw', 'eA==')`, [id2, p.plantId, printer.id]);
  assert.equal((await call(nuc.token, "jobs")).job?.id, id2, "main is down — the backup prints");
  // הראשי חזר
  await call(main.token, "hello", { computer: "GOLD-SERVER", version: AGENT_VERSION, printers: [] });
  assert.equal((await call(nuc.token, "jobs")).wait, AGENT_WAIT.idle, "main is back — the backup steps aside");
});

test("print agents (user, 19.10: 'the cancelled agents still show'): a key that never connected is gone from the list after a day; a fresh one and a computer that connected once stay", async () => {
  const uid = `ag-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  must(await api.bootstrap({ plantName: "מפעל מפתחות" }));
  const stale = must(await createPrintAgent({ data: "ישן" } as never));
  const fresh = must(await createPrintAgent({ data: "חדש" } as never));
  const off = must(await createPrintAgent({ data: "כבוי" } as never));
  await raw(`update print_agents set created_at = now() - interval '2 days' where id = $1`, [stale.id]);
  await raw(`update print_agents set created_at = now() - interval '40 days', last_seen = now() - interval '30 days' where id = $1`, [off.id]);
  const ids = must(await listPrintAgents()).map((a) => a.id);
  assert.ok(!ids.includes(stale.id), "never connected, a day old — removed");
  assert.ok(ids.includes(fresh.id), "just created — waits for the install");
  assert.ok(ids.includes(off.id), "connected once — stays even when off");
});
