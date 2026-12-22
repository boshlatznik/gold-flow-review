// The print module's rules (docs/specs/gold-flow-server.md §5, §10; stage 9), without any I/O: how a job from /api/print-agent/jobs
// would be printed here, what its payload is, and what the site is told. The old print agent (public/print-agent/netiv-print-agent.ps1)
// is the baseline (ADR-007 §1): the same formats, the same targets, the same "unknown is never resent" rule.
//
//   raw, ql-raster  → raw TCP to the printer's IPv4 address, port 9100 unless the target names one (labels: Brother QL and others)
//   png-pages       → A4 pages through the printer's Windows driver, in the C# host (System.Drawing.Printing), only for a queue the
//                     service itself sees; a queue installed for one user only stays with the old agent (§5)
//   fax, fax-probe  → never here in this version: the Lexmark fax stays with the old agent until the owner's test print (§10)

/** the formats this module may print; the site gives this server nothing else (src/lib/mes/rules/gold-server-print.ts) */
export const SERVER_FORMATS = ["raw", "ql-raster", "png-pages"];
export const RAW_FORMATS = ["raw", "ql-raster"];
export const DEFAULT_RAW_PORT = 9100;
/** a png-pages job: at most this many pages, each a PNG, all together at most this many bytes (the site's own A4 jobs are far smaller) */
export const MAX_PAGES = 60;
export const MAX_JOB_BYTES = 40 * 1024 * 1024;
export const MAX_COPIES = 20;

const IPV4 = /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** an address of the plant's own network (10/8, 172.16/12, 192.168/16, 169.254/16) or loopback: raw bytes never go to the internet */
export function isLocalIpv4(ip) {
  if (typeof ip !== "string" || !IPV4.test(ip)) return false;
  const [a, b] = ip.split(".").map(Number);
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || a === 127;
}

/** "10.20.30.7" or "10.20.30.7:9101" → { host, port }, or null (a name, a public address, a bad port) */
export function rawTarget(target) {
  const m = /^([0-9.]{7,15})(?::(\d{2,5}))?$/.exec(String(target ?? "").trim());
  if (!m || !isLocalIpv4(m[1])) return null;
  const port = m[2] ? Number(m[2]) : DEFAULT_RAW_PORT;
  if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
  return { host: m[1], port };
}

/** "win:Lexmark Office" → "Lexmark Office", or null */
export function driverQueue(target) {
  const m = /^win:(.{1,200})$/s.exec(String(target ?? ""));
  if (!m) return null;
  const name = m[1].trim();
  // a queue name is data from the site: no control characters, nothing that looks like a path or a share of another computer
  // eslint-disable-next-line no-control-regex
  if (!name || /[\u0000-\u001f\u007f]/.test(name) || name.startsWith("\\\\")) return null;
  return name;
}

/**
 * How this computer would print a job: { way: "raw", host, port } | { way: "driver", queue } | { skip: reason }.
 * `seen` is what the site knows from this server's own discovery for a driver queue: "service" (the service sees it), "user" (installed
 * for one user only) or "none". A driver job is printed here only when the service sees the queue.
 * Reasons: fax (stays with the old agent), format (not a format of this version), target (not a target this module prints to),
 * user-only (a queue only one user sees: it keeps its old agent), not-seen (no such queue on this computer).
 */
export function wayOf(job) {
  const format = String(job?.format ?? "");
  if (format === "fax" || format === "fax-probe") return { skip: "fax" };
  if (!SERVER_FORMATS.includes(format)) return { skip: "format" };
  if (RAW_FORMATS.includes(format)) {
    const t = rawTarget(job?.target);
    return t ? { way: "raw", ...t } : { skip: "target" };
  }
  const queue = driverQueue(job?.target);
  if (!queue) return { skip: "target" };
  if (job?.seen === "user") return { skip: "user-only" };
  if (job?.seen !== "service") return { skip: "not-seen" };
  return { way: "driver", queue };
}

/** the counts the module reports in watch mode: what it would print, and why it would not */
export function emptyCounts() {
  return { seen: 0, wouldRaw: 0, wouldDriver: 0, skipped: { fax: 0, format: 0, target: 0, "user-only": 0, "not-seen": 0 } };
}

export function countJob(counts, way) {
  counts.seen++;
  if (way.way === "raw") counts.wouldRaw++;
  else if (way.way === "driver") counts.wouldDriver++;
  else counts.skipped[way.skip] = (counts.skipped[way.skip] ?? 0) + 1;
  return counts;
}

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const B64 = /^[A-Za-z0-9+/]*={0,2}$/;

/** the bytes of a raw job (base64 from the site), or { error } */
export function rawBytes(payload) {
  const s = typeof payload === "string" ? payload.replace(/\s+/g, "") : "";
  if (!s || !B64.test(s)) return { error: "payload" };
  const bytes = Buffer.from(s, "base64");
  if (!bytes.length || bytes.length > MAX_JOB_BYTES) return { error: "payload" };
  return { bytes };
}

/**
 * A png-pages job's document for the host: { title, pages: [base64 PNG] } checked here (every page a PNG, bounded), or { error }.
 * The host checks it again before it draws anything.
 */
export function pageDoc(payload) {
  let doc;
  try {
    doc = typeof payload === "string" ? JSON.parse(payload) : null;
  } catch {
    return { error: "payload" };
  }
  if (!doc || typeof doc !== "object" || !Array.isArray(doc.pages) || !doc.pages.length || doc.pages.length > MAX_PAGES) return { error: "payload" };
  let total = 0;
  const pages = [];
  for (const p of doc.pages) {
    const s = typeof p === "string" ? p.replace(/\s+/g, "") : "";
    if (!s || !B64.test(s)) return { error: "payload" };
    const bytes = Buffer.from(s, "base64");
    if (bytes.length < PNG.length || !bytes.subarray(0, PNG.length).equals(PNG)) return { error: "payload" };
    total += bytes.length;
    if (total > MAX_JOB_BYTES) return { error: "payload" };
    pages.push(s);
  }
  // eslint-disable-next-line no-control-regex
  const title = typeof doc.title === "string" ? doc.title.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120) : "";
  return { doc: { title: title || "GOLD FLOW", pages } };
}

export const copiesOf = (n) => Math.min(MAX_COPIES, Math.max(1, Math.floor(Number(n) || 1)));

/**
 * What the site's job list shows when a job did not print (print_jobs.error), in the words of the old agent. "unknown": the bytes may
 * have left (the connection broke during the write, or the driver did not answer in time): never resent by itself (ADR-007 §6).
 */
export const ERRORS = {
  connect: "אין חיבור למדפסת (כבויה, לא מחוברת לרשת, או שהכתובת השתנתה)",
  unknown: "לא ידוע אם הודפס — החיבור למדפסת נקטע באמצע. לבדוק במדפסת לפני הדפסה חוזרת",
  payload: "קובץ ההדפסה פגום — להדפיס שוב מהמסך",
  target: "כתובת המדפסת לא מתאימה להדפסה מהשרת",
  "not-seen": "המדפסת לא מותקנת במחשב הזה (או שרק משתמש אחד רואה אותה)",
  "driver-failed": "ההדפסה דרך הדרייבר נכשלה",
  "driver-timeout": "לא ידוע אם הודפס — הדרייבר לא ענה בזמן. לבדוק במדפסת לפני הדפסה חוזרת",
  format: "סוג עבודה שהשרת לא מדפיס",
};

/**
 * The site's list of printers this server should have (hello's `wanted`), as the text of <data>\print\wanted.json for the host's
 * SYSTEM task: { queues: [{ queue, ip, driver }] }, each a plain queue name, a private IPv4 address and a driver name seen elsewhere.
 * Anything else is dropped; null when the site sent no list at all (an older site: the file is left as it is).
 */
export function wantedJson(list) {
  if (!Array.isArray(list)) return null;
  const queues = [];
  const names = new Set();
  for (const w of list.slice(0, 60)) {
    const queue = driverQueue(`win:${w?.queue ?? ""}`);
    const ip = typeof w?.ip === "string" ? w.ip : "";
    if (!queue || queue.length > 120 || !isLocalIpv4(ip) || ip.startsWith("127.") || names.has(queue.toLowerCase())) continue;
    // eslint-disable-next-line no-control-regex
    const driver = typeof w?.driver === "string" ? w.driver.replace(/[\u0000-\u001f\u007f]/g, " ").trim().slice(0, 120) : "";
    names.add(queue.toLowerCase());
    queues.push({ queue, ip, driver });
  }
  return `${JSON.stringify({ queues }, null, 2)}\n`;
}
