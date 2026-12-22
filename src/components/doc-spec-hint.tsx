/**
 * פתיחת הזמנה: המפרט שנקרא מהמסמך לשורה הזו (rules/po-spec) — שורה קטנה מתחת ל"פרטים", כדי שיראו מה ייכנס למפרט של הפקע.
 * ✕ מסיר אותו מהשורה (קריאה שגויה): אז נשאר רק מה שבראש הטופס. לא מודפס.
 * שמות השדות מהקטלוג (SPEC_GROUPS), כמו בכרטיס המפרט.
 */
import { SPEC_GROUPS, type SpecKey } from "@/lib/mes/catalog";
import { useT } from "@/lib/i18n";
import { PO_SPEC_KEYS, type PoSpec } from "@/lib/mes/rules/po-spec";

const LABEL = new Map<SpecKey, string>(SPEC_GROUPS.flatMap((group) => group.rows.map((row) => [row.key, row.label] as [SpecKey, string])));

/** המפרט כטקסט: מידות וגיליון כמכפלה, השאר "שדה ערך" */
function docSpecText(spec: PoSpec): string {
  const parts: string[] = [];
  const size = [spec.lengthMm, spec.widthMm, spec.heightMm].filter(Boolean);
  if (size.length) parts.push(`${size.join("×")} מ״מ`);
  if (spec.material || spec.gsm) parts.push([spec.material, spec.gsm && `${spec.gsm} ${LABEL.get("gsm")}`].filter(Boolean).join(" "));
  if (spec.sheetW && spec.sheetL) parts.push(`${LABEL.get("sheetW")} ${spec.sheetW}×${spec.sheetL}`);
  const shown = new Set<string>(["lengthMm", "widthMm", "heightMm", "material", "gsm", "sheetW", "sheetL", "die", "finishNote"]);
  for (const key of PO_SPEC_KEYS) {
    if (shown.has(key) || !spec[key]) continue;
    parts.push(`${LABEL.get(key) ?? key} ${spec[key]}`);
  }
  if (spec.finishNote) parts.push(spec.finishNote);
  return parts.join(" · ");
}

export function DocSpecHint({ spec, onDrop }: { spec: PoSpec | undefined; onDrop: () => void }) {
  const { t } = useT();
  const text = spec ? docSpecText(spec) : "";
  if (!text) return null;
  return (
    <span className="no-print mt-0.5 flex items-start gap-1 text-xs leading-tight text-muted" data-testid="doc-spec">
      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
        <span className="font-semibold">{t("order.docSpec")}:</span> {text}
      </span>
      <button type="button" className="-my-0.5 shrink-0 rounded px-1 hover:bg-paper" aria-label={t("order.docSpecDrop")} title={t("order.docSpecDrop")} onClick={onDrop}>
        ✕
      </button>
    </span>
  );
}
