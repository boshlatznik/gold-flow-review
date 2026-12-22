/**
 * לקוח א (ח.פ. 519000061; נייר המכתבים של Frenkel-CD) — "הזמנת רכש 66xxxx" מ־Priority (תוכנית קליטת ההזמנות P2).
 *
 * שכבת הטקסט של הקובץ הפוכה במילים ("660080 'מס רכש הזמנת") והכמות נחתכת ברווח ("2 757.00"), ולכן הקורא הכללי לא מבין אותה.
 * עד 18.11.2026 הראש נקרא ב־AI ורק השורות מהקובץ. כאן הכל מהקובץ, בלי AI:
 * • ראש: מספר ההזמנה, תאריך ההזמנה, ח.פ. (הלקוח לפי הכרטיס), מספר הספק שלנו אצלם, ערך ההזמנה, מקום האספקה, והוראות האספקה הקבועות.
 * • שורות: rules/po-custa.ts (כמות, מחיר, תאריך לכל שורה, שם, פעולה, מספר המבלט שלהם כהערה). מספר הפריט של לקוח א, שבטקסט
 *   דבוק למספר השורה ("1109527-2609#02"), נשמר ב־customerItemCode; המק״ט נשאר "מק״ט של לקוח" (67066002), כמו עד היום.
 * • "הז. של לקוח" לכל שורה (rules/po-refs.ts). אין תאריך אספקה בראש: "31/12/25" שם הוא מילוי של התוכנה, לא תאריך.
 * • כמות ב"גל" היא גיליונות: unit = sheets.
 * • שתי שורות מחיר לאותו מוצר (הדפסה + גימור: אותו מק״ט ואותה כמות, מחיר שונה) מתאחדות לשורה אחת (בעלים, D2). הכמות נשארת
 *   כמו במסמך, המחיר = סך השורות חלקי הכמות (rules/unit-price.ts), והשורות המקוריות נשארות על השורה (mergedFrom / mergedLines):
 *   "ביטול איחוד" במסך ההזמנה מחזיר אותן. MERGE_AT_READ = false מחזיר את ההתנהגות הקודמת: שתי שורות, והמסך רק מציע לאחד.
 *
 * טהור: לא ניגש למסד, לא לרשת ולא לקובץ עצמו (רק לטקסט שלו).
 */
import type { PulledLine, PulledOrder } from "@/lib/mes/po-read";
import { custaLines, custaRowHeads } from "@/lib/mes/rules/po-custa";
import { custaCustomerPosFromText } from "@/lib/mes/rules/po-refs";
import { mergeSpecs } from "@/lib/mes/rules/po-spec";
import { mergedFields, mergedFromText, mergedUnitPrice, suggestMergeGroups, type MergeLine } from "@/lib/mes/rules/order-line-merge";
import type { PoDoc, PoTemplate } from "./types";

export const CUSTA_TAX_ID = "519000061";
const CUSTA_NAME = 'לקוח א בע"מ';

/** איחוד שורות המחיר של אותו מוצר כבר בקריאה (בעלים, D2). false — שתי שורות כמו במסמך, והמסך מציע לאחד */
export const MERGE_AT_READ = true;

const reversed = (text: string) => text.trim().split(/\s+/).reverse().join(" ");
const iso = (dd: string, mm: string, yy: string) => `${yy.length === 2 ? `20${yy}` : yy}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")}`;
const first = (text: string, ...patterns: RegExp[]): RegExpExecArray | null => {
  for (const p of patterns) {
    const m = p.exec(text);
    if (m) return m;
  }
  return null;
};

/** המסמך של לקוח א: הזמנת רכש שמספרה 66xxxx, עם העמודות של Priority (הטקסט הפוך במילים; גם בסדר הרגיל) */
function match(doc: PoDoc): boolean {
  const t = doc.text;
  if (!/custa|frenkel/i.test(t)) return false;
  return /66\d{4}\s*'מס\s+רכש\s+הזמנת|הזמנת\s+רכש\s+מס['׳]?\s*66\d{4}/.test(t) && /לקוח\s+של\s+\.הז|הז\.\s+של\s+לקוח/.test(t);
}

/** הוראות האספקה הקבועות שמודפסות בהזמנה (שעות קבלת סחורה, מספר הזמנה על התעודה, תעודת איכות) — כמו שהן, בסדר קריאה */
function notesOf(text: string): string {
  const rows = text.split("\n").map((r) => r.trim());
  const keep = rows.filter((r) => /לב\s+שימו$|הזמנתנו\s+מספר\s+לציין\s+חובה$|איכות\s+תעודת\s+לצרף\s+יש$/.test(r));
  return [...new Set(keep.map((r) => reversed(r).replace(/\s+([,.])/g, "$1").replace(/^\.\s*/, "")))].join("\n");
}

/** השורות מהטקסט, עם מספר הפריט של לקוח א, היחידה ו"הז. של לקוח" של כל שורה. null — לא הפריסה הזו */
function linesOf(text: string): PulledLine[] | null {
  const lines = custaLines(text);
  if (!lines) return null;
  const heads = custaRowHeads(text);
  const refs = custaCustomerPosFromText(text);
  if (heads.length !== lines.length) return null;
  return lines.map((line, i) => ({
    ...line,
    ...(heads[i]!.item ? { customerItemCode: heads[i]!.item } : {}),
    ...(heads[i]!.unit === "גל" ? { unit: "sheets" as const } : {}),
    ...(refs && refs.length === lines.length && refs[i] ? { customerPo: refs[i] } : {}),
  }));
}

function parse(doc: PoDoc): PulledOrder | null {
  const text = doc.text;
  const lines = linesOf(text);
  if (!lines) return null;
  const no = first(text, /(66\d{4})\s*'מס\s+רכש\s+הזמנת/, /הזמנת\s+רכש\s+מס['׳]?\s*(66\d{4})/);
  const opened = first(text, /(\d{1,2})\/(\d{1,2})\/(\d{2,4})\s*:\s*הזמנה\s+תאריך/, /תאריך\s+הזמנה\s*:\s*(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
  // "660080 'מס רכש הזמנת 301206": המספר שאחרי הכותרת הוא מספר הספק שלנו אצלם
  const supplier = first(text, /66\d{4}\s*'מס\s+רכש\s+הזמנת\s+(\d{4,7})(?!\d)/);
  const value = first(text, /הזמנה\s+ערך\s*([\d,]+\.\d{2})/, /ערך\s+הזמנה\s*:?\s*(?:ש["״']+ח\s*)?([\d,]+\.\d{2})/);
  const subtotal = value ? Number(value[1]!.replace(/,/g, "")) : 0;
  const place = first(text, /:אספקה\s+מקום(\S.*)$/m);
  const shipTo = place ? reversed(place[1]!) : "";
  return {
    customer: CUSTA_NAME,
    taxId: CUSTA_TAX_ID,
    contact: "",
    phone: "",
    email: "",
    address: "",
    city: "",
    orderNo: no?.[1] ?? "",
    openedOn: opened ? iso(opened[1]!, opened[2]!, opened[3]!) : "",
    // אין תאריך אספקה בראש (31/12/25 הוא מילוי של התוכנה): לכל שורה התאריך שלה
    dueDate: "",
    supplierNo: supplier?.[1] ?? "",
    docTitle: lines[0]?.description ?? "",
    endCustomer: "",
    notes: notesOf(text),
    lines,
    shipToName: "",
    shipToContact: "",
    shipToAddress: shipTo,
    shipToCity: /קיסריה/.test(shipTo) ? "קיסריה" : "",
    shipToPhone: "",
    supplierContact: "",
    supplierEmail: "",
    registryNote: "",
    ...(subtotal > 0 ? { docTotals: { subtotal } } : {}),
  };
}

const asMerge = (line: PulledLine): MergeLine => ({ itemCode: line.itemCode, description: line.description, details: line.details, qty: Number(line.qty) || 0, unitPrice: line.unitPrice, due: line.due });
const same = (values: (string | undefined)[]): string => (values.every((v) => v === values[0]) ? values[0] ?? "" : "");

/**
 * שורות מחיר של אותו מוצר → שורה אחת. רק כשאין ספק: אותו מק״ט ואותה כמות במחירים שונים (suggestMergeGroups — אותו כלל של
 * ההצעה במסך), ולכל השורות מחיר. אותו פריט באותו מחיר בכמה תאריכים הוא אספקות, ולא מתאחד. שורה שכבר אוחדה לא מתאחדת שוב.
 */
export function mergeOperationLines(order: PulledOrder): PulledOrder {
  const open = order.lines.map((line, i) => ({ line, i })).filter(({ line }) => !line.mergedLines);
  const nameOf = (line: PulledLine) => line.itemCode.trim() || line.description.trim();
  // שורה של אותו מוצר ואותה כמות בלי מחיר: הסך היה יוצא חסר בלי שרואים — לא מאחדים את הקבוצה (כמו בחלון האיחוד)
  const unpriced = (g: number[]) => order.lines.some((line, i) => !g.includes(i) && !line.unitPrice.trim() && nameOf(line) === nameOf(order.lines[g[0]!]!) && Number(line.qty) === Number(order.lines[g[0]!]!.qty));
  const groups = suggestMergeGroups(open.map(({ line }) => asMerge(line))).map((g) => g.map((k) => open[k]!.i)).filter((g) => !unpriced(g));
  if (!groups.length) return order;
  const firstOf = new Map(groups.map((g) => [g[0]!, g]));
  const dropped = new Set(groups.flatMap((g) => g.slice(1)));
  const lines: PulledLine[] = [];
  order.lines.forEach((line, i) => {
    if (dropped.has(i)) return;
    const group = firstOf.get(i);
    if (!group) return void lines.push(line);
    const parts = group.map((k) => order.lines[k]!);
    const f = mergedFields(parts.map(asMerge));
    const qty = Number(parts[0]!.qty) || 0;
    const spec = mergeSpecs(parts.map((p) => p.spec));
    const customerPo = same(parts.map((p) => p.customerPo));
    const customerItemCode = same(parts.map((p) => p.customerItemCode));
    const unit = parts.every((p) => p.unit === parts[0]!.unit) ? parts[0]!.unit : undefined;
    lines.push({
      itemCode: f.itemCode || line.itemCode,
      barcode: line.barcode,
      description: f.description,
      qty: parts[0]!.qty,
      unitPrice: mergedUnitPrice(f.total, qty),
      due: f.due,
      details: f.details,
      lineTotal: f.total.toFixed(2),
      mergedFrom: mergedFromText(parts.map(asMerge)),
      mergedLines: parts,
      ...(customerPo ? { customerPo } : {}),
      ...(customerItemCode ? { customerItemCode } : {}),
      ...(unit ? { unit } : {}),
      ...(Object.keys(spec).length ? { spec } : {}),
    });
  });
  return { ...order, lines, docTitle: order.docTitle || lines[0]?.description || "" };
}

/**
 * "הז. של לקוח" לפי המיקום בעמוד (ערך שכולו ספרות דבוק בטקסט למק״ט ולא ניתן להפרדה ממנו): ערך לכל שורה של המסמך, לפי הסדר.
 * שורה מאוחדת לוקחת את הערך של השורות שלה כשהוא אחד. מספר ערכים שלא מתאים למספר השורות במסמך — לא משייכים.
 */
export function custaRefsByPlace(order: PulledOrder, refs: string[] | null): PulledOrder {
  const documentLines = order.lines.reduce((n, line) => n + (line.mergedLines?.length ?? 1), 0);
  if (!refs || refs.length !== documentLines || !refs.some(Boolean)) return order;
  let at = 0;
  const lines = order.lines.map((line) => {
    const mine = refs.slice(at, at + (line.mergedLines?.length ?? 1));
    at += mine.length;
    const parts = line.mergedLines?.map((part, k) => (mine[k] ? { ...part, customerPo: mine[k] } : part));
    const ref = same(mine);
    // ערך שכולו ספרות נדבק בטקסט לסוף המק״ט ("67066011281026"): המיקום בעמוד אומר מה שייך למה, והמק״ט חוזר להיות המק״ט
    const code = (itemCode: string, glued: string) => (/^\d+$/.test(glued) && itemCode.length > glued.length && itemCode.endsWith(glued) ? itemCode.slice(0, -glued.length) : itemCode);
    const fixedParts = parts?.map((part, k) => ({ ...part, itemCode: code(part.itemCode, mine[k] ?? "") }));
    return { ...line, itemCode: code(line.itemCode, ref || mine[0] || ""), ...(fixedParts ? { mergedLines: fixedParts } : {}), ...(ref ? { customerPo: ref } : {}) };
  });
  return { ...order, lines };
}

export const custaTemplate: PoTemplate = {
  id: "custa",
  name: "לקוח א",
  taxIds: [CUSTA_TAX_ID],
  match,
  parse,
  normalize: (order) => (MERGE_AT_READ ? mergeOperationLines(order) : order),
};
