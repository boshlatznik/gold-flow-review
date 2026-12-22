#!/usr/bin/env node
// Smoke run of the real print agent (public/print-agent/netiv-print-agent.ps1 -Once) on Windows PowerShell 5.1, as on the plant's
// computers (audit 10.12.2026 #6 #7 #16 #17). A fake site answers hello / jobs / result, a fake printer listens on a local port.
//   run 1: hello carries the version, the job is printed (the bytes reach the printer) and reported ok
//   run 2: the site hands out the same job again (its result was lost): it is not printed again, the result is sent again
// Windows only (print-agent-check.yml); elsewhere it says so and exits 0.
import { spawn } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createTcp } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

if (process.platform !== "win32") {
  console.log("print agent smoke: Windows only, skipped");
  process.exit(0);
}

const agentSrc = resolve("public/print-agent/netiv-print-agent.ps1");
const version = /^\$Version = "([^"]+)"/m.exec(readFileSync(agentSrc, "utf8"))[1];
const seen = [];
const state = { handOut: true };
const received = [];
const job = { id: "smoke-job-1", format: "raw", payload: Buffer.from("GOLD FLOW smoke\n").toString("base64"), copies: 1 };

const printer = createTcp((socket) => {
  const parts = [];
  socket.on("data", (d) => parts.push(d));
  socket.on("end", () => received.push(Buffer.concat(parts).toString()));
  socket.on("close", () => parts.length && !received.length && received.push(Buffer.concat(parts).toString()));
});
await new Promise((ok) => printer.listen(0, "127.0.0.1", ok));
job.target = `127.0.0.1:${printer.address().port}`;

const site = createServer((req, res) => {
  let body = "";
  req.on("data", (c) => (body += c));
  req.on("end", () => {
    const action = req.url.replace(/^\/api\/print-agent\//, "");
    const input = body ? JSON.parse(body) : {};
    seen.push({ action, input, auth: req.headers.authorization });
    res.setHeader("content-type", "application/json");
    if (action === "hello") return res.end(JSON.stringify({ ok: true, added: 0, matched: 0, latest: version }));
    // like the site: a job is handed out until its result arrives (run 2 hands it out once more, as if that result had been lost)
    if (action === "jobs") return res.end(JSON.stringify(state.handOut ? { job, wait: 1 } : { wait: 1 }));
    if (action === "result" && input.id === job.id) state.handOut = false;
    return res.end(JSON.stringify({ ok: true }));
  });
});
await new Promise((ok) => site.listen(0, "127.0.0.1", ok));
const server = `http://127.0.0.1:${site.address().port}`;

const dir = mkdtempSync(join(tmpdir(), "gf-pa-smoke-"));
copyFileSync(agentSrc, join(dir, "netiv-print-agent.ps1"));
writeFileSync(join(dir, "config.json"), JSON.stringify({ server, token: "npa_" + "0".repeat(48) }));

const checks = [];
const check = (ok, what) => checks.push({ ok: Boolean(ok), what });

// the agent runs as a child process; this event loop keeps answering as the fake site and printer
const runAsync = () =>
  new Promise((ok) => {
    const p = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", join(dir, "netiv-print-agent.ps1"), "-Dir", dir, "-Once"]);
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    const timer = setTimeout(() => p.kill(), 120_000);
    p.on("close", (code) => (clearTimeout(timer), ok({ code, out })));
  });

const first = await runAsync();
await new Promise((ok) => setTimeout(ok, 500));
const log = () => {
  try {
    return readFileSync(join(dir, "agent.log"), "utf8");
  } catch {
    return "";
  }
};
const hello = seen.find((s) => s.action === "hello");
const results1 = seen.filter((s) => s.action === "result");
check(first.code === 0, `run 1 ends with 0 (${first.code}) ${first.out.slice(-400)}`);
check(hello && hello.input.version === version, `hello carries the version ${version}`);
check(hello && hello.auth === `Bearer npa_${"0".repeat(48)}`, "the key goes in Authorization");
check(received.length === 1 && received[0].includes("GOLD FLOW smoke"), `the printer received the job once (${received.length})`);
check(results1.length === 1 && results1[0].input.ok === true && results1[0].input.id === job.id, "the result is reported ok");

state.handOut = true;
const second = await runAsync();
await new Promise((ok) => setTimeout(ok, 500));
const results2 = seen.filter((s) => s.action === "result");
check(second.code === 0, `run 2 ends with 0 (${second.code})`);
check(received.length === 1, `the same job handed out again is not printed again (${received.length} prints)`);
check(results2.length === 2 && results2[1].input.ok === true && results2[1].input.id === job.id, "its result is sent again");
check(/כבר הסתיימה כאן/.test(log()), "the log says it was not printed again");

site.close();
printer.close();
let failed = false;
for (const c of checks) {
  console.log(`${c.ok ? "OK  " : "FAIL"} ${c.what}`);
  if (!c.ok) failed = true;
}
if (failed) console.log(log());
process.exit(failed ? 1 : 0);
