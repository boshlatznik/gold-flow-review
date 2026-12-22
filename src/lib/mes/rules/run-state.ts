/**
 * מאפיינים שמתארים את ההרצה של פקע מסוימת, לא את המוצר (QA F5): אישור גרפי, גלופות לפויל / ראש הקמה שהוזמנו או במלאי
 * (ומתי). העתקה מפקע קודמת לא מעבירה אותם — אחרת הפקע החדשה "אושרה" ו"הוזמנו גלופות" לפני חודשיים, בלי שמישהו עשה דבר.
 * "עבודה חוזרת" / "לוחות חוזרים" לא נמחקים: הם מה שנבחר למוצר, וה־SKILL לא קובע שהעתקה הופכת אותם ל"כן".
 *
 * לא עושה: לא ניגש למסד.
 */

/** תחנה → המפתחות שנמחקים בהעתקה */
export const RUN_STATE_KEYS: Record<string, readonly string[]> = {
  prepress: ["approval"],
  foil: ["blockState", "blockStateAt"],
  glue: ["headState", "headStateAt"],
};

/** center_traits (JSON) בלי מצבי ההרצה. JSON לא קריא — כמו שהוא */
export function withoutRunState(raw: string | null | undefined): string {
  const text = raw || "{}";
  let traits: unknown;
  try {
    traits = JSON.parse(text);
  } catch {
    return text;
  }
  if (!traits || typeof traits !== "object" || Array.isArray(traits)) return text;
  const out = { ...(traits as Record<string, unknown>) };
  let changed = false;
  for (const [center, keys] of Object.entries(RUN_STATE_KEYS)) {
    const values = out[center];
    if (!values || typeof values !== "object" || Array.isArray(values)) continue;
    const kept = { ...(values as Record<string, unknown>) };
    for (const key of keys) {
      if (key in kept) {
        delete kept[key];
        changed = true;
      }
    }
    out[center] = kept;
  }
  return changed ? JSON.stringify(out) : text;
}
