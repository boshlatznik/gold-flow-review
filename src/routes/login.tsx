import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { safeNext } from "@/lib/auth/unauthorized";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { authClient } from "@/lib/auth/client";
import { useCurrentUserState } from "@/lib/auth/use-current-user";
import { BarButton, Brand, Note, TextInput } from "@/components/mes-ui";
import { workerEmail } from "@/lib/mes/rules/worker-login";
import { TabletInstallCard } from "@/components/tablet-app-panel";
import { GuestLangProvider, READY_LANGS, useT, type T } from "@/lib/i18n";
import { langInfo } from "@/lib/i18n/types";
import { setLoginLang } from "@/lib/mes/api";
import { safeSession } from "@/lib/safe-storage";
import { ClockSignIn } from "@/modules/attendance/ui/clock-sign-in";
import { afterClockSignIn, parseClockLink } from "@/modules/attendance/rules/code";

export const Route = createFileRoute("/login")({
  // next: לאן חוזרים אחרי הכניסה (Unauthorized ממסך אחר). רק נתיב פנימי (safeNext)
  validateSearch: (search: Record<string, unknown>): { next?: string } => {
    const next = safeNext(search.next);
    return next === "/" ? {} : { next };
  },
  component: LoginPage,
});

/** כפתור גרסת הניסיון: רק במחשב המקומי. באתר החי רק אם VITE_SHOW_TRIAL=true. */
const showTrial = !import.meta.env.PROD || import.meta.env.VITE_SHOW_TRIAL === "true";
/** "פתיחת מפעל חדש": רק במחשב המקומי. באתר החי סגור (משתמש, 19.10.2026: "רק אני יכול לפתוח") — וגם השרת מסרב */
const showPlantSignup = !import.meta.env.PROD || import.meta.env.VITE_PLANT_SIGNUP === "open";

function authError(message: string, t: T["t"]): string {
  if (message.includes("SIGNUP_CLOSED")) return t("login.errClosed");
  const m = message.toLowerCase();
  // כתובת האתר לא ברשימת המקורות המותרים (למשל localhost מול 127.0.0.1 בפורט אחר): זו לא סיסמה שגויה
  if (m.includes("origin")) return t("login.errOrigin");
  if (m.includes("exist")) return t("login.errExists");
  if (m.includes("invalid email") || m.includes("invalid") || m.includes("password") || m.includes("user")) {
    return t("login.errEmail");
  }
  if (m.includes("8") || m.includes("short")) return t("login.errShort");
  return t("login.errFailed");
}

function LoginPage() {
  return (
    <GuestLangProvider>
      <LoginForm />
    </GuestLangProvider>
  );
}

function LoginForm() {
  const { t, dir, chosen, setLang } = useT();
  // העובד בחר שפה במסך הזה (ולא רק ראה את מה שנזכר במכשיר): הבחירה גוברת על מה ששמור לו
  const picked = useRef(false);
  const { user, isPending } = useCurrentUserState();
  const navigate = useNavigate();
  const next = safeNext(Route.useSearch().next);
  const [mode, setMode] = useState<"in" | "up" | "forgot">("in");
  const [sent, setSent] = useState(false);
  // עובד נכנס עם שם משתמש, מנהל עם אימייל, ועובד עם טלפון רשום גם בסריקת הברקוד של שעון הכניסה (the owner 13.12.2026).
  // הגיע לכאן מסריקת השעון במצלמה של הטלפון (/punch → /login?next=): הסריקה כבר בידיים, נפתח על "סריקת שעון"
  const clockLink = parseClockLink(next);
  const [who, setWho] = useState<"worker" | "manager" | "clock">(clockLink ? "clock" : "worker");
  const [username, setUsername] = useState("");
  const [name, setName] = useState("");
  const [plant, setPlant] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  // the code scanned on the "סריקת שעון" tab: after that sign-in the worker goes on to /punch with it (afterClockSignIn, the office worker 13.12),
  // whichever of the two runs first, this effect (the session arrived) or the tab's onDone
  const scanned = useRef<ReturnType<typeof parseClockLink>>(null);
  useEffect(() => {
    if (!isPending && user) {
      const to = afterClockSignIn(next, scanned.current);
      if (to === "/") void navigate({ to: "/" });
      else window.location.assign(to);
    }
  }, [isPending, user, navigate, next]);
  // כותרת הלשונית בשפה שנבחרה (__root קבוע בעברית)
  useEffect(() => {
    document.title = t("login.footer");
  }, [chosen]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      if (mode === "forgot") {
        // הבקשה הולכת למנהלים שסומנו "מקבל בקשות שחזור" — לא למשתמש. לא מגלים אם המשתמש קיים
        const login = who === "worker" ? workerEmail(username) : email.trim();
        const res = await authClient.requestPasswordReset({ email: login, redirectTo: "/reset-password" });
        if (res.error && res.error.status !== 404) {
          setError(res.error.status === 429 ? t("login.errTooMany") : t("login.errSend"));
          return;
        }
        setSent(true);
        return;
      }
      if (mode === "up") {
        if (!name.trim() || !plant.trim()) {
          setError(t("login.errPlantName"));
          return;
        }
        const { error: signError } = await authClient.signUp.email({
          email: email.trim(),
          password,
          name: name.trim(),
        });
        if (signError) {
          setError(authError(signError.message ?? "", t));
          return;
        }
        safeSession.setItem("nativ-plant", plant.trim());
      } else {
        const asWorker = who === "worker";
        const { error: signError } = await authClient.signIn.email({
          email: asWorker ? workerEmail(username) : email.trim(),
          password,
        });
        if (signError) {
          const text = authError(signError.message ?? "", t);
          setError(asWorker && text === t("login.errEmail") ? t("login.errUser") : text);
          return;
        }
        // השפה של מי שנכנס (בעלים 1.11.2026): נשמרת למשתמש, לכל המכשירים שלו. תקלה כאן לא עוצרת את הכניסה
        if (picked.current || chosen !== "he") await setLoginLang({ data: { lang: chosen, picked: picked.current } }).catch(() => undefined);
      }
      window.location.assign(next);
    } finally {
      setBusy(false);
    }
  }

  async function enterTrial() {
    setError("");
    setBusy(true);
    const email = "user23@example.com";
    const password = "nativ-trial";
    try {
      const created = await authClient.signUp.email({
        email,
        password,
        name: "מנהל ניסיון",
      });
      if (created.error) {
        const signed = await authClient.signIn.email({ email, password });
        if (signed.error) {
          setError(authError(signed.error.message ?? created.error.message ?? "", t));
          return;
        }
      }
      safeSession.setItem("nativ-plant", "מפעל ניסיון");
      window.location.assign(next);
    } finally {
      setBusy(false);
    }
  }

  return (
    // translate="no": למסך הזה כפתורי שפה משלו, ותרגום הדפדפן רק מקלקל
    <div dir={dir} lang={chosen} translate="no" className="notranslate flex min-h-screen flex-col bg-paper text-ink">
      <header className="flex h-14 items-center gap-2 border-b border-line bg-card px-4 text-sm font-extrabold text-title">
        <Brand />
      </header>
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-6 px-4 py-8">
        {/* כל שפה כתובה בשפה שלה: מי שלא קורא עברית מוצא את שלו בלי לפתוח רשימה */}
        <div role="radiogroup" aria-label={t("shell.lang")} className="grid grid-cols-4 gap-1 rounded-lg border border-line bg-card p-1 text-sm">
          {READY_LANGS.map((id) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={chosen === id}
              lang={id}
              onClick={() => {
                picked.current = true;
                setLang(id);
              }}
              className={`h-10 rounded-md font-semibold ${chosen === id ? "bg-header text-card" : "text-muted hover:bg-paper"}`}
            >
              {langInfo(id).label}
            </button>
          ))}
        </div>
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight text-ink">{t("login.title")}</h1>
          <p className="mt-1 text-sm text-muted">{t("login.subtitle")}</p>
        </div>
        <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3 rounded-lg border border-line bg-card p-4">
          {mode === "up" ? (
            <>
              <TextInput
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder={t("login.fullName")}
                autoComplete="name"
                required
              />
              <TextInput
                value={plant}
                onChange={(e) => setPlant(e.target.value)}
                placeholder={t("login.plantName")}
                required
              />
            </>
          ) : null}
          {mode === "forgot" ? (
            <p className="text-sm">
              {sent ? t("login.forgotSent") : t("login.forgotAsk")}
            </p>
          ) : null}
          {mode !== "up" && !sent ? (
            <div className={`grid ${mode === "in" ? "grid-cols-3" : "grid-cols-2"} gap-1 rounded-lg bg-paper p-1 text-sm`} role="tablist" aria-label={t("login.kind")}>
              {(mode === "in" ? (["worker", "manager", "clock"] as const) : (["worker", "manager"] as const)).map((w) => (
                <button
                  key={w}
                  type="button"
                  role="tab"
                  aria-selected={who === w}
                  onClick={() => {
                    setWho(w);
                    setError("");
                  }}
                  className={`min-h-10 rounded-md px-1 py-1 font-semibold leading-tight ${who === w ? "bg-card shadow-sm ring-1 ring-line" : "text-muted"}`}
                  data-testid={`login-tab-${w}`}
                >
                  {w === "worker" ? t("login.worker") : w === "manager" ? t("login.manager") : t("login.clock")}
                </button>
              ))}
            </div>
          ) : null}
          {mode === "in" && who === "clock" ? (
            <ClockSignIn
              link={clockLink}
              onScan={(l) => {
                scanned.current = l;
              }}
              onDone={async (l) => {
                // השפה שנבחרה במסך נשמרת למשתמש, כמו בכניסה בסיסמה
                if (picked.current || chosen !== "he") await setLoginLang({ data: { lang: chosen, picked: picked.current } }).catch(() => undefined);
                window.location.assign(afterClockSignIn(next, l));
              }}
            />
          ) : sent ? null : mode !== "up" && who === "worker" ? (
            <TextInput
              dir="ltr"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder={t("login.username")}
              autoComplete="username"
              autoCapitalize="none"
              required
            />
          ) : (
            <TextInput
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder={t("login.email")}
              autoComplete="username"
              required
            />
          )}
          {mode === "forgot" || (mode === "in" && who === "clock") ? null : (
            <TextInput
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t("login.password")}
              autoComplete={mode === "up" ? "new-password" : "current-password"}
              required
              // בכניסה לא בודקים אורך: לעובד מותרת סיסמה של 4 ספרות (rules/worker-login). רק בפתיחת מפעל חדש
              minLength={mode === "up" ? 8 : undefined}
            />
          )}
          <Note text={error} />
          {sent || (mode === "in" && who === "clock") ? null : (
            <BarButton type="submit" disabled={busy}>
              {busy ? t("login.busy") : mode === "up" ? t("login.openPlant") : mode === "forgot" ? t("login.forgotSend") : t("login.submit")}
            </BarButton>
          )}
          {mode !== "up" ? (
            <button
              type="button"
              className="text-sm font-medium text-action-ink"
              onClick={() => {
                setMode((m) => (m === "forgot" ? "in" : "forgot"));
                if (who === "clock") setWho("worker");
                setSent(false);
                setError("");
              }}
            >
              {mode === "forgot" ? t("login.backIn") : t("login.forgot")}
            </button>
          ) : null}
        </form>
        {/* טאבלט בלי האפליקציה: הורדה והתקנה מהאתר (בעלים 29.10) */}
        <TabletInstallCard />
        {showTrial ? (
        <div className="rounded-2xl border border-line bg-card p-4">
          <p className="text-sm font-semibold">{t("home.trial")}</p>
          <p className="mt-1 text-sm text-muted">{t("login.trialHint")}</p>
          <div className="mt-3">
            <BarButton disabled={busy} onClick={() => void enterTrial()}>
              {busy ? t("login.busy") : t("login.trialEnter")}
            </BarButton>
          </div>
        </div>
        ) : null}
        {/* מפעל מבחוץ (בעלים, 25.10, מהערות Grok): שורה אחת באנגלית לדלת של מפעל הניסיון — בלעדיה אין מכירה */}
        <a href="/trial" lang={chosen === "he" ? "en" : chosen} dir="ltr" className="self-center text-sm font-semibold text-action-ink hover:underline">
          {t("login.startTrial")}
        </a>
        {showPlantSignup ? (
        <button
          type="button"
          className="text-sm font-medium text-action-ink"
          onClick={() => {
            setMode((m) => (m === "up" ? "in" : "up"));
            setSent(false);
            setError("");
          }}
        >
          {mode === "up" ? t("login.haveAccount") : t("login.newPlant")}
        </button>
        ) : null}
        <p className="text-center text-sm leading-relaxed text-muted">
          {t("login.note")}
        </p>
      </main>
      <footer className="border-t border-line py-2 text-center text-xs text-muted">
        {t("login.footer")}
      </footer>
    </div>
  );
}
