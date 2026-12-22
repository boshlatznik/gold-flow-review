/**
 * העתקה לקומבינציה מקומבינציה של המערכת החדשה: איזה בן במקור מתאים לאיזה בן בחדשה.
 * לא לפי מק״ט ולא לפי מקום — לפי התפקיד של הבן: המילים שמבדילות בין הבנים במקור (מכסה / תחתית / במה עליונה,
 * או שם בפרטים כשהתיאור זהה) — ומי מהבנים החדשים מכיל אותן. מילים שמופיעות בכל הבנים (שם המוצר) לא מבדילות.
 * לא ברור (אין מילה מבדילה, או שני מקורות שווים) — null: הבן הולך אחרי האב, והמסך שואל.
 *
 * לא עושה: לא ניגש למסד.
 */

export type ChildText = { id: string; itemCode: string; description: string; details: string };

/** מילים: אותיות / ספרות, בלי סימנים; "במה" + "עליונה" נשארות שתי מילים */
export function words(text: string): string[] {
  return String(text ?? "")
    .toLowerCase()
    .replace(/["'״׳`]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w.length >= 2 || /\d/.test(w));
}

const textOf = (c: ChildText) => `${c.description} ${c.details}`;

/** לכל בן חדש — הבן במקור שמתאים לו, או null כשלא ברור */
export function matchChildren(source: ChildText[], target: ChildText[]): Map<string, string | null> {
  const out = new Map<string, string | null>();
  // אין בנים במקור (קומבינציה שכל השורות הוצאו ממנה, COMB/0095 16.12.2026): אין למי להתאים — כל בן חדש הולך אחרי האב
  if (source.length === 0) {
    for (const t of target) out.set(t.id, null);
    return out;
  }
  if (source.length === 1) {
    for (const t of target) out.set(t.id, source[0]!.id);
    return out;
  }
  const bags = source.map((s) => ({ s, w: new Set(words(textOf(s))) }));
  // מבדילות: מופיעות בחלק מהבנים במקור ולא בכולם
  const count = new Map<string, number>();
  for (const b of bags) for (const w of b.w) count.set(w, (count.get(w) ?? 0) + 1);
  const distinct = new Set([...count].filter(([, n]) => n < source.length).map(([w]) => w));
  for (const t of target) {
    const mine = new Set(words(textOf(t)));
    const scored = bags
      .map((b) => {
        let score = 0;
        for (const w of b.w) if (distinct.has(w) && mine.has(w)) score += 1;
        if (t.itemCode && b.s.itemCode && t.itemCode.trim().toLowerCase() === b.s.itemCode.trim().toLowerCase()) score += 0.5;
        return { id: b.s.id, score };
      })
      .sort((a, b) => b.score - a.score);
    const best = scored[0];
    const second = scored[1];
    out.set(t.id, best && best.score > 0 && (!second || best.score > second.score) ? best.id : null);
  }
  return out;
}
