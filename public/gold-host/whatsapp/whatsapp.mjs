#!/usr/bin/env node
/**
 * GOLD FLOW host · module whatsapp: the meals WhatsApp standby on GOLD-SERVER (the owner 30.11.2026: "תתקין וואטסאפ במחשב GOLD-SERVER").
 * The first module of the host (../host.mjs, docs/specs/gold-server-host.md). A second linked device of the bots' number, so the
 * lunch automation keeps working when the bots' computer is down (29.11 the only worker was down for a day).
 *
 * The same worker as on the bots' computer (worker.mjs, the same file), but instead of wa.py its own WhatsApp connection
 * (@whiskeysockets/baileys, a linked device). The site decides when it takes jobs: only when the primary worker has not worked for
 * more than 5 minutes (relay.server.ts). A job is taken once.
 *
 *   started by host.mjs with: MEALS_WA_RELAY_TOKEN (the worker key, gfw_…)  GOLD_FLOW_URL  WORKER_ID=gold-server
 *   MEALS_WA_DATA (its data folder)  MEALS_WA_LOGS  MEALS_WA_AGENT=1
 *
 * Rules:
 *   • The WhatsApp session keys only on this computer's disk (MEALS_WA_DATA\auth; the host folder is for SYSTEM and administrators only).
 *     Never sent to the site, never logged. The site gets only the QR string while there is no link, and clears it once linked.
 *   • Never mark-read (no readMessages), never "online" (markOnlineOnConnect: false): the phone keeps its notifications.
 *   • One copy per computer: a lock file (worker.lock), on top of the agent's mutex.
 *   • Exit code 3 = the site offers a new version: the host exits 3 and its agent updates.
 */
import { appendFile, mkdir, open, readFile, readdir, rename, rm, stat, unlink, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { VERSION } from "../version.mjs";

export { VERSION };

const DATA = process.env.MEALS_WA_DATA?.trim() || join(process.cwd(), "data");
const LOG_DIR = process.env.MEALS_WA_LOGS?.trim() || join(DATA, "..", "logs");
const PER_CHAT = 80;
const MAX_CHATS = 200;
const MEDIA_MAX = 8 * 1024 * 1024;
const MEDIA_DAYS = 3;
const LOG_DAYS = 14;

// ───────────── הודעות: מה שוואטסאפ מוסר → הצורה של wa.py (worker.mjs normalize) ─────────────

/** צ׳אט מהמשימה → JID של וואטסאפ. WhatsApp Web כותב ‎@c.us, כאן ‎@s.whatsapp.net; מספר בלבד = צ׳אט פרטי */
export function jidOf(chat) {
  const c = String(chat ?? "").trim();
  if (/^\d{6,20}$/.test(c)) return `${c}@s.whatsapp.net`;
  return c.replace(/@c\.us$/, "@s.whatsapp.net");
}

/** ‎972…:12@s.whatsapp.net → 972… */
const userOf = (jid) => String(jid ?? "").split("@")[0].split(":")[0];

/** עוטפים של וואטסאפ (הודעה נעלמת, צפייה חד־פעמית, מסמך עם כיתוב) — פותחים עד התוכן */
export function unwrap(message) {
  let m = message ?? null;
  for (let i = 0; i < 5 && m; i++) {
    const inner = m.ephemeralMessage?.message ?? m.viewOnceMessage?.message ?? m.viewOnceMessageV2?.message ?? m.viewOnceMessageV2Extension?.message ?? m.documentWithCaptionMessage?.message ?? m.editedMessage?.message;
    if (!inner) break;
    m = inner;
  }
  return m;
}

const tsOf = (v) => {
  const n = typeof v === "object" && v !== null ? Number(v.low ?? v.toString?.() ?? 0) : Number(v ?? 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * WAMessage → { id, fromMe, sender, senderName, kind, body, timestamp }, או null להודעה בלי תוכן (קבלה, תגובה, מפתחות קבוצה).
 * sender: מספר הטלפון כשיש (participantAlt — בקבוצות החדשות participant הוא ‎@lid, לא מספר), כדי ש"השולח של התמונה" ימשיך להתאים
 */
export function toMsg(raw) {
  const key = raw?.key ?? {};
  const m = unwrap(raw?.message);
  if (!key.id || !m) return null;
  let kind;
  let body = "";
  if (typeof m.conversation === "string") {
    kind = "text";
    body = m.conversation;
  } else if (m.extendedTextMessage) {
    kind = "text";
    body = m.extendedTextMessage.text ?? "";
  } else if (m.imageMessage) {
    kind = "image";
    body = m.imageMessage.caption ?? "";
  } else if (m.documentMessage) {
    kind = "document";
    body = m.documentMessage.caption ?? "";
  } else if (m.stickerMessage) kind = "sticker";
  else if (m.videoMessage || m.audioMessage || m.contactMessage || m.locationMessage || m.pollCreationMessage) kind = "other";
  else return null;
  const pn = [key.participantAlt, key.participant, key.remoteJidAlt, key.remoteJid].find((j) => /@s\.whatsapp\.net$/.test(String(j ?? "")));
  const from = key.fromMe ? "" : userOf(pn ?? key.participant ?? key.remoteJid);
  return { id: String(key.id), fromMe: key.fromMe === true, sender: from, senderName: key.fromMe ? "" : String(raw.pushName ?? ""), kind, body, timestamp: tsOf(raw.messageTimestamp) };
}

/**
 * ההודעות האחרונות לכל צ׳אט, בזיכרון ובדיסק (store.json, באותה תיקייה מוגנת). wa.py קורא את הצ׳אט מהדפדפן; כאן מה שוואטסאפ מסר
 * מאז הקישור (והיסטוריה קצרה בקישור עצמו). לתמונות נשמרת גם ההודעה המקורית — בלעדיה אי אפשר להוריד את התמונה.
 */
export class Store {
  constructor(file = "") {
    this.file = file;
    /** @type {Map<string, { msg: any, raw?: any }[]>} */
    this.chats = new Map();
    this.dirty = false;
  }
  add(raw, chat = raw?.key?.remoteJid) {
    const msg = toMsg(raw);
    if (!msg || !chat) return null;
    const list = this.chats.get(chat) ?? [];
    const at = list.findIndex((x) => x.msg.id === msg.id);
    const item = { msg, ...(msg.kind === "image" ? { raw } : {}) };
    if (at >= 0) list[at] = item;
    else list.push(item);
    list.sort((a, b) => a.msg.timestamp - b.msg.timestamp);
    if (list.length > PER_CHAT) list.splice(0, list.length - PER_CHAT);
    this.chats.delete(chat);
    this.chats.set(chat, list);
    while (this.chats.size > MAX_CHATS) this.chats.delete(this.chats.keys().next().value);
    this.dirty = true;
    return msg;
  }
  last(chat, n) {
    return (this.chats.get(chat) ?? []).slice(-Math.max(1, n));
  }
  raw(key) {
    for (const item of this.chats.get(key?.remoteJid) ?? []) if (item.msg.id === key?.id) return item.raw;
    return undefined;
  }
  async load() {
    if (!this.file || !existsSync(this.file)) return;
    try {
      const o = JSON.parse(await readFile(this.file, "utf8"));
      for (const [chat, list] of Object.entries(o.chats ?? {})) if (Array.isArray(list)) this.chats.set(chat, list.slice(-PER_CHAT));
    } catch {
      // קובץ פגום: מתחילים ריק, וההודעות הבאות ממלאות אותו
    }
  }
  async save() {
    if (!this.file || !this.dirty) return;
    this.dirty = false;
    const tmp = `${this.file}.tmp`;
    await writeFile(tmp, JSON.stringify({ chats: Object.fromEntries(this.chats) }), "utf8");
    await rename(tmp, this.file);
  }
}

const isPdf = (b) => b.length > 4 && b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46;

/**
 * wa.py במקום wa.py: אותו חוזה שה־worker מצפה לו (README): read / send / send-image. מחזיר JSON כמו wa.py.
 * deps: sock (makeWASocket), store, mediaDir, download(raw) → Buffer
 */
export function makeWa({ sock, store, mediaDir, download, isConnected = () => true, now = () => Date.now() }) {
  const arg = (args, name) => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  return async function wa(args) {
    const [cmd, chat] = args;
    if (cmd === "mark-read" || args.includes("mark-read")) throw new Error("mark-read is never used");
    if (!isConnected()) return null;
    const jid = jidOf(chat);
    if (cmd === "read") {
      const n = Math.min(100, Number(arg(args, "--n")) || 30);
      const out = [];
      for (const item of store.last(jid, n)) {
        const m = { ...item.msg };
        // תמונה מהיממה האחרונה: נשמרת בדיסק, וה־worker מעלה אותה כשהאתר מבקש (wantMedia)
        if (m.kind === "image" && !m.fromMe && item.raw && now() / 1000 - m.timestamp < 86_400) {
          const file = join(mediaDir, `${m.id.replace(/[^\w-]/g, "")}.jpg`);
          if (!existsSync(file)) {
            const bytes = await download(item.raw).catch(() => null);
            if (bytes && bytes.length <= MEDIA_MAX) await writeFile(file, bytes);
          }
          if (existsSync(file)) m.media_path = file;
        }
        out.push(m);
      }
      return { messages: out };
    }
    if (cmd === "send") {
      const text = await readFile(arg(args, "--text-file"), "utf8");
      const sent = await sock.sendMessage(jid, { text });
      if (sent) store.add(sent, jid);
      return { ok: Boolean(sent), id: sent?.key?.id ?? "" };
    }
    if (cmd === "send-image") {
      const file = arg(args, "--file");
      const bytes = await readFile(file);
      const caption = await readFile(arg(args, "--caption-file"), "utf8").catch(() => "");
      const content = isPdf(bytes) ? { document: bytes, mimetype: "application/pdf", fileName: basename(file), caption } : { image: bytes, caption };
      const sent = await sock.sendMessage(jid, content);
      if (sent) store.add(sent, jid);
      return { ok: Boolean(sent), id: sent?.key?.id ?? "" };
    }
    return { ok: false, error: `unknown command ${cmd}` };
  };
}

// ───────────── לוג: קובץ ליום, 14 יום. בלי טוקן, בלי QR, בלי מפתחות, בלי תוכן הודעות ─────────────

const day = () => new Date().toISOString().slice(0, 10);
export function installLog(dir = LOG_DIR) {
  const write = (level, parts) => {
    const line = `${new Date().toISOString()} ${level} ${parts.map((p) => (p instanceof Error ? p.message : String(p))).join(" ")}\n`;
    appendFile(join(dir, `meals-wa-${day()}.log`), line).catch(() => {});
  };
  const log = console.log.bind(console);
  const err = console.error.bind(console);
  console.log = (...a) => (log(...a), write("info", a));
  console.error = (...a) => (err(...a), write("error", a));
}

async function prune(dir, prefix, days) {
  for (const f of await readdir(dir).catch(() => [])) {
    if (prefix && !f.startsWith(prefix)) continue;
    const p = join(dir, f);
    const s = await stat(p).catch(() => null);
    if (s?.isFile() && Date.now() - s.mtimeMs > days * 86_400_000) await unlink(p).catch(() => {});
  }
}

/** לוג שקט לספרייה: רק שורת ההודעה של אזהרות ושגיאות, אף פעם לא האובייקטים (שם יכולים להיות מפתחות) */
export const quietLogger = {
  level: "warn",
  child() {
    return quietLogger;
  },
  trace() {},
  debug() {},
  info() {},
  warn(obj, msg) {
    if (typeof msg === "string") console.log(`[wa] ${msg.slice(0, 200)}`);
  },
  error(obj, msg) {
    if (typeof msg === "string") console.error(`[wa] ${msg.slice(0, 200)}`);
  },
};

// ───────────── מופע אחד ─────────────

/** קובץ נעילה עם ה־pid. תהליך חי מחזיק בו — יוצאים. תהליך מת — הנעילה ישנה ונלקחת */
export async function takeLock(file, pid = process.pid, alive = (p) => {
  try {
    process.kill(p, 0);
    return true;
  } catch {
    return false;
  }
}) {
  for (let i = 0; i < 2; i++) {
    try {
      const h = await open(file, "wx");
      await h.writeFile(String(pid));
      await h.close();
      return true;
    } catch {
      const other = Number(readFileSync(file, "utf8").trim());
      if (other && other !== pid && alive(other)) return false;
      await rm(file, { force: true });
    }
  }
  return false;
}

// ───────────── החיבור לוואטסאפ ─────────────

/**
 * מתחבר, מתחבר מחדש, ומדווח לאתר את המצב (והקוד לסריקה כשאין קישור). report(state, qr) — POST /api/meals-relay/status
 * מצבים: connecting → waiting_qr (אין קישור, קוד חדש כל ~20 שניות) → connected. ניתוק מהטלפון (loggedOut) — מוחקים את הקישור
 * הישן מהדיסק, ומתחילים קוד חדש.
 */
export async function connectWa({ baileys, authDir, store, report, onSocket, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  // (שם הפונקציה בספרייה מתחיל ב־use, אבל זה לא hook של React)
  const { default: makeWASocket, useMultiFileAuthState: loadAuth, DisconnectReason, Browsers, fetchLatestBaileysVersion, downloadMediaMessage } = baileys;
  let state = "connecting";
  let backoff = 5_000;
  const set = (s, qr = "") => {
    if (s !== state || qr) report(s, qr);
    state = s;
  };
  const version = await fetchLatestBaileysVersion()
    .then((v) => v?.version)
    .catch(() => undefined);
  const start = async () => {
    await mkdir(authDir, { recursive: true });
    const auth = await loadAuth(authDir);
    const sock = makeWASocket({
      auth: auth.state,
      logger: quietLogger,
      browser: Browsers.windows("GOLD FLOW meals"),
      markOnlineOnConnect: false,
      syncFullHistory: false,
      ...(version ? { version } : {}),
      getMessage: async (key) => store.raw(key)?.message,
    });
    sock.ev.on("creds.update", auth.saveCreds);
    sock.ev.on("messages.upsert", ({ messages }) => messages.forEach((m) => store.add(m)));
    sock.ev.on("messaging-history.set", ({ messages }) => (messages ?? []).forEach((m) => store.add(m)));
    sock.ev.on("connection.update", async (u) => {
      if (u.qr) set("waiting_qr", u.qr);
      if (u.connection === "open") {
        backoff = 5_000;
        console.log("[meals-wa] WhatsApp connected");
        set("connected");
      }
      if (u.connection === "close") {
        const code = u.lastDisconnect?.error?.output?.statusCode;
        if (code === DisconnectReason.loggedOut) {
          console.error("[meals-wa] WhatsApp logged out (unlinked from the phone): a new QR is needed");
          set("logged_out");
          await rm(authDir, { recursive: true, force: true });
        } else {
          console.log(`[meals-wa] WhatsApp connection closed (${code ?? "?"}), reconnecting`);
          if (state === "connected") set("connecting");
        }
        // אחר תפס את אותו קישור (440): לא נלחמים עליו כל רגע
        const wait = code === DisconnectReason.restartRequired ? 0 : code === DisconnectReason.connectionReplaced ? 300_000 : backoff;
        backoff = Math.min(60_000, backoff * 2);
        await sleep(wait);
        await start();
      }
    });
    onSocket(sock, (raw) => downloadMediaMessage(raw, "buffer", {}, { logger: quietLogger, reuploadRequest: sock.updateMediaMessage }));
  };
  await start();
  return () => state;
}

// ───────────── הכל יחד ─────────────

/**
 * true when the site's version means exiting (code 3) for the update. Not for a version the agent rolled back from or refused, while it
 * is held: host-agent.ps1 passes it as GOLD_HOST_HELD (+ GOLD_HOST_HELD_UNTIL, ms); otherwise the host would stop every few seconds for
 * an update the agent will not install (audit 10.12.2026 #7).
 */
export function wantsUpdate(latest, running = VERSION, env = process.env, now = Date.now()) {
  if (!latest || latest === running || env.MEALS_WA_AGENT !== "1") return false;
  return !(env.GOLD_HOST_HELD === latest && now < Number(env.GOLD_HOST_HELD_UNTIL || 0));
}

/**
 * A rollback by host-agent.ps1 (audit 10.12.2026 #7): it puts app.old back and writes update-state.json { held: { version, until, why } }
 * next to the app folder. The host has no channel of its own to the site, so this module tells the site on its jobs poll, at most every
 * 10 minutes while the version is held: "&held=<version>&heldWhy=<why>". The site makes it an incident. "" = nothing to tell.
 */
export const HELD_EVERY_MS = 10 * 60_000;
let heldToldAt = 0;
export function heldQuery(path = process.env.GOLD_HOST_STATE?.trim() || join(DATA, "..", "..", "update-state.json"), now = Date.now(), read = (f) => readFileSync(f, "utf8")) {
  if (now - heldToldAt < HELD_EVERY_MS) return "";
  let held;
  try {
    held = JSON.parse(String(read(path)).replace(/^\uFEFF/, ""))?.held;
  } catch {
    return "";
  }
  const version = String(held?.version ?? "").slice(0, 20);
  const until = Date.parse(String(held?.until ?? ""));
  if (!version || !(until > now)) return "";
  heldToldAt = now;
  return `&held=${encodeURIComponent(version)}&heldWhy=${encodeURIComponent(String(held?.why ?? "").slice(0, 200))}`;
}
/** tests only */
export function resetHeldTold() {
  heldToldAt = 0;
}

export async function run() {
  installLog();
  await mkdir(DATA, { recursive: true });
  await mkdir(LOG_DIR, { recursive: true });
  const mediaDir = join(DATA, "media");
  await mkdir(mediaDir, { recursive: true });
  await prune(LOG_DIR, "meals-wa-", LOG_DAYS);
  await prune(mediaDir, "", MEDIA_DAYS);
  if (!(await takeLock(join(DATA, "worker.lock")))) {
    console.error("[meals-wa] another copy is already running on this computer: exiting");
    process.exit(4);
  }
  const worker = await import("./worker.mjs");
  const store = new Store(join(DATA, "store.json"));
  await store.load();
  setInterval(() => void store.save().catch(() => {}), 30_000).unref();

  const report = (state, qr) =>
    void worker
      .api("/api/meals-relay/status", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ state, qr, version: VERSION, computer: hostname() }) })
      .then((r) => r.body?.cancel?.())
      .catch((e) => console.error(`[meals-wa] status: ${e instanceof Error ? e.message : String(e)}`));

  let sock = null;
  let download = async () => null;
  const baileys = await import("@whiskeysockets/baileys");
  const waState = await connectWa({
    baileys,
    authDir: join(DATA, "auth"),
    store,
    report,
    onSocket: (s, d) => ((sock = s), (download = d)),
  });
  const wa = makeWa({ sock: { sendMessage: (...a) => sock.sendMessage(...a) }, store, mediaDir, download: (raw) => download(raw), isConnected: () => waState() === "connected" });

  console.log(`[meals-wa] started ${VERSION} worker ${worker.WORKER_ID} pid ${process.pid}`);
  await worker.main({
    roundFn: async () => {
      const reply = await worker.round({ query: () => `wa=${waState()}&v=${VERSION}${heldQuery()}`, runJob: (job) => worker.runJob(job, { wa }) });
      if (wantsUpdate(reply?.latest)) {
        console.log(`[meals-wa] the site offers ${reply.latest} (running ${VERSION}): exiting for the update`);
        await store.save().catch(() => {});
        process.exit(3);
      }
    },
  });
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.on("unhandledRejection", (e) => {
    console.error(`[meals-wa] unhandled rejection: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
  process.on("uncaughtException", (e) => {
    console.error(`[meals-wa] uncaught exception: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
  if (!process.env.MEALS_WA_RELAY_TOKEN?.trim()) {
    console.error("[meals-wa] MEALS_WA_RELAY_TOKEN is not set");
    process.exit(1);
  }
  await run();
}
