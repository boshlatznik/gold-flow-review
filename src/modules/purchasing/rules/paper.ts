/**
 * נייר במחסן ובהזמנה מתוך הפקע (הבעלים 30.11.2026: "קליטת נייר, הזמנה אוטומטית של חומרים מתוך הג'וב עצמו") — כללים טהורים.
 *
 * • מפתח נייר: סוג · משקל (גרם) · גודל הגיליון במ״מ, הקצר קודם (72/102 = 102/72 = 720×1020 — אותו גיליון פיזי במחסן).
 * • ק״ג / טון ↔ גיליונות: משקל גיליון = רוחב(מ') × אורך(מ') × גרם / 1000 ק״ג.
 * • הצורך של הפקעות מול המלאי ומול מה שכבר הוזמן: לפי תאריך האספקה, הקרובה קודם. מה שלא מכוסה — לטיוטה, לפי ספק וסוג נייר.
 * • קליטה: מול שורת הזמנה (כמות, גודל, משקל, סוג) — פער הוא אזהרה שעוברת למנהל, אף פעם לא עוצר. קבלה חלקית משאירה את השורה פתוחה.
 */

export type PaperSpec = { material: string; gsm: number; w: number; l: number };
export type PaperUnit = "sheets" | "kg" | "ton";

const clean = (v: unknown) => String(v ?? "").trim().replace(/\s+/g, " ");

/** "72/102", "72x102", "720*1020", "70 על 100" → מ״מ (מספר עד 300 נקרא כס״מ). הקצר קודם */
export function parseSheetSize(raw: unknown): { w: number; l: number } | null {
  const nums = clean(raw)
    .replace(/,/g, ".")
    .match(/\d+(?:\.\d+)?/g);
  if (!nums || nums.length < 2) return null;
  const mm = nums.slice(0, 2).map((x) => {
    const n = Number(x);
    return n <= 300 ? Math.round(n * 10) : Math.round(n);
  });
  if (mm.some((n) => !(n > 0))) return null;
  const [a, b] = mm as [number, number];
  return { w: Math.min(a, b), l: Math.max(a, b) };
}

/** מפרט שלם: סוג (יכול להיות ריק), משקל וגודל חיוביים */
export function paperSpec(material: unknown, gsm: unknown, w: unknown, l: unknown): PaperSpec | null {
  const g = Number(String(gsm ?? "").replace(/[^\d.]/g, ""));
  const a = Number(w);
  const b = Number(l);
  if (!(g > 0) || !(a > 0) || !(b > 0)) return null;
  return { material: clean(material), gsm: g, w: Math.min(a, b), l: Math.max(a, b) };
}

export function paperKey(s: PaperSpec): string {
  return `${clean(s.material).toLowerCase()}|${s.gsm}|${Math.min(s.w, s.l)}x${Math.max(s.w, s.l)}`;
}

/** "דופלקס גב לבן 350 גר׳ 70×100" — שם השורה בטיוטה */
export function paperName(s: PaperSpec): string {
  const cm = (n: number) => (n % 10 === 0 ? String(n / 10) : (n / 10).toFixed(1));
  return [s.material, `${s.gsm} גר׳`, `${cm(s.w)}×${cm(s.l)}`].filter(Boolean).join(" ");
}

/** משקל גיליון אחד בק״ג */
export function sheetKg(s: Pick<PaperSpec, "gsm" | "w" | "l">): number {
  return (s.w / 1000) * (s.l / 1000) * (s.gsm / 1000);
}

/** כמות ביחידה שלה → גיליונות (שלם, מעוגל לקרוב) */
export function toSheets(qty: number, unit: PaperUnit, s: Pick<PaperSpec, "gsm" | "w" | "l">): number {
  if (unit === "sheets") return Math.round(qty);
  const kg = unit === "ton" ? qty * 1000 : qty;
  const one = sheetKg(s);
  return one > 0 ? Math.round(kg / one) : 0;
}

/** גיליונות → היחידה של שורת ההזמנה (לקבלה בחשבשבת). ק״ג/טון עד 3 ספרות אחרי הנקודה */
export function fromSheets(sheets: number, unit: PaperUnit, s: Pick<PaperSpec, "gsm" | "w" | "l">): number {
  if (unit === "sheets") return sheets;
  const kg = sheets * sheetKg(s);
  return Math.round((unit === "ton" ? kg / 1000 : kg) * 1000) / 1000;
}

/** היחידה הכתובה בשורת ההזמנה */
export function unitOf(text: unknown): PaperUnit {
  const t = clean(text).toLowerCase();
  if (/^(טון|ton|t)$/.test(t)) return "ton";
  if (/^(ק"?ג|ק״ג|קג|קילו|kg)$/.test(t)) return "kg";
  return "sheets";
}

export const UNIT_TEXT: Record<PaperUnit, string> = { sheets: "גיליון", kg: 'ק"ג', ton: "טון" };

// ───────────── הצורך של הפקעות ─────────────

/** פקע שצריכה נייר: שלב הנייר במסלול עוד לא הסתיים */
export type JobNeed = { woId: string; woNo: string; due: string | null; sheets: number; spec: PaperSpec | null; supplier: string };

/** שורת הזמנה פתוחה (מאושרת, לא בוטלה) של נייר: מה שעוד לא התקבל */
export type OpenPaperLine = { lineId: string; key: string; open: number };

export type JobPaperState = "stock" | "ordered" | "missing" | "nodata";
export type JobCover = { woId: string; key: string; sheets: number; fromStock: number; fromOrder: number; missing: number; state: JobPaperState };
export type KeyNeed = { key: string; spec: PaperSpec; need: number; onHand: number; onOrder: number; short: number };
export type DraftGroup = { supplier: string; key: string; spec: PaperSpec; sheets: number; due: string | null; jobs: { woId: string; woNo: string; sheets: number }[] };
export type PaperPlan = { keys: KeyNeed[]; jobs: JobCover[]; groups: DraftGroup[] };

const byDue = (a: JobNeed, b: JobNeed) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.woNo.localeCompare(b.woNo);

/** שם הספק כפי שנכתב בפקע; "מלאי" / "להזמנה" / "לא" אינם שם ספק */
export function supplierOf(vendor: unknown, supplier: unknown): string {
  const v = clean(vendor);
  if (v) return v;
  const s = clean(supplier);
  return ["לא", "מלאי", "להזמנה", "כן"].includes(s) ? "" : s;
}

/**
 * הצורך מול המלאי ומול ההזמנות הפתוחות. לכל מפתח: הפקעות לפי תאריך האספקה — קודם מהמלאי, אחר כך ממה שהוזמן, והשאר חסר.
 * החסר נאסף לטיוטות לפי ספק (מהפקע) ומפתח. פקע בלי נתוני נייר (סוג/משקל/גודל) — "nodata", לא נכנסת לחישוב.
 */
export function planPaper(jobs: JobNeed[], stock: Map<string, number>, open: OpenPaperLine[]): PaperPlan {
  const onOrderOf = new Map<string, number>();
  for (const l of open) onOrderOf.set(l.key, (onOrderOf.get(l.key) ?? 0) + Math.max(0, l.open));
  const covers: JobCover[] = [];
  const byKey = new Map<string, { spec: PaperSpec; jobs: JobNeed[] }>();
  for (const j of jobs) {
    if (!j.spec || !(j.sheets > 0)) {
      covers.push({ woId: j.woId, key: "", sheets: Math.max(0, j.sheets), fromStock: 0, fromOrder: 0, missing: 0, state: "nodata" });
      continue;
    }
    const key = paperKey(j.spec);
    const g = byKey.get(key) ?? { spec: j.spec, jobs: [] };
    g.jobs.push(j);
    byKey.set(key, g);
  }
  const keys: KeyNeed[] = [];
  const groups = new Map<string, DraftGroup>();
  for (const [key, g] of [...byKey.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
    const onHand = Math.max(0, stock.get(key) ?? 0);
    const onOrder = onOrderOf.get(key) ?? 0;
    let leftStock = onHand;
    let leftOrder = onOrder;
    let need = 0;
    let short = 0;
    for (const j of [...g.jobs].sort(byDue)) {
      need += j.sheets;
      const fromStock = Math.min(leftStock, j.sheets);
      leftStock -= fromStock;
      const fromOrder = Math.min(leftOrder, j.sheets - fromStock);
      leftOrder -= fromOrder;
      const missing = j.sheets - fromStock - fromOrder;
      short += missing;
      covers.push({ woId: j.woId, key, sheets: j.sheets, fromStock, fromOrder, missing, state: missing > 0 ? "missing" : fromOrder > 0 ? "ordered" : "stock" });
      if (missing > 0) {
        const gk = `${j.supplier.toLowerCase()}|${key}`;
        const d = groups.get(gk) ?? { supplier: j.supplier, key, spec: g.spec, sheets: 0, due: null, jobs: [] };
        d.sheets += missing;
        d.jobs.push({ woId: j.woId, woNo: j.woNo, sheets: missing });
        if (j.due && (!d.due || j.due < d.due)) d.due = j.due;
        groups.set(gk, d);
      }
    }
    keys.push({ key, spec: g.spec, need, onHand, onOrder, short });
  }
  return { keys, jobs: covers, groups: [...groups.values()].sort((a, b) => a.supplier.localeCompare(b.supplier) || a.key.localeCompare(b.key)) };
}

/**
 * מה שקרה לשורה שנפתחה לפקעות, מאז העדכון האחרון: הפקעות שקושרו מול מה שהן צריכות עכשיו (בוטלה / הסתיים שלב הנייר / השתנתה הכמות).
 * בטיוטה — "עדכון טיוטות" מתקן לבד; בהזמנה מאושרת — רק דגל למנהל (ההזמנה כבר אצל הספק או בחשבשבת).
 */
export type LinkFlag = { woId: string; woNo: string; was: number; now: number };
export function linkFlags(links: { woId: string; woNo: string; sheets: number }[], nowMissing: Map<string, number>): LinkFlag[] {
  return links
    .map((l) => ({ woId: l.woId, woNo: l.woNo, was: l.sheets, now: nowMissing.get(l.woId) ?? 0 }))
    .filter((f) => Math.abs(f.was - f.now) > 0.5);
}

// ───────────── קליטת נייר ─────────────

/** שורת הזמנה של נייר כמו שהמחסנאי רואה אותה: בלי מחיר */
export type PaperPoLine = { lineId: string; lineNo: number; name: string; spec: PaperSpec; ordered: number; unit: PaperUnit; received: number; open: number };
export type PaperPo = { id: string; number: number | null; supplierKey: string; supplierName: string; due: string | null; lines: PaperPoLine[] };

export type PaperLineInput = { poLineId: string | null; material: string; gsm: number; w: number; l: number; qty: number; unit: PaperUnit };
export type PaperCheck = { stop: string[]; warn: string[]; lines: { sheets: number; spec: PaperSpec | null; warn: string[] }[] };

const fmt = (n: number) => n.toLocaleString("he-IL", { maximumFractionDigits: 3 });
const cmText = (s: PaperSpec) => `${s.w / 10}×${s.l / 10}`;

/**
 * הבדיקה של קליטת נייר. stop: חסר צילום, אין כמות, כמות לא תקינה, נתוני נייר חסרים (צריך משקל וגודל כדי לדעת כמה גיליונות),
 * שורה שלא בהזמנה. warn (פער → למנהל): כמות שונה מהיתרה (קבלה חלקית משאירה את השורה פתוחה), גודל, משקל או סוג אחרים
 * ממה שהוזמן, שורת הזמנה שלא הגיעה, ובלי הזמנה בכלל.
 */
export function checkPaperReceipt(po: PaperPo | null, input: PaperLineInput[], photo: boolean): PaperCheck {
  const stop: string[] = [];
  const warn: string[] = [];
  if (!photo) stop.push("חסר צילום של תעודת המשלוח של הספק");
  if (!po) warn.push("קבלת נייר בלי הזמנת רכש — לבדיקת המנהל");
  const taken = input.filter((x) => x.qty > 0);
  if (!taken.length) stop.push("לא הוזנה כמות שהגיעה");
  const lines = input.map((x) => {
    const lw: string[] = [];
    const spec = paperSpec(x.material, x.gsm, x.w, x.l);
    const pl = x.poLineId ? po?.lines.find((l) => l.lineId === x.poLineId) : undefined;
    const label = pl?.name || (spec ? paperName(spec) : clean(x.material) || "נייר");
    if (x.poLineId && !pl) stop.push("שורה שלא בהזמנה");
    if (!Number.isFinite(x.qty) || x.qty < 0) stop.push(`${label}: כמות לא תקינה`);
    else if (x.qty > 999_999.999) stop.push(`${label}: כמות גדולה מדי`);
    if (x.qty > 0 && !spec) stop.push(`${label}: חסרים משקל וגודל גיליון`);
    const sheets = spec && x.qty > 0 ? toSheets(x.qty, x.unit, spec) : 0;
    if (x.qty > 0 && spec && !(sheets > 0)) stop.push(`${label}: הכמות קטנה מגיליון אחד`);
    if (pl && spec && x.qty > 0) {
      if (sheets > pl.open + 0.5) lw.push(`${label}: הגיעו ${fmt(sheets)} גיליונות, יותר מהיתרה (${fmt(pl.open)})`);
      else if (sheets < pl.open - 0.5) lw.push(`${label}: הגיעו ${fmt(sheets)} מתוך ${fmt(pl.open)} גיליונות — חסרים ${fmt(pl.open - sheets)}, השורה נשארת פתוחה`);
      if (spec.w !== pl.spec.w || spec.l !== pl.spec.l) lw.push(`${label}: גודל ${cmText(spec)}, בהזמנה ${cmText(pl.spec)}`);
      if (spec.gsm !== pl.spec.gsm) lw.push(`${label}: ${fmt(spec.gsm)} גרם, בהזמנה ${fmt(pl.spec.gsm)}`);
      if (pl.spec.material && spec.material && clean(spec.material).toLowerCase() !== clean(pl.spec.material).toLowerCase()) lw.push(`${label}: ${spec.material}, בהזמנה ${pl.spec.material}`);
    }
    warn.push(...lw);
    return { sheets, spec, warn: lw };
  });
  if (po) for (const l of po.lines) if (l.open > 0 && !input.some((x) => x.poLineId === l.lineId && x.qty > 0)) warn.push(`${l.name}: לא הגיע (נשארו ${fmt(l.open)} גיליונות)`);
  return { stop: [...new Set(stop)], warn, lines };
}

/** מצב שורת הזמנה: יתרה = הוזמן (בגיליונות) פחות מה שנקלט עליה */
export function openOf(orderedSheets: number, received: number): number {
  return Math.max(0, orderedSheets - received);
}
