/**
 * תצוגה מקדימה לפני הדפסה מהדפדפן: הדף הראשון בדיוק כפי שייצא (אותם דפים של browser-print-dom), מוקטן לרוחב החלון.
 * בגיליון מדבקות רואים גם את התאים שכבר נוצלו (מסגרת מקווקווה) ואת התווית שממנה מתחילים.
 */
import { useEffect, useRef } from "react";
import { buildPages, pageSize, sourcesIn } from "@/lib/mes/browser-print-dom";
import { NATIVE, calibratedSheet, perSheet, placeCell, readCalib, readSheet, sheetCells, startCell, type PrintKindId, type PrintLayout } from "@/lib/mes/rules/browser-print";

export function BrowserPrintPreview({
  holder,
  selector,
  kind,
  layout,
  start = 1,
  width = 240,
  label,
}: {
  /** המיכל שבו כל התוויות / השלט כבר מצוירים */
  holder: React.RefObject<HTMLElement | null>;
  selector: string;
  kind: PrintKindId;
  layout: PrintLayout;
  start?: number;
  /** רוחב התצוגה בפיקסלים */
  width?: number;
  label: string;
}) {
  const box = useRef<HTMLDivElement>(null);
  const size = pageSize(kind, layout, NATIVE.boxLabel);
  const scale = width / ((size.w * 96) / 25.4);
  useEffect(() => {
    const el = box.current;
    const from = holder.current;
    if (!el || !from) return;
    el.replaceChildren();
    const items = sourcesIn(from, selector).slice(0, kind === "a4-label-sheet" ? perSheet(readSheet(layout.sheet)) : 1);
    const page = buildPages(document, items, kind, layout, start)[0];
    if (!page) return;
    if (kind === "a4-label-sheet") {
      // התאים שלפני ההתחלה: כבר נוצלו בגיליון
      const calib = readCalib(layout.calib);
      const sheet = calibratedSheet(readSheet(layout.sheet), calib);
      for (const raw of sheetCells(sheet).slice(0, startCell(sheet, start) - 1)) {
        const cell = placeCell(raw, calib);
        const used = document.createElement("div");
        used.style.cssText = `position:absolute;left:${cell.x}mm;top:${cell.y}mm;width:${cell.w}mm;height:${cell.h}mm;border:0.6mm dashed #9ca3af;background:#f3f4f6`;
        page.appendChild(used);
      }
    }
    page.style.outline = "1px solid #d1d5db";
    el.appendChild(page);
  });
  return (
    <div className="no-print overflow-hidden rounded-md border border-line bg-paper p-2" aria-label={label} translate="no">
      <div style={{ width, height: ((size.h * 96) / 25.4) * scale }} className="relative overflow-hidden">
        <div ref={box} dir="ltr" style={{ transform: `scale(${scale})`, transformOrigin: "0 0", position: "absolute", left: 0, top: 0 }} />
      </div>
    </div>
  );
}
