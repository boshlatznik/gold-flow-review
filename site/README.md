# GOLD FLOW public site (GF-PLAT-003, plan: `docs/platform/public-site/`)

Static he / en marketing pages. Independent of the app: no import from `src/`, no DB, no secret, no cookie, no analytics.
Pages: home, modules (8), GOLD FLOW Server, pricing (no amounts), demo, start, security, FAQ, contact (form), sign-in, account recovery, privacy.
Hidden draft: `/he/terms-draft`, `/en/terms-draft` (terms of use for a lawyer's review; noindex, not in the sitemap or any link until the owner approves).

```
node site/build.mjs            # -> site/dist (SITE_ORIGIN defaults to http://localhost:8099)
node site/serve.mjs 8099       # local preview with the vercel.json URL rules and headers
node --test scripts/public-site.test.mjs
```

Environment (names only; none is a secret): `SITE_ORIGIN` (required with `--release`, https), `APP_URL` (default `https://gold-mes.vercel.app`),
`DEMO_URL` (the separate demo deployment, plan doc 04; unset = the full demo shows "not open yet"), `CP_URL` (onboarding wizard; unset = contact-only).

**Deploy (owner / CTO step, not done here):** a separate Vercel project with Root Directory `site` (its own `vercel.json`), and `SITE_ORIGIN` set to the chosen host.
URLs: `/` chooser, `/he`, `/en` (no trailing slash; Vercel redirects `/he/` to `/he`, so the locale roots are canonical without the slash).

**Demo:** the in-browser demo (`assets/demo.js`) runs fake data in memory only: no network, no storage. The full demo (`DEMO_URL`) is a separate deployment
with its own datastore and is not built here; the entry form posts only to `DEMO_URL/demo/v1/sessions`.

**Contact form:** `contact.js` posts JSON to the same-origin `/api/contact`; `vercel.json` rewrites it to the app's `POST /api/public/contact`
(`src/lib/mes/mail/contact-form.server.ts`), which e-mails the address in the app's `CONTACT_TO_EMAIL` through the existing OUT mailbox and stores nothing
(a log line without details). Honeypot field `website`, validation and a per-source / global rate limit live in `src/lib/mes/rules/mail-contact-form.ts`.
It works only once the site is deployed and `CONTACT_TO_EMAIL` is set on the app project. Deploy steps: `docs/ops/public-site-deploy.md`.
