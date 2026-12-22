/**
 * הורדות (/downloads, הבעלים 2.12.2026: "כל ההורדות במקום אחד"): מה שהשרת יודע. GOLD FLOW Server — מהשחרורים שהאתר רשם
 * (gold-server.server serverDownload). אפליקציית הנהג — הגרסה מ־version.json של דף ההורדה שלה, שנמצא באתר נפרד, ולכן נקראת
 * כאן ולא בדפדפן. אפליקציית הטאבלט נקראת בדפדפן מ־/tablet/version.json (rules/tablet), כמו בניהול ← טאבלטים.
 */
import type { Sql } from "@/lib/db";
import { serverDownload } from "@/lib/mes/gold-server.server";
import { DRIVER_VERSION_URL, readDriverVersion, type Downloads } from "@/lib/mes/rules/downloads";


const TTL_MS = 10 * 60_000;
let driverCache: { version: string | null; at: number } | null = null;

/** version.json של דף ההורדה של הנהג: 3 שניות, בלי הפניה; כל תקלה = גרסה לא ידועה, אף פעם לא זריקה */
async function fetchDriverVersion(): Promise<string | null> {
  try {
    const res = await fetch(DRIVER_VERSION_URL, { redirect: "error", signal: AbortSignal.timeout(3000), headers: { accept: "application/json" } });
    return res.ok ? readDriverVersion(await res.json()) : null;
  } catch {
    return null;
  }
}

export async function downloads(sql: Sql, o: { driver?: () => Promise<string | null>; serverThere?: (url: string) => Promise<boolean>; now?: number } = {}): Promise<Downloads> {
  const now = o.now ?? Date.now();
  let driverVersion: string | null;
  if (o.driver) driverVersion = await o.driver();
  else if (driverCache && now - driverCache.at < TTL_MS) driverVersion = driverCache.version;
  else {
    driverVersion = await fetchDriverVersion();
    driverCache = { version: driverVersion, at: now };
  }
  const server = await serverDownload(sql, o.serverThere, now);
  return { server, driverVersion };
}
