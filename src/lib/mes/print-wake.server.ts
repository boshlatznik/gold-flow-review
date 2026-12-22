/**
 * "יש עבודה?" לפני המסד (מפרט 03b, 22.11.2026): סוכני ההדפסה פונים לאתר כל 10 שניות ביום וכל 5.5 דקות בלילה, ובכל פנייה היו שתי שאילתות
 * ל־Neon (המפתח, ולקיחת עבודה) ועוד כתיבה בכל hello. בלילה זה הדבר שמונע מהמסד להירדם (5 דקות בלי שאילתה), וביום זה רוב הקריאות של האתר.
 * כאן: דגל בזיכרון הזמני של Vercel (Runtime Cache, namespace gold-pa), כמו hash-sync-flag.ts, שעונה "אין עבודה" בלי מסד.
 *
 * מאחורי PRINT_FAST_PATH=1 (כבוי: כל הפונקציות כאן מחזירות "לא יודע" והקוד הקיים רץ בדיוק כמו קודם).
 * כלל אחד שלא נשבר: נכשלים פתוח. מפתח חסר, זיכרון זמני שלא זמין, מטמון שנוקה — הקורא הולך למסד. "אין עבודה" נכתב רק אחרי ששאילתת
 * הלקיחה במסד ראתה שאין, ורק עם המונה שנקרא לפניה; המונה עולה בלבד.
 *
 * מפתחות:  t:<גיבוב מפתח> → שורת הסוכן · w:<מפעל> מונה עבודה (עולה בלבד) · d:<סוכן> המונה שבו לא נמצאה עבודה · a:<מפעל> עד מתי "ער"
 *          l:<סוכן> מתי לקח עבודה · p:<סוכן> פנייה אחרונה למסד · s:<סוכן> פעימה אחרונה (hello) · m:<מפעל> פעימה אחרונה של סוכן ראשי
 *          h:<סוכן> hello מלא אחרון במסד · i:<סוכן> גיבוב המפתח שלו (לניקוי)
 * בלי המסד כגיבוי, ובלי זיכרון זמני (מקומי, בדיקות — כשאין VERCEL) יש מפה בתהליך, כדי שהבדיקות יריצו את המסלול.
 */
import { getCache } from "@vercel/functions";
import { createHash } from "node:crypto";
import { runtimeCacheAvailable } from "@/lib/mes/hash-sync-flag";
import { AGENT_WAIT, agentOnlineMinutes, agentWait, isWorkTime } from "@/lib/mes/rules/agent-wait";

export type FastAgent = { id: string; plant_id: string; backup: boolean; partner_id: string };

const NAMESPACE = "gold-pa";
const DAY = 86_400;
/** שורת הסוכן נשמרת רבע שעה: ביטול / שינוי גיבוי מנקים אותה (forgetAgent), והתפוגה היא רשת ביטחון */
const AGENT_TTL = 15 * 60;
/** ביום: לפחות פנייה אחת למסד כל כך הרבה זמן, גם כשהדגל אומר "אין עבודה" (רשת ביטחון להוספה שלא סומנה) */
export const FORCED_DB_POLL_MS = 10 * 60_000;
/** בלילה: hello מלא במסד לפחות כל כך הרבה זמן (גם כשלא השתנה כלום) */
export const FULL_HELLO_MS = 6 * 3600_000;

export const printFastPathOn = () => process.env.PRINT_FAST_PATH === "1";

/** מופעל, ויש איפה לשמור: ב־Vercel — רק עם זיכרון זמני אמיתי; מחוץ ל־Vercel — מפה בתהליך */
function usable(): boolean {
  return printFastPathOn() && (!process.env.VERCEL || runtimeCacheAvailable());
}

const memory = new Map<string, { value: unknown; until: number }>();

async function get<T>(key: string): Promise<T | null> {
  if (!usable()) return null;
  if (!process.env.VERCEL) {
    const hit = memory.get(key);
    return hit && hit.until > Date.now() ? (hit.value as T) : null;
  }
  try {
    const v = await getCache({ namespace: NAMESPACE }).get(key);
    return (v ?? null) as T | null;
  } catch {
    return null;
  }
}

async function set(key: string, value: unknown, ttl = DAY): Promise<void> {
  if (!usable()) return;
  if (!process.env.VERCEL) {
    memory.set(key, { value, until: Date.now() + ttl * 1000 });
    return;
  }
  try {
    await getCache({ namespace: NAMESPACE }).set(key, value, { ttl, name: key.split(":")[0] });
  } catch {
    // בלי הכתיבה — הקורא הבא הולך למסד
  }
}

async function del(key: string): Promise<void> {
  if (!usable()) return;
  if (!process.env.VERCEL) {
    memory.delete(key);
    return;
  }
  try {
    await getCache({ namespace: NAMESPACE }).delete(key);
  } catch {
    // התפוגה תנקה
  }
}

/** לבדיקות: מנקה את המפה שבתהליך */
export function resetPrintWakeMemory(): void {
  memory.clear();
}

/* ───────────── שורת הסוכן ───────────── */

export async function cachedAgent(tokenHash: string): Promise<FastAgent | null> {
  return get<FastAgent>(`t:${tokenHash}`);
}

export async function rememberAgent(tokenHash: string, agent: FastAgent): Promise<void> {
  await set(`t:${tokenHash}`, { id: agent.id, plant_id: agent.plant_id, backup: agent.backup, partner_id: agent.partner_id }, AGENT_TTL);
  await set(`i:${agent.id}`, tokenHash, AGENT_TTL);
}

/** סוכן בוטל / נמחק / שונה לגיבוי: שורת הסוכן, ההמתנה והפעימה שלו נמחקות */
export async function forgetAgent(agentId: string): Promise<void> {
  const tokenHash = await get<string>(`i:${agentId}`);
  if (tokenHash) await del(`t:${tokenHash}`);
  for (const key of ["i", "d", "l", "p", "s", "h"]) await del(`${key}:${agentId}`);
}

/* ───────────── "יש עבודה" ───────────── */

/** עבודה חדשה (או שחזרה לתור) למפעל: המונה עולה. נקרא מיד אחרי הכתיבה שיצרה אותה */
export async function notePrintWork(plantId: string): Promise<number | null> {
  if (!usable()) return null;
  const prev = (await get<number>(`w:${plantId}`)) ?? 0;
  const next = Math.max(Date.now(), prev + 1);
  await set(`w:${plantId}`, next);
  return next;
}

/** עובד פתח חלון שמדפיס: הסוכנים שואלים כל 2 שניות בשתי הדקות הבאות (אותו כלל כמו wake_until) */
export async function noteAwake(plantId: string): Promise<void> {
  if (!usable()) return;
  await set(`a:${plantId}`, Date.now() + 2 * 60_000, 300);
  await notePrintWork(plantId);
}

/** המונה לפני שאילתת הלקיחה. אין עדיין — יוצרים אותו, כדי ש"אין עבודה" יהיה תמיד מול מונה קיים */
export async function workMark(plantId: string): Promise<number | null> {
  if (!usable()) return null;
  const w = await get<number>(`w:${plantId}`);
  if (w != null) return w;
  const fresh = Date.now();
  await set(`w:${plantId}`, fresh);
  return fresh;
}

/**
 * התשובה לפנייה לעבודה בלי מסד, או null (= ללכת למסד). רק כשהמונה לא עלה מאז שהמסד ראה "אין עבודה", אף חלון הדפסה לא פתוח,
 * ועבר פחות מ־FORCED_DB_POLL_MS מהפנייה האחרונה למסד (ביום).
 */
export async function fastPoll(agent: FastAgent, now = new Date()): Promise<{ job: null; wait: number } | null> {
  if (!usable()) return null;
  if (agent.backup) {
    // גיבוי: כל עוד סוכן ראשי פעם בזמן — לא לוקח עבודה (אותה תשובה כמו בבדיקה במסד)
    const main = await get<number>(`m:${agent.plant_id}`);
    return main != null && now.getTime() - main < agentOnlineMinutes(now) * 60_000 ? { job: null, wait: AGENT_WAIT.idle } : null;
  }
  const [w, d, awake, last, polled] = await Promise.all([
    get<number>(`w:${agent.plant_id}`),
    get<number>(`d:${agent.id}`),
    get<number>(`a:${agent.plant_id}`),
    get<number>(`l:${agent.id}`),
    get<number>(`p:${agent.id}`),
  ]);
  if (w == null || d == null || w > d) return null;
  if (awake != null && awake > now.getTime()) return null;
  if (isWorkTime(now) && (polled == null || now.getTime() - polled >= FORCED_DB_POLL_MS)) return null;
  return { job: null, wait: agentWait(now, last == null ? null : (now.getTime() - last) / 1000, false) };
}

/** מופעל, ויש איפה לשמור (לבדיקה "האם לשאול את המסד על עבודה מושהית") */
export const fastPathUsable = usable;

/**
 * אחרי פנייה שהלכה למסד. mark: המונה שנקרא לפני שאילתת הלקיחה.
 * hold: יש בתור עבודה שמחכה ל־not_before (ניסיון חוזר של פקס): היא תהפוך לזמינה בלי שום כתיבה, ולכן "אין עבודה" לא נרשם
 */
export async function afterDbPoll(agent: FastAgent, mark: number | null, gotJob: boolean, now = new Date(), hold = false): Promise<void> {
  if (!usable() || mark == null) return;
  await set(`p:${agent.id}`, now.getTime());
  if (gotJob) await set(`l:${agent.id}`, now.getTime());
  else if (!hold) await set(`d:${agent.id}`, mark);
}

/** ל־awake של סוכן שהגיע מהזיכרון: חלון הדפסה פתוח */
export async function awakeFor(plantId: string, now = new Date()): Promise<boolean> {
  const a = await get<number>(`a:${plantId}`);
  return a != null && a > now.getTime();
}

/* ───────────── hello ───────────── */

export function printersHash(computer: string, version: string, printers: unknown[]): string {
  const rows = printers.map((p) => {
    const r = p && typeof p === "object" ? (p as Record<string, unknown>) : {};
    return [r.target, r.name, r.model, r.fax === true ? "1" : "0", r.ip].map((x) => String(x ?? "")).join("|");
  });
  return createHash("sha1").update([computer, version, ...rows.sort()].join("\n")).digest("hex");
}

/** פעימה: הסוכן חי. נקרא מכל hello (מלא או מהיר) */
export async function noteHeartbeat(agent: FastAgent, now = new Date()): Promise<void> {
  if (!usable()) return;
  await set(`s:${agent.id}`, now.getTime());
  if (!agent.backup && !agent.partner_id) await set(`m:${agent.plant_id}`, now.getTime());
}

/** hello מהיר בלילה: בלי מסד, כשלא השתנה כלום (אותן מדפסות, אין עבודה חדשה מאז ה־hello המלא, ועבר פחות מ־6 שעות). אחרת null */
export async function fastHello(agent: FastAgent, hash: string, now = new Date()): Promise<{ ok: true; added: 0; matched: number } | null> {
  if (!usable() || agent.partner_id || isWorkTime(now)) return null;
  const [h, w] = await Promise.all([get<{ dbAt: number; hash: string; swept: number; matched: number }>(`h:${agent.id}`), get<number>(`w:${agent.plant_id}`)]);
  if (!h || w == null || h.hash !== hash || h.swept !== w || now.getTime() - h.dbAt >= FULL_HELLO_MS) return null;
  await noteHeartbeat(agent, now);
  return { ok: true, added: 0, matched: h.matched };
}

/** אחרי hello מלא שרץ במסד. swept: המונה שנקרא לפני הניקיונות */
export async function afterFullHello(agent: FastAgent, hash: string, swept: number | null, matched: number, now = new Date()): Promise<void> {
  if (!usable()) return;
  await noteHeartbeat(agent, now);
  if (agent.partner_id) return;
  // המדפסות של הסוכן השתנו (או שזה ה־hello הראשון אחרי שהזיכרון התרוקן): hello מקשר מדפסות לסוכן, ועבודה בתור יכולה להפוך לזמינה לו בלי כתיבה
  // אחרת — מעלים את המונה, כדי שהסוכנים לא יענו "אין עבודה" לפני שבדקו במסד
  const previous = await get<{ hash: string }>(`h:${agent.id}`);
  const bumped = !previous || previous.hash !== hash ? await notePrintWork(agent.plant_id) : null;
  if (swept != null) await set(`h:${agent.id}`, { dbAt: now.getTime(), hash, swept: bumped ?? swept, matched });
}

/* ───────────── מי שקורא "מחובר" ───────────── */

/**
 * מצב "מחובר" של סוכנים: מה שהמסד אמר (last_seen), או פעימה מהזיכרון. בלי PRINT_FAST_PATH — בדיוק מה שהמסד אמר.
 * rows: online מחושב בשאילתה (`last_seen > now() - interval`).
 */
export async function withHeartbeat<T extends { id: string; online: boolean }>(rows: T[], now = new Date()): Promise<(T & { seenAt: number | null })[]> {
  const windowMs = agentOnlineMinutes(now) * 60_000;
  const out: (T & { seenAt: number | null })[] = [];
  for (const row of rows) {
    const at = await get<number>(`s:${row.id}`);
    out.push({ ...row, online: row.online || (at != null && now.getTime() - at < windowMs), seenAt: at });
  }
  return out;
}

/** יש סוכן ראשי של המפעל שנראה עכשיו? (פעימה מהזיכרון) */
export async function mainAliveInCache(plantId: string, now = new Date()): Promise<boolean> {
  const at = await get<number>(`m:${plantId}`);
  return at != null && now.getTime() - at < agentOnlineMinutes(now) * 60_000;
}
