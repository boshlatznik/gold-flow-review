/**
 * בכרטיס הלקוח: "חותם בוואטסאפ", מתי לשלוח, והחותמים (כמה לכל לקוח, כל אחד עם נייד) — docs/specs/whatsapp-sign.md §2.
 * נשמר לבד (api/wa-sign waSignCustomerSave), כך ששמירת שאר הכרטיס לא נוגעת בחותמים.
 */
import { useEffect, useState } from "react";
import { useT } from "@/lib/i18n";
import { waSignCustomer, waSignCustomerSave, waSignRevoke, type WaCustomer } from "@/lib/mes/api";
import { heDateTime } from "@/lib/mes/rules/delivery-status";

type Row = { id: string; name: string; role: string; phone: string; last: WaCustomer["signers"][number]["last"] };
const FIELD = "h-11 w-full rounded-lg border border-line bg-card px-2 text-base";

export function WaSignCard({ customer }: { customer: string }) {
  const { t } = useT();
  const [data, setData] = useState<WaCustomer | null>(null);
  const [on, setOn] = useState(false);
  const [when, setWhen] = useState<"issue" | "office">("issue");
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const load = () =>
    void waSignCustomer({ data: { customer } }).then((r) => {
      if (!r.ok) return setMsg({ ok: false, text: r.error });
      setData(r.data);
      setOn(r.data.on);
      setWhen(r.data.when);
      setRows(r.data.signers.map((s) => ({ ...s })));
    });
  useEffect(load, [customer]);

  async function save() {
    setBusy(true);
    setMsg(null);
    const r = await waSignCustomerSave({ data: { customer, on, when, signers: rows.map(({ id, name, role, phone }) => ({ id, name, role, phone })) } }).catch(() => null);
    setBusy(false);
    if (!r?.ok) return setMsg({ ok: false, text: r ? r.error : t("wp.failed") });
    setMsg({ ok: true, text: t("ws.card.saved") });
    load();
  }
  const patch = (i: number, p: Partial<Row>) => setRows((cur) => cur.map((r, j) => (j === i ? { ...r, ...p } : r)));

  if (!data) return null;
  return (
    <section className={`grid gap-2 rounded-xl border p-3 ${on ? "border-action" : "border-line"}`} aria-label={t("ws.card.title")} data-testid="wa-sign-card">
      <label className="flex items-center gap-2 text-sm font-semibold">
        <input type="checkbox" className="size-5" checked={on} onChange={(e) => setOn(e.target.checked)} />
        {t("ws.card.title")}
      </label>
      <p className="text-xs text-muted">{t("ws.card.hint")}</p>
      {on && !data.plantOn ? <p className="rounded-lg bg-risk px-2 py-1 text-xs font-semibold text-risk-ink">{t("ws.card.plantOff")}</p> : null}
      {on ? (
        <>
          <fieldset className="flex flex-wrap items-center gap-4 text-sm">
            <legend className="sr-only">{t("ws.card.when")}</legend>
            <b>{t("ws.card.when")}</b>
            <label className="flex items-center gap-1">
              <input type="radio" name={`wa-when-${customer}`} checked={when === "issue"} onChange={() => setWhen("issue")} />
              {t("ws.card.whenIssue")}
            </label>
            <label className="flex items-center gap-1">
              <input type="radio" name={`wa-when-${customer}`} checked={when === "office"} onChange={() => setWhen("office")} />
              {t("ws.card.whenOffice")}
            </label>
          </fieldset>
          <ul className="grid gap-2">
            {rows.map((r, i) => (
              <li key={r.id || `new-${i}`} className="grid gap-2 rounded-lg border border-line p-2 sm:grid-cols-[1fr_1fr_1fr_auto]">
                <input className={FIELD} aria-label={t("ws.card.name")} placeholder={t("ws.card.name")} value={r.name} onChange={(e) => patch(i, { name: e.target.value })} />
                <input className={FIELD} aria-label={t("ws.card.role")} placeholder={t("ws.card.role")} value={r.role} onChange={(e) => patch(i, { role: e.target.value })} />
                <input className={FIELD} dir="ltr" inputMode="tel" aria-label={t("ws.card.phone")} placeholder="05X-XXXXXXX" value={r.phone} onChange={(e) => patch(i, { phone: e.target.value })} />
                <div className="flex flex-wrap items-center gap-2">
                  {r.last?.live ? (
                    <button
                      type="button"
                      className="min-h-11 rounded-lg border border-line px-2 text-sm"
                      onClick={async () => {
                        await waSignRevoke({ data: { contactId: r.id, customer: "" } });
                        load();
                      }}
                    >
                      {t("ws.card.revoke")}
                    </button>
                  ) : null}
                  <button type="button" className="min-h-11 rounded-lg border border-line px-2 text-sm text-late-ink" onClick={() => setRows((cur) => cur.filter((_, j) => j !== i))}>
                    {t("ws.card.remove")}
                  </button>
                </div>
                {r.last ? (
                  <p className="text-xs text-muted sm:col-span-4">
                    {t("ws.card.last")}: {t("ws.card.lastSent", { at: heDateTime(r.last.at) })}
                    {r.last.opened ? ` · ${t("ws.card.lastOpened", { at: heDateTime(r.last.opened) })}` : ""}
                    {r.last.signed ? ` · ${t("ws.card.lastSigned", { n: r.last.signed })}` : ""}
                    {!r.last.live ? ` · ${t("ws.card.lastDead")}` : ""}
                  </p>
                ) : null}
              </li>
            ))}
          </ul>
          <button type="button" className="min-h-11 w-fit rounded-lg border border-line px-3 text-sm font-semibold" onClick={() => setRows((cur) => [...cur, { id: "", name: "", role: "", phone: "", last: null }])}>
            {t("ws.card.add")}
          </button>
          <p className="text-xs text-muted">{t("ws.card.revokeHint")}</p>
        </>
      ) : null}
      <div className="flex items-center gap-2">
        <button type="button" className="min-h-11 rounded-lg bg-action px-4 font-bold text-title disabled:opacity-50" disabled={busy} onClick={() => void save()}>
          {t("ws.card.save")}
        </button>
        {msg ? (
          <span role={msg.ok ? "status" : "alert"} className={`text-sm font-semibold ${msg.ok ? "text-run-ink" : "text-late-ink"}`}>
            {msg.text}
          </span>
        ) : null}
      </div>
    </section>
  );
}
