/**
 * Sticker printer outage 16.12.2026 (the owner: "אני רוצה לקבל דוח מלא, מדוע זה קרה, איך אתה מונע את זה בעתיד").
 * 07:56 IL GOLD-SERVER restarted; its print agent (the only computer with win:M402n_glue = 10.20.30.117) did not come back, the NUC's
 * agent kept calling in. Three gaps, each tested here (src/lib/mes/rules/print-reach.ts, print-reach.server.ts):
 *   1. no alert: the health rule took the YOUNGEST agent, so the NUC hid GOLD's silence. Now: printers no computer can print = high
 *      incident per computer, after 5 minutes, cleared when it is back.
 *   2. "connected" said yes (any agent online), so a label sent in the outage expired after 15 minutes. Now it waits for the line.
 *   3. no failover: an agent whose own Windows queue points at the same printer address takes the job, under its own queue name.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPrintAgent } from "@/lib/mes/print-agent";
import { AGENT_VERSION, handlePrintAgent } from "@/lib/mes/print-agent.server";
import { printPathOnline } from "@/lib/mes/print-path.server";
import { DOWN_MIN, printDownKey, watchPrintReach } from "@/lib/mes/print-reach.server";
import { aliasFor, queuesOf, reachOf, unreachable, type ReachAgent } from "@/lib/mes/rules/print-reach";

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

// the scans of 16.12 (db-read print-failover-1612): GOLD's queues have TCP/IP ports, the NUC's are WSD (no address)
const GOLD_SCAN = [
  { target: "win:M402n_glue", name: "M402n_glue", model: "HP M402-M403 n-dne-6", kind: "windows", ip: "10.20.30.117" },
  { target: "win:OKI_AREF", name: "OKI_AREF", model: "OKI", kind: "windows", ip: "10.20.30.162" },
  { target: "win:OKI_TAMIR", name: "OKI_TAMIR", model: "OKI", kind: "windows" },
];
const NUC_WSD = [{ target: "win:NPIAE2915 (HP LaserJet M402n)", name: "NPIAE2915 (HP LaserJet M402n)", model: "HP LaserJet M402n", kind: "windows" }];
const NUC_TCP = [{ ...NUC_WSD[0], ip: "10.20.30.117" }];

test("rules: a Windows queue is printed only by a computer that has it, or by its own queue to the same address", () => {
  const gold: ReachAgent = { id: "gold", computer: "GOLD-SERVER", online: false, queues: queuesOf(GOLD_SCAN) };
  const nuc: ReachAgent = { id: "nuc", computer: "TOMS_NUC", online: true, queues: queuesOf(NUC_WSD) };
  const glue = { id: "g", name: "מדפסת הדבקה", target: "win:M402n_glue" };
  const white = { id: "w", name: "מדפסת מדבקות לבנה", target: "10.20.30.251:9100" };
  // 16.12 as it was: the NUC is online but has no way to the glue printer; the network label printer it can print
  assert.deepEqual(reachOf(glue, [gold, nuc]), { kind: "none", holders: ["GOLD-SERVER"] });
  assert.deepEqual(reachOf(white, [gold, nuc]), { kind: "own", agentId: "nuc" });
  assert.deepEqual(unreachable([glue, white, { id: "t", name: "מדפסת עובד ב", target: "win:OKI_TAMIR" }], [gold, nuc]), [
    { holder: "GOLD-SERVER", printers: [{ id: "g", name: "מדפסת הדבקה" }, { id: "t", name: "מדפסת עובד ב" }] },
  ]);
  // GOLD back: its own queue
  assert.deepEqual(reachOf(glue, [{ ...gold, online: true }, nuc]), { kind: "own", agentId: "gold" });
  // the NUC's queue on a TCP/IP port to 10.20.30.117: it takes over under its own queue name
  const nucTcp = { ...nuc, queues: queuesOf(NUC_TCP) };
  assert.deepEqual(reachOf(glue, [gold, nucTcp]), { kind: "alias", agentId: "nuc", target: "win:NPIAE2915 (HP LaserJet M402n)", ip: "10.20.30.117" });
  assert.equal(aliasFor("win:M402n_glue", "nuc", [gold, nucTcp]), "win:NPIAE2915 (HP LaserJet M402n)");
  assert.equal(aliasFor("win:M402n_glue", "nuc", [{ ...gold, online: true }, nucTcp]), null, "never while the owner is up");
  // a server that owns the printer counts
  assert.deepEqual(reachOf({ ...glue, serverOwned: true }, [gold, nuc]), { kind: "server" });
  // the fax queue is never a printer
  assert.deepEqual(queuesOf([{ target: "win:Lexmark Universal Fax", faxQueue: true, ip: "10.20.30.5" }]), []);
});

async function outage(name: string, nucScan: object[]) {
  const uid = `pr-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  const gold = must(await createPrintAgent({ data: "מחשב הדפסה" } as never));
  const nuc = must(await createPrintAgent({ data: "NUC" } as never));
  await call(gold.token, "hello", { computer: "GOLD-SERVER", version: AGENT_VERSION, printers: GOLD_SCAN });
  await call(nuc.token, "hello", { computer: "TOMS_NUC", version: AGENT_VERSION, printers: nucScan });
  const glue = crypto.randomUUID();
  await raw(`insert into printers (id, plant_id, name, queue_name, paper, active, agent_id) values ($1, $2, 'מדפסת הדבקה', 'win:M402n_glue', 'a4', true, $3)`, [glue, p.plantId, gold.id]);
  // it printed this morning (07:44), so it is watched
  await raw(`insert into print_jobs (id, plant_id, printer_id, center_id, copies, status, detail, target, format, payload, agent_id) values ($1, $2, $3, 'glue', 1, 'done', 't', 'win:M402n_glue', 'png-pages', null, $4)`, [crypto.randomUUID(), p.plantId, glue, gold.id]);
  // 07:59: GOLD's agent called for the last time; the restart; 20 minutes later it is still silent
  await raw(`update print_agents set last_seen = now() - interval '20 minutes' where id = $1`, [gold.id]);
  // the fast path's in-memory heartbeat (when PRINT_FAST_PATH is on) forgets it too: the restart wiped nothing on the site, it just aged
  (await import("@/lib/mes/print-wake.server")).resetPrintWakeMemory();
  await raw(`update print_agents set last_seen = now() where id = $1`, [nuc.id]);
  const inc = async () => ((await raw(`select status, severity, message, fix_hint from incidents where plant_scope = $1 and key = $2`, [p.plantId, printDownKey("GOLD-SERVER")])) as any[])[0];
  return { plantId: p.plantId, gold, nuc, glue, inc };
}

test("16.12: GOLD-SERVER silent while the NUC calls in → a high alert naming the computer and the printer; cleared when it is back", async () => {
  const { plantId, gold, inc } = await outage("מפעל אתחול GOLD", NUC_WSD);
  const sql = await getSql();
  const now = new Date();
  // the health rule that existed: the youngest agent's age = the NUC's, fresh, so "printing works"
  const ages = (await raw(`select floor(extract(epoch from now() - last_seen) / 60)::int as age from print_agents where plant_id = $1`, [plantId])) as any[];
  assert.ok(Math.min(...ages.map((a) => Number(a.age))) < DOWN_MIN, "the old min-age rule saw a live agent");

  await watchPrintReach(sql, now);
  const open = await inc();
  assert.ok(open, "an incident for GOLD-SERVER's printers");
  assert.equal(open.status, "open");
  assert.equal(open.severity, "high");
  assert.match(open.message, /מדפסת הדבקה/);
  assert.match(open.message, /GOLD-SERVER/);
  assert.match(open.fix_hint, /1\. /);
  assert.match(open.fix_hint, /manage\?tab=printers/);

  // GOLD calls in again: resolved by the system
  await call(gold.token, "jobs");
  await raw(`update print_agents set last_seen = now() where id = $1`, [gold.id]);
  await watchPrintReach(sql, new Date());
  assert.equal((await inc()).status, "resolved");
});

test("16.12: a label sent while no computer has the glue queue waits for the line instead of expiring after 15 minutes", async () => {
  const { plantId, glue } = await outage("מפעל תווית ממתינה", NUC_WSD);
  const sql = await getSql();
  assert.equal(await printPathOnline(sql, plantId, glue), false, "the NUC is online but can't print win:M402n_glue");
});

test("failover: the NUC's own queue to 10.20.30.117 takes the glue job under its own name; never while GOLD is up", async () => {
  const { plantId, gold, nuc, glue } = await outage("מפעל גיבוי לפי כתובת", NUC_TCP);
  const sql = await getSql();
  assert.equal(await printPathOnline(sql, plantId, glue), true, "a way to the printer exists");
  const id = crypto.randomUUID();
  await raw(`insert into print_jobs (id, plant_id, printer_id, center_id, copies, status, detail, target, format, payload) values ($1, $2, $3, 'glue', 1, 'queued', 't', 'win:M402n_glue', 'png-pages', '{"pages":[]}')`, [id, plantId, glue]);
  const got = (await call(nuc.token, "jobs")).job;
  assert.equal(got?.id, id, "the NUC takes the job");
  assert.equal(got.target, "win:NPIAE2915 (HP LaserJet M402n)", "through its own queue");
  assert.deepEqual(await call(nuc.token, "result", { id, ok: true }), { ok: true });
  const row = ((await raw(`select status, target, agent_id from print_jobs where id = $1`, [id])) as any[])[0];
  assert.equal(row.status, "done");
  assert.equal(row.target, "win:M402n_glue", "the row keeps the printer's own target");

  // GOLD is back: the next glue job is GOLD's, the NUC does not take it
  await call(gold.token, "jobs");
  await raw(`update print_agents set last_seen = now() where id = $1`, [gold.id]);
  const id2 = crypto.randomUUID();
  await raw(`insert into print_jobs (id, plant_id, printer_id, center_id, copies, status, detail, target, format, payload) values ($1, $2, $3, 'glue', 1, 'queued', 't', 'win:M402n_glue', 'png-pages', '{"pages":[]}')`, [id2, plantId, glue]);
  assert.equal((await call(nuc.token, "jobs")).job, null);
  assert.equal((await call(gold.token, "jobs")).job?.id, id2);
});
