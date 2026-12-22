/**
 * קליטת תעודה חתומה מהלקוח: צילום במצלמת הטלפון, או קובץ/תמונה (PDF, JPG, PNG).
 *
 * 1. בוחרים מקור → 2. רואים תצוגה מקדימה → 3. "אישור קליטה".
 * באישור (receiveSignedNote בשרת): הקובץ נשמר, התעודה מסומנת "נשלחה" (נמסרה), נרשמת תנועה בפקעות,
 * וכשכל הכמות יצאה — הפקע יוצאת מ"ממתין למשלוח".
 * תמונה מהמצלמה מוקטנת בדפדפן (עד 2000 פיקסלים, JPEG) כדי שלא תעבור את מגבלת הגודל.
 */
import { Camera, FileUp, RotateCcw, X } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { BarButton } from "@/components/mes-ui";
import { receiveSignedNote } from "@/lib/mes/api";

type Picked = { name: string; mime: string; data: string; preview: string; size: number };

const MAX_SIDE = 2000;

function readAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("לא הצלחתי לקרוא את הקובץ"));
    reader.readAsDataURL(file);
  });
}

/** תמונה: הקטנה ל־JPEG. PDF: כמו שהוא. */
async function prepare(file: File): Promise<Picked> {
  const isImage = file.type.startsWith("image/");
  if (!isImage) {
    if (file.type !== "application/pdf") throw new Error("אפשר לקלוט תמונה או PDF בלבד");
    const url = await readAsDataUrl(file);
    return { name: file.name, mime: file.type, data: url.split(",")[1] ?? "", preview: "", size: file.size };
  }
  const url = await readAsDataUrl(file);
  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error("התמונה לא נפתחה. נסו לצלם שוב"));
    el.src = url;
  });
  const scale = Math.min(1, MAX_SIDE / Math.max(img.width, img.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(img.width * scale);
  canvas.height = Math.round(img.height * scale);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("הדפדפן לא תומך בעיבוד תמונה");
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const jpeg = canvas.toDataURL("image/jpeg", 0.82);
  const base = file.name.replace(/\.[^.]+$/, "") || "תעודה-חתומה";
  return { name: `${base}.jpg`, mime: "image/jpeg", data: jpeg.split(",")[1] ?? "", preview: jpeg, size: Math.round(((jpeg.length - 23) * 3) / 4) };
}

export function SignedNotePanel({ id, label, onDone, onCancel }: { id: string; label: string; onDone: (summary: string) => void; onCancel?: () => void }) {
  const cameraRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function onFile(file: File | undefined) {
    if (!file) return;
    setError("");
    try {
      setPicked(await prepare(file));
    } catch (e) {
      setError(e instanceof Error ? e.message : "לא הצלחתי לקרוא את הקובץ");
    }
  }

  async function confirm() {
    if (!picked) return;
    setBusy(true);
    setError("");
    const res = await receiveSignedNote({ data: { id, name: picked.name, mime: picked.mime, data: picked.data } });
    setBusy(false);
    if (!res.ok) {
      setError(res.error);
      return;
    }
    const closed = res.data.closedJobs;
    onDone(
      closed.length
        ? `התעודה החתומה נקלטה. ${label} נמסרה, ופקע ${closed.join(", ")} יצאה מ"ממתין למשלוח". נרשם בתנועות.`
        : `התעודה החתומה נקלטה. ${label} נמסרה ונרשם בתנועות. יתרה שעוד במחסן נשארת ב"ממתין למשלוח".`,
    );
  }

  return (
    <div className="grid gap-3">
      <input ref={cameraRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} />
      <input ref={fileRef} type="file" accept="application/pdf,image/*" className="hidden" onChange={(e) => void onFile(e.target.files?.[0])} />

      {!picked ? (
        <>
          <p className="text-sm text-muted">אחרי שהלקוח חתם: מצלמים או מעלים את התעודה. היא נשמרת כאן, והמשלוח נרשם כ"נמסר".</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <SourceButton icon={<Camera className="size-6" />} title="צילום במצלמה" hint="פותח את המצלמה בטלפון" onClick={() => cameraRef.current?.click()} />
            <SourceButton icon={<FileUp className="size-6" />} title="קובץ או תמונה" hint="PDF, JPG או PNG מהמחשב או מהגלריה" onClick={() => fileRef.current?.click()} />
          </div>
        </>
      ) : (
        <div className="grid gap-2">
          {picked.preview ? (
            <img src={picked.preview} alt="תצוגה מקדימה של התעודה החתומה" className="max-h-80 w-full rounded-lg border border-line bg-paper object-contain" />
          ) : (
            <p className="rounded-lg border border-line bg-paper px-3 py-6 text-center text-sm">📄 {picked.name}</p>
          )}
          <p className="text-xs text-muted">
            {picked.name} · {(picked.size / 1024).toLocaleString("he-IL", { maximumFractionDigits: 0 })} KB
          </p>
          <p className="rounded-lg bg-setup/60 px-3 py-2 text-sm">
            באישור: התעודה תסומן <span className="font-semibold">נשלחה · נמסרה ללקוח</span>, תירשם תנועה בפקע, והכמות שנמסרה תצא מ"ממתין למשלוח". אחרי הקליטה אי אפשר לבטל את התעודה.
          </p>
          <div className="flex flex-wrap gap-2">
            <BarButton disabled={busy} onClick={() => void confirm()}>
              {busy ? "קולט…" : "אישור קליטה"}
            </BarButton>
            <BarButton tone="ghost" disabled={busy} onClick={() => setPicked(null)}>
              <RotateCcw className="size-4" />
              צילום / קובץ אחר
            </BarButton>
            {onCancel ? (
              <BarButton tone="ghost" disabled={busy} onClick={onCancel}>
                סגירה
              </BarButton>
            ) : null}
          </div>
        </div>
      )}
      {error ? (
        <p className="rounded-lg bg-hold px-3 py-2 text-sm" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function SourceButton({ icon, title, hint, onClick }: { icon: ReactNode; title: string; hint: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-20 items-center gap-3 rounded-xl border-2 border-action/40 bg-card px-4 text-right hover:border-action hover:bg-action/5 focus-visible:ring-2 focus-visible:ring-action"
    >
      <span className="grid size-12 shrink-0 place-items-center rounded-xl bg-action-tint text-action-ink">{icon}</span>
      <span>
        <span className="block font-semibold">{title}</span>
        <span className="block text-xs text-muted">{hint}</span>
      </span>
    </button>
  );
}

/** חלון קליטה מעל הרשימה או המגירה. Esc סוגר. */
export function SignedNoteDialog({ id, label, customer, onClose, onDone }: { id: string; label: string; customer: string; onClose: () => void; onDone: (summary: string) => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="no-print fixed inset-0 z-[60] grid place-items-center bg-ink/40 p-3" role="presentation" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <section role="dialog" aria-modal="true" aria-labelledby="pod-title" className="flex max-h-[92vh] w-full max-w-lg flex-col overflow-hidden rounded-xl border border-line bg-card shadow-lg">
        <header className="flex items-center justify-between gap-2 border-b border-line px-4 py-3">
          <h2 id="pod-title" className="text-lg font-bold">
            קליטת תעודה חתומה · <bdi dir="ltr">{label}</bdi>
            <span className="block text-sm font-normal text-muted">{customer}</span>
          </h2>
          <button type="button" aria-label="סגירה" className="grid size-10 place-items-center rounded-lg hover:bg-paper" onClick={onClose}>
            <X className="size-5" />
          </button>
        </header>
        <div className="overflow-y-auto px-4 py-3">
          <SignedNotePanel id={id} label={label} onDone={onDone} onCancel={onClose} />
        </div>
      </section>
    </div>
  );
}
