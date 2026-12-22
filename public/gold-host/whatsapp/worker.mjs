#!/usr/bin/env node
/**
 * ה־worker של הוואטסאפ לאוטומציית הארוחות (מפרט 4.3, חלופה א). רץ ליד סשן WhatsApp Web של מספר הבוטים, ולא מחליט כלום:
 * לוקח משימות מ־GOLD FLOW, מריץ את wa.py, ומחזיר תוצאה. Node 18+, בלי תלויות.
 * הקובץ הזה מוגש גם מהאתר (/gold-host/whatsapp/worker.mjs): עותק ההמתנה ב־GOLD-SERVER (whatsapp.mjs, the host module) מריץ אותו עם וואטסאפ משלו במקום wa.py.
 * במחשב הבוטים רץ דרך scripts/meals-relay/worker.mjs (אותו קוד).
 *
 *   MEALS_WA_RELAY_TOKEN=…  GOLD_FLOW_URL=https://gold-mes.vercel.app  WA_CMD="python3 /workspace/wa-bot/wa.py"  node worker.mjs
 *   --once        סבב אחד ויציאה        DRY_RUN=true   לא שולח לעולם (מחזיר הצלחה מדומה), גם כשהמשימה לא מסומנת בדיקה
 *   WORKER_ID     מי אני (ברירת מחדל bot-box; GOLD-SERVER: gold-server). האתר מחזיק דופק לכל worker
 *
 * כללים (מפרט 3, 4.3):
 *   • אף פעם mark-read, ואף פעם CDP 9230 (הסשן הפרטי של הבעלים). WA_CMD עם 9230 — יציאה מיד.
 *   • ok:false מ־wa.py אינו ראיה שההודעה לא יצאה: אחרי כל שליחה קוראים את הצ׳אט ומחפשים אותה. רק אם היא באמת לא שם — ok:false.
 *   • משימה שחוזרת (verify) — קודם בודקים בצ׳אט אם היא כבר יצאה, ורק אם לא — שולחים.
 *   • dryRun (במשימה או ב־DRY_RUN) — לא קוראים ל־send / send-image בכלל.
 *   • הטוקן לא מודפס אף פעם.
 */
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const BASE = (process.env.GOLD_FLOW_URL || "https://gold-mes.vercel.app").replace(/\/+$/, "");
const TOKEN = process.env.MEALS_WA_RELAY_TOKEN?.trim() ?? "";
const WA_CMD = (process.env.WA_CMD || "python3 /workspace/wa-bot/wa.py").trim();
const FORCE_DRY = process.env.DRY_RUN?.trim() === "true";
const POLL_MS = Math.max(5, Number(process.env.POLL_SECONDS) || 20) * 1000;
export const WORKER_ID = /^[a-z0-9][a-z0-9-]{0,39}$/.test(process.env.WORKER_ID?.trim() ?? "") ? process.env.WORKER_ID.trim() : "bot-box";
const READ_N = 30;
/** כל פנייה לאתר נגמרת תוך זמן קצוב (30.11: fetch בלי זמן קצוב יכול להיתקע לנצח על חיבור שנפל, והלולאה לא ממשיכה) */
export const HTTP_TIMEOUT_MS = 30_000;
export const WA_TIMEOUT_MS = 120_000;
/** סבב שלא הסתיים תוך זמן זה = תקוע: התהליך יוצא בקוד 2, והמפקח (systemd / pm2 / מתזמן) מפעיל מחדש */
export const STUCK_MS = 15 * 60_000;

export function guard(cmd = WA_CMD) {
  if (/9230/.test(cmd)) throw new Error("WA_CMD points at CDP 9230 (the owner's private session): refusing to run");
  if (/mark-read/.test(cmd)) throw new Error("WA_CMD contains mark-read: refusing to run");
}

/** wa.py <args> → JSON מהפלט (null כשאין JSON) */
export function runWa(args, cmd = WA_CMD, timeoutMs = WA_TIMEOUT_MS) {
  guard(cmd);
  if (args.includes("mark-read")) throw new Error("mark-read is never used");
  const [bin, ...pre] = cmd.split(/\s+/);
  return new Promise((resolve) => {
    // קבוצת תהליכים משלו (לא ב־Windows): בזמן קצוב נהרג כל העץ — דפדפן שנכד השאיר פתוח לא מחזיק את ה־stdout ולא תוקע את ה־worker
    const group = process.platform !== "win32";
    let child;
    try {
      child = spawn(bin, [...pre, ...args], { stdio: ["ignore", "pipe", "pipe"], detached: group });
    } catch {
      resolve(null);
      return;
    }
    let out = "";
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(hard);
      resolve(value);
    };
    const parse = () => {
      const from = out.indexOf("{") >= 0 && (out.indexOf("[") < 0 || out.indexOf("{") < out.indexOf("[")) ? out.indexOf("{") : out.indexOf("[");
      try {
        return from >= 0 ? JSON.parse(out.slice(from)) : null;
      } catch {
        return null;
      }
    };
    const kill = () => {
      try {
        if (group && child.pid) process.kill(-child.pid, "SIGKILL");
        else child.kill("SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    child.stdout.on("data", (d) => (out += d));
    child.stdout.on("error", () => {});
    child.stderr.on("data", () => {});
    child.stderr.on("error", () => {});
    const timer = setTimeout(kill, timeoutMs);
    // גם אם "close" לא מגיע (צינור שנשאר פתוח אצל נכד): ההבטחה נסגרת תמיד
    const hard = setTimeout(() => finish(null), timeoutMs + 5_000);
    child.on("exit", () => setTimeout(() => finish(parse()), 2_000));
    child.on("close", () => finish(parse()));
    child.on("error", () => finish(null));
  });
}

/**
 * הודעה מ־wa.py read בצורה ש־GOLD FLOW מקבלת. wa.py מחזיר JSON; שמות השדות מנורמלים כאן (id / fromMe / sender / senderName / kind / body / at / media).
 */
export function normalize(m) {
  const o = m && typeof m === "object" ? m : {};
  const pick = (...keys) => keys.map((k) => o[k]).find((v) => v !== undefined && v !== null && v !== "");
  const type = String(pick("kind", "type") ?? "text").toLowerCase();
  const kind = /image|photo/.test(type) ? "image" : /document|pdf|file/.test(type) ? "document" : /sticker/.test(type) ? "sticker" : /text|chat|conversation/.test(type) ? "text" : "other";
  const t = pick("at", "timestamp", "time", "date");
  const at = typeof t === "number" ? new Date(t < 1e12 ? t * 1000 : t).toISOString() : t ? new Date(String(t)).toISOString() : "";
  return {
    id: String(pick("id", "msg_id", "message_id", "key") ?? ""),
    fromMe: pick("fromMe", "from_me", "outgoing") === true,
    sender: String(pick("sender", "from", "author", "phone") ?? ""),
    senderName: String(pick("senderName", "sender_name", "name", "pushname") ?? ""),
    kind,
    body: String(pick("body", "text", "caption", "message") ?? ""),
    at,
    media: String(pick("media", "media_path", "image_path", "file", "path") ?? ""),
  };
}

const messagesOf = (out) => (Array.isArray(out) ? out : Array.isArray(out?.messages) ? out.messages : []).map(normalize).filter((m) => m.id);

export async function api(path, init = {}, fetchFn = fetch, timeoutMs = HTTP_TIMEOUT_MS) {
  return fetchFn(`${BASE}${path}`, { ...init, signal: AbortSignal.timeout(timeoutMs), headers: { ...(init.headers ?? {}), authorization: `Bearer ${TOKEN}` } });
}

async function postResult(body) {
  const res = await api("/api/meals-relay/result", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return res.json().catch(() => ({}));
}

/** ההודעה שלנו כבר בצ׳אט? (אחרי שליחה, או לפני שליחה חוזרת) */
async function findSent(chat, text, wa) {
  const out = await wa(["read", chat, "--n", "15"]);
  const want = text.trim();
  const hit = messagesOf(out).find((m) => m.fromMe && m.body.trim() === want);
  return hit?.id ?? "";
}

export async function runJob(job, deps = {}) {
  const wa = deps.wa ?? ((args) => runWa(args));
  const post = deps.post ?? postResult;
  const download =
    deps.download ??
    (async (url) => {
      const res = await api(url);
      if (!res.ok) throw new Error(`file: HTTP ${res.status}`);
      return Buffer.from(await res.arrayBuffer());
    });
  const upload = deps.upload ?? (async (jobId, msgId, bytes) => (await api(`/api/meals-relay/media?job=${encodeURIComponent(jobId)}&msg=${encodeURIComponent(msgId)}`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: bytes })).ok);
  const readFileFn = deps.readFile ?? readFile;

  if (job.kind === "read") {
    const out = await wa(["read", job.chat, "--n", String(READ_N)]);
    if (out === null) return post({ id: job.id, ok: false, error: "wa.py read returned no JSON" });
    const messages = messagesOf(out);
    const reply = await post({ id: job.id, ok: true, messages: messages.map(({ media, ...m }) => m) });
    for (const id of reply?.wantMedia ?? []) {
      const m = messages.find((x) => x.id === id);
      if (!m?.media) continue;
      const bytes = await readFileFn(m.media).catch(() => null);
      if (bytes) await upload(job.id, id, bytes);
    }
    return reply;
  }

  const dry = job.dryRun || FORCE_DRY || deps.forceDry;
  if (dry) return post({ id: job.id, ok: true, waMessageId: "dry-run" });

  // לקיחה חוזרת: אולי כבר יצאה
  if (job.verify) {
    const already = await findSent(job.chat, job.text, wa);
    if (already) return post({ id: job.id, ok: true, waMessageId: already });
  }
  const dir = await mkdtemp(join(tmpdir(), "meals-wa-"));
  try {
    const textFile = join(dir, "text.txt");
    await writeFile(textFile, job.text ?? "", "utf8");
    if (job.kind === "send_text") {
      await wa(["send", job.chat, "--text-file", textFile]);
    } else if (job.kind === "send_file") {
      const file = join(dir, job.fileName || "file");
      await writeFile(file, await download(job.file));
      await wa(["send-image", job.chat, "--file", file, "--caption-file", textFile]);
    } else {
      return post({ id: job.id, ok: false, error: `unknown job kind ${job.kind}` });
    }
    // ok:false מ־wa.py לא אומר כלום: מה שקובע זה מה שבצ׳אט
    const sent = await findSent(job.chat, job.text ?? "", wa);
    return post(sent ? { id: job.id, ok: true, waMessageId: sent } : { id: job.id, ok: false, error: "not found in the chat after sending" });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * סבב: מבקש משימות ומריץ אותן. deps.query — מה שמתווסף לבקשה (worker, מצב הוואטסאפ, גרסה). מחזיר את תשובת האתר (latest, standby, paused)
 */
export async function round(deps = {}) {
  const extra = deps.query ? `&${deps.query()}` : "";
  const res = await (deps.api ?? api)(`/api/meals-relay/jobs?max=5&worker=${encodeURIComponent(WORKER_ID)}${extra}`);
  if (!res.ok) {
    console.error(`[meals-relay] jobs: HTTP ${res.status}`);
    return null;
  }
  const reply = await res.json();
  for (const job of reply.jobs ?? []) {
    try {
      await (deps.runJob ?? runJob)(job);
    } catch (e) {
      console.error(`[meals-relay] job ${job.id} (${job.kind}): ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return reply;
}

/**
 * הלולאה. כל שגיאה בסבב נרשמת והלולאה ממשיכה; סבב תקוע (מעל STUCK_MS) או שגיאה שלא נתפסה — יציאה בקוד שאינו 0,
 * כדי שהמפקח יפעיל מחדש. ה־worker לבד לא מפעיל את עצמו מחדש: הוא חייב לרוץ תחת מפקח (README).
 */
export async function main({ once = false, roundFn = round, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), exit = (code) => process.exit(code), now = () => Date.now(), stuckMs = STUCK_MS, checkEvery = 60_000 } = {}) {
  let roundStarted = now();
  let inRound = false;
  const watchdog = setInterval(() => {
    if (inRound && now() - roundStarted > stuckMs) {
      console.error(`[meals-relay] a round has been running for ${Math.round((now() - roundStarted) / 60_000)} min: exiting so the supervisor restarts the worker`);
      exit(2);
    }
  }, checkEvery);
  try {
    do {
      roundStarted = now();
      inRound = true;
      await roundFn().catch((e) => console.error(`[meals-relay] ${e instanceof Error ? e.message : String(e)}`));
      inRound = false;
      if (!once) await sleep(POLL_MS);
    } while (!once);
  } finally {
    clearInterval(watchdog);
  }
}

/** הפעלה מהשורה: בודק, נרשם לשגיאות שלא נתפסו, ורץ */
export async function start() {
  guard();
  if (!TOKEN) {
    console.error("[meals-relay] MEALS_WA_RELAY_TOKEN is not set");
    process.exit(1);
  }
  // שגיאה שלא נתפסה לא משאירה תהליך חצי־חי: יוצאים, והמפקח מפעיל מחדש
  process.on("unhandledRejection", (e) => {
    console.error(`[meals-relay] unhandled rejection: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
  process.on("uncaughtException", (e) => {
    console.error(`[meals-relay] uncaught exception: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  });
  console.log(`[meals-relay] started ${new Date().toISOString()} pid ${process.pid} worker ${WORKER_ID}${process.argv.includes("--once") ? " (once)" : ""}`);
  await main({ once: process.argv.includes("--once") });
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) await start();
