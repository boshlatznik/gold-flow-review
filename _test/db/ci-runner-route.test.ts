// The CI runner's switch (the owner 14.12.2026, src/lib/ci/runner-route*.ts): from the servers' hello, CI_RUNS_ON goes to GOLD SERVER's runner
// while it is live and back to GitHub when it is not, with an incident (WhatsApp) on the way back and the incident closed when it is live
// again. A value written by hand is never touched. GitHub is a stand-in here: nothing leaves the test.
import assert from "node:assert/strict";
import { test } from "node:test";
import { raw, asUser, getSql } from "@/lib/db";
import * as api from "@/lib/mes/api";
import * as inc from "@/lib/incidents/incidents.server";
import { ciRunnerTick, CI_INCIDENT_KEY } from "@/lib/ci/runner-route.server";
import { RUNS_ON_GITHUB, RUNS_ON_SELF } from "@/lib/ci/runner-route";

type R<T> = { ok: true; data: T } | { ok: false; error: string };
const must = <T>(r: R<T>): T => {
  if (!r.ok) throw new Error(`expected ok, got: ${r.error}`);
  return r.data;
};
inc.incidentDeps.mail = async () => {};

/** GitHub's variables API, in memory */
function fakeGitHub(initial: string | null) {
  const s = { value: initial, calls: [] as string[] };
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    const method = init?.method ?? "GET";
    s.calls.push(`${method} ${u.replace("https://api.github.com/repos/boshlatznik/GOLD_MES/actions/", "")}`);
    assert.equal((init?.headers as Record<string, string>).authorization, "Bearer t0ken", "the token from the environment");
    if (method === "GET") return s.value === null ? new Response("", { status: 404 }) : Response.json({ name: "CI_RUNS_ON", value: s.value });
    const body = JSON.parse(String(init?.body)) as { name: string; value: string };
    assert.equal(body.name, "CI_RUNS_ON");
    if (method === "POST") assert.equal(s.value, null, "create only when missing");
    s.value = body.value;
    return new Response(null, { status: method === "POST" ? 201 : 204 });
  }) as typeof fetch;
  return { s, f };
}

let home = "";
async function plantWithServer(state: string | null, helloMinAgo: number | null) {
  const owner = `ci-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, 'בעלים', $2, true)`, [owner, `${owner}@t.test`]);
  asUser(owner);
  const plantId = must(await api.bootstrap({ plantName: "מפעל מריץ" })).plantId as string;
  const status = state ? JSON.stringify({ modules: { "ci-runner": { state } } }) : "{}";
  await raw(
    `insert into servers (id, plant_id, kind, name, computer, public_key, modules, status, last_hello_at) values ($1, $2, 'plant', 'GOLD', 'GOLD-SERVER', 'k', $3::jsonb, $4::jsonb, ${helloMinAgo === null ? "null" : `now() - interval '${helloMinAgo} minutes'`})`,
    [`srv-${crypto.randomUUID().slice(0, 8)}`, plantId, JSON.stringify(state ? ["ci-runner"] : []), status],
  );
  home = plantId;
  return plantId;
}
/** the plant whose servers count (the home plant on the live site; here the test's own plant) */
const envFor = () => ({ GITHUB_CI_VARS_TOKEN: "t0ken", GITHUB_CI_PLANT_ID: home });

const incident = async () => ((await raw(`select status, severity, message from incidents where key = $1`, [CI_INCIDENT_KEY])) as { status: string; severity: string; message: string }[])[0];

test("no token: nothing is read or written", async () => {
  const gh = fakeGitHub(RUNS_ON_SELF);
  assert.equal(await ciRunnerTick(await getSql(), new Date(), { fetch: gh.f, env: {} }), "no-token");
  assert.deepEqual(gh.s.calls, []);
});

test("runner live: CI_RUNS_ON is created pointing at it; down: back to GitHub with an incident; live again: back to it, incident closed", async () => {
  await raw(`delete from servers`);
  await raw(`delete from incidents where key = $1`, [CI_INCIDENT_KEY]);
  const sql = await getSql();
  const gh = fakeGitHub(null);
  await plantWithServer("running", 5);
  const env = envFor();
  assert.equal(await ciRunnerTick(sql, new Date(), { fetch: gh.f, env }), "self");
  assert.equal(gh.s.value, RUNS_ON_SELF);
  assert.deepEqual(gh.s.calls, ["GET variables/CI_RUNS_ON", "POST variables"]);
  assert.equal(await ciRunnerTick(sql, new Date(), { fetch: gh.f, env }), `kept:${RUNS_ON_SELF}`, "already there: no write");
  assert.equal(gh.s.calls.length, 3);

  await raw(`update servers set status = '{"modules":{"ci-runner":{"state":"stopped"}}}'::jsonb`);
  assert.equal(await ciRunnerTick(sql, new Date(), { fetch: gh.f, env }), "github");
  assert.equal(gh.s.value, RUNS_ON_GITHUB);
  assert.equal(gh.s.calls.at(-1), "PATCH variables/CI_RUNS_ON");
  const open = await incident();
  assert.equal(open?.status, "open");
  assert.equal(open?.severity, "high");
  assert.match(open!.message, /GOLD-SERVER: stopped/);

  assert.equal(await ciRunnerTick(sql, new Date(), { fetch: gh.f, env }), `kept:${RUNS_ON_GITHUB}`, "on GitHub already: nothing more");

  await raw(`update servers set status = '{"modules":{"ci-runner":{"state":"running"}}}'::jsonb, last_hello_at = now()`);
  assert.equal(await ciRunnerTick(sql, new Date(), { fetch: gh.f, env }), "self");
  assert.equal(gh.s.value, RUNS_ON_SELF);
  assert.equal((await incident())?.status, "resolved", "the incident closes once the runner is live");
});

test("a silent server (no hello for 36 minutes) counts as down; a hand-written value is never touched", async () => {
  await raw(`delete from servers`);
  const sql = await getSql();
  await plantWithServer("running", 36);
  const env = envFor();
  const gh = fakeGitHub(RUNS_ON_SELF);
  assert.equal(await ciRunnerTick(sql, new Date(), { fetch: gh.f, env }), "github");
  const lock = fakeGitHub('"ubuntu-24.04"');
  assert.equal(await ciRunnerTick(sql, new Date(), { fetch: lock.f, env }), 'kept:"ubuntu-24.04"');
  assert.deepEqual(lock.s.calls, ["GET variables/CI_RUNS_ON"], "read only");
});

test("GitHub refusing the write is an error for the cron step (an incident of its own), never a silent pass", async () => {
  await raw(`delete from servers`);
  await plantWithServer("running", 1);
  const env = envFor();
  const f = (async (_u: string | URL, init?: RequestInit) => ((init?.method ?? "GET") === "GET" ? new Response("", { status: 404 }) : new Response("", { status: 403 }))) as typeof fetch;
  await assert.rejects(ciRunnerTick(await getSql(), new Date(), { fetch: f, env }), /GitHub 403 writing CI_RUNS_ON/);
});

test("only the home plant's servers count: a customer's server that reports a running ci-runner moves nothing", async () => {
  await raw(`delete from servers`);
  const ours = await plantWithServer("stopped", 1);
  await plantWithServer("running", 1);
  const gh = fakeGitHub(RUNS_ON_SELF);
  assert.equal(await ciRunnerTick(await getSql(), new Date(), { fetch: gh.f, env: { GITHUB_CI_VARS_TOKEN: "t0ken", GITHUB_CI_PLANT_ID: ours } }), "github", "ours is stopped; the other plant's claim is ignored");
});
