/**
 * Platform module registry — module split, stage B (docs/platform/03-modules-and-dependencies.md, resolver #173).
 *
 * One entry per module: what it depends on, and what it owns — routes (URL prefixes), tabs of ניהול (/manage?tab=…), menu
 * entries (NAV item ids in rules/admin-nav.ts), the files that hold its server functions, its settings tables, its tables and the
 * migrations that created them. `activeModules` turns the modules a plant has switched on (plant_modules, Profile.modules) into the
 * active set: a module is active when it is always on, or switched on AND every module it requires is active.
 *
 * - `core` is the app as it is today (the "legacy app"): always on, cannot be switched off, owns every route, tab and menu entry
 *   that no other module claims. Moving an area out of the core = a new entry here that claims its routes / tabs / menu entries.
 * - The sold modules keep their ids, names, screens and tabs in src/modules/registry.ts (MODULES, the screen the owner switches
 *   them in reads it). This file adds the platform fields; `OWNERSHIP` is a Record over ModuleId, so a module added there without an
 *   entry here fails tsc.
 * - Dispatch is still part of the core, so the LOGIX switches require `core` here (03 §2 draws them over `dispatch`, which becomes a
 *   module of its own only when it is split out).
 * - Rollout switches (`logix.report`, `logix.shadow`, registry SWITCHES) are not modules: they never enter the active set and pass
 *   through `activeModuleIds` unchanged.
 *
 * Pure: no I/O, safe in the browser and in `npm test`. Nothing is wired to it yet (stage B PR 1): behavior is unchanged.
 */
import {
  DEFAULT_ON_IDS,
  MODULES,
  SWITCH_IDS,
  type ModuleId,
} from "../../modules/registry.ts";
import {
  resolveInstallPlan,
  SUPPORTED_MANIFEST_SCHEMA,
  type ManifestSubset,
} from "./module-resolver.ts";

export const CORE_MODULE_ID = "core" as const;
export type PlatformModuleId = typeof CORE_MODULE_ID | ModuleId;

export type PlatformModule = {
  id: PlatformModuleId;
  version: string;
  /** the core: always active, no switch */
  alwaysOn: boolean;
  /** required modules: this one is active only while all of them are */
  dependsOn: PlatformModuleId[];
  /** optional modules: a feature degrades without them, the module still works */
  optional: PlatformModuleId[];
  /** URL prefixes (like canOpen). The core: "*" = every route no other module claims */
  routes: string[];
  /** tabs of ניהול (/manage?tab=…). The core: "*" = the rest */
  tabs: string[];
  /** NAV item ids (rules/admin-nav.ts). The core: "*" = the rest */
  nav: string[];
  /** source files whose server functions belong to this module (each refuses while the module is off) */
  serverFunctions: string[];
  /** tables that hold the module's settings (a subset of `tables`) */
  settings: string[];
  /** tables the module owns (its namespace). The core: "*" */
  tables: string[];
  /** migration files that created the module's tables. The core: "*" */
  migrations: string[];
};

export const REST = "*";

type Ownership = Pick<
  PlatformModule,
  | "dependsOn"
  | "optional"
  | "nav"
  | "serverFunctions"
  | "settings"
  | "tables"
  | "migrations"
>;

const OWNERSHIP: Record<ModuleId, Ownership> = {
  purchasing: {
    dependsOn: ["core"],
    // 03 §2: optional connector_hashavshevet (still part of the core)
    optional: [],
    nav: ["purchasing", "receive"],
    serverFunctions: [
      "src/modules/purchasing/api.ts",
      "src/modules/purchasing/api-paper.ts",
      "src/modules/purchasing/api-v2.ts",
    ],
    settings: ["purchase_settings"],
    tables: [
      "purchase_closures",
      "purchase_counters",
      "purchase_dismissed",
      "purchase_invoice_counters",
      "purchase_invoice_lines",
      "purchase_invoices",
      "purchase_items",
      "purchase_lines",
      "purchase_note_memory",
      "purchase_op_suppliers",
      "purchase_operations",
      "purchase_order_events",
      "purchase_orders",
      "purchase_receipt_counters",
      "purchase_receipt_lines",
      "purchase_receipt_pallets",
      "purchase_receipts",
      "purchase_requisition_links",
      "purchase_requisitions",
      "purchase_settings",
      "purchase_snapshot",
      "purchase_subcontract_items",
      "purchase_subcontract_jobs",
      "purchase_subcontract_prices",
      "purchase_supplier_cards",
      "purchase_supplier_items",
      "purchase_suppliers",
      "purchase_temp_counters",
      "board_moves",
    ],
    migrations: [
      "0215_purchase_request_status.sql",
      "0217_purchase_orders.sql",
      "0219_purchase_send.sql",
      "0228_purchase_receive.sql",
      "0229_purchase_invoices.sql",
      "0231_subcontract_items.sql",
      "0314_purchase_operations.sql",
      "0316_supplier_note_memory.sql",
      "0325_purchasing_v2.sql",
    ],
  },
  meals: {
    dependsOn: ["core"],
    // 03 §2: optional printing (the fax; still part of the core)
    optional: [],
    nav: ["meals"],
    serverFunctions: [
      "src/modules/meals/api.ts",
      "src/modules/meals/automation-api.ts",
    ],
    settings: ["meal_settings", "meal_auto_settings"],
    tables: [
      "meal_auto_actions",
      "meal_auto_days",
      "meal_auto_settings",
      "meal_bot_sent",
      "meal_categories",
      "meal_delivery_fees",
      "meal_fax_log",
      "meal_handwriting",
      "meal_late_log",
      "meal_late_suggestions",
      "meal_manual_counts",
      "meal_menu_items",
      "meal_orders",
      "meal_pending_questions",
      "meal_restaurant_counts",
      "meal_relay_workers",
      "meal_settings",
      "meal_skips",
      "meal_wa_jobs",
      "meal_wa_messages",
    ],
    migrations: [
      "0186_meals.sql",
      "0187_meal_skips.sql",
      "0194_meal_fax.sql",
      "0312_meals_automation.sql",
      "0319_meals_relay_workers.sql",
      "0320_meal_manual_counts.sql",
      "0331_meal_late_lines.sql",
      "0349_meals_post_close.sql",
    ],
  },
  legacy: {
    dependsOn: ["core"],
    optional: [],
    // the tab ניהול → מערכת ישנה only; no menu entry of its own
    nav: [],
    serverFunctions: [
      "src/modules/legacy/api.ts",
      "src/modules/legacy/api-reset.ts",
      "src/modules/legacy/api-prepress.ts",
    ],
    settings: ["legacy_sync"],
    tables: [
      "legacy_decisions",
      "legacy_dry_seen",
      "legacy_issues",
      "legacy_keep",
      "legacy_map",
      "legacy_refresh",
      "legacy_screens",
      "legacy_sync",
    ],
    migrations: [
      "0035_legacy_map.sql",
      "0038_legacy_sync.sql",
      "0084_legacy_screens.sql",
      "0087_legacy_station_screens.sql",
    ],
  },
  logix_ops: {
    dependsOn: ["core"],
    optional: [],
    nav: [],
    serverFunctions: [
      "src/lib/mes/api/logix-ops.ts",
      "src/lib/mes/logix-ops-input.ts",
    ],
    settings: [],
    tables: [
      "logix_exceptions",
      "logix_proposals",
      "logix_qa_approvals",
      "promised_dates",
    ],
    migrations: [
      "0285_logix_promised_dates.sql",
      "0286_logix_proposals.sql",
      "0287_logix_exceptions.sql",
      "0296_logix_qa.sql",
    ],
  },
  logix_blocks: {
    dependsOn: ["core"],
    optional: [],
    nav: [],
    serverFunctions: ["src/lib/mes/logix.server.ts"],
    settings: [],
    tables: [],
    migrations: [],
  },
  logix_agent_notify: {
    dependsOn: ["core"],
    optional: [],
    nav: [],
    serverFunctions: ["src/lib/mes/logix.server.ts"],
    settings: [],
    tables: [],
    migrations: [],
  },
  // stage B PR 3: areas moved out of the core, on by default (registry defaultOn). Their data lives in core tables (work_orders plan
  // columns; the ops center only reads), so they own no tables or migrations
  gantt: {
    dependsOn: ["core"],
    optional: [],
    nav: ["gantt"],
    serverFunctions: ["src/modules/gantt/api.ts"],
    settings: [],
    tables: [],
    migrations: [],
  },
  // quotes (the owner 13.12.2026): out of the core, on by default. Its code still lives in src/lib/mes (quote*.ts); its tables were created
  // long before the module (quotes, quote_rules, agent_links), so it owns none here yet
  quotes: {
    dependsOn: ["core"],
    optional: [],
    nav: ["quote", "price"],
    serverFunctions: ["src/lib/mes/quote-api.ts", "src/lib/mes/api/agent.ts"],
    settings: [],
    tables: [],
    migrations: [],
  },
  ops_center: {
    dependsOn: ["core"],
    optional: [],
    nav: ["ops"],
    serverFunctions: ["src/modules/ops_center/api.ts"],
    settings: [],
    tables: [],
    migrations: [],
  },
  // the new phone app (the owner 2.12): one switch over /m, driver tasks and "המסלול עודכן". Its tables (qty_reservations, truck_tasks) are
  // shared with the dispatch core (0326), so none is owned here
  new_app: {
    dependsOn: ["core"],
    optional: [],
    nav: [],
    serverFunctions: ["src/lib/mes/api/mobile.ts", "src/lib/mes/api/truck-tasks.ts"],
    settings: [],
    tables: [],
    migrations: [],
  },
  // WhatsApp alerts to managers (the owner 2.12.2026). Its sources are the ops center's items (read through its server code), its transport the
  // meals WhatsApp queue (meal_wa_jobs, idem ntf:…); neither module has to be on for the other
  notify: {
    dependsOn: ["core"],
    optional: [],
    nav: [],
    serverFunctions: ["src/modules/notify/api.ts"],
    settings: ["notify_settings", "notify_categories", "notify_recipients", "notify_members"],
    tables: ["notify_categories", "notify_events", "notify_members", "notify_recipients", "notify_replies", "notify_sends", "notify_settings"],
    migrations: ["0327_notify.sql"],
  },
  // Work at suppliers (the owner 9.12.2026): one supplier work order per job × supplier. The order is a purchase order (purchase_orders,
  // auto = 'ext-job') with purchasing's numbering, PDF and mail; the purchasing module itself does not have to be on
  ext_po: {
    dependsOn: ["core"],
    optional: ["purchasing"],
    nav: ["ext-po"],
    serverFunctions: ["src/modules/ext_po/api.ts"],
    settings: ["ext_po_settings", "ext_stage_suppliers"],
    tables: ["ext_job_orders", "ext_job_suppliers", "ext_po_settings", "ext_stage_suppliers"],
    migrations: ["0346_ext_job_supplier_po.sql"],
  },
  // attendance, stage 1 (the owner 8.12.2026): punches from the phone against the entrance code, corrections, the export to Adkanit. Its member
  // columns (members.adkanit_no, members.punch_source) are added by its migration
  attendance: {
    dependsOn: ["core"],
    optional: [],
    nav: ["attendance"],
    serverFunctions: ["src/modules/attendance/api.ts"],
    settings: ["attendance_devices"],
    tables: ["attendance_attempts", "attendance_devices", "attendance_events", "attendance_export_items", "attendance_exports", "attendance_fixes"],
    migrations: ["0342_attendance.sql"],
  },
};

const CORE: PlatformModule = {
  id: CORE_MODULE_ID,
  version: "1.0.0",
  alwaysOn: true,
  dependsOn: [],
  optional: [],
  routes: [REST],
  tabs: [REST],
  nav: [REST],
  serverFunctions: [REST],
  settings: [],
  tables: [REST],
  migrations: [REST],
};

/** The catalog: the core first, then the sold modules in the order of MODULES */
export const PLATFORM_MODULES: readonly PlatformModule[] = [
  CORE,
  ...MODULES.map((m): PlatformModule => ({
    id: m.id,
    version: "1.0.0",
    alwaysOn: false,
    routes: [...m.screens],
    tabs: [...(m.tabs ?? [])],
    ...OWNERSHIP[m.id],
  })),
];

export function platformModule(id: string): PlatformModule | undefined {
  return PLATFORM_MODULES.find((m) => m.id === id);
}

/** The catalog as resolver manifests (module-manifest/v1 subset) */
export function catalogManifests(
  catalog: readonly PlatformModule[] = PLATFORM_MODULES,
): ManifestSubset[] {
  return catalog.map((m) => ({
    schema: SUPPORTED_MANIFEST_SCHEMA,
    id: m.id,
    version: m.version,
    requiredModules: m.dependsOn.map((id) => ({ id })),
    optionalModules: m.optional.map((id) => ({ id })),
  }));
}

/** Every module in dependency order (required before dependents); throws on a broken catalog (the catalog test catches it first) */
export function dependencyOrder(
  catalog: readonly PlatformModule[] = PLATFORM_MODULES,
): string[] {
  const r = resolveInstallPlan({
    manifests: catalogManifests(catalog),
    requested: catalog.map((m) => m.id),
    installed: [],
  });
  if (!r.ok) throw new Error(`module catalog: ${r.error.code}`);
  return r.plan;
}

const ORDER = dependencyOrder();

/**
 * The active set for a plant: the always-on modules, plus each switched-on module whose required modules are all active.
 * Unknown ids and rollout switches are ignored here. Deterministic, in dependency order.
 */
export function activeModules(
  enabled: readonly string[] | undefined,
  catalog: readonly PlatformModule[] = PLATFORM_MODULES,
): PlatformModuleId[] {
  const on = new Set(enabled ?? []);
  const order = catalog === PLATFORM_MODULES ? ORDER : dependencyOrder(catalog);
  const active = new Set<string>();
  for (const id of order) {
    const m = catalog.find((x) => x.id === id)!;
    if ((m.alwaysOn || on.has(id)) && m.dependsOn.every((d) => active.has(d)))
      active.add(id);
  }
  return order.filter((id) => active.has(id)) as PlatformModuleId[];
}

const SWITCHES = new Set<string>(SWITCH_IDS);

/**
 * What Profile.modules should hold: the switched-on modules that are active, plus the rollout switches as they are (sorted, like
 * the member query). The core is implied and not listed, as today.
 */
export function activeModuleIds(
  enabled: readonly string[] | undefined,
): string[] {
  const active = new Set<string>(activeModules(enabled));
  return [...new Set(enabled ?? [])]
    .filter(
      (id) => (active.has(id) && id !== CORE_MODULE_ID) || SWITCHES.has(id),
    )
    .sort();
}

/**
 * Profile.modules for a plant, from its plant_modules rows: `enabled` = ids with a row switched on, `disabled` = ids with a row
 * switched off. The active switched-on modules and the rollout switches, sorted. A module that is on by default (registry defaultOn)
 * is not listed here: `moduleActive` treats it as on unless it is in Profile.modulesOff, so Profile.modules keeps its shape.
 */
export function plantModules(
  enabled: readonly string[],
  disabled: readonly string[] = [],
): string[] {
  const off = new Set(disabled);
  return activeModuleIds(enabled.filter((id) => !off.has(id)));
}

/** The module that owns a route / tab / menu entry: the first non-core module that claims it, otherwise the core */
export function ownerOfRoute(path: string): PlatformModuleId {
  const clean = path.split("?")[0]!.replace(/\/+$/, "") || "/";
  const hit = PLATFORM_MODULES.find(
    (m) =>
      !m.alwaysOn &&
      m.routes.some(
        (p) =>
          clean === p || clean.startsWith(`${p}/`) || clean.startsWith(`${p}.`),
      ),
  );
  return hit?.id ?? CORE_MODULE_ID;
}
export function ownerOfTab(tab: string): PlatformModuleId {
  return (
    PLATFORM_MODULES.find((m) => !m.alwaysOn && m.tabs.includes(tab))?.id ??
    CORE_MODULE_ID
  );
}
export function ownerOfNav(itemId: string): PlatformModuleId {
  return (
    PLATFORM_MODULES.find((m) => !m.alwaysOn && m.nav.includes(itemId))?.id ??
    CORE_MODULE_ID
  );
}

/** What a person's profile says about the plant's modules (Profile.modules, Profile.modulesOff) */
export type ModuleState = {
  modules?: readonly string[];
  modulesOff?: readonly string[];
};

const activeMemo = new WeakMap<readonly string[], Set<string>>();
const NO_MODULES: readonly string[] = [];

/**
 * Is this module active for this person's plant? The core always is. `modules` = the switched-on ids (Profile.modules); a module that
 * is on by default (registry defaultOn) is active unless it is in `modulesOff`, so a profile that does not know about it behaves as
 * before it left the core. Memoized per `modules` array (canOpen / canTab / navFor ask for every screen and menu entry).
 */
export function moduleActive(who: ModuleState, id: string): boolean {
  if (id === CORE_MODULE_ID) return true;
  const list = who.modules ?? NO_MODULES;
  const off = who.modulesOff ?? NO_MODULES;
  if (off.length) {
    const no = new Set(off);
    return new Set<string>(
      activeModules([...list, ...DEFAULT_ON_IDS].filter((x) => !no.has(x))),
    ).has(id);
  }
  let set = activeMemo.get(list);
  if (!set) {
    set = new Set(activeModules([...list, ...DEFAULT_ON_IDS]));
    activeMemo.set(list, set);
  }
  return set.has(id);
}
