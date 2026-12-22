// What a person sees, for the platform parity test (_test/db/platform-parity.test.ts): every screen they may open, every ניהול tab,
// and the menu. Pure, no DB. The fixture next to it (fixtures/platform-parity.json) was written from `main` before stage B PR 2
// wired the platform registry into canOpen / canTab / navFor, so the test proves today's plant sees exactly what it saw.
import { navFor } from "@/lib/mes/rules/admin-nav";
import { canOpen, canTab, type ManagerRole } from "@/lib/mes/rules/roles";
import { plantModules } from "@/lib/platform/module-registry";

export const ROUTES = [
  "/",
  "/tasks",
  "/queue",
  "/station",
  "/centers",
  "/trace",
  "/floor",
  "/lookup",
  "/learn",
  "/live",
  "/brief",
  "/purchasing",
  "/purchasing/abc",
  "/purchasing.paper",
  "/purchasing/invoice/x",
  "/receive",
  "/receive/abc",
  "/receive.paper",
  "/chart",
  "/gantt",
  "/dies",
  "/release",
  "/open",
  "/route",
  "/traits",
  "/sheet",
  "/printed",
  "/inks",
  "/quote",
  "/die-layout",
  "/customers",
  "/items",
  "/order-print",
  "/order",
  // הגדרות חלופה A שלב 4 (14.12.2026): טבלת ההזמנות יצאה מ־/manage?tab=orders למסך משלה — נפתח בדיוק למי שראה את הלשונית
  "/orders",
  // שלב 5: ארוחות — העבודה היומית יצאה מ־/manage?tab=meals למסך משלה (מודול meals); הגדרות המשאיות ב־/dispatch (כבר ברשימה)
  "/meals",
  "/approvals",
  "/ops",
  "/ship",
  "/ship-scan",
  "/ship-sign",
  "/dispatch",
  "/manage",
  "/hash",
  "/trial-plants",
  "/trial",
  "/supplier-sign",
  "/unknown-screen",
];
// a fixed list (not MANAGE_TABS), so a PR that adds a tab does not move the fixture
export const TABS = [
  "orders",
  "wos",
  "people",
  "stages",
  "printers",
  "price",
  "legacy",
  "inbox",
  "partners",
  "ai",
  "backup",
  "tablets",
  "trucks",
  "meals",
  "modules",
  "unknown-tab",
];

const ALL = [
  "purchasing",
  "meals",
  "legacy",
  "logix_ops",
  "logix_blocks",
  "logix_agent_notify",
  "logix.report",
  "logix.shadow",
];
export const MODULE_SETS: Record<string, string[]> = {
  none: [],
  meals: ["meals"],
  purchasing: ["purchasing"],
  legacy: ["legacy"],
  today: ["legacy", "meals", "purchasing"],
  all: ALL,
};

type Persona = {
  role: "manager" | "operator";
  roles?: ManagerRole[];
  machines?: { id: string; name: string; centerId: string }[];
  partnerId?: string;
  salesAgent?: boolean;
  grants?: string[];
  trial?: unknown;
};
const mgr = (...roles: ManagerRole[]): Persona => ({
  role: "manager",
  roles,
  machines: [],
});
export const PERSONAS: Record<string, Persona> = {
  owner: mgr("owner"),
  sales: mgr("sales"),
  print: mgr("print"),
  production: mgr("production"),
  admin: mgr("admin"),
  prepress: mgr("prepress"),
  adminProduction: mgr("admin", "production"),
  operator: {
    role: "operator",
    roles: [],
    machines: [{ id: "m1", name: "M1", centerId: "print" }],
  },
  shipOperator: {
    role: "operator",
    roles: [],
    machines: [{ id: "m2", name: "M2", centerId: "ship" }],
  },
  storekeeper: {
    role: "operator",
    roles: [],
    machines: [],
    grants: ["purchasing.receive"],
  },
  salesAgent: { role: "operator", roles: [], machines: [], salesAgent: true },
  partner: {
    role: "operator",
    roles: [],
    machines: [],
    partnerId: "p1",
    grants: ["purchasing.receive"],
  },
  trial: { ...mgr("owner"), trial: { locked: false } },
};

/** `modules` = the plant's switched-on rows; Profile.modules is what loadMember makes of them (plantModules) */
export function view(p: Persona, modules: string[]) {
  const who = { ...p, modules: plantModules(modules) };
  return {
    routes: ROUTES.filter((r) => canOpen(who, r)).join(" "),
    tabs: TABS.filter((t) => canTab(who, t)).join(" "),
    nav: navFor(who)
      .map(
        (g) =>
          `${g.id}>${g.target}${g.targetSearch ? `?tab=${g.targetSearch.tab}` : ""}:${g.items.map((i) => i.id).join(",")}`,
      )
      .join(" | "),
  };
}

export function allViews() {
  const out: Record<string, ReturnType<typeof view>> = {};
  for (const [pn, p] of Object.entries(PERSONAS))
    for (const [mn, m] of Object.entries(MODULE_SETS))
      out[`${pn}/${mn}`] = view(p, m);
  return out;
}
