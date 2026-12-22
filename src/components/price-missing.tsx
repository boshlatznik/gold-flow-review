/**
 * שורה בלי מחיר (CTO 24.11.2026; הבעלים 12:42: "every line with no price goes to Hashavshevet at price 0"): תג על השורה — בחלון ההזמנה, במסך
 * הפתיחה וברשימת הממתינים למשלוח — ורשימה בטיוטת התעודה, לפני ההנפקה. רק תצוגה: שום דבר לא נעצר. הכלל: rules/price-missing.ts
 */
import { useT } from "@/lib/i18n";

const tone = "rounded bg-[#fff6ea] px-1.5 py-0.5 text-xs font-semibold text-[#7a4a0c]";

export function PriceMissingChip({ className = "" }: { className?: string }) {
  const { t } = useT();
  return (
    <span className={`${tone} ${className}`} title={t("price.missingHint")} data-price-missing="">
      {t("price.missing")}
    </span>
  );
}

/** בטיוטת התעודה: אילו שורות יוצאות בלי מחיר, ואיפה משלימים */
export function PriceMissingNote({ lines }: { lines: { jobNo: string; itemCode: string; description: string }[] }) {
  const { t } = useT();
  if (!lines.length) return null;
  return (
    <section role="note" aria-label={t("price.noteTitle")} className="no-print rounded-lg border border-[#e7c9a2] bg-[#fff6ea] p-3 text-sm text-[#7a4a0c]">
      <strong>{t("price.noteTitle")}</strong>
      <ul className="mt-1 grid gap-0.5">
        {lines.map((l) => (
          <li key={`${l.jobNo}-${l.itemCode}`}>
            {t("price.wo", { n: l.jobNo })} · <bdi>{l.itemCode}</bdi> {l.description}
          </li>
        ))}
      </ul>
      <p className="mt-1">{t("price.noteBody")}</p>
    </section>
  );
}
