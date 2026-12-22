import { createFileRoute } from "@tanstack/react-router";
import { PaperReceivePage } from "@/modules/purchasing/ui/paper-receive-page";

// מודול הרכש (src/modules/purchasing): קליטת נייר במחסן בטלפון. נפתח כמו /receive (rules/roles canOpen): אדמין/ייצור או "מחסנאי"
export const Route = createFileRoute("/_app/receive_/paper")({
  component: PaperReceivePage,
});
