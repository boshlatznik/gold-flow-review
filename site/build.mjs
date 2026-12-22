#!/usr/bin/env node
// GOLD FLOW public site generator (docs/platform/public-site, GF-PLAT-003).
// Static HTML per locale, no runtime, no DB, no secret, no import from src/. Run: node site/build.mjs [--release] [--out <dir>]
//
// Environment (names only, none is a secret):
//   SITE_ORIGIN  canonical origin of this site, e.g. https://www.example.com   (required with --release, https only)
//   APP_URL      the factory app, for "Sign in"                                 (default https://gold-mes.vercel.app)
//   DEMO_URL     the separate demo deployment (doc 04). Unset: the full demo is shown as "not open yet"; the in-browser demo still works
//   CP_URL       the onboarding wizard. Unset: "Open a factory" stays contact-only (self-service is Planned)
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_LOCALE, DEMO_DATA, HOW, LABEL_MEANING, LOCALES, MODULES, MODULE_PAGE, PAGE, PAGES, STATUS, STATUS_OF, TERMS, TERMS_SLUG, UI,
} from "./content.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
export const ENV_NAMES = ["SITE_ORIGIN", "APP_URL", "DEMO_URL", "CP_URL"];

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const other = (L) => (L === "he" ? "en" : "he");
const dir = (L) => (L === "he" ? "rtl" : "ltr");

function origin(value, name, { https }) {
  const v = String(value).trim().replace(/\/+$/, "");
  let u;
  try {
    u = new URL(v);
  } catch {
    throw new Error(`${name} is not a URL: ${value}`);
  }
  if (u.pathname !== "/" && u.pathname !== "") throw new Error(`${name} must be an origin without a path`);
  if (u.search || u.hash) throw new Error(`${name} must not carry a query or fragment`);
  const local = u.hostname === "localhost" || u.hostname === "127.0.0.1";
  if (https && u.protocol !== "https:" && !local) throw new Error(`${name} must be https`);
  return u.origin;
}

export function configFrom(env, { release = false } = {}) {
  if (release && !env.SITE_ORIGIN) throw new Error("SITE_ORIGIN is required for a release build (the canonical host is not chosen yet)");
  return {
    site: origin(env.SITE_ORIGIN || "http://localhost:8099", "SITE_ORIGIN", { https: release }),
    app: origin(env.APP_URL || "https://gold-mes.vercel.app", "APP_URL", { https: true }),
    demo: env.DEMO_URL ? origin(env.DEMO_URL, "DEMO_URL", { https: true }) : null,
    cp: env.CP_URL ? origin(env.CP_URL, "CP_URL", { https: true }) : null,
  };
}

export const pathOf = (L, slug) => (slug ? `/${L}/${slug}` : `/${L}`);
const fileOf = (L, slug) => (slug ? `${L}/${slug}.html` : `${L}.html`);
const pageByKey = Object.fromEntries(PAGES.map((p) => [p.key, p]));
const hrefTo = (L, key) => pathOf(L, pageByKey[key].slug);

const LOGO = `<svg viewBox="0 0 32 32" aria-hidden="true" focusable="false"><defs><linearGradient id="gf-gold" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#c39540"/><stop offset=".5" stop-color="#f2d47f"/><stop offset="1" stop-color="#c99b45"/></linearGradient></defs><rect width="32" height="32" rx="6" fill="#041232"/><path d="M15.8 11.4H4.6V20.6H14.2V16.2H9.6" fill="none" stroke="url(#gf-gold)" stroke-width="3.2" stroke-linejoin="round"/><path d="M28 11.4H19.6V22.2M19.6 16.5H26" fill="none" stroke="#fff" stroke-width="3.2" stroke-linejoin="round"/></svg>`;

const chip = (L, statusKey) => {
  const label = STATUS_OF[statusKey];
  if (!label) throw new Error(`function key "${statusKey}" is missing from STATUS_OF`);
  return `<span class="chip chip-${label}">${esc(STATUS[label][L])}</span>`;
};
const chipOf = (L, label) => `<span class="chip chip-${label}">${esc(STATUS[label][L])}</span>`;

function jsonLd(obj) {
  return `<script type="application/ld+json">${JSON.stringify(obj).replace(/</g, "\\u003c")}</script>`;
}

function alternates(cfg, slug) {
  return LOCALES.map((l) => ({ lang: l, href: cfg.site + pathOf(l, slug) }));
}

function head(cfg, { L, slug, title, desc, noindex = false, assets, ld = [] }) {
  const selfUrl = cfg.site + (L ? pathOf(L, slug) : "/");
  const alts = L
    ? [...alternates(cfg, slug), { lang: "x-default", href: cfg.site + "/" }]
    : [{ lang: "he", href: cfg.site + "/he" }, { lang: "en", href: cfg.site + "/en" }, { lang: "x-default", href: cfg.site + "/" }];
  const ogLocale = L === "he" ? "he_IL" : "en_US";
  return [
    `<meta charset="utf-8">`,
    `<meta name="viewport" content="width=device-width, initial-scale=1">`,
    `<title>${esc(title)}</title>`,
    `<meta name="description" content="${esc(desc)}">`,
    noindex ? `<meta name="robots" content="noindex">` : "",
    `<meta name="theme-color" content="#14233a">`,
    `<link rel="canonical" href="${esc(selfUrl)}">`,
    noindex ? "" : alts.map((a) => `<link rel="alternate" hreflang="${a.lang}" href="${esc(a.href)}">`).join("\n"),
    `<meta property="og:site_name" content="GOLD FLOW">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:title" content="${esc(title)}">`,
    `<meta property="og:description" content="${esc(desc)}">`,
    `<meta property="og:url" content="${esc(selfUrl)}">`,
    L ? `<meta property="og:locale" content="${ogLocale}">` : "",
    `<meta name="twitter:card" content="summary">`,
    `<link rel="icon" href="/favicon.svg" type="image/svg+xml">`,
    `<link rel="preload" href="/fonts/heebo-hebrew-wght-normal.woff2" as="font" type="font/woff2" crossorigin>`,
    `<link rel="preload" href="/fonts/heebo-latin-wght-normal.woff2" as="font" type="font/woff2" crossorigin>`,
    `<link rel="stylesheet" href="/assets/${assets.css}">`,
    ...ld.map(jsonLd),
  ].filter(Boolean).join("\n");
}

function header(cfg, L, key, slug) {
  const u = UI[L];
  const links = [
    ["modules", hrefTo(L, "modules"), ["modules"].concat(Object.values(MODULE_PAGE))],
    ["server", hrefTo(L, "server"), ["server"]],
    ["pricing", hrefTo(L, "pricing"), ["pricing"]],
    ["security", hrefTo(L, "security"), ["security"]],
    ["faq", hrefTo(L, "faq"), ["faq"]],
    ["contact", hrefTo(L, "contact"), ["contact"]],
  ].map(([k, href, keys]) => `<a href="${href}"${keys.includes(key) ? ' aria-current="page"' : ""}>${esc(u.nav[k])}</a>`);
  const lang = `<a class="lang" href="${pathOf(other(L), slug)}" hreflang="${other(L)}" lang="${other(L)}">${esc(u.langName)}</a>`;
  const signIn = `<a href="${hrefTo(L, "sign_in")}">${esc(u.signIn)}</a>`;
  return `<header class="site-header"><div class="wrap">
<a class="brand" href="${pathOf(L, "")}" aria-label="GOLD FLOW">${LOGO}<span>GOLD FLOW</span></a>
<nav class="nav-links" aria-label="${esc(u.menu)}">${links.join("")}${signIn}${lang}</nav>
<a class="btn btn-gold btn-sm head-cta" href="${hrefTo(L, "demo")}">${esc(u.startDemo)}</a>
<details class="menu"><summary>${esc(u.menu)}</summary><div class="menu-panel">${links.join("")}${signIn}${lang}</div></details>
</div></header>`;
}

function footer(cfg, L, slug) {
  const u = UI[L];
  const links = [
    ["modules", hrefTo(L, "modules"), u.nav.modules],
    ["server", hrefTo(L, "server"), u.nav.server],
    ["pricing", hrefTo(L, "pricing"), u.nav.pricing],
    ["security", hrefTo(L, "security"), u.nav.security],
    ["faq", hrefTo(L, "faq"), u.nav.faq],
    ["privacy", hrefTo(L, "privacy"), u.footer.privacy],
    ["contact", hrefTo(L, "contact"), u.nav.contact],
  ].map(([, href, label]) => `<a href="${href}">${esc(label)}</a>`);
  links.push(`<a href="${pathOf(other(L), slug)}" hreflang="${other(L)}" lang="${other(L)}">${esc(u.langName)}</a>`);
  return `<footer class="site-footer"><div class="wrap"><nav class="foot-links" aria-label="GOLD FLOW">${links.join("")}</nav><p>${esc(u.footer.note)}</p></div></footer>`;
}

function document_(cfg, assets, { L, key, slug, title, desc, body, noindex, ld, scripts = [] }) {
  return `<!doctype html>
<html lang="${L}" dir="${dir(L)}">
<head>
${head(cfg, { L, slug, title, desc, noindex, assets, ld })}
</head>
<body>
<a class="skip" href="#main">${esc(UI[L].skip)}</a>
${header(cfg, L, key, slug)}
<main id="main">
${body}
</main>
${footer(cfg, L, slug)}
${scripts.join("\n")}
</body>
</html>
`;
}

const demoLink = (L, cls = "btn btn-gold") => `<a class="${cls}" href="${hrefTo(L, "demo")}">${esc(UI[L].startDemo)}</a>`;
const factoryLink = (L, cls = "btn btn-ghost") => `<a class="${cls}" href="${hrefTo(L, "start")}">${esc(UI[L].openFactory)}</a>`;
const contactLink = (L, text, cls = "btn btn-gold") => `<a class="${cls}" href="${hrefTo(L, "contact")}">${esc(text)}</a>`;

function pageHead(L, { h1, lead, crumbs, chipHtml }) {
  const nav = crumbs
    ? `<nav class="crumbs" aria-label="breadcrumb"><ol>${crumbs.map(([t, h], i) => `<li>${h && i < crumbs.length - 1 ? `<a href="${h}">${esc(t)}</a>` : `<span${i === crumbs.length - 1 ? ' aria-current="page"' : ""}>${esc(t)}</span>`}</li>`).join("")}</ol></nav>`
    : "";
  return `<div class="page-head"><div class="wrap">${nav}${chipHtml ? `<p>${chipHtml}</p>` : ""}<h1>${esc(h1)}</h1>${lead ? `<p class="lead">${esc(lead)}</p>` : ""}</div></div>`;
}

const sect = (inner, cls = "") => `<section${cls ? ` class="${cls}"` : ""}><div class="wrap">${inner}</div></section>`;

function ctaBand(L, text, buttons) {
  return `<section class="cta-band"><div class="wrap"><h2>${esc(text)}</h2><div class="row">${buttons}</div></div></section>`;
}

// ------------------------------------------------------------------ pages
function renderers(cfg, assets) {
  const R = {};

  R.home = (L) => {
    const p = PAGE[L].home, u = UI[L];
    const how = HOW[L].map(([a, b]) => `<li><strong>${esc(a)}</strong><span>${esc(b)}</span></li>`).join("");
    const cards = Object.keys(MODULES).map((k) => moduleCard(L, k)).join("");
    const mock = `<div class="mock" role="img" aria-label="${esc(p.mockLabel)}">
<div class="top"><span class="wo">SAMPLE-1001</span><span class="chip chip-available">${esc(PAGE[L].demo.ui.running)}</span></div>
<p class="who">${esc(DEMO_DATA.wos[0].customer[L])} · ${esc(DEMO_DATA.wos[0].station[L])}</p>
<div class="bar"><i></i></div>
<div class="nums"><span>3,100</span><span>5,000</span></div>
<div class="tag"><span class="qr"></span><span>${L === "he" ? "שלט משטח 7" : "Pallet tag 7"}</span></div></div>`;
    const body = `<div class="hero"><div class="wrap"><div>
<h1>${esc(p.h1)}</h1><p class="lead">${esc(p.lead)}</p>
<div class="row">${demoLink(L)}${factoryLink(L)}</div><p class="note">${esc(p.demoNote)}</p></div>${mock}</div></div>
${sect(`<h2>${esc(p.how)}</h2><ol class="steps">${how}</ol>`)}
${sect(`<div class="sect-head"><h2>${esc(p.modules)}</h2><a href="${hrefTo(L, "modules")}">${esc(u.allModules)} →</a></div><div class="grid">${cards}</div>`, "band")}
${sect(`<div class="grid"><div class="card"><h3>${esc(p.planBand)}</h3><p>${esc(p.planText)}</p><p><a href="${hrefTo(L, "pricing")}">${esc(u.toPricing)} →</a> · <a href="${hrefTo(L, "security")}">${esc(u.toSecurity)} →</a></p></div>
<div class="card"><h3>${esc(p.serverBand)} ${chip(L, "server")}</h3><p>${esc(p.serverText)}</p><p><a href="${hrefTo(L, "server")}">${esc(p.serverLink)} →</a></p></div>
<div class="card"><h3>${L === "he" ? "שפות" : "Languages"}</h3><p>${esc(p.langNote)}</p></div></div>`)}
${ctaBand(L, p.h1.split(",")[0], `${demoLink(L)}${factoryLink(L)}${contactLink(L, u.nav.contact, "btn btn-ghost")}`)}`;
    const ld = [{
      "@context": "https://schema.org",
      "@graph": [
        { "@type": "Organization", "@id": `${cfg.site}/#org`, name: "GOLD FLOW", url: cfg.site + "/" },
        { "@type": "WebSite", "@id": `${cfg.site}/#site`, url: cfg.site + "/", name: "GOLD FLOW", inLanguage: L, publisher: { "@id": `${cfg.site}/#org` } },
      ],
    }];
    return { body, ld };
  };

  function moduleCard(L, k) {
    const m = MODULES[k][L];
    return `<a class="card" href="${hrefTo(L, MODULE_PAGE[k])}"><h3><span>${esc(m.name)}</span>${chip(L, MODULES[k].status)}</h3><p>${esc(m.card)}</p></a>`;
  }

  R.modules = (L) => {
    const p = PAGE[L].modules, u = UI[L];
    const cards = Object.keys(MODULES).map((k) => moduleCard(L, k)).join("") +
      `<a class="card" href="${hrefTo(L, "server")}"><h3><span>GOLD FLOW Server</span>${chip(L, "server")}</h3><p>${esc(PAGE[L].home.serverText)}</p></a>`;
    const defs = LABEL_MEANING[L].map(([k, t]) => `<div><dt>${chipOf(L, k)}</dt><dd>${esc(t)}</dd></div>`).join("");
    const body = `${pageHead(L, { h1: p.h1, lead: p.lead, crumbs: [[u.breadcrumbHome, pathOf(L, "")], [u.breadcrumbModules, null]] })}
${sect(`<div class="grid">${cards}</div>`)}
${sect(`<h2>${esc(u.labelsTitle)}</h2><dl class="defs">${defs}</dl>`, "band")}
${ctaBand(L, p.h1, `${demoLink(L)}`)}`;
    return { body, ld: [] };
  };

  for (const pg of PAGES.filter((x) => x.module)) {
    R[pg.key] = (L) => {
      const k = pg.module;
      const m = MODULES[k][L], u = UI[L];
      const items = m.bullets.map(([t, fk]) => `<li><span>${esc(t)}</span>${chip(L, fk)}</li>`).join("");
      const works = m.works.map((w) => `<a class="card" href="${hrefTo(L, MODULE_PAGE[w])}"><h3><span>${esc(MODULES[w][L].name)}</span>${chip(L, MODULES[w].status)}</h3></a>`).join("");
      const body = `${pageHead(L, { h1: m.h1, lead: m.desc, chipHtml: chip(L, MODULES[k].status), crumbs: [[u.breadcrumbHome, pathOf(L, "")], [u.breadcrumbModules, hrefTo(L, "modules")], [m.name, null]] })}
${sect(`<div class="prose"><h2>${L === "he" ? "מה זה עושה" : "What it does"}</h2><ul class="ticks">${items}</ul>
<p class="meta"><strong>${L === "he" ? "למי זה מתאים" : "Who it is for"}:</strong> ${esc(m.who)}</p></div>`)}
${sect(`<h2>${L === "he" ? "עובד טוב עם" : "Works well with"}</h2><div class="grid">${works}</div>`, "band")}
${ctaBand(L, u.tryDemoModule, `${demoLink(L)}${factoryLink(L)}`)}`;
      const ld = [{
        "@context": "https://schema.org", "@type": "BreadcrumbList",
        itemListElement: [
          { "@type": "ListItem", position: 1, name: u.breadcrumbHome, item: cfg.site + pathOf(L, "") },
          { "@type": "ListItem", position: 2, name: u.breadcrumbModules, item: cfg.site + hrefTo(L, "modules") },
          { "@type": "ListItem", position: 3, name: m.name, item: cfg.site + hrefTo(L, pg.key) },
        ],
      }];
      return { body, ld, title: `${m.title} · GOLD FLOW`, desc: m.desc };
    };
  }

  R.server = (L) => {
    const p = PAGE[L].server;
    const body = `${pageHead(L, { h1: p.h1, lead: p.lead, chipHtml: chip(L, "server") })}
${sect(`<div class="prose"><div class="callout">${esc(p.statusNote)}</div>
<h2>${esc(p.doTitle)}</h2><ul class="plain">${p.does.map((d) => `<li>${esc(d)}</li>`).join("")}</ul>
<h2>${esc(p.trustTitle)}</h2><ul class="plain">${p.trust.map((d) => `<li>${esc(d)}</li>`).join("")}</ul></div>`)}
${ctaBand(L, p.cta, contactLink(L, UI[L].nav.contact))}`;
    return { body, ld: [] };
  };

  R.pricing = (L) => {
    const p = PAGE[L].pricing;
    const defs = p.points.map(([a, b]) => `<div><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join("");
    const packs = p.packages.map(([a, b]) => `<div><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join("");
    const body = `${pageHead(L, { h1: p.h1, lead: p.lead })}
${sect(`<dl class="defs">${packs}</dl><p>${esc(p.over)}</p><dl class="defs">${defs}</dl><div class="callout plain">${esc(p.note)}</div>`)}
${ctaBand(L, p.cta, `${contactLink(L, p.cta)}${demoLink(L, "btn btn-ghost")}`)}`;
    return { body, ld: [] };
  };

  R.demo = (L) => {
    const p = PAGE[L].demo, u = UI[L];
    const steps = p.steps.map((s) => `<li><strong>${esc(s)}</strong></li>`).join("");
    const payload = JSON.stringify({
      lang: L,
      ui: p.ui,
      wos: DEMO_DATA.wos.map((w) => ({ id: w.id, customer: w.customer[L], item: w.item[L], station: w.station[L], ordered: w.ordered })),
    }).replace(/</g, "\\u003c");
    const full = cfg.demo
      ? `<form method="post" action="${esc(cfg.demo)}/demo/v1/sessions"><input type="hidden" name="locale" value="${L}"><input type="hidden" name="starter" value="production_wo"><button class="btn btn-gold" type="submit">${esc(p.fullStart)}</button></form>
<p><a href="${esc(cfg.demo)}/">${esc(p.resume)}</a></p>`
      : `<p><button class="btn btn-gold" type="button" disabled aria-disabled="true">${esc(p.fullStart)}</button></p><p class="meta">${esc(p.fullSoon)}</p>`;
    const body = `${pageHead(L, { h1: p.h1, lead: p.lead })}
${sect(`<ol class="steps">${steps}</ol><div class="callout">${esc(p.safety)}</div>`)}
${sect(`<h2>${esc(p.sandboxTitle)}</h2><p class="meta">${esc(p.sandboxNote)}</p>
<div id="demo" class="sandbox"></div><p id="demo-noscript" class="meta">${esc(p.noscript)}</p>
<script type="application/json" id="demo-data">${payload}</script>`, "band")}
${sect(`<div class="prose"><h2>${esc(p.fullTitle)}</h2><p>${esc(p.fullText)}</p>${full}
<p class="meta">${esc(p.skipDemo)} <a href="${hrefTo(L, "start")}">${esc(u.openFactory)}</a></p></div>`)}`;
    return { body, ld: [], scripts: [`<script src="/assets/${assets.js}" defer></script>`] };
  };

  R.start = (L) => {
    const p = PAGE[L].start;
    const cta = cfg.cp
      ? `<a class="btn btn-gold" href="${esc(cfg.cp)}/onboarding?locale=${L}&amp;starter=production_wo">${esc(p.go)}</a>`
      : contactLink(L, p.cta);
    const body = `${pageHead(L, { h1: p.h1, lead: p.lead, chipHtml: cfg.cp ? "" : `${esc(p.planned)} ${chip(L, "self_service_factory")}` })}
${sect(`<div class="prose"><div class="row">${cta}</div><p class="meta">${esc(p.demoFirst)} <a href="${hrefTo(L, "demo")}">${esc(UI[L].startDemo)}</a></p></div>`)}`;
    return { body, ld: [] };
  };

  R.security = (L) => {
    const p = PAGE[L].security;
    const items = p.bullets.map(([t, fk]) => `<li><span>${esc(t)}</span>${STATUS_OF[fk] === "planned" ? chip(L, fk) : ""}</li>`).join("");
    const body = `${pageHead(L, { h1: p.h1 })}
${sect(`<div class="prose"><ul class="ticks">${items}</ul><div class="callout plain">${esc(p.note)}</div>
<p><a href="${hrefTo(L, "privacy")}">${esc(UI[L].footer.privacy)}</a> · <a href="${hrefTo(L, "contact")}">${esc(p.ask)}</a></p></div>`)}`;
    return { body, ld: [] };
  };

  R.faq = (L) => {
    const p = PAGE[L].faq;
    const items = p.items.map(([q, a]) => `<details class="faq"><summary>${esc(q)}</summary><p>${esc(a)}</p></details>`).join("");
    const body = `${pageHead(L, { h1: p.h1 })}${sect(`<div class="prose">${items}</div>`)}`;
    const ld = [{
      "@context": "https://schema.org", "@type": "FAQPage",
      mainEntity: p.items.map(([q, a]) => ({ "@type": "Question", name: q, acceptedAnswer: { "@type": "Answer", text: a } })),
    }];
    return { body, ld };
  };

  R.contact = (L) => {
    const p = PAGE[L].contact;
    // The form posts to /api/contact, which site/vercel.json rewrites to the app (POST /api/public/contact). The app e-mails the
    // owner (CONTACT_TO_EMAIL) and stores nothing. Without JS the browser posts the form itself; with JS contact.js shows the result in place.
    const msg = { ok: p.ok, invalid: p.invalid, limit: p.limit, fail: p.fail, sending: p.sending };
    const attrs = Object.entries(msg).map(([k, v]) => `data-${k}="${esc(v)}"`).join(" ");
    const body = `${pageHead(L, { h1: p.h1, lead: p.lead })}
${sect(`<div class="prose"><form class="form" id="contact-form" method="post" action="/api/contact" novalidate ${attrs}>
<input type="hidden" name="lang" value="${L}">
<label>${esc(p.name)}<input type="text" name="name" autocomplete="name" required maxlength="120"></label>
<label>${esc(p.company)}<input type="text" name="company" autocomplete="organization" maxlength="160"></label>
<label>${esc(p.phone)}<input type="tel" name="phone" autocomplete="tel" maxlength="40"></label>
<label>${esc(p.email)}<input type="email" name="email" autocomplete="email" required maxlength="254"></label>
<label>${esc(p.message)}<textarea name="message" required maxlength="4000"></textarea></label>
<label class="check"><input type="checkbox" name="consent" value="true" required><span>${esc(p.consent)}</span></label>
<div class="hp" aria-hidden="true"><label>Website<input type="text" name="website" tabindex="-1" autocomplete="off"></label></div>
<p class="meta">${esc(p.privacyUse)} <a href="${hrefTo(L, "privacy")}">${esc(UI[L].footer.privacy)}</a></p>
<button class="btn btn-gold" type="submit">${esc(p.send)}</button>
<p class="form-status" id="contact-status" role="status" aria-live="polite" hidden></p>
</form></div>`)}`;
    return { body, ld: [], scripts: [`<script src="/assets/${assets.contact}" defer></script>`] };
  };

  R.sign_in = (L) => {
    const p = PAGE[L].sign_in;
    const body = `${pageHead(L, { h1: p.h1 })}
${sect(`<div class="prose"><p><a class="btn btn-gold" href="${esc(cfg.app)}/login" rel="noopener">${esc(p.go)}</a></p><p>${esc(p.workers)}</p>
<p class="meta">${esc(p.forgot)} <a href="${hrefTo(L, "account_recovery")}">${esc(p.recover)}</a>${cfg.demo ? ` · ${esc(p.demo)} <a href="${esc(cfg.demo)}/">${esc(PAGE[L].demo.resumeLink)}</a>` : ""}</p></div>`)}`;
    return { body, ld: [] };
  };

  R.account_recovery = (L) => {
    const p = PAGE[L].account_recovery;
    const body = `${pageHead(L, { h1: p.h1 })}
${sect(`<div class="prose"><p>${esc(p.managers)}</p><p><a class="btn btn-gold" href="${esc(cfg.app)}/login" rel="noopener">${esc(p.go)}</a></p><p>${esc(p.workers)}</p>
<p>${esc(p.noMail)} <a href="${hrefTo(L, "contact")}">${esc(UI[L].nav.contact)}</a></p></div>`)}`;
    return { body, ld: [] };
  };

  R.privacy = (L) => {
    const p = PAGE[L].privacy;
    const body = `${pageHead(L, { h1: p.h1 })}${sect(`<div class="prose"><ul class="plain">${p.body.map((t) => `<li>${esc(t)}</li>`).join("")}</ul></div>`)}`;
    return { body, ld: [] };
  };

  return R;
}

// ------------------------------------------------------------------ build
export function sitemapXml(cfg) {
  const entry = (loc, alts) => `<url><loc>${esc(loc)}</loc>${alts.map((a) => `<xhtml:link rel="alternate" hreflang="${a.lang}" href="${esc(a.href)}"/>`).join("")}</url>`;
  const rows = [entry(cfg.site + "/", [{ lang: "he", href: cfg.site + "/he" }, { lang: "en", href: cfg.site + "/en" }, { lang: "x-default", href: cfg.site + "/" }])];
  for (const pg of PAGES) {
    const alts = [...alternates(cfg, pg.slug), { lang: "x-default", href: cfg.site + "/" }];
    for (const L of LOCALES) rows.push(entry(cfg.site + pathOf(L, pg.slug), alts));
  }
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${rows.join("\n")}\n</urlset>\n`;
}

const robotsTxt = (cfg) => `User-agent: *\nAllow: /\n\nSitemap: ${cfg.site}/sitemap.xml\n`;

const hash = (buf) => createHash("sha256").update(buf).digest("hex").slice(0, 10);

export function build({ env = process.env, out = join(HERE, "dist"), release = false } = {}) {
  const cfg = configFrom(env, { release });
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  const css = readFileSync(join(HERE, "assets/site.css"));
  const js = readFileSync(join(HERE, "assets/demo.js"));
  const contactJs = readFileSync(join(HERE, "assets/contact.js"));
  const assets = { css: `site.${hash(css)}.css`, js: `demo.${hash(js)}.js`, contact: `contact.${hash(contactJs)}.js` };
  mkdirSync(join(out, "assets"), { recursive: true });
  writeFileSync(join(out, "assets", assets.css), css);
  writeFileSync(join(out, "assets", assets.js), js);
  writeFileSync(join(out, "assets", assets.contact), contactJs);
  cpSync(join(HERE, "fonts"), join(out, "fonts"), { recursive: true });
  cpSync(join(HERE, "assets/favicon.svg"), join(out, "favicon.svg"));

  const R = renderers(cfg, assets);
  const written = [];
  const write = (rel, text) => {
    const file = join(out, rel);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    written.push(rel);
  };

  for (const pg of PAGES) {
    if (!R[pg.key]) throw new Error(`no renderer for page key ${pg.key}`);
    for (const L of LOCALES) {
      const r = R[pg.key](L);
      const t = PAGE[L][pg.key];
      const title = r.title || (t && t.title);
      const desc = r.desc || (t && t.desc);
      if (!title || !desc) throw new Error(`page ${pg.key}/${L} has no title or description`);
      write(fileOf(L, pg.slug), document_(cfg, assets, { L, key: pg.key, slug: pg.slug, title, desc, body: r.body, ld: r.ld, scripts: r.scripts }));
    }
  }

  // terms-of-use DRAFT: noindex, no hreflang, not in the sitemap or any link (the owner approves before it is linked)
  for (const L of LOCALES) {
    const t = TERMS[L];
    const body = `${pageHead(L, { h1: t.h1 })}
${sect(`<div class="prose"><div class="callout" role="note"><strong>${esc(t.banner)}</strong></div>
${t.sections.map(([h, ps]) => `<h2>${esc(h)}</h2>${ps.map((x) => `<p>${esc(x)}</p>`).join("")}`).join("\n")}
<p><a href="${hrefTo(L, "privacy")}">${esc(t.privacy)}</a></p></div>`)}`;
    write(fileOf(L, TERMS_SLUG), document_(cfg, assets, { L, key: "terms_draft", slug: TERMS_SLUG, title: t.title, desc: t.desc, body, noindex: true, ld: [] }));
  }

  // "/" chooser: no redirect, no cookie, no detection (an anonymous GET allocates nothing)
  const chooser = `<!doctype html>
<html lang="en" dir="ltr">
<head>
${head(cfg, { L: null, slug: "", title: "GOLD FLOW", desc: "GOLD FLOW · מערכת ניהול ייצור למפעלי דפוס ואריזה · Shop-floor management for print & packaging plants", assets })}
</head>
<body><main class="chooser" id="main"><div>
<div class="brand">${LOGO}<span>GOLD FLOW</span></div>
<h1><span lang="he" dir="rtl">מערכת ניהול ייצור למפעלי דפוס ואריזה</span><br><span lang="en" dir="ltr">Shop-floor management for print &amp; packaging</span></h1>
<div class="row"><a class="btn btn-gold" href="/he" hreflang="he" lang="he" dir="rtl">עברית</a><a class="btn btn-ghost" href="/en" hreflang="en" lang="en">English</a></div>
</div></main></body>
</html>
`;
  write("index.html", chooser);

  const nf = UI;
  write("404.html", `<!doctype html>
<html lang="en" dir="ltr">
<head>
${head(cfg, { L: null, slug: "", title: "404 · GOLD FLOW", desc: "Page not found · העמוד לא נמצא", noindex: true, assets }).replace(/<link rel="canonical"[^>]*>\n?/, "")}
</head>
<body><main class="chooser" id="main"><div>
<div class="brand">${LOGO}<span>GOLD FLOW</span></div>
<h1><span lang="he" dir="rtl">${esc(nf.he.notFoundTitle)}</span><br><span lang="en" dir="ltr">${esc(nf.en.notFoundTitle)}</span></h1>
<p><span lang="he" dir="rtl">${esc(nf.he.notFoundText)}</span> · <span lang="en" dir="ltr">${esc(nf.en.notFoundText)}</span></p>
<div class="row"><a class="btn btn-gold" href="/he" hreflang="he" lang="he" dir="rtl">${esc(nf.he.notFoundLinks[0])}</a><a class="btn btn-ghost" href="/en" hreflang="en" lang="en">${esc(nf.en.notFoundLinks[1])}</a></div>
</div></main></body>
</html>
`);

  write("robots.txt", robotsTxt(cfg));
  write("sitemap.xml", sitemapXml(cfg));
  return { cfg, out, assets, files: written };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const outIdx = args.indexOf("--out");
  const res = build({ release: args.includes("--release"), out: outIdx >= 0 ? resolve(args[outIdx + 1]) : join(HERE, "dist") });
  console.log(`site built: ${res.files.length} files -> ${res.out} (origin ${res.cfg.site}, demo ${res.cfg.demo ? "on" : "off"}, onboarding ${res.cfg.cp ? "on" : "off"})`);
}
