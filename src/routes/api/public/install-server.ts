// One command for every Windows (the owner 14.12.2026): `irm <site>/api/public/install-server | iex` in PowerShell as administrator.
// The script picks MSIX or the classic service by itself (src/lib/mes/rules/server-install-script.ts). Public: it holds only the
// release store's download links, which /downloads shows anyway.
import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/api/public/install-server")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const [{ getSql }, { serverDownload }, { installScript }] = await Promise.all([
          import("@/lib/db"),
          import("@/lib/mes/gold-server.server"),
          import("@/lib/mes/rules/server-install-script"),
        ]);
        const dl = await serverDownload(await getSql());
        return new Response(installScript(dl, new URL(request.url).origin), { headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
      },
    },
  },
});
