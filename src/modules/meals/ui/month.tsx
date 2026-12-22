/**
 * הדוח החודשי של הארוחות (בעלים 11.11.2026): לכל עובד בכמה ימים הזמין ובאילו תאריכים, וייצוא CSV ל־Excel.
 * במסך "ארוחות" (/meals) — עבר מניהול ← ארוחות (הבעלים 14.12.2026, הגדרות חלופה A שלב 5). אדמיניסטרציה ובעלים, גם בשרת (mealsMonth).
 */
import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { mealsMonth } from "@/modules/meals/api";
import { israelYmd, ymdShort } from "@/lib/mes/rules/dates";
import { monthCsv, type MonthRow } from "@/modules/meals/rules/meals";

const CARD = "grid gap-3 rounded-xl border border-line bg-card p-4";
const FIELD = "h-11 min-w-0 rounded-lg border border-line bg-card px-3 text-sm";
const GHOST = "inline-flex h-11 items-center justify-center gap-1.5 rounded-lg border border-line bg-card px-3 text-sm font-semibold hover:bg-paper disabled:opacity-50";

export function MealsMonth() {
  const [month, setMonth] = useState(() => israelYmd().slice(0, 7));
  const [rows, setRows] = useState<MonthRow[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setRows(null);
    setError("");
    if (!/^\d{4}-\d{2}$/.test(month)) return;
    void mealsMonth({ data: month }).then((res) => {
      if (!live) return;
      if (res.ok) setRows(res.data.rows);
      else setError(res.error);
    });
    return () => {
      live = false;
    };
  }, [month]);

  function download() {
    if (!rows) return;
    const url = URL.createObjectURL(new Blob([monthCsv(rows, month)], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `ארוחות-${month}.csv`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }

  const total = rows?.reduce((n, r) => n + r.days.length, 0) ?? 0;
  return (
    <section className={CARD} aria-label="דוח חודשי">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-bold text-title">דוח חודשי</h2>
          <p className="text-sm text-muted">לכל עובד: בכמה ימים הזמין, ובאילו תאריכים.</p>
        </div>
        <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} aria-label="חודש" className={`${FIELD} w-44`} />
        <button type="button" disabled={!rows?.length} onClick={download} className={GHOST}>
          <Download className="size-4" aria-hidden />
          ייצוא ל־Excel (CSV)
        </button>
      </div>
      {error ? <p className="text-sm text-late-ink">{error}</p> : null}
      {rows === null && !error ? <p className="text-sm text-muted">טוען…</p> : null}
      {rows && rows.length === 0 ? <p className="text-sm text-muted">אין הזמנות בחודש הזה.</p> : null}
      {rows?.length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[480px] text-sm">
            <thead>
              <tr className="border-b border-line text-start text-muted">
                <th className="py-2 pe-3 text-start font-semibold">עובד</th>
                <th className="py-2 pe-3 text-start font-semibold">ימים</th>
                <th className="py-2 text-start font-semibold">תאריכים</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.userId} className="border-b border-line align-top">
                  <td className="py-2 pe-3 font-semibold whitespace-nowrap">{r.name}</td>
                  <td className="py-2 pe-3 font-bold tabular-nums">{r.days.length}</td>
                  <td className="py-2 text-muted">{r.days.map((d) => ymdShort(d)).join(" · ")}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td className="py-2 pe-3 font-bold">סה״כ</td>
                <td className="py-2 pe-3 font-bold tabular-nums">{total}</td>
                <td />
              </tr>
            </tfoot>
          </table>
        </div>
      ) : null}
    </section>
  );
}
