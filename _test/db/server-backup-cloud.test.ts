// The backup copy without a GitHub token on each server (the owner 16.12.2026, "תוכנת השרת היא גיבוי אמיתי"): POST /api/server/backup-cloud.
// Proofs: only the home plant's server (the backup is the whole database); with no token in Vercel the answer says exactly what to set;
// the list is GitHub's backups newest first (other artifacts and expired ones left out); a day gets GitHub's signed address and the token
// is sent only to api.github.com; a refused token says so; only a computer whose backup module is on may call it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { getSql, raw } from "@/lib/db";
import { homePlantId } from "@/lib/mes/api/core";
import { backupCloud } from "@/lib/mes/gold-server-backup.server";
import { serverMayCall } from "@/lib/mes/rules/gold-server";

const REPO = "boshlatznik/GOLD_MES";
const TOKEN = "github_pat_" + "x".repeat(40);

function fakeGithub(status = 200) {
  const calls: { url: string; auth: string; redirect: string }[] = [];
  const f = (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, auth: String((init?.headers as Record<string, string>)?.authorization ?? ""), redirect: String(init?.redirect ?? "") });
    if (status !== 200) return new Response("no", { status });
    if (u.startsWith(`https://api.github.com/repos/${REPO}/actions/artifacts?`)) {
      const art = (name: string, expired = false) => ({ name, expired, size_in_bytes: 1234, archive_download_url: `https://api.github.com/repos/${REPO}/actions/artifacts/${name}/zip` });
      return Response.json({ artifacts: [art("gold-flow-backup-2026-12-14"), art("gold-flow-backup-2026-12-16"), art("files-backup-2026-12-16"), art("gold-flow-backup-2026-11-01", true)] });
    }
    if (u === `https://api.github.com/repos/${REPO}/actions/artifacts/gold-flow-backup-2026-12-16/zip`) return new Response(null, { status: 302, headers: { location: "https://productionresultssa1.blob.core.windows.net/signed?sig=abc" } });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { f, calls };
}

test("backup-cloud: home plant only, the token stays on the site, the list newest first, a day gets GitHub's signed address", async () => {
  const sql = await getSql();
  await raw(`insert into plants (id, name) values ('bk-home', 'home') on conflict (id) do nothing`);
  await raw(`update plants set created_at = (select min(created_at) from plants) - interval '1 second' where id = 'bk-home'`);
  const home = await homePlantId(sql);
  assert.equal(home, "bk-home");
  const gh = fakeGithub();
  const other = await backupCloud(sql, { plantId: "some-customer-plant" }, {}, { fetch: gh.f, env: { GITHUB_RESTORE_TOKEN: TOKEN }, repo: REPO });
  assert.equal(other.status, 403);
  assert.equal(other.body.error, "not-home-plant");
  assert.equal(gh.calls.length, 0, "a customer plant's server never reaches GitHub through the site");

  const none = await backupCloud(sql, { plantId: home }, {}, { fetch: gh.f, env: {}, repo: REPO });
  assert.equal(none.status, 503);
  assert.equal(none.body.error, "no-token");
  assert.match(String(none.body.why), /GITHUB_RESTORE_TOKEN in Vercel/, "it says what to set and where");

  const list = await backupCloud(sql, { plantId: home }, {}, { fetch: gh.f, env: { GITHUB_RESTORE_TOKEN: TOKEN }, repo: REPO });
  assert.equal(list.status, 200);
  assert.deepEqual(list.body.artifacts, [{ day: "2026-12-16", size: 1234 }, { day: "2026-12-14", size: 1234 }], "only gold-flow-backup-<day>, not expired, newest first; no download address in the list");

  const link = await backupCloud(sql, { plantId: home }, { day: "2026-12-16" }, { fetch: gh.f, env: { GITHUB_RESTORE_TOKEN: TOKEN }, repo: REPO });
  assert.equal(link.status, 200);
  assert.equal(link.body.url, "https://productionresultssa1.blob.core.windows.net/signed?sig=abc");
  assert.ok(gh.calls.every((c) => c.url.startsWith("https://api.github.com/") && c.auth === `Bearer ${TOKEN}`), "the token goes to GitHub's API only");
  assert.equal(gh.calls.at(-1)!.redirect, "manual", "the site never follows the redirect: no backup bytes pass through it");

  assert.equal((await backupCloud(sql, { plantId: home }, { day: "2026-12-15" }, { fetch: gh.f, env: { GITHUB_RESTORE_TOKEN: TOKEN }, repo: REPO })).body.error, "no-such-day");
  assert.equal((await backupCloud(sql, { plantId: home }, { day: "../x" }, { fetch: gh.f, env: { GITHUB_RESTORE_TOKEN: TOKEN }, repo: REPO })).status, 400);
  const bad = await backupCloud(sql, { plantId: home }, {}, { fetch: fakeGithub(401).f, env: { GITHUB_RESTORE_TOKEN: TOKEN }, repo: REPO });
  assert.equal(bad.status, 502);
  assert.match(String(bad.body.why), /wrong, expired or lacks Actions: Read/);
});

test("backup-cloud: only a plant computer whose backup module is on may call it", () => {
  assert.equal(serverMayCall({ kind: "plant", modules: ["backup"] }, "/api/server/backup-cloud"), true);
  assert.equal(serverMayCall({ kind: "plant", modules: ["print", "whatsapp"] }, "/api/server/backup-cloud"), false);
  assert.equal(serverMayCall({ kind: "supplier", modules: ["backup"] }, "/api/server/backup-cloud"), false);
});
