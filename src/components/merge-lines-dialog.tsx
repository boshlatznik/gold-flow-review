/**
 * חלון איחוד שורות הזמנה (בעלים 9.11, 10.11): אותו חלון בפתיחת הזמנה ובשינוי הזמנה.
 * רואים את השורות ואת הסך, מתקנים מק״ט, תיאור ופעולות, ומקלידים כמה יחידות יוצאות. המחיר ליחידה מחושב.
 */
import { useState } from "react";
import { BarButton, Note } from "@/components/mes-ui";
import { heDate, heMoney, heNum, unitPriceShown } from "@/lib/mes/catalog";
import { PRICE_FIELD_LEN } from "@/lib/mes/hashavshevet";
import { useT } from "@/lib/i18n";
import { hashRounding, lineAmount, mergedFields, mergedFromText, mergedUnitPrice, partlyPriced, type MergeLine } from "@/lib/mes/rules/order-line-merge";

export type MergedLine = { itemCode: string; description: string; details: string; qty: number; unitPrice: string; total: number; due: string; mergedFrom: string };

export function MergeLinesDialog({ lines, currency = "ILS", foreign = false, units = 0, onCancel, onDone }: { lines: MergeLine[]; currency?: string; foreign?: boolean; units?: number; onCancel: () => void; onDone: (merged: MergedLine) => void }) {
  const { t } = useT();
  const [fields] = useState(() => mergedFields(lines));
  const [itemCode, setItemCode] = useState(fields.itemCode);
  const [description, setDescription] = useState(fields.description);
  const [details, setDetails] = useState(fields.details);
  const [unitsText, setUnitsText] = useState(units > 0 ? String(units) : "");
  const qty = Number(unitsText.replace(/,/g, "")) || 0;
  const whole = qty > 0 && Number.isInteger(qty);
  const unitPrice = whole ? mergedUnitPrice(fields.total, qty) : "";
  const rounding = unitPrice && !foreign ? hashRounding(fields.total, qty, unitPrice) : null;
  const missing = partlyPriced(lines);
  const datesDiffer = new Set(lines.map((line) => line.due).filter(Boolean)).size > 1;
  const field = "h-10 w-full min-w-0 rounded-md border border-line bg-card px-2 text-sm text-ink";
  const ready = whole && !missing && Boolean(description.trim() || itemCode.trim());
  return (
    <div className="no-print fixed inset-0 z-50 grid place-items-center overflow-auto bg-ink/40 p-3" role="dialog" aria-label="איחוד שורות" onClick={onCancel}>
      <section className="grid max-h-[92vh] w-full max-w-2xl gap-3 overflow-auto rounded-2xl bg-card p-4" onClick={(e) => e.stopPropagation()}>
        <h2 className="text-lg font-bold">איחוד {lines.length} שורות לשורה אחת</h2>
        <div className="overflow-x-auto rounded-lg border border-line">
          <table className="w-full text-sm">
            <thead>
              <tr>
                <th className="px-2 py-1.5 text-right">תיאור</th>
                <th className="px-2 py-1.5 text-right">פרטים</th>
                <th className="px-2 py-1.5 text-right">כמות</th>
                <th className="px-2 py-1.5 text-right">מחיר</th>
                <th className="px-2 py-1.5 text-right">סכום</th>
                <th className="px-2 py-1.5 text-right">אספקה</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line, i) => (
                <tr key={i} className="border-t border-line align-top">
                  <td className="px-2 py-1.5">{line.description || line.itemCode}</td>
                  <td className="px-2 py-1.5">{line.details || "—"}</td>
                  <td className="px-2 py-1.5">{heNum(line.qty)}</td>
                  <td className="px-2 py-1.5">{unitPriceShown(line.unitPrice) || "—"}</td>
                  <td className="px-2 py-1.5">{heMoney(lineAmount(line), currency)}</td>
                  <td className="whitespace-nowrap px-2 py-1.5">{line.due ? heDate(line.due) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <Note text={missing ? "לחלק מהשורות אין מחיר, אז הסך לא יהיה נכון. משלימים מחיר ומאחדים" : ""} />
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="grid gap-0.5 text-xs text-muted">
            מק״ט
            <input className={field} value={itemCode} onChange={(e) => setItemCode(e.target.value)} aria-label="מק״ט מאוחד" />
          </label>
          <label className="grid gap-0.5 text-xs text-muted">
            כמות יחידות לאספקה
            <input className={field} inputMode="numeric" value={unitsText} onChange={(e) => setUnitsText(e.target.value)} aria-label="כמות יחידות" autoFocus />
          </label>
          <label className="grid gap-0.5 text-xs text-muted sm:col-span-2">
            תיאור
            <input className={field} value={description} onChange={(e) => setDescription(e.target.value)} aria-label="תיאור מאוחד" />
          </label>
          <label className="grid gap-0.5 text-xs text-muted sm:col-span-2">
            פעולות (נכנסות לפרטים ומודפסות בתעודה)
            <textarea className="min-h-16 w-full rounded-md border border-line bg-card px-2 py-1.5 text-sm text-ink" value={details} onChange={(e) => setDetails(e.target.value)} aria-label="פעולות" />
          </label>
        </div>
        <p className="rounded-lg bg-paper px-3 py-2 text-sm" role="status">
          סך {heMoney(fields.total, currency)}
          {whole ? ` ÷ ${heNum(qty)} יחידות${unitPrice ? ` = ${unitPriceShown(unitPrice)} ליחידה` : ""}` : " · חסרה כמות יחידות"}
          {fields.due ? ` · אספקה ${heDate(fields.due)}${datesDiffer ? " (המאוחר מבין השורות)" : ""}` : ""}
        </p>
        {rounding && (rounding.discount > 0 || rounding.rounded) ? (
          <p className="text-xs text-muted">
            {t("merge.hashPrice", { n: PRICE_FIELD_LEN, price: unitPriceShown(String(rounding.price)), sum: heMoney(rounding.sum, currency) })}
            {Math.abs(rounding.gap) >= 0.01 ? ` ${t("merge.hashGap", { gap: heMoney(Math.abs(rounding.gap), currency) })}` : ""}
          </p>
        ) : null}
        <div className="flex flex-wrap gap-2">
          <BarButton disabled={!ready} onClick={() => onDone({ itemCode: itemCode.trim(), description: description.trim() || itemCode.trim(), details: details.trim(), qty, unitPrice, total: fields.total, due: fields.due, mergedFrom: mergedFromText(lines) })}>
            איחוד לשורה אחת
          </BarButton>
          <BarButton tone="ghost" onClick={onCancel}>
            ביטול
          </BarButton>
        </div>
      </section>
    </div>
  );
}
