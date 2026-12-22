import { createFileRoute } from "@tanstack/react-router";
import { ReceiptPage } from "@/modules/purchasing/ui/receipt-page";

// מודול הרכש, חלק 5 (src/modules/purchasing): קבלה אחת. נפתח כמו /receive (rules/roles canOpen)
export const Route = createFileRoute("/_app/receive_/$id")({
  component: ReceiptRoute,
});

function ReceiptRoute() {
  const { id } = Route.useParams();
  return <ReceiptPage id={id} />;
}
