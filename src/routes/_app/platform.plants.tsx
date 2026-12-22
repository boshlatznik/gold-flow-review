import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { BarButton, DataTable, Note, Shell } from "@/components/mes-ui";
import { listPlatformPlants, listSubscriptionLog, savePackage, setPlantSubscription, type PackageRow, type PlatformPlant, type SubAction, type SubLogRow } from "@/lib/mes/api";
import { fmtDate, fmtDateTime } from "@/lib/mes/rules/dates";
import { useT } from "@/lib/i18n";
import { PlatformInvites } from "@/components/platform-invites";
import { PlatformCosts } from "@/components/platform-costs";

/**
 * /platform/plants — בעל הפלטפורמה בלבד (בעלים של מפעל הבית, אות הזהב; השרת אוכף ב־requirePlatformOwner): כל המפעלים, החבילה והמצב שלהם,
 * שינוי חבילה / הפעלה / השהיה עם סיבה (נרשם ביומן), ועריכת החבילות עצמן (המחיר הוא טקסט חופשי).
 */
export const Route = createFileRoute("/_app/platform/plants")({ component: PlatformPlants });

function PlatformPlants() {
  const { t } = useT();
  const [rows, setRows] = useState<PlatformPlant[] | null>(null);
  const [packages, setPackages] = useState<PackageRow[]>([]);
  const [error, setError] = useState("");
  const [open, setOpen] = useState("");
  const [pick, setPick] = useState("");
  const [reason, setReason] = useState("");
  const [log, setLog] = useState<SubLogRow[]>([]);

  const load = async () => {
    const res = await listPlatformPlants();
    if (res.ok) {
      setRows(res.data.plants);
      setPackages(res.data.packages);
    } else setError(res.error);
  };
  useEffect(() => {
    void load();
  }, []);

  async function act(plantId: string, action: SubAction) {
    const res = await setPlantSubscription({ data: { plantId, action, packageId: pick, reason } });
    if (!res.ok) return setError(res.error);
    setError("");
    setReason("");
    await load();
    await showLog(plantId);
  }
  async function showLog(plantId: string) {
    const res = await listSubscriptionLog({ data: { plantId } });
    if (res.ok) setLog(res.data);
  }
  async function savePkg(p: PackageRow) {
    const res = await savePackage({ data: p });
    if (!res.ok) setError(res.error);
    else {
      setError("");
      await load();
    }
  }

  return (
    <Shell title={t("pf.title")} backTo="/floor" hint={t("pf.hint")}>
      <div className="mx-auto grid w-full min-w-0 max-w-7xl gap-3 p-3">
        <Note text={error} />
        {rows && rows.length === 0 ? <p className="text-muted">{t("pf.none")}</p> : null}
        {rows ? (
          <DataTable>
            <thead>
              <tr className="border-b border-line text-muted">
                {["pf.plant", "pf.edition", "sub.package", "sub.status", "sub.users", "pf.created", "pf.last", ""].map((k) => (
                  <th key={k} className="px-2 py-2 text-right font-semibold">{k ? t(k as "pf.plant") : ""}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.plantId} className="border-b border-line align-top">
                  <td className="px-2 py-2 font-semibold">{r.name}</td>
                  <td className="px-2 py-2">{r.edition}</td>
                  <td className="px-2 py-2">{r.edition === "internal" ? "—" : r.packageName}</td>
                  <td className="px-2 py-2">
                    {t(`sub.status.${r.status}` as "sub.status.pilot")}
                    {r.readOnly ? " 🔒" : ""}
                    {r.status === "pilot" && r.pilotEndsAt ? ` · ${fmtDate(r.pilotEndsAt)}` : ""}
                  </td>
                  <td className="px-2 py-2">{r.used}{r.maxUsers === null ? "" : ` / ${r.maxUsers}`}</td>
                  <td className="px-2 py-2">{fmtDate(r.createdAt)}</td>
                  <td className="px-2 py-2">{r.lastActivity ? fmtDateTime(r.lastActivity) : "—"}</td>
                  <td className="px-2 py-2">
                    {r.edition === "internal" ? null : (
                      <BarButton size="sm" onClick={() => { setOpen(open === r.plantId ? "" : r.plantId); setPick(r.packageId); setLog([]); if (open !== r.plantId) void showLog(r.plantId); }}>
                        {t("pf.setPackage")}
                      </BarButton>
                    )}
                    {open === r.plantId ? (
                      <div className="mt-2 grid min-w-64 gap-2">
                        <select className="min-h-9 rounded-lg border border-line bg-paper px-2" value={pick} onChange={(e) => setPick(e.target.value)}>
                          {packages.filter((p) => p.active || p.id === r.packageId).map((p) => (
                            <option key={p.id} value={p.id}>{p.name}</option>
                          ))}
                        </select>
                        <input className="min-h-9 rounded-lg border border-line bg-paper px-2" placeholder={t("pf.reason")} value={reason} onChange={(e) => setReason(e.target.value)} />
                        <div className="flex flex-wrap gap-2">
                          <BarButton size="sm" onClick={() => void act(r.plantId, "set_package")}>{t("pf.setPackage")}</BarButton>
                          <BarButton size="sm" onClick={() => void act(r.plantId, "activate")}>{t("pf.activate")}</BarButton>
                          <BarButton size="sm" tone="ghost" onClick={() => void act(r.plantId, "suspend")}>{t("pf.suspend")}</BarButton>
                        </div>
                        {log.length ? (
                          <div className="text-xs text-muted">
                            <b>{t("pf.log")}</b>
                            {log.map((l, i) => (
                              <div key={i}>{fmtDateTime(l.at)} · {l.byName} · {l.action} · {l.statusFrom}→{l.statusTo} · {l.reason}</div>
                            ))}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        ) : null}
        {rows ? <PlatformInvites packages={packages} /> : null}
        {rows ? <PlatformCosts /> : null}
        {rows ? (
          <div className="grid gap-2">
            <h2 className="font-bold text-title">{t("pf.packages")}</h2>
            <div>
              <BarButton size="sm" tone="ghost" onClick={() => setPackages([...packages, { id: `custom_${Date.now().toString(36)}`, name: "", maxUsers: null, priceNote: "", active: true, sort: 0 }])}>{t("pf.addPackage")}</BarButton>
            </div>
            {packages.map((p, i) => (
              <div key={p.id} className="grid gap-2 rounded-xl border border-line bg-card p-3 sm:grid-cols-5">
                <input className="min-h-9 rounded-lg border border-line bg-paper px-2" value={p.name} onChange={(e) => setPackages(packages.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
                <input className="min-h-9 rounded-lg border border-line bg-paper px-2" inputMode="numeric" placeholder={t("pf.maxUsers")} value={p.maxUsers ?? ""} onChange={(e) => setPackages(packages.map((x, j) => (j === i ? { ...x, maxUsers: e.target.value === "" ? null : Number(e.target.value) } : x)))} />
                <input className="min-h-9 rounded-lg border border-line bg-paper px-2" placeholder={t("pf.priceNote")} value={p.priceNote} onChange={(e) => setPackages(packages.map((x, j) => (j === i ? { ...x, priceNote: e.target.value } : x)))} />
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={p.active} onChange={(e) => setPackages(packages.map((x, j) => (j === i ? { ...x, active: e.target.checked } : x)))} />{t("sub.status.active")}</label>
                <BarButton size="sm" onClick={() => void savePkg(p)}>{t("pf.save")}</BarButton>
              </div>
            ))}
          </div>
        ) : null}
      </div>
    </Shell>
  );
}
