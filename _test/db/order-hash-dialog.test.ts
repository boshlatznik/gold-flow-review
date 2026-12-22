// QA N1 (13.12.2026, live): a double click on "שמירה" in the window "לפני השמירה — מול חשבשבת" opened two orders, 26/00265 and 26/00266,
// with the same customer and PO. The window's save button had no lock. The server half (check + insert in one locked transaction) is
// tested in order-no-check.test.ts.
import assert from "node:assert/strict";
import path from "node:path";
import { after, before, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

let server: { ssrLoadModule: (p: string) => Promise<Record<string, unknown>>; close: () => Promise<void> } | null = null;
let OrderHashDialog: unknown;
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
  OrderHashDialog = (await server.ssrLoadModule("/src/components/order-hash-checks.tsx")).OrderHashDialog;
});
after(async () => {
  await server?.close();
});

test("QA N1: while the save runs, the Hashavshevet window's save button is off (a second click opened a second order)", () => {
  // a long description, already cut: nothing left to decide, so the button is on — until the save runs
  const line = { key: "1", n: 1, description: "x".repeat(120), code: "QA-1", noCode: false, longName: { length: 120, cut: "x".repeat(100) }, price: null, zeroPrice: false, item: "" };
  const saveButton = (busy: boolean) => {
    const html = renderToStaticMarkup(createElement(OrderHashDialog as never, { lines: [line], busy, onSave: () => undefined, onBack: () => undefined }));
    const buttons = html.match(/<button[^>]*>[^<]*<\/button>/g) ?? [];
    assert.equal(buttons.length, 2, "save and back");
    return buttons[0]!;
  };
  assert.doesNotMatch(saveButton(false), / disabled=""/, "ready and not saving: on");
  assert.match(saveButton(true), / disabled=""/, "saving: off");
});

// the owner 16.12.2026 ("נדרשת בחירה מרוכזת וי לכולם"): an order with 20+ zero-price lines meant ticking 20+ boxes one by one.
// The window now has a "for all" control per question type, shown when 2 or more lines ask the same thing.
const zeroLine = (n: number) => ({ key: String(n), n, description: `Dot${n}`, code: `D-${n}`, noCode: false, longName: null, price: null, zeroPrice: true, item: "" });
const missingLine = (n: number) => ({ ...zeroLine(n), zeroPrice: false, item: "missing" });
const render = (lines: unknown[]) => renderToStaticMarkup(createElement(OrderHashDialog as never, { lines, onSave: () => undefined, onBack: () => undefined }));

test("the owner 16.12: 20 zero-price lines get one 'yes, zero price on all lines' box", () => {
  const html = render(Array.from({ length: 20 }, (_, i) => zeroLine(i + 1)));
  assert.match(html, /data-hash-all="zero"/);
  assert.match(html, /\(20\)/, "the count of lines it covers");
});

test("the owner 16.12: several missing items get 'for all' open / mark-missing buttons", () => {
  assert.match(render([missingLine(1), missingLine(2), missingLine(3)]), /data-hash-all="missing"/);
});

test("the owner 16.12: one line of a kind has no 'for all' control", () => {
  assert.doesNotMatch(render([zeroLine(1), missingLine(2)]), /data-hash-all/);
});

test("the owner 16.12: setAll answers every listed key and leaves the rest", async () => {
  const { setAll } = (await server!.ssrLoadModule("/src/lib/mes/rules/order-hash-checks.ts")) as { setAll: <V>(m: Record<string, V>, k: string[], v: V) => Record<string, V> };
  assert.deepEqual(setAll({ a: false, x: true }, ["a", "b"], true), { a: true, x: true, b: true });
  assert.deepEqual(setAll({ a: true, b: true }, ["a", "b"], false), { a: false, b: false });
});
