import { useEffect, useState } from "react";
import { Link, useRouterState } from "@tanstack/react-router";
import { LogIn, LogOut, CheckCircle2, AlertTriangle } from "lucide-react";
import { Shell, useReloadPlant } from "@/components/mes-ui";
import { useT, type MessageKey } from "@/lib/i18n";
import { checkPunchLink, punchChallengeFor, punchNow } from "@/modules/attendance/api";
import { israelTime, type Direction, type PunchError } from "@/modules/attendance/rules/punch";
import { signOut } from "@/lib/auth/client";

/** after an exit punch the worker is signed out of the site (the owner 13.12.2026: "ינתק אותו מהמערכת כשיבצע יציאה"), once they saw it */
export const SIGN_OUT_AFTER_EXIT_MS = 3000;

/**
 * /punch?k=&c=&t= — the worker's own phone opened the link in the entrance QR (the owner 8.12.2026). Signed out: the sign-in comes first and
 * returns here (routes/_app.tsx). One big button: כניסה / יציאה, pre-selected by the worker's last punch and changeable. When the plant
 * requires it (default), the press asks the phone's own face / fingerprint / screen lock (WebAuthn, a challenge bound to this kiosk, step
 * and in/out) before the punch. Every refusal in the worker's language (he / en / th / hi).
 */
export function PunchPage() {
  const { t } = useT();
  const reloadPlant = useReloadPlant();
  const search = useRouterState({ select: (s) => s.location.search as Record<string, unknown> });
  const input = { k: String(search.k ?? ""), c: String(search.c ?? ""), t: String(search.t ?? "") };
  const [state, setState] = useState<
    | { kind: "loading" }
    | { kind: "ready"; name: string; direction: Direction; last: { direction: Direction; at: string } | null; needsPhone: boolean }
    | { kind: "busy"; direction: Direction }
    | { kind: "done"; direction: Direction; at: string; name: string }
    | { kind: "refused"; error: PunchError | "network" }
  >({ kind: "loading" });

  useEffect(() => {
    let live = true;
    checkPunchLink({ data: input })
      .then((r) => {
        if (!live) return;
        if (!r.ok) return setState({ kind: "refused", error: "network" });
        const c = r.data;
        if (!c.ok) return setState({ kind: "refused", error: c.error });
        setState({ kind: "ready", name: c.name, direction: c.suggested, last: c.last, needsPhone: c.needsPhone });
      })
      .catch(() => live && setState({ kind: "refused", error: "network" }));
    return () => {
      live = false;
    };
    // the link is read once, when the screen opens
  }, []);

  async function go(direction: Direction, needsPhone: boolean) {
    setState({ kind: "busy", direction });
    try {
      let assertion: unknown = null;
      if (needsPhone) {
        const ch = await punchChallengeFor({ data: { ...input, direction } });
        if (!ch.ok) return setState({ kind: "refused", error: "network" });
        if (!ch.data.ok) return setState({ kind: "refused", error: ch.data.error });
        const { startAuthentication } = await import("@simplewebauthn/browser");
        try {
          assertion = await startAuthentication({ optionsJSON: JSON.parse(ch.data.options) });
        } catch {
          return setState({ kind: "refused", error: "passkeyFailed" });
        }
      }
      const r = await punchNow({ data: { ...input, direction, assertion } as never });
      if (!r.ok) return setState({ kind: "refused", error: "network" });
      if (!r.data.ok) return setState({ kind: "refused", error: r.data.error });
      setState({ kind: "done", direction: r.data.direction, at: r.data.at, name: r.data.name });
      // an entry is the permission to sign in (rules/login-gate.ts): the profile is read again, so the other screens open at once
      if (r.data.direction === "in") void reloadPlant().catch(() => undefined);
      if (r.data.direction === "out") window.setTimeout(() => void signOut("/login").catch(() => undefined), SIGN_OUT_AFTER_EXIT_MS);
    } catch {
      setState({ kind: "refused", error: "network" });
    }
  }

  return (
    <Shell title={t("att.punch.title")} backTo="/">
      <div className="mx-auto grid w-full max-w-md gap-4 p-4" data-testid="punch">
        {state.kind === "loading" ? <p className="p-8 text-center text-muted">{t("att.punch.checking")}</p> : null}
        {state.kind === "ready" || state.kind === "busy" ? (
          <ReadyView
            name={state.kind === "ready" ? state.name : ""}
            last={state.kind === "ready" ? state.last : null}
            chosen={state.direction}
            busy={state.kind === "busy"}
            onChoose={(d) => state.kind === "ready" && setState({ ...state, direction: d })}
            needsPhone={state.kind === "ready" ? state.needsPhone : false}
            onPunch={() => state.kind === "ready" && void go(state.direction, state.needsPhone)}
          />
        ) : null}
        {state.kind === "done" ? (
          <div className="grid justify-items-center gap-3 rounded-2xl border border-line bg-card p-6 text-center" role="status" data-testid="punch-done">
            <CheckCircle2 className="size-16 text-run-ink" aria-hidden />
            <p className="text-2xl font-bold">{t(state.direction === "in" ? "att.punch.doneIn" : "att.punch.doneOut", { name: state.name, time: israelTime(new Date(state.at)) })}</p>
            {state.direction === "out" ? <p className="text-sm text-muted" data-testid="punch-signing-out">{t("att.punch.signingOut")}</p> : null}
            <Link to="/" className="font-semibold text-action-ink">
              {t("att.punch.home")}
            </Link>
          </div>
        ) : null}
        {state.kind === "refused" ? (
          <div className="grid justify-items-center gap-3 rounded-2xl border border-hold-ink/40 bg-card p-6 text-center" role="alert" data-testid="punch-refused">
            <AlertTriangle className="size-14 text-hold-ink" aria-hidden />
            <p className="text-xl font-bold">{t(`att.err.${state.error}` as MessageKey)}</p>
            <Link to="/" className="font-semibold text-action-ink">
              {t("att.punch.home")}
            </Link>
          </div>
        ) : null}
      </div>
    </Shell>
  );
}

function ReadyView({
  name,
  last,
  chosen,
  busy,
  onChoose,
  onPunch,
  needsPhone,
}: {
  needsPhone: boolean;
  name: string;
  last: { direction: Direction; at: string } | null;
  chosen: Direction;
  busy: boolean;
  onChoose: (d: Direction) => void;
  onPunch: () => void;
}) {
  const { t } = useT();
  const pick = (d: Direction, Icon: typeof LogIn, key: MessageKey) => (
    <button
      type="button"
      aria-pressed={chosen === d}
      disabled={busy}
      onClick={() => onChoose(d)}
      className={`grid min-h-20 place-items-center gap-1 rounded-xl border-2 text-lg font-bold ${chosen === d ? "border-header bg-header text-card" : "border-line bg-card text-ink"}`}
    >
      <Icon className="size-7" aria-hidden />
      {t(key)}
    </button>
  );
  return (
    <>
      {name ? <p className="text-center text-xl font-semibold">{t("att.punch.hello", { name })}</p> : null}
      {last ? (
        <p className="text-center text-sm text-muted">{t(last.direction === "in" ? "att.punch.lastIn" : "att.punch.lastOut", { time: israelTime(new Date(last.at)) })}</p>
      ) : null}
      <div className="grid grid-cols-2 gap-3">
        {pick("in", LogIn, "att.in")}
        {pick("out", LogOut, "att.out")}
      </div>
      <button type="button" disabled={busy} onClick={onPunch} className="min-h-24 rounded-2xl bg-action text-2xl font-bold text-title disabled:opacity-50" data-testid="punch-go">
        {busy ? t("att.punch.sending") : t(chosen === "in" ? "att.punch.goIn" : "att.punch.goOut")}
      </button>
      {needsPhone ? <p className="text-center text-sm text-muted">{t("att.punch.phoneHint")}</p> : null}
    </>
  );
}
