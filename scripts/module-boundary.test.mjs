// The module boundary (src/modules/registry.ts, MODULES-1 26.11.2026): the core never imports from inside a module (src/modules/<id>/...)
// except through a documented socket. This reads every source file outside src/modules and fails on an import that is not on the list
// below. A new socket is a decision: add it here AND to the header of src/modules/registry.ts, with the reason.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

/** file → the module files it may import. Every entry is a socket listed in the header of src/modules/registry.ts */
export const SOCKETS = {
  // purchasing: floor event after a step moved → subcontractor draft
  "src/lib/mes/subcontract-hook.ts": ["purchasing/server/subcontract.server", "purchasing/server/paper.server", "purchasing/server/requisitions.server"],
  // purchasing: the requisitions tick from the cron (escalation to the office, the nightly shortage run)
  "src/lib/mes/purchase-req-hook.ts": ["purchasing/server/requisitions.server"],
  // purchasing: approved orders in the Hashavshevet agent's queue
  "src/lib/mes/purchase-hash-hook.ts": ["purchasing/server/hash-send.server"],
  // purchasing: order state, subcontract lines and the order number for routing to an outside supplier
  "src/lib/mes/purchase-ext-hook.ts": ["purchasing/rules/order", "purchasing/server/subcontract.server"],
  // purchasing: the one app's queued receive (/api/app/action receive.scan)
  "src/lib/mes/app-receive-hook.ts": ["purchasing/server/receive-scan.server"],
  // purchasing: the `purchasing` query kind of the agent protocol (types and the periodic read)
  "src/lib/mes/rules/hash-query.ts": ["purchasing/rules/status"],
  "src/lib/mes/hash-query.server.ts": ["purchasing/server/apply.server"],
  // purchasing: the request status in the station's aux-materials history
  "src/lib/mes/api/materials.ts": ["purchasing/rules/status"],
  "src/components/materials-panel.tsx": ["purchasing/ui/station-status"],
  // purchasing: the module's own screens (the route file is only the address)
  "src/routes/_app/purchasing.tsx": ["purchasing/ui/today-page"],
  "src/routes/_app/purchasing_.$id.tsx": ["purchasing/ui/order-page"],
  "src/routes/_app/purchasing_.invoice.$id.tsx": ["purchasing/ui/invoice-page"],
  "src/routes/_app/receive.tsx": ["purchasing/ui/receive-page"],
  "src/routes/_app/receive_.$id.tsx": ["purchasing/ui/receipt-page"],
  "src/routes/_app/receive_.paper.tsx": ["purchasing/ui/paper-receive-page"],
  "src/routes/_app/receive_.scan.tsx": ["purchasing/ui/receive-scan-page"],
  "src/routes/_app/purchasing_.paper.tsx": ["purchasing/ui/paper-page"],
  "src/routes/_app/purchasing_.requisitions.tsx": ["purchasing/ui/requisitions-page"],
  "src/routes/_app/purchasing_.suppliers.tsx": ["purchasing/ui/suppliers-page"],
  "src/routes/_app/purchasing_.suppliers_.$ref.tsx": ["purchasing/ui/supplier-page"],
  // purchasing: paper for this job (in stock / ordered / missing) on the job card, lazy, only while the module is on
  "src/components/job-card.tsx": ["purchasing/ui/job-paper", "purchasing/ui/job-board", "ext_po/ui/job-suppliers"],
  // meals: the bar on the station screen and the admin tab (both lazy), the fax through the print agent, the bot's address
  // + attendance: the clock-scan button at the top of every screen (lazy, only for a GOLD FLOW puncher while the module is on)
  "src/components/mes-ui.tsx": ["meals/ui/button", "attendance/ui/clock-scan-button"],
  // attendance: sign in by the clock's QR (the owner 13.12.2026): the login tab + the link parser, and the Better Auth plugin that opens the
  // session (the server refuses while the module is off in the clock's plant)
  "src/routes/login.tsx": ["attendance/ui/clock-sign-in", "attendance/rules/code"],
  "src/lib/auth/qr-login.server.ts": ["attendance/server/qr-login.server"],
  // attendance: the entrance clock from GOLD FLOW Server (the owner 13.12.2026): the clocks' secrets for the plant's server, loaded only after
  // the attendance module is checked on (GET /api/server/kiosks)
  "src/lib/mes/gold-server-kiosk.server.ts": ["attendance/server/code.server"],
  // attendance: the Lumen bridge from GOLD FLOW Server (the owner 15.12.2026): punches read from the Lumen clock, written only after the
  // attendance module is checked on (POST /api/server/lumen-punches)
  "src/lib/mes/gold-server-lumen.server.ts": ["attendance/server/lumen.server"],
  // attendance: site login from the clock (the owner 14.12.2026): the session middleware and bootstrap reach the gate only through this socket,
  // which loads the module only when it is on and the plant's switch is on; the "stay signed in" button of the question
  "src/lib/mes/login-gate-hook.ts": ["attendance/server/login-gate.server"],
  "src/components/login-gate.tsx": ["attendance/api"],
  // notify: a manager's own opt-out switch on the home screen (lazy)
  "src/routes/_app/index.tsx": ["notify/ui/my-notify"],
  "src/routes/_app/manage.tsx": ["legacy/ui/legacy-sync-panel", "meals/ui/admin", "notify/ui/notify-panel", "attendance/ui/manager"],
  // attendance: the worker card's Adkanit number and punch source (lazy, only while the module is on), and the module's two screens
  "src/components/manage-people.tsx": ["attendance/ui/manager"],
  "src/routes/_app/hours.tsx": ["attendance/ui/hours-page"],
  "src/routes/_app/punch.tsx": ["attendance/ui/punch-page"],
  "src/routes/_app/punch_.enroll.tsx": ["attendance/ui/enroll-page"],
  // attendance: the phone registration while signed out (the owner 16.12.2026): a worker who only punches gets it with no sign-in screen (lazy)
  "src/routes/_app.tsx": ["attendance/ui/enroll-page"],
  "src/lib/mes/print-agent.server.ts": ["meals/server/fax.server"],
  "src/routes/api/meals-bot/$.ts": ["meals/server/bot.server"],
  // meals: the daily screen /meals (orders of the day, late meals, the month); the route file is only the address
  "src/routes/_app/meals.tsx": ["meals/ui/daily-page"],
  // meals automation (26.11): the cron tick and the WhatsApp worker's address; both skip a plant whose module is off
  "src/routes/api/control/$.ts": ["meals/server/automation.server", "notify/server/notify.server", "attendance/server/alerts-tick.server"],
  "src/routes/api/meals-relay/$.ts": ["meals/server/relay.server"],
  // legacy (the old-system import): the admin tab above (lazy), and the sync agent's address
  "src/lib/mes/legacy-sync-hook.ts": ["legacy/server/sync.server"],
  // gantt and ops_center (stage B PR 3, areas moved out of the core): the module's own screen (the route file is only the address)
  "src/routes/_app/gantt.tsx": ["gantt/ui/gantt-page"],
  "src/routes/_app/ops.tsx": ["ops_center/ui/ops-page"],
  // trial_demo (the owner 8.12.2026, "להעביר את זה מודול נפרד"): the free-trial plants. The core's hook (loads the module lazily), the API barrel kept for
  // every existing caller, and the module's screens (the route files are only the address; reset-password shows the buyer's frame)
  "src/lib/mes/trial-hook.ts": ["trial_demo/api", "trial_demo/rules/switch", "trial_demo/server/care.server", "trial_demo/server/mail.server"],
  "src/lib/mes/trial-mail-hook.ts": ["trial_demo/rules/trial-text", "trial_demo/server/mail.server"], // the OUT mailbox for /start and support mail (release-1209)
  "src/lib/mes/trial-recovery-hook.ts": ["trial_demo/server/recovery.server"],
  "src/lib/mes/api.ts": ["trial_demo/api", "trial_demo/api-floor"],
  "src/routes/reset-password.tsx": ["trial_demo/ui/trial-ui", "trial_demo/rules/trial-text"],
  "src/routes/trial.tsx": ["trial_demo/ui/pages/layout-page"],
  "src/routes/trial.index.tsx": ["trial_demo/ui/pages/home-page"],
  "src/routes/trial.order.tsx": ["trial_demo/ui/pages/order-page"],
  "src/routes/trial.pack.tsx": ["trial_demo/ui/pages/pack-page"],
  "src/routes/trial.job.$woId.tsx": ["trial_demo/ui/pages/job-page"],
  "src/routes/trial_.privacy.tsx": ["trial_demo/ui/pages/privacy-page", "trial_demo/rules/trial-lang"],
  "src/routes/trial_.verify.tsx": ["trial_demo/ui/pages/verify-page", "trial_demo/rules/trial-lang"],
  "src/routes/_app/trial-plants.tsx": ["trial_demo/ui/pages/plants-page"],
  // ext_po (work at suppliers, the owner 9.12.2026): the floor event / routing / traits save → the job's supplier work orders; the job card's
  // supplier picker (lazy); the supplier portal card on the worker home (lazy); the module's own screens
  "src/lib/mes/ext-job-hook.ts": ["ext_po/server/job-po.server"],
  "src/routes/_app/centers.index.tsx": ["ext_po/ui/supplier-orders"],
  "src/routes/_app/ext-po.tsx": ["ext_po/ui/pages"],
  "src/routes/_app/ext-po_.$id.tsx": ["ext_po/ui/pages"],
};

const walk = (dir, out = []) => {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name).split("\\").join("/");
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mts|mjs|js|jsx)$/.test(name)) out.push(p);
  }
  return out;
};

/** the module folders: every directory under src/modules except the shared `ui` */
export const moduleIds = () => readdirSync("src/modules").filter((n) => n !== "ui" && statSync(join("src/modules", n)).isDirectory());

/** module files a source text imports (static, dynamic, re-export, `typeof import`), as "<id>/<path>" */
export function moduleImports(source, ids) {
  const found = new Set();
  const re = /["'`](?:@\/modules|(?:\.\.?\/)+(?:[\w.-]+\/)*modules)\/([\w-]+)\/([^"'`\s]+)["'`]/g;
  for (const m of source.matchAll(re)) if (ids.includes(m[1])) found.add(`${m[1]}/${m[2].replace(/\.(ts|tsx)$/, "")}`);
  return [...found].sort();
}

export function leaks(files, read, ids, sockets = SOCKETS) {
  const out = [];
  for (const f of files) for (const imp of moduleImports(read(f), ids)) if (!(sockets[f] ?? []).includes(imp)) out.push(`${f} → ${imp}`);
  return out;
}

const core = () => walk("src").filter((f) => !f.startsWith("src/modules/"));

test("the core imports a module only through a documented socket", () => {
  const found = leaks(core(), (f) => readFileSync(f, "utf8"), moduleIds());
  assert.deepEqual(found, [], "the core imports from inside a module. Go through a socket (a small core file that checks the module is on and only then loads it), and list it in SOCKETS here and in the header of src/modules/registry.ts");
});

test("the socket list has nothing stale: every entry is a real file that still imports what it lists", () => {
  const ids = moduleIds();
  for (const [file, allowed] of Object.entries(SOCKETS)) {
    assert.ok(existsSync(file), `${file} is gone: remove it from SOCKETS`);
    const has = moduleImports(readFileSync(file, "utf8"), ids);
    for (const a of allowed) assert.ok(has.includes(a), `${file} no longer imports ${a}: remove it from SOCKETS`);
  }
});

test("every socket file is named in the header of src/modules/registry.ts (screens of a module are its `screens`, not sockets)", () => {
  const header = readFileSync("src/modules/registry.ts", "utf8").split("export const MODULE_IDS")[0];
  const screens = /^src\/routes\/_app\/(purchasing|receive|gantt|ops|ext-po|hours|punch)[._]/;
  for (const file of Object.keys(SOCKETS)) if (!screens.test(file)) assert.ok(header.includes(file.replace(/^src\//, "")), `${file} is a socket that the registry header does not list`);
});

test("the check itself: it sees static, dynamic, type and relative imports, and ignores the registry and the shared files", () => {
  const ids = ["purchasing", "meals"];
  assert.deepEqual(moduleImports(`import { a } from "@/modules/purchasing/rules/order";`, ids), ["purchasing/rules/order"]);
  assert.deepEqual(moduleImports(`const m = await import("@/modules/meals/server/fax.server");`, ids), ["meals/server/fax.server"]);
  assert.deepEqual(moduleImports(`type T = typeof import('@/modules/purchasing/api');`, ids), ["purchasing/api"]);
  assert.deepEqual(moduleImports(`export * from "../../modules/purchasing/rules/status.ts";`, ids), ["purchasing/rules/status"]);
  assert.deepEqual(moduleImports(`import { hasModule } from "@/modules/registry"; import { x } from "@/modules/api"; import { G } from "@/modules/ui/member-grants";`, ids), []);
  // the two leaks this test was written for (origin/main 01ce1a1d): ext-route and ext-shipments reached into purchasing without a socket
  const before = { "src/lib/mes/api/ext-route.ts": `await import("@/modules/purchasing/server/subcontract.server")`, "src/lib/mes/api/ext-shipments.ts": `await import("@/modules/purchasing/rules/order")` };
  assert.deepEqual(leaks(Object.keys(before), (f) => before[f], ids), ["src/lib/mes/api/ext-route.ts → purchasing/server/subcontract.server", "src/lib/mes/api/ext-shipments.ts → purchasing/rules/order"]);
});
