/**
 * מודול הרכש — שקע במסך של הליבה: הסטטוס של בקשת חומר עזר בהיסטוריה של התחנה (components/materials-panel.tsx).
 * מוצג רק כשהמודול דולק (MaterialRequest.purchase לא null). בשפת העובד, בלי ספק ובלי מחיר.
 */
import { useT } from "@/lib/i18n";
import { fmtDate } from "@/lib/mes/rules/dates";
import { poNumberText } from "@/modules/purchasing/rules/order";
import type { RequestStatus, StationPurchase } from "@/modules/purchasing/rules/status";

const ST_KEY = {
  open: "mat.st.open",
  ordered: "mat.st.ordered",
  already: "mat.st.already",
  partial: "mat.st.partial",
  arrived: "mat.st.arrived",
  short: "mat.st.short",
  not_needed: "mat.st.not_needed",
} as const satisfies Record<RequestStatus, string>;
const ST_TONE: Record<RequestStatus, string> = {
  open: "bg-paper text-muted ring-1 ring-line",
  ordered: "bg-wait text-ink",
  already: "bg-wait text-ink",
  // חסר באספקה (בעלים 16.11): גם העובד שביקש רואה את זה
  partial: "bg-late text-late-ink",
  short: "bg-late text-late-ink",
  arrived: "bg-run text-run-ink",
  not_needed: "bg-paper text-muted",
};

/** רכש, חלק 1: מה קרה עם הבקשה — הוזמן (מספר, צפי), הגיע חלקית, הגיע. בלי ספק ובלי מחיר */
export function PurchaseStatus({ p }: { p: StationPurchase }) {
  const { t, num } = useT();
  const bits: string[] = [];
  if (p.number) bits.push(t("mat.st.order", { number: poNumberText(p.number) }));
  if ((p.status === "partial" || p.status === "short") && p.qty !== null && p.received !== null) bits.push(t("mat.st.got", { received: num(p.received), qty: num(p.qty) }));
  if (p.due && (p.status === "ordered" || p.status === "already" || p.status === "partial")) bits.push(t("mat.st.due", { date: fmtDate(p.due) }));
  return (
    <span className="flex flex-col gap-0.5">
      <span className={`w-fit whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-bold ${ST_TONE[p.status]}`}>{t(ST_KEY[p.status])}</span>
      {p.late ? <b className="text-xs text-late-ink">{t("mat.st.late")}</b> : null}
      {bits.length ? <span className="text-xs text-muted">{bits.join(" · ")}</span> : null}
    </span>
  );
}
