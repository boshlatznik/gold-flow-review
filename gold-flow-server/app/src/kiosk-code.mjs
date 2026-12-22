// The entrance clock's rotating code, drawn by the server (the owner 13.12.2026: the kiosk QR moves into GOLD FLOW Server). ONE contract with
// the site (src/modules/attendance/rules/code.ts), GoldFlowKiosk.exe and kiosk.html (attendance-kiosk/README.md, "The contract"):
//   secret = 32 bytes, base64url · step = floor(unix seconds / 15)
//   code = HMAC-SHA256(secret, the ASCII decimal string of step) → first 4 bytes, big-endian uint32 → mod 10^8 → 8 digits, zero padded
//   QR text = <url>?k=<id>&t=<step>&c=<code>
// The golden vectors are in test/kiosk.test.mjs. Pure: no clock of its own, the caller passes the (synced) time.
import { createHmac } from "node:crypto";

export const STEP_S = 15;
export const STEP_MS = STEP_S * 1000;
export const DIGITS = 8;

export const stepOf = (ms) => Math.floor(ms / STEP_MS);

/** ms until the next step starts (1 .. STEP_MS) */
export const msToNextStep = (ms) => STEP_MS - (((ms % STEP_MS) + STEP_MS) % STEP_MS);

/** the 8-digit code of a step, for a base64url secret */
export function codeAt(secret, step) {
  const mac = createHmac("sha256", Buffer.from(String(secret), "base64url")).update(String(step), "ascii").digest();
  return String(mac.readUInt32BE(0) % 10 ** DIGITS).padStart(DIGITS, "0");
}

/** the text in the QR: <url>?k=<id>&t=<step>&c=<code> */
export const punchUrl = (base, id, step, code) => `${String(base).replace(/\/+$/, "")}?k=${encodeURIComponent(id)}&t=${step}&c=${code}`;

/** the QR text of a device at a moment */
export const qrTextAt = (base, device, ms) => {
  const step = stepOf(ms);
  return punchUrl(base, device.id, step, codeAt(device.secret, step));
};

export const isDeviceId = (v) => typeof v === "string" && /^[a-z0-9]{10}$/.test(v);
/** a device secret as the site gives it: base64url of exactly 32 bytes */
export const isSecret = (v) => typeof v === "string" && /^[A-Za-z0-9_-]{43}$/.test(v) && Buffer.from(v, "base64url").length === 32;
