/**
 * תעודת ייצוא: מה מודפס בסיכום (הבעלים 17.12.2026: "אני רוצה שליטה האם יופיע המידע no of pallets כן או לא יסומן V").
 * V = מודפס. מה שלא מסומן לא מודפס ולא עובר לחשבונית בחשבשבת (rules/packing-list NOTE_HIDE). בכרטיס הלקוח = ברירת המחדל, בטיוטה = התעודה הזו.
 */
import { useT } from "@/lib/i18n";
import { NOTE_HIDE, type NoteHideKey } from "@/lib/mes/rules/packing-list";

const LABEL: Record<NoteHideKey, "nh.pallets" | "nh.boxes" | "nh.weight"> = { pallets: "nh.pallets", boxes: "nh.boxes", weight: "nh.weight" };

export function NoteHideBoxes({ hide, onChange, hint }: { hide: readonly NoteHideKey[]; onChange: (next: NoteHideKey[]) => void; hint: "nh.hint" | "nh.cardHint" }) {
  const { t } = useT();
  const toggle = (key: NoteHideKey, shown: boolean) => onChange(NOTE_HIDE.filter((k) => (k === key ? !shown : hide.includes(k))));
  return (
    <fieldset className="grid gap-1 rounded-lg border border-line p-2 text-sm" aria-label={t("nh.title")}>
      <legend className="px-1 font-bold">{t("nh.title")}</legend>
      {NOTE_HIDE.map((key) => (
        <label key={key} className="flex items-center gap-2">
          <input type="checkbox" className="size-5" checked={!hide.includes(key)} onChange={(e) => toggle(key, e.target.checked)} data-note-hide={key} />
          <span dir="auto">{t(LABEL[key])}</span>
        </label>
      ))}
      <p className="text-xs text-muted">{t(hint)}</p>
    </fieldset>
  );
}
