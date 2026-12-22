import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { Note, Shell } from "@/components/mes-ui";
import { getOpsCenter, getQueryStats, type OpsCenter, type QueryStats } from "@/modules/ops_center/api";
import { useT, type MessageKey } from "@/lib/i18n";
import { TILE_ORDER, type Level, type OpenItem, type Problem, type Tile } from "@/modules/ops_center/rules/ops-center";
import { AgentVersionsTable } from "@/components/agent-versions";
import { fmtDateTime } from "@/lib/mes/rules/dates";

/**
 * מרכז תפעול (CTO 30.11, "סמנכ"ל תפעול"): אריח לכל תחום — ירוק / כהבעלים / אדום — עם איש ה־IT לשעבר הדופק, מספרי היום והבעיות הפתוחות,
 * "מה דורש אדם היום", והבעיות הפתוחות ויומן הפתוחים מ־GitHub (או קישורים). קריאה בלבד. הכללים: rules/ops-center.ts; הנתונים: ops-center.server.ts.
 */
// הכתובת: src/routes/_app/ops.tsx (רק הכתובת של המסך). המסך נפתח רק כשהמודול ops_center פעיל במפעל (rules/roles canOpen)

const TONE: Record<Level, string> = {
  ok: "border-ok-ink bg-ok text-ok-ink",
  warn: "border-risk-ink bg-risk text-risk-ink",
  bad: "border-late-ink bg-late text-late-ink",
  off: "border-line bg-card text-muted",
};

export function OpsPage() {
  const { t } = useT();
  const [data, setData] = useState<OpsCenter | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setBusy(true);
    const res = await getOpsCenter();
    if (res.ok) {
      setData(res.data);
      setError("");
    } else setError(res.error);
    setBusy(false);
  }, []);
  useEffect(() => {
    void load();
    // רענון כל 2 דקות כשהמסך פתוח; לא כשהלשונית מוסתרת
    const id = setInterval(() => document.visibilityState === "visible" && void load(), 120_000);
    return () => clearInterval(id);
  }, [load]);

  const age = (min: number | null) => {
    if (min === null) return t("opsc.age.none");
    if (min < 60) return t("opsc.age.min", { n: min });
    if (min < 48 * 60) return t("opsc.age.hour", { n: Math.floor(min / 60) });
    return t("opsc.age.day", { n: Math.floor(min / 1440) });
  };
  const problemText = (p: Problem) => t(`opsc.p.${p.key}` as MessageKey, { n: p.n });

  return (
    <Shell
      title={t("opsc.title")}
      backTo="/floor"
      hint={t("opsc.hint")}
      actions={
        <button type="button" onClick={() => void load()} disabled={busy} className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-line bg-card px-3 text-sm font-semibold disabled:opacity-60">
          <RefreshCw className={`size-4 ${busy ? "animate-spin" : ""}`} aria-hidden />
          {t("opsc.refresh")}
        </button>
      }
    >
      <div className="mx-auto grid w-full min-w-0 max-w-7xl gap-3 p-3">
        <Note text={error} />
        {data === null && !error ? <p className="min-h-dvh py-8 text-center text-muted">{t("opsc.loading")}</p> : null}
        {data ? (
          <>
            <div className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border-2 px-3 py-3 ${TONE[data.level]}`} role="status">
              <strong className="text-lg">{t(`opsc.overall.${data.level}` as MessageKey)}</strong>
              <span className="text-xs">{t("opsc.updated", { time: fmtDateTime(data.at) })}</span>
            </div>

            <section className="rounded-lg border border-line bg-card p-3" aria-labelledby="ops-needs">
              <h2 id="ops-needs" className="mb-2 text-base font-bold">
                {t("opsc.needs.title")}
              </h2>
              {data.needs.length === 0 ? (
                <p className="text-sm text-muted">{t("opsc.needs.none")}</p>
              ) : (
                <ul className="grid gap-1.5">
                  {data.needs.map((n) => (
                    <li key={`${n.tile}-${n.problem.key}`} className="flex flex-wrap items-baseline gap-2 text-sm">
                      <span className={`rounded-full border px-2 py-0.5 text-xs font-bold ${TONE[n.problem.sev === "bad" ? "bad" : n.problem.sev === "warn" ? "warn" : "ok"]}`}>{t(`opsc.tile.${n.tile}` as MessageKey)}</span>
                      <span>{problemText(n.problem)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>

            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {data.tiles.map((tile) => (
                <TileCard key={tile.id} tile={tile} age={age} problemText={problemText} buildId={data.buildId} />
              ))}
            </div>

            {data.versions.length ? <AgentVersionsTable rows={data.versions} /> : null}

            <Items items={data.items} age={age} />

            <Github data={data} age={age} />
            <SlowQueries />
          </>
        ) : null}
      </div>
    </Shell>
  );
}

function TileCard({ tile, age, problemText, buildId }: { tile: Tile; age: (m: number | null) => string; problemText: (p: Problem) => string; buildId: string }) {
  const { t } = useT();
  return (
    <section className={`grid content-start gap-2 rounded-lg border-2 p-3 ${TONE[tile.level]}`} aria-label={t(`opsc.tile.${tile.id}` as MessageKey)}>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-base font-bold">{t(`opsc.tile.${tile.id}` as MessageKey)}</h2>
        <span className="rounded-full border border-current px-2 py-0.5 text-xs font-bold">{t(`opsc.level.${tile.level}` as MessageKey)}</span>
      </div>
      {tile.level !== "off" ? (
        <>
          {tile.ageMin !== null ? (
            <p className="text-xs">
              {t("opsc.lastRun")}: {age(tile.ageMin)}
            </p>
          ) : null}
          {tile.counts.length ? (
            <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
              {tile.counts.map((c) => (
                <div key={c.key} className="contents">
                  <dt className="text-xs">{t(`opsc.c.${c.key}` as MessageKey)}</dt>
                  <dd className="text-end font-bold tabular-nums">{c.n}</dd>
                </div>
              ))}
            </dl>
          ) : null}
          {tile.id === "deploy" ? (
            <p className="text-xs">
              {t("opsc.deploy.note")} {buildId ? t("opsc.deploy.build", { id: buildId.slice(0, 8) }) : ""}
            </p>
          ) : null}
          {tile.problems.length ? (
            <ul className="grid gap-1 text-sm font-semibold">
              {tile.problems.map((p) => (
                <li key={p.key}>{problemText(p)}</li>
              ))}
            </ul>
          ) : tile.id !== "deploy" ? (
            <p className="text-xs">{t("opsc.noProblems")}</p>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function Items({ items, age }: { items: OpenItem[]; age: (m: number | null) => string }) {
  const { t } = useT();
  const link = "font-semibold underline underline-offset-2";
  return (
    <section className="grid gap-2 rounded-lg border border-line bg-card p-3" aria-labelledby="opsc-items">
      <h2 id="opsc-items" className="text-base font-bold">
        {t("opsc.items.title")}
      </h2>
      <p className="text-xs text-muted">{t("opsc.items.hint")}</p>
      {items.length === 0 ? (
        <p className="text-sm text-muted">{t("opsc.items.none")}</p>
      ) : (
        TILE_ORDER.map((area) => {
          const rows = items.filter((i) => i.area === area);
          if (!rows.length) return null;
          return (
            <div key={area} className="rounded-lg border border-line p-2">
              <h3 className="mb-1 text-sm font-bold">
                {t(`opsc.tile.${area}` as MessageKey)} <span className="text-xs font-normal text-muted">({rows.length})</span>
              </h3>
              <ul className="grid gap-1 text-sm">
                {rows.map((i, n) => (
                  <li key={`${i.kind}-${i.href}-${n}`} className="grid gap-x-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_auto_auto] sm:items-baseline">
                    <span>
                      <span className="font-semibold">{t(`opsc.k.${i.kind}` as MessageKey)}</span> <span className="text-muted">{i.label}</span>
                    </span>
                    <span className="text-xs">
                      {t("opsc.items.waitsOn")}: {t(`opsc.owner.${i.owner}` as MessageKey)}
                    </span>
                    <span className="text-xs tabular-nums">{age(i.ageMin)}</span>
                    <a className={link} href={i.href}>
                      {t("opsc.items.open")}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          );
        })
      )}
    </section>
  );
}

function Github({ data, age }: { data: OpsCenter; age: (m: number | null) => string }) {
  const { t } = useT();
  const gh = data.github;
  const link = "font-semibold underline underline-offset-2";
  return (
    <section className="grid gap-2 rounded-lg border border-line bg-card p-3" aria-labelledby="ops-gh">
      <h2 id="ops-gh" className="text-base font-bold">
        {t("opsc.gh.title")}
      </h2>
      {!gh.read ? (
        <>
          <p className="text-sm text-muted">{t("opsc.gh.noToken")}</p>
          <p className="flex flex-wrap gap-4 text-sm">
            <a className={link} href={gh.alertsUrl} target="_blank" rel="noreferrer noopener">
              {t("opsc.gh.openAlerts")}
            </a>
            <a className={link} href={gh.todoUrl} target="_blank" rel="noreferrer noopener">
              {t("opsc.gh.openTodo")}
            </a>
          </p>
        </>
      ) : (
        <>
          <h3 className="text-sm font-bold">{t("opsc.gh.alerts")}</h3>
          {gh.alerts.length === 0 ? (
            <p className="text-sm text-muted">{t("opsc.gh.noAlerts")}</p>
          ) : (
            <ul className="grid gap-1 text-sm">
              {gh.alerts.map((a) => (
                <li key={a.number}>
                  <a className={link} href={a.url} target="_blank" rel="noreferrer noopener">
                    #{a.number} {a.title}
                  </a>{" "}
                  <span className="text-xs text-muted">{age(Math.max(0, Math.floor((Date.now() - new Date(a.createdAt).getTime()) / 60000)))}</span>
                </li>
              ))}
            </ul>
          )}
          <h3 className="mt-2 flex flex-wrap items-center gap-2 text-sm font-bold">
            {t("opsc.gh.todo")}
            {gh.ledger ? <span className="rounded-full border border-line px-2 py-0.5 text-xs">{t("opsc.gh.todoOpen", { n: gh.ledger.open })}</span> : null}
          </h3>
          {!gh.ledger ? (
            <p className="text-sm text-muted">{t("opsc.gh.todoNone")}</p>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2">
              {gh.ledger.sections.map((s) => {
                const open = s.items.filter((i) => !i.done);
                return (
                  <div key={s.title} className="rounded-lg border border-line p-2">
                    <p className="mb-1 flex items-center justify-between gap-2 text-sm font-bold">
                      <span>{s.title}</span>
                      <span className="text-xs font-normal text-muted">{t("opsc.gh.sectionOpen", { open: open.length, all: s.items.length })}</span>
                    </p>
                    <ul className="grid gap-0.5 text-sm">
                      {open.map((i) => (
                        <li key={i.text}>☐ {i.text}</li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
          )}
          <p className="text-sm">
            <a className={link} href={gh.todoUrl} target="_blank" rel="noreferrer noopener">
              {t("opsc.gh.openTodo")}
            </a>
          </p>
        </>
      )}
    </section>
  );
}

/**
 * The heaviest database queries from the nightly snapshot (audit PR-4): for the owner only (the server refuses anyone else, and then
 * nothing shows). Loaded once with the screen, not on the 2-minute refresh: it changes once a night.
 */
function SlowQueries() {
  const { t } = useT();
  const [stats, setStats] = useState<QueryStats | null | undefined>(undefined);
  useEffect(() => {
    void getQueryStats().then((res) => setStats(res.ok ? res.data : undefined));
  }, []);
  if (stats === undefined) return null;
  const ms = (v: number) => (v >= 1000 ? `${(v / 1000).toLocaleString("he-IL", { maximumFractionDigits: 1 })} s` : `${v.toLocaleString("he-IL", { maximumFractionDigits: 1 })} ms`);
  return (
    <section className="grid min-w-0 gap-2 rounded-lg border border-line bg-card p-3" aria-labelledby="ops-queries">
      <h2 id="ops-queries" className="text-base font-bold">
        {t("opsc.q.title")}
      </h2>
      {stats === null ? (
        <p className="text-sm text-muted">{t("opsc.q.none")}</p>
      ) : (
        <>
          <p className="text-xs text-muted">
            {t("opsc.q.at", { time: fmtDateTime(stats.at) })}
            {stats.previousAt ? ` · ${t("opsc.q.vs", { time: fmtDateTime(stats.previousAt) })}` : ""}
          </p>
          <div className="min-w-0 overflow-x-auto">
            <table className="w-full text-right text-sm">
              <thead className="text-xs text-muted">
                <tr>
                  <th className="p-1 font-semibold">{t("opsc.q.total")}</th>
                  <th className="p-1 font-semibold">{t("opsc.q.calls")}</th>
                  <th className="p-1 font-semibold">{t("opsc.q.mean")}</th>
                  <th className="p-1 font-semibold">{t("opsc.q.change")}</th>
                  <th className="p-1 font-semibold">{t("opsc.q.query")}</th>
                </tr>
              </thead>
              <tbody>
                {stats.rows.map((r) => (
                  <tr key={r.queryid} className="border-t border-line align-top">
                    <td className="whitespace-nowrap p-1 font-semibold tabular-nums">{ms(r.totalMs)}</td>
                    <td className="whitespace-nowrap p-1 tabular-nums">{r.calls.toLocaleString("he-IL")}</td>
                    <td className="whitespace-nowrap p-1 tabular-nums">{ms(r.meanMs)}</td>
                    <td className={`whitespace-nowrap p-1 tabular-nums ${r.changePct !== null && r.changePct >= 50 ? "font-bold text-late-ink" : ""}`}>
                      {r.changePct === null ? "—" : `${r.changePct > 0 ? "+" : ""}${r.changePct}%`}
                    </td>
                    <td className="p-1">
                      <code dir="ltr" className="line-clamp-2 break-all text-left text-xs">
                        {r.query}
                      </code>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
