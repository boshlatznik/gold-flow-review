import { useEffect, useState } from "react";
import { BarButton, Note } from "@/components/mes-ui";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { LANGS } from "@/lib/i18n/types";
import { useT, type MessageKey } from "@/lib/i18n";
import { getNotify, getNotifyLog, resumeNotify, saveNotify, testNotify, type NotifyLogRow, type NotifyView } from "@/modules/notify/api";
import { kindsOfCategory, toggleKind, type Category, type CategorySettings, type Level } from "@/modules/notify/rules/notify";
import { TimeInput } from "@/components/date-input";

/**
 * ניהול → התראות וואטסאפ (the owner 2.12.2026; docs/specs/whatsapp-notify.md, sketch docs/screens/whatsapp-notify/settings.png).
 * The owner edits, the administration manager only sees. Sending is off until the owner turns it on here AND the server has
 * NOTIFY_WA_ENABLED=true; in test mode every message is only logged. "יומן שליחות" shows every message and reply.
 */
const CATS: Category[] = ["fault", "approval", "digest"];
const LEVEL_OPTIONS: Record<Category, (Level | "")[]> = {
  fault: ["", "primary", "escalation", "escalation2"],
  approval: ["", "primary", "escalation", "escalation2"],
  digest: ["", "primary"],
};

type Draft = { enabled: boolean; dryRun: boolean; dailyCap: number; digestAt: string; categories: CategorySettings[]; cells: Record<string, { level: Level | ""; kinds: string[] }>; langs: Record<string, string> };

const cellKey = (userId: string, c: Category) => `${userId}|${c}`;

function toDraft(v: NotifyView): Draft {
  const cells: Draft["cells"] = {};
  const langs: Draft["langs"] = {};
  for (const p of v.people) {
    langs[p.userId] = p.myLang;
    for (const c of CATS) cells[cellKey(p.userId, c)] = { level: p.cells[c].level ?? "", kinds: p.cells[c].kinds };
  }
  return { ...v.settings, categories: v.categories, cells, langs };
}

export function NotifyPanel() {
  const { t } = useT();
  const [data, setData] = useState<NotifyView | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [log, setLog] = useState<NotifyLogRow[] | null>(null);
  const [showLog, setShowLog] = useState(false);

  const take = (v: NotifyView) => {
    setData(v);
    setDraft(toDraft(v));
    setError("");
  };
  const load = async () => {
    const res = await getNotify();
    if (res.ok) take(res.data);
    else setError(res.error);
  };
  useEffect(() => {
    void load();
  }, []);

  async function openLog() {
    setShowLog(true);
    const res = await getNotifyLog();
    if (res.ok) setLog(res.data);
    else setError(res.error);
  }

  async function save() {
    if (!draft) return;
    setBusy(true);
    const cells = Object.entries(draft.cells).flatMap(([k, v]) => {
      const [userId, category] = k.split("|");
      return v.level ? [{ userId, category, level: v.level, kinds: v.kinds }] : [];
    });
    const langs = Object.entries(draft.langs).map(([userId, lang]) => ({ userId, lang }));
    const res = await saveNotify({ data: { enabled: draft.enabled, dryRun: draft.dryRun, dailyCap: draft.dailyCap, digestAt: draft.digestAt, categories: draft.categories, cells, langs } as never });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    take(res.data);
    setInfo(t("ntf.saved"));
  }

  async function test(userId: string) {
    setBusy(true);
    const res = await testNotify({ data: { userId } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    take(res.data);
    setInfo(t("ntf.testQueued"));
  }

  async function resume(userId: string) {
    setBusy(true);
    const res = await resumeNotify({ data: { userId } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    take(res.data);
  }

  const edit = data?.canEdit ?? false;
  const setCat = (c: Category, patch: Partial<CategorySettings>) => setDraft((d) => (d ? { ...d, categories: d.categories.map((x) => (x.category === c ? { ...x, ...patch } : x)) } : d));
  const input = "min-h-10 rounded-lg border border-line bg-card px-2";

  if (showLog)
    return (
      <div className="flex flex-col gap-3" data-testid="notify-log">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-lg font-bold text-title">{t("ntf.log.title")}</h2>
          <BarButton tone="ghost" onClick={() => setShowLog(false)}>
            {t("ntf.log.back")}
          </BarButton>
        </div>
        <p className="text-sm text-muted">{t("ntf.log.hint")}</p>
        <Note text={error} />
        {log === null ? <p className="text-sm text-muted">{t("ntf.loading")}</p> : null}
        {log && !log.length ? <p className="text-sm text-muted">{t("ntf.log.none")}</p> : null}
        {log?.length ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[820px] text-sm">
              <thead>
                <tr className="text-muted">
                  <th className="p-2 text-start">{t("ntf.log.time")}</th>
                  <th className="p-2 text-start">{t("ntf.log.to")}</th>
                  <th className="p-2 text-start">{t("ntf.log.what")}</th>
                  <th className="p-2 text-start">{t("ntf.log.message")}</th>
                  <th className="p-2 text-start">{t("ntf.log.status")}</th>
                  <th className="p-2 text-start">{t("ntf.log.reply")}</th>
                  <th className="p-2 text-start">{t("ntf.log.code")}</th>
                </tr>
              </thead>
              <tbody>
                {log.map((r, i) => (
                  <tr key={i} className="border-t border-line align-top" data-testid="notify-log-row">
                    <td className="p-2 whitespace-nowrap">{fmtDateTime(r.at)}</td>
                    <td className="p-2">
                      <b className="text-title">{r.name || "—"}</b>
                      {r.tail ? <div className="text-xs text-muted" dir="ltr">•••• {r.tail}</div> : null}
                    </td>
                    <td className="p-2">
                      {r.type === "reply" ? t("ntf.log.incoming") : r.category ? t(`ntf.cat.${r.category}` as MessageKey) : t(`ntf.sendKind.${r.kind}` as MessageKey)}
                      {r.type === "send" && r.category && r.kind !== "digest" && r.kind !== "daily" ? <div className="text-xs text-muted">{t(`ntf.kind.${r.kind}` as MessageKey)}</div> : null}
                      {r.phase && r.phase !== "open" ? <div className="text-xs text-muted">{t(`ntf.phase.${r.phase}` as MessageKey)}</div> : null}
                    </td>
                    <td className="p-2">{r.what}</td>
                    <td className="p-2">{r.status ? <span className={`rounded-full px-2 py-0.5 text-xs ${r.status === "done" ? "bg-run text-run-ink" : r.status === "failed" ? "bg-late text-late-ink" : "bg-paper text-muted"}`}>{t(`ntf.status.${r.status}` as MessageKey)}</span> : null}
                      {r.error ? <div className="text-xs text-late-ink">{r.error}</div> : null}
                    </td>
                    <td className="p-2">{r.type === "reply" ? `${t(`ntf.action.${r.action || "unknown"}` as MessageKey)} · ${r.result}` : "—"}</td>
                    <td className="p-2" dir="ltr">{r.code ? `#${r.code}` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    );

  return (
    <div className="flex flex-col gap-3" data-testid="notify-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold text-title">{t("ntf.title")}</h2>
        <div className="flex flex-wrap gap-2">
          <BarButton tone="ghost" onClick={() => void openLog()}>
            {t("ntf.openLog")}
          </BarButton>
          {edit ? (
            <BarButton tone="action" disabled={busy || !draft} onClick={() => void save()}>
              {t("ntf.save")}
            </BarButton>
          ) : null}
        </div>
      </div>
      <p className="text-sm text-muted">{t("ntf.hint")}</p>
      <Note text={error} />
      {info ? <p className="text-sm text-run-ink">{info}</p> : null}
      {!data || !draft ? <p className="text-sm text-muted">{error ? "" : t("ntf.loading")}</p> : (
        <>
          <div className="grid gap-3 md:grid-cols-4">
            <section className="flex flex-col gap-2 rounded-xl border border-line bg-card px-4 py-3">
              <label className="flex items-center justify-between gap-2 font-semibold text-title">
                {t("ntf.enabled")}
                <input type="checkbox" data-testid="notify-enabled" className="size-5" disabled={!edit} checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
              </label>
              <label className="flex items-center justify-between gap-2 text-sm">
                {t("ntf.dryRun")}
                <input type="checkbox" className="size-5" disabled={!edit} checked={draft.dryRun} onChange={(e) => setDraft({ ...draft, dryRun: e.target.checked })} />
              </label>
            </section>
            <section className="flex flex-col gap-1 rounded-xl border border-line bg-card px-4 py-3 text-sm">
              <span className="text-muted">{t("ntf.server")}</span>
              <span className={`w-fit rounded-full px-2 py-0.5 text-xs font-semibold ${data.serverOn ? "bg-run text-run-ink" : "bg-paper text-muted"}`}>{data.serverOn ? t("ntf.serverOn") : t("ntf.serverOff")}</span>
              <span className="text-xs text-muted">{t("ntf.bothSwitches")}</span>
            </section>
            <section className="flex flex-col gap-1 rounded-xl border border-line bg-card px-4 py-3 text-sm">
              <span className="text-muted">{t("ntf.workers")}</span>
              {data.workers.length ? data.workers.map((w) => (
                <span key={w.id} className={`w-fit rounded-full px-2 py-0.5 text-xs font-semibold ${w.alive && w.state === "connected" ? "bg-run text-run-ink" : "bg-late text-late-ink"}`} dir="ltr">
                  {w.id} · {w.alive && w.state === "connected" ? t("ntf.workerOk") : t("ntf.workerDown")}
                </span>
              )) : <span className="text-xs text-muted">{t("ntf.noWorkers")}</span>}
            </section>
            <section className="flex flex-col gap-1 rounded-xl border border-line bg-card px-4 py-3 text-sm">
              <span className="text-muted">{t("ntf.today")}</span>
              <b className="text-title">{t("ntf.todayCount", { n: data.today, cap: draft.dailyCap })}</b>
              <label className="flex items-center gap-2 text-xs text-muted">
                {t("ntf.dailyCap")}
                <input type="number" min={1} max={1000} className={`${input} w-20`} disabled={!edit} value={draft.dailyCap} onChange={(e) => setDraft({ ...draft, dailyCap: Number(e.target.value) })} />
              </label>
            </section>
          </div>

          <section className="rounded-xl border border-line bg-card">
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
              <h3 className="font-bold text-title">{t("ntf.matrix")}</h3>
              <span className="text-xs text-muted">{t("ntf.matrixHint")}</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[860px] text-sm">
                <thead>
                  <tr className="text-muted">
                    <th className="p-2 text-start">{t("ntf.col.person")}</th>
                    <th className="p-2 text-start">{t("ntf.col.phone")}</th>
                    <th className="p-2 text-start">{t("ntf.col.lang")}</th>
                    {CATS.map((c) => <th key={c} className="p-2 text-start">{t(`ntf.cat.${c}`)}</th>)}
                    <th className="p-2 text-start">{t("ntf.col.test")}</th>
                  </tr>
                </thead>
                <tbody>
                  {data.people.map((p) => (
                    <tr key={p.userId} className={`border-t border-line align-top ${!p.phoneOk || p.optedOutAt ? "opacity-60" : ""}`} data-testid="notify-person">
                      <td className="p-2">
                        <b className="text-title">{p.name}</b>
                        {p.optedOutAt ? <div className="text-xs text-late-ink">{t("ntf.optedOut", { at: fmtDateTime(p.optedOutAt) })}</div> : null}
                      </td>
                      <td className="p-2" dir="ltr">{p.phoneOk ? `•••• ${p.phoneTail}` : <span className="text-xs text-late-ink">{t("ntf.noPhone")}</span>}</td>
                      <td className="p-2">
                        <select className={input} disabled={!edit} value={draft.langs[p.userId] ?? ""} onChange={(e) => setDraft({ ...draft, langs: { ...draft.langs, [p.userId]: e.target.value } })}>
                          <option value="">{t("ntf.langScreen")}</option>
                          {LANGS.map((l) => <option key={l.id} value={l.id}>{l.label}</option>)}
                        </select>
                      </td>
                      {CATS.map((c) => {
                        const k = cellKey(p.userId, c);
                        const cell = draft.cells[k] ?? { level: "", kinds: [] };
                        return (
                          <td key={c} className="p-2">
                            <select
                              className={`${input} ${cell.level === "primary" ? "bg-action-tint font-semibold" : ""}`}
                              data-testid={`notify-cell-${c}`}
                              disabled={!edit}
                              value={cell.level}
                              onChange={(e) => setDraft({ ...draft, cells: { ...draft.cells, [k]: { ...cell, level: e.target.value as Level | "" } } })}
                            >
                              {LEVEL_OPTIONS[c].map((l) => <option key={l} value={l}>{t(`ntf.level.${l || "off"}` as MessageKey)}</option>)}
                            </select>
                            {cell.level && c !== "digest" ? (
                              <details className="mt-1 text-xs" data-testid={`notify-kinds-${c}`}>
                                <summary className="cursor-pointer text-muted">
                                  {t("ntf.kinds")}: {cell.kinds.length ? cell.kinds.map((x) => t(`ntf.kind.${x}` as MessageKey)).join(" · ") : t("ntf.kindsAll")}
                                </summary>
                                <div className="mt-1 flex flex-col gap-1">
                                  {kindsOfCategory(c).map((kind) => (
                                    <label key={kind} className="flex items-center gap-1">
                                      <input
                                        type="checkbox"
                                        className="size-4"
                                        data-testid={`notify-kind-${kind}`}
                                        disabled={!edit}
                                        checked={!cell.kinds.length || cell.kinds.includes(kind)}
                                        onChange={() => setDraft({ ...draft, cells: { ...draft.cells, [k]: { ...cell, kinds: toggleKind(c, cell.kinds, kind) } } })}
                                      />
                                      {t(`ntf.kind.${kind}` as MessageKey)}
                                    </label>
                                  ))}
                                </div>
                              </details>
                            ) : null}
                          </td>
                        );
                      })}
                      <td className="p-2">
                        {p.optedOutAt ? (
                          edit ? <BarButton tone="ghost" disabled={busy} onClick={() => void resume(p.userId)}>{t("ntf.resume")}</BarButton> : null
                        ) : edit && p.phoneOk ? (
                          <BarButton tone="ghost" disabled={busy} onClick={() => void test(p.userId)}>{t("ntf.test")}</BarButton>
                        ) : null}
                        {p.test ? (
                          <div className={`text-xs ${p.test.status === "done" ? "text-run-ink" : p.test.status === "failed" ? "text-late-ink" : "text-muted"}`}>
                            {t(`ntf.status.${p.test.status}` as MessageKey)} · {fmtDateTime(p.test.at)}
                          </div>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          <div className="grid gap-3 md:grid-cols-3">
            {draft.categories.map((c) => (
              <section key={c.category} className="flex flex-col gap-2 rounded-xl border border-line bg-card px-4 py-3 text-sm" data-testid={`notify-cat-${c.category}`}>
                <h3 className="font-bold text-title">{t(`ntf.cat.${c.category}`)}</h3>
                {c.category === "digest" ? (
                  <label className="flex items-center justify-between gap-2">
                    {t("ntf.digestAt")}
                    <TimeInput className={input} disabled={!edit} value={draft.digestAt} onChange={(e) => setDraft({ ...draft, digestAt: e.target.value })} />
                  </label>
                ) : (
                  <>
                    <label className="flex items-center justify-between gap-2">
                      {t("ntf.quiet")}
                      <span className="flex items-center gap-1" dir="ltr">
                        <TimeInput className={input} disabled={!edit} value={c.quietFrom} onChange={(e) => setCat(c.category, { quietFrom: e.target.value })} />–
                        <TimeInput className={input} disabled={!edit} value={c.quietTo} onChange={(e) => setCat(c.category, { quietTo: e.target.value })} />
                      </span>
                    </label>
                    <label className="flex items-center justify-between gap-2">
                      {t("ntf.perHour")}
                      <input type="number" min={1} max={60} className={`${input} w-20`} disabled={!edit} value={c.perHour} onChange={(e) => setCat(c.category, { perHour: Number(e.target.value) })} />
                    </label>
                    <label className="flex items-center justify-between gap-2">
                      {t("ntf.escalate")}
                      <input type="number" min={0} max={1440} className={`${input} w-20`} disabled={!edit} value={c.escalateAfterMin} onChange={(e) => setCat(c.category, { escalateAfterMin: Number(e.target.value) })} />
                    </label>
                    {c.category === "fault" ? (
                      <label className="flex items-center justify-between gap-2">
                        {t("ntf.remind")}
                        <input type="number" min={0} max={10080} className={`${input} w-20`} disabled={!edit} value={c.remindAfterMin} onChange={(e) => setCat(c.category, { remindAfterMin: Number(e.target.value) })} />
                      </label>
                    ) : (
                      <p className="text-xs text-muted">{t("ntf.approvalByScreen")}</p>
                    )}
                  </>
                )}
                <label className="flex items-center justify-between gap-2">
                  {t("ntf.weekend")}
                  <input type="checkbox" className="size-5" disabled={!edit} checked={c.quietWeekend} onChange={(e) => setCat(c.category, { quietWeekend: e.target.checked })} />
                </label>
              </section>
            ))}
          </div>
          <p className="rounded-xl border border-line bg-action-tint px-4 py-3 text-sm text-action-ink">{t("ntf.rules")}</p>
        </>
      )}
    </div>
  );
}
