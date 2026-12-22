import { createFileRoute } from "@tanstack/react-router";
import { InvoicePage } from "@/modules/purchasing/ui/invoice-page";

// מודול הרכש, חלק 6 (src/modules/purchasing): חשבונית ספק אחת. בעלים ואדמיניסטרציה; נפתח רק כשהמודול דולק (rules/roles canOpen)
export const Route = createFileRoute("/_app/purchasing_/invoice/$id")({
  component: InvoiceRoute,
});

function InvoiceRoute() {
  const { id } = Route.useParams();
  return <InvoicePage id={id} />;
}
