import { createFileRoute } from "@tanstack/react-router";
import { PrivacyPage } from "@/modules/trial_demo/ui/pages/privacy-page";
import { trialLangOf } from "@/modules/trial_demo/rules/trial-lang";

// מודול trial_demo (src/modules/trial_demo): הקובץ הזה הוא רק הכתובת; המסך במודול
export const Route = createFileRoute("/trial_/privacy")({
  validateSearch: (search: Record<string, unknown>) => ({ lang: trialLangOf(search.lang) }),
  head: () => ({ meta: [{ title: "GOLD FLOW · Trial terms and privacy" }] }),
  component: PrivacyPage,
});
