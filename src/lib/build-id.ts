/**
 * מזהה הגרסה (build id), לדפדפן ולשרת — אותו ערך, כדי שמסך פתוח ישווה את מה שנטען אליו (VITE_BUILD_ID) למה שהשרת עונה עכשיו (/api/version).
 * ב־Vercel: VERCEL_DEPLOYMENT_ID (dpl_…), ואם אין — ה־git sha. בלי שניהם (בנייה מקומית) ריק: הבנייה מכניסה חותמת זמן, והשרת לא יודע אותה — אין השוואה.
 * בנייה (vite.config.ts) משתמשת באותה שרשרת. פונקציה טהורה: נבדקת בבדיקות השרת.
 */
type EnvLike = { VERCEL_DEPLOYMENT_ID?: string; VERCEL_GIT_COMMIT_SHA?: string };

export function buildIdFromEnv(env: EnvLike): string {
  return (env.VERCEL_DEPLOYMENT_ID || env.VERCEL_GIT_COMMIT_SHA || "").trim();
}
