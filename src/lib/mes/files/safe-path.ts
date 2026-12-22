/**
 * נתיב קובץ בטוח ל־Blob. @vercel/blob get() מחבר את הנתיב למחרוזת URL, ו־fetch מנרמל אותה (%2e, %2e%2e, לוכסן הפוך, ..): ההרשאה נבדקת על נתיב אחד והקובץ נקרא מנתיב אחר
 * (קריאה בין מפעלים). לכן כל נתיב שנכנס לחנות עובר כאן, בנתיב ובשכבה של החנות עצמה:
 *   • כל קטע: לא ריק, לא "." ולא "..", ובלי \\ / % ? # ובלי תו בקרה (אחרי פענוח אחד: קידוד כפול נפסל, כי נשאר בו %).
 *   • הנתיב לא משתנה בנרמול של URL (new URL("https://x/" + path).pathname === "/" + path).
 * טהור, בלי תלות בשרת.
 */
/** תו שאסור בקטע נתיב: \\ % ? # ותווי בקרה (קוד < 32 או 127) */
const BAD_CHARS = new RegExp(`[\\\\%?#${String.fromCharCode(0)}-${String.fromCharCode(31)}${String.fromCharCode(127)}]`);

export function isSafePathname(pathname: string): boolean {
  if (!pathname || pathname.startsWith("/")) return false;
  for (const segment of pathname.split("/")) {
    if (segment === "" || segment === "." || segment === ".." || BAD_CHARS.test(segment)) return false;
  }
  try {
    return new URL(`https://x/${pathname}`).pathname === `/${pathname}`;
  } catch {
    return false;
  }
}

/** מפענח את הקטעים של נתיב מכתובת (פענוח אחד לכל קטע) ובודק: null אם לא בטוח. קטע שאחרי הפענוח מכיל / (%2f) נפסל, כי הוא משנה את מבנה הנתיב */
export function decodeSafePath(rawPath: string): string | null {
  const parts: string[] = [];
  for (const raw of rawPath.split("/")) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(raw);
    } catch {
      return null;
    }
    if (decoded.includes("/")) return null;
    parts.push(decoded);
  }
  const path = parts.join("/");
  return isSafePathname(path) ? path : null;
}
