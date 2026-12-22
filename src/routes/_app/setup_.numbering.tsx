import { createFileRoute } from "@tanstack/react-router";
import { NumberingStep } from "@/components/setup/numbering-step";
import { Shell } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";

// מספור (CTO 9.12): איפה כל סדרה ממשיכה. בעלים ואדמיניסטרציה (rules/roles canOpen, ובשרת api/numbering-settings requireRole).
// "setup_" — המסך עומד בפני עצמו ולא בתוך מסך האשף של ההתקנה (/setup), כמו ייבוא הנתונים
export const Route = createFileRoute("/_app/setup_/numbering")({ component: SetupNumbering });

function SetupNumbering() {
  const { t } = useT();
  return (
    <Shell title={t("num.title")} hint={t("num.hint")}>
      <NumberingStep />
    </Shell>
  );
}
