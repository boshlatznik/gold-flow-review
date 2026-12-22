/**
 * DISPATCH-V2 — התראת עצירה (the owner 1.12, דרך ה־CTO): משאית שעומדת הרבה זמן רחוק מתחנה מתוכננת. הסף למפעל
 * (truck_settings.stop_alert_minutes, ברירת מחדל 20). מופיעה בבית של הבעלים ושל הסדרן וב־/ops. טהור.
 */
export type Point = { at: string; lat: number; lng: number };
export type Place = { lat: number; lng: number };

export const STOP_RADIUS_M = 150;
export const NEAR_M = 300;
/** נקודה אחרונה ישנה מזה = אין קליטה / הטלפון כבוי, לא "עומד" */
export const FRESH_MS = 10 * 60_000;

export function metersBetween(a: Place, b: Place): number {
  const R = 6_371_000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(b.lat - a.lat);
  const dLng = toRad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(a.lat)) * Math.cos(toRad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** כמה זמן המשאית באותו מקום: מהנקודה האחרונה אחורה, כל עוד כולן ברדיוס ממנה. null = אין נקודה טרייה */
export function stoppedSince(points: Point[], nowMs: number): { sinceMs: number; minutes: number; at: Place } | null {
  const sorted = [...points].sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
  const last = sorted[0];
  if (!last || nowMs - Date.parse(last.at) > FRESH_MS) return null;
  let since = Date.parse(last.at);
  for (const p of sorted.slice(1)) {
    if (metersBetween(last, p) > STOP_RADIUS_M) break;
    since = Date.parse(p.at);
  }
  return { sinceMs: since, minutes: Math.floor((nowMs - since) / 60_000), at: { lat: last.lat, lng: last.lng } };
}

/** התראה: עומדת לפחות הסף, ולא ליד המפעל ולא ליד אף תחנה בסידור (שם עצירה היא פריקה) */
export function stopAlert(input: { points: Point[]; nowMs: number; thresholdMin: number; depot: Place | null; stops: Place[] }): { minutes: number; at: Place; sinceMs: number } | null {
  const s = stoppedSince(input.points, input.nowMs);
  if (!s || s.minutes < input.thresholdMin) return null;
  const near = [...(input.depot ? [input.depot] : []), ...input.stops].some((p) => metersBetween(p, s.at) <= NEAR_M);
  return near ? null : s;
}
