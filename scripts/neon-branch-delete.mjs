#!/usr/bin/env node
/**
 * Deleting a restore branch in Neon (the owner 25.11.2026: "תוסיף workflow למחיקת הענף"). restore.yml leaves the branch it restored into
 * (restore-<night>-<hour>), so the site can be moved onto it; once it is not needed someone has to delete it, and until now that was
 * by hand in the Neon console. .github/workflows/restore-branch-delete.yml runs this.
 *
 * It deletes one branch, named exactly, and only a restore branch. Before anything is deleted it refuses when
 *   - the name is not restore-YYYY-MM-DD-HHMM;
 *   - no branch, or more than one, has that name;
 *   - the branch is the project's default (the live database) or protected, or other branches were made from it;
 *   - one of its addresses is the address of the live database (DATABASE_URL_BACKUP).
 * Without apply it only says what it would delete.
 *
 *   NEON_API_KEY, NEON_PROJECT_ID, LIVE_URL (optional), BRANCH, APPLY=true  →  node scripts/neon-branch-delete.mjs
 */
import { fileURLToPath } from "node:url";

export const RESTORE_NAME = /^restore-\d{4}-\d{2}-\d{2}-\d{4}$/;
const API = "https://console.neon.tech/api/v2";

/** the host of a Postgres address, without Neon's pooler suffix */
export function hostOf(url) {
  const m = /^[a-z]+:\/\/(?:[^@/]*@)?([^/:?]+)/i.exec(String(url ?? "").trim());
  return m ? m[1].toLowerCase().replace("-pooler", "") : "";
}

/**
 * @param {{ name: string, apply?: boolean, projectId: string, apiKey: string, liveUrl?: string, fetch?: typeof fetch }} input
 * @returns {Promise<{ id: string, name: string, createdAt: string, hosts: string[], deleted: boolean }>}
 */
export async function deleteRestoreBranch({ name, apply = false, projectId, apiKey, liveUrl = "", fetch: call = fetch }) {
  if (!RESTORE_NAME.test(String(name ?? ""))) throw new Error(`not a restore branch name (restore-YYYY-MM-DD-HHMM): ${name}`);
  if (!projectId || !apiKey) throw new Error("NEON_PROJECT_ID and NEON_API_KEY are needed");
  const api = async (method, path) => {
    const res = await call(`${API}/projects/${projectId}${path}`, { method, headers: { authorization: `Bearer ${apiKey}`, accept: "application/json" } });
    const text = await res.text();
    if (!res.ok) throw new Error(`Neon answered ${res.status} to ${method} ${path}${res.status === 401 ? " (NEON_API_KEY is not valid)" : res.status === 404 ? " (project or branch not found)" : ""}`);
    return text ? JSON.parse(text) : {};
  };
  const branches = (await api("GET", "/branches")).branches ?? [];
  const named = branches.filter((b) => b.name === name);
  if (named.length !== 1) throw new Error(named.length ? `${named.length} branches are named ${name}` : `no branch named ${name}. Restore branches now: ${branches.filter((b) => RESTORE_NAME.test(b.name)).map((b) => b.name).join(", ") || "none"}`);
  const branch = named[0];
  if (!/^br-[a-z0-9-]+$/.test(String(branch.id))) throw new Error(`unexpected branch id: ${branch.id}`);
  if (branch.default || branch.primary) throw new Error(`${name} is the project's default branch (the live database)`);
  if (branch.protected) throw new Error(`${name} is protected in Neon`);
  const children = branches.filter((b) => b.parent_id === branch.id);
  if (children.length) throw new Error(`other branches were made from ${name}: ${children.map((b) => b.name).join(", ")}`);
  const hosts = ((await api("GET", `/branches/${branch.id}/endpoints`)).endpoints ?? []).map((e) => hostOf(`postgres://${e.host}`)).filter(Boolean);
  const live = hostOf(liveUrl);
  if (live && hosts.includes(live)) throw new Error(`${name} answers at the address of the live database`);
  const out = { id: branch.id, name, createdAt: String(branch.created_at ?? ""), hosts, deleted: false };
  if (!apply) return out;
  await api("DELETE", `/branches/${branch.id}`);
  return { ...out, deleted: true };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const out = await deleteRestoreBranch({
      name: process.env.BRANCH,
      apply: process.env.APPLY === "true",
      projectId: process.env.NEON_PROJECT_ID,
      apiKey: process.env.NEON_API_KEY,
      liveUrl: process.env.LIVE_URL,
    });
    // the addresses are not printed: a branch address is half of a connection string
    console.log(out.deleted ? `deleted: ${out.name} (${out.id}), created ${out.createdAt}` : `would delete: ${out.name} (${out.id}), created ${out.createdAt}, ${out.hosts.length} address(es), none of them the live database. Run again with apply to delete it.`);
  } catch (error) {
    console.error(`::error::${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
