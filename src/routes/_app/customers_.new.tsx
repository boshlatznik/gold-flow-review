import { createFileRoute } from "@tanstack/react-router";
import { CustomerIntakePage } from "@/components/customer-intake-page";
import { safeBack } from "@/lib/mes/rules/customer-intake";

export const Route = createFileRoute("/_app/customers_/new")({
  validateSearch: (s: Record<string, unknown>): { name?: string; back?: string } => ({
    name: typeof s.name === "string" ? s.name.slice(0, 120) : undefined,
    back: safeBack(s.back) || undefined,
  }),
  component: NewCustomerPage,
});

/**
 * קליטת לקוח חדש (בעלים 25.10.2026): איתור ברשם החברות והשותפויות (ח.פ. / שם), מילוי הפרטים מהרשם,
 * אזהרה על לקוח שכבר קיים, ופרטים מלאים — אנשי קשר, תנאי תשלום, סוכן, שפה, חו״ל, אספקה.
 * נפתח גם ממסך ההצעות (back) — אחרי השמירה חוזרים לשם עם הלקוח החדש.
 */
function NewCustomerPage() {
  const search = Route.useSearch();
  return <CustomerIntakePage name={search.name} back={search.back} />;
}
