/**
 * הכללים המשותפים לתמחור אריזה מצילום — בדף הסוכן ובמפעל הניסיון (השרת: pack-pricing.server.ts). כאן מה שגם הדפדפן צריך:
 * השוליים של הסידור, שם הגיליון, החומר מהעובי, והסידור כסידור של הצעה (QuoteLayout) — ממנו רמת השטאנץ ומחיר המבלט החדש
 * לפי מטר סכין, כמו "קליטה מקובץ סכין" באתר.
 */
import { AGENT_MARGINS } from "./agent";
import type { BoardMaterial, DieMetrics, GenParams, QuoteLayout } from "./die-layout";

export type Sheet = { w: number; l: number };
export type Nested = { ups: number; metrics: DieMetrics };

export const sheetName = (s: Sheet) => `${s.w}×${s.l}`;

/** השוליים והסיבובים של הסידור (מ״מ) — זהים בדף הסוכן ובמפעל הניסיון */
export const nestSettings = (sheet: Sheet) => ({
  sheetW: sheet.w * 10,
  sheetH: sheet.l * 10,
  gripper: "bottom" as const,
  gripperMm: AGENT_MARGINS.gripperMm,
  antiGripperMm: AGENT_MARGINS.antiGripperMm,
  sideMm: AGENT_MARGINS.sideMm,
  gapX: AGENT_MARGINS.gap,
  gapY: AGENT_MARGINS.gap,
  rotations: [0, 90, 180, 270],
  style: "max" as const,
});

/** החומר מהעובי שנמדד בצילום: גל B מ־2.4 מ״מ, גל E מ־1.1, אחרת דופלקס */
export function materialOfCaliper(caliper: number): BoardMaterial {
  return caliper >= 2.4 ? "B" : caliper >= 1.1 ? "E" : "duplex";
}

/** הסידור כסידור של הצעה — applyLayout ממנו קובע את רמת השטאנץ, יחידות במבלט ואת מחיר המבלט החדש */
export function packLayout(sheet: Sheet, nested: Nested, opts: { by: string; style: string; params: GenParams; at?: string }): QuoteLayout {
  return {
    version: "estimate",
    at: opts.at ?? new Date().toISOString(),
    by: opts.by,
    from: opts.style === "photoBlank" ? "photo" : "generator",
    settings: { ...nestSettings(sheet), genStyle: opts.style, genParams: opts.params, genLid: false, genLidDepth: 0, roles: {} },
    ups: nested.ups,
    metrics: nested.metrics,
    files: { source: "", sourceName: "", pdf: "", cf2: "", preview: "" },
  };
}

/** הטקסטים של חלון הכמויות (components/pack-choices QtySheet) בשפת הדף */
export type QtyText = { title: string; hint: (max: number) => string; suggested: string; other: string; add: string; done: string; close?: string };

/** בעברית (דף הסוכן) */
export const QTY_TEXT_HE: QtyText = { title: "כמויות", hint: (max) => `מחיר לכל כמות שנבחרה · עד ${max}`, suggested: "כמויות מוצעות", other: "כמות אחרת", add: "הוספת כמות", done: "סיום" };

/**
 * קו הסכין בצלמיות ובשרטוט (חיתוך אדום, ביג כחול מקווקו, פרפורציה ירוקה).
 * צלמית (‎.thumb‎): הציור כולו בתוך המסגרת, ממורכז עם שוליים — ממוקם בתוכה (absolute) ולא "גובה 100%" בתוך grid: דפדפן
 * בטלפון של הבעלים (25.10) התעלם מ־100% שם, הציור קיבל את הגובה הטבעי שלו וקו סכין גבוה (4 פינות, מגש מכסה) נחתך
 */
export const DIE_CSS = `.die svg{width:100%;height:auto;max-height:180px}.die .thumb{position:relative}.die .thumb svg{position:absolute;top:5%;left:5%;width:90%;height:90%;max-height:none}.die path{vector-effect:non-scaling-stroke}.die .r-cut{fill:none;stroke:#c0392b;stroke-width:1.2}.die .r-crease,.die .r-rcrease{fill:none;stroke:#2b6cb0;stroke-width:1.2;stroke-dasharray:4 3}.die .r-perf,.die .r-partial{fill:none;stroke:#2f855a;stroke-width:1.2}`;

/** הטקסטים של חלון האטלס (components/pack-choices AtlasPicker) בשפת הדף */
export type AtlasText = { title: string; hint: string; close: string };
export const ATLAS_TEXT_HE: AtlasText = { title: "בחירה מהאטלס", hint: "בחרו את סוג הקופסה, ואחר כך את המידות", close: "סגירה" };
