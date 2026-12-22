/**
 * הצפנת סיסמת התיבה (App Password) לשמירה במסד: AES-256-GCM, מפתח שנגזר (HKDF) מסוד האתר (BETTER_AUTH_SECRET).
 * בלי סוד בסביבת ייצור — שגיאה (לא שומרים סיסמה גלויה). בפיתוח ובבדיקות — מפתח מקומי קבוע.
 * לא עושה: לא כותב ליומן ולא מחזיר את הסיסמה למסך.
 */
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

function key(): Buffer {
  const secret = process.env.BETTER_AUTH_SECRET?.trim();
  if (!secret && process.env.NODE_ENV === "production") throw new Error("חסר סוד הצפנה בשרת — אי אפשר לשמור סיסמה");
  return Buffer.from(hkdfSync("sha256", secret || "nativ-local-dev-only", "nativ-mailbox", "mailbox-secret", 32));
}

export function sealSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join(".");
}

export function openSecret(sealed: string): string {
  const [v, iv, tag, data] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || !data) throw new Error("הסיסמה השמורה לא קריאה — מחברים מחדש");
  const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}
