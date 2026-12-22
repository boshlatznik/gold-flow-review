/**
 * מה מוצג בטלפון (משתמש, 15.10.2026): ניהול משמעותי — במחשב. בטלפון רק מה שצריך ביום־יום:
 * מבט על, איפה פקע, מה רץ, מה מאחר, אישורים, משימות, דיווח בתחנה, איפה מבלט, וקליטת תעודה חתומה.
 * המחסנאי בשטח (19.10): סריקת משטחים והפקת תעודה חדשה — מהטלפון. מסלול הפקע (/f, 29.10) — ה־QR בשלט נפתח במצלמה.
 * טלפון = מסך צר מ־768 פיקסלים (טאבלט בתחנה רואה הכל). מסך אחר בטלפון לא נחסם — מופיע "מותאם למחשב" עם "להציג בכל זאת".
 * לא עושה: לא בודק הרשאות (roles.ts) — רק מה נוח בטלפון.
 */
export const PHONE_MAX_WIDTH = 767;

/** המסכים של הטלפון (תחילית הכתובת). שינוי הרשימה — כאן בלבד */
// PURCHASING-V2 (1.12): קבלה בסריקה — המחסנאי סורק משטחים בטלפון
export const PHONE_SCREENS = ["/", "/lookup", "/live", "/brief", "/approvals", "/tasks", "/centers", "/queue", "/station", "/dies", "/ship", "/ship-scan", "/ship-sign", "/dispatch", "/die-layout", "/trace", "/f", "/floor", "/learn", "/hash", "/receive/scan", "/downloads", "/setup/import", "/m", "/ext-po", "/punch", "/hours", "/meals"];

export function phoneScreen(path: string): boolean {
  const clean = path.split("?")[0]!.replace(/\/+$/, "") || "/";
  if (clean === "/") return true;
  return PHONE_SCREENS.some((p) => p !== "/" && (clean === p || clean.startsWith(`${p}/`) || clean.startsWith(`${p}.`)));
}

/**
 * "מהגלריה" (בעלים, 23.10: "בחירה מגלריה צריכה לפתוח תצוגת גלריה ולא תקיית קבצים או מצלמה"): accept="image/*" נותן
 * באנדרואיד תפריט "מצלמה / הקבצים שלי / קבצים". סוגי תמונה מפורשים, בלי capture — Chrome באנדרואיד פותח את בוחר
 * התמונות של הטלפון (הגלריה) ישר. כפתור הצילום נשאר image/* עם capture.
 */
export const GALLERY_ACCEPT = "image/jpeg,image/png,image/webp,image/heic,image/heif";
