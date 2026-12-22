// מחיקת ענף שחזור ב־Neon (the owner 25.11.2026): רק ענף שחזור אחד, בשם מדויק, ולעולם לא המסד החי. scripts/neon-branch-delete.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { deleteRestoreBranch, hostOf } from "./neon-branch-delete.mjs";

const NAME = "restore-2026-11-25-1007";
const LIVE = "postgresql://owner:user28@example.com/neondb?sslmode=require";
const main = { id: "br-main-1", name: "main", default: true, created_at: "2026-10-01T00:00:00Z" };
const restore = { id: "br-restore-9", name: NAME, parent_id: "br-main-1", created_at: "2026-11-25T08:07:00Z" };

/** a Neon that holds these branches; calls: every request made, in order */
function neon(branches, { endpoints = { "br-restore-9": ["ep-restore-9.eu-central-1.aws.neon.tech"] }, status = {} } = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    const path = url.replace(/^https:\/\/console\.neon\.tech\/api\/v2\/projects\/prj/, "");
    calls.push(`${init.method} ${path}`);
    assert.equal(init.headers.authorization, "Bearer key");
    const code = status[`${init.method} ${path}`] ?? 200;
    const body = path === "/branches" ? { branches } : path.endsWith("/endpoints") ? { endpoints: (endpoints[path.split("/")[2]] ?? []).map((host) => ({ host })) } : {};
    return { ok: code < 300, status: code, text: async () => JSON.stringify(body) };
  };
  return { fetch, calls };
}
const run = (n, over = {}) => deleteRestoreBranch({ name: NAME, projectId: "prj", apiKey: "key", liveUrl: LIVE, fetch: n.fetch, ...over });
const deletes = (n) => n.calls.filter((c) => c.startsWith("DELETE"));

test("without apply nothing is deleted: it says which branch it would delete", async () => {
  const n = neon([main, restore]);
  const out = await run(n);
  assert.deepEqual({ id: out.id, name: out.name, deleted: out.deleted }, { id: "br-restore-9", name: NAME, deleted: false });
  assert.deepEqual(deletes(n), []);
});

test("with apply: that branch only, by the id Neon gave for the exact name", async () => {
  const other = { id: "br-restore-3", name: "restore-2026-11-20-0900", parent_id: "br-main-1" };
  const n = neon([main, other, restore]);
  assert.equal((await run(n, { apply: true })).deleted, true);
  assert.deepEqual(deletes(n), ["DELETE /branches/br-restore-9"]);
});

test("only a restore branch name is taken: the live branch, a dry-run branch, a prefix or a pattern are refused before Neon is asked", async () => {
  for (const name of ["main", "production", "restore-2026-11-25", "restore-2026-11-25-1007-x", "restore-*", "dry-run-2026-11-25-1007", "", undefined, "br-main-1"]) {
    const n = neon([main, restore]);
    await assert.rejects(run(n, { name, apply: true }), /not a restore branch name/, String(name));
    assert.deepEqual(n.calls, []);
  }
});

test("a name that is not there, or is there twice, deletes nothing; the message lists the restore branches that exist", async () => {
  const none = neon([main, { ...restore, name: "restore-2026-11-24-2300" }]);
  await assert.rejects(run(none, { apply: true }), /no branch named restore-2026-11-25-1007\. Restore branches now: restore-2026-11-24-2300/);
  const twice = neon([main, restore, { ...restore, id: "br-restore-10" }]);
  await assert.rejects(run(twice, { apply: true }), /2 branches are named/);
  assert.deepEqual([...deletes(none), ...deletes(twice)], []);
});

test("never the live database: the default branch, a protected one, one that others were made from, or one at the live address", async () => {
  const cases = [
    [neon([{ ...restore, default: true }]), /default branch \(the live database\)/],
    [neon([{ ...restore, primary: true }]), /default branch \(the live database\)/],
    [neon([main, { ...restore, protected: true }]), /protected/],
    [neon([main, restore, { id: "br-child-1", name: "child", parent_id: "br-restore-9" }]), /other branches were made from restore-2026-11-25-1007: child/],
    [neon([main, restore], { endpoints: { "br-restore-9": ["ep-live-123.eu-central-1.aws.neon.tech"] } }), /address of the live database/],
    [neon([main, restore], { endpoints: { "br-restore-9": ["ep-restore-9.x.neon.tech", "ep-live-123-pooler.eu-central-1.aws.neon.tech"] } }), /address of the live database/],
    [neon([main, { ...restore, id: "../endpoints" }]), /unexpected branch id/],
  ];
  for (const [n, why] of cases) {
    await assert.rejects(run(n, { apply: true }), why);
    assert.deepEqual(deletes(n), []);
  }
});

test("a refusal from Neon is an error that names the status, and a failed delete is not reported as deleted", async () => {
  await assert.rejects(run(neon([main, restore], { status: { "GET /branches": 401 } }), { apply: true }), /Neon answered 401 .*NEON_API_KEY is not valid/);
  await assert.rejects(run(neon([main, restore], { status: { "DELETE /branches/br-restore-9": 500 } }), { apply: true }), /Neon answered 500 to DELETE/);
  await assert.rejects(deleteRestoreBranch({ name: NAME, projectId: "", apiKey: "", fetch: neon([]).fetch }), /NEON_PROJECT_ID and NEON_API_KEY/);
});

test("hostOf reads the host of a Postgres address and drops the pooler suffix", () => {
  assert.equal(hostOf(LIVE), "ep-live-123.eu-central-1.aws.neon.tech");
  assert.equal(hostOf("postgres://ep-x.neon.tech"), "ep-x.neon.tech");
  assert.equal(hostOf(""), "");
});

test("the workflow is manual, deletes only with apply, takes the name as an input through the environment, and prints no secret", () => {
  const wf = readFileSync(".github/workflows/restore-branch-delete.yml", "utf8");
  assert.match(wf, /on:\s*\n\s+workflow_dispatch:/);
  assert.doesNotMatch(wf, /\n\s+(push|schedule|pull_request):/);
  assert.match(wf, /apply:\s*\n\s+description: [^\n]+\n\s+type: boolean\n\s+default: false/);
  assert.match(wf, /BRANCH: \$\{\{ inputs\.branch \}\}/);
  assert.match(wf, /APPLY: \$\{\{ inputs\.apply \}\}/);
  // the input never reaches the shell as text: only through env
  assert.doesNotMatch(wf.slice(wf.indexOf("run:")), /\$\{\{ inputs\./);
  assert.match(wf, /node scripts\/neon-branch-delete\.mjs/);
});
