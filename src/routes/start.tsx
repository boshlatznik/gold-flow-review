/**
 * /start — מפעל לקוח חדש פותח את GOLD FLOW בעצמו (הבעלים 8.12.2026; docs/platform/22-self-service-onboarding.md §2). השלבים ומספרם —
 * rules/onboarding.ts START_STEPS (11 מאז 13.12: נוספו "המפעל במסמכים" ו"מספור" אחרי הייבוא). אחרי כל שלב הטיוטה נשמרת בשרת
 * (api/onboarding.ts) — רענון, מכשיר אחר או כניסה מחדש ממשיכים מאותה נקודה, והשעון של 30 הדקות לא מתאפס.
 * הפתיחה עצמה — טרנזקציה אחת בשרת; אחריה כרטיסי כניסה לצוות (להדפסה, פעם אחת) והצעד הראשון: פקע ראשונה.
 * כל טקסט דרך t() (he / en / th / hi), והכיוון מתחלף עם השפה.
 */
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { BarButton, Brand, Note, TextInput } from "@/components/mes-ui";
import { authClient, signOut } from "@/lib/auth/client";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { printAfterPaint } from "@/lib/next-paint";
import { GuestLangProvider, READY_LANGS, useT } from "@/lib/i18n";
import type { MessageKey } from "@/lib/i18n/he";
import { langInfo, type Lang } from "@/lib/i18n/types";
import { FieldsStep } from "@/components/setup/fields-step";
import { setupGuideHref } from "@/lib/mes/rules/learn";
import { ImportStep } from "@/components/setup/import-step";
import { countrySelectable, dateFormatOfCountry, vatOfCountry } from "@/lib/mes/rules/plant-locale";
import { DATE_FORMATS, datePattern, isDateFormat, ymdShown } from "@/lib/mes/rules/dates";

import { PrintersStep } from "@/components/setup/printers-step";
import { ServerStep } from "@/components/setup/server-step";
import { NumberingStep } from "@/components/setup/numbering-step";
import { PlantProfileStep } from "@/components/plant-profile-settings";
import { SupportHelp } from "@/components/support-help";
import { WorkHoursCard } from "@/components/work-hours-card";
import { StepTrouble } from "@/components/support-trouble";
import { checkInvite, createPendingPlant, finishOnboarding, onboardingState, resendOnboardingVerify, saveOnboardingStep, startOnboarding, type LoginCard, type StartState } from "@/lib/mes/api";
import {
  countryOf,
  LOGO_MAX,
  rowKey,
  SHIP,
  START_COUNTRIES,
  START_CURRENCIES,
  START_LANGS,
  START_MODULES,
  START_TIME_ZONES,
  stepProblems,
  TEAM_ROLES,
  catalogueStages,
  draftSuppliers,
  NO_SUPPLIER,
  DOCS_STEP,
  FINANCE_SYSTEMS,
  FLOOR_STEP,
  NUMBERING_STEP,
  SERVER_STEP,
  START_STEPS,
  TEAM_STEP,
  type StageDraft,
  type SupplierDraft,
  type StartDraft,
  type StartLang,
} from "@/lib/mes/rules/onboarding";

/** דוגמה בבחירת פורמט התאריך: יום גדול מ־12, כדי שיהיה ברור מה יום ומה חודש */
const DATE_EXAMPLE = "2026-12-31";

export const Route = createFileRoute("/start")({ component: StartPage });

function StartPage() {
  return (
    <GuestLangProvider>
      <StartWizard />
    </GuestLangProvider>
  );
}

type Journey = Extract<StartState, { kind: "journey" }>;

/** הודעה מהשרת: מפתח "start.err.*" — בשפת המסך; אחרת כמו שהיא */
function useErr() {
  const { t } = useT();
  return useCallback((msg: string) => (msg.startsWith("start.err.") ? t(msg as MessageKey) : msg), [t]);
}

const field = "h-11 w-full rounded-lg border border-line bg-card px-3 text-ink outline-none focus:border-muted/60 focus:ring-2 focus:ring-action-tint";

function Frame({ children, step }: { children: ReactNode; step?: number }) {
  const { t, dir, chosen, setLang } = useT();
  // עזרה בכל שלב (הבעלים 9.12): עזרה למסך, העוזר ופתיחת פנייה. לפני ההרשמה — רק העזרה הכתובה
  const { user } = useCurrentUserState();
  useEffect(() => {
    document.title = t("start.title");
  }, [t]);
  return (
    <div dir={dir} lang={chosen} className="min-h-screen bg-paper text-ink">
      <header className="border-b border-line bg-card print:hidden">
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-3">
          <Brand />
          <div className="flex items-center gap-1">
          <SupportHelp screen="/start" step={step} guest={!user} />
          <label className="flex items-center gap-2 text-sm">
            <span className="sr-only">{t("start.screenLang")}</span>
            <select aria-label={t("start.screenLang")} className="h-11 rounded-md border border-line bg-card px-2" value={chosen} onChange={(e) => setLang(e.target.value as Lang)}>
              {READY_LANGS.map((l) => (
                <option key={l} value={l}>
                  {langInfo(l).label}
                </option>
              ))}
            </select>
          </label>
          </div>
        </div>
      </header>
      <main className="mx-auto grid max-w-3xl gap-4 px-4 py-5">
        <div className="grid gap-1 print:hidden">
          <h1 className="text-2xl font-extrabold tracking-tight text-title">{t("start.title")}</h1>
          {step ? <Steps step={step} /> : <p className="text-sm text-muted">{t("start.sub", { n: START_STEPS })}</p>}
          {/* המדריך להקמת מפעל (הבעלים 16.12.2026, הוראות הפעלה לכל התפקידים): הפרק של השלב הזה, בעברית או באנגלית (rules/learn setupGuideHref) */}
          <a href={setupGuideHref(step ?? 0, chosen)} target="_blank" rel="noopener" data-testid="setup-guide" className="w-fit text-sm font-semibold text-action-ink underline">
            {t("start.guide")}
          </a>
        </div>
        {children}
      </main>
    </div>
  );
}

function Steps({ step }: { step: number }) {
  const { t } = useT();
  const names = Array.from({ length: START_STEPS }, (_, i) => `start.step${i + 1}` as MessageKey);
  return (
    <div className="grid gap-2">
      {/* מתחת ל־760 בערך (md): שורה אחת "שלב N מתוך 11 · השם" ופס התקדמות; במחשב — כל השלבים בשמם */}
      <p className="text-sm font-semibold text-muted">
        {t("start.stepOf", { n: step, total: START_STEPS })}
        <span className="md:hidden"> · <b className="text-title">{t(names[step - 1]!)}</b></span>
      </p>
      <div className="h-2 overflow-hidden rounded-full bg-card md:hidden" role="progressbar" aria-valuemin={1} aria-valuemax={START_STEPS} aria-valuenow={step} aria-label={t("start.stepOf", { n: step, total: START_STEPS })}>
        <div className="h-full rounded-full bg-action" style={{ width: `${(step / START_STEPS) * 100}%` }} />
      </div>
      <ol className="hidden grid-cols-11 gap-1 md:grid" aria-label={t("start.stepOf", { n: step, total: START_STEPS })}>
        {names.map((k, i) => (
          <li key={k} title={t(k)} className={`truncate rounded-md px-1 py-1 text-center text-xs font-semibold ${i + 1 < step ? "bg-sand-soft text-run-ink" : i + 1 === step ? "bg-action text-title" : "bg-card text-muted"}`} aria-current={i + 1 === step ? "step" : undefined}>
            {t(k)}
          </li>
        ))}
      </ol>
    </div>
  );
}

function StartWizard() {
  const { t } = useT();
  const err = useErr();
  const { user, isPending } = useCurrentUserState();
  const [state, setState] = useState<StartState | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const res = await onboardingState();
    if (res.ok) {
      setState(res.data);
      setError("");
    } else setError(err(res.error));
  }, [err]);
  useEffect(() => {
    if (isPending) return;
    if (!user) {
      setState(null);
      return;
    }
    void load().catch(() => setError(t("start.err.failed")));
  }, [user, isPending, load, t]);

  if (isPending) return <Frame><p className="py-10 text-center text-muted">{t("start.wait")}</p></Frame>;
  if (!user) return <AccountStep onDone={() => window.location.reload()} />;
  if (!state) return <Frame>{error ? <StepTrouble error={error} step={0} onRetry={() => void load().catch(() => setError(t("start.err.failed")))} /> : <p className="py-10 text-center text-muted">{t("start.wait")}</p>}</Frame>;
  if (state.kind === "member") {
    return (
      <Frame>
        <p>{t("start.member")}</p>
        <a href="/" className="font-semibold text-action-ink">{t("start.toPlant")}</a>
      </Frame>
    );
  }
  if (state.kind === "none") {
    return (
      <Frame>
        <p>{t("start.none")}</p>
        <button type="button" className="min-h-11 justify-self-start font-semibold text-action-ink" onClick={() => void signOut("/start").catch(() => undefined)}>{t("start.signOut")}</button>
      </Frame>
    );
  }
  return <JourneyWizard journey={state} reload={load} />;
}

/* ───────────── שלב 1: החשבון ───────────── */

function AccountStep({ onDone }: { onDone: () => void }) {
  const { t, chosen } = useT();
  const err = useErr();
  const [mode, setMode] = useState<"up" | "in">("up");
  const [form, setForm] = useState({ name: "", email: "", password: "", consent: false, website: "" });
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  // Vercel BotID: האתגר הבלתי נראה מצורף רק לבקשת ההרשמה (startOnboarding), כמו הדלת של הניסיון
  useEffect(() => {
    if (!import.meta.env.PROD) return;
    void import("botid/client/core").then(({ initBotId }) => initBotId({ protect: [{ path: startOnboarding.url, method: "POST" }] })).catch(() => undefined);
  }, []);
  const set = (k: keyof typeof form, v: string | boolean) => setForm((cur) => ({ ...cur, [k]: v }));
  // הפתיחה בהזמנה בלבד (הבעלים 9.12): הקישור מבעל הפלטפורמה — /start?invite=inv_…. בלעדיו אין הרשמה, רק כניסה למסע שכבר נפתח
  const invite = useMemo(() => (typeof window === "undefined" ? "" : (new URLSearchParams(window.location.search).get("invite") ?? "")), []);
  const [inv, setInv] = useState<{ hint: string; packageName: string } | null>(null);
  const [invErr, setInvErr] = useState("");
  useEffect(() => {
    if (!invite) return;
    void checkInvite({ data: { token: invite } })
      .then((r) => (r.ok ? setInv(r.data) : setInvErr(err(r.error))))
      .catch(() => setInvErr(t("start.err.failed")));
  }, [invite, err, t]);
  const invited = Boolean(invite && inv && !invErr);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      if (mode === "up") {
        const res = await startOnboarding({ data: { ...form, lang: chosen, invite } });
        if (!res.ok) {
          setError(err(res.error));
          return;
        }
      }
      const { error: signError } = await authClient.signIn.email({ email: form.email.trim(), password: form.password });
      if (signError) {
        setError(t("start.err.badLogin"));
        return;
      }
      onDone();
    } catch {
      setError(t("start.err.failed"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Frame step={1}>
      <p className="text-sm text-muted">{t("start.sub", { n: START_STEPS })}</p>
      {mode === "up" && !invited ? (
        <div className="grid gap-2 rounded-xl border border-line bg-card p-4" data-testid="start-invite-only">
          <b className="text-title">{t("start.inviteOnly")}</b>
          <p className="text-sm text-muted">{invErr || (invite && !inv ? t("start.wait") : t("start.inviteOnlyHint"))}</p>
          <button type="button" className="min-h-11 justify-self-start text-sm font-semibold text-action-ink" onClick={() => { setMode("in"); setError(""); }}>
            {t("start.haveAccount")}
          </button>
        </div>
      ) : null}
      {mode === "up" && invited && (inv?.hint || inv?.packageName) ? (
        <p className="text-sm" data-testid="start-invited">{t("start.invitedFor", { name: inv?.hint || "—", pkg: inv?.packageName || "—" })}</p>
      ) : null}
      {mode === "up" && !invited ? null : (
      <form onSubmit={(e) => void submit(e)} className="grid gap-3 rounded-xl border border-line bg-card p-4" aria-label={mode === "up" ? t("start.signUp") : t("start.signIn")}>
        {mode === "up" ? (
          <label className="grid gap-1 text-sm font-semibold">
            {t("start.name")}
            <TextInput value={form.name} onChange={(e) => set("name", e.target.value)} autoComplete="name" required />
          </label>
        ) : null}
        <label className="grid gap-1 text-sm font-semibold">
          {t("start.email")}
          <TextInput type="email" dir="ltr" value={form.email} onChange={(e) => set("email", e.target.value)} autoComplete="email" required />
        </label>
        <label className="grid gap-1 text-sm font-semibold">
          {t("start.password")}
          <TextInput type="password" dir="ltr" value={form.password} onChange={(e) => set("password", e.target.value)} autoComplete={mode === "up" ? "new-password" : "current-password"} required minLength={mode === "up" ? 8 : undefined} />
        </label>
        {/* מלכודת לרובוטים — אדם לא רואה את השדה */}
        <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden className="absolute -left-[9999px] h-0 w-0 opacity-0" value={form.website} onChange={(e) => set("website", e.target.value)} />
        {mode === "up" ? (
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1 size-4" checked={form.consent} onChange={(e) => set("consent", e.target.checked)} />
            <span>{t("start.consent")}</span>
          </label>
        ) : null}
        {/* העוזר וספק ה־AI (הבעלים 9.12; components/support-help.tsx) — בתנאים של שלב 1 */}
        {mode === "up" ? <p className="text-xs text-muted" data-testid="start-ai-terms">{t("start.aiTerms")}</p> : null}
        <StepTrouble error={error} step={1} guest />
        <BarButton type="submit" disabled={busy}>{busy ? t("start.wait") : mode === "up" ? t("start.signUp") : t("start.signIn")}</BarButton>
        <button type="button" className="min-h-11 justify-self-center text-sm font-semibold text-action-ink" onClick={() => { setMode(mode === "up" ? "in" : "up"); setError(""); }}>
          {mode === "up" ? t("start.haveAccount") : t("start.newAccount")}
        </button>
      </form>
      )}
    </Frame>
  );
}

/* ───────────── שלבים 2–5 ───────────── */

/** שלבים שאפשר לדלג עליהם כשנכשלו, ולחזור מרשימת הצעדים במסך הבית: שדות, מדפסות, קליטה, מסמכים, מספור (לא חוסמים את פתיחת המפעל) */
const SKIPPABLE_STEPS = [4, 6, 7, DOCS_STEP, NUMBERING_STEP];

function minutesLeft(j: Journey, skew: number): number {
  return Math.ceil((new Date(j.deadlineAt).getTime() - (Date.now() + skew)) / 60_000);
}

function JourneyWizard({ journey, reload }: { journey: Journey; reload: () => Promise<void> }) {
  const { t, chosen, setLang } = useT();
  const err = useErr();
  const [draft, setDraft] = useState<StartDraft>(journey.draft);
  const [step, setStep] = useState(journey.step);
  // נוצר בסוף שלב 3 (ממתין): שלבים 4–5 כותבים אליו, והתחנות כבר בו
  const [plantId, setPlantId] = useState(journey.plantId);
  const [stationIds, setStationIds] = useState(journey.stationIds);
  // שלב 5 מומלץ בחום: ממשיכים כשהשרת אמר hello, או כשבחרו במפורש "להמשיך בלי שרת, בינתיים" (השרת בודק שוב — serverGate)
  const [server, setServer] = useState({ ready: false, installable: true });
  const onServer = useCallback((st: { ready: boolean; installable: boolean }) => setServer((cur) => (cur.ready === st.ready && cur.installable === st.installable ? cur : st)), []);
  const serverOk = server.ready || draft.serverLater;
  const [resumed] = useState(journey.step > 2 || Boolean(journey.draft.factory.name));
  const [problems, setProblems] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ cards: LoginCard[] } | null>(null);
  const [info, setInfo] = useState("");
  // השעון מהשרת (לא משעון המכשיר)
  const skew = useMemo(() => new Date(journey.now).getTime() - Date.now(), [journey.now]);
  const [, tick] = useState(0);
  useEffect(() => {
    const id = window.setInterval(() => tick((n) => n + 1), 30_000);
    return () => window.clearInterval(id);
  }, []);
  // שפת האשף נבחרה בהרשמה: אותה שפה גם במכשיר אחר
  useEffect(() => {
    if (journey.lang !== chosen && (START_LANGS as readonly string[]).includes(journey.lang)) setLang(journey.lang as Lang);
    // רק בטעינה הראשונה
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // המפעל כבר נפתח (רענון אחרי הפתיחה) — למסך הבית
  useEffect(() => {
    if (journey.ready && !done) window.location.assign("/");
  }, [journey.ready, done]);

  // "נסו שוב" בשלב שנכשל: אותה פעולה שוב (מעבר שלב או "פתיחת המפעל")
  const [lastTry, setLastTry] = useState<{ kind: "go"; to: number } | { kind: "finish" } | null>(null);
  async function go(to: number) {
    setLastTry({ kind: "go", to });
    setError("");
    const now = stepProblems(step, draft, journey.email);
    if (to > step && now.length) {
      setProblems(now);
      return;
    }
    setProblems([]);
    setBusy(true);
    try {
      const res = await saveOnboardingStep({ data: { step: to, draft, lang: chosen } });
      if (!res.ok) return setError(err(res.error));
      // סוף שלב 3: המפעל נוצר (ממתין — לא בשימוש עד "פתיחת המפעל"), כי שלבים 4–5 כותבים אליו. מייל מאושר — חובה
      if (step === FLOOR_STEP && to > step && !plantId) {
        const made = await createPendingPlant();
        if (!made.ok) return setError(err(made.error));
        setPlantId(made.data.plantId);
        setStationIds(made.data.stationIds);
      }
      // השרת עצר בשלב 5 (השרת של המפעל עוד לא התחבר)
      if (to > step && step === SERVER_STEP && res.data.step <= SERVER_STEP) return setError(t("start.err.serverFirst"));
      setStep(to > step ? Math.max(res.data.step, to) : to);
    } catch {
      setError(t("start.err.failed"));
    } finally {
      setBusy(false);
    }
  }

  async function finish() {
    setLastTry({ kind: "finish" });
    setError("");
    setBusy(true);
    try {
      const saved = await saveOnboardingStep({ data: { step: START_STEPS, draft, lang: chosen } });
      if (!saved.ok) {
        setError(err(saved.error));
        return;
      }
      const res = await finishOnboarding();
      if (!res.ok) setError(err(res.error));
      else setDone({ cards: res.data.cards });
    } catch {
      setError(t("start.err.failed"));
    } finally {
      setBusy(false);
    }
  }

  async function resend() {
    setInfo("");
    setError("");
    const res = await resendOnboardingVerify();
    if (!res.ok) setError(err(res.error));
    else setInfo(res.data.sent ? t("start.verifyResent") : t("start.verified"));
  }

  if (done) return <DoneScreen cards={done.cards} />;
  const left = minutesLeft(journey, skew);
  return (
    <Frame step={step}>
      <p className="text-sm font-semibold text-muted" aria-live="polite">⏱ {left > 0 ? t("start.minutesLeft", { n: left }) : t("start.overTime")}</p>
      {resumed && step > 2 ? <Note text={t("start.resumed")} /> : null}
      {!journey.emailVerified ? (
        <div className="grid gap-2 rounded-lg border border-line border-s-4 border-s-setup bg-card px-3 py-2 text-sm" role="status">
          <span>{t("start.verifySent", { email: journey.email })}</span>
          <span className="flex flex-wrap gap-3">
            <button type="button" className="min-h-11 font-semibold text-action-ink" onClick={() => void resend()}>{t("start.verifyResend")}</button>
            <button type="button" className="min-h-11 font-semibold text-action-ink" onClick={() => void reload()}>{t("start.verifyRefresh")}</button>
          </span>
          {info ? <span>{info}</span> : null}
        </div>
      ) : null}
      <section className="grid gap-4 rounded-xl border border-line bg-card p-4">
        {step === 2 ? <FactoryStep draft={draft} setDraft={setDraft} /> : null}
        {step === 3 ? plantId ? <SavedStations draft={draft} /> : <ProductionStep draft={draft} setDraft={setDraft} /> : null}
        {/* שלבים 4–5: רכיבים של בונים אחרים, כותבים למפעל הממתין */}
        {/* בונה H: שומר כל תחנה בכפתור שלה, ואז onSaved — ממשיכים לשלב 5 */}
        {step === 4 && plantId ? <FieldsStep centerIds={stationIds} onSaved={() => void go(SERVER_STEP)} onBack={() => void go(FLOOR_STEP)} /> : null}
        {step === SERVER_STEP && plantId ? <ServerStep later={draft.serverLater} noPc={draft.serverNoPc} setSkip={(later, noPc) => setDraft((d) => ({ ...d, serverLater: later || noPc, serverNoPc: noPc }))} onState={onServer} lang={draft.factory.lang} /> : null}
        {/* בונה G: לא חוסם (תחנה בלי מדפסת מדפיסה אחר כך) */}
        {step === 6 && plantId ? <PrintersStep embedded /> : null}
        {step === 7 && plantId ? <ImportStep plantId={plantId} lang={chosen} /> : null}
        {/* שלב 8 (13.12): המפעל במסמכים — אותו טופס של ניהול ← פרטי המפעל במסמכים; שמירה ממשיכה לשלב הבא. "המשך" בלי שמירה — הפריט נשאר פתוח ברשימה */}
        {step === DOCS_STEP && plantId ? (
          <div className="grid gap-2" data-testid="start-docs-step">
            <h2 className="font-bold text-title">{t("start.step8")}</h2>
            <p className="text-sm text-muted">{t("start.docsHint")}</p>
            <PlantProfileStep onDone={() => void go(NUMBERING_STEP)} />
          </div>
        ) : null}
        {/* שלב 9 (13.12): מספור — כל סדרה נשמרת בכפתור שלה; "המשך" = מתחילים מ־1 */}
        {step === NUMBERING_STEP && plantId ? (
          <div className="grid gap-2" data-testid="start-numbering-step">
            <h2 className="font-bold text-title">{t("start.step9")}</h2>
            <p className="text-sm text-muted">{t("start.numberingHint")}</p>
            <NumberingStep plantId={plantId} />
          </div>
        ) : null}
        {step === TEAM_STEP ? <TeamStep draft={draft} setDraft={setDraft} ownerName={journey.name} /> : null}
        {step === START_STEPS ? <ModulesStep draft={draft} setDraft={setDraft} plantId={plantId} /> : null}
        {problems.length ? (
          <ul className="grid gap-1 rounded-lg border border-line border-s-4 border-s-late bg-card px-3 py-2 text-sm" role="alert">
            {problems.map((p) => <li key={p}>{t(p as MessageKey)}</li>)}
          </ul>
        ) : null}
        {/* שלב שנכשל (הבעלים 9.12): התקלה במילים פשוטות, נסו שוב, העוזר, פנייה (נפתחת לבד), ובשלבים שלא חוסמים — להמשיך ולחזור אחר כך */}
        <StepTrouble
          error={error}
          step={step}
          onRetry={lastTry ? () => void (lastTry.kind === "finish" ? finish() : go(lastTry.to)) : undefined}
          onNext={plantId && SKIPPABLE_STEPS.includes(step) && step < START_STEPS ? () => { setError(""); setStep(step + 1); } : null}
        />
        <div className="flex flex-wrap items-center justify-between gap-2">
          {step > 2 ? <BarButton tone="deep" disabled={busy} onClick={() => void go(step - 1)}>{t("start.back")}</BarButton> : <span />}
          {step < START_STEPS ? (
            <BarButton disabled={busy || (step === SERVER_STEP && !serverOk)} onClick={() => void go(step + 1)}>{busy ? t("start.wait") : t("start.next")}</BarButton>
          ) : (
            <BarButton disabled={busy || !journey.emailVerified} onClick={() => void finish()}>{busy ? t("start.opening") : t("start.open")}</BarButton>
          )}
        </div>
        {(step === START_STEPS || (step === FLOOR_STEP && !plantId)) && !journey.emailVerified ? <p className="text-sm text-muted">{t(step === FLOOR_STEP ? "start.verifyBeforePlant" : "start.verifyFirstHint")}</p> : null}
      </section>
    </Frame>
  );
}

type StepProps = { draft: StartDraft; setDraft: (fn: (d: StartDraft) => StartDraft) => void };

function FactoryStep({ draft, setDraft }: StepProps) {
  const { t } = useT();
  const [logoError, setLogoError] = useState("");
  const f = draft.factory;
  const set = (patch: Partial<StartDraft["factory"]>) => setDraft((d) => ({ ...d, factory: { ...d.factory, ...patch } }));
  function pickCountry(id: string) {
    const c = countryOf(id);
    // רק ישראל נבחרת כרגע (rules/plant-locale.ts SELECTABLE_COUNTRIES); השאר מוצגות "בקרוב"
    if (!countrySelectable(id)) return;
    set(c ? { country: id, currency: c.currency, timeZone: c.timeZone, lang: c.lang } : { country: id });
  }
  function pickLogo(file: File | undefined) {
    setLogoError("");
    if (!file) return;
    if (!/^image\/(png|jpe?g|webp)$/.test(file.type)) return setLogoError(t("start.logoBadType"));
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result ?? "");
      if (url.length > LOGO_MAX) return setLogoError(t("start.logoTooBig"));
      set({ logo: url });
    };
    reader.readAsDataURL(file);
  }
  const zones = START_TIME_ZONES.includes(f.timeZone) || !f.timeZone ? START_TIME_ZONES : [f.timeZone, ...START_TIME_ZONES];
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <label className="grid gap-1 text-sm font-semibold md:col-span-2">
        {t("start.factoryName")}
        <TextInput value={f.name} onChange={(e) => set({ name: e.target.value })} maxLength={80} />
      </label>
      <label className="grid gap-1 text-sm font-semibold">
        {t("start.country")}
        <select className={field} value={f.country} onChange={(e) => pickCountry(e.target.value)}>
          {START_COUNTRIES.map((c) => (
            <option key={c.id} value={c.id} disabled={!countrySelectable(c.id)}>
              {t(`start.country.${c.id}` as MessageKey)}
              {countrySelectable(c.id) ? "" : ` — ${t("start.country.soonTag")}`}
            </option>
          ))}
        </select>
        <span className="text-xs font-normal text-muted">{t("start.country.soon")} · {t("start.vatLine", { pct: String(Math.round(vatOfCountry(f.country) * 100)) })}</span>
      </label>
      <label className="grid gap-1 text-sm font-semibold">
        {t("start.lang")}
        <select className={field} value={f.lang} onChange={(e) => set({ lang: e.target.value as StartLang })}>
          {START_LANGS.map((l) => <option key={l} value={l}>{langInfo(l).label}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm font-semibold">
        {t("start.currency")}
        <select className={field} dir="ltr" value={f.currency} onChange={(e) => set({ currency: e.target.value })}>
          {START_CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </label>
      <label className="grid gap-1 text-sm font-semibold">
        {t("start.timeZone")}
        <select className={field} dir="ltr" value={f.timeZone} onChange={(e) => set({ timeZone: e.target.value })}>
          {zones.map((z) => <option key={z} value={z}>{z}</option>)}
        </select>
      </label>
      {/* פורמט התאריך (הבעלים 16.12): ריק = לפי המדינה. לא לפי הדפדפן — Chrome באנגלית הציג MM/DD בישראל */}
      <label className="grid gap-1 text-sm font-semibold">
        {t("start.dateFormat")}
        <select className={field} value={f.dateFormat} onChange={(e) => set({ dateFormat: isDateFormat(e.target.value) ? e.target.value : "" })} data-testid="start-date-format">
          <option value="">{t("start.dateFormat.auto", { example: ymdShown(DATE_EXAMPLE, dateFormatOfCountry(f.country)) })}</option>
          {DATE_FORMATS.map((d) => <option key={d} value={d}>{`${datePattern(d)} — ${ymdShown(DATE_EXAMPLE, d)}`}</option>)}
        </select>
        <span className="text-xs font-normal text-muted">{t("start.dateFormat.hint")}</span>
      </label>
      <div className="grid gap-2 text-sm md:col-span-2">
        <span className="font-semibold">{t("start.logo")}</span>
        <div className="flex flex-wrap items-center gap-3">
          {f.logo ? <img src={f.logo} alt="" className="h-14 max-w-40 rounded border border-line object-contain" /> : null}
          <label className="inline-flex min-h-11 cursor-pointer items-center rounded-lg border border-line bg-card px-3 font-semibold">
            {t("start.logoPick")}
            <input type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => pickLogo(e.target.files?.[0])} />
          </label>
          {f.logo ? <button type="button" className="min-h-11 font-semibold text-action-ink" onClick={() => set({ logo: "" })}>{t("start.logoRemove")}</button> : null}
        </div>
        <Note text={logoError} />
      </div>
    </div>
  );
}

function ProductionStep({ draft, setDraft }: StepProps) {
  const { t } = useT();
  const stageName = (id: string) => t(`start.stage.${id}` as MessageKey);
  const machineOf = (stage: string, n: number) => t("start.machine.default", { stage }).replace(/1$/, String(n));
  // הבעלים 9.12: בלי תבניות — הרשימה נפתחת עם כל התחנות שהמערכת מכירה, ומוחקים את מה שלא רלוונטי
  useEffect(() => {
    if (draft.stages.length === 0) setDraft((d) => (d.stages.length ? d : { ...d, stages: catalogueStages(stageName, (id) => machineOf(stageName(id), 1)) }));
    // רק כשהרשימה ריקה (פעם ראשונה)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draft.stages.length]);
  const setStages = (fn: (list: StageDraft[]) => StageDraft[]) => setDraft((d) => ({ ...d, stages: fn(d.stages) }));
  const patch = (key: string, p: Partial<StageDraft>) => setStages((list) => list.map((s) => (s.key === key ? { ...s, ...p } : s)));
  function move(key: string, by: -1 | 1) {
    setStages((list) => {
      const i = list.findIndex((s) => s.key === key);
      const j = i + by;
      // "ממתין למשלוח" תמיד אחרון
      if (i < 0 || j < 0 || j >= list.length || list[j]!.id === SHIP || list[i]!.id === SHIP) return list;
      const out = [...list];
      [out[i], out[j]] = [out[j]!, out[i]!];
      return out;
    });
  }
  function addStage() {
    const name = t("start.newStage");
    const row: StageDraft = { key: rowKey(), id: "", name, machines: [{ key: rowKey(), name: machineOf(name, 1) }], outsource: false, boxLabels: false, supplier: { ...NO_SUPPLIER } };
    setStages((list) => {
      const ship = list.findIndex((s) => s.id === SHIP);
      return ship < 0 ? [...list, row] : [...list.slice(0, ship), row, ...list.slice(ship)];
    });
  }
  const only = draft.stages.length <= 1;
  return (
    <div className="grid gap-3">
      <h2 className="font-bold text-title">{t("start.stages")}</h2>
      <p className="text-sm text-muted">{t("start.stagesHint")}</p>
      <ol className="grid gap-2">
        {draft.stages.map((s, i) => (
          <li key={s.key} className="grid gap-2 rounded-lg border border-line p-2" aria-label={s.name}>
            <div className="flex flex-wrap items-center gap-2">
              <span className="w-6 text-center text-sm font-bold text-muted">{i + 1}</span>
              <input aria-label={t("start.stageName")} className={`${field} min-w-0 flex-1`} value={s.name} maxLength={40} onChange={(e) => patch(s.key, { name: e.target.value })} />
              {s.id === SHIP ? (
                <span className="text-xs text-muted">{t("start.fixedStage")}</span>
              ) : (
                <span className="flex w-full flex-nowrap items-center gap-1 md:w-auto">
                  <label className="flex min-h-11 items-center gap-1 rounded border border-line px-1.5 text-xs">
                    <input type="checkbox" className="size-4" checked={s.boxLabels} onChange={(e) => patch(s.key, { boxLabels: e.target.checked })} />
                    {t("start.boxLabels")}
                  </label>
                  <label className="flex min-h-11 items-center gap-1 rounded border border-line px-1.5 text-xs">
                    <input type="checkbox" className="size-4" checked={s.outsource} onChange={(e) => patch(s.key, { outsource: e.target.checked })} />
                    {t("start.outsource")}
                  </label>
                  <button type="button" className="min-h-11 min-w-11 rounded border border-line px-2 text-xs" aria-label={t("start.up")} onClick={() => move(s.key, -1)}>↑</button>
                  <button type="button" className="min-h-11 min-w-11 rounded border border-line px-2 text-xs" aria-label={t("start.down")} onClick={() => move(s.key, 1)}>↓</button>
                  <button type="button" disabled={only} className="min-h-11 min-w-11 rounded border border-line px-2 text-sm font-bold text-late-ink disabled:opacity-40" aria-label={`${t("start.removeStage")}: ${s.name}`} title={t("start.removeStage")} onClick={() => setStages((list) => list.filter((x) => x.key !== s.key))}>×</button>
                </span>
              )}
            </div>
            {s.outsource && s.id !== SHIP ? <SupplierPick value={s.supplier} known={draftSuppliers(draft.stages.filter((x) => x.key !== s.key))} onChange={(supplier) => patch(s.key, { supplier })} /> : null}
            <div className="grid gap-1 ps-8">
              <span className="text-xs font-semibold text-muted">{t("start.machines")}</span>
              <ul className="flex flex-wrap gap-2">
                {s.machines.map((m) => (
                  <li key={m.key} className="flex items-center gap-1 rounded-lg border border-line bg-paper ps-1">
                    <input aria-label={t("start.machineName")} className="h-11 w-40 min-w-0 rounded-md bg-transparent px-2 text-sm text-ink outline-none focus:ring-2 focus:ring-action-tint" value={m.name} maxLength={40} onChange={(e) => patch(s.key, { machines: s.machines.map((x) => (x.key === m.key ? { ...x, name: e.target.value } : x)) })} />
                    <button type="button" className="min-h-11 min-w-11 px-2 text-sm font-bold text-muted" aria-label={`${t("start.removeMachine")}: ${m.name}`} title={t("start.removeMachine")} onClick={() => patch(s.key, { machines: s.machines.filter((x) => x.key !== m.key) })}>×</button>
                  </li>
                ))}
                <li>
                  <button type="button" className="h-11 rounded-lg border border-dashed border-line px-3 text-sm font-semibold text-action-ink" aria-label={`${t("start.addMachine")}: ${s.name}`} onClick={() => patch(s.key, { machines: [...s.machines, { key: rowKey(), name: machineOf(s.name, s.machines.length + 1) }] })}>
                    {t("start.addMachine")}
                  </button>
                </li>
              </ul>
            </div>
          </li>
        ))}
      </ol>
      <button type="button" className="min-h-11 justify-self-start rounded-lg border border-dashed border-line px-3 text-sm font-semibold text-action-ink" onClick={addStage}>
        {t("start.addOtherStage")}
      </button>
    </div>
  );
}

/**
 * הספק של תחנה "אצל ספק" (הבעלים 9.12): ספק שכבר הוקלד בתחנה אחרת, או "ספק חדש" — שם, טלפון ומייל במקום. נוצר בסוף שלב 3 (partners),
 * ונשמר כברירת המחדל של התחנה. למפעל חדש אין עדיין ספקים אחרים
 */
function SupplierPick({ value, known, onChange }: { value: SupplierDraft; known: SupplierDraft[]; onChange: (v: SupplierDraft) => void }) {
  const { t } = useT();
  const picked = known.find((k) => k.name.toLowerCase() === value.name.toLowerCase());
  const [fresh, setFresh] = useState(!picked && Boolean(value.name));
  const mode = picked && !fresh ? picked.name : fresh || !known.length ? "_new" : "";
  return (
    <div className="grid gap-2 rounded-lg border border-line bg-paper p-2 md:ms-8" aria-label={t("start.supplier")}>
      {known.length ? (
        <label className="grid gap-1 text-xs font-semibold">
          {t("start.supplier")}
          <select
            className={field}
            value={mode}
            onChange={(e) => {
              if (e.target.value === "_new") {
                setFresh(true);
                onChange({ ...NO_SUPPLIER });
              } else {
                setFresh(false);
                onChange(known.find((k) => k.name === e.target.value) ?? { ...NO_SUPPLIER });
              }
            }}
          >
            <option value="">—</option>
            {known.map((k) => (
              <option key={k.name} value={k.name}>
                {k.name}
              </option>
            ))}
            <option value="_new">{t("start.newSupplier")}</option>
          </select>
        </label>
      ) : (
        <span className="text-xs font-semibold">{t("start.newSupplier")}</span>
      )}
      {mode === "_new" ? (
        <div className="grid gap-2 md:grid-cols-3">
          <input aria-label={t("start.supplierName")} placeholder={t("start.supplierName")} className={field} value={value.name} maxLength={120} onChange={(e) => onChange({ ...value, name: e.target.value })} />
          <input aria-label={t("start.supplierPhone")} placeholder={t("start.supplierPhone")} type="tel" dir="ltr" className={field} value={value.phone} maxLength={40} onChange={(e) => onChange({ ...value, phone: e.target.value })} />
          <input aria-label={t("start.supplierEmail")} placeholder={t("start.supplierEmail")} type="email" dir="ltr" className={field} value={value.email} maxLength={120} onChange={(e) => onChange({ ...value, email: e.target.value })} />
        </div>
      ) : null}
    </div>
  );
}

/** שלב 3 אחרי שהמפעל נוצר: התחנות כבר במפעל — לקריאה; שינויים אחר כך בניהול ← שלבים */
function SavedStations({ draft }: { draft: StartDraft }) {
  const { t } = useT();
  return (
    <div className="grid gap-2">
      <h2 className="font-bold text-title">{t("start.stages")}</h2>
      <Note text={t("start.stationsSaved")} />
      <ol className="grid gap-1 text-sm">
        {draft.stages.map((s, i) => (
          <li key={s.key} className="flex flex-wrap gap-2 rounded-lg border border-line px-3 py-2">
            <b>{i + 1}. {s.name}</b>
            {s.boxLabels ? <span className="text-muted">· {t("start.boxLabels")}</span> : null}
            {s.outsource ? <span className="text-muted">· {t("start.outsource")}{s.supplier.name ? `: ${s.supplier.name}` : ""}</span> : null}
            <span className="text-muted">· {s.machines.map((m) => m.name).join(" · ")}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function TeamStep({ draft, setDraft, ownerName }: StepProps & { ownerName: string }) {
  const { t } = useT();
  const setTeam = (fn: (list: StartDraft["team"]) => StartDraft["team"]) => setDraft((d) => ({ ...d, team: fn(d.team) }));
  const patch = (key: string, p: Partial<StartDraft["team"][number]>) => setTeam((list) => list.map((m) => (m.key === key ? { ...m, ...p } : m)));
  return (
    <div className="grid gap-3">
      <h2 className="font-bold text-title">{t("start.team")}</h2>
      <p className="text-sm text-muted">{t("start.teamHint")}</p>
      <p className="text-sm">
        <b>{ownerName}</b> · {t("start.role.owner")} ({t("start.you")})
      </p>
      {draft.team.length === 0 ? <p className="text-sm text-muted">{t("start.noTeam")}</p> : null}
      <ul className="grid gap-2">
        {draft.team.map((m) => (
          <li key={m.key} className="grid gap-2 rounded-lg border border-line p-2 md:grid-cols-[1fr_10rem_1fr_auto] md:items-center">
            <input aria-label={t("start.memberName")} placeholder={t("start.memberName")} className={field} value={m.name} maxLength={80} onChange={(e) => patch(m.key, { name: e.target.value })} />
            <select aria-label={t("start.memberRole")} className={field} value={m.role} onChange={(e) => patch(m.key, { role: e.target.value as typeof m.role })}>
              {TEAM_ROLES.map((r) => <option key={r} value={r}>{t(`start.role.${r}` as MessageKey)}</option>)}
            </select>
            {m.role === "worker" ? <span /> : <input aria-label={t("start.memberEmail")} placeholder={t("start.memberEmail")} type="email" dir="ltr" className={field} value={m.email} onChange={(e) => patch(m.key, { email: e.target.value })} />}
            <button type="button" className="min-h-11 rounded border border-line px-3 text-xs" onClick={() => setTeam((list) => list.filter((x) => x.key !== m.key))}>{t("start.remove")}</button>
            {/* שפה וטלפון (13.12): מסכי העובד מדברים גם תאית והינדית; הטלפון — להתראות ולארוחות */}
            <select aria-label={t("start.memberLang")} className={field} value={m.lang} onChange={(e) => patch(m.key, { lang: e.target.value as typeof m.lang })}>
              <option value="">{t("start.memberLangPlant")}</option>
              {START_LANGS.map((l) => <option key={l} value={l}>{langInfo(l).label}</option>)}
            </select>
            <input aria-label={t("start.memberPhone")} placeholder={t("start.memberPhone")} type="tel" dir="ltr" className={`${field} md:col-span-2`} value={m.phone} maxLength={40} onChange={(e) => patch(m.key, { phone: e.target.value })} />
          </li>
        ))}
      </ul>
      <button type="button" className="min-h-11 justify-self-start text-sm font-semibold text-action-ink" onClick={() => setTeam((list) => [...list, { key: rowKey(), name: "", email: "", role: "worker", lang: "", phone: "" }])}>
        {t("start.addMember")}
      </button>
    </div>
  );
}

function ModulesStep({ draft, setDraft, plantId }: StepProps & { plantId: string | null }) {
  const { t } = useT();
  const machines = draft.stages.reduce((n, s) => n + s.machines.length, 0);
  const fin = draft.finance;
  const setFin = (patch: Partial<StartDraft["finance"]>) => setDraft((d) => ({ ...d, finance: { ...d.finance, ...patch } }));
  return (
    <div className="grid gap-3">
      <h2 className="font-bold text-title">{t("start.modules")}</h2>
      <p className="text-sm text-muted">{t("start.modulesHint")}</p>
      <div className="grid gap-2">
        {START_MODULES.map((m) => (
          <label key={m.id} className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-sm">
            <input
              type="checkbox"
              className="size-4"
              checked={draft.modules.includes(m.id)}
              onChange={(e) => setDraft((d) => ({ ...d, modules: e.target.checked ? [...new Set([...d.modules, m.id])] : d.modules.filter((x) => x !== m.id) }))}
            />
            <span>{t(`start.mod.${m.id}` as MessageKey)}</span>
          </label>
        ))}
      </div>
      {/* ארוחות / נוכחות: נדלקים כאן, ונשארים "חסר" ברשימת הבית עד שהוגדרו (תפריט ושעת סגירה; מכשיר כניסה ורישום עובדים) */}
      {draft.modules.includes("meals") || draft.modules.includes("attendance") ? <p className="text-xs text-muted" data-testid="start-modules-config">{t("start.modulesConfigLater")}</p> : null}
      {/* שעות עבודה (פער 6): הגאנט ושאלת "לשחרר את המכונה?" נשענים עליהן; בלי שמירה — ראשון–חמישי, 13:00, 17:00 */}
      {plantId ? (
        <div className="grid gap-1" data-testid="start-work-hours">
          <p className="text-sm text-muted">{t("start.workHoursHint")}</p>
          <WorkHoursCard />
        </div>
      ) : null}
      {/* הנהלת חשבונות (פער 8): רישום בלבד — נפתחת פנייה אלינו בפתיחה. שום חיבור או כתיבה לחשבשבת מכאן */}
      <fieldset className="grid gap-2 rounded-lg border border-line p-3" data-testid="start-finance">
        <legend className="px-1 font-bold text-title">{t("start.finance")}</legend>
        <p className="text-xs text-muted">{t("start.financeHint")}</p>
        <div className="flex flex-wrap gap-2">
          {FINANCE_SYSTEMS.map((id) => (
            <label key={id} className="flex min-h-11 items-center gap-2 rounded-lg border border-line px-3 text-sm">
              <input type="radio" name="finance" className="size-4" checked={fin.system === id} onChange={() => setFin({ system: id })} />
              {t(`start.finance.${id}` as MessageKey)}
            </label>
          ))}
        </div>
        {fin.system === "hash" || fin.system === "other" ? (
          <div className="grid gap-2 md:grid-cols-2">
            <input aria-label={t("start.financeFile")} placeholder={t("start.financeFile")} dir="ltr" className={field} value={fin.fileNo} maxLength={40} onChange={(e) => setFin({ fileNo: e.target.value })} />
            <input aria-label={t("start.financeContact")} placeholder={t("start.financeContact")} className={field} value={fin.contact} maxLength={120} onChange={(e) => setFin({ contact: e.target.value })} />
          </div>
        ) : null}
      </fieldset>
      <h2 className="font-bold text-title">{t("start.summary")}</h2>
      <p className="text-sm">{t("start.summaryLine", { plant: draft.factory.name, stages: draft.stages.length, machines, team: draft.team.length + 1 })}</p>
      <p className="text-sm text-muted">{t("start.noDemo")}</p>
    </div>
  );
}

/* ───────────── אחרי הפתיחה ───────────── */

function DoneScreen({ cards }: { cards: LoginCard[] }) {
  const { t } = useT();
  const site = typeof window === "undefined" ? "" : window.location.host;
  return (
    <Frame>
      <section className="grid gap-3 rounded-xl border border-line bg-card p-4 print:hidden">
        <h2 className="text-xl font-extrabold text-title">{t("start.done")}</h2>
        <p className="text-sm text-muted">{t("start.doneHint")}</p>
        <div className="flex flex-wrap gap-2">
          <a href="/wizard" className="inline-flex min-h-11 items-center rounded-lg bg-action px-4 font-semibold text-title">{t("start.firstJob")}</a>
          <a href="/order" className="inline-flex min-h-11 items-center rounded-lg border border-line px-4 font-semibold">{t("start.firstOrder")}</a>
          <a href="/" className="inline-flex min-h-11 items-center rounded-lg border border-line px-4 font-semibold">{t("start.home")}</a>
        </div>
      </section>
      {cards.length ? (
        <section className="grid gap-3" aria-label={t("start.cards")}>
          <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
            <h2 className="font-bold text-title">{t("start.cards")}</h2>
            <BarButton tone="deep" onClick={printAfterPaint}>{t("start.print")}</BarButton>
          </div>
          <p className="text-sm text-muted print:hidden">{t("start.cardsHint")}</p>
          <ul className="grid gap-3 sm:grid-cols-2 print:grid-cols-2">
            {cards.map((c) => (
              <li key={c.login} className="grid gap-1 break-inside-avoid rounded-lg border-2 border-dashed border-line bg-card p-3 text-sm">
                <b className="text-base">{c.name}</b>
                <span className="text-muted">{t(`start.role.${c.role}` as MessageKey)}</span>
                <span>{t("start.cardSite")}: <bdi dir="ltr">{site}/login</bdi></span>
                <span>{c.worker ? t("start.cardUser") : t("start.email")}: <bdi dir="ltr" className="font-mono font-bold">{c.login}</bdi></span>
                <span>{c.worker ? t("start.cardCode") : t("start.cardPassword")}: <bdi dir="ltr" className="font-mono font-bold">{c.password}</bdi></span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </Frame>
  );
}
