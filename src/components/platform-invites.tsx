import { useEffect, useState } from "react";
import { BarButton, DataTable, Note } from "@/components/mes-ui";
import { createInvite, listInvites, revokeInvite, type InviteView, type PackageRow } from "@/lib/mes/api";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { INVITE_DAYS_DEFAULT, INVITE_DAYS_MAX } from "@/lib/mes/rules/invites";
import { useT } from "@/lib/i18n";

/**
 * הזמנות לפתיחת מפעל (/platform/plants, בעל הפלטפורמה בלבד — השרת אוכף ב־requirePlatformOwner). יוצרים קישור חד־פעמי (רמז לשם, חבילה,
 * תוקף — ברירת מחדל 7 ימים), מעתיקים אותו פעם אחת (רק הגיבוב נשמר), רואים את המצב של כל הזמנה ואת היומן שלה, ומבטלים הזמנה שלא נוצלה.
 */
export function PlatformInvites({ packages }: { packages: PackageRow[] }) {
  const { t } = useT();
  const [rows, setRows] = useState<InviteView[] | null>(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState({ hint: "", packageId: "", days: String(INVITE_DAYS_DEFAULT), note: "" });
  const [made, setMade] = useState<{ url: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [open, setOpen] = useState("");

  const load = async () => {
    const res = await listInvites();
    if (res.ok) setRows(res.data);
    else setError(res.error);
  };
  useEffect(() => {
    void load();
  }, []);

  async function make() {
    const res = await createInvite({ data: { ...form, days: Number(form.days) } });
    if (!res.ok) return setError(t(res.error as "inv.err.package") || res.error);
    setError("");
    setCopied(false);
    setMade({ url: res.data.url, expiresAt: res.data.expiresAt });
    setForm({ hint: "", packageId: "", days: String(INVITE_DAYS_DEFAULT), note: "" });
    await load();
  }
  async function revoke(id: string) {
    const res = await revokeInvite({ data: { id } });
    if (!res.ok) return setError(t(res.error as "inv.err.notRevocable") || res.error);
    setError("");
    await load();
  }
  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  const input = "min-h-9 rounded-lg border border-line bg-paper px-2";
  return (
    <section className="grid gap-2" aria-label={t("inv.title")} data-testid="platform-invites">
      <h2 className="font-bold text-title">{t("inv.title")}</h2>
      <p className="text-sm text-muted">{t("inv.hint")}</p>
      <Note text={error} />
      <div className="grid gap-2 rounded-xl border border-line bg-card p-3 sm:grid-cols-5">
        <input className={input} placeholder={t("inv.plantHint")} value={form.hint} onChange={(e) => setForm({ ...form, hint: e.target.value })} aria-label={t("inv.plantHint")} />
        <select className={input} value={form.packageId} onChange={(e) => setForm({ ...form, packageId: e.target.value })} aria-label={t("sub.package")}>
          <option value="">{t("inv.packageDefault")}</option>
          {packages.filter((p) => p.active).map((p) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>
        <label className="flex items-center gap-2 text-sm">
          {t("inv.days")}
          <input className={`${input} w-20`} inputMode="numeric" value={form.days} max={INVITE_DAYS_MAX} onChange={(e) => setForm({ ...form, days: e.target.value })} />
        </label>
        <input className={input} placeholder={t("inv.note")} value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} aria-label={t("inv.note")} />
        <BarButton size="sm" onClick={() => void make()}>{t("inv.create")}</BarButton>
      </div>
      {made ? (
        <div className="grid gap-2 rounded-xl border border-action bg-sand-soft p-3" data-testid="invite-made">
          <b>{t("inv.madeTitle")}</b>
          <p className="text-sm">{t("inv.madeOnce", { date: fmtDateTime(made.expiresAt) })}</p>
          <code dir="ltr" className="break-all rounded bg-paper p-2 text-sm">{made.url}</code>
          <div className="flex gap-2">
            <BarButton size="sm" onClick={() => void copy(made.url)}>{copied ? t("inv.copied") : t("inv.copy")}</BarButton>
            <BarButton size="sm" tone="ghost" onClick={() => setMade(null)}>{t("inv.close")}</BarButton>
          </div>
        </div>
      ) : null}
      {rows && rows.length === 0 ? <p className="text-muted">{t("inv.none")}</p> : null}
      {rows && rows.length ? (
        <DataTable>
          <thead>
            <tr className="border-b border-line text-muted">
              {(["inv.plantHint", "sub.package", "inv.status", "inv.expires", "inv.created", "inv.plant", ""] as const).map((k, i) => (
                <th key={i} className="px-2 py-2 text-right font-semibold">{k ? t(k) : ""}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className="border-b border-line align-top" data-invite={r.id}>
                <td className="px-2 py-2 font-semibold">{r.hint || "—"}{r.note ? <div className="text-xs font-normal text-muted">{r.note}</div> : null}</td>
                <td className="px-2 py-2">{r.packageName || t("inv.packageDefault")}</td>
                <td className="px-2 py-2" data-status={r.status}>{t(`inv.status.${r.status}`)}</td>
                <td className="px-2 py-2">{fmtDateTime(r.expiresAt)}</td>
                <td className="px-2 py-2">{fmtDateTime(r.createdAt)}{r.createdBy ? ` · ${r.createdBy}` : ""}</td>
                <td className="px-2 py-2">{r.plantName || "—"}</td>
                <td className="px-2 py-2">
                  <div className="flex flex-wrap gap-2">
                    {r.status === "active" ? <BarButton size="sm" tone="ghost" onClick={() => void revoke(r.id)}>{t("inv.revoke")}</BarButton> : null}
                    <BarButton size="sm" tone="ghost" onClick={() => setOpen(open === r.id ? "" : r.id)}>{t("inv.log")} ({r.events.length})</BarButton>
                  </div>
                  {open === r.id ? (
                    <div className="mt-2 grid gap-1 text-xs text-muted">
                      {r.events.map((e, i) => (
                        <div key={i}>{fmtDateTime(e.at)} · {t(`inv.ev.${e.action}` as "inv.ev.created")}{e.detail ? ` · ${e.detail}` : ""}</div>
                      ))}
                    </div>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </DataTable>
      ) : null}
    </section>
  );
}
