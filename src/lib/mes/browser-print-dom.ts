/**
 * הדפסה מחלון ההדפסה של הדפדפן, למפעל בלי סוכן הדפסה (the owner 9.12; החשבון ב־rules/browser-print.ts).
 * אותו עיצוב של התווית והשלט (BoxLabelSheet, PalletSignPage): המקור כבר מצויר במסך, כאן משכפלים אותו לדפים —
 * גיליון A4 עם תא לכל תווית במיקום מדויק במ״מ, דף בגודל התווית לגליל, או דף A4 לכל פריט — ומדפיסים ב־iframe נסתר,
 * עם כלל הדף של print-page (בלי שולי הדפדפן). כך גם התצוגה המקדימה במסך: אותם דפים, מוקטנים.
 * הכיול של המדפסת (הזזה, קנה מידה, רווח) חל על כל דף, וגם על דף הניסיון (testPages) — שם מודדים אותו.
 */
import { qrRows } from "@/lib/mes/box-qr";
import {
  A4,
  calibratedSheet,
  fitScale,
  labelSize,
  pageCss,
  paginate,
  placeCell,
  readCalib,
  readSheet,
  sheetCells,
  type PrintKindId,
  type PrintLayout,
} from "@/lib/mes/rules/browser-print";

/** 96 נקודות לאינץ' = 3.7795 לכל מ״מ (CSS) */
const PX_PER_MM = 96 / 25.4;

export type PrintSource = { el: HTMLElement; w: number; h: number };

/** פריטים להדפסה מתוך מיכל שכבר מצויר: כל אלמנט שמתאים ל־selector, עם הגודל הטבעי שלו במ״מ (offsetWidth לא מושפע מהקטנת התצוגה) */
export function sourcesIn(holder: HTMLElement, selector: string, copies = 1): PrintSource[] {
  const found = [...holder.querySelectorAll<HTMLElement>(selector)].map((el) => ({
    el,
    w: Math.round((el.offsetWidth / PX_PER_MM) * 100) / 100 || 120,
    h: Math.round((el.offsetHeight / PX_PER_MM) * 100) / 100 || 62,
  }));
  return Array.from({ length: Math.max(1, copies) }, () => found).flat();
}

const mm = (n: number) => `${n}mm`;

function cellNode(doc: Document, src: PrintSource, cell: { x: number; y: number; w: number; h: number }): HTMLElement {
  const box = doc.createElement("div");
  box.className = "bp-cell";
  box.style.cssText = `position:absolute;left:${mm(cell.x)};top:${mm(cell.y)};width:${mm(cell.w)};height:${mm(cell.h)};overflow:hidden`;
  const fit = fitScale({ w: src.w, h: src.h }, cell);
  const inner = doc.createElement("div");
  inner.className = "bp-fit";
  inner.style.cssText = `position:absolute;left:${mm(fit.x)};top:${mm(fit.y)};width:${mm(src.w)};height:${mm(src.h)};transform:scale(${fit.scale});transform-origin:0 0`;
  const clone = doc.importNode(src.el, true) as HTMLElement;
  clone.style.margin = "0";
  inner.appendChild(clone);
  box.appendChild(inner);
  return box;
}

function pageNode(doc: Document, w: number, h: number): HTMLElement {
  const page = doc.createElement("div");
  page.className = "bp-page";
  page.style.cssText = `position:relative;width:${mm(w)};height:${mm(h)};overflow:hidden;background:#fff`;
  return page;
}

/** גודל הדף שהמדפסת מדפיסה (גליל רציף — לפי הפריט הראשון) */
export function pageSize(kind: PrintKindId, layout: PrintLayout, first?: { w: number; h: number }): { w: number; h: number } {
  return kind === "a4-label-sheet" || kind === "browser-a4" || kind === "" ? { w: A4.w, h: A4.h } : labelSize(kind, layout, first);
}

/**
 * הדפים: גיליון — לפי התאים (start = התווית הראשונה בגיליון שעוד פנויה); גליל — דף בגודל התווית לכל פריט;
 * A4 — דף לכל פריט, התוכן מוקטן לדף אם צריך (שלט A4 נכנס כמו שהוא). הכיול של המדפסת חל על כל תא
 */
export function buildPages(doc: Document, items: PrintSource[], kind: PrintKindId, layout: PrintLayout, start = 1): HTMLElement[] {
  const calib = readCalib(layout.calib);
  if (kind === "a4-label-sheet") {
    const sheet = calibratedSheet(readSheet(layout.sheet), calib);
    return paginate(sheet, items, start).map((p) => {
      const page = pageNode(doc, A4.w, A4.h);
      for (const { cell, item } of p.cells) page.appendChild(cellNode(doc, item, placeCell(cell, calib)));
      return page;
    });
  }
  const size = pageSize(kind, layout, items[0]);
  return items.map((item) => {
    const page = pageNode(doc, size.w, size.h);
    page.appendChild(cellNode(doc, item, placeCell({ x: 0, y: 0, w: size.w, h: size.h }, calib)));
    return page;
  });
}

function qrSvg(text: string, x: number, y: number, size: number): string {
  const rows = qrRows(text);
  const n = rows.length + 8;
  const d = rows.flatMap((row, ry) => [...row].map((bit, rx) => (bit === "1" ? `M${rx + 4} ${ry + 4}h1v1h-1z` : ""))).join("");
  return `<svg x="${x}" y="${y}" width="${size}" height="${size}" viewBox="0 0 ${n} ${n}" shape-rendering="crispEdges"><rect width="${n}" height="${n}" fill="#fff"/><path d="${d}" fill="#000"/></svg>`;
}

/** סרגל במ״מ לאורך הקצה העליון והשמאלי של הדף: קו כל מ״מ, ארוך כל 5, מספר כל 10 */
function rulers(w: number, h: number): string {
  const out: string[] = [];
  for (let x = 0; x <= w; x++) out.push(`<line x1="${x}" y1="0" x2="${x}" y2="${x % 10 === 0 ? 4 : x % 5 === 0 ? 2.5 : 1.2}"/>`);
  for (let y = 0; y <= h; y++) out.push(`<line x1="0" y1="${y}" x2="${y % 10 === 0 ? 4 : y % 5 === 0 ? 2.5 : 1.2}" y2="${y}"/>`);
  for (let x = 10; x < w; x += 10) out.push(`<text x="${x + 0.4}" y="6.2" font-size="2.2" stroke="none" fill="#000">${x}</text>`);
  for (let y = 10; y < h; y += 10) out.push(`<text x="4.6" y="${y + 0.8}" font-size="2.2" stroke="none" fill="#000">${y}</text>`);
  return out.join("");
}

/** צלב קטן בפינה (x, y): שם מודדים כמה הוא זז מהפינה של המדבקה */
function cross(x: number, y: number): string {
  return `<line x1="${x - 3}" y1="${y}" x2="${x + 3}" y2="${y}"/><line x1="${x}" y1="${y - 3}" x2="${x}" y2="${y + 3}"/>`;
}

/**
 * דף ניסיון לכיול (the owner 9.12): סרגל במ״מ בשני הצירים, מסגרת ממוספרת לכל תא, צלב בכל פינה של תא, וברקוד לדוגמה בתא הראשון.
 * המסגרות במקום שהכיול הנוכחי שם אותן, כדי שמה שנמדד על הנייר הוא מה שיודפס בעבודה
 */
export function testPages(doc: Document, kind: PrintKindId, layout: PrintLayout, sample = { w: 120, h: 62 }): HTMLElement[] {
  const calib = readCalib(layout.calib);
  const size = pageSize(kind, layout, sample);
  const cells =
    kind === "a4-label-sheet"
      ? sheetCells(calibratedSheet(readSheet(layout.sheet), calib)).map((c) => ({ n: c.n, ...placeCell(c, calib) }))
      : kind === "browser-a4"
        ? [{ n: 1, ...placeCell({ x: 10, y: 10, w: 190, h: 277 }, calib) }]
        : [{ n: 1, ...placeCell({ x: 0, y: 0, w: size.w, h: size.h }, calib) }];
  const parts: string[] = [rulers(size.w, size.h)];
  for (const c of cells) {
    parts.push(`<rect x="${c.x + 0.15}" y="${c.y + 0.15}" width="${Math.max(0, c.w - 0.3)}" height="${Math.max(0, c.h - 0.3)}"/>`);
    parts.push(cross(c.x, c.y), cross(c.x + c.w, c.y), cross(c.x, c.y + c.h), cross(c.x + c.w, c.y + c.h));
    const fs = Math.max(2.5, Math.min(9, c.h / 5));
    parts.push(`<text x="${c.x + c.w / 2}" y="${c.y + c.h / 2 + fs / 3}" font-size="${fs}" font-weight="700" text-anchor="middle" stroke="none" fill="#000">${c.n}</text>`);
    if (c.n === 1) {
      const q = Math.min(c.w, c.h) * 0.4;
      parts.push(qrSvg(`GOLD FLOW TEST ${size.w}x${size.h}`, c.x + c.w - q - 3, c.y + c.h - q - 3, q));
    }
  }
  const page = pageNode(doc, size.w, size.h);
  page.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${size.w}mm" height="${size.h}mm" viewBox="0 0 ${size.w} ${size.h}" fill="none" stroke="#000" stroke-width="0.2" style="position:absolute;inset:0;font-family:Arial,sans-serif">${parts.join("")}</svg>`;
  return [page];
}

/**
 * כללי ההדפסה של האתר (styles.css @media print) נותנים לתווית ולשלט דף בשם משלו (ql-box, a4-sheet) ושבירת דף לפני כל אחד.
 * כאן כל פריט יושב בתא: הדף הוא של בונה הדפים בלבד
 */
const RESET = `
html, body { margin: 0 !important; padding: 0 !important; background: #fff !important; }
.bp-page { break-after: page; page-break-after: always; }
.bp-page:last-child { break-after: auto; page-break-after: auto; }
.bp-page, .bp-page * { page: auto !important; }
.bp-fit > * { break-before: auto !important; position: relative !important; top: 0 !important; left: 0 !important; box-shadow: none !important; }
`;

export function printCss(kind: PrintKindId, layout: PrintLayout, first?: { w: number; h: number }): string {
  return `${pageCss(kind, layout, first)}\n${RESET}`;
}

function waitLoaded(doc: Document): Promise<void> {
  const links = [...doc.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];
  const linkDone = links.map(
    (l) =>
      new Promise<void>((resolve) => {
        if (l.sheet) return resolve();
        l.addEventListener("load", () => resolve(), { once: true });
        l.addEventListener("error", () => resolve(), { once: true });
        window.setTimeout(resolve, 4000);
      }),
  );
  const imgs = [...doc.images].map((img) => (img.complete ? Promise.resolve() : new Promise<void>((resolve) => ((img.onload = img.onerror = () => resolve()), window.setTimeout(resolve, 4000)))));
  const fonts = (doc as Document & { fonts?: { ready: Promise<unknown> } }).fonts?.ready.then(() => undefined) ?? Promise.resolve();
  return Promise.all([...linkDone, ...imgs, fonts]).then(() => undefined);
}

/** iframe נסתר עם הדפים בלבד, גיליונות העיצוב של האתר וכלל הדף; build מקבל את המסמך של ה־iframe ומחזיר את הדפים */
async function printFrame(kind: PrintKindId, layout: PrintLayout, first: { w: number; h: number } | undefined, build: (doc: Document) => HTMLElement[]): Promise<number> {
  if (typeof document === "undefined") return 0;
  const frame = document.createElement("iframe");
  frame.setAttribute("aria-hidden", "true");
  frame.title = "print";
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  document.body.appendChild(frame);
  const win = frame.contentWindow;
  const doc = frame.contentDocument;
  if (!win || !doc) {
    frame.remove();
    return 0;
  }
  doc.open();
  doc.write(`<!doctype html><html dir="${document.documentElement.dir || "rtl"}" lang="${document.documentElement.lang || "he"}"><head><meta charset="utf-8"><title>print</title></head><body translate="no" class="notranslate"></body></html>`);
  doc.close();
  for (const node of document.head.querySelectorAll('link[rel="stylesheet"], style')) doc.head.appendChild(doc.importNode(node, true));
  const style = doc.createElement("style");
  style.textContent = printCss(kind, layout, first);
  doc.head.appendChild(style);
  const pages = build(doc);
  if (!pages.length) {
    frame.remove();
    return 0;
  }
  for (const p of pages) doc.body.appendChild(p);
  await waitLoaded(doc);
  // ה־iframe נשאר עד שחלון ההדפסה נסגר (afterprint); דפדפן שלא שולח אותו — מוסר אחרי 10 דקות. ההבטחה חוזרת מיד אחרי הפתיחה
  win.addEventListener("afterprint", () => window.setTimeout(() => frame.remove(), 500), { once: true });
  window.setTimeout(() => frame.remove(), 600_000);
  win.focus();
  win.print();
  return pages.length;
}

/** הדפסה בחלון ההדפסה של הדפדפן. בלי פריטים — לא נפתח כלום */
export async function printInBrowser(items: PrintSource[], kind: PrintKindId, layout: PrintLayout, start = 1): Promise<number> {
  if (!items.length) return 0;
  return printFrame(kind, layout, items[0], (doc) => buildPages(doc, items, kind, layout, start));
}

/** דף הניסיון לכיול, באותו מסלול הדפסה */
export async function printTestPage(kind: PrintKindId, layout: PrintLayout): Promise<number> {
  return printFrame(kind, layout, { w: 120, h: 62 }, (doc) => testPages(doc, kind, layout));
}
