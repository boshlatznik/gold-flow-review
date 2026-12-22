/**
 * /api/health — בדיקת זמינות לשומר שעל GOLD-SERVER (public/monitor). בעלים, 25.10.2026: "התראה כשהאתר נופל"
 * (14.10 האתר נפל — מכסת Neon נגמרה — ואף אחד לא ידע עד שהעובדים לא הצליחו לעבוד).
 *
 * בשעות העבודה בודקת גם את המסד (select 1). מחוץ להן — רק שהאתר עונה, בלי לגעת במסד:
 * בדיקה כל 2 דקות הייתה מעירה את Neon כל הלילה והשבת (rules/agent-wait — המסד נרדם אחרי 5 דקות).
 * תשובה: 200 { ok: true, db: "ok" | "skipped" } · 503 { ok: false, db: "down", error }.
 * לא מחזירה פרטי לקוחות, מפתחות או הודעות שגיאה מלאות של המסד.
 */
import { getSql } from "@/lib/db";
import { isWorkTime } from "@/lib/mes/rules/agent-wait";
import { LOCAL_BACKUP_COPIES } from "@/lib/mes/rules/backup-health";

/** גילאים בדקות (עיגול למטה) של הדופקים שכבר נרשמים במסד; null = אין כזה בכלל. ages בלבד, בלי נתונים — ops-watch (scripts/ops-watch.mjs) מתריע לפי הספים שלו */
export type JobAges = {
  /** "disconnected" (ביקורת 10.12 #14): יש תיבת Gmail במפעל, אבל אף אחת לא מחוברת — המשיכה לא יכולה לרוץ בכלל */
  mailPull: number | null | "disconnected";
  /** סוכן ההדפסה הראשי שפנה הכי לאחרונה: "אפשר להדפיס בכלל" (30 דקות בשעות העבודה). פירוט לכל סוכן ב־printAgents */
  printAgent: number | null;
  /** הישן ביותר מבין הסוכנים הפעילים (#14: סוכן מת הוסתר מאחורי סוכן חי). מחשב שכבה בערב אינו תקלה: המגבלה יומיים (ops-watch) */
  printAgentStale: number | null;
  printAgents?: Record<string, number>;
  /** סוכן חשבשבת הישן ביותר מבין המפעלים שבהם הוא פעיל בשבוע האחרון (task שעתי: ops-watch מתריע מעל 70 דקות) */
  hashSync: number | null;
  /** סוכן דוחות חשבשבת (hash-query) — "פנה לאחרונה" שנשמר בזיכרון הזמני; null = לא ידוע */
  hashQuery?: number | null;
  /** ה־worker החי ביותר (כולם יחד): מעל 10 דקות — אף worker לא עובד */
  mealsRelay: number | null;
  /** כל worker לחוד (bot-box, gold-server): דקות מאז שפנה בוואטסאפ מחובר; null — לא היה מחובר מעולם. רק workers שנראו בשבוע האחרון */
  mealsWorkers?: Record<string, number | null>;
  /** משימות וואטסאפ של הארוחות שממתינות (pending) יותר מ־10 דקות (CTO 30.11: 18 משימות ישבו ושום דבר לא התריע) */
  mealsPending: number;
  /** הדופקים של ה־crons עצמם (cron_heartbeats, מיגרציה 0364; #1): הלילי, טיק הארוחות */
  nightly?: number | null;
  mealsTick?: number | null;
  /** הגיבוי הלילי האחרון שהצליח (backup_runs, status ok) — לא האחרון שרץ (#1: מ־4.11 לא היה גיבוי תקין ואף אחד לא ידע) */
  backup?: number | null;
  /** העותק המקומי הישן ביותר של הגיבוי במחשבי המפעל (backup_copies.latest_day); #23: מעל 36 שעות */
  localBackup?: number | null;
  /** תעודות שנשלחו לחשבשבת לפני יותר משעתיים ולא חזרה עליהן תשובה (#15) */
  stuckSent?: number;
};

export type Health = { ok: boolean; db: "ok" | "skipped" | "down"; at: string; error?: string; jobs?: JobAges | "timeout"; offHours?: boolean };

/** שלוש שאילתות min/max קטנות, קריאה בלבד: משיכת המייל האחרונה שהצליחה, הדופק של סוכן ההדפסה הראשי, והדופק של סוכן חשבשבת */
export async function jobAges(): Promise<JobAges> {
  const sql = await getSql();
  const one = async (rows: Promise<{ age: number | string | null }[]>): Promise<number | null> => {
    const v = (await rows)[0]?.age;
    return v == null ? null : Math.max(0, Math.floor(Number(v)));
  };
  const on = process.env.MEALS_AUTOMATION_ENABLED?.trim() === "true";
  const mealsWorkers = on
    ? await sql<{ worker_id: string; age: number | string | null }>`
        select worker_id, extract(epoch from now() - ok_at) / 60 as age from meal_relay_workers
        where seen_at > now() - interval '7 days' order by worker_id
      `
        .then((rows) => Object.fromEntries(rows.map((r) => [r.worker_id, r.age == null ? null : Math.max(0, Math.floor(Number(r.age)))])) as Record<string, number | null>)
        .catch(() => undefined)
    : undefined;
  // כל אחד מהדופקים החדשים בנפרד: טבלה שעוד לא קיימת (0364 לפני ההרצה) או שאילתה שנכשלה = null, לא נפילה של השאר
  const safe = <T>(p: Promise<T>, fallback: T) => p.catch(() => fallback);
  const printRows = await sql<{ id: string; name: string; computer: string; age: number | string | null }>`
    select id, name, computer, extract(epoch from now() - last_seen) / 60 as age from print_agents
    where backup = false and last_seen > now() - interval '7 days' order by id
  `;
  const printAgents = Object.fromEntries(printRows.map((r) => [r.name || r.computer || r.id, Math.max(0, Math.floor(Number(r.age)))]));
  const oldest = (xs: number[]) => (xs.length ? Math.max(...xs) : null);
  const mailAge = await one(sql`select extract(epoch from now() - max(last_ok_pull_at)) / 60 as age from mailboxes where source = 'gmail' and status = 'connected' and secret_enc <> ''`);
  const anyGmail = mailAge == null ? ((await safe(sql<{ n: number }>`select count(*)::int as n from mailboxes where source = 'gmail'`, [{ n: 0 }]))[0]?.n ?? 0) > 0 : false;
  const hashRows = await sql<{ plant_id: string; age: number | string | null }>`select plant_id, extract(epoch from now() - last_seen) / 60 as age from hash_sync where last_seen > now() - interval '7 days'`;
  return {
    mailPull: mailAge ?? (anyGmail ? "disconnected" : null),
    // 13.12 19:31: "oldest" as the 30-minute rule alerted every evening on an office PC switched off at 17:00. Printing works when one
    // agent answers; one silent for two days is a separate, milder alert
    printAgent: printRows.length ? Math.min(...Object.values(printAgents)) : null,
    printAgentStale: oldest(Object.values(printAgents)),
    ...(printRows.length > 1 ? { printAgents } : {}),
    hashSync: oldest(hashRows.map((r) => Math.max(0, Math.floor(Number(r.age))))),
    hashQuery: await safe(hashQueryAge(hashRows.map((r) => r.plant_id)), null),
    // ה־worker של הוואטסאפ של הארוחות (תקלה 29–30.11): רק כשהאוטומציה דלוקה ב־Vercel ובמפעל. לא נראה מעולם — מאז שהופעלה
    mealsRelay: on
      ? await one(sql`
          select extract(epoch from now() - coalesce(max(s.relay_seen_at), min(s.updated_at))) / 60 as age
          from meal_auto_settings s join plant_modules m on m.plant_id = s.plant_id and m.module_id = 'meals' and m.enabled
          where s.enabled
          having count(*) > 0
        `).catch(() => null)
      : null,
    ...(mealsWorkers && Object.keys(mealsWorkers).length ? { mealsWorkers } : {}),
    mealsPending: (await one(sql`select count(*)::int as age from meal_wa_jobs where status = 'pending' and created_at < now() - interval '10 minutes'`).catch(() => 0)) ?? 0,
    nightly: await safe(one(sql`select extract(epoch from now() - coalesce(last_ok_at, last_start_at)) / 60 as age from cron_heartbeats where name = 'nightly'`), null),
    mealsTick: await safe(one(sql`select extract(epoch from now() - coalesce(last_start_at, last_ok_at)) / 60 as age from cron_heartbeats where name = 'meals-tick'`), null),
    backup: await safe(one(sql`select extract(epoch from now() - max(made_at)) / 60 as age from backup_runs where status in ('ok', 'server')`), null),
    // the old script's row, or the GOLD FLOW Server that is the plant's copy (stage 24): the same rule for both, by the newest day label
    localBackup: await safe(one(sql.query<{ age: number | string | null }>(`select extract(epoch from now() - min(latest_day::date)::timestamptz) / 60 as age from ${LOCAL_BACKUP_COPIES} c where latest_day ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' and reported_at > now() - interval '30 days'`)), null),
    stuckSent: (await safe(one(sql`select count(*)::int as age from deliveries where hash_status = 'sent' and hash_sent_at < now() - interval '2 hours' and hash_doc_id is null`), 0)) ?? 0,
  };
}

/** the Hashavshevet reports agent (hash-query) per plant: "last seen" lives in the runtime cache, not in Neon; the oldest of the plants that have it */
async function hashQueryAge(plantIds: string[]): Promise<number | null> {
  if (!plantIds.length) return null;
  // the cache itself (hash-wake.server.ts), not hash-query.server.ts: that one reports incidents, and incidents read this file (no cycle)
  const { store, sKey } = await import("@/lib/mes/hash-wake.server");
  type Seen = import("@/lib/mes/hash-wake.server").AgentSeen;
  const ages: number[] = [];
  for (const id of plantIds) {
    const seen = await store().get<Seen>(sKey(id));
    if (seen?.at) ages.push(Math.max(0, Math.floor((Date.now() - Number(seen.at)) / 60_000)));
  }
  return ages.length ? Math.max(...ages) : null;
}

async function pingDb(): Promise<void> {
  const sql = await getSql();
  await sql`select 1 as ok`;
}

/**
 * `wantJobs` (ops-watch asks with ?jobs=1, ביקורת 10.12 #3): the heartbeats are read off hours too, marked offHours:true, so a stop at night
 * or on Saturday is seen. The GOLD-SERVER monitor (every 2 minutes) does not ask, so Neon still sleeps at night.
 * A heartbeat read that does not finish in 4 s answers jobs:"timeout" (#3) instead of nothing.
 */
export async function checkHealth(now = new Date(), ping: () => Promise<void> = pingDb, ages: () => Promise<JobAges> = jobAges, wantJobs = false): Promise<Health> {
  const at = now.toISOString();
  const work = isWorkTime(now);
  if (!work && !wantJobs) return { ok: true, db: "skipped", at };
  try {
    await Promise.race([ping(), new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), 8000))]);
    // הדופקים אינם תנאי לזמינות: כשל בהם לא מפיל את הבדיקה
    const jobs = await Promise.race([ages(), new Promise<"timeout">((resolve) => setTimeout(() => resolve("timeout"), 4000))]).catch(() => undefined);
    return { ok: true, db: "ok", at, ...(jobs ? { jobs } : {}), ...(work ? {} : { offHours: true }) };
  } catch (error) {
    const text = error instanceof Error ? error.message : String(error);
    // סוג התקלה בלבד (quota / timeout / connect) — בלי כתובות או פרטי חיבור
    const kind = /quota|limit|exceeded/i.test(text) ? "quota" : /timeout/i.test(text) ? "timeout" : "connect";
    return { ok: false, db: "down", at, error: kind };
  }
}

export async function handleHealth(request?: Request): Promise<Response> {
  const wantJobs = request ? new URL(request.url).searchParams.get("jobs") === "1" : false;
  const health = await checkHealth(new Date(), pingDb, jobAges, wantJobs);
  // caps: מה שהגרסה הפרוסה יודעת לקרוא (מפרט 04: pod-ref = עמודת ההוכחה של התעודה יכולה להיות הפניית Blob). סקריפט ההעברה מסרב לרוץ בלי זה
  return new Response(JSON.stringify({ ...health, caps: ["pod-ref"] }), {
    status: health.ok ? 200 : 503,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
