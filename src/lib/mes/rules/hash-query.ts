/**
 * דוחות חשבשבת — שאילתא ישירה, קריאה בלבד (בעלים 1.11.2026: "בקשה ספציפית לא בדיקה אוטומטית - בקשה לתעודת משלוח, תגש
 * באותו הרגע למסד הנתונים"; "ממש דף ניהול במערכת - יוכלו לראות אותו אדמיניסטרציה - בעלים - סוכן שטח את שלו").
 *
 * הזרימה: המסך שולח בקשה (סוג + פרמטרים) → השרת קובע את ההיקף (הכל / מספר הסוכן) ומניח אותה בתור → הסוכן ב־MAIN_SERVER
 * (public/hashavshevet/hash-query.ps1) לוקח אותה, מריץ שאילתת SELECT קבועה מראש מול OT2016 ומחזיר שורות גולמיות →
 * כאן הן מעובדות (סטטוס הזמנה מהשרשרת, תנאי חוב, שורות להזמנה חוזרת). GOLD FLOW לא שומר עותק של חשבשבת.
 *
 * מה כאן: סוגי הבקשות ובדיקת הפרמטרים, מי רואה מה (hashScope), קבוצות המסמכים (מספרי DocumentsDef של החברה), כמה הסוכן
 * בשרת מחכה בין פניות (hashAgentWait — בלי Neon בכלל), ועיבוד התשובות. אין כאן גישה למסד או לרשת.
 */
import { hasRole, type ManagerRole } from "./roles";
import { isWorkTime } from "./agent-wait";
import { unitPriceShown } from "@/lib/mes/catalog";
import { DOC_GROUPS, DOC_GROUP_IDS, codeKey, groupOf, type DocGroup } from "./hash-common";
import type { BalanceMove, BalanceReport, HashBalance } from "./hash-balance";
import type { PurchasedItem } from "./material-match";
import type { InvoiceLineRead, PurchaseLine, ReceiptLineRead } from "@/modules/purchasing/rules/status";
import { supplyDate, type HashSupply, type SupplyReport } from "./hash-supply";

/** מסמכים מ־1.1.2020 (בעלים 1.11: "החל מ 2020") */
export const HISTORY_FROM = "2020-01-01";

/**
 * סוגי המסמכים של OT2016 (DocumentsDef.DocumentID — המספרים של החברה, לא טבלת IMOVEIN). נבדק ב־29.10 מול השרת:
 * 4 ת.משלוח, 10 ת.מ. סוכן, 6 הזמנה, 11 הזמנת סוכן, 1 חשבונית מס, 37 חשבונית ריכוז, 3 זיכוי, 5 החזרה, 7 הצעת מחיר.
 */
export { DOC_GROUPS, DOC_GROUP_IDS, codeKey, groupOf, type DocGroup } from "./hash-common";
/** הקבוצות שבדוח "לפי תאריכים" (בעלים 1.11: "כל תעודות משלוח בין תאריכים / חשבוניות / הזמנות") */
export const REPORT_GROUPS: DocGroup[] = ["notes", "invoices", "orders", "returns", "credits"];

/** כל הסוגים שהמסך מציג — הסוכן בשרת לא שולף סוגים אחרים (רכש, ייצור, קבלות) */
export const ALL_DOC_TYPES: number[] = DOC_GROUP_IDS.flatMap((g) => [...DOC_GROUPS[g].ids]);

export const HASH_KINDS = ["search", "customers", "names", "customer", "docs", "doc", "item", "supply", "balance", "ledger", "debts", "agents", "lines", "purchased", "purchasing", "docfull", "itemfull"] as const;
export type HashKind = (typeof HASH_KINDS)[number];

export type HashParams =
  | { kind: "search"; q: string; all: boolean }
  | { kind: "customers"; q: string }
  | { kind: "names" }
  | { kind: "customer"; key: string }
  /** agent: דוח לפי סוכן, לבעלים בלבד (requestScope). מספר הסוכן בחשבשבת */
  | { kind: "docs"; group: DocGroup; from: string; to: string; key: string; agent?: number }
  | { kind: "doc"; id: number }
  | { kind: "item"; key: string }
  /** הוזמן מול סופק: כל שורות ההזמנה של לקוח (hash-supply.ts) */
  | { kind: "supply"; key: string }
  | { kind: "balance"; key: string; account: string }
  | { kind: "ledger"; key: string }
  | { kind: "debts" }
  | { kind: "agents" }
  | { kind: "lines"; ids: number[] }
  /** בקשת חומר עזר (בעלים 3.11): בלי key, מה שהוזמן מספקים בחצי השנה האחרונה; עם key, הרכש האחרון של הפריט. שאר הדוחות כאן הם של לקוחות בלבד */
  | { kind: "purchased"; key: string }
  /** רכש, חלק 1 (בעלים 16.11): שורות הזמנות רכש מ־from (וכל שורה שעוד פתוחה מהשנה האחרונה) ומה שנקלט עליהן. לבעלים ולאדמיניסטרציה */
  | { kind: "purchasing"; from: string }
  /** גילוי לקריאה בלבד (תעודת ייצוא → חשבון יצוא, 22.11): כל העמודות של מסמך אחד. לבעלים בלבד (requestScope) */
  | { kind: "docfull"; id: number }
  /** גילוי לקריאה בלבד (זיכוי לקוח ה, 15.12): כל העמודות של כרטיסי פריט (עד 10 מק״טים) ומבנה טבלת Items. לבעלים בלבד (requestScope) */
  | { kind: "itemfull"; codes: string[] };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** itemfull: at most this many item keys in one request (the agent takes the first 10 too) */
export const ITEMFULL_MAX = 10;
/** בלי תווי בקרה (שורה חדשה, טאב) — פרמטר נכנס לשאילתה כמחרוזת אחת */
const clean = (v: unknown, max: number) =>
  Array.from(String(v ?? ""), (ch) => (ch.charCodeAt(0) < 32 ? " " : ch))
    .join("")
    .trim()
    .slice(0, max);

/** הפרמטרים מהמסך — בדוקים ומנורמלים, או הודעה בעברית */
export function parseHashParams(kind: string, raw: unknown): HashParams {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  switch (kind) {
    case "search": {
      const q = clean(o.q, 60);
      if (q.length < 2) throw new Error("לחיפוש צריך לפחות 2 תווים");
      return { kind, q, all: o.all === true };
    }
    case "customers":
      return { kind, q: clean(o.q, 60) };
    case "names":
      return { kind };
    case "customer":
    case "supply":
    case "ledger": {
      const key = clean(o.key, 20);
      if (!key) throw new Error("חסר מפתח לקוח");
      return { kind, key };
    }
    case "item": {
      const key = clean(o.key, 40);
      if (!key) throw new Error("חסר מק״ט");
      return { kind, key };
    }
    case "balance": {
      const key = clean(o.key, 40);
      if (key.length < 2) throw new Error("חסר מק״ט");
      return { kind, key, account: clean(o.account, 20) };
    }
    case "docs": {
      const group = String(o.group ?? "") as DocGroup;
      if (!DOC_GROUP_IDS.includes(group)) throw new Error("סוג מסמך לא מוכר");
      const from = String(o.from ?? "");
      const to = String(o.to ?? "");
      if (!DATE.test(from) || !DATE.test(to)) throw new Error("תאריכים לא תקינים");
      if (from > to) throw new Error("תאריך ההתחלה אחרי תאריך הסיום");
      const agent = o.agent == null || o.agent === "" ? null : Number(o.agent);
      // 0 בסוכן בשרת הוא "הכל": לא מספר של סוכן
      if (agent !== null && (!Number.isInteger(agent) || agent <= 0)) throw new Error("סוכן לא תקין");
      return { kind, group, from: from < HISTORY_FROM ? HISTORY_FROM : from, to, key: clean(o.key, 20), ...(agent ? { agent } : {}) };
    }
    case "doc":
    case "docfull": {
      const id = Number(o.id);
      if (!Number.isInteger(id) || id <= 0) throw new Error("מסמך לא תקין");
      return { kind, id };
    }
    case "debts":
    case "agents":
      return { kind };
    case "purchased":
      return { kind, key: clean(o.key, 40) };
    case "purchasing": {
      const from = String(o.from ?? "");
      if (!DATE.test(from)) throw new Error("תאריך לא תקין");
      return { kind, from };
    }
    case "itemfull": {
      // "codes", not "keys": in the agent a hashtable's .keys is its own key list
      const raw = Array.isArray(o.codes) ? o.codes : [o.codes];
      const codes = [...new Set(raw.map((k) => clean(k, 20)).filter(Boolean))];
      if (!codes.length) throw new Error("חסר מק״ט");
      if (codes.length > ITEMFULL_MAX) throw new Error(`אפשר לבקש עד ${ITEMFULL_MAX} כרטיסי פריט בבת אחת`);
      return { kind, codes };
    }
    case "lines": {
      const ids = Array.isArray(o.ids) ? [...new Set(o.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0))] : [];
      if (!ids.length) throw new Error("לא סומנו שורות");
      if (ids.length > 40) throw new Error("אפשר לסמן עד 40 שורות להזמנה אחת");
      return { kind, ids };
    }
    default:
      throw new Error("בקשה לא מוכרת");
  }
}

/**
 * "ת. אספקה" של שורה בהזמנת רכש הוא ExpireDate (נבדק 3.11 על הזמנה 14403 אמיתית: 05.11.2026, כמו בהדפסה). DueDate של השורה ושל המסמך הוא תאריך התשלום (05.03.2027), ו־PayDate ריק (1990).
 * תאריך שזהה לתאריך התשלום, או שקודם להזמנה (ברירת מחדל ישנה), לא נחשב: עדיף בלי תאריך מאשר תאריך לא נכון.
 */
function purchaseDue(r: Record<string, unknown>): string | null {
  const expire = ymd(r.expire);
  const date = ymd(r.date);
  if (!expire || expire === ymd(r.lineDue) || (date && expire < date)) return null;
  return expire;
}

/** מי ששואל: מנהל (תפקידים), או עובד שסומן סוכן (members.sales_agent) עם מספר הסוכן שלו בחשבשבת */
export type HashWho = { role: "manager" | "operator"; roles?: ManagerRole[]; salesAgent?: boolean; hashAgentNo?: number | null; trial?: unknown };

/** הדף פתוח לבעלים, לאדמיניסטרציה, למנהל מכירות ולעובד שסומן סוכן */
export function canHash(who: HashWho): boolean {
  if (who.trial) return false;
  return hasRole(who, "admin", "sales") || Boolean(who.salesAgent);
}

/** היקף: הכל (בעלים, אדמיניסטרציה) או מספר הסוכן בחשבשבת — הסינון נכנס לשאילתה עצמה, בשרת */
export type HashScope = { all: true } | { agent: number };

export function hashScope(who: HashWho): HashScope {
  if (!canHash(who)) throw new Error("דוחות חשבשבת לא בתפקיד שלך");
  if (hasRole(who, "admin")) return { all: true };
  const no = Number(who.hashAgentNo);
  if (!Number.isInteger(no) || no <= 0) {
    throw new Error("עוד לא נקבע לך מספר הסוכן בחשבשבת. המנהל קובע אותו במסך העובדים, בכרטיס שלך");
  }
  return { agent: no };
}

/** בקשה שרק מי שרואה הכל שואל (רשימת הסוכנים בחשבשבת) */
export function assertKindInScope(params: HashParams, scope: HashScope) {
  if (params.kind === "agents" && !("all" in scope)) throw new Error("רשימת הסוכנים — לבעלים ולאדמיניסטרציה");
  if (params.kind === "purchased" && !("all" in scope)) throw new Error("הזמנות מספקים — לבעלים ולאדמיניסטרציה");
  if (params.kind === "purchasing" && !("all" in scope)) throw new Error("הזמנות מספקים — לבעלים ולאדמיניסטרציה");
}

/** דוח מכירות לפי סוכן (בעלים 5.11.2026: "תייצר דוח מכירות לסוכן ... תאפשר את זה בהרשאת הבעלים") */
export function canAgentSales(who: HashWho): boolean {
  return !who.trial && hasRole(who, "owner");
}

/**
 * ההיקף שנכנס לשאילתה. דוח של סוכן רץ בדיוק כמו בקשה של הסוכן עצמו: מספרו נכנס ל־$ScopeDoc בסוכן בשרת, ולכן "משלו" הוא אותו כלל
 * (לקוחות שבכרטיסם הוא הסוכן, ומסמכים שהוא רשום עליהם), בלי שאילתה חדשה. כל מי שאינו בעלים נעצר כאן, לפני שמשהו מגיע לחשבשבת.
 */
export function requestScope(params: HashParams, who: HashWho, scope: HashScope): HashScope {
  // docfull מחזיר כל עמודה של המסמך (גם כאלה שהמסך לא מציג): לבעלים בלבד, כמו דוח לפי סוכן
  if (params.kind === "docfull") {
    if (!canAgentSales(who)) throw new Error("שאילתת מסמך מלא — לבעלים בלבד");
    return scope;
  }
  // itemfull מחזיר כל עמודה של כרטיס הפריט: לבעלים בלבד, כמו docfull
  if (params.kind === "itemfull") {
    if (!canAgentSales(who)) throw new Error("שאילתת כרטיס פריט מלא — לבעלים בלבד");
    return scope;
  }
  if (params.kind !== "docs" || params.agent === undefined) return scope;
  if (!canAgentSales(who)) throw new Error("דוח לפי סוכן — לבעלים בלבד");
  return { agent: params.agent };
}

export type AgentTies = { onDoc: number; fromCard: number; other: number };

/**
 * למה מסמך בדוח של הסוכן: הוא רשום על המסמך (Stock.Agent), המסמך בלי סוכן והלקוח שלו בכרטיס (Accounts.Agent), או שעל המסמך סוכן אחר והלקוח של הסוכן הזה בכרטיס:
 * מסמך כזה מופיע גם בדוח של הסוכן השני, ולכן אומרים כמה יש (נבדק 5.11 על חשבשבת: כמעט תמיד השניים זהים).
 */
export function agentTies(docs: Pick<HashDoc, "agent">[], no: number): AgentTies {
  const ties = { onDoc: 0, fromCard: 0, other: 0 };
  for (const d of docs) ties[d.agent === no ? "onDoc" : d.agent ? "other" : "fromCard"] += 1;
  return ties;
}

export function agentTiesText(t: AgentTies): string {
  return [t.onDoc ? `על המסמך ${t.onDoc}` : "", t.fromCard ? `מכרטיס הלקוח ${t.fromCard}` : "", t.other ? `על המסמך סוכן אחר ${t.other}` : ""].filter(Boolean).join(" · ");
}

/**
 * כמה שניות הסוכן בשרת מחכה עד הפנייה הבאה. בלי Neon: ההחלטה לפי "מישהו פתח את הדף" שנשמר בזיכרון הזמני של Vercel.
 *   • מישהו פתח את הדף / שאל בשתי הדקות האחרונות — שנייה (התשובה תוך 2–4 שניות)
 *   • בכל זמן אחר — 90 שניות, ובהן הוא מאזין לפעמון ב־ntfy: בקשה או תעודה מצלצלות, והוא פונה מיד (hash-wake.server.ts). 90 הן רק הגיבוי כשצלצול אבד
 *     (בעלים 4.11: "כן" לסוכן הזה בפעמון, אחרי ששמע שכשהפעמון נכשל דוח יכול לחכות עד 90 שניות במקום 15). הפעמון לא נפתח: הסוכן שואל בעצמו כל 15 שניות, לא כל 90.
 *   • ntfy סירב לצלצול של האתר או לא ענה (noBell): 15 שניות, לחלון של BELL_REFUSED_SECONDS. אף אחד לא יכול לצלצל לו עכשיו, גם אם הוא שומע את הפעמון מצוין
 * חייב להישאר מתחת לחיי הבקשה בתור (HASH_QUEUE_LIFE_S): בקשה שהצלצול שלה אבד עדיין שם בפנייה הרגילה.
 */
export const HASH_WAIT = { awake: 1, work: 90, idle: 90, noBell: 15 } as const;

/**
 * ער כל יום העבודה (הבעלים 14.12.2026: "למה הוא ישן בכלל אם הוא נדרש למשך יום העבודה"): בשעות העבודה הפנייה "next" של הסוכן לא חוזרת
 * מיד כשאין בקשה, אלא מחכה באתר עד HASH_HOLD_S שניות ובודקת את התור כל HASH_HOLD_LOOK_MS. בקשה שנכנסת באמצע יוצאת לסוכן תוך שנייה,
 * והסוכן פונה שוב אחרי שנייה (HASH_WAIT.awake). כך אין תלות בפעמון ב־ntfy ביום, ויש פנייה אחת לאתר בכ־26 שניות במקום אחת בשנייה.
 * בלי שינוי בסוכן: הוא כבר מחכה לתשובה עד 60 שניות (Call ‑TimeoutSec 60). מחוץ לשעות העבודה — כמו קודם (90 שניות והפעמון).
 */
export const HASH_HOLD_S = 25;
export const HASH_HOLD_LOOK_MS = 1000;
export function hashHoldMs(now: Date): number {
  return isWorkTime(now) ? HASH_HOLD_S * 1000 : 0;
}
export const AWAKE_SECONDS = 120;
/** אחרי שפרסום ל־ntfy נכשל: כמה שניות לא מפרסמים שוב. ניסיון אחד בסוף החלון בודק אם חזר. 429 חוזרים הם מה שחסם את הכתובת של המפעל ב־4.11 */
export const BELL_REFUSED_SECONDS = 600;
/** בקשה שלא נלקחה תוך שתי דקות יוצאת מהתור */
export const HASH_QUEUE_LIFE_S = 120;
/** צלצול בלי תשובה אחרי כל כך הרבה שניות נחשב אבוד. עד אז הוא בדרך, וצלצול נוסף רק יעיר פעם נוספת (דף שנפתח עם כמה בקשות יחד) */
export const RING_AGAIN_SECONDS = 5;

/**
 * לצלצל לסוכן בגלל בקשה אמיתית או תעודה? (דף פתוח לא שואל כאן: צלצול אחד לחלון, markAwake.)
 * הסוכן לא פנה מאז הצלצול האחרון: הצלצול אבד, ומצלצלים שוב. אחרת — הוא ישן אם החלון "ער" נסגר; החלון פתוח והוא פנה אחרי הצלצול — הוא פונה כל שנייה, וצלצול רק יבזבז.
 */
export function shouldRing(now: number, awakeAt: number | null, rangAt: number | null, seenAt: number | null): boolean {
  if (rangAt != null && (seenAt == null || seenAt < rangAt)) return now - rangAt >= RING_AGAIN_SECONDS * 1000;
  return awakeAt == null || now - awakeAt >= AWAKE_SECONDS * 1000;
}

export function hashAgentWait(now: Date, awakeAt: number | null): number {
  if (awakeAt != null && now.getTime() - awakeAt < AWAKE_SECONDS * 1000) return HASH_WAIT.awake;
  return isWorkTime(now) ? HASH_WAIT.work : HASH_WAIT.idle;
}

/** מספר הסוכן של ההיקף כמו שהוא נכנס לבקשה בתור: 0 = הכל */
export function scopeAgent(scope: HashScope): number {
  return "all" in scope ? 0 : scope.agent;
}

/**
 * תשובות שנשמרות לזמן קצר (הבעלים 13.12.2026: "לבצע קריאה מהירה הרבה יותר, כרגע לוקח המון זמן"): אותו דוח, באותו היקף, נפתח שוב
 * בלי לחכות לחשבשבת, והמסך אומר מאיזו שעה הנתונים ונותן לרענן. בזיכרון הזמני של Vercel בלבד, לא ב־Neon.
 * בלי: רשימת השמות והרכש (קריאות מערכת שיש להן שמירה משלהן), שורות להזמנה חוזרת, הבקשה לחומר עזר, וגילוי המסמך המלא.
 */
export const HASH_CACHE_S = 600;
const CACHED_KINDS: ReadonlySet<HashKind> = new Set<HashKind>(["search", "customers", "customer", "docs", "doc", "item", "supply", "balance", "ledger", "debts", "agents"]);
export function hashCacheable(params: HashParams): boolean {
  return CACHED_KINDS.has(params.kind);
}

/**
 * שורת המדידה לכל תשובה של הסוכן (שלב 1 בתוכנית המהירות): כמה זמן הבקשה חיכתה עד שהסוכן לקח אותה ושלח (wait), כמה זמן רץ ה־SQL
 * בשרת (sql, כמו שהסוכן מדווח), וכמה בסך הכל מאז שנשאלה. ב־Vercel מחפשים "hash-timing".
 */
export function hashTimingLine(o: { kind: HashKind; agent: number | null; askedAt: number; now: number; sqlMs: number | null; ok: boolean; system: boolean }): string {
  const total = Math.max(0, Math.round(o.now - o.askedAt));
  const sql = o.sqlMs != null && Number.isFinite(o.sqlMs) ? Math.max(0, Math.round(o.sqlMs)) : null;
  return JSON.stringify({ t: "hash-timing", kind: o.kind, agent: o.agent, ok: o.ok, system: o.system, totalMs: total, sqlMs: sql, waitMs: sql == null ? null : Math.max(0, total - sql) });
}

/** "מחובר": הסוכן בשרת פנה לאחרונה בתוך פעמיים ההמתנה הארוכה */
export function hashAgentOnline(now: Date, seenAt: number | null): boolean {
  return seenAt != null && now.getTime() - seenAt < (HASH_WAIT.idle * 2 + 15) * 1000;
}

// ───────────── התשובות (שורות כמו שהסוכן בשרת מחזיר אותן — השמות כבר בשאילתה) ─────────────

export type HashDoc = {
  id: number;
  type: number;
  typeName: string;
  number: number;
  date: string;
  due: string | null;
  accountKey: string;
  accountName: string;
  /** הזמנת לקוח (Stock.ExtraText1, "הזמנת לקוח:" במפעל) */
  customerPo: string;
  reference: number | null;
  /** הסימן של מטבע המסמך (Stock.Currency, ראו currencySign) */
  currency: string;
  /** כולל מע״מ (Stock.TFtal — השמות בחשבשבת מטעים) */
  total: number;
  /** לפני מע״מ (Stock.TFtalVat; במסמך בלי מע״מ הסכום ב־Stock.TFtalVatFree, ו־TFtalVat הוא 0) */
  net: number;
  agent: number;
  cancelled: boolean;
  remarks: string;
};

export type HashLine = {
  id: number;
  docId: number;
  line: number;
  itemKey: string;
  itemName: string;
  qty: number;
  price: number;
  total: number;
  /** הסימן של מטבע השורה (StockMoves.CurrencyCode). בלי קוד — כמו המסמך (lineCurrency) */
  currency?: string;
  details: string;
  /** מפתח חליפי — המבלט */
  alterNum: string;
  baseId: number;
  due: string | null;
  /** כמה סופק מהשורה (שורות בתעודות / חשבוניות שהבסיס שלהן השורה הזו) */
  supplied?: number;
  /** כמה חויב (שורות בחשבוניות, ישירות או דרך תעודה) */
  invoiced?: number;
  /** יתרה שנסגרה ידנית בחשבשבת (StockMoves.CancelBalQuant) */
  closedQty?: number;
};

export type HashAccount = {
  key: string;
  name: string;
  city: string;
  phone: string;
  taxId: string;
  agent: number;
  agentName: string;
  /** כמה הלקוח חייב, במטבע שלו (currency) */
  balance: number;
  /** המטבע של החוב: לקוח דולרי — דולר (debtCurrency) */
  currency: string;
  /** לקוח במטבע חוץ: היתרה בספרים, בשקלים לפי השער ביום כל מסמך */
  bookBalance?: number;
  terms: string;
  lastDate: string | null;
  email?: string;
  address?: string;
};

/**
 * מטבע. בעלים 1.11.2026: מסמך יצוא מוצג במטבע שלו. הקודים — טבלת Currencies של OT2016 (נקראה 1.11): השקל הוא ש"ח, ו־לש הוא
 * לירה שטרלינג. קוד בלי סימן כאן מוצג כמו שהוא, ולא נחשב לשקלים. סוכן בשרת שעוד לא שולח קוד — שקלים.
 */
export const SHEKEL = "₪";
const CURRENCY_SIGN: Record<string, string> = { 'ש"ח': SHEKEL, "ש״ח": SHEKEL, $: "$", אירו: "€", "1": "€", לש: "£", "2": "C$" };

export function currencySign(code: unknown): string {
  const c = String(code ?? "").trim();
  return c ? (CURRENCY_SIGN[c] ?? c) : SHEKEL;
}

/**
 * שורה בלי קוד משלה — במטבע המסמך. שורה בקוד שקל במסמך במטבע חוץ היא במטבע המסמך (בעלים 1.11, על 37 מסמכי דולר עם שורות ש"ח
 * בשער 1: "הכל בדולר"). מטבע חוץ אחר, ודולר במסמך בשקלים, נשארים כמו שרשום בחשבשבת.
 */
export function lineCurrency(l: Pick<HashLine, "currency">, doc: Pick<HashDoc, "currency">): string {
  return !l.currency || l.currency === SHEKEL ? doc.currency : l.currency;
}

/**
 * המטבע של החוב (בעלים 2.11: "CUSTR מוגדר כלקוח דולרי"). הכרטסת בחשבשבת בשקלים (JurnalTransMoves.SuF לפי השער ביום המסמך: חשבונית 10301 היא ‎$10,465 ו־31,395 בכרטסת),
 * והסכום במטבע הלקוח ב־SuFDlr. לקוח שמטבע ההתאמה או מטבע המסמכים בכרטיס שלו זר, ויש לו תנועות במטבע: במטבע שלו. בלי תנועות כאלה, או סוכן בשרת שעוד לא שולח: שקלים.
 */
export function debtCurrency(matchCurr: unknown, docCurr: unknown, curMoves: unknown): string {
  if (!(Number(curMoves) > 0)) return SHEKEL;
  const sign = currencySign(matchCurr);
  return sign !== SHEKEL ? sign : currencySign(docCurr);
}

/** סכום: בשקלים מספר שלם, כמו תמיד; במטבע חוץ עם האגורות, כשיש (הסכומים שם קטנים: ‎$ 1,297.50) */
export function moneyText(n: number, currency = SHEKEL): string {
  const digits = currency === SHEKEL || Number.isInteger(n) ? 0 : 2;
  const shown = currency === SHEKEL ? Math.round(n) : n;
  return `${currency} ${new Intl.NumberFormat("he-IL", { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(shown)}`;
}

/** מחיר ליחידה: 3 ספרות מעוגל בתצוגה, בכל מטבע (unitPriceShown); הערך מחשבשבת נשאר מלא */
export function priceText(n: number, currency: string): string {
  return `${currency} ${unitPriceShown(n)}`;
}

/** עמודת "מחיר" בטבלה: בשקלים מספר בלבד, כמו תמיד; מטבע חוץ אומר את עצמו */
export function priceCell(n: number, currency: string): string {
  return currency === SHEKEL ? unitPriceShown(n) : priceText(n, currency);
}

export type MoneySum = { currency: string; net: number; total: number };

/** לא מחברים דולרים לשקלים: סכום לכל מטבע, השקלים קודם */
export function sumByCurrency(docs: Pick<HashDoc, "currency" | "net" | "total">[]): MoneySum[] {
  const by = new Map<string, MoneySum>();
  for (const d of docs) {
    const s = by.get(d.currency) ?? { currency: d.currency, net: 0, total: 0 };
    by.set(d.currency, { currency: d.currency, net: round(s.net + d.net), total: round(s.total + d.total) });
  }
  return [...by.values()].sort((a, b) => Number(b.currency === SHEKEL) - Number(a.currency === SHEKEL));
}

/** "₪ 1,100 · $ 2,050". בלי מסמכים — ₪ 0 */
export function sumsText(sums: MoneySum[], field: "net" | "total"): string {
  return sums.length ? sums.map((s) => moneyText(s[field], s.currency)).join(" · ") : moneyText(0);
}

export function cleanDoc(r: Record<string, unknown>): HashDoc {
  const currency = currencySign(r.currency);
  return {
    id: Number(r.id),
    type: Number(r.type),
    typeName: String(r.typeName ?? ""),
    number: Number(r.number) || 0,
    date: ymd(r.date) ?? "",
    due: ymd(r.due),
    accountKey: String(r.accountKey ?? "").trim(),
    accountName: String(r.accountName ?? "").trim(),
    customerPo: String(r.customerPo ?? "").trim(),
    reference: r.reference == null || Number(r.reference) === 0 ? null : Number(r.reference),
    currency,
    total: money(r.total),
    // לקוח בשקלים בלי מע״מ: הסכום ב־TFtalVatFree (בעלים 1.11). מסמך עם מע״מ נשאר על TFtalVat
    net: currency === SHEKEL ? money(r.net) || money(r.vatFree) : money(money(r.net) + money(r.vatFree)),
    agent: Number(r.agent) || 0,
    cancelled: Number(r.cancelled) === 1 || r.cancelled === true,
    remarks: String(r.remarks ?? "").trim(),
  };
}

export function cleanLine(r: Record<string, unknown>): HashLine {
  return {
    id: Number(r.id),
    docId: Number(r.docId),
    line: Number(r.line) || 0,
    itemKey: String(r.itemKey ?? "").trim(),
    itemName: String(r.itemName ?? "").trim(),
    qty: Number(r.qty) || 0,
    price: Number(r.price) || 0,
    total: money(r.total),
    currency: String(r.currency ?? "").trim() ? currencySign(r.currency) : undefined,
    details: String(r.details ?? "").trim(),
    alterNum: String(r.alterNum ?? "").trim(),
    baseId: Number(r.baseId) || 0,
    due: ymd(r.due),
    supplied: r.supplied == null ? undefined : Number(r.supplied) || 0,
    invoiced: r.invoiced == null ? undefined : Number(r.invoiced) || 0,
    closedQty: r.closedQty == null ? undefined : Number(r.closedQty) || 0,
  };
}

export function cleanAccount(r: Record<string, unknown>): HashAccount {
  return {
    key: String(r.key ?? "").trim(),
    name: String(r.name ?? "").trim(),
    city: String(r.city ?? "").trim(),
    phone: String(r.phone ?? "").trim(),
    taxId: String(r.taxId ?? "").trim(),
    agent: Number(r.agent) || 0,
    agentName: String(r.agentName ?? "").trim(),
    // בחשבשבת Accounts.Balance = זכות פחות חובה (נבדק 1.11 מול OT2016). כאן — כמה הלקוח חייב: חיובי = חייב
    ...accountBalance(r),
    terms: String(r.terms ?? "").trim(),
    lastDate: ymd(r.lastDate),
    email: r.email == null ? undefined : String(r.email).trim(),
    address: r.address == null ? undefined : String(r.address).trim(),
  };
}

function accountBalance(r: Record<string, unknown>): Pick<HashAccount, "balance" | "currency" | "bookBalance"> {
  const currency = debtCurrency(r.matchCurr, r.docCurr, r.curMoves);
  return currency === SHEKEL ? { balance: owes(r.balance), currency } : { balance: owes(r.balanceCur), currency, bookBalance: owes(r.balance) };
}

/** כמה הלקוח חייב לפי Accounts.Balance של חשבשבת (שם: זכות פחות חובה — לקוח שחייב שלילי) */
export function owes(balance: unknown): number {
  const n = money(balance);
  return n === 0 ? 0 : -n;
}

function money(v: unknown): number {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0;
}

function ymd(v: unknown): string | null {
  const s = String(v ?? "");
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  if (!m || m[1]! < "1990-01-01") return null;
  return m[1]!;
}

// ───────────── סטטוס הזמנה מהשרשרת ─────────────

export type LineStatus = "open" | "partial" | "supplied" | "closed";
export const LINE_STATUS_LABEL: Record<LineStatus, string> = { open: "פתוחה", partial: "סופקה חלקית", supplied: "סופקה", closed: "נסגרה" };

/** שורת הזמנה: פתוחה / סופקה חלקית / סופקה / נסגרה (היתרה נסגרה בחשבשבת בלי אספקה מלאה) */
export function lineStatus(l: Pick<HashLine, "qty" | "supplied" | "closedQty">): LineStatus {
  const supplied = l.supplied ?? 0;
  if (l.qty > 0 && supplied >= l.qty) return "supplied";
  if (l.qty > 0 && supplied + (l.closedQty ?? 0) >= l.qty) return "closed";
  return supplied > 0 ? "partial" : "open";
}

/** הזמנה שלמה: "סופקה" רק כשכל השורות סופקו או נסגרו; "פתוחה" כששום דבר לא סופק */
export function orderStatus(lines: Pick<HashLine, "qty" | "supplied" | "closedQty">[]): LineStatus {
  if (!lines.length) return "open";
  const each = lines.map(lineStatus);
  if (each.every((s) => s === "supplied")) return "supplied";
  if (each.every((s) => s === "supplied" || s === "closed")) return "closed";
  if (each.some((s) => s !== "open")) return "partial";
  return "open";
}

/** תעודת משלוח: חויבה כשיש חשבונית על שורותיה */
export function noteInvoiced(lines: Pick<HashLine, "qty" | "invoiced">[]): "invoiced" | "partial" | "none" {
  const inv = lines.reduce((s, l) => s + (l.invoiced ?? 0), 0);
  const qty = lines.reduce((s, l) => s + l.qty, 0);
  if (inv <= 0) return "none";
  return inv >= qty ? "invoiced" : "partial";
}

// ───────────── פריטים של לקוח ─────────────

export type HashItemSummary = {
  itemKey: string;
  itemName: string;
  alterNum: string;
  orders: number;
  qtyYear: number;
  lastPrice: number;
  lastCurrency: string;
  lastDate: string;
  lastDocNumber: number;
  /** השורה האחרונה — להזמנה חוזרת */
  lastLineId: number;
  lastQty: number;
};

/** מה הלקוח קונה: לכל מק״ט — כמה הזמנות, כמות השנה, המחיר והכמות בהזמנה האחרונה */
export function itemsOf(docs: HashDoc[], lines: HashLine[], year: number): HashItemSummary[] {
  const docOf = new Map(docs.map((d) => [d.id, d]));
  const by = new Map<string, HashItemSummary>();
  for (const l of lines) {
    const d = docOf.get(l.docId);
    if (!d || groupOf(d.type) !== "orders" || d.cancelled || !l.itemKey) continue;
    const cur = by.get(l.itemKey);
    const thisYear = d.date.startsWith(String(year)) ? l.qty : 0;
    if (!cur) {
      by.set(l.itemKey, { itemKey: l.itemKey, itemName: l.itemName, alterNum: l.alterNum, orders: 1, qtyYear: thisYear, lastPrice: l.price, lastCurrency: lineCurrency(l, d), lastDate: d.date, lastDocNumber: d.number, lastLineId: l.id, lastQty: l.qty });
      continue;
    }
    cur.orders += 1;
    cur.qtyYear += thisYear;
    if (d.date > cur.lastDate || (d.date === cur.lastDate && l.id > cur.lastLineId)) {
      Object.assign(cur, { itemName: l.itemName || cur.itemName, alterNum: l.alterNum || cur.alterNum, lastPrice: l.price, lastCurrency: lineCurrency(l, d), lastDate: d.date, lastDocNumber: d.number, lastLineId: l.id, lastQty: l.qty });
    }
  }
  return [...by.values()].sort((a, b) => b.lastDate.localeCompare(a.lastDate) || a.itemKey.localeCompare(b.itemKey));
}

// ───────────── חוב ─────────────

/** תנועה בכרטסת (JurnalTransMoves + JurnalTrans) */
export type LedgerMove = {
  date: string;
  due: string | null;
  details: string;
  ref: string;
  docType: number;
  dc: number;
  /** במטבע של הלקוח */
  amount: number;
  /** לקוח במטבע חוץ: הסכום בספרים, בשקלים. תנועה בלי סכום במטבע (הפרשי שער): amount 0, ורק זה */
  shekel?: number;
  matched: boolean;
};

/**
 * חובה בחשבשבת = JurnalTransMoves.DebitCredit 1 (זכות = 0). נבדק 1.11.2026 מול OT2016 (hash-query.ps1 -test all):
 * Accounts.Balance = סכום תנועות 0 פחות סכום תנועות 1 בדיוק (לקוח 10434: ‎-60,298.8 בשניהם), ואצל לקוחות שחייבים
 * החובות הפתוחות (שלא הותאמו) הן בצד 1 ובדיוק בגובה היתרה (10122: יתרה ‎-3,363, פתוח בצד 1: 3,363).
 */
export const DEBIT_DC = 1 as const;

export type OpenItem = { date: string; due: string | null; details: string; ref: string; amount: number; overdueDays: number };

/** חשבוניות פתוחות: תנועות חובה שלא הותאמו בחשבשבת, עם ימי פיגור מתאריך הפירעון */
export function openItems(moves: LedgerMove[], debit: 0 | 1, today: string): OpenItem[] {
  const t = Date.parse(`${today}T00:00:00Z`);
  return moves
    .filter((m) => m.dc === debit && !m.matched && m.amount > 0)
    .map((m) => {
      const due = m.due ?? m.date;
      const days = Math.floor((t - Date.parse(`${due}T00:00:00Z`)) / 86_400_000);
      return { date: m.date, due: m.due, details: m.details, ref: m.ref, amount: m.amount, overdueDays: days > 0 ? days : 0 };
    })
    .sort((a, b) => (a.due ?? a.date).localeCompare(b.due ?? b.date));
}

/** הכרטסת עם יתרה מצטברת (מהיתרה לפני 2020) */
export function ledgerRows(moves: LedgerMove[], debit: 0 | 1, opening: number) {
  let run = opening;
  return moves.map((m) => {
    const signed = m.dc === debit ? m.amount : -m.amount;
    run = Math.round((run + signed) * 100) / 100;
    return { ...m, debit: m.dc === debit ? m.amount : 0, credit: m.dc === debit ? 0 : m.amount, balance: run };
  });
}

// ───────────── הזמנה חוזרת ─────────────

/** שורה מחשבשבת → שורה במסך פתיחת ההזמנה (כמות ומחיר מההזמנה הקודמת — בעלים 1.11: "ההזמנה הקודמת - ניתן לעריכה") */
export type RepeatLine = { itemCode: string; description: string; qty: string; unitPrice: string; currency: string; details: string; src: string; known: boolean };

export function repeatLines(lines: (HashLine & { docNumber: number; docDate: string; docCurrency?: string })[], knownCodes: Set<string>): RepeatLine[] {
  return [...lines]
    .sort((a, b) => a.docDate.localeCompare(b.docDate) || a.docId - b.docId || a.line - b.line)
    .map((l) => {
      const known = knownCodes.has(codeKey(l.itemKey));
      const when = l.docDate ? `${l.docDate.slice(8, 10)}.${l.docDate.slice(5, 7)}.${l.docDate.slice(2, 4)}` : "";
      const currency = lineCurrency(l, { currency: l.docCurrency ?? SHEKEL });
      return {
        itemCode: l.itemKey,
        description: l.itemName,
        qty: l.qty > 0 ? String(l.qty) : "",
        unitPrice: l.price > 0 ? String(l.price) : "",
        currency,
        details: l.details,
        src: `מחשבשבת: הזמנה ${l.docNumber}${when ? ` · ${when}` : ""}${currency === SHEKEL ? "" : ` · מחיר ב־${currency}`}${known ? "" : " · פריט חדש ב־GOLD FLOW"}`,
        known,
      };
    });
}

/** כל השורות של הזמנה חוזרת — של לקוח אחד (הזמנה היא תמיד של לקוח אחד) */
export function oneAccount(keys: string[]): string {
  const set = [...new Set(keys.filter(Boolean))];
  if (set.length !== 1) throw new Error("הזמנה חוזרת היא של לקוח אחד: סמנו שורות של אותו לקוח");
  return set[0]!;
}

// ───────────── עיבוד תשובה לפי סוג הבקשה ─────────────

export type Tone = "open" | "partial" | "done" | "muted";
/** מצב של מסמך ברשימה: הזמנה — מהשרשרת; תעודה — חויבה / טרם חויבה */
export type DocState = { label: string; tone: Tone };

export type DocWithState = HashDoc & { state: DocState | null; firstItem: string; qty: number };
/** כמה הסוכן מחזיר בדוח לפי תאריכים (public/hashavshevet/hash-query.ps1). הגיע לכאן — ייתכן שלא הכל הגיע, וגם מצב של הזמנה בלי שורות לא ידוע */
export const DOCS_REPORT_CAP = { docs: 1500, lines: 6000 };
/** הזמנה שעוד לא סופקה במלואה */
export const isOpenDoc = (d: { state: DocState | null }) => d.state?.tone === "open" || d.state?.tone === "partial";

/** שורה כמו שחשבשבת החזירה אותה: ערכים פשוטים בלבד (תאריך כטקסט), כדי שתעבור סידרה בין השרת למסך */
export type RawRow = Record<string, string | number | boolean | null>;
const rawRow = (r: Record<string, unknown>): RawRow =>
  Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "number" || typeof v === "boolean" || v === null ? v : v === undefined ? null : String(v).slice(0, 500)]));

export type HashAnswers = {
  search: { accounts: HashAccount[]; docs: DocWithState[]; items: { itemKey: string; itemName: string; alterNum: string; orders: number; lastDate: string | null }[] };
  customers: { accounts: HashAccount[] };
  names: { accounts: { key: string; name: string; city: string; last: string | null }[] };
  customer: { account: HashAccount | null; full: boolean; docs: DocWithState[]; items: HashItemSummary[]; openOrders: number };
  docs: { group: DocGroup; docs: DocWithState[]; sums: MoneySum[]; qty: number; capped: boolean };
  doc: { doc: (HashDoc & { address: string; city: string; phone: string; details: string; weight: string; state: DocState | null }) | null; lines: (HashLine & { state: DocState | null })[]; parents: HashDoc[]; children: HashDoc[] };
  item: { itemKey: string; itemName: string; rows: { line: HashLine; doc: HashDoc; state: DocState }[]; ordered: number; supplied: number };
  /** hash: מה שחזר מחשבשבת. report: אחרי שהשרת הוסיף את הייצור והתעודות מ־GOLD FLOW (hash-balance.server.ts). למסך מגיע רק report */
  balance: { hash?: HashBalance; report?: BalanceReport };
  /** כמו balance: למסך מגיע רק report, אחרי שהשרת הוסיף את הפקעות והתעודות מ־GOLD FLOW (hash-supply.server.ts) */
  supply: { hash?: HashSupply; report?: SupplyReport };
  ledger: {
    account: HashAccount | null;
    opening: number;
    rows: ReturnType<typeof ledgerRows>;
    open: OpenItem[];
    overdue: number;
    /** לקוח במטבע חוץ: תנועות חובה פתוחות בלי סכום במטבע (הפרשי שער). לא נכנסות לחוב שלו, בשקלים */
    shekelOnlyOpen: number;
  };
  debts: { rows: { key: string; name: string; agentName: string; terms: string; currency: string; balance: number; overdue: number; oldestDays: number }[] };
  agents: { agents: { no: number; name: string; active: boolean }[] };
  purchased: { items: PurchasedItem[] };
  purchasing: { lines: PurchaseLine[]; receipts: ReceiptLineRead[]; invoices: InvoiceLineRead[] };
  /** כל עמודות המסמך כמו שחשבשבת מחזירה אותן (עמודות לא ידועות לא נזרקות), ומה שנכשל ב־errors */
  docfull: { header: RawRow | null; lines: RawRow[]; definitions: RawRow[]; exportAddress: RawRow[]; columns: { tbl: string; col: string; typ: string; len: number | null }[]; errors: string[] };
  /** כל עמודות כרטיסי הפריט, מבנה טבלת Items, ספירת ברקוד ריק / NULL, ומה שנכשל ב־errors */
  itemfull: { items: RawRow[]; columns: { col: string; typ: string; len: number | null; nullable: boolean; def: string | null }[]; barcode: { total: number; nulls: number; empties: number } | null; errors: string[] };
  lines: { lines: (HashLine & { docNumber: number; docDate: string; docCurrency: string; accountKey: string; accountName: string })[] };
};

const STATE_TONE: Record<LineStatus, Tone> = { open: "open", partial: "partial", supplied: "done", closed: "muted" };

function rowsOf(raw: unknown, key: string): Record<string, unknown>[] {
  const v = raw && typeof raw === "object" ? (raw as Record<string, unknown>)[key] : null;
  if (Array.isArray(v)) return v.filter((x) => x && typeof x === "object") as Record<string, unknown>[];
  return v && typeof v === "object" ? [v as Record<string, unknown>] : [];
}

/** מצב לכל מסמך מתוך השורות שלו (שורות שלא הגיעו — בלי מצב) */
export function docStates(docs: HashDoc[], lines: HashLine[]): DocWithState[] {
  const by = new Map<number, HashLine[]>();
  for (const l of lines) by.set(l.docId, [...(by.get(l.docId) ?? []), l]);
  return docs.map((d) => {
    const ls = by.get(d.id) ?? [];
    const g = groupOf(d.type);
    let state: DocState | null = null;
    if (d.cancelled) state = { label: "מבוטל", tone: "muted" };
    else if (g === "orders" && ls.length) {
      const st = orderStatus(ls);
      state = { label: LINE_STATUS_LABEL[st], tone: STATE_TONE[st] };
    } else if (g === "notes" && ls.length && ls.some((l) => l.invoiced != null)) {
      const inv = noteInvoiced(ls);
      state = inv === "invoiced" ? { label: "חויבה", tone: "muted" } : inv === "partial" ? { label: "חויבה חלקית", tone: "partial" } : { label: "טרם חויבה", tone: "open" };
    }
    return { ...d, state, firstItem: ls[0]?.itemKey ?? "", qty: ls.reduce((s, l) => s + l.qty, 0) };
  });
}

/** כמו $SupplyDocs ו־$SupplyLines בסוכן בשרת: הגיע לתקרה — המסך אומר שאולי לא הכל */
const SUPPLY_CAP = { docs: 1500, lines: 8000 };

/** שורות בתעודות, בחשבוניות ובהחזרות, כמו שהסוכן מחזיר אותן */
function moves(raw: unknown, key: string): BalanceMove[] {
  return rowsOf(raw, key).map((r) => ({
    id: Number(r.id),
    baseId: Number(r.baseId) || 0,
    docId: Number(r.docId),
    itemKey: String(r.itemKey ?? "").trim(),
    qty: Number(r.qty) || 0,
    type: Number(r.type),
    typeName: String(r.typeName ?? "").trim(),
    number: Number(r.number) || 0,
    date: ymd(r.date) ?? "",
    cancelled: Number(r.cancelled) === 1 || r.cancelled === true,
    customerPo: String(r.customerPo ?? "").trim(),
    reference: r.reference == null || Number(r.reference) === 0 ? null : Number(r.reference),
    accountKey: String(r.accountKey ?? "").trim(),
    accountName: String(r.accountName ?? "").trim(),
  }));
}

/** שורת ת.מ. רכש / חשבונית רכש כמו שהסוכן מחזיר (רכש, חלקים 5–6) */
function moveRead(r: Record<string, unknown>): ReceiptLineRead {
  const out: ReceiptLineRead = {
    lineId: Number(r.lineId) || 0,
    docId: Number(r.docId) || 0,
    number: Number(r.number) || 0,
    date: ymd(r.date),
    accountKey: String(r.accountKey ?? "").trim(),
    baseId: Number(r.baseId) || 0,
    itemKey: String(r.itemKey ?? "").trim(),
    qty: Number(r.qty) || 0,
  };
  if (r.line !== undefined) out.line = Number(r.line) || 0;
  if (r.itemName !== undefined) out.itemName = String(r.itemName ?? "").trim();
  if (r.price !== undefined) out.price = Number(r.price) || 0;
  if (r.currency !== undefined) out.currency = String(r.currency ?? "").trim();
  return out;
}

export function shapeHashAnswer(params: HashParams, raw: unknown, today: string): HashAnswers[HashKind] {
  const docs = () => rowsOf(raw, "docs").map(cleanDoc);
  const lines = () => rowsOf(raw, "lines").map(cleanLine);
  const accounts = () => rowsOf(raw, "accounts").map(cleanAccount);
  switch (params.kind) {
    case "search":
      return {
        accounts: accounts(),
        docs: docStates(docs(), lines()),
        items: rowsOf(raw, "items").map((r) => ({ itemKey: String(r.itemKey ?? "").trim(), itemName: String(r.itemName ?? "").trim(), alterNum: String(r.alterNum ?? "").trim(), orders: Number(r.orders) || 0, lastDate: ymd(r.lastDate) })),
      } satisfies HashAnswers["search"];
    case "customers":
      return { accounts: accounts() } satisfies HashAnswers["customers"];
    case "names":
      return {
        accounts: rowsOf(raw, "accounts").map((r) => ({ key: String(r.key ?? "").trim(), name: String(r.name ?? "").trim(), city: String(r.city ?? "").trim(), last: ymd(r.lastDate) })),
      } satisfies HashAnswers["names"];
    case "customer": {
      const account = accounts()[0] ?? null;
      const ls = lines();
      const ds = docStates(docs(), ls);
      const scopeRow = rowsOf(raw, "scope")[0];
      return {
        account,
        // הלקוח רשום על הסוכן בכרטיס — כל ההיסטוריה והחוב; אחרת רק המסמכים שהסוכן רשום עליהם
        full: !scopeRow || Number(scopeRow.full) !== 0,
        docs: ds,
        items: itemsOf(ds, ls, Number(today.slice(0, 4))),
        openOrders: ds.filter((d) => groupOf(d.type) === "orders" && d.state && (d.state.tone === "open" || d.state.tone === "partial")).length,
      } satisfies HashAnswers["customer"];
    }
    case "docs": {
      const rawDocs = docs();
      const rawLines = lines();
      const ds = docStates(rawDocs, rawLines);
      const live = ds.filter((d) => !d.cancelled);
      const capped = rawDocs.length >= DOCS_REPORT_CAP.docs || rawLines.length >= DOCS_REPORT_CAP.lines;
      return { group: params.group, capped, docs: ds, sums: sumByCurrency(live), qty: live.reduce((s, d) => s + d.qty, 0) } satisfies HashAnswers["docs"];
    }
    case "doc": {
      const head = rowsOf(raw, "doc")[0];
      const ls = lines();
      const doc = head ? cleanDoc(head) : null;
      const g = doc ? groupOf(doc.type) : null;
      return {
        doc:
          doc && head
            ? {
                ...doc,
                address: String(head.address ?? "").trim(),
                city: String(head.city ?? "").trim(),
                phone: String(head.phone ?? "").trim(),
                details: String(head.details ?? "").trim(),
                weight: String(head.weight ?? "").trim(),
                state: docStates([doc], ls)[0]!.state,
              }
            : null,
        lines: ls.map((l) => {
          const st = lineStatus(l);
          return { ...l, state: g === "orders" ? { label: LINE_STATUS_LABEL[st], tone: STATE_TONE[st] } : null };
        }),
        parents: rowsOf(raw, "parents").map(cleanDoc),
        children: rowsOf(raw, "children").map(cleanDoc),
      } satisfies HashAnswers["doc"];
    }
    case "item": {
      const ds = new Map(docs().map((d) => [d.id, d]));
      const rows = lines()
        .filter((l) => ds.has(l.docId))
        .map((l) => {
          const st = lineStatus(l);
          return { line: l, doc: ds.get(l.docId)!, state: { label: LINE_STATUS_LABEL[st], tone: STATE_TONE[st] } };
        })
        .sort((a, b) => b.doc.date.localeCompare(a.doc.date) || b.line.id - a.line.id);
      const live = rows.filter((r) => !r.doc.cancelled);
      return {
        itemKey: params.key,
        itemName: rows[0]?.line.itemName ?? "",
        rows,
        ordered: live.reduce((s, r) => s + r.line.qty, 0),
        supplied: live.reduce((s, r) => s + (r.line.supplied ?? 0), 0),
      } satisfies HashAnswers["item"];
    }
    case "supply": {
      const head = rowsOf(raw, "accounts")[0];
      const ds = docs();
      const rawLines = rowsOf(raw, "lines");
      const scopeRow = rowsOf(raw, "scope")[0];
      return {
        hash: {
          account: head ? { key: String(head.key ?? "").trim(), name: String(head.name ?? "").trim(), city: String(head.city ?? "").trim(), agentName: String(head.agentName ?? "").trim() } : null,
          full: !scopeRow || Number(scopeRow.full) !== 0,
          capped: ds.length >= SUPPLY_CAP.docs || rawLines.length >= SUPPLY_CAP.lines,
          docs: ds,
          lines: rawLines.map((r) => ({ ...cleanLine(r), deliver: supplyDate(r) })),
          children: moves(raw, "children"),
          returns: moves(raw, "returns"),
          loose: moves(raw, "loose"),
        },
      } satisfies HashAnswers["supply"];
    }
    case "balance": {
      return {
        hash: {
          asked: params.key,
          itemKeys: rowsOf(raw, "keys").map((r) => String(r.key ?? "").trim()).filter(Boolean),
          candidates: rowsOf(raw, "items").map((r) => ({ itemKey: String(r.itemKey ?? "").trim(), itemName: String(r.itemName ?? "").trim(), alterNum: String(r.alterNum ?? "").trim(), orders: Number(r.orders) || 0, lastDate: ymd(r.lastDate) })),
          docs: docs(),
          lines: lines(),
          children: moves(raw, "children"),
          returns: moves(raw, "returns"),
          loose: moves(raw, "loose"),
        },
      } satisfies HashAnswers["balance"];
    }
    case "ledger": {
      const account = accounts()[0] ?? null;
      const totals = rowsOf(raw, "totals")[0] ?? {};
      const debit = DEBIT_DC;
      const foreign = Boolean(account && account.currency !== SHEKEL);
      // יתרת פתיחה לפני 2020: חובה פחות זכות (חיובי = הלקוח חייב)
      const opening = foreign ? round((Number(totals.curOpen1) || 0) - (Number(totals.curOpen0) || 0)) : round((Number(totals.open1) || 0) - (Number(totals.open0) || 0));
      const moves: LedgerMove[] = rowsOf(raw, "moves").map((r) => ({
        date: ymd(r.date) ?? "",
        due: ymd(r.due),
        details: String(r.details ?? "").trim(),
        ref: String(r.ref ?? "").trim(),
        docType: Number(r.docType) || 0,
        dc: Number(r.dc) === 1 ? 1 : 0,
        amount: foreign ? money(r.amountCur) : money(r.amount),
        ...(foreign ? { shekel: money(r.amount) } : {}),
        matched: Number(r.matched) === 1 || r.matched === true,
      }));
      const open = openItems(moves, debit, today);
      const shekelOnlyOpen = foreign ? round(moves.filter((m) => m.dc === debit && !m.matched && !m.amount).reduce((s, m) => s + (m.shekel ?? 0), 0)) : 0;
      return { account, opening, rows: ledgerRows(moves, debit, opening), open, overdue: round(open.filter((o) => o.overdueDays > 0).reduce((s, o) => s + o.amount, 0)), shekelOnlyOpen } satisfies HashAnswers["ledger"];
    }
    case "debts": {
      const rs = rowsOf(raw, "debts");
      const t = Date.parse(`${today}T00:00:00Z`);
      return {
        rows: rs
          .map((r) => {
            // חובות שלא הותאמו — בצד החובה (DebitCredit 1)
            const oldest = ymd(r.oldest1);
            const days = oldest ? Math.floor((t - Date.parse(`${oldest}T00:00:00Z`)) / 86_400_000) : 0;
            const book = owes(r.balance);
            const bookOverdue = Math.min(Math.max(0, book), money(r.overdue1));
            const currency = debtCurrency(r.matchCurr, r.docCurr, r.curMoves);
            // לקוח במטבע חוץ: החוב שלו במטבע שלו. בשקלים נשאר הסדר ברשימה, כדי לא להשוות דולרים לשקלים
            const balance = currency === SHEKEL ? book : round((Number(r.cur1) || 0) - (Number(r.cur0) || 0));
            return {
              key: String(r.key ?? "").trim(),
              name: String(r.name ?? "").trim(),
              agentName: String(r.agentName ?? "").trim(),
              terms: String(r.terms ?? "").trim(),
              currency,
              balance,
              overdue: currency === SHEKEL ? bookOverdue : Math.min(Math.max(0, balance), money(r.curOverdue1)),
              oldestDays: days > 0 ? days : 0,
              book,
              bookOverdue,
            };
          })
          .filter((r) => r.balance !== 0)
          .sort((a, b) => b.bookOverdue - a.bookOverdue || b.book - a.book)
          .map(({ book: _book, bookOverdue: _bookOverdue, ...row }) => row),
      } satisfies HashAnswers["debts"];
    }
    case "agents":
      return {
        agents: rowsOf(raw, "agents")
          .map((r) => ({ no: Number(r.no) || 0, name: String(r.name ?? "").trim(), active: Number(r.active) !== 0 }))
          .filter((a) => a.no > 0),
      } satisfies HashAnswers["agents"];
    case "purchased":
      return {
        items: rowsOf(raw, "items")
          .map((r) => ({
            itemKey: String(r.itemKey ?? "").trim(),
            itemName: String(r.itemName ?? "").trim(),
            alterNum: String(r.alterNum ?? "").trim(),
            orders: Number(r.orders) || 0,
            details: String(r.details ?? "").trim(),
            docId: Number(r.docId) || 0,
            number: Number(r.number) || 0,
            date: ymd(r.date),
            due: purchaseDue(r),
            dates: { lineDue: ymd(r.lineDue), expire: ymd(r.expire), extra1: ymd(r.extra1), extra2: ymd(r.extra2), base: ymd(r.baseDate), docDue: ymd(r.docDue), pay: ymd(r.payDate) },
            accountKey: String(r.accountKey ?? "").trim(),
            accountName: String(r.accountName ?? "").trim(),
            qty: Number(r.qty) || 0,
            price: Number(r.price) || 0,
            currency: String(r.currency ?? "").trim(),
          }))
          .filter((i) => i.itemKey),
      } satisfies HashAnswers["purchased"];
    case "purchasing":
      return {
        lines: rowsOf(raw, "lines")
          .map((r) => ({
            lineId: Number(r.lineId) || 0,
            docId: Number(r.docId) || 0,
            number: Number(r.number) || 0,
            date: ymd(r.date),
            accountKey: String(r.accountKey ?? "").trim(),
            accountName: String(r.accountName ?? "").trim(),
            line: Number(r.line) || 0,
            itemKey: String(r.itemKey ?? "").trim(),
            itemName: String(r.itemName ?? "").trim(),
            details: String(r.details ?? "").trim(),
            qty: Number(r.qty) || 0,
            open: Number(r.openQty) || 0,
            closed: Number(r.closedQty) || 0,
            received: Number(r.received) || 0,
            receivedAt: ymd(r.receivedAt),
            due: purchaseDue(r),
            price: Number(r.price) || 0,
            currency: String(r.currency ?? "").trim(),
            docClosed: Number(r.closeType) > 0,
          }))
          .filter((l) => l.lineId > 0 && l.itemKey),
        // סוכן לפני 1.13.0 לא מחזיר ת.מ. רכש, ולפני 1.14.0 לא חשבוניות — רשימה ריקה, לא שגיאה
        receipts: rowsOf(raw, "receipts").map(moveRead).filter((r) => r.lineId > 0 && r.number > 0),
        invoices: rowsOf(raw, "invoices").map(moveRead).filter((r) => r.lineId > 0 && r.number > 0),
      } satisfies HashAnswers["purchasing"];
    case "lines":
      return {
        lines: rowsOf(raw, "lines").map((r) => ({ ...cleanLine(r), docNumber: Number(r.docNumber) || 0, docDate: ymd(r.docDate) ?? "", docCurrency: currencySign(r.docCurrency), accountKey: String(r.accountKey ?? "").trim(), accountName: String(r.accountName ?? "").trim() })),
      } satisfies HashAnswers["lines"];
    case "docfull":
      return {
        header: rowsOf(raw, "header").map(rawRow)[0] ?? null,
        lines: rowsOf(raw, "lines").map(rawRow),
        definitions: rowsOf(raw, "definitions").map(rawRow),
        exportAddress: rowsOf(raw, "exportAddress").map(rawRow),
        columns: rowsOf(raw, "columns").map((r) => ({ tbl: String(r.tbl ?? ""), col: String(r.col ?? ""), typ: String(r.typ ?? ""), len: r.len == null ? null : Number(r.len) })),
        errors: Array.isArray((raw as Record<string, unknown> | null)?.errors) ? ((raw as { errors: unknown[] }).errors).map((e) => String(e).slice(0, 300)).slice(0, 20) : [],
      } satisfies HashAnswers["docfull"];
    case "itemfull": {
      const b = rowsOf(raw, "barcode")[0];
      return {
        items: rowsOf(raw, "items").map(rawRow),
        columns: rowsOf(raw, "columns").map((r) => ({ col: String(r.col ?? ""), typ: String(r.typ ?? ""), len: r.len == null ? null : Number(r.len), nullable: String(r.nullable ?? "").toUpperCase() === "YES", def: r.def == null ? null : String(r.def) })),
        barcode: b ? { total: Number(b.total) || 0, nulls: Number(b.nulls) || 0, empties: Number(b.empties) || 0 } : null,
        errors: Array.isArray((raw as Record<string, unknown> | null)?.errors) ? ((raw as { errors: unknown[] }).errors).map((e) => String(e).slice(0, 300)).slice(0, 20) : [],
      } satisfies HashAnswers["itemfull"];
    }
  }
}

function round(n: number) {
  return Math.round(n * 100) / 100;
}
