// בדיקת העשן מול שרת מזויף מקומי: כותרת אבטחה חסרה מכשילה אותה, ואתר תקין עובר (R5)
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const SMOKE = fileURLToPath(new URL("./smoke.mjs", import.meta.url));
const SECURITY = {
  "X-Frame-Options": "SAMEORIGIN",
  "Content-Security-Policy": "frame-ancestors 'self'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "same-origin",
};
const PAGE = '<html lang="he" dir="rtl"><head><script src="/assets/app.js"></script></head>GOLD FLOW GoldLetter אטלס</html>';

/** אתר מזויף שעונה לכל מה שבדיקת העשן שואלת. drop(path) אומר איזו כותרת להשמיט בנתיב */
async function runSmoke(drop = () => null) {
  const server = createServer((req, res) => {
    const headers = { ...SECURITY };
    const dropped = drop(req.url);
    if (dropped) delete headers[dropped];
    if (req.url === "/api/auth/ok") res.writeHead(200, headers).end('{"ok":true}');
    else if (req.url === "/api/print-agent/hello") res.writeHead(401, headers).end("מפתח סוכן לא תקף");
    else res.writeHead(200, headers).end(PAGE);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const env = { ...process.env };
  delete env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const child = spawn(process.execPath, [SMOKE, `http://127.0.0.1:${server.address().port}`], { env });
  let output = "";
  child.stdout.on("data", (d) => (output += d));
  const code = await new Promise((resolve) => child.on("exit", resolve));
  server.close();
  return { code, output };
}

test("smoke passes on a site that sends the security headers", async () => {
  const { code, output } = await runSmoke();
  assert.equal(code, 0, output);
});

test("smoke fails when a page misses a security header, and names it", async () => {
  const { code, output } = await runSmoke((path) => (path === "/login" ? "X-Frame-Options" : null));
  assert.equal(code, 1, output);
  assert.match(output, /\/login: x-frame-options = null/);
});

test("smoke fails when a built asset misses a security header", async () => {
  const { code, output } = await runSmoke((path) => (path === "/assets/app.js" ? "X-Content-Type-Options" : null));
  assert.equal(code, 1, output);
  assert.match(output, /\/assets\/app\.js: x-content-type-options = null/);
});
