import { Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { useProfile } from "@/components/mes-ui";
import { useT, type MessageKey } from "@/lib/i18n";
import { hasRole } from "@/lib/mes/rules/roles";
import { extJobOrders, extJobSuppliers, extSetJobSupplier } from "@/modules/ext_po/api";
import type { JobOrderRow, JobSupplierRow } from "@/modules/ext_po/server/job-po.server";

/**
 * עבודה אצל ספקים, שקע בכרטיס הפקע (components/job-card.tsx, lazy, רק כשהמודול דולק): לכל שלב "אצל ספק" — הספק של הפקע הזו
 * (בחירה לפקע / הספק הקבוע / הניתוב), והזמנות העבודה לספקים של הפקע. גם מסך השחרור פותח את הכרטיס הזה. מסך מנהל: עברית ואנגלית.
 */
const SOURCE: Record<JobSupplierRow["source"], MessageKey> = { job: "ejpo.src.job", stage: "ejpo.src.stage", routed: "ejpo.src.routed", none: "ejpo.src.none" };
const INHOUSE = "__inhouse__";
const DEFAULT = "__default__";

export function JobSuppliers({ woId }: { woId: string }) {
  const { t } = useT();
  const profile = useProfile();
  const [rows, setRows] = useState<JobSupplierRow[] | null>(null);
  const [suppliers, setSuppliers] = useState<{ id: string; name: string }[]>([]);
  const [orders, setOrders] = useState<JobOrderRow[]>([]);
  const [error, setError] = useState("");
  const canEdit = hasRole(profile, "admin", "production");
  const load = useCallback(async () => {
    const [r, o] = await Promise.all([extJobSuppliers({ data: woId }), extJobOrders({ data: { woId } })]);
    if (r.ok) {
      setRows(r.data.rows);
      setSuppliers(r.data.suppliers);
    } else setError(r.error);
    if (o.ok) setOrders(o.data.filter((x) => x.status !== "cancelled"));
  }, [woId]);
  useEffect(() => {
    void load();
  }, [load]);
  if (!rows?.length) return error ? <p className="text-sm text-late-ink">{error}</p> : null;
  return (
    <section className="rounded-xl border border-line bg-card p-3" data-job-suppliers>
      <h3 className="text-sm font-bold text-title">{t("ejpo.job.title")}</h3>
      <div className="mt-2 grid gap-2">
        {rows.map((r) => (
          <label key={`${r.centerId}-${r.stepNo}`} className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] items-center gap-2 text-sm">
            <span className="min-w-0">
              <b>{r.stepNo}.</b> {r.stageName} <span className="text-muted">· {t(SOURCE[r.source])}</span>
            </span>
            <select
              className="h-11 min-w-0 max-w-full rounded-lg border border-line bg-card px-2"
              disabled={!canEdit || r.source === "routed"}
              value={r.source === "job" ? r.partnerId || INHOUSE : DEFAULT}
              onChange={async (e) => {
                const v = e.target.value;
                const res = await extSetJobSupplier({ data: { woId, centerId: r.centerId, partnerId: v === DEFAULT ? null : v === INHOUSE ? "" : v } });
                if (!res.ok) setError(res.error);
                await load();
              }}
            >
              <option value={DEFAULT}>{r.source === "stage" || r.source === "routed" ? `${t("ejpo.job.default")}: ${suppliers.find((s) => s.id === r.partnerId)?.name ?? ""}` : t("ejpo.job.default")}</option>
              <option value={INHOUSE}>{t("ejpo.job.inhouse")}</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      {orders.length ? (
        <ul className="mt-2 flex flex-wrap gap-2 text-sm">
          {orders.map((o) => (
            <li key={o.id}>
              <Link to="/ext-po/$id" params={{ id: o.id }} className="inline-flex min-h-11 items-center rounded-lg border border-line px-3 hover:bg-paper">
                {o.supplierName} · {o.number || t("ejpo.st.draft")}
                {o.revisions ? ` · ${t("ejpo.revs", { n: String(o.revisions) })}` : ""}
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
      {error ? <p className="mt-2 text-sm text-late-ink">{error}</p> : null}
    </section>
  );
}
