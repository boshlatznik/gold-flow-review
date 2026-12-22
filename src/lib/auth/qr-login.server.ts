/**
 * Sign in by the entrance clock's QR (the owner 13.12.2026), as a Better Auth plugin so the session is opened by Better Auth itself (the same
 * cookie path as the password sign-in: setSessionCookie + tanstackStartCookies). The checks are in
 * src/modules/attendance/server/qr-login.server.ts: the QR names the clock and its plant, the phone's own passkey (UV) names the user.
 *   POST /api/auth/attendance-qr/options  { k, t, c }            → { ok, options } | { ok: false, error }
 *   POST /api/auth/attendance-qr/sign-in  { k, t, c, response }  → { ok: true } + the session cookie | { ok: false, error }
 * Nothing here punches. server-only.
 */
import type { BetterAuthPlugin } from "better-auth";
import { createAuthEndpoint } from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import * as z from "zod";

const linkBody = z.object({ k: z.string().max(20), t: z.union([z.number(), z.string().max(16)]), c: z.string().max(12) });

/** the relying party is the site's own host, as at enrolment (attendance api.ts origin()) */
function rpFromRequest(req: Request | undefined, headers: Headers | undefined) {
  const h = headers ?? req?.headers;
  const host = h?.get("x-forwarded-host") || h?.get("host") || "";
  const proto = h?.get("x-forwarded-proto") || (req ? new URL(req.url).protocol.replace(":", "") : "https");
  const site = host ? `${proto}://${host}` : "https://gold-mes.vercel.app";
  return { origin: site.replace(/\/+$/, ""), rpID: new URL(site).hostname };
}

function ipOf(headers: Headers | undefined): string {
  return ((headers?.get("x-forwarded-for") ?? "").split(",")[0]?.trim() || headers?.get("x-real-ip")?.trim() || "").slice(0, 60);
}

const link = (b: { k: string; t: number | string; c: string }) => ({ k: b.k, c: b.c, t: Number(b.t) });

export function attendanceQrSignIn() {
  return {
    id: "attendance-qr-sign-in",
    endpoints: {
      attendanceQrOptions: createAuthEndpoint("/attendance-qr/options", { method: "POST", body: linkBody }, async (ctx) => {
        const [{ getSql }, q] = await Promise.all([import("@/lib/db"), import("@/modules/attendance/server/qr-login.server")]);
        const r = await q.qrLoginOptions(await getSql(), link(ctx.body), rpFromRequest(ctx.request, ctx.headers), new Date());
        return ctx.json(r.ok ? { ok: true as const, options: JSON.stringify(r.options) } : r);
      }),
      attendanceQrSignIn: createAuthEndpoint(
        "/attendance-qr/sign-in",
        { method: "POST", body: linkBody.extend({ response: z.any() }) },
        async (ctx) => {
          const [{ getSql }, q] = await Promise.all([import("@/lib/db"), import("@/modules/attendance/server/qr-login.server")]);
          const r = await q.qrLoginVerify(
            await getSql(),
            { ...link(ctx.body), response: (ctx.body.response ?? null) as never },
            rpFromRequest(ctx.request, ctx.headers),
            { now: new Date(), ip: ipOf(ctx.headers ?? ctx.request?.headers) },
          );
          if (!r.ok) return ctx.json(r);
          const user = await ctx.context.internalAdapter.findUserById(r.userId);
          if (!user) return ctx.json({ ok: false as const, error: "noMember" as const });
          const session = await ctx.context.internalAdapter.createSession(user.id);
          await setSessionCookie(ctx, { session, user });
          return ctx.json({ ok: true as const });
        },
      ),
    },
  } satisfies BetterAuthPlugin;
}
