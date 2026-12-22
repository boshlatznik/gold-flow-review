/**
 * כפתורי מסך ההשוואה מול הישנה (בעלים 2.11.2026: "תבצע את כל התיקונים בפועל. תוסיף את הכפתורים"). טהור, בלי מסד.
 * "להחזיר את כולן" לא כולל פקעות שהותאמו מול חשבשבת: הן אושרו, ומחזירים אותן רק אחת אחת.
 */
type CompareRow = { match: boolean; fix?: { kind: string; woId: string }; reconciled?: boolean; ref?: { poids: string[]; woId?: string; orderId?: string } };

/** הפקעות שנערכו כאן, פעם אחת: מה ש"להחזיר את כולן" מחזיר */
export function backToOldIds(rows: CompareRow[]): string[] {
  return [...new Set(rows.filter((r) => !r.match && r.fix?.kind === "resync" && !r.reconciled).map((r) => r.fix!.woId))];
}

/** הפקעות שהותאמו מול חשבשבת ועוד מוצגות כפער, פעם אחת: מה ש"להשאיר" משאיר */
export function reconciledRefs(rows: CompareRow[]): { woId: string; poids: string[] }[] {
  const out = new Map<string, { woId: string; poids: string[] }>();
  for (const r of rows) {
    const woId = r.ref?.woId;
    if (r.match || !r.reconciled || !woId) continue;
    out.set(woId, { woId, poids: [...new Set([...(out.get(woId)?.poids ?? []), ...(r.ref?.poids ?? [])])] });
  }
  return [...out.values()];
}
