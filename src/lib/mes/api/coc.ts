/**
 * C.O.C — תעודת התאמה ומפרט מוצר משורה בתעודת משלוח (בעלים 25.10.2026, docs/coc.md).
 *
 * • cocDraft: הנתונים מהשורה, מההזמנה, מהמבלט, מהניתוב, מהאריזה של התעודה ומה שכבר אושר (coc_facts); מה עוד חסר
 *   (asks); המהדורות שהונפקו. הפורמט המפושט (בעלים 26.10): חומר גלם כללי, אריזה ומשקל כולל.
 * • saveCocFacts: מה שהמשתמש ענה / אישר נשמר במקומו — לפריט (יצרן, ספק גלי, משקל יחידה, הערת אריזה), למפרט של יצרן
 *   + חומר + גרם, ל־FSC של יצרן, ולאריזה של המשלוח (תעודה + פקע). ה־C.O.C הבא של אותו פריט / ספק לא שואל שוב.
 * • readCocDocument: מסמך שהועלה (מפרט / תעודת ספק / רשומת FSC / שרטוט) → הצעה לאישור (coc-read.server.ts).
 * • issueCoc: הנפקה — החותם הוא מי שמנפיק (שם, תפקיד, שעה, החתימה מכרטיס העובד) + חותמת המפעל; נשמר כפי שהודפס,
 *   מהדורה +1. issuedCoc: מהדורה שנשמרה, להדפסה חוזרת כמו שהייתה.
 * • setMemberSignature / setPlantStamp: תמונת החתימה בכרטיס העובד, וחותמת המפעל (בעלים).
 *
 * לא עושה: לא מצייר (components/coc-sheet.tsx) ולא מחליט מה מוצג (rules/coc.ts).
 */
import { createServerFn } from "@tanstack/react-start";
import { authMiddleware } from "@/lib/auth/middleware";
import { getSql, type Sql } from "@/lib/db";
import { parseSpec, type OrderSpec } from "@/lib/mes/catalog";
import { fluteOf, readQuoteInput, type QuoteInput } from "@/lib/mes/quote";
import { safeSvg } from "@/lib/mes/rules/quote-doc";
import { styleShort } from "@/lib/mes/rules/die-layout";
import { bareDot, dotKey } from "@/lib/mes/rules/dies";
import { docLabel } from "@/lib/mes/rules/delivery-status";
import { israelYmd } from "@/lib/mes/rules/dates";
import {
  blankFromDieSvg,
  cocAsks,
  COC_ROLES,
  dieMaker,
  emptyCoc,
  makerKey,
  signerRole,
  type CocAsk,
  type CocData,
  type CocPackFacts,
  type CocFactsPatch,
  type CocFsc,
  type CocFscFacts,
  type CocItemFacts,
  type CocLayer,
  type CocProp,
  type CocRead,
  type CocSpecFacts,
} from "@/lib/mes/rules/coc";
import { MesError, obj, requireMember, requireRole, settle, str } from "./core";
import type { Member, Result } from "./core";

export type { CocItemFacts, CocSpecFacts, CocFscFacts, CocRead };

export type CocIssuedRow = { id: string; edition: number; at: string; by: string };

export type CocDraftView = {
  data: CocData;
  asks: CocAsk[];
  issued: CocIssuedRow[];
  /** ספקים מרשימת הספקים והלקוחות (תפקיד ספק) — לבחירת יצרן */
  suppliers: string[];
  item: CocItemFacts;
  hasLiner: boolean;
  /** החומר והגרם שלפיהם נשמר המפרט */
  material: string;
  gsm: string;
  /** מי שמנפיק עכשיו — אם מותר לו */
  canIssue: boolean;
};

/** מספר עשרוני חיובי (משקל גיליון 0.1963); לא תקין — 0 */
function dec(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(",", ".")) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.round(n * 10_000) / 10_000 : 0;
}

/** תמונה כ־data URL (חתימה, חותמת, שרטוט). אחר — "" */
function imageUrl(v: unknown, max: number): string {
  const s = typeof v === "string" ? v.trim() : "";
  if (!s) return "";
  if (!/^data:image\/(png|jpe?g|webp);base64,[A-Za-z0-9+/=]+$/.test(s)) throw new MesError("התמונה צריכה להיות PNG, JPG או WEBP");
  if (s.length > max) throw new MesError(`התמונה גדולה מדי (עד ${Math.round((max * 0.75) / 1000)}KB)`);
  return s;
}

function readItemFacts(raw: unknown): CocItemFacts {
  const o = obj(raw);
  const t = (k: string, max = 200) => str(o[k], max);
  return {
    boardMaker: t("boardMaker"),
    boardMakerNote: t("boardMakerNote", 80),
    linerMaker: t("linerMaker"),
    linerMakerNote: t("linerMakerNote", 80),
    linerMaterial: t("linerMaterial"),
    linerCode: t("linerCode", 40),
    linerSheetW: dec(o.linerSheetW),
    linerSheetL: dec(o.linerSheetL),
    linerSheetKg: dec(o.linerSheetKg),
    linerGlue: t("linerGlue", 60),
    linerRef: t("linerRef"),
    linerRefNote: t("linerRefNote"),
    unitWeightG: dec(o.unitWeightG),
    drawing: typeof o.drawing === "string" && o.drawing.startsWith("data:image/") ? o.drawing.slice(0, 2_100_000) : "",
    packNote: t("packNote", 240),
  };
}

function readPackFacts(raw: unknown): CocPackFacts {
  const o = obj(raw);
  const whole = (v: unknown) => Math.round(dec(v));
  return { perCarton: whole(o.perCarton), cartons: whole(o.cartons), pallets: whole(o.pallets), grossKg: Math.round(dec(o.grossKg) * 10) / 10 };
}

function readProps(raw: unknown): CocProp[] {
  return (Array.isArray(raw) ? raw : [])
    .map((p) => obj(p))
    .map((p) => ({ label: str(p.label, 60), value: str(p.value, 40), unit: str(p.unit, 16), method: str(p.method, 60) }))
    .filter((p) => p.label && p.value)
    .slice(0, 12);
}

function readFscRows(raw: unknown): CocFsc[] {
  return (Array.isArray(raw) ? raw : [])
    .map((f) => obj(f))
    .map((f) => ({ org: str(f.org, 200), licence: str(f.licence, 20), cert: str(f.cert, 40), standard: str(f.standard, 60), validUntil: /^\d{4}-\d{2}-\d{2}$/.test(str(f.validUntil, 10)) ? str(f.validUntil, 10) : "" }))
    .filter((f) => /^FSC-C\d+$/.test(f.licence))
    .slice(0, 6);
}

const gsmOf = (spec: OrderSpec) => /\d{2,4}/.exec(spec.gsm)?.[0] ?? "";
const specKey = (maker: string, material: string, gsm: string) => `${makerKey(maker)}|${makerKey(material)}|${gsm}`;

/** סוג ההצמדה מהמאפיינים ("ח\"צ חום") או מהמפרט. "" / "לא" — אין גלי */
function mountOf(traits: Record<string, Record<string, unknown>>, spec: OrderSpec): string {
  const t = String(traits.mount?.type ?? "").trim() || spec.mount.trim();
  return !t || t === "לא" ? "" : t;
}

/** חומר הגלי בכלליות: "ח\"צ חום" → "קרטון גלי חום" (+ "(ח״צ)" בפירוט); קרטון דחוס / לוח — כמו שהם */
function linerName(mount: string): { material: string; detail: string } {
  const m = mount.replace(/"/g, "״");
  if (m === "כן") return { material: "קרטון גלי", detail: "(ח״צ)" };
  if (/^ח״צ/.test(m)) return { material: `קרטון גלי${/לבן/.test(m) ? " לבן" : /חום/.test(m) ? " חום" : ""}`, detail: "(ח״צ)" };
  return { material: m, detail: "" };
}

/** שלבי הייצור במילים, לפי הניתוב (קדם דפוס, נייר, אריזה, משלוח וקבלה לא נכתבים) */
const PROCESS_WORDS: Record<string, string> = { print: "הדפסה", foil: "פויל", uv: "UV", lam: "למינציה", mount: "הצמדה", die: "חיתוך בשטאנץ", windows: "חלון", glue: "הדבקה", cut: "חיתוך" };

type CocContext = {
  docId: string;
  docNo: string;
  customer: string;
  jobNo: string;
  itemCode: string;
  description: string;
  qty: number;
  po: string;
  perSheet: number;
  spec: OrderSpec;
  traits: Record<string, Record<string, unknown>>;
  customerCode: string;
  itemDot: string;
  die: { arrived: string; knife: string } | null;
  input: QuoteInput | null;
  item: CocItemFacts;
  spec_: CocSpecFacts | null;
  fsc: CocFscFacts | null;
  /** שלבי הניתוב של הפקע, לפי הסדר */
  route: string[];
  /** האריזה: מה שנשמר למשלוח, אחרת מהתעודה (תעודה של שורה אחת) / תוויות המיכל / משקל הקרטון של הפריט */
  pack: CocPackFacts;
  labels: boolean;
  lastEdition: number;
  issued: CocIssuedRow[];
};

async function loadContext(sql: Sql, plantId: string, deliveryId: string, jobNo: string): Promise<CocContext> {
  const rows = await sql<{
    doc_id: string;
    doc_no: string;
    customer: string;
    job_no: string;
    item_code: string;
    description: string;
    qty: number;
    order_no: string;
    order_id: string;
    spec: string;
    center_traits: string | null;
    per_sheet: number;
    lines: number;
    pallets: number;
    cartons: number;
    per_carton: number;
    weight_kg: number | string;
  }>`
    select d.id as doc_id, d.doc_no, d.customer, l.job_no, l.item_code, l.description, l.qty, l.order_no, l.order_id,
           o.spec, o.center_traits, o.per_sheet, d.pallets, d.cartons, d.per_carton, d.weight_kg,
           (select count(*)::int from delivery_lines x where x.delivery_id = d.id) as lines
    from deliveries d
    join delivery_lines l on l.delivery_id = d.id
    join orders o on o.id = l.order_id
    where d.id = ${deliveryId} and d.plant_id = ${plantId} and (${jobNo} = '' or l.job_no = ${jobNo})
    order by l.job_no
    limit 1
  `;
  const r = rows[0];
  if (!r) throw new MesError("השורה לא נמצאה בתעודת המשלוח");
  const spec = parseSpec(r.spec);
  let traits: Record<string, Record<string, unknown>> = {};
  try {
    traits = JSON.parse(r.center_traits || "{}") as Record<string, Record<string, unknown>>;
  } catch {
    traits = {};
  }
  const items = await sql<{ customer_code: string; dot: string }>`
    select customer_code, dot from items where plant_id = ${plantId} and item_code = ${r.item_code} limit 1
  `;
  const dot = String(traits.die?.dot ?? "").trim() || spec.dieTool.trim() || items[0]?.dot || "";
  const dies = dot
    ? await sql<{ arrived_on: string | null; knife: string }>`
        select arrived_on::text as arrived_on, knife from dies where plant_id = ${plantId} and dot_key = ${dotKey(dot)} limit 1
      `
    : [];
  // הסידור: ההצעה שנפתחה ממנה ההזמנה, אחרת ההצעה האחרונה של אותו מק״ט שיש בה סידור
  const quotes = await sql<{ payload: string }>`
    select payload from quotes
    where plant_id = ${plantId} and (order_id = ${r.order_id} or (${r.item_code} <> '' and item_code = ${r.item_code} and payload like '%"layout":{%'))
    order by (order_id = ${r.order_id}) desc, created_at desc
    limit 1
  `;
  let input: QuoteInput | null = null;
  try {
    input = quotes[0] ? readQuoteInput(JSON.parse(quotes[0].payload)) : null;
  } catch {
    input = null;
  }
  const facts = await sql<{ kind: string; key: string; data: unknown }>`
    select kind, key, data from coc_facts where plant_id = ${plantId} and kind = 'item' and key = ${makerKey(r.item_code)}
  `;
  const item = readItemFacts(typeof facts[0]?.data === "string" ? JSON.parse(facts[0].data as string) : facts[0]?.data);
  if (!item.boardMaker && spec.supplier.trim()) item.boardMaker = spec.supplier.trim();
  const material = spec.material.trim();
  const gsm = gsmOf(spec);
  const more = item.boardMaker
    ? await sql<{ kind: string; data: unknown }>`
        select kind, data from coc_facts where plant_id = ${plantId}
          and ((kind = 'spec' and key = ${specKey(item.boardMaker, material, gsm)}) or (kind = 'fsc' and key = ${makerKey(item.boardMaker)}))
      `
    : [];
  const json = (v: unknown) => obj(typeof v === "string" ? JSON.parse(v) : v);
  const specRow = more.find((m) => m.kind === "spec");
  const fscRow = more.find((m) => m.kind === "fsc");
  const specFacts = specRow
    ? (() => {
        const o = json(specRow.data);
        return { grade: str(o.grade, 200), revision: str(o.revision, 40), makerNote: str(o.makerNote, 80), props: readProps(o.props) };
      })()
    : null;
  const fscFacts = fscRow
    ? (() => {
        const o = json(fscRow.data);
        return { rows: readFscRows(o.rows), checkedOn: str(o.checkedOn, 10), address: str(o.address, 300) };
      })()
    : null;
  // הניתוב ותוויות המיכל של הפקע (הפקע הראשית של ההזמנה)
  const route = await sql<{ center_id: string }>`
    select s.center_id from route_steps s join work_orders w on w.id = s.work_order_id
    where w.order_id = ${r.order_id} and w.plant_id = ${plantId} order by w.created_at, s.seq
  `;
  const boxes = await sql<{ n: number; per: number | null }>`
    select count(*)::int as n, (array_agg(b.units_per_box order by b.created_at desc))[1] as per
    from box_labels b join work_orders w on w.id = b.work_order_id where w.order_id = ${r.order_id} and not b.extra
  `;
  const savedPack = await sql<{ data: unknown }>`
    select data from coc_facts where plant_id = ${plantId} and kind = 'pack' and key = ${`${r.doc_id}|${r.job_no}`}
  `;
  const cartonKg = await sql<{ carton_kg: number | string }>`select carton_kg from pack_weights where plant_id = ${plantId} and item_code = ${r.item_code}`;
  const qty = Number(r.qty) || 0;
  // תעודה של שורה אחת: האריזה שנרשמה בתעודה היא של השורה הזו
  const one = Number(r.lines) === 1;
  const perCarton = (one ? Number(r.per_carton) : 0) || Number(boxes[0]?.per ?? 0) || Number(String(traits.pack?.perCarton ?? traits.glue?.perCarton ?? "").replace(/[^\d]/g, "")) || 0;
  const cartons = (one ? Number(r.cartons) : 0) || (perCarton > 0 && qty > 0 ? Math.ceil(qty / perCarton) : 0);
  const kg = Number(cartonKg[0]?.carton_kg ?? 0);
  const guess: CocPackFacts = {
    perCarton,
    cartons,
    pallets: one ? Number(r.pallets) || 0 : 0,
    grossKg: (one ? Number(r.weight_kg) : 0) || (cartons > 0 && kg > 0 ? Math.round(cartons * kg * 10) / 10 : 0),
  };
  const pack = savedPack[0] ? readPackFacts(json(savedPack[0].data)) : guess;
  const issued = await sql<{ id: string; edition: number; issued_at: string; issued_by_name: string }>`
    select id, edition, issued_at::text as issued_at, issued_by_name from coc_issued
    where plant_id = ${plantId} and delivery_id = ${r.doc_id} and job_no = ${r.job_no}
    order by edition desc
  `;
  return {
    docId: r.doc_id,
    docNo: r.doc_no,
    customer: r.customer,
    jobNo: r.job_no,
    itemCode: r.item_code,
    description: r.description,
    qty: Number(r.qty) || 0,
    po: r.order_no || spec.poRef,
    perSheet: Number(r.per_sheet) || 0,
    spec,
    traits,
    customerCode: items[0]?.customer_code ?? "",
    itemDot: dot,
    die: dies[0] ? { arrived: dies[0].arrived_on ?? "", knife: dies[0].knife ?? "" } : null,
    input,
    item,
    spec_: specFacts,
    fsc: fscFacts,
    route: [...new Set(route.map((x) => x.center_id))],
    pack,
    labels: Number(boxes[0]?.n ?? 0) > 0,
    lastEdition: Number(issued[0]?.edition ?? 0),
    issued: issued.map((i) => ({ id: i.id, edition: Number(i.edition), at: i.issued_at, by: i.issued_by_name })),
  };
}

/** "DOT167203" — מספר של עומן לייזר צמוד ל־DOT, כמו בשרטוט; מבלט שמתחיל באות — כמו שהוא */
function dieNo(dot: string): string {
  const bare = bareDot(dot);
  if (!bare) return "";
  return /^[A-Za-z]/.test(bare) ? bare : `DOT${bare}`;
}

const posNum = (v: unknown) => {
  const n = Number(String(v ?? "").replace(/[^\d.]/g, ""));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/** הנתונים של ה־C.O.C מההקשר. signer — מי שמנפיק (בתצוגה — מי שפתח) */
export function buildCoc(c: CocContext, who: { name: string; roles: readonly string[]; signature: string } | null, stamp: string, today: string): { data: CocData; asks: CocAsk[]; hasLiner: boolean } {
  const d = emptyCoc();
  const layout = c.input?.layout ?? null;
  const gen = layout && (layout.from === "generator" || layout.from === "photo") ? (layout.settings.genParams as Record<string, unknown>) : {};
  d.date = today;
  d.edition = c.lastEdition + 1;
  d.customer = c.customer;
  d.itemCode = c.itemCode;
  d.customerCode = c.customerCode && c.customerCode !== c.itemCode ? c.customerCode : "";
  d.description = c.description;
  d.die = { no: dieNo(c.itemDot), maker: dieMaker(c.itemDot), date: c.die?.arrived ?? "" };
  d.po = c.po;
  d.job = c.jobNo;
  d.qty = c.qty;
  d.docNo = docLabel(c.docNo);
  const svg = safeSvg(layout?.files.die);
  const blank = blankFromDieSvg(svg);
  const m = layout?.metrics;
  d.product = {
    type: c.spec.productKind.trim() || (layout?.settings.genStyle ? styleShort({ id: layout.settings.genStyle }) : ""),
    typeNote: "",
    l: posNum(c.spec.lengthMm) || posNum(gen.L),
    w: posNum(c.spec.widthMm) || posNum(gen.W),
    h: posNum(c.spec.heightMm) || posNum(gen.D),
    blankW: blank.w,
    blankH: blank.h,
    ups: c.perSheet > 1 ? c.perSheet : layout?.ups ?? 0,
    sheetW: posNum(c.spec.sheetW) || m?.sheetW || 0,
    sheetH: posNum(c.spec.sheetL) || m?.sheetH || 0,
    cutM: m?.cutM ?? 0,
    creaseM: m?.creaseM ?? 0,
    rule: /^\d+(?:\.\d+)?\s*pt$/i.test(c.die?.knife.trim() ?? "") ? c.die!.knife.trim() : "",
    unitWeightG: c.item.unitWeightG,
    unitWeightNote: c.item.unitWeightG > 0 && (c.route.includes("glue") || (c.traits.glue?.glue && c.traits.glue.glue !== "לא")) ? "ליחידה מודבקת" : "ליחידה",
    svg,
    drawing: svg ? "" : c.item.drawing,
  };
  // חומר הגלם בכלליות (בעלים 26.10): הקרטון המודפס (חומר + גרם מההזמנה) והגלי המוצמד כשיש הצמדה, עם היצרן / הספק
  const gsm = gsmOf(c.spec);
  const layers: CocLayer[] = [];
  if (c.spec.material.trim() || gsm) {
    layers.push({ kind: "printed", material: c.spec.material.trim(), detail: gsm ? `${gsm} גר׳/מ״ר` : "", maker: c.item.boardMaker, makerNote: c.spec_?.makerNote || c.item.boardMakerNote, ref: "", refNote: "" });
  }
  const mount = mountOf(c.traits, c.spec);
  // הגל: מההצעה, אחרת ממה שנקרא מתעודת ספק הגלי ("ח״צ חום, גל E")
  const flute = mount ? (c.input?.steps.mount ? fluteOf(c.input) : "") || (/גל\s*([EB])(?![A-Za-z])/i.exec(c.item.linerMaterial)?.[1]?.toUpperCase() ?? "") : "";
  if (mount) {
    const liner = linerName(mount);
    layers.push({ kind: "liner", material: [liner.material, flute ? `גל ${flute}` : ""].filter(Boolean).join(", "), detail: liner.detail, maker: c.item.linerMaker, makerNote: c.item.linerMakerNote, ref: "", refNote: "" });
  }
  d.layers = layers;
  d.process = c.route
    .filter((id) => PROCESS_WORDS[id])
    .map((id) => (id === "die" && d.die.no ? `חיתוך בשטאנץ לפי ${d.die.no}` : id === "mount" && /^ח["״]צ|^כן$/.test(mount) ? "הצמדה לגל" : PROCESS_WORDS[id]!));
  const glued = c.route.includes("glue") || Boolean(c.traits.glue?.glue && c.traits.glue.glue !== "לא");
  d.pack = { ...c.pack, labels: c.labels, glued, note: c.item.packNote };
  d.fsc = c.fsc?.rows ?? [];
  d.fscCheckedOn = c.fsc?.checkedOn ?? "";
  d.fscAddress = c.fsc?.address ?? "";
  d.fscOwner = c.item.boardMaker;
  d.signer = who ? { name: who.name, role: signerRole(who.roles), at: "" } : null;
  d.signature = who?.signature ?? "";
  d.stamp = stamp;
  const asks = cocAsks({
    boardMaker: c.item.boardMaker,
    hasLiner: Boolean(mount),
    linerMaker: c.item.linerMaker,
    fsc: d.fsc.length,
    unitWeightG: c.item.unitWeightG,
    grossKg: d.pack.grossKg,
  }).filter((a) => !(a.key === "boardMaker" && !layers.some((l) => l.kind === "printed")));
  return { data: d, asks, hasLiner: Boolean(mount) };
}

async function signerOf(sql: Sql, member: Member): Promise<{ name: string; roles: readonly string[]; signature: string }> {
  const rows = await sql<{ signature_image: string }>`select signature_image from members where user_id = ${member.userId} and plant_id = ${member.plantId}`;
  return { name: member.displayName, roles: member.roles, signature: rows[0]?.signature_image ?? "" };
}

async function stampOf(sql: Sql, plantId: string): Promise<string> {
  const rows = await sql<{ stamp_image: string }>`select stamp_image from plants where id = ${plantId}`;
  return rows[0]?.stamp_image ?? "";
}

const canIssue = (member: Member) => member.role === "manager" && COC_ROLES.some((r) => member.roles.includes(r));

function lineInput(input: unknown) {
  const o = obj(input);
  return { deliveryId: str(o.deliveryId, 80), jobNo: str(o.jobNo, 40) };
}

export async function cocDraftCore(member: Member, deliveryId: string, jobNo: string): Promise<CocDraftView> {
  const sql = await getSql();
  const c = await loadContext(sql, member.plantId, deliveryId, jobNo);
  const suppliers = await sql<{ name: string }>`
    select name from partners where plant_id = ${member.plantId} and role in ('supplier', 'both') and active order by name
  `;
  const built = buildCoc(c, await signerOf(sql, member), await stampOf(sql, member.plantId), israelYmd());
  return {
    ...built,
    issued: c.issued,
    suppliers: suppliers.map((s) => s.name),
    item: c.item,
    material: c.spec.material.trim(),
    gsm: gsmOf(c.spec),
    canIssue: canIssue(member),
  };
}

export const cocDraft = createServerFn({ method: "GET" })
  .validator(lineInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<CocDraftView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin", "production");
      return cocDraftCore(member, data.deliveryId, data.jobNo);
    });
  });

export type CocFactsInput = CocFactsPatch & { deliveryId: string; jobNo: string };

export async function saveCocFactsCore(member: Member, input: CocFactsInput): Promise<CocDraftView> {
  const sql = await getSql();
  const c = await loadContext(sql, member.plantId, input.deliveryId, input.jobNo);
  const put = async (kind: "spec" | "fsc" | "item" | "pack", key: string, value: unknown) => {
    const json = JSON.stringify(value);
    await sql`
      insert into coc_facts (plant_id, kind, key, data, saved_by, saved_at)
      values (${member.plantId}, ${kind}, ${key}, ${json}::jsonb, ${member.displayName}, now())
      on conflict (plant_id, kind, key) do update set data = ${json}::jsonb, saved_by = ${member.displayName}, saved_at = now()
    `;
  };
  let item = c.item;
  if (input.item) {
    const drawing = input.item.drawing === undefined ? item.drawing : imageUrl(input.item.drawing, 2_100_000);
    item = readItemFacts({ ...item, ...input.item, drawing });
    await put("item", makerKey(c.itemCode), item);
  }
  const maker = item.boardMaker;
  if ((input.spec || input.fsc) && !maker) throw new MesError("קודם בוחרים מי יצרן הקרטון");
  if (input.spec) {
    const props = readProps(input.spec.props);
    if (!props.length) throw new MesError("אין במפרט שורות לשמירה");
    await put("spec", specKey(maker, c.spec.material.trim(), gsmOf(c.spec)), { grade: str(input.spec.grade, 200), revision: str(input.spec.revision, 40), makerNote: str(input.spec.makerNote, 80), props });
  }
  if (input.fsc) {
    const rows = readFscRows(input.fsc.rows);
    if (!rows.length) throw new MesError("אין רישיון FSC לשמירה (FSC-C…)");
    await put("fsc", makerKey(maker), { rows, checkedOn: /^\d{4}-\d{2}-\d{2}$/.test(str(input.fsc.checkedOn, 10)) ? str(input.fsc.checkedOn, 10) : israelYmd(), address: str(input.fsc.address, 300) });
  }
  if (input.pack) {
    const pack = readPackFacts(input.pack);
    if (!(pack.grossKg > 0)) throw new MesError("חסר המשקל הכולל (ק״ג)");
    await put("pack", `${c.docId}|${c.jobNo}`, pack);
  }
  return cocDraftCore(member, input.deliveryId, input.jobNo);
}

export const saveCocFacts = createServerFn({ method: "POST" })
  .validator((input: unknown): CocFactsInput => {
    const o = obj(input);
    const it = o.item === undefined ? undefined : obj(o.item);
    return {
      ...lineInput(o),
      item: it as Partial<CocItemFacts> | undefined,
      spec: o.spec === undefined ? undefined : (obj(o.spec) as CocSpecFacts),
      fsc: o.fsc === undefined ? undefined : (obj(o.fsc) as CocFscFacts),
      pack: o.pack === undefined ? undefined : readPackFacts(o.pack),
    };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<CocDraftView>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin", "production");
      return saveCocFactsCore(member, data);
    });
  });

export const readCocDocument = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { ...lineInput(o), name: str(o.name, 180), mime: str(o.mime, 80), data: str(o.data, 6_000_001), want: o.want === "drawing" ? ("drawing" as const) : ("doc" as const) };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<CocRead>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin", "production");
      if (!data.data) throw new MesError("לא הועלה קובץ");
      if (data.data.length > 6_000_000) throw new MesError("הקובץ גדול מדי. עד כ־4.5MB");
      const sql = await getSql();
      const c = await loadContext(sql, member.plantId, data.deliveryId, data.jobNo);
      const { readCocFile } = await import("@/lib/mes/coc-read.server");
      try {
        return await readCocFile({ bytes: Buffer.from(data.data, "base64"), mime: data.mime, name: data.name }, { want: data.want, gsm: gsmOf(c.spec) });
      } catch (e) {
        throw new MesError(e instanceof Error ? e.message : "לא הצלחתי לקרוא את המסמך");
      }
    }, "לא הצלחתי לקרוא את המסמך");
  });

export async function issueCocCore(member: Member, deliveryId: string, jobNo: string): Promise<{ id: string; data: CocData }> {
  if (!canIssue(member)) throw new MesError("הנפקת C.O.C שמורה למנהל אדמיניסטרטיבי, מנהל ייצור או בעלים");
  const sql = await getSql();
  const c = await loadContext(sql, member.plantId, deliveryId, jobNo);
  const at = (await sql<{ now: string }>`select now()::text as now`)[0]!.now;
  const { data } = buildCoc(c, await signerOf(sql, member), await stampOf(sql, member.plantId), israelYmd());
  data.signer = { ...data.signer!, at };
  const id = crypto.randomUUID();
  // מהדורה = הבאה אחרי האחרונה; שתי הנפקות באותו רגע — השנייה נכשלת על unique ולא דורסת
  await sql`
    insert into coc_issued (id, plant_id, delivery_id, job_no, item_code, edition, issued_by, issued_by_name, issued_at, data)
    values (${id}, ${member.plantId}, ${c.docId}, ${c.jobNo}, ${c.itemCode}, ${data.edition}, ${member.userId}, ${member.displayName}, ${at}, ${JSON.stringify(data)}::jsonb)
  `;
  return { id, data };
}

export const issueCoc = createServerFn({ method: "POST" })
  .validator(lineInput)
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<{ id: string; data: CocData }>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin", "production");
      return issueCocCore(member, data.deliveryId, data.jobNo);
    });
  });

export const issuedCoc = createServerFn({ method: "GET" })
  .validator((input: unknown) => str(input, 80))
  .middleware([authMiddleware])
  .handler(async ({ data: id, context }): Promise<Result<CocData>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin", "production");
      const sql = await getSql();
      const rows = await sql<{ data: unknown }>`select data from coc_issued where id = ${id} and plant_id = ${member.plantId}`;
      if (!rows[0]) throw new MesError("המהדורה לא נמצאה");
      return { ...emptyCoc(), ...obj(typeof rows[0].data === "string" ? JSON.parse(rows[0].data) : rows[0].data) } as CocData;
    });
  });

/** תמונת החתימה בכרטיס העובד. מנהל אדמיניסטרטיבי / בעלים לכל עובד; כל מנהל — לעצמו. "" — מוחק */
export const setMemberSignature = createServerFn({ method: "POST" })
  .validator((input: unknown) => {
    const o = obj(input);
    return { userId: str(o.userId, 80), image: typeof o.image === "string" ? o.image : "" };
  })
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      if (data.userId !== member.userId) requireRole(member, "admin");
      const image = imageUrl(data.image, 400_000);
      const sql = await getSql();
      const rows = await sql<{ user_id: string }>`
        update members set signature_image = ${image} where user_id = ${data.userId} and plant_id = ${member.plantId} returning user_id
      `;
      if (!rows[0]) throw new MesError("העובד לא נמצא במפעל");
      return true;
    });
  });

/** חותמת המפעל — תמונה אחת, הבעלים בלבד. "" — מוחק */
export const setPlantStamp = createServerFn({ method: "POST" })
  .validator((input: unknown) => (typeof input === "string" ? input : ""))
  .middleware([authMiddleware])
  .handler(async ({ data, context }): Promise<Result<boolean>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "owner");
      const image = imageUrl(data, 600_000);
      const sql = await getSql();
      await sql`update plants set stamp_image = ${image} where id = ${member.plantId}`;
      return true;
    });
  });

export const plantStamp = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .handler(async ({ context }): Promise<Result<string>> => {
    return settle(async () => {
      const member = await requireMember(context.userId);
      requireRole(member, "admin");
      return stampOf(await getSql(), member.plantId);
    });
  });
