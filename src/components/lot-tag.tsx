import { isSideLot, sideOf } from "@/lib/mes/rules/two-sided";
import { useT } from "@/lib/i18n";

/**
 * "פרטים" מהמערכת הישנה (LOT): טעם / גרסה / סניף. פרט שהעובד חייב לראות — מודגש בכל מסך.
 * פק״ע דו־צדדית: תג הצד (צד א׳ / צד ב׳) לפי הפק״ע עצמה. "פרטים" שהם רק סימון צד ("צד B") לא מוצגים — התג מחליף אותם.
 */
export function LotTag({
  lot,
  job,
  className = "",
  size = "md",
  full = false,
  oneLine = false,
}: {
  lot?: string | null;
  job?: { woNo: string; itemCode?: string | null; description?: string | null; jobType?: string | null };
  className?: string;
  /** lg: בראש כרטיס הפקע */
  size?: "md" | "lg";
  /** כרטיס הפקע: כל הטקסט. בטבלה ובתור — עד שתי שורות */
  full?: boolean;
  /** "קשרים" בכרטיס: ה"פרטים" של פקע אחרת, בשורה אחת (הטקסט המלא ב־title) */
  oneLine?: boolean;
}) {
  const { t } = useT();
  const text = isSideLot(lot) ? "" : (lot ?? "").trim();
  const side = job ? sideOf(job) : "";
  if (!text && !side) return null;
  const type = size === "lg" ? "px-2 text-[15px] leading-6" : "px-1.5 text-sm";
  return (
    // max-w-full: גם ב־shrink-0 התג לא רחב מהעמודה — "פרטים" ארוכים נשברים לשורות ולא דוחפים את הטלפון הצידה
    <span className={`inline-flex max-w-full flex-wrap items-center gap-1 ${className}`}>
      {side ? (
        <span className={`inline-flex items-center rounded-md ${type} font-bold ${side === "a" ? "bg-action/15 text-action-ink" : "bg-ink text-card"}`} title={t("lot.twoSided")}>
          {t(side === "a" ? "side.a" : "side.b")}
        </span>
      ) : null}
      {text ? (
        <span className={`${full ? "whitespace-pre-line" : oneLine ? "line-clamp-1" : "line-clamp-2"} min-w-0 rounded-md bg-setup ${type} font-bold break-words text-ink`} title={`${t("lot.lot")}: ${text}`}>
          {text}
        </span>
      ) : null}
    </span>
  );
}
