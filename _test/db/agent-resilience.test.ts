// The print agent restarts and rolls back by itself (audit 10.12.2026 #6 #7 #16 #17, docs/audit/2026-12-10-resilience.md). The site's side:
//   #17 progress extends the lease of a job that is still printing, so a long print is not handed out again after 3 minutes; a late
//       "printed" for a job that already went back to the queue closes it instead of letting it print a second time;
//   #7  an agent that rolled back tells the site (event agent-update-rollback): one alerts_log row, and that version is not offered to that
//       agent again for 6 hours (an agent on 1.6.1 has no rollback of its own and would download the same version at its next hello);
//   the files: netiv-print-agent.ps1 is the version the site announces, keeps one copy, exits after an update, and the installer's task
//   repeats every 5 minutes. The agent's own logic runs in scripts/agent-tests (Windows CI).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPrintAgent } from "@/lib/mes/print-agent";
import { listA4Printers } from "@/lib/mes/printer-api";
import { AGENT_VERSION, ROLLBACK_HOLD_HOURS, handlePrintAgent } from "@/lib/mes/print-agent.server";
import { CONNECTOR_VERSION } from "@/lib/mes/rules/remote-printer";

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

async function plantWithAgent(name: string) {
  const uid = `pr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  const agent = must(await createPrintAgent({ data: "מחשב הדפסה" } as never));
  const printer = must(await listA4Printers())[0]!;
  const job = async () => {
    const id = crypto.randomUUID();
    await raw(`insert into print_jobs (id, plant_id, printer_id, center_id, copies, status, detail, target, format, payload) values ($1, $2, $3, 'pack', 1, 'queued', 't', '10.20.30.9', 'raw', 'eA==')`, [id, p.plantId, printer.id]);
    return id;
  };
  return { plantId: p.plantId, agent, job };
}

const status = async (id: string) => ((await raw(`select status, agent_id, claimed_at from print_jobs where id = $1`, [id])) as any[])[0];

test("#17: progress keeps a long print from going back to the queue; without it the job is handed out again after 3 minutes", async () => {
  const { agent, job } = await plantWithAgent("מפעל הדפסה ארוכה");
  const id = await job();
  assert.equal((await call(agent.token, "jobs")).job?.id, id);
  // 4 minutes into the print: the agent says it is still printing
  await raw(`update print_jobs set claimed_at = now() - interval '4 minutes' where id = $1`, [id]);
  assert.deepEqual(await call(agent.token, "progress", { id }), { ok: true });
  await call(agent.token, "hello", { computer: "GOLD-SERVER", version: AGENT_VERSION, printers: [] });
  assert.equal((await status(id)).status, "printing", "still printing: not handed out again");
  // another agent's job, or a finished one, is not extended
  assert.deepEqual(await call(agent.token, "progress", { id: crypto.randomUUID() }), { ok: false });
  // no progress for 4 minutes: back to the queue, as before
  await raw(`update print_jobs set claimed_at = now() - interval '4 minutes' where id = $1`, [id]);
  await call(agent.token, "hello", { computer: "GOLD-SERVER", version: AGENT_VERSION, printers: [] });
  assert.equal((await status(id)).status, "queued");
});

test("#17: the result came late (no network after printing) and the job is back in the queue: it is closed as printed, not printed again", async () => {
  const { agent, job } = await plantWithAgent("מפעל תוצאה מאוחרת");
  const id = await job();
  assert.equal((await call(agent.token, "jobs")).job?.id, id);
  await raw(`update print_jobs set claimed_at = now() - interval '5 minutes' where id = $1`, [id]);
  await call(agent.token, "hello", { computer: "GOLD-SERVER", version: AGENT_VERSION, printers: [] });
  assert.equal((await status(id)).status, "queued", "went back to the queue");
  assert.deepEqual(await call(agent.token, "result", { id, ok: true }), { ok: true });
  const after = await status(id);
  assert.equal(after.status, "done");
  assert.equal(after.agent_id, agent.id);
  assert.equal((await call(agent.token, "jobs")).job, null, "nothing left to print");
  // a late failure does not close a queued job: it may still print
  const other = await job();
  assert.deepEqual(await call(agent.token, "result", { id: other, ok: false, error: "x" }), { ok: false });
  assert.equal((await status(other)).status, "queued");
});

test("#7: an agent that rolled back is not offered that version again for 6 hours; the rollback is logged once per event", async () => {
  const { plantId, agent } = await plantWithAgent("מפעל חזרה לגרסה");
  const old = "1.6.1";
  assert.equal((await call(agent.token, "hello", { computer: "GOLD-SERVER", version: old, printers: [] })).latest, AGENT_VERSION, "an old agent is offered the latest");
  const ev = await call(agent.token, "event", { kind: "agent-update-rollback", computer: "GOLD-SERVER", from: AGENT_VERSION, to: old, why: "אין hello תוך 2 דקות" });
  assert.deepEqual(ev, { ok: true, logged: true });
  const rows = (await raw(`select source, kind, action, ref, level, project, title from alerts_log where ref = $1`, [agent.id])) as any[];
  assert.equal(rows.length, 1);
  assert.deepEqual({ ...rows[0], title: undefined }, { source: "agent", kind: "agent-update-rollback", action: AGENT_VERSION, ref: agent.id, level: "error", project: plantId, title: undefined });
  assert.match(rows[0].title, /GOLD-SERVER: סוכן ההדפסה חזר מגרסה .* לגרסה 1\.6\.1/);
  assert.equal((await call(agent.token, "hello", { computer: "GOLD-SERVER", version: old, printers: [] })).latest, old, "held: the agent is offered its own version");
  // after the hold, the latest is offered again
  await raw(`update alerts_log set received_at = now() - make_interval(hours => $2) - interval '1 minute' where ref = $1`, [agent.id, ROLLBACK_HOLD_HOURS]);
  assert.equal((await call(agent.token, "hello", { computer: "GOLD-SERVER", version: old, printers: [] })).latest, AGENT_VERSION);
  // an agent already on the latest is never held, and an unknown event is refused
  assert.equal((await call(agent.token, "hello", { computer: "GOLD-SERVER", version: AGENT_VERSION, printers: [] })).latest, AGENT_VERSION);
  assert.deepEqual(await call(agent.token, "event", { kind: "something" }), { ok: false });
});

test("the files: the agent is the announced version, keeps one copy, checks a download, exits after an update; the task repeats every 5 minutes", () => {
  const agent = readFileSync("public/print-agent/netiv-print-agent.ps1", "utf8");
  assert.ok(agent.includes(`$Version = "${AGENT_VERSION}"`));
  assert.match(agent, /Threading\.Mutex\(\$false, "Global\\NetivPrintAgent"\)/);
  assert.match(agent, /\[Management\.Automation\.Language\.Parser\]::ParseInput/, "a download is parsed before it replaces the agent");
  assert.match(agent, /netiv-print-agent\.prev\.ps1/);
  assert.match(agent, /\r?\n# --- end of netiv-print-agent\.ps1 ---\r?\n?$/, "the last line, which a cut download does not have");
  assert.doesNotMatch(agent, /עוצר\."; break/, "401 is a wait, not a stop");
  assert.match(agent, /\$client\.SendTimeout = 30000/);
  assert.match(agent, /"png-pages" \{[\s\S]{0,200}Print-PagesTimed/, "A4 pages print with a time limit");
  assert.doesNotMatch(agent.slice(agent.indexOf("function Update-Agent")), /Start-Process powershell\.exe -WindowStyle Hidden -ArgumentList/, "no copy started outside the task after an update");
  const install = readFileSync("public/print-agent/install.ps1", "utf8");
  assert.match(install, /-RepetitionInterval \(New-TimeSpan -Minutes 5\)/);
  assert.match(install, /-MultipleInstances IgnoreNew/);
  const connector = readFileSync("public/supplier-connector/gold-flow-connector.ps1", "utf8");
  assert.ok(connector.includes(`$Version = "${CONNECTOR_VERSION}"`));
  assert.match(connector, /-RepetitionInterval \(New-TimeSpan -Minutes 5\)/);
  assert.match(connector, /-MultipleInstances IgnoreNew/);
  assert.match(connector, /Threading\.Mutex\(\$false, "Global\\GoldFlowConnector"\)/);
  assert.doesNotMatch(connector, /\$script:stop = \$true\r?\n\s*\} else \{/, "401 is a wait, not a stop");
  assert.match(connector, /Print-PagesTimed \$printer/);
});

test("#7 hash-query and the hash-sync runner: a rollback is logged and held 6 hours for that plant's agent; an agent on the latest is never held", async () => {
  const { handleHashQuery, useHashStore, HASH_QUERY_VERSION } = await import("@/lib/mes/hash-query.server");
  useHashStore("memory");
  const uid = `hr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "בעלים", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל חזרת חשבשבת" }));
  const { token } = must(await api.createHashToken());
  const hq = async (action: string, body: unknown) =>
    (await (await handleHashQuery(new Request(`http://t/api/hash-query/${action}`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }), action)).json()) as Record<string, any>;
  const old = "1.15.0";
  assert.equal((await hq("next", { computer: "MAIN_SERVER", version: old })).latest, HASH_QUERY_VERSION);
  assert.deepEqual(await hq("event", { kind: "agent-update-rollback", agent: "hash-query", computer: "MAIN_SERVER", from: HASH_QUERY_VERSION, to: old, why: "3 starts" }), { ok: true, logged: true });
  assert.equal((await hq("next", { computer: "MAIN_SERVER", version: old })).latest, old, "held: offered its own version");
  assert.equal((await hq("next", { computer: "MAIN_SERVER", version: HASH_QUERY_VERSION })).latest, HASH_QUERY_VERSION);
  // the hash-sync runner reports through the same key; it is its own agent and does not hold hash-query
  assert.deepEqual(await hq("event", { kind: "agent-update-rollback", agent: "hash-sync", computer: "MAIN_SERVER", from: "2026.12.13.2", to: "2026.12.13.1", why: "two failed runs" }), { ok: true, logged: true });
  const rows = (await raw(`select ref, action, title from alerts_log where project = $1 and kind = 'agent-update-rollback' order by received_at, title`, [p.plantId])) as any[];
  assert.deepEqual(rows.map((r) => [r.ref, r.action]).sort(), [[`hash-query:${p.plantId}`, HASH_QUERY_VERSION], [`hash-sync:${p.plantId}`, "2026.12.13.2"]].sort());
  assert.ok(rows.some((r) => /הקליטה לחשבשבת \(hash-sync\) חזר מגרסה 2026\.12\.13\.2 לגרסה 2026\.12\.13\.1/.test(r.title)));
  assert.deepEqual(await hq("event", { kind: "other" }), { ok: false });
  // after 6 hours the latest is offered again (the temp store keeps an answer a minute: cleared here)
  await raw(`update alerts_log set received_at = now() - interval '7 hours' where project = $1`, [p.plantId]);
  useHashStore("memory");
  assert.equal((await hq("next", { computer: "MAIN_SERVER", version: old })).latest, HASH_QUERY_VERSION);
});

test("#7 #25 the Hashavshevet agent files: versions raised, no empty catch, a last line, and the runner is written by hash-sync.ps1", () => {
  const sync = readFileSync("public/hashavshevet/hash-sync.ps1", "utf8");
  const query = readFileSync("public/hashavshevet/hash-query.ps1", "utf8");
  const setup = readFileSync("public/hashavshevet/hash-sync-setup.ps1", "utf8");
  for (const [name, text] of [["hash-sync.ps1", sync], ["hash-query.ps1", query], ["hash-sync-setup.ps1", setup]] as const) {
    assert.doesNotMatch(text, /catch \{\s*\}/, `${name}: every catch logs (audit #25)`);
  }
  assert.match(sync, /\r?\n# --- end of hash-sync\.ps1 ---\r?\n?$/);
  assert.match(query, /\r?\n# --- end of hash-query\.ps1 ---\r?\n?$/);
  assert.match(sync, /^\$AgentVersion = "2026\.12\.15\.1"/m); // 2026.12.15.1: cards get BarCode / Localization NULL, and the empty-text ones are repaired once
  assert.match(query, /^\$Version = "1\.17\.0"/m); // 1.17.0 (15.12): the read-only itemfull kind; the self-update and rollback of 1.16.0 are unchanged
  assert.doesNotMatch(query, /& \$PSCommandPath @PSBoundParameters/, "no new copy started inside the old process");
  assert.match(setup, /-WriteRunner -RunnerDir \$Dir -Site \$Site/);
  assert.doesNotMatch(setup, /\$runner = @"/, "the runner text lives in hash-sync.ps1 only");
});
