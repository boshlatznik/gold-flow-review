import { Link, useRouterState } from "@tanstack/react-router";
import { useT, type MessageKey } from "@/lib/i18n";
import { canOpen } from "@/lib/mes/rules/roles";
import { useProfile } from "@/components/mes-ui";

/**
 * PURCHASING-V2: שורת הלשוניות של מודול הרכש (docs/specs/purchasing-v2.md §5.1) — סקירה, דרישות וטיוטות, ספקים, נייר לפקעות.
 * כל לשונית רק למי שהמסך נפתח לו (canOpen). הכתובות הקיימות נשארות כמו שהן.
 */
const TABS: { to: string; key: MessageKey }[] = [
  { to: "/purchasing", key: "pv2.tab.today" },
  { to: "/purchasing/requisitions", key: "pv2.tab.req" },
  { to: "/purchasing/suppliers", key: "pv2.tab.sup" },
  { to: "/purchasing/paper", key: "pv2.tab.paper" },
];

export function HubTabs() {
  const { t } = useT();
  const profile = useProfile();
  const path = useRouterState({ select: (s) => s.location.pathname }).replace(/\/+$/, "");
  const on = (to: string) => (to === "/purchasing" ? path === "/purchasing" : path === to || path.startsWith(`${to}/`));
  return (
    <nav className="flex flex-wrap gap-1 border-b border-line" aria-label={t("pv2.tab.today")}>
      {TABS.filter((x) => canOpen(profile, x.to)).map((x) => (
        <Link
          key={x.to}
          to={x.to}
          className={`-mb-px border-b-[3px] px-3 py-2 text-sm font-bold ${on(x.to) ? "border-action text-title" : "border-transparent text-muted hover:text-title"}`}
        >
          {t(x.key)}
        </Link>
      ))}
    </nav>
  );
}
