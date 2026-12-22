/**
 * The one app (the owner 2.12; docs/specs/one-app-bridge.md §3.3–3.5): inside the Android shell, CameraScan uses the app's own scanner
 * (CameraX + ML Kit, continuous, faster than the web camera). Same contract as CameraScan: onCode per read, nothing while paused.
 * While paused (a question on screen) the native scanner is closed, so the person sees the question; "scan" opens it again.
 */
import { ScanLine } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BridgeError, call, on } from "@/lib/app-bridge";
import { useT } from "@/lib/i18n";

export type ScanFeedback = { tone: "ok" | "warn" | "bad"; text: string } | null;

export function NativeScan({ onCode, paused, feedback, onFallback, wake = 0 }: { onCode: (code: string) => void; paused: boolean; feedback?: ScanFeedback; onFallback: () => void; wake?: number }) {
  const { t } = useT();
  const [session, setSession] = useState<string | null>(null);
  const [problem, setProblem] = useState<"" | "denied" | "failed">("");
  const handler = useRef(onCode);
  handler.current = onCode;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;
  const sessionRef = useRef<string | null>(null);
  sessionRef.current = session;
  const opened = useRef(false);

  useEffect(() => {
    const offRead = on("scan.result", (d) => {
      if (d.session !== sessionRef.current || pausedRef.current) return;
      handler.current(String(d.text ?? ""));
    });
    const offClosed = on("scan.closed", (d) => {
      if (d.session === sessionRef.current) setSession(null);
    });
    return () => {
      offRead();
      offClosed();
      const s = sessionRef.current;
      if (s) void call("scan.stop", { session: s }).catch(() => undefined);
    };
  }, []);

  async function open() {
    setProblem("");
    try {
      const r = await call("scan.start", { continuous: true, title: t("ns.open"), hint: t("ns.native") });
      setSession(r.session);
    } catch (e) {
      const code = e instanceof BridgeError ? e.code : "internal";
      if (code === "not_supported") return onFallback();
      if (code === "cancelled") return;
      setProblem(code === "permission_denied" ? "denied" : "failed");
    }
  }

  // opens by itself once, like the web camera that was allowed before
  useEffect(() => {
    if (opened.current || paused) return;
    opened.current = true;
    void open();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused]);

  // the screen asks for the scanner now ("סריקת השלט הבא", the owner 14.12)
  useEffect(() => {
    if (wake && !paused && !sessionRef.current) void open();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wake]);

  // a question on screen: close the scanner so it is seen
  useEffect(() => {
    if (paused && session) void call("scan.stop", { session }).catch(() => undefined);
  }, [paused, session]);

  // the site's answer to the last read, shown on the open scanner
  useEffect(() => {
    if (session && feedback?.text) void call("scan.feedback", { session, tone: feedback.tone, text: feedback.text }).catch(() => undefined);
  }, [feedback, session]);

  return (
    <div className="flex flex-col gap-2">
      <button type="button" onClick={() => void open()} disabled={paused} className="flex h-32 flex-col items-center justify-center gap-2 rounded-xl bg-header text-lg font-bold text-card disabled:opacity-60">
        <ScanLine className="size-8" aria-hidden /> {t("ns.open")}
        <span className="text-xs font-semibold opacity-80">{t("ns.native")}</span>
      </button>
      {problem === "denied" ? (
        <p role="alert" className="flex items-center gap-2 rounded-xl bg-late p-3 text-sm font-semibold text-late-ink">
          {t("ns.denied")}
          <button type="button" className="ms-auto underline" onClick={() => void call("app.openSettings", { screen: "camera" }).catch(() => undefined)}>{t("ns.settings")}</button>
        </p>
      ) : problem === "failed" ? (
        <p role="alert" className="rounded-xl bg-paper p-3 text-sm text-muted">{t("ns.failed")}</p>
      ) : null}
    </div>
  );
}
