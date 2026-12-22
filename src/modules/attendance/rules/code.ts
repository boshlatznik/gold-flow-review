/**
 * The rotating code at the entrance (the owner 8.12.2026; plan-v3 §1 "the device proves where"). ONE contract for the server, the offline
 * kiosk page and the XP corner program (CTO 8.12, golden vectors in _test/db/attendance.test.ts):
 *   secret = 32 random bytes (base64url in kiosk.txt) · step = floor(unix seconds / 15)
 *   code = HMAC-SHA256(secret, the ASCII decimal string of step) → first 4 bytes as a big-endian uint32 → mod 100000000 → 8 digits
 *   QR = <url>?k=<kiosk id>&t=<step>&c=<code>, url = https://gold-mes.vercel.app/punch
 * The XP computer has no NTP when it is offline, so the server accepts the step in the URL when it is within ±WINDOW steps of its own
 * clock, and measures the drift from it. Pure: safe in the browser and in tests.
 */

export const STEP_S = 15;
export const WINDOW = 2;
export const DIGITS = 8;
/** a drift above this (seconds) is a warning on the admin screen: fix the XP clock. It sits one step inside the window (an accepted
 *  punch drifts at most WINDOW × STEP_S = 30 s), so a punch at the window's edge warns before the next drift step refuses every scan
 *  (release-1209 review: at 60 the warning could never come from an accepted punch) */
export const DRIFT_WARN_S = (WINDOW - 1) * STEP_S;

export const stepOf = (ms: number): number => Math.floor(ms / 1000 / STEP_S);

/** the HMAC message of a step: its decimal digits in ASCII */
export const stepMessage = (step: number): string => String(step);

/** first 4 bytes of the HMAC, big-endian, mod 10^8, zero-padded */
export function truncate(mac: Uint8Array): string {
  const v = (mac[0]! * 0x1000000 + mac[1]! * 0x10000 + mac[2]! * 0x100 + mac[3]!) % 10 ** DIGITS;
  return String(v).padStart(DIGITS, "0");
}

/** The device's clock vs the server's, from a step it showed: seconds, + = the device is ahead. Resolution one step */
export const driftOf = (step: number, serverMs: number): number => (step - stepOf(serverMs)) * STEP_S;

export type CodeCheck = "ok" | "expired" | "future";
/** Is a genuine step inside the window of the server's clock */
export function windowOf(step: number, serverMs: number): CodeCheck {
  const d = step - stepOf(serverMs);
  if (d < -WINDOW) return "expired";
  if (d > WINDOW) return "future";
  return "ok";
}

/** The address in the QR */
export const punchUrl = (base: string, deviceId: string, step: number, code: string) => `${base.replace(/\/+$/, "")}?k=${encodeURIComponent(deviceId)}&t=${step}&c=${code}`;

export const isDeviceId = (v: string) => /^[a-z0-9]{10}$/.test(v);
export const isCode = (v: string) => new RegExp(`^[0-9]{${DIGITS}}$`).test(v);

/**
 * The clock's link inside a scanned QR text or a /login?next= path (sign-in by the clock, the owner 13.12.2026): a /punch address with k, t, c
 * of the right shape. Only the path /punch on this site's own links (or a bare path); anything else is not the clock's QR → null.
 */
export function parseClockLink(text: string, base = "https://gold-mes.vercel.app"): { k: string; t: number; c: string } | null {
  let u: URL;
  try {
    u = new URL(String(text).trim(), base);
  } catch {
    return null;
  }
  if (u.pathname.replace(/\/+$/, "") !== "/punch") return null;
  const k = u.searchParams.get("k") ?? "";
  const c = u.searchParams.get("c") ?? "";
  const tRaw = u.searchParams.get("t") ?? "";
  if (!isDeviceId(k) || !isCode(c) || !/^[0-9]{1,15}$/.test(tRaw)) return null;
  return { k, t: Number(tRaw), c };
}

/**
 * Where the login screen goes after a sign-in by the clock (the owner 13.12.2026, the office worker: three scans signed him in and none punched, because a
 * scan inside the login screen landed on the home screen and the punch needed a second scan from the header). The scan that signed the
 * worker in is the entrance clock's code for this step, so it continues to /punch with it: in / out is still its own press there (the
 * sign-in itself never punches). A `next` that is not the home screen (a link from another screen, or the camera app's /punch) wins.
 */
export function afterClockSignIn(next: string, link: { k: string; t: number; c: string } | null): string {
  if (next !== "/" || !link) return next;
  return punchUrl("/punch", link.k, link.t, link.c);
}

/**
 * The login screen with this scan in hand (the owner 13.12.2026): where a login screen that runs an older version of the site sends the worker
 * before signing in, so the fresh page signs in and goes on to /punch with the same code.
 */
export const clockLoginHref = (link: { k: string; t: number; c: string }) => `/login?next=${encodeURIComponent(punchUrl("/punch", link.k, link.t, link.c))}`;
