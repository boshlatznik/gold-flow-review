/**
 * נסיעות מנקודות המיקום של המשאית: נקודה כל 5 דקות בנסיעה, ובעמידה לא נשלח כלום.
 * הפרש של יותר מ־15 דקות בין נקודות פותח נסיעה חדשה. הק"מ הוא קו ישר בין נקודות, ולכן הערכה נמוכה מעט מהמונה.
 */
export type TruckPoint = { at: number; lat: number; lng: number };
export type TruckTrip = { from: number; to: number; km: number; minutes: number; points: number };
export type TruckDay = { day: string; km: number; minutes: number };

const NEW_TRIP_MS = 15 * 60_000;
const IMPOSSIBLE_KMH = 200;

export function distanceKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const r = Math.PI / 180;
  const dLat = (b.lat - a.lat) * r;
  const dLng = (b.lng - a.lng) * r;
  const s = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * r) * Math.cos(b.lat * r) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(s));
}

/** נקודות בכל סדר. קפיצה בלתי אפשרית (שיבוש GPS) לא נספרת במרחק */
export function splitTrips(points: TruckPoint[]): TruckTrip[] {
  const sorted = [...points].sort((a, b) => a.at - b.at);
  const trips: TruckTrip[] = [];
  let cur: TruckTrip | null = null;
  let last: TruckPoint | null = null;
  for (const p of sorted) {
    if (!cur || !last || p.at - last.at > NEW_TRIP_MS) {
      cur = { from: p.at, to: p.at, km: 0, minutes: 0, points: 1 };
      trips.push(cur);
    } else {
      const km = distanceKm(last, p);
      const hours = (p.at - last.at) / 3_600_000;
      if (hours > 0 && km / hours <= IMPOSSIBLE_KMH) cur.km += km;
      cur.to = p.at;
      cur.points++;
      cur.minutes = Math.round((cur.to - cur.from) / 60_000);
    }
    last = p;
  }
  return trips;
}

/** סיכום לכל יום, לפי פונקציה שנותנת את היום של רגע נתון */
export function dayTotals(points: TruckPoint[], dayOf: (at: number) => string): TruckDay[] {
  const byDay = new Map<string, TruckPoint[]>();
  for (const p of points) {
    const day = dayOf(p.at);
    byDay.set(day, [...(byDay.get(day) ?? []), p]);
  }
  return [...byDay.entries()]
    .map(([day, list]) => {
      const trips = splitTrips(list);
      return { day, km: trips.reduce((n, t) => n + t.km, 0), minutes: trips.reduce((n, t) => n + t.minutes, 0) };
    })
    .sort((a, b) => a.day.localeCompare(b.day));
}

export function wazeLink(lat: number, lng: number): string {
  return `https://waze.com/ul?ll=${lat},${lng}&navigate=yes`;
}

const SILENT_MS = 35 * 60_000;
const FRIDAY_END = 13 * 60;

/**
 * טלפון שלא דיווח 35 דקות בשעות העבודה. בעמידה הטלפון שולח רק "אני חי", ולכן גם משאית שעומדת נספרת.
 * בתחילת היום מחכים 35 דקות, כדי שלא יתריע על הלילה. שבת אין.
 */
export function isSilent(input: { lastReportMs: number; nowMs: number; weekday: number; minuteOfDay: number; startMinute: number; endMinute: number }): boolean {
  const { lastReportMs, nowMs, weekday, minuteOfDay, startMinute, endMinute } = input;
  if (weekday === 6) return false;
  const end = weekday === 5 ? Math.min(endMinute, FRIDAY_END) : endMinute;
  if (minuteOfDay < startMinute + 35 || minuteOfDay > end) return false;
  return nowMs - lastReportMs > SILENT_MS;
}
