import { createFileRoute } from "@tanstack/react-router";
import { PaperPage } from "@/modules/purchasing/ui/paper-page";

// מודול הרכש (src/modules/purchasing): נייר לפקעות — הצורך, המלאי, הטיוטות והקליטות לבדיקה. נפתח כמו /purchasing
export const Route = createFileRoute("/_app/purchasing_/paper")({
  component: PaperPage,
});
