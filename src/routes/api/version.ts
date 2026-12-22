// /api/version — מזהה הגרסה החיה, קל וללא מטמון. מסך פתוח (components/new-version-reload.tsx) בודק אותו בחזרה לחלון וכל 10 דקות, ומשווה למה שנטען אליו.
// לא נוגע במסד ולא בעוגיות. הלקוח שולח בלי credentials, כדי ש־Skew Protection (עוגיית __vdpl) לא ינעץ אותו לפריסה הישנה.
import { createFileRoute } from "@tanstack/react-router";
import { buildIdFromEnv } from "@/lib/build-id";

export const Route = createFileRoute("/api/version")({
  server: {
    handlers: {
      GET: () =>
        Response.json(
          { id: buildIdFromEnv(process.env) },
          { headers: { "cache-control": "no-store, max-age=0", "cdn-cache-control": "no-store", "vercel-cdn-cache-control": "no-store" } },
        ),
    },
  },
});
