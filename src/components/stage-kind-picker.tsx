/**
 * בורר סוג התחנה (migration 0353). משמש את מסך השלבים ואת שלב 3 באשף ההקמה: תחנה שנוספה בשם חדש מקבלת את ההתנהגות של הסוג שבחרו.
 * "ממתין למשלוח" לא נבחר לתחנה אחרת, ולתחנה המובנית שלו הבורר נעול.
 */
import { STAGE_KINDS, type StageKind } from "@/lib/mes/catalog";
import { useT } from "@/lib/i18n";

export function StageKindPicker({ value, onChange, disabled = false }: { value: StageKind; onChange: (kind: StageKind) => void; disabled?: boolean }) {
  const { t } = useT();
  const locked = value === "ship";
  const kinds = STAGE_KINDS.filter((k) => k !== "ship" || locked);
  return (
    <label className="grid gap-1 text-sm">
      {t("stk.label")}
      <select
        value={value}
        disabled={disabled || locked}
        onChange={(e) => onChange(e.target.value as StageKind)}
        className="h-11 rounded-lg border border-line bg-card px-2"
        aria-describedby="stage-kind-hint"
      >
        {kinds.map((k) => (
          <option key={k} value={k}>
            {t(`stk.${k}` as const)}
          </option>
        ))}
      </select>
      <span id="stage-kind-hint" className="text-xs text-muted">
        {locked ? t("stk.shipLocked") : t("stk.hint")}
      </span>
    </label>
  );
}
