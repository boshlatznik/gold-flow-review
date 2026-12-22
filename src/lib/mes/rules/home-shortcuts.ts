/**
 * קיצורים בדף הבית (בעלים 16.11.2026): "כל מנהל יוכל לבחור קיצורים לדף הבית. למנהל אדמיניסטרציה תוסיף במסך הראשי,
 * פתיחת הזמנה, תעודות משלוח, חשבשבת, פתיחת פקע, שחרור, ארוחות. לכל אחד תבחר סמל גדול וברור ברוח הנושא והאתר יחד עם מלל.
 * זה יהיה במקום הכי ברור ובולט באתר."
 *
 * כאן הכללים בלבד (גם לבדיקות): אילו קיצורים יש, ברירת המחדל לפי התפקיד, ניקוי רשימה שנשלחה, ומה מוצג למשתמש.
 * קיצור שלא בתפקיד (canOpen / canTab / canScanPallets) לא מוצג — גם אם נשמר. השמירה: api/home-shortcuts.ts;
 * המסך: components/home-shortcuts.tsx (בראש «היום» ‎/floor‎ ובראש מסך הבית במסך צר).
 */
import { canOpen, canScanPallets, canTab, hasRole, type Who } from "./roles";

export type Shortcut = {
  id: string;
  label: string;
  hint: string;
  to: string;
  search?: Record<string, string>;
  /** לשונית של /manage — גם canTab */
  tab?: string;
  /** סריקת משטחים — לפי המכונות (canScanPallets) */
  scan?: boolean;
};

/** כל הקיצורים שאפשר לבחור, בסדר שבו הם מוצעים בעריכה */
export const SHORTCUTS: Shortcut[] = [
  { id: "order", label: "פתיחת הזמנה", hint: "קליטת הזמנת לקוח", to: "/order" },
  { id: "ship", label: "תעודות משלוח", hint: "משלוח ומסמכים", to: "/ship" },
  {
    id: "hash",
    label: "חשבשבת",
    hint: "לקוחות, הזמנות, תעודות וחשבוניות",
    to: "/hash",
  },
  { id: "open", label: "פתיחת פקע", hint: "מההזמנה אל הרצפה", to: "/open" },
  { id: "release", label: "שחרור", hint: "כמות ושחרור לרצפה", to: "/release" },
  {
    id: "meals",
    label: "ארוחות",
    hint: "ההזמנות של היום ותפריט",
    // המסך היומי (הגדרות חלופה A שלב 5, 14.12.2026): canOpen("/meals") = canTab("meals") — אותם אנשים
    to: "/meals",
  },
  { id: "lookup", label: "שאילתא", hint: "חיפוש פקע", to: "/lookup" },
  {
    id: "approvals",
    label: "ממתין לאישור",
    hint: "הצעות מהמייל",
    to: "/approvals",
  },
  { id: "tasks", label: "משימות", hint: "שלי ושל הצוות", to: "/tasks" },
  { id: "quote", label: "הצעת מחיר", hint: "תמחור והזמנה", to: "/quote" },
  {
    id: "customers",
    label: "לקוחות",
    hint: "סוכן, עבודות והצעות",
    to: "/customers",
  },
  { id: "items", label: "פריטים", hint: "מק״טים", to: "/items" },
  // סריקה וחתימה בכפתור אחד (בעלים 16.11: "אפשר לצמצם לאחד") — אין קיצור נפרד לחתימה
  {
    id: "scan",
    label: "סריקה וחתימה",
    hint: "משטחים, קרטונים וחתימה",
    to: "/ship-scan",
    scan: true,
  },
  {
    id: "centers",
    label: "רצפת ייצור",
    hint: "תורים לפי תחנה",
    to: "/centers",
  },
  { id: "live", label: "זמן אמת", hint: "מה רץ עכשיו", to: "/live" },
  { id: "gantt", label: "גאנט", hint: "מה מאחר ומה יזוז", to: "/gantt" },
  { id: "brief", label: "סיכון אספקה", hint: "איחור ותאריך חדש", to: "/brief" },
  { id: "chart", label: "לוח בקרה", hint: "זרימה וחריגות", to: "/chart" },
  { id: "dies", label: "מחסן מבלטים", hint: "DOT ומיקום", to: "/dies" },
  { id: "inks", label: "מחסן צבע", hint: "פנטונים ויתרות", to: "/inks" },
  {
    id: "die-layout",
    label: "קדם דפוס",
    hint: "סידור סכינים",
    to: "/die-layout",
  },
  // תחנת קדם הדפוס כמו ממסך העובד: התור, ומשם הפקע (בעלים 17.11, למנהל קדם דפוס)
  {
    id: "prepress-station",
    label: "תחנת קדם דפוס",
    hint: "התור של קדם דפוס",
    to: "/queue/prepress",
  },
  // תחנת הדפוס כמו ממסך העובד, גם למנהל קדם דפוס (בעלים 18.11: "תוסיף קיצור דרך למנהלי קדם דפוס של תחנת דפוס ממסך העובד")
  {
    id: "print-station",
    label: "תחנת דפוס",
    hint: "התור של ההדפסה",
    to: "/queue/print",
  },
  {
    id: "printed",
    label: "עבודות שנסגרו",
    hint: "אחרי שליחה למחסן",
    to: "/printed",
  },
  { id: "learn", label: "הדרכה", hint: "מדריך וסרטונים", to: "/learn" },
];

const BY_ID = new Map(SHORTCUTS.map((s) => [s.id, s]));

/** עד כמה קיצורים — שורה וחצי במחשב, שלא יהפוך לקיר אריחים */
export const MAX_SHORTCUTS = 12;

/** מנהל אדמיניסטרציה — בדיוק לפי הבעלים, בסדר הזה */
export const ADMIN_DEFAULT = ["order", "ship", "hash", "open", "release", "meals"];

/**
 * ברירת המחדל לפי התפקיד (עד שהמנהל שומר רשימה משלו). כמה תפקידים — האיחוד, בסדר: אדמיניסטרציה, ייצור, מכירות, הדפסה, קדם דפוס.
 * הבעלים — כמו אדמיניסטרציה (הוא ביקש אותה, והכל פתוח לו).
 */
export function defaultShortcuts(who: Who): string[] {
  if (who.role !== "manager") return [];
  const roles = who.roles ?? [];
  if (roles.includes("owner")) return [...ADMIN_DEFAULT];
  const out: string[] = [];
  const add = (ids: string[]) => ids.forEach((id) => (out.includes(id) ? null : out.push(id)));
  if (roles.includes("admin")) add(ADMIN_DEFAULT);
  if (roles.includes("production")) add(["open", "release", "lookup", "dies", "gantt", "live"]);
  if (roles.includes("sales")) add(["order", "quote", "customers", "hash", "lookup"]);
  if (roles.includes("print")) add(["inks", "live", "lookup", "centers"]);
  // קדם דפוס: גם שחרור ותחנת קדם הדפוס (בעלים 17.11: "מנהל קדם דפוס יראה גם מסך שחרור בקיצורי הבית. ואת תחנת קדם הדפוס ממסך העובד")
  if (roles.includes("prepress")) add(["open", "release", "prepress-station", "print-station", "dies", "die-layout", "inks", "lookup"]);
  if (out.length === 0) add(["lookup", "tasks"]);
  return out.slice(0, MAX_SHORTCUTS);
}

/** רשימה שנשלחה לשמירה: רק מזהים מוכרים, כל אחד פעם אחת, עד MAX_SHORTCUTS */
export function cleanShortcutIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const v of raw) {
    if (typeof v !== "string" || !BY_ID.has(v) || out.includes(v)) continue;
    out.push(v);
    if (out.length >= MAX_SHORTCUTS) break;
  }
  return out;
}

/** האם הקיצור נפתח לו (אותם כללים כמו בתפריט הניהול) */
export function shortcutAllowed(who: Who, s: Shortcut, machines: { centerId: string }[] = []): boolean {
  if (who.role !== "manager") return false;
  if (s.scan) return canScanPallets(who, machines);
  if (!canOpen(who, s.to)) return false;
  return s.tab ? canTab(who, s.tab) : true;
}

/** הקיצורים להצגה, לפי הסדר שנשמר, בלי מה שלא בתפקיד */
export function visibleShortcuts(who: Who, ids: string[], machines: { centerId: string }[] = []): Shortcut[] {
  return ids.map((id) => BY_ID.get(id)).filter((s): s is Shortcut => Boolean(s) && shortcutAllowed(who, s!, machines));
}

/** מה אפשר להוסיף בעריכה: כל מה שבתפקיד ועוד לא נבחר */
export function addableShortcuts(who: Who, ids: string[], machines: { centerId: string }[] = []): Shortcut[] {
  return SHORTCUTS.filter((s) => !ids.includes(s.id) && shortcutAllowed(who, s, machines));
}

/** מי בוחר קיצורים: כל מנהל עם תפקיד (מנהל בלי תפקיד לא רואה מסכי ניהול) */
export function choosesShortcuts(who: Who): boolean {
  return who.role === "manager" && !who.trial && !who.partnerId && hasRole(who, "admin", "production", "sales", "print", "prepress");
}
