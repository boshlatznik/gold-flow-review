/**
 * גיבוי לכל תפקיד (הבעלים 16.12, "תוכנת השרת היא גיבוי אמיתי. תוודא שכך יהיה לכל צרכי האתר"): לכל תפקיד מקומי, מי ראשי, מי גיבוי, מי
 * עושה עכשיו, מתי תרגיל הוכיח את הגיבוי ומה חסר. הבעלים: "תרגיל עכשיו" ו"השלם לגיבוי מלא" לשרת שחסרים לו תפקידים או סימונים.
 * הלוגיקה ב־rules/server-duty.ts ו־gold-server-duty.server.ts.
 */
import { useEffect, useState } from "react";
import { BarButton, Note } from "@/components/mes-ui";
import { completeFullBackup, getServerDuty, startServerDrill, type DutyScreen } from "@/lib/mes/api";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import type { DutyCell, DutyRow } from "@/lib/mes/rules/server-duty";
import { useT, type MessageKey } from "@/lib/i18n";

const MEALS_PAGE = "/manage?tab=meals";

export function ServerDutyPanel({ owner }: { owner: boolean }) {
  const { t } = useT();
  const [data, setData] = useState<DutyScreen | null>(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);

  const load = async () => {
    const res = await getServerDuty();
    if (res.ok) {
      setData(res.data);
      setError("");
    } else setError(res.error);
  };
  useEffect(() => {
    void load();
  }, []);

  async function drillNow() {
    setBusy(true);
    const res = await startServerDrill();
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setInfo(t("srv.duty.drillSent"));
    void load();
  }

  async function complete(serverId: string, name: string) {
    setBusy(true);
    const res = await completeFullBackup({ data: { serverId } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    setInfo(t("srv.duty.fullSent", { name }));
    void load();
  }

  const cell = (c: DutyCell | null) => {
    if (!c) return <span className="text-muted">{t("srv.duty.nobody")}</span>;
    return c.healthy ? (
      <span className="text-run-ink">{t("srv.duty.okCell", { name: c.name })}</span>
    ) : (
      <span className="text-risk-ink">{t("srv.duty.badCell", { name: c.name, state: c.state ?? t("srv.duty.noState") })}</span>
    );
  };
  const why = (w: string, by: string) => (w.startsWith("job-") ? t("srv.duty.why.wa-failed") : t(`srv.duty.why.${w}` as MessageKey, { by }));
  const drillCell = (r: DutyRow) => {
    if (!r.drill) return <span className="text-muted">{t("srv.duty.drillNever")}</span>;
    const at = fmtDateTime(r.drill.at);
    return r.drill.ok ? <span className="text-run-ink">{t("srv.duty.drillOk", { at })}</span> : <span className="text-risk-ink">{t("srv.duty.drillFailed", { at, why: why(r.drill.why, r.drill.by) })}</span>;
  };
  const gapText = (g: string) =>
    g === "waScan" ? (
      <>
        {t("srv.duty.gap.waScan")}{" "}
        <a className="underline" href={MEALS_PAGE}>
          {t("srv.duty.name.whatsapp")}
        </a>
      </>
    ) : (
      t(`srv.duty.gap.${g}` as MessageKey)
    );

  const running = data?.drill?.running ? data.drill : null;
  return (
    <section className="flex flex-col gap-2 rounded-xl border border-line bg-card px-4 py-3" data-testid="server-duty">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold text-title">{t("srv.duty.title")}</h3>
        {owner ? (
          <BarButton tone="ghost" disabled={busy || !!running} onClick={() => void drillNow()}>
            {t("srv.duty.drillNow")}
          </BarButton>
        ) : null}
      </div>
      <p className="text-sm text-muted">{t("srv.duty.hint")}</p>
      {owner ? <p className="text-xs text-muted">{t("srv.duty.drillHint")}</p> : null}
      {running ? <p className="text-sm font-semibold text-title">{t("srv.duty.drillRunning", { until: fmtDateTime(running.until) })}</p> : null}
      <Note text={error} />
      {info ? <p className="text-sm text-run-ink">{info}</p> : null}
      {data ? (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-start text-muted">
                <th className="px-1 py-1 text-start">{t("srv.duty.col.duty")}</th>
                <th className="px-1 py-1 text-start">{t("srv.duty.col.primary")}</th>
                <th className="px-1 py-1 text-start">{t("srv.duty.col.backup")}</th>
                <th className="px-1 py-1 text-start">{t("srv.duty.col.now")}</th>
                <th className="px-1 py-1 text-start">{t("srv.duty.col.drill")}</th>
                <th className="px-1 py-1 text-start">{t("srv.duty.col.gap")}</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.duty} className="border-t border-line align-top" data-testid={`duty-${r.duty}`}>
                  <td className="px-1 py-1 font-semibold">{t(`srv.duty.name.${r.duty}` as MessageKey)}</td>
                  <td className="px-1 py-1">{cell(r.primary)}</td>
                  <td className="px-1 py-1">{cell(r.backup)}</td>
                  <td className="px-1 py-1">{r.kind === "single" ? (r.acting ?? <span className="text-risk-ink">{t("srv.duty.nobody")}</span>) : r.kind === "both" ? t("srv.duty.both") : t("srv.duty.own")}</td>
                  <td className="px-1 py-1">{r.kind === "own" && r.duty !== "whatsapp" ? "" : drillCell(r)}</td>
                  <td className="px-1 py-1 text-xs">{r.gap ? gapText(r.gap) : ""}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {data && owner ? (
        data.full.length === 0 ? (
          <p className="text-sm text-run-ink">{t("srv.duty.fullDone")}</p>
        ) : (
          data.full.map((p) => (
            <div key={p.serverId} className="flex flex-wrap items-center gap-2 text-sm">
              <BarButton disabled={busy} onClick={() => void complete(p.serverId, p.name)}>
                {t("srv.duty.full", { name: p.name })}
              </BarButton>
              <span className="text-muted">
                {t("srv.duty.fullWhat", { what: [...p.on.map((r) => t(`srv.role.${r}` as MessageKey)), ...p.tickOn.map((x) => t(`srv.duty.tick.${x}` as MessageKey))].join(", ") })}
              </span>
            </div>
          ))
        )
      ) : null}
      {data?.topic && owner ? (
        <p className="text-xs text-muted">
          {t("srv.duty.topic")}{" "}
          <span dir="ltr" className="font-mono">
            {data.topic}
          </span>{" "}
          <a className="underline" href={`https://ntfy.sh/${data.topic}`} target="_blank" rel="noreferrer">
            {t("srv.duty.topicLink")}
          </a>
        </p>
      ) : null}
    </section>
  );
}
