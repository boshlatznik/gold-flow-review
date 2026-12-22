/**
 * GOLD FLOW Server, שלב 10: כתובת הקריאה היחידה של מראה הקבצים והייצוא הלילי (docs/specs/gold-flow-server.md §5, gold-server-host.md §7 אפשרות ב).
 * GET /api/server/files, שלוש צורות, כולן קריאה בלבד ובתחום המפעל של הטוקן:
 *   ?cursor=&limit=&since=   רשימת קבצי ה־Blob של המפעל (plants/<מפעל>/…), עד FILES_PAGE_MAX בעמוד; since — רק מה שהועלה מאז
 *   ?path=plants/<מפעל>/…    הקובץ עצמו
 *   ?export=<טבלה>&after=&limit=   שורות הטבלה (רשימה סגורה), בלי עמודות שנראות כסוד
 * טהור, בלי מסד ובלי Blob: המסך, השרת והבדיקות משתמשים כאן.
 */
import { isSafePathname } from "@/lib/mes/files/safe-path";

export const FILES_PAGE_MAX = 500;
export const EXPORT_PAGE_MAX = 1000;
/** כמה קבצי Blob בדיקה אחת סורקת בקריאה לרשימה עם since לפני שהיא מחזירה עמוד ריק עם cursor (זמן ועלות של קריאה אחת מוגבלים) */
export const FILES_SCAN_MAX = 4000;
/** הטבלאות שהייצוא הלילי רשאי לקרוא: כולן עם plant_id ועם id טקסט. רשימה סגורה; שם אחר לא מגיע לשאילתה */
export const EXPORT_TABLES = ["orders", "items", "customers", "partners", "pallets", "deliveries", "movements", "machines"] as const;
export type ExportTable = (typeof EXPORT_TABLES)[number];

/** עמודה שנראית כסוד לא יוצאת (כמו db-read: סירוב ולא קיצוץ שקט — כאן מדלגים ומדווחים בראש העמוד) */
export const SECRET_COLUMN = /secret|token|passw|credential|api[_-]?key|private|cookie|bearer|salt|signature|otp|(^|_)pin(_|$)/i;
/** ערך טקסט גדול שמתחיל ב־data: (תמונה בבסיס 64) לא נכנס לייצוא: הקבצים עצמם במראה */
export const MAX_INLINE_CHARS = 20_000;

export const plantFilesPrefix = (plantId: string) => `plants/${plantId}/`;

/** הנתיב מותר לשרת הזה: בתחום המפעל שלו ובטוח לחנות (בלי .., קידוד כפול וכו') */
export function pathOfPlant(plantId: string, pathname: unknown): string | null {
  if (typeof pathname !== "string" || pathname.length > 600) return null;
  if (!plantId || plantId.includes("/")) return null;
  return pathname.startsWith(plantFilesPrefix(plantId)) && isSafePathname(pathname) ? pathname : null;
}

export type FilesQuery =
  | { mode: "list"; cursor: string; limit: number; since: string }
  | { mode: "get"; path: string }
  | { mode: "export"; table: ExportTable; after: string; limit: number }
  | { error: string };

const clampLimit = (raw: string | null, max: number) => {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.floor(n), max) : max;
};

export function parseFilesQuery(plantId: string, params: URLSearchParams): FilesQuery {
  const exp = params.get("export");
  const path = params.get("path");
  if (exp !== null && path !== null) return { error: "one of export or path" };
  if (exp !== null) {
    const table = (EXPORT_TABLES as readonly string[]).includes(exp) ? (exp as ExportTable) : null;
    if (!table) return { error: "table" };
    const after = params.get("after") ?? "";
    if (after.length > 200) return { error: "after" };
    return { mode: "export", table, after, limit: clampLimit(params.get("limit"), EXPORT_PAGE_MAX) };
  }
  if (path !== null) {
    const ok = pathOfPlant(plantId, path);
    return ok ? { mode: "get", path: ok } : { error: "path" };
  }
  const cursor = params.get("cursor") ?? "";
  if (cursor.length > 2000) return { error: "cursor" };
  const since = params.get("since") ?? "";
  if (since && (since.length > 40 || Number.isNaN(Date.parse(since)))) return { error: "since" };
  return { mode: "list", cursor, limit: clampLimit(params.get("limit"), FILES_PAGE_MAX), since: since ? new Date(since).toISOString() : "" };
}

/** שורה אחת לייצוא: בלי עמודות סוד ובלי data: גדול. skipped — השמות שנשמטו (לדוח, בלי הערכים) */
export function exportRow(row: Record<string, unknown>): { row: Record<string, unknown>; skipped: string[] } {
  const out: Record<string, unknown> = {};
  const skipped: string[] = [];
  for (const [k, v] of Object.entries(row)) {
    if (SECRET_COLUMN.test(k) || (typeof v === "string" && v.length > MAX_INLINE_CHARS && v.startsWith("data:"))) skipped.push(k);
    else out[k] = v;
  }
  return { row: out, skipped };
}
