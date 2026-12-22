/**
 * לפני השליחה לחשבשבת (CTO 24.11.2026, תוכנית C: "detected early"): בטיוטת תעודה ובתעודה שעוד לא נשלחה — מה ייעצר, מה יתוקן בדרך, ואיזה
 * חשבון / כרטיס פריט ייפתחו בחשבשבת לפני התעודה. הנתונים: readDelivery → hashPreview (אותה בדיקה ואותם תיקונים של הריצה). מסך בלבד, לא בהדפסה
 */
import { useT } from "@/lib/i18n";
import type { HashPreview } from "@/lib/mes/api/delivery";

export function HashPreviewBox({ preview }: { preview: HashPreview | null }) {
  const { t } = useT();
  if (!preview) return null;
  const { hold, fixed, newAccount, newItems } = preview;
  if (!hold.length && !fixed.length && !newAccount && !newItems.length) return null;
  return (
    <div className="no-print mt-3 grid gap-2" data-testid="hash-preview">
      {hold.length ? (
        <section role="alert" aria-label={t("hashpre.hold")} className="rounded-lg border border-[#e7c9a2] bg-[#fff6ea] p-3 text-sm text-[#7a4a0c]">
          <strong>{t("hashpre.hold")}</strong>
          <ul className="mt-1 grid gap-0.5">
            {hold.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
          <p className="mt-1">{t("hashpre.holdHint")}</p>
        </section>
      ) : null}
      {fixed.length ? (
        <section aria-label={t("hashfix.titleBefore")} className="rounded-lg border border-line bg-paper p-3 text-sm">
          <strong>{t("hashfix.titleBefore")}</strong>
          <ul className="mt-1 grid gap-0.5">
            {fixed.map((text) => (
              <li key={text}>{text}</li>
            ))}
          </ul>
        </section>
      ) : null}
      {newAccount || newItems.length ? (
        <section role="note" className="rounded-lg border border-line bg-paper p-3 text-sm text-muted">
          {newAccount ? <p>{t("hashacct.new")}</p> : null}
          {newItems.length ? (
            <p>
              {t("hashpre.newItems", { codes: newItems.join(", ") })}
            </p>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
