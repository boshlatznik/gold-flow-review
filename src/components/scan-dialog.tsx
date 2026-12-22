/**
 * סריקת ברקוד / QR מהמצלמה (טאבלט או נייד): המצלמה האחורית, זיהוי כל כמה רגעים, ובזיהוי הראשון — onCode וסגירה.
 * BarcodeDetector מובנה בדפדפן (Chrome באנדרואיד); איפה שאין — אותו ממשק מהספרייה (barcode-detector).
 * בלי מצלמה (או בלי הרשאה) — הקלדת המספר ביד.
 */
import { Camera, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BarButton, TextInput } from "@/components/mes-ui";
import { useT } from "@/lib/i18n";

export type Detector = { detect: (source: HTMLVideoElement) => Promise<{ rawValue: string }[]> };

export async function makeDetector(): Promise<Detector> {
  const formats = ["qr_code", "code_128", "code_39", "ean_13", "ean_8", "data_matrix"];
  const native = (globalThis as { BarcodeDetector?: new (o: { formats: string[] }) => Detector }).BarcodeDetector;
  if (native) {
    try {
      return new native({ formats });
    } catch {
      // הדפדפן מכיר את הממשק אבל לא את הפורמטים — הספרייה
    }
  }
  const { BarcodeDetector } = await import("barcode-detector/ponyfill");
  return new BarcodeDetector({ formats: formats as never }) as unknown as Detector;
}

export function ScanDialog({ onCode, onClose }: { onCode: (text: string) => void; onClose: () => void }) {
  const { t } = useT();
  const video = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState("");
  const [typed, setTyped] = useState("");
  // המצלמה נפתחת פעם אחת; הפונקציה העדכנית נקראת דרך ref (בלי לפתוח מחדש בכל רינדור)
  const handler = useRef(onCode);
  handler.current = onCode;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer = 0;
    let stopped = false;
    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
        if (stopped || !video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        const detector = await makeDetector();
        const tick = async () => {
          if (stopped || !video.current) return;
          try {
            const found = await detector.detect(video.current);
            const text = found.find((f) => f.rawValue)?.rawValue;
            if (text) {
              stopped = true;
              handler.current(text);
              return;
            }
          } catch {
            // מסגרת שלא נקראה — ממשיכים
          }
          timer = window.setTimeout(() => void tick(), 250);
        };
        void tick();
      } catch {
        setError(t("sc.noCamera"));
      }
    })();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/70 p-3" role="dialog" aria-label={t("sc.title")}>
      <div className="grid w-full max-w-md gap-3 rounded-2xl bg-card p-3">
        <div className="flex items-center justify-between">
          <h2 className="flex items-center gap-2 font-bold">
            <Camera className="size-5" />
            {t("sc.heading")}
          </h2>
          <button type="button" onClick={onClose} className="grid size-10 place-items-center rounded-lg border border-line" aria-label={t("common.closeIcon")}>
            <X className="size-5" />
          </button>
        </div>
        {error ? (
          <p className="text-sm text-hold-ink">{error}</p>
        ) : (
          <div className="relative overflow-hidden rounded-xl bg-black">
            <video ref={video} className="aspect-[4/3] w-full object-cover" muted playsInline />
            <div className="pointer-events-none absolute inset-[18%] rounded-lg border-4 border-white/80" aria-hidden />
          </div>
        )}
        <p className="text-xs text-muted">{t("sc.aim")}</p>
        <form
          className="flex gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (typed.trim()) onCode(typed.trim());
          }}
        >
          <TextInput dir="ltr" inputMode="text" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={t("sc.orNo")} aria-label={t("sc.no")} />
          <BarButton type="submit" disabled={!typed.trim()}>
            {t("sc.enter")}
          </BarButton>
        </form>
      </div>
    </div>
  );
}
