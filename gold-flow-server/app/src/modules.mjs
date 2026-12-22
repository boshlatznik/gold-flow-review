// The compiled list of modules (docs/specs/gold-flow-server.md §9) and the install roles (the owner, 1.12.2026, via the CTO: chosen in the
// install wizard). The site and the wizard may choose which of THESE run, never add one.
//
// The core config carries explicit lists, and the core starts exactly the listed modules, nothing by default:
//   { "roles": ["main"], "modules": ["heartbeat"], "settings": { "heartbeat": { "everyMs": 30000 } } }
// A name that is not compiled in is ignored and logged. Which modules a role brings is the wizard's job (stage 3); the core only reads
// the lists it is given.
export const MODULES = ["heartbeat", "whatsapp", "backup", "monitor", "cache", "files", "print", "offline", "adkanit", "kiosk", "lumen", "erp-hashavshevet"];
/**
 * The modules that run only in the GoldFlowErp service, under the Hashavshevet account (§2): the main service never starts them, and
 * the ERP service starts nothing else. Stage 13: erp-hashavshevet holds only discovery, read only (§4).
 */
export const ERP_MODULES = ["erp-hashavshevet"];
/** the service the core runs in: GF_SERVICE from the host ("erp" for GoldFlowErp; anything else is the main service) */
export const serviceOf = (env = process.env) => (env.GF_SERVICE === "erp" ? "erp" : "main");
// the site's role ids (src/lib/mes/rules/gold-server.ts SERVER_ROLES), the same the first-run setup writes (host/src/roles.json)
export const ROLES = ["main", "print", "erp", "whatsapp", "attendance", "kiosk", "ci", "supplier-print"];

// the modules that keep data on the data drive: the setup's data folder and cap (core.json dataDir, dataCapGb) reach them as defaults
const DATA_MODULES = ["backup"];

const list = (v) => (Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === "string"))] : []);

/**
 * @param {"main" | "erp"} service which service this core is: a module of the other one is listed in `elsewhere`, never started here
 * @returns {{ roles: string[], run: { name: string, settings: object }[], unknown: string[], unknownRoles: string[], elsewhere: string[], problems: string[] }}
 */
export function chooseModules(config, service = "main") {
  const problems = [];
  if (!config || !Array.isArray(config.modules)) problems.push('no "modules" list in the config: no module is started');
  if (config && config.roles !== undefined && !Array.isArray(config.roles)) problems.push('"roles" must be a list');
  const asked = list(config?.modules);
  const askedRoles = list(config?.roles);
  const settings = config && typeof config.settings === "object" && config.settings ? config.settings : {};
  const here = (n) => (service === "erp" ? ERP_MODULES.includes(n) : !ERP_MODULES.includes(n));
  const data = {};
  if (config && typeof config.dataDir === "string" && config.dataDir) data.dataDir = config.dataDir;
  if (config && Number.isFinite(config.dataCapGb) && config.dataCapGb > 0) data.dataCapGb = config.dataCapGb;
  const run = asked
    .filter((n) => MODULES.includes(n) && here(n))
    .map((name) => ({ name, settings: { ...(DATA_MODULES.includes(name) ? data : {}), ...((typeof settings[name] === "object" && settings[name]) || {}) } }));
  return {
    roles: askedRoles.filter((r) => ROLES.includes(r)),
    run,
    elsewhere: asked.filter((n) => MODULES.includes(n) && !here(n)),
    unknown: asked.filter((n) => !MODULES.includes(n)),
    unknownRoles: askedRoles.filter((r) => !ROLES.includes(r)),
    problems,
  };
}
