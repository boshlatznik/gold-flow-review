/**
 * הזמנות (/orders, הבעלים 14.12.2026, חלופה A שלב 4): טבלת ההזמנות של 18 החודשים האחרונים או של שנה, ושינוי תאריך אספקה.
 * עברה מהגדרות ← "הזמנות" (עבודה שוטפת, לא הגדרה) כמו שהיא — אותו רכיב, אותם תפקידים (אדמיניסטרציה ובעלים, roles SCREENS /orders
 * = MANAGE_TABS.orders). ניקוי ההזמנות הישנות (בעלים) — פריט משלו בהגדרות ← מערכת ותחזוקה (purge-orders-panel.tsx).
 */
import { Link } from "@tanstack/react-router";
import { useEffect, useMemo, useState } from "react";
import { DataTable, Note, useProfile } from "@/components/mes-ui";
import { listOrders, orderYears, type OrderYear } from "@/lib/mes/api";
import { heNum, type OrderListRow } from "@/lib/mes/catalog";
import { DueDateDialog, DueText } from "@/components/due-date-dialog";
import { longest, useRowsOnScroll } from "@/lib/use-rows-on-scroll";
import { useT } from "@/lib/i18n";

export function OrdersTable() {
  const { t } = useT();
  const profile = useProfile();
  const owner = profile.roles.includes("owner");
  const [rows, setRows] = useState<OrderListRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [dueFor, setDueFor] = useState<OrderListRow | null>(null);
  /** 0 = בשוטף (18 חודשים אחרונים, בלי הארכיון); שנה — כל ההזמנות של אותה שנה */
  const [year, setYear] = useState(0);
  const { shown, end } = useRowsOnScroll(rows.length, year);
  const shownRows = useMemo(() => rows.slice(0, shown), [rows, shown]);
  // העמודות ברוחב של כל השורות כבר מההתחלה, גם של אלה שעוד לא צוירו
  const widest = useMemo(
    () => ({
      job: longest(rows, (r) => (r.aux ? "חומר עזר" : r.jobNo)),
      customer: longest(rows, (r) => r.customer),
      item: longest(rows, (r) => r.itemCode),
      description: longest(rows, (r) => r.description),
      kind: longest(rows, (r) => r.spec.productKind),
      material: longest(rows, (r) => r.spec.material),
      qty: longest(rows, (r) => heNum(r.qtyOrdered)),
    }),
    [rows],
  );
  const [years, setYears] = useState<OrderYear[]>([]);

  async function load() {
    const res = await listOrders({ data: { year } });
    if (!res.ok) setError(res.error);
    else {
      setError("");
      setRows(res.data);
      setLoaded(true);
    }
    const y = await orderYears();
    if (y.ok) setYears(y.data);
  }

  useEffect(() => {
    void load();
  }, [year]);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <p className="text-sm text-muted">
          הזמנה חדשה נפתחת בטופס המלא: לקוח, מידות, חומר, צבעים, גימור ומחיר.
        </p>
        <Link
          to="/order"
          className="inline-flex min-h-12 items-center justify-center rounded-md bg-action px-4 font-semibold text-title hover:bg-action-deep"
        >
          פתיחת הזמנה
        </Link>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-sm font-semibold">
          תקופה
          <select
            className="h-12 rounded-lg border border-line bg-card px-2"
            value={year}
            onChange={(e) => setYear(Number(e.target.value))}
            aria-label="תקופה"
          >
            <option value={0}>18 חודשים אחרונים</option>
            {years.map((y) => (
              <option key={y.year} value={y.year}>
                {y.year} · {heNum(y.total)} הזמנות
                {y.archived
                  ? ` (${y.archived === y.total ? "בארכיון" : `${heNum(y.archived)} בארכיון`})`
                  : ""}
              </option>
            ))}
          </select>
        </label>
        <p className="pb-3 text-sm text-muted">
          {heNum(rows.length)} הזמנות
          {year
            ? ` שתאריך האספקה שלהן ב־${year}`
            : " · הזמנות ישנות — בבחירת שנה"}
        </p>
        {/* ניקוי הזמנות ישנות (בעלים): פריט משלו בהגדרות ← מערכת ותחזוקה (חלופה A שלב 4) */}
        {owner ? (
          <Link
            to="/manage"
            search={{ tab: "purge" }}
            className="ms-auto inline-flex h-12 items-center rounded-lg border border-line px-3 text-sm font-semibold hover:bg-paper"
          >
            {t("ordl.purgeLink")}
          </Link>
        ) : null}
      </div>
      <Note text={error || info} />
      {/* עד שההזמנות נטענו — מקום בגובה המסך: הכותרות לא זזות לרוחב והתחתית לא קופצת (Speed Insights 18.10, /manage) */}
      {!loaded ? (
        <p className="min-h-dvh text-sm text-muted">טוען…</p>
      ) : (
        <DataTable>
          <thead>
            <tr className="bg-paper text-muted">
              <th className="px-2 py-2 text-right">פקע</th>
              <th className="px-2 py-2 text-right">לקוח</th>
              <th className="px-2 py-2 text-right">מקט</th>
              <th className="px-2 py-2 text-right">תיאור</th>
              <th className="px-2 py-2 text-right">מוצר</th>
              <th className="px-2 py-2 text-right">חומר</th>
              <th className="px-2 py-2 text-right">כמות</th>
              <th className="px-2 py-2 text-right">נדרש</th>
              <th className="px-2 py-2" />
            </tr>
            {rows.length > shown ? (
              <tr aria-hidden style={{ visibility: "collapse" }} data-widths="">
                {[
                  widest.job,
                  widest.customer,
                  widest.item,
                  widest.description,
                  widest.kind,
                  widest.material,
                  widest.qty,
                  "",
                  "",
                ].map((text, i) => (
                  <td key={i} className="px-2 py-2">
                    {text}
                  </td>
                ))}
              </tr>
            ) : null}
          </thead>
          <tbody>
            {shownRows.map((row) => (
              <tr key={row.id} className="even:bg-paper">
                <td className="px-2 py-2 font-semibold">
                  {row.aux ? "חומר עזר" : row.jobNo}
                  {row.archived ? (
                    <span className="ms-1 rounded bg-paper px-1 text-xs font-normal text-muted">
                      ארכיון
                    </span>
                  ) : null}
                </td>
                <td className="px-2 py-2">{row.customer}</td>
                <td className="px-2 py-2">{row.itemCode}</td>
                <td className="px-2 py-2">{row.description}</td>
                <td className="px-2 py-2">{row.spec.productKind || "—"}</td>
                <td className="px-2 py-2">{row.spec.material || "—"}</td>
                <td className="px-2 py-2">{heNum(row.qtyOrdered)}</td>
                <td className="px-2 py-2">
                  <DueText
                    due={row.dueDate}
                    original={row.originalDueDate}
                    waiting={row.dueWaiting}
                  />
                </td>
                <td className="px-2 py-1">
                  {row.aux ? null : (
                    <button
                      type="button"
                      className="h-9 rounded-lg border border-line px-2 text-xs font-semibold hover:bg-paper"
                      onClick={() => setDueFor(row)}
                    >
                      שנה תאריך אספקה
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      )}
      <div ref={end} aria-hidden />
      {dueFor ? (
        <DueDateDialog
          target={{
            orderId: dueFor.id,
            label: `הזמנה ${dueFor.jobNo}`,
            current: dueFor.dueDate,
            original: dueFor.originalDueDate,
            waiting: dueFor.dueWaiting,
          }}
          onClose={() => setDueFor(null)}
          onDone={(text) => {
            setDueFor(null);
            setInfo(text);
            void load();
          }}
        />
      ) : null}
    </div>
  );
}
