// The offline module, stage 18 (offline 7a; docs/specs/gold-flow-server.md §9, §12; gold-server-host.md §8): a read-only copy of what
// the plant is working on, and the LAN page that shows it when the internet is down. Read only, everywhere: it only GETs
// /api/server/offline with this computer's token, writes only its own folder, and the page changes nothing (7b's queued actions are
// stage 19, with their own migration and their own yes).
//
//   settings.offline = { everyMin: 5, workHours: [6, 20], lan: false, port: 8787, keepDays: 7, dataDir?, capGb? }
//   • the copy: once when the token arrives, then every `everyMin` minutes inside work hours (none outside them: Neon may sleep);
//   • the page: only when `lan` is true (the setup's tick "מצב לא מקוון", which also adds the firewall rule) AND the host has handed
//     this module the sign-in code's hash (sealed with DPAPI by the setup, secrets\offline.bin). Without the hash it never listens.
// It reports the copy's time, counts and the page's state to the core (→ hello → ניהול ← שרתים). Never the code, never a hash.
import { createServer } from "node:http";
import { onSecret, onSiteToken, onStop, reportState, settings, siteFetch } from "../module-runtime.mjs";
import { createOfflineCopy } from "../offline-copy.mjs";
import { DEFAULT_PORT, checkAccess, createOfflinePage } from "../offline-page.mjs";
import { freeBytes, storageRoot } from "../storage.mjs";

const s = settings();
const everyMin = Math.max(1, Number(s.everyMin) || 5);
const [from, to] = Array.isArray(s.workHours) && s.workHours.length === 2 ? s.workHours.map(Number) : [6, 20];
const lanOn = s.lan === true;
const port = Number.isInteger(s.port) && s.port >= 1024 && s.port <= 65535 ? s.port : DEFAULT_PORT;
const root = storageRoot(s);
const say = (code, msg) => console.log(`${code} ${msg}`);

const facts = { state: "starting", lan: lanOn ? "waiting-code" : "off", port: lanOn ? port : null, snapshotAt: null, lastPullAt: null, day: null, jobs: 0, notes: 0, why: "" };
const report = () => reportState({ ...facts, why: facts.why || undefined });

if (!root.dir) {
  facts.state = "error";
  facts.why = "no data folder: the setup has not chosen one for this computer";
  report();
  const idle = setInterval(() => {}, 1 << 30);
  onStop(() => clearInterval(idle));
} else {
  const copy = createOfflineCopy({
    site: (path) => siteFetch(path, { method: "GET" }),
    dir: root.dir,
    capBytes: root.capBytes,
    guardBytes: s.guardGb ? Number(s.guardGb) * 1024 ** 3 : undefined,
    free: () => freeBytes(root.dir),
    keepDays: Number(s.keepDays) || undefined,
  });
  let stopping = false;
  let running = false;
  let hasToken = false;
  let access = null;
  let server = null;

  const fromDisk = () => {
    const snap = copy.latest();
    if (snap) Object.assign(facts, { snapshotAt: snap.at, day: snap.day, jobs: snap.jobs.length, notes: snap.notes.length });
  };

  async function pull(first = false) {
    if (running || stopping || !hasToken) return;
    const h = new Date().getHours();
    if (!first && (h < from || h >= to)) return;
    running = true;
    try {
      const r = await copy.pull();
      copy.prune();
      Object.assign(facts, { state: "running", snapshotAt: r.at, lastPullAt: new Date().toISOString(), day: r.day, jobs: r.jobs, notes: r.notes, why: "" });
      if (r.changed) say("OFFLINE_COPY", `${r.day}: ${r.jobs} jobs, ${r.notes} notes, ${r.bytes} bytes`);
    } catch (e) {
      // no internet is exactly when this module matters: the page keeps showing the last copy, and says how old it is
      facts.state = "error";
      facts.why = e instanceof Error ? e.message : String(e);
      say("OFFLINE_COPY_FAILED", facts.why);
    } finally {
      running = false;
      report();
    }
  }

  function listen() {
    if (!lanOn || server || stopping || !access) return;
    const handle = createOfflinePage({ snapshot: () => copy.latest(), access: () => access });
    server = createServer({ headersTimeout: 10_000, requestTimeout: 15_000 }, (req, res) => {
      handle(req, res).catch(() => {
        if (!res.headersSent) res.writeHead(500, { "content-type": "text/plain; charset=utf-8" });
        res.end("error");
      });
    });
    server.maxHeadersCount = 50;
    server.on("error", (e) => {
      facts.lan = "error";
      facts.why = `the offline page could not listen on port ${port}: ${e.code ?? e.message}`;
      say("OFFLINE_PAGE_FAILED", facts.why);
      server = null;
      report();
    });
    server.listen(port, () => {
      facts.lan = "listening";
      say("OFFLINE_PAGE", `listening on port ${port} for the local network`);
      report();
    });
  }

  let timer = null;
  onStop(
    () =>
      new Promise((resolve) => {
        stopping = true;
        if (timer) clearInterval(timer);
        if (server) server.close(() => resolve());
        else resolve();
        setTimeout(resolve, 2000).unref?.();
      }),
  );

  fromDisk();
  facts.state = facts.snapshotAt ? "running" : "waiting-token";
  report();
  onSecret("offline", (v) => {
    access = checkAccess(v);
    if (!access) {
      facts.lan = lanOn ? "waiting-code" : "off";
      facts.why = "the offline page's code from the setup is not valid";
      report();
      return;
    }
    listen();
  });
  onSiteToken(() => {
    hasToken = true;
    void pull(true);
  });
  timer = setInterval(() => void pull(), everyMin * 60_000);
}
