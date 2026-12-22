/**
 * מסך ההגדרות (/manage) מקובץ (הבעלים 14.12.2026, "חלופה A" של סקירת אזור הניהול מ־13.12, שלב 1): במקום 21 לשוניות בעמודה שטוחה —
 * 7 קבוצות עם כותרת, לכל פריט שורת תיאור, שדה חיפוש בראש העמודה, ופס "הקמת המפעל N / M" מרשימת הבעלים (onboarding.checklist).
 *
 * כאן הכללים בלבד (גם לבדיקות): הקבוצות והפריטים, מה כל אדם רואה, הלשונית שנפתחת בלי ?tab=, החיפוש, הפס, ומה נפתח בטלפון.
 * ההרשאות לא משתנות: MANAGE_TABS / canTab (rules/roles.ts) נשארים מקור האמת — כאן רק הסידור. הרכיב: routes/_app/manage.tsx.
 * הטקסטים: mng.g.<קבוצה>, mng.tab.<פריט>, mng.desc.<פריט>, mng.kw.<פריט> (מילות חיפוש) ב־he / en (th / hi — באנגלית: מסך מנהל).
 */
import type { MessageKey } from "@/lib/i18n/he";
import { canOpen, canTab, hasRole, type ManagerRole, type Who } from "./roles";
import type { ChecklistItem } from "./onboarding";

/** כל המזהים ש־?tab= מקבל — הקישורים הקיימים ממשיכים לעבוד בדיוק (dayplan / week מפנים ל־/dispatch) */
export const MANAGE_TAB_IDS = ["orders", "wos", "people", "stages", "printers", "price", "legacy", "inbox", "partners", "ai", "backup", "tablets", "trucks", "dayplan", "week", "meals", "notify", "attendance", "modules", "servers", "subscription", "identity", "hash", "prints", "purge", "agents", "wasign", "workhours", "numbering", "import", "bots"] as const;
export type ManageTab = (typeof MANAGE_TAB_IDS)[number];
/**
 * הפניות בלבד — לא פריט בעמודה; קישור ישן נפתח במקום החדש (manageRedirect):
 * • dayplan / week — סידור יום ושבוע עברו ל־/dispatch (בעלים 17.11).
 * • orders → /orders, wos → /lookup (הבעלים 14.12.2026, חלופה A שלב 4: עבודה שוטפת יוצאת מההגדרות).
 * • trucks → ‎/dispatch?view=settings‎ (שלב 5): הגדרות המשאיות במסך סידור המשלוחים; טלפוני הסוכנים (agents) והחתימה בוואטסאפ
 *   (wasign) — פריטים בהגדרות.
 * • subscription → modules (שלב 6): "המנוי שלי" ו"מודולים" — דף אחד (שניהם לבעלים בלבד). נשאר בהגדרות, בלי טעינה מחדש.
 * • partners → ‎inbox&sec=senders‎ (שלב 7): "סיווג שולחי מיילים" הוא חלק של "תיבת הזמנות" — כל הגדרות הקליטה במקום אחד.
 * • agents → people (הבעלים 14.12.2026: "מסך מיותר — יכול להיות בתוך כרטיס העובד אם מסומן שהוא סוכן מכירות"): טלפון הסוכן הוא שדה
 *   בכרטיס העובד של סוכן (manage-people.tsx AgentPhoneField). ייצור, שראה את הפריט, ממלא טלפון חסר של סוכן במשלוחים ("חסר").
 */
export const REDIRECT_TABS: readonly ManageTab[] = ["dayplan", "week", "orders", "wos", "trucks", "subscription", "partners", "agents"];

/**
 * לאן קישור ישן ‎/manage?tab=X‎ מוביל (null — נשאר בהגדרות). day — ?day= של קישור לסידור יום.
 * פקעות (wos): 80 הפקעות האחרונות עם סטטוס, לקוח, מק״ט וכמות וקישור לפקע — /lookup מציג את כל זה עם סינון וחיפוש (ייצור רואה אותו,
 * ‎/lookup‎ פתוח לכל מנהל), ולכן הלשונית ירדה ולא עברה למסך אחר.
 */
export function manageRedirect(tab: unknown, day?: string | null): string | null {
  if (tab === "dayplan" || tab === "week") return `/dispatch?view=${tab === "week" ? "week" : "day"}${day ? `&day=${day}` : ""}`;
  if (tab === "orders") return "/orders";
  if (tab === "wos") return "/lookup";
  if (tab === "trucks") return "/dispatch?view=settings";
  if (tab === "subscription") return "/manage?tab=modules";
  if (tab === "partners") return "/manage?tab=inbox&sec=senders";
  if (tab === "agents") return "/manage?tab=people";
  return null;
}

export type ManageGroupId = "people" | "plant" | "devices" | "sales" | "connect" | "modules" | "system";

/**
 * פריט בעמודה: לשונית של /manage, או קישור למסך אחר. פריט עם שניהם (חשבשבת): הלשונית למי שרואה אותה, ולמי שלא — הקישור
 * (מכירות וסוכן רואים את הדוחות ב־/hash ולא את ההגדרות). manageGroupsFor מחזיר לכל אדם אחד מהשניים בלבד.
 */
export type ManageEntry = { id: string; tab?: ManageTab; to?: string };
export type ManageGroup = { id: ManageGroupId; items: ManageEntry[]; /** מקופלת עד שפותחים (מערכת ותחזוקה) */ collapsed?: boolean };

const tab = (id: ManageTab): ManageEntry => ({ id, tab: id });

/**
 * הסידור. כל לשונית (חוץ מההפניות) בקבוצה אחת בדיוק — במקום שרובה יגיע אליו בשלבים הבאים של התוכנית:
 * • עבודה שוטפת יצאה (שלבים 4–5): הזמנות ← /orders, פקעות ← /lookup, משאית ← ‎/dispatch?view=settings‎. הקבוצה הזמנית "עבודה
 *   שוטפת" ירדה. מה שהיה במשאית ואינו של המשאיות: agents — טלפוני סוכני המכירות (באנשים), wasign — החתימה בוואטסאפ (בחיבורים, ליד
 *   התראות וואטסאפ; לא בתוך notify, שהוא מודול — החתימה בליבה, וייצור רואה אותה היום).
 * • purge (שלב 4) — "ניקוי הזמנות ישנות", היה כפתור לבעלים בתוך "הזמנות": פריט משלו ב"מערכת ותחזוקה", בעלים בלבד.
 * • legacy — סנכרון המערכת הישנה בלבד. partners (סיווג שולחי מיילים) — מ־שלב 7 חלק "סיווג שולחים" בתוך "תיבת הזמנות" (הפניה).
 * • שלב 7: inbox — הבית היחיד של הגדרות הקליטה (INBOX_SECTIONS); bots — "בוטים ומפתחות", רשימה אחת של כל מפתחות הבוטים (BOT_KEYS),
 *   עם קישור למקום שבו כל אחד מנוהל.
 * • hash (שלב 2, 14.12.2026) — הגדרות חשבשבת: החיבור, אלפון הלקוחות והסוכנים (היו ב־partners) ושלושת כלי ההתאמה (היו ב־legacy,
 *   ונעלמו כשמודול legacy כבוי — סקירה §2.3 סעיף 16). למי שלא רואה את הלשונית: קישור לדוחות, כמו בשלב 1.
 * • prints (שלב 3) — "תור ההדפסות": המסמכים והמדבקות שנשלחו, שהיו בתחתית "מדפסות". אותם תפקידים כמו מדפסות (בעלים).
 * • meals / attendance — הגדרות של מודול: "מודולים ומנוי" (החלק היומי של הארוחות — /meals, שלב 5).
 * • שלב 6, איחודים: modules = מודולים + המנוי שלי (דף אחד); identity + חותמת המפעל (הייתה ב"עובדים"); workhours — שעות העבודה (היו
 *   בתוך "שלבים"); numbering / import — המסכים /setup/numbering ו־/setup/import בתוך ההגדרות (המסכים עצמם נשארים, באנגלית).
 */
export const MANAGE_GROUPS: ManageGroup[] = [
  { id: "people", items: [tab("people")] },
  { id: "plant", items: [tab("identity"), tab("workhours"), tab("numbering"), tab("stages")] },
  { id: "devices", items: [tab("printers"), tab("prints"), tab("servers"), tab("tablets")] },
  { id: "sales", items: [tab("price"), tab("import")] },
  { id: "connect", items: [tab("inbox"), tab("notify"), tab("wasign"), { id: "hash", tab: "hash", to: "/hash" }, tab("bots")] },
  { id: "modules", items: [tab("modules"), tab("meals"), tab("attendance")] },
  { id: "system", items: [tab("backup"), tab("legacy"), tab("purge"), tab("ai")], collapsed: true },
];

export const groupKey = (id: ManageGroupId) => `mng.g.${id}` as MessageKey;
export const labelKey = (id: string) => `mng.tab.${id}` as MessageKey;
export const descKey = (id: string) => `mng.desc.${id}` as MessageKey;
export const keywordsKey = (id: string) => `mng.kw.${id}` as MessageKey;

/** הפריט כפי שהוא מוצג לו: הלשונית אם canTab (כולל מודול כבוי), אחרת הקישור אם canOpen של המסך, אחרת null (לא מוצג) */
export function entryFor(who: Who, entry: ManageEntry): ManageEntry | null {
  if (entry.tab && canTab(who, entry.tab)) return { id: entry.id, tab: entry.tab };
  if (entry.to && canOpen(who, entry.to)) return { id: entry.id, to: entry.to };
  return null;
}

/** הקבוצות שהוא רואה, רק עם הפריטים שלו (כל פריט — לשונית או קישור, לא שניהם); קבוצה בלי אף פריט — לא מוצגת */
export function manageGroupsFor(who: Who): ManageGroup[] {
  return MANAGE_GROUPS.map((group) => ({ ...group, items: group.items.flatMap((entry) => entryFor(who, entry) ?? []) })).filter((group) => group.items.length > 0);
}

/**
 * הגדרות ← חשבשבת (שלב 2): מה מוצג בלשונית ולמי. אותם תפקידים כמו לפני המעבר — שום הרשאה לא משתנה, רק המקום:
 * • connection (מצב החיבור; את קוד הצימוד מאשר הבעלים בלבד, כמו ב־/hash), customerIndex, hashAgents — היו ב"ספקים ולקוחות"
 *   (MANAGE_TABS.partners = admin): אדמיניסטרציה ובעלים. השרת: requireRole(admin) (api/customer-index.ts, api/hash-agents.ts).
 * • shipRecon, reconcile, noteMerge — היו ב"מערכת ישנה" (MANAGE_TABS.legacy = בעלים בלבד): בעלים בלבד, השרת requireRole(member).
 *   ההבדל היחיד: הם לא תלויים יותר במודול legacy (הלשונית hash בליבה).
 */
export const HASH_PANELS: readonly { id: "connection" | "customerIndex" | "hashAgents" | "shipRecon" | "reconcile" | "noteMerge"; roles: ManagerRole[] }[] = [
  { id: "connection", roles: ["admin"] },
  { id: "customerIndex", roles: ["admin"] },
  { id: "hashAgents", roles: ["admin"] },
  { id: "shipRecon", roles: [] },
  { id: "reconcile", roles: [] },
  { id: "noteMerge", roles: [] },
];
export type HashPanel = (typeof HASH_PANELS)[number]["id"];

/** הפאנלים של הגדרות חשבשבת שהוא רואה, בסדר הזה; בלי הלשונית — אף אחד */
export function hashPanelsFor(who: Who): HashPanel[] {
  if (!canTab(who, "hash")) return [];
  return HASH_PANELS.filter((panel) => hasRole(who, ...panel.roles)).map((panel) => panel.id);
}

/**
 * הגדרות ← תיבת הזמנות (שלב 7, הבעלים 14.12.2026): הבית היחיד של הגדרות קליטת המייל, בחלקים (?sec=). עד עכשיו הן היו בארבעה מקומות
 * (סקירה §2.3 סעיף 11): הלשונית inbox, הלשונית partners, ארבעה כרטיסי בעלים ב־/approvals, ולשונית ה־AI. אותם אנשים רואים את אותו דבר:
 * • mail — חיבור Gmail והמיילים שסוננו, וכללי הסינון; report — הסיכום היומי ודיוק הקליטה. היו בלשונית inbox (MANAGE_TABS.inbox = admin).
 *   מה שבתוכם לבעלים בלבד (חיבור וניתוק Gmail, עריכת כללים) — נשאר כך בתוך הרכיבים עצמם.
 * • senders — PartnersPanel, היה הלשונית partners (MANAGE_TABS.partners = admin); ‎?tab=partners‎ מפנה לכאן.
 * • learning — ארבעת הכרטיסים שהיו בראש /approvals לבעלים בלבד (queueSettings.owner): מודל הקריאה הזול שמספיק, זיכרון הפריטים, מיון
 *   התור + מפתח בוט ההודעות + תיעוד הזמנות שהוקלדו, ומפתח בוט הקליטה. בעלים בלבד, כמו קודם (וגם השרת: requireRole(owner)).
 * /approvals נשאר תור ההצעות בלבד, עם קישור "הגדרות הקליטה ←" למי שרואה את הלשונית.
 * השוואת המודלים (AiComparePanel) נשארת ב"כלי AI": היא כלי מדידה גם לקבצים שגוררים למסך ההזמנה, לא הגדרה של הקליטה בלבד.
 */
export const INBOX_SECTIONS = ["mail", "senders", "report", "learning"] as const;
export type InboxSection = (typeof INBOX_SECTIONS)[number];

/** החלקים של "תיבת הזמנות" שהוא רואה, בסדר הזה; בלי הלשונית — אף אחד */
export function inboxSectionsFor(who: Who): InboxSection[] {
  if (!canTab(who, "inbox")) return [];
  return INBOX_SECTIONS.filter((sec) => (sec === "senders" ? canTab(who, "partners") : sec === "learning" ? hasRole(who) : true));
}

/** החלק שמוצג: מה שבכתובת אם מותר לו, אחרת הראשון שלו */
export function inboxSectionShown(who: Who, wanted: unknown): InboxSection | undefined {
  const mine = inboxSectionsFor(who);
  return mine.includes(wanted as InboxSection) ? (wanted as InboxSection) : mine[0];
}

/**
 * הגדרות ← בוטים ומפתחות (שלב 7): כל מפתח של בוט שקיים היום, ברשימה אחת. הרשימה לא מנהלת שום מפתח — לכל שורה קישור למקום שבו
 * הכרטיס שלו נמצא (אין עורך שני). שורה מוצגת למי שרואה את הכרטיס שלה שם; הלשונית — למי שרואה לפחות שורה אחת (canTab("bots") —
 * MANAGE_TABS.bots = אדמיניסטרציה וייצור, שבדיוק להם יש שורה תמיד: בוט הלוגיסטיקה ב־/dispatch). הבעלים רואה הכול.
 * • manages — מי יוצר ומבטל את המפתח (מה שהשרת בודק). status — המצב מהקריאה הקיימת של אותו כרטיס, רק למי שהשרת עונה לו.
 * מפתחות אחרים שאינם בוטים (סוכני הדפסה, שרתי GOLD FLOW, הסוכן של חשבשבת, מכשירי הנוכחות) — בפריטים שלהם; לא כאן.
 */
export type BotKeyId = "intake" | "intakeNotices" | "logistics" | "dies" | "meals" | "mealsWorker";
export type BotKey = { id: BotKeyId; prefix: string; to: string; manages: ManagerRole[]; sees: (who: Who) => boolean };
export const BOT_KEYS: readonly BotKey[] = [
  // GET /api/intake-health — היה ב־/approvals, עכשיו בתיבת הזמנות ← למידה ובוטים; בעלים בלבד (api/mail.ts intakeBotKey)
  { id: "intake", prefix: "gfi_", to: "/manage?tab=inbox&sec=learning", manages: [], sees: (who) => inboxSectionsFor(who).includes("learning") },
  // /api/intake-notices — באותו כרטיס של מיון התור; בעלים בלבד (intakeNoticesKey)
  { id: "intakeNotices", prefix: "gfn_", to: "/manage?tab=inbox&sec=learning", manages: [], sees: (who) => inboxSectionsFor(who).includes("learning") },
  // /api/bot — בהגדרות המשאיות (‎/dispatch?view=settings‎, כל מי שפותח את /dispatch רואה את הכרטיס); יוצרים: בעלים ואדמיניסטרציה
  { id: "logistics", prefix: "gfl_", to: "/dispatch?view=settings", manages: ["admin"], sees: (who) => canOpen(who, "/dispatch") },
  // /api/bot (gfd_) — במחסן המבלטים, לשונית המלאי; הכרטיס לבעלים בלבד (dies.tsx, api/dies.ts diesBotOwner)
  { id: "dies", prefix: "gfd_", to: "/dies", manages: [], sees: (who) => hasRole(who) && canOpen(who, "/dies") },
  // /api/meals-bot — בהגדרות הארוחות (מודול meals); יוצרים: אדמיניסטרציה ובעלים (createMealBotKey: adminOf)
  { id: "meals", prefix: "gfm_", to: "/manage?tab=meals", manages: ["admin"], sees: (who) => canTab(who, "meals") },
  // /api/meals-relay (gfw_) — ה־worker של הוואטסאפ במחשב ההמתנה, באוטומציה של הארוחות; המפתח — בעלים בלבד (createMealsWorkerKey)
  { id: "mealsWorker", prefix: "gfw_", to: "/manage?tab=meals", manages: [], sees: (who) => canTab(who, "meals") },
];

/** השורות שהוא רואה, בסדר הזה */
export function botKeysFor(who: Who): BotKey[] {
  if (!canTab(who, "bots")) return [];
  return BOT_KEYS.filter((bot) => bot.sees(who));
}

/**
 * /manage בלי ?tab= במחשב: הפריט הראשון שלו בסדר הקבוצות — לא טבלת ההזמנות הכבדה (סקירה §2.1 סעיף 2).
 * בעלים ואדמיניסטרציה → עובדים ומנהלים, קדם דפוס → שלבים, מכירות → מחירון, ייצור → טאבלטים. קבוצה מקופלת וקישור החוצה — לא.
 * גם לא הפריטים הקטנים שיצאו מתוך אחרים (NOT_DEFAULT: חתימה בוואטסאפ, שעות עבודה) — אלא אם אין לו שום דבר אחר.
 */
const NOT_DEFAULT: readonly ManageTab[] = ["wasign", "workhours"];
export function defaultManageTab(who: Who): ManageTab | undefined {
  const groups = manageGroupsFor(who);
  const pick = (list: ManageGroup[], skip: readonly ManageTab[]) => list.flatMap((g) => g.items).find((entry) => entry.tab && !skip.includes(entry.tab))?.tab;
  const first = (list: ManageGroup[]) => pick(list, NOT_DEFAULT) ?? pick(list, []);
  return first(groups.filter((g) => !g.collapsed)) ?? first(groups);
}

/** ניקוי לחיפוש: אותיות קטנות, בלי ניקוד, גרש וגרשיים, מקף ורווחים כפולים */
export function searchNorm(text: string): string {
  return text
    .toLowerCase()
    .replace(/[֑-ׇ]/g, "")
    .replace(/["'׳״`.,()·:/\\-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * חיפוש בהגדרות: כל מילה בשאילתה צריכה להופיע (גם כחלק ממילה) בטקסט של הפריט — התווית, התיאור ומילות המפתח שלו.
 * שאילתה ריקה — הכול, כמו שהוא (גם הקבוצה המקופלת נשארת מקופלת). קבוצה בלי פריט שנמצא — לא מוצגת.
 */
export function filterManage(groups: ManageGroup[], query: string, text: (entry: ManageEntry) => string): ManageGroup[] {
  const words = searchNorm(query).split(" ").filter(Boolean);
  if (!words.length) return groups;
  return groups
    .map((group) => ({
      ...group,
      items: group.items.filter((entry) => {
        const hay = searchNorm(text(entry));
        return words.every((word) => hay.includes(word));
      }),
    }))
    .filter((group) => group.items.length > 0);
}

/** הטקסט שמחפשים בו: התווית, התיאור ומילות המפתח, בשפת המסך */
export function entryText(entry: ManageEntry, t: (key: MessageKey) => string): string {
  return [t(labelKey(entry.id)), t(descKey(entry.id)), t(keywordsKey(entry.id))].join(" ");
}

export type SetupProgress = { done: number; total: number; next: ChecklistItem | null };

/**
 * הפס "הקמת המפעל N / M" (מרשימת הבעלים, onboarding.checklist): נספרים הפריטים שאינם "לא חובה". הצעד הבא — הראשון שלא בוצע
 * (השרת החסר כבר ראשון ברשימה). null — אין רשימה (לא מפעל שנפתח ב־/start, לא בעלים) או שהכול בוצע: הפס לא מוצג.
 */
export function setupProgress(items: readonly ChecklistItem[] | null | undefined): SetupProgress | null {
  if (!items) return null;
  const counted = items.filter((item) => !item.optional);
  const done = counted.filter((item) => item.done).length;
  if (!counted.length || done === counted.length) return null;
  return { done, total: counted.length, next: counted.find((item) => !item.done) ?? null };
}

/**
 * לשונית שנפתחת גם בטלפון (בעלים 15.11: ארוחות; שלב 6: ייבוא — /setup/import הוא מסך טלפון, אז גם הפריט שלו). שאר הלשוניות —
 * "מותאם למחשב", ואפשר להציג בכל זאת
 */
export const MANAGE_PHONE_TABS: readonly string[] = ["meals", "import"];

/** /manage בטלפון: הרשימה המקובצת עצמה (בלי ?tab=) ולשונית ארוחות נפתחות; לשונית אחרת — "מותאם למחשב" כמו היום */
export function manageOpensOnPhone(tab: unknown): boolean {
  return tab === undefined || tab === null || tab === "" || MANAGE_PHONE_TABS.includes(String(tab));
}

/** המסכים שהם גם פריט בהגדרות (שלב 6): צעד ברשימה שמוביל אליהם נפתח בהגדרות במקום */
const SETUP_SCREEN_TABS: Record<string, ManageTab> = { "/setup/numbering": "numbering", "/setup/import": "import" };

/**
 * קישור בתוך ההגדרות: ‎/manage?tab=X‎ (או ‎/manage?tab=inbox&sec=Y‎ — חלק של תיבת הזמנות, שלב 7) → { tab, sec }, וגם /setup/numbering,
 * /setup/import — כדי לפתוח בלי לטעון את הדף מחדש. null — קישור החוצה
 */
export function manageLinkOf(to: string): { tab: ManageTab; sec?: InboxSection } | null {
  if (SETUP_SCREEN_TABS[to]) return { tab: SETUP_SCREEN_TABS[to]! };
  const m = /^\/manage\?tab=([a-z]+)(?:&sec=([a-z]+))?$/.exec(to);
  if (!m || !(MANAGE_TAB_IDS as readonly string[]).includes(m[1]!)) return null;
  if (!m[2]) return { tab: m[1] as ManageTab };
  return m[1] === "inbox" && (INBOX_SECTIONS as readonly string[]).includes(m[2]) ? { tab: "inbox", sec: m[2] as InboxSection } : null;
}

/** קישור מהרשימה (onboarding.checklist) או מהפניה: הלשונית בלבד */
export function manageTabOfLink(to: string): ManageTab | null {
  return manageLinkOf(to)?.tab ?? null;
}
