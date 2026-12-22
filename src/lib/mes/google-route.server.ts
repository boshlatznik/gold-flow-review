/**
 * Google Route Optimization ו־Geocoding (server-only). Route Optimization דורש חשבון שירות ולא מפתח API.
 * הסוד במשתנה GOOGLE_ROUTE_KEY_JSON ב־Vercel, ואת התוכן שלו מזינים הבעלים בלבד. בלעדיו האתר עובד, ורק החישוב מסביר שעוד לא חובר.
 * לא נשלחים לגוגל שם איש קשר או טלפון: רק מיקומים, זמנים וכתובת לאיתור.
 */
import { importPKCS8, SignJWT } from "jose";
import { addressOneLine } from "@/lib/mes/rules/delivery-pack";
import { cacheByKey } from "@/lib/mes/rules/cache-by-key";
import { mapPlaces, placeQueryKey, placesRequest, PLACES_CACHE_MS, PLACES_FIELD_MASK, type FoundPlace } from "@/lib/mes/rules/place-search";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
/** every call to Google stops after this long (audit 10.12 #20: no timeout = a hung call held the screen until the function's limit) */
export const GOOGLE_TIMEOUT_MS = 15_000;
/** optimizeTours asks Google's solver for up to 15 s (rules/route-plan.ts `timeout: "15s"`), so the answer gets that plus a margin */
export const GOOGLE_SOLVE_TIMEOUT_MS = 30_000;
const SCOPE = "https://www.googleapis.com/auth/cloud-platform";

type Key = { client_email: string; private_key: string; project_id: string };

function readKey(): Key | null {
  const raw = process.env.GOOGLE_ROUTE_KEY_JSON ?? "";
  if (!raw.trim()) return null;
  try {
    const k = JSON.parse(raw) as Partial<Key>;
    return k.client_email && k.private_key && k.project_id ? (k as Key) : null;
  } catch {
    return null;
  }
}

export const googleRouteReady = () => readKey() !== null;

let cached: { token: string; until: number; email: string } | null = null;

async function accessToken(key: Key): Promise<string> {
  if (cached && cached.email === key.client_email && cached.until > Date.now() + 60_000) return cached.token;
  const signer = await importPKCS8(key.private_key, "RS256");
  const assertion = await new SignJWT({ scope: SCOPE })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(key.client_email)
    .setAudience(TOKEN_URL)
    .setIssuedAt()
    .setExpirationTime("55m")
    .sign(signer);
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
  });
  if (!res.ok) throw new GoogleError(`token ${res.status}`);
  const body = (await res.json()) as { access_token?: string; expires_in?: number };
  if (!body.access_token) throw new GoogleError("token empty");
  cached = { token: body.access_token, until: Date.now() + (body.expires_in ?? 3300) * 1000, email: key.client_email };
  return body.access_token;
}

/** הודעה טכנית ליומן. המסך מציג משפט משלו */
export class GoogleError extends Error {}

function needKey(): Key {
  const key = readKey();
  if (!key) throw new GoogleError("no key");
  return key;
}

export async function optimizeTours<T>(body: unknown): Promise<T> {
  const key = needKey();
  const res = await fetch(`https://routeoptimization.googleapis.com/v1/projects/${encodeURIComponent(key.project_id)}:optimizeTours`, {
    method: "POST",
    signal: AbortSignal.timeout(GOOGLE_SOLVE_TIMEOUT_MS),
    headers: { authorization: `Bearer ${await accessToken(key)}`, "content-type": "application/json", "x-goog-user-project": key.project_id },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new GoogleError(`optimizeTours ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as T;
}

const EXACT = new Set(["ROOFTOP", "RANGE_INTERPOLATED"]);

export type Geocoded = { lat: number; lng: number; quality: "" | "approx" };

export type { FoundPlace };

/**
 * חיפוש מקום לפי שם או טקסט חופשי ("לקוח כב", "אמג'ד ג.ר"), כמו החיפוש בגוגל מפות ובווייז (בעלים 18.11, הבעלים 3.12).
 * עד 5 תוצאות בישראל, והשדות היחידים שמבקשים הם שם, כתובת ומיקום (FieldMask מינימלי). דורש את Places API (New) בפרויקט של גוגל.
 */
async function fetchPlaces(text: string): Promise<FoundPlace[]> {
  const key = needKey();
  const res = await fetch("https://places.googleapis.com/v1/places:searchText", {
    method: "POST",
    signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    headers: {
      authorization: `Bearer ${await accessToken(key)}`,
      "x-goog-user-project": key.project_id,
      "content-type": "application/json",
      "x-goog-fieldmask": PLACES_FIELD_MASK,
    },
    body: JSON.stringify(placesRequest(text)),
  });
  if (!res.ok) throw new GoogleError(`places ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return mapPlaces(await res.json());
}

// מטמון 30 יום לפי שאילתה, בזיכרון של מופע השרת (אין טבלת מטמון: בלי מיגרציה). "לא נמצא" לא נשמר
const beforeFetch = new Map<string, () => Promise<void>>();
const placeCache = cacheByKey<FoundPlace[]>(
  async (q) => {
    await beforeFetch.get(q)?.();
    const found = await fetchPlaces(q);
    return found.length ? found : null;
  },
  PLACES_CACHE_MS,
  { max: 500 },
);

/** before רץ רק כשצריך לקרוא לגוגל (החטאה במטמון): שם נספרת המכסה החודשית */
export async function searchPlaces(text: string, before: () => Promise<void> = async () => {}): Promise<FoundPlace[]> {
  const q = placeQueryKey(text);
  beforeFetch.set(q, before);
  try {
    return (await placeCache(q)) ?? [];
  } finally {
    beforeFetch.delete(q);
  }
}

/** null: גוגל לא מצא את הכתובת */
export async function geocodeAddress(address: string): Promise<Geocoded | null> {
  const key = needKey();
  const query = new URLSearchParams({ languageCode: "he", regionCode: "IL" });
  const res = await fetch(`https://geocode.googleapis.com/v4/geocode/address/${encodeURIComponent(addressOneLine(address))}?${query}`, {
    signal: AbortSignal.timeout(GOOGLE_TIMEOUT_MS),
    headers: { authorization: `Bearer ${await accessToken(key)}`, "x-goog-user-project": key.project_id },
  });
  if (!res.ok) throw new GoogleError(`geocode ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const body = (await res.json()) as { results?: { location?: { latitude?: number; longitude?: number }; granularity?: string }[] };
  const first = body.results?.[0];
  const lat = first?.location?.latitude;
  const lng = first?.location?.longitude;
  if (typeof lat !== "number" || typeof lng !== "number") return null;
  return { lat, lng, quality: EXACT.has(first?.granularity ?? "") ? "" : "approx" };
}
