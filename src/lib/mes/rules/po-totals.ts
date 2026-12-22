/**
 * בדיקת הסכומים של הזמנה שנקראה, מול הסכום שבמסמך (ביקורת 18.11.2026: לקוח יג 1738 נפתחה ב־1.42 במקום 1.55 ואף אחד לא ראה).
 * כלל אחד לכל המסלולים (טקסט ה־PDF, קריאת AI, custr לפי מיקום, גוף מייל):
 *   סכום השורות (כמות × מחיר) מול "לפני מע״מ" שבמסמך; פער מעל TOTAL_GAP_PCT (0.5%) = לא תואם:
 *   הערה למנהל (נכנסת ל"לא חד־משמעי" של ההצעה) ותג אדום במסך האישורים (totalsCheck.ok = false).
 *
 * מה לא נחשב פער (כדי לא לסמן הזמנה נכונה):
 *   • אין במסמך סכום ודאי, או שורה בלי מחיר: לא נבדק (skipped), בלי הערה.
 *   • יש רק "לתשלום" (כולל מע״מ): משווים גם מול הסכום בלי 18%.
 *   • מחיר לאלף (לקוח ג: הכמות ב"אלף", המחיר ל־1,000): כשהמסמך או השורה אומרים "אלף", סכום שיוצא בדיוק פי 1,000 או
 *     חלקי 1,000 נחשב תואם. בלי המילה במסמך — פי 1,000 הוא פער (כמות "15.000" שנקראה 15 נראית בדיוק כך).
 *     מוזכר אלף ושום חישוב לא מסתדר: בסיס היחידה לא ברור — לא נבדק, ולא מסומן.
 *     כשהקורא אמר במפורש שהשורה באלפים או שהמחיר ל־1,000 (PulledLine.unit / priceUnit, קריאת ה־AI): מחשבים לפי זה
 *     (lineFactor) ולא מנחשים מהסכום — פי 1,000 שלא מוסבר הוא פער.
 *   • שתי שורות מחיר לאותו מוצר (לקוח א: הדפסה + גימור): נסכמות כמו כל שורה, גם אחרי איחוד השורות (אותה כמות, מחיר מחובר).
 *
 * לא עושה: לא ניגש למסד, לא מתקן מחיר או כמות, ולא מחליט על ההצעה.
 */
import type { PulledLine, PulledOrder } from "@/lib/mes/po-read";

/** מעל הפער הזה (באחוזים מהסכום שבמסמך) הסכומים לא תואמים */
export const TOTAL_GAP_PCT = 0.5;
export const IL_VAT_RATE = 0.18;
/** כל הערה על סכום השורות מול המסמך מתחילה כך (גם של custr): לפי זה היא מוחלפת ולא נכתבת פעמיים */
export const TOTALS_NOTE = "סכום השורות";

export type DocTotals = {
  /** לפני מע״מ */
  subtotal?: number;
  vat?: number;
  /** לתשלום / סה״כ */
  total?: number;
  /** מספרים שאולי הם הסכום, כשלא ברור איזה מספר שייך לתווית (טקסט מימין לשמאל) */
  maybe?: number[];
  /** קורא מדויק (custr לפי מיקום, מחירים כמו שהודפסו): כל פער מעל עיגול נחשב, לא רק מעל 0.5% */
  exact?: boolean;
  /** במסמך כתוב מחיר לאלף / יחידת מידה אלף */
  perThousand?: boolean;
};

/** תחילת ההערה למנהל על שורה באלפים / במחיר לאלף (scan-read). כלל של לקוח שממיר את השורות (לקוח ג בגיליונות) מסיר אותה */
export const UNIT_BASIS_NOTE = "יחידת מידה";

export type TotalsCheck = {
  /** false = פער מעל הסף: תג אדום והערה. true גם כשלא נבדק (skipped) */
  ok: boolean;
  /** הסכום שבמסמך שמולו הושווה (לפני מע״מ כשיש) */
  docTotal: number | null;
  linesTotal: number | null;
  gapPct: number | null;
  /** מול מה הושווה: לפני מע״מ / לתשלום / לתשלום פחות מע״מ */
  basis: "subtotal" | "total" | "total_less_vat" | "";
  /** הסכום תאם רק לפי מחיר לאלף (סכום השורות פי 1,000 או חלקי 1,000): linesTotal הוא הסכום אחרי ההמרה */
  perThousand?: boolean;
  /** למה לא נבדק. ריק = נבדק */
  skipped: string;
  /** ההערה למנהל כשיש פער */
  note: string;
};

/** מספר מתוך טקסט ("23,250.00", "15 000", "₪ 1,200"). לא מספר — NaN */
export function amount(value: string | number | undefined | null): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : NaN;
  const s = String(value ?? "").replace(/[,\s₪$€]|ש["״”]?ח/g, "");
  if (!s || !/^-?\d+(\.\d+)?$/.test(s)) return NaN;
  return Number(s);
}

/** הפער באחוזים מהסכום שבמסמך */
export function gapPct(linesTotal: number, docTotal: number): number {
  if (!docTotal) return linesTotal ? 100 : 0;
  return (Math.abs(linesTotal - docTotal) / Math.abs(docTotal)) * 100;
}

/**
 * שני סכומים "אותו סכום": עד 0.5% (או 5 אגורות בסכום קטן). exact — קורא מדויק: רק עיגול (2 אגורות).
 * זה הסף היחיד: בדיקת השורה, סכום השורות, והסכום של custr עוברים כולם דרכו.
 */
export function sameSum(a: number, b: number, exact = false): boolean {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
  const gap = Math.abs(a - b);
  if (exact) return gap < 0.02;
  return gap <= Math.max(0.05, (Math.abs(b) * TOTAL_GAP_PCT) / 100);
}

const money = (v: number) => v.toLocaleString("he-IL", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
/** הפער כמו שהוא מוצג: "8.4", ומעל 10% בלי שבר */
export const gapText = (v: number) => (v >= 10 ? String(Math.round(v)) : v.toFixed(1));

const Q = "[\"״”“'׳]{0,2}";
const SUBTOTAL = new RegExp(
  `(?:(?:סה${Q}כ|סך\\s*הכל|סכום)\\s*)?(?:לפני|ללא|בלי|לא\\s*כולל)\\s*מע${Q}מ|sub\\s*-?\\s*total|total\\s+before\\s+(?:vat|tax)|net\\s+(?:total|amount)`,
  "gi",
);
const TOTAL = new RegExp(
  `(?:סה${Q}כ|סך\\s*הכל)\\s*(?:לתשלום|כולל\\s*מע${Q}מ|להזמנה|כללי)|לתשלום|total\\s+amount|grand\\s+total|order\\s+total|total\\s+(?:due|incl\\w*(?:\\s+vat)?)`,
  "gi",
);
const VAT = new RegExp(`מע${Q}מ|\\bVAT\\b`, "gi");
const PLAIN = new RegExp(`סה${Q}כ|סך\\s*הכל|\\btotal\\b`, "gi");
const NUMBER = /(?<![\d.,])(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,6})?(?![\d,]|\.\d)/g;
/** מה שלא מפריד בין תווית למספר שלה: רווחים, נקודתיים, סימן מטבע */
const FILLER = /^(?:[\s:：\-–|()]|[₪$€]|ש["״”]?ח|USD|ILS|NIS|EUR)*$/i;
/** מחיר לאלף. המילה "אלף" לבדה נחשבת רק צמוד למספר (עמודת יחידת המידה), לא בסכום שכתוב במילים ("שלושים אלף") */
const PER_THOUSAND = /לאלף|ל[-־]?\s*1,?000\b|per\s*1,?000|\/\s*1,?000\b|\d\s*אלף(?![א-ת])|(?<![א-ת])אלף\s*\d|per\s+thousand|‰/i;

type Tok = { kind: "S" | "T" | "V" | "P" | "N"; at: number; end: number; n: number; money: boolean };
type Near = { after?: number; before?: number; afterMoney?: boolean; beforeMoney?: boolean };

/**
 * הסכומים שבתחתית המסמך, מתוך הטקסט: לפני מע״מ, מע״מ ולתשלום. המספר צמוד לתווית — אחריה או לפניה
 * (בטקסט שנשלף מימין לשמאל המספר יוצא לפני התווית). כשלא ברור איזה מהשניים: לפי החשבון (לפני מע״מ × 1.18 = לתשלום);
 * ואם גם זה לא מכריע — שני המספרים נשארים כ"אולי" (maybe), ולא נקבע סכום.
 */
export function docTotalsFromText(raw: string): DocTotals {
  // אחוזים ("מע״מ 18%") ותאריכים אינם סכומים
  const text = String(raw ?? "")
    .replace(/\d+(?:\.\d+)?\s*%/g, (m) => " ".repeat(m.length))
    .replace(/\d{1,2}[./]\d{1,2}[./]\d{2,4}/g, (m) => " ".repeat(m.length));
  const out: DocTotals = {};
  if (PER_THOUSAND.test(text)) out.perThousand = true;
  const toks: Tok[] = [];
  const taken = (at: number, end: number) => toks.some((t) => at < t.end && end > t.at);
  const mark = (re: RegExp, kind: Tok["kind"]) => {
    for (const m of text.matchAll(re)) {
      const at = m.index ?? 0;
      if (!taken(at, at + m[0].length)) toks.push({ kind, at, end: at + m[0].length, n: NaN, money: false });
    }
  };
  mark(SUBTOTAL, "S");
  mark(TOTAL, "T");
  mark(VAT, "V");
  mark(PLAIN, "P");
  for (const m of text.matchAll(NUMBER)) {
    const at = m.index ?? 0;
    if (!taken(at, at + m[0].length)) toks.push({ kind: "N", at, end: at + m[0].length, n: Number(m[0].replace(/,/g, "")), money: /\.\d{2}/.test(m[0]) });
  }
  toks.sort((a, b) => a.at - b.at);
  // לכל תווית: המספר שאחריה והמספר שלפניה (בלי מילה ביניהם). נלקחת ההופעה האחרונה במסמך שיש לידה מספר
  const pick = (kind: Tok["kind"]): Near | null => {
    for (let i = toks.length - 1; i >= 0; i--) {
      const t = toks[i]!;
      if (t.kind !== kind) continue;
      const next = toks[i + 1];
      const prev = toks[i - 1];
      const a = next && next.kind === "N" && FILLER.test(text.slice(t.end, next.at)) ? next : undefined;
      const b = prev && prev.kind === "N" && FILLER.test(text.slice(prev.end, t.at)) ? prev : undefined;
      if (a || b) return { after: a?.n, before: b?.n, afterMoney: a?.money, beforeMoney: b?.money };
    }
    return null;
  };
  const s = pick("S");
  const v = pick("V");
  // "סה״כ" לבד נחשב רק כשאין תווית מפורשת, ורק מספר שנראה כמו סכום (עם אגורות): "סה״כ: 3" הוא מספר שורות
  const explicit = pick("T");
  const bare = explicit || s ? null : pick("P");
  const plain: Near | null = bare ? { after: bare.afterMoney ? bare.after : undefined, before: bare.beforeMoney ? bare.before : undefined } : null;
  const t = explicit ?? (plain && (plain.after !== undefined || plain.before !== undefined) ? plain : null);
  const fits = (side: "after" | "before") => {
    const sub = s?.[side];
    const vat = v?.[side];
    const tot = t?.[side];
    const withVat = sub !== undefined && tot !== undefined && (sameSum(sub * (1 + IL_VAT_RATE), tot, true) || sameSum(sub, tot, true));
    const vatOk = sub !== undefined && vat !== undefined && sameSum(sub * IL_VAT_RATE, vat, true);
    const totVat = vat !== undefined && tot !== undefined && vat > 0 && sameSum((vat / IL_VAT_RATE) * (1 + IL_VAT_RATE), tot, true);
    return withVat || vatOk || totVat;
  };
  const side = fits("after") ? "after" : fits("before") ? "before" : null;
  const sure = (c: Near | null): number | undefined => {
    if (!c) return undefined;
    if (side) return c[side];
    // מספר רק בצד אחד של התווית: הוא הסכום
    if (c.after !== undefined && c.before === undefined) return c.after;
    if (c.before !== undefined && c.after === undefined) return c.before;
    return undefined;
  };
  const sub = sure(s);
  const vat = sure(v);
  const tot = sure(t);
  if (sub !== undefined) out.subtotal = sub;
  if (vat !== undefined) out.vat = vat;
  if (tot !== undefined) out.total = tot;
  if (sub === undefined && tot === undefined) {
    const maybe = [s?.after, s?.before, t?.after, t?.before].filter((n): n is number => n !== undefined && n > 0);
    if (maybe.length) out.maybe = [...new Set(maybe)];
  }
  return out;
}

/** הסכומים שבטקסט, או undefined כשאין בו שום סכום מזוהה (כדי שלא יישמר אובייקט ריק על ההזמנה) */
export function foundTotals(text: string): DocTotals | undefined {
  const doc = docTotalsFromText(text);
  return doc.subtotal !== undefined || doc.total !== undefined || doc.maybe?.length ? doc : undefined;
}

/** הסכומים שקורא (AI) החזיר כטקסט. שדה ריק = לא נקרא (לא 0) */
export function scannedTotals(doc: { subtotal?: string; vat?: string; total?: string }): DocTotals | undefined {
  const out: DocTotals = {};
  const subtotal = amount(doc.subtotal);
  const vat = amount(doc.vat);
  const total = amount(doc.total);
  if (Number.isFinite(subtotal) && subtotal > 0) out.subtotal = subtotal;
  if (Number.isFinite(vat)) out.vat = vat;
  if (Number.isFinite(total) && total > 0) out.total = total;
  return out.subtotal !== undefined || out.total !== undefined ? out : undefined;
}

type Line = Pick<PulledLine, "qty" | "unitPrice"> & Partial<Pick<PulledLine, "itemCode" | "description" | "details" | "unit" | "priceUnit">>;

/**
 * בכמה מכפילים כמות × מחיר כדי לקבל את סכום השורה, לפי מה שהקורא אמר על השורה: כמות באלפים — פי 1,000; מחיר ל־1,000 —
 * חלקי 1,000. שניהם יחד (לקוח ג: 2.5 אלף ב־780 לאלף) — 1. בלי אף אחד מהם — 1.
 */
export function lineFactor(line: Partial<Pick<PulledLine, "unit" | "priceUnit">>): number {
  return (line.unit === "thousand" ? 1000 : 1) / (line.priceUnit === 1000 ? 1000 : 1);
}

/** הקורא אמר במפורש שהשורה באלפים או שהמחיר שלה ל־1,000 */
const statedBasis = (line: Partial<Pick<PulledLine, "unit" | "priceUnit">>) => line.unit === "thousand" || line.priceUnit === 1000;

/**
 * סכום השורות. unpriced — שורות עם כמות ובלי מחיר (אז הסכום חלקי ואי אפשר להשוות).
 * converted — הסכום אינו כמות × מחיר כמו שהם: שורה שנאמר עליה אלפים / מחיר ל־1,000 חושבה לפי זה.
 */
export function linesTotal(lines: Line[]): { sum: number; priced: number; unpriced: number; converted: boolean } {
  let sum = 0;
  let priced = 0;
  let unpriced = 0;
  let converted = false;
  for (const line of lines) {
    const qty = amount(line.qty);
    const price = amount(line.unitPrice);
    if (!Number.isFinite(qty) || qty === 0) continue;
    if (!Number.isFinite(price)) {
      unpriced += 1;
      continue;
    }
    const factor = lineFactor(line);
    if (factor !== 1) converted = true;
    sum += qty * price * factor;
    priced += 1;
  }
  return { sum, priced, unpriced, converted };
}

const round2 = (v: number) => Math.round(v * 100) / 100;
const skip = (why: string, linesSum: number | null = null): TotalsCheck => ({ ok: true, docTotal: null, linesTotal: linesSum, gapPct: null, basis: "", skipped: why, note: "" });

const BASIS_LABEL: Record<TotalsCheck["basis"], string> = {
  subtotal: "לפני מע״מ במסמך",
  total: "הסה״כ במסמך",
  total_less_vat: "הסה״כ במסמך בלי מע״מ",
  "": "הסכום במסמך",
};

/** ההשוואה עצמה: סכום השורות מול מה שבמסמך */
export function totalsCheck(lines: Line[], doc: DocTotals | undefined | null, opts: { foreign?: boolean } = {}): TotalsCheck {
  if (!doc || (doc.subtotal === undefined && doc.total === undefined && !doc.maybe?.length)) return skip("אין סכום במסמך");
  const { sum, priced, unpriced, converted } = linesTotal(lines);
  if (!priced) return skip("אין שורות עם כמות ומחיר");
  if (unpriced) return skip("יש שורה בלי מחיר", round2(sum));
  // מה שהמסמך אומר, לפי סדר העדיפות: לפני מע״מ; לתשלום פחות המע״מ שכתוב; לתשלום; לתשלום בלי 18% (לא בהזמנה מחו״ל)
  const targets: { value: number; basis: TotalsCheck["basis"] }[] = [];
  const add = (value: number | undefined, basis: TotalsCheck["basis"]) => {
    if (value !== undefined && Number.isFinite(value) && value > 0) targets.push({ value, basis });
  };
  add(doc.subtotal, "subtotal");
  if (doc.subtotal === undefined && doc.total !== undefined) {
    if (doc.vat !== undefined) add(doc.total - doc.vat, "total_less_vat");
    add(doc.total, "total");
    if (!opts.foreign && doc.vat === undefined) add(doc.total / (1 + IL_VAT_RATE), "total_less_vat");
  }
  const unsure = !targets.length;
  if (unsure) {
    for (const m of doc.maybe ?? []) {
      add(m, "total");
      if (!opts.foreign) add(m / (1 + IL_VAT_RATE), "total_less_vat");
    }
  }
  if (!targets.length) return skip("אין סכום במסמך", round2(sum));
  // מחיר לאלף: רק כשהמסמך או שורה אומרים "אלף". הקורא כבר אמר על השורות עצמן (יחידה / מחיר ל־1,000) — לא מנחשים מהסכום
  const thousand = !lines.some(statedBasis) && (Boolean(doc.perThousand) || lines.some((l) => PER_THOUSAND.test(`${l.description ?? ""} ${l.details ?? ""}`)));
  const sums = thousand ? [sum, sum / 1000, sum * 1000] : [sum];
  for (const target of targets) {
    for (const s of sums) {
      if (sameSum(s, target.value, Boolean(doc.exact))) {
        return { ok: true, docTotal: round2(target.value), linesTotal: round2(s), gapPct: Math.round(gapPct(s, target.value) * 100) / 100, basis: target.basis, ...(s === sum && !converted ? {} : { perThousand: true }), skipped: "", note: "" };
      }
    }
  }
  if (unsure) return skip("לא ברור איזה מספר במסמך הוא הסכום", round2(sum));
  if (thousand) return skip("מחיר לאלף: בסיס היחידה לא ברור", round2(sum));
  const target = targets[0]!;
  const gap = gapPct(sum, target.value);
  const note = `${TOTALS_NOTE} (${money(sum)}) שונה מ${BASIS_LABEL[target.basis]} (${money(target.value)}), פער ${gapText(gap)}%. לבדוק כמות ומחיר בכל שורה לפני הפתיחה`;
  return { ok: false, docTotal: round2(target.value), linesTotal: round2(sum), gapPct: Math.round(gap * 100) / 100, basis: target.basis, skipped: "", note };
}

/** הערה על סכום השורות מול המסמך (של הכלל הזה, של קריאת ה־AI או של custr) */
export function isTotalsNote(note: string): boolean {
  return note.trimStart().startsWith(TOTALS_NOTE);
}

/**
 * ההזמנה שנקראה עם תוצאת הבדיקה (totalsCheck) ועם ההערה ב־layoutNotes — פעם אחת: הערה קודמת על סכום השורות מוחלפת.
 * הסכומים של המסמך: מה שהקורא כבר מצא (docTotals), אחרת מהטקסט שניתן. אפשר לקרוא שוב אחרי שהשורות השתנו.
 */
export function withTotalsCheck<T extends Pick<PulledOrder, "lines"> & Partial<Pick<PulledOrder, "foreign" | "layoutNotes" | "docTotals" | "totalsCheck">>>(order: T, text = ""): T {
  const known = order.docTotals;
  const fromText = text ? docTotalsFromText(text) : undefined;
  const has = (d: DocTotals | undefined) => Boolean(d && (d.subtotal !== undefined || d.total !== undefined || d.maybe?.length));
  const doc: DocTotals | undefined = has(known) ? { ...known, perThousand: known?.perThousand || fromText?.perThousand || undefined } : fromText;
  const check = totalsCheck(order.lines, doc, { foreign: Boolean(order.foreign) });
  const kept = (order.layoutNotes ?? []).filter((n) => !isTotalsNote(n));
  const notes = check.note ? [...kept, check.note] : kept;
  const next: T = { ...order, totalsCheck: check };
  if (doc && has(doc)) next.docTotals = doc;
  if (order.layoutNotes || notes.length) next.layoutNotes = notes;
  return next;
}
