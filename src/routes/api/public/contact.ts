// טופס יצירת הקשר של האתר הציבורי (site/): POST /api/public/contact. הלוגיקה: src/lib/mes/mail/contact-form.server.ts
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/contact")({
  server: {
    handlers: {
      POST: async ({ request }) => (await import("@/lib/mes/mail/contact-form.server")).handleContactRequest(request),
    },
  },
});
