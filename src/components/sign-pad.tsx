/**
 * משטח החתימה המשותף (הבעלים 2.12: "משטח החתימה בכל מסך הופך ל־3/4 ממסך הטלפון ... ובכל מקום שאפשר לחתום"; docs/specs/whatsapp-sign.md §9).
 * 75% מגובה המסך (במחשב עד 600), טוב גם לרוחב, ביטול קו וניקוי בתוך המשטח. אצבע, עט או עכבר — אצבע אחת בכל פעם.
 * הדף שואל דרך ה־ref: empty() — אין עדיין חתימה; png() — התמונה (base64, רקע לבן, חתוכה לדיו, עד 1000 × 500); clear().
 * החשבון ב־rules/sign-pad.ts.
 */
import { Eraser, Undo2 } from "lucide-react";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { loadBook, makeT, useT, type Lang } from "@/lib/i18n";
import { canvasRatio, exportPlan, hasSignature, padHeight, undoStroke, type Point, type Stroke } from "@/lib/mes/rules/sign-pad";

export type SignPadHandle = { empty: () => boolean; png: () => string | null; clear: () => void };

const INK = "#1d2733";
const WIDTH = 3;

function drawAll(g: CanvasRenderingContext2D, strokes: readonly Stroke[], width: number) {
  g.lineWidth = width;
  g.lineCap = "round";
  g.lineJoin = "round";
  g.strokeStyle = INK;
  for (const s of strokes) {
    if (!s.length) continue;
    g.beginPath();
    g.moveTo(s[0]!.x, s[0]!.y);
    if (s.length === 1) g.lineTo(s[0]!.x + 0.1, s[0]!.y);
    // קו חלק: קשת בין אמצעי הקטעים
    for (let i = 1; i < s.length - 1; i++) g.quadraticCurveTo(s[i]!.x, s[i]!.y, (s[i]!.x + s[i + 1]!.x) / 2, (s[i]!.y + s[i + 1]!.y) / 2);
    if (s.length > 1) g.lineTo(s[s.length - 1]!.x, s[s.length - 1]!.y);
    g.stroke();
  }
}

/** lang — לדף ציבורי בלי בחירת שפה (קישור ללקוח): השפה של התעודה. בלי — השפה של המסך */
export const SignPad = forwardRef<SignPadHandle, { lang?: Lang; label?: string; disabled?: boolean; testId?: string }>(function SignPad({ lang, label, disabled, testId = "sign-pad" }, ref) {
  const screen = useT();
  const [, setLoaded] = useState(0);
  useEffect(() => {
    if (!lang) return;
    let live = true;
    void loadBook(lang).then(() => live && setLoaded((n) => n + 1));
    return () => {
      live = false;
    };
  }, [lang]);
  const { t } = lang ? makeT(lang) : screen;

  const canvas = useRef<HTMLCanvasElement>(null);
  const strokes = useRef<Stroke[]>([]);
  const pointer = useRef<number | null>(null);
  const [count, setCount] = useState(0);
  const [height, setHeight] = useState(260);
  const [portraitPhone, setPortraitPhone] = useState(false);

  const redraw = useCallback(() => {
    const c = canvas.current;
    if (!c) return;
    const ratio = canvasRatio(window.devicePixelRatio);
    const w = Math.round(c.clientWidth * ratio);
    const h = Math.round(c.clientHeight * ratio);
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const g = c.getContext("2d");
    if (!g) return;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, c.clientWidth, c.clientHeight);
    drawAll(g, strokes.current, WIDTH);
  }, []);

  // 3/4 מגובה המסך; מתעדכן בסיבוב ובשינוי גודל החלון
  useEffect(() => {
    const fit = () => {
      const fine = window.matchMedia?.("(pointer: fine)").matches ?? false;
      const desktop = fine && window.innerWidth >= 768;
      setHeight(padHeight(window.innerHeight, desktop));
      setPortraitPhone(!fine && window.innerHeight > window.innerWidth);
    };
    fit();
    window.addEventListener("resize", fit);
    window.addEventListener("orientationchange", fit);
    return () => {
      window.removeEventListener("resize", fit);
      window.removeEventListener("orientationchange", fit);
    };
  }, []);
  useEffect(() => {
    redraw();
  }, [height, count, redraw]);

  const clear = useCallback(() => {
    strokes.current = [];
    pointer.current = null;
    setCount(0);
    redraw();
  }, [redraw]);

  useImperativeHandle(
    ref,
    () => ({
      empty: () => !hasSignature(strokes.current),
      clear,
      png: () => {
        const c = canvas.current;
        if (!c || !hasSignature(strokes.current)) return null;
        const plan = exportPlan(strokes.current, c.clientWidth, c.clientHeight);
        if (!plan) return null;
        const out = document.createElement("canvas");
        out.width = plan.out.w;
        out.height = plan.out.h;
        const g = out.getContext("2d")!;
        g.fillStyle = "#fff";
        g.fillRect(0, 0, out.width, out.height);
        g.setTransform(plan.scale, 0, 0, plan.scale, -plan.crop.x * plan.scale, -plan.crop.y * plan.scale);
        drawAll(g, strokes.current, Math.max(WIDTH, 2 / plan.scale));
        return out.toDataURL("image/png").split(",")[1] ?? null;
      },
    }),
    [clear],
  );

  const at = (e: ReactPointerEvent<HTMLCanvasElement>): Point => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  return (
    <div className="relative w-full select-none" style={{ height }}>
      <canvas
        ref={canvas}
        data-testid={testId}
        aria-label={label ?? t("signPad.label")}
        className={`block h-full w-full rounded-lg border border-line bg-white ${disabled ? "opacity-60" : "cursor-crosshair"}`}
        style={{ touchAction: "none" }}
        onPointerDown={(e) => {
          if (disabled || pointer.current !== null) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          pointer.current = e.pointerId;
          strokes.current = [...strokes.current, [at(e)]];
        }}
        onPointerMove={(e) => {
          if (pointer.current !== e.pointerId) return;
          const s = strokes.current[strokes.current.length - 1];
          if (!s) return;
          const p = at(e);
          const prev = s[s.length - 1]!;
          s.push(p);
          const g = e.currentTarget.getContext("2d");
          if (!g) return;
          const ratio = canvasRatio(window.devicePixelRatio);
          g.setTransform(ratio, 0, 0, ratio, 0, 0);
          g.lineWidth = WIDTH;
          g.lineCap = "round";
          g.strokeStyle = INK;
          g.beginPath();
          g.moveTo(prev.x, prev.y);
          g.lineTo(p.x, p.y);
          g.stroke();
        }}
        onPointerUp={(e) => {
          if (pointer.current !== e.pointerId) return;
          pointer.current = null;
          setCount(strokes.current.length);
        }}
        onPointerCancel={(e) => {
          if (pointer.current !== e.pointerId) return;
          pointer.current = null;
          setCount(strokes.current.length);
        }}
      />
      {/* קו החתימה והרמזים — לא תופסים מגע */}
      <div aria-hidden className="pointer-events-none absolute inset-x-6 border-t border-dashed border-line" style={{ top: "70%" }} />
      {count === 0 ? <p className="pointer-events-none absolute inset-x-0 text-center text-sm text-muted" style={{ top: "calc(70% + 6px)" }}>{t("signPad.hint")}</p> : null}
      {portraitPhone ? <p className="pointer-events-none absolute top-2 start-3 text-xs text-muted">{t("signPad.rotate")}</p> : null}
      <div className="absolute bottom-2 end-2 flex gap-2">
        <button
          type="button"
          disabled={disabled || count === 0}
          onClick={() => {
            strokes.current = undoStroke(strokes.current);
            setCount(strokes.current.length);
          }}
          className="flex min-h-12 items-center gap-1 rounded-xl border border-line bg-card px-3 text-sm font-semibold disabled:opacity-40"
        >
          <Undo2 className="size-4" aria-hidden />
          {t("signPad.undo")}
        </button>
        <button type="button" disabled={disabled || count === 0} onClick={clear} className="flex min-h-12 items-center gap-1 rounded-xl border border-line bg-card px-3 text-sm font-semibold disabled:opacity-40">
          <Eraser className="size-4" aria-hidden />
          {t("signPad.clear")}
        </button>
      </div>
    </div>
  );
});
