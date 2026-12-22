import { createFileRoute, Link } from "@tanstack/react-router";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { BarButton, Note, Shell } from "@/components/mes-ui";
import { heNum } from "@/lib/mes/catalog";
import { loadControl, setStationTarget, type ControlBoard, type ControlRange, type JobLine } from "@/lib/mes/control-api";
import { hoursText } from "@/lib/mes/rules/control";

export const Route = createFileRoute("/_app/chart")({
  component: ControlPage,
});

const RANGE_LABEL: Record<ControlRange, string> = { today: "היום", "7": "7 ימים", "30": "30 יום" };
const NONE = "אין רישום";

const h = (v: number | null) => (v === null ? NONE : hoursText(v));

/** מספר שנפתח בשאילתה עם אותו סינון */
function Num({ value, search, className = "" }: { value: ReactNode; search: Record<string, string>; className?: string }) {
  return (
    <Link to="/lookup" search={search as never} className={`font-semibold tabular-nums text-action-ink underline-offset-2 hover:underline ${className}`}>
      {value}
    </Link>
  );
}

function Block({ title, hint, children }: { title: string; hint: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2 rounded-xl border border-line bg-card p-3">
      <div>
        <h2 className="font-bold">{title}</h2>
        <p className="text-xs text-muted">{hint}</p>
      </div>
      {children}
    </section>
  );
}

function ControlPage() {
  const [range, setRange] = useState<ControlRange>("today");
  const [board, setBoard] = useState<ControlBoard | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState<{ centerId: string; value: string } | null>(null);

  const load = useCallback(async (r: ControlRange) => {
    const res = await loadControl({ data: r });
    if (!res.ok) setError(res.error);
    else {
      setError("");
      setBoard(res.data);
    }
  }, []);

  useEffect(() => {
    void load(range);
  }, [load, range]);

  async function saveTarget() {
    if (!editing) return;
    const res = await setStationTarget({ data: { centerId: editing.centerId, hours: editing.value.trim() === "" ? null : Number(editing.value) } });
    if (!res.ok) setError(res.error);
    else {
      setEditing(null);
      await load(range);
    }
  }

  const b = board;
  const maxNow = Math.max(1, ...(b?.flow.map((f) => f.now) ?? [1]));
  return (
    <Shell
      title="לוח בקרה"
      backTo="/floor"
      hint="מה שנרשם בפקעות בלבד: תנועות, זמני תחנה, פחת, תעודות ושינויי תאריך. בלי חיבור למכונה, בלי OEE ובלי מהירות. היעד הוא יעד ידני, ובלעדיו החציון של 90 יום (יעד זמני). משמרת לא נרשמת במערכת — אין סינון לפיה."
      actions={
        <div className="grid grid-cols-3 gap-2">
          {(["today", "7", "30"] as ControlRange[]).map((r) => (
            <BarButton key={r} tone={r === range ? "deep" : "ghost"} onClick={() => setRange(r)}>
              {RANGE_LABEL[r]}
            </BarButton>
          ))}
        </div>
      }
    >
      <div className="flex flex-1 flex-col gap-3 p-3">
        <Note text={error} />
        {!b && !error ? <p className="text-sm text-muted">טוען…</p> : null}
        {b ? (
          <>
            {/* פס עליון: מול אתמול */}
            <section className="grid grid-cols-2 gap-2 lg:grid-cols-4">
              {(
                [
                  ["late", "באיחור", { status: "released" }, "/brief"],
                  ["risk", "בסיכון", { status: "released" }, "/brief"],
                  ["shipped", "יצאו היום", { status: "done" }, ""],
                  ["waiting", "ממתינות למשלוח", { station: "ship", status: "released" }, ""],
                ] as const
              ).map(([key, label, search, to]) => {
                const v = b.top[key];
                const diff = v.now !== null && v.yesterday !== null ? v.now - v.yesterday : null;
                return (
                  <div key={key} className="rounded-xl border border-line bg-card p-3">
                    <p className="text-sm text-muted">{label}</p>
                    <p className="text-2xl font-bold">
                      {to ? (
                        <Link to={to} className="tabular-nums text-action-ink hover:underline">
                          {heNum(v.now ?? 0)}
                        </Link>
                      ) : (
                        <Num value={heNum(v.now ?? 0)} search={search} />
                      )}
                    </p>
                    <p className="text-xs text-muted">
                      אתמול: {v.yesterday === null ? NONE : heNum(v.yesterday)}
                      {diff ? ` (${diff > 0 ? "+" : ""}${heNum(diff)})` : ""}
                    </p>
                  </div>
                );
              })}
            </section>
            {b.alerts.length ? (
              <section className="rounded-xl border border-risk-ink/40 bg-risk p-2 text-sm text-risk-ink">
                <p className="font-semibold">חריגה מהיעד היום ({heNum(b.alerts.length)})</p>
                <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-0.5">
                  {b.alerts.slice(0, 6).map((a) => (
                    <li key={`${a.woId}-${a.centerId}`}>
                      <Link to="/lookup" search={{ q: a.woNo }} className="font-semibold underline">
                        {a.woNo}
                      </Link>{" "}
                      · {a.name} · שהייה {hoursText(a.actual)} מול {hoursText(a.target)}
                      {a.temporary ? " (יעד זמני)" : ""} · +{hoursText(a.actual - a.target)}
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}

            <div className="grid gap-3 xl:grid-cols-2">
              {/* 1. זרימה */}
              <Block title="1. זרימה" hint={`כמה עכשיו, כמה נכנסו (${RANGE_LABEL[range]}), שהייה חציונית מול 30 יום ומול 30 הקודמים. לחיצה על מספר פותחת את הפקעות.`}>
                <table className="w-full text-right text-xs">
                  <thead>
                    <tr>
                      <th className="px-1 py-1">תחנה</th>
                      <th className="px-1 py-1">עכשיו</th>
                      <th className="px-1 py-1">נכנסו</th>
                      <th className="px-1 py-1">שהייה</th>
                      <th className="px-1 py-1">30 יום / קודמים</th>
                      <th className="px-1 py-1">יעד</th>
                    </tr>
                  </thead>
                  <tbody>
                    {b.flow.map((f) => (
                      <tr key={f.centerId} className="border-t border-line">
                        <td className="px-1 py-1 font-semibold">{f.name}</td>
                        <td className="px-1 py-1">
                          <div className="flex items-center gap-1">
                            <Num value={heNum(f.now)} search={{ station: f.centerId, status: "released" }} />
                            <span className="h-2 rounded bg-action/70" style={{ width: `${(f.now / maxNow) * 56}px` }} aria-hidden />
                          </div>
                        </td>
                        <td className="px-1 py-1 tabular-nums">{heNum(f.entered)}</td>
                        <td className={`px-1 py-1 ${f.over.length ? "font-semibold text-risk-ink" : ""}`}>
                          {h(f.dwell)}
                          {f.over.length ? <span className="block">{heNum(f.over.length)} מעל היעד</span> : null}
                        </td>
                        <td className="px-1 py-1 text-muted">
                          {h(f.dwell30)} / {h(f.dwellPrev30)}
                        </td>
                        <td className="px-1 py-1">
                          {editing?.centerId === f.centerId ? (
                            <span className="flex items-center gap-1">
                              <input
                                autoFocus
                                inputMode="decimal"
                                value={editing.value}
                                onChange={(e) => setEditing({ ...editing, value: e.target.value })}
                                onKeyDown={(e) => e.key === "Enter" && void saveTarget()}
                                className="h-7 w-14 rounded border border-line px-1"
                                aria-label="יעד בשעות"
                              />
                              <button type="button" className="text-action-ink" onClick={() => void saveTarget()}>
                                שמור
                              </button>
                            </span>
                          ) : (
                            <button type="button" className="text-right hover:underline" onClick={() => setEditing({ centerId: f.centerId, value: f.temporary ? "" : String(f.target ?? "") })}>
                              {f.target === null ? NONE : hoursText(f.target)}
                              {f.temporary && f.target !== null ? <span className="block text-muted">יעד זמני</span> : null}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Block>

              {/* 2. הפסד זמן */}
              <Block title="2. הפסד זמן" hint="לכל תחנה, בשלבים שיצאו בטווח: ריצה, הכנה, המתנה לפני כניסה, וחזרה אחורה (ביטולים ומעבר שני) — בנפרד מהשהייה.">
                {b.loss.length === 0 ? (
                  <p className="text-sm text-muted">{NONE} בטווח.</p>
                ) : (
                  <ul className="grid gap-1.5 text-xs">
                    {b.loss.map((l) => {
                      const total = Math.max(0.01, l.runH + l.setupH + l.waitH + l.backH);
                      const seg = (v: number, cls: string, label: string) =>
                        v > 0 ? <span className={`h-full ${cls}`} style={{ width: `${(v / total) * 100}%` }} title={`${label}: ${hoursText(v)}`} /> : null;
                      return (
                        <li key={l.centerId}>
                          <div className="flex justify-between">
                            <span className="font-semibold">{l.name}</span>
                            <span className="text-muted">
                              ריצה {hoursText(l.runH)} · הכנה {hoursText(l.setupH)} · המתנה {hoursText(l.waitH)} ·{" "}
                              <span className={l.backH ? "font-semibold text-late-ink" : ""}>
                                חזרה {l.backCount ? `${hoursText(l.backH)} (${heNum(l.backCount)})` : NONE}
                              </span>
                            </span>
                          </div>
                          <div className="mt-0.5 flex h-2.5 overflow-hidden rounded bg-paper">
                            {seg(l.runH, "bg-run-ink", "ריצה")}
                            {seg(l.setupH, "bg-setup", "הכנה")}
                            {seg(l.waitH, "bg-muted/40", "המתנה")}
                            {seg(l.backH, "bg-late-ink", "חזרה אחורה")}
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
                <p className="text-[11px] text-muted">ירוק ריצה · צהוב הכנה · אפור המתנה · אדום חזרה אחורה</p>
              </Block>

              {/* 3. עבודות חריגות */}
              <Block title="3. עבודות חריגות" hint="הכי הרבה פחת רשום, וההכנה הארוכה ביותר (משחרור עד יציאה מהתחנה הראשונה) מול החציון של אותה משפחה.">
                <div className="grid gap-3 sm:grid-cols-2">
                  <JobList title="פחת רשום" rows={b.scrap} unit="יח׳" />
                  <JobList title="הכנה ארוכה" rows={b.setup} unit="ש׳" hours />
                </div>
                <div className="grid gap-1 rounded-lg bg-paper p-2 text-xs">
                  <p>
                    פחת הדפסה: <b>{b.scrapSplit.print === null ? NONE : heNum(b.scrapSplit.print)}</b> · פחת גימור:{" "}
                    <b>{b.scrapSplit.finishing === null ? NONE : heNum(b.scrapSplit.finishing)}</b>
                    <span className="text-muted">
                      {" "}
                      ({b.scrapSplit.byStation.map((s) => `${s.name} ${s.scrap === null ? NONE : heNum(s.scrap)}`).join(" · ")})
                    </span>
                  </p>
                  <p>
                    סטיית מסלול ({heNum(b.overrun.jobs)} עבודות שהסתיימו): כל המסלול {b.overrun.totalH === null ? NONE : `${b.overrun.totalH > 0 ? "+" : ""}${hoursText(Math.abs(b.overrun.totalH))}`} מול החציון, מתוכם
                    לפני יציאה מהתחנה הראשונה {b.overrun.beforeFirstH === null ? NONE : `${b.overrun.beforeFirstH > 0 ? "+" : ""}${hoursText(Math.abs(b.overrun.beforeFirstH))}`}
                  </p>
                </div>
              </Block>

              {/* 4. מוכנות למשמרת הבאה */}
              <Block title="4. מוכנות למשמרת הבאה" hint="פקעות שעולות עכשיו להדפסה, פויל, UV או שטאנץ. ירוק = יש, צהוב = חסר. רק שדות שקיימים במערכת; אין שדה אישור לקוח. הסדר הוא הצעה ידנית — התור לא משתנה.">
                <div className="grid gap-2 sm:grid-cols-2">
                  {b.ready.map((st) => (
                    <div key={st.centerId} className="rounded-lg border border-line p-2 text-xs">
                      <p className="font-semibold">
                        {st.name} · <Num value={heNum(st.rows.length)} search={{ station: st.centerId }} />
                      </p>
                      {st.rows.length === 0 ? <p className="text-muted">אין פקעות שממתינות לעלות.</p> : null}
                      <ul className="mt-1 grid gap-0.5">
                        {st.rows.map((r) => (
                          <li key={r.woId} className="flex flex-wrap items-center gap-1">
                            <Link to="/lookup" search={{ q: r.woNo }} className="font-semibold text-action-ink hover:underline">
                              {r.woNo}
                            </Link>
                            {r.checks.map((c) => (
                              <span
                                key={c.key}
                                title={c.note}
                                className={`rounded px-1 ${c.ok ? "bg-run text-run-ink" : "bg-setup text-ink"}`}
                              >
                                {c.ok ? "✓" : "!"} {c.label}
                              </span>
                            ))}
                          </li>
                        ))}
                      </ul>
                      {st.groups.length ? (
                        <div className="mt-1 border-t border-line pt-1 text-muted">
                          הצעת סדר (קיבוץ להחלפה אחת):
                          {st.groups.map((g) => (
                            <p key={g.key}>
                              <b className="text-ink">{g.key}</b>: {g.woNos.join(", ")}
                            </p>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              </Block>
            </div>

            <div className="grid gap-3 lg:grid-cols-3">
              <Block title="אספקה, 30 יום" hint="שורות בתעודות משלוח שיצאו עד הנדרש. סיבות הזזה — 'אחר' בלי טקסט לא נספר.">
                <p className="text-2xl font-bold">{b.delivery.onTime === null ? NONE : `${heNum(b.delivery.onTime)}%`}</p>
                <p className="text-xs text-muted">{heNum(b.delivery.lines)} שורות משלוח</p>
                <ul className="text-xs">
                  {b.delivery.byCustomer.map((c) => (
                    <li key={c.customer}>
                      <Num value={c.customer} search={{ customer: c.customer }} className="font-normal" /> · {heNum(c.onTime)}% מ־{heNum(c.lines)}
                    </li>
                  ))}
                </ul>
                <p className="mt-1 text-xs font-semibold">סיבות הזזה</p>
                {b.delivery.reasons.length ? (
                  <ul className="text-xs">
                    {b.delivery.reasons.map((r) => (
                      <li key={r.reason}>
                        {r.reason} · {heNum(r.count)}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-muted">{NONE}</p>
                )}
              </Block>
              <Block title="אנשים" hint="לא דירוג. מי שרשם תנועה: כמה סגר וזמן חציוני. מנהל: כמה תאריכים הזיז ומה קרה אחר כך.">
                <ul className="text-xs">
                  {b.people.operators.length ? (
                    b.people.operators.map((o) => (
                      <li key={o.name}>
                        {o.name} · סגר {heNum(o.steps)} · חציון {h(o.medianH)}
                      </li>
                    ))
                  ) : (
                    <li className="text-muted">{NONE} בטווח</li>
                  )}
                </ul>
                <p className="mt-1 text-xs font-semibold">שינויי תאריך</p>
                <ul className="text-xs">
                  {b.people.managers.length ? (
                    b.people.managers.map((m) => (
                      <li key={m.name}>
                        {m.name} · {heNum(m.moves)} הזזות · חציון {m.medianDays === null ? NONE : `${m.medianDays} ימים`} · אחר כך{" "}
                        {m.afterChange === null ? "עוד לא הסתיים" : m.afterChange > 0 ? `סיים ${m.afterChange} ימים אחרי` : "עמד בתאריך"}
                      </li>
                    ))
                  ) : (
                    <li className="text-muted">{NONE} בטווח</li>
                  )}
                </ul>
              </Block>
              <Block title="למידה" hint="כל לילה נשמרים ההערכה לאספקה, מה שיצא, והשהייה בכל תחנה. כאן: הסטייה החציונית של 30 יום מול 30 הקודמים.">
                <p className="text-sm">
                  דיוק הערכת אספקה: <b>{b.learning.delivery30 === null ? "עוד אין מספיק נתונים" : `±${b.learning.delivery30} ימים`}</b>
                  <span className="text-xs text-muted"> ({heNum(b.learning.samples)})</span>
                </p>
                <p className="text-sm">
                  30 הקודמים: <b>{b.learning.deliveryPrev30 === null ? NONE : `±${b.learning.deliveryPrev30} ימים`}</b>
                  <span className="text-xs text-muted"> ({heNum(b.learning.samplesPrev)})</span>
                </p>
                <p className="text-xs text-muted">שהייה לפי תחנה, 30 יום מול הקודמים — בטבלת הזרימה. זמן הכנה נרשם בנפרד מריצה (שלב ההכנה בדיווח).</p>
              </Block>
            </div>
          </>
        ) : null}
      </div>
    </Shell>
  );
}

function JobList({ title, rows, unit, hours }: { title: string; rows: JobLine[] | null; unit: string; hours?: boolean }) {
  return (
    <div>
      <p className="text-sm font-semibold">{title}</p>
      {rows === null ? (
        <p className="text-xs text-muted">{NONE}: לא נרשם פחת בטווח.</p>
      ) : rows.length === 0 ? (
        <p className="text-xs text-muted">{NONE} בטווח.</p>
      ) : (
        <ol className="grid gap-0.5 text-xs">
          {rows.map((r) => (
            <li key={r.woId}>
              <Link to="/lookup" search={{ q: r.woNo }} className="font-semibold text-action-ink hover:underline">
                {r.woNo}
              </Link>{" "}
              · {r.customer} · {hours ? hoursText(r.value) : `${heNum(r.value)} ${unit}`} <span className="text-muted">· {r.note}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
