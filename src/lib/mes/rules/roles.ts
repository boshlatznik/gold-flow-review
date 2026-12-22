/**
 * סביבת ניהול לפי תפקיד. מנהל (members.role = manager) מקבל תפקיד אחד או כמה (members.roles); הוא רואה את האיחוד.
 * • owner (בעלים): הכל, כולל אנשים ותפקידים.
 * • sales (מכירות): הצעות מחיר, הלקוחות שהוא הסוכן שלהם, והעבודות שלהם.
 * • print (הדפסה): פנטונים, מחסן צבע, פורמולות, יתרות, העבודות בתחנת ההדפסה.
 * • production (ייצור): מבלטים, פתיחה ושחרור, רצפה, ניתוב, גאנט.
 * • admin (אדמיניסטרטיבי): אנשים, משלוחים, מיילים לאישור, קליטת הזמנות, שחרור פקע (בעלים 16.11), ניהול שוטף.
 * • prepress (קדם דפוס): מבלטים חדשים לאישור (גם מהמייל), מחסן המבלטים, הוראות לפקע, ניהול → שלבים, שחרור פקע (בעלים 17.11).
 * משותף לכל מנהל: שאילתא וסטטוס — מכירות רק על הלקוחות שלו, השאר על הכל.
 * עובד (operator): כמו היום — רק המכונות שלו. מה שלא בתפקיד לא מופיע בתפריט ולא נפתח בכתובת.
 */
import { grantOfPath, hasGrant } from "@/modules/registry";
import { moduleActive, ownerOfRoute, ownerOfTab } from "@/lib/platform/module-registry";

export type ManagerRole = "owner" | "sales" | "print" | "production" | "admin" | "prepress";
export const MANAGER_ROLES: ManagerRole[] = ["owner", "sales", "print", "production", "admin", "prepress"];
export const ROLE_LABEL: Record<ManagerRole, string> = {
  owner: "בעלים",
  sales: "מנהל מכירות",
  print: "מנהל הדפסה",
  production: "מנהל ייצור",
  admin: "מנהל אדמיניסטרטיבי",
  prepress: "מנהל קדם דפוס",
};
export const ROLE_HINT: Record<ManagerRole, string> = {
  owner: "הכל, כולל אנשים ותפקידים",
  sales: "הצעות מחיר, הלקוחות שלו והעבודות שלהם",
  print: "פנטונים, מחסן צבע, עבודות בהדפסה",
  production: "מבלטים, שחרור, רצפה, ניתוב",
  admin: "אנשים, משלוחים, מיילים לאישור, קליטת הזמנות, שחרור פקע",
  prepress: "מבלטים חדשים (גם מהמייל), מחסן המבלטים, הוראות לפקע, שלבים, שחרור פקע",
};

/** trial: מפעל ניסיון (קונה מבחוץ) — אף מסך של המערכת לא נפתח לו; הוא עובד ב־/trial בלבד */
export type Who = { role: "manager" | "operator"; roles?: ManagerRole[]; trial?: unknown; salesAgent?: boolean; partnerId?: string; modules?: readonly string[]; modulesOff?: readonly string[]; grants?: readonly string[] };

/**
 * משתמש של ספק חיצוני (בעלים 10.11): רק התחנה שלו, סריקת המשטחים שלו, וחתימה על התעודות שלו.
 * כל שאר המסכים לא נפתחים לו, גם לא בכתובת. בשרת — requireMember בלי { partner: true } דוחה אותו.
 */
export const PARTNER_SCREENS = ["/centers", "/station", "/queue", "/ship-scan", "/supplier-sign", "/learn"];

export function isPartner(who: Who): boolean {
  return Boolean(who.partnerId);
}

export function rolesOf(raw: string | null | undefined): ManagerRole[] {
  return String(raw ?? "")
    .split(",")
    .map((r) => r.trim())
    .filter((r): r is ManagerRole => (MANAGER_ROLES as string[]).includes(r));
}

export function hasRole(who: Who, ...want: ManagerRole[]): boolean {
  if (who.role !== "manager") return false;
  const mine = who.roles ?? [];
  return mine.includes("owner") || want.some((r) => mine.includes(r));
}

/**
 * מי מחזיר תעודה ל"הונפקה" (ביטול קבלה / "לא נמסרה"): הבעלים ומנהל אדמיניסטרטיבי (משלוחים). המסך מראה את הכפתור רק להם,
 * והשרת בודק אותו דבר (P00010/26, הבעלים 16.12: הכפתור הופיע לכל מנהל, והשרת דחה כל מי שאינו בעלים בהודעה על "מכשירי הנהגים").
 */
export function canUndoDelivery(who: Who): boolean {
  return hasRole(who, "admin");
}
export const UNDO_DELIVERY_REFUSED =
  "החזרה ל״הונפקה״ שמורה לבעלים ולמנהל אדמיניסטרטיבי. מה עושים: מבקשים מהם להחזיר, או שהבעלים מוסיף לכם את התפקיד „מנהל אדמיניסטרטיבי” בהגדרות ← אנשים והרשאות";

/**
 * סריקת משטחים לתעודת משלוח: מנהל המחסן (משתמש, 19.10.2026: "מנהל משלוחים הוא מנהל מחסן — גם מנהל אדמיניסטרציה וגם מנהל ייצור"),
 * או עובד שמשויך למכונה בתחנת "ממתין למשלוח"
 */
export function canScanPallets(who: Who, machines: { centerId: string }[]): boolean {
  // ספק: רק המשטחים שיצאו מהמכונה שלו (נבדק בכל סריקה)
  if (isPartner(who)) return true;
  if (hasRole(who, "admin", "production")) return true;
  return who.role === "operator" && machines.some((m) => m.centerId === "ship");
}

/**
 * חתימה על כמה תעודות בטלפון המחסן: מי שסורק משטחים — מנהל אדמיניסטרציה / ייצור, הבעלים, ועובד בתחנת "ממתין למשלוח"
 * (בעלים 17.11.2026, על מוטי: "בתפריט של מוטי אין חתימה על תעודות צריך להיות לו חתימה מרוכזת וכל האפשרויות").
 * ספק חיצוני — לא: הוא חותם רק על שלו, ב־/supplier-sign
 */
export function canSignNotes(who: Who, machines: { centerId: string }[]): boolean {
  if (isPartner(who) || who.trial) return false;
  return canScanPallets(who, machines);
}

/** מכירות בלבד (בלי תפקיד שרואה הכל): השאילתא והלקוחות מצומצמים ללקוחות שהוא הסוכן שלהם */
export function salesOnly(who: Who): boolean {
  if (who.role !== "manager") return false;
  const mine = who.roles ?? [];
  return mine.includes("sales") && !mine.some((r) => r === "owner" || r === "production" || r === "admin" || r === "print" || r === "prepress");
}

/**
 * דיווח מעל היתרה בתחנה (תווית מיכל, משטח) — באישור מנהל, בכל התחנות (בעלים 3.11: "צריך באישור מנהל לדווח יותר (בכל התחנות)").
 * מי שמחובר כמנהל מאשר במקום. מנהל מכירות בלבד לא נכנס לרצפה.
 */
export function canApproveOver(who: Who): boolean {
  return who.role === "manager" && !salesOnly(who);
}

/** הדפסה מהשאילתא: שלטים ומדבקות (בעלים 3.11: "שאילתא למנהל ייצור תוכל להדפיס את כל ההדפסות בתנועות"). כמו בסריקת משטחים: מנהל המחסן הוא ייצור ואדמיניסטרציה */
export function canPrintFromQuery(who: Who): boolean {
  return hasRole(who, "production", "admin");
}

/** כל מנהל (כל תפקיד): שאילתא וסטטוס */
const ANY: ManagerRole[] = ["sales", "print", "production", "admin", "prepress"];

/**
 * המסכים לפי כתובת (הקידומת הארוכה קודם). "*" = גם עובד (המכונות שלו נבדקות במסך עצמו).
 * בעלים — הכל, ולכן לא מופיע ברשימות.
 */
const SCREENS: [string, ManagerRole[] | "*" | "all"][] = [
  // משימות: כל אחד — ורואה רק את שלו (עובד: התחנות שלו; מנהל: הכל)
  ["/tasks", "all"],
  // נוכחות (מודול attendance, הבעלים 8.12.2026): ההחתמה מהטלפון לכל מי שבמפעל (השרת בודק שהוא מחתים ב־GOLD FLOW); ניהול שעות (/hours) — אדמיניסטרציה ובעלים
  ["/punch", "all"],
  ["/hours", ["admin"]],
  ["/queue", "*"],
  ["/station", "*"],
  ["/centers", "*"],
  ["/trace", "*"],
  // מסלול הפקע — מה שה־QR בשלט המשטח ובתווית המיכל פותח (בעלים 29.10; QA 13.12: בלי שורה כאן נפתח רק לבעלים, והשרת jobFlow פתוח לכל חבר במפעל)
  ["/f", "*"],
  ["/floor", "*"],
  ["/lookup", ANY],
  // מרכז ההדרכה (מדריך, סרטונים): כל מי שנכנס לאתר — מנהל רואה את מדריכי התפקידים שלו, עובד / מחסנאי / ספק / סוכן / מחתים את מדריך
  // השטח שלו בשפה שלו (הבעלים 16.12.2026: "הוראות ההפעלה ... לכל התפקידים הקיימים"; rules/learn.ts audiencesOf)
  ["/learn", "all"],
  ["/live", ["print", "production", "admin"]],
  ["/brief", ["production", "admin"]],
  // רכש היום (רכש, חלק 1 — בעלים 16.11): אדמיניסטרציה ובעלים; מנהל הייצור — סימון "הגיע" / "לא צריך", בלי ספק ומחיר
  ["/purchasing", ["admin", "production"]],
  // עבודה אצל ספקים (ext_po, 9.12): הזמנות העבודה לספקים — אדמיניסטרציה, ייצור ובעלים (אישור ושליחה — אדמיניסטרציה ובעלים, בשרת)
  ["/ext-po", ["admin", "production"]],
  // PURCHASING-V2 (1.12): דרישות וספקים — גם למנהל הדפוס (בלי מחירים; המשימה "להזמין חומר לפקע" שלו)
  ["/purchasing/requisitions", ["admin", "production", "print"]],
  ["/purchasing/suppliers", ["admin", "production", "print"]],
  // קבלת סחורה (רכש, חלק 5): מנהל אדמיניסטרציה וייצור, ובעלים — ועוד כל מי שסומן "מחסנאי" בכרטיס העובד (registry grants), גם עובד ומשתמש של ספק חיצוני
  ["/receive", ["admin", "production"]],
  ["/chart", ["production"]],
  ["/gantt", ["production"]],
  ["/dies", ["production", "prepress"]],
  // שחרור — גם למנהל אדמיניסטרציה (בעלים 16.11: "כן"), עם המסכים שהוא ממשיך אליהם: ניתוב, גיליון והוראות לשלבים
  // וגם למנהל קדם דפוס (בעלים 17.11: "מנהל קדם דפוס יראה גם מסך שחרור בקיצורי הבית"), עם אותם מסכי המשך
  ["/release", ["production", "admin", "prepress"]],
  // פתיחת פקע: ייצור, אדמיניסטרציה, וקדם דפוס (משתמש, 16.10.2026)
  ["/open", ["production", "admin", "prepress"]],
  // אשף פתיחת פקע (rules/job-wizard.ts): אותם תפקידים כמו פתיחה ושחרור — הוא מבצע את שניהם
  ["/wizard", ["production", "admin", "prepress"]],
  ["/route", ["production", "admin", "prepress"]],
  ["/traits", ["production", "print", "prepress", "admin"]],
  ["/sheet", ["production", "admin", "prepress"]],
  ["/printed", ["production", "admin"]],
  // מחסן הצבע: הדפסה, וגם קדם דפוס (משתמש, 16.10.2026)
  ["/inks", ["print", "prepress"]],
  ["/quote", ["sales"]],
  // קדם דפוס — סידור סכינים (GOLD-NEST, 19.10.2026): לקדם דפוס ולבעלים
  ["/die-layout", ["prepress"]],
  ["/customers", ["sales", "admin"]],
  // ניהול פריטים ומק״טים (בעלים 25.10.2026): מי שפותח הצעות, הזמנות ופקעות
  ["/items", ["sales", "admin", "production", "prepress"]],
  ["/order-print", ["admin", "sales"]],
  // פתיחת הזמנה: אדמיניסטרציה, ומנהל מכירות — רק ללקוחות שלו (בעלים 1.11.2026, הזמנה חוזרת מחשבשבת: "שתי האפשרויות")
  ["/order", ["admin", "sales"]],
  // הזמנות (הבעלים 14.12.2026, חלופה A שלב 4): טבלת ההזמנות יצאה מהגדרות ← "הזמנות" למסך משלה — בדיוק מי שראה את הלשונית
  // (MANAGE_TABS.orders: אדמיניסטרציה ובעלים). ‎/manage?tab=orders‎ מפנה לכאן
  ["/orders", ["admin"]],
  // ארוחות — העבודה היומית (שלב 5): ההזמנות של היום, ארוחות אחרי סגירה והדוח — יצאו מהגדרות ← ארוחות. בדיוק MANAGE_TABS.meals
  // (אדמיניסטרציה ובעלים), והמסך של מודול meals (registry screens) — כשהמודול כבוי לא נפתח, כמו הלשונית
  ["/meals", ["admin"]],
  ["/approvals", ["admin"]],
  // מרכז תפעול (CTO 30.11, "סמנכ"ל תפעול"): בעלים ואדמיניסטרציה — קריאה בלבד, וגם בשרת (api/ops requireRole)
  ["/ops", ["admin"]],
  // תקלות (הבעלים 10.12.2026, src/lib/incidents): בעלים ואדמיניסטרציה של המפעל — וגם בשרת (incidents/api requireRole); בעל הפלטפורמה רואה הכול
  ["/incidents", ["admin"]],
  // הורדות (הבעלים 2.12.2026: "כל ההורדות במקום אחד"): GOLD FLOW Server, אפליקציית הנהג, אפליקציית הטאבלט — בעלים ואדמיניסטרציה, גם בשרת
  ["/downloads", ["admin"]],
  // ייבוא נתוני התקנה (the owner 8.12): לקוחות, פריטים ומבלטים מקובץ — בעלים ואדמיניסטרציה, וגם בשרת (api/data-import requireRole)
  ["/setup/import", ["admin"]],
  // מספור (CTO 9.12): איפה כל סדרה ממשיכה — בעלים ואדמיניסטרציה, וגם בשרת (api/numbering-settings requireRole)
  ["/setup/numbering", ["admin"]],
  ["/ship", ["admin"]],
  // סריקת משטחים במחסן (משתמש, 19.10.2026): עובד בתחנת "ממתין למשלוח", מנהל אדמיניסטרציה ומנהל ייצור — canScanPallets, גם בשרת
  ["/ship-scan", "*"],
  // חתימה על כמה תעודות בטלפון (בעלים 12.11.2026, 17.11.2026): כמו סריקת משטחים — canSignNotes, גם בשרת (api/sign-many)
  ["/ship-sign", "*"],
  // סידור משלוחים, יום ושבוע (בעלים 17.11): מנהל המחסן (אדמיניסטרציה / ייצור) והבעלים, גם מ"היום"
  ["/dispatch", ["admin", "production"]],
  // DISPATCH-V2, האפליקציה לפי תפקיד (the owner 1.12): הבית של המחסנאי — כמו סריקת משטחים (canScanPallets, גם בשרת); הסדרן כמו /dispatch, והבעלים
  ["/m/warehouse", "*"],
  // the one app (the owner 2.12): what the phone keeps until sent — for whoever uses the app's scan flows
  ["/m/queue", "*"],
  // the office home of the one app (the owner 2.12): sales and prepress too — each tile still asks canOpen
  ["/m", ["admin", "production", "sales", "prepress"]],
  // קדם דפוס — רק לשונית השלבים (בעלים 2.11.2026)
  ["/manage", ["admin", "production", "sales", "prepress"]],
];

/** כל קידומות המסכים (למדריכים: לכל מסך יש פרק או שהוא ברשימת הממתינים — rules/learn.ts, learn.test.ts) */
export const SCREEN_PATHS: string[] = SCREENS.map(([prefix]) => prefix);

/** האם המסך הזה נפתח לו. "/" (מסך הבית) — לכולם */
export function canOpen(who: Who, path: string): boolean {
  if (who.trial) return false;
  const clean = path.split("?")[0]!.replace(/\/+$/, "") || "/";
  if (clean === "/") return true;
  // מסך של מודול נפתח רק כשהמודול פעיל במפעל — גם לבעלים. הבעלים של כל כתובת ומה פעיל (כולל התלויות): src/lib/platform/module-registry.ts
  if (!moduleActive(who, ownerOfRoute(clean))) return false;
  // הרשאה של מודול לאדם (מחסנאי): פותחת את המסך שלה גם לעובד ולמשתמש של ספק חיצוני
  const granted = grantOfPath(clean);
  if (granted && hasGrant(who, granted.grant.id)) return true;
  if (isPartner(who)) return PARTNER_SCREENS.some((prefix) => clean === prefix || clean.startsWith(`${prefix}/`) || clean.startsWith(`${prefix}.`));
  // דוחות חשבשבת (בעלים 1.11.2026): בעלים, אדמיניסטרציה, מנהל מכירות — וגם עובד שסומן סוכן (rules/hash-query canHash)
  if (clean === "/hash") return hasRole(who, "admin", "sales") || Boolean(who.salesAgent);
  const hit = [...SCREENS].sort((a, b) => b[0].length - a[0].length).find(([prefix]) => clean === prefix || clean.startsWith(`${prefix}/`) || clean.startsWith(`${prefix}.`));
  if (!hit) return who.role === "manager" && hasRole(who, "owner");
  const [, allowed] = hit;
  if (allowed === "all") return true;
  // מסכי הרצפה: עובד וכל מנהל — חוץ ממנהל מכירות בלבד (הוא רואה את העבודות שלו בשאילתא)
  if (allowed === "*") return !salesOnly(who);
  return hasRole(who, ...allowed);
}

/** לשוניות מסך הניהול לפי תפקיד */
export const MANAGE_TABS: Record<string, ManagerRole[]> = {
  // עברו מההגדרות (חלופה A שלב 4) ונשארים כאן כרשומה של מי שראה אותם — המסך החדש פותח בדיוק להם (manage-nav.test):
  // הזמנות ← /orders (SCREENS "/orders" = אדמיניסטרציה); פקעות ← /lookup (ייצור; ‎/lookup‎ פתוח לכל מנהל)
  orders: ["admin"],
  wos: ["production"],
  // ניקוי הזמנות ישנות (שלב 4): היה כפתור לבעלים בלבד בתוך "הזמנות" — עכשיו פריט משלו ב"מערכת ותחזוקה", בעלים בלבד (וגם בשרת)
  purge: [],
  people: ["admin"],
  // הגדרות תוכנה והתקנה ראשונית — לבעלים בלבד (משתמש, 16.10.2026)
  // השלבים — גם למנהל קדם דפוס, כל מה שבלשונית (בעלים 2.11.2026: "מנהל קדם דפוס יראה גם את שלבים")
  stages: ["prepress"],
  printers: [],
  price: ["sales"],
  legacy: [],
  inbox: ["admin"],
  // סיווג שולחי מיילים: מ־14.12.2026 (הגדרות חלופה A שלב 7) חלק "סיווג שולחים" בתוך "תיבת הזמנות" (‎?tab=partners‎ מפנה לשם); נשאר כאן
  // כרשומה של מי שראה אותו — החלק מוצג בדיוק לו (rules/manage-nav.ts inboxSectionsFor)
  partners: ["admin"],
  ai: [],
  // גיבוי האתר (משתמש, 19.10.2026) — לבעלים בלבד
  backup: [],
  // אפליקציית הטאבלט — הורדה והתקנה (בעלים 29.10.2026)
  tablets: ["production"],
  // משאית: טלפונים, בקשות חיבור והגדרות הסידור במקום אחד (בעלים 17.11). מ־14.12.2026 (הגדרות חלופה A שלב 5) ב־‎/dispatch?view=settings‎
  // (SCREENS "/dispatch" = אותם תפקידים); נשאר כאן כרשומה של מי שראה אותו, ולשני הפריטים שיצאו ממנו:
  trucks: ["admin", "production"],
  // טלפוני סוכני המכירות (הגדרות ← אנשים) והחתימה בוואטסאפ ללקוחות (הגדרות ← חיבורים): היו בתוך "משאית" — אותם תפקידים בדיוק
  agents: ["admin", "production"],
  wasign: ["admin", "production"],
  // איחודים קטנים (הבעלים 14.12.2026, הגדרות חלופה A שלב 6) — כל חלק לאותם תפקידים כמו קודם:
  // שעות העבודה (היו בתוך "שלבים": קדם דפוס ובעלים; השרת saveWorkHours — כמו קודם)
  workhours: ["prepress"],
  // מספור וייבוא לקוחות ופריטים — המסכים /setup/numbering ו־/setup/import בתוך ההגדרות (SCREENS שלהם: אדמיניסטרציה ובעלים)
  numbering: ["admin"],
  import: ["admin"],
  // ארוחות צהריים: תפריט, שעת סגירה, מי מזמין ודוח חודשי (בעלים 11.11.2026)
  meals: ["admin"],
  // מודולים (בעלים 16.11: "בעתיד אני אמכור חלקים מהתוכנה") — לבעלים בלבד
  modules: [],
  // המנוי שלי (הבעלים 8.12.2026): הבעלים של המפעל בלבד
  subscription: [],
  // שרתים (GOLD FLOW Server, docs/specs/gold-flow-server.md §3): "הוספת שרת" ו"נתק שרת" — בעלים ומנהל אדמיניסטרציה
  servers: ["admin"],
  // התראות וואטסאפ למנהלים (הבעלים 2.12.2026): הבעלים עורך, מנהל אדמיניסטרציה רואה את ההגדרות ואת יומן השליחות
  notify: ["admin"],
  // שעון הנוכחות בכניסה (מודול attendance): יצירה, הורדת הדף למחשב ה־XP, החלפת סוד ושעון המחשב
  attendance: ["admin"],
  // פרטי המפעל במסמכים (plant_profile, מיגרציה 0351; CTO 9.12.2026): השם, הח.פ., הכתובת, הלוגו והנמענים — בעלים ומנהל אדמיניסטרציה
  identity: ["admin"],
  // הגדרות חשבשבת (הגדרות ← חיבורים, הבעלים 14.12.2026, חלופה A שלב 2): אלפון הלקוחות והסוכנים עברו לכאן מ"ספקים ולקוחות" (admin) — אותם
  // תפקידים; כלי ההתאמה עברו מ"מערכת ישנה" ונשארים לבעלים בלבד בתוך הלשונית (rules/manage-nav.ts HASH_PANELS). בליבה, לא במודול legacy
  hash: ["admin"],
  // תור ההדפסות (שלב 3): המסמכים והמדבקות שנשלחו, שהיו בתחתית "מדפסות" — אותם תפקידים כמו מדפסות (בעלים בלבד)
  prints: [],
  // בוטים ומפתחות (שלב 7): רשימה בלבד, עם קישור למקום שבו כל מפתח מנוהל — לא הרשאה חדשה. מוצגת למי שרואה לפחות כרטיס בוט אחד:
  // אדמיניסטרציה וייצור (בוט הלוגיסטיקה ב־/dispatch), ובעלים (הכול). השורות: rules/manage-nav.ts BOT_KEYS / botKeysFor
  bots: ["admin", "production"],
};

export function canTab(who: Who, tab: string): boolean {
  if (isPartner(who)) return false;
  // לשונית של מודול נראית רק כשהמודול פעיל במפעל — גם לבעלים (src/lib/platform/module-registry.ts)
  if (!moduleActive(who, ownerOfTab(tab))) return false;
  return hasRole(who, ...(MANAGE_TABS[tab] ?? []));
}

