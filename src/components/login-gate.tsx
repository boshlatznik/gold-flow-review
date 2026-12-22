/**
 * Site login from the attendance clock, in the browser (the owner 14.12.2026; rules: lib/mes/rules/login-gate.ts).
 * - "revoked": this computer was signed in as a worker who then clocked out. The owner's window asks "להישאר מחובר בשם <שם>?" with the
 *   name (a shift computer); no answer within 5 minutes = this computer signs out. "Stay" keeps this one session (keepThisSession).
 * - "notIn": signed in with no entry punch. Only /punch opens; every other screen says what to do.
 * The state comes from bootstrap (the profile) and from any server call refused by the gate (start.ts sends "gf-login-gate"). Nothing
 * here asks the server on a timer: the 5 minutes are counted in the browser.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BarButton, Shell, useReloadPlant } from "@/components/mes-ui";
import { leaveNow, SignOutAsk } from "@/components/sign-out-prompt";
import { useT } from "@/lib/i18n";
import { answerStage, clockText, type AskStage } from "@/lib/mes/rules/sign-out-prompt";
import { notInPath, type GateState } from "@/lib/mes/rules/login-gate";
import { keepThisSession } from "@/modules/attendance/api";

export const GATE_EVENT = "gf-login-gate";

/** the gate's state for this tab: the profile's, until a server call says otherwise */
export function useLoginGate(profile: { loginGate?: GateState; displayName: string } | null): { state: GateState; name: string } {
  const [seen, setSeen] = useState<{ state: GateState; name: string } | null>(null);
  // a new profile (bootstrap again: after a punch, "stay" or "continue") is the fresh word
  useEffect(() => setSeen(null), [profile]);
  useEffect(() => {
    const on = (e: Event) => {
      const d = (e as CustomEvent<{ state: GateState; name: string }>).detail;
      if (d && (d.state === "revoked" || d.state === "notIn")) setSeen({ state: d.state, name: d.name });
    };
    window.addEventListener(GATE_EVENT, on);
    return () => window.removeEventListener(GATE_EVENT, on);
  }, []);
  return seen ?? { state: profile?.loginGate ?? "ok", name: profile?.displayName ?? "" };
}

/** wraps the screen: the question over it ("revoked"), or the not-clocked-in screen instead of it ("notIn", except /punch) */
export function LoginGate({ state, name, path, children }: { state: GateState; name: string; path: string; children: ReactNode }) {
  if (state === "notIn" && !notInPath(path)) return <NotClockedIn />;
  return (
    <>
      {children}
      {state === "revoked" ? <ClockedOutAsk name={name} /> : null}
    </>
  );
}

function ClockedOutAsk({ name }: { name: string }) {
  const { t } = useT();
  const reload = useReloadPlant();
  const askedAt = useRef(Date.now());
  const leaving = useRef(false);
  const [stage, setStage] = useState<AskStage>(() => answerStage(askedAt.current, Date.now()));
  const [error, setError] = useState("");
  useEffect(() => {
    // the browser's own clock: no request leaves the computer until someone answers
    const id = window.setInterval(() => setStage(answerStage(askedAt.current, Date.now())), 1000);
    return () => window.clearInterval(id);
  }, []);
  useEffect(() => {
    if (stage.stage !== "signOut" || leaving.current) return;
    leaving.current = true;
    leaveNow();
  }, [stage.stage]);
  if (stage.stage !== "ask") return null;
  return (
    <SignOutAsk
      title={t("gate.askTitle", { name })}
      body={
        <>
          {t("gate.askBody", { name, time: clockText(stage.secondsLeft) })}
          {error ? <span className="mt-2 block text-late-ink">{error}</span> : null}
        </>
      }
      stayLabel={t("gate.askStay", { name })}
      onStay={() => {
        setError("");
        void keepThisSession()
          .then((r) => (r.ok ? reload() : setError(t("gate.keepFailed"))))
          .catch(() => setError(t("gate.keepFailed")));
      }}
      onLeave={() => {
        leaving.current = true;
        leaveNow();
      }}
    />
  );
}

function NotClockedIn() {
  const { t } = useT();
  const reload = useReloadPlant();
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Shell title="GOLD FLOW">
      <div className="mx-auto grid max-w-md gap-3 p-6" role="status" data-testid="gate-not-in">
        <p className="text-lg font-extrabold">{t("gate.notInTitle")}</p>
        <p>{t("gate.notInBody")}</p>
        {tried ? <p className="text-late-ink">{t("gate.notInStill")}</p> : null}
        <div className="flex flex-wrap gap-2">
          <BarButton
            disabled={busy}
            data-testid="gate-continue"
            onClick={() => {
              setBusy(true);
              void reload()
                .catch(() => undefined)
                .finally(() => {
                  setBusy(false);
                  setTried(true);
                });
            }}
          >
            {t("gate.notInContinue")}
          </BarButton>
          <BarButton tone="ghost" onClick={leaveNow}>
            {t("signOutAsk.leave")}
          </BarButton>
        </div>
      </div>
    </Shell>
  );
}
