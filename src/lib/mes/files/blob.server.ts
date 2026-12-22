/**
 * קבצים (תמונות) ב־Vercel Blob הפרטי של הפרויקט (gold-mes-blob), במקום base64 במסד.
 * • saveDataUrl — שומר ומחזיר הפניה "blob:plants/<מפעל>/<תיקייה>/<שם>"; בלי Blob (פיתוח / בדיקות) — מחזיר את ה־data URL כמו קודם.
 * • viewUrl — כתובת לתצוגה במסך: /api/files/... (רק למשתמש מחובר מאותו מפעל), או ה־data URL הישן.
 * • readStored — התוכן עצמו (למשל לצרף למייל), משתי הצורות.
 * הגישה ל־Blob: OIDC של הפרויקט ב־Vercel (BLOB_STORE_ID), או BLOB_READ_WRITE_TOKEN.
 */
import { meterAdd } from "@/lib/metering.server";
import { del, get, list, put } from "@vercel/blob";
import { isSafePathname } from "./safe-path";

/** המחסן: Vercel Blob; בבדיקות — מחסן בזיכרון (useBlobStore) */
export type BlobStore = {
  put: (pathname: string, body: Buffer, contentType: string) => Promise<string>;
  get: (pathname: string) => Promise<{ bytes: Buffer; contentType: string } | null>;
  /** מחיקת כל הקבצים מתחת לנתיב (מחיקת מפעל ניסיון). מחזיר כמה נמחקו */
  removePrefix?: (prefix: string) => Promise<number>;
  /** מחיקת קובץ אחד לפי הנתיב (ניקוי אחרי כשל; קבצי מייל שנמחקו) */
  remove?: (pathname: string) => Promise<void>;
  /** עמוד של קבצים תחת קידומת (מראה השרת, gold-server-files.server.ts). cursor ריק — מההתחלה; ללא cursor בתשובה — זה העמוד האחרון */
  list?: (prefix: string, cursor: string, limit: number) => Promise<{ items: { pathname: string; size: number; uploadedAt: string }[]; cursor: string | null }>;
  /** הקובץ כזרם (בלי לטעון אותו לזיכרון) */
  getStream?: (pathname: string) => Promise<{ stream: ReadableStream<Uint8Array>; contentType: string; size: number | null } | null>;
};
const vercelStore: BlobStore = {
  put: async (pathname, body, contentType) =>
    (await put(pathname, body, { access: "private", contentType, addRandomSuffix: false })).pathname,
  get: async (pathname) => {
    // שכבה שנייה: החנות עצמה לא מקבלת נתיב שמנורמל לנתיב אחר (get של @vercel/blob מחבר ל־URL, ו־fetch מנרמל)
    if (!isSafePathname(pathname)) return null;
    const res = await get(pathname, { access: "private" }).catch(() => null);
    if (!res || res.statusCode !== 200 || !res.stream) return null;
    return { bytes: Buffer.from(await new Response(res.stream).arrayBuffer()), contentType: res.blob.contentType ?? "application/octet-stream" };
  },
  remove: async (pathname) => {
    if (!isSafePathname(pathname)) return;
    await del(pathname);
  },
  list: async (prefix, cursor, limit) => {
    const page = await list({ prefix, cursor: cursor || undefined, limit });
    return {
      items: page.blobs.map((b) => ({ pathname: b.pathname, size: b.size, uploadedAt: new Date(b.uploadedAt).toISOString() })),
      cursor: page.hasMore && page.cursor ? page.cursor : null,
    };
  },
  getStream: async (pathname) => {
    if (!isSafePathname(pathname)) return null;
    const res = await get(pathname, { access: "private" }).catch(() => null);
    if (!res || res.statusCode !== 200 || !res.stream) return null;
    return { stream: res.stream as ReadableStream<Uint8Array>, contentType: res.blob.contentType ?? "application/octet-stream", size: typeof res.blob.size === "number" ? res.blob.size : null };
  },
  removePrefix: async (prefix) => {
    let removed = 0;
    let cursor: string | undefined;
    do {
      const page = await list({ prefix, cursor, limit: 1000 });
      if (page.blobs.length) await del(page.blobs.map((b) => b.url));
      removed += page.blobs.length;
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return removed;
  },
};
let store: BlobStore = vercelStore;
export function useBlobStore(s: BlobStore | null) {
  store = s ?? vercelStore;
}

export const BLOB_PREFIX = "blob:";

export function blobReady(): boolean {
  return Boolean(process.env.BLOB_STORE_ID?.trim() || process.env.BLOB_READ_WRITE_TOKEN?.trim());
}

/** data URL → Blob פרטי. נכשל / אין Blob — נשאר ה־data URL (לא מאבדים את התמונה) */
export async function saveDataUrl(plantId: string, folder: string, dataUrl: string): Promise<string> {
  const m = /^data:([\w/+.-]+);base64,(.+)$/.exec(dataUrl);
  if (!m || !blobReady()) return dataUrl;
  const ext = (m[1]!.split("/")[1] ?? "bin").replace("jpeg", "jpg").replace(/[^a-z0-9]/g, "") || "bin";
  const pathname = `plants/${plantId}/${folder}/${crypto.randomUUID()}.${ext}`;
  try {
    const bytes = Buffer.from(m[2]!, "base64");
    const ref = `${BLOB_PREFIX}${await store.put(pathname, bytes, m[1]!)}`;
    meterAdd(plantId, "blob_put_bytes", bytes.length);
    return ref;
  } catch {
    return dataUrl;
  }
}

/** בתים → Blob פרטי בנתיב plants/<מפעל>/<תיקייה>/<שם>. הפניה "blob:…", או null כשאין Blob / נכשל (הקורא שומר את הבתים בדרך הישנה) */
export async function saveBytes(plantId: string, folder: string, bytes: Buffer, contentType: string): Promise<string | null> {
  if (!blobReady()) return null;
  try {
    const ref = `${BLOB_PREFIX}${await store.put(`plants/${plantId}/${folder}/${crypto.randomUUID()}`, bytes, contentType || "application/octet-stream")}`;
    meterAdd(plantId, "blob_put_bytes", bytes.length);
    return ref;
  } catch {
    return null;
  }
}

/** מוחק קבצי Blob לפי ההפניות ("blob:…"). הפניה אחרת (base64 ישן) — מדלג. לא זורק: ניקוי הוא מאמץ */
export async function removeStored(refs: string[]): Promise<number> {
  let removed = 0;
  for (const ref of refs) {
    if (!ref.startsWith(BLOB_PREFIX)) continue;
    try {
      if (!isSafePathname(ref.slice(BLOB_PREFIX.length))) continue;
      await store.remove?.(ref.slice(BLOB_PREFIX.length));
      removed += 1;
    } catch {
      // יתום ב־Blob זול; שורה יתומה במסד לא
    }
  }
  return removed;
}

export { viewUrl } from "./view-url";

/** כל הקבצים של מפעל ב־Blob (plants/<מפעל>/…) — במחיקת מפעל ניסיון (trial-care.server.ts). בלי Blob — 0 */
export async function removePlantBlobs(plantId: string): Promise<number> {
  if (!plantId || plantId.includes("/")) return 0;
  if (store === vercelStore && !blobReady()) return 0;
  return (await store.removePrefix?.(`plants/${plantId}/`)) ?? 0;
}

/** המפעל שהקובץ שלו (מהנתיב plants/<מפעל>/…) */
export function plantOfPath(pathname: string): string {
  return /^plants\/([^/]+)\//.exec(pathname)?.[1] ?? "";
}

/** התוכן: מ־Blob או מ־data URL. null — לא נמצא */
export async function readStored(stored: string): Promise<{ bytes: Buffer; contentType: string } | null> {
  const m = /^data:([\w/+.-]+);base64,(.+)$/.exec(stored);
  if (m) return { bytes: Buffer.from(m[2]!, "base64"), contentType: m[1]! };
  if (!stored.startsWith(BLOB_PREFIX)) return null;
  // נתיב שלא עובר את הבדיקה (או שמנורמל לנתיב אחר) לא מגיע לחנות
  if (!isSafePathname(stored.slice(BLOB_PREFIX.length))) return null;
  return store.get(stored.slice(BLOB_PREFIX.length)).catch(() => null);
}

/** מראה השרת (שלב 10): עמוד של קבצי המפעל. בלי Blob (פיתוח, בדיקות בלי חנות) — null */
export async function listPlantBlobs(plantId: string, cursor: string, limit: number) {
  if (!plantId || plantId.includes("/")) return null;
  if (store === vercelStore && !blobReady()) return null;
  return (await store.list?.(`plants/${plantId}/`, cursor, limit)) ?? null;
}

/** מראה השרת: קובץ אחד, כזרם כשהחנות יודעת, אחרת מהזיכרון. הנתיב כבר נבדק ושייך למפעל (rules/gold-server-files.ts) */
export async function readPlantBlob(pathname: string): Promise<{ body: ReadableStream<Uint8Array> | Buffer; contentType: string; size: number | null } | null> {
  if (!isSafePathname(pathname)) return null;
  if (store === vercelStore && !blobReady()) return null;
  if (store.getStream) {
    const s = await store.getStream(pathname).catch(() => null);
    return s ? { body: s.stream, contentType: s.contentType, size: s.size } : null;
  }
  const b = await store.get(pathname).catch(() => null);
  return b ? { body: b.bytes, contentType: b.contentType, size: b.bytes.length } : null;
}
