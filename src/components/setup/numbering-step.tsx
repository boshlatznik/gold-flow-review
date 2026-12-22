/**
 * מספור כשלב באשף ההתקנה (CTO 9.12): אותו מסך של /setup/numbering, עם "דילוג" ו־onDone אחרי כל שמירה.
 *
 * לא עושה: לא מכיר את האשף עצמו (התקדמות, רשימת שלבים) — רק מקבל onSkip / onDone.
 */
import { SetupNumberingPage } from "@/components/setup-numbering";

/** plantId / lang: מה שהאשף מעביר (המפעל והשפה נקראים מהפרופיל במסך) — לא נדרשים */
export function NumberingStep({ onSkip, onDone }: { plantId?: string; lang?: string; onSkip?: () => void; onDone?: () => void }) {
  return <SetupNumberingPage onSkip={onSkip} onDone={onDone} />;
}
