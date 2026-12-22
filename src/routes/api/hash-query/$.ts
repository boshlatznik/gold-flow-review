// דוחות חשבשבת — הכתובות של הסוכן ב־MAIN_SERVER: /api/hash-query/next · answer
// הלוגיקה ב־src/lib/mes/hash-query.server.ts; הסקריפט בשרת חשבשבת: public/hashavshevet/hash-query.ps1
import { createFileRoute } from "@tanstack/react-router";
import { handleHashQuery } from "@/lib/mes/hash-query.server";
import { relayHooks } from "@/lib/mes/hash-query-hooks.server";

export const Route = createFileRoute("/api/hash-query/$")({
  server: {
    handlers: {
      POST: ({ request, params }) => handleHashQuery(request, String(params._splat ?? ""), relayHooks),
    },
  },
});
