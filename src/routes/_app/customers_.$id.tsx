import { createFileRoute } from "@tanstack/react-router";
import { CustomerIntakePage } from "@/components/customer-intake-page";

/** עריכת לקוח קיים — אותו טופס כמו לקוח חדש, עם כל מה שבכרטיס (בעלים 31.10.2026) */
export const Route = createFileRoute("/_app/customers_/$id")({
  component: EditCustomerPage,
});

function EditCustomerPage() {
  const { id } = Route.useParams();
  return <CustomerIntakePage editId={id} />;
}
