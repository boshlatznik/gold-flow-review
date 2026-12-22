import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { BarButton, Note, Shell } from "@/components/mes-ui";
import { actOnIncident, getIncident, getIncidents, saveIncidentChannel, testIncidentChannel, type IncidentDetail, type IncidentsView, type ListInput } from "@/lib/incidents/api";
import { AREAS, STATUSES } from "@/lib/incidents/rules";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { useT, type MessageKey } from "@/lib/i18n";

/**
 * /incidents — "תקלות" (the owner 10.12.2026). Owner and administration manager: the plant's incidents; the platform owner: every plant's and
 * the platform's own (crons, the alert channel), plus the alert phone / mail and "בדיקת ערוץ". Open first, by severity; acknowledge;
 * resolve with a root cause and a link to the fix; history and search. The WhatsApp / mail alert links here (?id=). Server:
 * src/lib/incidents/api.ts (owner/admin enforced there).
 */
export const Route = createFileRoute("/_app/incidents")({
  component: Incidents,
  validateSearch: (s: Record<string, unknown>): { id?: string } => (typeof s.id === "string" && s.id ? { id: s.id } : {}),
});

const FIELD = "h-11 rounded-lg border border-line bg-card px-2 text-sm";
const SEV_CLASS: Record<string, string> = { critical: "bg-late-ink text-card", high: "bg-late text-ink", normal: "bg-paper", low: "bg-paper text-muted" };

function useErr() {
  const { t } = useT();
  return (e: string) => (e.startsWith("inc.") ? t(e as MessageKey) : e);
}

function Incidents() {
  const { t } = useT();
  const errText = useErr();
  const search = Route.useSearch();
  const [filter, setFilter] = useState<ListInput>({ status: "active", area: "", plant: "", q: "" });
  const [data, setData] = useState<IncidentsView | null>(null);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState(search.id ?? "");

  const load = useCallback(async () => {
    const res = await getIncidents({ data: filter });
    if (res.ok) {
      setData(res.data);
      setError("");
    } else setError(errText(res.error));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filter]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Shell title={t("inc.title")} backTo="/floor" hint={t("inc.hint")}>
      <div className="mx-auto grid w-full min-w-0 max-w-6xl gap-3 p-3">
        <Note text={error} />
        {picked ? (
          <Detail id={picked} onBack={() => { setPicked(""); void load(); }} />
        ) : (
          <>
            {data?.channel ? <Channel view={data} onChange={() => void load()} /> : null}
            <div className="flex flex-wrap items-end gap-2" role="search">
              <label className="grid gap-1 text-xs font-semibold">
                {t("inc.filter.status")}
                <select className={FIELD} value={filter.status} onChange={(e) => setFilter((f) => ({ ...f, status: e.target.value as ListInput["status"] }))}>
                  <option value="active">{t("inc.filter.active")}</option>
                  <option value="">{t("inc.filter.all")}</option>
                  {STATUSES.map((s) => <option key={s} value={s}>{t(`inc.status.${s}` as MessageKey)}</option>)}
                </select>
              </label>
              <label className="grid gap-1 text-xs font-semibold">
                {t("inc.filter.area")}
                <select className={FIELD} value={filter.area} onChange={(e) => setFilter((f) => ({ ...f, area: e.target.value as ListInput["area"] }))}>
                  <option value="">{t("inc.filter.all")}</option>
                  {AREAS.map((a) => <option key={a} value={a}>{t(`inc.area.${a}` as MessageKey)}</option>)}
                </select>
              </label>
              {data?.platform ? (
                <label className="grid gap-1 text-xs font-semibold">
                  {t("inc.filter.plant")}
                  <select className={FIELD} value={filter.plant} onChange={(e) => setFilter((f) => ({ ...f, plant: e.target.value }))}>
                    <option value="">{t("inc.filter.all")}</option>
                    <option value="platform">{t("inc.filter.platform")}</option>
                    {data.plants.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                  </select>
                </label>
              ) : null}
              <label className="grid min-w-40 flex-1 gap-1 text-xs font-semibold">
                {t("inc.search")}
                <input className={FIELD} value={filter.q} onChange={(e) => setFilter((f) => ({ ...f, q: e.target.value }))} />
              </label>
              {data ? <span className="pb-3 text-sm font-semibold text-muted">{t("inc.openCount", { n: data.open })}</span> : null}
            </div>
            {!data ? <p className="text-muted">{t("inc.loading")}</p> : data.rows.length === 0 ? <p className="text-muted">{t("inc.none")}</p> : null}
            <ul className="grid gap-2">
              {(data?.rows ?? []).map((r) => (
                <li key={r.id}>
                  <button type="button" onClick={() => setPicked(r.id)} className={`grid w-full gap-1 rounded-xl border bg-card p-3 text-start hover:bg-paper ${r.status !== "resolved" && (r.severity === "critical" || r.severity === "high") ? "border-late" : "border-line"}`}>
                    <span className="flex flex-wrap items-center gap-2 text-sm">
                      <b className={`rounded px-1.5 text-xs ${SEV_CLASS[r.severity]}`}>{t(`inc.sev.${r.severity}` as MessageKey)}</b>
                      <b>{t(`inc.area.${r.area}` as MessageKey)}</b>
                      <span className="rounded bg-paper px-1.5 text-xs">{t(`inc.status.${r.status}` as MessageKey)}</span>
                      {r.count > 1 ? <span className="text-xs text-muted">{t("inc.count", { n: r.count })}</span> : null}
                      {r.returns > 0 ? <span className="text-xs font-semibold text-late-ink">{t("inc.returns", { n: r.returns })}</span> : null}
                      {data?.platform ? <span className="text-xs text-muted">{r.plantName || t("inc.filter.platform")}</span> : null}
                      <span className="ms-auto text-xs text-muted">{fmtDateTime(r.lastSeen)}</span>
                    </span>
                    <span className="break-words text-sm">{r.message}</span>
                    <span className="text-xs text-muted">
                      {t("inc.firstSeen")}: {fmtDateTime(r.firstSeen)}
                      {r.fixHint && r.status !== "resolved" ? ` · ${t("inc.fixHint")}: ${r.fixHint}` : ""}
                      {r.status === "resolved" && r.rootCause ? ` · ${t("inc.rootCause")}: ${r.rootCause}` : ""}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Shell>
  );
}

function Channel({ view, onChange }: { view: IncidentsView; onChange: () => void }) {
  const { t } = useT();
  const errText = useErr();
  const c = view.channel!;
  const [mail, setMail] = useState(c.ownMail);
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  async function save() {
    setBusy(true);
    const res = await saveIncidentChannel({ data: { mail } });
    setBusy(false);
    setInfo(res.ok ? t("inc.channel.saved") : errText(res.error));
    if (res.ok) onChange();
  }
  async function test() {
    setBusy(true);
    const res = await testIncidentChannel();
    setBusy(false);
    if (!res.ok) return setInfo(errText(res.error));
    setInfo(res.data.status === "queued" ? t("inc.channel.testQueued") : res.data.status === "rate" ? t("inc.channel.testRate") : t("inc.channel.testNoPhone"));
    onChange();
  }
  return (
    <details className="rounded-xl border border-line bg-card p-3 text-sm" open={!c.phoneSet || !c.relayAlive}>
      <summary className="min-h-11 cursor-pointer font-bold">
        {t("inc.channel.title")} · {c.phoneSet ? t("inc.channel.phoneOk", { tail: c.phoneTail }) : t("inc.channel.noPhone")} · {c.mailSet ? t("inc.channel.mailOk") : t("inc.channel.noMail")}
      </summary>
      <div className="grid gap-2 pt-2">
        <p className="text-muted">{t("inc.channel.help")}</p>
        <p className={c.relayAlive ? "text-run-ink" : "font-semibold text-late-ink"}>{c.relayAlive ? t("inc.channel.relayOn") : t("inc.channel.relayOff")}</p>
        {c.lastTestAt ? <p className="text-muted">{t("inc.channel.lastTest", { at: fmtDateTime(c.lastTestAt), status: c.lastTestStatus })}</p> : null}
        <div className="flex flex-wrap items-end gap-2">
          <div className="grid gap-1 text-xs font-semibold">
            {t("inc.channel.phone")}
            <span className="flex min-h-11 items-center gap-2 font-normal">
              <span dir="ltr">{c.ownPhone || t("inc.channel.noPhone")}</span>
              <a className="font-semibold underline" href="/manage?tab=identity">{t("inc.channel.phoneWhere")}</a>
            </span>
          </div>
          <label className="grid gap-1 text-xs font-semibold">
            {t("inc.channel.mail")}
            <input className={FIELD} dir="ltr" type="email" value={mail} onChange={(e) => setMail(e.target.value)} />
          </label>
          <BarButton disabled={busy} onClick={() => void save()}>{t("inc.save")}</BarButton>
          <BarButton tone="ghost" disabled={busy} onClick={() => void test()}>{t("inc.channel.test")}</BarButton>
        </div>
        {info ? <p className="font-semibold" role="status">{info}</p> : null}
      </div>
    </details>
  );
}

function Detail({ id, onBack }: { id: string; onBack: () => void }) {
  const { t } = useT();
  const errText = useErr();
  const [inc, setInc] = useState<IncidentDetail | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [rootCause, setRootCause] = useState("");
  const [fixRef, setFixRef] = useState("");
  const load = useCallback(async () => {
    const res = await getIncident({ data: { id } });
    if (res.ok) setInc(res.data);
    else setError(errText(res.error));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);
  async function act(action: "ack" | "resolve") {
    setBusy(true);
    const res = await actOnIncident({ data: { id, action, rootCause, fixRef } });
    setBusy(false);
    if (!res.ok) return setError(errText(res.error));
    setError("");
    await load();
  }
  return (
    <section className="grid gap-3" aria-label={t("inc.title")}>
      <button type="button" onClick={onBack} className="min-h-11 justify-self-start font-semibold text-action-ink">
        ← {t("inc.back")}
      </button>
      <Note text={error} />
      {!inc ? (
        <p className="text-muted">{t("inc.loading")}</p>
      ) : (
        <>
          <div className="grid gap-1 rounded-xl border border-line bg-card p-3 text-sm">
            <p className="flex flex-wrap items-center gap-2">
              <b className={`rounded px-1.5 text-xs ${SEV_CLASS[inc.severity]}`}>{t(`inc.sev.${inc.severity}` as MessageKey)}</b>
              <b className="text-base">{t(`inc.area.${inc.area}` as MessageKey)}</b>
              <span className="rounded bg-paper px-1.5 text-xs">{t(`inc.status.${inc.status}` as MessageKey)}</span>
              {inc.plantName ? <span className="text-xs text-muted">{inc.plantName}</span> : null}
            </p>
            <p className="break-words">{inc.message}</p>
            <p className="text-muted">
              {t("inc.firstSeen")}: {fmtDateTime(inc.firstSeen)} · {t("inc.lastSeen")}: {fmtDateTime(inc.lastSeen)} · {t("inc.count", { n: inc.count })}
              {inc.returns > 0 ? ` · ${t("inc.returns", { n: inc.returns })}` : ""}
            </p>
            {inc.fixHint ? <p><b>{t("inc.fixHint")}:</b> {inc.fixHint}</p> : null}
            {inc.acknowledgedBy && inc.status !== "resolved" ? <p className="text-muted">{t("inc.ackBy", { name: inc.acknowledgedBy })}</p> : null}
            {inc.status === "resolved" ? (
              <p>
                {t("inc.resolvedBy", { name: inc.resolvedBy })} · {inc.resolvedAt ? fmtDateTime(inc.resolvedAt) : ""}
                {inc.rootCause ? ` · ${t("inc.rootCause")}: ${inc.rootCause}` : ""}
                {inc.fixRef ? (
                  <>
                    {" · "}
                    {/^https?:\/\//.test(inc.fixRef) ? <a className="text-action-ink underline" href={inc.fixRef} target="_blank" rel="noreferrer">{inc.fixRef}</a> : inc.fixRef}
                  </>
                ) : null}
              </p>
            ) : null}
          </div>
          {inc.alerts.length ? (
            <div className="grid gap-1 rounded-xl border border-line bg-card p-3 text-sm">
              <h3 className="font-bold">{t("inc.alerts")}</h3>
              <ul className="grid gap-0.5 text-xs" dir="ltr">
                {inc.alerts.map((a, n) => (
                  <li key={n}>{fmtDateTime(a.at)} · #{a.cycle} {a.level} · {a.channel}{a.job ? ` (${a.job})` : ""}{a.error ? ` · ${a.error}` : ""}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <details className="rounded-xl border border-line bg-card p-3 text-sm">
            <summary className="min-h-11 cursor-pointer font-bold">{t("inc.detail")}</summary>
            <pre className="max-w-full overflow-x-auto whitespace-pre-wrap break-words text-xs" dir="ltr">{`${inc.key}\n${inc.detail}`}</pre>
          </details>
          {inc.status !== "resolved" ? (
            <div className="grid gap-2 rounded-xl border border-line bg-card p-3">
              <label className="grid gap-1 text-sm font-bold">
                {t("inc.rootCause")}
                <textarea value={rootCause} onChange={(e) => setRootCause(e.target.value)} rows={3} maxLength={600} className="w-full rounded-lg border border-line bg-card px-3 py-2 text-sm font-normal" />
              </label>
              <label className="grid gap-1 text-sm font-bold">
                {t("inc.fixRef")}
                <input value={fixRef} onChange={(e) => setFixRef(e.target.value)} maxLength={300} dir="ltr" className={FIELD} />
              </label>
              <div className="flex flex-wrap gap-2">
                <BarButton disabled={busy || !rootCause.trim()} onClick={() => void act("resolve")}>{t("inc.resolve")}</BarButton>
                {inc.status === "open" ? <BarButton tone="ghost" disabled={busy} onClick={() => void act("ack")}>{t("inc.ack")}</BarButton> : null}
              </div>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
