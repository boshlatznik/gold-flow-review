/**
 * סוג התמונה לפי הבתים עצמם (לא לפי השם / ה־mime שבמייל): PNG / JPEG / WEBP / GIF. אחר — null.
 * JPEG חתוך (בלי סימן הסוף FFD9 — קורה בתמונות שנחלצות מתוך PDF) — null.
 * תמונה פסולה שנשלחה ל־AI החזירה 400 invalid_image בכל ניסיון ותקעה את תיבת ה־Gmail (14.10.2026).
 */
export function imageMime(buf: Buffer): string | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "image/png";
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    // סוף JPEG: FFD9 (לפעמים עם ריפוד אחריו) — בודקים בזנב
    const tail = buf.subarray(Math.max(0, buf.length - 64));
    for (let i = tail.length - 2; i >= 0; i--) if (tail[i] === 0xff && tail[i + 1] === 0xd9) return "image/jpeg";
    return null;
  }
  if (buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (buf.toString("ascii", 0, 4) === "GIF8") return "image/gif";
  return null;
}
