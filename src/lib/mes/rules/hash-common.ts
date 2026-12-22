/**
 * החלקים של שאילתות חשבשבת שמשותפים ל־hash-query / hash-balance / hash-supply: קבוצות המסמכים ומפתח המק״ט.
 * עלה בלי יבוא מהם, כדי שלא יהיה מעגל (audit 2026-12, PR-10).
 */
export const DOC_GROUPS = {
  orders: { label: "הזמנות", one: "הזמנה", ids: [6, 11, 36, 96] },
  notes: { label: "תעודות משלוח", one: "ת. משלוח", ids: [4, 10, 119, 135] },
  invoices: { label: "חשבוניות", one: "חשבונית", ids: [1, 2, 8, 9, 35, 37, 57, 62, 87] },
  credits: { label: "זיכויים", one: "זיכוי", ids: [3, 73, 120, 136] },
  returns: { label: "החזרות", one: "החזרה", ids: [5, 74, 133, 134] },
  quotes: { label: "הצעות מחיר", one: "הצעת מחיר", ids: [7, 93, 94] },
} as const;
export type DocGroup = keyof typeof DOC_GROUPS;
export const DOC_GROUP_IDS = Object.keys(DOC_GROUPS) as DocGroup[];

export function groupOf(docType: number): DocGroup | null {
  for (const g of DOC_GROUP_IDS) if ((DOC_GROUPS[g].ids as readonly number[]).includes(docType)) return g;
  return null;
}

/** בדיוק כמו items.code_key במסד (מיגרציה 0120): אותיות קטנות, אנגלית, ספרות ועברית בלבד */
export function codeKey(code: string): string {
  return code.toLowerCase().replace(/[^a-z0-9א-ת]/g, "");
}
