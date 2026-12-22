/**
 * ייבוא נתוני התקנה כשלב באשף ההתקנה (CTO 9.12): אותו מסך של /setup/import, עם "דילוג" ו־onDone כשלשונית הסתיימה.
 * `incoming` — שורות שנמשכו מחשבשבת (בדפדפן הן מגיעות כטבלה; בשרת — importRows), שנכנסות לאותה התאמה, בדיקה וקליטה.
 *
 * לא עושה: לא מכיר את האשף עצמו (התקדמות, רשימת שלבים) — רק מקבל onSkip / onDone.
 */
import { SetupImportPage, type IncomingRows } from "@/components/setup-import";
import type { ImportKind } from "@/lib/mes/rules/data-import";

/** plantId: what the wizard passes (the plant exists, the profile may not be loaded yet); without it the screen reads the profile. lang: unused */
export function ImportStep({ plantId, incoming, onSkip, onDone }: { plantId?: string; lang?: string; incoming?: IncomingRows; onSkip?: () => void; onDone?: (kind: ImportKind) => void }) {
  return <SetupImportPage plantId={plantId} incoming={incoming} onSkip={onSkip} onDone={onDone} />;
}
