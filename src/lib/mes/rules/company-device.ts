/**
 * The company device in the vehicle (the owner 2.12: "אני רוצה לראות בתור בעלים כל הזמן איפה נמצא הנהג. האפליקציה במכשיר של הנהג תהיה תמיד דלוקה -
 * מכשיר של החברה - נשאר תמיד ברכב - ישדר מיקום כל הזמן"). A third kind of the paired phone (driver_devices.phone_kind, free text: no migration):
 * personal (tracks on a tap), work (by itself 07:00–19:00, owner 17.11), vehicle (always, all day). Behind the plant module new_app:
 * with it off a "vehicle" phone behaves as a work phone, so the driver app gets exactly what it got before. Pure.
 */
export type PhoneKind = "personal" | "work" | "vehicle";

/** after this many minutes without a point a company device shows "לא שידר X דק׳" */
export const SILENT_WARN_MIN = 15;
/** how far back the last point of a company device is looked for (bounded read, truck_points by device and time) */
export const COMPANY_LAST_DAYS = 30;

export const phoneKindOf = (raw: unknown): PhoneKind => (raw === "work" ? "work" : raw === "vehicle" ? "vehicle" : "personal");

/** what the driver app gets in plan().phone */
export function phoneTracking(kind: PhoneKind, newApp: boolean): { kind: PhoneKind; autoTrack: boolean; fromMinute: number; toMinute: number } {
  if (kind === "vehicle" && newApp) return { kind: "vehicle", autoTrack: true, fromMinute: 0, toMinute: 24 * 60 };
  const k = kind === "vehicle" ? "work" : kind;
  return { kind: k, autoTrack: k === "work", fromMinute: 7 * 60, toMinute: 19 * 60 };
}

/** minutes since the last point, for a company device; null for other phones, or with no point at all */
export function silentMinutes(kind: PhoneKind, lastAt: string | null | undefined, nowMs: number): number | null {
  if (kind !== "vehicle" || !lastAt) return null;
  const t = Date.parse(lastAt);
  return Number.isNaN(t) ? null : Math.max(0, Math.floor((nowMs - t) / 60_000));
}

/** the warning line, or "" */
export const silentWarn = (silentMin: number | null): boolean => silentMin !== null && silentMin >= SILENT_WARN_MIN;

/** m/s → km/h, rounded; null unknown */
export const kmh = (speed: number | null | undefined): number | null => (speed === null || speed === undefined || Number.isNaN(Number(speed)) ? null : Math.round(Number(speed) * 3.6));
