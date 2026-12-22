/**
 * POST /api/server/backup-cloud (the owner 16.12.2026, "תוכנת השרת היא גיבוי אמיתי"): the plant server's backup module copies the nightly cloud
 * backups (GitHub Actions artifacts gold-flow-backup-<day>) without a GitHub token of its own. The site holds ONE token (Vercel
 * GITHUB_RESTORE_TOKEN, "Actions: Read and write" on the backup repository; the restore button uses the same one) and:
 *   body {}            → { ok, artifacts: [{ day, size }] }   the backups GitHub still holds, newest first
 *   body { day }       → { ok, url }                          GitHub's signed download address for that day (it lives about a minute)
 * The token never leaves the site; the server downloads straight from the signed address, so no backup bytes pass through Vercel.
 * Only the HOME plant's servers (homePlantId): the backup is the whole site's database, never a customer plant's to take.
 * Refusals carry `error` (no-token | not-home-plant | github | no-such-day) and `why`, which says what to do.
 */
import type { Sql } from "@/lib/db";

export type BackupCloudEnv = Record<string, string | undefined>;
type Fetch = typeof fetch;

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const NAME_RE = /^gold-flow-backup-(\d{4}-\d{2}-\d{2})$/;

type Answer = { status: number; body: Record<string, unknown> };

function gh(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "gold-flow-backup-site" };
}

export async function backupCloud(
  sql: Sql,
  server: { plantId: string },
  input: Record<string, unknown>,
  opts: { fetch?: Fetch; env?: BackupCloudEnv; repo?: string } = {},
): Promise<Answer> {
  const env = opts.env ?? process.env;
  const f = opts.fetch ?? fetch;
  const { homePlantId } = await import("@/lib/mes/api/core");
  if (server.plantId !== (await homePlantId(sql))) {
    return { status: 403, body: { ok: false, error: "not-home-plant", why: "the cloud backup is this site's whole database: only a server of the site's own plant copies it" } };
  }
  const token = (env.GITHUB_BACKUP_READ_TOKEN ?? env.GITHUB_RESTORE_TOKEN)?.trim();
  if (!token) {
    return {
      status: 503,
      body: { ok: false, error: "no-token", why: "the site has no GitHub token for the backups: set GITHUB_RESTORE_TOKEN in Vercel (a fine-grained token, Actions: Read and write, on the backup repository), then redeploy" },
    };
  }
  const repo = opts.repo ?? (await import("@/lib/mes/api/backups")).BACKUP_REPO;
  const day = typeof input.day === "string" ? input.day : "";
  if (input.day !== undefined && !DAY_RE.test(day)) return { status: 400, body: { ok: false, error: "day" } };
  let list: { day: string; size: number; url: string }[];
  try {
    const res = await f(`https://api.github.com/repos/${repo}/actions/artifacts?per_page=100`, { headers: gh(token), signal: AbortSignal.timeout(20_000) });
    if (!res.ok) return { status: 502, body: { ok: false, error: "github", why: `GitHub answered ${res.status} for the list of backups${res.status === 401 || res.status === 403 ? ": the token in Vercel (GITHUB_RESTORE_TOKEN) is wrong, expired or lacks Actions: Read" : ""}` } };
    const j = (await res.json()) as { artifacts?: { name?: unknown; expired?: unknown; size_in_bytes?: unknown; archive_download_url?: unknown }[] };
    list = [];
    for (const a of Array.isArray(j.artifacts) ? j.artifacts : []) {
      const m = NAME_RE.exec(String(a?.name ?? ""));
      if (!m || a.expired === true) continue;
      list.push({ day: m[1]!, size: Number(a.size_in_bytes) || 0, url: String(a.archive_download_url ?? "") });
    }
  } catch {
    return { status: 502, body: { ok: false, error: "github", why: "no answer from GitHub for the list of backups; the next run tries again" } };
  }
  list.sort((x, y) => (x.day < y.day ? 1 : x.day > y.day ? -1 : 0));
  if (!day) return { status: 200, body: { ok: true, artifacts: list.map(({ day: d, size }) => ({ day: d, size })) } };
  const a = list.find((x) => x.day === day);
  if (!a || !a.url.startsWith(`https://api.github.com/repos/${repo}/actions/artifacts/`)) return { status: 404, body: { ok: false, error: "no-such-day", why: `GitHub holds no backup of ${day}` } };
  try {
    const res = await f(a.url, { headers: gh(token), redirect: "manual", signal: AbortSignal.timeout(20_000) });
    const location = res.headers.get("location") ?? "";
    await res.body?.cancel?.();
    if (res.status < 300 || res.status >= 400 || !location.startsWith("https://")) {
      return { status: 502, body: { ok: false, error: "github", why: `GitHub did not hand a download address for ${day} (${res.status})` } };
    }
    return { status: 200, body: { ok: true, url: location } };
  } catch {
    return { status: 502, body: { ok: false, error: "github", why: `no answer from GitHub for the backup of ${day}; the next run tries again` } };
  }
}

// ── POST /api/server/backup-db: the night's backup made by the plant server itself (the owner 17.12.2026, "למה אין גיבוי לילי?") ──
/**
 * The cloud backup (backup.yml) did not run by 04:00 (the GitHub Actions budget, an outage): the home plant's server makes the night's
 * backup itself with pg_dump (gold-flow-server/app/src/pgdump.mjs) and the night still counts. The site decides who and hands the access:
 *   body { day }                       → { ok, cloud: true }   the cloud has this night after all: nothing to make
 *                                      → { ok, done: true }    a server already made it
 *                                      → { ok, busy: true }    another server holds tonight's lease (90 minutes)
 *                                      → { ok, conn, validUntil }   this server makes it: a read-only role, valid 3 hours
 *   body { day, done: { dbBytes, zipBytes, sha256, computer } }   → backup_runs row status 'server' (counts as a good night)
 *   body { day, failed: "why" }        → the lease is given back (the other server may try) and the night says why
 * The lease is a backup_runs row `server-<day>` (status 'server-making' while held): no migration. The role `gf_server_dump` can only
 * read (pg_read_all_data, or SELECT granted on every table when that role cannot be granted), may bypass row security where the site's
 * own role may, and its password changes for every night and expires with `valid until`. The site's own connection never leaves the site.
 */
export type DumpConn = { host: string; port: number; database: string; user: string; password: string; bypassRls: boolean };
export type MintDump = (sql: Sql, validUntil: Date) => Promise<{ user: string; password: string; bypassRls: boolean }>;

export const DUMP_ROLE = "gf_server_dump";
export const DUMP_LEASE_MIN = 90;
export const DUMP_VALID_H = 3;
const leaseId = (day: string) => `server-${day}`;

/** the read-only role for tonight, with a fresh password (hex, so it may sit in the statement) that expires */
export const mintDumpRole: MintDump = async (sql, validUntil) => {
  const { randomBytes } = await import("node:crypto");
  const password = randomBytes(24).toString("hex");
  const until = validUntil.toISOString();
  if (!/^[0-9a-f]{48}$/.test(password) || !/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(until)) throw new Error("bad dump credentials");
  await sql.query(`do $$ begin
    if not exists (select 1 from pg_roles where rolname = '${DUMP_ROLE}') then create role ${DUMP_ROLE} login; end if;
    alter role ${DUMP_ROLE} with login password '${password}' valid until '${until}';
    begin alter role ${DUMP_ROLE} bypassrls; exception when insufficient_privilege then null; end;
    begin grant pg_read_all_data to ${DUMP_ROLE};
    exception when insufficient_privilege then
      declare s record; begin
        for s in select nspname from pg_namespace where nspname not like 'pg\\_%' and nspname <> 'information_schema' loop
          begin
            execute format('grant usage on schema %I to ${DUMP_ROLE}', s.nspname);
            execute format('grant select on all tables in schema %I to ${DUMP_ROLE}', s.nspname);
            execute format('grant select on all sequences in schema %I to ${DUMP_ROLE}', s.nspname);
          exception when insufficient_privilege then null; end;
        end loop;
      end;
    end;
  end $$`);
  const bypassRls = Boolean((await sql<{ b: boolean }>`select rolbypassrls as b from pg_roles where rolname = ${DUMP_ROLE}`)[0]?.b);
  return { user: DUMP_ROLE, password, bypassRls };
};

/** where pg_dump connects: the direct (not pooled) host of the site's own database */
export function dumpTarget(env: BackupCloudEnv): { host: string; port: number; database: string } | null {
  const raw = (env.DATABASE_URL_UNPOOLED ?? env.DATABASE_URL ?? "").trim();
  if (!raw) return null;
  try {
    const u = new URL(raw);
    const database = decodeURIComponent(u.pathname.replace(/^\//, ""));
    if (!u.hostname || !database) return null;
    return { host: u.hostname.replace(/-pooler(?=\.)/, ""), port: Number(u.port) || 5432, database };
  } catch {
    return null;
  }
}

const SHA_RE = /^[0-9a-f]{64}$/;
const whole = (v: unknown) => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : 0);

export async function backupDb(
  sql: Sql,
  server: { id: string; plantId: string },
  input: Record<string, unknown>,
  opts: { env?: BackupCloudEnv; now?: Date; mint?: MintDump } = {},
): Promise<Answer> {
  const env = opts.env ?? process.env;
  const now = opts.now ?? new Date();
  const { homePlantId } = await import("@/lib/mes/api/core");
  if (server.plantId !== (await homePlantId(sql))) {
    return { status: 403, body: { ok: false, error: "not-home-plant", why: "the backup is this site's whole database: only a server of the site's own plant makes it" } };
  }
  const day = typeof input.day === "string" ? input.day : "";
  // tonight's label (Israel time, as backup.yml's) or yesterday's: never an old or a future night
  const { israelYmd } = await import("@/lib/mes/rules/dates");
  if (!DAY_RE.test(day) || ![israelYmd(now), israelYmd(new Date(now.getTime() - 86_400_000))].includes(day)) return { status: 400, body: { ok: false, error: "day", why: "only tonight's backup (Israel date) may be made" } };
  const id = leaseId(day);
  const mine = `server:${server.id}`;
  const lease = (await sql<{ status: string; note: string; fresh: boolean }>`
    select status, note, made_at > ${now.toISOString()}::timestamptz - make_interval(mins => ${DUMP_LEASE_MIN}) as fresh from backup_runs where id = ${id}
  `)[0];
  const holds = Boolean(lease && lease.status === "server-making" && (lease.note === mine || lease.note.startsWith(`${mine} `)));

  if (input.done !== undefined) {
    const d = (input.done ?? {}) as Record<string, unknown>;
    const dbBytes = whole(d.dbBytes);
    const zipBytes = whole(d.zipBytes);
    const sha256 = typeof d.sha256 === "string" && SHA_RE.test(d.sha256) ? d.sha256 : "";
    if (!dbBytes || !zipBytes || !sha256) return { status: 400, body: { ok: false, error: "done" } };
    if (!holds) return { status: 409, body: { ok: false, error: "no-lease", why: "this server does not hold tonight's backup" } };
    const computer = typeof d.computer === "string" ? d.computer.replace(/[^\w.-]/g, "").slice(0, 60) : "";
    await sql`
      update backup_runs set status = 'server', made_at = ${now.toISOString()}::timestamptz, db_bytes = ${dbBytes}, code_bytes = 0, files = 0,
        note = ${`${mine} made on ${computer || "the plant server"}: no cloud backup by 04:00; zip ${zipBytes} bytes, sha256 ${sha256}`}
      where id = ${id}
    `;
    // the night's password is not needed any more
    await sql.query(`do $$ begin if exists (select 1 from pg_roles where rolname = '${DUMP_ROLE}') then alter role ${DUMP_ROLE} with password null; end if; exception when insufficient_privilege then null; end $$`).catch(() => {});
    return { status: 200, body: { ok: true } };
  }
  if (input.failed !== undefined) {
    if (!holds) return { status: 200, body: { ok: true } };
    const why = [...String(input.failed ?? "").slice(0, 300)].map((c) => (c.charCodeAt(0) < 32 ? " " : c)).join("");
    await sql`update backup_runs set status = 'server-failed', note = ${`${mine} failed: ${why}`} where id = ${id}`;
    return { status: 200, body: { ok: true } };
  }

  const cloud = (await sql<{ n: number }>`select count(*)::int as n from backup_runs where day = ${day}::date and status in ('ok', 'no-files')`)[0]?.n ?? 0;
  if (cloud > 0) return { status: 200, body: { ok: true, cloud: true } };
  if (lease?.status === "server") return { status: 200, body: { ok: true, done: true } };
  if (lease?.status === "server-making" && lease.fresh && !holds) return { status: 200, body: { ok: true, busy: true } };
  const target = dumpTarget(env);
  if (!target) return { status: 503, body: { ok: false, error: "no-database", why: "the site has no DATABASE_URL to hand a backup connection from" } };
  await sql`
    insert into backup_runs (id, day, made_at, status, note) values (${id}, ${day}::date, ${now.toISOString()}::timestamptz, 'server-making', ${mine})
    on conflict (id) do update set made_at = excluded.made_at, status = 'server-making', note = excluded.note
  `;
  const validUntil = new Date(now.getTime() + DUMP_VALID_H * 3_600_000);
  try {
    const role = await (opts.mint ?? mintDumpRole)(sql, validUntil);
    return { status: 200, body: { ok: true, conn: { ...target, ...role } satisfies DumpConn, validUntil: validUntil.toISOString() } };
  } catch (e) {
    const why = `the site could not prepare the read-only role for the backup: ${e instanceof Error ? e.message.slice(0, 200) : "error"}`;
    await sql`update backup_runs set status = 'server-failed', note = ${`${mine} failed: ${why}`} where id = ${id}`;
    return { status: 500, body: { ok: false, error: "role", why } };
  }
}
