/**
 * מונה תווים לחשבשבת (CTO 24.11.2026, תוכנית C): מ־80% מהגבול מופיע "N / גבול". מעל הגבול — hard: "עד 100 תווים בחשבשבת (עכשיו 112)",
 * והשמירה נדחית באותה הודעה (rules/order-hash); soft: "בחשבשבת יישמר: …", מה שייכנס בפועל בגבול מילה, בלי לעצור. האורך כמו שהקובץ סופר
 * (fileLength: ניקוד לא נספר). onMove — "העבר את העודף לפרטים". מסך בלבד, לא בהדפסה
 */
import { useT } from "@/lib/i18n";
import { fileLength, IMOVEIN, lostChars, REF_DIGITS, safeCut } from "@/lib/mes/rules/hash-limits";
import { orderRefNote } from "@/lib/mes/rules/order-hash";

/** מאיזה חלק מהגבול המונה מופיע */
export const HASH_COUNT_FROM = 0.8;

export function HashCounter({ value, limit, hard = false, onMove, className = "" }: { value: string; limit: number; hard?: boolean; onMove?: () => void; className?: string }) {
  const { t } = useT();
  const len = fileLength(value);
  if (len < Math.ceil(limit * HASH_COUNT_FROM)) return null;
  const over = len > limit;
  const alarm = over && hard;
  return (
    <span className={`no-print mt-0.5 block text-[11px] leading-tight ${alarm ? "font-semibold text-late-ink" : "text-muted"} ${className}`} role={alarm ? "alert" : undefined} data-hash-counter="">
      {!over ? t("hashlen.count", { len, limit }) : hard ? t("hashlen.over", { len, limit }) : t("hashlen.kept", { text: safeCut(value, limit) })}
      {over && onMove ? (
        <button type="button" className="ms-1 font-semibold text-action-ink underline" onClick={onMove}>
          {t("hashlen.move")}
        </button>
      ) : null}
    </span>
  );
}

/**
 * "פרטים" לחשבשבת, כבר בפתיחת ההזמנה (the owner 16.12, rules/order-hash hashDetailsChoice): כשהפרטים ארוכים מ־20, שדה קטן עם מה שייכנס לעמודת
 * "פרטים" בחשבשבת — מוצע החיתוך בגבול מילה, והמשרד מתקן. הפרטים עצמם נשארים מלאים. undefined / ריק = ההצעה. עד 20 — המונה הרגיל. מעל 20 — אדום, והשמירה נדחית
 */
export function HashDetailsInput({ details, value, onChange, label }: { details: string; value: string | undefined; onChange: (value: string) => void; label: string }) {
  const { t } = useT();
  const limit = IMOVEIN.lineDetails.len;
  // עד 20: המונה הרגיל ("N / 20")
  if (fileLength(details.trim()) <= limit) return <HashCounter value={details} limit={limit} />;
  const suggested = safeCut(details.trim(), limit);
  const shown = value ?? suggested;
  const len = fileLength(shown);
  const over = len > limit || lostChars(shown).length > 0;
  return (
    <label className="no-print mt-1 block text-[11px] leading-tight text-muted" data-hash-details="">
      <span className="font-semibold">{t("hashlen.details", { limit })}</span>
      <input
        aria-label={label}
        className={`mt-0.5 block w-full rounded border px-1.5 py-1 text-xs ${over ? "border-late-ink text-late-ink" : "border-line"}`}
        value={shown}
        placeholder={suggested}
        onChange={(e) => onChange(e.target.value)}
      />
      {over ? (
        <span className="mt-0.5 block font-semibold text-late-ink" role="alert">
          {t("hashlen.over", { len, limit })}
        </span>
      ) : (
        <span className="mt-0.5 block">{t("hashlen.detailsHint")}</span>
      )}
    </label>
  );
}

/** אסמכתא 2 (9 ספרות) לא תחזיק מספר הזמנה ארוך יותר: אומרים מראש מה יקרה (rules/order-hash orderRefNote) */
export function HashOrderRefNote({ orderNo }: { orderNo: string }) {
  const { t } = useT();
  const runs = orderNo.match(/\d+/g) ?? [];
  if (!orderRefNote(orderNo)) return null;
  return (
    <span className="no-print mt-0.5 block text-[11px] leading-tight text-muted" data-hash-order-ref="">
      {t("hashlen.orderRef", { digits: REF_DIGITS, no: runs[0] ?? "" })}
    </span>
  );
}
