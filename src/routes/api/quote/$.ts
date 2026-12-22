// ה־PDF של הצעה מדף הסוכן לפי הקוד שבקישור ללקוח (וואטסאפ) — בלי כניסה; הלוגיקה ב־src/lib/mes/agent-share.server.ts
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/quote/$")({
  server: {
    handlers: {
      GET: async ({ params }) => (await import("@/lib/mes/agent-share.server")).quotePdfByLink(String(params._splat ?? "")),
    },
  },
});
