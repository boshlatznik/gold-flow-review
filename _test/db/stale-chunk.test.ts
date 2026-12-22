// גרסה חדשה עלתה בזמן שהמסך פתוח: "Failed to fetch dynamically imported module …/_app-Dbp4xWcG.js" — טוענים מחדש פעם אחת, לא בלולאה.
import assert from "node:assert/strict";
import { test } from "node:test";
import { isStaleChunkError, reloadOnceForNewVersion } from "@/lib/stale-chunk";

test("a code file of the previous version that did not load is recognised; the page reloads once, not in a loop; other errors are not reloaded", async () => {
  assert.ok(isStaleChunkError(new TypeError("Failed to fetch dynamically imported module: https://gold-mes.vercel.app/assets/_app-Dbp4xWcG.js")));
  assert.ok(isStaleChunkError(new TypeError("Importing a module script failed.")));
  assert.ok(isStaleChunkError("error loading dynamically imported module"));
  assert.equal(isStaleChunkError(new Error("אין לך מכונה בתחנה הזו")), false);

  // טעינה מחדש אחת לכל מזהה גרסה (hotfix יציבות 23.11): לא לפי דקה. הלוגיקה המלאה: client-stability.test.ts
  const store = new Map<string, string>();
  let reloads = 0;
  (globalThis as any).window = {
    __gfBuildId: "build-A",
    sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) },
    location: { reload: () => reloads++ },
    dispatchEvent: () => true,
  };
  try {
    assert.equal(reloadOnceForNewVersion(), true);
    assert.equal(reloadOnceForNewVersion(), false, "not again for the same build");
    (globalThis as any).window.__gfBuildId = "build-B";
    assert.equal(reloadOnceForNewVersion(), true, "a later deploy reloads again");
    await new Promise((r) => setTimeout(r, 1200));
    assert.equal(reloads, 2);
  } finally {
    delete (globalThis as any).window;
  }
});

test("an open screen reloads for a new version only when nothing is in the middle (owner 9.11)", async () => {
  const { holdReload, isNewBuild, mayReloadInPlace, reloadHeld, IDLE_MS } = await import("@/lib/new-version");
  assert.equal(isNewBuild("a", "b"), true);
  assert.equal(isNewBuild("a", "a"), false);
  assert.equal(isNewBuild("dev", "b"), false, "development");
  assert.equal(isNewBuild("a", undefined), false, "a broken reply is no new version");
  const calm = { path: "/station/abc", dialogOpen: false, typing: false, idleMs: IDLE_MS, held: false };
  assert.equal(mayReloadInPlace(calm), true);
  assert.equal(mayReloadInPlace({ ...calm, dialogOpen: true }), false, "a window is open");
  assert.equal(mayReloadInPlace({ ...calm, typing: true }), false, "typing");
  assert.equal(mayReloadInPlace({ ...calm, idleMs: IDLE_MS - 1 }), false, "someone is working");
  assert.equal(mayReloadInPlace({ ...calm, held: true }), false, "labels still being sent");
  assert.equal(mayReloadInPlace({ ...calm, path: "/order" }), false, "a form that may hold unsaved text");
  // the login and punch screens hold nothing unsaved: an old one left open reloads too (the owner 13.12, the office worker's login page from before the deploy)
  assert.equal(mayReloadInPlace({ ...calm, path: "/login" }), true, "the login screen");
  assert.equal(mayReloadInPlace({ ...calm, path: "/punch" }), true, "the punch screen");
  assert.equal(mayReloadInPlace({ ...calm, path: "/login", typing: true }), false, "a worker typing their password");
  const release = holdReload();
  assert.equal(reloadHeld(), true);
  release();
  release();
  assert.equal(reloadHeld(), false, "released once");
});

// ה־TypeError של lazyRouteComponent (173 אירועים ב־Sentry, מפרט 01): Vite 8 מחזיר undefined מהייבוא כש־vite:preloadError נעצר (preventDefault),
// ו־lazyRouteComponent נופל על res[exportName]. זה לא תקלה אמיתית — קובץ הקוד של הגרסה הקודמת כבר לא שם.
test("the lazyRouteComponent TypeError of a missing chunk counts as stale — only with the lazy stack or a chunk failure just before; the same message elsewhere is a real error", async () => {
  const { isStaleChunkError, noteChunkFailure } = await import("@/lib/stale-chunk");
  const lazy = (message: string) => {
    const e = new TypeError(message);
    e.stack = `TypeError: ${message}\n    at loadPromise (https://x.test/node_modules/@tanstack/react-router/dist/esm/lazyRouteComponent.js:12:20)`;
    return e;
  };
  const elsewhere = (message: string) => {
    const e = new TypeError(message);
    e.stack = `TypeError: ${message}\n    at render (https://x.test/assets/order-AbC123.js:1:5000)`;
    return e;
  };
  for (const m of ["Cannot read properties of undefined (reading 'component')", "Cannot read properties of undefined (reading 'default')", "undefined is not an object (evaluating 'e[t??`default`]')"]) {
    assert.equal(isStaleChunkError(lazy(m)), true, m);
    assert.equal(isStaleChunkError(elsewhere(m)), false, `${m} — an ordinary bug on another screen`);
  }
  assert.equal(isStaleChunkError(new TypeError("Cannot read properties of null (reading 'name')")), false);
  // בייצור שמות הפונקציות במחסנית מכווצים: מה שמזהה הוא כשל טעינה שנרשם רגע לפני (vite:preloadError)
  noteChunkFailure();
  assert.equal(isStaleChunkError(elsewhere("Cannot read properties of undefined (reading 'component')")), true, "a chunk failed within the last 30 seconds");
  assert.equal(isStaleChunkError(new TypeError("Cannot read properties of null (reading 'name')")), false, "an unrelated message stays a real error");
});

test("an old tab calling a server function that was removed is a version problem, and a reload in progress is marked", async () => {
  const { isReloading, isStaleChunkError, markReloading } = await import("@/lib/stale-chunk");
  assert.equal(isStaleChunkError(new Error("Server function info not found for 7f3a")), true);
  markReloading();
  assert.equal(isReloading(), true);
});

// #70 follow-up: a reload that never happens must not silence error reporting for the rest of the session
test("the reloading mark expires, can be cancelled, and the inline heal script writes a time, not true", async () => {
  const { RELOADING_WINDOW_MS, cancelReloading, isReloading, markReloading } = await import("@/lib/stale-chunk");
  const realNow = Date.now;
  const t0 = realNow();
  try {
    Date.now = () => t0;
    markReloading();
    assert.equal(isReloading(), true);
    Date.now = () => t0 + RELOADING_WINDOW_MS - 1;
    assert.equal(isReloading(), true, "still inside the window");
    Date.now = () => t0 + RELOADING_WINDOW_MS;
    assert.equal(isReloading(), false, "the reload did not happen: reporting is back");
    Date.now = () => t0;
    markReloading();
    cancelReloading();
    assert.equal(isReloading(), false, "cancelled");
    // הסקריפט שבתוך הדף (asset-heal) מדליק את הדגל בחלון לפני שהקוד נטען: בזמן, ולא true
    (globalThis as any).window = { __gfReloading: t0 };
    assert.equal(isReloading(), true);
    Date.now = () => t0 + RELOADING_WINDOW_MS + 1;
    assert.equal(isReloading(), false, "an old mark from the page script expires too");
    (globalThis as any).window = { __gfReloading: true };
    assert.equal(isReloading(), false, "a bare true from an old page script is not a time");
  } finally {
    Date.now = realNow;
    delete (globalThis as any).window;
    cancelReloading();
  }
  const { ASSET_HEAL_SCRIPT } = await import("@/lib/asset-heal");
  assert.match(ASSET_HEAL_SCRIPT, /window\.__gfReloading=Date\.now\(\)/);
});
