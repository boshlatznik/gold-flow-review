/**
 * תור ההודעות לעובדת המשרד (מיון הקליטה, שלב 2; CTO 24.11.2026). בוט הוואטסאפ והמכירות מושך את ההודעות הממתינות ושולח אותן לקבוצה
 * "אדמיניסטרציה אות הזהב", ואז מאשר שליחה — כך הודעה לא הולכת לאיבוד כשהבוט לא זמין ולא נשלחת פעמיים. ההוראות לבוט:
 * docs/intake-notices-bot.md.
 *
 *   GET  /api/intake-notices/pending → { ok, notices: [{ id, kind, text, link, createdAt }] } — הממתינות, הוותיקה קודם, עד 50
 *   POST /api/intake-notices/ack     ← { id, ref? } → { ok, id, already } — סימון "נשלחה", פעם אחת (אישור חוזר: already: true)
 *
 * מפתח: `Authorization: Bearer gfn_<48 hex>`, אחד למפעל, נוצר על ידי הבעלים, מוצג פעם אחת, נשמר רק ה־sha256 (intake_notice_bot),
 * באותו דפוס של intake-bot.server.ts. 401 אחד לכל מפתח חסר / פגום / לא מוכר / מבוטל; שיטה אחרת — 405; 30 בקשות בדקה למפעל — 429.
 * רק ההודעות של המפעל של המפתח. בלי תוכן מייל ובלי סודות: הטקסט הוא מה ששלב 3 בונה (rules/intake-notice.ts).
 * בשלב 2 אף אחד לא כותב לתור — רק הבדיקות.
 */
import { getSql, type Sql } from "@/lib/db";
import { MesError } from "@/lib/mes/api/core";
import { hashToken } from "@/lib/mes/print-agent";

export const INTAKE_NOTICES_RATE_PER_MINUTE = 30;
export const INTAKE_NOTICES_PAGE = 50;
const TOKEN = /^gfn_[0-9a-f]{48}$/;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", ...headers } });
}

export type NoticeBotStatus = { active: boolean; keyAt: string; seenAt: string; createdBy: string };

export async function noticeBotStatus(sql: Sql, plantId: string): Promise<NoticeBotStatus> {
  const r = (
    await sql<{ key_hash: string; key_at: string | null; seen_at: string | null; created_by_name: string }>`
      select key_hash, key_at::text as key_at, seen_at::text as seen_at, created_by_name from intake_notice_bot where plant_id = ${plantId}
    `
  )[0];
  return { active: Boolean(r?.key_hash), keyAt: r?.key_at ?? "", seenAt: r?.seen_at ?? "", createdBy: r?.created_by_name ?? "" };
}

/** מפתח חדש. הקודם מפסיק לעבוד. מוצג פעם אחת. הקורא בודק שהמשתמש הוא הבעלים */
export async function createNoticeBotKey(sql: Sql, plantId: string, byName: string): Promise<string> {
  const { randomBytes } = await import("node:crypto");
  const token = `gfn_${randomBytes(24).toString("hex")}`;
  await sql`
    insert into intake_notice_bot (plant_id, key_hash, key_at, seen_at, revoked_at, created_by_name)
    values (${plantId}, ${await hashToken(token)}, now(), null, null, ${byName})
    on conflict (plant_id) do update set key_hash = excluded.key_hash, key_at = now(), seen_at = null, revoked_at = null, created_by_name = excluded.created_by_name
  `;
  return token;
}

export async function revokeNoticeBotKey(sql: Sql, plantId: string): Promise<void> {
  const done = await sql<{ plant_id: string }>`update intake_notice_bot set key_hash = '', revoked_at = now() where plant_id = ${plantId} and key_hash <> '' returning plant_id`;
  if (!done[0]) throw new MesError("אין מפתח פעיל");
}

async function botOf(sql: Sql, request: Request): Promise<string | null> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!TOKEN.test(token)) return null;
  const row = (await sql<{ plant_id: string }>`select plant_id from intake_notice_bot where key_hash = ${await hashToken(token)} and key_hash <> ''`)[0];
  if (!row) return null;
  await sql`update intake_notice_bot set seen_at = now() where plant_id = ${row.plant_id}`;
  return row.plant_id;
}

// מגבלת קצב בזיכרון של המופע (כמו intake-bot.server.ts): הגנה מפני לולאה, לא מכסה. לא כותבת למסד
const hits = new Map<string, number[]>();
export function resetIntakeNoticesRate() {
  hits.clear();
}
function limited(plantId: string, now: number): boolean {
  const recent = (hits.get(plantId) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= INTAKE_NOTICES_RATE_PER_MINUTE) {
    hits.set(plantId, recent);
    return true;
  }
  recent.push(now);
  hits.set(plantId, recent);
  return false;
}

/** path — מה שאחרי /api/intake-notices/: "pending" (או ריק) לרשימה, "ack" לאישור שליחה */
export async function handleIntakeNotices(request: Request, path: string, now = new Date()): Promise<Response> {
  const route = path.replace(/^\/+|\/+$/g, "");
  const method = request.method.toUpperCase();
  const want = route === "" || route === "pending" ? "GET" : route === "ack" ? "POST" : "";
  if (!want) return json({ ok: false, error: "not found" }, 404);
  if (method !== want) return json({ ok: false, error: `use ${want}` }, 405, { allow: want });
  const sql = await getSql();
  const plantId = await botOf(sql, request);
  if (!plantId) return json({ ok: false, error: "unauthorized" }, 401);
  if (limited(plantId, now.getTime())) return json({ ok: false, error: `rate limit: at most ${INTAKE_NOTICES_RATE_PER_MINUTE} requests a minute` }, 429);
  try {
    if (want === "GET") {
      const rows = await sql<{ id: string; kind: string; text: string; link: string; created_at: string }>`
        select id, kind, text, link, created_at::text as created_at from intake_notices
        where plant_id = ${plantId} and sent_at is null and cancelled_at is null
        order by created_at, id
        limit ${INTAKE_NOTICES_PAGE}
      `;
      return json({ ok: true, notices: rows.map((r) => ({ id: r.id, kind: r.kind, text: r.text, link: r.link, createdAt: new Date(r.created_at).toISOString() })) });
    }
    let body: { id?: unknown; ref?: unknown } = {};
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return json({ ok: false, error: "body must be JSON: { id, ref? }" }, 400);
    }
    const id = typeof body.id === "string" ? body.id.trim().slice(0, 80) : "";
    if (!id) return json({ ok: false, error: "id is required" }, 400);
    const ref = typeof body.ref === "string" ? body.ref.trim().slice(0, 200) : "";
    const done = await sql<{ id: string }>`
      update intake_notices set sent_at = now(), sent_ref = ${ref}, attempts = attempts + 1
      where id = ${id} and plant_id = ${plantId} and sent_at is null and cancelled_at is null
      returning id
    `;
    if (done[0]) return json({ ok: true, id, already: false });
    const known = (await sql<{ sent: boolean; cancelled: boolean }>`select sent_at is not null as sent, cancelled_at is not null as cancelled from intake_notices where id = ${id} and plant_id = ${plantId}`)[0];
    if (!known) return json({ ok: false, error: "no such notice" }, 404);
    return json({ ok: true, id, already: true, cancelled: known.cancelled && !known.sent });
  } catch (error) {
    console.error(`intake-notices failed: ${error instanceof Error ? error.message : String(error)}`);
    return json({ ok: false, error: "failed" }, 500);
  }
}
