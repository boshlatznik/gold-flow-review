/**
 * "להתנתק?" (the owner 14.12.2026): one window for two cases — an owner with 10 quiet minutes (here), and a computer still signed in
 * as a worker who clocked out ("התראה כמו אצל הבעלים - אותה שיטה", next PR). No answer within 5 minutes = this computer signs out.
 * The minutes are counted in the browser only: nothing here asks the server until "להישאר מחובר" renews the session.
 * Rules: lib/mes/rules/sign-out-prompt.ts.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BarButton } from "@/components/mes-ui";
import { authClient, signOut } from "@/lib/auth/client";
import { useT } from "@/lib/i18n";
import { safeLocal } from "@/lib/safe-storage";
import { ACTIVITY_KEY, ACTIVITY_WRITE_MS, PRIVATE_DEVICE_KEY, clockText, latestActivity, ownerAskedHere, ownerIdleStage, type AskStage } from "@/lib/mes/rules/sign-out-prompt";

/** the window itself: a title, a line with the time left, "stay" and "sign out" */
export function SignOutAsk({ title, body, stayLabel, onStay, onLeave, extra }: { title: string; body: ReactNode; stayLabel: string; onStay: () => void; onLeave: () => void; extra?: ReactNode }) {
  const { t } = useT();
  return (
    <div className="no-print fixed inset-0 z-[60] grid place-items-center bg-ink/40 p-4" data-testid="sign-out-ask">
      <section role="alertdialog" aria-modal="true" aria-labelledby="sign-out-ask-title" className="grid w-full max-w-sm gap-3 rounded-xl border border-line bg-card p-4 shadow-lg">
        <h2 id="sign-out-ask-title" className="text-lg font-extrabold">
          {title}
        </h2>
        <p>{body}</p>
        <div className="flex flex-wrap gap-2">
          <BarButton onClick={onStay} data-testid="sign-out-ask-stay">
            {stayLabel}
          </BarButton>
          <BarButton tone="ghost" onClick={onLeave} data-testid="sign-out-ask-leave">
            {t("signOutAsk.leave")}
          </BarButton>
        </div>
        {extra}
      </section>
    </div>
  );
}

/** sign this computer out; if the server can't be reached, still leave to the sign-in screen */
export function leaveNow(): void {
  void signOut("/login").catch(() => {
    window.location.href = "/login";
  });
}

/** the session is read again from the server (not the 5-minute cookie copy), so the answer renews it */
export function renewSession(): void {
  void authClient.getSession({ query: { disableCookieCache: true } }).catch(() => undefined);
}

const ACTIVITY_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "scroll"] as const;

/**
 * an owner's session: 10 quiet minutes in every tab of the site → "להתנתק?"; 5 more with no answer → signed out.
 * Never on the owner's private devices (the owner 16.12.2026): a phone, or a computer marked "מכשיר פרטי" from the question.
 */
export function OwnerIdlePrompt({ phone }: { phone: boolean }) {
  const [privateMark, setPrivateMark] = useState(() => safeLocal.getItem(PRIVATE_DEVICE_KEY));
  if (!ownerAskedHere({ phone, privateMark })) return null;
  return (
    <OwnerIdleAsk
      onPrivate={() => {
        safeLocal.setItem(PRIVATE_DEVICE_KEY, "1");
        setPrivateMark("1");
        renewSession();
      }}
    />
  );
}

function OwnerIdleAsk({ onPrivate }: { onPrivate: () => void }) {
  const { t } = useT();
  const mine = useRef(Date.now());
  const written = useRef(0);
  const leaving = useRef(false);
  const [stage, setStage] = useState<AskStage>({ stage: "none" });
  const asking = useRef(false);
  asking.current = stage.stage !== "none";

  const recompute = () => setStage(ownerIdleStage(latestActivity(safeLocal.getItem(ACTIVITY_KEY), mine.current), Date.now()));
  const note = (force: boolean) => {
    const now = Date.now();
    mine.current = now;
    if (force || now - written.current >= ACTIVITY_WRITE_MS) {
      written.current = now;
      safeLocal.setItem(ACTIVITY_KEY, String(now));
    }
  };

  useEffect(() => {
    note(true);
    // while the question shows, only its buttons answer it: a passing mouse does not
    const touch = () => {
      if (!asking.current) note(false);
    };
    for (const e of ACTIVITY_EVENTS) window.addEventListener(e, touch, { passive: true, capture: true });
    // another tab of the site was used, or answered "stay"
    const onStorage = (e: StorageEvent) => {
      if (e.key === ACTIVITY_KEY) recompute();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") recompute();
    };
    window.addEventListener("storage", onStorage);
    document.addEventListener("visibilitychange", onVisible);
    // the browser's own clock, once a second: no request leaves the computer
    const id = window.setInterval(recompute, 1000);
    return () => {
      for (const e of ACTIVITY_EVENTS) window.removeEventListener(e, touch, { capture: true });
      window.removeEventListener("storage", onStorage);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(id);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (stage.stage !== "signOut" || leaving.current) return;
    leaving.current = true;
    leaveNow();
  }, [stage.stage]);

  if (stage.stage !== "ask") return null;
  return (
    <SignOutAsk
      title={t("signOutAsk.ownerTitle")}
      body={t("signOutAsk.ownerBody", { time: clockText(stage.secondsLeft) })}
      stayLabel={t("signOutAsk.ownerStay")}
      onStay={() => {
        note(true);
        recompute();
        renewSession();
      }}
      onLeave={() => {
        leaving.current = true;
        leaveNow();
      }}
      extra={
        <button type="button" className="justify-self-start text-sm text-muted underline" onClick={onPrivate} data-testid="sign-out-ask-private">
          {t("signOutAsk.ownerPrivate")}
        </button>
      }
    />
  );
}
