/**
 * סידור יום (בעלים 4.11: המשרד בוחר משאית, המערכת מסדרת). בלי רשת ובלי מסד: מהתעודות לתחנות, מהתחנות לבקשה ל־Google Route Optimization,
 * ומהתשובה לתחנות עם שעת הגעה ואזהרות. תחנה שלא נכנסת לא נעלמת: היא נשארת ברשימה עם הסיבה.
 * בקשה נפרדת לכל משאית, כי כך המכסה החינמית היא 5,000 תחנות בחודש. גוגל מנתב כמו רכב רגיל, בלי מצב משאית.
 */
import { israelInstant } from "./dates";
import { windowsOn } from "./receiving-hours";
import { distanceKm } from "./truck-trips";

/** גבול קשיח בקוד: התקציב בגוגל הוא התראה בלבד ולא עוצר */
export const MAX_STOPS_MONTH = 3000;
export const MAX_GEOCODES_MONTH = 1000;

export type PlanNote = {
  id: string;
  docNo: string;
  customer: string;
  address: string;
  lat: number | null;
  lng: number | null;
  /** "approx" כשגוגל מצא רק אזור ולא כתובת מדויקת */
  quality: string;
  hours: string;
  needsCoord: boolean;
  coordHours: number;
  /** משטחים בתעודה: זמן הפריקה הנלמד תלוי בהם */
  pallets?: number;
  /** תיאום עם הלקוח: אזהרה למשרד, "לא ביום הזה", ואיש הקשר לנהג */
  confirmWarning?: string;
  declined?: boolean;
  contact?: string;
  phone?: string;
  /** זמן פריקה קבוע מכרטיס הלקוח (בעלים 17.11); ריק = נלמד או לפי ההגדרות */
  unloadMinutes?: number | null;
};

export type PlanSettings = { depotLat: number; depotLng: number; startMinute: number; endMinute: number; unloadMinutes: number; extraNoteMinutes: number };

export type PlanStop = {
  key: string;
  noteIds: string[];
  docNos: string[];
  customer: string;
  address: string;
  lat: number | null;
  lng: number | null;
  hours: string;
  windows: { from: number; to: number }[] | null;
  minutes: number;
  warnings: string[];
  /** לא נשלחת לחישוב: אין מיקום, או סגור באותו יום */
  blocked: boolean;
  /** לא נכנסה במסלול */
  skipped: boolean;
  eta: string;
  /** דקות מההגעה ועד סוף שעות הקבלה */
  margin: number | null;
  /** הגעה משוערת אחרי שינוי ידני, בלי גוגל */
  estimated: boolean;
  pallets: number;
  /** זמן הפריקה נלמד מביקורים קודמים, ולא מההגדרות */
  learned: boolean;
  contact?: string;
  phone?: string;
  /** DISPATCH-V2 (the owner 1.12): התחנה נעוצה בראש המסלול. החישוב שומר את התחנות הנעוצות בסדר שלהן ומסדר את השאר מהאחרונה שבהן */
  pinned?: boolean;
};

export const weekdayOf = (ymd: string) => new Date(`${ymd}T12:00:00Z`).getUTCDay();

/** זמן פריקה שנלמד למקום ולמספר משטחים, או null כשעוד אין מספיק ביקורים */
export type ServiceFor = (key: string, pallets: number) => number | null;

export function buildStops(notes: PlanNote[], settings: Pick<PlanSettings, "unloadMinutes" | "extraNoteMinutes">, ymd: string, service?: ServiceFor): PlanStop[] {
  const groups = new Map<string, PlanNote[]>();
  for (const n of notes) {
    const address = n.address.replace(/\s+/g, " ").trim().toLowerCase();
    // תעודה בלי כתובת היא תחנה בפני עצמה: אי אפשר לדעת שזה אותו מקום
    const key = address ? `${n.customer}|${address}` : n.id;
    groups.set(key, [...(groups.get(key) ?? []), n]);
  }
  const day = weekdayOf(ymd);
  return [...groups.entries()].map(([key, list]) => {
    const first = list[0]!;
    const hours = list.find((n) => n.hours.trim())?.hours.trim() ?? "";
    const windows = hours ? windowsOn(hours, day) : null;
    const coord = list.find((n) => n.needsCoord);
    const located = list.find((n) => n.lat !== null && n.lng !== null);
    const warnings: string[] = [];
    if (!located) warnings.push("הכתובת לא נמצאה על המפה");
    else if (list.some((n) => n.quality === "approx")) warnings.push("המיקום בקירוב בלבד, כדאי לבדוק");
    if (hours && windows === null) warnings.push(`שעות הקבלה לא נקראו: ${hours}`);
    if (windows && windows.length === 0) warnings.push("סגור ביום הזה לפי שעות הקבלה");
    const pallets = list.reduce((n, x) => n + (x.pallets ?? 0), 0);
    const fixedMinutes = list.find((n) => n.unloadMinutes && n.unloadMinutes > 0)?.unloadMinutes ?? null;
    const learnedMinutes = fixedMinutes ?? service?.(key, pallets) ?? null;
    for (const n of list) if (n.confirmWarning && !warnings.includes(n.confirmWarning)) warnings.push(n.confirmWarning);
    const declined = list.every((n) => n.declined);
    if (coord) warnings.push(coord.coordHours > 0 ? `דורש תיאום ${coord.coordHours} שעות לפני` : "דורש תיאום מראש");
    return {
      key,
      noteIds: list.map((n) => n.id),
      docNos: list.map((n) => n.docNo),
      customer: first.customer,
      address: first.address,
      lat: located?.lat ?? null,
      lng: located?.lng ?? null,
      hours,
      windows,
      minutes: learnedMinutes ?? settings.unloadMinutes + settings.extraNoteMinutes * (list.length - 1),
      pallets,
      learned: learnedMinutes !== null && fixedMinutes === null,
      warnings,
      blocked: !located || (windows !== null && windows.length === 0) || declined,
      contact: list.find((n) => n.contact)?.contact ?? "",
      phone: list.find((n) => n.phone)?.phone ?? "",
      skipped: false,
      eta: "",
      margin: null,
      estimated: false,
    };
  });
}

/** גוגל דוחה חלקי שנייה ("nanos must be unset", חישוב מ"עכשיו" ב־17.11): תמיד שנייה שלמה */
const iso = (ms: number) => new Date(Math.ceil(ms / 1000) * 1000).toISOString();
const place = (lat: number, lng: number) => ({ latitude: lat, longitude: lng });

/** חלון קבלה בזמן אמיתי, אחרי שמורידים את זמן הפריקה: מי שמגיע חמש דקות לפני הסגירה לא מספיק לפרוק */
function realWindows(stop: PlanStop, ymd: string, startMs: number, endMs: number) {
  return (stop.windows ?? []).flatMap((w) => {
    const from = Math.max(israelInstant(ymd, w.from).getTime(), startMs);
    const to = Math.min(israelInstant(ymd, w.to).getTime() - stop.minutes * 60_000, endMs);
    return from < to ? [{ startTime: iso(from), endTime: iso(to) }] : [];
  });
}

export type RouteInput = {
  ymd: string;
  settings: PlanSettings;
  stops: PlanStop[];
  nowMs: number;
  /** "חשב מחדש" מהטלפון: מהמיקום הנוכחי ולא מהמפעל */
  from?: { lat: number; lng: number };
  vehicle: string;
  /** פי כמה המשאית איטית מהרכב של גוגל, מנסיעות קודמות. 1 = כמו גוגל */
  travelFactor?: number;
};

/** הבקשה, והתחנות שכבר אי אפשר להגיע אליהן בזמן (לא נשלחות) */
export function buildRouteRequest(input: RouteInput): { body: Record<string, unknown>; sent: PlanStop[]; late: PlanStop[] } {
  const { ymd, settings, vehicle } = input;
  const endMs = israelInstant(ymd, settings.endMinute).getTime();
  // יציאה "מעכשיו" מתחילה בדקה שלמה הבאה
  const startMs = Math.min(Math.max(israelInstant(ymd, settings.startMinute).getTime(), Math.ceil(input.nowMs / 60_000) * 60_000), endMs - 60_000);
  const sent: PlanStop[] = [];
  const late: PlanStop[] = [];
  const shipments = input.stops.flatMap((stop) => {
    if (stop.blocked || stop.lat === null || stop.lng === null) return [];
    const timeWindows = realWindows(stop, ymd, startMs, endMs);
    if (stop.windows && timeWindows.length === 0) {
      late.push(stop);
      return [];
    }
    sent.push(stop);
    return [
      {
        label: String(sent.length - 1),
        // בלי קנס גוגל מחייב את התחנה, וכשהיא לא נכנסת אין פתרון בכלל
        penaltyCost: 1_000_000,
        deliveries: [{ arrivalLocation: place(stop.lat, stop.lng), duration: `${stop.minutes * 60}s`, ...(timeWindows.length > 0 ? { timeWindows } : {}) }],
      },
    ];
  });
  const start = input.from ?? { lat: settings.depotLat, lng: settings.depotLng };
  return {
    sent,
    late,
    body: {
      model: {
        globalStartTime: iso(startMs),
        globalEndTime: iso(endMs),
        shipments,
        vehicles: [
          {
            label: vehicle,
            travelMode: "DRIVING",
            startLocation: place(start.lat, start.lng),
            endLocation: place(settings.depotLat, settings.depotLng),
            startTimeWindows: [{ startTime: iso(startMs) }],
            endTimeWindows: [{ endTime: iso(endMs) }],
            // המטרה: הזמן הקצר ביותר
            costPerHour: 1,
            ...(input.travelFactor && input.travelFactor !== 1 ? { travelDurationMultiple: input.travelFactor } : {}),
          },
        ],
      },
      considerRoadTraffic: true,
      populatePolylines: true,
      timeout: "15s",
    },
  };
}

type GoogleVisit = { shipmentIndex?: number; shipmentLabel?: string; startTime?: string };
type GoogleSkip = { index?: number; label?: string; reasons?: { code?: string }[] };
export type GoogleRoute = {
  routes?: { visits?: GoogleVisit[]; routePolyline?: { points?: string }; hasTrafficInfeasibilities?: boolean; vehicleStartTime?: string; vehicleEndTime?: string }[];
  skippedShipments?: GoogleSkip[];
};

function skipReason(codes: string[]): string {
  if (codes.some((c) => c.includes("TIME_WINDOWS") || c.includes("TIME_LIMIT") || c.includes("DURATION_LIMIT"))) return "לא נכנסת בזמן: שעות הקבלה או סוף יום העבודה";
  if (codes.some((c) => c.includes("DISTANCE_LIMIT"))) return "לא נכנסת: רחוק מדי";
  return "לא נכנסת בזמן";
}

function marginOf(stop: PlanStop, ymd: string, etaMs: number): number | null {
  const open = (stop.windows ?? []).map((w) => israelInstant(ymd, w.to).getTime()).filter((to) => to >= etaMs);
  return open.length > 0 ? Math.round((Math.min(...open) - etaMs) / 60_000) : null;
}

export type RouteResult = { ordered: PlanStop[]; polyline: string; startAt: string; endAt: string; trafficWarning: boolean };

/** מחזיר קודם את התחנות שנכנסו בסדר הנסיעה, ואחריהן את כל מה שלא נכנס, עם הסיבה */
export function readRouteResponse(input: { ymd: string; all: PlanStop[]; sent: PlanStop[]; late: PlanStop[] }, res: GoogleRoute): RouteResult {
  const route = res.routes?.[0];
  const visits = route?.visits ?? [];
  const stopOf = (label: string | undefined, index: number | undefined) => input.sent[Number(label ?? index ?? 0)];
  const ordered: PlanStop[] = [];
  for (const v of visits) {
    const stop = stopOf(v.shipmentLabel, v.shipmentIndex);
    if (!stop || !v.startTime) continue;
    const etaMs = Date.parse(v.startTime);
    ordered.push({ ...stop, eta: new Date(etaMs).toISOString(), margin: marginOf(stop, input.ymd, etaMs), skipped: false, estimated: false });
  }
  const placed = new Set(ordered.map((s) => s.key));
  const skipped = (res.skippedShipments ?? []).flatMap((s) => {
    const stop = stopOf(s.label, s.index);
    return stop ? [{ ...stop, skipped: true, warnings: [...stop.warnings, skipReason((s.reasons ?? []).map((r) => r.code ?? ""))] }] : [];
  });
  const told = new Set(skipped.map((s) => s.key));
  const unseen = input.sent.filter((s) => !placed.has(s.key) && !told.has(s.key)).map((s) => ({ ...s, skipped: true, warnings: [...s.warnings, "לא נכנסת בזמן"] }));
  const late = input.late.map((s) => ({ ...s, skipped: true, warnings: [...s.warnings, "שעות הקבלה כבר עברו"] }));
  const lateKeys = new Set(late.map((s) => s.key));
  const sentKeys = new Set(input.sent.map((s) => s.key));
  const blocked = input.all.filter((s) => !sentKeys.has(s.key) && !lateKeys.has(s.key));
  return {
    ordered: [...ordered, ...skipped, ...unseen, ...late, ...blocked],
    polyline: route?.routePolyline?.points ?? "",
    startAt: route?.vehicleStartTime ?? "",
    endAt: route?.vehicleEndTime ?? "",
    trafficWarning: Boolean(route?.hasTrafficInfeasibilities),
  };
}

const ROAD_FACTOR = 1.35;
const ROAD_KMH = 45;

/** driving time between two points without Google: straight line × road factor at an average speed (the same estimate as estimateOrder) */
export function roadMs(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  return (distanceKm(a, b) * ROAD_FACTOR * 3_600_000) / ROAD_KMH;
}

/**
 * אחרי שינוי סדר ביד אין תשובה של גוגל לסדר החדש. הערכה לפי מרחק בקו ישר, ומסומנת ככזו על המסך ובהדפסה.
 * תחנה שמגיעים אליה אחרי הסגירה מקבלת אזהרה, והמשרד מחליט.
 */
/**
 * שעת היציאה בפועל, בדקות מחצות: מה שהמנהל קבע ליום, אחרת ההגדרה. ליום של היום — לא לפני עכשיו, מעוגל קדימה ל־5 דקות
 * (בעלים 17.11: "שעת היציאה צריכה להיות שונה אם הזמן מתקדם").
 */
export function departureMinute(ymd: string, startMinute: number, override: number | null, nowMs: number): number {
  const base = override ?? startMinute;
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).formatToParts(new Date(nowMs));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? "";
  const today = `${get("year")}-${get("month")}-${get("day")}`;
  if (ymd !== today) return base;
  const now = (Number(get("hour")) % 24) * 60 + Number(get("minute"));
  return Math.max(base, Math.ceil(now / 5) * 5);
}

export function estimateOrder(stops: PlanStop[], settings: PlanSettings, ymd: string): PlanStop[] {
  let clock = israelInstant(ymd, settings.startMinute).getTime();
  let at: { lat: number; lng: number } = { lat: settings.depotLat, lng: settings.depotLng };
  const LATE = "לפי הסדר הזה ההגעה אחרי סוף שעות הקבלה";
  return stops.map((s) => {
    const clean = s.warnings.filter((w) => w !== LATE);
    if (s.blocked || s.skipped || s.lat === null || s.lng === null) return { ...s, warnings: clean };
    clock += roadMs(at, { lat: s.lat, lng: s.lng });
    const opens = (s.windows ?? []).map((w) => israelInstant(ymd, w.from).getTime());
    const next = opens.filter((o) => o >= clock);
    const isOpen = (s.windows ?? []).some((w) => clock >= israelInstant(ymd, w.from).getTime() && clock <= israelInstant(ymd, w.to).getTime());
    if (!isOpen && next.length > 0) clock = Math.min(...next);
    const margin = marginOf(s, ymd, clock);
    const late = s.windows !== null && margin === null;
    const out = { ...s, eta: new Date(clock).toISOString(), margin, estimated: true, warnings: late ? [...clean, LATE] : clean };
    clock += s.minutes * 60_000;
    at = { lat: s.lat, lng: s.lng };
    return out;
  });
}

/**
 * DISPATCH-V2 (the owner 1.12: "עם אפשרות לסידור של ראשון וכל השאר יסתדר אוטומטית"): נעיצה בראש המסלול.
 * הנעוצות הן תחילת המסלול, בסדר שבחרו; גוגל מסדר את השאר מהמקום ומהשעה שבהם יוצאים מהנעוצה האחרונה.
 * נעיצה באמצע המסלול לא קיימת: נועצים את התחנות הראשונות.
 */
/** הנעוצות שנשמרו בסידור: הרצף מתחילת המסלול של תחנות עם pinned */
export function storedPins(prev: Pick<PlanStop, "key" | "pinned">[]): string[] {
  const out: string[] = [];
  for (const s of prev) {
    if (!s.pinned) break;
    out.push(s.key);
  }
  return out;
}

/** מחלק את התחנות לנעוצות (בסדר המפתחות, רק מה שאפשר לנסוע אליו) ולשאר. מפתח שכבר לא בסידור — נשמט */
export function splitPinned(stops: PlanStop[], keys: string[]): { head: PlanStop[]; rest: PlanStop[] } {
  const byKey = new Map(stops.map((s) => [s.key, s]));
  const head: PlanStop[] = [];
  for (const k of [...new Set(keys)]) {
    const s = byKey.get(k);
    if (!s || s.blocked || s.lat === null || s.lng === null) break;
    head.push({ ...s, pinned: true });
  }
  const inHead = new Set(head.map((s) => s.key));
  return { head, rest: stops.filter((s) => !inHead.has(s.key)).map((s) => ({ ...s, pinned: false })) };
}

/** סדר העמסה: מה שיורד ראשון עולה אחרון */
export const loadingOrder = <T extends { blocked: boolean; skipped: boolean }>(stops: T[]): T[] => stops.filter((s) => !s.blocked && !s.skipped).reverse();

/** קו מקודד של גוגל לנקודות [lng, lat] של המפה */
export function decodePolyline(encoded: string): [number, number][] {
  const out: [number, number][] = [];
  let i = 0;
  let lat = 0;
  let lng = 0;
  const next = () => {
    let shift = 0;
    let value = 0;
    let b: number;
    do {
      b = encoded.charCodeAt(i++) - 63;
      value |= (b & 0x1f) << shift;
      shift += 5;
    } while (b >= 0x20 && i < encoded.length);
    return value & 1 ? ~(value >> 1) : value >> 1;
  };
  while (i < encoded.length) {
    lat += next();
    lng += next();
    out.push([lng / 1e5, lat / 1e5]);
  }
  return out;
}

/** פחות משעה עד סוף יום העבודה: אין מה לסדר, ואומרים את זה במקום לשלוח לגוגל בקשה שאי אפשר לפתור */
export function dayLeftProblem(ymd: string, settings: Pick<PlanSettings, "startMinute" | "endMinute">, nowMs: number): string {
  const endMs = israelInstant(ymd, settings.endMinute).getTime();
  const startMs = Math.max(israelInstant(ymd, settings.startMinute).getTime(), nowMs);
  return endMs - startMs < 60 * 60_000 ? "יום העבודה ביום הזה כבר נגמר, לפי ההגדרות למטה. מסדרים ליום אחר." : "";
}
