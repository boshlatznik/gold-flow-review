/**
 * בוט קריאת מחסן המבלטים (Dies PR A2, 23.11.2026): לקוח קריאה בלבד של מחסן המבלטים, בהרשאה `dies:read`.
 * הבוט פונה ל־/api/bot/<פעולה> עם "Authorization: Bearer gfd_…" (המפתח נוצר במסך המבלטים, בעלים בלבד; נשמר רק ה־sha256).
 *   GET whoami · dies?q=&status= · dies/detail?id= · dies/waiting · dies/ordered
 * אותן פונקציות כמו המסך (api/dies.ts …Core), בלי מחירים. אין כתיבה, ואין POST: שיטה אחרת — 405.
 * מפתח נפרד מבוט הלוגיסטיקה (gfl_): מפתח לוגיסטיקה, גם עם read או hash:write, לא פותח כאן כלום, ומפתח מבלטים לא פותח שם.
 * כל תשובה JSON עם ok; שגיאה { ok: false, error } באנגלית. מגבלה: 60 פניות בדקה (מונה על שורת המפתח).
 */
import { getSql, type Sql } from "@/lib/db";
import { hashToken } from "@/lib/mes/print-agent";
import { israelYmd } from "@/lib/mes/rules/dates";
import { dieDetailCore, listDiesCore, orderedDiesCore, waitingForDieCore } from "@/lib/mes/api/dies";
import { MesError } from "@/lib/mes/api/core";

export const DIES_BOT_NAME = "בוט מבלטים";
export const DIES_READ_SCOPE = "dies:read";
const RATE_PER_MINUTE = 60;
const TOKEN = /^gfd_[0-9a-f]{48}$/;
const READS = new Set(["whoami", "dies", "dies/detail", "dies/waiting", "dies/ordered"]);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

/** המפתח מהכותרת, אם הוא נראה כמו של בוט המבלטים */
export const diesBotToken = (request: Request): string => {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  return TOKEN.test(token) ? token : "";
};

type Bot = { plantId: string; plantName: string; scopes: string[] };

async function botOf(sql: Sql, token: string): Promise<Bot | null> {
  const row = (
    await sql<{ plant_id: string; name: string; scopes: string[] }>`
      select b.plant_id, p.name, b.scopes from dies_bot b join plants p on p.id = b.plant_id
      where b.key_hash = ${await hashToken(token)} and b.key_hash <> '' and b.revoked_at is null
    `
  )[0];
  if (!row) return null;
  await sql`update dies_bot set seen_at = now() where plant_id = ${row.plant_id}`;
  return { plantId: row.plant_id, plantName: row.name, scopes: Array.isArray(row.scopes) ? row.scopes : [] };
}

/** 60 בדקה: החלון נפתח בפנייה הראשונה, ונסגר דקה אחריה. true = מותר */
async function allow(sql: Sql, plantId: string): Promise<boolean> {
  const row = (
    await sql<{ n: number }>`
      update dies_bot set
        rate_n = case when rate_at is not null and rate_at > now() - interval '1 minute' then rate_n + 1 else 1 end,
        rate_at = case when rate_at is not null and rate_at > now() - interval '1 minute' then rate_at else now() end
      where plant_id = ${plantId}
      returning rate_n as n
    `
  )[0];
  return Number(row?.n ?? 0) <= RATE_PER_MINUTE;
}

/** בלי מחירים לבוט: אם יתווספו למחסן שדות כסף, הם יוצאים מהתשובה בכל עומק (כמו stripMoney של בוט הלוגיסטיקה) */
const MONEY = /price|cost|amount|total|sum|currency|מחיר|עלות/i;
export function stripMoney<T>(value: T): T {
  if (Array.isArray(value)) return value.map(stripMoney) as T;
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) if (!MONEY.test(k)) out[k] = stripMoney(v);
    return out as T;
  }
  return value;
}

export async function handleDiesBot(request: Request, action: string): Promise<Response> {
  const sql = await getSql();
  const token = diesBotToken(request);
  const bot = token ? await botOf(sql, token) : null;
  if (!bot) return json({ ok: false, error: "unauthorized: missing or revoked key" }, 401);
  const method = request.method.toUpperCase();
  if (!READS.has(action)) return json({ ok: false, error: `unknown action '${action}'` }, 404);
  if (method !== "GET") return json({ ok: false, error: "use GET" }, 405);
  if (!bot.scopes.includes(DIES_READ_SCOPE)) return json({ ok: false, error: `this key has no '${DIES_READ_SCOPE}' scope` }, 403);
  if (!(await allow(sql, bot.plantId))) return json({ ok: false, error: `rate limit: at most ${RATE_PER_MINUTE} requests a minute` }, 429);
  const url = new URL(request.url);
  try {
    if (action === "whoami") return json({ ok: true, plant: bot.plantName, name: DIES_BOT_NAME, scopes: bot.scopes, now: new Date().toISOString(), today: israelYmd(), timezone: "Asia/Jerusalem" });
    if (action === "dies") {
      const q = (url.searchParams.get("q") ?? "").trim().slice(0, 80);
      const status = (url.searchParams.get("status") ?? "").trim().slice(0, 20);
      return json({ ok: true, ...stripMoney(await listDiesCore(sql, bot.plantId, null, q, status)) });
    }
    if (action === "dies/detail") {
      const id = (url.searchParams.get("id") ?? "").trim().slice(0, 80);
      if (!id) return json({ ok: false, error: "send id=<die id>" }, 400);
      return json({ ok: true, die: stripMoney(await dieDetailCore(sql, bot.plantId, null, id)) });
    }
    if (action === "dies/waiting") return json({ ok: true, waiting: stripMoney(await waitingForDieCore(sql, bot.plantId)) });
    return json({ ok: true, ordered: stripMoney(await orderedDiesCore(sql, bot.plantId)) });
  } catch (e) {
    if (e instanceof MesError) return json({ ok: false, error: e.message }, e.message.includes("לא נמצא") ? 404 : 400);
    console.error("[dies-bot]", e);
    return json({ ok: false, error: "server error, try again in a minute" }, 500);
  }
}
