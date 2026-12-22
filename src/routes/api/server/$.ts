// כתובות GOLD FLOW Server: /api/server/pair · token · hello · command-result · event · release/<version>
// הלוגיקה ב־src/lib/mes/gold-server.server.ts (docs/specs/gold-flow-server.md §3)
import { createFileRoute } from "@tanstack/react-router";
import { handleServerApi } from "@/lib/mes/gold-server.server";

export const Route = createFileRoute("/api/server/$")({
  server: {
    handlers: {
      GET: ({ request, params }) => handleServerApi(request, String(params._splat ?? "")),
      POST: ({ request, params }) => handleServerApi(request, String(params._splat ?? "")),
    },
  },
});
