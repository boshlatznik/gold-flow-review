import { createFileRoute } from "@tanstack/react-router";
import { VerifyPage } from "@/modules/trial_demo/ui/pages/verify-page";
import { trialLangOf } from "@/modules/trial_demo/rules/trial-lang";

// מודול trial_demo (src/modules/trial_demo): הקובץ הזה הוא רק הכתובת; המסך במודול
export const Route = createFileRoute("/trial_/verify")({
  validateSearch: (search: Record<string, unknown>) => ({
    token: typeof search.token === "string" ? search.token : "",
    lang: trialLangOf(search.lang),
  }),
  component: VerifyPage,
});
