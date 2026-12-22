/**
 * קריאת קובץ Excel (xlsx) בשרת, בלי ספריות: קובץ xlsx הוא zip של קבצי XML.
 * מחזיר לכל גיליון את השורות שלו: מספר השורה ותאים לפי עמודה (טקסט כמו שמוצג, מספרים כמו שנשמרו).
 * הפענוח עצמו משותף עם הדפדפן (xlsx-sheets.ts); כאן רק פתיחת הדחיסה עם node:zlib.
 *
 * לא עושה: לא מחשב נוסחאות ולא קורא עיצוב — רק ערכים.
 */
import { inflateRawSync } from "node:zlib";
import { sheetsFromText, zipEntries, type SheetRow } from "./xlsx-sheets";

export type { SheetRow };

export function readXlsx(buf: Buffer): Record<string, SheetRow[]> {
  const files = new Map<string, Buffer>();
  for (const e of zipEntries(buf)) {
    const raw = Buffer.from(e.raw.buffer, e.raw.byteOffset, e.raw.byteLength);
    if (e.method === 0) files.set(e.name, raw);
    else if (e.method === 8) files.set(e.name, inflateRawSync(raw));
  }
  return sheetsFromText((name) => files.get(name)?.toString("utf8") ?? "");
}
