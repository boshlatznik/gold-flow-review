// קבצים פרטיים מה־Blob: /api/files/plants/<מפעל>/... — הלוגיקה ב־src/lib/mes/files/serve.server.ts
import { createFileRoute } from "@tanstack/react-router";
import { serveFile } from "@/lib/mes/files/serve.server";

export const Route = createFileRoute("/api/files/$")({
  server: {
    handlers: {
      GET: ({ params }) => serveFile(String(params._splat ?? "")),
    },
  },
});
