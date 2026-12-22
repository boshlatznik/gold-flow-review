// מסלול "יש עבודה?" של סוכני ההדפסה (מפרט 03b, 22.11.2026), מאחורי PRINT_FAST_PATH=1: פנייה ריקה ו־hello בלילה בלי מסד, וכל מקרה לא ברור — המסד.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asUser, control, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPrintAgent, deletePrintAgent, setPrintAgentBackup, wakePrintAgents } from "@/lib/mes/print-agent";
import { handlePrintAgent } from "@/lib/mes/print-agent.server";
import { listA4Printers, restorePrinter, retirePrinter, savePrinter, setMachinePrinter, setStationPrinter } from "@/lib/mes/printer-api";
import { FORCED_DB_POLL_MS, afterDbPoll, fastPoll, notePrintWork, printersHash, resetPrintWakeMemory, workMark, noteHeartbeat, fastHello, afterFullHello } from "@/lib/mes/print-wake.server";
import { AGENT_WAIT } from "@/lib/mes/rules/agent-wait";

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

/** כמה שאילתות לטבלאות ההדפסה רצו בזמן הפעולה */
async function printQueries<T>(fn: () => Promise<T>) {
  const seen: string[] = [];
  control.onRows = (text: string) => seen.push(text);
  try {
    const value = await fn();
    return { value, n: seen.filter((t) => /print_(jobs|agents)/.test(t)).length };
  } finally {
    control.onRows = undefined;
  }
}

async function withFlag<T>(fn: () => Promise<T>): Promise<T> {
  process.env.PRINT_FAST_PATH = "1";
  resetPrintWakeMemory();
  try {
    return await fn();
  } finally {
    delete process.env.PRINT_FAST_PATH;
    resetPrintWakeMemory();
  }
}

async function plant() {
  const uid = `pw-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: "מפעל מסלול מהיר" }));
  const main = must(await createPrintAgent({ data: "GOLD-SERVER" } as never));
  const printer = must(await listA4Printers())[0]!;
  const queue = async () => {
    const id = crypto.randomUUID();
    await raw(`insert into print_jobs (id, plant_id, printer_id, center_id, copies, status, detail, target, format, payload) values ($1, $2, $3, 'pack', 1, 'queued', 't', '10.20.30.9', 'raw', 'eA==')`, [id, p.plantId, printer.id]);
    await notePrintWork(p.plantId);
    return id;
  };
  return { plantId: p.plantId, main, printer, queue, owner: uid };
}

test("flag off: nothing changes — every poll reads the database and writes nothing to the memory", async () => {
  resetPrintWakeMemory();
  const p = await plant();
  const one = await printQueries(() => call(p.main.token, "jobs"));
  const two = await printQueries(() => call(p.main.token, "jobs"));
  assert.ok(one.n >= 2 && two.n >= 2, `each poll asks the database (${one.n}, ${two.n})`);
  assert.equal(await fastPoll({ id: "x", plant_id: p.plantId, backup: false, partner_id: "" }), null);
});

test("flag on: an empty poll after an empty claim is answered with no database query; new work, an open print window and a forced poll send it to the database", async () => {
  await withFlag(async () => {
    const p = await plant();
    const first = await printQueries(() => call(p.main.token, "jobs"));
    assert.ok(first.n >= 2, "the first poll (cold memory) is a database poll: key lookup and claim");
    const second = await printQueries(() => call(p.main.token, "jobs"));
    assert.equal(second.n, 0, "no work since the empty claim: no database at all, not even the key lookup");
    assert.equal(second.value.job, null);
    assert.ok(second.value.wait > 0);

    // עבודה חדשה: המונה עולה, הפנייה הבאה במסד ולוקחת אותה
    const id = await p.queue();
    const taken = await printQueries(() => call(p.main.token, "jobs"));
    assert.ok(taken.n >= 1);
    assert.equal(taken.value.job?.id, id, "the job is claimed");

    // אחריה — ריקה במסד, ואז שוב מהזיכרון
    await call(p.main.token, "jobs");
    const quiet = await printQueries(() => call(p.main.token, "jobs"));
    assert.equal(quiet.n, 0);

    // עובד פתח חלון שמדפיס: הסוכן שואל במסד ועונה 2 שניות
    asUser(p.owner);
    must(await wakePrintAgents());
    const woken = await printQueries(() => call(p.main.token, "jobs"));
    assert.ok(woken.n >= 1, "an open print window is never answered from memory");
    assert.equal(woken.value.wait, AGENT_WAIT.busy);
  });
});

test("flag on: a job inserted by a path that forgot to bump is still found by the forced poll in work hours, and a cold or flushed memory always goes to the database", async () => {
  await withFlag(async () => {
    const agent = { id: "a1", plant_id: "p1", backup: false, partner_id: "" };
    const t0 = new Date("2026-11-24T08:00:00Z"); // שלישי 10:00 בישראל
    const mark = await workMark("p1");
    await afterDbPoll(agent, mark, false, t0);
    assert.deepEqual(await fastPoll(agent, new Date(t0.getTime() + 60_000)), { job: null, wait: AGENT_WAIT.work });
    assert.equal(await fastPoll(agent, new Date(t0.getTime() + FORCED_DB_POLL_MS)), null, "ten minutes in work hours: a database poll");
    // לילה: בלי הפנייה הכפויה (שלושה לילה, שלישי 02:00)
    const night = new Date("2026-11-24T00:00:00Z");
    await afterDbPoll(agent, mark, false, night);
    const nightAnswer = await fastPoll(agent, new Date(night.getTime() + 2 * 3600_000));
    assert.equal(nightAnswer?.job, null, "at night there is no forced poll");
    // זיכרון שנוקה: אין מונה ואין "אין עבודה" — המסד
    resetPrintWakeMemory();
    assert.equal(await fastPoll(agent, night), null);
    assert.equal(await fastPoll({ ...agent, id: "other" }, night), null, "an agent that never polled the database");
  });
});

test("flag on: a job that waits for not_before (a fax retry) is never answered 'no work' from memory", async () => {
  await withFlag(async () => {
    const p = await plant();
    const id = await p.queue();
    await raw(`update print_jobs set not_before = now() + interval '10 minutes' where id = $1`, [id]);
    await call(p.main.token, "jobs");
    const again = await printQueries(() => call(p.main.token, "jobs"));
    assert.ok(again.n >= 1, "still a database poll: the job becomes available with no write");
    await raw(`update print_jobs set not_before = now() - interval '1 second' where id = $1`, [id]);
    assert.equal((await call(p.main.token, "jobs")).job?.id, id, "and it is taken the moment it is due");
  });
});

test("flag on: night hello writes no database when nothing changed, and goes to the database when the printers change, work arrives or six hours pass; day hello is always full", async () => {
  await withFlag(async () => {
    const p = await plant();
    const agent = { id: p.main.id, plant_id: p.plantId, backup: false, partner_id: "" };
    const printers = [{ target: "win:HP", name: "HP", model: "x" }];
    const hello = (body: object = { computer: "GS", version: "1.6.1", printers }) => call(p.main.token, "hello", body);
    const hash = printersHash("GS", "1.6.1", printers);
    const night = new Date("2026-11-24T00:00:00Z");
    const day = new Date("2026-11-24T08:00:00Z");

    await afterFullHello(agent, hash, await workMark(p.plantId), 0, night);
    assert.ok(await fastHello(agent, hash, new Date(night.getTime() + 3600_000)), "same printers, no new work: from memory");
    assert.equal(await fastHello(agent, hash, day), null, "work hours: always full");
    assert.equal(await fastHello(agent, printersHash("GS", "1.6.1", [...printers, { target: "win:Brother" }]), new Date(night.getTime() + 3600_000)), null, "printers changed");
    assert.equal(await fastHello(agent, hash, new Date(night.getTime() + 6 * 3600_000)), null, "six hours");
    await notePrintWork(p.plantId);
    assert.equal(await fastHello(agent, hash, new Date(night.getTime() + 3600_000)), null, "new work since the last full hello");

    // דרך ה־API: hello מלא כותב last_seen; אחריו הפעימה בזיכרון
    const full = await printQueries(() => hello());
    assert.ok(full.n >= 1);
    assert.equal(full.value.ok, true);
    const seenAt = (await raw(`select last_seen from print_agents where id = $1`, [agent.id]))[0].last_seen;
    assert.ok(seenAt);
  });
});

test("flag on: the heartbeat in memory keeps an agent 'connected' for the screens, and revoking or changing an agent clears its memory", async () => {
  await withFlag(async () => {
    const p = await plant();
    asUser(p.owner);
    const id = p.main.id;
    // last_seen נשאר ישן, והפעימה טרייה
    await raw(`update print_agents set last_seen = now() - interval '2 hours' where id = $1`, [id]);
    const { listPrintAgents } = await import("@/lib/mes/print-agent");
    assert.equal(must(await listPrintAgents()).find((a) => a.id === id)?.online, false, "no heartbeat: offline");
    await noteHeartbeat({ id, plant_id: p.plantId, backup: false, partner_id: "" });
    assert.equal(must(await listPrintAgents()).find((a) => a.id === id)?.online, true, "the heartbeat counts");

    // מפתח שבוטל: שורת הסוכן נמחקת מהזיכרון, והמפתח לא תקף מיד
    await call(p.main.token, "jobs");
    assert.equal((await call(p.main.token, "jobs")).job, null);
    must(await deletePrintAgent(id as never));
    const res = await handlePrintAgent(new Request("http://x/api/print-agent/jobs", { method: "POST", headers: { authorization: `Bearer ${p.main.token}` }, body: "{}" }), "jobs");
    assert.equal(res.status, 401, "a revoked key stops at once, not after the cache expires");
  });
});

test("flag on: a backup agent stays idle while a main agent's heartbeat is fresh, and works when it is not", async () => {
  await withFlag(async () => {
    const p = await plant();
    asUser(p.owner);
    const nuc = must(await createPrintAgent({ data: "NUC" } as never));
    must(await setPrintAgentBackup({ id: nuc.id, backup: true } as never));
    const mainId = p.main.id;
    const id = await p.queue();
    await noteHeartbeat({ id: mainId, plant_id: p.plantId, backup: false, partner_id: "" });
    const idle = await printQueries(() => call(nuc.token, "jobs"));
    assert.equal(idle.value.job, null);
    assert.equal(idle.value.wait, AGENT_WAIT.idle);
    resetPrintWakeMemory();
    await raw(`update print_agents set last_seen = now() - interval '1 hour' where id = $1`, [mainId]);
    assert.equal((await call(nuc.token, "jobs")).job?.id, id, "the main agent is gone: the backup takes the job");
  });
});

test("flag on: every printer edit (save, retire, restore, machine printer, station printer) raises the work counter, so the next poll asks the database, and then it is quiet again", async () => {
  await withFlag(async () => {
    const p = await plant();
    asUser(p.owner);
    // מצב שקט: אחרי פנייה ריקה שהלכה למסד, הבאה בלי מסד
    await call(p.main.token, "jobs");
    assert.equal((await printQueries(() => call(p.main.token, "jobs"))).n, 0, "quiet");
    const machine = `${p.plantId}-kba`;
    const edits: [string, () => Promise<unknown>][] = [
      ["savePrinter (new)", async () => must(await savePrinter({ name: "HP חדשה", queueName: "win:HP-New", location: "משרד", paper: "a4" } as never))],
      ["savePrinter (change)", async () => must(await savePrinter({ id: p.printer.id, name: p.printer.name, queueName: p.printer.queueName, location: "קומה 2", paper: "" } as never))],
      ["retirePrinter", async () => must(await retirePrinter(p.printer.id as never))],
      ["restorePrinter", async () => must(await restorePrinter(p.printer.id as never))],
      ["setMachinePrinter", async () => must(await setMachinePrinter({ machineId: machine, printerId: p.printer.id, kind: "sign" } as never))],
      ["setMachinePrinter (clear)", async () => must(await setMachinePrinter({ machineId: machine, printerId: "", kind: "sign" } as never))],
      ["setStationPrinter", async () => must(await setStationPrinter({ centerId: "pack", printerId: p.printer.id, kind: "sign" } as never))],
      ["setStationPrinter (clear)", async () => must(await setStationPrinter({ centerId: "pack", printerId: "", kind: "sign" } as never))],
    ];
    for (const [name, edit] of edits) {
      await edit();
      const after = await printQueries(() => call(p.main.token, "jobs"));
      assert.ok(after.n >= 1, `${name}: the next poll goes to the database`);
      assert.equal((await printQueries(() => call(p.main.token, "jobs"))).n, 0, `${name}: and is quiet again afterwards`);
    }
  });
});
