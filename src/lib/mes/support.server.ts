/**
 * פניות תמיכה — הצד של השרת (הבעלים 9.12.2026; הכללים: rules/support.ts).
 *
 * • captureIssue: אירוע → שורה ב־support_issues, רק במפעל שה־edition שלו אינו 'internal' (או משתמש באשף /start לפני שיש מפעל).
 *   הטקסט וההקשר מנוקים לפני השמירה. אותה תקלה באותו מפעל באותה שעה — אותה שורה (occurrences עולה). חמורה — המייל יוצא מיד
 *   (support-mail.server.ts flushSupportMail); רגילה — מסומנת "יש מה לשלוח", והטיק של ה־cron אוסף אותה אחרי רבע שעה.
 * • captureServerError: תקלת שרת (מ־reportServerError) של מפעל כזה. MesError / לא מחובר / רעש רשת — לא.
 * • scanStuck: מצבים תקועים — שרת שחובר ולא אמר hello עשר דקות, הדפסה שנכשלה (שלט משטח / אחרת), פקע משוחררת בלי תחנה הבאה.
 * • setupState: מה העוזר רואה על ההתקנה (ספירות ומצבים בלבד).
 *
 * לא עושה: לא נוגע במפעל פנימי (אות הזהב) — שום שורה, שום מייל; לא שומר טלפון / מייל / ת"ז / מחיר / כתובת בטקסט.
 */
import { getSql, type Sql } from "@/lib/db";
import {
  dedupeKey,
  fingerprint,
  importStuck,
  NO_NEXT_MINUTES,
  redact,
  redactDeep,
  screenOf,
  severityOf,
  STUCK_HELLO_MINUTES,
  supportEdition,
  supportLangOf,
  type ChatTurn,
  type SetupState,
  type Severity,
  type SupportKind,
} from "@/lib/mes/rules/support";

/* ───────────── איזה מפעל ───────────── */

const editionCache = new Map<string, { on: boolean; at: number }>();
const EDITION_TTL = 5 * 60_000;

/** לבדיקות: לשכוח את מה שנשמר בזיכרון */
export function forgetSupportCache(): void {
  editionCache.clear();
}

/** המפעל בתוכנית התמיכה: edition שאינו 'internal' ואינו מפעל ניסיון. נשמר בזיכרון 5 דקות */
export async function plantSupported(sql: Sql, plantId: string): Promise<boolean> {
  if (!plantId) return false;
  const hit = editionCache.get(plantId);
  if (hit && Date.now() - hit.at < EDITION_TTL) return hit.on;
  const row = (await sql<{ edition: string | null; trial: boolean }>`
    select to_jsonb(p)->>'edition' as edition, exists (select 1 from trial_plants t where t.plant_id = p.id) as trial from plants p where p.id = ${plantId}
  `)[0];
  const on = Boolean(row && !row.trial && supportEdition(row.edition));
  editionCache.set(plantId, { on, at: Date.now() });
  return on;
}

/** משתמש באשף /start (יש לו מסע) — גם לפני שהמפעל נוצר */
export async function userInWizard(sql: Sql, userId: string): Promise<{ plantId: string; step: number } | null> {
  if (!userId) return null;
  try {
    const row = (await sql<{ plant_id: string | null; step: number }>`select plant_id, step from onboarding_journeys where user_id = ${userId}`)[0];
    return row ? { plantId: row.plant_id ?? "", step: Number(row.step) || 0 } : null;
  } catch {
    return null;
  }
}

/** מי ובאיזה מפעל: חבר במפעל, אחרת משתמש באשף. null — אין תמיכה (מפעל פנימי / ניסיון / אין מסע) */
export async function supportScope(sql: Sql, userId: string): Promise<{ plantId: string | null; userId: string; userName: string; lang: string; wizardStep: number | null } | null> {
  const member = (await sql<{ plant_id: string; display_name: string; lang: string }>`
    select plant_id, display_name, lang from members where user_id = ${userId} limit 1
  `)[0];
  const user = (await sql<{ name: string }>`select name from "user" where id = ${userId}`)[0];
  const wizard = await userInWizard(sql, userId);
  if (member) {
    if (!(await plantSupported(sql, member.plant_id))) return null;
    return { plantId: member.plant_id, userId, userName: member.display_name || user?.name || "", lang: member.lang || "he", wizardStep: wizard?.step ?? null };
  }
  if (!wizard) return null;
  return { plantId: wizard.plantId || null, userId, userName: user?.name ?? "", lang: "he", wizardStep: wizard.step };
}

/* ───────────── שמירת פנייה ───────────── */

export type CaptureInput = {
  kind: SupportKind;
  plantId?: string | null;
  userId?: string;
  userName?: string;
  lang?: string;
  screen?: string;
  step?: string | number;
  what: string;
  errorId?: string;
  context?: Record<string, unknown>;
  conversation?: ChatTurn[];
  aiSummary?: string;
  severity?: Severity;
  /** auto — המערכת; user — "פתיחת פנייה" (תמיד שורה חדשה, בלי כפילות) */
  source?: "auto" | "user";
};

export type Captured = { id: string; created: boolean; severity: Severity };

const newId = () => `si-${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;

/** מסמן ל־cron של 5 הדקות שיש פנייה רגילה שמחכה למייל (בלי לפתוח את המסד בכל טיק) */
async function markPending(): Promise<void> {
  if (!process.env.VERCEL) return;
  try {
    const { runtimeCacheAvailable } = await import("@/lib/mes/hash-sync-flag");
    if (!runtimeCacheAvailable()) return;
    const { getCache } = await import("@vercel/functions");
    await getCache({ namespace: "gold-support" }).set("pending", Date.now(), { ttl: 6 * 3600, name: "support" });
  } catch {
    // בלי הסימון — ה־cron של 10 הדקות (mail-pull) עדיין שולח
  }
}

/**
 * אירוע → פנייה. null — המפעל לא בתוכנית (פנימי / ניסיון) או אין למי לשייך. לא זורק על תקלה במייל: הפנייה נשמרת בכל מקרה.
 * opts.mail = false — בלי מייל מיידי (הסריקה התקופתית שולחת בסוף שלה בבת אחת)
 */
export async function captureIssue(input: CaptureInput, opts: { sql?: Sql; now?: Date; mail?: boolean } = {}): Promise<Captured | null> {
  const sql = opts.sql ?? (await getSql());
  const now = opts.now ?? new Date();
  const plantId = input.plantId || null;
  if (plantId) {
    if (!(await plantSupported(sql, plantId))) return null;
  } else if (!input.userId || !(await userInWizard(sql, input.userId))) return null;
  const severity = input.severity ?? severityOf(input.kind);
  const source = input.source ?? "auto";
  const step = String(input.step ?? "").slice(0, 40);
  const what = redact(input.what, 600);
  const screen = screenOf(input.screen ?? "");
  const conversation = (input.conversation ?? []).map((t) => ({ role: t.role, text: redact(t.text) })).slice(-20);
  const fp = fingerprint(input.kind, step, what, screen);
  const key = source === "user" ? `user|${newId()}` : dedupeKey({ plantId, userId: input.userId }, fp, now);
  const id = newId();
  const row = (await sql<{ id: string; created: boolean }>`
    insert into support_issues (id, plant_id, user_id, user_name, lang, kind, source, screen, step, what, error_id, context, conversation, ai_summary, severity, dedupe_key, first_at, last_at)
    values (${id}, ${plantId}, ${input.userId ?? ""}, ${redact(input.userName ?? "", 80)}, ${supportLangOf(input.lang)}, ${input.kind}, ${source}, ${screen}, ${step}, ${what},
            ${redact(input.errorId ?? "", 80)}, ${JSON.stringify(redactDeep(input.context ?? {}))}::jsonb, ${JSON.stringify(conversation)}::jsonb, ${redact(input.aiSummary ?? "", 1200)},
            ${severity}, ${key}, ${now.toISOString()}::timestamptz, ${now.toISOString()}::timestamptz)
    on conflict (dedupe_key) do update set occurrences = support_issues.occurrences + 1, last_at = excluded.last_at, updated_at = now()
    returning id, (xmax = 0) as created
  `)[0]!;
  if (row.created) {
    for (const t of conversation) {
      await sql`insert into support_issue_messages (issue_id, author, body, by_name) values (${row.id}, ${t.role === "user" ? "customer" : "assistant"}, ${t.text}, ${t.role === "user" ? redact(input.userName ?? "", 80) : "AI"})`;
    }
    if (severity === "high" && opts.mail !== false) {
      const { flushSupportMail } = await import("@/lib/mes/support-mail.server");
      await flushSupportMail({ sql, now }).catch((e) => console.error("[support] mail", e));
    } else await markPending();
  }
  return { id: row.id, created: Boolean(row.created), severity };
}

/* ───────────── תקלת שרת ───────────── */

/** תקלת שרת של מפעל בתוכנית → פנייה (server_error). המפעל והמסך מהתגיות של דיווח התקלות. לא זורק */
export async function captureServerError(error: unknown, tags: { plant?: string; screen?: string }): Promise<void> {
  try {
    if (!tags.plant) return;
    const { MesError } = await import("@/lib/mes/api/core");
    const { shouldReport, redactText } = await import("@/lib/error-report/scrub");
    if (error instanceof MesError || !shouldReport(error)) return;
    const sql = await getSql();
    if (!(await plantSupported(sql, tags.plant))) return;
    const e = error as Error;
    // ההודעה של תקלת שרת יכולה להכיל נתונים מהמסד: אותו ניקוי כמו Sentry (עברית → [he]), ואחריו הניקוי של התמיכה
    await captureIssue({ kind: "server_error", plantId: tags.plant, screen: tags.screen ?? "", what: redactText(`${e.name}: ${e.message}`), errorId: e.name }, { sql });
  } catch (e) {
    console.error("[support] server error capture", e);
  }
}

/* ───────────── קליטה ───────────── */

/** סוף קליטה (לקוחות / פריטים / מבלטים): נכשלה כולה, או יותר מ־20% מהשורות שגויות → פנייה. builder של /setup/import קורא לזה */
export async function captureImportResult(input: { plantId: string; userId?: string; what: string; total: number; errorRows: number; failed?: boolean }, opts: { sql?: Sql; now?: Date } = {}): Promise<Captured | null> {
  if (input.failed) return captureIssue({ kind: "import_failed", plantId: input.plantId, userId: input.userId, screen: "/setup/import", what: input.what, context: { total: input.total, errorRows: input.errorRows } }, opts);
  if (!importStuck(input.total, input.errorRows)) return null;
  return captureIssue({ kind: "import_errors", plantId: input.plantId, userId: input.userId, screen: "/setup/import", what: `${input.what}: ${input.errorRows}/${input.total} rows with errors`, context: { total: input.total, errorRows: input.errorRows } }, opts);
}

/* ───────────── מצבים תקועים ───────────── */

/** המפעלים בתוכנית (edition שאינו internal, לא ניסיון) */
async function supportedPlants(sql: Sql): Promise<{ id: string; name: string }[]> {
  const rows = await sql<{ id: string; name: string; edition: string | null }>`
    select p.id, p.name, to_jsonb(p)->>'edition' as edition from plants p where not exists (select 1 from trial_plants t where t.plant_id = p.id)
  `;
  return rows.filter((r) => supportEdition(r.edition));
}

/**
 * הסריקה התקופתית (cron): לכל מפעל בתוכנית — שרת שחובר ולא אמר hello, הדפסה שנכשלה בשעה האחרונה, פקע משוחררת בלי תחנה הבאה.
 * כל אחד נהיה פנייה (הכפילות לשעה מונעת שורה בכל סריקה; פנייה פתוחה מאותו סוג, או שנסגרה ביממה האחרונה — אין חדשה). מחזיר כמה פניות חדשות
 */
export async function scanStuck(opts: { sql?: Sql; now?: Date } = {}): Promise<number> {
  const sql = opts.sql ?? (await getSql());
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();
  let made = 0;
  const note = (c: Captured | null) => {
    if (c?.created) made += 1;
  };
  // release-1209 review: a state that stays stuck made a new issue (and a mail) every hour. One issue per plant and kind while it is open,
  // and none for a day after it was resolved
  const known = async (plantId: string, kind: string): Promise<boolean> =>
    (
      await sql<{ n: number }>`
        select count(*)::int as n from support_issues where plant_id = ${plantId} and kind = ${kind} and source = 'auto'
          and (status <> 'resolved' or resolved_at > ${nowIso}::timestamptz - interval '24 hours')
          and date_trunc('hour', created_at) < date_trunc('hour', ${nowIso}::timestamptz)
      `
    )[0]!.n > 0;
  for (const plant of await supportedPlants(sql)) {
    const silent = await sql<{ name: string; minutes: number }>`
      select name, floor(extract(epoch from (${nowIso}::timestamptz - paired_at)) / 60)::int as minutes from servers
      where plant_id = ${plant.id} and revoked_at is null and last_hello_at is null and paired_at < ${nowIso}::timestamptz - make_interval(mins => ${STUCK_HELLO_MINUTES})
    `;
    for (const s of silent) {
      if (await known(plant.id, "server_no_hello")) continue;
      note(await captureIssue({ kind: "server_no_hello", plantId: plant.id, screen: "/manage", step: "server", what: `GOLD FLOW Server "${s.name}" was paired ${s.minutes} min ago and never said hello`, context: { minutes: Number(s.minutes) } }, { sql, now, mail: false }));
    }
    const failed = await sql<{ pallet: boolean; error: string; n: number }>`
      select (pallet_id is not null) as pallet, left(coalesce(nullif(error, ''), detail), 160) as error, count(*)::int as n from print_jobs
      where plant_id = ${plant.id} and status = 'failed' and coalesce(finished_at, created_at) > ${nowIso}::timestamptz - interval '1 hour'
      group by 1, 2
    `;
    for (const f of failed) {
      if (await known(plant.id, f.pallet ? "pallet_print_failed" : "test_print_failed")) continue;
      note(await captureIssue({ kind: f.pallet ? "pallet_print_failed" : "test_print_failed", plantId: plant.id, screen: "/manage", step: "printers", what: `print failed (${Number(f.n)}): ${f.error}`, context: { count: Number(f.n) } }, { sql, now, mail: false }));
    }
    const stuck = await sql<{ n: number }>`
      select count(*)::int as n from work_orders w
      where w.plant_id = ${plant.id} and w.status = 'released' and w.created_at < ${nowIso}::timestamptz - make_interval(mins => ${NO_NEXT_MINUTES})
        and not exists (select 1 from route_steps s where s.work_order_id = w.id and s.status in ('active', 'pending'))
    `;
    const n = Number(stuck[0]?.n ?? 0);
    if (n > 0 && !(await known(plant.id, "job_no_next"))) note(await captureIssue({ kind: "job_no_next", plantId: plant.id, screen: "/release", what: `${n} released job(s) with no next station`, context: { jobs: n } }, { sql, now, mail: false }));
  }
  return made;
}

/* ───────────── מה העוזר רואה ───────────── */

/** מצב ההתקנה של המפעל (או של המשתמש באשף): ספירות, שמות תחנות, שרתים, מדפסות, 5 התקלות האחרונות — אחרי ניקוי */
export async function setupState(sql: Sql, scope: { plantId: string | null; userId: string; wizardStep: number | null }, now = new Date()): Promise<SetupState> {
  const empty: SetupState = { wizardStep: scope.wizardStep, plantOpen: false, stations: [], machines: 0, printers: { total: 0, failedLastDay: 0 }, servers: { paired: 0, helloed: 0, silentMinutes: null }, people: 0, workOrders: 0, lastErrors: [] };
  const errorsOf = async () =>
    (
      await sql<{ kind: string; what: string; last_at: string | Date }>`
        select kind, what, last_at from support_issues
        where (${scope.plantId}::text is not null and plant_id = ${scope.plantId}) or (${scope.plantId}::text is null and user_id = ${scope.userId} and plant_id is null)
        order by last_at desc limit 5
      `
    ).map((r) => ({ kind: r.kind, what: redact(r.what, 200), at: new Date(r.last_at).toISOString().slice(0, 16) }));
  if (!scope.plantId) return { ...empty, lastErrors: await errorsOf() };
  const p = scope.plantId;
  const nowIso = now.toISOString();
  const [stations, machines, printers, failed, servers, people, wos, ready, lastErrors] = await Promise.all([
    sql<{ name: string }>`select name from plant_stages where plant_id = ${p} and active order by col, position`,
    sql<{ n: number }>`select count(*)::int as n from machines where plant_id = ${p} and active`,
    sql<{ n: number }>`select count(*)::int as n from printers where plant_id = ${p} and active`,
    sql<{ n: number }>`select count(*)::int as n from print_jobs where plant_id = ${p} and status = 'failed' and created_at > ${nowIso}::timestamptz - interval '1 day'`,
    sql<{ last_hello_at: string | Date | null; paired_at: string | Date }>`select last_hello_at, paired_at from servers where plant_id = ${p} and revoked_at is null`,
    sql<{ n: number }>`select count(*)::int as n from members where plant_id = ${p}`,
    sql<{ n: number }>`select count(*)::int as n from work_orders where plant_id = ${p}`,
    sql<{ ready: boolean }>`select coalesce((select plant_ready_at is not null from onboarding_journeys where plant_id = ${p} limit 1), true) as ready`.catch(() => [{ ready: true }]),
    errorsOf(),
  ]);
  const lastHello = servers.map((s) => (s.last_hello_at ? new Date(s.last_hello_at).getTime() : 0)).reduce((a, b) => Math.max(a, b), 0);
  return {
    wizardStep: scope.wizardStep,
    plantOpen: Boolean(ready[0]?.ready),
    stations: stations.map((s) => redact(s.name, 40)).slice(0, 30),
    machines: Number(machines[0]?.n ?? 0),
    printers: { total: Number(printers[0]?.n ?? 0), failedLastDay: Number(failed[0]?.n ?? 0) },
    servers: { paired: servers.length, helloed: servers.filter((s) => s.last_hello_at).length, silentMinutes: lastHello ? Math.round((now.getTime() - lastHello) / 60_000) : null },
    people: Number(people[0]?.n ?? 0),
    workOrders: Number(wos[0]?.n ?? 0),
    lastErrors,
  };
}
