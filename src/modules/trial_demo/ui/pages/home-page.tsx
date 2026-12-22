import { Link } from "@tanstack/react-router";
import { Check, FileText, Package } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { count, ExampleMill, MachineLabel, money, OnMark, SheetSize, stationLabel, TrialCard, useTrial } from "@/modules/trial_demo/ui/trial-ui";
import { signOut } from "@/lib/auth/client";
import { deleteMyTrial, requestTrialCall, saveTrialMachines, saveTrialProfile, type TrialJobRow } from "@/lib/mes/api";
import { centerName } from "@/lib/mes/catalog";
import { CENTER_EN } from "@/modules/trial_demo/rules/trial-text";
import { fmtDate } from "@/lib/mes/rules/dates";
import { PROFILE_OPTIONS, SHEETS, stationsOk, TRIAL_MAX_MACHINES, TRIAL_STATIONS, type ProfileKey, type SheetId, type StationId, type TrialMachine, type TrialProfile, type TrialStations } from "@/modules/trial_demo/rules/trial";

/**
 * הבית של מפעל הניסיון: המכונות (כרטיס דלוק מראש) והתחנות ברצפה, שני הכרטיסים בלי מונה שלבים, הצעד הבא ("Request a call"),
 * הפס אחרי ההצלחה הראשונה, מה שנשמר (לחיצה פותחת את ההצעה / ההזמנה כמו שנשמרו), ומחיקת הניסיון
 */

export function TrialHome() {
  const { t } = useTrial();
  return (
    <>
      <Machines />
      <Stations />
      <section className="grid gap-4 sm:grid-cols-2" aria-label={`${t.packTitle} · ${t.orderTitle}`}>
        <TrialCard to="/trial/pack" title={t.packTitle} hint={t.packHint} icon={<Package className="size-6" aria-hidden />} />
        <TrialCard to="/trial/order" title={t.orderTitle} hint={t.orderHint} icon={<FileText className="size-6" aria-hidden />} />
      </section>
      <NextStep />
      <ProfileStrip />
      <Saved />
      <DeleteMine />
    </>
  );
}

/** הקונה מוחק את מפעל הניסיון וכל מה שבו (גם אחרי הנעילה), ויוצא */
function DeleteMine() {
  const { t } = useTrial();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function remove() {
    if (!window.confirm(t.deleteConfirm)) return;
    setBusy(true);
    setError("");
    try {
      const res = await deleteMyTrial();
      if (!res.ok) {
        setError(res.error);
        return;
      }
      window.alert(t.deleted);
      await signOut("/trial").catch(() => window.location.assign("/trial"));
    } catch {
      setError(t.tryAgain);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="flex flex-wrap items-center gap-3 border-t border-line pt-4 text-sm">
      <button type="button" disabled={busy} onClick={() => void remove()} className="min-h-10 rounded-lg px-2 font-semibold text-late-ink hover:underline disabled:opacity-50">
        {busy ? t.wait : t.deleteMine}
      </button>
      {error ? <span role="alert" className="text-late-ink">{error}</span> : null}
    </section>
  );
}

/** כרטיסי המכונות: קרטון, חצי / מלא גיליון, שם לא חובה. נשמר מעצמו; תמיד אחת דלוקה */
function Machines() {
  const { state, t, patch } = useTrial();
  const [list, setList] = useState<TrialMachine[]>(state.machines);
  const [saved, setSaved] = useState("");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const closed = state.locked;

  function update(next: TrialMachine[]) {
    // אחת דלוקה לפחות
    const fixed = next.some((m) => m.on) ? next : next.map((m, i) => (i === 0 ? { ...m, on: true } : m));
    setList(fixed);
    setSaved("");
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      void saveTrialMachines({ data: { machines: fixed } }).then((res) => {
        if (res.ok) {
          patch({ machines: res.data.machines });
          setSaved(t.saved);
        } else setSaved(res.error);
      });
    }, 500);
  }
  const edit = (id: string, partial: Partial<TrialMachine>) => update(list.map((m) => (m.id === id ? { ...m, ...partial } : m)));

  return (
    <section className="grid gap-3" aria-label={t.machinesTitle}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h1 className="text-xl font-extrabold text-title">{t.machinesTitle}</h1>
        <span className="text-sm text-muted" role="status">
          {saved || t.machinesHint}
        </span>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {list.map((m, index) => (
          <div key={m.id} className={`grid min-w-0 gap-3 rounded-xl border-2 p-4 ${m.on ? "border-action bg-action-tint" : "border-line bg-card"}`}>
            <div className="flex items-center justify-between gap-2">
              <span className="rounded-md bg-card px-2 py-0.5 text-xs font-bold text-title ring-1 ring-line">{t.board}</span>
              <button type="button" aria-pressed={m.on} aria-label={`${m.name || t.machineN(index + 1)}: ${m.on ? t.machineOn : t.machineOff}`} disabled={closed} onClick={() => edit(m.id, { on: !m.on })} className="disabled:opacity-60">
                <OnMark on={m.on} label={m.on ? t.machineOn : t.machineOff} />
              </button>
            </div>
            <label className="grid min-w-0 gap-1 text-xs text-muted">
              {t.machineName}
              <input
                value={m.name}
                disabled={closed}
                maxLength={40}
                onChange={(e) => edit(m.id, { name: e.target.value })}
                placeholder={t.machineN(index + 1)}
                className="h-11 w-full min-w-0 rounded-lg border border-line bg-card px-3 text-base text-ink outline-none focus:ring-2 focus:ring-action"
              />
            </label>
            <div className="grid grid-cols-2 gap-1 rounded-lg bg-paper p-1" role="radiogroup" aria-label={`${t.half} / ${t.full}`}>
              {(["half", "full"] as SheetId[]).map((sheet) => (
                <button
                  key={sheet}
                  type="button"
                  role="radio"
                  aria-checked={m.sheet === sheet}
                  aria-label={`${t[sheet]} ${SHEETS[sheet].mm} ${t.mm}`}
                  disabled={closed}
                  onClick={() => edit(m.id, { sheet })}
                  className={`grid min-h-12 place-items-center rounded-md px-1 text-sm ${m.sheet === sheet ? "bg-card font-bold text-title shadow-sm ring-1 ring-line" : "text-muted"}`}
                >
                  <span>{t[sheet]}</span>
                  <span className="text-xs">
                    <SheetSize sheet={sheet} t={t} />
                  </span>
                </button>
              ))}
            </div>
          </div>
        ))}
        {list.length < TRIAL_MAX_MACHINES && !closed ? (
          <button
            type="button"
            onClick={() => update([...list, { id: `m${list.length + 1}`, name: "", sheet: "full", on: true }])}
            className="min-h-24 rounded-xl border-2 border-dashed border-line px-4 font-semibold text-action-ink hover:bg-card"
          >
            {t.addMachine}
          </button>
        ) : null}
      </div>
    </section>
  );
}

/**
 * מה יש ברצפה: מפעל קרטון כבר דלוק (דפוס, שטאנץ, הדבקה, אריזה) — מכבים מה שאין; פויל, UV, למינציה, חלון וחיתוך — רק אם יש.
 * נשמר מעצמו. בלי דפוס ובלי שטאנץ — לא נשמר, ומשפט אחד.
 */
function Stations() {
  const { state, t, lang, patch } = useTrial();
  const [on, setOn] = useState<TrialStations>(state.stations);
  const [msg, setMsg] = useState("");
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const closed = state.locked;

  function toggle(id: StationId) {
    const next = { ...on, [id]: !on[id] };
    setOn(next);
    window.clearTimeout(timer.current);
    if (!stationsOk(next)) {
      setMsg(t.needPressOrDie);
      return;
    }
    setMsg("");
    timer.current = window.setTimeout(() => {
      void saveTrialMachines({ data: { stations: next } }).then((res) => {
        if (res.ok) {
          patch({ stations: res.data.stations });
          setMsg(t.saved);
        } else setMsg(res.error);
      });
    }, 400);
  }
  const chip = (id: StationId) => (
    <button
      key={id}
      type="button"
      aria-pressed={on[id]}
      disabled={closed}
      onClick={() => toggle(id)}
      className={`inline-flex min-h-11 items-center gap-1.5 rounded-full px-3 text-sm font-semibold disabled:opacity-60 ${on[id] ? "bg-header text-card" : "border border-line bg-card text-muted"}`}
    >
      {on[id] ? <Check className="size-4" aria-hidden /> : null}
      {stationLabel(id, lang)}
    </button>
  );
  return (
    <section className="grid gap-2 rounded-xl border border-line bg-card p-4" aria-label={t.stationsTitle}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-base font-bold text-title">{t.stationsTitle}</h2>
        <span className={`text-sm ${msg && msg !== t.saved ? "font-semibold text-late-ink" : "text-muted"}`} role="status">
          {msg || t.stationsHint}
        </span>
      </div>
      <div className="flex flex-wrap gap-1.5">{TRIAL_STATIONS.filter((s) => s.core).map((s) => chip(s.id))}</div>
      <p className="text-xs text-muted">{t.stationsMore}</p>
      <div className="flex flex-wrap gap-1.5">{TRIAL_STATIONS.filter((s) => !s.core).map((s) => chip(s.id))}</div>
    </section>
  );
}

/** אחרי ההצלחה הראשונה (הצעה שנשמרה או הזמנה שאושרה): ארבע שאלות, אפשר לסגור — ולא שואלים שוב */
function ProfileStrip() {
  const { state, t, patch } = useTrial();
  const [form, setForm] = useState<TrialProfile>({ segment: "Folding carton", size: "16–40", system: "Excel or paper", role: "Owner" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [thanks, setThanks] = useState(false);
  if (thanks) return <p className="text-sm font-semibold text-run-ink" role="status">{t.profileThanks}</p>;
  if (state.profile || state.profileClosed || !(state.quotes.length || state.jobs.length)) return null;
  async function send(close: boolean) {
    setBusy(true);
    setError("");
    const res = await saveTrialProfile({ data: close ? { close: true } : { profile: form } });
    setBusy(false);
    if (!res.ok) return setError(res.error);
    patch(res.data);
    if (!close) setThanks(true);
  }
  const labels: Record<ProfileKey, string> = { segment: t.profileSegment, size: t.profileSize, system: t.profileSystem, role: t.profileRole };
  return (
    <form
      className="grid gap-3 rounded-xl border border-action bg-action-tint p-4"
      aria-label={t.profileAsk}
      onSubmit={(e) => {
        e.preventDefault();
        void send(false);
      }}
    >
      <p className="text-sm font-semibold text-title">{t.profileAsk}</p>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {(Object.keys(PROFILE_OPTIONS) as ProfileKey[]).map((key) => (
          <label key={key} className="grid min-w-0 gap-1 text-xs text-muted">
            {labels[key]}
            <select value={form[key]} onChange={(e) => setForm((cur) => ({ ...cur, [key]: e.target.value }))} className="h-11 w-full min-w-0 rounded-lg border border-line bg-card px-2 text-base text-ink" dir="ltr">
              {PROFILE_OPTIONS[key].map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <button type="submit" disabled={busy} className="min-h-11 rounded-lg bg-action px-4 font-semibold text-title hover:bg-action-deep disabled:opacity-50">
          {busy ? t.wait : t.profileSave}
        </button>
        <button type="button" disabled={busy} onClick={() => void send(true)} className="min-h-11 px-2 text-sm font-semibold text-action-ink hover:underline disabled:opacity-50">
          {t.profileClose}
        </button>
        {error ? <span role="alert" className="text-sm text-late-ink">{error}</span> : null}
      </div>
    </form>
  );
}

/**
 * הצעד הבא (בעלים 24.10, סעיף 8): אחרי הצעה או הזמנה — משפט אחד, וכפתור "Request a call". לא שולח מייל לקונה; מסמן את
 * הליד Call בלוח (חם מצילום בלבד). פעם אחת — אחר כך רק "תודה".
 */
function NextStep() {
  const { state, t, patch } = useTrial();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!(state.quotes.length || state.jobs.length)) return null;
  async function ask() {
    setBusy(true);
    setError("");
    const res = await requestTrialCall();
    setBusy(false);
    if (!res.ok) return setError(res.error);
    patch({ callRequestedAt: res.data.callRequestedAt });
  }
  return (
    <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line border-s-4 border-s-header bg-card p-4" aria-label={t.requestCall}>
      <p className="text-sm font-semibold text-title">{state.callRequestedAt ? t.callRequested(state.email) : t.nextStep}</p>
      {state.callRequestedAt ? null : (
        <button type="button" disabled={busy} onClick={() => void ask()} className="min-h-11 rounded-lg bg-header px-4 font-semibold text-card hover:opacity-90 disabled:opacity-50">
          {busy ? t.wait : t.requestCall}
        </button>
      )}
      {error ? <span role="alert" className="text-sm text-late-ink">{error}</span> : null}
    </section>
  );
}

/** ההצעות והפקעות שנשמרו במפעל הניסיון — לחיצה פותחת אותן כמו שנשמרו */
function Saved() {
  const { state, t, lang } = useTrial();
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <section className="min-w-0 rounded-xl border border-line bg-card p-4" aria-label={t.yourQuotes}>
        <h2 className="mb-2 text-sm font-bold text-title">{t.yourQuotes}</h2>
        {state.quotes.length ? (
          <ul className="grid grid-cols-1">
            {state.quotes.map((q) => (
              <li key={q.id} className="border-b border-line last:border-0">
                <Link to="/trial/pack" search={{ quote: q.id }} aria-label={`${t.open}: ${q.quoteNo}`} className="flex min-h-12 items-end justify-between gap-3 py-2 text-sm hover:bg-paper">
                <span className="min-w-0">
                  <span className="block truncate font-semibold text-title">
                    {q.quoteNo} · {q.description}
                  </span>
                  <span className="block truncate text-xs text-muted">
                    {q.customer} · {count(q.qty, lang)}
                    {q.machine ? (
                      <>
                        {" · "}
                        <MachineLabel m={q.machine} t={t} />
                      </>
                    ) : null}
                  </span>
                </span>
                <span className="shrink-0 text-end">
                  <ExampleMill t={t} />
                  <span className="font-semibold tabular-nums">
                    {money(q.unit, lang, 3)} {t.unitPrice}
                  </span>
                </span>
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">{t.none}</p>
        )}
      </section>
      <section className="min-w-0 rounded-xl border border-line bg-card p-4" aria-label={t.yourJobs}>
        <h2 className="mb-2 text-sm font-bold text-title">{t.yourJobs}</h2>
        {state.jobs.length ? (
          <ul className="grid grid-cols-1">
            {state.jobs.filter((j) => !j.cancelled).map((j) => (
              <li key={j.jobNo} className="border-b border-line last:border-0">
                {/* ברצפה — ישר לפקע (4.1: בלי לחפש בתפריט); ירדה מהרצפה — להזמנה, שם מעלים אותה שוב */}
                {j.woId ? (
                  <Link to="/trial/job/$woId" params={{ woId: j.woId }} aria-label={`${t.openJob}: ${t.jobTicket} ${j.jobNo}`} className="block min-h-12 py-2 text-sm hover:bg-paper">
                    <JobRowText j={j} />
                  </Link>
                ) : (
                  <Link to="/trial/order" search={{ order: j.orderCode }} aria-label={`${t.open}: ${t.jobTicket} ${j.jobNo}`} className="block min-h-12 py-2 text-sm hover:bg-paper">
                    <JobRowText j={j} />
                  </Link>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">{t.none}</p>
        )}
      </section>
    </div>
  );
}

/** שורת פקע בבית: מספר, תיאור, לקוח, כמות, אספקה, המכונה — ואיפה היא (ברצפה · תחנה / הסתיימה / לא ברצפה) */
function JobRowText({ j }: { j: TrialJobRow }) {
  const { state, t, lang } = useTrial();
  const where = j.woStatus === "done" ? t.jobDone : j.woId ? `${t.jobOnFloor} · ${lang === "he" ? centerName(j.station) : (CENTER_EN[j.station] ?? j.station)}` : t.jobOffFloor;
  void state;
  return (
    <>
                <span className="block truncate font-semibold text-title">
                  {t.jobTicket} {j.jobNo} · {j.description}
                  <span className={`ms-2 rounded-full px-2 py-0.5 text-xs font-bold ${j.woId ? "bg-action-tint text-action-ink" : "border border-line text-muted"}`}>{where}</span>
                </span>
                <span className="block truncate text-xs text-muted">
                  {j.customer} · {j.orderNo} · {count(j.qty, lang)} · {t.due} {fmtDate(j.due)}
                  {j.machine ? (
                    <>
                      {" · "}
                      <MachineLabel m={j.machine} t={t} />
                    </>
                  ) : null}
                </span>
    </>
  );
}
