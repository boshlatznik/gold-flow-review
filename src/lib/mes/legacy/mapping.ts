/**
 * סנכרון המערכת הישנה — מה שמשותף לדפדפן ולשרת: חלקי המיפוי שעוד לא אושרו, וצורת הדוח.
 *
 * לא עושה: לא מסנכרן ולא ניגש למסד (sync.server.ts).
 */

/** חלקי המיפוי שעוד לא אושרו. כל עוד הרשימה לא ריקה — אי אפשר לעבור לכתיבה (live) */
export const MAPPING_PENDING = [
];

/**
 * המערכת החדשה עצמאית (בעלים 3.11.2026: "נא בדיקתך שלא יתאפסו נתונים מהמערכת הישנה לחדשה - אלא אם יש פער או באג שנדרש בדיקה. החל מהיום המערכת החדשה עצמאית").
 * מצב הסנכרון: הסוכן ממשיך לפנות, והזמנות נפתחות רק כאן ("הזמנות נפתחות רק ב GOLD FLOW"). מהישנה נכנסת רק פקע שמנהל ביקש. חזרה לכתיבה רק בשינוי קוד.
 */
export const LEGACY_STANDALONE = "standalone";
export const STANDALONE_REFUSED = "המערכת עצמאית מ־3.11.2026: לא מוחקים ולא מייבאים כאן מהמערכת הישנה";

export type SyncReport = {
  runId: string;
  mode: string;
  startedAt: string;
  finishedAt: string;
  batches: number;
  users: { received: number; members: number; past: number; waiting: number };
  customers: { received: number; new: number };
  items: { received: number; new: number };
  workOrders: { received: number; new: number; updated: number; detached: number; stopped: number; skipped: number; byStatus: Record<string, number>; closedNotShown?: number };
  /** ניתוב ודיווחים שנכתבו (רק בהרצה חיה) */
  steps?: { routes: number; runs: number; moves: number; machines: number };
  /** ייבוא חלקי: מאיזה תאריך יובאו פקעות (ועוד כל הפקעות הפתוחות). ריק = הכל */
  cutoff?: string;
  /** מסך מול מסך: לכל תחנה / "שחרור" — כמה פקעות בישנה, כמה בחדשה, ודוגמאות למה שחסר או עודף */
  /** מסך פתיחת הפקע: קבצי הזמנה שמחכים בישנה */
  pending?: { files: number; new: number; updated: number; removed: number; opened?: number };
  screens?: Record<string, { old: number; new: number; missing: string[]; extra: string[] }>;
  /** ההשוואה מהריצה המלאה האחרונה (ריצות השינויים בכל דקה רואות רק מה שהשתנה) */
  fullScreens?: { at: string; screens: Record<string, { old: number; new: number; missing: string[]; extra: string[] }> };
  pendingMapping: string[];
  /** מחסן מבלטים: כמה DOT עודכנו מסיכום הישנה */
  dies?: number;
  /** מחסן מבלטים: כמה שורות פקע־מבלט נשמרו מרשימת הישנה */
  dieUses?: number;
  /** מחסן צבע: שורות פנטון מהפקעות הישנות (שלוש שנים) */
  pantoneUses?: number;
  /** מסכי התחנות בישנה: כמה שורות קיבלו את הכמות שהמסך הישן מציג */
  stationQty?: number;
};
