# 05 — Funnel events: consent-aware, deduplicated, allowlisted

**Design only.** No analytics account, tag, pixel or production tracking is created. Turning any of this on is **production tracking** and needs Codex's approval (A-3). The tool is not chosen (UNKNOWN-PS-06).

## 1. The funnel

```mermaid
flowchart LR
  S["Google search (Search Console, aggregated)"] --> L["Landing page view"]
  L --> D1["demo_start_clicked"] --> D2["demo_started"] --> D3["demo_first_action"]
  L --> F0["factory_start_clicked (direct)"]
  D3 --> F1["onboarding_handoff (from demo)"]
  F0 --> W["onboarding_started (wizard first load, #160 doc 22)"]
  F1 --> W --> R["plant_active"] --> A["first_action_confirmed (read-back)"]
  A --> P["package_purchased (future, after payment provider)"]
  L --> C["contact_submitted"]
```

The join between stages is **aggregate only**: counts per day × locale × page_key × cta_key × starter. No visitor-level path is reconstructed across hosts.

## 2. Consent tiers

| Tier | When | What is recorded | Storage on the device |
|---|---|---|---|
| **0: no consent needed (proposal)** | always | server-side counters of server events (`demo_started`, `demo_first_action`, `demo_expired`, `onboarding_started`, `plant_active`, `first_action_confirmed`, `contact_submitted`) and request counts per page_key, with **no identifier of any kind** | none |
| **1: analytics consent** | only after "Accept" in the banner | client events (`page_view`, `cta_click`, `lang_switch`) with a random `visit_id` that lives in `sessionStorage` for the tab only | `sessionStorage` (tab), plus the consent choice |
| "Reject" or no choice | — | tier 0 only | the consent choice only |

- Whether tier 0 needs no consent under Israeli privacy law (Amendment 13) and the EU ePrivacy / GDPR rules for EU visitors is **UNKNOWN-PS-07** (owner the owner with counsel, as #160 UNKNOWN-07). Until answered, tier 0 is still built to hold no personal data, so the answer changes only whether a banner is shown.
- The consent choice is stored as `gf_consent=analytics:yes|no;v=<policy version>` (first-party, 6 months). The banner reappears when the policy version changes.
- **Global Privacy Control** / `DNT: 1` → treated as "Reject" without asking.
- No third-party advertising tags, no remarketing, no cross-site identifiers. Google Ads is a separate budget decision (A-5) and not designed here.

## 3. Event catalog and owners

| Event | Source | Tier | Fields (allowlist only) | Dedup rule | Owner |
|---|---|---|---|---|---|
| `page_view` | public site, client | 1 | `page_key`, `locale`, `device_class`, `referrer_class`, `consent_tier` | `event_id` (random UUID per occurrence); a reload in < 2 s with the same `visit_id` + `page_key` is dropped | public-site owner (UNKNOWN-PS-09) |
| `page_request` | public site, server/CDN log aggregate | 0 | `page_key`, `locale`, `status_class`, `bot` (bool, by verified crawler list) | aggregate counter; no event row | public-site owner |
| `cta_click` | public site, client | 1 | `page_key`, `locale`, `cta_key` | `event_id`; double-click within 1 s dropped | public-site owner |
| `lang_switch` | public site, client | 1 | `page_key`, `from_locale`, `to_locale` | `event_id` | public-site owner |
| `demo_started` | `{DEMO}` server | 0 | `locale`, `starter` | once per demo session (server sets it inside the start transaction) | demo owner |
| `demo_first_action` | `{DEMO}` server | 0 | `locale`, `starter`, `minutes_bucket` (`<2`, `2–5`, `5–10`, `>10`) | once per demo session (`first_action_at is null` → set) | demo owner |
| `demo_reset` | `{DEMO}` server | 0 | `locale` | counter | demo owner |
| `demo_expired` | `{DEMO}` server | 0 | `reason` (`absolute`\|`idle`), `had_first_action` (bool) | once per session | demo owner |
| `demo_rejected` | `{DEMO}` server | 0 | `reason` (`rate_limited`\|`capacity`\|`bot_check`\|`bad_origin`) | counter | demo owner |
| `onboarding_started` | `{CP}` server | 0 | `locale`, `starter` | once per journey (#160 doc 22: one open journey per account) | onboarding owner (control plane) |
| `plant_active` | `{CP}` server | 0 | `locale`, `starter`, `readiness_bucket` | once per journey | onboarding owner |
| `first_action_confirmed` | `{CP}` server | 0 | `locale`, `starter`, `first_action_bucket` (`≤10`, `≤20`, `≤25`, `≤30`, `failed`) | once per journey | onboarding owner |
| `contact_submitted` | `{SITE}` server | 0 | `locale`, `topic` (`quote`\|`guided_demo`\|`security`\|`other`) | once per accepted form (server dedups resubmits by a hidden one-time form token) | public-site owner |
| `package_purchased` | control plane billing, future | 0 | `package_key`, `locale` | the billing ledger's own dedup (#160 doc 23 §3, `dedup_key`) | billing owner |

**Demo vs direct is not split per journey**, because the handoff carries only `locale` + `starter` (doc 04 §6). The share that came through the demo is estimated from aggregates (`demo_first_action` vs `factory_start` clicks per day and locale). An option for Codex, **not part of this design**: a fixed `entry=demo|direct` value written by our own links (doc 10, Q-3).

## 4. The analytics allowlist

**Every event is validated against a strict schema on the receiving server. Unknown fields → the whole event is dropped and counted in `analytics_rejected`.** No free-text field exists.

| Field | Type | Allowed values |
|---|---|---|
| `event` | enum | names in §3 |
| `event_version` | int | `1` |
| `event_id` | UUID v4 | random per occurrence, client tier 1 only |
| `visit_id` | UUID v4 | random per tab, tier 1 only, never sent to `{DEMO}` or `{CP}` |
| `page_key` | enum | doc 02 §3 |
| `locale`, `from_locale`, `to_locale` | enum | `he`, `en` |
| `cta_key` | enum | doc 02 §5 |
| `starter` | enum | `production_wo` (+ future onboarding starters) |
| `device_class` | enum | `mobile`, `tablet`, `desktop` (from viewport width, not from the user-agent string) |
| `referrer_class` | enum | `search`, `direct`, `social`, `other` (classified in the browser; the referrer itself is never sent) |
| `consent_tier` | enum | `0`, `1` |
| `topic`, `reason`, `status_class` | enum | as in §3 |
| `*_bucket` | enum | as in §3 |
| `bot`, `had_first_action` | bool | — |
| `ts` | timestamp | truncated to the minute by the server |

**Never collected, in any tier:** URLs, paths, query strings, fragments, referrer URLs, UTM or click ids (`gclid` …), IP addresses (the rate-limit bucket is a keyed hash that stays inside `{DEMO}`), user-agent strings, e-mails, names, phone numbers, factory or plant names, plant ids, customer names, order numbers, WO numbers, demo session ids, journey ids, cookies, tokens, form contents, error messages.

## 5. Where events go

- Tier 0 counters: each server keeps a daily aggregate table `(day, event, locale, page_key, cta_key, starter, bucket…) → count` and exports aggregates only. The exporter refuses any row with a field outside §4.
- Tier 1 events: sent with `navigator.sendBeacon` to a first-party endpoint on `{SITE}` (no third-party script loaded before consent), which validates and aggregates. Raw tier-1 events kept ≤ 30 days (proposal), aggregates 25 months.
- The existing Vercel Speed Insights in the factory app (`__root.tsx`, filtered by `countsAsVisit`) is performance telemetry for the app and is unrelated to this funnel.
