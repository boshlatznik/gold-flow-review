/**
 * ערכים מהמערכת הישנה שאין להם שדה בחדשה (legacy:<תווית>) — בעריכת הוראות התחנה.
 * כרטיס הפקע מציג אותם והעתקת פקע מעבירה אותם הלאה, אבל אין להם שדה בטופס — לכן הם מוצגים כאן עם מחיקה
 * (בעלים 15.12: "תוודא שאין מידע שמגיע בהעתקה ולא ניתן למחיקה"). המחיקה נשמרת עם "שמירה" של התחנה (saveTraits drop).
 * רק מנהל / קדם־דפוס (canDrop) מוחקים; אחרים רואים בלבד.
 */
import { X } from "lucide-react";
import type { LegacyTrait } from "@/lib/mes/traits-api";
import { useT } from "@/lib/i18n";

export function LegacyTraitRows({ items, drop, onDrop, canDrop }: { items: LegacyTrait[]; drop: string[]; onDrop: (key: string) => void; canDrop: boolean }) {
  const { t } = useT();
  const left = items.filter((item) => !drop.includes(item.key));
  if (!left.length) return null;
  return (
    <div className="grid gap-1.5" role="group" aria-label={t("st.legacyTraits")}>
      <p className="text-xs font-semibold text-muted">{t("st.legacyTraits")}</p>
      {left.map((item) => (
        <div key={item.key} className="grid items-center gap-1 text-sm sm:grid-cols-[10rem_1fr]">
          <span className="font-semibold text-muted">
            <bdi>{item.label}</bdi>
          </span>
          <span className="flex items-center gap-1.5 text-title">
            <bdi className="min-w-0 break-words">{item.value}</bdi>
            {canDrop ? (
              <button type="button" aria-label={t("st.removeItem", { item: item.label })} title={t("st.removeItem", { item: item.label })} className="ms-auto grid size-9 shrink-0 place-items-center rounded-lg border border-line text-muted hover:bg-paper hover:text-hold-ink" onClick={() => onDrop(item.key)}>
                <X className="size-4" />
              </button>
            ) : null}
          </span>
        </div>
      ))}
    </div>
  );
}
