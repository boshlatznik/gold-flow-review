/**
 * המפתח של ערך מיוחד (בעלים 16.11: "לפעמים מקט מסוים משתמש עם מספר לקוחות שונים, וההבדל הוא בפרטים עצמם ... גם שם הלקוח,
 * גם המקט וגם הפרטים, ואז זה שומר את הערך המיוחד. כל שאר העבודות זה רק עבור דוט"):
 * לקוח + מק״ט + פרטים. עליו נשמרים אריזה "רק לפקע הזו" (item_pack), תווית מיכל לפי בקשת הלקוח (customer_labels)
 * ושילוט משטח מיוחד (customer_signs). כל השאר — לפי ה־DOT.
 * רווחים בקצוות ורווחים כפולים לא משנים את המפתח; אותיות ומילים — כן.
 */
export type SpecialKey = { customer: string; itemCode: string; details: string };

export const keyPart = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ");

export function specialKeyOf(row: { customer?: string | null; item_code?: string | null; details?: string | null }): SpecialKey {
  return { customer: keyPart(row.customer), itemCode: keyPart(row.item_code), details: keyPart(row.details) };
}

/** מפתח אחד כטקסט — להשוואה ולסטים */
export const specialKeyText = (k: SpecialKey) => `${k.customer}\u0001${k.itemCode}\u0001${k.details}`;

/** לתצוגה: "מק״ט 52150 · לקוח א · פרטים: מכסה" */
export function specialKeyLabel(k: SpecialKey): string {
  return [`מק״ט ${k.itemCode || "—"}`, k.customer || "בלי לקוח", k.details ? `פרטים: ${k.details}` : "בלי פרטים"].join(" · ");
}
