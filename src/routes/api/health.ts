// בדיקת זמינות לשומר שעל GOLD-SERVER: /api/health — הלוגיקה ב־src/lib/mes/health.server.ts
import { createFileRoute } from "@tanstack/react-router";
import { handleHealth } from "@/lib/mes/health.server";

export const Route = createFileRoute("/api/health")({
  server: {
    handlers: {
      GET: ({ request }) => handleHealth(request),
    },
  },
});
