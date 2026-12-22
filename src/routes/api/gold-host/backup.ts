// POST /api/gold-host/backup: דיווח מודול הגיבוי של GOLD FLOW Server (docs/specs/gold-flow-server.md §3, §10). הלוגיקה ב־src/lib/mes/gold-server.server.ts
import { createFileRoute } from "@tanstack/react-router";
import { handleGoldHostBackup } from "@/lib/mes/gold-server.server";

export const Route = createFileRoute("/api/gold-host/backup")({
  server: {
    handlers: {
      POST: ({ request }) => handleGoldHostBackup(request),
    },
  },
});
