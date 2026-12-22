import { useEffect, useState, type ReactNode } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { CheckCircle2, AlertTriangle, Fingerprint } from "lucide-react";
import { Brand, Shell } from "@/components/mes-ui";
import { READY_LANGS, useT, type MessageKey } from "@/lib/i18n";
import { langInfo } from "@/lib/i18n/types";
import { phoneEnrollFinish, phoneEnrollGuestCheck, phoneEnrollGuestFinish, phoneEnrollGuestStart, phoneEnrollStart } from "@/modules/attendance/api";
import { enrollSignInHref } from "@/modules/attendance/rules/punch-only";

/**
 * /punch/enroll?token= — "רישום טלפון" (CTO 8.12): the worker opens the one-time link a manager made, on their own phone, signed in as
 * themselves. One press: the phone makes a passkey with its own face / fingerprint / screen lock. Nothing of the face or the finger leaves
 * the phone. he / en / th / hi.
 * `guest` (the owner 16.12.2026): the phone is not signed in. A worker who only punches (rules/punch-only.ts) gets the registration at once, with
 * no sign-in screen and no menu; anyone else is sent to the sign-in, which comes back here.
 */
export function EnrollPage({ guest = false }: { guest?: boolean } = {}) {
  const { t } = useT();
  const token = String(
    useRouterState({
      select: (s) => (s.location.search as Record<string, unknown>).token,
    }) ?? "",
  );
  const href = useRouterState({ select: (s) => s.location.href });
  const [state, setState] = useState<{ kind: "checking" | "idle" | "busy" | "done" } | { kind: "error"; error: string }>({ kind: guest ? "checking" : "idle" });
  const [name, setName] = useState("");
  useEffect(() => {
    if (!guest) return;
    let live = true;
    phoneEnrollGuestCheck({ data: { token } })
      .then((r) => {
        if (!live) return;
        if (!r.ok) return setState({ kind: "error", error: "network" });
        if (!r.data.ok) {
          if (r.data.error === "enrollSignIn") return window.location.assign(enrollSignInHref(href));
          return setState({ kind: "error", error: r.data.error });
        }
        setName(r.data.name);
        setState({ kind: "idle" });
      })
      .catch(() => live && setState({ kind: "error", error: "network" }));
    return () => {
      live = false;
    };
    // the link is read once, when the screen opens
  }, []);
  const start = guest ? phoneEnrollGuestStart : phoneEnrollStart;
  const finish = guest ? phoneEnrollGuestFinish : phoneEnrollFinish;
  // optional: where the worker's monthly hours report may be sent (stored in GOLD FLOW only when the worker gives it here or a manager does)
  const [mobile, setMobile] = useState("");
  const [email, setEmail] = useState("");
  const mobileBad = mobile.trim() !== "" && !/^(\+?972|0)5\d{8}$/.test(mobile.replace(/[\s-]/g, ""));
  const emailBad = email.trim() !== "" && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email.trim());

  async function go() {
    if (mobileBad || emailBad) return;
    setState({ kind: "busy" });
    try {
      const begun = await start({ data: { token } });
      if (!begun.ok) return setState({ kind: "error", error: "network" });
      if (!begun.data.ok) return setState({ kind: "error", error: begun.data.error });
      const { startRegistration } = await import("@simplewebauthn/browser");
      let response: unknown;
      try {
        response = await startRegistration({
          optionsJSON: JSON.parse(begun.data.options),
        });
      } catch {
        return setState({ kind: "error", error: "passkeyFailed" });
      }
      const label = /iPhone|iPad/.test(navigator.userAgent) ? "iPhone" : /Android/.test(navigator.userAgent) ? "Android" : "phone";
      const done = await finish({
        data: {
          token,
          label,
          response,
          mobile: mobile.trim(),
          email: email.trim(),
        } as never,
      });
      if (!done.ok) return setState({ kind: "error", error: "network" });
      if (!done.data.ok) return setState({ kind: "error", error: done.data.error });
      setState({ kind: "done" });
    } catch {
      setState({ kind: "error", error: "network" });
    }
  }

  const body = (
    <div className="mx-auto grid w-full max-w-md gap-4 p-4" data-testid="enroll">
      {state.kind === "checking" ? <p className="p-8 text-center text-muted">{t("att.punch.checking")}</p> : null}
      {state.kind === "idle" || state.kind === "busy" ? (
        <>
          {name ? <p className="text-center text-xl font-semibold">{t("att.punch.hello", { name })}</p> : null}
          <p className="text-center">{t("att.enroll.hint")}</p>
          <div className="grid gap-2 rounded-xl border border-line bg-card p-3 text-sm" data-testid="enroll-contact">
            <p className="text-muted">{t("att.enroll.contactHint")}</p>
            <label className="grid gap-1">
              {t("att.enroll.mobile")}
              <input
                className="h-11 rounded-lg border border-line bg-card px-2"
                inputMode="tel"
                dir="ltr"
                autoComplete="tel"
                value={mobile}
                onChange={(e) => setMobile(e.target.value)}
              />
            </label>
            {mobileBad ? <p className="text-risk-ink">{t("att.contact.badMobile")}</p> : null}
            <label className="grid gap-1">
              {t("att.enroll.email")}
              <input
                className="h-11 rounded-lg border border-line bg-card px-2"
                inputMode="email"
                dir="ltr"
                autoComplete="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </label>
            {emailBad ? <p className="text-risk-ink">{t("att.contact.badEmail")}</p> : null}
          </div>
          <button
            type="button"
            disabled={state.kind === "busy"}
            onClick={() => void go()}
            className="grid min-h-24 place-items-center rounded-2xl bg-action text-xl font-bold text-title disabled:opacity-50"
            data-testid="enroll-go"
          >
            <Fingerprint className="size-8" aria-hidden />
            {state.kind === "busy" ? t("att.punch.sending") : t("att.enroll.go")}
          </button>
        </>
      ) : null}
      {state.kind === "done" ? (
        <div className="grid justify-items-center gap-3 rounded-2xl border border-line bg-card p-6 text-center" role="status" data-testid="enroll-done">
          <CheckCircle2 className="size-16 text-run-ink" aria-hidden />
          <p className="text-xl font-bold">{t("att.enroll.done")}</p>
          {guest ? null : (
            <Link to="/" className="font-semibold text-action-ink">
              {t("att.punch.home")}
            </Link>
          )}
        </div>
      ) : null}
      {state.kind === "error" ? (
        <div
          className="grid justify-items-center gap-3 rounded-2xl border border-hold-ink/40 bg-card p-6 text-center"
          role="alert"
          data-testid="enroll-refused"
        >
          <AlertTriangle className="size-14 text-hold-ink" aria-hidden />
          <p className="text-xl font-bold">{t(`att.err.${state.error}` as MessageKey)}</p>
        </div>
      ) : null}
    </div>
  );
  return guest ? (
    <GuestFrame>{body}</GuestFrame>
  ) : (
    <Shell title={t("att.enroll.title")} backTo="/">
      {body}
    </Shell>
  );
}

/** not signed in: the brand, the screen's title and the four languages (each written in itself), no menu and nowhere else to go */
function GuestFrame({ children }: { children: ReactNode }) {
  const { t, dir, chosen, setLang } = useT();
  return (
    <div dir={dir} lang={chosen} translate="no" className="notranslate flex min-h-screen flex-col bg-paper text-ink" data-testid="enroll-guest">
      <header className="flex h-14 items-center gap-2 border-b border-line bg-card px-4 text-sm font-extrabold text-title">
        <Brand />
      </header>
      <div className="mx-auto grid w-full max-w-md gap-3 px-4 pt-4">
        <div role="radiogroup" aria-label={t("shell.lang")} className="grid grid-cols-4 gap-1 rounded-lg border border-line bg-card p-1 text-sm">
          {READY_LANGS.map((id) => (
            <button
              key={id}
              type="button"
              role="radio"
              aria-checked={chosen === id}
              lang={id}
              onClick={() => setLang(id)}
              className={`h-10 rounded-md font-semibold ${chosen === id ? "bg-header text-card" : "text-muted hover:bg-paper"}`}
            >
              {langInfo(id).label}
            </button>
          ))}
        </div>
        <h1 className="text-2xl font-extrabold text-ink">{t("att.enroll.title")}</h1>
      </div>
      {children}
    </div>
  );
}
