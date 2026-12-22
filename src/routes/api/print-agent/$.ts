// כתובות סוכן ההדפסה: /api/print-agent/hello · /api/print-agent/jobs · /api/print-agent/result
// הלוגיקה ב־src/lib/mes/print-agent.server.ts
import { createFileRoute } from "@tanstack/react-router";
import { handlePrintAgent } from "@/lib/mes/print-agent.server";

export const Route = createFileRoute("/api/print-agent/$")({
  server: {
    handlers: {
      POST: ({ request, params }) => handlePrintAgent(request, String(params._splat ?? "")),
      GET: ({ request, params }) => handlePrintAgent(request, String(params._splat ?? "")),
    },
  },
});
