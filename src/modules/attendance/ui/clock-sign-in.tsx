import { useState } from "react";
import { ScanLine, Fingerprint } from "lucide-react";
import { BarButton, Note } from "@/components/mes-ui";
import { ScanDialog } from "@/components/scan-dialog";
import { clockSignIn, type ClockLink } from "@/modules/attendance/ui/clock-sign-in-flow";
import { useT, type MessageKey } from "@/lib/i18n";
import { clockLoginHref, parseClockLink } from "@/modules/attendance/rules/code";
import { isNewBuild, readLiveVersion } from "@/lib/new-version";
import { safeSession } from "@/lib/safe-storage";

type Link = ClockLink;

/**
 * The login screen's third way in (the owner 13.12.2026): scan the entrance clock's QR, then the phone's own face / fingerprint / screen lock
 * (the passkey enrolled for the punch) proves who. The server opens the session for that user (src/lib/auth/qr-login.server.ts). It
 * never punches: after the sign-in the worker lands where they were going (from the phone's camera app that is /punch, where the punch
 * is its own press); a scan made here goes on to /punch with the same code (`afterClockSignIn`, the office worker 13.12), never to the home screen. `link`: the clock's link already in hand (the camera app opened /punch while signed out); otherwise the camera opens
 * here. Every text in the worker's language (he / en / th / hi).
 */
/** `onScan`: the code about to be signed in with, told before the sign-in (the login screen may move on as soon as the session exists) */
export function ClockSignIn({ link, onScan, onDone }: { link: Link | null; onScan?: (scanned: Link) => void; onDone: (scanned: Link) => Promise<void> | void }) {
  const { t } = useT();
  const [scanning, setScanning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [noPhoneHint, setNoPhoneHint] = useState(false);

  const fail = (code: string) => {
    setError(t(`att.err.${code}` as MessageKey));
    setNoPhoneHint(code === "passkeyFailed" || code === "noMember");
  };

  async function go(l: Link) {
    setError("");
    setNoPhoneHint(false);
    setBusy(true);
    try {
      // a login screen left open across a deploy runs the old code (the office worker 13.12): a newer site → the fresh page first, scan in hand.
      // Once per version per tab (the same key as components/new-version-reload.tsx), so a lagging server never loops
      const current = (window as Window & { __gfBuildId?: string }).__gfBuildId ?? import.meta.env.VITE_BUILD_ID;
      const remote = await readLiveVersion().catch(() => undefined);
      if (isNewBuild(current, remote) && safeSession.getItem("gf-new-version") !== remote) {
        safeSession.setItem("gf-new-version", remote as string);
        window.location.assign(clockLoginHref(l));
        return;
      }
      onScan?.(l);
      const r = await clockSignIn(l);
      if (!r.ok) return fail(r.error);
      await onDone(l);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-3" data-testid="clock-sign-in">
      <p className="text-sm leading-relaxed text-muted">{link ? t("login.clockFromLink") : t("login.clockHint")}</p>
      <BarButton type="button" disabled={busy} onClick={() => (link ? void go(link) : setScanning(true))} data-testid="clock-go">
        <span className="inline-flex items-center gap-2">
          {link ? <Fingerprint className="size-5" aria-hidden /> : <ScanLine className="size-5" aria-hidden />}
          {busy ? t("login.busy") : link ? t("login.clockGo") : t("login.clockScan")}
        </span>
      </BarButton>
      <Note text={error} />
      {noPhoneHint ? <p className="text-sm text-muted">{t("login.clockNoPhone")}</p> : null}
      {scanning ? (
        <ScanDialog
          onClose={() => setScanning(false)}
          onCode={(text) => {
            setScanning(false);
            const l = parseClockLink(text, window.location.origin);
            if (!l) {
              setError(t("login.clockNotClock"));
              return;
            }
            void go(l);
          }}
        />
      ) : null}
    </div>
  );
}
