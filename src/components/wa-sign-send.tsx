/**
 * "שליחה לחתימה בוואטסאפ" מהמשרד (docs/specs/whatsapp-sign.md §5): לתעודות שסומנו, מקובץ לפי לקוח. לכל לקוח — החותמים מהכרטיס,
 * מה כבר נשלח בשעה האחרונה, והשליחה. הקישור מציג את כל התעודות הפתוחות של הלקוח. המתג של המפעל כבוי — אי אפשר לשלוח.
 */
import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n";
import { waSignSend, waSignSendPlan, type WaSendPlan } from "@/lib/mes/api";

export function WaSignSendDialog({ ids, onClose, onDone }: { ids: string[]; onClose: () => void; onDone: (summary: string) => void }) {
  const { t } = useT();
  const [plan, setPlan] = useState<{ plantOn: boolean; dryRun: boolean; customers: WaSendPlan } | null>(null);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [again, setAgain] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<string[]>([]);
  const key = ids.join(",");

  useEffect(() => {
    void waSignSendPlan({ data: { ids: key.split(",") } })
      .then((r) => {
        if (!r.ok) return setError(r.error);
        setPlan(r.data);
        setPicked(Object.fromEntries(r.data.customers.map((c) => [c.customer, c.signers.filter((s) => s.valid).map((s) => s.id)])));
      })
      .catch(() => setError(t("wp.failed")));
  }, [key, t]);

  const sendable = plan?.customers.filter((c) => c.on && (picked[c.customer]?.length ?? 0) > 0) ?? [];
  const count = sendable.reduce((n, c) => n + (picked[c.customer]?.length ?? 0), 0);
  const needAgain = sendable.some((c) => c.recent.length > 0);

  async function send() {
    setBusy(true);
    setError("");
    const r = await waSignSend({ data: { ids, contacts: picked, resend: again } }).catch(() => null);
    setBusy(false);
    if (!r?.ok) return setError(r ? r.error : t("wp.failed"));
    const lines = r.data.map((x) => (x.sent.length ? `${x.customer}: ${t("ws.send.sentTo", { list: x.sent.map((s) => s.name).join(", ") })}` : `${x.customer}: ${x.error}`));
    setResult(lines);
    onDone(lines.join(" · "));
  }

  return (
    <div role="dialog" aria-label={t("ws.send.title")} className="fixed inset-0 z-50 grid place-items-center bg-title/40 p-3">
      <div className="grid max-h-[90dvh] w-full max-w-3xl gap-3 overflow-auto rounded-xl bg-card p-4 shadow-xl">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-lg font-bold">{t("ws.send.title")}</h2>
          <button type="button" className="min-h-11 rounded-lg border border-line px-3" onClick={onClose}>
            {t("ws.send.close")}
          </button>
        </div>
        {!plan && !error ? <p className="text-sm text-muted">{t("ws.send.loading")}</p> : null}
        {plan && !plan.plantOn ? <p className="rounded-lg bg-risk px-3 py-2 text-sm font-semibold text-risk-ink">{t("ws.send.plantOff")}</p> : null}
        {plan?.plantOn && plan.dryRun ? <p className="rounded-lg bg-wait px-3 py-2 text-sm">{t("ws.send.dry")}</p> : null}
        {plan?.customers.map((c) => (
          <section key={c.customer} className={`grid gap-2 rounded-lg border border-line p-3 ${c.on ? "" : "bg-paper"}`} aria-label={c.customer}>
            <div className="flex flex-wrap items-center gap-2">
              <b>{c.customer}</b>
              <bdi dir="ltr" className="text-xs text-muted">
                {c.notes.join(" · ")}
              </bdi>
              {!c.on ? <span className="ms-auto rounded-full bg-hold px-2 text-xs font-semibold text-hold-ink">{t("ws.send.notOn")}</span> : null}
              {c.on && !c.signers.length ? <span className="ms-auto rounded-full bg-hold px-2 text-xs font-semibold text-hold-ink">{t("ws.send.noSigners")}</span> : null}
              {c.recent.length ? <span className="ms-auto rounded-full bg-risk px-2 text-xs font-semibold text-risk-ink">{t("ws.send.recent", { list: c.recent.join(", ") })}</span> : null}
            </div>
            {c.on ? (
              <div className="flex flex-wrap gap-4 text-sm">
                {c.signers.map((s) => (
                  <label key={s.id} className={`flex items-center gap-2 ${s.valid ? "" : "text-muted"}`}>
                    <input
                      type="checkbox"
                      className="size-5"
                      disabled={!s.valid}
                      checked={picked[c.customer]?.includes(s.id) ?? false}
                      onChange={(e) => setPicked((cur) => ({ ...cur, [c.customer]: e.target.checked ? [...(cur[c.customer] ?? []), s.id] : (cur[c.customer] ?? []).filter((x) => x !== s.id) }))}
                    />
                    {s.name} · <bdi dir="ltr">{s.valid ? s.phone : t("ws.send.badPhone")}</bdi>
                  </label>
                ))}
              </div>
            ) : null}
            {c.on ? <p className="text-xs text-muted">{t("ws.send.allOpen")}</p> : null}
          </section>
        ))}
        {needAgain ? (
          <label className="flex items-center gap-2 text-sm font-semibold">
            <input type="checkbox" className="size-5" checked={again} onChange={(e) => setAgain(e.target.checked)} />
            {t("ws.send.again")}
          </label>
        ) : null}
        {result.length ? (
          <ul role="status" className="grid gap-1 rounded-lg bg-run p-2 text-sm text-run-ink">
            {result.map((l) => (
              <li key={l}>{l}</li>
            ))}
          </ul>
        ) : null}
        {error ? (
          <p role="alert" className="font-semibold text-late-ink">
            {error}
          </p>
        ) : null}
        <div className="flex justify-end gap-2">
          <button type="button" className="min-h-11 rounded-lg border border-line px-4" onClick={onClose}>
            {t("ws.send.cancel")}
          </button>
          <button
            type="button"
            className="min-h-11 rounded-lg bg-action px-4 font-bold text-title disabled:opacity-50"
            disabled={busy || !plan?.plantOn || !count || (needAgain && !again) || result.length > 0}
            onClick={() => void send()}
          >
            {t("ws.send.go", { n: count })}
          </button>
        </div>
      </div>
    </div>
  );
}
