/**
 * Attendance rules that the screens and the server share (plan-v3 §8). Pure.
 */
import { fmtTime, israelYmd } from "@/lib/mes/rules/dates";
import { hasRole, type Who } from "@/lib/mes/rules/roles";
import { hasGrant } from "@/modules/registry";

/**
 * Separation of duties (plan §8): who may correct, add, delete or acknowledge their OWN punches — the owner, or a person the owner gave
 * "attendance.selfFix" on the worker card (the owner 15.12.2026: "תאפשר לעובדת המשרד לבצע תיקון שעה ליוזר שלה"). Everyone else's punches follow
 * the screen's role check (owner / administration) as before.
 */
export function mayFixOwn(who: Who): boolean {
  return hasRole(who, "owner") || hasGrant(who, "attendance.selfFix");
}

export const OWN_FIX_REFUSED = 'תיקון של ההחתמות שלך עושה הבעלים. הבעלים יכול לתת לך בכרטיס העובד (ניהול ← עובדים) את ההרשאה "תיקון ההחתמות של עצמו"';

/** The Israel date of an instant, YYYY-MM-DD (rules/dates) */
export const israelDate = (at: Date): string => israelYmd(at);

/** An Adkanit employee or card number typed on the workers screen: 1–7 digits, not 0. "" = none */
export function parseAdkanitNo(raw: string): number | null | "bad" {
  const v = raw.trim();
  if (!v) return null;
  if (!/^[0-9]{1,7}$/.test(v)) return "bad";
  const n = Number(v);
  return n >= 1 ? n : "bad";
}

export type Direction = "in" | "out";
export type PunchSource = "lumen" | "goldflow";
export const isDirection = (v: unknown): v is Direction => v === "in" || v === "out";
export const isPunchSource = (v: unknown): v is PunchSource => v === "lumen" || v === "goldflow";

/** The button pre-selected on the phone: the opposite of the worker's last punch; no punch yet (or the last was out) = in */
export const suggestedDirection = (last: Direction | null): Direction => (last === "in" ? "out" : "in");

/** Why a scan was refused, as the phone shows it (t("att.err.<code>")) */
export const PUNCH_ERRORS = ["badLink", "unknownKiosk", "revoked", "otherPlant", "badCode", "expired", "future", "replay", "lumen", "rate", "moduleOff", "noPasskey", "passkeyFailed", "passkeyChallenge"] as const;
export type PunchError = (typeof PUNCH_ERRORS)[number];

/** Scans per worker per minute before "too many tries" */
export const RATE_PER_MIN = 10;

export type DayPunch = { at: Date; direction: Direction };
export type DayRow = { date: string; in: Date | null; out: Date | null; missingExit: boolean; missingEntry: boolean; punches: number };

/**
 * One worker's punches into Israel days: the first in and the last out of the day. A day whose last punch is "in" has a missing exit,
 * unless the next punch (the next day, before noon) is the "out" of a night shift: plan §8, a shift belongs to the day it started.
 */
export function dayRows(punches: readonly DayPunch[]): DayRow[] {
  const sorted = [...punches].sort((a, b) => a.at.getTime() - b.at.getTime());
  const rows = new Map<string, DayRow>();
  const nightOut = new Set<number>();
  sorted.forEach((p, i) => {
    if (p.direction !== "out" || i === 0) return;
    const prev = sorted[i - 1]!;
    // an out within 16 hours of an in on an earlier day closes that night shift
    if (prev.direction === "in" && israelDate(prev.at) !== israelDate(p.at) && p.at.getTime() - prev.at.getTime() <= 16 * 3600_000) nightOut.add(i);
  });
  sorted.forEach((p, i) => {
    const date = nightOut.has(i) ? israelDate(sorted[i - 1]!.at) : israelDate(p.at);
    const row = rows.get(date) ?? { date, in: null, out: null, missingExit: false, missingEntry: false, punches: 0 };
    row.punches += 1;
    if (p.direction === "in" && !row.in) row.in = p.at;
    if (p.direction === "out") row.out = p.at;
    rows.set(date, row);
  });
  for (const row of rows.values()) {
    const mine = sorted.filter((p, i) => (nightOut.has(i) ? israelDate(sorted[i - 1]!.at) : israelDate(p.at)) === row.date);
    const last = mine[mine.length - 1];
    row.missingExit = last?.direction === "in";
    row.missingEntry = mine[0]?.direction === "out";
  }
  return [...rows.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Israel time HH:MM for a screen (rules/dates) */
export const israelTime = (at: Date): string => fmtTime(at);
