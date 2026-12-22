// יציבות הלקוח (Sentry, 23.11): גרסה ישנה מול חדשה (טעינה מחדש אחת לכל גרסה, בלי לולאה), Unauthorized → /login?next=, אחסון שזורק,
// תשובת שרת חסרה, תאריך לא תקין. הכול פונקציות טהורות / מוזרקות — בלי דפדפן.
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { AUTH_REDIRECT_KEY, isPublicPath, isUnauthorized, mayRedirectToLogin, safeNext, unauthorizedRedirect } from "@/lib/auth/unauthorized";
import { buildIdFromEnv } from "@/lib/build-id";
import { isNewBuild, readLiveVersion } from "@/lib/new-version";
import { createSafeStorage, safeLocal, safeSession } from "@/lib/safe-storage";
import { safeCall } from "@/lib/safe-call";
import { recoverFromSkew, SKEW_RELOAD_KEY, type SkewDeps } from "@/lib/stale-chunk";
import { isBadDateError, isValidYmd } from "@/lib/mes/rules/dates";
import { settle } from "@/lib/mes/api/core";
import { raw } from "@/lib/db";

// הבסיס (PGlite) מתחיל בזמן שהקובץ נטען ומזהה "דפדפן" לפי window: מחכים שיסיים לפני שבדיקות מגדירות window מדומה
await raw("select 1");

const asBrowser = async <T>(fn: () => Promise<T> | T): Promise<T> => {
  (globalThis as { window?: unknown }).window = {};
  try {
    return await fn();
  } finally {
    delete (globalThis as { window?: unknown }).window;
  }
};

function deps(id: () => string, store = createSafeStorage(() => null)): SkewDeps & { log: string[] } {
  const log: string[] = [];
  return {
    log,
    buildId: id,
    store,
    reload: () => void log.push("reload"),
    notify: () => void log.push("notify"),
    breadcrumb: (r) => void log.push(`crumb:${r}`),
    wait: async () => {},
  };
}

test("skew recovery: exactly one hard reload per build id — the same failure after the reload (same build) does not loop; a newer build may reload once more", () => asBrowser(async () => {
  let id = "dpl_A";
  const d = deps(() => id);
  assert.equal(await recoverFromSkew("server-fn", d), true);
  assert.deepEqual(d.log, ["crumb:server-fn", "notify", "reload"], "the toast, then the reload; one breadcrumb");
  for (let i = 0; i < 5; i++) assert.equal(await recoverFromSkew("chunk", d), false, "no loop for the same build");
  assert.equal(d.log.filter((l) => l === "reload").length, 1);
  id = "dpl_B";
  assert.equal(await recoverFromSkew("chunk", d), true, "a later deploy");
  assert.equal(d.log.filter((l) => l === "reload").length, 2);
  assert.equal(d.store.getItem(SKEW_RELOAD_KEY), "dpl_B");
}));

test("skew recovery: with storage that throws (SecurityError) the guard lives in memory — still one reload, no loop", () => asBrowser(async () => {
  const blocked = createSafeStorage(() => {
    throw new DOMException("The operation is insecure.", "SecurityError");
  });
  const d = deps(() => "dpl_A", blocked);
  assert.equal(await recoverFromSkew("x", d), true);
  assert.equal(await recoverFromSkew("x", d), false);
  assert.equal(d.log.filter((l) => l === "reload").length, 1);
}));

test("safeStorage: a backing store that throws on access, on read or on write never throws; values live in memory; keys() lists them", () => asBrowser(() => {
  const throwing = createSafeStorage(() => {
    throw new Error("SecurityError");
  });
  throwing.setItem("a", "1");
  assert.equal(throwing.getItem("a"), "1");
  assert.deepEqual(throwing.keys(), ["a"]);
  throwing.removeItem("a");
  assert.equal(throwing.getItem("a"), null);
  const real = new Map<string, string>();
  let full = false;
  const quota = createSafeStorage(() => ({
    getItem: (k) => real.get(k) ?? null,
    setItem: (k, v) => {
      if (full) throw new DOMException("QuotaExceededError");
      real.set(k, v);
    },
    removeItem: (k) => void real.delete(k),
    get length() {
      return real.size;
    },
    key: (i) => [...real.keys()][i] ?? null,
  }));
  quota.setItem("k", "v1");
  full = true;
  quota.setItem("k2", "v2");
  assert.equal(quota.getItem("k"), "v1");
  assert.equal(quota.getItem("k2"), "v2");
  assert.deepEqual(quota.keys().sort(), ["k", "k2"]);
}));

test("safeStorage on the server (no window): nothing is kept between requests — a value set without a window is not readable, removeItem is a no-op and keys() is empty", () => {
  assert.equal(typeof window, "undefined");
  const server = createSafeStorage(() => null);
  server.setItem("nativ-plant", "מפעל של משתמש א");
  server.setItem("nativ-mail-order", JSON.stringify({ customer: "x" }));
  assert.equal(server.getItem("nativ-plant"), null, "the next request (another user) reads nothing");
  assert.equal(server.getItem("nativ-mail-order"), null);
  assert.deepEqual(server.keys(), []);
  server.removeItem("nativ-plant");
  // the same module-level stores the screens import
  safeSession.setItem("gf-x", "1");
  safeLocal.setItem("gf-y", "2");
  assert.equal(safeSession.getItem("gf-x"), null);
  assert.equal(safeLocal.getItem("gf-y"), null);
  // a browser keeps its memory fallback
  (globalThis as { window?: unknown }).window = {};
  try {
    const browser = createSafeStorage(() => null);
    browser.setItem("a", "1");
    assert.equal(browser.getItem("a"), "1");
  } finally {
    delete (globalThis as { window?: unknown }).window;
  }
});

test("no screen touches sessionStorage / localStorage directly any more (only lib/safe-storage, the injected view in vitals-filter and the inline heal script)", () => {
  const allowed = new Set(["src/lib/safe-storage.ts", "src/lib/vitals-filter.ts", "src/lib/asset-heal.ts"]);
  const bad: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name);
      if (statSync(path).isDirectory()) walk(path);
      else if (/\.(ts|tsx)$/.test(name) && !allowed.has(path)) {
        const code = readFileSync(path, "utf8")
          .split("\n")
          .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
          .join("\n");
        if (/\b(?:window\.)?(?:sessionStorage|localStorage)\.(?:getItem|setItem|removeItem|key|clear)\(/.test(code)) bad.push(path);
      }
    }
  };
  walk("src");
  assert.deepEqual(bad, []);
});

test("/api/version: the live build id is the deployment id, else the git sha, else empty; the client compares it and falls back to /version.json", async () => {
  assert.equal(buildIdFromEnv({ VERCEL_DEPLOYMENT_ID: "dpl_X", VERCEL_GIT_COMMIT_SHA: "abc" }), "dpl_X");
  assert.equal(buildIdFromEnv({ VERCEL_GIT_COMMIT_SHA: "abc" }), "abc");
  assert.equal(buildIdFromEnv({}), "");
  const route = readFileSync("src/routes/api/version.ts", "utf8");
  assert.match(route, /cache-control": "no-store/);
  assert.match(route, /buildIdFromEnv\(process\.env\)/);
  assert.match(readFileSync("vite.config.ts", "utf8"), /VERCEL_DEPLOYMENT_ID \|\| ""\)\.trim\(\) \|\| release/, "the build embeds the same id the route answers");
  const calls: string[] = [];
  const json = (body: unknown, ok = true) => ({ ok, json: async () => body }) as Response;
  assert.equal(await readLiveVersion(async (u) => (calls.push(u), json({ id: "dpl_B" }))), "dpl_B");
  assert.deepEqual(calls, ["/api/version"]);
  assert.equal(await readLiveVersion(async (u) => (u === "/api/version" ? json({ id: "" }) : json({ id: "sha1" }))), "sha1", "an empty id (local) falls back to the static file");
  assert.equal(await readLiveVersion(async () => Promise.reject(new Error("offline"))), undefined);
  assert.equal(await readLiveVersion(async () => json({}, false)), undefined);
  assert.equal(isNewBuild("dpl_A", "dpl_B"), true);
  assert.equal(isNewBuild("dpl_A", undefined), false);
  const poll = readFileSync("src/components/new-version-reload.tsx", "utf8");
  assert.match(poll, /EVERY_MS = 10 \* 60_000/);
  assert.match(poll, /visibilitychange/);
});

test("Unauthorized from a server function / loader / SSR sends the visitor to /login?next=<where they were>, never to an external address; the redirect does not loop", () => {
  assert.equal(isUnauthorized(new Error("Unauthorized")), true);
  const named = new Error("x");
  named.name = "UnauthorizedError";
  assert.equal(isUnauthorized(named), true);
  assert.equal(isUnauthorized({ status: 401 }), true);
  assert.equal(isUnauthorized(new Error("Something else")), false);
  assert.equal(isUnauthorized(undefined), false);
  assert.equal(unauthorizedRedirect(new Error("Unauthorized"), "/centers"), "/login?next=%2Fcenters");
  assert.equal(unauthorizedRedirect(new Error("Unauthorized"), "/queue/abc?x=1&y=2"), "/login?next=%2Fqueue%2Fabc%3Fx%3D1%26y%3D2");
  assert.equal(unauthorizedRedirect(new Error("Unauthorized"), "/login"), "/login", "no next back to the login screen");
  assert.equal(unauthorizedRedirect(new Error("boom"), "/centers"), null);
  for (const bad of ["https://evil.test/", "//evil.test", "/\\evil", "javascript:alert(1)", "", "/a\nb", undefined, 5]) assert.equal(safeNext(bad), "/", String(bad));
  assert.equal(safeNext("/centers?x=1"), "/centers?x=1");
  const memory = new Map<string, string>();
  const store = { getItem: (k: string) => memory.get(k) ?? null, setItem: (k: string, v: string) => void memory.set(k, v) };
  assert.equal(mayRedirectToLogin(store, 1_000_000), true);
  assert.equal(mayRedirectToLogin(store, 1_002_000), false, "a second redirect within 5 s is a loop");
  assert.equal(mayRedirectToLogin(store, 1_006_000), true);
  assert.ok(memory.has(AUTH_REDIRECT_KEY));
  // the shared error screen and the login route are wired to it
  assert.match(readFileSync("src/lib/error-component.tsx", "utf8"), /unauthorizedRedirect\(error, href\)/);
  const login = readFileSync("src/routes/login.tsx", "utf8");
  assert.match(login, /validateSearch/);
  assert.match(login, /window\.location\.assign\(next\)/);
});

test("safeCall: a missing reply, a thrown error and a network failure become one neutral failure with one breadcrumb; a real server message passes through", async () => {
  const crumbs: string[] = [];
  const opts = { label: "t", breadcrumb: (l: string, r: string) => void crumbs.push(`${l}:${r}`) };
  const empty = await safeCall(async () => undefined, opts);
  assert.deepEqual(empty, { ok: false, error: "", reason: "empty" });
  assert.equal((await safeCall(async () => ({}) as never, opts)).ok, false);
  assert.deepEqual(await safeCall(async () => Promise.reject(new TypeError("Failed to fetch")), opts), { ok: false, error: "", reason: "network" });
  assert.deepEqual(await safeCall(async () => Promise.reject(new Error("Unauthorized")), opts), { ok: false, error: "", reason: "unauthorized" });
  assert.equal(crumbs.length, 4);
  assert.deepEqual(await safeCall(async () => ({ ok: false as const, error: "אין הרשאה" }), opts), { ok: false, error: "אין הרשאה", reason: "server" });
  assert.deepEqual(await safeCall(async () => ({ ok: true as const, data: 5 }), opts), { ok: true, data: 5 });
  assert.equal(crumbs.length, 4, "a real answer leaves no breadcrumb");
  // the two screens of the issue use it
  assert.match(readFileSync("src/modules/meals/ui/button.tsx", "utf8"), /safeCall\(\(\) => mealToday\(\)/);
  assert.match(readFileSync("src/components/my-reminders.tsx", "utf8"), /safeCall\(\(\) => myReminders\(\)/);
});

test("an invalid calendar date is refused before the query: 2026-02-30 / 2026-13-45 are not dates, and a database date error is a clear message, not a Sentry event", async () => {
  for (const ok of ["2026-11-23", "2024-02-29"]) assert.equal(isValidYmd(ok), true, ok);
  for (const bad of ["2026-02-30", "2026-13-45", "2025-02-29", "2026-00-10", "2026-11-31", "26-11-23", "2026-1-3", "", null, undefined, 20261123]) assert.equal(isValidYmd(bad), false, String(bad));
  assert.equal(isBadDateError({ code: "22008", message: "date/time field value out of range: \"2026-02-30\"" }), true);
  assert.equal(isBadDateError(new Error('invalid input syntax for type date: "x"')), true);
  assert.equal(isBadDateError(new Error("connection reset")), false);
  const reply = await settle(async () => {
    throw Object.assign(new Error('invalid input syntax for type date: "garbage"'), { code: "22007" });
  });
  assert.deepEqual(reply, { ok: false, error: "התאריך לא תקין — בדקו את התאריך ונסו שוב" });
  const bot = readFileSync("src/lib/mes/logistics-bot.server.ts", "utf8");
  assert.doesNotMatch(bot, /DATE\.test\(/, "the bot validates real calendar dates");
});

test("a server function called outside a loader that answers Unauthorized redirects to /login?next= (client middleware), once, never from the login screen; the error still propagates", () => {
  const start = readFileSync("src/start.ts", "utf8");
  const mw = start.slice(start.indexOf("const recoverFromSkew"), start.indexOf("export const startInstance"));
  assert.match(mw, /else redirectIfUnauthorized\(error\);\s+throw error;/, "redirects, then rethrows");
  const fn = start.slice(start.indexOf("function redirectIfUnauthorized"), start.indexOf("const recoverFromSkew"));
  assert.match(fn, /isUnauthorized\(error\)/);
  assert.match(fn, /isPublicPath\(window\.location\.pathname\)/, "not from a public screen (login, signing links, trial, reset-password)");
  assert.match(fn, /mayRedirectToLogin\(safeSession\)/, "once per 5 seconds");
  assert.match(fn, /unauthorizedRedirect\(error, `\$\{window\.location\.pathname\}\$\{window\.location\.search\}\$\{window\.location\.hash\}`\)/);
  assert.match(fn, /window\.location\.replace\(to\)/);
  assert.match(start, /functionMiddleware: \[recoverFromSkew,/);
});

import { skewGuard, skewResponseFor, isServerFnPath, SKEW_HEADER, skewServedCount } from "@/lib/skew";
import { isSkewResponse, skewAwareFetch, SKEW_ERROR_MESSAGE } from "@/lib/skew-fetch";
import { onlyAnonymousFrames } from "@/lib/error-report/scrub";
import { isSkewMessage } from "@/lib/skew";

test("server: an unknown server-function id (the error getServerFnById throws) becomes 409 {gfSkew:true} with x-gf-skew: 1 and no-store, counted, only on /_serverFn/ paths; other errors pass through", async () => {
  const before = skewServedCount();
  const res = (await skewGuard("/_serverFn/abc", async () => {
    throw new Error("Server function info not found for abc");
  })) as Response;
  assert.equal(res.status, 409);
  assert.equal(res.headers.get(SKEW_HEADER), "1");
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.deepEqual(await res.json(), { gfSkew: true });
  assert.equal(skewServedCount(), before + 1);
  // not a skew error, or not a server function: unchanged
  await assert.rejects(() => skewGuard("/_serverFn/abc", async () => Promise.reject(new Error("boom"))), /boom/);
  await assert.rejects(() => skewGuard("/api/x", async () => Promise.reject(new Error("Server function info not found for abc"))), /info not found/);
  assert.equal(skewResponseFor("/centers", new Error("Server function info not found")), null);
  assert.equal(isServerFnPath("/_serverFn/eyJ"), true);
  assert.equal(skewGuard("/_serverFn/x", async () => "fine") instanceof Promise, true);
  assert.equal(await skewGuard("/_serverFn/x", async () => "fine"), "fine");
  // wired as the innermost request middleware (it must see the error before the reporter does) and the client fetch is registered
  const start = readFileSync("src/start.ts", "utf8");
  assert.match(start, /requestMiddleware: \[pinToDeployment, scopeRequests, reportRequestErrors, skewServerFn\]/);
  assert.match(start, /serverFns: \{ fetch: skewAwareFetch \}/);
});

test("client: a server-function response with x-gf-skew: 1 (or status 409) throws 'Server function info not found' and asks for one reload per build id — never returns the reply to the screen", async () => {
  const skewRes = () => new Response(JSON.stringify({ gfSkew: true }), { status: 409, headers: { "content-type": "application/json", "x-gf-skew": "1" } });
  assert.equal(isSkewResponse(skewRes()), true);
  assert.equal(isSkewResponse(new Response("{}", { status: 409 })), true);
  assert.equal(isSkewResponse(new Response("{}", { status: 200, headers: { "x-gf-skew": "1" } })), true);
  assert.equal(isSkewResponse(new Response("{}", { status: 200 })), false);
  let asked = 0;
  await assert.rejects(() => skewAwareFetch("/_serverFn/abc", {}, async () => skewRes(), () => void asked++), (e: Error) => e.message === SKEW_ERROR_MESSAGE && isSkewMessage(e));
  assert.equal(asked, 1);
  // a normal reply is returned untouched, and a 409 from another path is not ours
  const ok = new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  assert.equal(await skewAwareFetch("/_serverFn/abc", {}, async () => ok, () => void asked++), ok);
  assert.equal((await skewAwareFetch("/api/other", {}, async () => skewRes(), () => void asked++)).status, 409);
  assert.equal(asked, 1);
  // with the real reload guard: one reload per build id, however many calls fail in parallel
  await asBrowser(async () => {
    const store = new Map<string, string>();
    let reloads = 0;
    (globalThis as any).window = { __gfBuildId: "dpl_X", sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) }, location: { reload: () => reloads++ }, dispatchEvent: () => true };
    try {
      const calls = Array.from({ length: 5 }, () => skewAwareFetch("/_serverFn/abc", {}, async () => skewRes()).catch((e: Error) => e.message));
      assert.deepEqual(await Promise.all(calls), Array(5).fill(SKEW_ERROR_MESSAGE));
      await new Promise((r) => setTimeout(r, 1200));
      assert.equal(reloads, 1, "five failed calls, one reload");
      await skewAwareFetch("/_serverFn/abc", {}, async () => skewRes()).catch(() => undefined);
      await new Promise((r) => setTimeout(r, 1200));
      assert.equal(reloads, 1, "the same build never reloads twice");
    } finally {
      delete (globalThis as any).window;
    }
  });
  assert.match(readFileSync("src/start.ts", "utf8"), /serverFns: \{ fetch: skewAwareFetch \}/);
});

test("readers: an undefined server-function reply does not throw in the screens listed in the Sentry issues (safeCall everywhere they read r.ok)", async () => {
  const files = ["src/components/day-plan-panel.tsx", "src/components/admin-frame.tsx", "src/components/hash-reports.tsx", "src/routes/_app/floor.tsx", "src/components/role-home.tsx", "src/components/home-shortcuts.tsx", "src/components/mes-ui.tsx", "src/modules/meals/ui/button.tsx", "src/components/my-reminders.tsx"];
  for (const f of files) assert.match(readFileSync(f, "utf8"), /safeCall\(/, f);
  const day = readFileSync("src/components/day-plan-panel.tsx", "utf8");
  assert.match(day, /safeCall\(\(\) => dayPlanView\(/);
  assert.match(day, /safeCall\(\(\) => dispatchLive\(/);
  // and the wrapper itself: undefined / null / non-object replies become a neutral failure
  for (const reply of [undefined, null, 5, "x", {}]) assert.equal((await safeCall(async () => reply as never, { breadcrumb: () => {} })).ok, false);
});

test("browser beforeSend guard: an error whose in-app frames are all <anonymous> (eval, console, extension) is dropped; a real file frame or no frames is kept", () => {
  const ev = (frames: { filename?: string; in_app?: boolean }[]) => ({ exception: { values: [{ stacktrace: { frames } }] } }) as never;
  assert.equal(onlyAnonymousFrames(ev([{ filename: "<anonymous>", in_app: true }, { filename: "<anonymous>" }])), true);
  assert.equal(onlyAnonymousFrames(ev([{ filename: "<anonymous>", in_app: true }, { filename: "https://x.test/assets/_app-1.js", in_app: true }])), false);
  assert.equal(onlyAnonymousFrames(ev([{ filename: "<anonymous>", in_app: true }, { filename: "https://cdn.test/lib.js", in_app: false }])), true, "library frames do not count");
  assert.equal(onlyAnonymousFrames(ev([])), false);
  assert.equal(onlyAnonymousFrames({} as never), false);
});

// P0 23.11: #111 שלח כל לקוח לא מחובר ל־/login (חתימה /s/<token>, /c /p /t /n, /trial, /reset-password) — "Unauthorized" ממסך ציבורי הוא מצב רגיל
test("public paths: signing links, public notes and the trial / reset screens are public; the app screens are not (no near misses)", () => {
  for (const p of ["/s/abc", "/c/abc", "/p/abc", "/t/abc", "/n/123", "/reset-password", "/reset-password?token=x", "/trial", "/trial/verify", "/trial/privacy", "/login", "/login?next=%2Fcenters", "/trial/job/abc"]) assert.equal(isPublicPath(p), true, p);
  for (const p of ["/", "/centers", "/queue/abc", "/ship/1", "/s", "/sx/abc", "/trials", "/s/", "/cx/abc", "/loginx", "/reset-passwords", "/manage"]) assert.equal(isPublicPath(p), false, p);
});

test("every route outside _app/ and api/ is a public path (a new public screen added without updating PUBLIC_PATH fails here)", () => {
  const files = readdirSync("src/routes").filter((f) => f.endsWith(".tsx") && f !== "__root.tsx" && f !== "_app.tsx");
  assert.ok(files.length >= 10, "the routes folder was read");
  const urlOf = (f: string) =>
    "/" +
    f
      .replace(/\.tsx$/, "")
      .replace(/\.index$/, "")
      .split(".")
      .map((seg) => (seg.startsWith("$") ? "x" : seg.replace(/_$/, "")))
      .join("/");
  for (const f of files) assert.equal(isPublicPath(urlOf(f)), true, `${f} → ${urlOf(f)} must be in PUBLIC_PATH`);
});

test("public screens never bounce to /login: the client middleware, the error screen and the plant provider all use isPublicPath (and a logged-out /centers still goes to /login?next=)", () => {
  assert.match(readFileSync("src/start.ts", "utf8"), /!isUnauthorized\(error\) \|\| isPublicPath\(window\.location\.pathname\)/);
  assert.match(readFileSync("src/lib/error-component.tsx", "utf8"), /isPublicPath\(pathname\) \? null : unauthorizedRedirect\(error, href\)/);
  const ui = readFileSync("src/components/mes-ui.tsx", "utf8");
  assert.match(ui, /who === "pending" && typeof window !== "undefined" && isPublicPath\(window\.location\.pathname\)\) return;/);
  assert.ok(ui.indexOf("isPublicPath(window.location.pathname)) return;") < ui.indexOf('bootstrap({ data: { plantName } })'), "the early bootstrap is skipped before it is made");
  assert.equal(unauthorizedRedirect(new Error("Unauthorized"), "/centers"), "/login?next=%2Fcenters");
  assert.equal(isPublicPath("/centers"), false, "…so /centers still redirects");
});
