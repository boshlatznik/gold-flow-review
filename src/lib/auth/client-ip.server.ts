import { createHash } from "node:crypto";
import { getRequest } from "@tanstack/react-start/server";

/**
 * גיבוב של כתובת ה־IP של הבקשה (Vercel ממלא x-forwarded-for בכתובת האמיתית). נשמר רק הגיבוב — להגבלת פתיחות של מפעלי
 * ניסיון ממקום אחד (api/trial.ts). אין בקשה או כתובת (בדיקות, שרת מקומי) — "", ואז אין הגבלה לפי מקום.
 * server-only: `@tanstack/react-start/server` לא נשלח לדפדפן.
 */
export function clientIpHash(): string {
  const request = getRequest();
  if (!request) return "";
  const h = request.headers;
  const ip = (h.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || h.get("x-real-ip")?.trim() || "";
  if (!ip) return "";
  const salt = process.env.BETTER_AUTH_SECRET?.trim() || "gold-flow-trial";
  return createHash("sha256").update(`${salt}|${ip}`).digest("hex").slice(0, 32);
}

/** מי חתם בקישור: כתובת ה־IP וסוג המכשיר, כחלק מהראיות. אין בקשה (בדיקות): ריק */
export function requestOrigin(): { ip: string; agent: string } {
  let request: Request | undefined;
  try {
    request = getRequest();
  } catch {
    return { ip: "", agent: "" };
  }
  if (!request) return { ip: "", agent: "" };
  const h = request.headers;
  return { ip: ((h.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || h.get("x-real-ip")?.trim() || "").slice(0, 60), agent: (h.get("user-agent") ?? "").slice(0, 300) };
}
