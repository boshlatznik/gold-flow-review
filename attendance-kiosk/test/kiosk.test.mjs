// Tests of the two attendance displays: the XP exe (C#, built with mono against the .NET 2.0 references) and kiosk.html (ES3 for IE8).
// Both must give the contract's golden codes, the same QR matrix, and a QR that a decoder reads back to the exact URL.
// Run: npm ci --prefix attendance-kiosk --ignore-scripts && node --test attendance-kiosk/test/
// Without mcs the C# parts are skipped, unless GF_REQUIRE_MONO=1 (the CI job sets it).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";
import { build, haveMcs, sourcesHash, version, ZIP_NAME } from "../build.mjs";

const require = createRequire(import.meta.url);
const jsQR = require("jsqr");
const acorn = require("acorn");
const here = join(dirname(fileURLToPath(import.meta.url)), "..");
const root = join(here, "..");

const SECRET = "AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8"; // bytes 00 01 02 ... 1f: the contract's test secret, not a real one
const VECTORS = [
  [1796745600, 119783040, "61676527"],
  [1796745614, 119783040, "61676527"],
  [1796745615, 519000020, "74237817"],
  [1797000000, 119800000, "47613178"],
];
const CONFIG = (extra = "") => `id=gate1\r\nsecret=${SECRET}\r\nurl=https://gold-mes.vercel.app/punch\r\nplant=Test plant\r\n${extra}`;

const needMono = haveMcs() || process.env.GF_REQUIRE_MONO === "1";
const skip = needMono ? false : "mcs (mono) not installed";
// mono says on stdout that it has no CLR 2.0 and runs the exe on its own 4.x: those two lines are not output of the tool
const mono = (exe, ...args) =>
  execFileSync("mono", [exe, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
    .split("\n")
    .filter((l) => !/^WARNING: The runtime version supported|^Using default runtime/.test(l))
    .join("\n")
    .trim();
let tools;
const getTools = async () => (tools ??= await build(mkdtempSync(join(tmpdir(), "gf-kiosk-build-"))));

// ---- the page's code, run in a sandbox with no document ----
const html = readFileSync(join(here, "kiosk.html"), "utf8");
const scripts = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1]);
function loadPage({ config, now, document } = {}) {
  let code = scripts.join("\n;\n");
  if (config) code = code.replace(/\/\*KIOSK_CONFIG\*\/[\s\S]*?\/\*END\*\//, `/*KIOSK_CONFIG*/ var KIOSK = ${JSON.stringify(config)}; /*END*/`);
  const intervals = [];
  const sandbox = { window: { setInterval: (fn) => intervals.push(fn) }, Math, String, Array, Date: now ? class extends Date { constructor() { super(now * 1000); } } : Date };
  if (document) sandbox.document = document;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  return { GFK: sandbox.GFK, sandbox, intervals };
}

function decode(matrix) {
  const scale = 6, quiet = 4, n = matrix.length, side = (n + quiet * 2) * scale;
  const px = new Uint8ClampedArray(side * side * 4).fill(255);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++)
      if (matrix[y][x])
        for (let dy = 0; dy < scale; dy++)
          for (let dx = 0; dx < scale; dx++) {
            const i = (((y + quiet) * scale + dy) * side + (x + quiet) * scale + dx) * 4;
            px[i] = px[i + 1] = px[i + 2] = 0;
          }
  return jsQR(px, side, side)?.data ?? null;
}
// the page runs in another realm: its arrays are copied to this realm's before deepEqual
const plain = (m) => (m ? Array.from(m, (r) => Array.from(r)) : m);
const rows = (out) => out.split("\n").filter((l) => /^[01]+$/.test(l)).map((l) => [...l].map((c) => c === "1"));

test("the page: golden codes (fixed clock)", () => {
  const { GFK } = loadPage();
  for (const [unix, step, code] of VECTORS) {
    assert.equal(GFK.stepOf(unix), step);
    assert.equal(GFK.codeFor(SECRET, step), code, `unix ${unix}`);
  }
  assert.equal(GFK.qrText({ id: "gate1", secret: SECRET, url: "https://gold-mes.vercel.app/punch" }, 1796745615), "https://gold-mes.vercel.app/punch?k=gate1&t=519000020&c=74237817");
  assert.equal(GFK.codeFor("AAEC", 1), null, "a secret that is not 32 bytes gives no code");
});

test("the page: SHA-256 and HMAC agree with node's crypto (padding edge lengths)", async () => {
  const { createHmac } = await import("node:crypto");
  const { GFK } = loadPage();
  for (const len of [0, 1, 55, 56, 63, 64, 65, 119, 120, 200]) {
    const bytes = Array.from({ length: len }, (_, i) => (i * 7 + 3) & 255);
    assert.equal(Buffer.from(GFK.sha256(bytes)).toString("hex"), createHash("sha256").update(Buffer.from(bytes)).digest("hex"), `sha256 of ${len} bytes`);
    const key = Array.from({ length: 32 }, (_, i) => i);
    assert.equal(Buffer.from(GFK.hmacSha256(key, bytes)).toString("hex"), createHmac("sha256", Buffer.from(key)).update(Buffer.from(bytes)).digest("hex"), `hmac of ${len} bytes`);
  }
});

test("the page: its QR decodes back to the exact URL, for every golden step", () => {
  const { GFK } = loadPage();
  for (const [unix] of VECTORS) {
    const url = GFK.qrText({ id: "gate1", secret: SECRET, url: "https://gold-mes.vercel.app/punch" }, unix);
    assert.equal(decode(GFK.qrMatrix(url)), url);
  }
});

test("the page: no external reference, ES3 only (parses with acorn ecmaVersion 3), no API Internet Explorer 8 lacks", () => {
  assert.ok(scripts.length >= 2);
  for (const s of scripts) acorn.parse(s, { ecmaVersion: 3 });
  assert.doesNotMatch(html, /https?:|\/\/[a-z0-9.-]+\.[a-z]{2,}|<link|<img|<iframe|<object|<embed|@import|url\(|\ssrc=|\shref=/i, "nothing is loaded from anywhere");
  const code = scripts.join("\n");
  for (const bad of [/\bcanvas\b/i, /\bJSON\b/, /\bPromise\b/, /\bfetch\b/, /addEventListener/, /Date\.now/, /\.trim\(/, /\.forEach\(/, /\.map\(/, /\.filter\(/, /\bXMLHttpRequest\b/, /\blocalStorage\b/, /\bsessionStorage\b/, /\bnavigator\b/, /=>/, /\blet\b/, /\bconst\b/, /`/, /\.\.\./])
    assert.doesNotMatch(code.replace(/\/\/.*$/gm, ""), bad, String(bad));
});

test("the page: the KIOSK block is the first thing in the page and a server can fill it by its markers", () => {
  const blocks = html.match(/\/\*KIOSK_CONFIG\*\/[\s\S]*?\/\*END\*\//g) ?? [];
  assert.equal(blocks.length, 1);
  assert.match(blocks[0], /var KIOSK = \{id:"",secret:"",url:"",plant:""\};/);
  assert.ok(html.indexOf("/*KIOSK_CONFIG*/") < html.indexOf("<div"), "before any content");
  const { GFK } = loadPage({ config: { id: "gate1", secret: SECRET, url: "https://gold-mes.vercel.app/punch", plant: "Test plant" } });
  assert.equal(GFK.codeFor(SECRET, 119783040), "61676527");
});

test("the page: draws the table grid of the QR, the clock, and an error when it has no config", () => {
  const make = () => {
    const els = {};
    const el = (id) => (els[id] ??= { id, style: {}, textContent: "", parentNode: { replaceChild: (n) => (els.replaced = n) } });
    return { els, document: { documentElement: { clientWidth: 1024 }, body: {}, getElementById: el, createElement: () => ({ set innerHTML(v) { this.html = v; this.firstChild = { html: v }; } }) } };
  };
  const ok = make();
  loadPage({ config: { id: "gate1", secret: SECRET, url: "https://gold-mes.vercel.app/punch", plant: "Test plant" }, now: 1796745615, document: ok.document });
  assert.equal(ok.els.plant.textContent, "Test plant");
  assert.match(ok.els.clock.textContent, /^\d\d:\d\d:\d\d$/);
  const cells = ok.els.replaced.html;
  const { GFK } = loadPage();
  const m = GFK.qrMatrix("https://gold-mes.vercel.app/punch?k=gate1&t=519000020&c=74237817");
  const n = m.length + 6;
  assert.equal((cells.match(/<td /g) ?? []).length, n * n, "a td per module and quiet zone");
  assert.equal((cells.match(/class="d"/g) ?? []).length, m.flat().filter(Boolean).length, "dark modules");
  assert.doesNotMatch(cells, /<canvas|<img/i);
  const bad = make();
  loadPage({ now: 1796745615, document: bad.document });
  assert.equal(bad.els.err.style.display, "block");
});

test("the exe: builds with C# 2.0 syntax against the .NET 2.0 references, no warnings", { skip }, async () => {
  const { exe } = await getTools();
  assert.ok(existsSync(exe));
});

test("C#: golden codes", { skip }, async () => {
  const { tool } = await getTools();
  for (const [unix, step, code] of VECTORS) assert.equal(mono(tool, "vector", SECRET, String(unix)), `${step} ${code}`);
});

test("C#: the 2.0-built tool also gives the golden codes when mono is forced to the CLR 4 (what Windows 10 / 11 does with the .config)", { skip }, async () => {
  const { tool } = await getTools();
  const out = (rt) =>
    execFileSync("mono", [`--runtime=${rt}`, tool, "vector", SECRET, "1796745615"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
      .split("\n")
      .filter((l) => /^\d+ \d{8}$/.test(l))[0];
  assert.equal(out("v4.0.30319"), "519000020 74237817");
  // Not covered: a real CLR 2.0 and a real Windows 10/11 loader reading GoldFlowKiosk.exe.config. Mono has neither.
});

test("C#: its QR decodes to the exact URL and equals the page's matrix", { skip }, async () => {
  const { tool } = await getTools();
  const dir = mkdtempSync(join(tmpdir(), "gf-kiosk-cfg-"));
  const cfg = join(dir, "kiosk.txt");
  writeFileSync(cfg, CONFIG());
  const { GFK } = loadPage();
  for (const [unix] of VECTORS) {
    const out = mono(tool, "qr", cfg, String(unix));
    const url = out.split("\n")[0].trim();
    assert.equal(url, GFK.qrText({ id: "gate1", secret: SECRET, url: "https://gold-mes.vercel.app/punch" }, unix));
    const m = rows(out);
    assert.equal(decode(m), url);
    assert.deepEqual(m, plain(GFK.qrMatrix(url)), "same matrix as the page");
  }
});

test("C#: every QR version 1-10 decodes and matches the page (text lengths around each capacity)", { skip }, async () => {
  const { tool } = await getTools();
  const { GFK } = loadPage();
  const caps = [14, 26, 42, 62, 84, 106, 122, 152, 180, 213];
  for (const cap of caps)
    for (const len of [cap, cap - 5]) {
      const text = Array.from({ length: len }, (_, i) => "abcdefghij0123456789ABCDEF-_.~"[(i * 7) % 29]).join("");
      const m = rows(mono(tool, "text", text));
      assert.equal(decode(m), text, `length ${len}`);
      assert.deepEqual(m, plain(GFK.qrMatrix(text)), `page matrix, length ${len}`);
    }
  assert.equal(GFK.qrMatrix("x".repeat(214)), null, "too long for the encoder is reported, not drawn wrong");
});

test("C#: an id with spaces or Hebrew is percent-encoded the same way in the exe and in the page", { skip }, async () => {
  const { tool } = await getTools();
  const dir = mkdtempSync(join(tmpdir(), "gf-kiosk-cfg-"));
  const cfg = join(dir, "kiosk.txt");
  writeFileSync(cfg, `id=a b&c\u05D0\r\nsecret=${SECRET}\r\nurl=https://gold-mes.vercel.app/punch\r\n`);
  const out = mono(tool, "qr", cfg, "1796745600");
  assert.equal(out.split("\n")[0].trim(), "https://gold-mes.vercel.app/punch?k=a%20b%26c%D7%90&t=119783040&c=61676527");
  const { GFK } = loadPage();
  assert.equal(GFK.qrText({ id: "a b&c\u05D0", secret: SECRET, url: "https://gold-mes.vercel.app/punch" }, 1796745600), out.split("\n")[0].trim());
});

test("C#: kiosk.txt - CRLF, size, and what is refused", { skip }, async () => {
  const { tool } = await getTools();
  const dir = mkdtempSync(join(tmpdir(), "gf-kiosk-cfg-"));
  const check = (text) => {
    const f = join(dir, "kiosk.txt");
    if (text !== null) writeFileSync(f, text);
    try {
      return mono(tool, "config", text === null ? join(dir, "nope.txt") : f);
    } catch (e) {
      return String(e.stdout ?? "").split("\n").filter((l) => /^(ok|error)/.test(l)).join("").trim();
    }
  };
  assert.equal(check(CONFIG()), "ok id=gate1 size=220 plant=Test plant");
  assert.equal(check(CONFIG("size=300\r\n")), "ok id=gate1 size=300 plant=Test plant");
  assert.equal(check(CONFIG("size=5\r\n")), "ok id=gate1 size=220 plant=Test plant", "a silly size is ignored");
  assert.equal(check(CONFIG().replace(/\r\n/g, "\n")), "ok id=gate1 size=220 plant=Test plant", "LF works too");
  assert.equal(check(`\uFEFF${CONFIG()}`), "ok id=gate1 size=220 plant=Test plant", "a BOM is ignored");
  assert.match(check(null), /^error: kiosk.txt missing/);
  assert.match(check(CONFIG().replace(SECRET, "AAEC")), /^error: .*secret/);
  assert.match(check(CONFIG().replace(/id=gate1\r\n/, "")), /^error: .*id/);
  assert.match(check(CONFIG().replace("https://", "ftp://")), /^error: .*url/);
});

test("the exe's source stays on what Windows XP has: C# 2.0, nothing from .NET 3.5+, no network, nothing outside the exe's folder", () => {
  const src = ["QrEncoder.cs", "KioskCode.cs", "Program.cs"].map((f) => readFileSync(join(here, "src", f), "utf8")).join("\n");
  for (const bad of [/System\.Linq/, /System\.Net/, /System\.Web/, /WebClient/, /Socket/, /\bTask\b/, /System\.Core/, /\basync\b/, /\bawait\b/, /\bdynamic\b/, /Registry\.(Set|Create)|SetValue\(/, /Process\.Start/, /Environment\.GetFolderPath/])
    assert.doesNotMatch(src, bad, String(bad));
  assert.match(src, /WS_EX_NOACTIVATE\s*=\s*0x08000000/);
  assert.match(src, /WS_EX_TOOLWINDOW\s*=\s*0x00000080/);
  assert.match(src, /topTimer\.Interval = 5000/, "TopMost re-asserted every 5 s");
  assert.match(src, /ShowInTaskbar = false/);
  assert.match(src, /kiosk-pos\.txt/);
  assert.match(src, /MessageBoxButtons\.YesNo/, "Exit asks to confirm");
  assert.doesNotMatch(src, /[^ -~\s]/, "ASCII source with \\u escapes: an old compiler does not misread the encoding");
});

test("published files: the exe and page in public/attendance-kiosk/ are the build of this source (run `node attendance-kiosk/build.mjs --publish`)", () => {
  const out = join(root, "public/attendance-kiosk");
  const manifest = JSON.parse(readFileSync(join(out, "manifest.json"), "utf8"));
  assert.equal(manifest.version, version());
  assert.equal(manifest.sourcesSha256, sourcesHash(), "the sources changed after the last --publish");
  const exe = readFileSync(join(out, "GoldFlowKiosk.exe"));
  assert.equal(createHash("sha256").update(exe).digest("hex"), manifest.exeSha256);
  assert.equal(readFileSync(join(out, "kiosk.html"), "utf8"), html, "kiosk.html is the same file");
  // the config sits next to the exe, with the same name + ".config", and its hash is in the manifest
  const config = readFileSync(join(out, "GoldFlowKiosk.exe.config"));
  assert.equal(createHash("sha256").update(config).digest("hex"), manifest.configSha256);
  assert.deepEqual(config, readFileSync(join(here, "GoldFlowKiosk.exe.config")));
  // the zip carries exe + config + example, byte for byte, so the two files can never be downloaded apart
  const zipBuf = readFileSync(join(out, ZIP_NAME));
  assert.equal(createHash("sha256").update(zipBuf).digest("hex"), manifest.zipSha256);
  const listing = execFileSync("unzip", ["-Z1", join(out, ZIP_NAME)], { encoding: "utf8" }).trim().split("\n").sort();
  assert.deepEqual(listing, ["GoldFlowKiosk.exe", "GoldFlowKiosk.exe.config", "kiosk.example.txt"]);
  for (const name of listing) assert.deepEqual(execFileSync("unzip", ["-p", join(out, ZIP_NAME), name], { maxBuffer: 1 << 26 }), readFileSync(join(out, name)), `${name} in the zip`);
  assert.ok(exe.includes(Buffer.from("v2.0.50727")), "runs on the CLR 2.0 of Windows XP");
  assert.ok(!exe.includes(Buffer.from("v4.0.30319")), "does not ask for .NET 4");
  assert.equal(exe.slice(0, 2).toString(), "MZ");
  assert.match(readFileSync(join(here, "src/Program.cs"), "utf8"), new RegExp(`Version = "${version().replace(/\./g, "\\.")}"`), "the exe says the version of version.json");
});

test("GoldFlowKiosk.exe.config: the CLR 2.0 first, the CLR 4 as the fallback, so the same exe runs on XP .. Windows 11 with nothing to install", () => {
  const cfg = readFileSync(join(here, "GoldFlowKiosk.exe.config"), "utf8");
  const versions = [...cfg.matchAll(/<supportedRuntime\s+version="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(versions, ["v2.0.50727", "v4.0"], "2.0 first (XP, 7, anyone with .NET 3.5), 4.0 after it (10 and 11 without .NET 3.5)");
  assert.match(cfg, /<startup>[\s\S]*<\/startup>/);
  assert.doesNotMatch(cfg, /useLegacyV2RuntimeActivationPolicy|sku=/, "no setting that needs a newer or an older runtime than the exe asks for");
});

test("the exe's source: DPI aware only on Vista and later (XP has no entry point), sized in physical pixels, kept inside a screen's working area", () => {
  const src = readFileSync(join(here, "src/Program.cs"), "utf8");
  assert.match(src, /SetProcessDPIAware\(\)/);
  assert.match(src, /Environment\.OSVersion\.Version\.Major < 6\) return;[\s\S]*?SetProcessDPIAware\(\)[\s\S]*?catch \(EntryPointNotFoundException\)/, "guarded by the OS version and by the missing entry point");
  assert.ok(src.indexOf("MakeDpiAware(); // before any window") < src.indexOf("Application.EnableVisualStyles"), "before any window exists");
  assert.match(src, /AutoScaleMode = AutoScaleMode\.None/);
  assert.match(src, /all\[i\]\.WorkingArea/, "per screen, without the taskbar");
  assert.match(src, /KeepOnScreenAndTop/);
});

// ---- the page in a real, current browser (Chromium) ----
let chromium = null;
try {
  chromium = require("playwright").chromium;
} catch {
  // not installed
}
const needBrowser = chromium && (existsSync(chromium.executablePath()) || process.env.GF_REQUIRE_BROWSER === "1");
const skipBrowser = needBrowser || process.env.GF_REQUIRE_BROWSER === "1" ? false : "Chromium (playwright) not installed";

test("the page in Chromium: draws the QR, it decodes to the exact URL, it fits the screen, it refreshes at the next 15 s step", { skip: skipBrowser }, async () => {
  const config = { id: "gate1", secret: SECRET, url: "https://gold-mes.vercel.app/punch", plant: "Test plant" };
  const filled = html.replace(/\/\*KIOSK_CONFIG\*\/[\s\S]*?\/\*END\*\//, `/*KIOSK_CONFIG*/ var KIOSK = ${JSON.stringify(config)}; /*END*/`);
  const browser = await chromium.launch(process.env.GF_CHROMIUM ? { executablePath: process.env.GF_CHROMIUM } : {});
  try {
    for (const [width, height] of [[1280, 720], [1024, 768], [800, 600], [1920, 1080]]) {
      const page = await browser.newPage({ viewport: { width, height } });
      const problems = [];
      page.on("pageerror", (e) => problems.push(String(e)));
      page.on("console", (m) => m.type() === "error" && problems.push(m.text()));
      const requests = [];
      page.on("request", (r) => requests.push(r.url()));
      await page.clock.install({ time: new Date(1796745615 * 1000) });
      await page.setContent(filled);
      const read = () =>
        page.evaluate(() => {
          const t = document.getElementById("qr");
          const rows = [];
          for (const tr of t.getElementsByTagName("tr")) rows.push(Array.from(tr.getElementsByTagName("td")).map((td) => td.className === "d"));
          const r = t.getBoundingClientRect();
          return { rows, box: { top: r.top, bottom: r.bottom, left: r.left, right: r.right }, cell: t.getElementsByTagName("td")[0].getBoundingClientRect().width, plant: document.getElementById("plant").textContent, clock: document.getElementById("clock").textContent, bodyH: document.documentElement.scrollHeight };
        });
      const first = await read();
      const quiet = 3;
      const trim = (m) => m.slice(quiet, m.length - quiet).map((r) => r.slice(quiet, r.length - quiet));
      const expectUrl = (unix) => loadPage().GFK.qrText(config, unix);
      assert.equal(decode(trim(first.rows)), expectUrl(1796745615), `${width}x${height}`);
      assert.equal(decode(trim(first.rows)), "https://gold-mes.vercel.app/punch?k=gate1&t=519000020&c=74237817");
      assert.equal(first.plant, "Test plant");
      assert.match(first.clock, /^\d\d:\d\d:\d\d$/);
      assert.ok(first.cell >= 2, `module at least 2 px: ${first.cell}`);
      assert.ok(first.box.left >= 0 && first.box.right <= width && first.box.bottom <= height, `inside the ${width}x${height} screen: ${JSON.stringify(first.box)}`);
      assert.ok(first.bodyH <= height + 1, `no scrolling at ${width}x${height}: ${first.bodyH}`);
      // 15 seconds later: the next step, a new code
      await page.clock.runFor(15000);
      const next = await read();
      assert.equal(decode(trim(next.rows)), expectUrl(1796745630), "refreshed at the next step");
      assert.notDeepEqual(next.rows, first.rows);
      assert.deepEqual(problems, []);
      assert.deepEqual(requests.filter((u) => !u.startsWith("about:") && !u.startsWith("data:")), [], "no network request");
      await page.close();
    }
    // no config: a red message, no QR
    const page = await browser.newPage();
    await page.setContent(html);
    assert.equal(await page.evaluate(() => document.getElementById("err").style.display), "block");
    await page.close();
  } finally {
    await browser.close();
  }
});
