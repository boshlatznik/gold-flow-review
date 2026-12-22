/**
 * מודולים — חלקים של GOLD FLOW שנמכרים ונפתחים לכל מפעל בנפרד (בעלים 16.11.2026: "זה הכל כמודול נפרד. בעתיד אני אמכור חלקים
 * מהתוכנה, תתכנן בהתאם").
 *
 * הכללים:
 * - כל מודול בתיקייה משלו (src/modules/<id>): כללים טהורים, שרת, פונקציות למסך, רכיבים. הליבה (src/lib/mes, src/routes,
 *   src/components) לא מייבאת מתוך מודול, חוץ מ"שקעים" מתועדים. שקע בשרת הוא קובץ קטן בליבה שבודק שהמודול דולק במפעל
 *   (plantHasModule ב־lib/mes/api/core.ts — בדיקה אחת, לא שאילתה פרטית) ורק אז טוען את המודול.
 *   הרשימה המלאה (scripts/module-boundary.test.mjs נכשל על ייבוא שלא כאן, ועל שקע שלא רשום כאן):
 *   רכש:
 *     lib/mes/subcontract-hook.ts     אירוע ברצפה אחרי שנשמר: פקע עברה לשלב הבא → טיוטה לקבלן משנה (רכש חלק 7), ושלב נייר שהסתיים → יציאה ממלאי הנייר (server/paper.server),
 *                                     וחוסר בח״צ להצמדה → דרישת רכש / הצמדה שהסתיימה → יציאה ממלאי הח״צ (server/requisitions.server, PURCHASING-V2)
 *     lib/mes/purchase-req-hook.ts    הטיק של דרישות הרכש מה־cron: מעבר למשרד בשעה שנקבעה, והחישוב המלא בלילה (server/requisitions.server)
 *     components/job-card.tsx         הנייר של הפקע בכרטיס הפקע: יש במלאי / הוזמן / חסר (ui/job-paper), והח״צ להצמדה עם "להזמין" (ui/job-board, PURCHASING-V2); lazy, רק כשהמודול דולק
 *     lib/mes/app-receive-hook.ts     האפליקציה האחת: קבלת סחורה מהתור של הטלפון (receive.scan) → אותה קבלה כמו מסך הסריקה (server/receive-scan.server)
 *     lib/mes/purchase-hash-hook.ts   הקליטה האוטומטית לחשבשבת: הזמנות רכש בתור → hash-sync.ps1 (20.11)
 *     lib/mes/purchase-ext-hook.ts    ניתוב לספק חיצוני (ext-route, ext-shipments): מצב הזמנת הרכש של היעד, שורה בטיוטת הספק, מספר ההזמנה
 *     lib/mes/hash-query.server.ts    סוג השאילתה purchasing בפרוטוקול של הסוכן: הקריאה התקופתית והתשובה → server/apply.server
 *     lib/mes/rules/hash-query.ts     הטיפוסים של אותה שאילתה (rules/status, טהור)
 *     lib/mes/api/materials.ts        מה התחנה רואה על בקשת חומר (rules/status, טהור), רק כשהמודול דולק
 *     components/materials-panel.tsx  הרכיב שמציג את זה בהיסטוריית חומרי העזר (ui/station-status)
 *   ארוחות:
 *     components/mes-ui.tsx           MealBar במסך התחנה (lazy, רק כשהמודול דולק)
 *     routes/_app/manage.tsx          MealsAdminPanel, הלשונית meals בניהול (lazy, דרך tabs)
 *     routes/_app/meals.tsx           המסך היומי ‎/meals‎ (ui/daily-page; הקובץ הוא רק הכתובת, canOpen מסרב כשהמודול כבוי)
 *     lib/mes/print-agent.server.ts   הפקס למסעדה דרך סוכן ההדפסה (server/fax.server)
 *     routes/api/meals-bot/$.ts       הכתובת של בוט הארוחות (server/bot.server, מסרב כשהמודול כבוי)
 *     routes/api/control/$.ts         הטיק של אוטומציית הארוחות כל 5 דקות (server/automation.server, מדלג על מפעל שהמודול כבוי בו)
 *     routes/api/meals-relay/$.ts     הכתובת של ה־worker של הוואטסאפ (server/relay.server, מדלג על מפעל שהמודול כבוי בו)
 *   התראות וואטסאפ למנהלים (notify, הבעלים 2.12.2026):
 *     routes/_app/manage.tsx          NotifyPanel, הלשונית notify בניהול (lazy, דרך tabs)
 *     routes/_app/index.tsx           MyNotifyCard, המתג האישי של מנהל להתראות וואטסאפ במסך הבית (lazy, רק כשהמודול דולק)
 *     routes/api/control/$.ts         הטיק של ההתראות, יחד עם טיק הארוחות כל 5 דקות (server/notify.server, מדלג על מפעל שהמודול כבוי בו)
 *   עבודה אצל ספקים (ext_po, הבעלים 9.12.2026):
 *     lib/mes/ext-job-hook.ts         אחרי שחרור / מעבר שלב / ניתוב / שמירת מאפיינים / שינוי נתיב: הזמנות העבודה של הפקע לספקים (server/job-po.server),
 *                                     והספק שנבחר לשלב לניתוב האוטומטי ב־ensureExtRoutes
 *     components/job-card.tsx         הספק של כל שלב "אצל ספק" בפקע, וההזמנות שלה (ui/job-suppliers, lazy, רק כשהמודול דולק)
 *     routes/_app/centers.index.tsx   פורטל הספק: ההזמנות שנשלחו לספק של המשתמש (ui/supplier-orders, lazy)
 *   נוכחות (attendance, הבעלים 8.12.2026):
 *     routes/_app/manage.tsx          AttendanceDevicesPanel, הלשונית attendance בניהול (lazy, דרך tabs)
 *     components/manage-people.tsx    MemberAttendanceFields, מספר העובד בעדכנית ואיפה הוא מחתים בכרטיס העובד (lazy, רק כשהמודול דולק)
 *     components/mes-ui.tsx           ClockScanButton, "סריקת שעון" בראש כל מסך לעובד שמחתים ב־GOLD FLOW (lazy, רק כשהמודול דולק; הבעלים 13.12)
 *     routes/login.tsx                ClockSignIn, הלשונית "עובד · סריקת שעון" בכניסה + parseClockLink (השרת מסרב כשהמודול כבוי)
 *     routes/_app.tsx                 EnrollPage guest (עצל): רישום טלפון בלי כניסה לעובד שמחתים בלבד (הבעלים 16.12; השרת בודק את הקישור)
 *     lib/auth/qr-login.server.ts     תוסף Better Auth שפותח את ההתחברות אחרי הסריקה + הזיהוי בטלפון (server/qr-login.server)
 *     lib/mes/gold-server-kiosk.server.ts  שעון הכניסה מהשרת (GET /api/server/kiosks, הבעלים 13.12): הסוד של כל שעון למחשב השרת (server/code.server, נטען רק אחרי שבדקנו שהמודול דולק)
 *     lib/mes/gold-server-lumen.server.ts  הגשר לשעון לומן מהשרת (POST /api/server/lumen-punches, הבעלים 15.12): ההחתמות מהשעון (server/lumen.server, נטען רק אחרי שבדקנו שהמודול דולק)
 *     lib/mes/login-gate-hook.ts      כניסה לאתר לפי השעון (הבעלים 14.12): ה־middleware של ההתחברות ו־bootstrap מגיעים לשער רק דרכו; טוען את
 *                                     server/login-gate.server רק כשהמודול דולק והמתג של המפעל דלוק
 *     components/login-gate.tsx       מסך "לא החתמת כניסה" והשאלה "להישאר מחובר בשם <שם>?" (keepThisSession מ־api; מופיע רק כשהשער סירב)
 *     routes/api/control/$.ts         הטיק של חריגי הנוכחות כל 5 דקות: משימה יומית לאדמיניסטרציה והתראות לקבוצת הוואטסאפ (server/alerts-tick.server, מדלג על מפעל שהמודול כבוי בו)
 *   מערכת ישנה (legacy):
 *     routes/_app/manage.tsx          LegacySyncPanel, הלשונית legacy בניהול (lazy, דרך tabs)
 *     lib/mes/legacy-sync-hook.ts     הכתובת של סוכן הסנכרון (/api/legacy-sync): מזהה את המפעל לפי המפתח, מסרב כשהמודול כבוי, ורק אז טוען את המודול
 *   מפעלי ניסיון (trial_demo, 8.12.2026 — מודול של הפלטפורמה, לא של מפעל: ראו PLATFORM_MODULES למטה):
 *     lib/mes/trial-hook.ts           הקול היחיד של הליבה למודול: קריאת קובץ של מפעל ניסיון (takeTrialReading / finishTrialReading), הריצה הלילית,
 *                                     מפעל ה־OUT של המיילים, ושחזור סיסמה של קונה — כולם בעצלות; ומתג הפתיחה TRIAL_SIGNUP. עוד בליבה: auth/trial-user.ts (isTrialUserId, trialLocked)
 *     lib/mes/trial-recovery-hook.ts  שחזור סיסמה של קונה בניסיון (קובץ נפרד כדי לא לסגור מעגל ייבוא מהשער)
 *     lib/mes/trial-mail-hook.ts      תיבת ה־OUT של GOLD FLOW ל־/start ולמיילי התמיכה (קובץ נפרד: מיילי התמיכה נטענים מ־api/core, ודרך trial-hook נסגר מעגל ייבוא)
 *     lib/mes/api.ts                  פני ה־API של הניסיון (startTrial, trialState ...) נשארים בחבית, כדי שכל קורא קיים ימשיך כמו קודם
 *     routes/reset-password.tsx       המסגרת של הקונה (TrialFrame) ומילון הניסיון בעמוד קביעת הסיסמה שלו
 *     routes/trial.tsx, routes/trial.index.tsx, routes/trial.order.tsx, routes/trial.pack.tsx, routes/trial.job.$woId.tsx,
 *     routes/trial_.privacy.tsx, routes/trial_.verify.tsx, routes/_app/trial-plants.tsx    הכתובות של מסכי המודול (המסך עצמו ב־ui/pages)
 *   הצעות מחיר (quotes, הבעלים 13.12.2026 — הקוד עוד בליבה, src/lib/mes/quote*.ts; המתג סוגר אותו):
 *     lib/mes/quote-api.ts            כל פונקציות ההצעה והמחירון מסרבות כשכבוי (quoteMember); listQuotes מחזיר רשימה ריקה למסכי הפתיחה / השחרור / הסידור
 *     lib/mes/api/agent.ts            קישורי התמחור לסוכנים (ניהול ← מחירון) והדף /p/$token: מסרבים כשכבוי
 *     lib/mes/api/open.ts, release.ts העתקה מהצעת מחיר: מסורבת כשכבוי
 *     lib/mes/api/home.ts             מוני ההצעות במסך הבית: רק כשדולק
 *   קבצי ה־route של מסכי מודול (routes/_app/purchasing*, receive*, gantt, ops, hours, punch) הם רק הכתובת של המסך: רשומים ב־screens ולא כאן.
 * - מודול כבוי במפעל = כאילו לא קיים: המסכים לא נפתחים (גם בכתובת), לא בתפריט, השרת מסרב, הליבה לא מראה את השקע,
 *   ושום דבר לא רץ ברקע בשבילו. הנתונים שלו נשמרים — הדלקה מחדש ממשיכה מאותו מקום.
 * - טבלאות של מודול בשמות משלו (purchase_* למודול הרכש). עמודה שהמודול מוסיף לטבלה של הליבה — מתועדת במיגרציה שלו.
 * - מי מדליק: הבעלים בלבד, בניהול ← מודולים (plant_modules). מפעל חדש מתחיל בלי מודולים — חוץ ממודול `defaultOn`: תחום שהיה חלק
 *   מהליבה ויצא למודול (שלב B, src/lib/platform/module-registry.ts). הוא דולק בלי שורה, כמו קודם, ונכבה רק בשורה enabled = false.
 * הקובץ הזה טהור (גם לדפדפן וגם לבדיקות).
 */

export const MODULE_IDS = ["purchasing", "meals", "legacy", "logix_ops", "logix_blocks", "logix_agent_notify", "gantt", "ops_center", "new_app", "notify", "ext_po", "attendance", "quotes"] as const;
export type ModuleId = (typeof MODULE_IDS)[number];

export type ModuleDef = {
  id: ModuleId;
  name: { he: string; en: string };
  /** בשביל מסך המודולים ומחירון עתידי */
  description: string;
  /** מסכים (קידומת כתובת) ששייכים למודול: נפתחים רק כשהוא דולק */
  screens: string[];
  /**
   * לשוניות של מסך הניהול (/manage?tab=…) ששייכות למודול: `canTab` מסתיר אותן כשהמודול כבוי — בתפריט, במסך "היום",
   * בקיצורים ובכתובת. מסך שהוא לשונית ולא כתובת נפרדת נכנס לכאן ולא ל־screens.
   */
  tabs?: string[];
  /** מה המפעל צריך כדי שהמודול יעבוד */
  needs: string;
  /**
   * תחום שהיה חלק מהליבה (גאנט, מרכז תפעול): דולק כשאין שורה ב־plant_modules, כך שאף מפעל לא מאבד אותו. הבעלים יכול לכבות
   * (שורה enabled = false) ולהדליק שוב. בלי מיגרציה.
   */
  defaultOn?: boolean;
  /**
   * הרשאות שהמודול נותן לאדם מסוים (member_grants), מעבר לתפקיד: מסמנים בכרטיס העובד. פותחות את המסכים שלהן גם לעובד
   * ולמשתמש של ספק חיצוני — כל עוד המודול דולק. דוגמה: מחסנאי (אמג'ד, משתמש של הספק ג.ר) — קבלת סחורה.
   */
  grants?: ModuleGrant[];
};

export type ModuleGrant = {
  id: string;
  label: string;
  hint: string;
  screens: string[];
  /** מפתחות t() לכותרת ולהסבר בכרטיס העובד (הוראות Dies PR A: טקסט חדש דרך t()) */
  labelKey?: string;
  hintKey?: string;
  /** רק הבעלים נותן ומוריד את ההרשאה (למשל עקיפת הפרדת סמכויות: attendance.selfFix); בכרטיס העובד היא לא מוצגת לאחרים */
  ownerOnly?: boolean;
};

/**
 * הרשאות שאינן שייכות למודול: תקפות בלי שום מודול דולק, ונתנות לאדם מסוים בכרטיס העובד (member_grants), בלי שינוי תפקיד.
 * dies.read: קריאה בלבד במחסן המבלטים (/dies) — למשל מנהל אדמיניסטרציה או בוט־משתמש שצריך לראות מבלטים ולא לשנות.
 * לא מוסיפים admin לתפקידי המבלטים, לא נותנים אוטומטית ולא זורעים ב־SQL.
 */
export const CORE_GRANTS: ModuleGrant[] = [
  { id: "dies.read", label: "מחסן מבלטים — קריאה בלבד", hint: "פותח את מחסן המבלטים לצפייה בלבד: מלאי, רשימת זריקה, ממתין למבלט והמבלטים שהוזמנו. בלי שינוי", screens: ["/dies"], labelKey: "dies.grant.label", hintKey: "dies.grant.hint" },
];

export const MODULES: ModuleDef[] = [
  {
    id: "meals",
    name: { he: "ארוחות", en: "Lunch orders" },
    description: "הזמנת ארוחות צהריים לעובדים: תפריט יומי, הזמנה מהתחנה, סיכום ו־PDF למסעדה, פקס, בוט וואטסאפ ודוח חודשי",
    // /meals — ההזמנות של היום, ארוחות אחרי סגירה והדוח (הגדרות חלופה A שלב 5, 14.12.2026); ההגדרות — הלשונית meals
    screens: ["/meals"],
    tabs: ["meals"],
    needs: "אין. הפקס דורש סוכן הדפסה, והבוט דורש מפתח בניהול ← ארוחות",
  },
  {
    id: "purchasing",
    name: { he: "רכש", en: "Purchasing" },
    description: "בקשות חומר מהתחנות, הזמנות רכש לספקים מול חשבשבת, אישור, קבלת סחורה וחשבוניות ספק",
    screens: ["/purchasing", "/receive"],
    needs: "חיבור לחשבשבת (הסוכן בשרת)",
    grants: [{ id: "purchasing.receive", label: "מחסנאי — קבלת סחורה", hint: "קבלת סחורה מספקים בטלפון: צילום תעודת הספק וכמויות מול ההזמנה, בלי מחירים. גם קליטת נייר", screens: ["/receive"] }],
  },
  {
    // הייבוא מהמערכת הישנה של המפעל (GoldPlms): רק מפעל שהייתה לו מערכת ישנה צריך אותו. מה שמציג עבודות וגיליונות ישנים במסכי הליבה
    // (היסטוריית הפקע, ביטול העברה ישנה, התאמה מול חשבשבת) נשאר בליבה ולא תלוי במודול. מיגרציה 0311 מדליקה למפעל שכבר מסנכרן
    id: "legacy",
    name: { he: "מערכת ישנה", en: "Old system import" },
    description: "ייבוא וסנכרון מהמערכת הישנה של המפעל (GoldPlms) דרך סוכן על השרת שלה: עבודות, שלבים, כמויות, מבלטים ופנטונים, מסך ההשוואה מול הישנה, תיקוני יחידות ומחיקה וייבוא מחדש",
    screens: [],
    tabs: ["legacy"],
    needs: "מערכת ישנה (GoldPlms) וסוכן סנכרון על השרת שלה. במפעל שעובד במצב עצמאי הפנייה של הסוכן היא גם הדופק של משיכת המיילים, והיא ממשיכה גם כשהמודול כבוי",
  },
  {
    // LOGIX שלב 2 (צעד ה בתוכנית): מסכים חדשים לצד הקיימים, מוסתרים עד שהבעלים מדליק. אין מסך משלו: לשונית ושדות בתוך סידור המשלוחים
    id: "logix_ops",
    name: { he: "LOGIX — חריגים, הצעות ותאריך מובטח", en: "LOGIX — exceptions, proposals, promised dates" },
    description: "בסידור המשלוחים: לשונית חריגים והצעות, תאריך מבוקש ומובטח לכל פקע בתכנון השבוע, קיבולת משאית ליום (אזהרה בלבד), ונקודות propose / exceptions לבוט",
    screens: [],
    needs: "מודול המשלוחים (סידור משלוחים)",
  },
  // LOGIX שלבים 4–5: מתגים של מודול המשלוחים, בלי מסכים משלהם (src/lib/mes/logix.server.ts). כבויים כברירת מחדל: בלי שורה = כבוי
  {
    id: "logix_blocks",
    name: { he: "משלוחים — חסימות", en: "Dispatch — blocks" },
    description: "כבוי: בדיקות האישור (קיבולת, תעודה גם ביום אחר, רכב לא פעיל) ושינוי בסידור שהנהג כבר קיבל בלי סיבה הן אזהרה בלבד. דולק: הן חוסמות, והבוט לא משנה סידור שהנהג קיבל",
    screens: [],
    needs: "שבוע של אזהרות לפני ההדלקה (תוכנית LOGIX, צעד ח)",
  },
  {
    id: "logix_agent_notify",
    name: { he: "משלוחים — הודעה לסוכן", en: "Dispatch — agent notice" },
    description: "היום או המשאית של הזמנה השתנו: משימה לסוכן של הלקוח (אחת פתוחה לכל הזמנה, שורה לכל שינוי)",
    screens: [],
    needs: "סוכן משויך בכרטיס הלקוח",
  },
  // שלב B של פיצול המודולים (src/lib/platform/module-registry.ts): תחומים שיצאו מהליבה בלי שינוי התנהגות. דולקים כברירת מחדל
  {
    id: "gantt",
    name: { he: "גאנט", en: "Gantt" },
    description: "לוח הגאנט של הרצפה: הפקעות על ציר ימי העבודה לפי תחנה, תכנון התחלה וסיום, סיבת דחייה, ובסיכון / באיחור",
    screens: ["/gantt"],
    needs: "אין",
    defaultOn: true,
  },
  {
    // the owner 13.12.2026: "הצעות מחיר צריכות להיות מודול נפרד. ואינם חלק מהליבה. ולכן מחירון אינו נדרש בשלב זה". The quote screen, the price
    // book (ניהול → מחירון, with the sales-agent pricing links) and the quote tasks from mail. On by default, so no plant that already
    // prices loses it (no migration); a plant opened through /start gets a row enabled = false unless the owner ticks it there.
    // The core keeps reading old quotes it already points at (an order converted from a quote, C.O.C, the job brief, item history).
    id: "quotes",
    name: { he: "הצעות מחיר", en: "Quotes" },
    description: "הצעות מחיר ללקוחות: תמחור לפי מחירון המפעל, שליחה במייל ובוואטסאפ, הפיכה להזמנה וקישורי תמחור לסוכני שטח",
    screens: ["/quote"],
    tabs: ["price"],
    needs: "מחירון של המפעל (ניהול ← מחירון)",
    defaultOn: true,
  },
  {
    id: "ops_center",
    name: { he: "מרכז תפעול", en: "Ops center" },
    description: "מרכז תפעול (קריאה בלבד): אריח לכל תחום עם הדופק והבעיות הפתוחות, מה דורש אדם היום, וגרסאות הסוכנים",
    screens: ["/ops"],
    needs: "אין",
    defaultOn: true,
  },
  {
    // הבעלים 2.12.2026: "וואטסאפ הוא לא רק למסעדה. הוא גם לעדכונים שוטפים על תקלות, ולבקשות אישור מכל הסוגים" (docs/specs/whatsapp-notify.md).
    // כבוי כברירת מחדל, וגם כשהוא דולק — שום הודעה לא יוצאת עד שהבעלים מפעיל שליחה במסך, ו־NOTIFY_WA_ENABLED=true בשרת
    id: "notify",
    name: { he: "התראות וואטסאפ למנהלים", en: "WhatsApp alerts to managers" },
    description: "תקלות, בקשות אישור וסיכום יומי בוואטסאפ למנהלים שנבחרו, עם שעות שקט, הגבלה לשעה, הסלמה, תשובה \"ראיתי\" ויומן שליחות. רק למשתמשי המפעל",
    screens: [],
    tabs: ["notify"],
    needs: "שולח וואטסאפ מחובר (ה־worker של הארוחות), וטלפון נייד בכרטיס של כל מנהל",
  },
  {
    // הבעלים 8.12.2026: GOLD FLOW אוסף נוכחות ומייצא לעדכנית 2000. שעון לומן ממשיך לעבוד: לכל עובד נקבע איפה הוא מחתים (docs/gold-app/plan-v3.md,
    // שלב 1). כבוי כברירת מחדל
    id: "attendance",
    name: { he: "נוכחות", en: "Attendance" },
    description: "החתמת נוכחות מהטלפון של העובד מול קוד מתחלף בכניסה (מחשב XP בלי רשת), מסך נוכחות עם תיקונים ויומן, וייצוא קובץ לעדכנית (adclock.dat)",
    screens: ["/hours", "/punch"],
    tabs: ["attendance"],
    needs: "מחשב בכניסה עם דפדפן (גם Windows XP), ומספר העובד בעדכנית בכרטיס של כל עובד שמחתים ב־GOLD FLOW",
    // the owner 15.12.2026: "תאפשר לעובדת המשרד לבצע תיקון שעה ליוזר שלה". Separation of duties stays the default (an administrator does not correct
    // her own punches); the owner may lift it for one person. Opens no screen: it only lets someone who already corrects punches
    // (owner / administration) correct their own too. Every such correction is logged with who did it, as any other.
    grants: [
      {
        id: "attendance.selfFix",
        label: "תיקון ההחתמות של עצמו",
        hint: "מנהל/ת אדמיניסטרציה יכול/ה לתקן, להוסיף ולמחוק גם את ההחתמות של עצמו/ה (עם סיבה, ביומן). רק הבעלים נותן ומוריד",
        screens: [],
        labelKey: "att.grant.selfFix.label",
        hintKey: "att.grant.selfFix.hint",
        ownerOnly: true,
      },
    ],
  },
  {
    // DISPATCH-V2 (the owner 2.12 via the CTO: "תעלה הכל בפעם אחת באפליקציה"): the new phone app ships all at once, behind this ONE switch.
    // Off (no row) = today's phone app exactly as before. On: the role homes (/m: owner with the live map, dispatcher, warehouse keeper with
    // the scan and the same-content pallet swap), driver tasks and "המסלול עודכן" in the driver app. Anything new for the phone checks this id
    // (requireModule / plantHasModule "new_app"), in one place. It goes on only with the owner's OK.
    id: "new_app",
    name: { he: "אפליקציה חדשה", en: "New phone app" },
    description: "האפליקציה החדשה בטלפון: בית לפי תפקיד (בעלים עם מפה חיה, סדרן, מחסנאי עם סריקה להעמסה והחלפת משטח עם אותו תוכן), משימות לנהג ו״המסלול עודכן״ באפליקציית הנהג",
    screens: ["/m"],
    needs: "אישור של הבעלים לפני ההדלקה",
  },
  {
    // עבודה אצל ספקים (הבעלים 9.12.2026: "רכש יהיה אוטומטי בבחירת ספק ייצא עם הוראות התחנה של הספק"): הזמנת עבודה אחת לכל פקע וספק,
    // שורה לכל שלב "אצל ספק" עם ההוראות של השלב. ההזמנה היא הזמנת רכש רגילה (מספור, PDF, מייל) — מסכי הרכש לא צריכים להיות דולקים
    id: "ext_po",
    name: { he: "עבודה אצל ספקים", en: "Work at suppliers" },
    description: "שלב \"אצל ספק\" עם ספק קבוע (או בחירה לפקע): בשחרור נפתחת הזמנת עבודה לספק — שורה לכל שלב עם ההוראות מהפקע. טיוטה שמתעדכנת לבד, אישור ושליחה במייל או בפורטל הספק, ו\"שינוי בהזמנה\" אחרי אישור",
    screens: ["/ext-po"],
    needs: "שלב מסומן \"אצל ספק\" וספק עם מכונה בשלב (ניהול ← שלבים)",
  },
];

/**
 * מודולים של הפלטפורמה (לא של מפעל): לא נדלקים ב־plant_modules ולא מופיעים במסך המודולים של הבעלים — המתג הוא של מי שמפעיל את האתר
 * (משתנה סביבה). trial_demo (the owner 8.12.2026: "להעביר את זה מודול נפרד", docs/platform/17 D-6): מפעלי הניסיון של /trial. הכתובות /trial*
 * ו־/trial-plants נשארות; מפעלי ניסיון שכבר קיימים ממשיכים לעבוד גם כשהמתג סגור — הוא סוגר רק פתיחה של חדשים.
 */
export const PLATFORM_MODULE_IDS = ["trial_demo"] as const;
export type PlatformOnlyModuleId = (typeof PLATFORM_MODULE_IDS)[number];
export const PLATFORM_MODULES: { id: PlatformOnlyModuleId; name: { he: string; en: string }; description: string; screens: string[]; switchEnv: string }[] = [
  {
    id: "trial_demo",
    name: { he: "מפעלי ניסיון", en: "Trial plants" },
    description: "קונה מבחוץ פותח מפעל ניסיון בעצמו (/trial): 8 קריאות, 30 יום, ואז קריאה בלבד. TRIAL_SIGNUP=off סוגר פתיחה של חדשים; הקיימים נשארים",
    screens: ["/trial", "/trial-plants"],
    switchEnv: "TRIAL_SIGNUP",
  },
];

/** המודולים שדולקים כשאין להם שורה ב־plant_modules (defaultOn) */
export const DEFAULT_ON_IDS: readonly ModuleId[] = MODULES.filter((m) => m.defaultOn).map((m) => m.id);

/**
 * מתגים למפעל (לא מודולים שנמכרים): ניסיון של שינוי בליבה שנדלק לאט. נשמרים באותה טבלה (plant_modules), הבעלים מדליק
 * בניהול ← מודולים, ואין שורה = כבוי. LOGIX שלב 1 (audit/LOGIX-plan-for-GPT.md, צעדים ב/ג): דוח ההגירה וכתיבת הצל של השריון.
 */
export const SWITCH_IDS = ["logix.report", "logix.shadow"] as const;
export type SwitchId = (typeof SWITCH_IDS)[number];
export const SWITCHES: { id: SwitchId; name: { he: string; en: string }; description: string }[] = [
  { id: "logix.report", name: { he: "LOGIX — דוח שריון (קריאה בלבד)", en: "LOGIX — reservation report (read only)" }, description: "בסידור משלוחים, לשונית \"שריון\": מיון כל שיבוץ פקע בלוח, כפילויות, תעודות ביותר מיום אחד, והשוואה יומית מול טבלת השריון. לא משנה כלום" },
  { id: "logix.shadow", name: { he: "LOGIX — שריון משטחים במקביל (צל)", en: "LOGIX — pallet reservation in parallel (shadow)" }, description: "השיבוץ, הפיצול, לוח השבוע וההנפקה כותבים גם לטבלת השריון. משטח שנתבע פעמיים נדחה בהודעה ונכנס לתור הכפילויות. המסכים עוד קוראים מהישן" },
];
export const isSwitchId = (v: unknown): v is SwitchId => typeof v === "string" && (SWITCH_IDS as readonly string[]).includes(v);
export const hasSwitch = (who: { modules?: readonly string[] }, id: SwitchId): boolean => Boolean(who.modules?.includes(id));

export const isModuleId = (v: unknown): v is ModuleId => typeof v === "string" && (MODULE_IDS as readonly string[]).includes(v);

export function moduleDef(id: ModuleId): ModuleDef {
  return MODULES.find((m) => m.id === id)!;
}

/** המסך שייך למודול? (קידומת, כמו canOpen) */
export function moduleOfPath(path: string): ModuleId | null {
  const clean = path.split("?")[0]!.replace(/\/+$/, "") || "/";
  for (const m of MODULES) if (m.screens.some((p) => clean === p || clean.startsWith(`${p}/`) || clean.startsWith(`${p}.`))) return m.id;
  return null;
}

const under = (clean: string, p: string) => clean === p || clean.startsWith(`${p}/`) || clean.startsWith(`${p}.`);

/** הלשונית (במסך הניהול) שייכת למודול? */
export function moduleOfTab(tab: string): ModuleId | null {
  for (const m of MODULES) if (m.tabs?.includes(tab)) return m.id;
  return null;
}

/** ההרשאה שפותחת את המסך (אם יש) */
export function grantOfPath(path: string): { module: ModuleId | null; grant: ModuleGrant } | null {
  const clean = path.split("?")[0]!.replace(/\/+$/, "") || "/";
  for (const m of MODULES) for (const g of m.grants ?? []) if (g.screens.some((p) => under(clean, p))) return { module: m.id, grant: g };
  for (const g of CORE_GRANTS) if (g.screens.some((p) => under(clean, p))) return { module: null, grant: g };
  return null;
}

/** לאדם יש את ההרשאה, והמודול שלה דולק */
export function hasGrant(who: { modules?: readonly string[]; grants?: readonly string[] }, grantId: string): boolean {
  // הרשאת ליבה: בלי מודול
  if (CORE_GRANTS.some((g) => g.id === grantId)) return Boolean(who.grants?.includes(grantId));
  const m = MODULES.find((x) => x.grants?.some((g) => g.id === grantId));
  return Boolean(m && hasModule(who, m.id) && who.grants?.includes(grantId));
}

export const allGrants = (): (ModuleGrant & { module: ModuleId | null })[] => [...MODULES.flatMap((m) => (m.grants ?? []).map((g) => ({ ...g, module: m.id as ModuleId | null }))), ...CORE_GRANTS.map((g) => ({ ...g, module: null as ModuleId | null }))];

/** המודול דולק במפעל של המשתמש (Profile.modules, מ־plant_modules) */
export function hasModule(who: { modules?: readonly string[] }, id: ModuleId): boolean {
  return Boolean(who.modules?.includes(id));
}
