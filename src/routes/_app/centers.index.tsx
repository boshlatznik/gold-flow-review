import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { FileSearch, PackageCheck, ScanLine } from "lucide-react";
import { LaunchTile, Shell, useProfile } from "@/components/mes-ui";
import { MyReminders } from "@/components/my-reminders";
import { SupplierConnectorCard } from "@/components/supplier-connector-card";
import { CENTERS } from "@/lib/mes/catalog";
import { canOpen, canScanPallets, canSignNotes } from "@/lib/mes/rules/roles";
import { useT } from "@/lib/i18n";
import { lazy, Suspense } from "react";

// עבודה אצל ספקים (מודול ext_po): פורטל הספק — הזמנות העבודה שנשלחו לספק של המשתמש. השרת מסרב / מחזיר ריק כשהמודול כבוי
const SupplierOrders = lazy(() => import("@/modules/ext_po/ui/supplier-orders").then((m) => ({ default: m.SupplierOrders })));

export const Route = createFileRoute("/_app/centers/")({
  component: CentersPage,
});

function CentersPage() {
  const profile = useProfile();
  const navigate = useNavigate();
  const { t, center: centerLabel } = useT();
  // המסך הראשון של העובד (בעלים 2.11.2026): בלי "חזרה", ומה שהיה לו במסך הבית — תזכורות, סריקת משטחים, חשבשבת — כאן
  const worker = profile.role === "operator";
  const visible =
    profile.role === "manager"
      ? CENTERS
      : CENTERS.filter((c) => profile.machines.some((m) => m.centerId === c.id));

  function openCenter(centerId: string) {
    const machines = profile.machines.filter((m) => m.centerId === centerId);
    if (machines.length > 1) {
      void navigate({ to: "/centers/$centerId", params: { centerId } });
      return;
    }
    void navigate({
      to: "/queue/$centerId",
      params: { centerId },
      search: { machineId: machines[0]?.id ?? "" },
    });
  }

  return (
    <Shell
      title={t("centers.title")}
      backTo={worker ? undefined : "/"}
      hint={t("centers.hint")}
    >
      <div className="mx-auto grid w-full max-w-7xl flex-1 grid-cols-1 content-start gap-2 p-3 sm:grid-cols-2 lg:grid-cols-3">
        {worker ? (
          <div className="empty:hidden sm:col-span-2 lg:col-span-3">
            <MyReminders />
          </div>
        ) : null}
        {visible.length === 0 ? (
          <p className="text-sm text-muted sm:col-span-3">{t("centers.empty")}</p>
        ) : null}
        {visible.map((center) => {
          const count = profile.machines.filter((m) => m.centerId === center.id).length;
          const wash = center.column === 0 ? "bg-run" : center.column === 1 ? "bg-setup" : "bg-wait";
          return (
            <button
              key={center.id}
              type="button"
              onClick={() => openCenter(center.id)}
              className="flex min-h-20 items-center gap-3 rounded-lg border border-line bg-card px-3 text-start active:border-action"
            >
              <span className={`h-10 w-1.5 shrink-0 rounded-full ${wash}`} />
              <span>
                <span className="block text-lg font-bold">{centerLabel(center.id)}</span>
                <span className="text-sm text-muted">
                  {count > 1 ? t("centers.machines", { n: count }) : count === 1 ? t("centers.oneMachine") : t("centers.noEquipment")}
                </span>
              </span>
            </button>
          );
        })}
        {worker && canScanPallets(profile, profile.machines) ? canSignNotes(profile, profile.machines) ? (
          <LaunchTile to="/ship-scan" label={t("home.scanSign")} hint={t("home.scanSignHint")} icon={<ScanLine className="size-6" />} />
        ) : (
          <LaunchTile to="/ship-scan" label={t("home.scan")} hint={t("home.scanHint")} icon={<ScanLine className="size-6" />} />
        ) : null}
        {worker && canOpen(profile, "/receive") ? <LaunchTile to="/receive" label={t("home.receive")} hint={t("home.receiveHint")} icon={<PackageCheck className="size-6" />} /> : null}
        {/* ספק חיצוני: מדפסת במשרד שלו, מחוברת לספק שלו בלבד (CTO 25.11) */}
        {profile.partnerId ? <SupplierConnectorCard /> : null}
        {profile.partnerId ? (
          <Suspense fallback={null}>
            <SupplierOrders />
          </Suspense>
        ) : null}
        {worker && canOpen(profile, "/hash") ? <LaunchTile to="/hash" label={t("home.hash")} hint={t("home.hashShortHint")} icon={<FileSearch className="size-6" />} /> : null}
      </div>
    </Shell>
  );
}
