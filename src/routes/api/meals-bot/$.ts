// כתובות בוט הוואטסאפ של הארוחות: /api/meals-bot/status · menu · order · month · sent. הלוגיקה ב־src/lib/mes/meals-bot.server.ts
import { createFileRoute } from "@tanstack/react-router";
import { handleMealsBot } from "@/modules/meals/server/bot.server";

export const Route = createFileRoute("/api/meals-bot/$")({
  server: {
    handlers: {
      GET: ({ request, params }) => handleMealsBot(request, String(params._splat ?? "")),
      POST: ({ request, params }) => handleMealsBot(request, String(params._splat ?? "")),
    },
  },
});
