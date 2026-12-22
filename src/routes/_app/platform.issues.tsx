import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { BarButton, Note, Shell } from "@/components/mes-ui";
import { answerIssue, platformIssue, platformIssues, resolveIssue, type PlatformIssueRow, type SupportMessage } from "@/lib/mes/api";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { ISSUE_STATUSES, SUPPORT_KINDS, type IssueStatus } from "@/lib/mes/rules/support";
import { useT, type MessageKey } from "@/lib/i18n";

/**
 * /platform/issues — פניות התמיכה של מפעלי הלקוח (הבעלים 9.12.2026). בעל הפלטפורמה בלבד (בעלים של מפעל הבית; השרת אוכף —
 * api/support.ts platformOwner). רשימה עם סינון (מצב, מפעל, סוג, חיפוש), פנייה אחת עם ההקשר המנוקה והשיחה, תשובה ללקוח (מגיעה
 * לחלונית העזרה שלו ולפעמון) וסימון נפתרה / פתיחה מחדש. המייל על פנייה חדשה מקשר לכאן (?id=).
 */
export const Route = createFileRoute("/_app/platform/issues")({
  component: PlatformIssues,
  validateSearch: (s: Record<string, unknown>): { id?: string } => (typeof s.id === "string" && s.id ? { id: s.id } : {}),
});

const FIELD = "h-11 rounded-lg border border-line bg-card px-2 text-sm";

function PlatformIssues() {
  const { t } = useT();
  const search = Route.useSearch();
  const [filter, setFilter] = useState<{ status: IssueStatus | ""; plant: string; kind: string; q: string }>({ status: "open", plant: "", kind: "", q: "" });
  const [data, setData] = useState<{ rows: PlatformIssueRow[]; plants: { id: string; name: string }[]; open: number } | null>(null);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState(search.id ?? "");

  const load = useCallback(async () => {
    const res = await platformIssues({ data: { ...filter, status: filter.status || null } });
    if (res.ok) {
      setData(res.data);
      setError("");
    } else setError(res.error.startsWith("support.err.") ? t(res.error as MessageKey) : res.error);
  }, [filter, t]);
  useEffect(() => {
    void load();
  }, [load]);

  return (
    <Shell title={t("pi.title")} backTo="/floor" hint={t("pi.hint")}>
      <div className="mx-auto grid w-full min-w-0 max-w-6xl gap-3 p-3">
        <Note text={error} />
        {picked ? (
          <IssueDetail id={picked} onBack={() => { setPicked(""); void load(); }} />
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-2" role="search">
              <label className="grid gap-1 text-xs font-semibold">
                {t("pi.status")}
                <select className={FIELD} value={filter.status} onChange={(e) => setFilter((f) => ({ ...f, status: e.target.value as IssueStatus | "" }))}>
                  <option value="">{t("pi.all")}</option>
                  {ISSUE_STATUSES.map((s) => <option key={s} value={s}>{t(`support.status.${s}` as MessageKey)}</option>)}
                </select>
              </label>
              <label className="grid gap-1 text-xs font-semibold">
                {t("pi.plant")}
                <select className={FIELD} value={filter.plant} onChange={(e) => setFilter((f) => ({ ...f, plant: e.target.value }))}>
                  <option value="">{t("pi.all")}</option>
                  {(data?.plants ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </select>
              </label>
              <label className="grid gap-1 text-xs font-semibold">
                {t("pi.kind")}
                <select className={FIELD} value={filter.kind} onChange={(e) => setFilter((f) => ({ ...f, kind: e.target.value }))}>
                  <option value="">{t("pi.all")}</option>
                  {Object.keys(SUPPORT_KINDS).map((k) => <option key={k} value={k}>{t(`support.kind.${k}` as MessageKey)}</option>)}
                </select>
              </label>
              <label className="grid min-w-40 flex-1 gap-1 text-xs font-semibold">
                {t("pi.search")}
                <input className={FIELD} value={filter.q} onChange={(e) => setFilter((f) => ({ ...f, q: e.target.value }))} />
              </label>
              {data ? <span className="pb-3 text-sm font-semibold text-muted">{t("pi.openCount", { n: data.open })}</span> : null}
            </div>
            {!data ? <p className="text-muted">{t("pi.loading")}</p> : data.rows.length === 0 ? <p className="text-muted">{t("pi.empty")}</p> : null}
            <ul className="grid gap-2">
              {(data?.rows ?? []).map((r) => (
                <li key={r.id}>
                  <button type="button" onClick={() => setPicked(r.id)} className={`grid w-full gap-1 rounded-xl border bg-card p-3 text-start hover:bg-paper ${r.severity === "high" && r.status === "open" ? "border-late" : "border-line"}`}>
                    <span className="flex flex-wrap items-center gap-2 text-sm">
                      {r.severity === "high" ? <b className="rounded bg-late-ink px-1.5 text-xs text-card">{t("pi.high")}</b> : null}
                      <b>{t(`support.kind.${r.kind}` as MessageKey)}</b>
                      <span className="rounded bg-paper px-1.5 text-xs">{t(`support.status.${r.status}` as MessageKey)}</span>
                      {r.occurrences > 1 ? <span className="text-xs text-muted">{t("pi.times", { n: r.occurrences })}</span> : null}
                      <span className="text-xs text-muted">{r.plantName || t("pi.wizard")}</span>
                      <span className="ms-auto text-xs text-muted">{fmtDateTime(r.lastAt)}</span>
                    </span>
                    <span className="break-words text-sm">{r.what}</span>
                    <span className="text-xs text-muted">
                      {r.userName ? `${t("pi.user")}: ${r.userName} · ` : ""}
                      {t("pi.screen")}: {r.screen || "—"}
                      {r.step ? ` · ${t("pi.step")} ${r.step}` : ""}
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

function IssueDetail({ id, onBack }: { id: string; onBack: () => void }) {
  const { t } = useT();
  const [view, setView] = useState<{ issue: PlatformIssueRow; context: string; messages: SupportMessage[] } | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const errText = (e: string) => (e.startsWith("support.err.") ? t(e as MessageKey) : e);
  const load = useCallback(async () => {
    const res = await platformIssue({ data: { id } });
    if (res.ok) setView(res.data);
    else setError(errText(res.error));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);
  useEffect(() => {
    void load();
  }, [load]);

  async function answer() {
    setBusy(true);
    setInfo("");
    const res = await answerIssue({ data: { id, text } });
    setBusy(false);
    if (!res.ok) return setError(errText(res.error));
    setText("");
    setInfo(t("pi.answered"));
    await load();
  }
  async function resolve(reopen: boolean) {
    setBusy(true);
    const res = await resolveIssue({ data: { id, reopen } });
    setBusy(false);
    if (!res.ok) return setError(errText(res.error));
    await load();
  }
  const i = view?.issue;
  return (
    <section className="grid gap-3" aria-label={t("pi.title")}>
      <button type="button" onClick={onBack} className="min-h-11 justify-self-start font-semibold text-action-ink">
        ← {t("pi.back")}
      </button>
      <Note text={error} />
      {!i ? (
        <p className="text-muted">{t("pi.loading")}</p>
      ) : (
        <>
          <div className="grid gap-1 rounded-xl border border-line bg-card p-3 text-sm">
            <p className="flex flex-wrap items-center gap-2">
              {i.severity === "high" ? <b className="rounded bg-late-ink px-1.5 text-xs text-card">{t("pi.high")}</b> : null}
              <b className="text-base">{t(`support.kind.${i.kind}` as MessageKey)}</b>
              <span className="rounded bg-paper px-1.5 text-xs">{t(`support.status.${i.status}` as MessageKey)}</span>
              {i.source === "user" ? <span className="text-xs text-muted">{t("pi.byUser")}</span> : null}
              <span className="text-xs text-muted">{i.mailed ? t("pi.mailed") : t("pi.notMailed")}</span>
            </p>
            <p className="break-words">{i.what}</p>
            <p className="text-muted">
              {t("pi.plant")}: {i.plantName || t("pi.wizard")} · {t("pi.user")}: {i.userName || "—"} · {t("pi.screen")}: {i.screen || "—"}
              {i.step ? ` · ${t("pi.step")} ${i.step}` : ""} · {t("pi.last")}: {fmtDateTime(i.lastAt)}
              {i.occurrences > 1 ? ` · ${t("pi.times", { n: i.occurrences })}` : ""}
            </p>
          </div>
          {i.aiSummary ? (
            <div className="grid gap-1 rounded-xl border border-line bg-card p-3 text-sm">
              <h3 className="font-bold">{t("pi.summary")}</h3>
              <p className="whitespace-pre-wrap break-words">{i.aiSummary}</p>
            </div>
          ) : null}
          {view.messages.length ? (
            <div className="grid gap-2 rounded-xl border border-line bg-card p-3 text-sm">
              <h3 className="font-bold">{t("pi.messages")}</h3>
              <ol className="grid gap-2">
                {view.messages.map((m, n) => (
                  <li key={n} className={`grid gap-0.5 rounded-lg px-3 py-2 ${m.author === "platform" ? "bg-sand-soft" : m.author === "customer" ? "bg-paper" : "border border-line"}`}>
                    <b className="text-xs text-muted">
                      {m.author === "platform" ? t("support.team") : m.author === "customer" ? m.byName || t("support.you") : t("support.assistant")} · {fmtDateTime(m.at)}
                    </b>
                    <span className="whitespace-pre-wrap break-words">{m.body}</span>
                  </li>
                ))}
              </ol>
            </div>
          ) : null}
          <details className="rounded-xl border border-line bg-card p-3 text-sm">
            <summary className="min-h-11 cursor-pointer font-bold">{t("pi.context")}</summary>
            <pre className="max-w-full overflow-x-auto whitespace-pre-wrap break-words text-xs" dir="ltr">{view.context}</pre>
          </details>
          <div className="grid gap-2 rounded-xl border border-line bg-card p-3">
            <label className="grid gap-1 text-sm font-bold">
              {t("pi.answer")}
              <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={4000} className="w-full rounded-lg border border-line bg-card px-3 py-2 text-sm font-normal" />
            </label>
            {info ? <p className="text-sm font-semibold text-run-ink" role="status">{info}</p> : null}
            <div className="flex flex-wrap gap-2">
              <BarButton disabled={busy || !text.trim()} onClick={() => void answer()}>{t("pi.answerSend")}</BarButton>
              {i.status === "resolved" ? (
                <BarButton tone="deep" disabled={busy} onClick={() => void resolve(true)}>{t("pi.reopen")}</BarButton>
              ) : (
                <BarButton tone="deep" disabled={busy} onClick={() => void resolve(false)}>{t("pi.resolve")}</BarButton>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
