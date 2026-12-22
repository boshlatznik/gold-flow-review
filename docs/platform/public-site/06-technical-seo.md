# 06 — Technical SEO

Applies to `{SITE}` only. Nothing here changes `{APP}`; the app-side findings are F-1 / F-2 in doc 01.

## 1. Per-page head (every public page, per locale)

```html
<html lang="he" dir="rtl">            <!-- en: lang="en" dir="ltr" -->
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{title, unique per page and locale}</title>
  <meta name="description" content="{description, unique per page and locale}">
  <link rel="canonical" href="https://{SITE}/he/pricing">
  <link rel="alternate" hreflang="he" href="https://{SITE}/he/pricing">
  <link rel="alternate" hreflang="en" href="https://{SITE}/en/pricing">
  <link rel="alternate" hreflang="x-default" href="https://{SITE}/">
  <meta property="og:title" content="…"><meta property="og:locale" content="he_IL">  <!-- en: en_US -->
  <meta property="og:url" content="https://{SITE}/he/pricing">
</head>
```

Rules:

| Item | Rule | Checked by |
|---|---|---|
| Title | unique per page × locale; brand last (`… · GOLD FLOW`) except home; ≤ 60 characters as a target | PS-T13 |
| H1 | exactly one, matching the page's intent (doc 02); same meaning in both locales, not a word-for-word copy | PS-T13 |
| Description | unique, ≤ 160 characters as a target | PS-T13 |
| Canonical | **self-referencing, absolute, HTTPS, the final host**; never points at the other locale | PS-T14 |
| hreflang | each page lists **itself and every alternate**, plus `x-default` → `/`; every alternate lists it back (reciprocal). A page that exists in one locale only lists no hreflang and is not in the other's set | PS-T14 |
| `/` (chooser) | canonical `/`; hreflang `he` → `/he/`, `en` → `/en/`, `x-default` → `/` | PS-T14 |
| Links | every navigation and CTA link is `<a href>` to a crawlable URL; nothing reachable only by script | PS-T15 |
| Status codes | `200` for public pages; `301` for the non-canonical trailing-slash / case form; `404` for unknown; `410` for a deliberately removed page | PS-T15 |
| Images | `alt` per locale; width and height set (no layout shift) | PS-T16 |
| Structured data | `Organization` + `WebSite` on home; `BreadcrumbList` on module pages. **No** `Offer`/`Product` price markup while prices are unapproved; no review or rating markup | PS-T13 |

## 2. Sitemap and robots

- `https://{SITE}/sitemap.xml` lists **only** URLs whose page_key is marked "In sitemap" in doc 02 §3, each with its `xhtml:link` alternates:

```xml
<url>
  <loc>https://{SITE}/he/pricing</loc>
  <xhtml:link rel="alternate" hreflang="he" href="https://{SITE}/he/pricing"/>
  <xhtml:link rel="alternate" hreflang="en" href="https://{SITE}/en/pricing"/>
  <xhtml:link rel="alternate" hreflang="x-default" href="https://{SITE}/"/>
</url>
```

- The sitemap is **generated from the page map**, never hand-edited. The generator refuses any URL that is not on `{SITE}`, that has a query string, or whose page_key is not public (PS-T17).
- `https://{SITE}/robots.txt`:

```
User-agent: *
Allow: /
Sitemap: https://{SITE}/sitemap.xml
```

  There is nothing private on `{SITE}` to disallow. The contact "sent" page and the 404 page use `noindex` (a robots `Disallow` would hide the `noindex` from Google).

## 3. Languages

- `/he/…` and `/en/…` are separate, fully rendered HTML documents. No client-side translation, no content that changes by cookie or IP on the same URL.
- **No automatic redirect** by IP or `Accept-Language` (Google's crawler mostly comes from US addresses without `Accept-Language`, and a redirect would hide `/he/`). `/` offers both languages.
- `translate="no"` is **not** set on public pages (unlike worker screens): visitors in other languages may use browser translation of marketing text.
- Hebrew numbers, dates and currency use `Intl` with `he-IL`; English uses `en-US` (or `en-IL`, UNKNOWN-PS-10, decided with the currency of prices).

## 4. Mobile, speed and keyboard

| Item | Target | Checked by |
|---|---|---|
| Layout at 360 px, RTL and LTR | no horizontal scroll; tap targets ≥ 44 px | PS-T05 (Playwright, `devices["Pixel 7"]`, `devices["iPhone 13"]` on WebKit) |
| Core Web Vitals (field, p75) | LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1 | Search Console CWV report after launch; Lighthouse in CI before |
| Page weight | home ≤ 200 KB transferred before the film (the film loads on demand, poster first) | PS-T16 |
| Fonts | the app's local Heebo files (`public/fonts`), preloaded; no third-party font host | review |
| Keyboard | full journey home → demo POST and home → contact submit by keyboard only; visible focus; skip link | PS-T06 |
| Accessibility | WCAG 2.1 AA as the target (Israeli accessibility rules reference the same level; legal confirmation is part of UNKNOWN-PS-07); axe-core shows 0 serious issues | PS-T06 |

## 5. What must never be indexed

| Surface | Control | Why not robots Disallow |
|---|---|---|
| `{DEMO}` (every URL) | `X-Robots-Tag: noindex, nofollow` on every response; no link from the public site except the POST form and "Continue the demo" | Google must be able to fetch to see `noindex` |
| `{CP}` (wizard, journey) | `X-Robots-Tag: noindex` | same |
| `{APP}` and its token pages | F-1 / F-2 (separate runtime PR) | same |
| Preview and staging deployments of the public site | `X-Robots-Tag: noindex` on every non-production deployment, set by the build from its environment, **plus** HTTP auth or Vercel deployment protection; canonical always points at `{SITE}` production | Vercel's own preview handling is a verification step, not an assumption (UNKNOWN-PS-04) |
| Half-translated stubs | `noindex`, not in the sitemap, not in any hreflang set | — |

## 6. Launch checklist (in order; each line needs its approval first)

1. Production hostname verified and approved (UNKNOWN-PS-01, A-1).
2. Every page published in both locales; all labels and claims approved (A-4); no placeholder left (PS-T19).
3. PS-T13…T19 green on the production build.
4. Search Console property created and verified by the owner's account (doc 07 §1).
5. Sitemap submitted; URL Inspection of home, pricing and demo in both locales (doc 07 §2).
6. F-1 lands on `{APP}` within the same week, so brand searches stop landing on `/login`.
