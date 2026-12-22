/**
 * תפריט הניהול במחשב (בעלים + Grok, 25.10.2026): שני רבדים — פס של 5 אייקונים (64) ולוח עם הילדים של הקבוצה (200).
 * כאן הכללים בלבד (גם לבדיקות): הקבוצות והפריטים בעברית ובאנגלית, מה כל תפקיד רואה (canOpen כמו היום — בלי שינוי
 * בהרשאות), לאן לחיצה על אייקון מובילה, איזה פריט מסומן בכל כתובת, איפה יש תפריט, ומתי הנקודה דולקת.
 * הרכיב: components/admin-frame.tsx; המסגרת: routes/_app.tsx.
 */
import type { MachineRef } from "@/lib/mes/catalog";
import { moduleActive, ownerOfNav } from "@/lib/platform/module-registry";
import { canOpen, canScanPallets, canSignNotes, canTab, type Who } from "./roles";

export type NavLang = "he" | "en";
export type NavGroupId = "today" | "jobs" | "floor" | "docs" | "plant";
type Text = Record<NavLang, string>;

export type NavItem = {
  id: string;
  label: Text;
  to: string;
  search?: Record<string, string>;
  /** מעבר ל־canOpen(to): לשונית של /manage, סריקת משטחים (לפי המכונות) */
  tab?: string;
  scan?: boolean;
};

export type NavGroup = {
  id: NavGroupId;
  label: Text;
  /** לחיצה על האייקון (Grok): היום → המשטח, פקע → שאילתא, רצפה → תורים, מסמכים → תעודות, מפעל → הגדרות */
  home: string;
  items: NavItem[];
};

export const NAV: NavGroup[] = [
  {
    id: "today",
    label: { he: "היום", en: "Today" },
    home: "/floor",
    items: [
      { id: "order", label: { he: "פתיחת הזמנה", en: "New order" }, to: "/order" },
      // הזמנות (הבעלים 14.12.2026, חלופה A שלב 4): הטבלה יצאה מההגדרות — אדמיניסטרציה ובעלים, כמו הלשונית
      { id: "orders", label: { he: "הזמנות", en: "Orders" }, to: "/orders" },
      { id: "approvals", label: { he: "ממתין לאישור", en: "Awaiting approval" }, to: "/approvals" },
      { id: "tasks", label: { he: "משימות", en: "Tasks" }, to: "/tasks" },
      { id: "ops", label: { he: "מרכז תפעול", en: "Ops center" }, to: "/ops" },
      { id: "incidents", label: { he: "תקלות", en: "Incidents" }, to: "/incidents" },
      { id: "purchasing", label: { he: "רכש היום", en: "Purchasing" }, to: "/purchasing" },
      { id: "receive", label: { he: "קבלת סחורה", en: "Receive goods" }, to: "/receive" },
      { id: "ext-po", label: { he: "הזמנות לספקים", en: "Supplier orders" }, to: "/ext-po" },
      { id: "brief", label: { he: "סיכון אספקה", en: "Delivery risk" }, to: "/brief" },
      { id: "inbox", label: { he: "תיבת הזמנות", en: "Order inbox" }, to: "/manage", search: { tab: "inbox" }, tab: "inbox" },
      // ארוחות צהריים (בעלים 15.11: כפתור במסך הראשי) — אדמיניסטרציה ובעלים. מ־14.12.2026 (הגדרות חלופה A שלב 5) המסך היומי /meals;
      // התפריט וההגדרות — הגדרות ← ארוחות
      { id: "meals", label: { he: "ארוחות", en: "Lunch" }, to: "/meals" },
      // נוכחות (מודול attendance, הבעלים 8.12.2026) — אדמיניסטרציה ובעלים
      { id: "attendance", label: { he: "ניהול שעות", en: "Hours" }, to: "/hours" },
    ],
  },
  {
    id: "jobs",
    label: { he: "פקע", en: "Jobs" },
    home: "/lookup",
    items: [
      { id: "open", label: { he: "פתיחת פקע", en: "Open job" }, to: "/open" },
      { id: "wizard", label: { he: "אשף פתיחת פקע", en: "WO wizard" }, to: "/wizard" },
      { id: "release", label: { he: "שחרור", en: "Release" }, to: "/release" },
      { id: "lookup", label: { he: "שאילתא", en: "Job lookup" }, to: "/lookup" },
      { id: "printed", label: { he: "עבודות שנסגרו", en: "Closed jobs" }, to: "/printed" },
    ],
  },
  {
    id: "floor",
    label: { he: "רצפה", en: "Floor" },
    home: "/centers",
    items: [
      { id: "queues", label: { he: "תורים", en: "Queues" }, to: "/centers" },
      { id: "live", label: { he: "זמן אמת", en: "Live" }, to: "/live" },
      { id: "gantt", label: { he: "גאנט", en: "Gantt" }, to: "/gantt" },
      { id: "chart", label: { he: "לוח בקרה", en: "Dashboard" }, to: "/chart" },
    ],
  },
  {
    id: "docs",
    label: { he: "מסמכים", en: "Documents" },
    home: "/ship",
    items: [
      { id: "quote", label: { he: "הצעת מחיר", en: "Quotes" }, to: "/quote" },
      { id: "customers", label: { he: "לקוחות", en: "Customers" }, to: "/customers" },
      { id: "items", label: { he: "פריטים", en: "Items" }, to: "/items" },
      { id: "ship", label: { he: "תעודות משלוח", en: "Delivery notes" }, to: "/ship" },
      { id: "hash", label: { he: "חשבשבת", en: "Hashavshevet" }, to: "/hash" },
      { id: "scan", label: { he: "סריקת משטחים", en: "Pallet scan" }, to: "/ship-scan", scan: true },
      { id: "sign", label: { he: "חתימה על תעודות", en: "Sign notes" }, to: "/ship-sign" },
      { id: "price", label: { he: "מחירון", en: "Price book" }, to: "/manage", search: { tab: "price" }, tab: "price" },
    ],
  },
  {
    id: "plant",
    label: { he: "מפעל", en: "Plant" },
    home: "/manage",
    items: [
      { id: "dies", label: { he: "מבלטים", en: "Dies" }, to: "/dies" },
      { id: "inks", label: { he: "צבע", en: "Inks" }, to: "/inks" },
      { id: "prepress", label: { he: "קדם דפוס", en: "Prepress" }, to: "/die-layout" },
      { id: "settings", label: { he: "הגדרות", en: "Settings" }, to: "/manage" },
      { id: "learn", label: { he: "הדרכה", en: "Training" }, to: "/learn" },
      // בעלים בלבד (לא ב־SCREENS של roles — canOpen נותן רק לבעלים)
      { id: "trial", label: { he: "מפעלי ניסיון", en: "Trial plants" }, to: "/trial-plants" },
    ],
  },
];

export const NAV_TEXT: Record<NavLang, { menu: string; attention: string }> = {
  he: { menu: "תפריט הניהול", attention: "יש מה לבדוק" },
  en: { menu: "Management menu", attention: "needs attention" },
};

type NavWho = Who & { machines?: MachineRef[] };

function visible(who: NavWho, item: NavItem): boolean {
  // פריט תפריט של מודול (registry nav) נעלם כשהמודול לא פעיל, גם אם הכתובת שלו בליבה
  if (!moduleActive(who, ownerOfNav(item.id))) return false;
  if (item.scan) return canScanPallets(who, who.machines ?? []);
  if (item.to === "/ship-sign") return canSignNotes(who, who.machines ?? []);
  if (!canOpen(who, item.to)) return false;
  return item.tab ? canTab(who, item.tab) : true;
}

export type ShownGroup = NavGroup & { target: string; targetSearch?: Record<string, string> };

/** המשטח של «היום»: ‎/floor‎; מנהל מכירות בלבד (‎/floor‎ לא בתפקיד שלו) — מסך הבית, שבו מסך הבית לפי התפקיד שלו */
export function todayHome(who: Who): string {
  return canOpen(who, "/floor") ? "/floor" : "/";
}

/**
 * עובד על "/": ישר לבחירת התחנה, בלי מסך ביניים (בעלים 2.11.2026: "במסכי העובדים אין צורך במסך המקדים").
 * עובד שסומן סוכן ואין לו מכונות — לדוחות חשבשבת, שאין לו תחנה לבחור
 */
export function workerHome(who: NavWho): string {
  return !who.machines?.length && canOpen(who, "/hash") ? "/hash" : "/centers";
}

/**
 * הקבוצות והפריטים שהמנהל רואה. קבוצה בלי אף פריט — לא מופיעה («היום» תמיד: המשטח פתוח לכל מנהל). היעד של האייקון:
 * הבית של הקבוצה אם הוא בתפקיד, אחרת הפריט הראשון שבתפקיד.
 */
export function navFor(who: NavWho): ShownGroup[] {
  if (who.role !== "manager") return [];
  const out: ShownGroup[] = [];
  for (const group of NAV) {
    const items = group.items.filter((item) => visible(who, item));
    if (group.id === "today") {
      out.push({ ...group, items, target: todayHome(who) });
      continue;
    }
    if (!items.length) continue;
    const home = items.find((item) => item.to === group.home && !item.search);
    const first = items[0]!;
    out.push(home ? { ...group, items, target: group.home } : { ...group, items, target: first.to, ...(first.search ? { targetSearch: first.search } : {}) });
  }
  return out;
}

const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

/** איזה פריט מסומן בכתובת הזו («אתה נמצא כאן»), כולל מסכי עומק. null — מסך שלא בתפריט */
export function activeOf(path: string, search: Record<string, unknown> = {}): { group: NavGroupId; item: string | null } | null {
  const p = path.replace(/\/+$/, "") || "/";
  if (p === "/" || p === "/floor") return { group: "today", item: null };
  if (under(p, "/manage")) {
    const tab = String(search.tab ?? "");
    if (tab === "inbox") return { group: "today", item: "inbox" };
    if (tab === "price") return { group: "docs", item: "price" };
    return { group: "plant", item: "settings" };
  }
  const table: [string, NavGroupId, string][] = [
    ["/orders", "today", "orders"],
    ["/meals", "today", "meals"],
    ["/order-print", "today", "order"],
    ["/order", "today", "order"],
    ["/approvals", "today", "approvals"],
    ["/tasks", "today", "tasks"],
    ["/brief", "today", "brief"],
    ["/ops", "today", "ops"],
    ["/incidents", "today", "incidents"],
    ["/ext-po", "today", "ext-po"],
    ["/open", "jobs", "open"],
    ["/wizard", "jobs", "wizard"],
    ["/release", "jobs", "release"],
    ["/lookup", "jobs", "lookup"],
    ["/route", "jobs", "lookup"],
    ["/sheet", "jobs", "lookup"],
    ["/traits", "jobs", "lookup"],
    ["/printed", "jobs", "printed"],
    ["/centers", "floor", "queues"],
    ["/queue", "floor", "queues"],
    ["/live", "floor", "live"],
    ["/gantt", "floor", "gantt"],
    ["/chart", "floor", "chart"],
    ["/quote", "docs", "quote"],
    ["/customers", "docs", "customers"],
    ["/items", "docs", "items"],
    ["/hash", "docs", "hash"],
    ["/ship-scan", "docs", "scan"],
    ["/ship-sign", "docs", "sign"],
    ["/trace", "docs", "scan"],
    ["/ship", "docs", "ship"],
    ["/dies", "plant", "dies"],
    ["/inks", "plant", "inks"],
    ["/die-layout", "plant", "prepress"],
    ["/learn", "plant", "learn"],
    ["/trial-plants", "plant", "trial"],
  ];
  const hit = table.find(([prefix]) => under(p, prefix));
  return hit ? { group: hit[1], item: hit[2] } : null;
}

/** מסך הביצוע בתחנה — בלי תפריט, גם במחשב רחב (צריך את כל הרוחב למגע) */
export function showsFrame(who: Who, path: string): boolean {
  return who.role === "manager" && !under(path.replace(/\/+$/, "") || "/", "/station");
}

/** מה מדליק את הנקודה על «היום» — השרת כבר מאפס מה שהתפקיד לא רואה (todayDot); מבלט שממתין — לא */
export type TodayDot = { late: number; waiting: number; overdue: number };

export function dotOn(dot: TodayDot | null | undefined): boolean {
  return Boolean(dot && (dot.late > 0 || dot.waiting > 0 || dot.overdue > 0));
}

/** הספירה ליד פריט בלוח: ממתין לאישור, איחורים בסיכון האספקה, משימות שעבר זמנן */
export function itemCount(dot: TodayDot | null | undefined, item: string): number {
  if (!dot) return 0;
  if (item === "approvals") return dot.waiting;
  if (item === "brief") return dot.late;
  if (item === "tasks") return dot.overdue;
  return 0;
}
