/**
 * The Lumen bridge's fill rule (the owner 15.12.2026: the punches of the Lumen clock reach the site from GOLD FLOW Server, instead of the 20:00
 * task on the former IT person's PC). The same rule that task used (attendance-setup, 14.12):
 *   • a clock punch is NOT added when the worker already has a punch within 2 minutes of it in any direction, or within 30 minutes in the
 *     same direction;
 *   • every punch the site has counts: deleted ones and the ORIGINAL time and direction of a corrected one too, so a manager's fix or delete
 *     is never undone by the clock;
 *   • a punch added in the same pass counts as well (a double tap on the clock is one punch).
 * The clock knows a worker by the number enrolled on it: the Adkanit card number, else the employee number. Pure.
 */
import type { Direction } from "@/modules/attendance/rules/punch";

export const NEAR_ANY_S = 120;
export const NEAR_SAME_S = 30 * 60;
export const FILL_DAYS = 7;
export const LUMEN_REASON = "השלמה משעון לומן";
export const LUMEN_BY = "lumen";

export type LumenPunch = { user: string; at: string; dir: string };
export type LumenMember = { userId: string; cardNo: number | null; empNo: number | null };
export type KnownPunch = { userId: string; atMs: number; dir: Direction };
export type LumenAdd = { userId: string; atMs: number; dir: Direction; cardNo: number | null };
export type LumenFill = { add: LumenAdd[]; existing: number; unknown: number; noDirection: number; outOfRange: number };

const LOCAL = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/;
const fmt = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Jerusalem", hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
const offsetAt = (ms: number): number => {
  const p = Object.fromEntries(fmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - Math.floor(ms / 1000) * 1000;
};

/** the clock's wall time (Israel, no zone) as an instant; null when it is not one */
export function israelLocalMs(local: string): number | null {
  const m = LOCAL.exec(local);
  if (!m) return null;
  const naive = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  if (Number.isNaN(naive)) return null;
  const first = naive - offsetAt(naive);
  return naive - offsetAt(first);
}

/** the member the clock's number belongs to: the card first, else the employee number */
export function memberOf(user: string, members: LumenMember[]): LumenMember | null {
  if (!/^[0-9]{1,9}$/.test(user)) return null;
  const n = Number(user);
  return members.find((m) => m.cardNo === n) ?? members.find((m) => m.empNo === n) ?? null;
}

export function lumenFill(punches: LumenPunch[], members: LumenMember[], known: KnownPunch[], nowMs: number, days = FILL_DAYS): LumenFill {
  const out: LumenFill = { add: [], existing: 0, unknown: 0, noDirection: 0, outOfRange: 0 };
  const seen = [...known];
  const from = nowMs - (days + 1) * 86_400_000;
  for (const p of [...punches].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))) {
    const m = memberOf(String(p.user ?? ""), members);
    if (!m) {
      out.unknown++;
      continue;
    }
    if (p.dir !== "in" && p.dir !== "out") {
      out.noDirection++;
      continue;
    }
    const atMs = israelLocalMs(String(p.at ?? ""));
    if (atMs === null || atMs < from || atMs > nowMs + 5 * 60_000) {
      out.outOfRange++;
      continue;
    }
    const near = seen.some((k) => k.userId === m.userId && (Math.abs(k.atMs - atMs) <= NEAR_ANY_S * 1000 || (k.dir === p.dir && Math.abs(k.atMs - atMs) <= NEAR_SAME_S * 1000)));
    if (near) {
      out.existing++;
      continue;
    }
    const add = { userId: m.userId, atMs, dir: p.dir, cardNo: m.cardNo } satisfies LumenAdd;
    out.add.push(add);
    seen.push({ userId: m.userId, atMs, dir: p.dir });
  }
  return out;
}

/** a server's Lumen bridge as its hello reported it (lumen.server.ts lumenStatus) */
export type LumenServerState = { computer: string; state: string; helloAt: string | null; lastPassAt: string; mode: string; wouldAdd: number; added: number; unknown: number; why: string };
export type LumenLineKey = "att.h.lumenSilent" | "att.h.lumenStandby" | "att.h.lumenStarting" | "att.h.lumenNoClock" | "att.h.lumenError" | "att.h.lumenWatchLine" | "att.h.lumenLiveLine";
/** a server that has not said hello for this long is reported as silent, whatever its last state */
export const LUMEN_SILENT_MS = 30 * 60_000;

/** the one line a manager sees per server under "השלמה משעון לומן": which text and its values */
export function lumenLine(s: LumenServerState, nowMs: number): { key: LumenLineKey; at: string; n: number; u: number; why: string } {
  const base = { at: "", n: 0, u: 0, why: "" };
  const hello = s.helloAt ? Date.parse(s.helloAt) : NaN;
  if (!Number.isFinite(hello) || nowMs - hello > LUMEN_SILENT_MS) return { ...base, key: "att.h.lumenSilent", at: s.helloAt ?? "" };
  if (s.state === "no-clock") return { ...base, key: "att.h.lumenNoClock" };
  if (s.state === "error") return { ...base, key: "att.h.lumenError", why: s.why };
  // the other server reads the clock now (the owner 16.12.2026, one reads at a time, rules/server-duty.ts): this one takes over after 2 silent minutes
  if (s.state === "standby") return { ...base, key: "att.h.lumenStandby", at: s.lastPassAt };
  if (!s.lastPassAt) return { ...base, key: "att.h.lumenStarting" };
  if (s.mode === "live") return { ...base, key: "att.h.lumenLiveLine", at: s.lastPassAt, n: s.added, u: s.unknown };
  return { ...base, key: "att.h.lumenWatchLine", at: s.lastPassAt, n: s.wouldAdd, u: s.unknown };
}
