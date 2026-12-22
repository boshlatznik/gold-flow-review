/**
 * Renders every document that prints the plant's identity, from the fixed inputs in plant-profile-fixtures.ts.
 * `wrap` puts each element inside whatever context the caller wants (the golden generator: nothing; the test: the plant profile).
 */
import path from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { cocData, deliveryDoc, quoteDoc, signSlip, techSheet } from "./plant-profile-fixtures.ts";

type Mod = Record<string, unknown>;
export type Loader = { ssrLoadModule: (p: string) => Promise<Mod>; close: () => Promise<void> };

export async function viteLoader(): Promise<Loader> {
  const { createServer } = (await import("vite")) as unknown as { createServer: (o: unknown) => Promise<Loader> };
  return createServer({
    root: process.cwd(),
    configFile: false,
    logLevel: "warn",
    resolve: { alias: { "@": path.resolve("src") } },
    server: { middlewareMode: true, hmr: false, ws: false },
    appType: "custom",
    optimizeDeps: { noDiscovery: true, include: [] },
  });
}

/** The documents, by name. Each is rendered on its own */
export async function renderDocs(load: Loader, wrap: (el: ReactElement) => ReactElement = (el) => el): Promise<Record<string, string>> {
  const docs = await load.ssrLoadModule("/src/components/delivery-docs.tsx");
  const packing = await load.ssrLoadModule("/src/components/packing-list.tsx");
  const sign = await load.ssrLoadModule("/src/components/pallet-sign.tsx");
  const quote = await load.ssrLoadModule("/src/components/quote-doc.tsx");
  const coc = await load.ssrLoadModule("/src/components/coc-sheet.tsx");
  const tech = await load.ssrLoadModule("/src/components/tech-sheet.tsx");
  const hash = await load.ssrLoadModule("/src/components/hash-reports.tsx");
  const c = (comp: unknown, props: Record<string, unknown>) => renderToStaticMarkup(wrap(createElement(comp as never, props as never)));
  const he = deliveryDoc();
  const en = { ...he, lang: "en" };
  const out: Record<string, string> = {
    "delivery-he": c(packing.DeliverySheet, { doc: he, mark: "מקור" }),
    "delivery-en": c(packing.DeliverySheet, { doc: en, mark: "העתק" }),
    "sign-he": c(sign.PalletSignPage, { slip: signSlip("he", false), copy: false }),
    "sign-he-ship": c(sign.PalletSignPage, { slip: signSlip("he", true), copy: true }),
    "sign-en": c(sign.PalletSignPage, { slip: signSlip("en", true), copy: false }),
    quote: c(quote.QuoteDocSheet, { doc: quoteDoc() }),
    coc: c(coc.CocSheet, { data: cocData() }),
    tech: c(tech.TechSheetPage, { sheet: techSheet(), printedAt: "01.12.2026 10:30" }),
    "hash-letterhead": c(hash.Letterhead, {}),
    "order-letterhead-he": c(docs.Letterhead, {}),
  };
  const enHead = docs.EnglishLetterhead ?? (await load.ssrLoadModule("/src/routes/_app/order-print.$code.tsx")).EnglishLetterhead;
  out["order-letterhead-en"] = c(enHead, {});
  return out;
}
