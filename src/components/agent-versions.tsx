import { useEffect, useState } from "react";
import { useT, type MessageKey } from "@/lib/i18n";
import { getAgentVersions } from "@/lib/mes/api";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import type { AgentVersionView, VersionLevel } from "@/lib/mes/rules/agent-versions";

const TONE: Record<VersionLevel, string> = { ok: "text-ok-ink", warn: "text-risk-ink", bad: "bg-late text-late-ink" };

/** Which plant computer runs which agent version, against the version the site serves. Red when behind, or unknown for over a day. */
export function AgentVersionsTable({ rows }: { rows: AgentVersionView[] }) {
  const { t } = useT();
  return (
    <section className="grid gap-2 rounded-lg border border-line bg-card p-3" aria-labelledby="agent-versions">
      <h2 id="agent-versions" className="text-base font-bold">
        {t("av.title")}
      </h2>
      <p className="text-xs text-muted">{t("av.hint")}</p>
      {rows.length === 0 ? (
        <p className="text-sm text-muted">{t("av.none")}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[34rem] text-start text-sm">
            <thead>
              <tr className="text-xs text-muted">
                {(["agent", "computer", "running", "site", "seen", "state"] as const).map((c) => (
                  <th key={c} className="px-2 py-1 text-start font-semibold">
                    {t(`av.col.${c}` as MessageKey)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={`${r.kind}-${r.computer}`} className="border-t border-line">
                  <td className="px-2 py-1">{t(`av.kind.${r.kind}` as MessageKey)}</td>
                  <td className="px-2 py-1" dir="ltr">
                    {r.computer || "—"}
                  </td>
                  <td className="px-2 py-1 tabular-nums" dir="ltr">
                    {r.version || t("av.unknown")}
                  </td>
                  <td className="px-2 py-1 tabular-nums" dir="ltr">
                    {r.latest}
                  </td>
                  <td className="px-2 py-1">{r.seenAt ? fmtDateTime(r.seenAt) : t("av.never")}</td>
                  <td className="px-2 py-1">
                    <span className={`rounded px-1.5 py-0.5 text-xs font-bold ${TONE[r.level]}`}>{t(`av.state.${r.state}` as MessageKey)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

/** the same table on the agents admin screen (it reads its own data) */
export function AgentVersionsPanel() {
  const { t } = useT();
  const [rows, setRows] = useState<AgentVersionView[] | null>(null);
  useEffect(() => {
    void getAgentVersions().then((res) => setRows(res.ok ? res.data : []));
  }, []);
  return rows === null ? <p className="text-sm text-muted">{t("av.loading")}</p> : <AgentVersionsTable rows={rows} />;
}
