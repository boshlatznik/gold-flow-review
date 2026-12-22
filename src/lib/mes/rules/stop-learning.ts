/**
 * הערכת זמנים שמשתפרת עם הזמן (בעלים 10.11: "לפי כמות המשטחים לנקודה ולמידת הנקודות").
 * מכל ביקור שנחתם יודעים כמה זמן המשאית עמדה אצל הלקוח, לפי נקודות המיקום (כל 5 דקות) והחתימה, ולכן הדיוק הוא בערך 5 דקות לכל צד.
 * מזה לומדים: זמן בסיס לתחנה ועוד דקות לכל משטח, תיקון לכל מקום, ופי כמה המשאית איטית מהרכב של גוגל בכביש.
 * בלי מספיק ביקורים: מה שבהגדרות, ולא ניחוש.
 */
import { distanceKm } from "./truck-trips";

const NEAR_KM = 0.25;
const MAX_VISIT_MIN = 240;
const MIN_SAMPLES = 5;
/** כמה ביקורים צריך מקום כדי שהתיקון שלו ייחשב חצי. מעט ביקורים לא מזיזים הרבה */
const PLACE_PRIOR = 3;

type Point = { at: number; lat: number; lng: number };

/** ביקור אחד: מהנקודה הראשונה במקום לפני החתימה, ועד הנקודה הראשונה מחוץ למקום אחריה. בלי אחת מהן: null */
export function observeVisit(points: Point[], place: { lat: number; lng: number }, signMs: number): { arriveMs: number; leaveMs: number; minutes: number } | null {
  const sorted = [...points].sort((a, b) => a.at - b.at);
  const near = (p: Point) => distanceKm(p, place) <= NEAR_KM;
  const before = sorted.filter((p) => p.at <= signMs);
  let arriveMs: number | null = null;
  for (let i = before.length - 1; i >= 0 && near(before[i]!); i--) arriveMs = before[i]!.at;
  const left = sorted.find((p) => p.at > signMs && !near(p));
  if (arriveMs === null || !left) return null;
  const minutes = Math.round((left.at - arriveMs) / 60_000);
  return minutes > 0 && minutes <= MAX_VISIT_MIN ? { arriveMs, leaveMs: left.at, minutes } : null;
}

export type ServiceObs = { pallets: number; minutes: number; place: string };
export type ServiceModel = { base: number; perPallet: number; samples: number; places: Record<string, { adj: number; n: number }> };

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** קו ישר: זמן = בסיס + דקות למשטח. כל המשטחים באותו מספר: השיפוע נשאר מההגדרות */
export function fitService(obs: ServiceObs[], fallback: { base: number; perPallet: number }): ServiceModel {
  if (obs.length < MIN_SAMPLES) return { ...fallback, samples: obs.length, places: {} };
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const mp = mean(obs.map((o) => o.pallets));
  const mm = mean(obs.map((o) => o.minutes));
  const varP = mean(obs.map((o) => (o.pallets - mp) ** 2));
  const cov = mean(obs.map((o) => (o.pallets - mp) * (o.minutes - mm)));
  const perPallet = varP > 0 ? clamp(cov / varP, 0, 30) : fallback.perPallet;
  const base = clamp(mm - perPallet * mp, 5, 120);
  const byPlace = new Map<string, number[]>();
  for (const o of obs) byPlace.set(o.place, [...(byPlace.get(o.place) ?? []), o.minutes - (base + perPallet * o.pallets)]);
  const places: ServiceModel["places"] = {};
  for (const [place, residuals] of byPlace) {
    const n = residuals.length;
    places[place] = { adj: (mean(residuals) * n) / (n + PLACE_PRIOR), n };
  }
  return { base, perPallet, samples: obs.length, places };
}

export function serviceMinutes(model: ServiceModel, place: string, pallets: number): number {
  return Math.round(clamp(model.base + model.perPallet * pallets + (model.places[place]?.adj ?? 0), 5, 180));
}

/** פי כמה הנסיעה בפועל ארוכה מזו של גוגל: חציון, רק מ־5 קטעים ומעלה, בין 0.8 ל־1.8 */
export function travelFactor(legs: { planned: number; actual: number }[]): number {
  const ratios = legs.filter((l) => l.planned >= 3 && l.actual > 0).map((l) => l.actual / l.planned).sort((a, b) => a - b);
  if (ratios.length < MIN_SAMPLES) return 1;
  const mid = ratios.length % 2 ? ratios[(ratios.length - 1) / 2]! : (ratios[ratios.length / 2 - 1]! + ratios[ratios.length / 2]!) / 2;
  return Math.round(clamp(mid, 0.8, 1.8) * 100) / 100;
}
