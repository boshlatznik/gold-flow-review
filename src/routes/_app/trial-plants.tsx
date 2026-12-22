import { createFileRoute } from "@tanstack/react-router";
import { TrialPlants } from "@/modules/trial_demo/ui/pages/plants-page";

// מודול trial_demo (src/modules/trial_demo): הקובץ הזה הוא רק הכתובת; המסך במודול
export const Route = createFileRoute("/_app/trial-plants")({
  component: TrialPlants,
});
