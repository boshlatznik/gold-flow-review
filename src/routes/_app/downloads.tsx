import { createFileRoute } from "@tanstack/react-router";
import { DownloadsPage } from "@/components/downloads";
import { Shell } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";

// הורדות (הבעלים 2.12.2026: "כל ההורדות במקום אחד"): בעלים ואדמיניסטרציה (rules/roles canOpen, ובשרת getDownloads requireRole)
export const Route = createFileRoute("/_app/downloads")({ component: Downloads });

function Downloads() {
  const { t } = useT();
  return (
    <Shell title={t("dls.title")} hint={t("dls.tileHint")}>
      <DownloadsPage />
    </Shell>
  );
}
