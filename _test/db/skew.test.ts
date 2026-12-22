// Skew Protection (מפרט 01, 22.11.2026): עוגיית הנעיצה __vdpl על תשובת מסמך בלבד, ו־version.json שעוקף אותה (אחרת מסך פתוח לא מתעדכן לעולם).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { isSkewMessage, skewCookie } from "@/lib/skew";

const on = { VERCEL_SKEW_PROTECTION_ENABLED: "1", VERCEL_DEPLOYMENT_ID: "dpl_8mQxZ2kT7aB" };
const hdr = (h: Record<string, string>) => ({ get: (n: string) => h[n.toLowerCase()] ?? null });

test("skew cookie: nothing without the env flag or a deployment id; the exact cookie for a document request", () => {
  const doc = hdr({ "sec-fetch-dest": "document" });
  assert.equal(skewCookie({}, doc), null, "flag not set");
  assert.equal(skewCookie({ ...on, VERCEL_SKEW_PROTECTION_ENABLED: "0" }, doc), null);
  assert.equal(skewCookie({ VERCEL_SKEW_PROTECTION_ENABLED: "1" }, doc), null, "no deployment id");
  assert.equal(skewCookie(on, doc), "__vdpl=dpl_8mQxZ2kT7aB; Path=/; SameSite=Strict; Secure; HttpOnly");
});

test("skew cookie: not for scripts, fetches or /api; a browser without sec-fetch-dest is a document only for a GET that wants html", () => {
  assert.equal(skewCookie(on, hdr({ "sec-fetch-dest": "empty" })), null, "fetch / server function");
  assert.equal(skewCookie(on, hdr({ "sec-fetch-dest": "script" })), null);
  assert.equal(skewCookie(on, hdr({ "sec-fetch-dest": "document" }), "/api/print-agent/jobs"), null, "agents and the driver app carry no cookies");
  assert.equal(skewCookie(on, hdr({ "sec-fetch-dest": "document" }), "/api"), null);
  assert.ok(skewCookie(on, hdr({ accept: "text/html,application/xhtml+xml" }), "/floor", "GET"), "older Safari");
  assert.equal(skewCookie(on, hdr({ accept: "text/html" }), "/floor", "POST"), null);
  assert.equal(skewCookie(on, hdr({ accept: "application/json" }), "/floor", "GET"), null);
  assert.equal(skewCookie(on, hdr({}), "/floor", "GET"), null, "no headers at all");
});

test("skew cookie: a deployment id that could break out of the header is refused", () => {
  const doc = hdr({ "sec-fetch-dest": "document" });
  for (const bad of ["dpl_1; Domain=evil.test", "dpl_1\r\nX: y", "", "a b", "x".repeat(200)]) {
    assert.equal(skewCookie({ ...on, VERCEL_DEPLOYMENT_ID: bad }, doc), null, JSON.stringify(bad));
  }
});

test("skew message: a function id that no longer exists is recognised, anything else is not", () => {
  assert.equal(isSkewMessage("Server function info not found for abc123"), true);
  assert.equal(isSkewMessage(new Error("Server function info not found for abc123")), true);
  assert.equal(isSkewMessage(new Error("אין לך מכונה")), false);
  assert.equal(isSkewMessage(undefined), false);
});

test("version.json bypasses the pin: the poll and the driver app send no cookies (otherwise an open screen never updates)", async () => {
  const { VERSION_FETCH } = await import("@/lib/new-version");
  assert.equal(VERSION_FETCH.credentials, "omit");
  assert.equal(VERSION_FETCH.cache, "no-store");
  assert.match(readFileSync("src/lib/new-version.ts", "utf8"), /fetcher\(url, VERSION_FETCH\)/, "/api/version and /version.json both go without cookies");
  assert.match(readFileSync("public/driver-app/home.html", "utf8"), /fetch\("\/version\.json\?t=" \+ Date\.now\(\), \{ cache: "no-store", credentials: "omit" \}\)/);
});

test("the pin middleware is registered for requests, and the recovery middleware for functions", () => {
  const src = readFileSync("src/start.ts", "utf8");
  assert.match(src, /requestMiddleware: \[pinToDeployment,/);
  assert.match(src, /functionMiddleware: \[recoverFromSkew,/);
});
