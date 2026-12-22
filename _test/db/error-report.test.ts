// דיווח תקלות (Sentry, בעלים 25.10.2026): בלי DSN — כלום; עם DSN — רק הודעה מנוקה, מחסנית, גרסה ושלוש תגיות.
// השליחה האמיתית נבדקת מול "Sentry" מזויף על המחשב (שרת http מקומי) — אף בקשה לא יוצאת החוצה.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { gunzipSync } from "node:zlib";
import { test } from "node:test";
import { redactPath, redactText, redactUrl, roleTag, scrubBreadcrumb, scrubEvent, shouldReport } from "@/lib/error-report/scrub";
import { MesError } from "@/lib/mes/api/core";

test("error report: messages lose customer names, mail addresses and long numbers; table / field names stay", () => {
  assert.equal(
    redactText('Unexpected token \'א\', "אות הזהב בע"מ" is not valid JSON for user88@example.com order 245353'),
    "Unexpected token '[he]', \"…\"[he]\" is not valid JSON for [email] order [n]",
  );
  assert.equal(redactText('relation "work_orders" does not exist'), 'relation "work_orders" does not exist');
  assert.equal(redactText('Customer "Custa Packaging" not found'), 'Customer "…" not found');
  assert.equal(redactText("timeout after 30000 ms"), "timeout after 30000 ms", "short numbers (timings) stay");
});

test("error report: screen paths keep the screen, never ids or the agent-link code", () => {
  assert.equal(redactPath("/station/0b9a1c2e-1111-4a2b-9c3d-123456789abc"), "/station/:x");
  assert.equal(redactPath("/p/Xy7kQ2mZ"), "/p/:x");
  assert.equal(redactPath("/p/abcdefgh"), "/p/:x", "the agent code even when it is plain letters");
  assert.equal(redactPath("/queue/prepress"), "/queue/prepress");
  assert.equal(redactPath("/_serverFn/abc123HASH"), "/_serverFn/abc123HASH");
  assert.equal(redactPath("/assets/index-Bx12Yz.js"), "/assets/index-Bx12Yz.js");
  assert.equal(redactUrl("https://gold-mes.vercel.app/lookup?q=לקוח א#top", "https://gold-mes.vercel.app"), "/lookup");
  assert.equal(redactUrl("https://api.x.ai/v1/chat?key=1", "https://gold-mes.vercel.app"), "api.x.ai/:x/chat", "another host: host + path, a segment with digits masked too");
});

test("error report: expected errors are not reported (user message, signed out, cross-site, trial, network, new version)", () => {
  assert.equal(shouldReport(new MesError("הפעולה הזו שמורה למנהל")), true, "scrub alone does not know MesError — the server checks it");
  const named = (name: string) => Object.assign(new Error("x"), { name });
  assert.equal(shouldReport(named("UnauthorizedError")), false);
  assert.equal(shouldReport(named("CrossSiteRequestError")), false);
  assert.equal(shouldReport(named("AbortError")), false);
  assert.equal(shouldReport(new Error("Not available in the trial")), false);
  assert.equal(shouldReport(new TypeError("Failed to fetch")), false);
  assert.equal(shouldReport(new TypeError("Failed to fetch dynamically imported module: /assets/x.js")), false);
  assert.equal(shouldReport({ isRedirect: true }), false, "router redirect / notFound are not Errors");
  assert.equal(shouldReport(new TypeError("Cannot read properties of undefined (reading 'qty')")), true);
});

test("error report: an event keeps only the stack, the release and plant / role / screen — no body, cookies, user, query, console", () => {
  const event = scrubEvent(
    {
      message: "for user89@example.com",
      exception: { values: [{ type: "TypeError", value: "bad row for לקוח חדש", stacktrace: { frames: [{ function: "f", vars: { customer: "Custa" } }] } }] },
      request: { url: "https://gold-mes.vercel.app/p/SECRET?x=1", data: '{"customer":"Custa"}', cookies: { s: "1" }, query_string: "q=Custa", headers: { "User-Agent": "Tablet", Cookie: "s=1" } },
      user: { id: "u1", email: "user89@example.com", ip_address: "1.2.3.4" },
      extra: { order: { customer: "Custa" } },
      server_name: "host",
      contexts: { os: { name: "Android" }, state: { order: "x" } },
      tags: { customer: "Custa", plant: "p-1" },
      breadcrumbs: [
        { category: "console", message: "order for Custa" },
        { category: "ui.click", message: 'div.row > button.name[title="Custa Packaging"][aria-label="לקוח א"]' },
        { category: "fetch", data: { method: "GET", url: "/_serverFn/abc?payload=%7B%22customer%22%3A%22Custa%22%7D", status_code: 500 } },
        { category: "navigation", data: { from: "/lookup?q=Custa", to: "/station/0b9a1c2e-1111" } },
      ],
    },
    { role: "manager:owner", screen: "/lookup" },
  );
  assert.equal(event.message, "for [email]");
  assert.equal(event.exception?.values?.[0]?.value, "bad row for [he]");
  assert.equal(event.exception?.values?.[0]?.stacktrace?.frames?.[0]?.vars, undefined);
  assert.deepEqual(event.request, { headers: { "User-Agent": "Tablet" } });
  assert.equal(event.user, undefined);
  assert.equal(event.extra, undefined);
  assert.equal(event.server_name, undefined);
  assert.deepEqual(event.contexts, { os: { name: "Android" } });
  assert.deepEqual(event.tags, { plant: "p-1", role: "manager:owner", screen: "/lookup" });
  assert.deepEqual(event.breadcrumbs, [
    { category: "ui.click", message: "div.row > button.name", data: undefined },
    { category: "fetch", message: undefined, data: { method: "GET", status_code: 500, url: "/_serverFn/abc" } },
    { category: "navigation", data: { from: "/lookup", to: "/station/:x" } },
  ]);
  assert.equal(JSON.stringify(event).includes("Custa"), false, "no customer name anywhere");
  assert.equal(scrubBreadcrumb({ category: "console", message: "x" }), null);
  assert.equal(roleTag({ role: "operator", roles: [] }), "operator");
  assert.equal(roleTag({ role: "manager", roles: ["sales", "owner"] }), "manager:owner,sales");
});

test("error report: with no SENTRY_DSN nothing is loaded or sent — the SDK is never imported", async () => {
  delete process.env.SENTRY_DSN;
  delete process.env.VITE_SENTRY_DSN;
  delete process.env.NEXT_PUBLIC_SENTRY_DSN;
  process.env.NODE_ENV = "production";
  const { reportServerError } = await import("@/lib/error-report/report.server");
  await reportServerError(new TypeError("boom"));
  assert.equal((globalThis as { __SENTRY__?: unknown }).__SENTRY__, undefined, "no Sentry carrier = @sentry/node never ran");
});

test("error report: with a DSN, a server error reaches Sentry scrubbed, with release + environment; a MesError never does", async () => {
  const bodies: string[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const raw = Buffer.concat(chunks);
      bodies.push((req.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw).toString("utf8"));
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  try {
    process.env.NODE_ENV = "production";
    process.env.SENTRY_DSN = `http://publickey@127.0.0.1:${port}/1`;
    process.env.VERCEL_GIT_COMMIT_SHA = "abc1234";
    process.env.VERCEL_ENV = "preview";
    const { reportServerError } = await import("@/lib/error-report/report.server");
    await reportServerError(new MesError("הפעולה הזו שמורה למנהל"));
    assert.equal(bodies.length, 0, "a message for the user is not an error");
    await reportServerError(new TypeError("cannot price order 245353 for user88@example.com"));
    assert.equal(bodies.length, 1, "one envelope");
    const items = bodies[0].split("\n").filter(Boolean).map((l) => JSON.parse(l) as Record<string, unknown>);
    const event = items.find((i) => i.exception) as { exception: { values: { value: string; stacktrace?: { frames: unknown[] } }[] }; release: string; environment: string; tags?: unknown; user?: unknown; request?: unknown };
    assert.ok(event, "an error event");
    assert.equal(event.exception.values[0].value, "cannot price order [n] for [email]");
    assert.ok((event.exception.values[0].stacktrace?.frames.length ?? 0) > 0, "stack trace kept");
    assert.equal(event.release, "abc1234");
    assert.equal(event.environment, "preview");
    assert.equal(event.user, undefined);
    assert.equal(event.request, undefined);
    assert.equal(bodies[0].includes("custa"), false);
  } finally {
    server.close();
    delete process.env.SENTRY_DSN;
  }
});

test("error report (25.10: the Vercel Marketplace Sentry add-on creates NEXT_PUBLIC_SENTRY_DSN, not SENTRY_DSN): the build and the server both take it", () => {
  const vite = readFileSync("vite.config.ts", "utf8");
  const server = readFileSync("src/lib/error-report/report.server.ts", "utf8");
  assert.match(vite, /process\.env\.NEXT_PUBLIC_SENTRY_DSN/);
  assert.match(server, /process\.env\.NEXT_PUBLIC_SENTRY_DSN/);
});
