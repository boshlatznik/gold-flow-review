import { createFileRoute } from "@tanstack/react-router";
import { ImportStep } from "@/components/setup/import-step";
import { Shell } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";

// ייבוא נתוני התקנה (the owner 8.12): לקוחות, פריטים ומבלטים מקובץ. בעלים ואדמיניסטרציה (rules/roles canOpen, ובשרת api/data-import requireRole).
// "setup_" — המסך עומד בפני עצמו ולא בתוך מסך האשף של ההתקנה (/setup), שאליו הוא מקושר מהרשימה
export const Route = createFileRoute("/_app/setup_/import")({ component: SetupImport });

function SetupImport() {
  const { t } = useT();
  return (
    <Shell title={t("imp.title")} hint={t("imp.hint")}>
      <ImportStep />
    </Shell>
  );
}
