// Public site (site/): routing, i18n, SEO reciprocity, demo isolation (docs/platform/public-site/08).
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import vm from "node:vm";
import { build, configFrom, pathOf } from "../site/build.mjs";
import { DEMO_DATA, LOCALES, MODULES, PAGE, PAGES, STATUS_OF, TERMS } from "../site/content.mjs";

const ORIGIN = "https://site.example.test";
const mk = (env = {}) => {
  const out = mkdtempSync(join(tmpdir(), "gf-site-"));
  const r = build({ env: { SITE_ORIGIN: ORIGIN, ...env }, out });
  return { out, ...r };
};
const read = (out, rel) => readFileSync(join(out, rel), "utf8");
const fileOf = (L, slug) => (slug ? `${L}/${slug}.html` : `${L}.html`);
const walk = (d) => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const base = mk();

test("routing: every page exists in both locales under the same slug; chooser, 404, robots, sitemap exist", () => {
  for (const pg of PAGES) for (const L of LOCALES) assert.ok(base.files.includes(fileOf(L, pg.slug)), `${L}/${pg.slug}`);
  for (const f of ["index.html", "404.html", "robots.txt", "sitemap.xml"]) assert.ok(base.files.includes(f), f);
  assert.match(read(base.out, "404.html"), /<meta name="robots" content="noindex">/);
  assert.doesNotMatch(read(base.out, "index.html"), /<form|http-equiv="refresh"|navigator\.language/);
});

test("i18n: he and en have the same keys, no empty text, correct lang and dir, one h1", () => {
  const keys = (o) => (o && typeof o === "object" ? Object.keys(o).sort().map((k) => `${k}:${Array.isArray(o[k]) ? o[k].length : typeof o[k] === "object" ? keys(o[k]) : "s"}`) : []);
  assert.deepEqual(keys(PAGE.he), keys(PAGE.en));
  for (const pg of PAGES.filter((p) => !p.module)) assert.deepEqual(keys(PAGE.he[pg.key]), keys(PAGE.en[pg.key]), pg.key);
  for (const k of Object.keys(MODULES)) assert.deepEqual(keys(MODULES[k].he), keys(MODULES[k].en), k);
  for (const pg of PAGES) for (const L of LOCALES) {
    const h = read(base.out, fileOf(L, pg.slug));
    assert.match(h, new RegExp(`<html lang="${L}" dir="${L === "he" ? "rtl" : "ltr"}">`));
    assert.equal((h.match(/<h1[ >]/g) || []).length, 1, `${L}/${pg.slug} h1`);
    assert.doesNotMatch(h, /undefined|\[object|\[(?:price|N\d|A|B|C)\]|UNKNOWN/i, `${L}/${pg.slug} placeholder`);
  }
  assert.match(read(base.out, "he.html"), /[\u0590-\u05ff]/);
  const titles = new Set();
  for (const pg of PAGES) for (const L of LOCALES) {
    const t = read(base.out, fileOf(L, pg.slug)).match(/<title>(.*?)<\/title>/)[1];
    assert.ok(!titles.has(t), `duplicate title ${t}`);
    titles.add(t);
  }
});

test("SEO: self canonical, reciprocal hreflang with x-default, sitemap only public https pages", () => {
  for (const pg of PAGES) {
    const hrefs = {};
    for (const L of LOCALES) {
      const h = read(base.out, fileOf(L, pg.slug));
      assert.ok(h.includes(`<link rel="canonical" href="${ORIGIN}${pathOf(L, pg.slug)}">`), `canonical ${L}/${pg.slug}`);
      hrefs[L] = Object.fromEntries([...h.matchAll(/<link rel="alternate" hreflang="([^"]+)" href="([^"]+)">/g)].map((m) => [m[1], m[2]]));
    }
    for (const L of LOCALES) {
      assert.equal(hrefs[L][L], ORIGIN + pathOf(L, pg.slug));
      assert.equal(hrefs[L]["x-default"], ORIGIN + "/");
    }
    assert.deepEqual(hrefs.he, hrefs.en); // every alternate lists the same set, so each lists the other back
  }
  const sm = read(base.out, "sitemap.xml");
  const locs = [...sm.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.equal(locs.length, PAGES.length * 2 + 1);
  for (const l of locs) {
    assert.ok(l.startsWith(ORIGIN + "/"), l);
    assert.ok(!/[?#]/.test(l), l);
    assert.ok(!/\/(x|api|demo\/v1|login|404)/.test(l.slice(ORIGIN.length)), l);
  }
  assert.match(read(base.out, "robots.txt"), new RegExp(`Sitemap: ${ORIGIN}/sitemap.xml`));
  assert.match(read(base.out, "he.html"), /"@type":"Organization"/);
  assert.match(read(base.out, "he/modules/production.html"), /"@type":"BreadcrumbList"/);
});

test("labels: every function key used has a label; no prices or currency on the site", () => {
  for (const k of Object.keys(MODULES)) assert.ok(STATUS_OF[MODULES[k].status], k);
  for (const f of walk(base.out).filter((f) => f.endsWith(".html"))) {
    const h = readFileSync(f, "utf8");
    assert.doesNotMatch(h, /₪|\$\s?\d|\d\s?(?:ש״ח|NIS|USD|EUR)|"@type":"Offer"/, relative(base.out, f));
  }
});

test("release build refuses a missing or non-https origin", () => {
  assert.throws(() => configFrom({}, { release: true }), /SITE_ORIGIN/);
  assert.throws(() => configFrom({ SITE_ORIGIN: "http://example.com" }, { release: true }), /https/);
  assert.throws(() => configFrom({ SITE_ORIGIN: "https://example.com/x" }), /without a path/);
});

test("demo isolation: the site is independent and the demo cannot reach a server", () => {
  // independent: no import from the app, no env read beyond the four named origins
  const here = new URL("../site/", import.meta.url).pathname;
  for (const f of walk(here).filter((f) => /\.(mjs|js)$/.test(f) && !f.includes("/dist/"))) {
    const src = readFileSync(f, "utf8");
    assert.doesNotMatch(src, /from\s+["'](?:\.\.\/)+(?:src|_test|scripts)\//, f);
    assert.doesNotMatch(src, /process\.env\.(?!SITE_ORIGIN|APP_URL|DEMO_URL|CP_URL)/, f);
  }
  const js = readFileSync(new URL("../site/assets/demo.js", import.meta.url), "utf8");
  assert.doesNotMatch(js, /fetch\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource|localStorage|sessionStorage|indexedDB|document\.cookie|setTimeout|setInterval|innerHTML|eval\(|import\(/);
  const vj = JSON.parse(readFileSync(new URL("../site/vercel.json", import.meta.url), "utf8"));
  const csp = vj.headers[0].headers.find((h) => h.key === "Content-Security-Policy").value;
  assert.match(csp, /connect-src 'self'/); // same-origin only (Lighthouse reads robots.txt through it); demo.js has no network call at all
  assert.match(csp, /default-src 'none'/);
  // fake data only
  for (const w of DEMO_DATA.wos) {
    assert.match(w.id, /^SAMPLE-/);
    for (const L of LOCALES) assert.match(w.customer[L], /Sample|לדוגמה|דוגמה/);
  }
});

test("demo entry: a GET allocates nothing; the POST exists only when DEMO_URL is set and targets exactly it", () => {
  const off = read(base.out, "en/demo.html");
  assert.doesNotMatch(off, /<form[^>]*method="post"/i);
  assert.match(off, /<button class="btn btn-gold" type="button" disabled/);
  const on = mk({ DEMO_URL: "https://demo.example.test" });
  for (const L of LOCALES) {
    const h = read(on.out, `${L}/demo.html`);
    const forms = [...h.matchAll(/<form[^>]*>/g)].map((m) => m[0]);
    assert.deepEqual(forms, [`<form method="post" action="https://demo.example.test/demo/v1/sessions">`]);
    assert.match(h, new RegExp(`name="locale" value="${L}"`));
    assert.match(h, /name="starter" value="production_wo"/);
    assert.doesNotMatch(h, /Set-Cookie|document\.cookie/);
  }
  // nothing else on the whole site posts anywhere
  for (const f of walk(on.out).filter((f) => f.endsWith(".html") && !f.endsWith("demo.html") && !f.endsWith("contact.html"))) {
    assert.doesNotMatch(readFileSync(f, "utf8"), /method="post"/i, f);
  }
});

test("contact form: posts only to the same-origin /api/contact, every field, consent, a hidden honeypot, no mailto, no third party", () => {
  for (const L of LOCALES) {
    const h = read(base.out, `${L}/contact.html`);
    const forms = [...h.matchAll(/<form[^>]*>/g)].map((m) => m[0]);
    assert.equal(forms.length, 1);
    assert.match(forms[0], /method="post" action="\/api\/contact"/);
    for (const n of ["name", "company", "phone", "email", "message", "consent", "website", "lang"]) assert.match(h, new RegExp(`name="${n}"`), n);
    assert.match(h, /<input type="checkbox" name="consent" value="true" required>/);
    assert.match(h, /<div class="hp" aria-hidden="true">[^]*name="website" tabindex="-1" autocomplete="off"/);
    assert.match(h, new RegExp(`name="lang" value="${L}"`));
    const formHtml = h.slice(h.indexOf("<form"), h.indexOf("</form>"));
    assert.doesNotMatch(formHtml, /mailto:|disabled|data-inactive|TODO\(CTO\)|https?:\/\//i);
    assert.doesNotMatch(h, /mailto:|data-inactive|TODO\(CTO\)/i);
    for (const k of ["ok", "invalid", "limit", "fail", "sending"]) assert.match(h, new RegExp(`data-${k}="[^"]+"`), `${L} ${k}`);
    assert.match(h, /<script src="\/assets\/contact\.[0-9a-f]{10}\.js" defer>/);
  }
});

test("contact.js: same-origin fetch only, no storage, cookie or third party; vercel.json rewrites /api/contact to the app and keeps CSP same-origin", () => {
  const js = readFileSync(new URL("../site/assets/contact.js", import.meta.url), "utf8");
  assert.equal([...js.matchAll(/fetch\(("[^"]*")/g)].map((m) => m[1]).join(), '"/api/contact"');
  assert.doesNotMatch(js, /localStorage|sessionStorage|indexedDB|document\.cookie|sendBeacon|XMLHttpRequest|innerHTML|eval\(|https?:\/\//);
  const vj = JSON.parse(readFileSync(new URL("../site/vercel.json", import.meta.url), "utf8"));
  assert.deepEqual(vj.rewrites, [{ source: "/api/contact", destination: "https://gold-mes.vercel.app/api/public/contact" }]);
  const csp = vj.headers[0].headers.find((h) => h.key === "Content-Security-Policy").value;
  assert.match(csp, /connect-src 'self'/);
  assert.match(vj.headers[0].source, /api\//, "API responses are not given the page cache header");
});

test("terms draft: both locales, noindex, marked as a draft, privacy linked, and not in the footer, nav, sitemap or any other page", () => {
  const all = walk(base.out).filter((f) => /\.(html|xml|txt)$/.test(f));
  for (const L of LOCALES) {
    const rel = `${L}/terms-draft.html`;
    assert.ok(base.files.includes(rel), rel);
    const h = read(base.out, rel);
    assert.match(h, /<meta name="robots" content="noindex">/);
    assert.doesNotMatch(h, /hreflang="(?:he|en|x-default)" href=".*terms-draft/, "no hreflang alternates for a draft");
    assert.match(h, L === "he" ? /טיוטה, לבדיקת עו״ד/ : /Draft, for a lawyer's review/);
    assert.match(h, new RegExp(`href="/${L}/privacy"`));
    assert.equal((h.match(/<h1[ >]/g) || []).length, 1);
    assert.match(h, L === "he" ? /דיני מדינת ישראל[^]*תל אביב/ : /laws of the State of Israel[^]*Tel Aviv/);
    assert.match(h, L === "he" ? /אין התחייבות לרמת שירות \(SLA\)/ : /no service level \(SLA\) commitment/i);
  }
  assert.equal(TERMS.he.sections.length, TERMS.en.sections.length);
  for (const f of all) {
    const rel = relative(base.out, f);
    if (rel.endsWith("terms-draft.html")) continue;
    assert.doesNotMatch(readFileSync(f, "utf8"), /terms-draft/, `${rel} must not link or list the draft`);
  }
  const vj = JSON.parse(readFileSync(new URL("../site/vercel.json", import.meta.url), "utf8"));
  assert.ok(vj.headers.some((r) => /terms-draft/.test(r.source) && r.headers.some((h) => h.key === "X-Robots-Tag" && /noindex/.test(h.value))));
});

test("demo core: the starter journey (open, start, record, see the change) and bad input", () => {
  const ctx = {};
  vm.runInNewContext(readFileSync(new URL("../site/assets/demo.js", import.meta.url), "utf8"), ctx);
  const c = ctx.GFDemoCore;
  let s = c.open(c.initial(), "SAMPLE-1001");
  assert.equal(s.status["SAMPLE-1001"], "waiting");
  assert.equal(c.record(s, "10", 5000).error, "invalid"); // not running yet
  s = c.start(s);
  for (const bad of ["", "abc", "-3", "0", "1.5", NaN, 2.5]) assert.equal(c.record(s, bad, 5000).error, "invalid", String(bad));
  let r = c.record(s, "3100", 5000);
  assert.equal(r.error, null);
  assert.equal(r.state.produced["SAMPLE-1001"], 3100);
  assert.equal(r.state.updated, true);
  assert.equal(c.step(r.state), 3);
  assert.equal(s.produced["SAMPLE-1001"], 0); // inputs are not mutated
  r = c.record(r.state, "99999", 5000);
  assert.equal(r.state.produced["SAMPLE-1001"], 5000);
  assert.equal(r.state.status["SAMPLE-1001"], "done");
});

test("home and pricing: the factory CTA goes to the start page in both locales; pricing names the package, no price", () => {
  for (const L of LOCALES) {
    assert.match(read(base.out, fileOf(L, "")), new RegExp(`href="${pathOf(L, "start")}"`), `${L} home factory CTA`);
  }
  for (const L of LOCALES) {
    const html = read(base.out, fileOf(L, "pricing"));
    assert.equal((html.match(/<dt>/g) || []).length >= 3 + 4, true, `${L} pricing lists three packages and the points`);
  }
  assert.match(read(base.out, fileOf("he", "pricing")), /עד 10 משתמשים.*עד 25 משתמשים.*עד 50 משתמשים/s);
  assert.match(read(base.out, fileOf("he", "pricing")), /מעל 50 משתמשים — צרו קשר/);
  assert.match(read(base.out, fileOf("en", "pricing")), /Up to 10 users.*Up to 25 users.*Up to 50 users/s);
  assert.match(read(base.out, fileOf("en", "pricing")), /More than 50 users — contact us/);
  for (const L of LOCALES) assert.doesNotMatch(read(base.out, fileOf(L, "pricing")), /\d[\d,.]*\s*(₪|\$|ILS|USD|NIS)/, `${L} pricing shows no amount`);
});
