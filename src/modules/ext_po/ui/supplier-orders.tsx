import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n";
import { fmtDate } from "@/lib/mes/rules/dates";
import { extJobPdf, extSupplierOrders } from "@/modules/ext_po/api";
import type { JobOrderView } from "@/modules/ext_po/server/job-po.server";

/**
 * פורטל הספק (routes/_app/centers.index.tsx, lazy, רק כשהמודול דולק ולמשתמש של ספק): הזמנות העבודה שנשלחו לספק שלו, עם השלבים
 * וה־PDF. רק של הספק שלו (השרת בודק). מסך עובד של ספק: ארבע השפות.
 */
export function SupplierOrders() {
  const { t, num } = useT();
  const [rows, setRows] = useState<JobOrderView[]>([]);
  useEffect(() => {
    void extSupplierOrders().then((r) => r.ok && setRows(r.data));
  }, []);
  if (!rows.length) return null;
  return (
    <section className="rounded-xl border border-line bg-card p-3" data-supplier-orders>
      <h2 className="text-base font-bold text-title">{t("ejpo.portal.title")}</h2>
      <ul className="mt-2 grid gap-2">
        {rows.map((o) => (
          <li key={o.id} className="rounded-lg border border-line p-2 text-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <b dir="ltr">{o.number}</b>
              <span>{t("ejpo.wo", { n: o.woNo })}{o.dueDate ? ` · ${t("ejpo.due", { d: fmtDate(o.dueDate) })}` : ""}</span>
              <button
                type="button"
                className="min-h-11 rounded-lg border border-line px-3 font-semibold"
                onClick={async () => {
                  const r = await extJobPdf({ data: o.id });
                  if (!r.ok) return;
                  const bytes = Uint8Array.from(atob(r.data.base64), (c) => c.charCodeAt(0));
                  const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
                  window.open(url, "_blank", "noopener");
                }}
              >
                PDF
              </button>
            </div>
            <ul className="mt-1 grid gap-0.5">
              {o.lines.map((l) => (
                <li key={`${l.centerId}-${l.stepNo}`}>
                  {l.stepNo}. {l.stageName} · {num(l.qty)}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}
