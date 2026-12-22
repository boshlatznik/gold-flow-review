import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Plugin, PluginOption } from "vite";
import { defineConfig } from "vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { nitro } from "nitro/vite";
// @ts-expect-error JS plugin alongside the TS vite config
import { grokPwaPlugin } from "./scripts/grok-pwa-plugin.mjs";
// @ts-expect-error JS plugin alongside the TS vite config
import { appEnvPlugin } from "./scripts/app-env-plugin.mjs";
import { isMigrationFile } from "./scripts/migration-plan.mjs";
// @ts-expect-error JS helper alongside the TS vite config
import { serverFnId } from "./scripts/server-fn-id.mjs";

/** The files `src/lib/db.ts` globs — same directory, same non-recursive scope. */
function hasGlobbedMigrations(root: string): boolean {
  try {
    return readdirSync(join(root, "migrations")).some(isMigrationFile);
  } catch {
    return false;
  }
}

/**
 * Finish PGLite bootstrap during dev-server setup (before traffic). Vite awaits
 * async `configureServer` hooks. Production: `src/lib/db` kicks `ensureDbReady`
 * on import.
 *
 * Vite awaiting the hook puts this on time-to-first-render, so an app with no
 * migrations — no schema to apply — skips it entirely rather than paying for a
 * PGLite instance it never queries.
 */
function pgliteBootstrapPlugin(): Plugin {
  return {
    name: "app-builder:pglite-bootstrap",
    apply: "serve",
    async configureServer(server) {
      if (!hasGlobbedMigrations(server.config.root)) return;
      try {
        const mod = (await server.ssrLoadModule("/src/lib/db.ts")) as {
          ensureDbReady?: () => Promise<void>;
        };
        if (typeof mod.ensureDbReady === "function") {
          await mod.ensureDbReady();
        }
      } catch (err) {
        console.error("[app-builder] DB bootstrap failed:", err);
        throw err;
      }
    },
  };
}

/**
 * Live-preview OAuth popup — handled HERE so the agent never has to create a
 * `/auth/popup` route (and cannot break it by scaffolding a React page that
 * paints the full app shell in the popup).
 *
 * `signIn` (client.ts) opens `/auth/popup?providerId=…` in a top-level window.
 * This middleware runs before TanStack Start, calls `handleAuthPopupRequest`,
 * and returns the 302 / completion HTML. Deployed apps do not use the popup
 * (full-page OAuth redirect), so `apply: "serve"` is enough.
 */
function authPopupPlugin(): Plugin {
  return {
    name: "app-builder:auth-popup",
    apply: "serve",
    configureServer(server) {
      // Register immediately (not in a returned post-hook) so we run BEFORE
      // TanStack Start / the SPA HTML fallback. A model-authored
      // `src/routes/auth/popup.tsx` React page must never win this path.
      server.middlewares.use(async (req, res, next) => {
        try {
          const rawUrl = req.url ?? "";
          const pathOnly = rawUrl.split("?", 1)[0] ?? "";
          if (pathOnly !== "/auth/popup") {
            next();
            return;
          }
          if ((req.method ?? "GET").toUpperCase() !== "GET") {
            res.statusCode = 405;
            res.setHeader("content-type", "text/plain; charset=utf-8");
            res.end("Method Not Allowed");
            return;
          }

          const host = String(
            req.headers["x-forwarded-host"] ?? req.headers.host ?? "localhost:8080",
          );
          const proto = String(
            req.headers["x-forwarded-proto"] ??
              ((req.socket as { encrypted?: boolean } | undefined)?.encrypted ? "https" : "http"),
          );
          const requestHeaders = new Headers();
          for (const [key, value] of Object.entries(req.headers)) {
            if (value === undefined) continue;
            if (Array.isArray(value)) {
              for (const v of value) requestHeaders.append(key, v);
            } else {
              requestHeaders.set(key, value);
            }
          }
          // Ensure Host is the public preview host so Better Auth's dynamic
          // baseURL / redirect_uri match the popup origin.
          if (!requestHeaders.has("host")) requestHeaders.set("host", host);

          const request = new Request(`${proto}://${host}${rawUrl}`, {
            method: "GET",
            headers: requestHeaders,
          });

          const mod = (await server.ssrLoadModule("/src/lib/auth/popup.server.ts")) as {
            handleAuthPopupRequest: (req: Request) => Promise<Response>;
          };
          const response = await mod.handleAuthPopupRequest(request);

          res.statusCode = response.status;
          // Preserve multiple Set-Cookie headers (OAuth state + session).
          const setCookies =
            typeof response.headers.getSetCookie === "function"
              ? response.headers.getSetCookie()
              : [];
          response.headers.forEach((value, key) => {
            if (key.toLowerCase() === "set-cookie") return;
            res.setHeader(key, value);
          });
          for (const cookie of setCookies) {
            res.appendHeader("set-cookie", cookie);
          }
          const body = Buffer.from(await response.arrayBuffer());
          res.end(body);
        } catch (err) {
          console.error("[app-builder] /auth/popup handler failed:", err);
          if (!res.headersSent) {
            res.statusCode = 500;
            res.setHeader("content-type", "text/plain; charset=utf-8");
            res.end("auth popup failed");
          }
        }
      });
    },
  };
}

/**
 * דיווח תקלות (Sentry, lib/error-report): מפות קוד (source maps) נבנות ועולות ל־Sentry רק כשיש אסימון
 * (SENTRY_AUTH_TOKEN + SENTRY_ORG + SENTRY_PROJECT — מהאינטגרציה ב־Vercel), ונמחקות מהפלט אחרי ההעלאה: לא מוגשות לדפדפן.
 * תקלה בהעלאה לא מפילה את הבנייה.
 */
async function sentrySourceMaps(release: string): Promise<PluginOption[]> {
  const { sentryVitePlugin } = await import("@sentry/vite-plugin");
  return [
    sentryVitePlugin({
      org: process.env.SENTRY_ORG,
      project: process.env.SENTRY_PROJECT,
      authToken: process.env.SENTRY_AUTH_TOKEN,
      release: { name: release || undefined, inject: false, setCommits: false, deploy: false },
      sourcemaps: { filesToDeleteAfterUpload: SOURCE_MAP_GLOBS },
      telemetry: false,
      errorHandler: (err) => console.warn("[sentry] source maps were not uploaded:", err.message),
    }),
  ];
}

/** איפה הבנייה כותבת מפות קוד (לקוח, שרת, הפלט של Vercel) — כולן נמחקות אחרי ההעלאה */
const SOURCE_MAP_GLOBS = ["./dist/**/*.map", "./.output/**/*.map", "./.vercel/output/**/*.map", "./node_modules/.nitro/**/*.map"];

/** בלי CSP מלא ובלי Permissions-Policy (המצלמה משמשת לסריקה) */
const SECURITY_HEADERS = {
  "X-Frame-Options": "SAMEORIGIN",
  "Content-Security-Policy": "frame-ancestors 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
};

/**
 * קבצי הקוד בדפדפן (מהירות, 2.11). בלי זה מסך הוריד 40–60 קבצים, כל סמל בקובץ משלו, והזמן עד התוכן הלך על הורדה והרכבה של הקבצים
 * ולא על חישוב. React והנתב ישבו בקובץ הראשי, שמתחלף בכל העלאה: כל מחשב הוריד והידר אותם מחדש בביקור הראשון אחרי העלאה.
 * framework: לא משתנה בין העלאות. icons: כל הסמלים בקובץ אחד. core: מה שכל מסך צריך, ומשתנה רק כשהוא עצמו משתנה.
 * index נשאר קטן: עץ המסכים, שמתחלף בכל העלאה כי שמות הקבצים בתוכו. shared: קוד של כמה מסכים, בלי קבצים קטנים.
 * קובץ הכניסה של TanStack יושב ב־node_modules, ו־start-client מייבא את האפליקציה: framework בלעדיהם, אחרת הוא גורר אליו את כל הקוד.
 */
const ENTRY_MODULE = /default-entry[\\/]client|routeTree\.gen/;
const CLIENT_CHUNKS = {
  groups: [
    {
      name: "framework",
      test: /node_modules[\\/](react|react-dom|scheduler|use-sync-external-store|@tanstack[\\/](react-router|router-core|history|store|react-store)|seroval|seroval-plugins|tiny-invariant|tiny-warning|cookie-es)[\\/]/,
      priority: 4,
    },
    { name: "icons", test: /node_modules[\\/]lucide-react[\\/]/, priority: 3 },
    // טבלאות קבועות בלי שום import (רוחבי השדות של חשבשבת): קובץ משלהן, שלא תלוי באף קובץ אחר. קבצי shared מייבאים זה את זה במעגל, ומודול
    // שקורא טבלה כזו כבר בטעינה (hash-guard: IMOVEIN.itemName.len) קיבל undefined כשהקובץ שלו נטען ראשון — כל האתר נפל (25.11, אחרי #210).
    // _test/build/chunk-load.test.mjs טוען כל קובץ כנקודת כניסה ונכשל על מקרה כזה
    { name: "tables", test: /src[\\/]lib[\\/]mes[\\/]rules[\\/]hash-limits\.ts$/, priority: 3 },
    // DISPATCH-V2: the phone app by role (/m, /m/warehouse) is one app, opened together on the same phone: one file, not a file per screen
    // (the JS file cap in _test/build/no-dsn.test.mjs; main was at it when the two screens came)
    { name: "mobile", test: /src[\\/]routes[\\/]_app[\\/]m\.(index|warehouse)\.tsx/, priority: 2 },
    // the customer's signing links (mail /s/<token>, WhatsApp /w/<token>, whatsapp-sign 2.12): the same kind of page, opened from a link,
    // never together with the app: one file for both, so the WhatsApp page adds none (the JS file cap in _test/build/no-dsn.test.mjs)
    { name: "sign-links", test: /src[\\/]routes[\\/](s|w)\.\$token\.tsx/, priority: 2 },
    // the free-trial pages (/trial, its order, pack, job, privacy and verify screens): one visitor walks through them together, never with
    // the plant app. One file for the seven: main sat at the JS file cap and CI's build split shared code one way or the other (149 / 151,
    // 3.12, after #395 + #396), so this keeps the margin without raising the cap (_test/build/no-dsn.test.mjs)
    { name: "trial", test: /src[\\/](routes[\\/]trial[._]|modules[\\/]trial_demo[\\/]ui[\\/]pages[\\/])/, priority: 2 },
    { name: "core", tags: ["$initial" as const], test: (id: string) => !ENTRY_MODULE.test(id), priority: 2 },
    { name: "shared", minShareCount: 2, entriesAware: true, entriesAwareMergeThreshold: 30_000, priority: 1 },
  ],
};

// `0.0.0.0:8080` is the live-preview contract — don't change host/port.
// The dev server starts once `src/router.tsx` and `src/routes/` exist — see
// AGENTS.md § "First scaffold".
export default defineConfig(async ({ command, isPreview }) => {
  const build = command === "build";
  // NEXT_PUBLIC_SENTRY_DSN: השם שהתוסף של Sentry ב־Vercel Marketplace יוצר (25.10.2026)
  // DSN לדפדפן: רק בבנייה (שרת ה־dev לא מדווח לעולם). ה־DSN של Sentry ציבורי מעצם הגדרתו — אין בו סוד
  const sentryDsn = build ? (process.env.VITE_SENTRY_DSN || process.env.SENTRY_DSN || process.env.NEXT_PUBLIC_SENTRY_DSN || "").trim() : "";
  const release = process.env.VERCEL_GIT_COMMIT_SHA || "";
  // מזהה הגרסה: בקוד, ובקובץ סטטי שמסך פתוח משווה אליו (components/new-version-reload)
  // אותה שרשרת כמו lib/build-id.ts (השרת עונה /api/version באותו מזהה): פריסה, אחרת sha, אחרת חותמת זמן
  const buildId = command === "build" ? (process.env.VERCEL_DEPLOYMENT_ID || "").trim() || release || String(Date.now()) : "dev";
  if (command === "build") writeFileSync("public/version.json", JSON.stringify({ id: buildId }));
  const uploadMaps = build && !!(process.env.SENTRY_AUTH_TOKEN && process.env.SENTRY_ORG && process.env.SENTRY_PROJECT);
  return {
    define: {
      "import.meta.env.VITE_SENTRY_DSN": JSON.stringify(sentryDsn),
      "import.meta.env.VITE_SENTRY_RELEASE": JSON.stringify(release),
      "import.meta.env.VITE_BUILD_ID": JSON.stringify(buildId),
      "import.meta.env.VITE_SENTRY_ENVIRONMENT": JSON.stringify(process.env.VERCEL_ENV || "production"),
    },
    ...(uploadMaps ? { build: { sourcemap: "hidden" as const } } : {}),
    environments: {
      client: {
        build: {
          rolldownOptions: {
            output: {
              codeSplitting: CLIENT_CHUNKS,
              // בלי שרשרת שמות המסכים של קובץ משותף: שם קצר בכל מקום שהדף מזכיר אותו
              chunkFileNames: (chunk: { name: string }) => (chunk.name.startsWith("shared~") ? "assets/shared-[hash].js" : "assets/[name]-[hash].js"),
            },
          },
        },
      },
    },
    server: {
      host: "0.0.0.0",
      port: 8080,
      strictPort: true,
    },
    preview: {
      host: "127.0.0.1",
      port: 8081,
      strictPort: true,
    },
    resolve: { tsconfigPaths: true },
    plugins: [
      pgliteBootstrapPlugin(),
      // Before tanstackStart so /auth/popup never falls through to the SPA.
      authPopupPlugin(),
      // Dev-only /__app-env, read by scripts/check-auth-invariant.mjs.
      appEnvPlugin(),
      // PWA head + ?install=1 tutorial page; runs before Start/Nitro.
      grokPwaPlugin(),
      tailwindcss(),
      // מזהים קריאים לפעולות שרת (מפרט 05A): file.function.hash6 במקום גיבוב, כדי ש־Vercel Observability יראה איזו פעולה איטית
      tanstackStart({ serverFns: { generateFunctionId: serverFnId } }),
      ...(command === "build" || isPreview
        ? [
            nitro({
              preset: "vercel",
              // Auto-registers server/middleware/* (the PWA install page +
              // manifest + head-tag middleware). Nitro v3 defaults serverDir to
              // false, so removing this silently unwires /?install=1 on deploys.
              serverDir: "./server",
              // reflect-metadata in its own chunk (10.12.2026, attendance live: "tsyringe requires a reflect polyfill"). Bundled into the
              // @simplewebauthn chunk, its body ran only after that chunk's imports, @peculiar/x509 + tsyringe, had already thrown.
              // Alone, loadWebauthn() (modules/attendance/server/passkey.server.ts) runs it before it imports the library
              rolldownConfig: {
                output: {
                  codeSplitting: {
                    groups: [{ name: "_libs/reflect-metadata", test: /node_modules[\\/]reflect-metadata[\\/]/, priority: 100 }],
                  },
                },
              },
              // קריאת הזמנה בעזרת AI לוקחת כ־40 שניות (ועד 90 בהגבלת הזמן שלה). בלי זה Vercel עלול לקטוע באמצע.
              // GOLD-NEST 1.8: בדיקת קובץ סכין בלי סגנון (התאמה מבנית) — 30–110 שניות לסכין (בעלים, 23.10)
              // כותרות אבטחה לכל תשובה, גם לקבצים סטטיים (R5). לא ב־routeRules: Nitro כותב שם כלל בלי continue, ו־Vercel עלול לעצור
              // בו לפני השרת. כאן הכלל ראשון ב־.vercel/output/config.json וממשיך הלאה. נבדק ב־test:build וב־smoke
              // הגופנים לא משתנים (גופן אחר = שם קובץ אחר). בלי זה כל טעינה שאלה עליהם את השרת לפני שהטקסט נצבע בגופן הנכון
              vercel: {
                functions: { maxDuration: 300 },
                config: {
                  routes: [
                    { src: "/(.*)", headers: SECURITY_HEADERS, continue: true },
                    { src: "/fonts/(.*)", headers: { "cache-control": "public, max-age=31536000, immutable" }, continue: true },
                    // המדריך והסרט (45MB, קבצים בשמות קבועים — לכן לא immutable): יום בדפדפן וב־CDN, ועד שבוע של הגשת הישן בזמן רענון
                    { src: "/guide/(.*)", headers: { "cache-control": "public, max-age=86400, stale-while-revalidate=604800" }, continue: true },
                    { src: "/film/(.*)", headers: { "cache-control": "public, max-age=86400, stale-while-revalidate=604800" }, continue: true },
                  ],
                },
              },
            }),
          ]
        : []),
      viteReact(),
      ...(uploadMaps ? await sentrySourceMaps(release) : []),
    ],
  };
});
