/**
 * The worker's hours report as a PDF (the owner 9.12.2026 via the CTO): A4 portrait, Hebrew right to left. The same path as the plant's other
 * PDFs (meals/server/month-pdf.server.ts, purchasing/server/po-pdf.server.ts): pdf-lib + fontkit on the server, the IBM Plex Sans Hebrew
 * font embedded, the line order from bidi-line.ts. The name, the employee number, the period, every day with its pairs, the totals; the
 * table runs on as many pages as it needs, its header repeated, the page number at the foot. What is written comes from WorkerReport
 * (report.server.ts) — only that worker's days. server-only.
 */
import { PDFDocument, rgb, type PDFFont, type PDFPage, type RGB } from "pdf-lib";
import fontkit from "@pdf-lib/fontkit";
import type { MessageKey } from "@/lib/i18n/he";
import { PLEX_PDF } from "@/lib/mes/fonts/plex-pdf.server";
import { visualRtl, wrapWords } from "@/lib/mes/rules/bidi-line";
import type { WorkerReport } from "@/modules/attendance/server/report.server";
import { ymdShown } from "@/lib/mes/rules/dates";

type T = (key: MessageKey, vars?: Record<string, string | number>) => string;

const A4: [number, number] = [595.28, 841.89];
const MM = 72 / 25.4;
const SIDE = 14 * MM;
const TOP = 14 * MM;
const BOTTOM = 16 * MM;
const HEBREW = /[֐-׿יִ-ﭏ]/;

const C = {
  ink: rgb(0.1, 0.137, 0.196),
  navy: rgb(0.102, 0.212, 0.365),
  sub: rgb(0.239, 0.31, 0.4),
  line: rgb(0.851, 0.886, 0.925),
  head: rgb(0.91, 0.933, 0.965),
  zebra: rgb(0.965, 0.973, 0.984),
  risk: rgb(0.62, 0.1, 0.1),
};

type W = "regular" | "bold";

/** Hebrew runs reversed back for fontkit, the rest as is (the same trick as the meals report) */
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

class Pen {
  page: PDFPage;
  readonly f: Record<W, PDFFont>;
  constructor(page: PDFPage, f: Record<W, PDFFont>) {
    this.page = page;
    this.f = f;
  }
  width = (s: string, size: number, w: W = "regular") => this.f[w].widthOfTextAtSize(s, size);
  /** right-aligned at xRight; y = the baseline measured from the top */
  right(s: string, xRight: number, y: number, size: number, w: W = "regular", color: RGB = C.ink) {
    let at = xRight - this.width(s, size, w);
    for (const p of pieces(visualRtl(s, { numbers: true }))) {
      const text = p.he ? [...p.text].reverse().join("") : p.text;
      this.page.drawText(text, { x: at, y: A4[1] - y, size, font: this.f[w], color });
      at += this.f[w].widthOfTextAtSize(p.text, size);
    }
  }
  box(x: number, yTop: number, w: number, h: number, fill?: RGB, border?: RGB) {
    this.page.drawRectangle({ x, y: A4[1] - yTop - h, width: w, height: h, ...(fill ? { color: fill } : {}), ...(border ? { borderColor: border, borderWidth: 0.6 } : {}) });
  }
}

export async function reportPdf(r: WorkerReport, t: T): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.registerFontkit(fontkit);
  const embed = (b64: string) => doc.embedFont(Buffer.from(b64, "base64"), { subset: true });
  const f = { regular: await embed(PLEX_PDF.regular), bold: await embed(PLEX_PDF.bold) };
  const dmy = (ymd: string) => `${ymdShown(ymd)}`;
  const period = t("att.rep.period", { from: dmy(r.from), to: dmy(r.to) });
  doc.setTitle(`${t("att.rep.title")} · ${r.name} · ${period}`);
  doc.setCreator("GOLD FLOW");
  doc.setLanguage("he");

  const right = A4[0] - SIDE;
  const width = A4[0] - 2 * SIDE;
  // the columns, from the right: date, day, the pairs, worked, breaks, alerts
  const cols = [
    { key: "att.rep.date", w: 62 },
    { key: "att.rep.dow", w: 30 },
    { key: "att.rep.pairs", w: 150 },
    { key: "att.rep.worked", w: 52 },
    { key: "att.rep.breaks", w: 52 },
    { key: "att.rep.alerts", w: 0 },
  ] as const;
  const widths = cols.map((c) => c.w || width - cols.reduce((s, x) => s + x.w, 0));
  const xs: number[] = [];
  widths.reduce((x, w) => (xs.push(x), x - w), right);
  const SIZE = 9.5;
  const LH = 13;
  const PAD = 5;

  const pages: PDFPage[] = [];
  let pen = new Pen(doc.addPage(A4), f);
  pages.push(pen.page);
  let y = TOP;

  // the heading (first page): the title, the plant, the worker's box
  pen.right(t("att.rep.title"), right, y + 16, 18, "bold", C.navy);
  pen.right(r.plantName, right, y + 34, 11, "regular", C.sub);
  y += 46;
  pen.box(SIDE, y, width, 44, C.zebra, C.line);
  const facts = [
    `${t("att.rep.worker")}: ${r.name}`,
    r.empNo ? `${t("att.empNo")}: ${r.empNo}` : "",
    `${t("att.rep.periodLabel")}: ${period}`,
  ].filter(Boolean);
  pen.right(facts[0]!, right - 8, y + 18, 12, "bold");
  pen.right(facts.slice(1).join("   ·   "), right - 8, y + 35, 10, "regular", C.sub);
  y += 58;

  const header = () => {
    pen.box(SIDE, y, width, LH + 2 * PAD, C.head, C.line);
    cols.forEach((c, i) => pen.right(t(c.key), xs[i]! - PAD, y + PAD + 9.5, SIZE, "bold", C.navy));
    y += LH + 2 * PAD;
  };
  const newPage = () => {
    pen = new Pen(doc.addPage(A4), f);
    pages.push(pen.page);
    y = TOP;
    header();
  };
  header();

  const alertsText = (kinds: string[]) => [...new Set(kinds)].map((k) => t(`att.alert.${k}` as MessageKey)).join(", ");
  r.days.forEach((d, n) => {
    const pairs = d.pairs.map((p) => `${p.in || "?"}–${p.out || "?"}${p.minutes ? `  (${p.minutes})` : ""}`);
    const alerts = d.alerts.length ? wrapWords(alertsText(d.alerts), widths[5]! - 2 * PAD, (s) => pen.width(s, SIZE - 0.5)) : [];
    const lines = Math.max(1, pairs.length, alerts.length);
    const h = lines * LH + 2 * PAD;
    if (y + h > A4[1] - BOTTOM - LH * 3) newPage();
    pen.box(SIDE, y, width, h, n % 2 ? C.zebra : undefined, C.line);
    const base = y + PAD + 9.5;
    pen.right(dmy(d.date), xs[0]! - PAD, base, SIZE);
    pen.right(t(`att.h.dow${d.dow}` as MessageKey), xs[1]! - PAD, base, SIZE);
    pairs.forEach((p, i) => pen.right(p, xs[2]! - PAD, base + i * LH, SIZE));
    pen.right(d.worked, xs[3]! - PAD, base, SIZE, "bold");
    pen.right(d.breaks, xs[4]! - PAD, base, SIZE);
    alerts.forEach((a, i) => pen.right(a, xs[5]! - PAD, base + i * LH, SIZE - 0.5, "regular", C.risk));
    y += h;
  });
  if (!r.days.length) {
    pen.right(t("att.rep.empty"), right - PAD, y + 18, SIZE, "regular", C.sub);
    y += 28;
  }

  // the totals
  if (y + 40 > A4[1] - BOTTOM) newPage();
  y += 8;
  pen.box(SIDE, y, width, 26, C.head, C.line);
  const totals = [
    `${t("att.rep.days")}: ${r.totals.days}`,
    `${t("att.rep.worked")}: ${r.totals.worked}`,
    `${t("att.rep.breaks")}: ${r.totals.breaks}`,
    r.totals.openAlerts ? `${t("att.rep.alerts")}: ${r.totals.openAlerts}` : "",
  ].filter(Boolean);
  pen.right(`${t("att.rep.total")} — ${totals.join("   ·   ")}`, right - 8, y + 17, 11, "bold", C.navy);

  // the foot of every page
  pages.forEach((page, i) => {
    const p = new Pen(page, f);
    p.right(t("att.rep.foot", { page: i + 1, pages: pages.length }), right, A4[1] - BOTTOM / 2, 8, "regular", C.sub);
  });
  return doc.save();
}
