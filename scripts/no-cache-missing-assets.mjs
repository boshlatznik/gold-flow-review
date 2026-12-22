/**
 * קובץ שלא קיים ב־/assets לא נשמר בדפדפן (בעלים 9.11).
 * Nitro שם על כל /assets כותרת "immutable לשנה" לפני שבודקים אם הקובץ קיים, אז גם תשובת 404 נשמרה לשנה:
 * דפדפן שביקש קובץ חדש ברגע ההעלאה נשאר תקוע על "טוען את הרצפה…". הכלל כאן בא אחרי בדיקת הקבצים, ולכן חל רק על קובץ שלא נמצא.
 * רץ אחרי vite build (package.json). בלי פלט של Vercel (בנייה מקומית): לא עושה כלום.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const MISSING = { src: "/assets/.*", status: 404, headers: { "cache-control": "no-store" } };

export function noCacheMissingAssets(config) {
  const at = config.routes.findIndex((r) => r.handle === "filesystem");
  if (at < 0) throw new Error("no filesystem phase in the deploy config");
  if (!config.routes.some((r) => r.src === MISSING.src && r.status === 404)) config.routes.splice(at + 1, 0, MISSING);
  return config;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const file = ".vercel/output/config.json";
  if (existsSync(file)) writeFileSync(file, JSON.stringify(noCacheMissingAssets(JSON.parse(readFileSync(file, "utf8"))), null, 2));
}
