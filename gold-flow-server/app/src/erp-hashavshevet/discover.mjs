// Hashavshevet discovery, the file side (docs/specs/gold-flow-server.md §4, stage 13). Read only, by construction:
//   • it only asks the file system for names, sizes and dates (readdirSync, lstatSync). It never opens a file, never reads its contents,
//     never follows a link, and writes nothing. A test holds this file to those calls.
//   • the Windows side (registry, uninstall entries, the main program, the SQL instances and their service state) is read by the ERP
//     service's C# host (host/src/Erp/ErpProbe.cs) and comes here in the module's settings (`facts`): no SQL connection at all, no
//     PowerShell, no child process.
//   • the result stays on this computer (the module writes it to its own folder) and its summary goes into the module's state, which the
//     core redacts before it goes anywhere.
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";

/** at most this many entries per folder, two levels down (the old read-only scan looked at 3000 files, depth 2) */
export const LIMITS = { entries: 3000, depth: 2 };

const iso = (ms) => new Date(ms).toISOString().slice(0, 19);

/** a file or folder that was looked at: whether it is there, and its size and date. Never what is in it. */
export function fileFacts(path, fs = { lstatSync }) {
  if (typeof path !== "string" || !path) return { path: path ?? null, exists: false };
  try {
    const st = fs.lstatSync(path);
    return { path, exists: true, dir: st.isDirectory(), size: st.isFile() ? st.size : null, modified: iso(st.mtimeMs) };
  } catch (e) {
    return { path, exists: false, error: e?.code === "ENOENT" ? undefined : String(e?.code ?? e?.message ?? e) };
  }
}

/**
 * One folder: its entries' relative names, sizes and dates, at most LIMITS.entries, LIMITS.depth levels down. Links are listed, not
 * followed. A folder that cannot be read is reported with the reason; nothing is retried as another user.
 */
export function listFolder(root, fs = { lstatSync, readdirSync }, limits = LIMITS) {
  const top = fileFacts(root, fs);
  if (!top.exists || !top.dir) return { folder: root, exists: top.exists, files: [], dirs: 0, truncated: false, ...(top.error ? { error: top.error } : {}) };
  const files = [];
  let dirs = 0;
  let truncated = false;
  const errors = [];
  const walk = (dir, rel, depth) => {
    let names;
    try {
      names = fs.readdirSync(dir).sort();
    } catch (e) {
      errors.push(`${rel || "."}: ${e?.code ?? e?.message ?? e}`);
      return;
    }
    for (const name of names) {
      if (files.length >= limits.entries) {
        truncated = true;
        return;
      }
      const full = join(dir, name);
      const path = rel ? `${rel}\\${name}` : name;
      let st;
      try {
        st = fs.lstatSync(full);
      } catch (e) {
        errors.push(`${path}: ${e?.code ?? e?.message ?? e}`);
        continue;
      }
      if (st.isSymbolicLink()) files.push({ path, link: true, modified: iso(st.mtimeMs) });
      else if (st.isDirectory()) {
        dirs++;
        if (depth < limits.depth) walk(full, path, depth + 1);
      } else if (st.isFile()) files.push({ path, size: st.size, modified: iso(st.mtimeMs) });
    }
  };
  walk(root, "", 1);
  return { folder: root, exists: true, files, dirs, truncated, ...(errors.length ? { errors: errors.slice(0, 20) } : {}) };
}

/**
 * The whole discovery: the Windows facts from the host, every folder they name and the known roots, the interface folder and the import
 * file. `facts` is ErpFacts.ToJson() (registryKeys, registryPaths, products, mainExe, sql, roots, errors).
 */
export function discover(settings, fs = { lstatSync, readdirSync }, now = () => new Date()) {
  const facts = settings && typeof settings.facts === "object" && settings.facts ? settings.facts : {};
  const roots = Array.isArray(facts.roots) ? facts.roots.filter((r) => typeof r === "string") : [];
  const folders = roots.map((r) => listFolder(r, fs));
  return {
    part: "discovery",
    at: now().toISOString(),
    installed: facts.installed === true,
    sqlRunning: facts.sqlRunning === true,
    registryKeys: Array.isArray(facts.registryKeys) ? facts.registryKeys : [],
    registryPaths: Array.isArray(facts.registryPaths) ? facts.registryPaths : [],
    products: Array.isArray(facts.products) ? facts.products : [],
    mainExe: facts.mainExe ?? null,
    sql: Array.isArray(facts.sql) ? facts.sql.map((i) => ({ name: i?.name ?? null, service: i?.service ?? null, state: i?.state ?? null })) : [],
    folders,
    interfaceDir: fileFacts(settings?.interfaceDir, fs),
    importFile: fileFacts(settings?.importFile, fs),
    errors: Array.isArray(facts.errors) ? facts.errors : [],
  };
}

/** what goes into the module's state (the status window, the hello): counts and names, no file list */
export function summary(report) {
  return {
    at: report.at,
    installed: report.installed,
    products: report.products.map((p) => [p?.name, p?.version].filter(Boolean).join(" ")),
    mainExe: report.mainExe ? { version: report.mainExe.version ?? null, modified: report.mainExe.modified ?? null } : null,
    sql: report.sql.map((i) => `${i.name}=${i.state ?? "no service"}`),
    folders: report.folders.filter((f) => f.exists).map((f) => f.folder),
    files: report.folders.reduce((n, f) => n + f.files.length, 0),
    interfaceDir: report.interfaceDir.exists === true && report.interfaceDir.dir === true,
    importFile: report.importFile.exists === true,
    errors: report.errors.length + report.folders.reduce((n, f) => n + (f.errors?.length ?? 0) + (f.error ? 1 : 0), 0),
  };
}

const looksHash = /wiz|hash|חשבשבת|winhash|h-erp/i;
const norm = (p) => String(p ?? "").replace(/[\\/]+$/, "").toLowerCase();
const diff = (a, b) => ({ same: a.filter((x) => b.includes(x)).length, onlyOld: a.filter((x) => !b.includes(x)).slice(0, 10), onlyNew: b.filter((x) => !a.includes(x)).slice(0, 10) });
/** "localhost\\NAME" → "name", "localhost" → "mssqlserver" (the old scan names the server, the new one the instance) */
const instanceOf = (server) => {
  const s = String(server ?? "");
  const i = s.indexOf("\\");
  return (i >= 0 ? s.slice(i + 1) : "MSSQLSERVER").toLowerCase();
};

/**
 * The parity of stage 13 (§10): this discovery against the old read-only scan's last result (its JSON, copied by an administrator to the
 * ERP folder as hash-scan.json). Folders, Hashavshevet's programs, SQL instances: what both found, and what only one did. The old scan
 * looked in more places (every drive's top folders), so a folder only it saw is information, not a failure.
 */
export function compareWithScan(report, scan) {
  if (!scan || typeof scan !== "object") return { compared: false };
  const oldFolders = (Array.isArray(scan.folders) ? scan.folders : []).map((f) => norm(f?.folder)).filter(Boolean);
  const newFolders = report.folders.filter((f) => f.exists).map((f) => norm(f.folder));
  const prod = (p) => `${p?.name ?? ""} ${p?.version ?? ""}`.trim().toLowerCase();
  const oldProducts = (Array.isArray(scan.installed) ? scan.installed : []).filter((p) => looksHash.test(String(p?.name ?? "")) || looksHash.test(String(p?.publisher ?? ""))).map(prod);
  const newProducts = report.products.map(prod);
  const oldSql = (Array.isArray(scan.sql) ? scan.sql : []).map((s) => instanceOf(s?.server));
  const newSql = report.sql.map((s) => String(s.name ?? "").toLowerCase());
  const folders = diff(oldFolders, newFolders);
  const products = diff(oldProducts, newProducts);
  const sql = diff(oldSql, newSql);
  return {
    compared: true,
    scanAt: typeof scan.at === "string" ? scan.at : null,
    folders,
    products,
    sql,
    // what the new discovery must find of what the old one found: its programs and its SQL instances
    match: products.onlyOld.length === 0 && sql.onlyOld.length === 0,
  };
}
