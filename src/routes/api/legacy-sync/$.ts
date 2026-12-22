// כתובות סנכרון המערכת הישנה: /api/legacy-sync/hello · /api/legacy-sync/batch · /api/legacy-sync/verify
// הקובץ הזה הוא רק הכתובת. השקע (src/lib/mes/legacy-sync-hook.ts) בודק שמודול המערכת הישנה דולק במפעל של המפתח, ורק אז טוען
// את הלוגיקה מהמודול (src/modules/legacy/server/sync.server.ts)
import { createFileRoute } from "@tanstack/react-router";
import { legacySyncRoute } from "@/lib/mes/legacy-sync-hook";

export const Route = createFileRoute("/api/legacy-sync/$")({
  server: {
    handlers: {
      POST: ({ request, params }) => legacySyncRoute(request, String(params._splat ?? "")),
    },
  },
});
