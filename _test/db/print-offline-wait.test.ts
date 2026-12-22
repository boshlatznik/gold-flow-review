// the owner 13.12.2026: "צריך לדעת שנפל והמדפסת לא זמינה, ברגע שיחזור תצא ההדפסה". Most reports come from phones on cellular, so a worker
// prints a sign while the plant's own internet is down. Until now the job expired after 15 minutes and never printed, while the screen
// said it would print when the agent connects. Now: a job made while nothing that prints there is connected waits up to 12 hours,
// the screen says at once that the print computer can't be reached and that it will print by itself, and it does when the line is back.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import { createPrintAgent, printJobStatus, queuePrintJob } from "@/lib/mes/print-agent";
import { listA4Printers } from "@/lib/mes/printer-api";
import { AGENT_VERSION, handlePrintAgent } from "@/lib/mes/print-agent.server";
import { printPathOnline } from "@/lib/mes/print-path.server";
import { LINE_NEVER_BACK, OFFLINE_WAIT_HOURS, WAITS_FOR_LINE } from "@/lib/mes/rules/print-wait";
import { en } from "@/lib/i18n/en";
import { th } from "@/lib/i18n/th";
import { hi } from "@/lib/i18n/hi";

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
const hello = (token: string) => call(token, "hello", { computer: "GOLD-SERVER", version: AGENT_VERSION, printers: [] });

async function plant(name: string) {
  const uid = `pw-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל", `${uid}@t.test`]);
  asUser(uid);
  const p = must(await api.bootstrap({ plantName: name }));
  const agent = must(await createPrintAgent({ data: "GOLD-SERVER" } as never));
  const printer = must(await listA4Printers())[0]!;
  return { plantId: p.plantId as string, agent, printer };
}

const sign = (plantId: string, printerId: string) =>
  queuePrintJob({ plantId, printerId, target: "10.20.30.9", format: "raw", payload: "eA==", copies: 1, centerId: "pack", refId: "", detail: "שלט" });

const row = async (id: string) =>
  (await raw(`select status, error, expires_at, extract(epoch from (expires_at - now()))::float8 / 3600 as hours from print_jobs where id = $1`, [id]))[0] as {
    status: string;
    error: string;
    expires_at: string | null;
    hours: number | null;
  };

test("print while the plant's line is down (the owner 13.12): the worker is told at once, the sign waits 12 hours and prints by itself when the agent is back", async () => {
  const { plantId, agent, printer } = await plant("מפעל בלי אינטרנט");
  // the agent has not spoken to the site: nothing that prints there is connected
  assert.equal(await printPathOnline(await getSql(), plantId, printer.id), false);
  const id = await sign(plantId, printer.id);
  const r = await row(id);
  assert.ok(r.expires_at, "the job waits for the line");
  assert.ok(Math.abs((r.hours ?? 0) - OFFLINE_WAIT_HOURS) < 0.1, `waits ${OFFLINE_WAIT_HOURS} hours, got ${r.hours}`);

  const st = must(await printJobStatus(id as never));
  assert.equal(st.waitsForLine, true);
  assert.equal(st.agentOnline, false);
  // the screen (print-status.ts printOutcome) shows WAITS_FOR_LINE on the first look when waitsForLine is set

  // the line is back 40 minutes later: the agent's hello does not expire the sign, and the agent gets it
  await raw(`update print_jobs set created_at = now() - interval '40 minutes' where id = $1`, [id]);
  await hello(agent.token);
  assert.equal((await row(id)).status, "queued", "not expired after 15 minutes");
  assert.equal((await call(agent.token, "jobs")).job?.id, id, "prints by itself when the line is back");
});

test("print while the agent IS connected: the 15 minutes stay (a sign that waited on a working line is never printed by surprise)", async () => {
  const { plantId, agent, printer } = await plant("מפעל מחובר");
  // connected = an agent that HAS this printer's queue (16.12.2026, _test/db/print-reach.test.ts): its scan reports it
  const q = String((printer as { queueName?: string }).queueName ?? "");
  await call(agent.token, "hello", { computer: "GOLD-SERVER", version: AGENT_VERSION, printers: [{ target: q, name: q, kind: q.startsWith("win:") ? "windows" : "network" }] });
  assert.equal(await printPathOnline(await getSql(), plantId, printer.id), true);
  const id = await sign(plantId, printer.id);
  assert.equal((await row(id)).expires_at, null);
  assert.equal(must(await printJobStatus(id as never)).waitsForLine, false);
  await raw(`update print_jobs set created_at = now() - interval '20 minutes' where id = $1`, [id]);
  await hello(agent.token);
  assert.equal((await row(id)).status, "failed");
});

test("the line did not come back in 12 hours: the sign fails with a clear reason, and is never printed", async () => {
  const { plantId, agent, printer } = await plant("מפעל נפל ליום");
  const id = await sign(plantId, printer.id);
  await raw(`update print_jobs set created_at = now() - interval '13 hours', expires_at = now() - interval '1 hour' where id = $1`, [id]);
  await hello(agent.token);
  const r = await row(id);
  assert.equal(r.status, "failed");
  assert.equal(r.error, LINE_NEVER_BACK);
  assert.equal((await call(agent.token, "jobs")).job ?? null, null);
});

test("a GOLD FLOW Server that owns the printer and said hello counts as connected; a kept job (delivery note) is untouched", async () => {
  const { plantId, printer } = await plant("מפעל עם שרת");
  const sql = await getSql();
  assert.equal(await printPathOnline(sql, plantId, printer.id), false);
  await raw(
    `insert into servers (id, plant_id, kind, public_key, last_hello_at, status) values ($1, $2, 'plant', 'x', now(), $3::jsonb)`,
    [`srv-${crypto.randomUUID().slice(0, 8)}`, plantId, JSON.stringify({ printOwner: { [printer.id]: true } })],
  );
  assert.equal(await printPathOnline(sql, plantId, printer.id), true);
  const kept = await queuePrintJob({ plantId, printerId: printer.id, target: "x", format: "raw", payload: "eA==", copies: 1, centerId: "pack", refId: "", detail: "תעודה", keep: true });
  assert.equal((await row(kept)).expires_at, null);
});

test("the two new lines are translated (en / th / hi)", () => {
  for (const book of [en, th, hi] as Record<string, any>[]) {
    for (const k of [WAITS_FOR_LINE, LINE_NEVER_BACK]) assert.ok(book.server?.[k], `missing server line: ${k}`);
  }
});
