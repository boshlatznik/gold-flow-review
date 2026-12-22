// The whatsapp module (docs/specs/gold-flow-server.md §5, §10; stage 6, the CTO's "stage 7"): the meals WhatsApp standby, the linked
// device that keeps the lunch automation working when the bots' computer is down. It is host 1.2.3's code, unchanged: this file only
// starts it (public/gold-host/whatsapp/whatsapp.mjs and worker.mjs are imported as they are, bundled, and that folder stays frozen).
//
//   settings.whatsapp = { mode: "watch" | "live", workerId: "gold-server", connect: true }
//   • watch (the default): reports "watch" and does nothing else. Two processes must never hold the same linked-device session, so the
//     module goes live only through the cutover (GoldFlowServer.exe cutover whatsapp), which first stops host 1.2.3's task.
//   • live: waits for its worker key (gfw_…) from the host (DPAPI on disk, given over the core's stdin and IPC, memory only), then runs
//     1.2.3's connection and job loop with it. The site's relay decides when it takes jobs (only while the primary is silent).
//   • connect: false — the cutover's dry run: everything but the WhatsApp connection.
// The code to scan is shown locally (reportQr → the status window) and, as in 1.2.3, sent to the site while there is no link.
import { mkdir, readdir, stat, unlink } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";
import { onSecret, onStop, reportQr, reportState, settings } from "../module-runtime.mjs";
import { GROUPS_CHAT, groupsAsMessages } from "../wa-groups.mjs";

const s = settings();
const mode = s.mode === "live" ? "live" : "watch";
const WORKER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
let workerId = WORKER_ID.test(String(s.workerId ?? "")) ? String(s.workerId) : "gold-server";
const dataRoot = process.env.GF_DATA_DIR || join(process.env.ProgramData || ".", "GOLD FLOW Server");
const DATA = join(dataRoot, "whatsapp");
export const WORKER_KEY = /^gfw_[0-9a-f]{48}$/;

/** 1.2.3's states → the program's (the status window, hello, the health gate) */
export const STATE_OF = { connecting: "connecting", waiting_qr: "waiting-scan", connected: "connected", logged_out: "waiting-scan" };

let started = false;
const keepAlive = setInterval(() => {}, 1 << 30);
onStop(() => clearInterval(keepAlive));

async function prune(dir, days) {
  for (const f of await readdir(dir).catch(() => [])) {
    const p = join(dir, f);
    const st = await stat(p).catch(() => null);
    if (st?.isFile() && Date.now() - st.mtimeMs > days * 86_400_000) await unlink(p).catch(() => {});
  }
}

async function goLive({ key, site }) {
  if (started) return;
  if (!WORKER_KEY.test(String(key ?? "")) || !/^https?:\/\//.test(String(site ?? ""))) {
    reportState({ state: "refused", why: "the worker key or the site from the host is not valid" });
    return;
  }
  started = true;
  // 1.2.3 reads these at load: set before its modules are evaluated (the imports below are lazy)
  process.env.MEALS_WA_RELAY_TOKEN = key;
  process.env.GOLD_FLOW_URL = site;
  process.env.WORKER_ID = workerId;
  process.env.MEALS_WA_DATA = DATA;
  process.env.MEALS_WA_LOGS = join(dataRoot, "logs");
  const wa = await import("../../../../public/gold-host/whatsapp/whatsapp.mjs");
  const worker = await import("../../../../public/gold-host/whatsapp/worker.mjs");
  await mkdir(join(DATA, "media"), { recursive: true });
  await prune(join(DATA, "media"), 3);
  if (!(await wa.takeLock(join(DATA, "worker.lock")))) {
    reportState({ state: "refused", why: "another copy holds the WhatsApp lock on this computer" });
    return;
  }
  const store = new wa.Store(join(DATA, "store.json"));
  await store.load();
  setInterval(() => void store.save().catch(() => {}), 30_000).unref();
  onStop(() => store.save().catch(() => {}));

  const report = (state, qr) => {
    reportState({ state: STATE_OF[state] ?? state, worker: workerId });
    reportQr(state === "waiting_qr" && qr ? qr : null);
    void worker
      .api("/api/meals-relay/status", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ state, qr, version: wa.VERSION, computer: hostname() }) })
      .then((r) => r.body?.cancel?.())
      .catch((e) => console.error(`[meals-wa] status: ${e instanceof Error ? e.message : String(e)}`));
  };

  if (s.connect === false) {
    reportState({ state: "dry-run", worker: workerId, why: "the cutover's dry run: no WhatsApp connection" });
    return;
  }
  let sock = null;
  let download = async () => null;
  const baileys = await import("@whiskeysockets/baileys");
  const waState = await wa.connectWa({ baileys, authDir: join(DATA, "auth"), store, report, onSocket: (x, d) => ((sock = x), (download = d)) });
  const client = wa.makeWa({ sock: { sendMessage: (...a) => sock.sendMessage(...a) }, store, mediaDir: join(DATA, "media"), download: (raw) => download(raw), isConnected: () => waState() === "connected" });
  console.log(`[meals-wa] started in GOLD FLOW Server, worker ${worker.WORKER_ID}`);
  // the site's "latest" for host 1.2.3 is ignored here: this program updates through its own signed releases (§7)
  const runJob = async (job) => {
    if (job.kind !== "read" || job.chat !== GROUPS_CHAT) return worker.runJob(job, { wa: client });
    const connected = waState() === "connected" && sock;
    const body = connected ? { id: job.id, ok: true, messages: groupsAsMessages(await sock.groupFetchAllParticipating()) } : { id: job.id, ok: false, error: "WhatsApp is not connected" };
    const res = await worker.api("/api/meals-relay/result", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return res.json().catch(() => null);
  };
  await worker.main({ roundFn: () => worker.round({ query: () => `wa=${waState()}&v=${wa.VERSION}&caps=groups`, runJob }) });
}

// the owner 16.12 ("תוכנת השרת היא גיבוי אמיתי"): a server whose module is in watch (MAIN SERVER) asks the site for its own standby worker on
// its beat (duty.mjs). It is a separate linked device and a separate worker id (gfs-…), so it never shares a session with GOLD SERVER's;
// the site's relay gives it jobs only while the primary is silent for 2 minutes. Its code to scan shows in the status window and on the
// site's meals page until it is linked.
if (mode === "watch") {
  reportState({ state: "watch", worker: workerId });
  onSecret("whatsapp", (secret) => {
    if (secret?.issued !== "site" || !WORKER_ID.test(String(secret.workerId ?? ""))) return;
    workerId = secret.workerId;
    void goLive(secret).catch((e) => reportState({ state: "failed", why: e instanceof Error ? e.message : String(e) }));
  });
} else {
  reportState({ state: "waiting-key", worker: workerId });
  onSecret("whatsapp", (secret) => void goLive(secret).catch((e) => reportState({ state: "failed", why: e instanceof Error ? e.message : String(e) })));
}
