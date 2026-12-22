import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { BarButton, Note, Shell } from "@/components/mes-ui";
import { readyTechSheet, techPrintedAt, TechSheetPage, useTechSheetPrint } from "@/components/tech-sheet";
import { getTechSheet } from "@/lib/mes/api/tech-sheet";
import type { TechSheet } from "@/lib/mes/rules/tech-sheet";
import { signFontCss } from "@/lib/mes/sign-font";
import { printAfterPaint } from "@/lib/next-paint";

export const Route = createFileRoute("/_app/sheet/$woId")({
  component: SheetPage,
});

/** הדף הטכני במסך (בעלים 2.11.2026: במקום גיליון העבודה הישן). "הדפסה" — ישר למדפסת המשרד, כמו הכפתור בכרטיס */
function SheetPage() {
  const { woId } = Route.useParams();
  const [sheet, setSheet] = useState<TechSheet | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const shown = useRef<HTMLDivElement>(null);
  const { print, busy, stage } = useTechSheetPrint();

  useEffect(() => {
    let live = true;
    Promise.all([getTechSheet({ data: woId }), signFontCss().catch(() => "")])
      .then(([res]) => {
        if (!live) return;
        if (!res.ok) setError(res.error);
        else setSheet(res.data);
      })
      .catch(() => {
        if (live) setError("לא הצלחתי לטעון את הדף הטכני");
      });
    return () => {
      live = false;
    };
  }, [woId]);

  useEffect(() => {
    if (sheet && shown.current) void readyTechSheet(shown.current);
  }, [sheet]);

  return (
    <Shell
      title={sheet ? `דף טכני · פקע ${sheet.no}` : "דף טכני"}
      backTo="/lookup"
      actions={
        <div className="no-print flex flex-wrap items-center gap-2">
          <BarButton tone="deep" disabled={!sheet || busy} onClick={() => void print(woId, setNote, setNote)}>
            הדפסה למשרד
          </BarButton>
          <BarButton tone="ghost" disabled={!sheet} onClick={printAfterPaint}>
            הדפסה מהדפדפן
          </BarButton>
        </div>
      }
    >
      <div className="flex flex-1 flex-col items-center gap-3 p-3">
        <div className="no-print w-full max-w-3xl">
          <Note text={error || note} />
        </div>
        {sheet ? (
          <div className="w-full overflow-x-auto">
            <div ref={shown} className="tech-copy mx-auto w-[210mm]">
              <TechSheetPage sheet={sheet} printedAt={techPrintedAt()} />
            </div>
          </div>
        ) : null}
        {stage}
      </div>
    </Shell>
  );
}
