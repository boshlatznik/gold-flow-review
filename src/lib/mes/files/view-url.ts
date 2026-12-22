/** כתובת לתצוגה של קובץ שמור. בלי תלות בשרת, כדי שאפשר יהיה להשתמש בה בכל קובץ */
const BLOB_PREFIX = "blob:";

/** חתימה / תעודה חתומה לתצוגה: Blob — כתובת קצרה דרך האתר; base64 ישן (עד שמועבר) — data URL כמו קודם; בלי קובץ — "" */
export function podUrl(podData: string, mime: string): string {
  if (!podData) return "";
  if (podData.startsWith(BLOB_PREFIX)) return viewUrl(podData);
  return `data:${mime || "application/octet-stream"};base64,${podData}`;
}

/** כתובת לתצוגה: Blob — דרך האתר (בודק משתמש ומפעל); data URL — כמו שהוא */
export function viewUrl(stored: string): string {
  if (!stored.startsWith(BLOB_PREFIX)) return stored;
  return `/api/files/${stored.slice(BLOB_PREFIX.length).split("/").map(encodeURIComponent).join("/")}`;
}
