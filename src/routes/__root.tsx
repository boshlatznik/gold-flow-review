import type { ComponentProps } from "react";
import { createRootRoute, HeadContent, Outlet, Scripts } from "@tanstack/react-router";
import { AuthProvider } from "@/lib/auth/provider";
import { PreviewHostBridge } from "@/components/preview-host-bridge";
import { PlantProvider } from "@/components/mes-ui";
import { NewVersionReload } from "@/components/new-version-reload";
import { SkewNotice } from "@/components/skew-notice";
import { StaleChunkReload } from "@/components/stale-chunk-reload";
import { ASSET_HEAL_SCRIPT } from "@/lib/asset-heal";
import { BackdropClose } from "@/components/backdrop-close";
import { ErrorReporting } from "@/components/error-reporting";
import { SpeedInsights } from "@vercel/speed-insights/react";
import { countsAsVisit } from "@/lib/vitals-filter";
import appCss from "../styles.css?url";

const APP_NAME = "GOLD FLOW · ניהול רצפת ייצור";
const onlyVisits: NonNullable<ComponentProps<typeof SpeedInsights>["beforeSend"]> = (event) => (countsAsVisit(window) ? event : null);

export const Route = createRootRoute({
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      // interactive-widget: כשהמקלדת נפתחת (טאבלט / טלפון) הדף מתכווץ מעליה — חלון באמצע המסך לא נשאר מוסתר מאחוריה
      // (בעלים 26.10: "כשנפתחת מקלדת בטאבלט… המסך נראה חתוך")
      { name: "viewport", content: "width=device-width, initial-scale=1, interactive-widget=resizes-content" },
      { title: APP_NAME },
      { name: "theme-color", content: "#15324a" },
    ],
    links: [
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      // הגופן מקומי (Heebo משתנה — כל המשקלים בשני קבצים), נטען מראש עם הדף: בלי שרת חיצוני ובלי החלפת גופן באמצע
      { rel: "preload", href: "/fonts/heebo-hebrew-wght-normal.woff2", as: "font", type: "font/woff2", crossOrigin: "anonymous" },
      { rel: "preload", href: "/fonts/heebo-latin-wght-normal.woff2", as: "font", type: "font/woff2", crossOrigin: "anonymous" },
      { rel: "stylesheet", href: appCss },
      { rel: "manifest", href: "/__grok/manifest.webmanifest" },
      { rel: "apple-touch-icon", href: "/__grok/icon-180.png" },
    ],
  }),
  component: () => (
    <html lang="he" dir="rtl" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: ASSET_HEAL_SCRIPT }} />
        <HeadContent />
      </head>
      <body>
        <PreviewHostBridge />
        <StaleChunkReload />
        <SkewNotice />
        <NewVersionReload />
        <BackdropClose />
        <AuthProvider>
          <PlantProvider>
            <ErrorReporting />
            <Outlet />
          </PlantProvider>
        </AuthProvider>
        <SpeedInsights beforeSend={onlyVisits} />
        <Scripts />
      </body>
    </html>
  ),
});
