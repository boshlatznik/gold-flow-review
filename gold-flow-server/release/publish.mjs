#!/usr/bin/env node
// Publishes a release made by make.mjs (server-release.yml only): uploads it to the public Vercel Blob prefix server-releases/<version>/
// (never overwriting: a version is published once), then gives the site the signed manifest. The site checks the signature with the
// same public key and only then records the release (POST /api/server/releases). Nothing here trusts the network: a server checks
// the signature and every file's sha256 again before it uses anything.
//   node release/publish.mjs <out>/<version>     BLOB_READ_WRITE_TOKEN, GF_SITE (https://gold-mes.vercel.app)
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";

const dir = process.argv[2];
const site = (process.env.GF_SITE || "https://gold-mes.vercel.app").replace(/\/+$/, "");
if (!dir || !process.env.BLOB_READ_WRITE_TOKEN) {
  console.error("usage: BLOB_READ_WRITE_TOKEN=… node release/publish.mjs <out>/<version>");
  process.exit(2);
}
if (!/^https:\/\//.test(site)) throw new Error("GF_SITE must be https");
const { put } = await import("@vercel/blob");
const manifest = readFileSync(join(dir, "manifest.json"));
const version = JSON.parse(manifest.toString("utf8")).version;
const prefix = `server-releases/${version}/`;
const all = [];
const walk = (d) => {
  for (const n of readdirSync(d).sort()) {
    const f = join(d, n);
    if (statSync(f).isDirectory()) walk(f);
    else all.push(f);
  }
};
walk(dir);
let manifestUrl = null;
// the files first, the manifest last: a manifest is never visible before its files
for (const f of all.sort((a, b) => Number(a.endsWith("manifest.json") || a.endsWith("manifest.sig")) - Number(b.endsWith("manifest.json") || b.endsWith("manifest.sig")))) {
  const path = prefix + relative(dir, f).split(sep).join("/");
  const r = await put(path, readFileSync(f), { access: "public", addRandomSuffix: false, allowOverwrite: false, contentType: f.endsWith(".json") ? "application/json" : "text/plain; charset=utf-8" });
  if (path.endsWith("manifest.json")) manifestUrl = r.url;
  console.log(`uploaded ${path}`);
}
const res = await fetch(`${site}/api/server/releases`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ manifestUrl, manifest: manifest.toString("utf8"), signature: readFileSync(join(dir, "manifest.sig"), "utf8").trim() }),
});
const body = await res.json().catch(() => ({}));
if (!res.ok || !body.ok) {
  console.error(`the site refused the release: HTTP ${res.status} ${JSON.stringify(body)}`);
  process.exit(1);
}
console.log(`release ${version} recorded on the site (${body.created ? "new" : "already there"}): ${manifestUrl}`);
