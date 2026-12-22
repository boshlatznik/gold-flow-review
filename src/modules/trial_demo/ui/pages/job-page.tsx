import { Link, useNavigate, getRouteApi } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Note } from "@/components/mes-ui";
import { count, ExampleMill, useTrial } from "@/modules/trial_demo/ui/trial-ui";
import { deleteOpenOrders, deleteWo, finishStep, reportScrap, trialJob, trialReport, trialStart, undoMovement, type TrialJobMove, type TrialJobView } from "@/lib/mes/api";
import { DUE_REASONS } from "@/lib/mes/brief";
import { centerName } from "@/lib/mes/catalog";
import { createPallet } from "@/lib/mes/pallet-api";
import { changeDueDate } from "@/lib/mes/due-date-api";
import { fmtDate } from "@/lib/mes/rules/dates";
import { demoNoteDoc, trialDay, trialToday } from "@/modules/trial_demo/rules/trial";
import { CENTER_EN, type TrialText } from "@/modules/trial_demo/rules/trial-text";
import { DateInput } from "@/components/date-input";

const routeApi = getRouteApi("/trial/job/$woId");

/**
 * הפקע על הרצפה של מפעל הניסיון (בעלים 24.10, פרוטוקול §4–6): המנוע האמיתי של GOLD FLOW, באנגלית, בלחיצה אחת אחרי המספר —
 * דיווח טוב (כלל ה־10% בתחנה הראשונה), פחת, פיצול למשטח (חלק עם מספר משלו), קידום, ביטול התנועה האחרונה בלבד,
 * שינוי תאריך אספקה עם סיבה, ביטול הפקע (חזרה להזמנה / מחיקה עם סיבה), ותעודת הדגמה ממה שדווח. שורת המאזן תמיד על המסך.
 * לא מדפיס, לא שולח מייל.
 */

/** הודעות המנוע (בעברית) בשפת הקונה; מה שלא מוכר — משפט כללי, לעולם לא עברית על המסך שלו */
function engineText(t: TrialText, msg: string, lang: "en" | "he"): string {
  if (lang === "he" || !/[֐-׿]/.test(msg)) return msg;
  const map: [RegExp, string][] = [
    [/לא משוחררת לרצפה/, t.floorNotOn],
    [/אין שלב פעיל/, t.floorNoStation],
    [/השלב כבר הסתיים/, "This station was already finished. Refresh the page."],
    [/גדולה מהיתרה בתחנה|גדול מיתרת הפקע/, "More than what is at the station."],
    [/אי אפשר למחוק פקע שכבר דווחה/, "A job with reports can't be deleted. Undo the reports first."],
    [/חסום: ביטול רק מהקצה/, t.undoNotLast],
    [/כבר בוטלה/, t.undoAlready],
    [/בחרו יום עבודה/, "Pick a working day (Monday to Thursday)."],
    [/מהיום והלאה/, "The new date must be today or later."],
    [/בחרו סיבה/, "Pick a reason."],
    [/פרטו את הסיבה/, "Describe the reason."],
    [/רשמו כמות|חסרה כמות/, t.floorEnterQty],
    [/הפקע לא נמצאה/, t.floorNotFound],
    [/מעל הכמות שנפתחה/, "Above the opened quantity by more than 10% — confirm it first."],
    [/לא יוצרת משטח/, t.floorNoRunHere],
  ];
  return map.find(([re]) => re.test(msg))?.[1] ?? "Not possible right now. Refresh the page and try again.";
}

const box = "h-12 w-full min-w-0 rounded-lg border border-line bg-card px-3 text-lg text-ink outline-none focus:ring-2 focus:ring-action disabled:opacity-60";
const btn = "min-h-12 rounded-lg px-4 font-semibold disabled:opacity-50";
const primary = `${btn} bg-action text-title hover:bg-action-deep`;
const plain = `${btn} border border-line bg-card text-title hover:bg-paper`;

export function TrialJobPage() {
  const { woId } = routeApi.useParams();
  const { state, t, lang, reload: reloadHome } = useTrial();
  const navigate = useNavigate();
  const [view, setView] = useState<TrialJobView | null>(null);
  const [error, setError] = useState("");
  const [info, setInfo] = useState("");
  const [busy, setBusy] = useState(false);
  const [qty, setQty] = useState("");
  const [ask, setAsk] = useState<{ over: number; pct: number; limit: number; capped: number; action: "report" | "pallet" } | null>(null);
  const [cancel, setCancel] = useState<"" | "pick" | "delete">("");
  const [reason, setReason] = useState("");
  const [due, setDue] = useState<{ open: boolean; date: string; reason: string; note: string }>({ open: false, date: "", reason: DUE_REASONS[0], note: "" });
  const [note, setNote] = useState(false);
  const centerLabel = (id: string) => (lang === "he" ? centerName(id) : (CENTER_EN[id] ?? id));
  const say = (msg: string) => setError(engineText(t, msg, lang));

  const load = useCallback(async () => {
    const res = await trialJob({ data: woId });
    if (res.ok) {
      setView(res.data);
      setError("");
    } else setError(engineText(t, res.error, lang));
  }, [woId, t, lang]);
  useEffect(() => {
    void load();
  }, [load]);

  /** פעולה אחת: שגיאה — בשפת הקונה; הצלחה — המסך נטען מחדש (המאזן מתעדכן בלי רענון) */
  async function run(action: () => Promise<{ ok: true } | { ok: false; error: string } | { ok: true; data: unknown }>, after?: () => void) {
    setBusy(true);
    setError("");
    setInfo("");
    try {
      const res = await action();
      if (!res.ok) return say(res.error);
      after?.();
      await load();
      void reloadHome();
    } catch {
      setError(t.tryAgain);
    } finally {
      setBusy(false);
    }
  }
  const n = () => Math.max(0, Math.round(Number(qty.replace(/[^\d]/g, "")) || 0));

  async function report(opts: { overOk?: boolean; overReject?: boolean } = {}) {
    const good = n();
    if (!good) return setError(t.floorEnterQty);
    await run(
      async () => {
        const res = await trialReport({ data: { woId, good, expectGood: opts.overOk || opts.overReject ? null : (view?.good ?? null), ...opts } });
        if (!res.ok) return res;
        if (res.data.ask) {
          setAsk({ ...res.data.ask, action: "report" });
          return { ok: true, data: null };
        }
        if (res.data.stale) setInfo(t.staleReport);
        else setQty("");
        setAsk(null);
        return res;
      },
    );
  }
  async function waste() {
    const w = n();
    if (!w) return setError(t.floorEnterQty);
    await run(async () => {
      if (!view?.running) {
        const started = await trialStart({ data: woId });
        if (!started.ok) return started;
      }
      return reportScrap({ data: { woId, qty: w, reason: "" } });
    }, () => setQty(""));
  }
  async function split(opts: { overOk?: boolean; overReject?: boolean } = {}) {
    const p = n();
    if (!p) return setError(t.floorEnterQty);
    if (view?.first && !opts.overOk && !opts.overReject && view.out + p > view.limit) {
      const over = view.out + p - view.opened;
      setAsk({ over: Math.max(0, over), pct: view.opened ? Math.round((over / view.opened) * 1000) / 10 : 0, limit: view.limit, capped: Math.max(0, Math.min(p, view.opened - view.out)), action: "pallet" });
      return;
    }
    await run(async () => createPallet({ data: { woId, qty: p, print: false, kind: "split", ...opts } }), () => {
      setQty("");
      setAsk(null);
    });
  }
  async function moveOn() {
    await run(async () => {
      if (!view?.running) {
        const started = await trialStart({ data: woId });
        if (!started.ok) return started;
      }
      return finishStep({ data: { woId } });
    });
  }
  async function undo(id: string) {
    // המנוע דורש סיבה לביטול; בניסיון — לחיצה אחת (10.3), הסיבה קבועה
    await run(async () => undoMovement({ data: { id, reason: "Undo from the job screen (trial)" } }));
  }
  async function saveDue() {
    if (!view) return;
    await run(async () => changeDueDate({ data: { woId, orderId: view.orderId, dueDate: due.date, reason: due.reason, note: due.note } }), () => {
      setDue((cur) => ({ ...cur, open: false }));
      setInfo(t.dueChanged(fmtDate(due.date)));
    });
  }
  async function backToOrder() {
    setBusy(true);
    const res = await deleteWo({ data: woId });
    setBusy(false);
    if (!res.ok) return say(res.error);
    void reloadHome();
    void navigate({ to: "/trial/order", search: { order: view?.orderNo ? orderCodeOf() : undefined } });
  }
  async function deleteJob() {
    if (!view) return;
    if (reason.trim().length < 2) return setError(t.cancelReasonNeeded);
    setBusy(true);
    const gone = await deleteWo({ data: woId });
    if (!gone.ok) {
      setBusy(false);
      return say(gone.error);
    }
    const res = await deleteOpenOrders({ data: { ids: [view.orderId], reason: reason.trim() } });
    setBusy(false);
    if (!res.ok) return say(res.error);
    void reloadHome();
    void navigate({ to: "/trial" });
  }
  const orderCodeOf = () => state.jobs.find((j) => j.woId === woId || j.jobNo === view?.woNo)?.orderCode;

  if (!view) {
    return (
      <>
        <Head t={t} title={`${t.jobTicket} …`} />
        {error ? <Note text={error} /> : <p className="min-h-[40vh] py-10 text-center text-muted">{t.wait}</p>}
      </>
    );
  }
  const done = view.status === "done";
  const producing = Boolean(view.station) && !done && view.station !== "ship";
  const atShip = view.station === "ship" && !done;
  const amount = n();
  const doc = demoNoteDoc({ plant: state.plantName, customer: view.customer, jobNo: view.woNo, itemCode: view.itemCode, description: view.description, qty: view.good, machine: view.machine, date: trialDay(new Date(), lang, state.tz) }, lang);
  const today = trialToday(state.tz);

  return (
    <>
      <Head t={t} title={`${t.jobTicket} ${view.woNo}`} />
      <section className="grid gap-2 rounded-xl border border-line border-s-4 border-s-header bg-card p-4" aria-label={view.woNo}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <p className="text-lg font-extrabold text-title">
            {view.customer} · {view.description}
          </p>
          <span className={`rounded-full px-2 py-0.5 text-xs font-bold ${done ? "bg-run text-run-ink" : "bg-action-tint text-action-ink"}`}>{done ? t.jobDone : `${t.jobOnFloor} · ${centerLabel(view.station)}`}</span>
        </div>
        <p className="text-sm text-muted">
          {view.itemCode} · {t.poNo} {view.orderNo} · {t.due} {fmtDate(view.dueDate)}
          {view.originalDueDate && view.originalDueDate !== view.dueDate ? ` (${t.dueWas} ${fmtDate(view.originalDueDate)})` : ""}
          {" · "}
          <button type="button" className="font-semibold text-action-ink underline" onClick={() => setDue((cur) => ({ ...cur, open: !cur.open, date: cur.date || view.dueDate }))}>
            {t.dueChange}
          </button>
        </p>
        {/* הניתוב: מה עבר, איפה עכשיו, מה הלאה */}
        <p className="text-sm" aria-label={t.route}>
          {view.route.map((s, i) => (
            <span key={`${s.centerId}-${i}`}>
              {i ? <span className="text-muted">{lang === "he" ? " ← " : " → "}</span> : null}
              <span className={s.status === "active" ? "rounded bg-header px-1.5 py-0.5 font-bold text-card" : s.status === "done" ? "text-muted line-through" : ""}>{centerLabel(s.centerId)}</span>
            </span>
          ))}
        </p>
        {view.parent ? (
          <Link to="/trial/job/$woId" params={{ woId: view.parent.id }} className="text-sm font-semibold text-action-ink underline">
            {t.partOf(view.parent.woNo)}
          </Link>
        ) : null}
      </section>

      {/* שורת המאזן — תמיד על המסך בזמן דיווח (6.4): נפתח = טוב + פחת + בחלקים + ביתרה */}
      {!done ? (
        <section className="grid grid-cols-5 gap-1 rounded-xl border border-line bg-card p-2 text-center" aria-label={t.balance} role="status">
          {(
            [
              [t.opened, view.opened],
              [t.goodQty, view.good],
              [t.waste, view.scrap],
              [t.inParts, view.out],
              [t.leftQty, view.left],
            ] as [string, number][]
          ).map(([label, value]) => (
            <div key={label} className="min-w-0 rounded-lg bg-paper px-1 py-2">
              <p className="truncate text-xs text-muted">{label}</p>
              <p className="text-lg font-extrabold tabular-nums text-title">{count(value, lang)}</p>
            </div>
          ))}
        </section>
      ) : null}

      <Note text={error} />
      {info ? <p className="text-sm font-semibold text-run-ink" role="status">{info}</p> : null}

      {due.open && !done ? (
        <section className="grid gap-2 rounded-xl border border-action bg-action-tint p-4 sm:grid-cols-[10rem_1fr_auto] sm:items-end" aria-label={t.dueTitle}>
          <label className="grid gap-1 text-sm">
            <span className="font-semibold text-title">{t.dueNew}</span>
            <DateInput className={box} min={today} value={due.date} onChange={(e) => setDue((cur) => ({ ...cur, date: e.target.value }))} />
          </label>
          <label className="grid gap-1 text-sm">
            <span className="font-semibold text-title">{t.dueReason}</span>
            <select className={box} value={due.reason} onChange={(e) => setDue((cur) => ({ ...cur, reason: e.target.value }))}>
              {DUE_REASONS.map((r) => (
                <option key={r} value={r}>
                  {t.dueReasons[r] ?? r}
                </option>
              ))}
            </select>
            {due.reason === "אחר" ? <input className={box} value={due.note} placeholder={t.dueReason} onChange={(e) => setDue((cur) => ({ ...cur, note: e.target.value }))} /> : null}
          </label>
          <button type="button" disabled={busy || !due.date} className={primary} onClick={() => void saveDue()}>
            {t.dueSave}
          </button>
        </section>
      ) : null}

      {ask ? (
        <section className="grid gap-3 rounded-xl border border-late-ink bg-card p-4" role="alertdialog" aria-label={t.overYes}>
          <p className="text-sm font-semibold text-title">{t.overAsk(count(ask.over, lang), ask.pct, count(ask.limit, lang))}</p>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={busy} className={primary} onClick={() => void (ask.action === "report" ? report({ overOk: true }) : split({ overOk: true }))}>
              {t.overYes}
            </button>
            <button type="button" disabled={busy || ask.capped <= 0} className={plain} onClick={() => void (ask.action === "report" ? report({ overReject: true }) : split({ overReject: true }))}>
              {t.overNo}
            </button>
            <button type="button" className="min-h-12 px-2 text-sm font-semibold text-action-ink" onClick={() => setAsk(null)}>
              {t.close}
            </button>
          </div>
        </section>
      ) : null}

      {producing ? (
        <section className="grid gap-3 rounded-xl border border-line bg-card p-4" aria-label={centerLabel(view.station)}>
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-lg font-extrabold text-title">
              {centerLabel(view.station)} · {view.machine}
            </h2>
            <span className="text-sm text-muted">{view.running ? t.runningOn(view.machine) : t.sampleCrew}</span>
          </div>
          {/* מספר אחד, שלושה כפתורים — לחיצה אחת אחרי שהמספר הוקלד (10.3) */}
          <input className={box} inputMode="numeric" dir="ltr" placeholder={t.qtyPlaceholder} aria-label={t.qtyPlaceholder} value={qty} disabled={busy || state.locked} onChange={(e) => setQty(e.target.value.replace(/[^\d]/g, ""))} />
          <div className="grid gap-2 sm:grid-cols-3">
            <button type="button" disabled={busy || state.locked || !amount} className={primary} onClick={() => void report()}>
              {t.reportGood}
            </button>
            <button type="button" disabled={busy || state.locked || !amount} className={plain} onClick={() => void waste()}>
              {t.reportWaste}
            </button>
            <button type="button" disabled={busy || state.locked || !amount} className={plain} onClick={() => void split()}>
              {t.splitPallet}
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" disabled={busy || state.locked} className={plain} onClick={() => void moveOn()}>
              {t.moveOn}
            </button>
            {view.good > 0 ? (
              <button type="button" className="min-h-12 px-2 text-sm font-semibold text-action-ink underline" onClick={() => setNote((v) => !v)}>
                {t.demoNote}
              </button>
            ) : null}
          </div>
        </section>
      ) : null}
      {atShip ? (
        <section className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-card p-4" aria-label={centerLabel("ship")}>
          <p className="font-semibold text-title">{centerLabel("ship")}</p>
          <button type="button" disabled={busy || state.locked} className={primary} onClick={() => void moveOn()}>
            {t.finishJob}
          </button>
        </section>
      ) : null}

      {note && view.good > 0 ? (
        <article className="grid max-w-md gap-2 rounded-lg border-2 border-line bg-paper p-4" aria-label={doc.title}>
          <p className="text-xs text-muted">{t.demoFromReported}</p>
          <div className="flex items-baseline justify-between gap-2">
            <h3 className="text-base font-extrabold text-title">{doc.title}</h3>
            <span className="rounded-full border border-late-ink px-2 py-0.5 text-xs font-bold text-late-ink">{doc.badge}</span>
          </div>
          <table className="w-full text-sm">
            <tbody>
              {doc.rows.map(([k, v]) => (
                <tr key={k} className="border-b border-line last:border-0">
                  <th scope="row" className="py-1 pe-3 text-start font-semibold text-muted">
                    {k}
                  </th>
                  <td className="py-1 text-title">{v}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-xs font-semibold text-late-ink">{doc.footer}</p>
          <ExampleMill t={t} />
        </article>
      ) : null}

      {view.parts.length ? (
        <section className="grid gap-2 rounded-xl border border-line bg-card p-4" aria-label={t.partsTitle}>
          <h2 className="text-sm font-bold text-title">{t.partsTitle}</h2>
          <ul className="grid gap-1">
            {view.parts.map((p) => (
              <li key={p.id}>
                <Link to="/trial/job/$woId" params={{ woId: p.id }} className="flex min-h-11 items-center justify-between gap-3 rounded-lg px-2 text-sm hover:bg-paper">
                  <span className="font-semibold text-title" dir="ltr">
                    {p.woNo}
                  </span>
                  <span className="text-muted">
                    {count(p.qty, lang)} · {p.status === "done" ? t.jobDone : centerLabel(p.station)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section className="grid gap-2 rounded-xl border border-line bg-card p-4" aria-label={t.movesTitle}>
        <h2 className="text-sm font-bold text-title">{t.movesTitle}</h2>
        {view.undoBlock ? <p className="text-xs text-late-ink">{view.undoBlock}</p> : null}
        <ul className="grid gap-1 text-sm">
          {view.movements.map((m) => (
            <MoveRow key={m.id} m={m} t={t} lang={lang} tz={state.tz} woNo={view.woNo} canUndo={m.id === view.undoable && !state.locked} busy={busy} onUndo={() => void undo(m.id)} />
          ))}
        </ul>
      </section>

      {!done ? (
        <section className="grid gap-2 border-t border-line pt-4 text-sm" aria-label={t.cancelTitle}>
          {cancel === "" ? (
            <button type="button" disabled={busy || state.locked} className="justify-self-start text-sm font-semibold text-late-ink hover:underline disabled:opacity-50" onClick={() => setCancel("pick")}>
              {t.cancelTitle}
            </button>
          ) : null}
          {cancel === "pick" ? (
            <div className="grid gap-2 sm:grid-cols-2">
              <button type="button" disabled={busy} className={`${plain} text-start`} onClick={() => void backToOrder()}>
                <span className="block">{t.cancelOpen}</span>
                <span className="block text-xs font-normal text-muted">{t.cancelOpenHint}</span>
              </button>
              <button type="button" disabled={busy} className={`${plain} text-start`} onClick={() => setCancel("delete")}>
                <span className="block">{t.cancelDelete}</span>
                <span className="block text-xs font-normal text-muted">{t.cancelDeleteHint(`${t.jobTicket} ${view.woNo}${view.parts.length ? ` + ${view.parts.length} ${t.partsTitle.toLowerCase()}` : ""}`)}</span>
              </button>
              <button type="button" className="justify-self-start px-2 text-sm font-semibold text-action-ink" onClick={() => setCancel("")}>
                {t.close}
              </button>
            </div>
          ) : null}
          {cancel === "delete" ? (
            <div className="grid gap-2 sm:grid-cols-[1fr_auto_auto] sm:items-end">
              <label className="grid gap-1">
                <span className="font-semibold text-title">{t.cancelReason}</span>
                <input className={box} value={reason} onChange={(e) => setReason(e.target.value)} />
              </label>
              <button type="button" disabled={busy || reason.trim().length < 2} className={`${btn} bg-late-ink text-card`} onClick={() => void deleteJob()}>
                {t.cancelConfirm}
              </button>
              <button type="button" className="min-h-12 px-2 text-sm font-semibold text-action-ink" onClick={() => setCancel("")}>
                {t.close}
              </button>
            </div>
          ) : null}
        </section>
      ) : null}
    </>
  );
}

function Head({ t, title }: { t: TrialText; title: string }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h1 className="text-2xl font-extrabold text-title">{title}</h1>
      <Link to="/trial" className="text-sm font-semibold text-action-ink">
        {t.back}
      </Link>
    </div>
  );
}

/** תנועה אחת: שעה · מה · המספרים שבה · מי. תנועה של המנוע (בעברית) — הסוג באנגלית והמספרים מתוכה (בלי מספר הפקע) */
function MoveRow({ m, t, lang, tz, woNo, canUndo, busy, onUndo }: { m: TrialJobMove; t: TrialText; lang: "en" | "he"; tz: string; woNo: string; canUndo: boolean; busy: boolean; onUndo: () => void }) {
  const hebrew = /[֐-׿]/.test(m.summary);
  const label = t.moveKind[m.kind] ?? m.kind;
  const details =
    lang === "he" || !hebrew
      ? m.summary.toLowerCase().startsWith(`${label.toLowerCase()} · `)
        ? m.summary.slice(label.length + 3)
        : m.summary
      : (m.summary.match(/\d[\d,]*/g) ?? []).filter((x) => x !== woNo && x.replace(/,/g, "").length > 1).join(" · ");
  const when = new Intl.DateTimeFormat(lang === "he" ? "he-IL" : "en-GB", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: tz }).format(new Date(m.at));
  return (
    <li className={`flex flex-wrap items-center justify-between gap-2 border-b border-line py-1.5 last:border-0 ${m.undone ? "text-muted line-through" : ""}`}>
      <span className="min-w-0">
        <span className="tabular-nums text-muted" dir="ltr">
          {when}
        </span>{" "}
        <b className="text-title">{label}</b>
        {details ? <span className="text-muted"> · {details}</span> : null}
        <span className="text-xs text-muted"> · {m.system ? t.bySystem : m.actor}</span>
        {m.undone ? <span className="text-xs"> · {t.undoneTag}</span> : null}
      </span>
      {canUndo ? (
        <button type="button" disabled={busy} className="min-h-10 rounded-lg border border-line bg-card px-3 text-sm font-semibold text-title hover:bg-paper disabled:opacity-50" onClick={onUndo}>
          {t.undo}
        </button>
      ) : null}
    </li>
  );
}
