import { useEffect, useState } from "react";
import { BarButton, Note } from "@/components/mes-ui";
import { getMySubscription, requestUpgrade, type MySubscription } from "@/lib/mes/api";
import { fmtDate } from "@/lib/mes/rules/dates";
import { useT } from "@/lib/i18n";

/** ניהול ← המנוי שלי (בעלים): החבילה, משתמשים בשימוש מול מותר, סוף הפיילוט, ובקשת שדרוג לבעל הפלטפורמה */
export function SubscriptionPanel() {
  const { t } = useT();
  const [data, setData] = useState<MySubscription | null>(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState("");
  const [note, setNote] = useState("");

  const load = async () => {
    const res = await getMySubscription();
    if (res.ok) setData(res.data);
    else setError(res.error);
  };
  useEffect(() => {
    void load();
  }, []);

  async function send() {
    setBusy(true);
    const res = await requestUpgrade({ data: { packageId: pick, note } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setError("");
    setInfo(t("sub.sent"));
    void load();
  }

  if (!data) return <div className="flex flex-col gap-3"><Note text={error} /></div>;
  const s = data.state;
  return (
    <div className="flex max-w-2xl flex-col gap-3">
      <h2 className="text-lg font-bold text-title">{t("sub.title")}</h2>
      <p className="text-sm text-muted">{t("sub.hint")}</p>
      <Note text={error} />
      {info ? <p className="rounded-lg bg-run px-3 py-2 text-sm text-run-ink">{info}</p> : null}
      {s.exempt ? (
        <p className="rounded-xl border border-line bg-card px-4 py-3">{t("sub.internal")}</p>
      ) : (
        <div className="grid gap-2 rounded-xl border border-line bg-card px-4 py-3 text-sm">
          <div><b>{t("sub.package")}:</b> {s.packageName || "—"}{s.priceNote ? ` · ${s.priceNote}` : ""}</div>
          <div><b>{t("sub.status")}:</b> {t(`sub.status.${s.status}` as "sub.status.pilot")}</div>
          <div><b>{t("sub.users")}:</b> {s.maxUsers === null ? t("sub.usersOnly", { used: s.used }) : t("sub.usersOf", { used: s.used, max: s.maxUsers })}</div>
          {s.status === "pilot" && s.pilotEndsAt ? <div><b>{t("sub.pilotEnds")}:</b> {fmtDate(s.pilotEndsAt)}</div> : null}
          {s.readOnly ? <p className="rounded-lg bg-paper px-3 py-2 font-semibold text-title">{t("sub.readOnly")}</p> : null}
        </div>
      )}
      {!s.exempt ? (
        <div className="grid gap-2 rounded-xl border border-line bg-card px-4 py-3">
          <h3 className="font-bold text-title">{t("sub.upgrade")}</h3>
          {data.requested ? (
            <p className="text-sm text-muted">{t("sub.requested")}</p>
          ) : (
            <>
              <label className="grid gap-1 text-sm">
                {t("sub.wanted")}
                <select className="min-h-11 rounded-lg border border-line bg-paper px-2" value={pick} onChange={(e) => setPick(e.target.value)}>
                  <option value="">—</option>
                  {data.packages.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}{p.priceNote ? ` · ${p.priceNote}` : ""}</option>
                  ))}
                </select>
              </label>
              <label className="grid gap-1 text-sm">
                {t("sub.note")}
                <input className="min-h-11 rounded-lg border border-line bg-paper px-2" value={note} maxLength={400} onChange={(e) => setNote(e.target.value)} />
              </label>
              <div><BarButton onClick={() => void send()} disabled={busy}>{t("sub.request")}</BarButton></div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
