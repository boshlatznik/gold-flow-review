// The one app's endpoints (docs/specs/one-app-bridge.md §5): /api/app/config, /action, /upload. The logic is in src/lib/mes/app-api.server.ts,
// loaded inside the handlers, so none of it (nor the flows it loads) enters the browser's chunk graph
import { createFileRoute } from "@tanstack/react-router";

const handle = async (request: Request, splat: unknown) => (await import("@/lib/mes/app-api.server")).handleAppApi(request, String(splat ?? ""));

export const Route = createFileRoute("/api/app/$")({
  server: {
    handlers: {
      GET: ({ request, params }) => handle(request, params._splat),
      POST: ({ request, params }) => handle(request, params._splat),
    },
  },
});
