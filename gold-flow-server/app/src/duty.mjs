// Who does each local duty now (the owner 16.12.2026: "תוכנת השרת היא גיבוי אמיתי"). Every server beats the site every 30 s (POST
// /api/server/beat, src/lib/mes/rules/server-duty.ts). The site answers which single duties this server holds: the Lumen read and the
// site-down monitor run on ONE server at a time, GOLD SERVER while it beats, MAIN SERVER after 2 silent minutes. The core hands the
// answer to every module (supervisor.setDuty); a module asks holdsDuty(name) before doing a single duty.
//
//   • old site (the beat is not known, 404): mode "unknown", every module does its work as before this version
//   • the site does not answer: the last answer stands (kept in <data>\duty\last.json), and siteDownSince says since when; the monitor
//     then checks over the LAN whether the server that holds it is alive (modules/monitor.mjs)
//   • the site also gives the monitor's ntfy topic and, to a server whose WhatsApp module is still in watch, its own standby worker key
//     (memory only): both go to that module alone, as the host's secrets do
// Logic only: the core passes fetch, the clock and the module states, so the tests run it with a stand-in of the site.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const BEAT_DUTIES = ["lumen", "monitor"];
export const EVERY_S = { min: 15, max: 300, first: 30 };
const DEAD = ["idle", "restarting", "stopped", "refused"];

/** is a module able to do its single duty: running, and (monitor) it has a topic; (lumen) it has not found that there is no clock */
export function readyOf(states) {
  const st = (name) => String(states?.[name]?.state ?? "");
  const up = (name) => !!states?.[name] && !DEAD.includes(st(name));
  return {
    lumen: up("lumen") && st("lumen") !== "no-clock",
    monitor: up("monitor") && !["waiting-topic", "waiting-site"].includes(st("monitor")) && states.monitor.live === true,
  };
}

const isoOr = (v) => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? v : undefined);

/** the beat's body: version, which single duties this server could do, when it last did them, and whether it wants a WhatsApp key */
export function beatBody({ version, states, waKeyGiven }) {
  const did = {};
  const lumenAt = isoOr(states?.lumen?.lastPassAt);
  const monitorAt = isoOr(states?.monitor?.heldCheckAt);
  if (lumenAt) did.lumen = lumenAt;
  if (monitorAt) did.monitor = monitorAt;
  return { version, ready: readyOf(states), did, wantWaKey: !waKeyGiven && states?.whatsapp?.state === "watch" };
}

/** the site's answer → what the modules get (never the topic or the key: those go to their module alone) */
export function dutyOf(answer, nowMs) {
  const active = Array.isArray(answer?.active) ? answer.active.filter((d) => BEAT_DUTIES.includes(d)) : [];
  const peers = Array.isArray(answer?.peers)
    ? answer.peers.slice(0, 10).map((p) => ({ computer: String(p?.computer ?? "").slice(0, 60), ip: /^\d{1,3}(\.\d{1,3}){3}$/.test(String(p?.ip ?? "")) ? String(p.ip) : "", holds: Array.isArray(p?.holds) ? p.holds.filter((d) => BEAT_DUTIES.includes(d)) : [] }))
    : [];
  const drill = answer?.drill && isoOr(answer.drill.until) ? { until: answer.drill.until, off: answer.drill.off === true } : null;
  return { t: "duty", mode: "site", active, peers, drill, at: new Date(nowMs).toISOString(), siteDownSince: null };
}

/**
 * @param {{
 *   fetchFn?: typeof fetch, dir: string, version: string, states: () => object,
 *   onDuty: (msg: object) => void, onSecret: (msg: object) => void,
 *   log: { info: Function, warn: Function }, now?: () => number, timers?: { setTimeout: typeof setTimeout, clearTimeout: typeof clearTimeout },
 * }} o
 */
export function createDuty({ fetchFn = fetch, dir, version, states, onDuty, onSecret, log, now = Date.now, timers = globalThis }) {
  let site = null;
  let duty = { t: "duty", mode: "unknown", active: [], peers: [], drill: null, at: null, siteDownSince: null };
  let every = EVERY_S.first;
  let topic = null;
  let waKeyGiven = false;
  let timer = null;
  let stopped = false;
  let busy = false;
  const file = join(dir, "last.json");

  const publish = (next) => {
    const changed = JSON.stringify({ ...next, at: null }) !== JSON.stringify({ ...duty, at: null });
    const roleChanged = next.mode !== duty.mode || next.active.join() !== duty.active.join();
    duty = next;
    if (roleChanged) log.info("DUTY", next.mode === "unknown" ? "the site does not know duties (older site): every module works as before" : `this server holds: ${next.active.join(", ") || "nothing (backup)"}`);
    if (changed) onDuty(duty);
  };

  const save = async () => {
    await mkdir(dir, { recursive: true });
    const { t: _t, ...keep } = duty;
    await writeFile(`${file}.part`, `${JSON.stringify(keep)}\n`, "utf8");
    await rename(`${file}.part`, file);
  };

  async function beat() {
    if (!site || busy || stopped) return;
    busy = true;
    try {
      let res;
      try {
        res = await fetchFn(`${site.site}/api/server/beat`, {
          method: "POST",
          headers: { authorization: `Bearer ${site.token}`, "content-type": "application/json" },
          body: JSON.stringify(beatBody({ version, states: states(), waKeyGiven })),
          redirect: "error",
          signal: AbortSignal.timeout(15_000),
        });
      } catch (e) {
        res = null;
        if (!duty.siteDownSince) log.warn("DUTY_SITE_DOWN", `the site did not answer the beat: ${e instanceof Error ? e.message : e}; the last answer stands`);
      }
      if (res && res.status === 404) {
        await res.body?.cancel().catch(() => {});
        publish({ ...duty, mode: "unknown", active: [], siteDownSince: null });
        return;
      }
      let body = null;
      if (res?.ok) body = await res.json().catch(() => null);
      else if (res) await res.body?.cancel().catch(() => {});
      if (!body?.ok) {
        if (res && !res.ok) log.warn("DUTY_REFUSED", `the site answered the beat ${res.status}; the last answer stands`);
        if (!duty.siteDownSince) publish({ ...duty, siteDownSince: new Date(now()).toISOString() });
        return;
      }
      every = Math.min(EVERY_S.max, Math.max(EVERY_S.min, Number(body.every) || EVERY_S.first));
      const t = typeof body.monitor?.topic === "string" && /^[A-Za-z0-9_-]{6,64}$/.test(body.monitor.topic) ? body.monitor.topic : null;
      if (t && t !== topic) {
        topic = t;
        onSecret({ t: "secret", module: "monitor", name: "monitor", value: { topic: t, issued: "site" } });
      }
      const wa = body.whatsapp;
      if (wa && /^gfw_[0-9a-f]{48}$/.test(String(wa.key ?? "")) && /^[a-z0-9][a-z0-9-]{0,39}$/.test(String(wa.workerId ?? ""))) {
        waKeyGiven = true;
        onSecret({ t: "secret", module: "whatsapp", name: "whatsapp", value: { key: wa.key, site: site.site, workerId: wa.workerId, issued: "site" } });
        log.info("DUTY_WHATSAPP_KEY", `the site gave this server its own standby WhatsApp worker (${wa.workerId})`);
      }
      publish(dutyOf(body, now()));
      await save().catch((e) => log.warn("DUTY_NOT_SAVED", e instanceof Error ? e.message : String(e)));
    } finally {
      busy = false;
    }
  }

  const loop = () => {
    if (stopped) return;
    timer = timers.setTimeout(async () => {
      await beat().catch((e) => log.warn("DUTY_ERROR", e instanceof Error ? e.message : String(e)));
      loop();
    }, every * 1000);
  };

  return {
    /** the last answer kept on disk (a restart while the site is down keeps the same holder) */
    async load() {
      try {
        const kept = JSON.parse((await readFile(file, "utf8")).replace(/^\uFEFF/, ""));
        if (kept?.mode === "site") duty = { ...dutyOf(kept, now()), at: isoOr(kept.at) ?? null, drill: null };
      } catch {
        // first run, or a damaged file: "unknown" until the first answer
      }
      return duty;
    },
    /** the site token (from the host, like every module's): the first beat goes at once */
    setToken(msg) {
      if (!msg || typeof msg.token !== "string" || typeof msg.site !== "string") return;
      const first = !site;
      site = { token: msg.token, site: msg.site.replace(/\/+$/, "") };
      if (first) void beat().then(loop, loop);
    },
    beat,
    current: () => duty,
    stop() {
      stopped = true;
      if (timer) timers.clearTimeout(timer);
    },
  };
}
