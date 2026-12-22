// הבנייה בלי Sentry (בעלים 25.10.2026): בלי SENTRY_DSN / VITE_SENTRY_DSN / אסימון — האתר נבנה לייצור (Vercel), ה־SDK של
// הדפדפן לא בחבילה הראשית (רק קובץ שנטען אם יש DSN), אין מפות קוד בפלט, והשרת שנבנה עונה על דף הכניסה.
// נבנה בעותק זמני (node_modules ו־public מקושרים) — הפלט של התיקייה המשותפת לא נוגע. npm run test:build (~3 דקות)
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";

const app = fileURLToPath(new URL("../..", import.meta.url));
// GF_BUILT_OUTPUT (ci.yml): הבנייה של אותה ריצה, שנבנתה בלי Sentry, נבדקת כמו שהיא — בלי לבנות שוב (~דקה וחצי לכל PR).
// בלי המשתנה: בונים בעותק זמני כמו תמיד. התיקייה שקיבלנו לא נמחקת
const prebuilt = process.env.GF_BUILT_OUTPUT ? resolve(process.env.GF_BUILT_OUTPUT) : "";
const work = prebuilt ? dirname(dirname(prebuilt)) : mkdtempSync(join(tmpdir(), "gf-build-"));
const out = prebuilt || join(work, ".vercel/output");
let build;
const sentryKeys = (env) => Object.keys(env).filter((key) => key.startsWith("SENTRY_") || key === "VITE_SENTRY_DSN" || key === "NEXT_PUBLIC_SENTRY_DSN");

function files(dir, found = []) {
  if (!existsSync(dir)) return found;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, found);
    else found.push(path);
  }
  return found;
}

before(() => {
  if (prebuilt) {
    // בנייה עם Sentry לא נבדקת כאן במקום בנייה בלעדיו
    const keys = sentryKeys(process.env);
    if (keys.length) throw new Error(`GF_BUILT_OUTPUT with ${keys.join(", ")} set: build without Sentry, or unset GF_BUILT_OUTPUT`);
    build = existsSync(join(out, "config.json")) ? { status: 0, stdout: "", stderr: "" } : { status: 1, stdout: "", stderr: `no build at ${out}` };
    return;
  }
  for (const dir of ["src", "server", "scripts", "migrations", ".grok"]) {
    if (existsSync(join(app, dir))) cpSync(join(app, dir), join(work, dir), { recursive: true });
  }
  for (const file of ["package.json", "vite.config.ts", "tsconfig.json"]) cpSync(join(app, file), join(work, file));
  for (const dir of ["node_modules", "public"]) symlinkSync(join(app, dir), join(work, dir), "junction");
  const env = { ...process.env, NODE_ENV: "production" };
  for (const key of sentryKeys(env)) delete env[key];
  build = spawnSync("node", ["scripts/with-app-env.mjs", "node", "node_modules/vite/bin/vite.js", "build"], {
    cwd: work,
    env,
    encoding: "utf8",
    shell: false,
    timeout: 600_000,
  });
});
after(() => {
  if (prebuilt) return;
  // קודם מנתקים את הקישורים (רק הקישור נמחק, לא node_modules / public עצמם), ואז את העותק
  for (const dir of ["node_modules", "public"]) unlinkSync(join(work, dir));
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
});

test("build with no Sentry env: it builds", () => {
  assert.equal(build.status, 0, `${build.stdout}\n${build.stderr}`.slice(-3000));
  assert.ok(existsSync(join(out, "static")), "Vercel static output");
});

test("build with no Sentry env: no Sentry code at all in the browser (the lazy SDK chunk is dropped), no DSN, no source maps", () => {
  const js = files(join(out, "static")).filter((f) => f.endsWith(".js"));
  assert.ok(js.length > 20, "browser chunks were built");
  // בלי DSN התנאי בקוד קבוע (ריק) — הבנייה זורקת את הטעינה של ה־SDK כולה: אפס בתים של Sentry בדפדפן
  assert.deepEqual(js.filter((f) => /sentry\.javascript|ingest\.sentry\.io/.test(readFileSync(f, "utf8"))), [], "no Sentry SDK or DSN in the browser");
  assert.deepEqual(files(out).filter((f) => f.endsWith(".map")), [], "no .map files in the deploy output");
});

// כותרות אבטחה (R5): Vercel קורא אותן מ־config.json של הפלט, כלל אחרי כלל, לפני הקבצים והשרת.
// כלל שמתאים בלי continue עוצר שם (כך כותב Nitro את routeRules): דף לא היה מגיע לשרת, וקובץ ב־/assets לא היה מקבל כלל שבא אחריו
test("the deploy config sends the security headers on pages, assets and static HTML, and pages still reach the server", () => {
  const { routes } = JSON.parse(readFileSync(join(out, "config.json"), "utf8"));
  const beforeFiles = routes.slice(0, routes.findIndex((r) => r.handle === "filesystem"));
  for (const path of ["/", "/login", "/p/some-code", "/assets/app-abc123.js", "/guide/atlas.html", "/api/auth/ok"]) {
    const sent = {};
    let stoppedBy = null;
    for (const route of beforeFiles) {
      if (!new RegExp(`^(?:${route.src})$`).test(path)) continue;
      Object.assign(sent, route.headers);
      if (!route.continue) {
        stoppedBy = route.src;
        break;
      }
    }
    if (path.startsWith("/assets/")) assert.ok(sent["cache-control"]?.includes("immutable"), "assets keep their long cache");
    else assert.equal(stoppedBy, null, `${path} stops before the server`);
    assert.equal(sent["X-Frame-Options"], "SAMEORIGIN", path);
    assert.equal(sent["Content-Security-Policy"], "frame-ancestors 'self'", path);
    assert.equal(sent["X-Content-Type-Options"], "nosniff", path);
    assert.equal(sent["Referrer-Policy"], "same-origin", path);
    assert.equal(sent["Permissions-Policy"], undefined, `${path}: the camera is used for scanning`);
  }
});

test("the compile-time check of sql (db-types.check.ts) is not in the deploy output", () => {
  const hits = files(out).filter((f) => /\.m?js$/.test(f) && readFileSync(f, "utf8").includes("sqlRefusesPromiseTypeCheck"));
  assert.deepEqual(hits, []);
});

test("what a screen downloads (owner 2.11, no change in behaviour): no calendar library in the browser, zod only in the preview bridge, management without its other tabs", () => {
  const js = files(join(out, "static")).filter((f) => f.endsWith(".js"));
  const holding = (re) => js.filter((f) => re.test(readFileSync(f, "utf8"))).map((f) => basename(f));
  assert.deepEqual(holding(/Yom HaAtzma|Tish'a B'Av/), [], "the calendar library");
  const zod = holding(/ZodError/);
  assert.ok(zod.length === 1 && zod[0].startsWith("preview-host-bridge-"), `zod: ${zod.join(", ")}`);
  const manage = js.filter((f) => /^manage-[^.-]{8}\.js$|^manage-[\w-]{8}\.js$/.test(basename(f)));
  assert.equal(manage.length, 1, manage.map((f) => basename(f)).join(", "));
  const kb = statSync(manage[0]).size / 1024;
  assert.ok(kb < 110, `the management route is ${kb.toFixed(0)} KB`);
  for (const panel of ["legacy-sync-panel", "backup-panel", "manage-people", "quote-pricing"]) assert.ok(js.some((f) => basename(f).startsWith(`${panel}-`)), `${panel} in a file of its own`);
});

test("what a screen downloads (speed 2.11): few files instead of a file per icon; React and the router in a file with no app code, which a deploy doesn't replace; the entry is tiny; fonts are cached", () => {
  const assets = join(out, "static/assets");
  const js = readdirSync(assets).filter((f) => f.endsWith(".js"));
  const named = (prefix) => js.filter((f) => f.startsWith(`${prefix}-`));
  assert.equal(named("framework").length, 1, js.join(", "));
  const framework = readFileSync(join(assets, named("framework")[0]), "utf8");
  assert.ok(framework.includes("react.element") || framework.includes("hydrateRoot"), "React is in it");
  assert.ok(!/[֐-׿]/.test(framework), "no app text in it: nothing of ours changes its name");
  assert.equal(named("icons").length, 1, "the icons in one file");
  const entry = js.filter((f) => /^index-[\w-]{8}\.js$/.test(f));
  assert.equal(entry.length, 1, entry.join(", "));
  assert.ok(statSync(join(assets, entry[0])).size < 2048, "the entry only starts the rest");
  const tiny = js.filter((f) => statSync(join(assets, f)).size < 1024);
  // release-1209: 12 → 16. A module screen's route file is only its address (module-boundary.test.mjs), so each is a tiny chunk that
  // loads the module's page: ext-po and ext-po_.$id (#478, ext_po) and trial-plants (#466, trial_demo) are new; and the number of small
  // `shared-*` chunks moves by one between builds of the same tree (14 and 15 seen locally), so one more of room.
  // 13.12 (#510): /setup/numbering's screen is now also the /start wizard's step 9, so its component moved to a chunk shared with /start and
  // the route file is only its address (like setup_.import): one more tiny chunk, 16 → 17 (CI saw 17 with four `shared-*`, locally 16 with three)
  // attendance (13.12, #527): the header's clock-scan button is a lazy socket of its module (mes-ui.tsx), and once the clock-link rules
  // (rules/code.ts) moved to a chunk the login screen shares, the button's own chunk fell under 1KB (998 bytes): 17 → 18. main CI saw 18
  // tiny files after #527 (run 49126923960); the PR's own build saw 17
  assert.ok(tiny.length <= 18, `${tiny.length} files under 1KB: ${tiny.join(", ")}`);
  // 130 from 17.11; the app grew to 131 on CI with the supplier portal (#197, 25.11) while every other check here held. A file per icon
  // would add hundreds (the icons have their own check above, and tiny files theirs), so the cap only catches a real split: 140.
  // PURCHASING-V2 (2.12, #309/#315): four new module screens (requisitions, suppliers, supplier card, receive by scan), the board
  // socket on the job card and their shared chunk add about 7 files at real routes; the cap moves with them: 150
  // release-1209 (9.12): new screens at real routes — /start and /start/verify (#469), /platform/plants (#465), /platform/issues and the help
  // panel (#479), /ext-po and /ext-po/$id (#478), /hours, /punch and /punch/enroll (#461), the setup fields and printers steps (#473, #475):
  // 160 files; the cap moves with them: 170
  // settings option A (14.12.2026, phases 2–7): each settings item loads only when opened (lazy, routes/_app/manage.tsx), and the items
  // that came out of other tabs or screens are files of their own — the Hashavshevet connection, the print queue, purge, /orders, agent
  // phones, WhatsApp signing, the plant stamp, work hours, numbering / import inside settings, the intake learning cards (phase 7). The
  // branch before phase 7 built 177 files here, phase 7 178; a file per icon would still add hundreds: 185
  assert.ok(js.length <= 185, `${js.length} files`);

  const routes = JSON.parse(readFileSync(join(out, "config.json"), "utf8")).routes;
  const fonts = routes.find((r) => r.src === "/fonts/(.*)");
  assert.match(fonts?.headers?.["cache-control"] ?? "", /immutable/, "fonts aren't asked about on every load");
  assert.equal(fonts.continue, true);
});

// האתר כולו נפל ב־25.11 (אחרי #210) על "Cannot read properties of undefined (reading 'itemName')": קבצי shared מייבאים זה את זה במעגל, ומודול
// שקרא טבלה ממודול אחר כבר בטעינה (hash-guard: IMOVEIN.itemName.len) קיבל undefined כשהקובץ שלו נטען לפני הקובץ של הטבלה. tsc, הבדיקות והבנייה
// עברו. כאן כל קובץ נטען כנקודת כניסה, בתהליך משלו (סדר הטעינה תלוי בקובץ הראשון): קובץ שנופל בטעינה מפיל מסך
test("every browser chunk loads as the first one: no module reads another chunk's value before it exists (the site-down of 25.11)", async () => {
  const assets = join(out, "static/assets");
  const chunks = readdirSync(assets).filter((name) => name.endsWith(".js"));
  assert.ok(chunks.length > 50, `${chunks.length} chunks`);
  const load = (name) =>
    new Promise((done) => {
      const child = spawn(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(new URL(`file://${join(assets, name)}`).href)})`], { stdio: ["ignore", "ignore", "pipe"] });
      let err = "";
      child.stderr.on("data", (chunk) => (err += chunk));
      const timer = setTimeout(() => child.kill(), 30_000);
      child.on("close", (code) => {
        clearTimeout(timer);
        done(code === 0 ? "" : `${name}: ${(err.match(/\n(\w*Error[^\n]*)/) ?? [])[1] ?? err.slice(0, 200) ?? "killed"}`);
      });
    });
  const failed = [];
  for (let i = 0; i < chunks.length; i += 8) failed.push(...(await Promise.all(chunks.slice(i, i + 8).map(load))).filter(Boolean));
  assert.deepEqual(failed, []);
});

test("build with no Sentry env: the built server answers /login", async () => {
  const func = files(join(out, "functions")).find((f) => /__server\.func[\\/]index\.mjs$/.test(f));
  assert.ok(func, "server function");
  const port = 8097;
  const runner = `import { createServer } from "node:http";
const mod = await import(${JSON.stringify("file:///" + func.replace(/\\/g, "/"))});
const handler = mod.default?.fetch ?? mod.default;
createServer(async (req, res) => {
  const r = await handler(new Request("http://127.0.0.1:${port}" + req.url, { headers: req.headers }));
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
}).listen(${port}, () => console.log("ready"));`;
  const env = { ...process.env, NODE_ENV: "production" };
  for (const key of Object.keys(env)) if (key.startsWith("SENTRY_") || key === "VITE_SENTRY_DSN" || key === "NEXT_PUBLIC_SENTRY_DSN" || key === "DATABASE_URL") delete env[key];
  const child = spawn("node", ["--input-type=module", "-e", runner], { cwd: work, env, stdio: ["ignore", "pipe", "pipe"] });
  let log = "";
  child.stderr.on("data", (d) => (log += d));
  let timer;
  try {
    await new Promise((resolve, reject) => {
      child.stdout.on("data", (d) => String(d).includes("ready") && resolve());
      child.on("exit", (code) => reject(new Error(`server exited ${code}: ${log}`)));
      timer = setTimeout(() => reject(new Error(`no ready in 60s: ${log}`)), 60_000);
    });
    // השעון של "לא עלה" נעצר כשהשרת עלה: אחרת הוא החזיק את הבדיקה דקה שלמה אחרי שכבר עברה
    clearTimeout(timer);
    const res = await fetch(`http://127.0.0.1:${port}/login`);
    const html = await res.text();
    assert.equal(res.status, 200, html.slice(0, 500));
    assert.ok(html.includes("GOLD FLOW"), "our page");
    assert.ok(!html.includes("grok.com"), "no outside script on the page (speed 2.11: it did nothing and opened a connection on every page)");
    // /login: מסך שלא נוגע במסד, והשרת כאן בלי מסד
    const preloads = html.match(/rel="modulepreload"/g)?.length ?? 0;
    assert.ok(preloads > 2 && preloads <= 15, `/login asks for ${preloads} code files first (it was 22)`);
  } finally {
    clearTimeout(timer);
    child.kill();
  }
});

// מזהים קריאים לפעולות שרת (מפרט 05A): file.function.hash6 בקוד שבדפדפן, ולא גיבוב של 64 תווים. רק תווים בטוחים לכתובת
test("server function ids are readable (file.function.hash) and URL-safe in the browser chunks; no SHA-256 ids are left", () => {
  const js = files(join(out, "static")).filter((f) => f.endsWith(".js"));
  const text = js.map((f) => readFileSync(f, "utf8")).join("\n");
  const ids = new Set(text.match(/\b[a-z][a-z0-9-]*\.[A-Za-z][A-Za-z0-9_]*\.[0-9a-f]{6}\b/g) ?? []);
  assert.ok(ids.size > 100, `readable ids found: ${ids.size}`);
  for (const id of ids) assert.match(id, /^[A-Za-z0-9._-]+$/, id);
  assert.deepEqual([...new Set(text.match(/"[0-9a-f]{64}"/g) ?? [])], [], "no hashed ids");
});
