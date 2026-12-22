/**
 * דוחות חשבשבת — הממסר בין המסך לסוכן ב־MAIN_SERVER (rules/hash-query.ts מסביר את הזרימה).
 *
 * בלי Neon (בעלים 1.11: "תבדוק שאתה לא מגזים בכמות הבקשות מ NEON"): התור, התשובות, "מישהו פתח את הדף" ו"הסוכן פנה
 * לאחרונה" נשמרים בזיכרון הזמני של Vercel (האחסון והפעמון ב־hash-wake.server.ts). הסוכן בשרת שואל
 * "יש בקשה?" בלי לגעת במסד, ולכן בלילה Neon נרדם. המפתח שלו (nhs_…) נבדק מול hash_sync פעם ביום ונשמר בזיכרון.
 *
 * כתובות הסוכן: POST /api/hash-query/next (בקשות + כמה לחכות) · POST /api/hash-query/answer (התשובה לבקשה)
 */
import { incident, incidentClear } from "@/lib/incidents/hook";
import { waitUntil } from "@vercel/functions";
import { getSql } from "@/lib/db";
import { hashSyncWanted } from "@/lib/mes/hash-sync-flag";
import { type AgentSeen, bellRefused, markAwake, nudgeWhileWaiting, openAwake, ringIfAsleep, sKey, store, wKey } from "@/lib/mes/hash-wake.server";
import { hashToken } from "@/lib/mes/print-agent";
import { heldLatest, logAgentRollback } from "@/lib/mes/agent-rollback.server";
import { HASH_CACHE_S, HASH_HOLD_LOOK_MS, HASH_QUEUE_LIFE_S, HASH_WAIT, hashAgentOnline, hashAgentWait, hashHoldMs, hashCacheable, hashTimingLine, scopeAgent, type HashParams, type HashScope } from "@/lib/mes/rules/hash-query";
import { israelYmd } from "@/lib/mes/rules/dates";

export { hashStoreKind, markAwake, useHashStore, useWakePublisher } from "@/lib/mes/hash-wake.server";

/** גרסת הסוכן בשרת (public/hashavshevet/hash-query.ps1). גרסה אחרת — הסוכן מוריד את החדשה ומתחיל מחדש */
export const HASH_QUERY_VERSION = "1.17.0";

/** בקשה בתור: מה לשלוף ובאיזה היקף (מספר הסוכן נכנס לשאילתה בשרת) */
export type QueuedQuery = { id: string; at: number; params: HashParams; agent: number };
export type QueryAnswer = { ok: true; data: unknown; ms?: number } | { ok: false; error: string };

const QUEUE_TTL_MS = HASH_QUEUE_LIFE_S * 1000;
const ANSWER_TTL_S = 300;
/** מי שמחכה בתוך קריאה אחת: כל עוד הבקשה חיה בתור והסוכן מחובר. סוכן שלא מחובר — כמו שהיה, ומי ששאל שומע את זה מהר */
const ANSWER_WAIT_MS = QUEUE_TTL_MS - 5000;
const NOT_CONNECTED_WAIT_MS = 20_000;
/** בקשה בת יותר מזה: קוראים את הזיכרון הזמני פעם בשנייה ולא חמש, גם כשהמסך ממשיך לחכות בקריאה חדשה (hashWait). צלצול שאבד לא אוכל את החיסכון */
const SLOW_LOOK_AFTER_MS = 20_000;

// ───────────── התור ─────────────

const qKey = (plant: string) => `q:${plant}`;
const aKey = (id: string) => `a:${id}`;
const oKey = (id: string) => `o:${id}`;
const tKey = (hash: string) => `t:${hash}`;
/** רשימת הלקוחות נבדקה בשעה האחרונה (hash-customers-sync.server.ts) */
const cKey = (plant: string) => `c:${plant}`;
/** התעודות שמחכות למשלוח נבדקו מול חשבשבת בשעה האחרונה (note-hash-check.server.ts) */
const ncKey = (plant: string) => `nc:${plant}`;

type Queue = { items: QueuedQuery[] };
/** agent: ההיקף של הבקשה (0 = הכל). חסר בבקשות מערכת ובבקשות מלפני השמירה: תשובה כזו לא נשמרת לפתיחה חוזרת */
type Owner = { userId: string; plantId: string; params: HashParams; at?: number; agent?: number };

/**
 * בקשה חדשה בתור. אין פעולה אטומית בזיכרון הזמני: שני אנשים ששואלים באותו רגע יכולים לדרוס אחד את השני — לכן קוראים שוב
 * אחרי הכתיבה ומוסיפים שוב אם הבקשה לא שם (עד 4 פעמים).
 */
export async function enqueueHashQuery(plantId: string, userId: string, params: HashParams, scope: HashScope): Promise<string> {
  const s = store();
  const id = crypto.randomUUID();
  const item: QueuedQuery = { id, at: Date.now(), params, agent: scopeAgent(scope) };
  const [, awakeAt] = await Promise.all([s.set(oKey(id), { userId, plantId, params, at: item.at, agent: item.agent } satisfies Owner, ANSWER_TTL_S), openAwake(plantId)]);
  const add = async () => {
    const now = Date.now();
    const q = (await s.get<Queue>(qKey(plantId))) ?? { items: [] };
    if (!q.items.some((x) => x.id === id)) q.items.push(item);
    q.items = q.items.filter((x) => now - x.at < QUEUE_TTL_MS).slice(-30);
    await s.set(qKey(plantId), q, 180);
  };
  await add();
  // אחרי שהבקשה בתור: הסוכן שמתעורר מוצא אותה. תקלה בפעמון לא מפילה את הבקשה: הסוכן מגיע בפנייה הרגילה
  await ringIfAsleep(plantId, awakeAt).catch(() => {});
  if (s.kind === "cache") {
    // הבדיקה אם נדרסה רצה ברקע: מי ששאל לא מחכה לה (בעלים 1.11: "גרוע ממש. חייב להשתפר")
    waitUntil(
      (async () => {
        for (let i = 0; i < 3; i++) {
          await sleep(120 + Math.random() * 200);
          const back = await s.get<Queue>(qKey(plantId));
          if (back?.items.some((x) => x.id === id)) return;
          await add();
        }
      })(),
    );
  }
  return id;
}

/**
 * תשובה שמורה לאותו דוח באותו היקף (rules/hash-query.ts HASH_CACHE_S): בזיכרון הזמני בלבד. במצב "db" (בלי זיכרון זמני) לא נשמרת,
 * כדי לא לכתוב תשובות גדולות ל־Neon. at = מתי חשבשבת ענתה.
 */
export type CachedAnswer = { data: unknown; at: number };
async function rKey(plantId: string, agent: number, params: HashParams): Promise<string> {
  return `r:${plantId}:${agent}:${(await hashToken(JSON.stringify(params))).slice(0, 40)}`;
}
export async function cachedAnswer(plantId: string, scope: HashScope, params: HashParams): Promise<CachedAnswer | null> {
  const s = store();
  if (s.kind === "db" || !hashCacheable(params)) return null;
  return s.get<CachedAnswer>(await rKey(plantId, scopeAgent(scope), params));
}
async function keepAnswer(plantId: string, agent: number, params: HashParams, data: unknown, at: number): Promise<void> {
  const s = store();
  if (s.kind === "db" || !hashCacheable(params)) return;
  await s.set(await rKey(plantId, agent, params), { data, at } satisfies CachedAnswer, HASH_CACHE_S);
}

/**
 * רשימת הלקוחות מחשבשבת, לכל היקף בנפרד (agent 0 = כולם): בלי Neon, לכמה שעות. לקוח חדש שעוד לא ברשימה נמצא דרך הסוכן.
 */
const nKey = (plant: string, agent: number) => `n:${plant}:${agent}`;
const NAMES_TTL_S = 6 * 3600;
export type ListedName = { key: string; name: string; city: string; last: string | null };
export async function cachedNames(plantId: string, agent: number): Promise<ListedName[] | null> {
  return store().get<ListedName[]>(nKey(plantId, agent));
}
export async function saveNames(plantId: string, agent: number, rows: ListedName[]) {
  await store().set(nKey(plantId, agent), rows, NAMES_TTL_S);
}

/** רשימת הסוכנים לאינדקס של הבקשה החופשית. משתנה לעיתים רחוקות: חודש, ומתרעננת בכל פתיחה של הדוח */
const AGENTS_TTL_S = 30 * 86400;
export type ListedAgent = { no: number; name: string };
export async function cachedAgents(plantId: string): Promise<ListedAgent[] | null> {
  return store().get<ListedAgent[]>(`a:${plantId}`);
}
export async function saveAgents(plantId: string, rows: ListedAgent[]) {
  await store().set(`a:${plantId}`, rows, AGENTS_TTL_S);
}

/** הנושא של המפעל: נגזר ממפתח הסוכן, אז אי אפשר לנחש אותו, וחיבור שרת חדש מחליף אותו */
async function wakeTopic(request: Request): Promise<string> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  return `gf-wake-${(await hashToken(`gold-flow-wake:${token}`)).slice(0, 32)}`;
}

/**
 * הדף פתוח ומוצג: הסוכן בשרת נשאר ער, כדי שבקשה אחרי כמה דקות של קריאה לא תחכה לצלצול.
 * בלי Neon: hashInfo נותן אסימון שיודע רק את המפעל, והדף שולח אותו כל דקה (components/hash-awake.ts).
 */
const awKey = (token: string) => `aw:${token}`;
export async function issueAwakeToken(plantId: string): Promise<string> {
  const token = crypto.randomUUID().replaceAll("-", "");
  await store().set(awKey(token), { plant: plantId }, 12 * 3600);
  return token;
}

/** מחכים לתשובה עד waitMs. null — עוד אין; שייכת רק למי ששאל */
export async function awaitHashAnswer(id: string, userId: string, waitMs: number): Promise<{ answer: QueryAnswer | null; params: HashParams | null }> {
  const s = store();
  const owner = await s.get<Owner>(oKey(id));
  if (!owner) return { answer: { ok: false, error: "הבקשה פגה. נסו שוב" }, params: null };
  if (owner.userId !== userId) return { answer: { ok: false, error: "הבקשה לא שלך" }, params: null };
  const started = Date.now();
  const until = started + waitMs;
  const asked = owner.at ?? started;
  const nudge = nudgeWhileWaiting(owner.plantId, started);
  for (;;) {
    const ans = await s.get<QueryAnswer>(aKey(id));
    if (ans) return { answer: ans, params: owner.params };
    const now = Date.now();
    if (now >= until) return { answer: null, params: owner.params };
    // בקשה שיצאה מהתור: אף סוכן לא ייקח אותה, ואין בשביל מה לצלצל
    if (now - asked < QUEUE_TTL_MS) await nudge(now);
    await sleep(s.kind === "db" ? 900 : now - asked > SLOW_LOOK_AFTER_MS ? 1000 : 200);
  }
}

/** כמה לחכות בקריאה אחת לתשובה לבקשה שמישהו מחכה לה: צלצול שאבד הוא המתנה ארוכה, לא תקלה (בעלים 4.11). rules/hash-query.ts HASH_WAIT */
export async function answerWaitMs(plantId: string): Promise<number> {
  const seen = await hashAgentSeen(plantId);
  return hashAgentOnline(new Date(Date.now()), seen?.at ?? null) ? ANSWER_WAIT_MS : NOT_CONNECTED_WAIT_MS;
}

/** מצב החיבור לדף: הסוכן בשרת פנה לאחרונה (מתי, מאיזה מחשב, גרסה) */
export async function hashAgentSeen(plantId: string): Promise<AgentSeen | null> {
  return store().get(sKey(plantId));
}

// ───────────── הצד של הסוכן בשרת ─────────────

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" } });
}

/** המפתח של הסוכן → המפעל. בזיכרון הזמני ליום; רק כשאין — שאילתה אחת ל־Neon */
async function plantOf(request: Request): Promise<string | null> {
  const token = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "").trim();
  if (!/^nhs_[0-9a-f]{48}$/.test(token)) return null;
  const hash = await hashToken(token);
  const s = store();
  const cached = await s.get<{ plant: string }>(tKey(hash));
  // מפתח שהוחלף בחיבור חדש — מסומן ריק, לא נבדק שוב מול המסד
  if (cached) return cached.plant || null;
  const sql = await getSql();
  const row = (await sql<{ plant_id: string }>`select plant_id from hash_sync where token_hash = ${hash}`)[0];
  if (!row) return null;
  await s.set(tKey(hash), { plant: row.plant_id }, 86_400);
  return row.plant_id;
}

const hKey = (plant: string) => `hh:${plant}`;

/** ההמתנה ב־next לפי השעה. רק בזיכרון הזמני של Vercel; בבדיקות כבויה, אלא אם בדיקה קובעת אחרת ב־useHashHold */
let holdOverride: number | null = null;
export function useHashHold(ms: number | null) {
  holdOverride = ms;
}
function holdFor(now: number): number {
  if (holdOverride != null) return holdOverride;
  // only with the Vercel temp store: in "db" mode every look would be a Neon query
  return store().kind === "cache" ? hashHoldMs(new Date(now)) : 0;
}

/**
 * The hash-query version to offer (audit #7): the latest, unless this plant's agent rolled back from it in the last 6 hours. Only an agent
 * that is not on the latest asks the database, and the answer is kept a minute in the temp store (`next` comes every second while a page
 * is open, and otherwise never touches the database).
 */
async function hashQueryLatest(plantId: string, running: string): Promise<string> {
  if (!running || running === HASH_QUERY_VERSION) return HASH_QUERY_VERSION;
  const s = store();
  const kept = await s.get<{ latest: string; running: string }>(hKey(plantId));
  if (kept && kept.running === running) return kept.latest;
  const latest = await heldLatest(`hash-query:${plantId}`, running, HASH_QUERY_VERSION);
  await s.set(hKey(plantId), { latest, running }, 60);
  return latest;
}

/**
 * מה שהכתובת של הסוכן (routes/api/hash-query/$.ts, hash-query-hooks.server.ts) נותנת לממסר: מה עושים עם התשובה לבקשה של השרת עצמו.
 * לא מיובא כאן: הסימון "נמסרה" עובר דרך dispatch.server, שמגיע (דרך הרכש וחומרי הגלם) בחזרה לממסר הזה (hash-bell.test: אין import במעגל).
 * notesAnswer: התעודות שמחכות ומחויבות בחשבשבת מסומנות "נמסרה" (note-hash-check-apply.server.ts). בלי hooks (בבדיקות) התשובה לא מסמנת.
 */
export type RelayHooks = {
  notesAnswer?: (plantId: string, params: HashParams, raw: unknown, today: string) => Promise<{ checked: number; marked: string[] }>;
};

export async function handleHashQuery(request: Request, action: string, hooks: RelayHooks = {}): Promise<Response> {
  // חיבור שרת חדש — בלי מפתח (אין עדיין); מוגן בסוד של השרת ובאישור הבעלים
  if (action === "pair") return handlePair((await request.json().catch(() => ({}))) as Record<string, unknown>);
  // הדף (לא הסוכן): שומר על הסוכן ער. אסימון ולא חיבור למשתמש — כדי לא לגעת ב־Neon בכל דקה
  if (action === "awake") {
    const token = String(((await request.json().catch(() => ({}))) as Record<string, unknown>).token ?? "");
    const known = /^[0-9a-f]{32}$/.test(token) ? await store().get<{ plant: string }>(awKey(token)) : null;
    if (!known) return json({ error: "unknown" }, 401);
    await markAwake(known.plant);
    return json({ ok: true });
  }
  const plantId = await plantOf(request);
  if (!plantId) return json({ error: "unauthorized" }, 401);
  const s = store();
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  if (action === "next") {
    const now = Date.now();
    const wake = await wakeTopic(request);
    await s.set(sKey(plantId), { at: now, computer: String(body.computer ?? "").slice(0, 60), version: String(body.version ?? "").slice(0, 20), wake }, 3600);
    const done = new Set(Array.isArray(body.done) ? body.done.map(String) : []);
    const q = (await s.get<Queue>(qKey(plantId))) ?? { items: [] };
    const requests = q.items.filter((x) => now - x.at < QUEUE_TTL_MS && !done.has(x.id));
    // רכש, חלק 1: פעם בכמה שעות בשעות העבודה — קריאת הזמנות הרכש ברקע, בתוך התשובה הזו (בלי תור, בלי פעמון ובלי להעיר את הסוכן)
    if (!requests.some((x) => x.params.kind === "purchasing")) {
      const pur = await import("@/modules/purchasing/server/apply.server");
      if (await pur.refreshDue(plantId).catch(() => false)) {
        const params = { kind: "purchasing", from: pur.purchasingFrom() } as const;
        const id = crypto.randomUUID();
        await s.set(oKey(id), { userId: pur.SYSTEM_ASKER, plantId, params, at: now } satisfies Owner, ANSWER_TTL_S);
        requests.push({ id, at: now, params, agent: 0 });
      }
    }
    // לקוחות שנפתחו בחשבשבת (בעלים 25.11, 11717 "פיצה המשולש"): פעם בשעה בשעות העבודה — רשימת הלקוחות ("names", קריאה בלבד), ומה שחסר
    // כאן נפתח כשהתשובה מגיעה (hash-customers-sync.server.ts). הסימן "נבדק" בזיכרון הזמני — בלי לגעת במסד
    if (!requests.some((x) => x.params.kind === "names")) {
      const cs = await import("@/lib/mes/hash-customers-sync.server");
      if (cs.customersSyncOn() && cs.inSyncHours(now) && !(await s.get<number>(cKey(plantId)))) {
        await s.set(cKey(plantId), now, cs.CUSTOMERS_SYNC_EVERY_S);
        const params = { kind: "names" } as const;
        const id = crypto.randomUUID();
        await s.set(oKey(id), { userId: cs.SYSTEM_CUSTOMERS, plantId, params, at: now } satisfies Owner, ANSWER_TTL_S);
        requests.push({ id, at: now, params, agent: 0 });
      }
    }
    // תעודות שכבר סופקו (בעלים 17.11; הבעלים 14.12: פקעות שיצאו ונשארו "ממתין למשלוח" כי אף אחד לא פתח את סידור היום): פעם בשעה בשעות
    // העבודה השרת שואל בעצמו את מה ש־checkNotesInHash שואל, ומה שחויב בחשבשבת מסומן "נמסרה" כשהתשובה מגיעה (note-hash-check.server.ts).
    // הסימן "נבדק" בזיכרון הזמני; המסד נקרא רק כשהגיע הזמן
    if (!(await s.get<number>(ncKey(plantId)))) {
      const nc = await import("@/lib/mes/note-hash-check.server");
      const cs = await import("@/lib/mes/hash-customers-sync.server");
      if (nc.notesCheckOn() && cs.inSyncHours(now)) {
        await s.set(ncKey(plantId), now, nc.NOTES_CHECK_EVERY_S);
        const params = await nc.notesCheckParams(plantId, israelYmd(new Date(now))).catch(() => null);
        if (params) {
          const id = crypto.randomUUID();
          await s.set(oKey(id), { userId: nc.SYSTEM_NOTES, plantId, params, at: now } satisfies Owner, ANSWER_TTL_S);
          requests.push({ id, at: now, params, agent: 0 });
        }
      }
    }
    // יש תעודות לשלוח (hash-sync-flag): הסוכן מפעיל את hash-sync עכשיו — בלי פנייה נוספת לאתר
    let sync = await hashSyncWanted(plantId);
    // שעות העבודה: אין מה לתת — מחכים כאן לבקשה (rules/hash-query.ts hashHoldMs), והסוכן לא נרדם. הסימן "ער" נשמר, כך שבקשה לא מצלצלת לשווא
    const hold = holdFor(now);
    if (hold > 0) {
      await s.set(wKey(plantId), now, 300);
      const until = now + hold;
      while (!requests.length && !sync && Date.now() < until) {
        await sleep(HASH_HOLD_LOOK_MS);
        const fresh = (await s.get<Queue>(qKey(plantId))) ?? { items: [] };
        const at = Date.now();
        requests.push(...fresh.items.filter((x) => at - x.at < QUEUE_TTL_MS && !done.has(x.id)));
        if (!requests.length) sync = await hashSyncWanted(plantId);
      }
      if (Date.now() - now > 5000) await s.set(sKey(plantId), { at: Date.now(), computer: String(body.computer ?? "").slice(0, 60), version: String(body.version ?? "").slice(0, 20), wake }, 3600);
    }
    const awakeAt = await s.get<number>(wKey(plantId));
    // קריאה נוספת רק בהמתנה הארוכה: במצב של שנייה אחת הסימן לא משנה כלום, ושם רוב הקריאות
    let wait = hold > 0 ? HASH_WAIT.awake : hashAgentWait(new Date(now), awakeAt);
    if (wait > HASH_WAIT.noBell && (await bellRefused(plantId))) wait = HASH_WAIT.noBell;
    // GOLD FLOW Server stage 14: a copy of each request (and the sync) for a server's ERP module that watches, to compare its answer
    // with this script's. Only this script's answer is ever used; a failure here never touches the real path
    await import("@/lib/mes/hash-parity.server").then((p) => p.mirrorRequests(plantId, requests, sync, now)).catch(() => {});
    return json({ wait, latest: await hashQueryLatest(plantId, String(body.version ?? "").slice(0, 20)), store: s.kind, requests, sync, wake });
  }
  // 1.16.0 (audit #7): the agent, or the hash-sync runner, went back to its previous version. Logged, and that version is held 6 hours
  if (action === "event") {
    const who = String(body.agent ?? "") === "hash-sync" ? "hash-sync" : "hash-query";
    const result = await logAgentRollback(plantId, `${who}:${plantId}`, who === "hash-sync" ? "הקליטה לחשבשבת (hash-sync)" : "השאילתא לחשבשבת (hash-query)", body);
    await s.set(hKey(plantId), null, 1);
    return json(result);
  }
  if (action === "answer") {
    const id = String(body.id ?? "");
    const owner = await s.get<Owner>(oKey(id));
    if (!owner || owner.plantId !== plantId) return json({ error: "unknown request" }, 404);
    const answer: QueryAnswer = body.ok === true ? { ok: true, data: body.data ?? null, ms: Number(body.ms) || undefined } : { ok: false, error: String(body.error ?? "שגיאה בחשבשבת").slice(0, 400) };
    await s.set(aKey(id), answer, ANSWER_TTL_S);
    const now = Date.now();
    const system = owner.agent === undefined;
    console.info(hashTimingLine({ kind: owner.params.kind, agent: owner.agent ?? null, askedAt: owner.at ?? now, now, sqlMs: answer.ok ? (answer.ms ?? null) : null, ok: answer.ok, system }));
    // נשמרת לפתיחה חוזרת של אותו דוח. תקלה בשמירה לא מפילה את התשובה
    if (answer.ok && !system) await keepAnswer(plantId, owner.agent!, owner.params, answer.data, now).catch(() => {});
    // stage 14: when the request was copied for a watching ERP module, keep this answer's hash and counts (never its rows)
    await import("@/lib/mes/hash-parity.server").then((p) => p.noteOldAnswer(id, plantId, answer)).catch(() => {});
    // נענתה — יוצאת מהתור (הסוכן גם זוכר מה ענה, למקרה ששני עדכונים דרסו זה את זה)
    const q = await s.get<Queue>(qKey(plantId));
    if (q?.items.some((x) => x.id === id)) await s.set(qKey(plantId), { items: q.items.filter((x) => x.id !== id) }, 180);
    // תשובה של הקריאה התקופתית (אף אחד לא מחכה לה): נשמרת ומעדכנת את הבקשות. מי שפתח את "רכש היום" מעדכן בעצמו
    if (answer.ok && owner.params.kind === "purchasing") {
      const pur = await import("@/modules/purchasing/server/apply.server");
      if (owner.userId === pur.SYSTEM_ASKER) await pur.applyPurchasingAnswer(plantId, answer.data);
    }
    if (answer.ok && owner.params.kind === "names") {
      const cs = await import("@/lib/mes/hash-customers-sync.server");
      if (owner.userId === cs.SYSTEM_CUSTOMERS) await cs.applyCustomersAnswer(plantId, answer.data).catch((e: unknown) =>
        incident({ plantId, area: "hash", kind: "customers-import", severity: "high", key: "hash:customers-import", message: "קליטת כרטיסי הלקוחות מחשבשבת נכשלה", detail: { error: e }, fixHint: "הריצו שוב את סנכרון הלקוחות; בדקו את הלוג [hash-customers]" }),
      );
    }
    // הבדיקה של השרת מול חשבשבת (note-hash-check.server.ts): מה שחויב מסומן "נמסרה" (hooks.notesAnswer). שגיאה מחשבשבת — שואלים שוב
    // בעוד 10 דקות, לא בעוד שעה
    if (system && owner.params.kind === "docs") {
      const nc = await import("@/lib/mes/note-hash-check.server");
      if (owner.userId === nc.SYSTEM_NOTES) {
        if (!answer.ok) {
          console.warn(`[hash-notes] plant ${plantId}: ${answer.error}`);
          await s.set(ncKey(plantId), now, nc.NOTES_RETRY_S);
        } else if (!hooks.notesAnswer) {
          console.warn(`[hash-notes] plant ${plantId}: the answer came to a relay without hooks, nothing marked`);
        } else {
          await hooks.notesAnswer(plantId, owner.params, answer.data, israelYmd(new Date(now))).then(
            async (r) => {
              if (r.marked.length) console.info(`[hash-notes] plant ${plantId}: ${r.marked.length} of ${r.checked} marked delivered (${r.marked.join(", ")})`);
              await incidentClear(plantId, "hash:notes-check", "the notes check against Hashavshevet worked");
            },
            async (e: unknown) => {
              await s.set(ncKey(plantId), now, nc.NOTES_RETRY_S).catch(() => {});
              await incident({ plantId, area: "hash", kind: "notes-check", severity: "normal", key: "hash:notes-check", message: "הבדיקה של התעודות מול חשבשבת נכשלה", detail: { error: e }, fixHint: "סידור היום ← \"בדיקה מול חשבשבת\"; בדקו את הלוג [hash-notes]" });
            },
          );
        }
      }
    }
    return json({ ok: true });
  }
  return json({ error: "unknown action" }, 404);
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

// ───────────── חיבור שרת בלי להעתיק מפתח (מיגרציה 0135) ─────────────

/** כמה זמן בקשת חיבור מחכה לאישור הבעלים */
const PAIR_MINUTES = 30;

/**
 * ההתקנה בשרת חשבשבת: nonce — סוד אקראי שנשאר בשרת (64 תווים הקסה). הפנייה הראשונה פותחת בקשה ומקבלת קוד בן 6 ספרות להצגה;
 * הבאות מחכות לאישור. אחרי שהבעלים אישר (hashPairApprove) — מפתח nhs_ חדש נוצר כאן, נשמר כ־SHA-256 ב־hash_sync ונמסר פעם אחת.
 */
export async function handlePair(body: Record<string, unknown>): Promise<Response> {
  const nonce = String(body.nonce ?? "");
  if (!/^[0-9a-f]{64}$/.test(nonce)) return json({ error: "bad nonce" }, 400);
  const nonceHash = await hashToken(nonce);
  const sql = await getSql();
  await sql`delete from hash_pairings where expires_at < now() - interval '1 day'`;
  type Row = { id: string; code: string; plant_id: string | null; approved_at: string | null; consumed_at: string | null; expired: boolean };
  const row = (await sql<Row>`
    select id, code, plant_id, approved_at::text as approved_at, consumed_at::text as consumed_at, (expires_at < now()) as expired
    from hash_pairings where nonce_hash = ${nonceHash}
  `)[0];
  if (!row) {
    const live = await sql<{ code: string }>`select code from hash_pairings where approved_at is null and expires_at > now()`;
    if (live.length >= 20) return json({ error: "busy" }, 429);
    const taken = new Set(live.map((r) => r.code));
    let code = "";
    for (let i = 0; i < 20 && (!code || taken.has(code)); i++) code = String(100000 + Math.floor(Math.random() * 900000));
    await sql`
      insert into hash_pairings (id, code, nonce_hash, computer, expires_at)
      values (${crypto.randomUUID()}, ${code}, ${nonceHash}, ${String(body.computer ?? "").slice(0, 60)}, now() + make_interval(mins => ${PAIR_MINUTES}))
    `;
    return json({ status: "pending", code, minutes: PAIR_MINUTES });
  }
  if (row.consumed_at) return json({ status: "used" }, 410);
  if (!row.approved_at || !row.plant_id) return json(row.expired ? { status: "expired" } : { status: "pending", code: row.code });
  // אושר: מפתח חדש — רק עכשיו, כשהשרת חוזר עם הסוד שלו
  const { randomBytes } = await import("node:crypto");
  const token = `nhs_${randomBytes(24).toString("hex")}`;
  const old = (await sql<{ token_hash: string }>`select token_hash from hash_sync where plant_id = ${row.plant_id}`)[0];
  await sql`
    insert into hash_sync (plant_id, token_hash, mode, computer) values (${row.plant_id}, ${await hashToken(token)}, 'dry', ${String(body.computer ?? "").slice(0, 60)})
    on conflict (plant_id) do update set token_hash = excluded.token_hash, computer = excluded.computer, last_error = ''
  `;
  await sql`update hash_pairings set consumed_at = now() where id = ${row.id}`;
  // המפתח הקודם (אם היה) מפסיק לעבוד גם בזיכרון הזמני
  if (old) await store().set(tKey(old.token_hash), { plant: "" }, 86_400);
  return json({ status: "approved", token });
}

/** כמה קודים שגויים מפעל יכול לנסות לפני שהאישור נעצר לרבע שעה (קוד בן 6 ספרות — אין לנחש אותו) */
export const PAIR_TRIES = 5;
const PAIR_TRIES_S = 15 * 60;
const triesKey = (plantId: string) => `pt:${plantId}`;

export type PairApproval = { ok: true; computer: string } | { ok: false; reason: "tries" | "unknown" };

/**
 * הבעלים הקליד את הקוד שמוצג עכשיו במסך של שרת חשבשבת: הבקשה נקשרת למפעל שלו; המפתח נוצר בפנייה הבאה של השרת.
 * בקשה נפתחת בשרת לפני שידוע לאיזה מפעל הוא שייך, ולכן הקוד הוא ההוכחה היחידה שהמאשר עומד מול השרת: אין רשימה של בקשות
 * ממתינות (היא הציגה לכל מפעל את הקודים של כל המפעלים — #158, RISK-01), אין אישור לפי מזהה, וקודים שגויים נספרים לכל מפעל.
 */
export async function approvePairCode(code: string, plantId: string, userId: string): Promise<PairApproval> {
  const s = store();
  const tries = (await s.get<number>(triesKey(plantId))) ?? 0;
  if (tries >= PAIR_TRIES) return { ok: false, reason: "tries" };
  const sql = await getSql();
  const row = /^\d{6}$/.test(code)
    ? (await sql<{ computer: string }>`
        update hash_pairings set plant_id = ${plantId}, approved_by = ${userId}, approved_at = now()
        where code = ${code} and approved_at is null and plant_id is null and expires_at > now()
        returning computer
      `)[0]
    : undefined;
  if (!row) {
    await s.set(triesKey(plantId), tries + 1, PAIR_TRIES_S);
    return { ok: false, reason: "unknown" };
  }
  return { ok: true, computer: row.computer };
}
