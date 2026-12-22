/**
 * The device secret and the server side of the rotating code (rules/code.ts). The secret is 32 random bytes (base64url); it is stored sealed
 * (AES-256-GCM, key from the site secret through HKDF with its own label — the same pattern as the mailbox password,
 * lib/mes/mail/secret.server.ts) because the server has to recompute the HMAC. It leaves the server only inside the downloaded kiosk.txt / kiosk.html.
 * server-only.
 */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, timingSafeEqual } from "node:crypto";
import { stepMessage, truncate } from "@/modules/attendance/rules/code";

function key(): Buffer {
  const secret = process.env.BETTER_AUTH_SECRET?.trim();
  if (!secret && process.env.NODE_ENV === "production") throw new Error("חסר סוד הצפנה בשרת — אי אפשר ליצור שעון נוכחות");
  return Buffer.from(hkdfSync("sha256", secret || "nativ-local-dev-only", "gold-flow-attendance", "attendance-device-secret", 32));
}

/** a new device secret: 32 random bytes, base64url (as kiosk.txt carries it) */
export const newSecret = (): string => randomBytes(32).toString("base64url");

/** a device id for the URL: 10 characters a–z 0–9 */
export function newDeviceId(): string {
  const abc = "abcdefghijklmnopqrstuvwxyz0123456789";
  const b = randomBytes(10);
  return Array.from(b, (x) => abc[x % abc.length]).join("");
}

export function sealDeviceSecret(secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), data.toString("base64")].join(".");
}

export function openDeviceSecret(sealed: string): string {
  const [v, iv, tag, data] = sealed.split(".");
  if (v !== "v1" || !iv || !tag || !data) throw new Error("device secret unreadable");
  const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
}

/** the code of a step (rules/code.ts contract) */
export function codeAt(secret: string, step: number): string {
  const mac = createHmac("sha256", Buffer.from(secret, "base64url")).update(stepMessage(step), "ascii").digest();
  return truncate(new Uint8Array(mac));
}

/** constant-time compare of the code in the URL with the step's code */
export function codeMatches(secret: string, step: number, code: string): boolean {
  const want = Buffer.from(codeAt(secret, step));
  const got = Buffer.from(code);
  return want.length === got.length && timingSafeEqual(want, got);
}
