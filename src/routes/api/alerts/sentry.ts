// /api/alerts/sentry — ה־webhook של Sentry (the owner 25.11: הניטור בתוך האתר). כבוי עד SENTRY_ALERTS=1; הלוגיקה ב־src/lib/mes/alerts/sentry.server.ts
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/alerts/sentry")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const { handleSentryWebhook } = await import("@/lib/mes/alerts/sentry.server");
        return handleSentryWebhook(request);
      },
    },
  },
});
