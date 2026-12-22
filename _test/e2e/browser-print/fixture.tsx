// דף לבדיקת ההדפסה מהדפדפן (browser-print-pdf.mjs): תוויות מיכל אמיתיות (BoxLabelSheet) ועיצוב האתר, והפונקציות שבונות את הדפים.
// הבדיקה קוראת ל־window.gfBuild(kind, layout, start) ומדפיסה ל־PDF בדפדפן.
import "./fixture.css";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { BoxLabelSheet } from "@/components/box-label";
import { buildPages, printCss, sourcesIn, testPages } from "@/lib/mes/browser-print-dom";
import { boxQrText } from "@/lib/mes/box-qr";
import type { BoxSticker } from "@/lib/mes/box-api";
import type { PrintKindId, PrintLayout } from "@/lib/mes/rules/browser-print";

const boxes: BoxSticker[] = Array.from({ length: 21 }, (_, i) => {
  const code = `BX${String(1000 + i)}TESTQR`;
  return {
    id: `b${i}`,
    code,
    boxNo: i + 1,
    boxCount: 21,
    qty: 200,
    unitsPerBox: 200,
    customer: "לקוח בדיקה",
    orderNo: "PO-4510",
    itemCode: "PAC16002-D2",
    description: "מגש 2 שורות",
    woNo: "1003577/1",
    center: "pack",
    date: "09.12.2026",
    details: "",
    printedAt: "09.12.2026 13:54",
    operator: "עובד",
    qr: boxQrText({ code, woNo: "1003577/1", itemCode: "PAC16002-D2", description: "", customer: "", orderNo: "", qty: 200, unitsPerBox: 200, boxNo: i + 1, boxCount: 21, center: "pack", details: "", printedAt: "09.12.2026 13:54" }),
  };
});

const holder = document.createElement("div");
holder.id = "holder";
document.body.appendChild(holder);
flushSync(() => createRoot(holder).render(<BoxLabelSheet boxes={boxes} />));

declare global {
  interface Window {
    gfBuild: (kind: PrintKindId, layout: PrintLayout, start: number, count: number) => number;
    gfCodes: string[];
    gfTest: (kind: PrintKindId, layout: PrintLayout) => number;
  }
}
window.gfCodes = boxes.map((b) => b.qr);
window.gfBuild = (kind, layout, start, count) => {
  const items = sourcesIn(holder, ".box-label").slice(0, count);
  const pages = buildPages(document, items, kind, layout, start);
  const style = document.createElement("style");
  style.textContent = printCss(kind, layout);
  document.head.appendChild(style);
  holder.style.display = "none";
  document.getElementById("root")!.replaceChildren(...pages);
  return pages.length;
};
window.gfTest = (kind, layout) => {
  const pages = testPages(document, kind, layout);
  const style = document.createElement("style");
  style.textContent = printCss(kind, layout, { w: 120, h: 62 });
  document.head.appendChild(style);
  holder.style.display = "none";
  document.getElementById("root")!.replaceChildren(...pages);
  return pages.length;
};
