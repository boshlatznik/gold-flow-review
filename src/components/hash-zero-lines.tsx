/**
 * שורות התעודה שנשלחות לחשבשבת במחיר 0 (בעלים 24.11.2026: שורה בלי מחיר נשלחת במחיר 0 ולא עוצרת את התעודה). מסומנות אחת אחת, עם הפקע:
 * אחרי השליחה "נשלח במחיר 0", לפניה "יישלח במחיר 0". המק״טים באים ממה שבדיקת השליחה שמרה על התעודה (rules/hash-zero-price), כלומר
 * אחרי שמחיר מההזמנה בחשבשבת כבר מולא. מוצג רק על המסך של האדמין, לא בהדפסה של התעודה
 */
import { useT } from "@/lib/i18n";
import { splitGuardText } from "@/lib/mes/rules/hash-zero-price";

export function HashZeroLines({ guard, hashStatus, lines }: { guard: string; hashStatus: string; lines: { itemCode: string; jobNo: string }[] }) {
  const { t } = useT();
  const codes = splitGuardText(guard).zero;
  if (!codes.length) return null;
  const sent = hashStatus === "sent" || hashStatus === "imported";
  return (
    <ul className="mt-3 grid gap-1 text-sm" aria-label={t("hashzero.title")}>
      {codes.map((code) => {
        const line = lines.find((l) => l.itemCode.trim().toLowerCase() === code.toLowerCase());
        return (
          <li key={code} className="flex flex-wrap items-center gap-2">
            <span dir="ltr" className="font-mono">{code}</span>
            {line ? <span className="text-muted">{t("hashzero.job", { job: line.jobNo })}</span> : null}
            <span className="rounded-md bg-[#fff6ea] px-2 py-0.5 font-semibold text-[#7a4a0c]">{t(sent ? "hashzero.sent" : "hashzero.willSend")}</span>
          </li>
        );
      })}
    </ul>
  );
}
