/**
 * מכתב הצעת מחיר אחד (בעלים, 25.10.2026: "שני פורמטים שונים - הפורמט צריך להיות זהה כמו בהצעה החדשה עם השרטוט עם
 * המפרט. קח את כל מה שנדרש מכל אחד ותאחד פורמטים זה מגיע לאותו מקום").
 * הפורמט של דף הסוכן (כרטיס מוצר עם שרטוט, מפרט, גימורים ומידות; טבלת כמויות) + מה שהיה במכתב של מסך ההצעות
 * (כתובת וטלפון מכרטיס הלקוח, איש קשר ותפקיד, גרסה, מע״מ לפי הכרטיס, תנאי תשלום, סטייה כמותית, אספקה, משלוח, משטח).
 * המכתב ללקוח: רק כמויות ומחיר מכירה — בלי מחיר פנימי, בלי רמות ובלי תעריפים.
 *
 * לא עושה: לא מצייר (components/quote-doc.tsx) ולא מחשב מחיר.
 */
import { defaultSideB, sideBActive, glueOf, paperName, quoteItems, STEPS, letterRows, mountType, fluteOf, INKS, type PriceBook, type QuoteCharge, type QuoteInput } from "@/lib/mes/quote";
import type { QuoteLayout } from "@/lib/mes/rules/die-layout";
import { quoteNotes, quoteTerms } from "@/lib/mes/rules/payment-terms";
import { makeT, type T } from "@/lib/i18n/t";
import { currencyWordHe } from "@/lib/mes/rules/plant-locale";

export const VAT_RATE = 0.18;

/** מע״מ וסכום כולל על סכום לפני מע״מ, מעוגלים לאגורות. rate 0 = בלי מע״מ */
export function vatOf(net: number, rate: number): { vat: number; gross: number } {
  const vat = Math.round(net * rate * 100) / 100;
  return { vat, gross: Math.round((net + vat) * 100) / 100 };
}
/** ברירת המחדל לתוקף ההצעה (מהמכתב של המפעל); נערך במחירון */
export const QUOTE_VALID_DAYS = 14;

/** total = כמות × מחיר ליחידה. החיובים הנוספים בטבלה שלהם, לא בשורה */
export type QuoteDocRow = { qty: number; unit: number; total: number };

/** פריט במכתב: כרטיס מוצר, טבלת כמויות וחיובים נוספים משלו */
export type QuoteDocItem = { product: QuoteDoc["product"]; rows: QuoteDocRow[]; charges?: QuoteCharge[] };

export type QuoteDoc = {
  /** the plant's identity, on a public page only (the agent's quote page has no bootstrap). Missing — the screen's own plant */
  plant?: import("@/lib/mes/rules/plant-profile").PlantDocProfile;
  quoteNo: string;
  /** ISO */
  date: string;
  version: number;
  to: { name: string; address: string; city: string; phone: string; contact: string };
  product: {
    title: string;
    /** חומר, צבעים, דו־צדדי */
    spec: string;
    finishes: string;
    /** תוספות (ידית): בסעיף משלהן, לא בגימורים. ריק / חסר — אין */
    addons?: string;
    /** מידות פנימיות (מ״מ) ומידות הפריסה */
    dims: string;
    blank: string;
    /** מספר המבלט (DOT) כשיש מבלט קיים (בעלים 18.11: "חסר את מספר המבלט כשקיים"). ריק / חסר — מבלט חדש או בלי מבלט */
    die?: string;
    /** שרטוט קו הסכין (SVG, עבר safeSvg) או כתובת לתמונת הסידור */
    svg: string;
    image: string;
  };
  rows: QuoteDocRow[];
  /** חיובים מחוץ למחיר היחידה (מבלט בשורה נפרדת, תוספות). הסה״כ בשורות כבר כולל אותם. ריק / חסר — אין */
  charges?: QuoteCharge[];
  /** עוד פריטים באותה הצעה (בעלים 18.11), אחרי הראשון. ריק / חסר — פריט אחד */
  more?: QuoteDocItem[];
  /** 0 = בלי מע״מ (לקוח חו״ל) */
  vatRate: number;
  /** מטבע המפעל (ISO, plants.currency). חסר — ILS (₪), כמו אות הזהב */
  currency?: string;
  notes: string[];
  seller: string;
};

/**
 * SVG לשרטוט במכתב: רק ציור — בלי סקריפט, אירועים, קישורים חיצוניים או HTML מוטמע (נשמר ב־payload מהדפדפן ומוצג
 * למנהלים אחרים). משהו אחר — ריק.
 */
export function safeSvg(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const s = raw.trim();
  if (!/^<svg[\s>]/i.test(s) || s.length > 400_000) return "";
  if (/<script|<foreignObject|<iframe|<image|<use\b|\son[a-z]+\s*=|javascript:|(?:xlink:)?href\s*=\s*["']?(?!#)/i.test(s)) return "";
  return s;
}

export type NotesInput = {
  vatRate: number;
  /** מטבע המפעל (ISO). חסר — ILS: "המחירים בשקלים" */
  currency?: string;
  terms: string;
  /** מבלט חדש נכנס למחיר */
  newDie: boolean;
  /** יש חיובים מחוץ למחיר היחידה, והסה״כ כולל אותם */
  charges?: boolean;
  /** גלופות (הטבעה / פויל, הבלטה) נכנסות למחיר */
  cliches?: boolean;
  shipIncluded: boolean;
  /** ההצעה ממידות או מצילום (לא מקובץ סכין) — שרטוט / דוגמה לאישור לפני ייצור */
  fromPhotoOrSizes: boolean;
  validDays: number;
};

/** ההערות במכתב, בסדר אחד לשני המקורות */
export function quoteDocNotes(n: NotesInput): string[] {
  const tools = n.newDie && n.cliches ? "כוללים מבלט (סכין) חדש וגלופות." : n.newDie ? "כוללים מבלט (סכין) חדש." : n.cliches ? "כוללים גלופות." : "";
  const extra = n.charges ? "החיובים הנוספים בנפרד, מחוץ למחיר ליחידה ולסה״כ." : "";
  const money = currencyWordHe(n.currency ?? "ILS");
  const priceLine = [n.vatRate > 0 ? `המחירים ${money}, לפני מע״מ.` : `המחירים ${money}, ללא מע״מ.`, tools, extra].filter(Boolean).join(" ");
  return [
    priceLine,
    ...quoteNotes(n.terms),
    "אספקה: 21–30 יום עבודה מאישור גרפיקה של הלקוח.",
    n.shipIncluded ? "המחיר כולל משלוח." : "המחיר אינו כולל משלוח.",
    "משטח: 40 ₪. ניתן להחזיר משטח ולקבל זיכוי מלא.",
    n.fromPhotoOrSizes ? "ההצעה מבוססת על הצילום והמידות שנמסרו; לפני ייצור יישלח שרטוט / דוגמה לאישור." : "",
    `ההצעה בתוקף ${Math.max(1, Math.round(n.validDays) || QUOTE_VALID_DAYS)} יום.`,
  ].filter(Boolean);
}

const HE_T = makeT("he").t;

/**
 * תוספות לעומת גימורים (בעלים 3.12: "ידית היא תוספת"): תחנות שמוסיפות פריט למוצר ולא מטפלות במשטח המודפס.
 * מקום אחד לסיווג — המכתב, דף הסוכן והסיכומים שלו
 */
export const ADDON_STEPS = ["handle"] as const;
export const isAddonStep = (id: string) => (ADDON_STEPS as readonly string[]).includes(id);

/** ההצמדה בשורת המפרט: "הצמדה לגל E" (בעלים 3.12: "על גל E" מבלבל); גב אל גב — בלי גל */
export function mountText(input: QuoteInput, tr: T["t"] = HE_T): string {
  if (!input.steps.mount) return "";
  return mountType(input) === "b2b" ? tr("quoteDoc.mountB2b") : tr("quoteDoc.mountFlute", { flute: fluteOf(input) || "E" });
}

const num = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : 0);

/**
 * חומר וצבעים, כמו בדף הסוכן: "דופלקס גב לבן / מנילה 350 גר׳ · 4 צבעים + 1 פנטון · מטאלי · הצמדה לגל E".
 * הצמדה עם צד B (בעלים 22.11: "משקל הנייר הוא שניהם יחד אפשר לרשום 350+200"): "דופלקס 350+200 גר׳" (נייר אחר בצד B —
 * "דופלקס 350 גר׳ + קראפט 200 גר׳"). "דו־צדדי" רק כשמודפסים שני הצדדים — ההצמדה לבדה לא ("סמנטיקה מבלבלת")
 */
export function specText(input: QuoteInput, book?: PriceBook | null, tr: T["t"] = HE_T): string {
  const paper = paperName(input.paperId, book);
  const b = sideBActive(input) ? (input.sideB ?? defaultSideB(input)) : null;
  const paperB = b ? paperName(b.paperId, book) : "";
  const gsmText = b && b.gsm ? (paperB === paper ? (input.gsm ? `${input.gsm}+${b.gsm} גר׳` : `${b.gsm} גר׳`) : "") : input.gsm ? `${input.gsm} גר׳` : "";
  const sheet = b && b.gsm && paperB !== paper ? [paper, input.gsm ? `${input.gsm} גר׳` : "", "+", paperB, `${b.gsm} גר׳`].filter(Boolean).join(" ") : [paper, gsmText].filter(Boolean).join(" ");
  const bothPrinted = b ? b.steps.print && b.colors + b.pantones > 0 : input.twoSided;
  const mount = mountText(input, tr);
  const colors = input.steps.print
    ? `${input.colors} צבעים${input.pantones ? ` + ${input.pantones} פנטון` : ""}${bothPrinted ? " · הדפסה דו־צדדית" : ""}`
    : "בלי הדפסה";
  const ink = input.ink ? (INKS.find((i) => i.id === input.ink)?.name ?? "") : "";
  // the flute letter (Latin) goes last: "… · הצמדה לגל E · 4 צבעים" rendered RTL as "הצמדה לגל 4 · E צבעים" (owner 3.12, "רשום הפוך"),
  // because a Latin letter followed by digits forms one left-to-right run. No control characters (the PDF fonts don't draw them)
  return [sheet, colors, ink, mount].filter(Boolean).join(" · ");
}

/** הגימורים בשמות, כמו בדף הסוכן: "למינציה מט · UV משי מוגבה · הדבקה 4 פינות" */
export function finishesText(input: QuoteInput, book: PriceBook | null | undefined): string {
  const parts: string[] = stepNames(input, book, ["varnish", "lam", "foil", "emboss", "uv", "window", "assemble"]);
  if (input.steps.glue) parts.push(glueOf(input.picks.glue || input.glueType).name);
  // שלבים חופשיים ("+ שלב", בעלים 2.12): בשמם, כמו גימור — בלי מחיר ובלי בסיס
  for (const step of input.customSteps ?? []) if (step.name.trim() && step.price > 0) parts.push(step.name.trim());
  return parts.join(" · ");
}

/** התוספות בשמות ("ידית"), לסעיף "תוספות" */
export function addonsText(input: QuoteInput, book: PriceBook | null | undefined): string {
  return stepNames(input, book, ADDON_STEPS).join(" · ");
}

function stepNames(input: QuoteInput, book: PriceBook | null | undefined, ids: readonly (typeof STEPS)[number]["id"][]): string[] {
  return ids
    .filter((id) => input.steps[id])
    .map((id) => {
      const label = STEPS.find((s) => s.id === id)?.label ?? id;
      const pick = input.picks[id];
      const choice = pick ? book?.stations.find((s) => s.stepId === id)?.options.find((o) => o.id === pick)?.name : "";
      // "לכה מים לכה מים רותחים" (בעלים 22.11: "ניסוח לא טוב") — בחירה שכבר מתחילה בשם התחנה נכתבת לבד
      return choice && choice.startsWith(label) ? choice : [label, choice].filter(Boolean).join(" ");
    });
}

/** מידות פנימיות מהמחולל / מהצילום (L × W × D) */
export function layoutDims(layout: QuoteLayout | null): string {
  if (!layout || (layout.from !== "generator" && layout.from !== "photo")) return "";
  const p = layout.settings.genParams as Record<string, unknown>;
  return [num(p.L), num(p.W), num(p.D)].filter(Boolean).join(" × ");
}

export type SiteDocInput = {
  quoteNo: string;
  date: string;
  version: number;
  description: string;
  input: QuoteInput;
  book: PriceBook | null | undefined;
  card?: { address?: string; city?: string; phone?: string; contact?: string; foreign?: boolean; paymentTerms?: string } | null;
  contact?: { name: string; role: string } | null;
  seller: string;
  /** מע״מ ומטבע המפעל (plants.vat_rate / currency). חסר — אות הזהב: 0.18 / ILS */
  vatRate?: number;
  currency?: string;
  /** המבלט חדש (מהחישוב במסך: אין DOT במחסן / נבחר חדש) */
  newDie: boolean;
  /** חיובים מחוץ למחיר היחידה (calcQuote → charges): מבלט בשורה נפרדת ותוספות */
  charges?: QuoteCharge[];
  validDays: number;
  /** כתובת לתמונת הסידור כשאין שרטוט קו סכין */
  previewUrl?: string;
  /** לפריטים הנוספים בהצעה (input.more), באותו סדר: מבלט חדש, חיובים ותמונת סידור מהחישוב במסך */
  more?: { newDie: boolean; charges: QuoteCharge[]; previewUrl?: string }[];
};

function productOf(input: QuoteInput, description: string, book: PriceBook | null | undefined, previewUrl: string, newDie: boolean): QuoteDoc["product"] {
  const layout = input.layout;
  const dot = input.dot.trim();
  return {
    title: [input.description || description, input.itemCode].filter(Boolean).join(" · "),
    spec: specText(input, book),
    finishes: finishesText(input, book),
    addons: addonsText(input, book),
    dims: layoutDims(layout),
    blank: "",
    die: input.steps.die && dot && !newDie ? dot : "",
    svg: safeSvg(layout?.files.die),
    image: previewUrl,
  };
}

/** המכתב מהצעה במסך ההצעות */
export function quoteDocFromQuote(d: SiteDocInput): QuoteDoc {
  const { input, card } = d;
  const vatRate = card?.foreign ? 0 : (d.vatRate ?? VAT_RATE);
  const contact = d.contact?.name ? [d.contact.name, d.contact.role].filter(Boolean).join(" · ") : card?.contact || "";
  const charges = d.charges ?? [];
  const items = quoteItems(input);
  const extra = items.slice(1).map((item, i) => ({ item, newDie: d.more?.[i]?.newDie ?? false, charges: d.more?.[i]?.charges ?? [], previewUrl: d.more?.[i]?.previewUrl ?? "" }));
  const all = [{ item: input, newDie: d.newDie, charges }, ...extra];
  return {
    quoteNo: d.quoteNo,
    date: d.date,
    version: d.version,
    to: { name: input.customer, address: card?.address || "", city: input.shipCity || card?.city || "", phone: card?.phone || "", contact },
    product: productOf(input, d.description, d.book, d.previewUrl ?? "", d.newDie),
    rows: letterRows(input),
    charges,
    more: extra.map((x) => ({ product: productOf(x.item, "", d.book, x.previewUrl, x.newDie), rows: letterRows(x.item), charges: x.charges })),
    vatRate,
    currency: d.currency,
    notes: quoteDocNotes({
      vatRate,
      currency: d.currency,
      terms: quoteTerms(input.paymentTerms, card?.paymentTerms),
      // מבלט בשורה נפרדת — לא "כוללים מבלט": הוא בטבלת החיובים הנוספים
      // כמה פריטים: הערה אחת לכולם — מספיק שאחד מהם
      newDie: all.some((x) => x.newDie && x.item.steps.die && !x.item.dieApart),
      charges: all.some((x) => x.charges.length > 0),
      // גלופות בהצעה: הטבעה / פויל או הבלטה, ולא אופסו ידנית
      cliches: all.some((x) => (x.item.steps.foil || x.item.steps.emboss) && x.item.prices.cliche !== 0),
      shipIncluded: all.every((x) => x.item.steps.ship),
      fromPhotoOrSizes: all.some((x) => x.item.layout?.from === "photo" || x.item.layout?.from === "generator"),
      validDays: d.validDays,
    }),
    seller: d.seller,
  };
}
