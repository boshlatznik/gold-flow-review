/**
 * A failed print alerts per PRINTER (the owner 14.12.2026: "למה לא קיבלתי התראה? ... כתוב שהמדפסת כבויה, היא דולקת").
 * Live on 14.12: the office label printer 10.20.30.252 failed at 12:44 (no connection), the shipping label printer 10.20.30.251 printed at
 * 12:51, and that good print "resolved" the incident print:failed:ql-raster. The next failure at 17:36 came back within 24 hours of
 * that system clear and opened quietly as a flap. the owner was never told. See src/lib/mes/print-incident.server.ts.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPrintAgent } from "@/lib/mes/print-agent";
import { AGENT_VERSION, handlePrintAgent } from "@/lib/mes/print-agent.server";
import { hostOf, isNoConnection, printFailedKey, scanVerdict } from "@/lib/mes/print-incident.server";
import { isFlap, FLAP_HOURS } from "@/lib/incidents/rules";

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

const NO_LINK = "אין חיבור למדפסת 10.20.30.252 (כבויה, לא מחוברת לרשת, או שהכתובת השתנתה)";

async function plant(name: string) {
  const uid = `pi-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  const agent = must(await createPrintAgent({ data: "מחשב הדפסה" } as never));
  const office = crypto.randomUUID();
  const white = crypto.randomUUID();
  await raw(`insert into printers (id, plant_id, name, queue_name, model, paper, active) values ($1, $2, 'מדפסת מדבקות משרד', '10.20.30.252', 'Brother-Office', 'label', true)`, [office, p.plantId]);
  await raw(`insert into printers (id, plant_id, name, queue_name, model, paper, active) values ($1, $2, 'מדפסת מדבקות לבנה', '10.20.30.251', 'Brother - Levana', 'label', true)`, [white, p.plantId]);
  const print = async (printerId: string, target: string, ok: boolean) => {
    const id = crypto.randomUUID();
    await raw(`insert into print_jobs (id, plant_id, printer_id, center_id, copies, status, detail, target, format, payload) values ($1, $2, $3, 'pack', 1, 'queued', 't', $4, 'ql-raster', 'eA==')`, [id, p.plantId, printerId, target]);
    const got = (await call(agent.token, "jobs")).job;
    assert.equal(got?.id, id, "the agent takes the job");
    assert.deepEqual(await call(agent.token, "result", ok ? { id, ok: true } : { id, ok: false, error: NO_LINK }), { ok: true });
  };
  const inc = async (key: string) =>
    ((await raw(`select id, status, cycle, message, fix_hint, resolved_by from incidents where plant_scope = $1 and key = $2`, [p.plantId, key])) as any[])[0];
  const levels = async (id: string, cycle: number) =>
    ((await raw(`select level from incident_alerts where incident_id = $1 and cycle = $2`, [id, cycle])) as any[]).map((r) => r.level as string);
  return { plantId: p.plantId, agent, office, white, print, inc, levels };
}

test("scanVerdict: seen / moved (same make, free address) / gone / unknown", () => {
  const seen = [
    { ip: "10.20.30.251", model: "Brother QL-820NWB", computer: "GOLD-SERVER" },
    { ip: "10.20.30.77", model: "Brother QL-820NWB", computer: "GOLD-SERVER" },
    { ip: "10.20.30.162", model: "OKI B432", computer: "GOLD-SERVER" },
  ];
  const used = new Set(["10.20.30.251", "10.20.30.252", "10.20.30.162"]);
  assert.deepEqual(scanVerdict("10.20.30.252", "Brother-Office", seen, used), { kind: "moved", ip: "10.20.30.77", model: "Brother QL-820NWB" });
  assert.deepEqual(scanVerdict("10.20.30.251:9100", "Brother - Levana", seen, used), { kind: "seen" });
  // another maker on a free address is not "moved"; an address another printer of the plant uses is not either
  assert.deepEqual(scanVerdict("10.20.30.252", "Brother-Office", seen.filter((s) => s.ip !== "10.20.30.77"), used), { kind: "gone" });
  assert.deepEqual(scanVerdict("10.20.30.252", "Zebra", seen, used), { kind: "gone" });
  assert.deepEqual(scanVerdict("win:OKI_AREF", "OKI", seen, used), { kind: "unknown" });
  assert.deepEqual(scanVerdict("10.20.30.252", "Brother", [], used), { kind: "unknown" });
  assert.equal(hostOf("10.20.30.252:9100"), "10.20.30.252");
  assert.equal(hostOf("win:x"), "");
  assert.ok(isNoConnection(NO_LINK));
  assert.ok(!isNoConnection("אין נייר"));
  // the flap window: 24 hours by default, a printer passes 1
  const at = new Date("2026-12-14T10:37:04Z").toISOString();
  assert.ok(isFlap("system", at, new Date("2026-12-14T15:36:46Z")), `default ${FLAP_HOURS} h`);
  assert.ok(!isFlap("system", at, new Date("2026-12-14T15:36:46Z"), 1));
  assert.ok(isFlap("system", at, new Date("2026-12-14T11:00:00Z"), 1));
});

test("14.12: a good print on 10.20.30.251 does not clear 10.20.30.252's failure; the incident names the printer and the scan's new address", async () => {
  const { agent, office, white, print, inc, levels } = await plant("מפעל מדפסת משרד");
  // the agents' scan (every 10 minutes): 251 answers, a Brother answers on 10.20.30.77, nothing on 252
  await call(agent.token, "hello", {
    computer: "GOLD-SERVER",
    version: AGENT_VERSION,
    printers: [
      { target: "10.20.30.251", name: "Brother QL-820NWB · 10.20.30.251", model: "Brother QL-820NWB", kind: "network" },
      { target: "10.20.30.77", name: "Brother QL-820NWB · 10.20.30.77", model: "Brother QL-820NWB", kind: "network" },
    ],
  });
  await print(office, "10.20.30.252", false);
  const open = await inc(printFailedKey(office));
  assert.ok(open, "one incident for the office printer");
  assert.equal(open.status, "open");
  assert.match(open.message, /מדפסת מדבקות משרד/);
  assert.match(open.message, /10\.0\.0\.252/);
  assert.match(open.message, /מחשב הדפסה/, "which computer sent it");
  assert.match(open.fix_hint, /10\.0\.0\.77/, "the scan found the printer on a new address");
  assert.match(open.fix_hint, /manage\?tab=printers/);
  assert.equal(await inc("print:failed:ql-raster"), undefined, "no per-format incident any more");

  // the shipping label printer prints: the office printer's failure stays open (before 14.12 it was resolved here)
  await print(white, "10.20.30.251", true);
  assert.equal((await inc(printFailedKey(office))).status, "open");

  // the office printer prints again: resolved by the system
  await print(office, "10.20.30.252", true);
  const fixed = await inc(printFailedKey(office));
  assert.equal(fixed.status, "resolved");
  assert.equal(fixed.resolved_by, "system");

  // 5 hours later it fails again (17:36): a new cycle, NOT quiet — a printer that worked for hours and stopped is news
  await raw(`update incidents set resolved_at = now() - interval '5 hours' where id = $1`, [fixed.id]);
  await print(office, "10.20.30.252", false);
  const again = await inc(printFailedKey(office));
  assert.equal(again.status, "open");
  assert.equal(again.cycle, fixed.cycle + 1);
  assert.ok(!(await levels(again.id, again.cycle)).includes("quiet"), "not silenced as a flap");

  // fixed and failing again within the hour: that is a flap, it opens quietly (the 2-hour reminder still comes)
  await print(office, "10.20.30.252", true);
  await print(office, "10.20.30.252", false);
  const flap = await inc(printFailedKey(office));
  assert.ok((await levels(flap.id, flap.cycle)).includes("quiet"));
});

test("no scan sees the printer anywhere: the fix says it is off the network, with numbered steps", async () => {
  const { agent, office, print, inc } = await plant("מפעל מדפסת כבויה");
  await call(agent.token, "hello", { computer: "GOLD-SERVER", version: AGENT_VERSION, printers: [{ target: "10.20.30.251", name: "Brother · 10.20.30.251", model: "Brother QL-820NWB", kind: "network" }] });
  await print(office, "10.20.30.252", false);
  const open = await inc(printFailedKey(office));
  assert.match(open.fix_hint, /1\)/);
  assert.match(open.fix_hint, /Wi-Fi/);
  assert.doesNotMatch(open.fix_hint, /10\.0\.0\.251/, "251 is another printer of the plant, not where 252 went");
});

test("14.12: an alert stuck in the WhatsApp queue while no worker is alive goes by mail once, after 10 minutes", async () => {
  const inc = await import("@/lib/incidents/incidents.server");
  const { getSql } = await import("@/lib/db");
  const sql = await getSql();
  const { plantId } = await plant("מפעל וואטסאפ תקוע");
  const mails: { to: string[]; subject: string; text: string }[] = [];
  const before = inc.incidentDeps.mail;
  inc.incidentDeps.mail = async (to, subject, text) => void mails.push({ to, subject, text });
  try {
    await raw(`insert into incident_settings (id, alert_email) values ('platform', 'tom@t.test') on conflict (id) do update set alert_email = excluded.alert_email`);
    // the worker was last connected 4 hours ago (GOLD SERVER, 12:41)
    await raw(`update meal_relay_workers set ok_at = now() - interval '4 hours', seen_at = now() - interval '4 hours'`);
    const incId = crypto.randomUUID();
    await raw(`insert into incidents (id, plant_id, plant_scope, area, kind, severity, key, message, first_seen, last_seen, cycle_at) values ($1, $2, $2, 'print', 'print-failed', 'high', 'print:failed:x', 'המדפסת לא הדפיסה', now(), now(), now())`, [incId, plantId]);
    const job = crypto.randomUUID();
    await raw(`insert into meal_wa_jobs (id, plant_id, kind, chat, body, idem, dry_run, created_at) values ($1, $2, 'send_text', '972500000000@c.us', 'GOLD FLOW\nהמדפסת לא הדפיסה', $3, false, now() - interval '20 minutes')`, [job, plantId, `inc:${incId}:0:open`]);
    const alert = crypto.randomUUID();
    await raw(`insert into incident_alerts (id, incident_id, cycle, level, channel, wa_job_id, created_at) values ($1, $2, 0, 'open', 'wa', $3, now() - interval '20 minutes')`, [alert, incId, job]);
    // 5 minutes old: not yet
    const fresh = crypto.randomUUID();
    const freshJob = crypto.randomUUID();
    await raw(`insert into meal_wa_jobs (id, plant_id, kind, chat, body, idem, dry_run, created_at) values ($1, $2, 'send_text', '972500000000@c.us', 'x', $3, false, now())`, [freshJob, plantId, `inc:${incId}:0:r120`]);
    await raw(`insert into incident_alerts (id, incident_id, cycle, level, channel, wa_job_id, created_at) values ($1, $2, 0, 'r120', 'wa', $3, now() - interval '5 minutes')`, [fresh, incId, freshJob]);

    const did = await inc.mailStuckAlerts(sql, new Date());
    assert.deepEqual(did, ["open:mail"]);
    assert.equal(mails.length, 1);
    assert.deepEqual(mails[0]!.to, ["tom@t.test"]);
    assert.match(mails[0]!.text, /המדפסת לא הדפיסה/);
    assert.match(mails[0]!.text, /וואטסאפ/);
    assert.equal(((await raw(`select channel from incident_alerts where id = $1`, [alert])) as any[])[0].channel, "wa+mail");
    // once
    assert.deepEqual(await inc.mailStuckAlerts(sql, new Date()), []);
    assert.equal(mails.length, 1);
    // a live worker: nothing goes by mail (it will send the WhatsApp)
    await raw(`update incident_alerts set channel = 'wa' where id = $1`, [alert]);
    await raw(`insert into meal_relay_workers (worker_id, role, seen_at, ok_at) values ('w-live', 'primary', now(), now()) on conflict (worker_id) do update set ok_at = now()`);
    assert.deepEqual(await inc.mailStuckAlerts(sql, new Date()), []);
  } finally {
    inc.incidentDeps.mail = before;
    await raw(`delete from meal_relay_workers where worker_id = 'w-live'`);
  }
});

test("14.12: the servers list hides a pairing that was disconnected before it ever said hello (GOLD-SERVER shown twice)", async () => {
  const { shownServers } = await import("@/lib/mes/rules/gold-server");
  const rows = [
    { id: "main", revokedAt: null, lastHelloAt: "2026-12-14T15:42:00Z" },
    { id: "gold", revokedAt: null, lastHelloAt: "2026-12-14T15:48:00Z" },
    { id: "abandoned", revokedAt: "2026-12-13T19:30:00Z", lastHelloAt: null },
    { id: "old", revokedAt: "2026-12-10T08:00:00Z", lastHelloAt: "2026-12-09T08:00:00Z" },
    { id: "new", revokedAt: null, lastHelloAt: null },
  ];
  assert.deepEqual(shownServers(rows).map((r) => r.id), ["main", "gold", "old", "new"]);
});
