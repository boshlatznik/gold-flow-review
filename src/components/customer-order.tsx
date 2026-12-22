/**
 * מספר הזמנת לקוח לידי מספר הפקע במסכי העובדים (הבעלים 6.12). bdi: "73/051158" לא מתהפך בתוך עברית. ריק — לא מוצג.
 * variant "line": שורה שנייה (טלפון, כרטיס), עם התווית. variant "cell": התא בעמודה, בלי תווית (הכותרת שלה בעמודה).
 */
import { useT } from "@/lib/i18n";
import { customerOrderText } from "@/lib/mes/rules/customer-order";

export function CustomerOrder({ orderNo, variant = "line", className = "" }: { orderNo: string | null | undefined; variant?: "line" | "cell"; className?: string }) {
  const { t } = useT();
  const text = customerOrderText(orderNo);
  if (!text) return null;
  return (
    <span className={className} data-testid="customer-order">
      {variant === "line" ? <span className="text-muted">{t("worker.customerOrder")} </span> : null}
      <bdi dir="ltr">{text}</bdi>
    </span>
  );
}
