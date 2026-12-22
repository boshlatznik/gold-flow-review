/**
 * Sign in by scanning the entrance clock (the owner 13.12.2026: "סריקת ברקוד השעון יכניס את העובד לתוך האתר עם ה USER שלו").
 * The QR alone never signs anyone in: it is shown on a screen anyone in the hall can photograph. Who signs in is proved by the phone's
 * own passkey (the one enrolled for the punch, face / fingerprint / screen lock, user verification required); the QR adds "at the plant,
 * now" and names the plant. So:
 *   1. options: the link from the QR is checked like a punch's (shape, the clock exists and is not revoked, the code is genuine for its
 *      step, the step is inside ±2 steps of the server, the attendance module is on in the clock's plant). The challenge (single use,
 *      2 minutes) is bound to `login|<clock>|<step>` and asks for ANY passkey of this site (discoverable, no user named yet).
 *   2. verify: the challenge the phone signed is taken (single use), the credential must be a live passkey of the clock's plant, the
 *      signature, UV and counter are verified by @simplewebauthn/server, and the user handle (when sent) must be that passkey's user.
 *      The member must still be in that plant (not a trial or a supplier user). Then the caller (the auth plugin) opens the session.
 * Signing in is NOT a punch: no attendance_events row is written here (the punch stays its own press on /punch). The sign-in is logged in
 * attendance_attempts as result 'login', which no alert or export reads.
 * The challenge rows reuse attendance_challenges (kind 'punch', user_id '' because the user is not known yet, bound starting "login|"):
 * no migration; a punch's bound is "<clock>|<step>|<in|out>" and its user_id is set, so the two never meet.
 * server-only.
 */
import type { AuthenticationResponseJSON, PublicKeyCredentialRequestOptionsJSON } from "@simplewebauthn/server";
import type { Sql } from "@/lib/db";
import { plantHasModule } from "@/lib/mes/api/core";
import { isCode, isDeviceId, windowOf, driftOf } from "@/modules/attendance/rules/code";
import { codeMatches, openDeviceSecret } from "@/modules/attendance/server/code.server";
import { loadWebauthn, PUNCH_CHALLENGE_S, type Rp } from "@/modules/attendance/server/passkey.server";

export const QR_LOGIN_ERRORS = ["badLink", "unknownKiosk", "revoked", "badCode", "expired", "future", "moduleOff", "rate", "passkeyFailed", "passkeyChallenge", "noMember"] as const;
export type QrLoginError = (typeof QR_LOGIN_ERRORS)[number];

export type QrLink = { k: string; c: string; t: number };

/** sign-in challenges a clock may hand out in one minute (all workers together) */
export const LOGIN_RATE_PER_MIN = 30;

export const loginBound = (deviceId: string, step: number) => `login|${deviceId}|${step}`;

type Clock = { id: string; plantId: string };

async function clockOf(sql: Sql, input: QrLink, now: Date): Promise<{ ok: true; clock: Clock; driftS: number } | { ok: false; error: QrLoginError }> {
  if (!isDeviceId(input.k) || !isCode(input.c) || !Number.isSafeInteger(input.t) || input.t <= 0) return { ok: false, error: "badLink" };
  // the clock is read by the id in the QR: here nobody is signed in, the clock is what names the plant (scripts/plant-scope-allow.json)
  const d = (
    await sql<{ id: string; plant_id: string; revoked_at: string | null; secret_sealed: string }>`
      select id, plant_id, to_json(revoked_at)#>>'{}' as revoked_at, secret_sealed from attendance_devices where id = ${input.k}
    `
  )[0];
  if (!d) return { ok: false, error: "unknownKiosk" };
  if (d.revoked_at) return { ok: false, error: "revoked" };
  if (!codeMatches(openDeviceSecret(d.secret_sealed), input.t, input.c)) return { ok: false, error: "badCode" };
  const w = windowOf(input.t, now.getTime());
  if (w !== "ok") return { ok: false, error: w };
  if (!(await plantHasModule(d.plant_id, "attendance", sql))) return { ok: false, error: "moduleOff" };
  return { ok: true, clock: { id: d.id, plantId: d.plant_id }, driftS: driftOf(input.t, now.getTime()) };
}

/** step 1: the scanned link is checked and the phone is asked for any passkey of this site */
export async function qrLoginOptions(sql: Sql, input: QrLink, rp: Rp, now: Date): Promise<{ ok: true; options: PublicKeyCredentialRequestOptionsJSON } | { ok: false; error: QrLoginError }> {
  const c = await clockOf(sql, input, now);
  if (!c.ok) return c;
  const { clock } = c;
  const recent = await sql<{ n: number }>`
    select count(*)::int as n from attendance_challenges
    where plant_id = ${clock.plantId} and user_id = '' and bound like ${`login|${clock.id}|%`} and created_at > ${new Date(now.getTime() - 60_000).toISOString()}
  `;
  if (Number(recent[0]?.n) >= LOGIN_RATE_PER_MIN) return { ok: false, error: "rate" };
  await sql`update attendance_devices set last_scan_at = ${now.toISOString()}, last_drift_s = ${c.driftS} where id = ${clock.id} and plant_id = ${clock.plantId}`;
  const options = await (await loadWebauthn()).generateAuthenticationOptions({ rpID: rp.rpID, userVerification: "required", timeout: 60_000 });
  await sql`
    insert into attendance_challenges (id, plant_id, user_id, kind, challenge, bound, created_at, expires_at)
    values (${crypto.randomUUID()}, ${clock.plantId}, '', 'punch', ${options.challenge}, ${loginBound(clock.id, input.t)}, ${now.toISOString()},
      ${new Date(now.getTime() + PUNCH_CHALLENGE_S * 1000).toISOString()})
  `;
  return { ok: true, options };
}

/** the challenge the phone says it signed (clientDataJSON.challenge); only used to find the row, the library checks it again */
function signedChallenge(response: AuthenticationResponseJSON): string {
  try {
    const j = JSON.parse(Buffer.from(String(response.response?.clientDataJSON ?? ""), "base64url").toString("utf8")) as { challenge?: unknown };
    return typeof j.challenge === "string" ? j.challenge.slice(0, 200) : "";
  } catch {
    return "";
  }
}

/**
 * step 2: the phone's answer. On success the user to sign in; the caller opens the session. The link is not checked against the window
 * again (the challenge was handed out only inside it and lives 2 minutes, like a punch's), but the clock must still be live.
 */
export async function qrLoginVerify(
  sql: Sql,
  input: QrLink & { response: AuthenticationResponseJSON | null },
  rp: Rp,
  ctx: { now: Date; ip: string },
): Promise<{ ok: true; userId: string } | { ok: false; error: QrLoginError }> {
  const { now } = ctx;
  if (!isDeviceId(input.k) || !Number.isSafeInteger(input.t) || input.t <= 0) return { ok: false, error: "badLink" };
  const response = input.response;
  if (!response || typeof response !== "object" || typeof response.id !== "string") return { ok: false, error: "passkeyFailed" };
  const d = (await sql<{ plant_id: string; revoked_at: string | null }>`select plant_id, to_json(revoked_at)#>>'{}' as revoked_at from attendance_devices where id = ${input.k}`)[0];
  if (!d) return { ok: false, error: "unknownKiosk" };
  if (d.revoked_at) return { ok: false, error: "revoked" };
  const plantId = d.plant_id;
  const claimed = signedChallenge(response);
  const taken = claimed
    ? await sql<{ challenge: string }>`
        update attendance_challenges set used_at = ${now.toISOString()}
        where plant_id = ${plantId} and user_id = '' and kind = 'punch' and bound = ${loginBound(input.k, input.t)} and challenge = ${claimed}
          and used_at is null and expires_at > ${now.toISOString()}
        returning challenge
      `
    : [];
  if (!taken[0]) return { ok: false, error: "passkeyChallenge" };
  const cred = (
    await sql<{ id: string; user_id: string; public_key: string; counter: string | number; transports: string }>`
      select id, user_id, public_key, counter, transports from attendance_passkeys where id = ${response.id} and plant_id = ${plantId} and revoked_at is null
    `
  )[0];
  if (!cred) return { ok: false, error: "passkeyFailed" };
  let v;
  try {
    v = await (await loadWebauthn()).verifyAuthenticationResponse({
      response,
      expectedChallenge: taken[0].challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      requireUserVerification: true,
      credential: { id: cred.id, publicKey: new Uint8Array(Buffer.from(cred.public_key, "base64url")), counter: Number(cred.counter), transports: cred.transports ? (cred.transports.split(",") as never) : undefined },
    });
  } catch {
    return { ok: false, error: "passkeyFailed" };
  }
  if (!v.verified || !v.authenticationInfo.userVerified) return { ok: false, error: "passkeyFailed" };
  // the user handle the phone keeps is the user id given at enrolment (passkey.server enrollOptions); when sent it must agree
  const handle = response.response?.userHandle;
  if (handle && Buffer.from(String(handle), "base64url").toString("utf8") !== cred.user_id) return { ok: false, error: "passkeyFailed" };
  await sql`update attendance_passkeys set counter = ${v.authenticationInfo.newCounter}, last_used_at = ${now.toISOString()} where id = ${cred.id} and plant_id = ${plantId} and counter <= ${v.authenticationInfo.newCounter}`;
  const m = (
    await sql<{ user_id: string; partner_id: string | null; trial: boolean }>`
      select m.user_id, m.partner_id, exists (select 1 from trial_plants t where t.plant_id = m.plant_id) as trial
      from members m where m.user_id = ${cred.user_id} and m.plant_id = ${plantId}
    `
  )[0];
  if (!m || m.partner_id || m.trial) return { ok: false, error: "noMember" };
  await sql`
    insert into attendance_attempts (plant_id, user_id, device_id, step, result, drift_s, ip, at)
    values (${plantId}, ${cred.user_id}, ${input.k}, ${input.t}, 'login', ${driftOf(input.t, now.getTime())}, ${ctx.ip.slice(0, 60)}, ${now.toISOString()})
  `;
  return { ok: true, userId: cred.user_id };
}
