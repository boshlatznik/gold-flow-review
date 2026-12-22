// The files module (docs/specs/gold-flow-server.md §5, §10; stage 10): a read-only mirror of the site's files (Vercel Blob) on this
// computer, and the nightly read-only export of the plant's working tables, kept 7 days (gold-server-host.md §7, option B). The site
// stays the source of truth: this module only GETs /api/server/files, with this computer's token, and writes nothing back.
//
//   settings.files = { mode: "watch" | "live", everyMin: 15, workHours: [6, 20], exportHour: 2, maxPerPass: 2000, fullWalkHours: 24,
//                      export: true, dataDir?, capGb? }
//   • watch (the default, "off until the sizes are known", gold-server-host.md §6): once at start and then once a day it only COUNTS
//     what the site holds and what this mirror lacks, and reports it. Nothing is downloaded and no export is made.
//   • live: every `everyMin` minutes inside work hours (and once every 6 hours outside them) it takes what is new; once a day it walks
//     the whole list; at `exportHour` it makes the day's export if there is none. It stops at the cap (100 GB) or when the drive would
//     be left with less than 10 GB, and reports error "disk".
// A reason is reported as `why` (the supervisor owns `error`). It reports files, bytes, the site's own counts, the last sync, the last export day and the last error to the core (→ hello → the
// site's ניהול ← שרתים). Every message goes through the core's redaction.
import { onSiteToken, onStop, reportState, settings, siteFetch } from "../module-runtime.mjs";
import { createMirror } from "../files-mirror.mjs";
import { freeBytes, storageRoot } from "../storage.mjs";

const s = settings();
const mode = s.mode === "live" ? "live" : "watch";
const everyMin = Math.max(1, Number(s.everyMin) || 15);
const [from, to] = Array.isArray(s.workHours) && s.workHours.length === 2 ? s.workHours.map(Number) : [6, 20];
const exportHour = Number.isInteger(s.exportHour) ? s.exportHour : 2;
const fullWalkMs = Math.max(1, Number(s.fullWalkHours) || 24) * 3600_000;
const root = storageRoot(s);
const say = (code, msg) => console.log(`${code} ${msg}`);

const facts = { state: "starting", mode, files: 0, bytes: 0, capBytes: root.capBytes, remoteFiles: 0, remoteBytes: 0, lastSyncAt: null, exportDay: "", why: "" };
const report = () => reportState({ ...facts, exportDay: facts.exportDay || null, why: facts.why || undefined });

if (!root.dir) {
  facts.state = "error";
  facts.why = "no data folder: the setup has not chosen one for this computer";
  report();
  const idle = setInterval(() => {}, 1 << 30);
  onStop(() => clearInterval(idle));
} else {
  const mirror = createMirror({
    site: (path) => siteFetch(path, { method: "GET" }),
    dir: root.dir,
    capBytes: root.capBytes,
    guardBytes: s.guardGb ? Number(s.guardGb) * 1024 ** 3 : undefined,
    free: () => freeBytes(root.dir),
    log: say,
  });
  let stopping = false;
  let running = false;
  let lastFull = 0;
  let lastWatch = 0;
  let lastOutside = 0;
  let hasToken = false;
  onStop(() => {
    stopping = true;
  });

  const refreshFromDisk = () => {
    const c = mirror.check();
    facts.files = c.files;
    facts.bytes = c.bytes;
    if (c.bad.length) facts.why = `${c.bad.length} mirrored files are missing or changed on disk`;
  };

  const localDay = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const inWorkHours = (d) => d.getHours() >= from && d.getHours() < to;

  async function tick() {
    if (running || stopping || !hasToken) return;
    running = true;
    const at = new Date();
    try {
      if (mode === "watch") {
        if (Date.now() - lastWatch < 24 * 3600_000 && lastWatch) return;
        facts.state = "watch";
        const p = await mirror.plan();
        lastWatch = Date.now();
        Object.assign(facts, { remoteFiles: p.remoteFiles, remoteBytes: p.remoteBytes, why: "" });
        refreshFromDisk();
        say("FILES_PLAN", `the site holds ${p.remoteFiles} files, ${p.remoteBytes} bytes; ${p.missing} files (${p.missingBytes} bytes) are not mirrored here; nothing was downloaded (watch)`);
        return;
      }
      const due = inWorkHours(at) || Date.now() - lastOutside > 6 * 3600_000;
      if (due) {
        if (!inWorkHours(at)) lastOutside = Date.now();
        facts.state = "syncing";
        report();
        const full = Date.now() - lastFull > fullWalkMs;
        const r = await mirror.sync({ full, maxFiles: Number(s.maxPerPass) || 2000, stop: () => stopping });
        if (full && r.clean) lastFull = Date.now();
        facts.lastSyncAt = new Date().toISOString();
        facts.why = r.disk ? `disk: ${r.disk === "cap" ? "the 100 GB cap is reached" : "less than 10 GB would be left free"}` : r.errors.length ? `${r.errors.length} files failed: ${r.errors[0]}` : "";
        facts.state = r.disk || r.errors.length ? "error" : "running";
        say("FILES_SYNC", `listed ${r.listed}, downloaded ${r.downloaded} (${r.bytes} bytes), ${r.errors.length} failed, ${r.remaining} left${r.disk ? `, stopped: ${r.disk}` : ""}`);
        refreshFromDisk();
        const v = mirror.verifySample(20);
        if (v.bad.length) facts.why = `${v.bad.length} of ${v.checked} sampled files no longer match their checksum`;
      }
      if (s.export !== false && at.getHours() >= exportHour && mirror.lastExportDay() !== localDay(at)) {
        try {
          const e = await mirror.runExport(localDay(at), { stop: () => stopping });
          mirror.pruneExports();
          facts.exportDay = mirror.lastExportDay();
          say("EXPORT_DONE", `${e.day}: ${Object.entries(e.tables ?? {}).map(([t, v]) => `${t} ${v.rows}`).join(", ")}`);
        } catch (e) {
          facts.why = e instanceof Error ? e.message : String(e);
          facts.state = "error";
          say("EXPORT_FAILED", facts.why);
        }
      }
    } catch (e) {
      facts.state = "error";
      facts.why = e instanceof Error ? e.message : String(e);
      say("FILES_FAILED", facts.why);
    } finally {
      running = false;
      report();
    }
  }

  facts.exportDay = mirror.lastExportDay();
  refreshFromDisk();
  facts.state = mode === "watch" ? "watch" : "running";
  report();
  onSiteToken(() => {
    hasToken = true;
    void tick();
  });
  const timer = setInterval(() => void tick(), mode === "watch" ? 3600_000 : everyMin * 60_000);
  onStop(() => clearInterval(timer));
}
