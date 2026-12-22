/**
 * מצלמת הסריקה של המחסן, משותפת לסריקת משטחים (/ship-scan) ולחתימה על תעודות (/ship-sign).
 */
import { Camera, CameraOff, Flashlight } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { makeDetector } from "@/components/scan-dialog";
import { useT } from "@/lib/i18n";
import { safeLocal } from "@/lib/safe-storage";
import { inApp } from "@/lib/app-bridge";
import { NativeScan, type ScanFeedback } from "@/components/native-scan";

const CAMERA_KEY = "gf-scan-camera";

/**
 * מצלמה רציפה: אותו קוד לא נשלח שוב תוך 3 שניות; בזמן שאלה / שליחה — לא סורקים.
 * בשטח (משתמש, 19.10): נפתחת לבד אם כבר אושרה פעם; פנס למשאית חשוכה (אם יש לטלפון); המסך לא נכבה בזמן סריקה.
 */
/** inside the one app's shell: the native scanner (components/native-scan.tsx); in a browser: the web camera below, as before */
/** `wake`: a number the screen raises to open the camera now and bring it into view ("סריקת השלט הבא", the owner 14.12) */
export function CameraScan({ onCode, paused, feedback, wake = 0 }: { onCode: (code: string) => void; paused: boolean; feedback?: ScanFeedback; wake?: number }) {
  const [native, setNative] = useState(false);
  useEffect(() => setNative(inApp()), []);
  if (native) return <NativeScan onCode={onCode} paused={paused} feedback={feedback} onFallback={() => setNative(false)} wake={wake} />;
  return <WebCameraScan onCode={onCode} paused={paused} wake={wake} />;
}

function WebCameraScan({ onCode, paused, wake }: { onCode: (code: string) => void; paused: boolean; wake: number }) {
  const { t } = useT();
  const video = useRef<HTMLVideoElement>(null);
  const box = useRef<HTMLElement | null>(null);
  const [state, setState] = useState<"off" | "on" | "none">("off");
  useEffect(() => {
    if (!wake) return;
    setState((s) => (s === "none" ? s : "on"));
    const id = window.setTimeout(() => box.current?.scrollIntoView({ block: "center", behavior: "smooth" }), 60);
    return () => window.clearTimeout(id);
  }, [wake]);
  const [torch, setTorch] = useState<{ on: boolean; set: (on: boolean) => void } | null>(null);
  const handler = useRef(onCode);
  handler.current = onCode;
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  // נפתחת לבד: אושרה בעבר בדפדפן הזה, או שהדפדפן אומר שיש הרשאה
  useEffect(() => {
    let remembered = false;
    try {
      remembered = safeLocal.getItem(CAMERA_KEY) === "1";
    } catch {
      remembered = false;
    }
    if (remembered) return setState("on");
    void navigator.permissions
      ?.query({ name: "camera" as PermissionName })
      .then((p) => {
        if (p.state === "granted") setState("on");
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (state !== "on") return;
    let stream: MediaStream | null = null;
    let timer = 0;
    let stopped = false;
    let last = { code: "", at: 0 };
    let lock: { release: () => Promise<void> } | null = null;
    const wake = async () => {
      try {
        const nav = navigator as Navigator & { wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> } };
        if (document.visibilityState === "visible") lock = (await nav.wakeLock?.request("screen")) ?? null;
      } catch {
        lock = null;
      }
    };
    const onVisible = () => void wake();
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
        if (stopped || !video.current) return;
        try {
          safeLocal.setItem(CAMERA_KEY, "1");
        } catch {
          // בלי זיכרון — בפעם הבאה לוחצים "פתיחת המצלמה"
        }
        video.current.srcObject = stream;
        await video.current.play();
        void wake();
        document.addEventListener("visibilitychange", onVisible);
        const track = stream.getVideoTracks()[0];
        const caps = (track?.getCapabilities?.() ?? {}) as { torch?: boolean };
        if (track && caps.torch) {
          const set = (on: boolean) => {
            void track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] }).then(() => setTorch({ on, set }));
          };
          setTorch({ on: false, set });
        }
        const detector = await makeDetector();
        const tick = async () => {
          if (stopped || !video.current) return;
          if (!pausedRef.current) {
            try {
              const text = (await detector.detect(video.current)).find((f) => f.rawValue)?.rawValue;
              const now = Date.now();
              if (text && !(text === last.code && now - last.at < 3000)) {
                last = { code: text, at: now };
                handler.current(text);
              }
            } catch {
              // מסגרת שלא נקראה
            }
          }
          timer = window.setTimeout(() => void tick(), 250);
        };
        void tick();
      } catch {
        try {
          safeLocal.removeItem(CAMERA_KEY);
        } catch {
          // אין מה לנקות
        }
        setState("none");
      }
    })();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
      void lock?.release().catch(() => undefined);
      stream?.getTracks().forEach((t) => t.stop());
      setTorch(null);
    };
  }, [state]);

  function close() {
    try {
      safeLocal.removeItem(CAMERA_KEY);
    } catch {
      // בלי זיכרון
    }
    setState("off");
  }

  if (state === "off") {
    return (
      <button ref={(el) => void (box.current = el)} type="button" onClick={() => setState("on")} className="flex h-32 flex-col items-center justify-center gap-2 rounded-xl bg-header text-lg font-bold text-card">
        <Camera className="size-8" aria-hidden /> {t("ss.openCamera")}
      </button>
    );
  }
  if (state === "none") return <p className="rounded-xl bg-paper p-4 text-sm text-muted">{t("ss.noCamera")}</p>;
  return (
    <div ref={(el) => void (box.current = el)} className="relative overflow-hidden rounded-xl bg-black">
      <video ref={video} className="aspect-[4/3] max-h-[38vh] w-full object-cover" muted playsInline />
      <div className="pointer-events-none absolute inset-x-[10%] top-1/2 h-1/3 -translate-y-1/2 rounded-lg border-4 border-white/80" aria-hidden />
      <div className="absolute inset-x-2 bottom-2 flex justify-between">
        {torch ? (
          <button
            type="button"
            onClick={() => torch.set(!torch.on)}
            aria-pressed={torch.on}
            className={`flex h-11 items-center gap-1 rounded-full px-4 text-sm font-bold ${torch.on ? "bg-setup text-ink" : "bg-black/60 text-white"}`}
          >
            <Flashlight className="size-5" aria-hidden /> {t("ss.torch")}
          </button>
        ) : (
          <span />
        )}
        <button type="button" onClick={close} className="flex h-11 items-center gap-1 rounded-full bg-black/60 px-4 text-sm font-bold text-white">
          <CameraOff className="size-5" aria-hidden /> {t("common.close")}
        </button>
      </div>
    </div>
  );
}
