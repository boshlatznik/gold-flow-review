// The kiosk module (the owner 13.12.2026, plan item 1: the entrance clock QR moves from the XP's GoldFlowKiosk.exe into GOLD FLOW Server). The
// role "kiosk" (שעון כניסה) brings it. It:
//   • pulls the plant's entrance clocks and the site's time from GET /api/server/kiosks with this computer's token (every `everyMin`
//     minutes, and once when the token arrives), and keeps them on disk for a restart without internet (../kiosk-store.mjs);
//   • serves the clock pages on the local network, port 8788 (../kiosk-page.mjs): /kiosk/<id> without any script, /start/<id> that falls
//     back from GOLD SERVER to MAIN SERVER. The setup's role tick adds the firewall rule (host/src/Setup/KioskFirewall.cs).
//   settings.kiosk = { everyMin: 15, port: 8788, dataDir? }
// It reports its state (listening / waiting-site / error), the number of clocks, the clock offset and this computer's private IPv4
// address (`ip`: the site gives it to the plant's other clock servers for the entrance computer, which cannot find a server by name);
// never a secret.
import { createServer } from "node:http";
import { hostname, networkInterfaces } from "node:os";
import { join } from "node:path";
import { createKioskPage, KIOSK_PORT } from "../kiosk-page.mjs";
import { createKioskStore, lanIps } from "../kiosk-store.mjs";
import { onSiteToken, onStop, reportState, settings, siteFetch } from "../module-runtime.mjs";
import { storageRoot } from "../storage.mjs";

const s = settings();
const everyMs = Math.max(1, Number(s.everyMin) || 15) * 60_000;
const port = Number.isInteger(s.port) && s.port >= 1024 && s.port <= 65535 ? s.port : KIOSK_PORT;
const root = storageRoot(s);
const dataRoot = root.dir || process.env.GF_DATA_DIR || join(process.env.ProgramData || ".", "GOLD FLOW Server");
const say = (code, msg) => console.log(`${code} ${msg}`);

const store = createKioskStore({ site: (path) => siteFetch(path, { method: "GET" }), dir: join(dataRoot, "kiosk"), port, log: say });
const lanIp = () => {
  try {
    return lanIps(networkInterfaces())[0] ?? "";
  } catch {
    return "";
  }
};
const facts = { state: "starting", lan: "starting", port, lastPullAt: null, why: "" };
const report = () => reportState({ ...facts, ...store.facts(), ip: lanIp(), state: facts.lan === "listening" ? (store.data() ? "listening" : "waiting-site") : facts.lan === "error" ? "error" : facts.state, why: facts.why || undefined });

const handle = createKioskPage({ data: () => store.data(), now: () => store.now(), port, computer: () => hostname() });
const server = createServer({ headersTimeout: 10_000, requestTimeout: 15_000 }, (req, res) => {
  handle(req, res).catch(() => {
    if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
    res.end("error");
  });
});
server.maxHeadersCount = 50;
server.on("error", (e) => {
  facts.lan = "error";
  facts.why = `the entrance clock page could not listen on port ${port}: ${e.code ?? e.message}`;
  say("KIOSK_PAGE_FAILED", facts.why);
  report();
});
server.listen(port, () => {
  facts.lan = "listening";
  say("KIOSK_PAGE", `listening on port ${port} for the local network (${store.facts().devices} clocks)`);
  report();
});

let running = false;
async function pull() {
  if (running) return;
  running = true;
  try {
    const r = await store.pull();
    facts.lastPullAt = new Date().toISOString();
    facts.why = "";
    if (r.changed) say("KIOSK_LIST", `${r.devices} entrance clocks from the site`);
  } catch (e) {
    // no site is exactly when the kept list matters: the page keeps drawing by the last offset
    facts.why = (e instanceof Error ? e.message : String(e)).slice(0, 160);
    say("KIOSK_PULL_FAILED", facts.why);
  } finally {
    running = false;
    report();
  }
}

let timer = null;
report();
onSiteToken(() => {
  void pull();
  if (!timer) timer = setInterval(() => void pull(), everyMs);
});
onStop(
  () =>
    new Promise((resolve) => {
      if (timer) clearInterval(timer);
      server.close(() => resolve());
      setTimeout(resolve, 2000).unref?.();
    }),
);
