// כתובות הקליטה האוטומטית לחשבשבת: /api/hash-sync/hello · pending · files · report · error
// הלוגיקה ב־src/lib/mes/hash-sync.server.ts; הסקריפט בשרת חשבשבת: public/hashavshevet/hash-sync.ps1
import { createFileRoute } from "@tanstack/react-router";
import { handleHashSync } from "@/lib/mes/hash-sync.server";

export const Route = createFileRoute("/api/hash-sync/$")({
  server: {
    handlers: {
      POST: ({ request, params }) => handleHashSync(request, String(params._splat ?? "")),
    },
  },
});
