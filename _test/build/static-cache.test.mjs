// /guide and /film are big static files with fixed names: a day in the browser and the CDN, then a week of stale-while-revalidate
// (audit 2026-12, PR-10). Fonts stay immutable (their names change with the font) and /assets keeps its own rule.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";

const out = process.env.GF_BUILT_OUTPUT ? resolve(process.env.GF_BUILT_OUTPUT) : resolve(".vercel/output");
const have = existsSync(join(out, "config.json"));
const routes = have ? JSON.parse(readFileSync(join(out, "config.json"), "utf8")).routes : [];

/** the cache-control the CDN config gives a path: every `continue` header rule that matches, in order, the last one winning */
function cacheControl(path) {
  let value = null;
  for (const r of routes) {
    if (r.handle) break; // header rules sit before the filesystem phase
    if (r.headers && r.continue && new RegExp(`^${r.src}$`).test(path) && r.headers["cache-control"]) value = r.headers["cache-control"];
  }
  return value;
}

test("a built guide PDF and the film get a day of cache plus a week of stale-while-revalidate, and are not immutable", { skip: !have }, () => {
  for (const path of ["/guide/admin.pdf", "/guide/img/menu.png", "/film/gold-flow-film.mp4"]) {
    const cc = cacheControl(path);
    assert.equal(cc, "public, max-age=86400, stale-while-revalidate=604800", path);
    assert.doesNotMatch(cc, /immutable/);
  }
});

test("the other rules are as they were: fonts immutable, pages get no cache header from these rules", { skip: !have }, () => {
  assert.equal(cacheControl("/fonts/x.woff2"), "public, max-age=31536000, immutable");
  assert.equal(cacheControl("/orders"), null);
});

test("the files the rule is about are in the build", { skip: !have }, () => {
  assert.ok(existsSync(join(out, "static/guide/admin.pdf")), "guide pdf");
  assert.ok(existsSync(join(out, "static/film")), "film folder");
});
