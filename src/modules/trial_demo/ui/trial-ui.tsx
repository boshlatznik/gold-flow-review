/**
 * מסכי מפעל הניסיון (קונה מבחוץ): המסגרת, הדלת, התווית "Example mill. Not your price." ובחירת קובץ דרך הקורא של
 * המערכת (lib/mes/read-file.ts → readOrderStream). המסכים עצמם — routes/trial.*; הטקסטים — rules/trial-text.ts.
 *
 * לא עושה: לא מחשב מחיר (rules/trial.ts priceTrial → calcQuote) ולא שומר (api/trial.ts).
 */
import { Link } from "@tanstack/react-router";
import { Camera, Check, FileText, Loader2 } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Brand, Note } from "@/components/mes-ui";
import { authClient, signOut } from "@/lib/auth/client";
import { resendTrialVerify, saveTrialLang, startTrial, trialState, type TrialState } from "@/lib/mes/api";
import type { PulledOrder } from "@/lib/mes/po-read";
import { readFileEvents, shrinkPhoto, type PreparedFile } from "@/lib/mes/read-file";
import { STEPS } from "@/lib/mes/quote";
import { SHEETS, summarizePulled, trialDay, type SheetId, type StationId, type TrialRead } from "@/modules/trial_demo/rules/trial";
import { COUNTRIES, STEP_EN, trialText, type TrialLang, type TrialText } from "@/modules/trial_demo/rules/trial-text";
import { safeLocal } from "@/lib/safe-storage";

const LANG_KEY = "gold-trial-lang";

/** השפה לפני ההתחברות: מה שנבחר בדפדפן הזה, אחרת לפי שפת הדפדפן */
export function guessTrialLang(): TrialLang {
  try {
    const saved = safeLocal.getItem(LANG_KEY);
    if (saved === "he" || saved === "en") return saved;
  } catch {
    // בלי אחסון מקומי — לפי הדפדפן
  }
  return typeof navigator !== "undefined" && navigator.language?.toLowerCase().startsWith("he") ? "he" : "en";
}

function rememberLang(lang: TrialLang) {
  try {
    safeLocal.setItem(LANG_KEY, lang);
  } catch {
    // בלי אחסון מקומי — נשמר במפעל
  }
}

/** סכום בשקלים, בשפת המסך */
export function money(n: number, lang: TrialLang, digits = 2): string {
  return new Intl.NumberFormat(lang === "he" ? "he-IL" : "en-US", { style: "currency", currency: "ILS", minimumFractionDigits: Math.min(2, digits), maximumFractionDigits: digits }).format(n);
}

export function count(n: number, lang: TrialLang): string {
  return n.toLocaleString(lang === "he" ? "he-IL" : "en-US");
}

/** מעל כל מספר: "Example mill. Not your price." */
export function ExampleMill({ t }: { t: TrialText }) {
  return <p className="text-xs font-semibold text-risk-ink">{t.exampleMill}</p>;
}

export function LangButton({ lang, onChange }: { lang: TrialLang; onChange: (lang: TrialLang) => void }) {
  return (
    <button type="button" aria-label={trialText(lang).language} onClick={() => onChange(lang === "he" ? "en" : "he")} className="h-9 rounded-lg border border-line bg-card px-3 text-sm font-semibold text-title hover:bg-paper" dir="ltr" lang="en">
      <span className={lang === "en" ? "text-title" : "font-normal text-muted"}>EN</span>
      <span className="px-1 font-normal text-muted">/</span>
      <span className={lang === "he" ? "text-title" : "font-normal text-muted"}>HE</span>
    </button>
  );
}

/** המסגרת: כיוון ושפה לפי הבחירה, הדר עם הסמל, ומה שבצד */
export function TrialFrame({ lang, side, children }: { lang: TrialLang; side?: ReactNode; children: ReactNode }) {
  return (
    <div dir={lang === "he" ? "rtl" : "ltr"} lang={lang} className="flex min-h-screen flex-col bg-paper text-ink">
      <header className="border-b border-line bg-card">
        <div className="mx-auto flex min-h-14 w-full max-w-5xl flex-wrap items-center gap-2 px-4 py-2">
          <Link to="/trial" aria-label="GOLD FLOW" className="shrink-0">
            <Brand />
          </Link>
          <div className="ms-auto flex flex-wrap items-center gap-2">{side}</div>
        </div>
      </header>
      <main className="mx-auto flex w-full min-w-0 max-w-5xl flex-1 flex-col gap-5 px-4 py-6">{children}</main>
      <footer className="px-4 py-3 text-center text-xs text-muted">GOLD FLOW · {trialText(lang).trialBadge}</footer>
    </div>
  );
}

/* ───────────── מצב המפעל (אחרי הכניסה) ───────────── */

type TrialCtx = {
  state: TrialState;
  lang: TrialLang;
  t: TrialText;
  reload: () => Promise<void>;
  patch: (partial: Partial<TrialState>) => void;
};

const Ctx = createContext<TrialCtx | null>(null);

export function useTrial(): TrialCtx {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("trial context missing");
  return ctx;
}

/** טוען את מפעל הניסיון ומציג את המסגרת עם הימים והקריאות שנותרו */
export function TrialApp({ children }: { children: ReactNode }) {
  const [state, setState] = useState<TrialState | null>(null);
  const [error, setError] = useState("");
  const [lang, setLang] = useState<TrialLang>("en");
  const [out, setOut] = useState(false);
  useEffect(() => setLang(guessTrialLang()), []);
  const reload = useCallback(async () => {
    const res = await trialState();
    if (res.ok) {
      setState(res.data);
      setLang(res.data.lang);
      rememberLang(res.data.lang);
      setError("");
    } else setError(res.error);
  }, []);
  useEffect(() => {
    void reload();
  }, [reload]);
  const patch = useCallback((partial: Partial<TrialState>) => setState((cur) => (cur ? { ...cur, ...partial } : cur)), []);
  const t = trialText(lang);
  function changeLang(next: TrialLang) {
    setLang(next);
    rememberLang(next);
    patch({ lang: next });
    void saveTrialLang({ data: next });
  }
  const side = (
    <>
      {state ? (
        <span className="flex flex-wrap items-center gap-2 text-sm">
          <span className="font-semibold text-title">{state.plantName}</span>
          <span className="rounded-full bg-action-tint px-2 py-0.5 text-xs font-bold text-action-ink">{t.trialBadge}</span>
          <span className="text-muted">{state.locked ? t.readOnly : t.daysLeft(state.daysLeft)}</span>
          <span className="text-muted">· {t.readingsLeft(Math.max(0, state.readings.limit - state.readings.used), state.readings.limit)}</span>
        </span>
      ) : null}
      <LangButton lang={lang} onChange={changeLang} />
      <button
        type="button"
        disabled={out}
        onClick={() => {
          setOut(true);
          void signOut("/trial").catch(() => setOut(false));
        }}
        className="h-9 rounded-lg px-2 text-sm font-semibold text-action-ink hover:underline disabled:opacity-50"
      >
        {t.signOut}
      </button>
    </>
  );
  return (
    <TrialFrame lang={lang} side={side}>
      {state ? (
        <Ctx.Provider value={{ state, lang, t, reload, patch }}>
          {state.locked ? <Note text={`${t.lockedNote} ${t.deletesNote(trialDay(state.deletesAt, lang))}`} /> : null}
          {!state.emailVerified && !state.locked ? <VerifyBanner email={state.email} t={t} /> : null}
          {children}
        </Ctx.Provider>
      ) : error ? (
        <Note text={error} />
      ) : (
        <p className="min-h-[60vh] py-10 text-center text-muted">{t.wait}</p>
      )}
    </TrialFrame>
  );
}

/** המייל עוד לא אושר: 8 הקריאות סגורות עד הקישור. "שלחו שוב" — קישור חדש (השרת מגביל לפעם בדקה, עד 5) */
function VerifyBanner({ email, t }: { email: string; t: TrialText }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  async function again() {
    setBusy(true);
    setMsg("");
    try {
      const res = await resendTrialVerify();
      setMsg(res.ok ? t.verifySent : res.error);
    } catch {
      setMsg(t.tryAgain);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="grid gap-2 rounded-xl border border-action bg-action-tint p-4 text-sm" aria-label={t.verifyTitle}>
      <p className="font-semibold text-title">{t.verifyBanner(email)}</p>
      <div className="flex flex-wrap items-center gap-3">
        <button type="button" disabled={busy} onClick={() => void again()} className="min-h-10 rounded-lg border border-line bg-card px-3 font-semibold text-title hover:bg-paper disabled:opacity-50">
          {busy ? t.wait : t.verifyAgain}
        </button>
        {msg ? <span role="status">{msg}</span> : null}
      </div>
    </section>
  );
}

/* ───────────── הדלת ───────────── */

const field = "h-12 w-full rounded-lg border border-line bg-card px-3 text-ink outline-none focus:border-muted/60 focus:ring-2 focus:ring-action-tint";

/** הדלת: פתיחת מפעל ניסיון (שם, מייל, סיסמה, שם מפעל, מדינה, והתיבה על ההדגמה), או כניסה למי שכבר פתח */
export function Door() {
  const [lang, setLang] = useState<TrialLang>("en");
  useEffect(() => setLang(guessTrialLang()), []);
  const t = trialText(lang);
  const [mode, setMode] = useState<"up" | "in" | "forgot">("up");
  const [form, setForm] = useState({ name: "", email: "", password: "", plantName: "", country: "", demoAck: false, marketing: false, website: "" });
  // Vercel BotID: האתגר הבלתי נראה מצורף רק לבקשת הפתיחה (startTrial). רק באתר ב־Vercel — הסקריפט שלו לא קיים בשרת מקומי
  useEffect(() => {
    if (!import.meta.env.PROD) return;
    void import("botid/client/core").then(({ initBotId }) => initBotId({ protect: [{ path: startTrial.url, method: "POST" }] })).catch(() => undefined);
  }, []);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const set = (key: keyof typeof form, value: string | boolean) => setForm((cur) => ({ ...cur, [key]: value }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      if (mode === "forgot") {
        // הקישור נשלח למייל של הקונה (mail/recovery.server.ts — ה־OUT של GOLD FLOW). לא מגלים אם המייל רשום
        const res = await authClient.requestPasswordReset({ email: form.email.trim(), redirectTo: `/reset-password?trial=${lang}` });
        if (res.error && res.error.status !== 404) {
          setError(t.tryAgain);
          return;
        }
        setSent(true);
        return;
      }
      if (mode === "up") {
        const res = await startTrial({ data: { ...form, lang } });
        if (!res.ok) {
          setError(res.error);
          return;
        }
      }
      const { error: signError } = await authClient.signIn.email({ email: form.email.trim(), password: form.password });
      if (signError) {
        setError(t.badLogin);
        return;
      }
      window.location.assign("/trial");
    } catch {
      setError(t.tryAgain);
    } finally {
      setBusy(false);
    }
  }

  function changeLang(next: TrialLang) {
    setLang(next);
    rememberLang(next);
  }

  return (
    <TrialFrame lang={lang} side={<LangButton lang={lang} onChange={changeLang} />}>
      <div className="grid gap-6 md:grid-cols-[1fr_minmax(0,26rem)] md:items-start">
        <section className="grid gap-3 md:pt-6">
          <h1 className="text-3xl font-extrabold tracking-tight text-title">{t.doorTitle}</h1>
          <p className="leading-relaxed text-muted">{t.doorSub}</p>
          <ul className="grid gap-2 text-sm">
            <li className="flex items-center gap-2">
              <Camera className="size-4 shrink-0 text-action-ink" aria-hidden />
              <span>
                <b className="text-title">{t.packTitle}</b> — {t.packHint}
              </span>
            </li>
            <li className="flex items-center gap-2">
              <FileText className="size-4 shrink-0 text-action-ink" aria-hidden />
              <span>
                <b className="text-title">{t.orderTitle}</b> — {t.orderHint}
              </span>
            </li>
          </ul>
        </section>
        <form onSubmit={(e) => void submit(e)} className="grid gap-3 rounded-xl border border-line bg-card p-4" aria-label={mode === "up" ? t.openTrial : t.signIn}>
          {mode === "up" ? (
            <>
              <input className={field} value={form.name} onChange={(e) => set("name", e.target.value)} placeholder={t.name} aria-label={t.name} autoComplete="name" required />
              <input className={field} type="email" dir="ltr" value={form.email} onChange={(e) => set("email", e.target.value)} placeholder={t.email} aria-label={t.email} autoComplete="email" required />
              <input className={field} type="password" value={form.password} onChange={(e) => set("password", e.target.value)} placeholder={t.password} aria-label={t.password} autoComplete="new-password" minLength={8} required />
              <input className={field} value={form.plantName} onChange={(e) => set("plantName", e.target.value)} placeholder={t.plantName} aria-label={t.plantName} autoComplete="organization" required />
              <input className={field} list="trial-countries" value={form.country} onChange={(e) => set("country", e.target.value)} placeholder={t.country} aria-label={t.country} autoComplete="country-name" required />
              <datalist id="trial-countries">
                {COUNTRIES[lang].map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
              {/* מלכודת לרובוטים: אדם לא רואה את השדה הזה */}
              <input tabIndex={-1} autoComplete="off" aria-hidden className="absolute -start-[9999px] size-px opacity-0" value={form.website} onChange={(e) => set("website", e.target.value)} name="website" />
              <label className="flex items-start gap-2 text-sm leading-snug">
                <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-[#d9ad4b]" checked={form.demoAck} onChange={(e) => set("demoAck", e.target.checked)} required />
                <span>{t.demoAck}</span>
              </label>
              {/* דיוור: תיבה נפרדת, לא מסומנת מראש, לא חובה */}
              <label className="flex items-start gap-2 text-sm leading-snug">
                <input type="checkbox" className="mt-0.5 size-5 shrink-0 accent-[#d9ad4b]" checked={form.marketing} onChange={(e) => set("marketing", e.target.checked)} />
                <span>{t.marketingOk}</span>
              </label>
              <p className="text-xs leading-relaxed text-muted">
                {t.privacyAccept}
                {lang === "he" ? "" : " "}
                <a href={`/trial/privacy?lang=${lang}`} target="_blank" rel="noopener" className="font-semibold text-action-ink underline">
                  {t.privacyLink}
                </a>
                .
              </p>
            </>
          ) : mode === "forgot" ? (
            <>
              <p className="text-sm leading-relaxed">{sent ? t.linkSent : t.forgotHint}</p>
              {sent ? null : (
                <input className={field} type="email" dir="ltr" value={form.email} onChange={(e) => set("email", e.target.value)} placeholder={t.email} aria-label={t.email} autoComplete="username" required />
              )}
            </>
          ) : (
            <>
              <input className={field} type="email" dir="ltr" value={form.email} onChange={(e) => set("email", e.target.value)} placeholder={t.email} aria-label={t.email} autoComplete="username" required />
              <input className={field} type="password" value={form.password} onChange={(e) => set("password", e.target.value)} placeholder={t.password} aria-label={t.password} autoComplete="current-password" required />
            </>
          )}
          <Note text={error} />
          {mode === "forgot" && sent ? null : (
            <button type="submit" disabled={busy} className="inline-flex min-h-12 items-center justify-center gap-2 rounded-lg bg-action px-4 font-semibold text-title hover:bg-action-deep disabled:opacity-50">
              {busy ? t.wait : mode === "up" ? t.openTrial : mode === "forgot" ? t.sendLink : t.signIn}
            </button>
          )}
          {mode === "in" ? (
            <button
              type="button"
              className="text-sm font-medium text-action-ink"
              onClick={() => {
                setMode("forgot");
                setSent(false);
                setError("");
              }}
            >
              {t.forgot}
            </button>
          ) : null}
          <button
            type="button"
            className="text-sm font-medium text-action-ink"
            onClick={() => {
              setMode((m) => (m === "up" ? "in" : m === "forgot" ? "in" : "up"));
              setSent(false);
              setError("");
            }}
          >
            {mode === "up" ? t.haveTrial : mode === "forgot" ? t.backToSignIn : t.newTrial}
          </button>
        </form>
      </div>
    </TrialFrame>
  );
}

/* ───────────── בחירת קובץ — הקורא של המערכת ───────────── */

export type TrialReadResult = {
  /** הקריאה של המפעל (ריק — דוגמה בלי קובץ, או שהקריאה נדחתה) */
  fileId: string;
  read: TrialRead | null;
  /** הודעה כשהקריאה נכשלה / נדחתה — הדוגמה נפתחת בכל זאת */
  error: string;
  file: PreparedFile | null;
};

/**
 * צילום או קובץ → readOrderStream (אותו קורא כמו במסך פתיחת ההזמנה). כל קריאה נספרת (8 למפעל);
 * מה שנקרא — או כלום — עובר ל־onDone, והדוגמה נפתחת גם כשהקריאה נכשלה.
 */
export function FilePick({ kind, hint, onDone }: { kind: "pack" | "order"; hint: string; onDone: (result: TrialReadResult) => void }) {
  const { state, t, lang, patch, reload } = useTrial();
  const [busy, setBusy] = useState(false);
  const [stage, setStage] = useState("");
  const abort = useRef<AbortController | null>(null);
  const left = Math.max(0, state.readings.limit - state.readings.used);
  // נעול, או שהמייל עוד לא אושר — אין קריאה (השרת דוחה גם הוא); הדוגמה פתוחה תמיד
  const closed = state.locked || !state.emailVerified;

  async function onFile(file: File | undefined) {
    if (!file) return;
    if (file.size > 15_000_000) return onDone({ fileId: "", read: null, error: t.tooBig, file: null });
    setBusy(true);
    setStage("");
    const prepared = await shrinkPhoto(file);
    const ac = new AbortController();
    abort.current = ac;
    let fileId = "";
    let pulled: PulledOrder | null = null;
    let failure = "";
    try {
      await readFileEvents(
        prepared,
        kind,
        (event) => {
          if (event.type === "trial") {
            fileId = event.fileId ?? "";
            patch({ readings: { used: event.used ?? state.readings.used + 1, limit: event.limit ?? state.readings.limit } });
          }
          if (event.pulled) pulled = event.pulled;
          // שלבי הקריאה מהשרת כתובים בעברית
          if (event.stage && lang === "he") setStage(event.stage);
          if (event.type === "error" || event.type === "idle") failure = event.message ?? "";
        },
        ac.signal,
      );
    } catch (error) {
      if (!ac.signal.aborted) failure = error instanceof Error && error.message ? error.message : t.tryAgain;
    }
    abort.current = null;
    setBusy(false);
    const read = summarizePulled(pulled);
    onDone({ fileId, read, error: read ? "" : failure || t.readFailed, file: prepared });
    void reload();
  }

  return (
    <section className="grid gap-3 rounded-xl border border-line bg-card p-4">
      <p className="text-sm leading-relaxed">{hint}</p>
      {busy ? (
        <div className="flex flex-wrap items-center gap-3" role="status">
          <Loader2 className="size-5 animate-spin text-action-ink" aria-hidden />
          <span className="font-semibold">{t.reading}</span>
          {stage ? <span className="text-sm text-muted">{stage}</span> : null}
          <button type="button" className="text-sm font-semibold text-action-ink" onClick={() => abort.current?.abort()}>
            {t.stop}
          </button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2">
          <label className={`inline-flex min-h-12 cursor-pointer items-center gap-2 rounded-lg bg-action px-4 font-semibold text-title hover:bg-action-deep ${closed || left <= 0 ? "pointer-events-none opacity-50" : ""}`}>
            <Camera className="size-5" aria-hidden />
            {t.chooseFile}
            <input
              type="file"
              accept="image/*,application/pdf"
              className="sr-only"
              disabled={closed || left <= 0}
              onChange={(e) => {
                void onFile(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
          </label>
          <button type="button" className="min-h-12 rounded-lg border border-line bg-card px-4 font-semibold text-title hover:bg-paper" onClick={() => onDone({ fileId: "", read: null, error: "", file: null })}>
            {t.useExample}
          </button>
          <span className="text-sm text-muted">{state.locked ? t.readOnly : !state.emailVerified ? t.verifyFirst(state.email) : left <= 0 ? t.noReadings : t.readingsLeft(left, state.readings.limit)}</span>
        </div>
      )}
    </section>
  );
}

/** כרטיס אחד מתוך שניים בבית: קישור עם כותרת ושורת הסבר (בלי מונה שלבים) */
export function TrialCard({ to, title, hint, icon }: { to: "/trial/pack" | "/trial/order"; title: string; hint: string; icon: ReactNode }) {
  return (
    <Link to={to} aria-label={`${title} — ${hint}`} className="group flex min-h-36 flex-col justify-between gap-3 rounded-xl border border-line border-s-4 border-s-action bg-card p-5 transition hover:shadow-[0_4px_16px_rgba(16,24,40,0.08)]">
      <span className="grid size-11 place-items-center rounded-lg bg-action-tint text-action-ink">{icon}</span>
      <span>
        <span className="block text-xl font-extrabold text-title">{title}</span>
        <span className="block text-sm text-muted">{hint}</span>
      </span>
    </Link>
  );
}

/** שם התחנה בשפת המסך (בעברית — השם במערכת) */
export function stationLabel(id: StationId, lang: "en" | "he"): string {
  return lang === "he" ? (STEPS.find((s) => s.id === id)?.label ?? id) : (STEP_EN[id] ?? id);
}

/** הגודל במ״מ: תמיד משמאל לימין (בעברית "500×700" לא מתהפך ל־"700×500") */
export function SheetSize({ sheet, t }: { sheet: SheetId; t: TrialText }) {
  return (
    <span>
      <bdi dir="ltr">{SHEETS[sheet].mm}</bdi> {t.mm}
    </span>
  );
}

/** מכונה: שם (או "מכונה N"), חצי / מלא גיליון, והגודל */
export function MachineLabel({ m, t }: { m: { name: string; n: number; sheet: SheetId }; t: TrialText }) {
  return (
    <span>
      {m.name || t.machineN(m.n)} · {t[m.sheet]} <SheetSize sheet={m.sheet} t={t} />
    </span>
  );
}

/** סימן "דלוק" על כרטיס מכונה */
export function OnMark({ on, label }: { on: boolean; label: string }) {
  return (
    <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-bold ${on ? "bg-action text-title" : "border border-line text-muted"}`}>
      {on ? <Check className="size-3.5" aria-hidden /> : null}
      {label}
    </span>
  );
}
