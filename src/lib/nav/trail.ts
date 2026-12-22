import { safeSession } from "@/lib/safe-storage";
/**
 * מסלול המסכים בלשונית (משתמש, 15.10.2026: "אנשים" במסך הבית → ניהול, והחזרה הובילה לתפריט הניהול במקום למסך הבית).
 * כפתור החזרה חוזר למסך שממנו באת. שינוי באותו מסך (לשונית, סינון) אינו צעד — הוא מעדכן את המסך האחרון,
 * כך שהחזרה למסך מחזירה גם ללשונית שהייתה פתוחה. כרטיס פקע בשאילתא ופעולה בדוחות חשבשבת הם כן צעד (stepOf).
 * כניסה מבחוץ (קישור, כתובת שהוקלדה) מתחילה מסלול חדש — ואז החזרה היא ליעד הקבוע של המסך (backTo). רענון שומר את המסלול.
 *
 * לא עושה: לא נוגע בהיסטוריה של הדפדפן; לא בודק תפקיד (Shell בודק לפני שהוא מנווט).
 */

export type Trail = string[];
/**
 * step — ניווט מהקוד (ברירת המחדל). jump — לחיצה על קישור או חיפוש למעלה: מעבר מכוון. back — "אחורה" של הדפדפן.
 * replace — החלפה בהיסטוריה (הפניה של "/", פתיחה אוטומטית של פקע מדויקת).
 * up — הגעה בלי לחיצה למסך שמעל הראש (טעינה מחדש, "אחורה" של הטלפון שטוען דף): יציאה מהמסך שמתחת, לא צעד
 */
export type Visit = "step" | "jump" | "back" | "replace" | "up";

const MAX = 30;
const OUTSIDE = /^\/(login|reset-password)(\/|$)/;

/** הנתיב בלי פרמטרים — "המסך" */
export const screenOf = (href: string) => href.split(/[?#]/)[0]!.replace(/\/+$/, "") || "/";

const LOOKUP_LIST = "/lookup?wo=";

/**
 * צעד במסלול: המסך. חריגים (בעלים 3.11.2026, "חוזר לפעולה האחרונה"): כרטיס פקע בשאילתא — פתיחתו היא פעולה, והחזרה סוגרת
 * אותו לרשימה; בדוחות חשבשבת כל פעולה בכתובת, כמו "פעולה אחורה" שבמסך
 */
function stepOf(href: string): string {
  const screen = screenOf(href);
  const query = href.split("#")[0]!.split("?")[1] ?? "";
  // בית הדוחות הוא אותו מסך עם ובלי ‎v=home‎
  if (screen === "/hash") return `${screen}?${query === "v=home" ? "" : query}`;
  if (screen !== "/lookup") return screen;
  return `${screen}?wo=${new URLSearchParams(query).get("wo") ?? ""}`;
}

/** הגעה לכתובת: fresh = כניסה מבחוץ (לא ניווט בתוך האפליקציה ולא רענון) */
export function trailVisit(trail: Trail, href: string, fresh = false, visit: Visit = "step"): Trail {
  if (OUTSIDE.test(screenOf(href))) return trail;
  if (fresh || !trail.length) return [href];
  const top = trail[trail.length - 1]!;
  // כבר רשום: גם קריאה מהמסך עצמו, אחרי שה־effect רשם אותו
  if (top === href) return trail;
  const prev = trail[trail.length - 2];
  const onPrev = prev !== undefined && stepOf(prev) === stepOf(href);
  const leaves = screenOf(top) !== screenOf(href);
  // לא שני עותקים של אותה כתובת (אחורה בדפדפן, ניקוי חיפוש, חזרה ללשונית): לחיצה הייתה נשארת במקום
  const takeTop = () => (prev === href ? trail.slice(0, -1) : [...trail.slice(0, -1), href]);
  const pop = () => [...trail.slice(0, -2), href];
  // החלפה בהיסטוריה: במקום הראש. "/" שהחזיר למסך שלפניו לא משאיר שני עותקים
  if (visit === "replace") return onPrev && leaves ? pop() : takeTop();
  // יציאה למסך שמעל, גם כשהוא לא רשום לפניו (בעלים 16.11, "כפתור אחורה מעביר אותי ממסך 1 למסך 2": הסריקה נטענה מחדש,
  // "אחורה" של הטלפון טען את התעודות — והחץ בתעודות חזר לסריקה). המסך שמתחת יוצא מהמסלול
  if (visit === "up") return onPrev ? pop() : takeTop();
  // לשונית או סינון באותו מסך — לא צעד. מעבר מכוון כן (שני פריטים של ‎/manage‎ בתפריט, חיפוש למעלה)
  if (visit !== "jump" && stepOf(top) === stepOf(href)) return takeTop();
  // "אחורה" של הדפדפן, או יציאה מהקוד למסך שמעליו (אישור בניתוב → השחרור, סיום בתחנה → התור) — לא צעד חדש
  if (onPrev && (visit === "back" || (visit === "step" && leaves))) return pop();
  // סגירת כרטיס לרשימה: לא צעד, גם כשנפתח מקישור והרשימה לא הייתה במסלול — אחרת החזרה הייתה פותחת אותו שוב
  if (visit === "step" && stepOf(href) === LOOKUP_LIST && screenOf(top) === "/lookup") return onPrev ? pop() : takeTop();
  return [...trail, href].slice(-MAX);
}

/** המסך שממנו באת (עם הלשונית / הסינון שהיו בו), או null */
export function cameFrom(trail: Trail): string | null {
  return trail.length >= 2 ? trail[trail.length - 2]! : null;
}

const KEY = "gf-trail";
export function readTrail(): Trail {
  try {
    const v = JSON.parse(safeSession.getItem(KEY) ?? "[]");
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
export function writeTrail(trail: Trail): void {
  try {
    safeSession.setItem(KEY, JSON.stringify(trail));
  } catch {
    // אין אחסון — החזרה תלך ליעד הקבוע
  }
}

let lastIndex: number | null = null;
let jumpScreen = "";

/** מעבר מכוון: המסך הבא הוא צעד חדש, גם אם הוא המסך הקודם (בעלים 3.11.2026: לחיצה ראשונה = הפעולה האחרונה) */
export function jumpTo(to: string): void {
  jumpScreen = screenOf(to);
}

/**
 * לחיצה על קישור למסך אחר היא מעבר מכוון (התפריט, הפעמון, קישור לפקע); בתוך מסך — רק פריט בתפריט (שני פריטים של ‎/manage‎).
 * כל לחיצה אחרת מבטלת סימון קודם: אייקון בפס שרק פתח את הלוח הצף לא נשאר "מעבר" לניווט הבא
 */
export function watchLinks(): () => void {
  const onClick = (e: MouseEvent) => {
    jumpScreen = "";
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || !(e.target instanceof Element)) return;
    const link = e.target.closest<HTMLAnchorElement>("a[href]");
    if (!link || link.target || link.origin !== window.location.origin) return;
    if (link.pathname !== window.location.pathname || link.closest(".admin-side")) jumpTo(link.pathname);
  };
  document.addEventListener("click", onClick, true);
  return () => document.removeEventListener("click", onClick, true);
}

/**
 * המסך שמעל כל מסך (ה־backTo שלו, מ־Shell). נשמר גם בלשונית: אחרי טעינה מחדש (קיצור בטלפון, עדכון גרסה, "אחורה" של
 * הטלפון שטוען דף) המסך הקודם כבר לא מצויר, ובלי זה לא ידוע שהוא מתחת למסך הזה (בעלים 16.11)
 */
const parents = new Map<string, string>();
const PARENTS_KEY = "gf-parents";
export function noteParent(screen: string, parent: string): void {
  if (parents.get(screen) === parent) return;
  parents.set(screen, parent);
  try {
    const kept = JSON.parse(safeSession.getItem(PARENTS_KEY) ?? "{}") as Record<string, string>;
    kept[screen] = parent;
    safeSession.setItem(PARENTS_KEY, JSON.stringify(kept));
  } catch {
    // אין אחסון — רק מה שצויר בדף הזה
  }
}
export function parentOf(screen: string): string | undefined {
  const known = parents.get(screen);
  if (known !== undefined) return known;
  try {
    const kept = JSON.parse(safeSession.getItem(PARENTS_KEY) ?? "{}") as Record<string, unknown>;
    return typeof kept[screen] === "string" ? kept[screen] : undefined;
  } catch {
    return undefined;
  }
}

/**
 * המסלול כשהכתובת הזו בראשו, גם לפני שנרשמה (המסך מצויר לפני ה־effect). index — המקום בהיסטוריה: אותו מקום = החלפה, נמוך יותר = אחורה.
 * ניווט מהקוד למסך אחר שאינו מעל המסך הזה הוא פעולה קדימה, גם אם הוא המסך הקודם (פתיחה → שחרור, הזמנה נשמרה → פתיחה)
 */
export function trailAt(href: string, index: number, fresh = false): Trail {
  const trail = readTrail();
  const here = trail.length ? screenOf(trail[trail.length - 1]!) : "";
  const parent = parentOf(here);
  const forward = Boolean(parent) && here !== screenOf(href) && parent !== screenOf(href);
  const up = Boolean(parent) && here !== screenOf(href) && parent === screenOf(href);
  const visit: Visit = index === lastIndex ? "replace" : lastIndex !== null && index < lastIndex ? "back" : forward || jumpScreen === screenOf(href) ? "jump" : up ? "up" : "step";
  return trailVisit(trail, href, fresh, visit);
}

export function recordVisit(href: string, index: number, fresh = false): void {
  writeTrail(trailAt(href, index, fresh));
  lastIndex = index;
  jumpScreen = "";
}

/** הטעינה הראשונה של הלשונית: רענון / אחורה של הדפדפן — ממשיכים; כל השאר — כניסה מבחוץ */
export function freshLoad(): boolean {
  try {
    const nav = performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined;
    return !(nav && (nav.type === "reload" || nav.type === "back_forward"));
  } catch {
    return true;
  }
}
