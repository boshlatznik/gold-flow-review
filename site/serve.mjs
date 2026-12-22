#!/usr/bin/env node
// Local preview of site/dist with the same URL rules as site/vercel.json (clean URLs, no trailing slash, 404.html) and its headers.
// node site/serve.mjs [port]   (default 8099). Not used in production.
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "dist");
const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".txt": "text/plain; charset=utf-8", ".xml": "application/xml; charset=utf-8" };
const cfg = JSON.parse(readFileSync(join(HERE, "vercel.json"), "utf8"));

function headersFor(path) {
  const out = {};
  for (const rule of cfg.headers) {
    if (new RegExp(`^${rule.source}$`).test(path)) for (const h of rule.headers) out[h.key] = h.value;
  }
  return out;
}

export function resolveFile(urlPath) {
  const p = normalize(decodeURIComponent(urlPath)).replace(/^(\.\.[/\\])+/, "");
  if (p.endsWith(".html")) return { redirect: p.replace(/\.html$/, "") || "/" };
  if (p.length > 1 && p.endsWith("/")) return { redirect: p.replace(/\/+$/, "") };
  const candidates = [join(ROOT, p), join(ROOT, p + ".html"), join(ROOT, p, "index.html")];
  for (const c of candidates) {
    if (c.startsWith(ROOT) && existsSync(c) && statSync(c).isFile()) return { file: c };
  }
  return { file: null };
}

export function start(port = 8099) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, "http://x");
    const r = resolveFile(url.pathname);
    if (r.redirect) {
      res.writeHead(308, { Location: r.redirect });
      return res.end();
    }
    const headers = headersFor(url.pathname);
    if (!r.file) {
      res.writeHead(404, { ...headers, "Content-Type": TYPES[".html"] });
      return res.end(readFileSync(join(ROOT, "404.html")));
    }
    res.writeHead(200, { ...headers, "Content-Type": TYPES[extname(r.file)] || "application/octet-stream" });
    res.end(readFileSync(r.file));
  });
  return new Promise((ok) => server.listen(port, "127.0.0.1", () => ok(server)));
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const port = Number(process.argv[2] || 8099);
  await start(port);
  console.log(`site preview on http://127.0.0.1:${port}`);
}
