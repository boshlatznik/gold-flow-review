// כתובות הבוטים: /api/bot/whoami · day · live · … (בוט הלוגיסטיקה, gfl_) ו־/api/bot/whoami · dies · dies/detail · dies/waiting · dies/ordered (בוט המבלטים, gfd_).
// מפתח gfd_ מגיע לבוט המבלטים בלבד; כל השאר — לבוט הלוגיסטיקה, ש־dies/* אצלו "פעולה לא מוכרת". הלוגיקה: src/lib/mes/logistics-bot.server.ts, src/lib/mes/dies-bot.server.ts
import { createFileRoute } from "@tanstack/react-router";
import { handleDiesBot, diesBotToken } from "@/lib/mes/dies-bot.server";
import { handleLogisticsBot } from "@/lib/mes/logistics-bot.server";

const route = (request: Request, params: { _splat?: unknown }) => {
  const action = String(params._splat ?? "");
  return diesBotToken(request) ? handleDiesBot(request, action) : handleLogisticsBot(request, action);
};

export const Route = createFileRoute("/api/bot/$")({
  server: {
    handlers: {
      GET: ({ request, params }) => route(request, params),
      POST: ({ request, params }) => route(request, params),
    },
  },
});
