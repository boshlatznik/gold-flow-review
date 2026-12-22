/**
 * המפעל של הבקשה, במסד (הבעלים 9.12.2026: "תיהיה הפרדה מוחלטת במסד הנתונים - צריך גם שכל העלויות יהיו מדידות לכל לקוח").
 *
 * לכל בקשה יש "היקף" (AsyncLocalStorage, נוצר ב־db-scope.server.ts מתוך ה־middleware ב־src/start.ts): המפעל של המשתמש (requireMember
 * קובע אותו), והמונים של הבקשה (שאילתות, זמן מסד) למדידת העלות לכל מפעל (lib/metering.server.ts).
 *
 * RLS (מיגרציה 0360): כשהמתג DB_RLS=on, שאילתה בבקשה של מפעל לקוח רצה בטרנזקציה בתפקיד gold_app עם app.plant_id של המפעל —
 * המסד עצמו לא מחזיר ולא מקבל שורה של מפעל אחר. מפעל הבית (אות הזהב, בעל הפלטפורמה) רץ כמו היום, בלי RLS: המסכים של הפלטפורמה
 * קוראים בין מפעלים, והמפעל שהכל נבנה עליו לא משתנה. גם בלי מפעל (כניסה, cron, מפתחות בוט) — כמו היום.
 *
 * הקובץ הזה טהור: בלי ייבוא, נקרא גם מ־db.ts וגם מהבדיקות. ה־AsyncLocalStorage עצמו נטען רק בשרת (db-scope.server.ts).
 */

export type DbScope = {
  /** המפעל של המשתמש בבקשה. null — לא ידוע (לפני requireMember, cron, מפתח בוט) */
  plantId: string | null;
  /** מפעל הבית — לא כפוף ל־RLS */
  home: boolean;
  /** פעולת פלטפורמה (requirePlatformOwner): קוראת בין מפעלים, בלי RLS */
  bypass: boolean;
  queries: number;
  dbMs: number;
};

type Storage = { getStore(): DbScope | undefined; run<T>(store: DbScope, fn: () => T): T };

const g = globalThis as typeof globalThis & { __gfDbScope__?: Storage; __gfRlsReady__?: Promise<boolean> | null };

export function setScopeStorage(storage: Storage): void {
  g.__gfDbScope__ ??= storage;
}

export function currentScope(): DbScope | undefined {
  return g.__gfDbScope__?.getStore();
}

export function newScope(): DbScope {
  return { plantId: null, home: false, bypass: false, queries: 0, dbMs: 0 };
}

/** fn בהיקף חדש. בלי storage (דפדפן, סקריפט) — fn כמו שהוא */
export function runScoped<T>(fn: () => T, scope: DbScope = newScope()): T {
  const s = g.__gfDbScope__;
  return s ? s.run(scope, fn) : fn();
}

/** requireMember: המפעל של הבקשה. מפעל אחר באותה בקשה (לא אמור לקרות) — ההיקף נסגר לגמרי (שום מפעל), כדי לא לערבב */
export function setScopePlant(plantId: string, home: boolean): void {
  const s = currentScope();
  if (!s) return;
  if (s.plantId && s.plantId !== plantId) {
    s.plantId = "-conflict-";
    s.home = false;
    return;
  }
  s.plantId = plantId;
  s.home = home;
}

/** בעל הפלטפורמה הוכח (requirePlatformOwner): שאר הבקשה קוראת בין מפעלים */
export function bypassScope(): void {
  const s = currentScope();
  if (s) s.bypass = true;
}

/** fn בלי RLS ובלי מדידה של מפעל (למשל כתיבת המדידה עצמה) */
export function asPlatform<T>(fn: () => T): T {
  const s = currentScope();
  if (!s) return fn();
  return runScoped(fn, { ...newScope(), bypass: true });
}

export function rlsSwitch(env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {}): boolean {
  return env.DB_RLS?.trim().toLowerCase() === "on";
}

export const RLS_ROLE = "gold_app";

/** המפעל ש־RLS חל עליו בשאילתה הזו, או null — כמו היום */
export function rlsPlant(env?: Record<string, string | undefined>): string | null {
  if (!rlsSwitch(env)) return null;
  const s = currentScope();
  if (!s || s.bypass || s.home || !s.plantId) return null;
  return s.plantId;
}

/** הפקודות שבתחילת הטרנזקציה (אחרי begin): תפקיד gold_app והמפעל. הערך מצוטט כמחרוזת SQL */
export function rlsPrelude(plantId: string): string {
  const lit = `'${plantId.replace(/'/g, "''")}'`;
  return `set local role ${RLS_ROLE}; select set_config('app.plant_id', ${lit}, true)`;
}

/**
 * המתג דולק, אבל המסד מוכן? (התפקיד קיים, והחיבור חבר בו). נבדק פעם אחת לתהליך. לא מוכן — RLS לא מופעל, והודעה אחת ביומן:
 * עדיף אתר שעובד כמו היום מאתר שכל שאילתה בו נכשלת.
 */
export async function rlsReady(probe: () => Promise<boolean>): Promise<boolean> {
  g.__gfRlsReady__ ??= probe()
    .then((ok) => {
      if (!ok) console.error("[db-rls] DB_RLS=on but role gold_app is missing or not granted to this connection — RLS not applied");
      return ok;
    })
    .catch((e) => {
      console.error("[db-rls] readiness check failed — RLS not applied:", e instanceof Error ? e.message : e);
      g.__gfRlsReady__ = null;
      return false;
    });
  return g.__gfRlsReady__;
}

export const RLS_READY_SQL = "select exists (select 1 from pg_roles where rolname = 'gold_app') and pg_has_role(current_user, 'gold_app', 'member') as ok";

/** בדיקות בלבד: לשכוח את בדיקת המוכנות */
export function forgetRlsReady(): void {
  g.__gfRlsReady__ = null;
}

/** מונה שאילתה (מדידת עלות לכל מפעל) */
export function noteQuery(ms: number): void {
  const s = currentScope();
  if (!s) return;
  s.queries += 1;
  s.dbMs += ms;
}
