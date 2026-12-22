/**
 * צילום בתוך אפליקציית הטאבלט (בעלים 4.11: "המצלמה לא נפתחת ולא ניתן לצלם, אולי קשור לקיוסק?").
 * באפליקציה, "צילום" (input עם capture) פתח את אפליקציית המצלמה של הטאבלט, וזו אפליקציה אחרת: טאבלט נעול לא חייב לפתוח אותה,
 * ואז לא קורה כלום. כאן הלחיצה נתפסת לפני הדפדפן, המצלמה נפתחת בתוך האתר (אותה הרשאה כמו סריקת הברקוד), והתמונה חוזרת ל־onChange
 * של אותו שדה — המסכים לא משתנים, והאפליקציה המותקנת לא צריכה עדכון. לא עובד? ההודעה אומרת למה, ויש מעבר לדרך הקודמת.
 * בדפדפן רגיל ובטלפון — לא מופעל.
 */
import { Camera, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BarButton } from "@/components/mes-ui";
import { useTablet } from "@/components/tablet-mode";
import { useT } from "@/lib/i18n";
import { cameraInput, cameraProblem, type CameraProblem } from "@/lib/mes/rules/tablet";

const PROBLEM = { denied: "tablet.camDenied", none: "tablet.camNone", busy: "tablet.camBusy" } as const;

function CameraDialog({ onPhoto, onOther, onClose }: { onPhoto: (file: File) => void; onOther: () => void; onClose: () => void }) {
  const { t } = useT();
  const video = useRef<HTMLVideoElement>(null);
  const [ready, setReady] = useState(false);
  const [problem, setProblem] = useState<CameraProblem | null>(null);
  const [shot, setShot] = useState<{ file: File; url: string } | null>(null);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let stopped = false;
    void (async () => {
      try {
        // "ideal": הגודל הכי קרוב שהמצלמה נותנת, ולא כישלון — תמונה של מסמך צריכה להיקרא
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 3840 }, height: { ideal: 2160 } }, audio: false });
        if (stopped) {
          stream.getTracks().forEach((s) => s.stop());
          return;
        }
        if (!video.current) return;
        video.current.srcObject = stream;
        await video.current.play();
        setReady(true);
      } catch (e) {
        if (!stopped) setProblem(cameraProblem(e instanceof Error ? e.name : ""));
      }
    })();
    return () => {
      stopped = true;
      stream?.getTracks().forEach((s) => s.stop());
    };
  }, []);

  useEffect(() => () => {
    if (shot) URL.revokeObjectURL(shot.url);
  }, [shot]);

  function take() {
    const v = video.current;
    if (!v?.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    canvas.getContext("2d")?.drawImage(v, 0, 0);
    canvas.toBlob(
      (blob) => {
        if (!blob) return setProblem("busy");
        setShot({ file: new File([blob], `photo-${Date.now()}.jpg`, { type: "image/jpeg" }), url: URL.createObjectURL(blob) });
      },
      "image/jpeg",
      0.92,
    );
  }

  return (
    <div className="fixed inset-0 z-[60] flex flex-col bg-black" role="dialog" aria-label={t("tablet.camTitle")}>
      <div className="flex shrink-0 items-center justify-between bg-card px-3 py-2">
        <h2 className="flex items-center gap-2 font-bold text-title">
          <Camera className="size-5" />
          {t("tablet.camTitle")}
        </h2>
        <button type="button" onClick={onClose} className="grid size-11 place-items-center rounded-lg border border-line" aria-label={t("common.closeIcon")}>
          <X className="size-5" />
        </button>
      </div>
      <div className="relative min-h-0 flex-1">
        {/* הווידאו נשאר פתוח מאחורי התצוגה: "צילום מחדש" בלי לפתוח את המצלמה שוב */}
        <video ref={video} className={`absolute inset-0 size-full object-contain ${shot || problem ? "invisible" : ""}`} muted playsInline />
        {shot ? <img src={shot.url} alt="" className="absolute inset-0 size-full object-contain" /> : null}
        {!ready && !problem ? <p className="absolute inset-0 grid place-items-center text-card">{t("tablet.camOpening")}</p> : null}
        {problem ? (
          <div className="absolute inset-0 grid place-items-center p-4">
            <div className="grid w-full max-w-md gap-3 rounded-xl bg-card p-4">
              <p className="text-base font-semibold text-hold-ink" role="alert">
                {t(PROBLEM[problem])}
              </p>
              <BarButton tone="ghost" onClick={onOther}>
                {t("tablet.camOther")}
              </BarButton>
            </div>
          </div>
        ) : null}
      </div>
      {problem ? null : (
        <div className="flex shrink-0 justify-center gap-3 bg-card p-3">
          {shot ? (
            <>
              <BarButton tone="ghost" onClick={() => setShot(null)}>
                {t("tablet.camAgain")}
              </BarButton>
              <BarButton onClick={() => onPhoto(shot.file)}>{t("tablet.camUse")}</BarButton>
            </>
          ) : (
            <BarButton disabled={!ready} onClick={take}>
              {t("tablet.camShoot")}
            </BarButton>
          )}
        </div>
      )}
    </div>
  );
}

export function TabletCamera() {
  const on = useTablet();
  const [input, setInput] = useState<HTMLInputElement | null>(null);
  // "הדרך הקודמת" לוחצת על אותו שדה — הפעם הלחיצה עוברת לאפליקציה
  const pass = useRef(false);

  useEffect(() => {
    if (!on) return;
    const onClick = (e: MouseEvent) => {
      const el = e.target;
      if (pass.current || !(el instanceof HTMLInputElement)) return;
      if (!cameraInput({ type: el.type, accept: el.accept, capture: el.hasAttribute("capture"), disabled: el.disabled })) return;
      e.preventDefault();
      setInput(el);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [on]);

  if (!input) return null;
  return (
    <CameraDialog
      onClose={() => setInput(null)}
      onPhoto={(file) => {
        const files = new DataTransfer();
        files.items.add(file);
        input.files = files.files;
        input.dispatchEvent(new Event("change", { bubbles: true }));
        setInput(null);
      }}
      onOther={() => {
        setInput(null);
        pass.current = true;
        input.click();
        pass.current = false;
      }}
    />
  );
}
