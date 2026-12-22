// כתובות ה־worker של הוואטסאפ לאוטומציית הארוחות: /api/meals-relay/jobs · result · media · file. הלוגיקה ב־src/modules/meals/server/relay.server.ts
import { createFileRoute } from "@tanstack/react-router";
import { handleMealsRelay } from "@/modules/meals/server/relay.server";

export const Route = createFileRoute("/api/meals-relay/$")({
  server: {
    handlers: {
      GET: ({ request, params }) => handleMealsRelay(request, String(params._splat ?? "")),
      POST: ({ request, params }) => handleMealsRelay(request, String(params._splat ?? "")),
    },
  },
});
