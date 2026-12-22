// The night's backup made by the plant server itself (the owner 17.12.2026, "למה אין גיבוי לילי?"; card "כן, השרתים מגבים כשאין גיבוי"):
// POST /api/server/backup-db. Proofs: only the home plant's server; only tonight's day; nothing to make when the cloud has the night;
// one server a night (a 90-minute lease, then the other may take over); a failure gives the lease back; a finished copy is a good night
// for the nightly-backup alert (it clears) and for the health age; the role's password is never stored; only a computer with the
// backup module may call it; the direct (not pooled) database host is handed.
import assert from "node:assert/strict";
import { test } from "node:test";
import { getSql, raw } from "@/lib/db";
import { homePlantId } from "@/lib/mes/api/core";
import { backupDb, dumpTarget, mintDumpRole, type MintDump } from "@/lib/mes/gold-server-backup.server";
import { watchBackups } from "@/lib/incidents/incidents.server";
import { serverMayCall } from "@/lib/mes/rules/gold-server";

const ENV = { DATABASE_URL: "postgresql://owner:user96@example.com/neondb" };
const PW = "f".repeat(48);
const mint: MintDump = async () => ({ user: "gf_server_dump", password: PW, bypassRls: true });
const NOW = new Date("2026-12-17T02:05:00Z"); // 04:05 in Israel

test("dumpTarget: the direct host of the site's database, never the pooler", () => {
  assert.deepEqual(dumpTarget({ DATABASE_URL: "postgresql://u:user97@example.com/neondb?sslmode=require" }), { host: "ep-cool-1.eu-central-1.aws.neon.tech", port: 5432, database: "neondb" });
  assert.deepEqual(dumpTarget({ DATABASE_URL: "x", DATABASE_URL_UNPOOLED: "postgresql://u:p@db.example:6543/gf" }), { host: "db.example", port: 6543, database: "gf" });
  assert.equal(dumpTarget({}), null);
});

test("backup-db: home plant only, tonight only, cloud first, one server a night, the night counts and the alert clears", async () => {
  const sql = await getSql();
  await raw(`insert into plants (id, name) values ('bd-home', 'home') on conflict (id) do nothing`);
  await raw(`update plants set created_at = (select min(created_at) from plants) - interval '1 second' where id = 'bd-home'`);
  const home = await homePlantId(sql);
  assert.equal(home, "bd-home");
  await raw(`delete from backup_runs`);
  // the last good cloud night is two days old: the nightly-backup alert is open
  await raw(`insert into backup_runs (id, day, made_at, status) values ('gh-1', '2026-12-15', '2026-12-14T21:40:00Z', 'ok')`);
  assert.deepEqual(await watchBackups(sql, NOW), ["stale"]);

  const gold = { id: "srv-gold", plantId: home };
  const main = { id: "srv-main", plantId: home };
  assert.equal((await backupDb(sql, { id: "x", plantId: "customer-plant" }, { day: "2026-12-17" }, { env: ENV, now: NOW, mint })).body.error, "not-home-plant");
  assert.equal((await backupDb(sql, gold, { day: "2026-12-10" }, { env: ENV, now: NOW, mint })).status, 400, "never an old night");
  assert.equal((await backupDb(sql, gold, { day: "../x" }, { env: ENV, now: NOW, mint })).status, 400);
  assert.equal((await backupDb(sql, gold, { day: "2026-12-17" }, { env: {}, now: NOW, mint })).body.error, "no-database");

  const got = await backupDb(sql, gold, { day: "2026-12-17" }, { env: ENV, now: NOW, mint });
  assert.equal(got.status, 200);
  const conn = got.body.conn as Record<string, unknown>;
  assert.equal(conn.user, "gf_server_dump");
  assert.equal(conn.password, PW);
  assert.equal(conn.database, "neondb");
  assert.equal(conn.host, "ep-cool-1.eu-central-1.aws.neon.tech", "the direct host: pg_dump does not go through the pooler");
  assert.ok(!JSON.stringify(got.body).includes("secret"), "the site's own password never leaves it");
  assert.equal(new Date(String(got.body.validUntil)).getTime() - NOW.getTime(), 3 * 3_600_000, "valid for 3 hours");
  const lease = (await raw(`select status, note from backup_runs where id = 'server-2026-12-17'`)) as { status: string; note: string }[];
  assert.equal(lease[0]!.status, "server-making");
  assert.ok(!JSON.stringify(await raw(`select * from backup_runs`)).includes(PW), "the password is never stored");
  assert.deepEqual(await watchBackups(sql, NOW), ["stale"], "a lease is not a run: still the old cloud night");

  // MAIN asks while GOLD holds the night: busy; and MAIN cannot finish GOLD's night
  assert.equal((await backupDb(sql, main, { day: "2026-12-17" }, { env: ENV, now: new Date(NOW.getTime() + 30 * 60_000), mint })).body.busy, true);
  assert.equal((await backupDb(sql, main, { day: "2026-12-17", done: { dbBytes: 10, zipBytes: 11, sha256: "a".repeat(64), computer: "MAIN" } }, { env: ENV, now: NOW, mint })).status, 409);

  // GOLD fails: the lease goes back and MAIN takes the night
  await backupDb(sql, gold, { day: "2026-12-17", failed: "pg_dump ended with 1: timeout" }, { env: ENV, now: NOW, mint });
  assert.equal(((await raw(`select status from backup_runs where id = 'server-2026-12-17'`)) as { status: string }[])[0]!.status, "server-failed");
  const t2 = new Date(NOW.getTime() + 40 * 60_000);
  assert.ok((await backupDb(sql, main, { day: "2026-12-17" }, { env: ENV, now: t2, mint })).body.conn, "after a failure the other server makes it");
  assert.equal((await backupDb(sql, gold, { day: "2026-12-17" }, { env: ENV, now: t2, mint })).body.busy, true);

  const done = await backupDb(sql, main, { day: "2026-12-17", done: { dbBytes: 450_000_000, zipBytes: 450_000_400, sha256: "b".repeat(64), computer: "MAIN-SERVER" } }, { env: ENV, now: new Date(t2.getTime() + 20 * 60_000), mint });
  assert.equal(done.status, 200);
  const row = ((await raw(`select status, db_bytes::text as b, note from backup_runs where id = 'server-2026-12-17'`)) as { status: string; b: string; note: string }[])[0]!;
  assert.equal(row.status, "server");
  assert.equal(row.b, "450000000");
  assert.match(row.note, /MAIN-SERVER/);
  assert.equal((await backupDb(sql, gold, { day: "2026-12-17" }, { env: ENV, now: t2, mint })).body.done, true, "made once a night");
  assert.deepEqual(await watchBackups(sql, new Date(t2.getTime() + 30 * 60_000)), ["ok"], "the server's night is a good night: the alert clears");

  // the cloud has the next night after all: nothing to make, and the lease after 90 minutes is free again
  await raw(`insert into backup_runs (id, day, made_at, status) values ('gh-2', '2026-12-18', '2026-12-17T21:40:00Z', 'ok')`);
  const next = new Date("2026-12-18T02:05:00Z");
  assert.equal((await backupDb(sql, gold, { day: "2026-12-18" }, { env: ENV, now: next, mint })).body.cloud, true);
});

test("backup-db: a stale lease (90 minutes) passes to the other server; a role that cannot be made says why", async () => {
  const sql = await getSql();
  const home = await homePlantId(sql);
  await raw(`delete from backup_runs where id = 'server-2026-12-17'`);
  const t0 = new Date("2026-12-17T02:00:00Z");
  assert.ok((await backupDb(sql, { id: "srv-gold", plantId: home }, { day: "2026-12-17" }, { env: ENV, now: t0, mint })).body.conn);
  assert.equal((await backupDb(sql, { id: "srv-main", plantId: home }, { day: "2026-12-17" }, { env: ENV, now: new Date(t0.getTime() + 89 * 60_000), mint })).body.busy, true);
  assert.ok((await backupDb(sql, { id: "srv-main", plantId: home }, { day: "2026-12-17" }, { env: ENV, now: new Date(t0.getTime() + 91 * 60_000), mint })).body.conn);
  await raw(`delete from backup_runs where id = 'server-2026-12-17'`);
  const broken: MintDump = async () => {
    throw new Error("permission denied to create role");
  };
  const r = await backupDb(sql, { id: "srv-gold", plantId: home }, { day: "2026-12-17" }, { env: ENV, now: t0, mint: broken });
  assert.equal(r.status, 500);
  assert.match(String(r.body.why), /could not prepare the read-only role.*permission denied/);
  assert.equal(((await raw(`select status from backup_runs where id = 'server-2026-12-17'`)) as { status: string }[])[0]!.status, "server-failed", "the lease is given back");
});

test("backup-db: only a computer whose backup module is on may call it", () => {
  const claims = (modules: string[]) => ({ sid: "s", pid: "p", kind: "plant" as const, modules, exp: 0 });
  assert.equal(serverMayCall(claims(["backup"]) as never, "/api/server/backup-db"), true);
  assert.equal(serverMayCall(claims(["print"]) as never, "/api/server/backup-db"), false);
});

test("mintDumpRole: a login role that can only read, its password expiring; a second night changes the password", async () => {
  const sql = await getSql();
  const until = new Date(Date.now() + 3 * 3_600_000);
  const a = await mintDumpRole(sql, until);
  assert.equal(a.user, "gf_server_dump");
  assert.match(a.password, /^[0-9a-f]{48}$/);
  const r = ((await raw(`select rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolvaliduntil is not null as expires, pg_has_role('gf_server_dump', 'pg_read_all_data', 'member') as reads from pg_roles where rolname = 'gf_server_dump'`)) as Record<string, boolean>[])[0]!;
  assert.deepEqual(r, { rolcanlogin: true, rolsuper: false, rolcreaterole: false, rolcreatedb: false, expires: true, reads: true });
  const write = ((await raw(`select has_table_privilege('gf_server_dump', 'backup_runs', 'insert') as w`)) as { w: boolean }[])[0]!;
  assert.equal(write.w, false, "it cannot write");
  const b = await mintDumpRole(sql, until);
  assert.notEqual(a.password, b.password);
});
