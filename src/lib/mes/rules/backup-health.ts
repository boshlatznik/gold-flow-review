/**
 * מצב הגיבוי לדף הגיבוי בניהול (משתמש, 19.10.2026): מה תקין ומה דורש טיפול.
 * • ענן — אין גיבוי מוצלח ב־26 השעות האחרונות (הלילה האחרון הוחמץ או נכשל)
 * • עותק במחשב — לא דיווח ב־26 שעות, או שהגיבוי האחרון שאצלו ישן מהאחרון בענן, או שהוריד עם שגיאה
 * • דיסק — פחות מ־5GB פנויים בכונן של הגיבויים
 * לא עושה: לא קורא למסד — רק מחשב.
 */

export const STALE_HOURS = 26;

// ── the plant's local copy: the old script's row, or GOLD FLOW Server's when it is the plant's copy (stage 24, plan item 9, the owner 13.12) ──
/** a plant server whose backup module is live (the setup's tick "this computer keeps the plant's backup copy"), heard in 30 days */
const LIVE_SERVER = `s.revoked_at is null and s.kind = 'plant' and s.status->'modules'->'backup'->>'mode' = 'live' and s.last_hello_at > now() - interval '30 days'`;
const fact = (k: string) => `(s.status->'modules'->'backup'->>'${k}')`;
const whole = (k: string) => `case when ${fact(k)} ~ '^[0-9]{1,15}(\\.0+)?$' then floor(${fact(k)}::numeric)::bigint else 0 end`;
/**
 * The plant's local backup copies, one row per computer, in backup_copies' own columns (plant_id, computer, reported_at, dir, kept,
 * latest_day, total_bytes, free_bytes, error). Once a GOLD FLOW Server of a plant is live, its row comes from what it said in hello
 * (servers.status.modules.backup: the newest verified day, kept, the bytes, a short reason) and the old script's row of that plant is
 * left out: the old task is off after the cutover and its row would only grow old. No migration: the server's row is its servers row.
 * Used as `from ${LOCAL_BACKUP_COPIES} c` through sql.query (the tag cannot take raw text); takes no parameters of its own.
 */
export const LOCAL_BACKUP_COPIES = `(
  select b.plant_id, b.computer, b.reported_at, b.dir, b.kept, b.latest_day, b.total_bytes, b.free_bytes, b.error
  from backup_copies b
  where not exists (select 1 from servers s where s.plant_id = b.plant_id and ${LIVE_SERVER})
  union all
  select s.plant_id, s.computer, s.last_hello_at as reported_at, 'GOLD FLOW Server' as dir, (${whole("kept")})::int as kept,
    case when ${fact("latestDay")} ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then ${fact("latestDay")} else '' end as latest_day,
    ${whole("totalBytes")} as total_bytes, ${whole("freeBytes")} as free_bytes,
    case when ${fact("state")} = 'waiting-token' then 'no GitHub token on the server'
      else left(regexp_replace(coalesce(${fact("why")}, ''), '[[:cntrl:]]', ' ', 'g'), 300) end as error
  from servers s where ${LIVE_SERVER}
)`;
export const LOW_DISK_BYTES = 5 * 1024 ** 3;

export type BackupRunLite = { day: string; madeAt: string; status: string };
export type BackupCopyLite = { computer: string; reportedAt: string; latestDay: string; freeBytes: number; error: string };

/** ריצה שהשאירה גיבוי בענן: מלא, או המסד בלי הקבצים (no-files — תקלה בקבצים בלבד) */
export const runSaved = (status: string) => status === "ok" || status === "no-files";

export function backupWarnings(runs: BackupRunLite[], copies: BackupCopyLite[], now: Date): string[] {
  const out: string[] = [];
  const hours = (iso: string) => (now.getTime() - new Date(iso).getTime()) / 3_600_000;
  const ok = runs.filter((r) => runSaved(r.status)).sort((a, b) => (a.madeAt < b.madeAt ? 1 : -1));
  const last = ok[0];
  if (!last) out.push("עוד אין גיבוי מוצלח בענן");
  else if (hours(last.madeAt) > STALE_HOURS) out.push(`הגיבוי האחרון בענן מלפני ${Math.round(hours(last.madeAt))} שעות — הלילה האחרון לא גובה`);
  const failed = runs.filter((r) => r.status === "failed").sort((a, b) => (a.madeAt < b.madeAt ? 1 : -1))[0];
  if (failed && (!last || failed.madeAt > last.madeAt)) out.push(`הגיבוי של ${failed.day} נכשל — GitHub שלח מייל עם הפרטים`);
  if (last?.status === "no-files") out.push(`הגיבוי של ${last.day}: המסד נשמר, הקבצים לא. GitHub שלח מייל עם הפרטים`);
  if (!copies.length) out.push("אין עותק מקומי: הגיבוי עוד לא הותקן ב־GOLD-SERVER");
  for (const c of copies) {
    if (hours(c.reportedAt) > STALE_HOURS) out.push(`${c.computer}: לא דיווח על הגיבוי ${Math.round(hours(c.reportedAt))} שעות`);
    else if (last && c.latestDay && c.latestDay < last.day) out.push(`${c.computer}: הגיבוי האחרון אצלו מ־${c.latestDay}, בענן כבר יש ${last.day}`);
    if (c.error) out.push(`${c.computer}: ${c.error}`);
    if (c.freeBytes > 0 && c.freeBytes < LOW_DISK_BYTES) out.push(`${c.computer}: נשארו ${(c.freeBytes / 1024 ** 3).toFixed(1)}GB פנויים בכונן הגיבוי`);
  }
  return out;
}
