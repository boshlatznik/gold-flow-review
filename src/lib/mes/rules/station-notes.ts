/**
 * הערות לתחנה ("הערה לשלב") נכנסות לשדה "הערות מיוחדות" של אותה תחנה (משתמש, 18.10.2026: "כל ההערות בכל הפקעות
 * היו אמורים להיכנס להערות"). מכל מקור — פתיחת הזמנה, המערכת הישנה, מייל, העתקה — ההערה נבלעת בשדה (בלי לכפול
 * טקסט שכבר שם), והפס נשאר ריק. fillJobDefaults מפעיל את זה בכל פתיחה של ההוראות / התחנה; מיגרציה 0099 — לקיים.
 */
export type CenterTraits = Record<string, Record<string, string>>;

export function absorbStationNotes(traits: CenterTraits, notes: { centerId: string; text: string }[]): { traits: CenterTraits; changed: boolean } {
  let changed = false;
  const out: CenterTraits = { ...traits };
  for (const n of notes) {
    const text = (n.text ?? "").trim();
    if (!n.centerId || !text) continue;
    const cur = (out[n.centerId]?.note ?? "").trim();
    if (cur.includes(text)) continue;
    out[n.centerId] = { ...(out[n.centerId] ?? {}), note: cur ? `${cur}\n${text}` : text };
    changed = true;
  }
  return { traits: out, changed };
}
