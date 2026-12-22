// The attendance export role (module `adkanit`; integration 10.12.2026, the owner: "התוכנה צריכה להחליף את כל הצרכים של האתר על כל מחשב").
// Today a manager makes a batch on /hours (ייצוא), downloads adclock.dat and copies it by hand into the folder Adkanit 2000 reads. This
// module carries the SAME bytes there. The site stays the only place a batch is made (who, which days, which punches): the module never
// asks for one, never changes one, and never builds a file itself.
//
//   settings.adkanit = { mode: "watch" | "parity" | "live", dropDir?, compareDir?, everyMin: 5 }
//   • watch (the default): copies each new batch's file from the site into <data>\adkanit\batches\<id>.dat, checks its sha256 against
//     the site's list, and reports the counts. Nothing is written anywhere else.
//   • parity: watch, and also compares with the files a person saved by hand in `compareDir` (the folder they copy into today):
//     a batch counts as matched when a file there has the same sha256. The person still does the real copy.
//   • live: also delivers to `dropDir` as adclock.dat — oldest first, one at a time, ONLY when no adclock.dat is waiting there (Adkanit
//     takes the file away when it imports it), written as a temporary name and renamed, never over an existing file. Only batches made
//     AFTER the module first ran live are delivered: the ones before were already copied by hand (a batch is never delivered twice).
//   Undo: back to watch (the same setting); the module delivers nothing more, and the manual download on /hours always works.
//
// The folders (stage 23, 13.12.2026): set on the setup's attendance page, a local folder or a share (\\computer\share\folder, the host
// connects it with the account given there). `probe()` checks them AS THE SERVICE (this process runs as LocalService): the drop folder
// must take a file, a rename and a delete (what live does), the compare folder must be readable. The result goes into the module's
// state (`folders`), so the self-test and ניהול ← שרתים say it on the computer, not only when a batch fails.
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const ADKANIT_FILE = "adclock.dat";
export const MODES = ["watch", "parity", "live"];
const MAX_COMPARE_BYTES = 4 * 1024 * 1024;
const BATCH_ID = /^[A-Za-z0-9_-]{1,64}$/;

export const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

/** an adclock.dat as the site keeps it: ASCII lines with CRLF, nothing else (positions are fixed, rules/adkanit.ts) */
export function validFile(text) {
  if (typeof text !== "string" || !text.length) return false;
  // eslint-disable-next-line no-control-regex
  return /^[\x20-\x7e\r\n]*$/.test(text) && !/[^\r]\n/.test(`\r${text}`);
}

function readLedger(path) {
  try {
    const j = JSON.parse(readFileSync(path, "utf8").replace(/^\uFEFF/, ""));
    return { since: typeof j.since === "string" ? j.since : "", liveSince: typeof j.liveSince === "string" ? j.liveSince : "", batches: j.batches && typeof j.batches === "object" ? j.batches : {} };
  } catch {
    return { since: "", liveSince: "", batches: {} };
  }
}

function writeAtomic(path, data) {
  const tmp = `${path}.gf-tmp`;
  writeFileSync(tmp, data);
  renameSync(tmp, path);
}

/**
 * @param {{ site: (path: string) => Promise<Response>, dir: string, mode?: string, dropDir?: string, compareDir?: string,
 *           now?: () => Date, log?: (code: string, msg: string) => void }} o
 */
export function createAdkanit({ site, dir, mode = "watch", dropDir = "", compareDir = "", now = () => new Date(), log = () => {} }) {
  const m = MODES.includes(mode) ? mode : "watch";
  const batchesDir = join(dir, "batches");
  const ledgerPath = join(dir, "batches.json");
  mkdirSync(batchesDir, { recursive: true });
  const ledger = readLedger(ledgerPath);
  // the moment live began, kept: a batch made before it was copied by hand and is never delivered
  if (m === "live" && !ledger.liveSince) ledger.liveSince = now().toISOString();
  const save = () => writeAtomic(ledgerPath, JSON.stringify(ledger, null, 1));
  save();

  async function getJson(path) {
    const r = await site(path);
    if (!r.ok) throw new Error(`site ${r.status}`);
    const j = await r.json();
    if (!j || j.ok !== true) throw new Error(`site: ${String(j?.error ?? "not ok").slice(0, 60)}`);
    return j;
  }

  /** new batches from the site, each file checked against the list's sha256 before it is kept */
  async function fetchNew() {
    const list = await getJson(`/api/server/attendance-exports?since=${encodeURIComponent(ledger.since)}`);
    let added = 0;
    for (const b of Array.isArray(list.batches) ? list.batches : []) {
      if (!b || !BATCH_ID.test(String(b.id)) || !/^[0-9a-f]{64}$/.test(String(b.sha256))) continue;
      if (!ledger.batches[b.id]) {
        const one = await getJson(`/api/server/attendance-exports?id=${encodeURIComponent(b.id)}`);
        const bytes = Buffer.from(String(one.file ?? ""), "utf8");
        if (!validFile(one.file) || sha256(bytes) !== b.sha256) {
          log("ADKANIT_BAD_FILE", `batch ${b.id}: the file does not match the site's list; not kept`);
          continue;
        }
        writeAtomic(join(batchesDir, `${b.id}.dat`), bytes);
        ledger.batches[b.id] = { sha256: b.sha256, lines: Number(b.lines) || 0, from: String(b.from ?? ""), to: String(b.to ?? ""), at: String(b.at), matchedAt: "", deliveredAt: "" };
        added++;
      }
      if (String(b.at) > ledger.since) ledger.since = String(b.at);
    }
    return added;
  }

  /** parity: a batch is matched when a file the person saved by hand has the same bytes */
  function compare() {
    if (!compareDir || !existsSync(compareDir)) return 0;
    const seen = new Set();
    for (const f of readdirSync(compareDir)) {
      const p = join(compareDir, f);
      try {
        const st = statSync(p);
        if (st.isFile() && st.size > 0 && st.size <= MAX_COMPARE_BYTES) seen.add(sha256(readFileSync(p)));
      } catch {
        // a file that went away while reading: the next pass sees it
      }
    }
    let n = 0;
    for (const b of Object.values(ledger.batches)) {
      if (!b.matchedAt && seen.has(b.sha256)) {
        b.matchedAt = now().toISOString();
        n++;
      }
    }
    return n;
  }

  /** live: the oldest batch made after live began, into the drop folder, only when Adkanit took the last one */
  function deliver() {
    if (!dropDir) return { delivered: null, waiting: false, why: "no drop folder in the settings (dropDir)" };
    if (!existsSync(dropDir)) return { delivered: null, waiting: false, why: "the drop folder is not there or cannot be read" };
    const target = join(dropDir, ADKANIT_FILE);
    if (existsSync(target)) return { delivered: null, waiting: true, why: "" };
    const next = Object.entries(ledger.batches)
      .filter(([, b]) => !b.deliveredAt && b.lines > 0 && ledger.liveSince && b.at > ledger.liveSince)
      .sort(([, a], [, b]) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))[0];
    if (!next) return { delivered: null, waiting: false, why: "" };
    const [id, b] = next;
    const bytes = readFileSync(join(batchesDir, `${id}.dat`));
    if (sha256(bytes) !== b.sha256) return { delivered: null, waiting: false, why: `batch ${id} changed on this disk; not delivered` };
    const tmp = join(dropDir, `${ADKANIT_FILE}.gf-tmp`);
    writeFileSync(tmp, bytes, { flag: "w" });
    // a person (or Adkanit) may have put a file there meanwhile: never over it
    if (existsSync(target)) return { delivered: null, waiting: true, why: "" };
    renameSync(tmp, target);
    b.deliveredAt = now().toISOString();
    log("ADKANIT_DELIVERED", `batch ${id} (${b.from}..${b.to}, ${b.lines} lines) is in the drop folder for Adkanit`);
    return { delivered: id, waiting: false, why: "" };
  }

  /** the folders as this process sees them: { drop, compare } each "ok" | "none" | "missing" | "no-write" | "no-read", and why */
  function probe() {
    const out = { drop: "none", compare: "none", why: "" };
    const short = (e) => (e instanceof Error ? (e.code || e.message) : String(e)).slice(0, 80);
    if (dropDir) {
      if (!existsSync(dropDir)) out.drop = "missing";
      else {
        const name = join(dropDir, `.gf-probe-${randomBytes(4).toString("hex")}`);
        try {
          writeFileSync(name, "GOLD FLOW Server write check\r\n", { flag: "wx" });
          renameSync(name, `${name}.r`);
          unlinkSync(`${name}.r`);
          out.drop = "ok";
        } catch (e) {
          out.drop = "no-write";
          out.why = short(e);
          for (const f of [name, `${name}.r`]) {
            try {
              if (existsSync(f)) unlinkSync(f);
            } catch {
              // left behind: a probe file, never adclock.dat
            }
          }
        }
      }
    }
    if (compareDir) {
      if (!existsSync(compareDir)) out.compare = "missing";
      else {
        try {
          readdirSync(compareDir);
          out.compare = "ok";
        } catch (e) {
          out.compare = "no-read";
          out.why = out.why || short(e);
        }
      }
    }
    return out;
  }

  function facts() {
    const all = Object.values(ledger.batches);
    return {
      mode: m,
      batches: all.length,
      lines: all.reduce((n, b) => n + (b.lines || 0), 0),
      newest: ledger.since || null,
      matched: all.filter((b) => b.matchedAt).length,
      delivered: all.filter((b) => b.deliveredAt).length,
      liveSince: ledger.liveSince || null,
    };
  }

  return {
    facts,
    probe,
    /** one pass: fetch, compare (parity, live), deliver (live). Throws only on a site error; the caller reports it */
    async pass() {
      const added = await fetchNew();
      const matched = m === "watch" ? 0 : compare();
      const d = m === "live" ? deliver() : { delivered: null, waiting: false, why: "" };
      save();
      return { added, matched, ...d };
    },
  };
}
