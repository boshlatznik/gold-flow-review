/**
 * חיפוש מקום כמו בווייז (הבעלים 3.12: "ספק אמג'ד - ג.ר. אין לו כתובת, אבל כשכותבים את שמו בווייז מוצאים את המקום").
 * לווייז אין API ציבורי לחיפוש, ולכן החיפוש הוא Google Places (Text Search), והקישור לווייז הוא הגיבוי שעובד גם בלעדיו.
 * קובץ טהור (בלי שרת ובלי רשת): מיפוי התשובה של גוגל, מפתח המטמון, קישור וייז, פירוק כתובת לרחוב ועיר, וקואורדינטות תקינות.
 */
// type בלבד: אין כאן import של קוד, כדי שקבצי הדפדפן שמייבאים את הקובץ הזה (ולידציה של מסכים) לא יגררו אחריו קובץ נוסף
import type { Limiter } from "./mail-contact-form.ts";

export type FoundPlace = { name: string; address: string; lat: number; lng: number };

/** מה המסך מקבל: תוצאות, "לא הופעל" (אין מפתח או שה־API לא פתוח בפרויקט), או "עצור" (יותר מדי חיפושים) */
export type PlaceSearch = { state: "ok" | "disabled" | "limit"; places: FoundPlace[] };

export const PLACES_FIELD_MASK = "places.displayName,places.formattedAddress,places.location";
export const PLACES_MIN_CHARS = 2;
/** מטמון לפי שאילתה: 30 יום, בזיכרון של מופע השרת */
export const PLACES_CACHE_MS = 30 * 24 * 3_600_000;

/** גבולות ישראל והשטחים (עם שוליים): מחוץ להם הקואורדינטה לא נשמרת */
export function cleanCoord(lat: unknown, lng: unknown): { lat: number; lng: number } | null {
  const a = typeof lat === "number" ? lat : typeof lat === "string" && lat.trim() ? Number(lat) : NaN;
  const b = typeof lng === "number" ? lng : typeof lng === "string" && lng.trim() ? Number(lng) : NaN;
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  if (a < 29 || a > 34 || b < 34 || b > 36) return null;
  return { lat: a, lng: b };
}

/** מפתח מטמון: אותו חיפוש בכתיב אחר של רווחים / אותיות לטיניות הוא אותו מפתח */
export const placeQueryKey = (text: string): string => text.replace(/\s+/g, " ").trim().toLowerCase();

type GooglePlaces = { places?: { displayName?: { text?: string }; formattedAddress?: string; location?: { latitude?: number; longitude?: number } }[] };

/** התשובה של places:searchText → עד 5 מקומות עם שם, כתובת ומיקום. בלי מיקום תקין — לא נכנס */
export function mapPlaces(body: unknown): FoundPlace[] {
  const list = body && typeof body === "object" && Array.isArray((body as GooglePlaces).places) ? (body as GooglePlaces).places! : [];
  const out: FoundPlace[] = [];
  for (const p of list) {
    const at = cleanCoord(p?.location?.latitude, p?.location?.longitude);
    if (!at) continue;
    out.push({ name: (p.displayName?.text ?? "").trim(), address: (p.formattedAddress ?? "").trim(), lat: at.lat, lng: at.lng });
    if (out.length >= 5) break;
  }
  return out;
}

/** הגוף של הבקשה לגוגל: עברית, ישראל, וטיית תוצאות לישראל */
export function placesRequest(text: string): Record<string, unknown> {
  return {
    textQuery: text,
    languageCode: "he",
    regionCode: "IL",
    pageSize: 5,
    locationBias: { rectangle: { low: { latitude: 29.4, longitude: 34.2 }, high: { latitude: 33.4, longitude: 35.95 } } },
  };
}

/** "פתח בווייז": שם או כתובת לחיפוש, ו־ll כשהקואורדינטות ידועות. בלי שם ובלי קואורדינטות — אין קישור */
export function wazePlaceLink(p: { name?: string; address?: string; lat?: number | null; lng?: number | null }): string {
  const q = (p.name ?? "").replace(/\s+/g, " ").trim() || (p.address ?? "").replace(/\s+/g, " ").trim();
  const at = cleanCoord(p.lat ?? null, p.lng ?? null);
  if (!q && !at) return "";
  const parts = [q ? `q=${encodeURIComponent(q)}` : "", at ? `ll=${at.lat},${at.lng}` : "", "navigate=yes"].filter(Boolean);
  return `https://waze.com/ul?${parts.join("&")}`;
}

/** "רעי 12, קדומים, ישראל" → רחוב וערים. העיר היא החלק האחרון אחרי שמורידים את שם המדינה. בלי עיר — ריק */
export function splitAddress(formatted: string): { street: string; city: string } {
  const parts = formatted
    .split(",")
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (parts.length && /^(ישראל|israel)$/i.test(parts[parts.length - 1]!)) parts.pop();
  if (parts.length < 2) return { street: parts[0] ?? "", city: "" };
  return { street: parts.slice(0, -1).join(", "), city: parts[parts.length - 1]!.replace(/^\d{5,7}\s+/, "") };
}

/** הכתובת בלי שם המדינה, כמו שנשמרת */
export const placeAddressText = (formatted: string): string => {
  const { street, city } = splitAddress(formatted);
  return [street, city].filter(Boolean).join(", ");
};

/** חיפוש לכל משתמש: 20 לדקה, ו־300 לדקה לכולם (createLimiter, בקובץ השרת). לכל מופע שרת בנפרד, והמטמון והמכסה החודשית מגינים על העלות */
export const PLACE_LIMITS = { perKey: 20, global: 300, windowMs: 60_000 } as const;

export type PlaceSearchDeps = {
  /** יש מפתח של גוגל? */
  ready: () => boolean;
  limiter: Limiter;
  now: () => number;
  /** קריאה אחת לגוגל (עם מטמון). זורקת כש־Places לא פתוח בפרויקט */
  search: (text: string) => Promise<FoundPlace[]>;
  /** שגיאה של גוגל (ולא תקלה אחרת) */
  isGoogleError: (e: unknown) => boolean;
};

/**
 * חיפוש אחד. אף מצב לא קורס: אין מפתח או שה־API לא פתוח — "לא הופעל"; יותר מדי חיפושים — "עצור";
 * טקסט קצר מדי — ריק. תקלה אחרת (רשת, קוד) עולה למעלה ליומן.
 */
export async function runPlaceSearch(deps: PlaceSearchDeps, userKey: string, text: string): Promise<PlaceSearch> {
  const q = text.replace(/\s+/g, " ").trim();
  if (q.length < PLACES_MIN_CHARS) return { state: "ok", places: [] };
  if (!deps.ready()) return { state: "disabled", places: [] };
  if (!deps.limiter.take(userKey, deps.now())) return { state: "limit", places: [] };
  try {
    return { state: "ok", places: await deps.search(q) };
  } catch (e) {
    if (deps.isGoogleError(e)) return { state: "disabled", places: [] };
    throw e;
  }
}
