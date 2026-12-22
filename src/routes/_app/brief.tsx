import { createFileRoute, Link } from "@tanstack/react-router";
import { CalendarClock, ChevronDown, ChevronLeft, Search } from "lucide-react";
import { Fragment, useCallback, useEffect, useMemo, useState } from "react";
import { DueDateDialog, DueText } from "@/components/due-date-dialog";
import { dueLabel } from "@/lib/mes/rules/due-waiting";
import { BarButton, Note, Shell } from "@/components/mes-ui";
import { centerName, heDate, heNum } from "@/lib/mes/catalog";
import { loadRisk, sendRiskUpdate, setProductKind, type RiskBoard, type RiskRow } from "@/lib/mes/risk-api";
import { mailRows, STUCK_DAYS, type CauseKind, type RiskLevel } from "@/lib/mes/rules/delivery-risk";

export const Route = createFileRoute("/_app/brief")({
  component: RiskPage,
});

const LEVEL: Record<RiskLevel, { label: string; dot: string }> = {
  late: { label: "באיחור", dot: "bg-late-ink" },
  risk: { label: "בסיכון", dot: "bg-risk-ink" },
  ok: { label: "בזמן", dot: "bg-run-ink" },
  unknown: { label: "מעט היסטוריה", dot: "bg-muted/40 ring-1 ring-muted" },
};

/** צבע הסיבה: תקועה / אין דיווח — אדום; נפתחה מאוחר / לא שוחררה — אפור (לא נוצר ברצפה); מתקדמת — ירוק */
const CAUSE_TONE: Record<CauseKind, string> = {
  stuck: "bg-late text-late-ink",
  no_reports: "bg-late text-late-ink",
  opened_late: "bg-wait text-ink",
  draft: "bg-wait text-ink",
  overrun: "bg-risk text-risk-ink",
  slip: "bg-risk text-risk-ink",
  moving: "bg-run text-run-ink",
  "": "",
};

type Filter = "all" | "stuck" | "opened_late" | "last" | "no_reports";
type Sort = "worst" | "late" | "stuck" | "due";

const days = (n: number) => (Number.isInteger(n) ? heNum(n) : n.toLocaleString("he-IL", { maximumFractionDigits: 1 }));

function matches(row: RiskRow, filter: Filter, stuckOver: number): boolean {
  if (filter === "stuck") return row.status === "released" && row.stuckDays >= stuckOver;
  if (filter === "opened_late") return row.openedAfterDue;
  if (filter === "last") return row.atLastStation;
  if (filter === "no_reports") return row.status === "released" && !row.reported;
  return true;
}

function sortRows(rows: RiskRow[], sort: Sort): RiskRow[] {
  if (sort === "worst") return rows;
  const by: Record<Exclude<Sort, "worst">, (a: RiskRow, b: RiskRow) => number> = {
    late: (a, b) => b.daysLate - a.daysLate,
    stuck: (a, b) => b.stuckDays - a.stuckDays,
    due: (a, b) => (a.due || "9").localeCompare(b.due || "9"),
  };
  return [...rows].sort((a, b) => by[sort](a, b) || (a.due || "9").localeCompare(b.due || "9"));
}

function RiskPage() {
  const [board, setBoard] = useState<RiskBoard | null>(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [slip, setSlip] = useState<RiskRow | null>(null);
  /** גם מה שלא בסיכון של היום: ממתינות למשלוח וישנות מהמערכת הישנה */
  const [showHidden, setShowHidden] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [stuckOver, setStuckOver] = useState(STUCK_DAYS);
  const [sort, setSort] = useState<Sort>("worst");

  const load = useCallback(async () => {
    const res = await loadRisk();
    if (!res.ok) setError(res.error);
    else {
      setError("");
      setBoard(res.data);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const pool = useMemo(() => (board ? (showHidden ? [...board.rows, ...board.hidden.ship, ...board.hidden.stale] : board.rows) : []), [board, showHidden]);
  const shown = useMemo(() => sortRows(pool.filter((r) => matches(r, filter, stuckOver)), sort), [pool, filter, stuckOver, sort]);
  const count = (f: Filter) => pool.filter((r) => matches(r, f, stuckOver)).length;
  // המייל: מה שמוצג אם יש סינון, אחרת רק התקועות (אותו כלל כמו בשרת)
  const mailIds = filter === "all" ? undefined : shown.map((r) => r.woId);
  const mailCount = filter === "all" ? mailRows(board?.rows ?? []).length : shown.length;

  async function send() {
    setBusy(true);
    setError("");
    const res = await sendRiskUpdate({ data: { woIds: mailIds } });
    setBusy(false);
    if (!res.ok) setError(res.error);
    else setInfo(`העדכון נשלח אל ${res.data.to} · ${heNum(res.data.count)} שורות`);
  }

  async function fixKind(row: RiskRow) {
    if (!row.suggestKind) return;
    setBusy(true);
    const res = await setProductKind({ data: { woId: row.woId, kind: row.suggestKind.kind } });
    setBusy(false);
    if (!res.ok) setError(res.error);
    else {
      setInfo(`סוג מוצר "${res.data.kind}" נקבע לפקע ${row.woNo}`);
      void load();
    }
  }

  const FILTERS: { id: Filter; label: string }[] = [
    { id: "all", label: "הכל" },
    { id: "stuck", label: `תקועות ${heNum(stuckOver)}+ ימים` },
    { id: "no_reports", label: "אין דיווח בתחנות" },
    { id: "opened_late", label: "נפתחו אחרי האספקה" },
    { id: "last", label: "בתחנה אחרונה" },
  ];

  const acc = board?.accuracy;
  return (
    <Shell
      title="סיכון אספקה"
      backTo="/floor"
      hint="איחור (ימים אחרי האספקה) בנפרד מתקיעה (ימים בתחנה בלי תנועה). ההערכה נלמדת מההיסטוריה; שינוי תאריך רק באישור מנהל."
      actions={
        <BarButton disabled={busy || !board || mailCount === 0} onClick={() => void send()}>
          {filter === "all" ? `שליחת עדכון יומי · ${heNum(mailCount)} תקועות` : `שליחת המסונן · ${heNum(mailCount)}`}
        </BarButton>
      }
    >
      <div className="flex flex-1 flex-col gap-3 p-3">
        <Note text={error || info} />
        {!board && !error ? <p className="text-sm text-muted">מחשב…</p> : null}
        {board ? (
          <>
            <section className="grid grid-cols-2 gap-2 sm:grid-cols-5" aria-label="סיכום">
              {(["late", "risk", "ok", "unknown"] as RiskLevel[]).map((level) => (
                <div key={level} className="rounded-xl border border-line bg-card p-3">
                  <p className="flex items-center gap-1.5 text-sm text-muted">
                    <span className={`inline-block size-2.5 rounded-full ${LEVEL[level].dot}`} />
                    {LEVEL[level].label}
                  </p>
                  <p className="text-2xl font-bold tabular-nums">{heNum(board.counts[level])}</p>
                </div>
              ))}
              <div className="col-span-2 rounded-xl border border-line bg-card p-3 sm:col-span-1">
                <p className="text-sm text-muted">דיוק ההערכה, 30 יום</p>
                <p className="text-lg font-bold">
                  {acc?.days !== null && acc?.days !== undefined ? `החציון ±${days(acc.days)} ימים` : "עוד אין מספיק נתונים"}
                </p>
                <p className="text-xs text-muted">{heNum(acc?.sample ?? 0)} פקעות שהסתיימו</p>
              </div>
            </section>
            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="סינון">
              {FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  aria-pressed={filter === f.id}
                  onClick={() => setFilter(f.id)}
                  className={`inline-flex h-8 items-center gap-1.5 rounded-full border px-3 text-[13px] font-medium ${
                    filter === f.id ? "border-header bg-header text-card" : "border-line bg-card text-ink hover:bg-paper"
                  }`}
                >
                  {f.label}
                  <span className={`tabular-nums ${filter === f.id ? "text-card/70" : "text-muted"}`}>{heNum(count(f.id))}</span>
                </button>
              ))}
              {filter === "stuck" ? (
                <label className="inline-flex items-center gap-1 text-[13px] text-muted">
                  מעל
                  <select aria-label="ימים בלי תנועה" value={stuckOver} onChange={(e) => setStuckOver(Number(e.target.value))} className="h-8 rounded-lg border border-line bg-card px-1.5 text-ink">
                    {[3, 5, 10].map((n) => (
                      <option key={n} value={n}>
                        {heNum(n)} ימים
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
              <label className="ms-auto inline-flex items-center gap-1 text-[13px] text-muted">
                מיון
                <select aria-label="מיון" value={sort} onChange={(e) => setSort(e.target.value as Sort)} className="h-8 rounded-lg border border-line bg-card px-1.5 text-ink">
                  <option value="worst">הגרוע למעלה</option>
                  <option value="late">הכי הרבה ימים אחרי האספקה</option>
                  <option value="stuck">הכי הרבה ימים בלי תנועה</option>
                  <option value="due">אספקה קרובה</option>
                </select>
              </label>
            </div>
            {board.hidden.ship.length || board.hidden.stale.length ? (
              <p className="flex flex-wrap items-center gap-x-2 text-sm text-muted">
                <span>
                  לא מוצגות:{" "}
                  {[
                    board.hidden.ship.length ? `${heNum(board.hidden.ship.length)} ממתינות למשלוח (הייצור הסתיים)` : "",
                    board.hidden.stale.length ? `${heNum(board.hidden.stale.length)} ישנות מהמערכת הישנה (תאריך האספקה עבר לפני יותר מחודשיים)` : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                <button type="button" className="font-semibold text-action-ink" onClick={() => setShowHidden((cur) => !cur)}>
                  {showHidden ? "הסתר" : "הצג"}
                </button>
              </p>
            ) : null}
            {shown.length === 0 ? <p className="text-sm text-muted">{filter === "all" ? "אין עבודות בסיכון לבדוק." : "אין עבודות בסינון הזה."}</p> : null}
            <div className="overflow-x-auto rounded-xl border border-line bg-card">
              <table className="w-full min-w-[980px] text-right text-sm">
                <thead className="text-xs text-muted">
                  <tr>
                    <th className="w-8 px-2 py-2" />
                    <th className="px-2 py-2 font-medium">פקע</th>
                    <th className="px-2 py-2 font-medium">לקוח</th>
                    <th className="px-2 py-2 font-medium">מוצר</th>
                    <th className="px-2 py-2 font-medium">תחנה נוכחית</th>
                    <th className="px-2 py-2 font-medium">אספקה</th>
                    <th className="px-2 py-2 font-medium">אחרי האספקה</th>
                    <th className="px-2 py-2 font-medium">בלי תנועה</th>
                    <th className="px-2 py-2 font-medium">סיבה</th>
                    <th className="px-2 py-2 font-medium">פעולות</th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map((row) => (
                    <Fragment key={row.woId}>
                      <tr className="border-t border-line align-top" data-wo={row.woNo}>
                        <td className="px-2 py-2">
                          <button
                            type="button"
                            className="text-muted"
                            aria-label={open[row.woId] ? "סגור פירוט" : "פתח פירוט"}
                            onClick={() => setOpen((cur) => ({ ...cur, [row.woId]: !cur[row.woId] }))}
                          >
                            {open[row.woId] ? <ChevronDown className="size-4" /> : <ChevronLeft className="size-4" />}
                          </button>
                        </td>
                        <td className="px-2 py-2 font-semibold">
                          <span className={`me-1.5 inline-block size-2.5 rounded-full ${LEVEL[row.level].dot}`} title={LEVEL[row.level].label} />
                          {row.woNo}
                        </td>
                        <td className="px-2 py-2">{row.customer}</td>
                        <td className="px-2 py-2">{row.description}</td>
                        <td className="px-2 py-2">
                          {row.station}
                          <span className="block text-xs text-muted">
                            {row.status === "released" ? `${heNum(row.daysInStation)} ימים בתחנה · ` : ""}
                            {row.atLastStation ? "תחנה אחרונה" : `נותרו ${heNum(row.remaining.length)} תחנות`}
                          </span>
                        </td>
                        <td className="px-2 py-2">
                          {row.waiting ? <DueText due="" original={row.original} waiting /> : row.due ? <DueText due={row.due} original={row.original} /> : "חסר"}
                          {row.openedAfterDue ? <span className="mt-0.5 block text-xs text-muted">נפתחה {heDate(row.opened)} — אחרי האספקה</span> : null}
                        </td>
                        <td className="px-2 py-2 tabular-nums">
                          <span className={row.daysLate ? "font-semibold text-late-ink" : "text-muted"}>{row.daysLate ? `${heNum(row.daysLate)} ימים` : "—"}</span>
                          <span className="block text-xs text-muted">
                            {row.estimate.days !== null
                              ? row.lateText || `הערכה ${days(row.estimate.days)} מול ${heNum(Math.max(0, row.daysLeft))} ימי עבודה`
                              : row.daysLate
                                ? "אין הערכה"
                                : `נותרו ${heNum(Math.max(0, row.daysLeft))} ימי עבודה`}
                          </span>
                        </td>
                        <td className="px-2 py-2 tabular-nums">
                          {row.status === "released" ? (
                            <span className={row.stuckDays >= stuckOver ? "font-semibold text-late-ink" : ""}>{row.stuckDays ? `${heNum(row.stuckDays)} ימים` : "היום"}</span>
                          ) : (
                            <span className="text-muted">—</span>
                          )}
                        </td>
                        <td className="px-2 py-2">
                          {row.cause.text ? <span className={`inline-block rounded-md px-1.5 py-0.5 text-xs font-medium ${CAUSE_TONE[row.cause.kind]}`}>{row.cause.text}</span> : null}
                        </td>
                        <td className="px-2 py-2">
                          <div className="flex flex-wrap gap-1">
                            <button
                              type="button"
                              disabled={busy || (!row.due && !row.waiting)}
                              onClick={() => {
                                setInfo("");
                                setSlip(row);
                              }}
                              className="inline-flex h-9 items-center gap-1 rounded-lg border border-line px-2 text-xs font-semibold hover:bg-paper"
                            >
                              <CalendarClock className="size-4" />
                              שנה תאריך אספקה
                            </button>
                            <Link to="/lookup" search={{ q: row.woNo }} className="inline-flex h-9 items-center gap-1 rounded-lg border border-line px-2 text-xs font-semibold text-action-ink hover:bg-paper">
                              <Search className="size-4" />
                              שאילתה
                            </Link>
                          </div>
                        </td>
                      </tr>
                      {row.missing.length ? (
                        <tr>
                          <td />
                          <td colSpan={9} className="px-2 pb-2 text-xs text-hold-ink">
                            חסר: {row.missing.join(" · ")}
                            {row.suggestKind ? (
                              <span className="ms-2 inline-flex items-center gap-1 text-ink">
                                הצעה מפקע {row.suggestKind.fromWoNo} באותו מק״ט: "{row.suggestKind.kind}"
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void fixKind(row)}
                                  className="rounded-md border border-line bg-card px-2 py-0.5 font-semibold text-action-ink hover:bg-paper"
                                >
                                  קבע "{row.suggestKind.kind}"
                                </button>
                              </span>
                            ) : null}
                          </td>
                        </tr>
                      ) : null}
                      {open[row.woId] ? (
                        <tr className="bg-paper/60">
                          <td />
                          <td colSpan={9} className="px-2 py-3">
                            <Detail row={row} />
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        ) : null}
      </div>
      {slip ? (
        <DueDateDialog
          target={{ woId: slip.woId, label: `פקע ${slip.woNo}`, current: slip.due, original: slip.original, waiting: slip.waiting }}
          onClose={() => setSlip(null)}
          onDone={(text) => {
            setSlip(null);
            setInfo(text);
            void load();
          }}
        />
      ) : null}
    </Shell>
  );
}

function Detail({ row }: { row: RiskRow }) {
  const e = row.estimate;
  return (
    <div className="grid gap-3 text-sm md:grid-cols-3">
      <section>
        <h3 className="font-semibold">מאיפה ההערכה</h3>
        <p className="text-xs text-muted">
          {e.basis === "item"
            ? `${heNum(e.sample)} עבודות שהסתיימו באותו מק״ט`
            : e.basis === "family"
              ? `${heNum(e.sample)} עבודות שהסתיימו במשפחה "${row.family}"`
              : `${heNum(e.sample)} עבודות דומות — פחות מ־5, אין הערכה ודאית`}
        </p>
        <ul className="mt-1 grid gap-0.5">
          {e.stations.map((s, i) => (
            <li key={`${s.centerId}-${i}`}>
              {centerName(s.centerId)}: {days(s.days)} ימים
              <span className="text-xs text-muted">
                {" "}
                · חציון מ־{heNum(s.samples)} מדידות
                {s.elapsed !== undefined ? ` · כבר ${heNum(s.elapsed)} ימים בתחנה` : ""}
              </span>
              {s.overrun ? <span className="ms-1 rounded bg-risk px-1 text-xs text-risk-ink">חריגת זמן תחנה</span> : null}
            </li>
          ))}
        </ul>
        <p className="mt-1 text-xs">
          תיקון לקוח ×{e.customerFactor.toLocaleString("he-IL", { maximumFractionDigits: 2 })}
          {e.customerSample < 3 ? ` (רק ${heNum(e.customerSample)} עבודות של הלקוח ב־90 יום — בלי תיקון)` : ` (${heNum(e.customerSample)} עבודות)`}
        </p>
        <p className="text-xs">
          עומס: {heNum(e.ahead)} פקעות לפניה בתור{e.loadDays ? ` · +${days(e.loadDays)} ימים` : ""}
        </p>
        <p className="text-xs text-muted">תקלות: אין רישום תקלות במערכת — נלקחת בחשבון רק חריגת זמן תחנה.</p>
      </section>
      <section>
        <h3 className="font-semibold">הזזות תאריך</h3>
        {row.slips.length ? (
          <ul className="grid gap-0.5">
            {row.slips.map((s, i) => (
              <li key={i}>
                {dueLabel(s.from, s.fromWaiting)} → {dueLabel(s.to, s.toWaiting)} · {s.reason === "אחר" ? `אחר: ${s.note || "בלי פירוט"}` : s.reason}
                <span className="text-xs text-muted"> · {s.by || "—"} · {heDate(s.at)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-xs text-muted">התאריך לא הוזז.</p>
        )}
        {row.lastReason ? <p className="mt-1 text-xs">הסיבה האחרונה: {row.lastReason}</p> : null}
      </section>
      <section>
        <h3 className="font-semibold">הלקוח, 90 יום</h3>
        <p className="text-xs">
          {row.customerSlips.count ? `האספקה זזה ${heNum(row.customerSlips.count)} פעמים, ${heNum(row.customerSlips.days)} ימים בסך הכל` : "האספקה לא זזה"}
        </p>
        <p className="text-xs">
          {row.customerSlips.afterChange !== null
            ? `אחרי שינוי תאריך: הסתיים בחציון ${days(row.customerSlips.afterChange)} ימי עבודה ${row.customerSlips.afterChange > 0 ? "אחרי" : "לפני או ב"}תאריך החדש (${heNum(row.customerSlips.afterSample)})`
            : "אין עדיין עבודה שהסתיימה אחרי שינוי תאריך"}
        </p>
        <p className="mt-1 text-xs text-muted">נותרו: {row.remaining.join(" ← ") || "—"}</p>
      </section>
    </div>
  );
}
