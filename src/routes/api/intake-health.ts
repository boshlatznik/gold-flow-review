// בוט הקליטה, קריאה בלבד: GET /api/intake-health — מצב משיכת המייל ובדיקת התור בלי לסגור. הלוגיקה: src/lib/mes/mail/intake-bot.server.ts
import { createFileRoute } from "@tanstack/react-router";
import { handleIntakeHealth } from "@/lib/mes/mail/intake-bot.server";

export const Route = createFileRoute("/api/intake-health")({
  server: {
    handlers: {
      GET: ({ request }) => handleIntakeHealth(request),
      POST: ({ request }) => handleIntakeHealth(request),
      PUT: ({ request }) => handleIntakeHealth(request),
      PATCH: ({ request }) => handleIntakeHealth(request),
      DELETE: ({ request }) => handleIntakeHealth(request),
    },
  },
});
