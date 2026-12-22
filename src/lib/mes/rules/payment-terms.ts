/**
 * תנאי תשלום בהצעת מחיר (בעלים, 25.10.2026):
 * "לקוח קיים ע״פ תנאים בכרטיס הלקוח — אלא אם נבחר אחרת; לקוח חדש בחירה: מזומן / 30+70 (30 מקדמה, 70 דחוי) / ש׳+30 / ש׳+60 / ש׳+90 וכו׳".
 * וגם: בכל הצעה הערה על תנאי התשלום והערה על סטייה כמותית.
 *
 * לא עושה: לא שומר — הכרטיס (customers.payment_terms) וההצעה (input.paymentTerms) שומרים.
 */

/** הבחירות הקבועות. אפשר גם טקסט חופשי (למשל "שוטף + 75") */
export const PAYMENT_TERMS = ["מזומן", "30% מקדמה, 70% דחוי", "שוטף + 30", "שוטף + 45", "שוטף + 60", "שוטף + 90", "שוטף + 120"] as const;

/** סטייה בכמות שהלקוח מתחייב לשלם עליה (באחוזים) */
export const QTY_DEVIATION_PCT = 10;

export function cleanTerms(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().replace(/\s+/g, " ").slice(0, 60) : "";
}

/** התנאים של ההצעה: מה שנבחר בה, אחרת מכרטיס הלקוח. ריק = עוד לא נקבע (לקוח חדש בלי בחירה) */
export function quoteTerms(picked: string | undefined, card: string | undefined): string {
  return cleanTerms(picked) || cleanTerms(card);
}

/** ההערות במכתב ללקוח: תנאי התשלום וסטייה כמותית */
export function quoteNotes(terms: string, deviationPct = QTY_DEVIATION_PCT): string[] {
  return [
    terms ? `תנאי תשלום: ${terms}` : "",
    // הנוסח של המכתב הקיים
    `יתכן סטייה בכמויות של כ־${deviationPct}%. הלקוח מתחייב לשלם את הסטייה.`,
  ].filter(Boolean);
}
