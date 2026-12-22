/**
 * "איפה המשאיות עכשיו" (the owner 15.12: "מוטי (מחסנאי) לא רואה את מיקום הנהג"): the truck's location is on the warehouse home /m/warehouse,
 * which a worker on the site never opened. The ship queue and the pallet scan link to it (showTrucksWhere).
 */
import { Link } from "@tanstack/react-router";
import { Truck } from "lucide-react";
import { useProfile } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";
import { showTrucksWhere } from "@/lib/mes/rules/mobile-roles";

export function TrucksWhereLink() {
  const { t } = useT();
  const profile = useProfile();
  if (!showTrucksWhere(profile, profile.machines ?? [])) return null;
  return (
    <Link to="/m/warehouse" className="flex min-h-11 items-center gap-2 rounded-xl border border-line bg-card px-3 text-sm font-bold text-title" data-testid="trucks-where-link">
      <Truck className="size-5 shrink-0" aria-hidden />
      <span className="flex-1">{t("tw.link")}</span>
      <span className="text-xs font-semibold text-muted">{t("tw.linkHint")}</span>
    </Link>
  );
}
