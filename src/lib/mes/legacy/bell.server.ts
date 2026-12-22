/**
 * הפעמון של סוכן המערכת הישנה (בעלים 4.11.2026: הסוכן מצטרף לפעמון, ntfy.sh החינמי). רק כשהמערכת עצמאית.
 *
 * הסוכן ב־GOLD-SERVER רץ כל דקה, ועד הזמן שהאתר אמר לו (rules/legacy-next.ts) הוא רק שואל את ntfy אם צלצלו, בלי לגעת באתר.
 * מי שצריך אותו עכשיו מצלצל: בקשת פקע של מנהל (requestRefresh), תיבת מיילים שחוברה, "משוך עכשיו" שהשאיר תור.
 * הצלצול רץ ברקע (waitUntil), אז הוא לא מעכב ולא מפיל את הבקשה. בלי נתונים. נכשל: הסוכן מגיע בפנייה הקבועה שלו, והסטטוס נשמר למסך מערכת ישנה וליומן, בלי הנושא.
 *
 * הנושא לא נרשם ביומן ולא מוצג בשום מסך. הוא יוצא רק בתשובה לסוכן, ובגוף הבקשה ל־ntfy: כתובת של בקשה יוצאת נשמרת ביומני Vercel.
 */
import { plantHasModule } from "@/lib/mes/api/core";
import { waitUntil } from "@vercel/functions";
import { getSql } from "@/lib/db";
import { hashToken } from "@/lib/mes/print-agent";
import { legacyNextSeconds } from "@/lib/mes/rules/legacy-next";
import { LEGACY_STANDALONE } from "./mapping";

const NTFY = "https://ntfy.sh";

/**
 * הנושא: נגזר ממפתח הסוכן, כמו wakeTopic ב־hash-query.server.ts, אז אי אפשר לנחש אותו, ומפתח חדש מחליף אותו.
 * כאן מה־hash השמור של המפתח: בקשה של מנהל לא מגיעה עם המפתח עצמו, והמפתח לא נשמר.
 */
export async function legacyBellTopic(tokenHash: string): Promise<string> {
  return `gf-legacy-${(await hashToken(`gold-flow-legacy-bell:${tokenHash}`)).slice(0, 32)}`;
}

/** ntfy ענה בסירוב (429 כשנגמרה המכסה החינמית): הסטטוס הוא כל מה שנשמר ונרשם */
export class BellRefused extends Error {
  status: number;
  constructor(status: number) {
    super(`ntfy ${status}`);
    this.status = status;
  }
}

async function postBell(topic: string) {
  const res = await fetch(`${NTFY}/`, { method: "POST", body: JSON.stringify({ topic, message: "wake" }), signal: AbortSignal.timeout(5000) });
  if (!res.ok) throw new BellRefused(res.status);
}

/** לבדיקות: מי מקבל את הצלצול במקום ntfy */
const slot = globalThis as { __legacyBell?: ((topic: string) => unknown) | null };
export function setLegacyBellPublisher(fn: ((topic: string) => unknown) | null) {
  slot.__legacyBell = fn;
}

/** מצלצל לסוכן של המפעל. מותר לקרוא בכל מצב: מחוץ למצב עצמאי הסוכן ממילא רץ כל דקה, ואין צלצול */
export function ringLegacyAgent(plantId: string): void {
  const job = (async () => {
    const publish = slot.__legacyBell ?? (process.env.VERCEL ? postBell : null);
    if (!publish) return;
    const sql = await getSql();
    const row = (await sql<{ mode: string; token_hash: string; bell_ring_error: string }>`select mode, token_hash, bell_ring_error from legacy_sync where plant_id = ${plantId}`)[0];
    if (row?.mode !== LEGACY_STANDALONE) return;
    // מודול המערכת הישנה כבוי במפעל (src/modules/registry.ts): שום דבר לא רץ ברקע בשבילו, גם לא צלצול לסוכן
    if (!(await plantHasModule(plantId, "legacy", sql))) return;
    let problem = "";
    try {
      await publish(await legacyBellTopic(row.token_hash));
    } catch (e) {
      // לא טקסט השגיאה: הוא יכול להכיל כל דבר, והנושא לא נרשם
      problem = e instanceof BellRefused ? String(e.status) : "לא ענה";
    }
    if (problem) {
      console.warn(`legacy bell: the ring failed (${problem})`);
      await sql`update legacy_sync set bell_ring_error = ${problem}, bell_ring_error_at = now() where plant_id = ${plantId}`;
    } else if (row.bell_ring_error) {
      await sql`update legacy_sync set bell_ring_error = '', bell_ring_error_at = null where plant_id = ${plantId}`;
    }
  })().catch(() => undefined);
  try {
    waitUntil(job);
  } catch {
    // בלי סביבת Vercel: הצלצול פשוט ממשיך ברקע
  }
}

/** מה ש־hello מוסיף במצב עצמאי: עוד כמה שניות לחזור, הנושא, ומאיזה רגע לשאול אותו (שעון האתר, לא של GOLD-SERVER) */
export async function bellReply(plantId: string, tokenHash: string, since: number): Promise<{ next: number; bell: string; bellSince: number }> {
  const sql = await getSql();
  const box = (await sql<{ last_pull_at: Date | null; pull_started_at: Date | null; pull_backlog: boolean }>`
    select last_pull_at, pull_started_at, pull_backlog from mailboxes
    where plant_id = ${plantId} and source = 'gmail' and status = 'connected' and secret_enc <> '' limit 1
  `)[0];
  const next = legacyNextSeconds(new Date(), box ? { lastPullAt: box.last_pull_at, pullStartedAt: box.pull_started_at, backlog: box.pull_backlog } : null);
  return { next, bell: await legacyBellTopic(tokenHash), bellSince: since };
}
