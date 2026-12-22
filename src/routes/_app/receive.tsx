import { createFileRoute } from "@tanstack/react-router";
import { ReceivePage } from "@/modules/purchasing/ui/receive-page";

// מודול הרכש, חלק 5 (src/modules/purchasing): קבלת סחורה בטלפון. נפתח כשהמודול דולק — לאדמין/ייצור או למי שקיבל "מחסנאי" (rules/roles canOpen)
export const Route = createFileRoute("/_app/receive")({
  component: ReceivePage,
});
