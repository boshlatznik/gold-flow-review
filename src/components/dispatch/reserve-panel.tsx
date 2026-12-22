/**
 * LOGIX שלב 1, "שריון" בסידור משלוחים (מתג logix.report, כבוי כברירת מחדל). קריאה בלבד: כל שיבוץ פקע בלוח ממוין
 * (מפורשת / משתמעת / לא משובצת / ישנה / סותרת / כוונה), כפילויות, תעודות ביותר מיום אחד, מצב לכל משטח, והשוואה יומית
 * מול טבלת השריון. כפילות לא נפתרת לבד — אדם כותב מה הוחלט, וזה לא משנה שום שיבוץ.
 */
import { useCallback, useEffect, useState } from "react";
import { BarButton } from "@/components/mes-ui";
import { QaPanel } from "@/components/dispatch/qa-panel";
import { decideDuplicate, reserveCompareView, reserveReportView, type ReserveCompare, type ReserveReport } from "@/lib/mes/api";
import { fmtDate, fmtDateTime } from "@/lib/mes/rules/dates";
import { useT } from "@/lib/i18n";

const CARD = "rounded-2xl border border-line bg-card p-4";
const TONE: Record<string, string> = { conflicting: "bg-late text-late-ink", stale: "bg-soft text-muted", intent: "bg-paper text-muted" };

export function ReservePanel() {
  const { t } = useT();
  const [report, setReport] = useState<ReserveReport | null>(null);
  const [cmp, setCmp] = useState<ReserveCompare | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [text, setText] = useState<Record<string, string>>({});
  const load = useCallback(async () => {
    setError("");
    const r = await reserveReportView();
    if (r.ok) setReport(r.data);
    else setError(r.error);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  const compare = async () => {
    setBusy("cmp");
    const r = await reserveCompareView();
    setBusy("");
    if (r.ok) setCmp(r.data);
    else setError(r.error);
  };
  const decide = async (id: string) => {
    setBusy(id);
    const r = await decideDuplicate({ data: { id, decision: text[id] ?? "" } });
    setBusy("");
    if (!r.ok) return setError(r.error);
    await load();
  };

  return (
    <div className="grid gap-3">
      <p className="text-sm text-muted">
        {t("lx.res.hint")} {report ? (report.shadowOn ? t("lx.res.shadowOn") : t("lx.res.shadowOff")) : ""}
      </p>
      {error ? <p className="font-semibold text-late-ink" role="alert">{error}</p> : null}
      {!report && !error ? <p className="text-sm text-muted">{t("lx.loading")}</p> : null}
      {/* אישור QA: מופיע רק כשיש QA במפעל (ניהול → משאית) */}
      <QaPanel enabled={Boolean(report?.qa)} />
      {report ? (
        <>
          {/* DISPATCH-V2: שמור לסידור — כמות של פקע למשאית ביום, בלי מספר משטח; הסריקה בהעמסה צורכת */}
          <section className={CARD} aria-label={t("lx.res.holdsTitle", { n: report.holds.length })}>
            <h3 className="mb-1 font-bold text-title">{t("lx.res.holdsTitle", { n: report.holds.length })}</h3>
            <p className="mb-2 text-sm text-muted">{t("lx.res.holdsHint")}</p>
            {report.holds.length ? (
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-start text-xs text-muted">
                    <th className="p-1 text-start">{t("lx.res.holdJob")}</th>
                    <th className="p-1 text-start">{t("lx.res.holdTruck")}</th>
                    <th className="p-1 text-start">{t("lx.res.holdReserved")}</th>
                    <th className="p-1 text-start">{t("lx.res.holdScanned")}</th>
                    <th className="p-1 text-start">{t("lx.res.holdLeft")}</th>
                  </tr>
                </thead>
                <tbody>
                  {report.holds.map((h) => (
                    <tr key={`${h.orderId}:${h.part}`} className="border-t border-line">
                      <td className="p-1"><span dir="ltr">{h.jobNo}</span>{h.part > 1 ? ` (${h.part})` : ""} · {h.customer}</td>
                      <td className="p-1">{h.truck} · {h.day}</td>
                      <td className="p-1 tabular-nums">{h.reserved} {h.unit === "qty" ? t("lx.res.holdUnits") : t("lx.res.holdPallets")}</td>
                      <td className="p-1 tabular-nums">{h.scanned}</td>
                      <td className="p-1 font-bold tabular-nums">{h.left}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </section>
          <section className={CARD} aria-label={t("lx.res.sortAria")}>
            <h3 className="mb-2 font-bold text-title">{t("lx.res.rowsTitle", { n: report.rows.length })}</h3>
            <div className="flex flex-wrap gap-2 text-sm">
              {report.counts.map((c) => (
                <span key={c.cls} className={`rounded-full px-3 py-1 ${TONE[c.cls] ?? "bg-soft"}`}>
                  {c.label}: <b className="tabular-nums">{c.n}</b>
                </span>
              ))}
            </div>
            {report.states.length ? (
              <p className="mt-2 text-sm">
                {t("lx.res.palletStates")} {report.states.map((s) => `${s.label} ${s.n.toLocaleString("he-IL")}`).join(" · ")}
              </p>
            ) : null}
            {report.rows.length ? (
              <div className="mt-3 overflow-x-auto">
                <table className="w-full min-w-[640px] text-sm">
                  <thead className="text-start text-muted">
                    <tr>
                      <th className="p-2 text-start">{t("lx.res.colWo")}</th>
                      <th className="p-2 text-start">{t("lx.res.colPart")}</th>
                      <th className="p-2 text-start">{t("lx.res.colDayTruck")}</th>
                      <th className="p-2 text-start">{t("lx.res.colKind")}</th>
                      <th className="p-2 text-start">{t("lx.res.colPallets")}</th>
                      <th className="p-2 text-start">{t("lx.res.colWhy")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-line">
                    {report.rows.map((r) => (
                      <tr key={`${r.orderId}:${r.part}`}>
                        <td className="p-2">
                          <b>{r.jobNo}</b> <span className="text-muted">{r.customer}</span>
                        </td>
                        <td className="p-2 tabular-nums">{r.part}</td>
                        <td className="p-2">{fmtDate(r.day)} · {r.truck || t("lx.res.noTruck")}</td>
                        <td className="p-2">
                          <span className={`rounded-full px-2 py-0.5 text-xs ${TONE[r.cls] ?? "bg-soft"}`}>{r.label}</span>
                        </td>
                        <td className="p-2 tabular-nums">{r.palletNos.join(", ") || "—"}</td>
                        <td className="p-2 text-xs text-muted">{r.reasons.join(" · ")}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : null}
          </section>

          <section className={CARD} aria-label={t("lx.res.dupAria")}>
            <h3 className="mb-2 font-bold text-title">{t("lx.res.dupTitle", { n: report.duplicates.length })}</h3>
            {report.duplicates.length ? (
              <ul className="grid gap-1 text-sm">
                {report.duplicates.map((d) => (
                  <li key={d.woId}>
                    {t("lx.res.dupRow", { wo: d.woNo || d.woId, no: d.jobNo, parts: d.claims.map((c) => t("lx.res.part", { n: c.part })).join(t("lx.res.andAlso")) })}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">{t("lx.res.none")}</p>
            )}
            <h3 className="mb-2 mt-4 font-bold text-title">{t("lx.res.noteDaysTitle", { n: report.noteDays.length })}</h3>
            {report.noteDays.length ? (
              <ul className="grid gap-1 text-sm">
                {report.noteDays.map((n) => (
                  <li key={n.deliveryId}>
                    <b>{n.docNo}</b> · {n.customer}: {n.assignments.map((a) => `${fmtDate(a.day)} ${a.truck}`).join(" · ")}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">{t("lx.res.none")}</p>
            )}
          </section>

          <section className={CARD} aria-label={t("lx.res.queueAria")}>
            <h3 className="mb-2 font-bold text-title">{t("lx.res.queueTitle", { n: report.reviews.length })}</h3>
            {report.reviews.length ? (
              <ul className="grid gap-3 text-sm">
                {report.reviews.map((r) => (
                  <li key={r.id} className="grid gap-2">
                    <span>
                      <b>{r.woNo || r.subjectId}</b> · {r.held} · <span className="text-muted">{fmtDateTime(r.createdAt)}</span>
                    </span>
                    <span className="flex flex-wrap items-center gap-2">
                      <input
                        className="h-11 min-w-0 flex-1 rounded-lg border border-line bg-card px-2"
                        placeholder={t("lx.res.decisionPlaceholder")}
                        value={text[r.id] ?? ""}
                        onChange={(e) => setText({ ...text, [r.id]: e.target.value })}
                      />
                      <BarButton tone="action" disabled={busy === r.id} onClick={() => void decide(r.id)}>
                        {t("lx.res.saveDecision")}
                      </BarButton>
                    </span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-sm text-muted">{t("lx.res.queueEmpty")}</p>
            )}
          </section>

          <section className={CARD} aria-label={t("lx.res.compareAria")}>
            <div className="flex flex-wrap items-center gap-3">
              <h3 className="font-bold text-title">{t("lx.res.compareTitle")}</h3>
              <BarButton tone="ghost" disabled={busy === "cmp"} onClick={() => void compare()}>
                {t("lx.res.compareNow")}
              </BarButton>
            </div>
            {cmp ? (
              <div className="mt-2 grid gap-1 text-sm">
                <p>
                  {t("lx.res.inOld")} <b className="tabular-nums">{cmp.oldCount}</b> · {t("lx.res.inNew")} <b className="tabular-nums">{cmp.newCount}</b> · {t("lx.res.same")} <b className="tabular-nums">{cmp.same}</b> · {t("lx.res.diffs")}{" "}
                  <b className="tabular-nums">{cmp.diffs.length + cmp.more}</b>
                  {!cmp.shadowOn ? t("lx.res.shadowOffNote") : ""}
                </p>
                {cmp.diffs.slice(0, 50).map((d) => (
                  <p key={d.woId} className="text-xs">
                    {d.woId}: {d.why}
                  </p>
                ))}
              </div>
            ) : null}
          </section>
        </>
      ) : null}
    </div>
  );
}
