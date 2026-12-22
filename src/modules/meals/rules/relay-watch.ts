/**
 * שומר ה־worker של הוואטסאפ (תקלה 29–30.11.2026: ה־worker נפל ב־29.11 09:56 UTC ואף אחד לא ידע יום שלם —
 * התראת 07:30 יצאה בוואטסאפ, אותו ערוץ שהיה למטה). כללים טהורים, בלי מסד ובלי רשת.
 *
 * • "למטה": relay_seen_at (נכתב בכל GET /api/meals-relay/jobs) ישן מ־RELAY_STALE_MINUTES, או שלא נכתב מעולם.
 * • התראה אחת לכל נפילה: מפתח הנפילה הוא relay_seen_at האחרון שנראה (קבוע לאורך כל הנפילה). חזרה = הודעת "חזר" אחת.
 * • הערוץ: מייל דרך תיבת ה־Gmail של המפעל (sendPlantMail), לנמענים מ־MEALS_ALERT_EMAIL בלבד. אף כתובת לא בקוד.
 * • משימות ישנות בתור לא יוצאות באיחור: מיום קודם — אף פעם; קריאה — אחרי 6 שעות, או כשיש קריאה חדשה יותר לאותו צ׳אט;
 *   שליחה — אחרי SEND_STALE_MINUTES ("נשארו 5 דקות" בשעה 14:00 גרוע מכלום).
 */
import { BOT_LABEL } from "@/modules/meals/rules/automation";
import { waMobile } from "@/lib/mes/rules/wa-sign";

export const RELAY_STALE_MINUTES = 10;
export const STALE_READ_HOURS = 6;
export const SEND_STALE_MINUTES = 60;
/** משימה שנלקחה ולא חזרה תוך הזמן הזה נחשבת תקועה (אותו ערך כמו הלקיחה החוזרת ב־relay.server.ts) */
export const LEASE_MINUTES = 10;

export type RelayState = { stale: boolean; minutes: number | null; key: string };

/** מצב ה־worker ממה שנרשם. key = מפתח הנפילה ("never" כשלא נראה מעולם) */
export function relayState(seenAt: string | null | undefined, now: Date): RelayState {
  const t = seenAt ? Date.parse(seenAt) : NaN;
  if (!Number.isFinite(t)) return { stale: true, minutes: null, key: "never" };
  const minutes = Math.max(0, Math.floor((now.getTime() - t) / 60_000));
  return { stale: minutes >= RELAY_STALE_MINUTES, minutes, key: new Date(t).toISOString() };
}

/** מה לעשות עכשיו: open = מפתח נפילה שעוד לא נסגרה (null — אין) */
export function relayDecision(state: RelayState, open: string | null): "down" | "up" | null {
  if (state.stale && !open) return "down";
  if (!state.stale && open) return "up";
  return null;
}

const EMAIL = /^[^\s@,;<>"']+@[^\s@,;<>"']+\.[^\s@,;<>"']+$/;

/** MEALS_ALERT_EMAIL: כתובות מופרדות בפסיק / נקודה־פסיק / רווח, עד 5. כתובת לא תקינה נזרקת */
export function alertEmails(value: string | undefined = process.env.MEALS_ALERT_EMAIL): string[] {
  const out: string[] = [];
  for (const part of String(value ?? "").split(/[,;\s]+/)) {
    const a = part.trim().toLowerCase();
    if (a && EMAIL.test(a) && !out.includes(a)) out.push(a);
  }
  return out.slice(0, 5);
}

const hm = (iso: string) => new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));

export const relayTexts = {
  downSubject: "בוט הארוחות: ה־worker של הוואטסאפ לא מחובר",
  down: (state: RelayState, plant: string) =>
    [
      BOT_LABEL,
      `❗ ה־worker של הוואטסאפ (ארוחות${plant ? ` · ${plant}` : ""}) לא פנה לשרת ${state.minutes === null ? "מעולם" : `${state.minutes} דקות (מאז ${hm(state.key)})`}.`,
      "בזמן הזה לא נקרא תפריט, לא יוצאות הודעות לקבוצות ולמסעדה, וגם התראות בוואטסאפ לא מגיעות.",
      "מה לעשות: להפעיל מחדש את ה־worker במחשב הבוטים (מופע אחד בלבד), ולוודא שהוא רץ תחת מפקח עם הפעלה מחדש אוטומטית.",
      "המייל הזה נשלח פעם אחת לכל נפילה. כשה־worker יחזור תגיע הודעה אחת נוספת.",
    ].join("\n"),
  upSubject: "בוט הארוחות: ה־worker של הוואטסאפ חזר",
  up: (downKey: string, plant: string, now: Date) =>
    [
      BOT_LABEL,
      `✅ ה־worker של הוואטסאפ (ארוחות${plant ? ` · ${plant}` : ""}) חזר לפנות לשרת${downKey === "never" ? "" : ` (נראה לאחרונה לפני הנפילה ב־${hm(downKey)})`}, ${hm(now.toISOString())}.`,
      "משימות שהתיישנו בזמן הנפילה לא נשלחו באיחור; מה שלא יצא בזמן מופיע ביומן בניהול → ארוחות → אוטומציה.",
    ].join("\n"),
  expired: (group: string) => `${BOT_LABEL}\n❗ ההודעה ל${group} לא יצאה בזמן (ה־worker לא היה מחובר), ולא נשלחה באיחור.`,
};

export type ExpireReason = "past_day" | "stale_read" | "stale_send";

export const expireText: Record<ExpireReason, string> = {
  past_day: "expired: from an earlier day, not sent",
  stale_read: `expired: read older than ${STALE_READ_HOURS} hours`,
  stale_send: `expired: send older than ${SEND_STALE_MINUTES} minutes, not sent late`,
};
export const SUPERSEDED = "expired: superseded by a newer read of the same chat";

// ───────────── שני workers: מחשב הבוטים ועותק ההמתנה ב־GOLD-SERVER (הבעלים 30.11: "תתקין וואטסאפ במחשב GOLD-SERVER") ─────────────

/** עותק ההמתנה לוקח משימות רק כשאין worker ראשי חי ומחובר כבר יותר מזה (הבעלים 16.12.2026: "גיבוי אמיתי", השתלטות אחרי 2 דקות שקט; הראשי פונה כל 20 שניות) */
export const STANDBY_TAKEOVER_MINUTES = 2;
/** worker שלא נראה כל כך הרבה זמן — כבר לא נחשב (לא מוצג, לא מתריעים עליו) */
export const WORKER_FORGET_DAYS = 7;
/** ה־worker של מחשב הבוטים, כשהוא לא אומר מי הוא (גרסה ישנה, בלי WORKER_ID) */
export const DEFAULT_WORKER = "bot-box";

export const WA_STATES = ["connected", "waiting_qr", "connecting", "logged_out", "unknown"] as const;
export type WaState = (typeof WA_STATES)[number];

/** מזהה worker: אותיות קטנות, ספרות ומקף, עד 40. כל דבר אחר — ברירת המחדל */
export const workerIdOf = (v: unknown): string => {
  const s = String(v ?? "").trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{0,39}$/.test(s) ? s : DEFAULT_WORKER;
};
export const waStateOf = (v: unknown): WaState => (WA_STATES.includes(String(v ?? "") as WaState) ? (String(v) as WaState) : "unknown");
/** worker שהוואטסאפ שלו מחובר — או ישן שלא מדווח (unknown) — יכול לקחת משימות ונחשב חי */
export const waUsable = (s: WaState) => s === "connected" || s === "unknown";

/**
 * המפתח של הודעה, משותף לשני ה־workers. wa.py (WhatsApp Web) ו־whatsapp.mjs (מודול ה־host ב־GOLD-SERVER) לא בהכרח מחזירים את אותו מזהה לאותה הודעה:
 * WhatsApp Web כותב "false_<chat>_<id>[_<sender>]", והספרייה ב־GOLD-SERVER רק "<id>". המפתח הוא ה־id עצמו, כדי שהודעה לא תיקלט פעמיים
 */
export function waKey(id: string): string {
  const parts = String(id ?? "").split("_");
  return parts.length >= 3 && (parts[0] === "true" || parts[0] === "false") ? parts[2] : String(id ?? "");
}

export type WorkerRow = { workerId: string; role: "primary" | "standby"; seenAt: string | null; okAt: string | null; waState: WaState; version: string; computer: string };

/** worker חי = פנה בוואטסאפ מחובר בתוך RELAY_STALE_MINUTES. מפתח הנפילה = ok_at האחרון ("never" — לא היה מחובר מעולם) */
export const workerState = (w: Pick<WorkerRow, "okAt">, now: Date): RelayState => relayState(w.okAt, now);

/** האם עותק ההמתנה לוקח עכשיו: רק כשאף worker ראשי אחר לא חי ומחובר ב־STANDBY_TAKEOVER_MINUTES האחרונות */
export function standbyMayTake(me: string, workers: Pick<WorkerRow, "workerId" | "role" | "okAt">[], now: Date): boolean {
  const edge = now.getTime() - STANDBY_TAKEOVER_MINUTES * 60_000;
  return !workers.some((w) => w.workerId !== me && w.role === "primary" && w.okAt && Date.parse(w.okAt) > edge);
}

/** ה־workers שעוד נחשבים: נראו ב־WORKER_FORGET_DAYS האחרונים */
export const activeWorkers = <T extends Pick<WorkerRow, "seenAt">>(workers: T[], now: Date): T[] =>
  workers.filter((w) => w.seenAt && now.getTime() - Date.parse(w.seenAt) < WORKER_FORGET_DAYS * 86_400_000);

/** הודעה על worker אחד שנפל כשאחר עוד עובד: לא דחוף (הארוחות ממשיכות), אבל צריך לדעת */
export const workerTexts = {
  downSubject: (id: string) => `בוט הארוחות: ה־worker ${id} לא מחובר (השני ממשיך)`,
  down: (id: string, role: string, state: RelayState, waState: WaState, plant: string) =>
    [
      BOT_LABEL,
      `⚠️ ה־worker ${id} (${role === "standby" ? "עותק ההמתנה" : "הראשי"}, ארוחות${plant ? ` · ${plant}` : ""}) ${state.minutes === null ? "לא היה מחובר לוואטסאפ מעולם" : `לא מחובר כבר ${state.minutes} דקות (מאז ${hm(state.key)})`}${waState === "waiting_qr" ? " — הוא מחכה לסריקת קוד" : waState === "logged_out" ? " — הקישור לוואטסאפ נותק" : ""}.`,
      "ה־worker השני עדיין עובד, כך שהארוחות ממשיכות. אבל עכשיו אין גיבוי.",
      waState === "waiting_qr" || waState === "logged_out"
        ? "מה לעשות: ניהול → ארוחות → אוטומציה, ולסרוק את הקוד מהטלפון (וואטסאפ → מכשירים מקושרים → קישור מכשיר)."
        : "מה לעשות: לבדוק את המחשב שלו (דלוק, מחובר לרשת, המשימה המתוזמנת רצה).",
      "המייל הזה נשלח פעם אחת לכל נפילה.",
    ].join("\n"),
  upSubject: (id: string) => `בוט הארוחות: ה־worker ${id} חזר`,
  up: (id: string, plant: string, now: Date) => [BOT_LABEL, `✅ ה־worker ${id} (ארוחות${plant ? ` · ${plant}` : ""}) מחובר שוב, ${hm(now.toISOString())}.`].join("\n"),
};

// ───────────── הודעת ניסיון ל־worker מסוים (הבעלים 1.12.2026: "תבצע שליחת הודעת ניסיון לטלפון שלי") ─────────────
// בלי עמודה חדשה: היעד והסוג יושבים ב־idem — `wtest:<worker>:<uuid>`. רק ה־worker הזה לוקח אותה (גם עותק המתנה כשהראשי חי),
// היא לא חוזרת ללקיחה חוזרת (לא נשלחת פעמיים), ופגה אחרי 10 דקות.

export const TEST_PREFIX = "wtest";
export const TEST_EXPIRE_MINUTES = 10;
/** הודעת ניסיון אחת לכל worker בדקה */
export const TEST_RATE_SECONDS = 60;
export const testIdem = (workerId: string, uid: string) => `${TEST_PREFIX}:${workerId}:${uid}`;
export const isTestIdem = (idem: string) => idem.startsWith(`${TEST_PREFIX}:`);
export const testTarget = (idem: string): string | null => (isTestIdem(idem) ? (idem.split(":")[1] ?? null) : null);
export const testExpiredText = `expired: test message older than ${TEST_EXPIRE_MINUTES} minutes, not sent`;

/** נייד ישראלי (05X-XXXXXXX, +972…, 972…, עם רווחים ומקפים) → 972XXXXXXXXX; אחרת null */
export const israeliMobile = waMobile;

/** הטקסט הקבוע של הודעת הניסיון (עברית; זו הודעת וואטסאפ, לא טקסט מסך) */
export const testText = (workerId: string, now: Date) =>
  `הודעת ניסיון מ־GOLD FLOW · ${workerId} · ${new Intl.DateTimeFormat("he-IL", { timeZone: "Asia/Jerusalem", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now)}`;
