// Outbound calls stop on their own (resilience audit 10.12.2026, #20): a call with no timeout held a screen or a cron until the function's
// own limit. aiFetch with no signal gets AI_TIMEOUT_MS (60 s), and a signal the caller gave is kept; Google (token, places, geocode 15 s,
// optimizeTours 30 s for its 15 s solve), the daily brief's Resend mail, the restore's GitHub dispatch (backup.test.ts) and the gate's
// JWKS read (15 s) each carry a timeout signal. A mail service that does not answer is a clear error, not a hang.
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import { asUser, raw } from "@/lib/db";
import * as api from "@/lib/mes/api";

type Call = { url: string; signal: AbortSignal | null | undefined };

function stubFetch(answer: (url: string) => Response | Promise<Response> = () => new Response("{}", { status: 200 })) {
  const calls: Call[] = [];
  const real = globalThis.fetch;
  globalThis.fetch = (async (url: string | URL, init: RequestInit = {}) => {
    calls.push({ url: String(url), signal: init.signal });
    return answer(String(url));
  }) as typeof fetch;
  return { calls, restore: () => (globalThis.fetch = real) };
}

const hasTimeout = (c: Call | undefined, what: string) => {
  assert.ok(c, `${what}: called`);
  assert.ok(c!.signal instanceof AbortSignal, `${what}: carries a timeout signal`);
  assert.equal(c!.signal!.aborted, false, `${what}: not aborted at once`);
};

test("aiFetch: no signal given = a 60 s timeout signal; a signal the caller gave is passed as is", async () => {
  const { aiFetch, AI_TIMEOUT_MS } = await import("@/lib/mes/ai/client");
  assert.equal(AI_TIMEOUT_MS, 60_000);
  const seen: (AbortSignal | null | undefined)[] = [];
  const fetcher = (async (_url: string, init: RequestInit) => {
    seen.push(init.signal);
    return new Response("{}", { status: 200 });
  }) as unknown as typeof fetch;
  const saved = { gw: process.env.AI_GATEWAY_API_KEY, xai: process.env.XAI_API_KEY };
  process.env.AI_GATEWAY_API_KEY = "gw-test";
  try {
    await aiFetch({ model: "grok-4.5", messages: [] }, { fetcher });
    assert.ok(seen[0] instanceof AbortSignal, "a default signal");
    assert.equal(seen[0]!.aborted, false);
    const mine = new AbortController().signal;
    await aiFetch({ model: "grok-4.5", messages: [] }, { fetcher, signal: mine });
    assert.equal(seen[1], mine, "the caller's own signal is kept (a longer stream sets its own)");
  } finally {
    if (saved.gw === undefined) delete process.env.AI_GATEWAY_API_KEY;
    else process.env.AI_GATEWAY_API_KEY = saved.gw;
    if (saved.xai === undefined) delete process.env.XAI_API_KEY;
    else process.env.XAI_API_KEY = saved.xai;
  }
});

test("Google: the token, places search, geocode and optimizeTours calls each carry a timeout signal", async () => {
  const g = await import("@/lib/mes/google-route.server");
  assert.equal(g.GOOGLE_TIMEOUT_MS, 15_000);
  assert.ok(g.GOOGLE_SOLVE_TIMEOUT_MS > 15_000, "more than the solver's own 15 s");
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const saved = process.env.GOOGLE_ROUTE_KEY_JSON;
  process.env.GOOGLE_ROUTE_KEY_JSON = JSON.stringify({ client_email: `t-${crypto.randomUUID()}@x.iam`, private_key: pem, project_id: "p-test" });
  const f = stubFetch((url) =>
    url.includes("oauth2") ? Response.json({ access_token: "tok", expires_in: 3600 }) : url.includes("geocode") ? Response.json({ results: [] }) : Response.json({}),
  );
  try {
    await g.geocodeAddress("הרצל 1, תל אביב");
    await g.searchPlaces(`מקום ${crypto.randomUUID()}`);
    await g.optimizeTours({});
    hasTimeout(f.calls.find((c) => c.url.includes("oauth2")), "token");
    hasTimeout(f.calls.find((c) => c.url.includes("geocode")), "geocode");
    hasTimeout(f.calls.find((c) => c.url.includes("places:searchText")), "places");
    hasTimeout(f.calls.find((c) => c.url.includes("optimizeTours")), "optimizeTours");
  } finally {
    f.restore();
    if (saved === undefined) delete process.env.GOOGLE_ROUTE_KEY_JSON;
    else process.env.GOOGLE_ROUTE_KEY_JSON = saved;
  }
});

test("sign-in gate: the JWKS read carries a timeout signal (a silent gate = no key, not a hung request)", async () => {
  const gate = await import("@/lib/auth/gate-identity.server");
  assert.equal(gate.JWKS_FETCH_TIMEOUT_MS, 15_000);
  const f = stubFetch(() => Response.json({ keys: [] }));
  try {
    const resolve = gate.gateKeyResolver(`https://gate.test/${crypto.randomUUID()}/jwks.json`);
    await resolve({ alg: "EdDSA", kid: "k1" }, {} as never).catch(() => null);
    hasTimeout(f.calls[0], "jwks");
  } finally {
    f.restore();
  }
});

test("daily brief by mail: the Resend call carries a timeout signal; a mail service that does not answer is a clear error", async () => {
  const uid = `ob-${crypto.randomUUID().slice(0, 8)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [uid, "מנהל בדיקה", `${uid}@t.test`]);
  asUser(uid);
  const boot = (await api.bootstrap({ plantName: "מפעל פסק זמן" } as never)) as { ok: boolean; data?: { plantId: string } };
  assert.ok(boot.ok);
  await raw(`update members set role = 'manager' where plant_id = $1 and user_id = $2`, [boot.data!.plantId, uid]);
  const brief = await import("@/lib/mes/brief-api");
  const saved = { key: process.env.RESEND_API_KEY, from: process.env.MAIL_FROM };
  process.env.RESEND_API_KEY = "re-test";
  process.env.MAIL_FROM = "brief@t.test";
  let f = stubFetch((url) => (url.includes("resend") ? Response.json({ id: "m1" }) : Response.json({})));
  try {
    const r = (await brief.sendDailyBrief()) as { ok: boolean; error?: string };
    assert.equal(r.ok, true, r.error);
    hasTimeout(f.calls.find((c) => c.url.includes("api.resend.com")), "resend");
    f.restore();
    f = stubFetch((url) => (url.includes("resend") ? Promise.reject(new DOMException("timed out", "TimeoutError")) : Response.json({})));
    const late = (await brief.sendDailyBrief()) as { ok: boolean; error?: string };
    assert.equal(late.ok, false);
    assert.match(late.error ?? "", /שרת הדואר לא ענה/);
  } finally {
    f.restore();
    for (const [k, v] of [["RESEND_API_KEY", saved.key], ["MAIL_FROM", saved.from]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});
