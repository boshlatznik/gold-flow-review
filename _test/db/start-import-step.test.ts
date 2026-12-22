// /start step 7 (import) opens right after the plant is created, before the signed-in profile is loaded.
// 13.12.2026 (start-shots): KindPanel called useProfile() and threw "profile missing", so the step never rendered.
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

let server: { ssrLoadModule: (p: string) => Promise<Record<string, unknown>>; close: () => Promise<void> } | null = null;
let ImportStep: unknown;
before(async () => {
  const { createServer } = (await import("vite")) as unknown as { createServer: (o: unknown) => Promise<NonNullable<typeof server>> };
  server = await createServer({
    root: process.cwd(),
    configFile: false,
    logLevel: "warn",
    resolve: { alias: { "@": path.resolve("src") } },
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
  ImportStep = (await server.ssrLoadModule("/src/components/setup/import-step.tsx")).ImportStep;
});
after(async () => {
  await server?.close();
});

test("/start step 7: the import step renders with the wizard's plantId and no loaded profile", () => {
  const html = renderToStaticMarkup(createElement(ImportStep as never, { plantId: "p-start-1", lang: "he" }));
  assert.match(html, /data-testid="setup-import"/);
  assert.match(html, /data-testid="import-tab-customers"/);
});
