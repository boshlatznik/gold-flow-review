/**
 * A core-only plant, opened the way builder A's wizard (/start, migration 0343) opens one, with today's tables (the owner 9.12.2026, core-only
 * simulation): an owner, every builtin stage (four switched off, as the wizard saves a deleted one), one machine per active stage (two
 * presses), a few people of each role, and NOTHING optional: no plant_modules row turned on, no mailbox, no Hashavshevet key (`hash_sync`),
 * no print agent, no printers at all, no API / bot keys, no demo rows (bootstrap's seedFloor is not run).
 *
 * When 0343 lands, `plants.edition` will be 'pilot' for such a plant; the column does not exist on main yet, so the mark here is the same
 * thing the wizard writes besides it: the four intake switches off (no mailbox) — and `isCorePlant` checks the plant holds nothing optional.
 */
import { raw, asUser } from "@/lib/db";
import { BUILTIN_CENTERS } from "@/lib/mes/catalog";

/** stages the wizard list had removed: saved switched off, exactly like /start */
export const CORE_OFF = ["windows", "mount", "uv", "recv"] as const;

export type CorePlant = {
  plantId: string;
  owner: string;
  admin: string;
  production: string;
  sales: string;
  /** a floor worker with a machine on every active stage except shipping */
  worker: string;
  /** a worker at "ממתין למשלוח" only (the warehouse keeper) */
  shipWorker: string;
  /** machine id per stage id */
  machine: Record<string, string>;
  /** the press has two machines */
  press2: string;
};

async function user(name: string): Promise<string> {
  const id = `core-${crypto.randomUUID().slice(0, 12)}`;
  await raw(`insert into "user"(id, name, email, "emailVerified") values ($1, $2, $3, true)`, [id, name, `${id}@core.test`]);
  return id;
}

export async function openCorePlant(name = "מפעל ליבה"): Promise<CorePlant> {
  const plantId = crypto.randomUUID();
  await raw(`insert into plants (id, name) values ($1, $2)`, [plantId, name]);
  // what /start writes for a plant with no mailbox
  await raw(`update plants set intake_auto_triage = 'off', intake_rules_mode = 'off', intake_item_memory = 'off', intake_model_choice = 'off', intake_learning_capture = false where id = $1`, [plantId]).catch(() => []);
  const owner = await user("בעלת המפעל");
  await raw(`insert into members (user_id, plant_id, display_name, role, roles, can_approve_mail, gets_recovery) values ($1, $2, $3, 'manager', 'owner', true, true)`, [owner, plantId, "בעלת המפעל"]);
  // every builtin stage, in the wizard's order; the removed ones saved off
  const rows = BUILTIN_CENTERS.map((c, i) => ({ id: c.id, name: c.name, col: c.column, position: i, active: !(CORE_OFF as readonly string[]).includes(c.id), box: Boolean(c.boxLabels) }));
  for (const r of rows) {
    await raw(`insert into plant_stages (plant_id, id, name, col, position, active, builtin, box_labels, outsource) values ($1, $2, $3, $4, $5, $6, true, $7, false)`, [plantId, r.id, r.name, r.col, r.position, r.active, r.box]);
  }
  const machine: Record<string, string> = {};
  for (const r of rows.filter((x) => x.active)) {
    const id = crypto.randomUUID();
    machine[r.id] = id;
    await raw(`insert into machines (id, plant_id, center_id, name, active) values ($1, $2, $3, $4, true)`, [id, plantId, r.id, `${r.name} 1`]);
  }
  const press2 = crypto.randomUUID();
  await raw(`insert into machines (id, plant_id, center_id, name, active) values ($1, $2, 'print', 'הדפסה 2', true)`, [press2, plantId]);
  const manager = async (label: string, roles: string) => {
    const id = await user(label);
    await raw(`insert into members (user_id, plant_id, display_name, role, roles) values ($1, $2, $3, 'manager', $4)`, [id, plantId, label, roles]);
    return id;
  };
  const admin = await manager("מנהלת אדמיניסטרציה", "admin");
  const production = await manager("מנהל ייצור", "production");
  const sales = await manager("סוכן מכירות", "sales");
  const operator = async (label: string, machines: string[]) => {
    const id = await user(label);
    await raw(`insert into members (user_id, plant_id, display_name, role, username) values ($1, $2, $3, 'operator', $4)`, [id, plantId, label, `w${id.slice(-8)}`]);
    for (const m of machines) await raw(`insert into machine_grants (user_id, machine_id) values ($1, $2)`, [id, m]);
    return id;
  };
  const worker = await operator("עובד רצפה", [...Object.entries(machine).filter(([c]) => c !== "ship").map(([, m]) => m), press2]);
  const shipWorker = await operator("מחסנאי", [machine.ship!]);
  asUser(owner);
  return { plantId, owner, admin, production, sales, worker, shipWorker, machine, press2 };
}

/** the plant really holds nothing optional: the precondition of every step of the simulation */
export async function optionalLeftovers(plantId: string): Promise<string[]> {
  const count = async (q: string) => Number(((await raw(q, [plantId])) as { n: number }[])[0]?.n ?? 0);
  const out: string[] = [];
  const checks: [string, string][] = [
    ["modules on", `select count(*)::int as n from plant_modules where plant_id = $1 and enabled`],
    ["printers", `select count(*)::int as n from printers where plant_id = $1`],
    ["print agents", `select count(*)::int as n from print_agents where plant_id = $1`],
    ["mailboxes", `select count(*)::int as n from mailboxes where plant_id = $1`],
    ["hash key", `select count(*)::int as n from hash_sync where plant_id = $1`],
    ["logistics bot", `select count(*)::int as n from logistics_bot where plant_id = $1`],
    ["driver devices", `select count(*)::int as n from driver_devices where plant_id = $1`],
    ["dies", `select count(*)::int as n from dies where plant_id = $1`],
    ["purchase orders", `select count(*)::int as n from purchase_orders where plant_id = $1`],
  ];
  for (const [label, q] of checks) {
    const n = await count(q).catch(() => 0);
    if (n) out.push(`${label}: ${n}`);
  }
  return out;
}
