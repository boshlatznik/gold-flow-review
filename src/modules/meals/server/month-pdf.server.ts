/**
 * הדוח החודשי של הארוחות כ־PDF (הבעלים 30.11.2026, שני הקבצים שהבעלים שלח הם הפורמט): A4 לאורך, עמוד אחד, עברית מימין לשמאל.
 * אותה דרך כמו ההזמנה למסעדה (pdf.server.ts): pdf-lib + fontkit בשרת, בלי דפדפן — עובד ב־Vercel. הגופן IBM Plex Sans Hebrew
 * 400/500/700 מוטמע (fonts/plex-pdf.server.ts). המידות מהקובץ של הבעלים (CSS): 1px = 0.75pt.
 * מה שכתוב — רק מ־DocSpec (rules/month-report.ts). כאן הציור בלבד.
 */
import {
  PDFDocument,
  rgb,
  type PDFFont,
  type PDFPage,
  type RGB,
} from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import { PLEX_PDF } from "@/lib/mes/fonts/plex-pdf.server";
import { visualRtl, wrapWords } from "@/lib/mes/rules/bidi-line";
import type { Cell, DocSpec } from "@/modules/meals/rules/month-report";

const A4: [number, number] = [595.28, 841.89];
const MM = 72 / 25.4;
const PX = 0.75;
const M_TOP = 12 * MM;
const M_SIDE = 13 * MM;
const HEBREW = /[\u0590-\u05FF\uFB1D-\uFB4F]/;

const hex = (h: string): RGB =>
  rgb(
    parseInt(h.slice(1, 3), 16) / 255,
    parseInt(h.slice(3, 5), 16) / 255,
    parseInt(h.slice(5, 7), 16) / 255,
  );
const C = {
  ink: hex("#1a2332"),
  navy: hex("#1a365d"),
  sub: hex("#3d4f66"),
  boxBg: hex("#f4f7fb"),
  boxLine: hex("#d9e2ec"),
  rowLine: hex("#e6edf4"),
  zebra: hex("#f6f8fb"),
  tagBg: hex("#e8eef6"),
  gold: hex("#c9a227"),
  goldInk: hex("#1a1a1a"),
  foot: hex("#5a6a7a"),
  white: rgb(1, 1, 1),
};

type Weight = "regular" | "medium" | "bold";
type Fonts = Record<Weight, PDFFont>;

/** קטעים: אותיות עבריות לחוד וכל השאר לחוד — fontkit הופך קטע עברי בעצמו, אז הוא מקבל אותו בסדר הלוגי */
function pieces(visual: string): { text: string; he: boolean }[] {
  const out: { text: string; he: boolean }[] = [];
  for (const ch of visual) {
    const he = HEBREW.test(ch);
    const last = out.at(-1);
    if (last && last.he === he) last.text += ch;
    else out.push({ text: ch, he });
  }
  return out;
}

class Painter {
  readonly page: PDFPage;
  readonly f: Fonts;
  readonly H: number;
  constructor(page: PDFPage, f: Fonts, H: number) {
    this.page = page;
    this.f = f;
    this.H = H;
  }
  width(text: string, size: number, w: Weight) {
    return this.f[w].widthOfTextAtSize(text, size);
  }
  /** שורה אחת שהקצה השמאלי שלה ב־x; y הוא קו הבסיס, נמדד מלמעלה */
  drawAt(
    text: string,
    x: number,
    yBase: number,
    size: number,
    w: Weight,
    color: RGB,
  ) {
    const font = this.f[w];
    let at = x;
    for (const p of pieces(visualRtl(text, { numbers: true }))) {
      const t = p.he ? [...p.text].reverse().join("") : p.text;
      this.page.drawText(t, { x: at, y: this.H - yBase, size, font, color });
      at += font.widthOfTextAtSize(p.text, size);
    }
  }
  right(
    text: string,
    xRight: number,
    yBase: number,
    size: number,
    w: Weight,
    color: RGB,
  ) {
    this.drawAt(
      text,
      xRight - this.width(text, size, w),
      yBase,
      size,
      w,
      color,
    );
  }
  center(
    text: string,
    x: number,
    width: number,
    yBase: number,
    size: number,
    w: Weight,
    color: RGB,
  ) {
    this.drawAt(
      text,
      x + (width - this.width(text, size, w)) / 2,
      yBase,
      size,
      w,
      color,
    );
  }
  rect(
    x: number,
    yTop: number,
    w: number,
    h: number,
    fill?: RGB,
    border?: { color: RGB; width: number },
    radius = 0,
    corners: "all" | "top" = "all",
  ) {
    if (w <= 0 || h <= 0) return;
    if (!radius) {
      this.page.drawRectangle({
        x,
        y: this.H - yTop - h,
        width: w,
        height: h,
        color: fill,
        borderColor: border?.color,
        borderWidth: border?.width,
      });
      return;
    }
    const r = Math.min(radius, w / 2, h / 2);
    const path =
      corners === "top"
        ? `M 0 ${h} V ${r} A ${r} ${r} 0 0 1 ${r} 0 H ${w - r} A ${r} ${r} 0 0 1 ${w} ${r} V ${h} Z`
        : `M ${r} 0 H ${w - r} A ${r} ${r} 0 0 1 ${w} ${r} V ${h - r} A ${r} ${r} 0 0 1 ${w - r} ${h} H ${r} A ${r} ${r} 0 0 1 0 ${h - r} V ${r} A ${r} ${r} 0 0 1 ${r} 0 Z`;
    this.page.drawSvgPath(path, {
      x,
      y: this.H - yTop,
      color: fill,
      borderColor: border?.color,
      borderWidth: border?.width,
    });
  }
  hline(x1: number, x2: number, y: number, width: number, color: RGB) {
    this.page.drawLine({
      start: { x: x1, y: this.H - y },
      end: { x: x2, y: this.H - y },
      thickness: width,
      color,
    });
  }
}

/** קו בסיס בתוך שורה בגובה lh, לגופן בגודל size */
const baseIn = (top: number, lh: number, size: number) =>
  top + (lh - size) / 2 + size * 0.8;

/**
 * פריסה אחת של העמוד. draw=false רק מודד, כדי לבדוק שהכול נכנס בעמוד אחד; אם לא — הטבלה מוקטנת (s < 1) עד שנכנס.
 * מחזיר את הגובה שנוצל.
 */
function layout(p: Painter, spec: DocSpec, s: number, draw: boolean): number {
  const [W] = A4;
  const left = M_SIDE;
  const right = W - M_SIDE;
  const width = right - left;
  let y = M_TOP;

  // ── כותרת: מימין הכותרת ותת־הכותרת, משמאל תיבת המחירים (מיושרת לימין, בלי שבירת שורה)
  const metaSize = 8.4;
  const metaLh = metaSize * 1.45;
  const metaW = Math.max(
    ...spec.meta.map((m) => p.width(m, metaSize, "regular")),
  );
  const titleSize = 16;
  const titleLh = titleSize * 1.3;
  const titleLines = wrapWords(spec.title, width - metaW - 16, (t) =>
    p.width(t, titleSize, "bold"),
  );
  const subSize = 10;
  const subLh = subSize * 1.4;
  const rightH = titleLines.length * titleLh + 2 + subLh;
  const metaH = spec.meta.length * metaLh;
  const topH = Math.max(rightH, metaH);
  if (draw) {
    titleLines.forEach((t, i) =>
      p.right(
        t,
        right,
        baseIn(y + i * titleLh, titleLh, titleSize),
        titleSize,
        "bold",
        C.navy,
      ),
    );
    p.right(
      spec.subtitle,
      right,
      baseIn(y + titleLines.length * titleLh + 2, subLh, subSize),
      subSize,
      "medium",
      C.sub,
    );
    const metaTop = y + topH - metaH;
    spec.meta.forEach((m, i) =>
      p.right(
        m,
        left + metaW,
        baseIn(metaTop + i * metaLh, metaLh, metaSize),
        metaSize,
        "regular",
        C.sub,
      ),
    );
  }
  y += topH + 8 * PX;
  const rule = 2.5 * PX;
  if (draw) p.hline(left, right, y + rule / 2, rule, C.navy);
  y += rule + 10 * PX;

  // ── תיבת התקופה
  const perSize = 8.4;
  const perLh = perSize * 1.5;
  const padV = 7 * PX;
  const padH = 10 * PX;
  const perLines = spec.period.flatMap((l) =>
    wrapWords(l, width - padH * 2, (t) => p.width(t, perSize, "regular")),
  );
  const perH = perLines.length * perLh + padV * 2;
  if (draw) {
    p.rect(
      left,
      y,
      width,
      perH,
      C.boxBg,
      { color: C.boxLine, width: PX },
      5 * PX,
    );
    perLines.forEach((l, i) =>
      p.right(
        l,
        right - padH,
        baseIn(y + padV + i * perLh, perLh, perSize),
        perSize,
        "regular",
        C.ink,
      ),
    );
  }
  y += perH + 10 * PX;

  // ── הטבלה (מימין לשמאל: העמודה הראשונה היא הימנית)
  const n = spec.head.length;
  const firstW = width * spec.firstWidth;
  const otherW = (width - firstW) / (n - 1);
  const colRight = (i: number) =>
    i === 0 ? right : right - firstW - (i - 1) * otherW;
  const colW = (i: number) => (i === 0 ? firstW : otherW);
  const cellPadH = 5 * PX;
  const firstPad = 8 * PX;

  const headSize = 8.2;
  const headLh = headSize * 1.3;
  const headLines = spec.head.map((h, i) =>
    wrapWords(
      h,
      colW(i) - (i === 0 ? firstPad + cellPadH : cellPadH * 2),
      (t) => p.width(t, headSize, "medium"),
    ),
  );
  const headRows = Math.max(...headLines.map((l) => l.length));
  const headPadV = 6 * PX;
  const headH = headRows * headLh + headPadV * 2;
  if (draw) {
    p.rect(left, y, width, headH, C.navy, undefined, 5 * PX, "top");
    headLines.forEach((lines, i) => {
      const top = y + headPadV + ((headRows - lines.length) * headLh) / 2;
      lines.forEach((l, k) => {
        const base = baseIn(top + k * headLh, headLh, headSize);
        if (i === 0)
          p.right(l, colRight(0) - firstPad, base, headSize, "medium", C.white);
        else
          p.center(
            l,
            colRight(i) - colW(i),
            colW(i),
            base,
            headSize,
            "medium",
            C.white,
          );
      });
    });
  }
  y += headH;

  const bodySize = 9.4 * s;
  const bodyLh = bodySize * 1.3;
  const rowPad = 4.4 * PX * s;
  const rowH = bodyLh + rowPad * 2;
  const totalCol = spec.head.indexOf("סה״כ ארוחות");
  const tagSize = 6.8 * s;
  const drawCells = (
    cells: Cell[],
    top: number,
    h: number,
    size: number,
    forceBold: boolean,
    color: RGB,
  ) => {
    const lh = h;
    cells.forEach((c, i) => {
      const w: Weight =
        forceBold || c.bold || i === totalCol ? "bold" : "regular";
      const base = baseIn(top, lh, size);
      if (i === 0) {
        const xr = colRight(0) - firstPad;
        p.right(c.text, xr, base, size, w, color);
        if (c.tag) {
          const tagW = p.width(c.tag, tagSize, "medium") + 8 * PX;
          const tagH = tagSize * 1.35 + 2 * PX;
          const tx = xr - p.width(c.text, size, w) - 4 * PX - tagW;
          const ty = top + (lh - tagH) / 2;
          p.rect(tx, ty, tagW, tagH, C.tagBg, undefined, 3 * PX);
          p.center(
            c.tag,
            tx,
            tagW,
            baseIn(ty, tagH, tagSize),
            tagSize,
            "medium",
            C.navy,
          );
        }
      } else
        p.center(c.text, colRight(i) - colW(i), colW(i), base, size, w, color);
    });
  };
  spec.body.forEach((cells, r) => {
    if (draw) {
      if (r % 2 === 1) p.rect(left, y, width, rowH, C.zebra);
      p.hline(left, right, y + rowH - PX / 2, PX, C.rowLine);
      drawCells(cells, y + rowPad, bodyLh, bodySize, false, C.ink);
    }
    y += rowH;
  });
  const footSize = 9.3 * s;
  const footLh = footSize * 1.3;
  const footPad = 5 * PX * s;
  const footH = footLh + footPad * 2;
  if (draw) {
    p.rect(left, y, width, footH, C.gold);
    drawCells(spec.foot, y + footPad, footLh, footSize, true, C.goldInk);
  }
  y += footH + 12 * PX;

  // ── דמי משלוח
  const barSize = 9.4;
  const barLh = barSize * 1.35;
  const barPad = 5 * PX;
  const barH = barLh + barPad * 2;
  const rowSize = 9;
  const rowLh = rowSize * 1.4;
  const feeRowPad = 2.5 * PX;
  const totSize = 9.5;
  const totLh = totSize * 1.4;
  const totGap = 3 * PX;
  const totPadTop = 4 * PX;
  const innerPad = 6 * PX;
  const innerH =
    innerPad * 2 +
    spec.fees.length * (rowLh + feeRowPad * 2) +
    spec.feeTotals.length * (totGap + totPadTop + totLh);
  const boxH = barH + innerH;
  if (draw) {
    p.rect(
      left,
      y,
      width,
      boxH,
      C.boxBg,
      { color: C.boxLine, width: PX },
      5 * PX,
    );
    p.rect(left, y, width, barH, C.navy, undefined, 5 * PX, "top");
    p.right(
      spec.feesTitle,
      right - padH,
      baseIn(y + barPad, barLh, barSize),
      barSize,
      "medium",
      C.white,
    );
    let fy = y + barH + innerPad;
    for (const f of spec.fees) {
      const base = baseIn(fy + feeRowPad, rowLh, rowSize);
      p.right(f.label, right - padH, base, rowSize, "regular", C.ink);
      p.drawAt(f.value, left + padH, base, rowSize, "regular", C.ink);
      fy += rowLh + feeRowPad * 2;
    }
    for (const f of spec.feeTotals) {
      fy += totGap;
      p.hline(left + padH, right - padH, fy, 1.5 * PX, C.gold);
      fy += totPadTop;
      const base = baseIn(fy, totLh, totSize);
      p.right(f.label, right - padH, base, totSize, "bold", C.ink);
      p.drawAt(f.value, left + padH, base, totSize, "bold", C.ink);
      fy += totLh;
    }
  }
  y += boxH + 8 * PX;

  // ── הערת שוליים
  const noteSize = 7.6;
  const noteLh = noteSize * 1.5;
  const noteLines = wrapWords(spec.footer, width, (t) =>
    p.width(t, noteSize, "regular"),
  );
  if (draw)
    noteLines.forEach((l, i) =>
      p.right(
        l,
        right,
        baseIn(y + i * noteLh, noteLh, noteSize),
        noteSize,
        "regular",
        C.foot,
      ),
    );
  y += noteLines.length * noteLh;
  return y;
}

export async function monthReportPdf(spec: DocSpec): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const embed = (b64: string) =>
    doc.embedFont(Buffer.from(b64, "base64"), { subset: true });
  const f: Fonts = {
    regular: await embed(PLEX_PDF.regular),
    medium: await embed(PLEX_PDF.medium),
    bold: await embed(PLEX_PDF.bold),
  };
  doc.setTitle(spec.docTitle);
  doc.setCreator("GOLD FLOW");
  doc.setLanguage("he");
  const page = doc.addPage(A4);
  const p = new Painter(page, f, A4[1]);
  // עמוד אחד תמיד: חודש עם הרבה שמות מקטין את שורות הטבלה עד שהכול נכנס
  const room = A4[1] - M_TOP;
  let s = 1;
  while (s > 0.5 && layout(p, spec, s, false) > room) s -= 0.04;
  layout(p, spec, s, true);
  return doc.save();
}
