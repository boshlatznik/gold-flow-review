/**
 * בוט הקליטה — קריאה בלבד (22.11.2026, מנהל הפיתוח של קליטת ההזמנות). לבוט אין can_approve_mail ואסור להעניק לו; הוא צריך לראות את
 * מצב משיכת המייל ואת תוצאת "בדיקה בלי לסגור" של התור. לכן מפתח ייעודי, לקריאה בלבד, באותו דפוס של בוט הלוגיסטיקה
 * (logistics-bot.server.ts): `Authorization: Bearer gfi_<48 hex>`, נוצר על ידי הבעלים, מוצג פעם אחת, נשמר רק ה־sha256, מפתח אחד למפעל.
 *
 *   GET /api/intake-health → { ok, plant, now, autoClose, mailboxes[], queue{}, recheck{dryRun, checked, sure, weak, items[]} }
 *
 * לעולם לא: כתיבה, "החל", סגירה, הפעלת מתג, גוף מייל, קבצים, סודות, hash של מפתח. הבדיקה רצה עם dryRun: true — reconcileOpenProposals
 * לא כותב כלום במצב הזה (בדיקה: _test/db/intake/intake-health-api.test.ts מצלמת את הטבלאות לפני ואחרי). הכתיבה היחידה היא
 * intake_bot.seen_at של המפתח עצמו (מתי נקרא לאחרונה, לבעלים). שיטה שאינה GET נדחית. מגבלה: 30 בקשות בדקה למפעל.
 */
import { getSql, type Sql } from "@/lib/db";
import { MesError } from "@/lib/mes/api/core";
import { aiDownState } from "@/lib/mes/mail/ai-down-alert.server";
import { autoCloseOn } from "@/lib/mes/mail/content-match.server";
import { reconcileOpenProposals } from "@/lib/mes/mail/reconcile.server";
import { hashToken } from "@/lib/mes/print-agent";
import { mailPullStale } from "@/lib/mes/rules/mail-stale";

export const INTAKE_BOT_RATE_PER_MINUTE = 30;
const TOKEN = /^gfi_[0-9a-f]{48}$/;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
}

export type IntakeBotStatus = { active: boolean; keyAt: string; seenAt: string; createdBy: string };

export async function intakeBotStatus(sql: Sql, plantId: string): Promise<IntakeBotStatus> {
  const r = (
    await sql<{ key_hash: string; key_at: string | null; seen_at: string | null; created_by_name: string }>`
      select key_hash, key_at::text as key_at, seen_at::text as seen_at, created_by_name from intake_bot where plant_id = ${plantId}
    `
  )[0];
  return { active: Boolean(r?.key_hash), keyAt: r?.key_at ?? "", seenAt: r?.seen_at ?? "", createdBy: r?.created_by_name ?? "" };
}

/** מפתח חדש. הקודם מפסיק לעבוד. מוצג פעם אחת. הקורא בודק שהמשתמש הוא הבעלים */
export async function createIntakeBotKey(sql: Sql, plantId: string, byName: string): Promise<string> {
  const { randomBytes } = await import("node:crypto");
  const token = `gfi_${randomBytes(24).toString("hex")}`;
  await sql`
    insert into intake_bot (plant_id, key_hash, key_at, seen_at, revoked_at, created_by_name)
    values (${plantId}, ${await hashToken(token)}, now(), null, null, ${byName})
    on conflict (plant_id) do update set key_hash = excluded.key_hash, key_at = now(), seen_at = null, revoked_at = null, created_by_name = excluded.created_by_name
  `;
  return token;
}

export async function revokeIntakeBotKey(sql: Sql, plantId: string): Promise<void> {
  const done = await sql<{ plant_id: string }>`update intake_bot set key_hash = '', revoked_at = now() where plant_id = ${plantId} and key_hash <> '' returning plant_id`;
  if (!done[0]) throw new MesError("אין מפתח פעיל");
}

type Bot = { plantId: string; plantName: string };

async function botOf(sql: Sql, request: Request): Promise<Bot | null> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!TOKEN.test(token)) return null;
  const row = (
    await sql<{ plant_id: string; name: string }>`
      select b.plant_id, p.name from intake_bot b join plants p on p.id = b.plant_id where b.key_hash = ${await hashToken(token)} and b.key_hash <> ''
    `
  )[0];
  if (!row) return null;
  await sql`update intake_bot set seen_at = now() where plant_id = ${row.plant_id}`;
  return { plantId: row.plant_id, plantName: row.name };
}

// מגבלת קצב בזיכרון של המופע: מתונה, ולא כותבת למסד. מופע חדש מתחיל מאפס — זו הגנה מפני לולאה, לא מכסה
const hits = new Map<string, number[]>();
export function resetIntakeBotRate() {
  hits.clear();
}
function limited(plantId: string, now: number): boolean {
  const recent = (hits.get(plantId) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= INTAKE_BOT_RATE_PER_MINUTE) {
    hits.set(plantId, recent);
    return true;
  }
  recent.push(now);
  hits.set(plantId, recent);
  return false;
}

type MailboxRow = {
  id: string;
  address: string;
  source: string;
  status: string;
  secret_enc: string;
  last_ok_pull_at: string | null;
  last_pull_at: string | null;
  connected_at: string | null;
  last_error: string;
};

/** מצב המשיכה לכל תיבה, וספירות התור. קריאה בלבד */
export async function pullHealth(sql: Sql, plantId: string, now: Date) {
  const rows = await sql<MailboxRow>`
    select id, address, source, status, secret_enc, last_ok_pull_at::text as last_ok_pull_at, last_pull_at::text as last_pull_at,
           greatest(created_at, last_test_at)::text as connected_at, last_error
    from mailboxes where plant_id = ${plantId} order by created_at
  `;
  const mailboxes = [];
  for (const r of rows) {
    const connected = r.status === "connected" && r.secret_enc !== "";
    const lastOk = r.last_ok_pull_at ? new Date(r.last_ok_pull_at) : null;
    const stale = connected && mailPullStale(now, lastOk, r.connected_at ? new Date(r.connected_at) : null);
    const ai = connected ? await aiDownState(sql, r.id) : null;
    mailboxes.push({
      address: r.address,
      source: r.source,
      connected,
      lastOkPullAt: r.last_ok_pull_at,
      lastPullAt: r.last_pull_at,
      minutesSinceOk: lastOk ? Math.max(0, Math.round((now.getTime() - lastOk.getTime()) / 60_000)) : null,
      stale,
      lastError: stale ? String(r.last_error ?? "").slice(0, 200) : "",
      aiDown: ai ? { pulls: ai.pulls, since: ai.since } : null,
    });
  }
  const c = (
    await sql<{ pending: number; blocked: number; approved7: number; rejected7: number; auto7: number }>`
      select count(*) filter (where status = 'pending')::int as pending,
             count(*) filter (where status = 'blocked')::int as blocked,
             count(*) filter (where status = 'approved' and decided_at > now() - interval '7 days')::int as approved7,
             count(*) filter (where status = 'rejected' and decided_at > now() - interval '7 days')::int as rejected7,
             count(*) filter (where status = 'rejected' and decided_by_name = 'מערכת' and decided_at > now() - interval '7 days')::int as auto7
      from mail_proposals where plant_id = ${plantId}
    `
  )[0];
  return {
    mailboxes,
    queue: { pending: c?.pending ?? 0, blocked: c?.blocked ?? 0, approvedLast7Days: c?.approved7 ?? 0, rejectedLast7Days: c?.rejected7 ?? 0, closedBySystemLast7Days: c?.auto7 ?? 0 },
  };
}

export async function handleIntakeHealth(request: Request, now = new Date()): Promise<Response> {
  if (request.method.toUpperCase() !== "GET") return json({ ok: false, error: "use GET" }, 405, { allow: "GET" });
  const sql = await getSql();
  const bot = await botOf(sql, request);
  if (!bot) return json({ ok: false, error: "unauthorized" }, 401);
  if (limited(bot.plantId, now.getTime())) return json({ ok: false, error: `rate limit: at most ${INTAKE_BOT_RATE_PER_MINUTE} requests a minute` }, 429);
  try {
    const health = await pullHealth(sql, bot.plantId, now);
    const dry = await reconcileOpenProposals(bot.plantId, { dryRun: true });
    return json({
      ok: true,
      plant: bot.plantName,
      now: now.toISOString(),
      readOnly: true,
      // מתג הסגירה האוטומטית של הבעלים: מוצג בלבד
      autoClose: await autoCloseOn(bot.plantId),
      mailboxes: health.mailboxes,
      queue: health.queue,
      recheck: {
        dryRun: true,
        checked: dry.checked,
        sure: dry.sure,
        weak: dry.weak,
        items: dry.items.map((i) => ({
          id: i.id,
          status: i.status,
          sure: i.sure,
          subject: i.subject,
          sender: i.sender,
          receivedAt: i.receivedAt,
          orderCode: i.orderCode,
          orderNo: i.orderNo,
          customer: i.customer,
          jobs: i.jobs,
          matched: i.matched,
          number: i.number,
          numberFrom: i.numberFrom,
          text: i.text,
        })),
      },
    });
  } catch (error) {
    console.error(`intake-health failed: ${error instanceof Error ? error.message : String(error)}`);
    return json({ ok: false, error: "failed" }, 500);
  }
}
