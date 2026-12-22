#!/usr/bin/env node
/**
 * GOLD FLOW · the host: ONE program for every plant server (the owner 30.11.2026: "תתקין תוכנה ב GOLD SERVER שמסוגלת בתוכנה אחת ליהיות
 * הגיבויים + הוואטסאפ + DATABASE לתמונות ומידע נדרש + אם צריך CACHE"; then: "אני רוצה שתיהיה תוכנה אחת שמתאימה לכל SERVER ותענה
 * על כל הצרכים שכתבתי - היא תיהיה גם התוכנה שמותקנת ב MAIN SERVER והיום חשבשבת"). One install, one SYSTEM task, one self-update;
 * it runs modules. Which modules run on a server is its profile (PROFILES). Spec: docs/specs/gold-server-host.md.
 *
 * Stage 1: one module, whatsapp (the meals WhatsApp standby, whatsapp/whatsapp.mjs), on the profile gold-server. The modules of
 * MAIN SERVER (Hashavshevet, print agent) move in only in later stages, each with the owner's own yes; nothing here touches them.
 * Each module runs as its own node process, so one module's crash never takes another down:
 *   - it is started again after it exits (10 s, doubling to 5 minutes; back to the start after 10 minutes up);
 *   - exit 3 = the site offers a newer version: the host stops every module and exits 3, and host-agent.ps1 updates and restarts it;
 *   - exit 4 = another copy holds the module's resources: wait 5 minutes.
 * The host reads %ProgramData%\GoldFlowHost\data\config.json: { site, profile, modules: { whatsapp: { enabled, token, workerId } } }.
 * Secrets go to a module only through its own environment, never on the command line and never into the log.
 */
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION } from "./version.mjs";

export { VERSION };

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * The modules the host knows. env(cfg, paths) = what the module gets (its secrets included). A new module is a new entry here and a
 * new folder; its config sits under modules.<name> and it runs only when enabled.
 */
export const MODULES = {
  whatsapp: {
    file: "whatsapp/whatsapp.mjs",
    env: (cfg, { site, data, logs }) => ({
      GOLD_FLOW_URL: site,
      MEALS_WA_RELAY_TOKEN: String(cfg.token ?? ""),
      WORKER_ID: String(cfg.workerId ?? "gold-server"),
      MEALS_WA_DATA: join(data, "whatsapp"),
      MEALS_WA_LOGS: logs,
      MEALS_WA_AGENT: "1",
    }),
  },
};

/**
 * The profiles: which modules may run on which kind of server. Stage 1 chooses it at install (-Profile); from stage 2 the site
 * assigns it (spec §2). A module runs only when its server's profile lists it AND it is configured and not switched off.
 */
export const PROFILES = {
  "gold-server": ["whatsapp"],
  // MAIN SERVER: empty until its stage (Hashavshevet, print agent: spec §6, each with the owner's own yes). Installing the host there
  // runs nothing and changes nothing
  "main-server": [],
};

/** the modules to run, in a stable order */
export function plan(config) {
  const mods = config?.modules ?? {};
  const allowed = PROFILES[config?.profile ?? "gold-server"] ?? [];
  return Object.keys(MODULES).filter((name) => allowed.includes(name) && mods[name] && mods[name].enabled !== false);
}

/** the wait before the next restart: doubling to 5 minutes; after 10 minutes up, back to the start */
export const nextWait = (wait, upMs) => (upMs >= 10 * 60_000 ? 20_000 : Math.min(300_000, wait * 2));

/**
 * Runs the modules until one asks for the update. deps (for tests): start(name) → child with on("exit"), kill(); sleep; now; log.
 * Resolves with 3 when a module exited with 3 (after the others were stopped).
 */
export function supervise(names, deps) {
  const { start, sleep, now = () => Date.now(), log = () => {} } = deps;
  const children = new Map();
  let stopping = false;
  return new Promise((resolve) => {
    const run = (name, wait) => {
      if (stopping) return;
      const started = now();
      const child = start(name);
      children.set(name, child);
      child.on("exit", async (code) => {
        children.delete(name);
        if (stopping) return;
        const up = now() - started;
        log(`module ${name} exited with code ${code} after ${Math.round(up / 1000)} s`);
        if (code === 3) {
          stopping = true;
          for (const c of children.values()) c.kill();
          resolve(3);
          return;
        }
        const delay = code === 4 ? 300_000 : up >= 10 * 60_000 ? 10_000 : wait;
        await sleep(delay);
        run(name, nextWait(delay, up));
      });
    };
    for (const name of names) run(name, 10_000);
    if (!names.length) resolve(0);
  });
}

async function main() {
  const base = process.env.GOLD_HOST_BASE?.trim() || join(HERE, "..");
  const data = join(base, "data");
  const logs = join(base, "logs");
  await mkdir(logs, { recursive: true });
  const day = () => new Date().toISOString().slice(0, 10);
  const log = (text) => {
    const line = `${new Date().toISOString()} host ${VERSION} ${text}`;
    console.log(line);
    try {
      // synchronous: the line is on disk before process.exit
      appendFileSync(join(logs, `host-${day()}.log`), `${line}\n`);
    } catch {
      // a full disk must not stop the modules
    }
  };
  // Windows PowerShell 5.1 writes "Set-Content -Encoding UTF8" with a BOM, which JSON.parse refuses (GOLD-SERVER 1.12.2026)
  const config = JSON.parse((await readFile(join(data, "config.json"), "utf8")).replace(/^\uFEFF/, ""));
  const site = String(config.site ?? "https://gold-mes.vercel.app").replace(/\/+$/, "");
  const names = plan(config);
  log(`started, profile ${config.profile ?? "gold-server"}: ${names.join(", ") || "no modules"}`);
  const code = await supervise(names, {
    start: (name) => {
      const mod = MODULES[name];
      const env = { ...process.env, ...mod.env(config.modules[name], { site, data, logs }) };
      return spawn(process.execPath, [join(HERE, mod.file)], { cwd: HERE, env, stdio: ["ignore", "inherit", "inherit"] });
    },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    log,
  });
  if (code === 3) log("a module asked for the update: exiting with 3");
  process.exit(code);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.on("unhandledRejection", (e) => {
    console.error(`[host] unhandled rejection: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
  await main();
}
