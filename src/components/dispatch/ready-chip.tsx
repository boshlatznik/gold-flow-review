/**
 * "X מוכנים · Y עדיין בייצור" (תכנון "הזמנה אחת, שני יעדים", the owner 4.12): אותו תג בלוח, ב־/m/warehouse ואצל הבעלים.
 * הכלל עצמו ב־rules/plan-vs-scan.ts (partsReadiness, readinessText); כאן רק התצוגה, עם פס התקדמות.
 */
import { readinessText } from "@/lib/mes/rules/plan-vs-scan";
import { useT } from "@/lib/i18n";

export function ReadyChip({ ready, inProduction, bar = false }: { ready: number; inProduction: number; bar?: boolean }) {
  const { t } = useT();
  const r = readinessText({ ready, inProduction });
  const total = ready + inProduction;
  const tone = r.key === "rd.ready" ? "bg-ok text-ok-ink" : r.key === "rd.split" ? "bg-[#FDF4E2] text-[#93650C]" : "bg-[#EEF3FB] text-[#1E40AF]";
  return (
    <span className="inline-flex flex-col gap-1" data-ready={ready} data-in-production={inProduction}>
      <span className={`w-fit rounded-full px-2 py-0.5 text-[11px] font-bold ${tone}`}>{t(r.key, r.vars)}</span>
      {bar && total > 0 ? (
        <span className="flex h-1.5 w-24 overflow-hidden rounded-full bg-soft" aria-hidden>
          <i className="block h-full bg-[#1B7A4B]" style={{ width: `${(ready / total) * 100}%` }} />
          <i className="block h-full bg-[#D9AD4B]" style={{ width: `${(inProduction / total) * 100}%` }} />
        </span>
      ) : null}
    </span>
  );
}
