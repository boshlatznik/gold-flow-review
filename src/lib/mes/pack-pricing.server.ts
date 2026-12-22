/**
 * תמחור אריזה מצילום — אלגוריתם אחד לדף הסוכן (api/agent.ts) ולמפעל הניסיון (api/trial.ts). בעלים, 24.10: "צריך להיות
 * אלגוריתם מפעל ניסיון אחד, עם כל הפונקציות שנבנו".
 *
 * • recognizeBox — זיהוי הקופסה של GOLD-NEST, עם המודל וה־SKILL שאות הזהב בחרה בהשוואת המודלים; ה־Gateway מסרב (נגמר
 *   הקרדיט) — ישירות ל־xAI במודל הגיבוי. סגנון מוכר → המידות והחומר (מהעובי); קופסה אחרת → קו סכין מהתמונה.
 * • nestBox — הקו על גיליון, באותם שוליים ובאותה מהירות בשני הדפים (נשמר בזיכרון: שינוי גימור או כמות לא מסדר שוב).
 * • packLayout — הסידור כסידור של הצעה (QuoteLayout): ממנו רמת השטאנץ ומחיר המבלט החדש לפי מטר סכין, כמו באתר.
 * • priceBox — לכל כמות: הגיליון הזול מבין האפשריים (לפחות 1000 גיליונות בריצה), calcQuote עם המחירון של המפעל, ומחיר
 *   מכירה = עלות + המרווח. ההבדלים בין הדפים הם פרמטרים: המחירון, הגיליונות (רשימת אות הזהב / המכונות של הקונה), התחנות
 *   (shape — הרצפה של מפעל הניסיון), המרווח ומבלט חדש.
 *
 * לא עושה: לא סופר שימוש, לא בודק הרשאות ולא שומר הצעות — את זה הדף שקורא.
 */
import { MesError } from "@/lib/mes/api/core";
import { applyLayout, calcQuote, salesFromMargin, type QuoteInput } from "@/lib/mes/quote";
import type { QuoteRuleView } from "@/lib/mes/quote-rules";
import { AGENT_TIERS, agentGlue, agentQuoteInput, gridUps, pickSheet, runSheets, type AgentRow, type AgentSpec } from "@/lib/mes/rules/agent";
import { readGenParams, type BlankDescription, type BoardMaterial, type GenParams, type PhotoHoles } from "@/lib/mes/rules/die-layout";
import type { PhotoReply } from "@/lib/nest/nest.server";
import { materialOfCaliper, nestSettings, packLayout, sheetName, type Nested, type Sheet } from "@/lib/mes/rules/pack";

export { materialOfCaliper, nestSettings, packLayout, sheetName, type Nested, type Sheet };
export type PhotoImage = { bytes: Buffer; mediaType: string };

const nest = () => import("@/lib/nest/nest.server");

/* ───────────── הזיהוי ───────────── */

export type BoxReply =
  // photoHoles — החורים מהתמונה בסכין של הסגנון (המחיר של המבלט כולל אותם); null — אין
  | { kind: "box"; style: string; styleName: string; L: number; W: number; D: number; material: BoardMaterial; glue: string; note: string; svg: string; backup: string; photoHoles: PhotoHoles | null }
  | { kind: "blank"; size: string; description: BlankDescription; note: string; svg: string; backup: string }
  // problem: מה בצילום מנע לקרוא את קו המתאר (נוגעת בשוליים, סרגל עליה…) — ריק כשאין סיבה כזו
  | { kind: "retry"; why: "mismatch" | "none"; problem?: string };

/** קו הסכין של קופסה לציור; "" אם המחולל לא בנה */
export async function boxSvg(style: string, params: Record<string, unknown>): Promise<string> {
  try {
    const n = await nest();
    const job = await n.loadJob({ kind: "gen", style, params: readGenParams(params) });
    return String((n.describeJob(job) as { types?: { svg?: string }[] }).types?.[0]?.svg ?? "");
  } catch {
    return "";
  }
}

/**
 * הזיהוי: plantId — המפעל שהמודל וה־SKILL שלו (תמיד אות הזהב — נתון של מודל, לא של לקוח) ושמקבל משימה כשנגמר הקרדיט.
 * read — בדיקות: תשובה מוכנה במקום המודל.
 */
export async function recognizeBox(images: PhotoImage[], opts: { plantId: string; who: "agent" | "staff"; read?: (images: PhotoImage[]) => Promise<PhotoReply> }): Promise<BoxReply> {
  let reply: PhotoReply;
  let backup = "";
  if (opts.read) reply = await opts.read(images);
  else {
    const n = await nest();
    const { currentPhotoModel, getSkill } = await import("@/lib/mes/ai/photo-bench.server");
    const model = (await currentPhotoModel(opts.plantId)).model;
    const { photoWithBackup } = await import("@/lib/mes/ai/photo-guard.server");
    ({ reply, backup } = await photoWithBackup(n, images, opts.plantId, model, await getSkill(opts.plantId, model), opts.who));
  }
  if (reply.kind === "mismatch") return { kind: "retry", why: "mismatch" };
  if (reply.known && reply.style) {
    const material = materialOfCaliper(Number(reply.caliper) || 0);
    const mm = (v: unknown) => Math.max(0, Math.round(Number(v) || 0));
    const [L, W, D] = [mm(reply.L), mm(reply.W), mm(reply.D)];
    const photoHoles = reply.photoHoles ?? null;
    return { kind: "box", style: reply.style, styleName: reply.styleName, L, W, D, material, glue: agentGlue(reply.style), note: reply.notes, svg: await boxSvg(reply.style, { L, W, D, material, ...(photoHoles ? { photoHoles } : {}) }), backup, photoHoles };
  }
  if (reply.blank) return { kind: "blank", size: reply.blankSize.slice(0, 40), description: reply.blank, note: reply.notes, svg: await boxSvg("photoBlank", { description: reply.blank }), backup };
  return { kind: "retry", why: "none", problem: reply.photoProblem ?? "" };
}

/* ───────────── הסידור ───────────── */

const nestCache = new Map<string, Nested>();
const countCache = new Map<string, Nested>();

type Job = Awaited<ReturnType<Awaited<ReturnType<typeof nest>>["loadJob"]>>;
const jobCache = new Map<string, Promise<Job>>();

/**
 * קו הסכין של הקופסה (המחולל) — אחד לכל סגנון ומידות. המנוע שומר על ה־job את החישוב המקדים של הצורות (nfpCache) — הוא רוב
 * הזמן של סידור — ולכן סידור של אותה קופסה על גיליון נוסף לוקח רק את זמן החיפוש
 */
export function boxJob(style: string, params: GenParams): Promise<Job> {
  const key = JSON.stringify([style, params]);
  let hit = jobCache.get(key);
  if (!hit) {
    hit = nest().then((n) => n.loadJob({ kind: "gen", style, params: readGenParams(params) }));
    hit.catch(() => jobCache.delete(key));
    if (jobCache.size > 50) jobCache.delete(jobCache.keys().next().value!);
    jobCache.set(key, hit);
  }
  return hit;
}

/** פרמטרי המחולל של הקופסה: סגנון ומידות עם החומר, או תיאור קו הסכין מהתמונה */
export function boxParams(spec: Pick<AgentSpec, "style" | "params" | "material">): GenParams {
  return spec.style === "photoBlank" ? spec.params : { ...spec.params, material: spec.material };
}

const remember = (cache: Map<string, Nested>, key: string, got: Nested) => {
  if (cache.size > 500) cache.delete(cache.keys().next().value!);
  cache.set(key, got);
  return got;
};

/** סידור מלא של הקופסה על גיליון (כ־3 שניות, בלי PDF / CF2) — יחידות במבלט ומדדי הסכין. jobName — לא בשימוש */
export async function nestBox(style: string, params: GenParams, sheet: Sheet, jobName?: string): Promise<Nested> {
  void jobName;
  const key = JSON.stringify([style, params, sheet]);
  const hit = nestCache.get(key);
  if (hit) return hit;
  const n = await nest();
  const r = await n.nestBest(await boxJob(style, params), { ...nestSettings(sheet), timeLimit: 3, jobName: "nest" });
  return remember(nestCache, key, { ups: Math.max(0, Math.round(Number(r.sets) || 0)), metrics: r.metrics });
}

/** ספירה מהירה של הקופסה על גיליון (כשנייה; GOLD-NEST 1.9.1) — גבול תחתון, ממנה בוחרים את הגיליונות לסידור המלא */
export async function countBox(style: string, params: GenParams, sheet: Sheet): Promise<Nested> {
  const key = JSON.stringify([style, params, sheet]);
  const hit = nestCache.get(key) ?? countCache.get(key);
  if (hit) return hit;
  const n = await nest();
  const r = await n.nestCount(await boxJob(style, params), { ...nestSettings(sheet), timeLimit: 3, jobName: "count" });
  return remember(countCache, key, { ups: Math.max(0, Math.round(Number(r.sets) || 0)), metrics: r.metrics });
}

/* ───────────── המחיר ───────────── */

/** התחשיב לכל כמות — למייל לבעלים: הגיליון שנבחר, יחידות במבלט, ריצה, עלות, מחיר, ושורות העלות לפי תחנה */
export type PricingDetail = { qty: number; sheet: Sheet; sheetName: string; ups: number; runs: number; sheets: number; sheetCost: number; ton: number; sheetsPerPallet: number; cost: number; unitCost: number; unit: number; total: number; lines: { id: string; label: string; grade: string; amount: number }[] };

export type PackPrice = {
  rows: AgentRow[];
  /** הגיליון לכל כמות */
  plan: { qty: number; sheet: string; ups: number; runs: number }[];
  detail: PricingDetail[];
  /** ההצעה: הגיליון של הכמות הראשונה, כל הכמויות, ומחירי המכירה — נשמרת כמו שהיא */
  input: QuoteInput;
  sale: number[];
  params: Record<string, unknown>;
  svg: string;
  /** מידות הפריסה (מ״מ) */
  blank: string;
  missing: string[];
};

/** ההודעות כשאי אפשר לתמחר — בשפת הדף */
export type PackErrors = { noBox: string; noDie: (why: string) => string; noFit: string; noPrice: string };
export const PACK_ERRORS_HE: PackErrors = {
  noBox: "לא נבחרה קופסה",
  noDie: (why) => `לא נבנה קו סכין: ${why}`,
  noFit: "הקופסה לא נכנסת באף גיליון — בודקים את המידות",
  noPrice: "חסר נתון במחירון לחישוב — פנו למפעל",
};

export type PriceBoxOptions = {
  spec: AgentSpec;
  book: QuoteRuleView;
  /** הגיליונות האפשריים (ס״מ) */
  sheets: readonly Sheet[];
  marginPct: number;
  /** מי תמחר — לסידור שנשמר עם ההצעה */
  by: string;
  /** שינוי של ההצעה לפני החישוב — מפעל ניסיון: רק התחנות שעל הרצפה, המכונה */
  shape?: (input: QuoteInput, sheet: Sheet) => QuoteInput;
  /** false — המבלט כבר קיים; ברירת מחדל — חדש */
  newDie?: boolean;
  errors?: PackErrors;
};

/**
 * המחיר לכל כמות, כל כמות על הגיליון שלה (הכלל: הזול ליחידה מבין הגיליונות עם לפחות 1000 גיליונות בריצה).
 * (1) הגיליונות שהיחידה נכנסת בהם; (2) ספירה מהירה של המנוע (GOLD-NEST 1.9.1, כשנייה לגיליון) על כל אחד — כך גם גיליון
 * שהמלבן של היחידה מעריך בחסר (קופסה שהחלקים שלה נכנסים זה בזה — בעלים, 24.10: "בחירת הגיליון תתקן") נבדק; (3) הספירה היא
 * גבול תחתון, ולכן הגיליון שכל כמות בוחרת מקבל סידור מלא, וכך עד שהבחירה יציבה; (4) הבחירה הסופית, עם הסידור כסידור של
 * ההצעה (רמת השטאנץ ומבלט חדש לפי מטר סכין). המחיר = העלות + המרווח.
 */
export async function priceBox(o: PriceBoxOptions): Promise<PackPrice> {
  const say = o.errors ?? PACK_ERRORS_HE;
  const { spec, book } = o;
  if (!spec.style) throw new MesError(say.noBox);
  const n = await nest();
  const params = boxParams(spec);
  let job: { types: { bbox: { w: number; h: number }; area?: number }[] };
  try {
    job = (await boxJob(spec.style, params)) as never;
  } catch (e) {
    throw new MesError(say.noDie(e instanceof Error ? e.message : String(e)));
  }
  const tiers = spec.tiers.length ? spec.tiers : AGENT_TIERS;
  const drawn = (n.describeJob(job as never) as { types?: { svg?: string; w?: number; h?: number }[] }).types?.[0];
  const estimate = (sheet: Sheet) => {
    const each = job.types.map((t) => gridUps(t.bbox, sheet));
    return job.types.length === 1 ? each[0]! : Math.floor(Math.min(...each) / job.types.length);
  };
  const inputOf = (sheet: Sheet, ups: number, qtys: number[], nested?: Nested) => {
    let input = agentQuoteInput({ ...spec, tiers: qtys }, ups, sheet, book);
    if (nested) input = applyLayout(input, packLayout(sheet, nested, { by: o.by, style: spec.style, params }));
    // ההדבקה מהצילום (גם כשהסגנון לא במפה של applyLayout)
    input = { ...input, steps: { ...input.steps, glue: Boolean(spec.glue) }, glueType: spec.glue || input.glueType, picks: spec.glue ? { ...input.picks, glue: spec.glue } : input.picks };
    if (o.newDie === false) input = { ...input, newDie: false };
    return o.shape ? o.shape(input, sheet) : input;
  };
  const unitCost = (input: QuoteInput) => calcQuote({ ...input, sale: [] }, book, null).tiers[0]?.unitCost ?? 0;

  // (1) הגיליונות שהיחידה נכנסת בהם (סיבובים של 90° בלבד — מלבן שלא נכנס, גם הסידור לא)
  const fits = o.sheets.filter((sheet) => estimate(sheet) > 0);
  // (2) ספירה מהירה של המנוע על כל גיליון שנכנס (כשנייה לגיליון, חישוב מקדים אחד לקופסה) — כך גיליון שהמלבן מעריך בחסר
  // (חלקים שנכנסים זה בזה — בעלים, 24.10: "בחירת הגיליון תתקן") נבדק תמיד
  const known = new Map<Sheet, Nested & { full: boolean }>();
  for (const sheet of fits) {
    const got = await countBox(spec.style, params, sheet);
    if (got.ups > 0) known.set(sheet, { ...got, full: false });
  }
  // (3) הספירה היא גבול תחתון (בגיליון גדול יכולה לחסור יחידה): הגיליון שכל כמות בוחרת — סידור מלא; הבחירה זזה לגיליון
  // שלא סודר במלואו — גם הוא, עד 4 סבבים
  const optionsFor = (qty: number) => [...known].map(([sheet, k]) => ({ sheet, ups: k.ups, unitCost: unitCost(inputOf(sheet, k.ups, [qty], k)) }));
  for (let round = 0; round < 4; round++) {
    const want = new Set<Sheet>();
    for (const qty of tiers) {
      const best = pickSheet(optionsFor(qty), qty);
      if (best && !known.get(best.sheet)!.full) want.add(best.sheet);
    }
    if (!want.size) break;
    for (const sheet of want) {
      const full = await nestBox(spec.style, params, sheet);
      const count = known.get(sheet)!;
      known.set(sheet, full.ups >= count.ups ? { ...full, full: true } : { ...count, full: true });
    }
  }
  const nested = [...known].map(([sheet, k]) => ({ sheet, ups: k.ups, metrics: k.metrics }));
  if (!nested.length) throw new MesError(say.noFit);
  // (4) הבחירה הסופית לכל כמות, והמחיר
  const rows: AgentRow[] = [];
  const plan: PackPrice["plan"] = [];
  const detail: PricingDetail[] = [];
  const missing = new Set<string>();
  for (const qty of tiers) {
    const options = nested.map((x) => {
      const input = inputOf(x.sheet, x.ups, [qty], x);
      const calc = calcQuote({ ...input, sale: [] }, book, null);
      for (const m of calc.missing) missing.add(m);
      return { ...x, input, unitCost: calc.tiers[0]?.unitCost ?? 0, calc };
    });
    const best = pickSheet(options, qty);
    if (!best) throw new MesError(say.noPrice);
    const unit = salesFromMargin({ tiers: [{ unitCost: best.unitCost }] } as never, o.marginPct)[0] ?? 0;
    rows.push({ qty, unit, total: Math.round(unit * qty * 100) / 100 });
    plan.push({ qty, sheet: sheetName(best.sheet), ups: best.ups, runs: runSheets(qty, best.ups) });
    const tier = best.calc.tiers[0];
    detail.push({
      qty,
      sheet: best.sheet,
      sheetName: sheetName(best.sheet),
      ups: best.ups,
      runs: runSheets(qty, best.ups),
      sheets: tier?.sheets ?? 0,
      sheetCost: best.calc.sheetCost,
      ton: best.calc.ton,
      sheetsPerPallet: best.calc.sheetsPerPallet,
      cost: tier?.cost ?? 0,
      unitCost: best.unitCost,
      unit,
      total: Math.round(unit * qty * 100) / 100,
      lines: (tier?.lines ?? []).filter((l) => l.amount > 0).map((l) => ({ id: l.id, label: l.label, grade: l.grade, amount: l.amount })),
    });
  }
  if (rows.some((r) => !(r.unit > 0))) throw new MesError(say.noPrice);
  // ההצעה: הגיליון של הכמות הראשונה, כל הכמויות, ומחירי המכירה שהוצגו
  const first = nested.find((x) => sheetName(x.sheet) === plan[0]!.sheet)!;
  return {
    rows,
    plan,
    detail,
    input: inputOf(first.sheet, first.ups, tiers, first),
    sale: rows.map((r) => r.unit),
    params,
    svg: String(drawn?.svg ?? ""),
    blank: drawn?.w && drawn?.h ? `${Math.round(drawn.w)}×${Math.round(drawn.h)}` : "",
    missing: [...missing],
  };
}

/* ───────────── האטלס ───────────── */

/** סוג באטלס: השם, השם הקצר, המידות שמזינים (L / W / D עם ברירת מחדל), הצלמית — קו הסכין במידות ברירת המחדל — וההדבקה */
/** variants — הסכינים של הסוג בשמות (4 פינות: מודבקות / משולשי גוסט; BIO), לבחירה אחרי הסוג; null — סכין אחת */
export type AtlasStyle = { id: string; name: string; short: string; desc: string; params: { key: string; label: string; def: number | null }[]; svg: string; glue: string; variants: { title: string; options: { value: string; label: string }[]; def: string } | null };

/** כל הסוגים של המחולל (GOLD-NEST) לאטלס — בדף הסוכן ובמפעל הניסיון */
export async function atlasStyles(): Promise<AtlasStyle[]> {
  const n = await nest();
  const { styleShort, variantChoices } = await import("@/lib/mes/rules/die-layout");
  const list = n.styles() as { id: string; name: string; desc: string; template?: boolean; params: { key: string; label: string; def?: number | null; main?: boolean; type?: string }[] }[];
  return Promise.all(
    list.map(async (s) => ({
      id: s.id,
      name: s.name,
      short: styleShort(s),
      desc: s.desc,
      params: s.params.filter((p) => p.main && ["L", "W", "D"].includes(p.key)).map((p) => ({ key: p.key, label: p.label, def: typeof p.def === "number" ? p.def : null })),
      svg: await n.stylePreview(s.id),
      glue: agentGlue(s.id),
      variants: (() => {
        const p = s.params.find((x) => x.key === "variant");
        const v = p ? variantChoices(p) : null;
        // בלי ברירת מחדל (BIO — "הקרובה למידות") — הראשונה
        return v ? { ...v, def: p?.def != null ? String(p.def) : "" } : null;
      })(),
    })),
  );
}
