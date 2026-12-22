/**
 * דוחות חשבשבת — האחסון של הממסר והפעמון. בקובץ משלו כדי שגם תעודה תוכל לצלצל: hash-query.server קורא את הדגל של hash-sync-flag, אז הדגל לא יכול לייבא אותו.
 *
 * האחסון (בעלים 1.11: "תבדוק שאתה לא מגזים בכמות הבקשות מ NEON"): הזיכרון הזמני של Vercel (Runtime Cache — getCache, משותף לכל הפונקציות באזור).
 * בלי Runtime Cache (סביבה אחרת) — אותו דבר בטבלת hash_queries, כדי שזה לא ייפול בשקט. בבדיקות ובמחשב המקומי — זיכרון התהליך.
 *
 * הפעמון (בעלים 1.11: "תעלה ובנה השכמה"; 4.11: "כן" לסוכן הזה בפעמון במקום שאלה כל 15 שניות): הודעת "wake" לנושא פרטי ב־ntfy, שהסוכן בשרת מאזין לו בזמן ההמתנה הארוכה.
 * בלי נתונים ובלי פניות נוספות לאתר, בכל שעה. מי שמחכה לא מחכה לצלצול, ותקלה בו לא נוגעת בו. ntfy לא מבטיח זמינות, ולכן צלצול יכול לאבד:
 * בקשה מצלצלת שוב כשהסוכן לא פנה מאז הצלצול האחרון (shouldRing), ובקשה שמחכה מצלצלת שוב בעצמה (nudgeAgent). בלי תשובה בכלל — הסוכן מגיע בפנייה הרגילה, תוך 90 שניות.
 * ntfy סירב לפרסום או לא ענה: לעשר דקות לא מפרסמים אליו, והסוכן מקבל 15 שניות במקום 90 (bellRefused). הסוכן לא יכול לדעת את זה בעצמו: הוא שומע את הפעמון, רק שאף אחד לא מצליח לצלצל.
 */
import { getCache, waitUntil } from "@vercel/functions";
import { getSql } from "@/lib/db";
import { AWAKE_SECONDS, BELL_REFUSED_SECONDS, hashAgentOnline, shouldRing } from "@/lib/mes/rules/hash-query";

export type Store = {
  kind: "cache" | "db" | "memory";
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, ttlSeconds: number): Promise<void>;
};

// ───────────── האחסון ─────────────

const memory = new Map<string, { value: unknown; until: number }>();
const memoryStore: Store = {
  kind: "memory",
  async get<T>(key: string) {
    const hit = memory.get(key);
    if (!hit || hit.until < Date.now()) return null;
    return structuredClone(hit.value) as T;
  },
  async set(key, value, ttlSeconds) {
    memory.set(key, { value: structuredClone(value), until: Date.now() + ttlSeconds * 1000 });
  },
};

/** הזיכרון הזמני של Vercel — רק כשהוא באמת זמין (אחרת getCache נופל לזיכרון של מופע אחד, והתור היה הולך לאיבוד) */
function runtimeCacheAvailable(): boolean {
  const ctx = (globalThis as Record<symbol, { get?: () => { cache?: unknown } } | undefined>)[Symbol.for("@vercel/request-context")]?.get?.();
  return Boolean(ctx?.cache) || Boolean(process.env.RUNTIME_CACHE_ENDPOINT && process.env.RUNTIME_CACHE_HEADERS);
}

const cacheStore: Store = {
  kind: "cache",
  async get<T>(key: string) {
    return ((await getCache({ namespace: "gold-hq" }).get(key)) as T | undefined) ?? null;
  },
  async set(key, value, ttlSeconds) {
    await getCache({ namespace: "gold-hq" }).set(key, value, { ttl: ttlSeconds, name: key.split(":")[0] });
  },
};

const dbStore: Store = {
  kind: "db",
  async get<T>(key: string) {
    const sql = await getSql();
    const row = (await sql<{ value: string }>`select value from hash_queries where key = ${key} and expires_at > now()`)[0];
    return row ? (JSON.parse(row.value) as T) : null;
  },
  async set(key, value, ttlSeconds) {
    const sql = await getSql();
    await sql`
      insert into hash_queries (key, value, expires_at) values (${key}, ${JSON.stringify(value)}, now() + make_interval(secs => ${ttlSeconds}))
      on conflict (key) do update set value = excluded.value, expires_at = excluded.expires_at
    `;
    // ניקוי מדי פעם
    if (Math.random() < 0.02) await sql`delete from hash_queries where expires_at < now()`;
  },
};

let forced: Store | null = null;
/** לבדיקות: אחסון קבוע */
export function useHashStore(kind: "memory" | "db" | null) {
  forced = kind === "memory" ? memoryStore : kind === "db" ? dbStore : null;
  if (kind === "memory") memory.clear();
}

export function store(): Store {
  if (forced) return forced;
  if (process.env.HASH_RELAY === "db") return dbStore;
  if (process.env.VERCEL) return runtimeCacheAvailable() ? cacheStore : dbStore;
  return memoryStore;
}

export function hashStoreKind(): Store["kind"] {
  return store().kind;
}

// ───────────── הפעמון ─────────────

/** "מישהו פתח את הדף או שאל" */
export const wKey = (plant: string) => `w:${plant}`;
/** הסוכן פנה לאחרונה: מתי, מאיזה מחשב, גרסה, והנושא שהוא מאזין לו */
export const sKey = (plant: string) => `s:${plant}`;
/** מתי צלצלנו לאחרונה */
const rKey = (plant: string) => `r:${plant}`;
/** ntfy לא קיבל את הצלצול האחרון */
const bKey = (plant: string) => `b:${plant}`;

export type AgentSeen = { at: number; computer: string; version: string; wake?: string };

/** בקשה שמחכה מצלצלת שוב אחרי כל כך הרבה זמן, וכל 20 שניות אחר כך, אם הסוכן לא פנה מאז הצלצול האחרון */
const NUDGE_AFTER_MS = 8000;
const NUDGE_AGAIN_MS = 20_000;
const RANG_TTL_S = 300;

const NTFY = "https://ntfy.sh";
async function postWake(topic: string) {
  const res = await fetch(`${NTFY}/${topic}`, { method: "POST", body: "wake", signal: AbortSignal.timeout(5000) });
  // בלי הנושא בלוג: הוא הסיסמה של הפעמון. 429 — עברנו את המכסה החינמית (250 ביום)
  if (!res.ok) throw Object.assign(new Error("refused"), { name: String(res.status) });
}

/** לבדיקות: מי מקבל את ההשכמה במקום ntfy */
const wakeSlot = globalThis as { __hashWake?: ((topic: string) => unknown) | null };
export function useWakePublisher(fn: ((topic: string) => unknown) | null) {
  wakeSlot.__hashWake = fn;
}

/** ntfy לא קיבל צלצול בעשר הדקות האחרונות: הסוכן לא ישמע אם לא יפנה בעצמו */
export async function bellRefused(plantId: string): Promise<boolean> {
  return (await store().get<number>(bKey(plantId))) != null;
}

/** מצלצל ברקע. נרשם קודם: הסוכן שמתעורר צריך להיות אחרי הצלצול בזמנים. בזמן סירוב לא מפרסמים בכלל */
async function ring(s: Store, plantId: string, topic: string) {
  if (await bellRefused(plantId)) return;
  await s.set(rKey(plantId), Date.now(), RANG_TTL_S);
  const publish = wakeSlot.__hashWake ?? (process.env.VERCEL ? postWake : null);
  if (!publish) return;
  const sending = (async () => publish(topic))();
  waitUntil(
    sending.catch(async (e: unknown) => {
      console.warn("[hash-wake] ntfy", e instanceof Error ? e.name : "");
      await s.set(bKey(plantId), Date.now(), BELL_REFUSED_SECONDS).catch(() => {});
    }),
  );
}

/** מסמן "ער" לשתי דקות, ומחזיר את הסימן הקודם */
export async function openAwake(plantId: string): Promise<number | null> {
  const s = store();
  const last = await s.get<number>(wKey(plantId));
  await s.set(wKey(plantId), Date.now(), 300);
  return last;
}

/**
 * מישהו פתח את הדף או שהדף עדיין מוצג — הסוכן בשרת עובר לפניות מהירות לשתי דקות. אם הוא באמצע המתנה ארוכה, מעירים אותו מיד.
 * צלצול אחד לחלון: פינג של דף לא מצלצל שוב, גם אם הצלצול אבד. זה תפקיד של בקשה אמיתית (ringIfAsleep).
 */
export async function markAwake(plantId: string) {
  const s = store();
  const last = await openAwake(plantId);
  if (last != null && Date.now() - last < AWAKE_SECONDS * 1000) return;
  const topic = (await s.get<AgentSeen>(sKey(plantId)))?.wake;
  if (topic) await ring(s, plantId, topic);
}

/** בקשה בתור או תעודה לשליחה: מצלצל אם הסוכן לא יגיע מעצמו תוך שנייה. awakeAt: הסימן "ער" לפני הבקשה הזו */
export async function ringIfAsleep(plantId: string, awakeAt: number | null): Promise<void> {
  const s = store();
  const [seen, rangAt] = await Promise.all([s.get<AgentSeen>(sKey(plantId)), s.get<number>(rKey(plantId))]);
  if (seen?.wake && shouldRing(Date.now(), awakeAt, rangAt, seen.at)) await ring(s, plantId, seen.wake);
}

/** תעודה: בלי לסמן "ער" — הסוכן רק מפעיל את hash-sync, ואין סיבה ל־120 פניות אחרי זה */
export async function ringForSync(plantId: string): Promise<void> {
  await ringIfAsleep(plantId, await store().get<number>(wKey(plantId)));
}

/** בקשה מחכה לתשובה: אותו כלל (shouldRing). סוכן שפנה מאז הצלצול עובד, גם אם השאילתה ארוכה. סוכן שלא פנה כבר הרבה זמן כנראה כבוי, ולא מצלצלים לאף אחד */
async function nudgeAgent(plantId: string): Promise<void> {
  const s = store();
  const [seen, awakeAt, rangAt] = await Promise.all([s.get<AgentSeen>(sKey(plantId)), s.get<number>(wKey(plantId)), s.get<number>(rKey(plantId))]);
  const now = Date.now();
  if (seen?.wake && hashAgentOnline(new Date(now), seen.at) && shouldRing(now, awakeAt, rangAt, seen.at)) await ring(s, plantId, seen.wake);
}

/** לולאת ההמתנה לתשובה קוראת לזה בכל סיבוב: מתי צריך, מצלצלת. תקלה כאן לא נוגעת במי שמחכה */
export function nudgeWhileWaiting(plantId: string, started: number) {
  let at = started + NUDGE_AFTER_MS;
  return async (now: number) => {
    if (now < at) return;
    at = now + NUDGE_AGAIN_MS;
    await nudgeAgent(plantId).catch(() => {});
  };
}
