/**
 * מספר הזמנת לקוח (orders.order_no, כמו "73/051158" על תווית המשטח: "הזמנת לקוח") במסכי העובדים (הבעלים 6.12).
 * מקום אחד שמחליט מה מוצג ומה נכנס לחיפוש, כדי שכל רשימה תתנהג אותו דבר.
 */
export function customerOrderText(orderNo: string | null | undefined): string {
  return (orderNo ?? "").trim();
}

/** מילות החיפוש של שורה: מספר ההזמנה כמו שמוצג, וגם בלי רווחים ובלי "/" (הקלדה "73051158") */
export function customerOrderHay(orderNo: string | null | undefined): string {
  const text = customerOrderText(orderNo);
  return text ? `${text} ${text.replace(/[\s/\\-]+/g, "")}` : "";
}
