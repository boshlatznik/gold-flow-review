// כתובות אפליקציית הנהג: /api/driver/pair · hello · note · sign · points. הלוגיקה ב־src/lib/mes/driver-app.server.ts
import { createFileRoute } from "@tanstack/react-router";
import { handleDriverApp } from "@/lib/mes/driver-app.server";

export const Route = createFileRoute("/api/driver/$")({
  server: {
    handlers: {
      POST: ({ request, params }) => handleDriverApp(request, String(params._splat ?? "")),
      GET: ({ request, params }) => handleDriverApp(request, String(params._splat ?? "")),
    },
  },
});
