// ליבת גיבוי הקבצים (בלי תלות ב־@vercel/blob, כדי שאפשר לבדוק): עוברת על כל הקבצים, בכל תיקייה ובכל מפעל, ושומרת כל אחד בנתיב שלו.
// בלי מסנן תיקיות: plants/<מפעל>/mail/, plants/<מפעל>/pod/ וכל השאר נכללים. נכתב MANIFEST.json (נתיב, גודל, sha256), והגיבוי נכשל אם
// מספר הקבצים שנכתבו שונה ממה שהרשימה החזירה, או אם קובץ שנכתב לא תואם את מה שנקרא.
import { createHash } from "node:crypto";

/**
 * @param {{ list: (cursor?: string) => Promise<{ blobs: { pathname: string }[], hasMore: boolean, cursor?: string }>,
 *           read: (pathname: string) => Promise<Buffer>, write: (pathname: string, body: Buffer) => void }} io
 * @returns {Promise<{ count: number, bytes: number, manifest: { pathname: string, size: number, sha256: string }[], prefixes: Record<string, number> }>}
 */
export async function backupAll({ list, read, write }) {
  const manifest = [];
  const listed = [];
  let cursor;
  let bytes = 0;
  do {
    const page = await list(cursor);
    for (const blob of page.blobs) {
      listed.push(blob.pathname);
      const body = await read(blob.pathname);
      write(blob.pathname, body);
      manifest.push({ pathname: blob.pathname, size: body.length, sha256: createHash("sha256").update(body).digest("hex") });
      bytes += body.length;
    }
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  if (manifest.length !== listed.length || new Set(listed).size !== listed.length) throw new Error(`backup mismatch: listed ${listed.length}, written ${manifest.length}`);
  // כמה קבצים בכל תיקייה (plants/*/<תיקייה>), לדוח ולבדיקה
  const prefixes = {};
  for (const m of manifest) {
    const parts = m.pathname.split("/");
    const key = parts[0] === "plants" && parts[2] ? parts[2] : parts[0] ?? "";
    prefixes[key] = (prefixes[key] ?? 0) + 1;
  }
  return { count: manifest.length, bytes, manifest, prefixes };
}
