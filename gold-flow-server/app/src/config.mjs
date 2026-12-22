// Config of GOLD FLOW Server (docs/specs/gold-flow-server.md §11): written only by C# (UTF8Encoding(false)) or by Node, never by
// PowerShell, and every reader strips a leading BOM anyway. On GOLD-SERVER on 1.12.2026, PS 5.1 `Set-Content -Encoding UTF8` wrote
// config.json with a BOM and JSON.parse crashed the host before its first log line.
import { readFileSync, renameSync, writeFileSync } from "node:fs";

const BOM = 0xfeff;

/** true when the bytes start with the UTF-8 BOM (EF BB BF) */
export function hasBom(bytes) {
  return bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf;
}

/** the text without its leading BOMs (a file saved twice through a BOM-adding tool carries two: host-agent.ps1, 1.12) */
export function stripBom(text) {
  let i = 0;
  while (text.charCodeAt(i) === BOM) i++;
  return i ? text.slice(i) : text;
}

/** parse a config text: BOM or not, it must be one JSON object */
export function parseConfig(text, file = "config") {
  let value;
  try {
    value = JSON.parse(stripBom(text));
  } catch (e) {
    throw new Error(`${file}: not valid JSON (${e instanceof Error ? e.message : e})`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${file}: must be a JSON object`);
  return value;
}

/** read and parse a config file; { config, bom } so the self-test can flag a file that still has a BOM */
export function readConfig(file) {
  const bytes = readFileSync(file);
  return { config: parseConfig(bytes.toString("utf8"), file), bom: hasBom(bytes) };
}

/** write a config file as UTF-8 without a BOM, atomically (a crash mid-write never leaves half a file) */
export function writeConfig(file, value) {
  const text = `${JSON.stringify(value, null, 2)}\n`;
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, Buffer.from(stripBom(text), "utf8"));
  renameSync(tmp, file);
}
