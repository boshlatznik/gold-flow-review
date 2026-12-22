#!/usr/bin/env node
/**
 * The agent gate (CTO 25.11.2026). A script on the plant's computers is not installed by anyone: the computers fetch it from the site
 * and run it. `run.ps1` on MAIN_SERVER downloads `hash-sync.ps1` before every run (hash-sync-setup.ps1), and the print agent, hash-query
 * and the supplier connector replace themselves when the site offers a newer version. So merging a change to one of these files IS
 * changing the agent, within the hour, and "the owner's own yes" has to be given before the merge. Until now nothing checked that.
 *
 * A PR that changes an agent file (class `agent` in scripts/ci-classify.mjs) passes only when
 *   1. it carries the label `agent-approved` — put on after the owner said yes to this change, with his words quoted in the PR body; and
 *   2. every changed script that carries a version changed that version too, so the plant's computer reports what it really runs
 *      (#208 changed hash-sync.ps1 with no bump: the server could not show whether the new script was in);
 *   3. a change to a Hashavshevet part of GOLD FLOW Server names that part and quotes the owner's yes for it (HASH_PART_FILES, stage 13).
 *
 *   node scripts/agent-gate.mjs <base-ref>      PR_LABELS: JSON array of the PR's labels, PR_BODY: its text. Exit 1 with the reasons when the gate is closed.
 *
 * Outside a PR (a push to main) there is nothing to hold: the change is already merged, and the job only prints what it saw.
 */
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { classOfFile } from "./ci-classify.mjs";

export const APPROVAL_LABEL = "agent-approved";

/** the scripts that say which version they are, and the line that says it */
export const VERSIONED = {
  "public/hashavshevet/hash-sync.ps1": /^\$AgentVersion = "([^"]+)"/m,
  "public/hashavshevet/hash-query.ps1": /^\$Version = "([^"]+)"/m,
  "public/print-agent/netiv-print-agent.ps1": /^\$Version = "([^"]+)"/m,
  "public/supplier-connector/gold-flow-connector.ps1": /^\$Version = "([^"]+)"/m,
  // the host on GOLD-SERVER (30.11): one version for all its files; a module exits for the update when the site's differs
  "public/gold-host/host-agent.ps1": /^\$Version = "([^"]+)"/m,
  "public/gold-host/version.mjs": /^export const VERSION = "([^"]+)"/m,
  // GOLD FLOW Server (docs/specs/gold-flow-server.md §7): one version for the whole program, host and Node core
  "gold-flow-server/version.json": /"version"\s*:\s*"([^"]+)"/,
  // the entrance QR displays (XP exe + kiosk.html): one version for the source and for what the site serves
  "attendance-kiosk/version.json": /"version"\s*:\s*"([^"]+)"/,
};

/**
 * A folder installed as one piece, with one version for all its files: a change to any file in it must raise that version, or the
 * computer never sees an update (the GOLD-SERVER host updates when the site's version differs from its own).
 */
export const BUNDLES = {
  "public/gold-host/": "public/gold-host/version.mjs",
  "gold-flow-server/": "gold-flow-server/version.json",
  "attendance-kiosk/": "attendance-kiosk/version.json",
  "public/attendance-kiosk/": "attendance-kiosk/version.json",
};

/**
 * A folder no computer fetches yet, and the file whose existence means one does. gold-flow-server/ reaches a server only through the
 * signed release that .github/workflows/server-release.yml publishes (spec §7, stage 4). Until that workflow exists — on the base or in
 * this PR — a change there installs nothing, so it needs no label (stage 1, 1.12.2026); its version must still go up. The PR that adds
 * the release workflow is itself an agent change (ci-classify), and from then on every change in the folder needs the label too.
 */
export const FETCHED_WHEN = { "gold-flow-server/": ".github/workflows/server-release.yml" };

/**
 * Folders whose agent change needs the owner's own words in the PR body, not just the label: a markdown quote (a line starting with ">") in a
 * body that names him. The label says someone saw a yes; the quote shows which yes (CTO brief, stage 1 of the server spec).
 */
export const QUOTE_REQUIRED = ["gold-flow-server/", "attendance-kiosk/", "public/attendance-kiosk/"];
export const hasTomsQuote = (body) => /^[ \t]*>[ \t]*\S/m.test(String(body ?? "")) && /\bTom\b|הבעלים/.test(String(body ?? ""));

/**
 * The Hashavshevet parts of GOLD FLOW Server (spec §7 step 1, §10; stage 13). Each part is its own stage and its own yes from the owner, so a
 * change to the erp-hashavshevet module (app/src/modules/erp-hashavshevet.mjs and its folder app/src/erp-hashavshevet/) or to the
 * host's Erp* files needs, on top of the label and the quote, its own line in the PR body naming the part:
 *   Hashavshevet part: discovery — the owner's yes: "כן"
 * The part must be one of HASH_PARTS and the quote not empty. The label says someone saw a yes, the quote which one; this line says
 * for which Hashavshevet part.
 */
export const HASH_PART_FILES = [
  /^gold-flow-server\/app\/(?:src\/)?modules\/erp-hashavshevet(?:\.mjs$|\/)/,
  /^gold-flow-server\/app\/(?:src\/)?erp-hashavshevet\//,
  /^gold-flow-server\/host\/(?:[^/]+\/)*Erp[^/]*(?:\/|$)/,
];
/** the parts, in the order of their stages (13 discovery, 14 queries, accounts = a new customer account (the owner 13.12, path B, 0.23.0),
 *  15 backups, 16 the writer in shadow, 17 the writer live) */
export const HASH_PARTS = ["discovery", "queries", "accounts", "backups", "writer-shadow", "writer-live"];
const HASH_PART_LINE = /^[ \t>*-]*Hashavshevet part:[ \t]*([A-Za-z][A-Za-z0-9-]*)[ \t]*[—–-]+[ \t]*the owner['’]s yes:[ \t]*["“]([^"”\n]*)["”]/gim;
/** the `Hashavshevet part:` lines of a PR body: [{ part, quote }] */
export const hashPartsIn = (body) => [...String(body ?? "").matchAll(HASH_PART_LINE)].map((m) => ({ part: m[1].toLowerCase(), quote: m[2].trim() }));
export const isHashPartFile = (file) => HASH_PART_FILES.some((re) => re.test(file));

export const versionIn = (file, text) => (text == null ? null : (VERSIONED[file]?.exec(text)?.[1] ?? null));

/**
 * @param {{ changed: string[], labels?: string[], read: (file: string) => { before: string | null, after: string | null } }} pr
 *   read: the file on the base and on the head (null = it does not exist there)
 * @returns {{ agentFiles: string[], problems: string[] }}
 */
export function agentGate({ changed, labels = [], read, body = null }) {
  const agentFiles = changed.filter((file) => classOfFile(file).cls === "agent").sort();
  const problems = [];
  if (!agentFiles.length) return { agentFiles, problems };
  // a folder nothing fetches yet: its files need a raised version, but no label
  const fetched = (folder) => {
    const trigger = FETCHED_WHEN[folder];
    if (!trigger) return true;
    const { before, after } = read(trigger);
    return before != null || after != null;
  };
  const notFetched = Object.keys(FETCHED_WHEN).filter((folder) => !fetched(folder));
  const dormantFolder = (file) => notFetched.find((folder) => file.startsWith(folder));
  const dormant = agentFiles.filter((f) => dormantFolder(f));
  const installs = agentFiles.filter((f) => !dormantFolder(f));
  if (installs.length && !labels.map((l) => String(l).toLowerCase()).includes(APPROVAL_LABEL))
    problems.push(
      `this PR changes what runs on the plant's computers (${installs.join(", ")}). The computers fetch these files from the site by themselves, so the merge is the installation. It needs the owner's own yes first: quote it in the PR body and add the label "${APPROVAL_LABEL}".`,
    );
  const quoted = installs.filter((f) => QUOTE_REQUIRED.some((folder) => f.startsWith(folder)));
  if (quoted.length && !hasTomsQuote(body))
    problems.push(`${quoted.join(", ")}: the PR body must quote the owner's yes for this change (a line starting with ">", in a body that names the owner). The label alone does not say which yes.`);
  const hashFiles = agentFiles.filter(isHashPartFile);
  if (hashFiles.length) {
    const lines = hashPartsIn(body);
    const named = lines.filter((l) => HASH_PARTS.includes(l.part) && l.quote);
    if (!named.length)
      problems.push(
        `${hashFiles.join(", ")}: a Hashavshevet part (spec §7, §10): the PR body needs its own line, Hashavshevet part: <${HASH_PARTS.join(" | ")}> — the owner's yes: "<his words>".${lines.length ? ` Found ${lines.map((l) => `"${l.part}"${l.quote ? "" : " with an empty quote"}`).join(", ")}, which is not a known part with a quote.` : ""}`,
      );
  }
  for (const file of agentFiles) {
    if (!VERSIONED[file]) continue;
    const { before, after } = read(file);
    // a new script or a removed one has no version to compare
    if (before == null || after == null || before === after) continue;
    const was = versionIn(file, before);
    const now = versionIn(file, after);
    if (!now) problems.push(`${file}: the version line is gone (${VERSIONED[file].source}). The plant's computer reports it and the update check reads it.`);
    else if (was === now) problems.push(`${file} changed but its version is still ${now}. Raise it, so the plant's computer shows which script it runs.`);
  }
  for (const [folder, file] of Object.entries(BUNDLES)) {
    // a README is read by people, not fetched by the computer
    const inFolder = agentFiles.filter((f) => f.startsWith(folder) && !f.endsWith(".md"));
    if (!inFolder.length || inFolder.includes(file)) continue;
    const { before, after } = read(file);
    if (before != null && after != null && versionIn(file, before) === versionIn(file, after))
      problems.push(`${inFolder.join(", ")} changed but ${file} still says ${versionIn(file, after)}. ${folder} is installed as one piece: raise its version, or the plant's computer never takes the change.`);
  }
  return { agentFiles, problems, dormant };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const base = process.argv[2];
  if (!base) {
    console.error("usage: node scripts/agent-gate.mjs <base-ref>");
    process.exit(2);
  }
  const git = (...args) => execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  const changed = git("diff", "--name-only", `${base}...HEAD`).split("\n").filter(Boolean);
  const inPr = process.env.PR_LABELS !== undefined && process.env.PR_LABELS !== "" && process.env.PR_LABELS !== "null";
  const labels = inPr ? JSON.parse(process.env.PR_LABELS) : [];
  const mergeBase = git("merge-base", base, "HEAD").trim();
  const seen = new Map();
  const read = (file) => {
    if (seen.has(file)) return seen.get(file);
    let before = null;
    try {
      // stderr dropped: a file that is not on the base is the normal case for a new one
      before = execFileSync("git", ["show", `${mergeBase}:${file}`], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] });
    } catch {
      // not on the base: a new file
    }
    const r = { before, after: existsSync(file) ? readFileSync(file, "utf8") : null };
    seen.set(file, r);
    return r;
  };
  const { agentFiles, problems, dormant = [] } = agentGate({ changed, labels, read, body: process.env.PR_BODY ?? null });
  if (!agentFiles.length) console.log("agent gate: no script of the plant's computers in this change");
  else console.log(`agent gate: ${agentFiles.join(", ")}`);
  if (dormant.length) console.log(`not fetched by any computer yet (no release workflow), so no label needed: ${dormant.join(", ")}`);
  if (!inPr) {
    if (problems.length) console.log(`not a pull request, nothing to hold. For the record:\n- ${problems.join("\n- ")}`);
    process.exit(0);
  }
  if (problems.length) {
    console.error(`agent gate closed:\n- ${problems.join("\n- ")}`);
    process.exit(1);
  }
  if (agentFiles.length > dormant.length) console.log(`open: label "${APPROVAL_LABEL}" is on, versions raised`);
  else if (dormant.length) console.log("open: versions raised; nothing here is installed by the merge");
}
