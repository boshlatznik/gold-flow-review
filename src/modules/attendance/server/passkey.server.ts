/**
 * The worker's phone proves who with its OWN biometric or screen lock (the owner 8.12: "שהעובד יזדהה גם בטלפון שלו … זיהוי פנים";
 * CTO decision: WebAuthn platform passkeys, user verification required). The face / fingerprint never leaves the phone: GOLD FLOW keeps
 * only the credential id, its public key, the sign counter, a label and the dates. Verification is @simplewebauthn/server — no CBOR or
 * signature code of our own.
 * - Enrolment: a manager makes a one-time link for one worker (15 minutes, single use, only its hash stored); the worker opens it on their
 *   phone signed in as themselves → registration options → navigator.credentials.create → verify → store. Up to 2 live phones a worker.
 * - Punch: a challenge (single use, 2 minutes) bound to the kiosk, the step and in/out; the assertion is verified with UV required and a
 *   counter that must not go back.
 * The relying party is the site's own host (rpID) and origin, from the request. server-only.
 */
import { createHash, randomBytes } from "node:crypto";
import type { AuthenticationResponseJSON, PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON } from "@simplewebauthn/server";
import type { Sql } from "@/lib/db";
import { MesError, type Member } from "@/lib/mes/api/core";

/**
 * @simplewebauthn/server → @peculiar/x509 → tsyringe needs the Reflect polyfill BEFORE it is evaluated. A static import cannot promise that:
 * the bundler hoists the x509 chunk ahead of any polyfill import, and the attendance screens failed live (10.12.2026, "tsyringe requires a
 * reflect polyfill"). So the library is loaded only here, after the polyfill, and only when a passkey is actually used.
 */
let webauthn: Promise<typeof import("@simplewebauthn/server")> | null = null;
export function loadWebauthn(): Promise<typeof import("@simplewebauthn/server")> {
  webauthn ??= import("reflect-metadata").then(() => import("@simplewebauthn/server"));
  return webauthn;
}

export const MAX_PHONES = 2;
export const ENROLL_MIN = 15;
export const PUNCH_CHALLENGE_S = 120;

export type Rp = { origin: string; rpID: string };
export const rpOf = (origin: string): Rp => ({ origin: origin.replace(/\/+$/, ""), rpID: new URL(origin).hostname });

const hashToken = (t: string) => createHash("sha256").update(t).digest("hex");
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : v ? new Date(String(v)).toISOString() : "");

export async function requirePasskey(sql: Sql, plantId: string): Promise<boolean> {
  const r = await sql<{ require_passkey: boolean }>`select require_passkey from attendance_settings where plant_id = ${plantId}`;
  return r[0] ? Boolean(r[0].require_passkey) : true;
}

export async function setRequirePasskey(sql: Sql, m: Member, on: boolean): Promise<void> {
  await sql`
    insert into attendance_settings (plant_id, require_passkey, updated_by, updated_at) values (${m.plantId}, ${on}, ${m.userId}, now())
    on conflict (plant_id) do update set require_passkey = excluded.require_passkey, updated_by = excluded.updated_by, updated_at = now()
  `;
}

export type PhoneRow = { id: string; userId: string; label: string; createdAt: string; lastUsedAt: string };

export async function livePhones(sql: Sql, plantId: string): Promise<PhoneRow[]> {
  const r = await sql<{ id: string; user_id: string; label: string; created_at: string; last_used_at: string | null }>`
    select id, user_id, label, to_json(created_at)#>>'{}' as created_at, to_json(last_used_at)#>>'{}' as last_used_at
    from attendance_passkeys where plant_id = ${plantId} and revoked_at is null order by created_at
  `;
  return r.map((x) => ({ id: x.id, userId: x.user_id, label: x.label, createdAt: iso(x.created_at), lastUsedAt: iso(x.last_used_at) }));
}

/** "רישום טלפון": a one-time link for a GOLD FLOW worker of the manager's plant. Returns the token (shown once, in the link) */
export async function createEnrollLink(sql: Sql, m: Member, userId: string, now: Date): Promise<{ token: string; expiresAt: string }> {
  const who = await sql<{ punch_source: string }>`select punch_source from members where user_id = ${userId} and plant_id = ${m.plantId}`;
  if (!who[0]) throw new MesError("העובד לא נמצא במפעל");
  if (who[0].punch_source !== "goldflow") throw new MesError("העובד מחתים בשעון לומן");
  const live = await sql<{ n: number }>`select count(*)::int as n from attendance_passkeys where user_id = ${userId} and plant_id = ${m.plantId} and revoked_at is null`;
  if (Number(live[0]?.n) >= MAX_PHONES) throw new MesError("לעובד כבר רשומים שני טלפונים. מבטלים אחד קודם");
  const token = randomBytes(24).toString("base64url");
  const expiresAt = new Date(now.getTime() + ENROLL_MIN * 60_000).toISOString();
  await sql`
    insert into attendance_enroll_links (token_hash, plant_id, user_id, created_by, created_at, expires_at)
    values (${hashToken(token)}, ${m.plantId}, ${userId}, ${m.userId}, ${now.toISOString()}, ${expiresAt})
  `;
  return { token, expiresAt };
}

export type EnrollError = "enrollBad" | "enrollUsed" | "enrollExpired" | "enrollOther" | "enrollFull";

async function enrollLink(sql: Sql, m: Member, token: string, now: Date): Promise<{ hash: string } | { error: EnrollError }> {
  const hash = hashToken(token);
  const r = await sql<{ plant_id: string; user_id: string; expires_at: string; used_at: string | null }>`
    select plant_id, user_id, to_json(expires_at)#>>'{}' as expires_at, to_json(used_at)#>>'{}' as used_at from attendance_enroll_links where token_hash = ${hash} and plant_id = ${m.plantId}
  `;
  const l = r[0];
  if (!l) return { error: "enrollBad" };
  if (l.user_id !== m.userId || l.plant_id !== m.plantId) return { error: "enrollOther" };
  if (l.used_at) return { error: "enrollUsed" };
  if (new Date(l.expires_at).getTime() <= now.getTime()) return { error: "enrollExpired" };
  return { hash };
}

/** the link's worker, without a session (the owner 16.12: a punch-only worker goes straight to the registration; api.ts guestEnrollMember) */
export async function enrollLinkUser(sql: Sql, token: string): Promise<{ plantId: string; userId: string } | null> {
  const r = await sql<{ plant_id: string; user_id: string }>`select plant_id, user_id from attendance_enroll_links where token_hash = ${hashToken(token)}`;
  return r[0] ? { plantId: r[0].plant_id, userId: r[0].user_id } : null;
}

/** is the link still good for this member (the guest page asks before it shows the button) */
export async function enrollLinkOk(sql: Sql, m: Member, token: string, now: Date): Promise<{ ok: true } | { ok: false; error: EnrollError }> {
  const l = await enrollLink(sql, m, token, now);
  return "error" in l ? { ok: false, error: l.error } : { ok: true };
}

export async function enrollOptions(sql: Sql, m: Member, token: string, rp: Rp, now: Date): Promise<{ ok: true; options: PublicKeyCredentialCreationOptionsJSON } | { ok: false; error: EnrollError }> {
  const l = await enrollLink(sql, m, token, now);
  if ("error" in l) return { ok: false, error: l.error };
  const existing = await sql<{ id: string; transports: string }>`select id, transports from attendance_passkeys where user_id = ${m.userId} and plant_id = ${m.plantId} and revoked_at is null`;
  if (existing.length >= MAX_PHONES) return { ok: false, error: "enrollFull" };
  const options = await (await loadWebauthn()).generateRegistrationOptions({
    rpName: "GOLD FLOW",
    rpID: rp.rpID,
    userName: m.displayName || m.userId,
    userDisplayName: m.displayName,
    userID: new TextEncoder().encode(m.userId),
    attestationType: "none",
    excludeCredentials: existing.map((c) => ({ id: c.id, transports: c.transports ? c.transports.split(",") : undefined })),
    authenticatorSelection: { authenticatorAttachment: "platform", residentKey: "preferred", userVerification: "required" },
    timeout: 120_000,
  });
  await sql`
    insert into attendance_challenges (id, plant_id, user_id, kind, challenge, bound, created_at, expires_at)
    values (${crypto.randomUUID()}, ${m.plantId}, ${m.userId}, 'register', ${options.challenge}, ${l.hash}, ${now.toISOString()},
      ${new Date(now.getTime() + ENROLL_MIN * 60_000).toISOString()})
  `;
  return { ok: true, options };
}

/** takes the newest live challenge of this kind for the member; single use (marked used whatever the outcome) */
async function takeChallenge(sql: Sql, m: Member, kind: "register" | "punch", bound: string, now: Date): Promise<string | null> {
  const r = await sql<{ id: string; challenge: string }>`
    update attendance_challenges set used_at = ${now.toISOString()}
    where id = (
      select id from attendance_challenges
      where user_id = ${m.userId} and plant_id = ${m.plantId} and kind = ${kind} and bound = ${bound} and used_at is null and expires_at > ${now.toISOString()}
      order by created_at desc limit 1
    ) and used_at is null
    returning id, challenge
  `;
  return r[0]?.challenge ?? null;
}

export async function enrollFinish(
  sql: Sql,
  m: Member,
  token: string,
  response: RegistrationResponseJSON,
  label: string,
  rp: Rp,
  now: Date,
): Promise<{ ok: true } | { ok: false; error: EnrollError | "passkeyFailed" }> {
  const l = await enrollLink(sql, m, token, now);
  if ("error" in l) return { ok: false, error: l.error };
  const challenge = await takeChallenge(sql, m, "register", l.hash, now);
  if (!challenge) return { ok: false, error: "passkeyFailed" };
  let v;
  try {
    v = await (await loadWebauthn()).verifyRegistrationResponse({ response, expectedChallenge: challenge, expectedOrigin: rp.origin, expectedRPID: rp.rpID, requireUserVerification: true });
  } catch {
    return { ok: false, error: "passkeyFailed" };
  }
  if (!v.verified || !v.registrationInfo.userVerified) return { ok: false, error: "passkeyFailed" };
  const c = v.registrationInfo.credential;
  const live = await sql<{ n: number }>`select count(*)::int as n from attendance_passkeys where user_id = ${m.userId} and plant_id = ${m.plantId} and revoked_at is null`;
  if (Number(live[0]?.n) >= MAX_PHONES) return { ok: false, error: "enrollFull" };
  const used = await sql<{ token_hash: string }>`update attendance_enroll_links set used_at = ${now.toISOString()} where token_hash = ${l.hash} and plant_id = ${m.plantId} and used_at is null returning token_hash`;
  if (!used[0]) return { ok: false, error: "enrollUsed" };
  await sql`
    insert into attendance_passkeys (id, plant_id, user_id, public_key, counter, transports, label, created_by, created_at)
    values (${c.id}, ${m.plantId}, ${m.userId}, ${Buffer.from(c.publicKey).toString("base64url")}, ${c.counter}, ${(c.transports ?? []).join(",")},
      ${label.slice(0, 80)}, ${m.userId}, ${now.toISOString()})
  `;
  return { ok: true };
}

export async function revokePhone(sql: Sql, m: Member, id: string): Promise<void> {
  const r = await sql<{ id: string }>`
    update attendance_passkeys set revoked_at = now(), revoked_by = ${m.userId} where id = ${id} and plant_id = ${m.plantId} and revoked_at is null returning id
  `;
  if (!r[0]) throw new MesError("הטלפון לא נמצא");
}

/** the challenge of one punch: bound to kiosk + step + in/out */
export const punchBound = (deviceId: string, step: number, direction: string) => `${deviceId}|${step}|${direction}`;

export async function punchOptions(sql: Sql, m: Member, bound: string, rp: Rp, now: Date): Promise<PublicKeyCredentialRequestOptionsJSON | null> {
  const creds = await sql<{ id: string; transports: string }>`select id, transports from attendance_passkeys where user_id = ${m.userId} and plant_id = ${m.plantId} and revoked_at is null`;
  if (!creds.length) return null;
  const options = await (await loadWebauthn()).generateAuthenticationOptions({
    rpID: rp.rpID,
    userVerification: "required",
    allowCredentials: creds.map((c) => ({ id: c.id, transports: c.transports ? (c.transports.split(",") as never) : undefined })),
    timeout: 60_000,
  });
  await sql`
    insert into attendance_challenges (id, plant_id, user_id, kind, challenge, bound, created_at, expires_at)
    values (${crypto.randomUUID()}, ${m.plantId}, ${m.userId}, 'punch', ${options.challenge}, ${bound}, ${now.toISOString()},
      ${new Date(now.getTime() + PUNCH_CHALLENGE_S * 1000).toISOString()})
  `;
  return options;
}

export type AssertError = "noPasskey" | "passkeyFailed" | "passkeyChallenge";

/** verifies the phone's answer for this punch; on success the counter moves and the passkey id is returned */
export async function verifyPunchAssertion(sql: Sql, m: Member, bound: string, response: AuthenticationResponseJSON | null, rp: Rp, now: Date): Promise<{ ok: true; passkeyId: string } | { ok: false; error: AssertError }> {
  if (!response || typeof response !== "object" || typeof response.id !== "string") return { ok: false, error: "passkeyFailed" };
  const cred = (
    await sql<{ id: string; public_key: string; counter: string | number; transports: string }>`
      select id, public_key, counter, transports from attendance_passkeys where id = ${response.id} and user_id = ${m.userId} and plant_id = ${m.plantId} and revoked_at is null
    `
  )[0];
  const challenge = await takeChallenge(sql, m, "punch", bound, now);
  if (!challenge) return { ok: false, error: "passkeyChallenge" };
  if (!cred) return { ok: false, error: "passkeyFailed" };
  let v;
  try {
    v = await (await loadWebauthn()).verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      requireUserVerification: true,
      credential: { id: cred.id, publicKey: new Uint8Array(Buffer.from(cred.public_key, "base64url")), counter: Number(cred.counter), transports: cred.transports ? (cred.transports.split(",") as never) : undefined },
    });
  } catch {
    return { ok: false, error: "passkeyFailed" };
  }
  if (!v.verified || !v.authenticationInfo.userVerified) return { ok: false, error: "passkeyFailed" };
  await sql`update attendance_passkeys set counter = ${v.authenticationInfo.newCounter}, last_used_at = ${now.toISOString()} where id = ${cred.id} and counter <= ${v.authenticationInfo.newCounter}`;
  return { ok: true, passkeyId: cred.id };
}

export async function hasPhone(sql: Sql, m: Member): Promise<boolean> {
  const r = await sql<{ n: number }>`select count(*)::int as n from attendance_passkeys where user_id = ${m.userId} and plant_id = ${m.plantId} and revoked_at is null`;
  return Number(r[0]?.n) > 0;
}
