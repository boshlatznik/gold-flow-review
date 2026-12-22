/**
 * The area map of PR CI (CI plan PR2, owner via CTO 24.11.2026): which part of the app a changed file belongs to, and which DB tests that
 * part runs. scripts/ci-select-tests.mjs reads it; scripts/ci-areas.test.mjs checks it against the real files (every DB test is in an
 * area or always runs, and no area points at nothing).
 *
 * A file is in an area when its path matches the area's `paths`. Under src/lib/mes the pattern is a family of names: `stems("ship")` is
 * src/lib/mes/ship*, src/lib/mes/api/ship* and src/lib/mes/rules/ship*. A test is in an area when its name (the path under _test/db
 * without .test.ts, e.g. "ship-scan" or "intake/reconcile") matches `tests`.
 *
 * A file under src/lib that no area claims is SHARED: the PR runs the full suite (scripts/ci-classify.mjs). So a new family of code either
 * gets an area here or every PR that touches it pays for the full suite.
 */

/** src/lib/mes/<stem>*, src/lib/mes/api/<stem>*, src/lib/mes/rules/<stem>* */
const stems = (...names) => new RegExp(`^src/lib/mes/(?:api/|rules/)?(?:${names.join("|")})[^/]*$`);
/** one regex from several (any of them) */
const any = (...parts) => new RegExp(parts.map((p) => (p instanceof RegExp ? p.source : p)).join("|"));
/** test names, whole name */
const names = (...list) => new RegExp(`^(?:${list.join("|")})$`);

/** @type {{ name: string, paths: RegExp, tests: RegExp }[]} */
export const AREAS = [
  {
    // פתיחת מפעל עצמאית — /start (הבעלים 8.12.2026): האשף, הכללים שלו, והרשימה במסך הבית של מפעל חדש
    name: "onboarding",
    paths: any(stems("onboarding", "plant-locale", "signup-gate", "server-checks"), /^src\/routes\/start[._]/, /^src\/components\/pilot-checklist/),
    tests: names("onboarding-.+", "country-settings"),
  },
  {
    // פניות תמיכה של מפעל לקוח (הבעלים 9.12.2026): לכידת תקלות, חלונית העזרה והעוזר, המייל לבעל הפלטפורמה, /platform/issues
    name: "support",
    paths: any(stems("support"), /^src\/components\/support-/, /^src\/routes\/_app\/platform\.issues/),
    tests: names("support-.+"),
  },
  {
    // תקלות (הבעלים 10.12.2026): הצינור האחד, ההתראות לבעל הפלטפורמה, השומר של ה־crons, מסך /incidents. הארוחות — המקרה של 10.12
    name: "incidents",
    paths: any(/^src\/lib\/incidents\//, /^src\/routes\/_app\/incidents\./, /^src\/routes\/api\/control\//, /^migrations\/0364_/, /^src\/lib\/mes\/hash-stuck\.server\.ts$/, /^src\/lib\/mes\/health\.server\.ts$/, /^scripts\/ops-watch/),
    tests: names("incidents", "ops-incidents", "monitor", "meals-automation", "notify", "error-report"),
  },
  {
    name: "plant-separation",
    // הזמנות ל־/start, RLS בין מפעלים, עלות לכל מפעל (הבעלים 9.12; מיגרציות 0359–0361)
    paths: any(stems("invites", "cost\\.", "costs\\.", "metering-import"), /^src\/lib\/metering\.server/, /^src\/components\/platform-(invites|costs)/, /^migrations\/03(59|60|61)_/),
    tests: names("plant-rls", "plant-costs", "onboarding-.+"),
  },
  {
    name: "subscription",
    paths: any(stems("subscription", "plan-"), /^src\/components\/subscription-/, /^src\/routes\/_app\/platform\./, /^migrations\/0344_/),
    tests: names("subscription-.+"),
  },
  {
    name: "intake",
    paths: any(
      /^src\/lib\/mes\/(mail|ai|po-templates|files)\//,
      stems("mail", "gmail", "intake", "triage", "customer-intake", "ai", "po-", "read-file", "scan-read", "pdf-", "page-raster", "jpeg-pdf", "image-mime", "xlsx", "company-lookup", "note-ai", "brief", "order-read", "partners", "notes-mail", "learn", "doc-due", "doc-lang", "custc", "custr", "partial-json", "name-match", "tax-id", "order-no-match", "mail-stale", "customer-correction"),
      /^src\/components\/(gmail|intake|mail-|ai-|queue-dry-run|partners-panel|customer-intake|doc-spec-hint)/,
      /^src\/routes\/_app\/(approvals|learn|brief)\./,
    ),
    tests: any(/^intake\//, names("intake-due", "mail-.+", "gmail-inbox", "inbox-pagination", "not-order", "note-mail", "order-approval-mail", "die-mail-.+", "po-import-format", "po-supplier-date", "customer-intake", "ai-.+", "public-contact-.+", "files-access", "export-eval-rejections", "doc-lang")),
  },
  {
    name: "hash",
    paths: any(stems("hash", "purchase-hash-hook", "subcontract-hook", "masofon"), /^src\/components\/(hash-|mail-hash-check)/, /^src\/routes\/_app\/hash\./, /^public\/hashavshevet\//),
    tests: any(/^hash-/, names("plant-scope", "purchase-hash", "purchase-hash-send", "pod-undo", "note-hash-auto", "legacy-bell-agent", "packing-list-.+", "export-note-hide", "unit-price", "price-zero")),
  },
  {
    name: "quote",
    paths: any(stems("quote", "pack-pricing", "pack-host", "pack", "boi-rate", "payment-terms", "order-currency", "unit-price"), /^src\/components\/(quote-|pack-)/, /^src\/routes\/_app\/quote\./),
    tests: names("plant-scope", "quote-.+", "partner-quote-off", "quotes-module", "unit-price", "order-price-alert", "master-pack", "country-settings"),
  },
  {
    name: "orders",
    paths: any(
      // "run-state": what a copy drops from the source run (rules/run-state.ts, QA F5), used by api/copy.ts and api/combo.ts
      stems("orders", "open", "release", "combo", "comb-", "copy", "run-state", "route-", "order", "numbering", "remove-draft", "cancel-split", "side-b", "sheet", "workorder", "items", "item-", "aux-item", "trait", "inherit-traits", "info-steps", "setup-fields", "master-pack", "tech-sheet", "qty-now", "core", "flow", "where-now", "lookup", "inquiry", "movements", "customer", "scope", "sales-agents", "seed", "tasks", "people", "home", "stages", "station-add", "catalog", "structure", "il-order", "due-date", "suggest", "code-fix", "plant-stages", "price-missing", "special-key", "child-match", "one-item", "job-parts", "two-sided", "first-station", "queue-order", "text", "phone", "csv", "bidi-line", "instr-tone", "atlas", "guides", "field-guides", "quality-book", "move-row", "due-waiting", "business-days", "rest-days", "barcode", "box-qr", "fonts", "maps-he", "admin-nav", "manage-nav", "learn", "coc", "custom-label", "cache-by-key", "agent-wait", "order-audit", "carton-count", "item-key", "station-notes", "station-shares", "trial-text"),
      /^src\/lib\/mes\/(api|traits-api)\.ts$/,
      /^src\/components\/(order-|route-order|merge-lines|all-traits|trait-|setup\/|tech-sheet|customer|lot-tag|job-card|items?-|sheet-planner|price-missing|due-date|child-ask|role-home|home-shortcuts|my-reminders|coc-|custom-label|barcode|decimal-input|shown-input|hours-picker|toast|backdrop-close|fix-closed-report|admin-frame|manage-|modules-panel|mes-ui)/,
      /^src\/routes\/_app\/(open|order|order-print|release|route|items|customers|tasks|lookup|trace|traits|sheet|index|manage|printed|f|centers)[._]/,
      /^src\/routes\/_app\.tsx$/,
      /^src\/modules\/(api|registry)\.ts$/,
      /^src\/modules\/ui\//,
    ),
    tests: names("plant-scope", "flows", "order-.+", "first-job-no", "price-zero", "combo-.+", "comb-name", "one-item-combo", "two-sided", "side-b-ships", "merge-open", "open-cancel", "remove-draft", "release-issues", "release-one-unit", "route-.+", "item-repeat", "items", "sheet-copy", "copy-keeps-type", "copy-traits-deletable", "il-order", "job-route", "where-now", "job-card-.+", "line-details", "query-prints", "customer-.+", "tasks", "aux-items", "trait-fields", "trait-later-list", "tech-sheet", "job-1003536-.+", "master-pack", "notes-details", "move-row", "due-waiting", "business-days", "lookup-page-first", "lookup-qty-unit", "home-shortcuts", "admin-nav", "manage-nav", "phone", "scan-code", "foreign-order", "coc", "custom-label", "pallet-run-labels-191728", "relabel-after-undo-1003511", "wo-1003511-fix-0365", "wo-1003671-fix-0366", "cache-by-key", "rules", "bugs", "suspects", "setup-fields", "numbering-settings", "numbering-format"),
  },
  {
    name: "floor",
    paths: any(
      stems("station", "live", "machine", "pallet", "box", "rework", "undo", "gantt", "slot", "worker", "control", "tablet", "job-", "scrap", "over-report", "stall", "trait-move", "release-qty", "sheet-plan", "one-item", "flow", "people", "label-raster", "ql800", "raster-dark", "risk-api", "old-stations", "job-output", "scan-code", "qty-unit", "mixed-pallet"),
      /^src\/components\/(job-|pallet-|slot-plan|tablet-|scan-dialog|camera-scan|box-label|pallet-run|sticker-print|manage-stages)/,
      /^src\/routes\/_app\/(queue|station|live|floor|gantt|chart|centers)[._]/,
      /^src\/modules\/gantt\//,
    ),
    tests: names("plant-scope", "job-.+", "pallet-.+", "pack-override-1003521", "box-move-on", "rework", "undo-chain", "combo-die-pallet", "mixed-pallet-sign", "qty-unit", "qty-unit-0066", "machine-.+", "station-kind", "tablet", "gantt", "slot-.+", "worker-login", "control", "since-slider", "old-stations", "sign-fields", "stock-fix-192561", "wo-1003392-fix-0334", "next-paint", "vitals-filter", "flows"),
  },
  {
    name: "dies",
    paths: any(stems("die", "dies", "prepress", "pantone", "dot-defaults", "special-sign"), /^src\/lib\/nest\//, /^src\/components\/(die-|pantone-|sheet-planner)/, /^src\/routes\/_app\/(dies|die-layout|inks)\./),
    tests: names("plant-scope", "dies", "dies-.+", "die-(?!mail).+", "prepress.*", "dot-defaults", "pantones"),
  },
  {
    // /setup/import (the owner 8.12): customers, items, dies and open jobs from a file — the screen, the browser reader, the batch API, the rules
    name: "setup-import",
    paths: any(stems("data-import", "import-parse", "xlsx-sheets"), /^src\/components\/setup-import/, /^src\/routes\/_app\/setup_\.import\./),
    tests: names("data-import", "data-import-perf-.+", "data-import-parse", "data-import-wizard"),
  },
  {
    name: "ship",
    paths: any(
      stems("delivery", "deliveries", "ship", "stock", "supply", "sign", "signature", "note-day", "self-pickup", "packing", "loading-list", "unconfirmed-notes", "pallet-sign", "no-logo", "reserve", "pallet-reserve", "pallet-claims", "delivery-actions", "note-mail", "special-sign", "note-auto-mail", "note-after-issue", "note-hash-check", "wa-sign", "same-pallet", "note-signed", "signed-import", "plant-profile"),
      /^src\/lib\/mes\/(pallet-api|box-api)\.ts$/,
      // the plant's identity on every document (plant_profile, migration 0351): the snapshot test of the documents runs on these
      /^src\/components\/(plant-profile|quote-doc|coc-sheet|tech-sheet|hash-reports)/,
      /^src\/routes\/_app\/order-print\./,
      /^src\/lib\/signed-pdf\.ts$/,
      /^src\/lib\/mes\/fonts\//,
      /^src\/components\/(stock|delivery|ship|sign|signed-note|signed-pdf-import|note-print|note-mail|notes-mail|note-pdf|note-hide|packing-list|pallet-sign|scan-dialog|wa-sign)/,
      /^src\/routes\/_app\/(ship|supplier-sign)[._-]/,
      /^src\/routes\/(n|s|w)\.\$/,
    ),
    tests: names("plant-scope", "wo-1003392-ship", "wo-192380-to-ship-0339", "wo-192380-unmerge-0340", "delivery-.+", "no-logo", "pod-store", "pod-undo", "note-hash-auto", "ship-.+", "stock-.+", "supply-mode", "self-pickup.*", "sign-.+", "signs-.+", "signature-clean", "pallet-to-ship", "logix-.+", "packing-list-.+", "export-note-hide", "custc-supplied-old", "coc", "pallet-state", "pallet-reopen", "recon-fix-0370", "note-mail", "note-line-pallets", "note-physical-pallets", "job-190397c-sign", "wa-sign", "wa-sign-on-0337", "same-pallet", "merged-pallet-sign-1003459", "passed-on-sign-190453", "note-signed", "signed-import", "hash-pallet-name", "plant-profile"),
  },
  {
    name: "driver",
    paths: any(
      stems("driver", "truck", "dispatch", "week-plan", "week-assignment", "deliveries-plan", "route-plan", "stop-", "receiving-hours", "logistics-bot", "logix", "google-route", "place", "risk", "day-plan", "cross-day", "truck-trips", "pair-alerts", "delivery-method", "delivery-risk", "address-pick", "board-v2", "plan-vs-scan", "truck-tasks", "live-plan", "stop-alert", "mobile-roles", "mobile", "note-swap", "owner-map", "missing-by-customer", "company-device", "app-api", "app-config", "app-bridge", "app-receive", "pickup-flow", "note-pallets"),
      /^src\/components\/(dispatch\/|pickup-flow|day-plan|week-plan|trucks?-|vehicles|stop-confirm|logistics-bot|weekly-assignment|map-lib|delivery-date)/,
      /^src\/routes\/_app\/dispatch\./,
      /^src\/routes\/t\.\$/,
      /^public\/driver-app\//,
      /^src\/routes\/api\/app\//,
      /^src\/lib\/app-bridge/,
    ),
    tests: names("plant-scope", "driver-.+", "day-plan", "n1-reads", "week-plan", "pod-undo", "note-hash-auto", "route-plan", "dispatch", "stop-.+", "receiving-hours", "place-links", "logistics-bot", "dispatch-group", "risk-light", "delivery-risk", "address-pick", "logix-.+", "plan-pins", "board-v2", "plan-qty", "truck-tasks", "live-plan", "truck-where", "mobile-app", "dispatcher-live", "driver-task-stop", "app-config", "app-actions", "app-files", "company-device", "remove-moti-device-0333", "order-route-.+", "note-physical-pallets"),
  },
  {
    name: "purchasing",
    paths: any(/^src\/modules\/purchasing\//, stems("material", "purchase", "materials"), /^src\/components\/materials-/, /^src\/routes\/_app\/(purchasing|receive)[._]/),
    tests: names("plant-scope", "purchase-.+", "po-urgency", "materials", "material-.+", "paper-in", "job-1003536-.+"),
  },
  {
    name: "supplier",
    paths: any(stems("ext-", "supplier"), /^src\/components\/ext-/, /^src\/modules\/ext_po\//, /^src\/routes\/_app\/ext-po[._]/),
    tests: names("ext-.+", "supplier-.+"),
  },
  {
    name: "legacy",
    paths: any(/^src\/modules\/legacy\//, /^src\/lib\/mes\/legacy\//, stems("legacy"), /^src\/routes\/api\/legacy-sync\//, /^public\/legacy\//),
    tests: names("legacy-.+", "job-19.+", "job-100.+", "past-users", "stock-old-zero", "stock-pallets-163491", "hash-balance"),
  },
  {
    name: "shell",
    paths: any(
      /^src\/lib\/(auth|i18n|nav|app-data|error-report|multiplayer|platform)\//,
      /^src\/lib\/(skew|skew-fetch|stale-chunk|safe-call|safe-storage|last-seen|new-version|poll|build-id|asset-heal|backdrop-close|next-paint|print-page|vitals-filter|use-[a-z-]+|order-saved|decimal-text|batch-run|server-clock|preview-[a-z-]+|error-component)\.tsx?$/,
      stems("roles", "trial", "health", "ops", "cron-gate", "plant-cache", "query-stats", "agent-share", "backup", "home-shortcuts", "vitals"),
      /^src\/routes\/(login|trial|reset-password|c\.\$|p\.\$)/,
      /^src\/routes\/api\//,
      /^src\/components\/(error-reporting|skew-notice|stale-chunk-reload|new-version-reload|trial-|backup-panel|preview-host-bridge|intake-bot-key|agent-links|agent-phones|tablet-mode)/,
      /^src\/routes\/_app\/(trial-plants|ops)\./,
      /^src\/modules\/(ops_center|trial_demo)\//,
      /^src\/lib\/signup\//,
      // השחזור (#189): הסקריפט שמוחק את public בענף לפני השחזור
      /^scripts\/backup\//,
    ),
    tests: names("plant-scope", "client-stability", "neon-sleep", "login-lang", "skew", "stale-chunk", "back-button", "nav-trail", "trial-.+", "password-recovery", "plant-signup", "roles", "i18n-books", "screen-lang", "error-report", "slow-fn", "fn-bytes", "plant-cache", "poll-floor", "backup", "restore-wipe", "outbound-timeouts", "monitor", "ops-center", "query-stats-view", "dashboard-cache", "platform-parity", "platform-modules", "quotes-module", "bugs", "cache-by-key", "agent-page"),
  },
  {
    name: "print",
    paths: any(stems("print", "printer", "partner-printer", "remote-printer", "station-print", "agent", "label-raster", "ql800", "browser-print", "a4-why"), /^public\/print-agent\//, /^src\/components\/(sticker-print|box-label|pallet-sign|sign-print|supplier-connector|browser-print|setup\/printers-step)/),
    tests: names("print-.+", "remote-printer", "supplier-connector-portal", "machine-printer", "agent-.+", "custom-label", "server-print"),
  },
  {
    // GOLD FLOW Server, site side (docs/specs/gold-flow-server.md §3): pairing, tokens, hello, commands, releases, ניהול ← שרתים
    name: "gold-server",
    paths: any(stems("gold-server", "servers", "hash-parity", "erp-read", "erp-import"), /^src\/components\/(servers-panel|server-duty-panel|downloads|erp-import-source)/, /^src\/lib\/mes\/rules\/server-duty\.ts$/, /^src\/routes\/_app\/downloads/, /^src\/lib\/mes\/(rules\/)?downloads/, /^src\/lib\/mes\/rules\/server-install-script/, /^src\/routes\/api\/(server|gold-host)\//, /^src\/routes\/api\/public\/install-server/, /^src\/lib\/ci\//),
    tests: names("gold-server", "ci-runner-route", "gold-server-files", "gold-server-offline", "gold-host-backup", "server-download", "server-discovery", "server-print", "server-hash-parity", "server-erp-read", "server-erp-study", "server-adkanit", "server-kiosk", "server-lumen", "server-duty", "server-backup-cloud", "server-backup-db"),
  },
  {
    name: "alerts",
    paths: any(/^src\/lib\/mes\/alerts\//, /^src\/routes\/api\/alerts\//),
    tests: names("sentry-alerts"),
  },
  {
    name: "meals",
    paths: any(/^src\/modules\/meals\//, /^src\/routes\/api\/meals-(bot|relay)\//, /^scripts\/meals-relay\//, /^scripts\/gold-host\//, /^public\/gold-host\//, /^src\/lib\/mes\/rules\/gold-host\.ts$/, /^src\/lib\/mes\/emergency-contact\.server\.ts$/),
    // the notifications ride on the meals WhatsApp relay (idem ntf:…): a relay change runs their test too
    tests: names("plant-scope", "meals", "meal-fax", "meals-automation", "meals-photo-safety", "meals-ai-fallback", "emergency-whatsapp", "meals-relay-watch", "meals-relay-standby", "meals-relay-test-send", "meals-month-pdf", "meals-late", "meals-late-0332", "meals-late-0338", "meals-late-group", "meals-post-close", "meals-late-0350", "meals-cutoff-0363", "notify"),
  },
  {
    // WhatsApp alerts to managers (module notify, the owner 2.12.2026); its sources are the ops center's
    name: "notify",
    paths: any(/^src\/modules\/notify\//, /^src\/modules\/ops_center\//),
    tests: names("notify", "notify-rules"),
  },
  {
    // attendance (module attendance, the owner 8.12.2026): the punch with the phone's passkey, the kiosk files, the export to Adkanit, the import
    name: "attendance",
    paths: any(/^src\/modules\/attendance\//, /^src\/routes\/_app\/(hours|punch)[._]/, /^src\/lib\/auth\/qr-login\.server\.ts$/, /^src\/routes\/login\.tsx$/,
      /^src\/lib\/mes\/rules\/login-gate\.ts$/, /^src\/lib\/mes\/login-gate-hook\.ts$/, /^src\/components\/login-gate\.tsx$/),
    tests: names("attendance", "attendance-alerts", "attendance-report", "attendance-qr-login", "attendance-guest-enroll", "login-gate"),
  },
  {
    // A plant with the core only (the owner 9.12.2026): the whole day run on a new plant with no module, printer, mailbox, Hashavshevet key or die
    // store. Its own test runs when a gate it proves changes (die store, printer seed, material mail, plant opening, cron jobs); a change to the
    // station / delivery files reaches it through the import fan-out like any test that imports them
    name: "core-only",
    paths: any(
      stems("dies", "printer-api", "materials", "prepress", "seed", "control-api"),
      /^src\/routes\/api\/control\//,
      /^src\/components\/materials-panel/,
    ),
    tests: names("core-only-sim"),
  },
];

/** "_test/db/intake/reconcile.test.ts" -> "intake/reconcile" */
export const testName = (file) => file.replace(/^_test\/db\//, "").replace(/\.test\.ts$/, "");

/** the areas a changed file is in (none = not in the map) */
export function areasOf(file) {
  return AREAS.filter((a) => a.paths.test(file)).map((a) => a.name);
}

/** the DB tests of the given areas, from the universe */
export function areaTests(areaNames, universe) {
  const wanted = AREAS.filter((a) => areaNames.includes(a.name));
  return universe.filter((t) => wanted.some((a) => a.tests.test(testName(t))));
}
