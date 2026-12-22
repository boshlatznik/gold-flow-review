/**
 * התראות Sentry בתוך האתר (the owner 25.11 07:25, "להעביר את הניטור לתוך האתר"; מפרט ה־CTO): במקום התראות המייל של Sentry.
 *
 * • /api/alerts/sentry מקבל את ה־webhook של Sentry (Internal Integration). החתימה (sentry-hook-signature: HMAC-SHA256 של הגוף
 *   הגולמי במפתח הסודי של האינטגרציה) נבדקת לפני כל דבר אחר; בלי חתימה תקפה — 401 ושום דבר לא נרשם.
 * • כל משלוח נרשם בשורה ב־alerts_log (מיגרציה 0305).
 * • התראה מיידית רק ל־issue חדש (נראה לראשונה ב־NEW_ISSUE_HOURS האחרונות) עם יותר מ־IMMEDIATE_PER_HOUR אירועים בשעה:
 *   משימה אחת לבעלים בכל מפעל אמיתי (לא מפעל ניסיון), פעם אחת לכל issue. זה הערוץ שכבר קיים באתר — כמו התראת ה־AI
 *   (mail/ai-down-alert.server.ts) והקרדיט (ai/photo-guard.server.ts). לא וואטסאפ.
 * • כל השאר — בתקציר יומי אחד (sentryDigest, מהריצה הלילית /api/control/nightly): משימה אחת ליום.
 * • כבוי כברירת מחדל: SENTRY_ALERTS=1 מדליק. כבוי — 404 מהכתובת, והתקציר לא רץ.
 */
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { getSql } from "@/lib/db";
import { israelYmd } from "@/lib/mes/rules/dates";

export const IMMEDIATE_PER_HOUR = 20;
export const NEW_ISSUE_HOURS = 24;
const DIGEST_TOP = 15;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export const sentryAlertsOn = () => process.env.SENTRY_ALERTS === "1";

/** sentry-hook-signature: HMAC-SHA256 בהקס של הגוף הגולמי, במפתח הסודי של האינטגרציה. השוואה בזמן קבוע */
export function verifySentrySignature(rawBody: string, signature: string | null, secret: string): boolean {
  if (!secret || !signature) return false;
  const expected = createHmac("sha256", secret).update(rawBody, "utf8").digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(signature.trim(), "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

export type SentryAlert = { kind: string; action: string; ref: string; title: string; level: string; project: string; url: string; firstSeen: string | null; count: number };

const str = (v: unknown, max = 300) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "").slice(0, max);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});

/**
 * מה שצריך מהמשלוח, לפי סוג המשאב (sentry-hook-resource): issue (נוצר / נסגר / …), error ו־event_alert (אירוע של issue),
 * וכל סוג אחר (installation, metric_alert) — נרשם בלי issue.
 */
export function parseSentry(resource: string, body: unknown): SentryAlert {
  const root = obj(body);
  const data = obj(root.data);
  const action = str(root.action, 40);
  if (resource === "issue") {
    const issue = obj(data.issue);
    const project = obj(issue.project);
    return {
      kind: "issue",
      action,
      ref: str(issue.id, 80),
      title: str(issue.title),
      level: str(issue.level, 20),
      project: str(project.slug ?? project.name, 80),
      url: str(issue.web_url ?? issue.permalink ?? issue.url, 500),
      firstSeen: str(issue.firstSeen, 40) || null,
      count: Number(issue.count) || 0,
    };
  }
  if (resource === "error" || resource === "event_alert") {
    const event = obj(resource === "error" ? data.error : data.event);
    return {
      kind: resource,
      action,
      ref: str(event.issue_id ?? event.groupID, 80),
      title: str(event.title ?? event.message),
      level: str(event.level, 20),
      project: str(event.project, 80),
      url: str(event.web_url ?? event.issue_url ?? event.url, 500),
      firstSeen: null,
      count: 0,
    };
  }
  return { kind: resource.slice(0, 40) || "unknown", action, ref: "", title: "", level: "", project: "", url: "", firstSeen: null, count: 0 };
}

async function regularPlants(): Promise<string[]> {
  const sql = await getSql();
  return (await sql<{ id: string }>`select id from plants p where not exists (select 1 from trial_plants t where t.plant_id = p.id)`).map((p) => p.id);
}

/** issue חדש וסוער: נראה לראשונה ב־NEW_ISSUE_HOURS האחרונות, ויותר מ־IMMEDIATE_PER_HOUR אירועים בשעה האחרונה */
export function needsImmediate(o: { firstSeen: Date | null; lastHour: number; now: Date }): boolean {
  if (!o.firstSeen) return false;
  if (o.now.getTime() - o.firstSeen.getTime() > NEW_ISSUE_HOURS * 3600_000) return false;
  return o.lastHour > IMMEDIATE_PER_HOUR;
}

async function openOwnerTasks(title: string, description: string): Promise<number> {
  const sql = await getSql();
  const today = israelYmd();
  let opened = 0;
  for (const plantId of await regularPlants()) {
    const rows = await sql<{ id: string }>`
      insert into tasks (id, plant_id, title, description, status, priority, assignee_role, start_date, due_date, created_by_name)
      select ${randomUUID()}, ${plantId}, ${title}, ${description}, 'todo', 'high', 'owner', ${today}::date, ${today}::date, 'GOLD FLOW'
      where not exists (select 1 from tasks where plant_id = ${plantId} and title = ${title} and status <> 'done')
      returning id
    `;
    opened += rows.length;
  }
  return opened;
}

/** משלוח אחד: נרשם, ואם ה־issue חדש וסוער — משימה אחת לבעלים (פעם אחת לכל issue). מחזיר האם נפתחה התראה */
export async function recordSentry(alert: SentryAlert, now = new Date()): Promise<{ id: string; immediate: boolean }> {
  const sql = await getSql();
  const id = randomUUID();
  await sql`
    insert into alerts_log (id, source, kind, action, ref, title, level, project, url, first_seen, event_count, received_at)
    values (${id}, 'sentry', ${alert.kind}, ${alert.action}, ${alert.ref}, ${alert.title}, ${alert.level}, ${alert.project}, ${alert.url},
            ${alert.firstSeen}::timestamptz, ${alert.count}, ${now.toISOString()}::timestamptz)
  `;
  if (!alert.ref) return { id, immediate: false };
  const stats = (
    await sql<{ first_seen: string | null; last_hour: number; notified: boolean; title: string; url: string }>`
      select min(coalesce(first_seen, received_at))::text as first_seen,
             count(*) filter (where kind <> 'issue' and received_at > ${now.toISOString()}::timestamptz - interval '1 hour')::int as last_hour,
             bool_or(notified_at is not null) as notified,
             max(title) as title, max(url) as url
      from alerts_log where source = 'sentry' and ref = ${alert.ref}
    `
  )[0];
  if (!stats || stats.notified) return { id, immediate: false };
  // ספירת האירועים: מה שהגיע בשעה האחרונה, או המונה של Sentry ל־issue שנולד בשעה האחרונה (אם רק המשלוח של ה־issue הגיע)
  const firstSeen = stats.first_seen ? new Date(stats.first_seen) : null;
  const young = firstSeen && now.getTime() - firstSeen.getTime() <= 3600_000;
  const lastHour = Math.max(Number(stats.last_hour), young ? alert.count : 0);
  if (!needsImmediate({ firstSeen, lastHour, now })) return { id, immediate: false };
  await sql`update alerts_log set notified_at = ${now.toISOString()}::timestamptz where source = 'sentry' and ref = ${alert.ref}`;
  const title = `Sentry: תקלה חדשה — ${lastHour} אירועים בשעה`.slice(0, 200);
  const description = [`${stats.title || alert.title}`, alert.project ? `פרויקט: ${alert.project}` : "", stats.url || alert.url, "ההתראה נפתחת פעם אחת לכל תקלה. השאר — בתקציר היומי."].filter(Boolean).join("\n");
  await openOwnerTasks(title, description);
  return { id, immediate: true };
}

/** /api/alerts/sentry */
export async function handleSentryWebhook(request: Request): Promise<Response> {
  if (!sentryAlertsOn()) return json({ error: "disabled" }, 404);
  if (request.method !== "POST") return json({ error: "method" }, 405);
  const secret = process.env.SENTRY_WEBHOOK_SECRET?.trim() ?? "";
  if (!secret) return json({ error: "not configured" }, 503);
  const raw = await request.text();
  if (raw.length > 512_000) return json({ error: "too large" }, 413);
  if (!verifySentrySignature(raw, request.headers.get("sentry-hook-signature"), secret)) return json({ error: "signature" }, 401);
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return json({ error: "json" }, 400);
  }
  const alert = parseSentry(request.headers.get("sentry-hook-resource") ?? "", body);
  const r = await recordSentry(alert);
  return json({ ok: true, immediate: r.immediate });
}

/** התקציר היומי (הריצה הלילית): משימה אחת ליום לבעלים, עם מה שהגיע ב־24 השעות האחרונות. אין כלום — אין משימה */
export async function sentryDigest(now = new Date()): Promise<{ issues: number; deliveries: number; tasks: number }> {
  if (!sentryAlertsOn()) return { issues: 0, deliveries: 0, tasks: 0 };
  const sql = await getSql();
  const rows = await sql<{ ref: string; title: string; n: number; notified: boolean }>`
    select ref, max(title) as title, count(*)::int as n, bool_or(notified_at is not null) as notified
    from alerts_log where source = 'sentry' and received_at > ${now.toISOString()}::timestamptz - interval '24 hours'
    group by ref order by count(*) desc, ref
  `;
  const deliveries = rows.reduce((s, r) => s + Number(r.n), 0);
  if (!deliveries) return { issues: 0, deliveries: 0, tasks: 0 };
  const day = israelYmd(now);
  const lines = rows.slice(0, DIGEST_TOP).map((r) => `• ${r.title || r.ref || "(בלי issue)"} — ${r.n}${r.notified ? " (נשלחה התראה)" : ""}`);
  if (rows.length > DIGEST_TOP) lines.push(`ועוד ${rows.length - DIGEST_TOP}`);
  const tasks = await openOwnerTasks(`Sentry: תקציר יומי ${day} — ${rows.length} תקלות, ${deliveries} אירועים`.slice(0, 200), lines.join("\n"));
  return { issues: rows.length, deliveries, tasks };
}
