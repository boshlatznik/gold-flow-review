// בדיקת העלייה בדפדפן (CTO 25.11.2026, scripts/smoke-load.mjs): האתר נפל על קובץ שענה 200 ונכשל בריצה, ובדיקת העשן עברה עליו
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { test } from "node:test";
import { allScripts, checkDeployment, ERROR_SCREEN, importsOf, loadProblems } from "./smoke-load.mjs";

const fine = { path: "/login", status: 200, ours: true, pageErrors: [], failedScripts: [], text: "כניסה", hydrated: true };

test("a page that came up has no problems; each way it can be down is named", () => {
  assert.deepEqual(loadProblems(fine), []);
  assert.match(loadProblems({ ...fine, status: 500 })[0], /status 500/);
  assert.match(loadProblems({ ...fine, ours: false })[0], /not the GOLD FLOW page/);
  assert.match(loadProblems({ ...fine, pageErrors: ["Cannot read properties of undefined (reading 'itemName')"] })[0], /the page threw: Cannot read properties of undefined \(reading 'itemName'\)/);
  assert.match(loadProblems({ ...fine, failedScripts: ["/assets/core.js (404)"] })[0], /a script did not load: \/assets\/core\.js \(404\)/);
  assert.match(loadProblems({ ...fine, text: `x ${ERROR_SCREEN} y` })[0], /the error screen is up/);
  assert.match(loadProblems({ ...fine, hydrated: false })[0], /did not come alive/);
});

test("the files a script names: static and dynamic imports, each once; other strings are not files", () => {
  const source = 'import{a as b}from"./core-Ab_1.js";const r=()=>import("./order-8C1GBdpq.js");import("./order-8C1GBdpq.js");const u=`./shared~x.y-Z9.js`;const t="/assets/not-relative.js",v="./style.css"';
  assert.deepEqual(importsOf(source), ["core-Ab_1.js", "order-8C1GBdpq.js", "shared~x.y-Z9.js"]);
});

test("every script of the site is found from the page's own: the imports are followed, a circle ends, nothing is read twice", async () => {
  const files = { "/assets/index.js": 'import"./core.js";()=>import("./_app.js")', "/assets/core.js": 'import"./shared-a.js"', "/assets/shared-a.js": 'import"./shared-b.js"', "/assets/shared-b.js": 'import"./shared-a.js"', "/assets/_app.js": 'import"./core.js";()=>import("./order.js")', "/assets/order.js": "" };
  const reads = [];
  const found = await allScripts(["/assets/index.js"], async (path) => (reads.push(path), files[path]));
  assert.deepEqual(found, Object.keys(files).sort());
  assert.equal(reads.length, 6);
});

// a small site: /login is our page, its entry marks the page alive the way React does and names the screen file only as a lazy import
const PAGE = '<!doctype html><html lang="he" dir="rtl"><head><title>GOLD FLOW</title><script type="module" src="/assets/index.js"></script></head><body><main>כניסה</main></body></html>';
const SITE = {
  "/login": PAGE,
  "/version.json": '{"id":"t"}',
  "/assets/index.js": 'import { table } from "./core.js"; document.documentElement["__reactFiber$t"] = table; export const screen = () => import("./_app.js");',
  "/assets/core.js": "export const table = { itemName: { len: 100 } };",
  "/assets/_app.js": 'import { table } from "./core.js"; export const max = table.itemName.len;',
};
async function site(files, run) {
  const server = createServer((req, res) => {
    const body = files[req.url.split("?")[0]];
    if (body === undefined) return res.writeHead(404).end();
    res.writeHead(200, { "content-type": req.url.endsWith(".js") ? "text/javascript" : req.url.endsWith(".json") ? "application/json" : "text/html; charset=utf-8" }).end(body);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    return await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    server.close();
  }
}
// the browser is there on a developer's computer and in deployment-checks.yml (which installs it); the unit-test job of ci.yml has none
const { chromium } = await import("playwright");
const browser = existsSync(chromium.executablePath()) ? false : "no Chromium on this machine (npx playwright install chromium)";
const opts = { minScripts: 3, wait: 3000 };

test("in a real browser: a site whose page comes alive and whose every file loads first passes", { skip: browser }, async () => {
  const counted = {};
  assert.deepEqual(await site(SITE, (base) => checkDeployment(base, { ...opts, counted })), []);
  assert.equal(counted.scripts, 3);
});

test("in a real browser: the site-down of 25.11 — the page is fine and every file answers 200, but the screen file reads a table that is not there yet", { skip: browser }, async () => {
  const down = { ...SITE, "/assets/_app.js": 'import * as core from "./core.js"; export const max = core.missing.itemName.len;' };
  const problems = await site(down, (base) => checkDeployment(base, opts));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /\/assets\/_app\.js fails while loading: Cannot read properties of undefined \(reading 'itemName'\)/);
});

test("in a real browser: a page that throws, one that never comes alive, one that shows the error screen, and a missing file", { skip: browser }, async () => {
  const run = (files) => site(files, (base) => checkDeployment(base, opts));
  assert.match((await run({ ...SITE, "/assets/index.js": 'throw new Error("boom")' })).join("\n"), /the page threw: boom[\s\S]*did not come alive/);
  assert.match((await run({ ...SITE, "/assets/index.js": 'import "./core.js"; export const screen = () => import("./_app.js");' })).join("\n"), /did not come alive/);
  assert.match((await run({ ...SITE, "/login": PAGE.replace("כניסה", ERROR_SCREEN) })).join("\n"), /the error screen is up/);
  const missing = { ...SITE };
  delete missing["/assets/core.js"];
  assert.match((await run(missing)).join("\n"), /a script did not load: \/assets\/core\.js/);
});

test("in a real browser: finding too few files fails, so a change in how the page names its scripts can't empty the check quietly", { skip: browser }, async () => {
  const problems = await site(SITE, (base) => checkDeployment(base, { wait: 3000 }));
  assert.match(problems.join("\n"), /only 3 script files were found/);
});

test("deployment-checks.yml runs it in the smoke job, with Chromium installed, before Vercel is told the result", () => {
  const wf = readFileSync(".github/workflows/deployment-checks.yml", "utf8");
  const smoke = wf.slice(wf.indexOf("\n  smoke:"));
  const at = (text) => smoke.indexOf(text);
  assert.ok(at("playwright install") > 0 && at("node scripts/smoke-load.mjs") > at("playwright install"), "installed, then run");
  assert.ok(at("node scripts/smoke-load.mjs") < at("Notify Vercel"), "a failure stops before the status is sent");
  assert.ok(at("node scripts/smoke.mjs") < at("playwright install"), "the quick checks first");
});
