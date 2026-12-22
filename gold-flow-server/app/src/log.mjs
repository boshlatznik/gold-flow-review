// Logs of GOLD FLOW Server (docs/specs/gold-flow-server.md §6):
//   %ProgramData%\GOLD FLOW Server\logs\<source>-YYYY-MM-DD.log, UTF-8 without BOM, one line per event:
//   2026-12-01T10:00:00.123+02:00 INFO  whatsapp  WA_CONNECTED  מחובר ל־WhatsApp
// One file per day per source; a file rolls over at 20 MB (<source>-YYYY-MM-DD.1.log, .2, …); 14 days are kept, at most 500 MB in all.
// Every line goes through redact(): a secret never reaches the disk.
import { appendFileSync, mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { redact } from "./redact.mjs";

export const LIMITS = { fileBytes: 20 * 1024 * 1024, keepDays: 14, totalBytes: 500 * 1024 * 1024 };
const LEVELS = ["DEBUG", "INFO", "WARN", "ERROR"];
const FILE = /^([a-z0-9][a-z0-9-]*)-(\d{4}-\d{2}-\d{2})(?:\.(\d+))?\.log$/;

const pad = (n, w = 2) => String(n).padStart(w, "0");

/** local time with its offset, to the millisecond: 2026-12-01T10:00:00.123+02:00 */
export function localStamp(d) {
  const off = -d.getTimezoneOffset();
  const sign = off >= 0 ? "+" : "-";
  const a = Math.abs(off);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

const day = (d) => localStamp(d).slice(0, 10);

/** one log line, already redacted; the code is a stable English word for search and alerts */
export function formatLine(d, level, source, code, message) {
  const lv = LEVELS.includes(level) ? level : "INFO";
  const msg = redact(String(message ?? "")).replace(/\r?\n/g, " ⏎ ");
  return `${localStamp(d)} ${lv.padEnd(5)} ${source}  ${String(code || "-").replace(/\s+/g, "_")}  ${msg}\n`;
}

/**
 * Remove our own old log files: older than keepDays, then the oldest until the folder is under totalBytes. Files that are not ours
 * (another name pattern) are never touched.
 * @returns {string[]} the files removed
 */
export function prune(dir, now = new Date(), limits = LIMITS) {
  let files;
  try {
    files = readdirSync(dir);
  } catch {
    return [];
  }
  const ours = [];
  for (const name of files) {
    const m = FILE.exec(name);
    if (!m) continue;
    let size = 0;
    try {
      size = statSync(join(dir, name)).size;
    } catch {
      continue;
    }
    ours.push({ name, day: m[2], part: Number(m[3] ?? 0), size });
  }
  const cutoff = day(new Date(now.getTime() - limits.keepDays * 86400000));
  const removed = [];
  const remove = (f) => {
    try {
      unlinkSync(join(dir, f.name));
      removed.push(f.name);
    } catch {
      // in use or gone: the next prune tries again
    }
  };
  const keep = [];
  for (const f of ours) {
    if (f.day <= cutoff) remove(f);
    else keep.push(f);
  }
  keep.sort((a, b) => (a.day === b.day ? a.part - b.part : a.day < b.day ? -1 : 1));
  let total = keep.reduce((s, f) => s + f.size, 0);
  const today = day(now);
  while (total > limits.totalBytes && keep.length) {
    const f = keep.shift();
    // today's newest file is the one being written: never the one removed for space
    if (f.day === today && !keep.some((k) => k.day === today)) break;
    remove(f);
    total -= f.size;
  }
  return removed;
}

/**
 * @param {{ dir: string, source: string, now?: () => Date, limits?: typeof LIMITS, echo?: (line: string) => void }} opts
 */
export function createLogger({ dir, source, now = () => new Date(), limits = LIMITS, echo }) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(source)) throw new Error(`log source "${source}": lower-case letters, digits and "-" only`);
  mkdirSync(dir, { recursive: true });
  let current = { day: "", part: 0, size: 0, path: "" };
  const partPath = (today, part) => join(dir, part ? `${source}-${today}.${part}.log` : `${source}-${today}.log`);
  const open = (d) => {
    const today = day(d);
    if (current.day === today) return;
    // after a restart, continue in the last part of today
    let part = 0;
    for (const name of readdirSync(dir)) {
      const m = FILE.exec(name);
      if (m && m[1] === source && m[2] === today) part = Math.max(part, Number(m[3] ?? 0));
    }
    let size = 0;
    try {
      size = statSync(partPath(today, part)).size;
    } catch {
      // a new file
    }
    current = { day: today, part, size, path: partPath(today, part) };
    prune(dir, d, limits);
  };
  const write = (level, code, message) => {
    const d = now();
    const line = formatLine(d, level, source, code, message);
    const bytes = Buffer.byteLength(line, "utf8");
    open(d);
    if (current.size > 0 && current.size + bytes > limits.fileBytes) {
      current.part++;
      current.path = partPath(current.day, current.part);
      current.size = 0;
      prune(dir, d, limits);
    }
    try {
      appendFileSync(current.path, line, "utf8");
      current.size += bytes;
    } catch {
      // a full disk must not stop the service: the Event Log and the status window still show the state
    }
    echo?.(line);
    return line;
  };
  return {
    debug: (code, message) => write("DEBUG", code, message),
    info: (code, message) => write("INFO", code, message),
    warn: (code, message) => write("WARN", code, message),
    error: (code, message) => write("ERROR", code, message),
    file: () => current.path,
  };
}
