/**
 * אפליקציית הטאבלט "GOLD FLOW תחנה" (בעלים 26.10.2026, docs/gold-app/tablet-app.md) — כללים לדפדפן ולבדיקות.
 *
 * • tabletInfo: האפליקציה מוסיפה לזיהוי הדפדפן "GoldFlowTablet/<גרסה> (<מצב>; <דגם>; Android <גרסה>)". בלעדיו — לא טאבלט.
 *   מצב "station" היום; "entrance" שמור לעמדת הכניסה של תכנית הנוכחות (docs/gold-app/plan-v3.md).
 * • אין ניתוק אחרי זמן בלי נגיעה: עד 22.11 היה (20 דקות, אזהרה בדקה האחרונה); הבעלים ביקש לבטל את ההודעה, והיציאה בוטלה איתה.
 * • readHome / tabletStart: "תחנת הבית" — מנהל קובע פעם אחת לכל טאבלט (נשמר בטאבלט), ו־"/" נפתח ישר בתור שלה.
 *   הטאבלט בדרך כלל קבוע, אבל עובר לפעמים (בעלים 26.10) — רשימת התחנות נשארת פתוחה בכפתור החזרה.
 * • readRelease / installAction: "הורדה והתקנה" בניהול → טאבלטים (בעלים 29.10). באפליקציה — העדכון שלה (GoldTablet.update);
 *   באפליקציה ישנה בלי update — תפריט המנהל; בדפדפן רגיל — הורדת ה־APK להתקנה ראשונה.
 * לא עושה: לא מנתק בעצמו ולא שומר — components/tablet-mode.tsx.
 */

export type TabletMode = "station" | "entrance";
export type TabletInfo = { version: string; mode: TabletMode; model: string; android: string };

const TOKEN = /(?:^|\s)GoldFlowTablet\/(\d+(?:\.\d+)*)(?:\s+\(([^)]*)\))?/;

export function tabletInfo(ua: string): TabletInfo | null {
  const m = TOKEN.exec(ua ?? "");
  if (!m) return null;
  const [mode = "", model = "", android = ""] = (m[2] ?? "").split(";").map((s) => s.trim());
  return {
    version: m[1],
    mode: mode === "entrance" ? "entrance" : "station",
    model,
    android: android.replace(/^Android\s*/i, ""),
  };
}

/** המפתח בטאבלט (localStorage) */
export const HOME_KEY = "gf-tablet-home";
export type TabletHome = { centerId: string; machineId: string };

const ID = /^[\w-]{1,80}$/;

export function readHome(raw: string | null): TabletHome | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    const { centerId, machineId } = v as Record<string, unknown>;
    if (typeof centerId !== "string" || !ID.test(centerId)) return null;
    const machine = typeof machineId === "string" && ID.test(machineId) ? machineId : "";
    return { centerId, machineId: machine };
  } catch {
    return null;
  }
}

/** לאן "/" פותח בטאבלט: התור של תחנת הבית, אם העובד עוד רשאי לה; אחרת רשימת התחנות */
export function tabletStart(
  home: TabletHome | null,
  who: { role: "manager" | "operator"; machines: { id: string; centerId: string }[] },
): string {
  if (!home) return "/centers";
  if (who.role !== "manager") {
    const mine = who.machines.filter((m) => m.centerId === home.centerId);
    if (!mine.length || (home.machineId && !mine.some((m) => m.id === home.machineId))) return "/centers";
  }
  return `/queue/${home.centerId}?machineId=${home.machineId}`;
}

/** /tablet/version.json באתר (נכתב בבנייה ב־GitHub — .github/workflows/tablet-app.yml) */
export const RELEASE_URL = "/tablet/version.json";
export type TabletRelease = { versionCode: number; versionName: string; sha256: string; url: string };

export function readRelease(v: unknown): TabletRelease | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const { versionCode, versionName, sha256, url, signed } = v as Record<string, unknown>;
  // גרסת debug לא מתעדכנת על אפליקציה מותקנת — לא מציעים אותה
  if (signed !== "fixed") return null;
  if (!Number.isInteger(versionCode) || (versionCode as number) < 1) return null;
  if (typeof versionName !== "string" || !/^\d+(\.\d+)*$/.test(versionName)) return null;
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256)) return null;
  // רק קובץ מהאתר שלנו
  if (typeof url !== "string" || !/^\/tablet\/[\w.-]+\.apk$/.test(url)) return null;
  return { versionCode: versionCode as number, versionName, sha256, url };
}

/** 1.0.10 > 1.0.9 */
export function newerVersion(a: string, b: string): boolean {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return d > 0;
  }
  return false;
}

/**
 * כפתור ההתקנה במסך הכניסה (בעלים 29.10: "שכפתור ההתקנה יופיע באתר גם ללא האפליקציה"): טאבלט אנדרואיד בדפדפן, בלי האפליקציה.
 * טלפון (Android … Mobile), מחשב, אייפד ואפליקציה מותקנת — לא. Chrome בטאבלט גדול מבקש לפעמים "אתר למחשב"
 * ואז הזיהוי הוא Linux בלי Android — עם מסך מגע זה הטאבלט.
 */
export function offerTabletInstall(ua: string, touchPoints: number): boolean {
  if (!ua || tabletInfo(ua)) return false;
  if (/Android/i.test(ua)) return !/Mobile/i.test(ua);
  return /\bLinux\b/.test(ua) && !/CrOS/.test(ua) && touchPoints > 0;
}

/** ה־APK בנוי לאנדרואיד 7 ומעלה (android/app/build.gradle, minSdk 24), וגם האתר צריך דפדפן שלא קיים על ישן יותר */
export const MIN_ANDROID = 7;

/**
 * גרסת האנדרואיד מזיהוי הדפדפן, כשהיא ישנה מדי להתקנה. "" — מתאימה, או שלא ידוע (Chrome במצב "אתר למחשב").
 * בעלים 3.11, טאבלט Lenovo: "לא מצליח לפתוח קובץ". על אנדרואיד ישן הקובץ יורד, ואנדרואיד עונה רק "Parse error", בלי סיבה.
 */
export function androidTooOld(ua: string): string {
  const m = /Android\s+(\d+(?:\.\d+)*)/i.exec(ua ?? "");
  return m && Number(m[1]!.split(".")[0]) < MIN_ANDROID ? m[1]! : "";
}

export type InstallAction ="none" | "download" | "current" | "update" | "menu";

/**
 * מה עושה "הורדה והתקנה":
 * none — אין גרסה באתר; download — דפדפן רגיל (התקנה ראשונה); current — המותקנת לא ישנה מזו שבאתר;
 * update — האפליקציה מורידה, בודקת ומתקינה בעצמה; menu — אפליקציה ישנה (עד 1.0.4) בלי update מהאתר: תפריט המנהל
 */
export function installAction(release: TabletRelease | null, app: { version: string; canUpdate: boolean } | null): InstallAction {
  if (!release) return "none";
  if (!app) return "download";
  if (!newerVersion(release.versionName, app.version)) return "current";
  return app.canUpdate ? "update" : "menu";
}

/**
 * "צילום" באתר בתוך האפליקציה (בעלים 4.11: "המצלמה לא נפתחת ... אולי קשור לקיוסק?"): אותם שדות שהאפליקציה מחשיבה מצלמה
 * (android CameraPick.wantsCamera). אפליקציית המצלמה היא אפליקציה אחרת, וטאבלט נעול לא חייב לפתוח אותה — לכן הצילום נשאר בתוך האתר
 * (components/tablet-camera.tsx), כמו סריקת הברקוד.
 */
export function cameraInput(el: { type: string; accept: string; capture: boolean; disabled: boolean }): boolean {
  if (el.type !== "file" || !el.capture || el.disabled) return false;
  const types = el.accept.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
  return !types.length || types.some((s) => s.startsWith("image/") || s === ".jpg" || s === ".jpeg" || s === ".png");
}

export type CameraProblem = "denied" | "none" | "busy";

/** שם השגיאה של getUserMedia → מה לומר לעובד */
export function cameraProblem(errorName: string): CameraProblem {
  if (errorName === "NotAllowedError" || errorName === "SecurityError") return "denied";
  if (errorName === "NotFoundError" || errorName === "OverconstrainedError") return "none";
  return "busy";
}
