#!/usr/bin/env node
/**
 * The new deployment in a real browser (CTO 25.11.2026, after the site went down). scripts/smoke.mjs asks for the pages and the files
 * and reads the status: on 25.11 it passed on a deployment where no screen came up, because every file answered 200 and the failure was
 * in running them ("Cannot read properties of undefined (reading 'itemName')" while the modules loaded). Here Chromium opens the page
 * and the page has to come alive:
 *   - no error thrown in the page, no script file that failed to load;
 *   - not the error screen ("משהו השתבש");
 *   - React took the page over (hydration): without it the buttons do nothing.
 * /login is public, but it loads only part of the code: on 25.11 it came up fine, and the file that failed was the one every signed-in
 * screen loads. So after the page, every script file of the deployment is loaded as the first file of a fresh page — the files are found
 * from the page's own scripts, following what each one imports — and a file that throws while loading fails the check. That is what a
 * signed-in screen does on a refresh, without signing in. Nothing is written.
 *
 *   node scripts/smoke-load.mjs <deployment url>          VERCEL_AUTOMATION_BYPASS_SECRET as in smoke.mjs
 */
import { fileURLToPath } from "node:url";

export const ERROR_SCREEN = "משהו השתבש";
export const PAGES = ["/login"];

/**
 * @param {{ path: string, status: number, ours: boolean, pageErrors: string[], failedScripts: string[], text: string, hydrated: boolean }} seen
 * @returns {string[]} what is wrong with the page; empty = it came up
 */
export function loadProblems({ path, status, ours, pageErrors, failedScripts, text, hydrated }) {
  if (status !== 200) return [`${path}: status ${status}`];
  if (!ours) return [`${path}: not the GOLD FLOW page (a protected deployment needs VERCEL_AUTOMATION_BYPASS_SECRET)`];
  const out = [];
  for (const error of pageErrors) out.push(`${path}: the page threw: ${error}`);
  for (const file of failedScripts) out.push(`${path}: a script did not load: ${file}`);
  if (text.includes(ERROR_SCREEN)) out.push(`${path}: the error screen is up ("${ERROR_SCREEN}")`);
  if (!hydrated) out.push(`${path}: the page did not come alive (React never took it over)`);
  return out;
}

/** the script files a script names: its static and dynamic imports are relative ("./name.js") */
export function importsOf(source) {
  return [...new Set([...source.matchAll(/["'`]\.\/([\w.$~-]+\.js)["'`]/g)].map((m) => m[1]))];
}

/** every script file of the deployment, from the ones the page asks for: follows the imports until nothing new turns up */
export async function allScripts(first, read) {
  const seen = new Set(first);
  const queue = [...first];
  while (queue.length) {
    const path = queue.shift();
    const dir = path.slice(0, path.lastIndexOf("/") + 1);
    for (const name of importsOf(await read(path))) {
      const next = `${dir}${name}`;
      if (!seen.has(next)) {
        seen.add(next);
        queue.push(next);
      }
    }
  }
  return [...seen].sort();
}

/** opens each page in Chromium and returns what loadProblems says about all of them */
export async function checkDeployment(base, { bypass = "", pages = PAGES, wait = 20_000, minScripts = 50, counted = {} } = {}) {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch();
  const problems = [];
  const entry = new Set();
  try {
    // extraHTTPHeaders go on every request of the page, the script files too
    const context = await browser.newContext({ locale: "he-IL", ...(bypass ? { extraHTTPHeaders: { "x-vercel-protection-bypass": bypass } } : {}) });
    for (const path of pages) {
      const page = await context.newPage();
      const pageErrors = [];
      const failedScripts = [];
      page.on("pageerror", (error) => pageErrors.push(String(error?.message ?? error).slice(0, 300)));
      // only the site's own code: Vercel's measuring script (/_vercel/…) is not there on every host and breaks nothing
      const own = (url) => new URL(url).pathname.startsWith("/assets/");
      page.on("requestfailed", (request) => request.resourceType() === "script" && own(request.url()) && failedScripts.push(`${new URL(request.url()).pathname} (${request.failure()?.errorText ?? "failed"})`));
      page.on("response", (response) => response.request().resourceType() === "script" && own(response.url()) && response.status() >= 400 && failedScripts.push(`${new URL(response.url()).pathname} (${response.status()})`));
      let status = 0;
      try {
        status = (await page.goto(`${base}${path}`, { waitUntil: "load", timeout: 60_000 }))?.status() ?? 0;
      } catch (error) {
        pageErrors.push(`navigation: ${String(error?.message ?? error).split("\n")[0]}`);
      }
      // React marks the nodes it owns (__reactFiber$… / __reactContainer$…). A page that only arrived as HTML has none
      const alive = () => [document, document.documentElement, document.body, ...document.body.querySelectorAll("*")].some((node) => Object.keys(node).some((key) => key.startsWith("__react")));
      const hydrated = status === 200 ? await page.waitForFunction(alive, null, { timeout: wait }).then(() => true, () => false) : false;
      const html = status === 200 ? await page.content() : "";
      const text = status === 200 ? await page.locator("body").innerText().catch(() => "") : "";
      problems.push(...loadProblems({ path, status, ours: /<html[^>]*lang="he"[^>]*dir="rtl"/i.test(html) && html.includes("GOLD FLOW"), pageErrors, failedScripts, text, hydrated }));
      for (const m of html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.js)"/g)) entry.add(m[1]);
      await page.close();
    }
    if (!problems.length) {
      const read = async (path) => {
        const res = await context.request.get(`${base}${path}`);
        if (!res.ok()) throw new Error(`${path}: ${res.status()}`);
        return res.text();
      };
      const scripts = await allScripts([...entry], read);
      if (scripts.length < minScripts) problems.push(`only ${scripts.length} script files were found from the page (expected at least ${minScripts}): the check no longer sees the whole site`);
      for (const script of scripts) {
        // a fresh page per file, so each one really is the first to load. /version.json: a tiny page of the same site
        const page = await context.newPage();
        await page.goto(`${base}/version.json`, { waitUntil: "commit", timeout: 60_000 });
        const error = await page.evaluate(async (src) => {
          try {
            await import(src);
            return "";
          } catch (e) {
            return String(e?.message ?? e).slice(0, 300);
          }
        }, script);
        if (error) problems.push(`${script} fails while loading: ${error}`);
        await page.close();
      }
      counted.scripts = scripts.length;
    }
  } finally {
    await browser.close();
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const raw = String(process.argv[2] || process.env.SMOKE_URL || "").trim().replace(/\/+$/, "");
  const base = raw && !/^https?:\/\//.test(raw) ? `https://${raw}` : raw;
  if (!/^https?:\/\/[^/]+/.test(base)) {
    console.error("usage: node scripts/smoke-load.mjs <deployment url>");
    process.exit(2);
  }
  const counted = {};
  const problems = await checkDeployment(base, { bypass: process.env.VERCEL_AUTOMATION_BYPASS_SECRET ?? "", counted });
  for (const problem of problems.slice(0, 20)) console.log(`FAIL  ${problem}`);
  if (problems.length > 20) console.log(`      … and ${problems.length - 20} more`);
  console.log(problems.length ? `\n${problems.length} FAILED — ${base}` : `ok    ${PAGES.join(", ")} came up in the browser, and each of the ${counted.scripts} script files loads first — ${base}`);
  process.exit(problems.length ? 1 : 0);
}
