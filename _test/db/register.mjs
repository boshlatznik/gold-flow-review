import { register } from "node:module";
import { pathToFileURL } from "node:url";
if (!process.env.KEEP_XAI) delete process.env.XAI_API_KEY;
delete process.env.RESEND_API_KEY;
// כל בדיקה פותחת מפעל משלה — באתר החי פתיחת מפעל סגורה (api/seed.ts bootstrap)
process.env.PLANT_SIGNUP = "open";
// שחרור מכונה בהפסקה ובסוף יום (api/machine-break.ts) תלוי בשעה: כבוי בבדיקות, כדי ששאלה ב־13:00 / 17:00 לא תעצור בדיקה אחרת. הבדיקות שלו מדליקות
process.env.MACHINE_BREAKS ||= "off";
// לקוחות מחשבשבת (hash-customers-sync.server.ts): השרת מוסיף בקשת "names" לתור של הסוכן פעם בשעה. כבוי בבדיקות, כדי שלא תופיע בתור של בדיקה אחרת; הבדיקה שלו מדליקה
process.env.HASH_CUSTOMERS_SYNC ||= "off";
// התעודות שמחכות למשלוח מול חשבשבת (note-hash-check.server.ts): גם כאן השרת מוסיף בקשת "docs" לתור פעם בשעה. כבוי בבדיקות מאותה סיבה; הבדיקה שלו מדליקה
process.env.HASH_NOTES_CHECK ||= "off";
// מתגי הקליטה (מיון לטיוטות, כללים מתיקונים, זיכרון פריטים, בחירת מודל, תיעוד הקלדה ידנית) דולקים במפעל חדש (מיגרציה 0313, בעלים 26.11.2026).
// כבויים בבדיקות, כדי שמייל בבדיקה אחרת לא ייפתח כטיוטה או ייסגר מעצמו; הבדיקות של הקליטה מדליקות, ו־intake/drafts-loop בודקת את ברירת המחדל עצמה
process.env.INTAKE_MODES_DEFAULT ||= "off";
// רשם החברות (data.gov.il, lib/mes/company-lookup.ts) לא נשאל מבדיקה: ב־CI הרשת פתוחה והוא עונה בשם האמיתי של ח.פ. (519000129 → "לקוח ד
// אריזות בע"מ" במקום "Acme" של הבדיקה), ובסביבה בלי רשת הוא נכשל — אותה בדיקה הייתה ירוקה כאן ואדומה שם (CI PR2, 25.11). כאן הוא עונה "אין רשומות";
// בדיקה שבודקת את הרשם מחליפה את fetch בעצמה (customer-intake, il-order), ומחזירה אותו אחר כך
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : String(input?.url ?? "");
  if (/^https:\/\/data\.gov\.il\//.test(url)) return new Response(JSON.stringify({ success: true, result: { records: [] } }), { status: 200, headers: { "content-type": "application/json" } });
  return realFetch(input, init);
};
register("./hooks.mjs", pathToFileURL("./_test/db/"));
