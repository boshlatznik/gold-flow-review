/**
 * קליטה מקובץ סכין (GOLD-NEST, שלב 1 — 19.10.2026): פעולות השרת של כלי הסידור, בהצעת מחיר ובמסך קדם דפוס.
 * • dieStyles — סגנונות הקופסה של המחולל;
 * • dieAnalyze / dieRoles — קובץ סכין (PDF / CF2 / AI שנשמר כ־PDF): היחידות והצבעים, ותיקון תפקיד לצבע;
 * • dieGenerate — יחידה ממידות (תצוגה מקדימה);
 * • diePhoto — עד 6 תמונות של אותה קופסה → סגנון ומידות; אי התאמה בין התמונות — עוצרים;
 * • dieNest — הסידור על הגיליון: מדדים, PDF, CF2 ותצוגה נשמרים (Blob) ומוחזר הסידור להצעה (version "estimate");
 * • applyLayoutToQuote — מכלי קדם הדפוס: הסידור נכנס להצעה קיימת (טיוטה).
 * המנוע נטען רק בשרת (import דינמי של src/lib/nest/nest.server.ts).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql } from "@/lib/db";
import { MesError, requireMember, requireModule, requireRole, settle as settleWith, type Result } from "@/lib/mes/api/core";
/** הפניה שהגיעה מהדפדפן: קובץ מה־Blob חייב להיות של המפעל של המשתמש (אחרת אפשר לקרוא קובץ של מפעל אחר). data URL — כמו שהוא */
async function ownRef(ref: string, plantId: string): Promise<string> {
  if (ref.startsWith("blob:") && (await blobServer()).plantOfPath(ref.slice(5)) !== plantId) throw new MesError("הקובץ לא נמצא");
  return ref;
}
import { applyLayout, calcQuote, readQuoteInput } from "@/lib/mes/quote";
import { readGenParams, readLayout, standaloneSheetSvg, type BlankDescription, type DieMetrics, type LayoutSettings, type QuoteLayout } from "@/lib/mes/rules/die-layout";
import type { ManagerRole } from "@/lib/mes/rules/roles";
import { parseRules } from "@/lib/mes/quote-rules";
import { AGENT_SHEETS, pickSheet, runSheets } from "@/lib/mes/rules/agent";
// .server modules load inside the handlers, never at the top (TanStack Start import protection, CTO review on #84)
const blobServer = () => import("@/lib/mes/files/blob.server");

/** מי משתמש בכלי: מכירות (הצעות), קדם דפוס, ייצור; הבעלים — הכל */
const ROLES: ManagerRole[] = ["sales", "prepress", "production"];

/** קובץ סכין עד ~3MB (גוף בקשה ב־Vercel עד 4.5MB, ו־base64 מוסיף שליש) */
const MAX_FILE = 3_200_000;

const settle = <T>(fn: () => Promise<T>) =>
  settleWith(async () => {
    try {
      return await fn();
    } catch (e) {
      // הודעות המנוע כתובות למשתמש (עברית) — מוצגות כמו שהן
      if (e instanceof MesError) throw e;
      if (e instanceof Error && /[֐-׿]/.test(e.message)) throw new MesError(e.message);
      throw e;
    }
  }, "הסידור נכשל");

async function member(userId: string) {
  const m = await requireMember(userId);
  if (m.role !== "manager") throw new MesError("כלי הסידור שמור למנהל");
  requireRole(m, ...ROLES);
  return m;
}

const obj = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : {});
const str = (v: unknown, max = 200) => (typeof v === "string" ? v.slice(0, max) : "");
const num = (v: unknown, fallback = 0) => (Number.isFinite(Number(v)) && v !== "" && v !== null ? Number(v) : fallback);

function strMap(v: unknown, max = 40): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, x] of Object.entries(obj(v))) if (typeof x === "string" && k.length <= 20) out[k] = x.slice(0, max);
  return out;
}

const nest = () => import("@/lib/nest/nest.server");

/** הקובץ שהועלה → בייטים; PDF או CF2 בלבד */
function fileBytes(data: string): Buffer {
  const bytes = Buffer.from(data, "base64");
  if (!bytes.length) throw new MesError("הקובץ ריק");
  if (bytes.length > MAX_FILE) throw new MesError("קובץ הסכין גדול מדי (עד כ־3MB). שומרים PDF של קו הסכין בלבד, בלי הגרפיקה");
  return bytes;
}

export const dieStyles = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ stylesJson: string }>> => {
    return settle(async () => {
      await member(context.userId);
      return { stylesJson: JSON.stringify((await nest()).styles()) };
    });
  });

/** הצלמיות לבחירת הסגנון: קו הסכין של כל סגנון במידות ברירת המחדל (id → SVG) — נטען אחרי הרשימה, כדי שהבחירה לא תחכה */
export const dieStylePreviews = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<{ previews: Record<string, string> }>> => {
    return settle(async () => {
      await member(context.userId);
      const n = await nest();
      const ids = (n.styles() as { id: string }[]).map((s) => s.id);
      return { previews: Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await n.stylePreview(id)] as const))) };
    });
  });

/** מה שזוהה (צבעים, יחידות עם SVG, ובמחולל — המידות) — JSON (מבני המנוע); המסך קורא אותו כ־DieInfo (src/lib/nest/types.ts) */
export type DieDescribe = { ref: string; name: string; infoJson: string };

/** קובץ סכין: נשמר (Blob) ונקרא. מחזיר הפניה לקובץ (לסידור ולתיקון תפקידים) ואת מה שזוהה */
export const dieAnalyze = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { name: str(o.name, 160) || "die.pdf", data: str(o.data, 4_400_000) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<DieDescribe>> => {
    return settle(async () => {
      const m = await member(context.userId);
      const bytes = fileBytes(data.data);
      const n = await nest();
      if (!n.isPdf(bytes) && !n.isCf2File(bytes)) throw new MesError("הקובץ אינו PDF או CF2. קובץ AI — שומרים כ־PDF");
      const job = await n.loadJob({ kind: "file", bytes, name: data.name });
      const mime = n.isPdf(bytes) ? "application/pdf" : "application/octet-stream";
      const ref = await (await blobServer()).saveDataUrl(m.plantId, "die-layouts", `data:${mime};base64,${data.data}`);
      return { ref, name: data.name, infoJson: JSON.stringify(n.describeJob(job)) };
    });
  });

/** תיקון תפקידי הצבעים (חיתוך / ביג / ביג הפוך / פרפורציה / ריץ / התעלם) — קריאה מחדש */
export const dieRoles = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { ref: str(o.ref, 4_400_000), name: str(o.name, 160), roles: strMap(o.roles) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<DieDescribe>> => {
    return settle(async () => {
      const m = await member(context.userId);
      const stored = await (await blobServer()).readStored(await ownRef(data.ref, m.plantId));
      if (!stored) throw new MesError("הקובץ לא נמצא — מעלים אותו שוב");
      const n = await nest();
      const job = await n.loadJob({ kind: "file", bytes: stored.bytes, name: data.name, roles: data.roles });
      return { ref: data.ref, name: data.name, infoJson: JSON.stringify(n.describeJob(job)) };
    });
  });

/** יחידה ממידות — תצוגה מקדימה (SVG, מידות בין ביג לביג, אזהרות); photoBlank — מתיאור הפריסה בתמונה (params.description) */
export const dieGenerate = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { style: str(o.style, 40), params: readGenParams(o.params), lid: o.lid === true, lidDepth: Math.max(0, num(o.lidDepth)) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ infoJson: string }>> => {
    return settle(async () => {
      await member(context.userId);
      const n = await nest();
      const job = await n.loadJob({ kind: "gen", style: data.style, params: data.params, lid: data.lid, lidDepth: data.lidDepth });
      return { infoJson: JSON.stringify(n.describeJob(job)) };
    });
  });

/**
 * known false (style null): הקופסה לא זוהתה כאחד הסגנונות — לא ממלאים את הטופס; blank: קו הסכין שלה מתיאור הפריסה בתמונה
 * (הסגנון photoBlank), או null עם blankError
 */
export type PhotoAnswer =
  | { kind: "ok"; known: boolean; style: string | null; styleName: string; template: boolean; nearName: string; unexplained: string[]; blank: BlankDescription | null; blankSize: string; blankError: string; blankWarnings: string[]; corrected: { key: string; from: number; to: number }[]; L: number; W: number; D: number; caliper: number; rulerFound: boolean; confidence: string; notes: string; accuracy: string; count: number }
  | { kind: "mismatch"; mismatch: string; photos: { photo: number; style: string; L: number; W: number; D: number; note: string }[] };

/** עד 6 תמונות של אותה קופסה (JPEG / PNG / WebP, base64). אי התאמה — kind "mismatch" ולא ממלאים */
export const diePhoto = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    const list = Array.isArray(o.images) ? o.images : [];
    return { images: list.slice(0, 7).map((x) => ({ type: str(obj(x).type, 40), data: str(obj(x).data, 2_500_000) })) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<PhotoAnswer>> => {
    return settle(async () => {
      const m = await member(context.userId);
      const n = await nest();
      if (data.images.length > n.MAX_PHOTOS) throw new MesError(`עד ${n.MAX_PHOTOS} תמונות של אותה קופסה`);
      // המודל שנבחר בהשוואה מול קבצי הסכין (ai/photo-bench.server.ts), אחרת ברירת המחדל — עם ה־SKILL שלו (הערות לפרומפט,
      // תיקון ההחטאה הקבועה במידות)
      const { currentPhotoModel, getSkill } = await import("@/lib/mes/ai/photo-bench.server");
      const model = (await currentPhotoModel(m.plantId)).model;
      const skill = await getSkill(m.plantId, model);
      // ה־Gateway מסרב (נגמר הקרדיט) — ישירות ל־xAI במודל הגיבוי, עם הערה לבדוק את המידות
      const { photoWithBackup, BACKUP_NOTE } = await import("@/lib/mes/ai/photo-guard.server");
      const images = data.images.map((img) => ({ bytes: Buffer.from(img.data, "base64"), mediaType: img.type }));
      const { reply: replied, backup } = await photoWithBackup(n, images, m.plantId, model, skill, "staff");
      const reply = backup && replied.kind === "ok" ? { ...replied, notes: `${BACKUP_NOTE} ${replied.notes}`.trim() } : replied;
      if (reply.kind === "mismatch") return { kind: "mismatch", mismatch: reply.mismatch, photos: reply.photos.map((p) => ({ photo: p.photo, style: p.style, L: p.L, W: p.W, D: p.D, note: p.note })) };
      const { model: _model, ...rest } = reply;
      return rest;
    });
  });

export type NestAnswer = {
  layout: QuoteLayout | null;
  /** תצוגת הגיליון (SVG) להצגה מיד */
  svg: string;
  sets: number;
  minSheet: { w: number; h: number } | null;
  /** כתובות להורדה (PDF, CF2) */
  pdfUrl: string;
  cf2Url: string;
};

function readSettings(raw: unknown): LayoutSettings & { timeLimit: number } {
  const o = obj(raw);
  const rot = Array.isArray(o.rotations) ? o.rotations.map(Number).filter((r) => [0, 90, 180, 270].includes(r)) : [];
  return {
    sheetW: Math.max(0, num(o.sheetW)),
    sheetH: Math.max(0, num(o.sheetH)),
    gripper: ["bottom", "top", "left", "right"].includes(String(o.gripper)) ? String(o.gripper) : "bottom",
    gripperMm: Math.max(0, num(o.gripperMm, 12)),
    antiGripperMm: Math.max(0, num(o.antiGripperMm, 10)),
    sideMm: Math.max(0, num(o.sideMm, 10)),
    gapX: Math.max(0, num(o.gapX, 4)),
    gapY: Math.max(0, num(o.gapY, 4)),
    rotations: rot.length ? rot : [0, 180],
    style: o.style === "grid" ? "grid" : "max",
    genStyle: str(o.genStyle, 40),
    genParams: readGenParams(o.genParams),
    // מכסה תואם לבסיס (בעלים, 22.10.2026) — נשמר עם הסידור, כדי שההצעה תבנה שוב את אותו סט
    genLid: o.genLid === true,
    genLidDepth: Math.max(0, num(o.genLidDepth)),
    roles: strMap(o.roles),
    // הפונקציה בשרת עד 120 שניות — החיפוש עד 60
    timeLimit: Math.min(60, Math.max(5, num(o.timeLimit, 15))),
  };
}

/** הסידור על גיליון ההצעה: מקובץ שנקלט (ref) או ממידות (genStyle + genParams). הקבצים נשמרים, והסידור חוזר להצעה */
export const dieNest = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { ref: str(o.ref, 4_400_000), name: str(o.name, 160), from: o.from === "photo" ? ("photo" as const) : o.from === "generator" ? ("generator" as const) : ("file" as const), settings: readSettings(o.settings) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<NestAnswer>> => {
    return settle(async () => {
      const m = await member(context.userId);
      const s = data.settings;
      if (!(s.sheetW > 50) || !(s.sheetH > 50)) throw new MesError("חסר גודל גיליון (מ״מ)");
      const n = await nest();
      let job;
      let srcBytes: Buffer | null = null;
      let from: QuoteLayout["from"];
      if (data.from === "file") {
        const stored = data.ref ? await (await blobServer()).readStored(await ownRef(data.ref, m.plantId)) : null;
        if (!stored) throw new MesError("קובץ הסכין לא נמצא — מעלים אותו שוב");
        srcBytes = stored.bytes;
        job = await n.loadJob({ kind: "file", bytes: stored.bytes, name: data.name, roles: s.roles });
        from = n.isCf2File(stored.bytes) ? "cf2" : "pdf";
      } else {
        if (!s.genStyle) throw new MesError("לא נבחר סגנון קופסה");
        job = await n.loadJob({ kind: "gen", style: s.genStyle, params: s.genParams, lid: s.genLid, lidDepth: s.genLidDepth });
        from = data.from;
      }
      const result = await n.nestJob(job, srcBytes, {
        sheetW: s.sheetW,
        sheetH: s.sheetH,
        gripper: s.gripper as "bottom",
        gripperMm: s.gripperMm,
        antiGripperMm: s.antiGripperMm,
        sideMm: s.sideMm,
        gapX: s.gapX,
        gapY: s.gapY,
        rotations: s.rotations,
        style: s.style as "max",
        timeLimit: s.timeLimit,
        jobName: data.name.replace(/\.(pdf|cf2|ai)$/i, ""),
      });
      if (!result.sets || !result.pdf) return { layout: null, svg: "", sets: 0, minSheet: null, pdfUrl: "", cf2Url: "" };
      const [pdf, cf2, preview] = await Promise.all([
        (await blobServer()).saveDataUrl(m.plantId, "die-layouts", `data:application/pdf;base64,${result.pdf.toString("base64")}`),
        (await blobServer()).saveDataUrl(m.plantId, "die-layouts", `data:application/octet-stream;base64,${Buffer.from(result.cf2, "latin1").toString("base64")}`),
        (await blobServer()).saveDataUrl(m.plantId, "die-layouts", `data:image/svg+xml;base64,${Buffer.from(standaloneSheetSvg(result.svg)).toString("base64")}`),
      ]);
      const { timeLimit: _t, ...settings } = s;
      const layout: QuoteLayout = {
        version: "estimate",
        at: new Date().toISOString(),
        by: m.displayName,
        from,
        settings,
        // בהצעה: סטים בגיליון (כמה חלקים שונים בקובץ — סט אחד = מוצר אחד); במדדים — כל החלקים (לשטאנץ ולמבלט)
        ups: result.sets,
        metrics: result.metrics as DieMetrics,
        files: { source: data.from === "file" ? data.ref : "", sourceName: data.from === "file" ? data.name : result.name, pdf, cf2, preview },
      };
      return { layout, svg: result.svg, sets: result.sets, minSheet: result.minSheet, pdfUrl: (await blobServer()).viewUrl(pdf), cf2Url: (await blobServer()).viewUrl(cf2) };
    });
  });

/** מכלי קדם הדפוס: הסידור נכנס להצעה (טיוטה בלבד — הצעה שנשלחה נפתחת ונשמרת כגרסה חדשה) */
export const applyLayoutToQuote = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { quoteId: str(o.quoteId, 80), layout: readLayout(o.layout) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ quoteNo: string; ups: number }>> => {
    return settle(async () => {
      const m = await member(context.userId);
      requireModule(m, "quotes");
      if (!data.layout) throw new MesError("אין סידור להחיל");
      const sql = await getSql();
      const row = (await sql<{ id: string; quote_no: string; status: string; order_id: string | null; payload: string }>`
        select id, quote_no, status, order_id, payload from quotes where id = ${data.quoteId} and plant_id = ${m.plantId}
      `)[0];
      if (!row) throw new MesError("ההצעה לא נמצאה");
      if (row.status !== "draft" || row.order_id) throw new MesError(`ההצעה ${row.quote_no} כבר נשלחה — פותחים אותה, מחילים את הסידור ושומרים גרסה חדשה`);
      const input = applyLayout(readQuoteInput(JSON.parse(row.payload)), data.layout);
      const saved = (await sql<{ payload: string }>`select payload from quote_rules where plant_id = ${m.plantId}`)[0];
      const priced = calcQuote(input, parseRules(saved ? JSON.parse(saved.payload) : null), null);
      await sql`
        update quotes set payload = ${JSON.stringify(input)}, total = ${priced.total}, unit_price = ${priced.unit}, updated_at = now()
        where id = ${row.id} and plant_id = ${m.plantId} and status = 'draft'
      `;
      return { quoteNo: row.quote_no, ups: input.ups };
    });
  });

/** גיליון אפשרי להצעה: מידות (ס״מ), יחידות במבלט (ספירה מהירה), עלות ליחידה בכמות הראשונה, גיליונות בריצה */
export type SheetOption = { w: number; l: number; ups: number; unitCost: number; runs: number; best: boolean };

/**
 * הגיליון האופטימלי להצעה עם סידור (בעלים 25.10.2026: "מידת הנייר אם בוחרים קובץ או אטלס היא אופטימלית"): היחידה של
 * הסידור (קובץ הסכין או הצורה מהאטלס) נספרת על כל אחד מהגיליונות המוכרים, והעלות ליחידה מהמחירון של המפעל; הנבחר —
 * הזול ליחידה מבין אלה עם לפחות 1000 גיליונות בריצה (אותו כלל כמו בדף הסוכן — rules/agent pickSheet).
 * הספירה מהירה (גבול תחתון); הגיליון שנבחר מסודר במלואו בכלי (dieNest) לפני שנכנס להצעה.
 */
export const quoteSheetPlan = createServerFn({ method: "POST" })
  .validator((input: unknown) => ({ input: readQuoteInput(obj(input).input) }))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<SheetOption[]>> => {
    return settle(async () => {
      const m = await member(context.userId);
      const layout = data.input.layout;
      if (!layout) throw new MesError("אין סידור — בוחרים צורה מהאטלס או קובץ סכין");
      const n = await nest();
      const s = layout.settings;
      let job;
      if (layout.from === "pdf" || layout.from === "cf2") {
        const stored = layout.files.source ? await (await blobServer()).readStored(layout.files.source) : null;
        if (!stored) throw new MesError("קובץ הסכין לא נמצא — מעלים אותו שוב");
        job = await n.loadJob({ kind: "file", bytes: stored.bytes, name: layout.files.sourceName, roles: s.roles });
      } else {
        if (!s.genStyle) throw new MesError("לא נבחר סגנון קופסה");
        job = await n.loadJob({ kind: "gen", style: s.genStyle, params: s.genParams, lid: s.genLid, lidDepth: s.genLidDepth });
      }
      const sql = await getSql();
      const saved = (await sql<{ payload: string }>`select payload from quote_rules where plant_id = ${m.plantId}`)[0];
      const book = parseRules(saved ? JSON.parse(saved.payload) : null);
      const qty = data.input.tiers.find((q) => q > 0) ?? data.input.qty;
      const options: Omit<SheetOption, "best">[] = [];
      for (const sheet of AGENT_SHEETS) {
        const got = await n.nestCount(job, {
          sheetW: sheet.w * 10,
          sheetH: sheet.l * 10,
          gripper: s.gripper as "bottom",
          gripperMm: s.gripperMm,
          antiGripperMm: s.antiGripperMm,
          sideMm: s.sideMm,
          gapX: s.gapX,
          gapY: s.gapY,
          rotations: s.rotations,
          style: s.style as "max",
          timeLimit: 3,
          jobName: "count",
        });
        const ups = Math.max(0, Math.round(Number(got.sets) || 0));
        if (!ups) continue;
        const counted: QuoteLayout = { ...layout, ups, metrics: got.metrics as DieMetrics, settings: { ...s, sheetW: sheet.w * 10, sheetH: sheet.l * 10 } };
        const input = applyLayout({ ...data.input, sheetW: sheet.w, sheetL: sheet.l, sale: [] }, counted);
        options.push({ w: sheet.w, l: sheet.l, ups, unitCost: calcQuote(input, book, null).tiers[0]?.unitCost ?? 0, runs: runSheets(qty, ups) });
      }
      const best = pickSheet(options, qty);
      return options.map((o) => ({ ...o, best: o === best })).sort((a, b) => Number(b.best) - Number(a.best) || a.unitCost - b.unitCost);
    });
  });
