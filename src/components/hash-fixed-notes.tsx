/**
 * מה תוקן בדרך לחשבשבת (CTO 24.11.2026, תוכנית A: "fix what can be fixed and add a remark"): טקסט שנחתך בגבול מילה, כמות שפוצלה לכמה שורות, שורה
 * שנמסרה 0, אסמכתא ארוכה, תו שאין בקובץ. ההערות נשמרות על התעודה (deliveries.hash_guard, FIXED_PREFIX) ובלוג שלה; כאן הן מוצגות לחוד, לא
 * כסיבה לאי־שליחה. לפני השליחה: "יתוקן בשליחה". מסך האדמין בלבד, לא בהדפסה
 */
import { useT } from "@/lib/i18n";
import { splitGuardText } from "@/lib/mes/rules/hash-zero-price";

export function HashFixedNotes({ guard, hashStatus }: { guard: string; hashStatus: string }) {
  const { t } = useT();
  const fixed = splitGuardText(guard).fixed;
  if (!fixed.length) return null;
  const sent = hashStatus === "sent" || hashStatus === "imported";
  return (
    <section className="mt-3 rounded-lg border border-line bg-paper p-3 text-sm" aria-label={t(sent ? "hashfix.title" : "hashfix.titleBefore")}>
      <strong>{t(sent ? "hashfix.title" : "hashfix.titleBefore")}</strong>
      <ul className="mt-1 grid gap-0.5">
        {fixed.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
    </section>
  );
}
