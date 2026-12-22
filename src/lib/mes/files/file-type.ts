/**
 * סוג קובץ לפי התוכן (magic bytes), לא לפי מה שהלקוח הצהיר: רק PNG / JPEG / WEBP / HEIC / PDF. SVG, HTML ושאר הסוגים לא נחשבים בטוחים להצגה.
 * משותף לקריאה (api/files: מה מוצג בדפדפן ומה יורד כקובץ) ולכתיבה (העלאת תעודה חתומה, חתימה). טהור, בלי תלות בשרת.
 */
export type SafeType = { mime: "image/png" | "image/jpeg" | "image/webp" | "image/heic" | "application/pdf"; ext: "png" | "jpg" | "webp" | "heic" | "pdf" };

const HEIC_BRANDS = ["heic", "heix", "hevc", "hevx", "heim", "heis", "mif1", "msf1"];
const ascii = (b: Uint8Array, from: number, to: number) => String.fromCharCode(...b.slice(from, to));

export function sniffFileType(bytes: Uint8Array): SafeType | null {
  if (bytes.length >= 8 && bytes[0] === 0x89 && ascii(bytes, 1, 4) === "PNG" && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a) return { mime: "image/png", ext: "png" };
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === "RIFF" && ascii(bytes, 8, 12) === "WEBP") return { mime: "image/webp", ext: "webp" };
  if (bytes.length >= 12 && ascii(bytes, 4, 8) === "ftyp" && HEIC_BRANDS.includes(ascii(bytes, 8, 12))) return { mime: "image/heic", ext: "heic" };
  if (bytes.length >= 5 && ascii(bytes, 0, 5) === "%PDF-") return { mime: "application/pdf", ext: "pdf" };
  return null;
}

/** התוכן של קובץ מוצפן ב־base64 (או data URL): הסוג לפי ה־magic bytes, או null */
export function sniffBase64(base64: string): SafeType | null {
  const body = base64.startsWith("data:") ? base64.slice(base64.indexOf(",") + 1) : base64;
  try {
    return sniffFileType(Buffer.from(body.slice(0, 64), "base64"));
  } catch {
    return null;
  }
}

/** תקרת גודל לתעודה חתומה / חתימה שמועלות (בייטים של הקובץ המפוענח) */
export const MAX_POD_BYTES = 4_500_000;
