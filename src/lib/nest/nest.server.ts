/**
 * GOLD-NEST בשרת של GOLD FLOW (שלב 1, 19.10.2026): קובץ סכין / יחידה ממידות / הצעה מתמונות → סידור על גיליון ההצעה.
 * המנוע (src/lib/nest/engine) הוא GOLD-NEST כמו שהוא (scripts/sync-gold-nest.mjs); כאן רק העטיפה:
 * • loadJob — PDF / CF2 (עם תיקון תפקידי צבעים) או יחידה ממידות;
 * • nestJob — הסידור, ה־PDF, ה־CF2, תצוגת הגיליון, והמדדים שמהם ההצעה מתעדכנת (rules/die-layout);
 * • photoSuggest — כמה תמונות של אותה קופסה, דרך חיבור ה־AI של האתר (aiFetch), עם בדיקת אי ההתאמה של GOLD-NEST.
 * נטען רק מצד השרת (import דינמי ב־api/die-layout.ts) — pdf.js, clipper ו־worker_threads לא מגיעים לדפדפן.
 */
import { analyze, describe, marginsFrom, runLayout, sheetSvg } from "./engine/pipeline.mjs";
import { nestCount as engineCount, nestParallel } from "./engine/parallel.mjs";
import { generateJob, styleList, jobName } from "./engine/generator/index.mjs";
import { suggestFromPhotos, MAX_PHOTOS, PROMPT } from "./engine/generator/photo.mjs";
import { loadDie, dieTruth } from "./engine/generator/truth.mjs";
import { checkBench } from "./engine/generator/calibration.mjs";
import { createHash } from "node:crypto";
import { collectDieGeometry } from "./engine/output.mjs";
import { flatten } from "./engine/geom.mjs";
import { aiConfigured, aiFetch, aiRoute } from "@/lib/mes/ai/client";
import type { BlankDescription, DieMetrics, GenParams, PhotoHoles } from "@/lib/mes/rules/die-layout";

type Job = any;
type Cmd = (string | number)[];

export { MAX_PHOTOS };

export type DieSource =
  | { kind: "file"; bytes: Buffer; name: string; roles?: Record<string, string> }
  /** lid: גם המכסה התואם (GOLD-NEST lidFor) — שתי יחידות, בסיס ומכסה, שמסודרות כסט; lidDepth 0 = גובה הבסיס + 2 */
  | { kind: "gen"; style: string; params: GenParams; lid?: boolean; lidDepth?: number };

/** סגנונות הקופסה של המחולל והפרמטרים שלהם */
export function styles(): unknown[] {
  return styleList();
}

export const isPdf = (bytes: Buffer) => bytes.subarray(0, 5).toString("latin1") === "%PDF-";
export const isCf2File = (bytes: Buffer) => bytes.subarray(0, 16).toString("latin1").trimStart().startsWith("$BOF");

/**
 * pdf.js בשרת: ה־worker רץ באותו תהליך (כמו ש־pdf.js עושה ב־Node). בקוד הארוז ל־Vercel אין קובץ pdf.worker.mjs ליד
 * pdf.js, ולכן טוענים אותו מראש ל־globalThis.pdfjsWorker — pdf.js בודק אותו לפני שהוא מחפש קובץ, וה־bundler כולל אותו.
 */
let pdfWorker: Promise<void> | null = null;
function ensurePdfWorker(): Promise<void> {
  pdfWorker ??= import("pdfjs-dist/legacy/build/pdf.worker.mjs").then((worker) => {
    const g = globalThis as { pdfjsWorker?: unknown };
    g.pdfjsWorker ??= worker;
  });
  return pdfWorker;
}

export async function loadJob(src: DieSource): Promise<Job> {
  if (src.kind === "gen") return (generateJob as (style: string, params: GenParams, opts: { lid: boolean; lidDepth?: number }) => Job)(src.style, src.params, { lid: Boolean(src.lid), lidDepth: src.lidDepth || undefined });
  if (isPdf(src.bytes)) await ensurePdfWorker();
  if (!isPdf(src.bytes) && !isCf2File(src.bytes)) throw new Error("הקובץ אינו PDF או CF2");
  return (analyze as (bytes: Buffer, roles: Record<string, string> | null) => Promise<Job>)(src.bytes, src.roles && Object.keys(src.roles).length ? src.roles : null);
}

/** מה שהמסך מציג אחרי קריאה: צבעים ותפקידים, היחידות שזוהו (עם SVG), ובמחולל — המידות בין ביג לביג */
export function describeJob(job: Job): Record<string, unknown> {
  return { ...describe(job), ...(job.generated ? { generated: job.generated } : {}) };
}

/**
 * הצלמית של סגנון: קו הסכין שלו במידות ברירת המחדל (SVG) — לבחירת הסגנון בכלי הסכינים ולאטלס של דף הסוכן
 * (בעלים, 22.10: "בחירה צריכה שמות מקוצרים, ותמונות של הפריסה"). נבנית פעם אחת לתהליך; סגנון שלא נבנה — ריק.
 */
const previews = new Map<string, string>();
export async function stylePreview(id: string): Promise<string> {
  const hit = previews.get(id);
  if (hit != null) return hit;
  let svg = "";
  try {
    const job = await loadJob({ kind: "gen", style: id, params: {} });
    svg = String((describe(job) as { types?: { svg?: string }[] }).types?.[0]?.svg ?? "");
  } catch {
    svg = "";
  }
  previews.set(id, svg);
  return svg;
}

export type NestSettings = {
  /** גיליון במ״מ (רוחב × גובה, כמו ב־GOLD-NEST) */
  sheetW: number;
  sheetH: number;
  gripper: "bottom" | "top" | "left" | "right";
  gripperMm: number;
  antiGripperMm: number;
  sideMm: number;
  gapX: number;
  gapY: number;
  /** סיבובים מותרים לכל היחידות */
  rotations: number[];
  style: "max" | "grid";
  /** שניות חיפוש */
  timeLimit: number;
  jobName: string;
};

export type NestResult = {
  sets: number;
  metrics: DieMetrics;
  svg: string;
  pdf: Buffer | null;
  cf2: string;
  minSheet: { w: number; h: number } | null;
  name: string;
};

export async function nestJob(job: Job, srcBytes: Buffer | null, s: NestSettings): Promise<NestResult> {
  if (!job.types?.length) throw new Error("לא זוהו יחידות בקובץ — בודקים את צבעי קו הסכין (תפקידים)");
  const p = {
    ...s,
    types: job.types.map((t: { type: number }) => ({ type: t.type, ratio: 1, rotations: s.rotations })),
    includeGraphics: false,
    bleed: 0,
    cf2Mode: "sub",
  };
  const { layout, pdf, cf2, types } = await runLayout(job, srcBytes, p);
  const name = s.jobName || (job.generated ? jobName(job.generated.style, job.generated.params) : "LAYOUT");
  if (!layout.sets) {
    return { sets: 0, metrics: layoutMetrics(types ?? job.types, layout, s), svg: "", pdf: null, cf2: "", minSheet: null, name };
  }
  return {
    sets: layout.sets,
    metrics: layoutMetrics(types, layout, s),
    svg: sheetSvg(job, types, layout, p),
    pdf: pdf ? Buffer.from(pdf) : null,
    cf2: cf2?.text ?? "",
    minSheet: layout.minSheet ? { w: round1(layout.minSheet.w), h: round1(layout.minSheet.h) } : null,
    name,
  };
}

/** הסוגים וההגדרות של סידור לתמחור (pack-pricing.server): השוליים כמו ב־nestJob, וה־job שומר את החישוב המקדים */
function countInput(job: Job, s: NestSettings) {
  if (!job.types?.length) throw new Error("לא זוהו יחידות בקובץ — בודקים את צבעי קו הסכין (תפקידים)");
  const types = job.types.map((t: { type: number }) => ({ ...t, ratio: 1, rotations: s.rotations?.length ? s.rotations : [0, 90, 180, 270] }));
  const j = job as Job & { nfpCache?: Map<string, unknown> };
  j.nfpCache = j.nfpCache || new Map();
  const opts = { sheetW: +s.sheetW, sheetH: +s.sheetH, gapX: Math.max(0, +(s.gapX ?? 0)), gapY: Math.max(0, +(s.gapY ?? 0)), margins: marginsFrom(s), style: s.style === "grid" ? "grid" : "max" };
  return { types, opts, cache: j.nfpCache };
}

/**
 * ספירה מהירה (GOLD-NEST 1.9.1 nestCount): הדפוסים הקבועים, ואז חיפוש רק מעל מה שהם נתנו — כשנייה לגיליון אחרי החישוב
 * המקדים של הקופסה. גבול תחתון: בגיליון גדול יכולה לחסור יחידה אחת (ואז nestBest).
 */
export async function nestCount(job: Job, s: NestSettings, budgetMs = 1200): Promise<{ sets: number; metrics: DieMetrics }> {
  const { types, opts, cache } = countInput(job, s);
  const layout = await engineCount(types, opts, cache, { budgetMs });
  return { sets: layout.sets || 0, metrics: layoutMetrics(types, layout, s) };
}

/**
 * הסידור המלא בלי PDF / CF2 / SVG: אותו חיפוש של המנוע (לא פחות מ־3 שניות). יחידות במבלט ומדדי הסכין — כמו nestJob.
 */
export async function nestBest(job: Job, s: NestSettings, searchMs = 3000): Promise<{ sets: number; metrics: DieMetrics }> {
  const { types, opts, cache } = countInput(job, s);
  const layout = await nestParallel(types, { ...opts, timeLimitMs: searchMs, polishMs: Math.round(searchMs / 2) }, cache);
  return { sets: layout.sets || 0, metrics: layoutMetrics(types, layout, s) };
}

const round1 = (n: number) => Math.round(n * 10) / 10;
const round2 = (n: number) => Math.round(n * 100) / 100;

/** אורך עקומה בזייר מעוקבת (דגימה ב־24 קטעים) */
function cubicLength([x0, y0, x1, y1, x2, y2, x3, y3]: number[]): number {
  let len = 0;
  let px = x0!;
  let py = y0!;
  for (let i = 1; i <= 24; i++) {
    const t = i / 24;
    const u = 1 - t;
    const x = u * u * u * x0! + 3 * u * u * t * x1! + 3 * u * t * t * x2! + t * t * t * x3!;
    const y = u * u * u * y0! + 3 * u * u * t * y1! + 3 * u * t * t * y2! + t * t * t * y3!;
    len += Math.hypot(x - px, y - py);
    px = x;
    py = y;
  }
  return len;
}

/** רדיוס העקמומיות של בזייר באמצע (t = 0.5) */
function cubicRadius([x0, y0, x1, y1, x2, y2, x3, y3]: number[]): number {
  const t = 0.5;
  const u = 1 - t;
  const dx = 3 * u * u * (x1! - x0!) + 6 * u * t * (x2! - x1!) + 3 * t * t * (x3! - x2!);
  const dy = 3 * u * u * (y1! - y0!) + 6 * u * t * (y2! - y1!) + 3 * t * t * (y3! - y2!);
  const ddx = 6 * u * (x2! - 2 * x1! + x0!) + 6 * t * (x3! - 2 * x2! + x1!);
  const ddy = 6 * u * (y2! - 2 * y1! + y0!) + 6 * t * (y3! - 2 * y2! + y1!);
  const k = Math.abs(dx * ddy - dy * ddx) / Math.pow(dx * dx + dy * dy, 1.5);
  return k > 1e-9 ? 1 / k : Infinity;
}

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax;
  const vy = by - ay;
  const len = vx * vx + vy * vy;
  const t = len > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / len)) : 0;
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

function insidePolygon(px: number, py: number, poly: number[][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi! > py !== yj! > py && px < ((xj! - xi!) * (py - yi!)) / (yj! - yi!) + xi!) inside = !inside;
  }
  return inside;
}

/** פיצול נתיב לתת־נתיבים (כל M מתחיל אחד) */
function subpaths(cmds: Cmd[]): Cmd[][] {
  const out: Cmd[][] = [];
  for (const c of cmds) {
    if (c[0] === "M" || !out.length) out.push([]);
    out[out.length - 1]!.push(c);
  }
  return out;
}

/** ליחידה: חיתוכים פנימיים (חורים / חלונות / חריצים שלא נוגעים בקו המתאר) ופינות ברדיוס קטן (עד 3 מ״מ) */
export function unitFeatures(type: { outline: number[][]; geom: { role: string; cmds: Cmd[] }[] }): { interior: number; smallRadii: number } {
  let interior = 0;
  let smallRadii = 0;
  const outline = type.outline;
  const edgeDist = (x: number, y: number) => {
    let d = Infinity;
    for (let i = 0; i < outline.length; i++) {
      const a = outline[i]!;
      const b = outline[(i + 1) % outline.length]!;
      d = Math.min(d, distToSegment(x, y, a[0]!, a[1]!, b[0]!, b[1]!));
    }
    return d;
  };
  for (const g of type.geom) {
    if (g.role !== "cut") continue;
    for (const sub of subpaths(g.cmds)) {
      const segs = flatten(sub, 0.2) as number[][];
      if (!segs.length) continue;
      const pts = segs.flatMap((s) => [
        [s[0]!, s[1]!],
        [s[2]!, s[3]!],
      ]);
      if (pts.every(([x, y]) => insidePolygon(x!, y!, outline) && edgeDist(x!, y!) > 0.5)) interior++;
      let cx = 0;
      let cy = 0;
      for (const c of sub) {
        if (c[0] === "M" || c[0] === "L") {
          cx = Number(c[1]);
          cy = Number(c[2]);
        } else if (c[0] === "C") {
          const r = cubicRadius([cx, cy, ...(c.slice(1) as number[])]);
          if (r < 3) smallRadii++;
          cx = Number(c[5]);
          cy = Number(c[6]);
        }
      }
    }
  }
  return { interior, smallRadii };
}

/** המדדים של הסידור: מטרים לגיליון לפי סוג (אחרי איחוד קווים משותפים), אאוטים, חיתוכים פנימיים ורדיוסים ליחידה */
export function layoutMetrics(types: any[], layout: any, s: Pick<NestSettings, "sheetW" | "sheetH" | "gapX" | "gapY">): DieMetrics {
  const placements: { type: number }[] = layout?.placements ?? [];
  const geo: Record<string, any> = placements.length ? collectDieGeometry(types, layout) : {};
  const meters = (role: string) => {
    const g = geo[role];
    if (!g) return 0;
    let mm = 0;
    for (const [a, b, c, d] of g.lines as number[][]) mm += Math.hypot(c! - a!, d! - b!);
    for (const curve of g.curves as number[][]) mm += cubicLength(curve);
    return mm / 1000;
  };
  const used = new Set(placements.map((p) => p.type));
  const features = types.filter((t) => used.has(t.type)).map((t) => unitFeatures(t));
  return {
    ups: placements.length,
    sheetW: s.sheetW,
    sheetH: s.sheetH,
    k2kW: round1(layout?.used?.w ?? 0),
    k2kH: round1(layout?.used?.h ?? 0),
    utilization: round2(layout?.utilization ?? 0),
    cutM: round2(meters("cut")),
    creaseM: round2(meters("crease") + meters("rcrease")),
    perfM: round2(meters("perf")),
    partialM: round2(meters("partial")),
    interior: Math.max(0, ...features.map((f) => f.interior)),
    smallRadii: Math.max(0, ...features.map((f) => f.smallRadii)),
    commonCut: s.gapX === 0 || s.gapY === 0,
    gapX: s.gapX,
    gapY: s.gapY,
  };
}

/* ───────────── הצעה מתמונות ───────────── */

/**
 * מודל ברירת המחדל לתמונות, עד שהשוואת המודלים בוחרת אחר (ai/photo-bench.server.ts): ב־Gateway — Claude; ישירות ל־xAI —
 * grok-4.1 המהיר (grok-4.5 לא ענה תוך 100 שניות על תמונה, 20.10.2026).
 */
export function photoModel(): string {
  return aiRoute() === "gateway" ? "anthropic/claude-opus-5.5" : "grok-4-1-fast-non-reasoning";
}

/** כמה מחכים לתשובה על תמונה (בהשוואת המודלים — פחות, כדי שכל המודלים יספיקו בתוך זמן הפונקציה) */
export const PHOTO_TIMEOUT_MS = 100_000;

/**
 * ה־call של suggestFromPhotos דרך חיבור ה־AI של האתר: התוכן של GOLD-NEST (טקסט + תמונות base64) הופך ל־Chat Completions
 * (image_url עם data URL), והתשובה — JSON לפי הסכמה. fetcher — לבדיקות.
 */
export function aiPhotoCall(fetcher?: typeof fetch, model = photoModel(), timeoutMs = PHOTO_TIMEOUT_MS) {
  return async (content: { type: string; text?: string; source?: { media_type: string; data: string } }[], schema: unknown) => {
    const parts: unknown[] = content.map((c) =>
      c.type === "image" && c.source
        ? { type: "image_url", image_url: { url: `data:${c.source.media_type};base64,${c.source.data}`, detail: "high" } }
        : { type: "text", text: c.text ?? "" },
    );
    parts.push({ type: "text", text: `Answer with ONE JSON object only — no prose and no code fence — matching this JSON schema:\n${JSON.stringify(schema)}` });
    // 8000: תיאור הפריסה של קופסה לא מוכרת (GOLD-NEST 1.5) — כ־1.8k טוקנים במגש עם מכסה, עד 4–5k בפריסה עמוסה
    const res = await aiFetch({ model, temperature: 0, max_tokens: 8000, messages: [{ role: "user", content: parts }] }, { signal: AbortSignal.timeout(timeoutMs), ...(fetcher ? { fetcher } : {}) });
    if (!res.ok) throw new Error(`זיהוי מתמונה נכשל (${res.status}). אפשר להזין את המידות ידנית`);
    const body = (await res.json()) as { model?: string; choices?: { message?: { content?: string } }[] };
    const text = body.choices?.[0]?.message?.content ?? "";
    const from = text.indexOf("{");
    const to = text.lastIndexOf("}");
    if (from < 0 || to <= from) throw new Error("לא התקבלה הצעה מהתמונה. אפשר להזין את המידות ידנית");
    return { json: JSON.parse(text.slice(from, to + 1)), model: body.model ?? model };
  };
}

/**
 * known: הקופסה היא בדיוק אחד הסגנונות (GOLD-NEST 1.4: התאמה מלאה, בלי חלקים שאין לסגנון) — רק המידות נקראו מהתמונה,
 * והסגנון בונה את הסכין. לא — style null, ולא ממלאים; nearName / unexplained: הסגנון הקרוב ומה לא מתאים לו.
 * blank (GOLD-NEST 1.5): קופסה שאינה אחד הסגנונות — תיאור הפריסה שממנו נבנה קו הסכין שלה (סגנון photoBlank, params
 * { description }); null כשמוכרת, או כשהתיאור ריק / לא נבנה (blankError: למה). blankSize: "רוחב × גובה" במ״מ.
 * template: סגנון מסכין של סכינאי.
 */
/**
 * הסיבות של GOLD-NEST (silhouette.mjs) שקו המתאר לא נקרא בגלל הצילום עצמו — מה שמי שמצלם יכול לתקן. סיבות גאומטריות
 * או טכניות (קנה מידה, פרופורציה, שגיאה) לא מוצגות לסוכן. ניסוח אחר ב־GOLD-NEST — פשוט לא מוצג (ההודעה הכללית).
 */
const PHOTO_ISSUES = /^(הקופסה נוגעת בשולי התמונה|סרגל, סרט או נייר חוצים את הקופסה|נייר או סרגל מונחים על הקופסה|הקופסה קטנה מדי בתמונה|אין מספיק ניגוד בין הקופסה לרקע|קו המתאר משונן|יותר מדי כתמים בתוך הקופסה|לא נמצאה קופסה בתמונה)/;
export function photoIssue(why: string): string {
  return PHOTO_ISSUES.test(why.trim()) ? why.trim().replace(/[.\s]+$/, "") : "";
}

export type PhotoReply =
  | {
      kind: "ok";
      known: boolean;
      style: string | null;
      styleName: string;
      template: boolean;
      nearName: string;
      unexplained: string[];
      blank: BlankDescription | null;
      blankSize: string;
      blankError: string;
      blankWarnings: string[];
      /** קו המתאר לא נקרא בגלל הצילום עצמו (photoIssue) — מה לתקן בצילום חוזר; ריק כשנקרא או כשהסיבה אחרת */
      photoProblem?: string;
      /** קופסה מוכרת: החורים וחצי הירח שנקראו מהתמונה, לסכין (GOLD-NEST 1.9.7); null — אין */
      photoHoles?: PhotoHoles | null;
      /** המידות שתוקנו לפי ה־SKILL של המודל (החטאה קבועה שנלמדה מול קבצי הסכין): מה המודל אמר ולמה תוקן */
      corrected: { key: string; from: number; to: number }[];
      L: number;
      W: number;
      D: number;
      caliper: number;
      rulerFound: boolean;
      confidence: string;
      notes: string;
      accuracy: string;
      count: number;
      model: string;
    }
  | { kind: "mismatch"; mismatch: string; photos: { photo: number; style: string; L: number; W: number; D: number; note: string }[] };

/** קו הסכין של קופסה לא מוכרת, כפי ש־GOLD-NEST מחזיר אותו (readSuggestion) */
function blankOf(known: boolean, r: any): Pick<Extract<PhotoReply, { kind: "ok" }>, "blank" | "blankSize" | "blankError" | "blankWarnings"> {
  const blank = !known && r.blank && typeof r.blank === "object" && !Array.isArray(r.blank) ? (r.blank as BlankDescription) : null;
  return {
    blank,
    blankSize: blank ? String(r.blankSize ?? "") : "",
    blankError: blank || known ? "" : String(r.blankError ?? ""),
    blankWarnings: blank && Array.isArray(r.blankWarnings) ? r.blankWarnings.map(String) : [],
  };
}

/**
 * 1–6 תמונות של אותה קופסה. אי התאמה ביניהן — kind "mismatch" (לא ממלאים כלום).
 * model / timeoutMs: להשוואת המודלים; אחרת — מודל התמונות של האתר. skill: ה־SKILL של המודל (ai_photo_skills) — ההערות שלו
 * נכנסות לפרומפט, וההחטאה הקבועה שלו במידות מתוקנת (GOLD-NEST skill.mjs).
 */
export async function photoSuggest(images: { bytes: Buffer; mediaType: string }[], fetcher?: typeof fetch, model?: string, timeoutMs?: number, skill?: PhotoSkill | null): Promise<PhotoReply> {
  if (!fetcher && !aiConfigured()) throw new Error("זיהוי מתמונה לא מחובר באתר (אין חיבור AI). אפשר להזין את המידות ידנית");
  const r: any = await suggestFromPhotos(images, { call: aiPhotoCall(fetcher, model, timeoutMs) as any, skill: skill ?? undefined });
  if (r.mismatch) return { kind: "mismatch", mismatch: r.mismatch, photos: r.photos ?? [] };
  const known = Boolean(r.known) && typeof r.style === "string" && r.style !== "";
  return {
    kind: "ok",
    known,
    style: known ? r.style : null,
    styleName: known ? String(r.styleName ?? "") : "",
    template: known && Boolean(r.template),
    nearName: known ? "" : String(r.nearName ?? ""),
    unexplained: known || !Array.isArray(r.unexplained) ? [] : r.unexplained.map(String),
    ...blankOf(known, r),
    corrected: Array.isArray(r.corrected) ? r.corrected.map((c: any) => ({ key: String(c.key), from: Number(c.from), to: Number(c.to) })) : [],
    L: r.L, W: r.W, D: r.D, caliper: r.caliper, rulerFound: r.rulerFound, confidence: r.confidence, notes: r.notes, accuracy: r.accuracy, count: r.count ?? images.length, model: r.model,
    photoHoles: known && r.photoHoles && typeof r.photoHoles === "object" ? (r.photoHoles as PhotoHoles) : null,
    photoProblem: r.shape && r.shape.ok === false ? photoIssue(String(r.shape.why ?? "")) : "",
  };
}

/* ───────────── הבדיקה ההפוכה: תשובות מהתמונות, ואחר כך קובץ הסכין (השוואת המודלים) ───────────── */

/** ה־SKILL של מודל, כמו ש־GOLD-NEST לומד אותו (calibration.mjs learnSkill) — JSON */
export type PhotoSkill = { model: string; learnedAt: string; notes: string[]; summary: string[]; repeats: number; timeoutMs: number | null; size: { kind: string } & Record<string, unknown> } & Record<string, unknown>;

/** גרסת הפרומפט לתמונות: פרומפט אחר — שואלים את המודלים שוב (ai_photo_answers) */
export const PHOTO_PROMPT_VERSION = createHash("sha1").update(String(PROMPT)).digest("hex").slice(0, 12);

/** תשובה מהתמונה כמו שהגיעה, עם כל מה שהבדיקה מול קובץ הסכין צריכה (שלב 1); raw — המספרים של המודל לפני תיקון ה־SKILL */
export type BenchAnswer = {
  known: boolean;
  style: string | null;
  L: number;
  W: number;
  D: number;
  caliper: number;
  features: string[];
  fit: string;
  unexplained: string[];
  blank: BlankDescription | null;
  confidence: string;
  raw?: Record<string, number>;
  corrected?: { key: string; from: number; to: number }[];
  model: string;
};

const strs = (v: unknown) => (Array.isArray(v) ? v.map(String) : []);

export async function benchAnswer(images: { bytes: Buffer; mediaType: string }[], fetcher: typeof fetch | undefined, model: string, timeoutMs: number, skill: PhotoSkill | null): Promise<BenchAnswer> {
  if (!fetcher && !aiConfigured()) throw new Error("אין חיבור AI");
  const r: any = await suggestFromPhotos(images, { call: aiPhotoCall(fetcher, model, timeoutMs) as any, skill: skill ?? undefined });
  const known = Boolean(r.known) && typeof r.style === "string" && r.style !== "";
  return {
    known,
    style: known ? r.style : null,
    L: Number(r.L) || 0,
    W: Number(r.W) || 0,
    D: Number(r.D) || 0,
    caliper: Number(r.caliper) || 0,
    features: strs(r.features),
    fit: String(r.fit ?? ""),
    unexplained: strs(r.unexplained),
    blank: !known && r.blank && typeof r.blank === "object" ? (r.blank as BlankDescription) : null,
    confidence: String(r.confidence ?? ""),
    ...(r.raw ? { raw: r.raw as Record<string, number> } : {}),
    ...(Array.isArray(r.corrected) ? { corrected: r.corrected } : {}),
    model: String(r.model ?? model),
  };
}

/** האמת מקובץ הסכין של היצרן (GOLD-NEST truth.mjs) — JSON; style "none" כשאף סגנון לא בונה אותו עד 1 מ״מ */
export type DieTruth = {
  style: string;
  params: Record<string, number> | null;
  mean: number | null;
  size: [number, number];
  fits: { style: string; mean: number; params: Record<string, number> | null }[];
  conflict: string;
  warning: string;
  ms: number;
  /**
   * GOLD-NEST 1.8: exact — הסגנון בונה את הקובץ (הקפלים בשני הכיוונים והמתאר); structure — אותו מבנה (הקפלים מתאימים),
   * והכנפיים / הלשוניות של היצרן אחרות (style ו־params — הסגנון שהותאם); none. note — המשפט למשתמש
   */
  match?: "exact" | "structure" | "none";
  structure?: { foldMean: number; coverDie: number; coverOurs: number; cutMean: number; sizeErr: number; ok: boolean } | null;
  note?: string;
};

const rolesOrNull = (roles: Record<string, string> | null | undefined) => (roles && Object.keys(roles).length ? roles : null);
/** truth.mjs loadDie (roles: צבע → תפקיד; ב־JS ברירת המחדל null) */
const loadDieWith = loadDie as (bytes: Buffer, roles: Record<string, string> | null) => Promise<unknown>;

/** קובץ הסכין (PDF / CF2) → האמת, והצבעים שבו (לתיקון תפקידים כשהצבעים לא הרגילים) */
export async function dieFileTruth(bytes: Buffer, expectStyle: string, roles?: Record<string, string> | null): Promise<{ truth: DieTruth; colors: { color: string; role: string; length: number }[] }> {
  if (!isPdf(bytes) && !isCf2File(bytes)) throw new Error("קובץ הסכין אינו PDF או CF2");
  if (isPdf(bytes)) await ensurePdfWorker();
  const r = rolesOrNull(roles);
  const job = await (analyze as (b: Buffer, roles: Record<string, string> | null) => Promise<Job>)(bytes, r);
  const colors = ((describe(job) as { colors?: { color: string; role: string; length: number }[] }).colors ?? []).map((c) => ({ color: c.color, role: c.role, length: Math.round(c.length) }));
  const die = await loadDieWith(bytes, r);
  let truth = (await dieTruth(die, { expectStyle })) as DieTruth;
  // הקובץ קובע: סגנון שסומן ולא מתאים לקובץ — בודקים את כל הסגנונות, והסתירה נשארת להצגה
  if (truth.conflict && expectStyle && expectStyle !== "none") truth = { ...((await dieTruth(die, {})) as DieTruth), conflict: truth.conflict };
  // a few closest styles are enough to show
  return { truth: { ...truth, fits: truth.fits.slice(0, 5) }, colors };
}

/** הקובץ נטען לבדיקה (שלב 2): היחידה של היצרן והאינדקס שלה — בזיכרון בלבד */
export async function loadDieFile(bytes: Buffer, roles?: Record<string, string> | null): Promise<unknown> {
  if (isPdf(bytes)) await ensurePdfWorker();
  return loadDieWith(bytes, rolesOrNull(roles));
}

/** שלב 2: כל תשובה מול האמת של הקובץ שלה, דירוג (הכי קרוב; בשוויון — המהיר), המנצח, וה־SKILL של כל מודל */
export function checkPhotoBench(tries: { case: string; model: string; ms: number; answer: BenchAnswer | { error: string } | null; repeat?: number }[], truths: Record<string, DieTruth>, dies: Record<string, unknown>, now = new Date()) {
  return checkBench(tries, truths, dies, { now }) as {
    lines: BenchLine[];
    winner: string;
    skills: Record<string, PhotoSkill>;
  };
}

/** שורה של מודל בדירוג (calibration.mjs summarizeModel) */
export type BenchLine = { model: string; tries: number; cases: number; score: number; styleOk: number; dieMean: number | null; sizeErr: number | null; avgMs: number; medianMs: number; errors: number };
