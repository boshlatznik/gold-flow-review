#!/usr/bin/env node
/**
 * Guard for spec 04 (mail attachments in Blob). `mail_files.data` is either base64 (old) or a "blob:" reference (new), and only
 * src/lib/mes/files/mail-file-store.server.ts may decode or write it: every other reader goes through loadMailFile, and every writer through
 * storeMailFile. A file that mentions mail_files and decodes a `.data` field as base64, or inserts into mail_files, fails — unless the line
 * (or the one above it) says `mail-files-guard: allow — <reason>`, or the file is on the phase-B list below (empty since spec 04b).
 *
 * Phase C (the backfill that moves old rows to Blob) must not run while PHASE_B is non-empty: it reads the list from here.
 *
 *   node scripts/check-mail-files-access.mjs        exit 0 clean, 1 violations
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ADAPTER = "src/lib/mes/files/mail-file-store.server.ts";
/** Phase B is done (spec 04b): the intake file goes through the adapter. Empty = the backfill (phase C) may run */
export const PHASE_B = [];

const DECODE = /Buffer\.from\(\s*[\w.$?!]*\bdata\b\s*,\s*["']base64["']\s*\)/;
const INSERT = /insert\s+into\s+mail_files\b/i;
const MARK = /mail-files-guard:\s*allow/;

function files(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) files(path, out);
    else if (/\.(ts|tsx|mjs)$/.test(name)) out.push(path);
  }
  return out;
}

/** @returns {{ violations: { file: string, line: number, text: string }[], allowed: { file: string, line: number, why: string }[] }} */
export function scanMailFileAccess(root = ".", srcDir = "src") {
  const violations = [];
  const allowed = [];
  for (const abs of files(join(root, srcDir))) {
    const file = relative(root, abs).replace(/\\/g, "/");
    if (file === ADAPTER) continue;
    const text = readFileSync(abs, "utf8");
    if (!/\bmail_files\b/.test(text)) continue;
    const lines = text.split("\n");
    lines.forEach((line, i) => {
      if (!DECODE.test(line) && !INSERT.test(line)) return;
      const marked = MARK.test(line) || MARK.test(lines[i - 1] ?? "");
      if (marked) allowed.push({ file, line: i + 1, why: "marked" });
      else if (PHASE_B.includes(file)) allowed.push({ file, line: i + 1, why: "phase B (intake)" });
      else violations.push({ file, line: i + 1, text: line.trim().slice(0, 160) });
    });
  }
  return { violations, allowed };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { violations, allowed } = scanMailFileAccess();
  for (const v of violations) console.error(`[mail-files] ${v.file}:${v.line} decodes or writes mail_files.data directly — use loadMailFile / storeMailFile: ${v.text}`);
  console.log(`[mail-files] ${violations.length} violation(s), ${allowed.length} allowed (${allowed.filter((a) => a.why !== "marked").length} waiting for phase B)`);
  process.exit(violations.length ? 1 : 0);
}
