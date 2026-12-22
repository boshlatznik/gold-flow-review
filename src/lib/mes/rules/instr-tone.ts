/**
 * צבע לערך בהוראות לפקע (בעלים 18.11, טאבלט בהדפסה: "מאוד מאוד קטן ולא ברור ... אם זה חוזר, לא חוזר, להגיד. אם יש בלנקט סלקטיבי, לסמן").
 * - "כן" בשדה רגיל → yes (ירוק, ✓): יש בלנקט / פרוצס / ייבוש.
 * - עבודה חוזרת: הערך "חוזר/חוזרת", או "כן" בשדה שהשם שלו "חוזר…" → repeat (כחול). "חדש/ה", "לא חוזר", או "לא" בשדה כזה → new (כהבעלים).
 *   "לא" בשדה חוזר מוצג (חדש זה מידע לעובד), "לא" בשדה רגיל נשאר מוסתר כמו קודם (בעלים 10.11).
 * טהור, בלי מסד.
 */
export type InstrTone = "yes" | "repeat" | "new" | "";

const repeatField = (label: string) => /חוזר/.test(label);

export function instrTone(label: string, value: string | undefined): InstrTone {
  const v = (value ?? "").trim().replace(/\s+/g, " ");
  if (!v) return "";
  if (/^(עבודה )?חוזר(ת|ים|ות)?$/.test(v)) return "repeat";
  if (/^(עבודה )?(חדש(ה|ים|ות)?|לא חוזר(ת|ים|ות)?)$/.test(v)) return "new";
  if (repeatField(label)) {
    if (v === "כן") return "repeat";
    if (v === "לא") return "new";
  }
  return v === "כן" ? "yes" : "";
}

/** הערה שפותחת ב"חוזר" / "חדש" (כמו "חוזר" בהערות של 14696) — גם היא מסומנת */
export function noteTone(text: string | undefined): InstrTone {
  const first = (text ?? "")
    .trim()
    .split(/[\s,.;:–-]+/)
    .slice(0, 2)
    .join(" ");
  const tone = instrTone("", first) || instrTone("", first.split(" ")[0]);
  return tone === "yes" ? "" : tone;
}
