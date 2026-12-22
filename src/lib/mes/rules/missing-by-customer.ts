// "חסרים" של משאית (the owner 7.12: "חומת טקסט"): שורה אחת לכל לקוח עם מספר המשטחים שחסרים, הכי הרבה ראשון. טהור.
export type MissingRow = { customer: string; planned: number; scanned: number };

export function missingByCustomer(rows: MissingRow[]): { customer: string; missing: number }[] {
  const by = new Map<string, number>();
  for (const r of rows) {
    const left = r.planned - r.scanned;
    if (left > 0) by.set(r.customer, (by.get(r.customer) ?? 0) + left);
  }
  return [...by].map(([customer, missing]) => ({ customer, missing })).sort((a, b) => b.missing - a.missing || a.customer.localeCompare(b.customer));
}
