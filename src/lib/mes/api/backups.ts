/**
 * דף הגיבוי בניהול (בעלים בלבד; משתמש, 19.10.2026: "דף גיבוי עם מידע רלוונטי, הורדות של קבצים כשצריך").
 * • הגיבויים בענן: כל ריצה של .github/workflows/backup.yml נרשמת ב־backup_runs (גודל, הצלחה, קישור להורדה ב־GitHub)
 * • העותק במחשב במפעל: backup_copies — מה שהמחשב דיווח (מתי, כמה גיבויים, הגיבוי האחרון, מקום פנוי בדיסק)
 * • מה דורש טיפול: rules/backup-health
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { backupWarnings, LOCAL_BACKUP_COPIES } from "@/lib/mes/rules/backup-health";
import { hashBackupWarnings, type HashBackupReport } from "@/lib/mes/rules/hash-guard";
import { homePlantId, MesError, obj, requireMember, requireRole, settle, str, type Result } from "./core";

/** הריפו הפרטי של הקוד, שבו רץ הגיבוי והקבצים נשמרים (5 ימים) */
export const BACKUP_REPO = "boshlatznik/GOLD_MES";
export const BACKUP_KEEP = { cloudDays: 5, serverDays: 14 } as const;

export type BackupRun = { id: string; day: string; madeAt: string; status: string; dbBytes: number; codeBytes: number; files: number; commit: string; runUrl: string; inCloud: boolean };
export type BackupCopy = { computer: string; reportedAt: string; dir: string; kept: number; latestDay: string; totalBytes: number; freeBytes: number; error: string };
export type BackupRestore = { id: string; day: string; requestedBy: string; requestedAt: string; status: string; branchName: string; branchUrl: string; runUrl: string; orders: string };
export type BackupStatus = {
  runs: BackupRun[];
  copies: BackupCopy[];
  warnings: string[];
  repo: string;
  keep: typeof BACKUP_KEEP;
  now: string;
  /** שחזור לעותק נפרד: נקבעה סיסמת שחזור / האתר יכול להפעיל את השחזור ב־GitHub (GITHUB_RESTORE_TOKEN ב־Vercel) */
  restore: { passwordSet: boolean; ready: boolean; history: BackupRestore[] };
  /** גיבוי חברת החשבשבת ב־MAIN_SERVER (hash-backup.ps1). מפעל בלי חיבור לחשבשבת: null ובלי אזהרות */
  hash: HashBackupReport | null;
  hashWarnings: string[];
};

export const backupStatus = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<BackupStatus>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const sql = await getSql();
      // the nightly backup is of the whole database (every plant): only the home plant sees its runs and the restores made from them
      const home = member.plantId === (await homePlantId(sql));
      const runs = !home ? [] : await sql<{ id: string; day: string; made_at: string; status: string; db_bytes: string; code_bytes: string; files: number; commit_sha: string; run_url: string; in_cloud: boolean }>`
        select id, day::text as day, made_at::text as made_at, status, db_bytes::text, code_bytes::text, files, commit_sha, run_url,
               (status in ('ok', 'no-files') and made_at > now() - make_interval(days => ${BACKUP_KEEP.cloudDays})) as in_cloud
        from backup_runs order by made_at desc limit 30
      `;
      // the old script's row, or the GOLD FLOW Server that is the plant's copy (stage 24, rules/backup-health LOCAL_BACKUP_COPIES)
      const copies = await sql.query<{ computer: string; reported_at: string; dir: string; kept: number; latest_day: string; total_bytes: string; free_bytes: string; error: string }>(
        `select computer, reported_at::text as reported_at, dir, kept, latest_day, total_bytes::text, free_bytes::text, error from ${LOCAL_BACKUP_COPIES} c where plant_id = $1 order by reported_at desc`,
        [member.plantId],
      );
      const outRuns: BackupRun[] = runs.map((r) => ({
        id: r.id,
        day: r.day,
        madeAt: r.made_at,
        status: r.status,
        dbBytes: Number(r.db_bytes) || 0,
        codeBytes: Number(r.code_bytes) || 0,
        files: Number(r.files) || 0,
        commit: r.commit_sha,
        runUrl: r.run_url,
        inCloud: Boolean(r.in_cloud),
      }));
      const outCopies: BackupCopy[] = copies.map((c) => ({
        computer: c.computer,
        reportedAt: c.reported_at,
        dir: c.dir,
        kept: Number(c.kept) || 0,
        latestDay: c.latest_day,
        totalBytes: Number(c.total_bytes) || 0,
        freeBytes: Number(c.free_bytes) || 0,
        error: c.error,
      }));
      const settings = (await sql<{ restore_hash: string }>`select restore_hash from backup_settings where plant_id = ${member.plantId}`)[0];
      const history = await sql<{ id: string; day: string | null; requested_by: string; requested_at: string; status: string; branch_name: string; branch_url: string; run_url: string; note: string }>`
        select id, day::text as day, requested_by, requested_at::text as requested_at, status, branch_name, branch_url, run_url, note
        from backup_restores where plant_id = ${member.plantId} or (plant_id = '' and ${home}) order by requested_at desc limit 10
      `;
      const now = new Date();
      const link = (await sql<{ last_backup: string }>`select last_backup from hash_sync where plant_id = ${member.plantId}`)[0];
      let hash: HashBackupReport | null = null;
      try {
        hash = link?.last_backup ? (JSON.parse(link.last_backup) as HashBackupReport) : null;
      } catch {
        hash = null;
      }
      return {
        hash,
        hashWarnings: link ? hashBackupWarnings(hash, now) : [],
        runs: outRuns,
        copies: outCopies,
        warnings: backupWarnings(outRuns, outCopies, now),
        repo: BACKUP_REPO,
        keep: BACKUP_KEEP,
        now: now.toISOString(),
        restore: {
          passwordSet: Boolean(settings?.restore_hash),
          ready: Boolean(process.env.GITHUB_RESTORE_TOKEN?.trim()),
          history: history.map((h) => ({ id: h.id, day: h.day ?? "", requestedBy: h.requested_by, requestedAt: h.requested_at, status: h.status, branchName: h.branch_name, branchUrl: h.branch_url, runUrl: h.run_url, orders: h.note })),
        },
      };
    });
  });

/** סיסמת השחזור: scrypt עם מלח — נשמר רק ה־hash */
async function hashPassword(password: string): Promise<string> {
  const { randomBytes, scryptSync } = await import("node:crypto");
  const salt = randomBytes(16);
  return `scrypt$${salt.toString("hex")}$${scryptSync(password, salt, 32).toString("hex")}`;
}

async function passwordMatches(password: string, stored: string): Promise<boolean> {
  const [kind, saltHex, hashHex] = stored.split("$");
  if (kind !== "scrypt" || !saltHex || !hashHex) return false;
  const { scryptSync, timingSafeEqual } = await import("node:crypto");
  const want = Buffer.from(hashHex, "hex");
  const got = scryptSync(password, Buffer.from(saltHex, "hex"), want.length);
  return got.length === want.length && timingSafeEqual(got, want);
}

const MIN_PASSWORD = 8;
const MAX_TRIES = 5;

/** הגדרת סיסמת השחזור (בעלים). כבר קיימת — צריך את הנוכחית כדי להחליף */
export const setRestorePassword = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { password: str(o.password, 200), current: str(o.current, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      if (data.password.length < MIN_PASSWORD) throw new MesError(`סיסמת השחזור — לפחות ${MIN_PASSWORD} תווים`);
      const sql = await getSql();
      const row = (await sql<{ restore_hash: string }>`select restore_hash from backup_settings where plant_id = ${member.plantId}`)[0];
      if (row?.restore_hash && !(await passwordMatches(data.current, row.restore_hash))) throw new MesError("הסיסמה הנוכחית לא נכונה");
      const hash = await hashPassword(data.password);
      await sql`
        insert into backup_settings (plant_id, restore_hash, set_at, set_by, failed_count) values (${member.plantId}, ${hash}, now(), ${member.userId}, 0)
        on conflict (plant_id) do update set restore_hash = excluded.restore_hash, set_at = now(), set_by = excluded.set_by, failed_count = 0, failed_at = null
      `;
      return true;
    });
  });

/**
 * שחזור גיבוי לעותק נפרד (בעלים, עם סיסמת השחזור): מפעיל ב־GitHub את .github/workflows/restore.yml, שיוצר ב־Neon ענף
 * חדש ובונה בו את הגיבוי. האתר החי לא נוגע. גיבוי שכבר לא בענן (מעבר ל־5 ימים) — לא כאן; מהעותק במחשב במפעל.
 */
export const restoreBackup = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { id: str(o.id, 80), password: str(o.password, 200) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ restoreId: string }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const sql = await getSql();
      if (member.plantId !== (await homePlantId(sql))) throw new MesError("הגיבוי הוא של כל ההתקנה: שחזור רק מהמפעל הראשי");
      const settings = (
        await sql<{ restore_hash: string; locked: boolean }>`
          select restore_hash, (failed_count >= ${MAX_TRIES} and failed_at > now() - interval '1 hour') as locked
          from backup_settings where plant_id = ${member.plantId}
        `
      )[0];
      if (!settings?.restore_hash) throw new MesError("קודם קובעים סיסמת שחזור");
      if (settings.locked) throw new MesError("יותר מדי ניסיונות עם סיסמה שגויה. נסו שוב בעוד שעה");
      if (!(await passwordMatches(data.password, settings.restore_hash))) {
        await sql`
          update backup_settings set failed_count = case when failed_at < now() - interval '1 hour' then 1 else failed_count + 1 end, failed_at = now()
          where plant_id = ${member.plantId}
        `;
        throw new MesError("סיסמת השחזור לא נכונה");
      }
      await sql`update backup_settings set failed_count = 0, failed_at = null where plant_id = ${member.plantId}`;
      const run = (
        await sql<{ day: string; run_url: string; in_cloud: boolean }>`
          select day::text as day, run_url, (status in ('ok', 'no-files') and made_at > now() - make_interval(days => ${BACKUP_KEEP.cloudDays})) as in_cloud
          from backup_runs where id = ${data.id}
        `
      )[0];
      if (!run) throw new MesError("הגיבוי לא נמצא");
      if (!run.in_cloud) throw new MesError(`הגיבוי הזה כבר לא בענן (נשמר ${BACKUP_KEEP.cloudDays} ימים). הוא נמצא בעותק במחשב במפעל`);
      const ghRun = /\/actions\/runs\/(\d+)/.exec(run.run_url)?.[1];
      if (!ghRun) throw new MesError("אין לגיבוי הזה קישור לריצה ב־GitHub");
      const token = process.env.GITHUB_RESTORE_TOKEN?.trim();
      if (!token) throw new MesError("השחזור עוד לא חובר: חסר GITHUB_RESTORE_TOKEN ב־Vercel");
      const restoreId = crypto.randomUUID();
      const by = (await sql<{ name: string }>`select name from "user" where id = ${member.userId}`)[0]?.name ?? "";
      await sql`
        insert into backup_restores (id, plant_id, day, backup_run_id, requested_by, status)
        values (${restoreId}, ${member.plantId}, ${run.day}, ${ghRun}, ${by}, 'requested')
      `;
      let status = 0;
      try {
        // 15 s at most (audit 10.12 #20): GitHub that does not answer is "no connection", not a hung screen
        const res = await fetch(`https://api.github.com/repos/${BACKUP_REPO}/actions/workflows/restore.yml/dispatches`, {
          method: "POST",
          signal: AbortSignal.timeout(15_000),
          headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "gold-flow", "Content-Type": "application/json" },
          body: JSON.stringify({ ref: "main", inputs: { backup_run: ghRun, day: run.day, restore_id: restoreId, requested_by: by } }),
        });
        status = res.status;
      } catch {
        status = 0;
      }
      if (status < 200 || status >= 300) {
        const why = `GitHub לא הפעיל את השחזור (${status || "אין חיבור"})`;
        await sql`update backup_restores set status = 'failed', note = ${why} where id = ${restoreId}`;
        throw new MesError(`${why}. בדקו את GITHUB_RESTORE_TOKEN ב־Vercel (הרשאה Actions: Read and write לריפו)`);
      }
      return { restoreId };
    });
  });
