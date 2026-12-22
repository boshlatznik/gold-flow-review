/**
 * אוטומציית הארוחות בניהול → ארוחות (מפרט 15.5): הגדרות (הבעלים) ומצב היום (אדמיניסטרציה והבעלים).
 */
import { useEffect, useRef, useState } from "react";
import { Workflow } from "lucide-react";
import {
  createMealsWorkerKey,
  mealsAutomation,
  mealsWorkers,
  previewMealsImport,
  runMealsImport,
  saveMealsAutomation,
  sendMealsWorkerTest,
  setMealsPrimary,
  STANDBY_WORKER,
  type MealsAutomationView,
  type MealsImportKind,
  type MealsImportPreview,
  type MealsWorkerTest,
  type MealsWorkerView,
} from "@/modules/meals/automation-api";
import { fmtDateTime } from "@/lib/mes/rules/dates";
import { LIVE_POLL_MS, startPolling } from "@/lib/poll";
import { safeCall } from "@/lib/safe-call";
import { useT } from "@/lib/i18n";

const CARD = "grid gap-3 rounded-xl border border-line bg-card p-4";
const INPUT = "h-11 w-full rounded-lg border border-line bg-card px-3 text-ink";
const GOLD = "inline-flex h-11 items-center gap-2 rounded-lg bg-action px-4 font-semibold text-action-on disabled:opacity-50";

export function MealsAutomationPanel() {
  const { t, server } = useT();
  const [view, setView] = useState<MealsAutomationView | null>(null);
  const [form, setForm] = useState<MealsAutomationView | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  useEffect(() => {
    void safeCall(() => mealsAutomation(), { label: "mealsAutomation" }).then((res) => {
      if (res.ok) {
        setView(res.data);
        setForm(res.data);
      } else setNote(server(res.error));
    });
  }, [server]);

  if (!view || !form) return note ? <p className="text-sm text-late-ink">{note}</p> : null;

  async function save() {
    if (!form) return;
    setBusy(true);
    setNote("");
    const res = await saveMealsAutomation({ data: { enabled: form.enabled, dryRun: form.dryRun, restaurantChat: form.restaurantChat, teamChat: form.teamChat, photoSender: form.photoSender, ownerChat: form.ownerChat, ownerEmail: form.ownerEmail } });
    setBusy(false);
    if (!res.ok) return setNote(server(res.error));
    setView(res.data);
    setForm(res.data);
    setNote(t("mealsAuto.saved"));
  }

  const live = view.envOn && view.enabled;
  const field = (key: "restaurantChat" | "teamChat" | "photoSender" | "ownerChat" | "ownerEmail", label: string) => (
    <label className="grid gap-1 text-sm">
      {label}
      <input className={INPUT} dir="ltr" disabled={!view.canEdit} value={form[key]} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
    </label>
  );
  return (
    <section className={CARD} aria-label={t("mealsAuto.title")} data-testid="meals-automation">
      <div>
        <h2 className="flex items-center gap-2 text-base font-bold text-title">
          <Workflow className="size-4" aria-hidden />
          {t("mealsAuto.title")}
        </h2>
        <p className="text-sm text-muted">{t("mealsAuto.hint")}</p>
      </div>
      <p className="text-sm font-semibold" role="status">
        {!view.envOn ? t("mealsAuto.envOff") : !view.enabled ? t("mealsAuto.off") : view.dryRun ? t("mealsAuto.dry") : t("mealsAuto.live")}
        {" · "}
        {!view.relayConfigured ? t("mealsAuto.relayNone") : view.relaySeenAt ? t("mealsAuto.relaySeen", { at: fmtDateTime(view.relaySeenAt) }) : t("mealsAuto.relayNever")}
      </p>
      {live ? (
        <ul className="grid gap-1 text-sm">
          <li>{view.today.menuPostedAt ? t("mealsAuto.menuAt", { at: fmtDateTime(view.today.menuPostedAt) }) : t("mealsAuto.noMenu")}</li>
          <li>{view.today.orderSentAt ? t("mealsAuto.orderAt", { at: fmtDateTime(view.today.orderSentAt) }) : t("mealsAuto.noOrder")}</li>
          {view.today.faxStatus ? <li>{t("mealsAuto.fax", { status: view.today.faxStatus })}</li> : null}
          {view.today.question ? <li>{t("mealsAuto.question", { q: view.today.question })}</li> : null}
          {view.today.jobs.slice(0, 6).map((j, i) => (
            <li key={i} className="text-muted">
              {fmtDateTime(j.at)} · {j.kind} · {j.status}
              {j.dryRun ? ` · ${t("mealsAuto.dryTag")}` : ""}
              {j.error ? ` · ${j.error}` : ""}
            </li>
          ))}
        </ul>
      ) : null}
      {view.parallel.length ? (
        <div className="grid gap-1 border-t border-line pt-3 text-sm" data-testid="meals-parallel">
          <h3 className="font-bold">{t("mealsAuto.parallelTitle")}</h3>
          <p className="text-xs text-muted">{t("mealsAuto.parallelHint")}</p>
          {view.parallel.map((p) => (
            <div key={p.day} className="grid gap-0.5 rounded-lg border border-line p-2">
              <p className="font-semibold">{p.day}</p>
              <p>
                {p.dryDishes ? t("mealsAuto.parallelMenu", { n: p.dryDishes }) : t("mealsAuto.noMenu")}
                {p.liveMenu ? ` · ${p.onlyDry.length || p.onlyLive.length ? t("mealsAuto.parallelMenuDiff") : t("mealsAuto.parallelMenuSame")}` : ""}
              </p>
              {p.onlyDry.length ? <p className="text-muted">{t("mealsAuto.parallelOnlyDry", { list: p.onlyDry.join(", ") })}</p> : null}
              {p.onlyLive.length ? <p className="text-muted">{t("mealsAuto.parallelOnlyLive", { list: p.onlyLive.join(", ") })}</p> : null}
              <p>
                {p.dryTotal === null ? t("mealsAuto.noOrder") : t("mealsAuto.parallelOrder", { n: p.dryTotal, fee: p.dryFee ?? 0, at: p.ourAt ? fmtDateTime(p.ourAt) : "—" })}
                {" · "}
                {p.oldBotAt ? t("mealsAuto.parallelOldBot", { at: fmtDateTime(p.oldBotAt) }) : t("mealsAuto.parallelOldBotNone")}
                {" · "}
                {t("mealsAuto.parallelSite", { n: p.siteTotal })}
              </p>
              {p.dryTotal !== null && p.dryTotal !== p.siteTotal ? <p className="text-late-ink">{t("mealsAuto.parallelChanged")}</p> : null}
            </div>
          ))}
        </div>
      ) : null}
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-5" disabled={!view.canEdit} checked={form.enabled} onChange={(e) => setForm({ ...form, enabled: e.target.checked })} />
          {t("mealsAuto.enabled")}
        </label>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="size-5" disabled={!view.canEdit} checked={form.dryRun} onChange={(e) => setForm({ ...form, dryRun: e.target.checked })} />
          {t("mealsAuto.dryRun")}
        </label>
        {field("restaurantChat", t("mealsAuto.restaurantChat"))}
        {field("teamChat", t("mealsAuto.teamChat"))}
        {field("photoSender", t("mealsAuto.photoSender"))}
        {field("ownerChat", t("mealsAuto.ownerChat"))}
        {field("ownerEmail", t("mealsAuto.ownerEmail"))}
      </div>
      {view.canEdit ? (
        <div>
          <button type="button" className={GOLD} disabled={busy} onClick={() => void save()}>
            {t("common.save")}
          </button>
        </div>
      ) : (
        <p className="text-xs text-muted">{t("mealsAuto.ownerOnly")}</p>
      )}
      {note ? <p className="text-sm">{note}</p> : null}
      <Workers view={view} onView={(v) => (setView(v), setForm(v))} />
      <BotImport />
    </section>
  );
}

/** שורת ההתקנה ב־GOLD-SERVER (README של public/gold-host): קובץ .cmd שהורד מהדפדפן לא רץ שם, שורת PowerShell כן */
const INSTALL_LINE =
  "irm https://gold-mes.vercel.app/gold-host/install-gold-host.ps1 -OutFile $env:TEMP\\install-gold-host.ps1; powershell -ExecutionPolicy Bypass -File $env:TEMP\\install-gold-host.ps1";
/** רענון בזמן הקישור בלבד: כל 5 שניות, עד 3 דקות (הקוד מתחלף כל ~20 שניות) */
const PAIR_POLL_MS = 5_000;
const PAIR_FOR_MS = 3 * 60_000;

/**
 * ה־workers של הוואטסאפ (הבעלים 30.11: "תתקין וואטסאפ במחשב GOLD-SERVER"): מי מחובר ומתי עבד, מפתח ל־GOLD-SERVER, וקוד לסריקה
 * כשעותק ההמתנה מחכה לקישור
 */
function Workers({ view, onView }: { view: MealsAutomationView; onView: (v: MealsAutomationView) => void }) {
  const { t, server } = useT();
  const [workers, setWorkers] = useState<MealsWorkerView[]>(view.workers);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [pairing, setPairing] = useState<"" | "on" | "done" | "expired">("");
  const [svg, setSvg] = useState("");
  const stop = useRef<() => void>(() => {});
  useEffect(() => setWorkers(view.workers), [view.workers]);
  useEffect(() => () => stop.current(), []);

  const waiting = workers.find((w) => w.waState === "waiting_qr" || w.waState === "logged_out");
  const target = waiting ?? workers.find((w) => w.workerId === STANDBY_WORKER);
  const qr = pairing === "on" ? (workers.find((w) => w.workerId === target?.workerId)?.qr ?? "") : "";

  useEffect(() => {
    let live = true;
    if (!qr) return setSvg("");
    void import("qrcode")
      .then((q) => q.default.toString(qr, { type: "svg", margin: 2, errorCorrectionLevel: "L" }))
      .then((x) => live && setSvg(x))
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [qr]);

  function pair() {
    stop.current();
    setPairing("on");
    const id = target?.workerId ?? STANDBY_WORKER;
    const until = Date.now() + PAIR_FOR_MS;
    const load = () =>
      void mealsWorkers().then((res) => {
        if (!res.ok) return;
        setWorkers(res.data.workers);
        if (res.data.workers.find((w) => w.workerId === id)?.waState === "connected") {
          stop.current();
          setPairing("done");
        }
      });
    load();
    const timer = window.setInterval(() => {
      if (Date.now() > until) {
        stop.current();
        setPairing("expired");
      } else if (document.visibilityState === "visible") load();
    }, PAIR_POLL_MS);
    stop.current = () => window.clearInterval(timer);
  }

  async function newKey() {
    if (view.standbyKeyAt && !window.confirm(t("mealsAuto.standbyKeyConfirm"))) return;
    setBusy(true);
    setNote("");
    const res = await createMealsWorkerKey();
    setBusy(false);
    if (!res.ok) return setNote(server(res.error));
    setKey(res.data.key);
    onView(res.data.view);
  }

  const waText = (s: string) =>
    s === "connected" ? t("mealsAuto.waConnected") : s === "waiting_qr" ? t("mealsAuto.waWaitingQr") : s === "connecting" ? t("mealsAuto.waConnecting") : s === "logged_out" ? t("mealsAuto.waLoggedOut") : t("mealsAuto.waUnknown");
  const standby = workers.find((w) => w.workerId === STANDBY_WORKER);
  return (
    <div className="grid gap-2 border-t border-line pt-3 text-sm" data-testid="meals-workers">
      <h3 className="font-bold">{t("mealsAuto.workersTitle")}</h3>
      <ul className="grid gap-1">
        {workers.map((w) => (
          <li key={w.workerId} className={w.alive ? "" : "text-late-ink"} data-testid={`meals-worker-${w.workerId}`}>
            <span className="font-semibold" dir="ltr">
              {w.workerId}
            </span>
            {` (${w.role === "standby" ? t("mealsAuto.workerStandby") : t("mealsAuto.workerPrimary")}) · `}
            {w.minutes === null ? t("mealsAuto.workerNever") : w.alive ? t("mealsAuto.workerAlive", { n: w.minutes }) : t("mealsAuto.workerDown", { at: fmtDateTime(w.okAt) })}
            {` · ${waText(w.waState)}`}
            {w.version ? <span className="text-muted" dir="ltr">{` · ${w.version}`}</span> : null}
            {view.canEdit && w.waState === "connected" && w.alive ? <WorkerTestSend worker={w.workerId} view={view} onView={onView} /> : view.tests.some((x) => x.workerId === w.workerId) ? <TestResult test={view.tests.find((x) => x.workerId === w.workerId)!} /> : null}
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted">{t("mealsAuto.standbyRule")}</p>
      <PrimarySwitch view={view} onView={onView} />
      {!standby ? <p className="text-muted">{view.standbyKeyAt ? t("mealsAuto.standbyKeyAt", { at: fmtDateTime(view.standbyKeyAt) }) : t("mealsAuto.standbyNone")}</p> : null}
      {target ? (
        <div className="grid gap-2">
          {pairing !== "on" ? (
            <div>
              <button type="button" className={GOLD} onClick={pair}>
                {t("mealsAuto.qrShow")}
              </button>
            </div>
          ) : null}
          {pairing === "on" ? (
            <div className="grid justify-items-start gap-2" role="status">
              <p>{t("mealsAuto.qrHow")}</p>
              {svg ? (
                <div className="w-64 max-w-full rounded-lg bg-white p-2" data-testid="meals-qr" dangerouslySetInnerHTML={{ __html: svg }} />
              ) : (
                <p className="text-muted">{t("mealsAuto.qrWaiting", { id: target.workerId })}</p>
              )}
            </div>
          ) : null}
          {pairing === "done" ? <p className="font-semibold" role="status">{t("mealsAuto.qrDone")}</p> : null}
          {pairing === "expired" ? <p className="text-late-ink" role="status">{t("mealsAuto.qrExpired")}</p> : null}
        </div>
      ) : null}
      {view.canEdit ? (
        <div className="grid gap-2">
          <div>
            <button type="button" className={GOLD} disabled={busy} onClick={() => void newKey()}>
              {view.standbyKeyAt ? t("mealsAuto.standbyKeyNew") : t("mealsAuto.standbyKey")}
            </button>
          </div>
          {key ? (
            <div className="grid gap-1">
              <p className="font-semibold">{t("mealsAuto.standbyKeyShown")}</p>
              <code className="select-all break-all rounded-lg border border-line p-2" dir="ltr" data-testid="meals-worker-key">
                {key}
              </code>
            </div>
          ) : null}
          {key || !standby ? (
            <div className="grid gap-1">
              <p>{t("mealsAuto.standbyInstall")}</p>
              <code className="select-all break-all rounded-lg border border-line p-2 text-xs" dir="ltr">
                {INSTALL_LINE}
              </code>
            </div>
          ) : null}
        </div>
      ) : null}
      {note ? <p>{note}</p> : null}
    </div>
  );
}

/**
 * GOLD FLOW Server as the meals WhatsApp primary (integration 10.12.2026, rules/primary-cutover.ts): the mode in one line, and for the
 * owner the switch (asks for a reason). The bots' computer is never switched off: it becomes the standby.
 */
function PrimarySwitch({ view, onView }: { view: MealsAutomationView; onView: (v: MealsAutomationView) => void }) {
  const { t, server } = useT();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const p = view.primary;
  const whyText = p.why.map((w) => (w === "no-server" ? t("mealsAuto.primaryNoServer") : w === "not-connected" ? t("mealsAuto.primaryNotConnected") : t("mealsAuto.primaryNoTest"))).join(" · ");
  async function flip(live: boolean) {
    const reason = window.prompt(live ? t("mealsAuto.primaryReasonLive") : t("mealsAuto.primaryReasonUndo"));
    if (!reason?.trim()) return;
    setBusy(true);
    setNote("");
    const res = await setMealsPrimary({ data: { live, reason } });
    setBusy(false);
    if (!res.ok) return setNote(server(res.error));
    onView(res.data);
  }
  return (
    <div className="grid gap-1" data-testid="meals-primary">
      <p className="font-semibold">
        {p.mode === "live" ? t("mealsAuto.primaryLive") : p.mode === "parity" ? t("mealsAuto.primaryParity") : t("mealsAuto.primaryWatch")}
      </p>
      {p.mode === "watch" && whyText ? <p className="text-xs text-muted">{whyText}</p> : null}
      {view.canEdit && p.mode !== "watch" ? (
        <div>
          <button type="button" className={GOLD} disabled={busy} onClick={() => void flip(p.mode !== "live")}>
            {p.mode === "live" ? t("mealsAuto.primaryUndo") : t("mealsAuto.primaryGo")}
          </button>
        </div>
      ) : null}
      {note ? <p className="text-late-ink">{note}</p> : null}
    </div>
  );
}

function TestResult({ test }: { test: MealsWorkerTest }) {
  const { t } = useT();
  const text =
    test.status === "sent" ? t("mealsAuto.testSent") : test.status === "expired" ? t("mealsAuto.testExpired") : test.status === "failed" ? t("mealsAuto.testFailed", { why: test.error || "?" }) : t("mealsAuto.testPending");
  return (
    <p className={test.status === "failed" || test.status === "expired" ? "text-late-ink" : "text-muted"} role="status" data-testid={`meals-test-result-${test.workerId}`}>
      {`${text} · ${fmtDateTime(test.at)}`}
    </p>
  );
}

/** "הודעת ניסיון" על שורת worker מחובר (הבעלים): מספר נייד, שליחה, והתוצאה מהמסך הקיים (נשאל כל 30 שניות כל עוד היא ממתינה) */
function WorkerTestSend({ worker, view, onView }: { worker: string; view: MealsAutomationView; onView: (v: MealsAutomationView) => void }) {
  const { t, server } = useT();
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState(view.testPhone);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const test = view.tests.find((x) => x.workerId === worker);
  const waiting = test?.status === "pending" || test?.status === "sending";
  // onView is a new function on every render of the parent: keep it out of the effect's deps, or the poll would restart (and load at once) on every update
  const onViewRef = useRef(onView);
  onViewRef.current = onView;

  useEffect(() => {
    if (!waiting) return;
    return startPolling(() => void mealsAutomation().then((res) => res.ok && onViewRef.current(res.data)), LIVE_POLL_MS);
  }, [waiting]);

  async function send() {
    setBusy(true);
    setNote("");
    const res = await sendMealsWorkerTest({ data: { workerId: worker, phone } });
    setBusy(false);
    if (res.ok) {
      onView(res.data);
      setOpen(false);
    } else setNote(server(res.error));
  }

  return (
    <div className="mt-1 grid gap-1" data-testid={`meals-test-${worker}`}>
      {open ? (
        <div className="flex flex-wrap items-center gap-2">
          <input className={`${INPUT} max-w-56`} dir="ltr" inputMode="tel" value={phone} placeholder="050-1234567" aria-label={t("mealsAuto.testPhone")} onChange={(e) => setPhone(e.target.value)} />
          <button type="button" className={GOLD} disabled={busy || !phone.trim()} onClick={() => void send()}>
            {t("mealsAuto.testSend")}
          </button>
        </div>
      ) : (
        <div>
          <button type="button" className="h-9 rounded-lg border border-line px-3 text-sm font-semibold disabled:opacity-50" disabled={waiting} onClick={() => setOpen(true)}>
            {t("mealsAuto.testButton")}
          </button>
        </div>
      )}
      {note ? <p className="text-late-ink">{note}</p> : null}
      {test ? <TestResult test={test} /> : null}
    </div>
  );
}

/** ייבוא חד־פעמי של מה שבוט הארוחות אסף ואין באתר (דמי משלוח, אינדקס כתב היד): בדיקה, תצוגה, ורק אז כתיבה */
function BotImport() {
  const { t, server } = useT();
  const [kind, setKind] = useState<MealsImportKind>("fees");
  const [text, setText] = useState("");
  const [preview, setPreview] = useState<MealsImportPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");

  async function check(fileText: string) {
    setBusy(true);
    setNote("");
    const res = await previewMealsImport({ data: { kind, text: fileText } });
    setBusy(false);
    if (!res.ok) return setNote(server(res.error));
    setPreview(res.data);
  }

  async function write() {
    if (!preview) return;
    setBusy(true);
    const res = await runMealsImport({ data: { kind, text, fingerprint: preview.fingerprint } });
    setBusy(false);
    if (!res.ok) return setNote(server(res.error));
    setPreview(null);
    setNote(t("mealsAuto.importDone", { n: res.data.written ?? 0 }));
  }

  return (
    <div className="grid gap-2 border-t border-line pt-3" data-testid="meals-import">
      <h3 className="text-sm font-bold">{t("mealsAuto.importTitle")}</h3>
      <p className="text-xs text-muted">{t("mealsAuto.importHint")}</p>
      <div className="flex flex-wrap items-center gap-2">
        <select className="h-11 rounded-lg border border-line bg-card px-2" value={kind} onChange={(e) => (setKind(e.target.value as MealsImportKind), setPreview(null))}>
          <option value="fees">{t("mealsAuto.importFees")}</option>
          <option value="handwriting">{t("mealsAuto.importHandwriting")}</option>
          <option value="manual">{t("mealsAuto.importManual")}</option>
        </select>
        <input
          type="file"
          accept=".csv,.json,text/csv,application/json"
          disabled={busy}
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            void f.text().then((body) => {
              setText(body);
              void check(body);
            });
          }}
        />
      </div>
      {kind === "manual" ? <p className="text-xs text-muted">{t("mealsAuto.importManualHint")}</p> : null}
      {preview ? (
        <div className="grid gap-1 text-sm" role="status">
          <p className="font-semibold">{t("mealsAuto.importPreview", { add: preview.add, same: preview.same, conflicts: preview.conflicts.length })}</p>
          {preview.errors.map((e, i) => <p key={`e${i}`} className="text-late-ink">{e}</p>)}
          {preview.conflicts.map((c, i) => <p key={`c${i}`} className="text-late-ink">{c}</p>)}
          {preview.warnings.map((w, i) => <p key={`w${i}`} className="text-muted">{w}</p>)}
          {preview.portions.map((d) => (
            <p key={`p${d.day}`} className="text-late-ink">
              {t("mealsAuto.importPortions", { day: d.day, file: d.file, site: d.site })}
            </p>
          ))}
          <ul className="max-h-48 overflow-y-auto text-muted">{preview.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
          {preview.add > 0 && !preview.errors.length ? (
            <div>
              <button type="button" className={GOLD} disabled={busy} onClick={() => void write()}>
                {t("mealsAuto.importRun", { n: preview.add })}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
      {note ? <p className="text-sm">{note}</p> : null}
    </div>
  );
}
