// גיבוי הקבצים מ־Vercel Blob (המחסן הפרטי של הפרויקט) לתיקייה מקומית — לגיבוי הלילי (.github/workflows/backup.yml).
// כל קובץ נשמר בנתיב שלו (plants/<מפעל>/<תיקייה>/<שם>), כך שהשחזור הוא העלאה חזרה לאותו נתיב.
// הרצה: BLOB_READ_WRITE_TOKEN=... node scripts/backup/blob-backup.mjs <תיקייה>
import fs from "node:fs";
import path from "node:path";
import { get, list } from "@vercel/blob";
import { backupAll } from "./blob-backup-core.mjs";

const dir = process.argv[2] || "out/files";
// הטוקן מתוך מה שהודבק ב־GitHub (בעלים 4.11: הודבק עם שורות נוספות, והספרייה נפלה על כותרת לא חוקית). מה שהודבק לא מודפס
const token = /vercel_blob_rw_[A-Za-z0-9_-]+/.exec(process.env.BLOB_READ_WRITE_TOKEN ?? "")?.[0];
if (!token) throw new Error("BLOB_READ_WRITE_TOKEN: אין בו טוקן שמתחיל ב־vercel_blob_rw_");
// GitHub מסתיר כל שורה של הסוד. טוקן שהוא רק חלק משורה צריך הסתרה משלו
if (process.env.GITHUB_ACTIONS) console.log(`::add-mask::${token}`);

const result = await backupAll({
  list: (cursor) => list({ token, cursor, limit: 1000 }),
  read: async (pathname) => {
    const res = await get(pathname, { access: "private", token });
    if (!res || res.statusCode !== 200 || !res.stream) throw new Error(`could not read ${pathname}`);
    return Buffer.from(await new Response(res.stream).arrayBuffer());
  },
  write: (pathname, body) => {
    const file = path.join(dir, ...pathname.split("/"));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, body);
  },
});
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, "MANIFEST.json"), JSON.stringify({ at: new Date().toISOString(), count: result.count, prefixes: result.prefixes, files: result.manifest }, null, 1));
console.log(`blob backup: ${result.count} files, ${Math.round(result.bytes / 1024)} KB → ${dir}; by folder: ${JSON.stringify(result.prefixes)}`);
