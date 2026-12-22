import { createFileRoute } from "@tanstack/react-router";
import { Eye, EyeOff } from "lucide-react";
import { useState, type FormEvent } from "react";
import { authClient } from "@/lib/auth/client";
import { BarButton, Brand, Note } from "@/components/mes-ui";
import { TrialFrame } from "@/modules/trial_demo/ui/trial-ui";
import { trialText, type TrialLang } from "@/modules/trial_demo/rules/trial-text";

/**
 * קביעת סיסמה חדשה מהקישור שנשלח למנהל ("שכחתי סיסמה" במסך הכניסה). הקישור חד־פעמי ותקף שעה.
 * המנהל קובע כאן את הסיסמה החדשה ומוסר אותה למי שביקש.
 * trial=en|he — קונה במפעל ניסיון: הקישור הגיע למייל שלו (mail/recovery.server.ts), והוא קובע לעצמו ונכנס ב־/trial.
 */
export const Route = createFileRoute("/reset-password")({
  validateSearch: (search: Record<string, unknown>): { token?: string; error?: string; trial?: TrialLang | "" } => ({
    ...(typeof search.token === "string" ? { token: search.token } : {}),
    ...(typeof search.error === "string" ? { error: search.error } : {}),
    ...("trial" in search ? { trial: search.trial === "he" || search.trial === "en" ? search.trial : "" } : {}),
  }),
  component: ResetPasswordPage,
});

function ResetPasswordPage() {
  const { trial = "" } = Route.useSearch();
  return trial ? <TrialReset lang={trial} /> : <PlantReset />;
}

/** קונה במפעל ניסיון קובע לעצמו סיסמה חדשה, באנגלית או בעברית */
function TrialReset({ lang }: { lang: TrialLang }) {
  const { token = "", error: linkError = "" } = Route.useSearch();
  const t = trialText(lang);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(linkError ? t.badLink : "");
  const [done, setDone] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const res = await authClient.resetPassword({ newPassword: password, token });
    setBusy(false);
    if (res.error) {
      setError(res.error.status === 400 ? t.badLink : t.tryAgain);
      return;
    }
    // השרת סגר את כל ההתחברויות של הקונה (recovery.server.ts afterPasswordReset) — גם הדפדפן הזה יוצא, ונכנסים בסיסמה החדשה
    await authClient.signOut().catch(() => undefined);
    setDone(true);
  }

  return (
    <TrialFrame lang={lang}>
      <div className="mx-auto grid w-full max-w-md gap-4 py-6">
        <div>
          <h1 className="text-2xl font-extrabold text-title">{t.resetTitle}</h1>
          <p className="mt-1 text-sm text-muted">{t.resetHint}</p>
        </div>
        {done ? (
          <div className="grid gap-3 rounded-xl border border-line bg-card p-4">
            <p className="font-semibold">{t.resetDone}</p>
            <a href="/trial" className="text-sm font-semibold text-action-ink">
              {t.signIn}
            </a>
          </div>
        ) : token && !linkError ? (
          <form onSubmit={(e) => void submit(e)} className="grid gap-3 rounded-xl border border-line bg-card p-4">
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t.newPassword}
              aria-label={t.newPassword}
              autoComplete="new-password"
              minLength={8}
              required
              className="h-12 w-full rounded-lg border border-line bg-card px-3 text-ink outline-none focus:ring-2 focus:ring-action"
            />
            <Note text={error} />
            <BarButton type="submit" disabled={busy || password.length < 8}>
              {busy ? t.wait : t.setPassword}
            </BarButton>
          </form>
        ) : (
          <Note text={error || t.noLink} />
        )}
      </div>
    </TrialFrame>
  );
}

const BAD_LINK = "הקישור לא תקף, פג תוקפו, או שכבר נעשה בו שימוש. מבקשים שוב 'שכחתי סיסמה' במסך הכניסה.";

function makePassword(): string {
  const chars = "abcdefghjkmnpqrstuvwxyz23456789";
  const bytes = new Uint32Array(10);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => chars[b % chars.length]).join("");
}

function PlantReset() {
  const { token = "", error: linkError = "" } = Route.useSearch();
  const [password, setPassword] = useState("");
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(linkError ? BAD_LINK : "");
  const [done, setDone] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError("");
    const res = await authClient.resetPassword({ newPassword: password, token });
    setBusy(false);
    if (res.error) {
      setError(res.error.status === 400 ? BAD_LINK : res.error.message || "הקביעה נכשלה");
      return;
    }
    setDone(true);
  }

  return (
    <div className="flex min-h-screen flex-col bg-paper text-ink">
      <header className="flex h-14 items-center gap-2 border-b border-line bg-card px-4 text-sm font-extrabold text-title">
        <Brand />
      </header>
      <main className="mx-auto flex w-full max-w-md flex-1 flex-col justify-center gap-6 px-4 py-8">
        <div>
          <h1 className="text-3xl font-extrabold tracking-tight">סיסמה חדשה</h1>
          <p className="mt-1 text-sm text-muted">קובעים סיסמה חדשה למי שביקש (השם במייל), ומוסרים לו אותה.</p>
        </div>
        {done ? (
          <div className="grid gap-3 rounded-lg border border-line bg-card p-4">
            <p className="font-semibold">הסיסמה נקבעה.</p>
            <p className="text-sm">
              מסרו את הסיסמה:{" "}
              <bdi dir="ltr" className="rounded bg-paper px-2 py-1 font-mono text-base">
                {password}
              </bdi>
            </p>
            <a href="/login" className="text-sm font-medium text-action-ink">
              למסך הכניסה
            </a>
          </div>
        ) : token && !linkError ? (
          <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3 rounded-lg border border-line bg-card p-4">
            <div className="flex gap-1">
              <input
                dir="ltr"
                type={show ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="סיסמה חדשה (8+)"
                aria-label="סיסמה חדשה"
                autoComplete="new-password"
                minLength={8}
                required
                className="h-12 min-w-0 flex-1 rounded-lg border border-line bg-card px-3 font-mono outline-none focus:border-action"
              />
              <button
                type="button"
                onClick={() => setShow((v) => !v)}
                className="grid h-12 w-12 shrink-0 place-items-center rounded-lg border border-line"
                aria-label={show ? "הסתרת הסיסמה" : "הצגת הסיסמה"}
              >
                {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
              <button
                type="button"
                onClick={() => {
                  setPassword(makePassword());
                  setShow(true);
                }}
                className="h-12 rounded-lg border border-line px-3 text-sm"
              >
                יצירה
              </button>
            </div>
            <Note text={error} />
            <BarButton type="submit" disabled={busy || password.length < 8}>
              {busy ? "רגע…" : "קביעת הסיסמה"}
            </BarButton>
          </form>
        ) : (
          <Note text={error || "חסר קישור. פותחים את הקישור מהמייל."} />
        )}
      </main>
    </div>
  );
}
