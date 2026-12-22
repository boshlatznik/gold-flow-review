/**
 * דוח קריאה בלבד (CTO 23.11): הזמנות שמשטחים שלהן נסגרו בתיקון ה־SQL fix-ship-q-2211 וה"מוכן" שלהן לא מתיישב עם מה שהונפק.
 * אדמיניסטרציה / בעלים. לא מתקן שום דבר — הבעלים מחליט; ההחזרה של משטח ספציפי היא בסריקה ("החזרה לממתין למשלוח").
 */
import { useState } from "react";
import { BarButton, DataTable, Note } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";
import { heNum } from "@/lib/mes/catalog";
import { fixClosedReport, type FixReportRow } from "@/lib/mes/api";

export function FixClosedReport() {
  const { t, server } = useT();
  const [rows, setRows] = useState<FixReportRow[] | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function load() {
    setBusy(true);
    setError("");
    const res = await fixClosedReport({ data: { tag: "" } });
    setBusy(false);
    if (!res.ok) return setError(server(res.error));
    setRows(res.data);
  }
  return (
    <details className="rounded-lg border border-line bg-card p-2 text-sm">
      <summary className="cursor-pointer font-semibold">{t("fixrep.title")}</summary>
      <div className="mt-2 grid gap-2">
        <p className="text-muted">{t("fixrep.hint")}</p>
        <div>
          <BarButton size="sm" tone="ghost" disabled={busy} onClick={() => void load()}>
            {t("fixrep.run")}
          </BarButton>
        </div>
        <Note text={error} />
        {rows && !rows.length ? <p>{t("fixrep.none")}</p> : null}
        {rows?.length ? (
          <DataTable>
            <thead>
              <tr>
                {["fixrep.order", "fixrep.pallets", "fixrep.ready", "fixrep.issued", "fixrep.available", "fixrep.suggest"].map((k) => (
                  <th key={k}>{t(k as never)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.orderId}>
                  <td>
                    {r.orderCode || r.orderNo}
                    <span className="block text-xs text-muted">{r.palletNos.join(", ")}</span>
                  </td>
                  <td>{heNum(r.pallets)}</td>
                  <td>{heNum(r.ready)}</td>
                  <td>{heNum(r.issued)}</td>
                  <td>{heNum(r.available)}</td>
                  <td className="max-w-md whitespace-normal">{r.suggest === "stock-fix" ? t("fixrep.suggestFix", { n: heNum(r.hidden) }) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        ) : null}
      </div>
    </details>
  );
}
