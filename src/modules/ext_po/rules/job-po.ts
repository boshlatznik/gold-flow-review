/**
 * עבודה אצל ספקים — הזמנת עבודה לספק לכל פקע (הבעלים 9.12.2026: "רכש שמכיל את התחנות כשורה ברכש, עם הוראות אוטומטיות לכל שורה
 * מתוך התחנה"). כללים טהורים: מה השורות, מה ההוראות, ומה השתנה מול מה שאושר. בלי מסד ובלי I/O.
 *
 * • שלב "אצל ספק" עם ספק = שורה. כמה שלבים של אותו ספק באותה פקע = שורות של אותה הזמנה, לפי סדר הנתיב. שני ספקים = שתי הזמנות.
 * • ההוראות = שדות המאפיינים של אותו שלב בפקע, עם השמות של המפעל, רק מה שמולא ("לא" לא נחשב), "הערות מיוחדות" אחרונות.
 * • מבלט / גלופה של השלב, אם יש — בנפרד (ref).
 */

export type FieldDef = { key: string; label: string; store?: string };
export type Instruction = { label: string; value: string };

export type JobPoLine = {
  /** המקום של השלב בנתיב (1 = הראשון) */
  stepNo: number;
  centerId: string;
  stageName: string;
  qty: number;
  unit: "sheets" | "units";
  instructions: Instruction[];
  /** מבלט / גלופה של השלב ("" = אין) */
  ref: string;
};

const EMPTY = new Set(["", "לא", "-", "—"]);
const isNote = (key: string, label: string) => key === "note" || /הערות/.test(label);
const isRef = (f: FieldDef) => f.store === "die" || f.key === "dot" || f.key === "block";

/** ההוראות של שלב: רק שדות שמולאו, בסדר השדות של המפעל, הערות בסוף. שדה המבלט / הגלופה יוצא ל־ref */
export function instructionsOf(fields: FieldDef[], values: Record<string, string> | undefined): { instructions: Instruction[]; ref: string } {
  const v = values ?? {};
  const plain: Instruction[] = [];
  const notes: Instruction[] = [];
  const refs: string[] = [];
  for (const f of fields) {
    const value = String(v[f.key] ?? "").replace(/\s+/g, " ").trim();
    if (EMPTY.has(value)) continue;
    if (isRef(f)) {
      refs.push(`${f.label}: ${value}`);
      continue;
    }
    (isNote(f.key, f.label) ? notes : plain).push({ label: f.label, value });
  }
  return { instructions: [...plain, ...notes], ref: refs.join(" · ") };
}

export const UNIT_TEXT: Record<JobPoLine["unit"], string> = { sheets: "גליון", units: "יח" };

/** הפרטים של השורה בהזמנה (purchase_lines.details): ההוראות ואז המבלט / הגלופה */
export function lineDetails(l: Pick<JobPoLine, "instructions" | "ref">): string {
  const parts = l.instructions.map((i) => `${i.label}: ${i.value}`);
  if (l.ref) parts.push(l.ref);
  return parts.join(" · ").slice(0, 1000);
}

/** הכמות בשלב: לפי היחידה של השלב (גיליונות עד הפיצול בשטאנץ, יחידות אחריו). qtyInSheets — הכמות בפקע בגיליונות */
export function qtyInUnit(unit: JobPoLine["unit"], wo: { qty: number; qtyInSheets: boolean }, ups: number): number {
  const per = ups > 0 ? ups : 1;
  if (unit === "sheets") return wo.qtyInSheets ? wo.qty : Math.ceil(wo.qty / per);
  return wo.qtyInSheets ? Math.round(wo.qty * per) : wo.qty;
}

/** חתימה של השורות להשוואה: מה שנשלח לספק (שלב, כמות, הוראות, מבלט) */
export function linesKey(lines: JobPoLine[]): string {
  return JSON.stringify(lines.map((l) => [l.stepNo, l.centerId, l.qty, l.unit, lineDetails(l)]));
}

const n = (x: number) => x.toLocaleString("he-IL");

/** מה השתנה מול מה שאושר, במשפט אחד לכל שינוי. ריק = אין שינוי */
export function revisionText(before: JobPoLine[], after: JobPoLine[]): string {
  const out: string[] = [];
  const key = (l: JobPoLine) => `${l.centerId}#${l.stepNo}`;
  const old = new Map(before.map((l) => [key(l), l]));
  const now = new Map(after.map((l) => [key(l), l]));
  for (const l of after) {
    const b = old.get(key(l));
    if (!b) {
      out.push(`נוסף שלב ${l.stepNo} · ${l.stageName}`);
      continue;
    }
    if (b.qty !== l.qty || b.unit !== l.unit) out.push(`שלב ${l.stepNo} · ${l.stageName}: כמות ${n(b.qty)} → ${n(l.qty)} ${UNIT_TEXT[l.unit]}`);
    const bd = lineDetails(b);
    const ad = lineDetails(l);
    if (bd !== ad) out.push(`שלב ${l.stepNo} · ${l.stageName}: הוראות עודכנו (${ad || "בלי הוראות"})`);
  }
  for (const l of before) if (!now.has(key(l))) out.push(`שלב ${l.stepNo} · ${l.stageName} כבר לא אצל הספק`);
  return out.join(" · ");
}

export type ReturnsTo = "plant" | "customer";
export const RETURNS_TEXT: Record<ReturnsTo, string> = { plant: "חוזר למפעל", customer: "ישר ללקוח" };

/** הכותרת שנכתבת בהזמנה (purchase_orders.note): פקע, מוצר, נדרש עד, לאן חוזר, מה מגיע. שם הלקוח רק כשהמפעל ביקש */
export function headerNote(h: { woNo: string; itemCode: string; description: string; requiredBy: string; returnsTo: ReturnsTo; arrives: string; customer?: string }): string {
  const product = [h.itemCode, h.description.slice(0, 60)].filter(Boolean).join(" · ");
  return [
    `פקע ${h.woNo}${product ? ` · ${product}` : ""}`,
    h.customer ? `לקוח: ${h.customer}` : "",
    h.requiredBy ? `נדרש עד: ${h.requiredBy}` : "",
    `אחרי העבודה: ${RETURNS_TEXT[h.returnsTo]}`,
    h.arrives ? `מגיע: ${h.arrives}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}
