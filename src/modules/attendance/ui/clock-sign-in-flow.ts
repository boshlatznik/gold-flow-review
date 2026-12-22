import { authClient } from "@/lib/auth/client";

export type ClockLink = { k: string; t: number; c: string };
type Answer = { ok: true; options?: string } | { ok: false; error: string };

/**
 * Sign in by the entrance clock (the owner 13.12.2026), the browser's side: the scanned link → options from the server → the phone's own
 * passkey (navigator.credentials.get, UV) → the server verifies and sets the session cookie. Returns the refusal code (att.err.<code>)
 * or ok. Never punches. Kept apart from the screen so the browser run can drive it (_test/e2e/clock-login-shots.mjs).
 */
export async function clockSignIn(link: ClockLink): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const opt = await authClient.$fetch<Answer>("/attendance-qr/options", { method: "POST", body: link });
    if (!opt.data) return { ok: false, error: "network" };
    if (!opt.data.ok) return { ok: false, error: opt.data.error };
    const { startAuthentication } = await import("@simplewebauthn/browser");
    let response: unknown;
    try {
      response = await startAuthentication({ optionsJSON: JSON.parse(opt.data.options ?? "{}") });
    } catch {
      return { ok: false, error: "passkeyFailed" };
    }
    const done = await authClient.$fetch<Answer>("/attendance-qr/sign-in", { method: "POST", body: { ...link, response } });
    if (!done.data) return { ok: false, error: "network" };
    return done.data.ok ? { ok: true } : { ok: false, error: done.data.error };
  } catch {
    return { ok: false, error: "network" };
  }
}
