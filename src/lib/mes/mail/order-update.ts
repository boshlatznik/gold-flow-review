/**
 * הזמנה מהמייל שהמספר שלה כבר קיים אצל אותו לקוח (תוכנית הקליטה P1-8, 18.11.2026): לא "כפילות חסומה" אלא אחת משתיים —
 *   • already_open — אותן שורות: ההזמנה כבר נפתחה (שליחה חוזרת / העברה מתיבה אחרת). מוצג עם הפקעות שלה.
 *   • update — משהו השתנה (כמות, תאריך, פריט שנוסף או ירד, ובין שני מסמכים גם מחיר וברקוד), או שהנושא אומר עדכון / ביטול.
 *     ההבדלים מוצגים שורה־שורה. שום דבר לא נכתב לבד: משנים בחלון "שינוי הזמנה".
 *
 * כאן רק הכללים (בלי מסד ובלי מסך): סימני הנושא, מספר ההזמנה בלי הסימן, ההשוואה עצמה וההכרעה.
 * הטעינה מהמסד: order-update.server.ts.
 *
 * על מה ההשוואה סלחנית, ולמה:
 *   • מק״ט בכתיב אחר הוא אותו פריט (rules/item-key.ts); מק״ט שונה עם אותו תיאור — אותה שורה (מק״ט שתוקן אחרי הקריאה).
 *   • שורה מאוחדת (בעלים D2: הדפסה + גימור בשורה אחת, spec.mergedFrom): שורות המסמך של אותו פריט מושוות לפירוט המקורי שנשמר.
 *   • תאריך: גם התאריך המקורי וגם "תאריך אספקה מבוקש" נחשבים; תאריך במסמך שקדם לפתיחת ההזמנה (עבר / ממלא מקום) לא נחשב שינוי;
 *     הזמנה ב"ממתין ללא תאריך" — לא משווים. מול שורות המערכת לא משווים מחיר: יש לקוחות שהמחיר אצלנו שונה מהמסמך במכוון (custr).
 */
import { sameItem } from "@/lib/mes/rules/item-key";
import { mergeTotal, mergedUnitPrice, suggestMergeGroups } from "@/lib/mes/rules/order-line-merge";
import { fmtDate } from "@/lib/mes/rules/dates";
import { normOrderNo } from "./duplicates";

export type UpdateKind = "already_open" | "update";
/** change — עדכון / תיקון / Rev · cancel — ביטול / מבוטל · repeat — "חוזר" · recall — ביטול שליחה של המייל (לא של ההזמנה) */
export type UpdateMarker = "change" | "cancel" | "repeat" | "recall";
export type DiffField = "qty" | "due" | "item" | "price" | "barcode" | "cancel";

export type LineDiff = {
  /** הפריט במילים: מק״ט, ואם אין — התיאור */
  line: string;
  /** הפקע של השורה במערכת ("" לשורה חדשה, ולהשוואה בין מסמכים) */
  jobNo: string;
  field: DiffField;
  change: "changed" | "added" | "removed";
  old: string;
  new: string;
};

/** שורה מוכנה להשוואה. dues: התאריכים שנחשבים "אותו תאריך" (הראשון הוא המוצג) */
export type CmpLine = {
  jobNo: string;
  itemCode: string;
  description: string;
  qty: number;
  dues: string[];
  unitPrice: string;
  barcode: string;
  /** יום פתיחת ההזמנה (YYYY-MM-DD) — תאריך מסמך שלפניו לא נחשב שינוי */
  openedOn: string;
  waiting: boolean;
  /** הפירוט המקורי של שורה מאוחדת (mergedFromText) */
  mergedFrom: string;
};

type DocLine = { itemCode: string; barcode: string; description: string; qty: string; unitPrice: string; due: string; mergedFrom?: string };

export type KnownJob = { jobNo: string; screen: "open" | "release" | "floor" | "done"; itemCode: string; qty: number };

export type OrderUpdate = {
  kind: UpdateKind;
  /** המספר כמו שהוא שמור אצלנו */
  orderNo: string;
  customer: string;
  /** finished — כל הפקעות של ההזמנה הסתיימו */
  state: "open" | "finished";
  jobs: KnownJob[];
  diffs: LineDiff[];
  markers: UpdateMarker[];
  /**
   * מול מה נמדד: document — מסמך קודם של אותה הזמנה שכבר התקבל · order — שורות ההזמנה במערכת ·
   * die — אין מספר הזמנה במייל, והעבודה נמצאה לפי המבלט (thread-jobs.server.ts dieKnown) ·
   * content — אין אצלנו הזמנה במספר הזה, והעבודה נמצאה לפי התוכן: אותו לקוח, אותם פריטים / מבלט ואותן כמויות (content-match.ts)
   */
  basis: "document" | "order" | "die" | "content";
  /** basis = content: הטקסט שבשדה "הזמנת לקוח" של הפקעות מפנה למייל הזה (תאריך / שולח) — כפילות ודאית */
  sure?: boolean;
  summary: string;
  /** ההבדלים במילים, ליומן */
  text: string;
};

const RECALL = /^\s*recall\s*:|ביטול\s+שליחה|(?<![a-z])recall(?![a-z])/i;
const CHANGE = /עדכון|מעודכנ|תיקון|מתוקנ|(?<![a-z])rev(?:ision|ised)?(?![a-z])|(?<![a-z])updated?(?![a-z])|(?<![a-z])amend(?:ed|ment)?(?![a-z])/i;
const CANCEL = /ביטול|מבוטל|לבטל|(?<![a-z])cancel(?:led|ed|lation)?(?![a-z])/i;
const REPEAT = /חוזר(?:ת)?(?![א-ת])/;

/** סימני העדכון שבנושא, במספר ההזמנה ובשם הקובץ. סימן לבדו לא מחליט: ההשוואה מחליטה */
export function updateMarkers(...texts: string[]): UpdateMarker[] {
  const all = texts.filter(Boolean).join("\n");
  const out: UpdateMarker[] = [];
  const recall = RECALL.test(all);
  if (CHANGE.test(all)) out.push("change");
  // "ביטול שליחה" (Recall של Outlook) מבטל את המייל, לא את ההזמנה
  if (CANCEL.test(all.replace(/ביטול\s+שליחה/g, " "))) out.push("cancel");
  if (REPEAT.test(all)) out.push("repeat");
  if (recall) out.push("recall");
  return out;
}

const NO_MARK = /[\s\-–—_/(]*(?:חוזרת?|עדכון|מעודכנת?|תיקון|מתוקנת?|מבוטלת?|ביטול|rev(?:ision|ised)?\.?\s*[a-z0-9]?|updated?|cancel(?:led|ed)?)\s*\)?\s*$/i;

/** מספר ההזמנה בלי הסימן שנדבק אליו ("1734- חוזר" → 1734, "PO26000096 עדכון" → po26000096), מנורמל כמו normOrderNo */
export function baseOrderNo(orderNo: string): string {
  let s = String(orderNo ?? "").trim();
  for (let i = 0; i < 4; i += 1) {
    const next = s.replace(NO_MARK, "").trim();
    // מספר שכולו סימן ("עדכון") — לא מספר
    if (next === s || !next) break;
    s = next;
  }
  return normOrderNo(s);
}

const plain = (v: string) => String(v ?? "").toLowerCase().replace(/["״'׳.,:;()\s-]+/g, " ").trim();
const code = (v: string) => {
  const c = String(v ?? "").trim();
  return c === "—" ? "" : c;
};
const num = (v: string | number) => Number(String(v ?? "").replace(/[^\d.]/g, "")) || 0;
const digits = (v: string) => String(v ?? "").replace(/\D/g, "");
const he = (n: number) => new Intl.NumberFormat("he-IL").format(n);
const day = (iso: string) => (/^\d{4}-\d{2}-\d{2}$/.test(iso) ? fmtDate(iso) : iso);
const label = (l: Pick<CmpLine, "itemCode" | "description">) => code(l.itemCode) || l.description.trim().slice(0, 60) || "—";

/** אותו פריט: מק״ט באותו כתיב או בכתיב אחר; בלי מק״ט באחד הצדדים — אותו תיאור */
function sameCode(a: CmpLine, b: CmpLine): boolean {
  return Boolean(code(a.itemCode)) && Boolean(code(b.itemCode)) && sameItem(code(a.itemCode), code(b.itemCode));
}
function sameText(a: CmpLine, b: CmpLine): boolean {
  return Boolean(plain(a.description)) && plain(a.description) === plain(b.description);
}
const sameLine = (a: CmpLine, b: CmpLine) => sameCode(a, b) || sameText(a, b);

/** התאריך של המסמך אינו שינוי מול מה שבמערכת */
function dateOk(base: CmpLine, incoming: CmpLine): boolean {
  const due = incoming.dues[0] ?? "";
  if (!due || base.waiting) return true;
  if (base.dues.includes(due)) return true;
  return Boolean(base.openedOn) && due < base.openedOn;
}

/** שורת מסמך להשוואה. headerDue: תאריך ראש המסמך, לשורה בלי תאריך משלה */
export function docLines(lines: DocLine[], headerDue = ""): CmpLine[] {
  return lines
    .filter((l) => code(l.itemCode) || l.description.trim())
    .map((l) => ({
      jobNo: "",
      itemCode: code(l.itemCode),
      description: l.description ?? "",
      qty: num(l.qty),
      dues: [l.due || headerDue].filter(Boolean),
      unitPrice: String(l.unitPrice ?? "").trim(),
      barcode: l.barcode ?? "",
      openedOn: "",
      waiting: false,
      // שורת מסמך שאוחדה משורות רכיבים לפי הכלל של הלקוח (po-templates, לקוח ב)
      mergedFrom: String(l.mergedFrom ?? ""),
    }));
}

/**
 * הפירוט המקורי של שורה מאוחדת (mergedFromText): כמות, מחיר ותאריך של כל שורה של הלקוח.
 * נקרא מסוף השורה, ופסיק הוא מפריד אלפים ולא מפריד שדות. null — לא בפורמט הזה (נכתב ידנית): לא מנחשים.
 */
export function parseMergedFrom(raw: string): { qty: number; unitPrice: string; due: string }[] | null {
  const rows = String(raw ?? "").split("\n").map((r) => r.trim()).filter(Boolean);
  if (!rows.length) return null;
  const out: { qty: number; unitPrice: string; due: string }[] = [];
  for (const row of rows) {
    // תאריך: DD/MM/YYYY (מ־16.12.2026) או DD.MM.YYYY (שורות שנשמרו לפני)
    const m = / · ([\d,]+(?:\.\d+)?)(?: × ([\d.]+) = [\d,.]+)?(?: · (\d{2})[./](\d{2})[./](\d{4}))?$/.exec(row);
    if (!m) return null;
    out.push({ qty: Number(m[1]!.replace(/,/g, "")), unitPrice: m[2] ?? "", due: m[3] ? `${m[5]}-${m[4]}-${m[3]}` : "" });
  }
  return out;
}

const latest = (lines: CmpLine[]) => lines.map((l) => l.dues[0] ?? "").filter(Boolean).sort().at(-1) ?? "";
const sorted = (list: number[]) => [...list].sort((a, b) => a - b);

/**
 * שורות המסמך של פריט שאצלנו הוא שורה מאוחדת: אם הן הפירוט המקורי שנשמר — הן השורה שלנו (אותה כמות).
 * אחרת ההבדל בכמויות נרשם כאן, והשורות יוצאות מההשוואה הרגילה.
 */
function foldMerged(base: CmpLine[], incoming: CmpLine[], diffs: LineDiff[]): CmpLine[] {
  let rest = incoming;
  for (const b of base) {
    if (!b.mergedFrom.trim()) continue;
    const group = rest.filter((l) => sameLine(b, l));
    if (!group.length) continue;
    // שורת המסמך עצמה כבר אוחדה לפי הכלל של הלקוח (po-templates, לקוח ב): היא השורה שלנו, ומושווית כרגיל — כמות מול כמות
    if (group.length === 1 && group[0]!.mergedFrom.trim()) continue;
    const originals = parseMergedFrom(b.mergedFrom);
    const alone = base.filter((x) => sameLine(b, x)).length === 1;
    const fold = (lines: CmpLine[], qty: number) => {
      rest = [...rest.filter((l) => !lines.includes(l)), { ...lines[0]!, qty, dues: [latest(lines)].filter(Boolean), unitPrice: "" }];
    };
    if (originals) {
      // השורות של הלקוח שמהן נבנתה השורה שלנו: אחת־אחת, לפי כמות (ותאריך כשיש)
      const pool = [...group];
      const picked: CmpLine[] = [];
      for (const o of originals) {
        let at = pool.findIndex((l) => l.qty === o.qty && (!o.due || !l.dues[0] || l.dues[0] === o.due));
        if (at < 0) at = pool.findIndex((l) => l.qty === o.qty);
        if (at >= 0) picked.push(...pool.splice(at, 1));
      }
      if (picked.length === originals.length && (!alone || !pool.length)) {
        // אותן שורות של הלקוח: הכמות שלנו (אולי ביחידות ולא בגיליונות) נשארת כמו שהיא
        fold(picked, b.qty);
      } else if (alone) {
        const was = sorted(originals.map((o) => o.qty));
        const got = sorted(group.map((l) => l.qty));
        diffs.push({ line: label(b), jobNo: b.jobNo, field: "qty", change: "changed", old: was.map(he).join(" + "), new: got.map(he).join(" + ") });
        fold(group, b.qty);
      }
      continue;
    }
    // פירוט שלא נקרא (נכתב ידנית): שורות המסמך באותה כמות הן שורה אחת, והכמות מושווית כרגיל
    if (alone && group.every((l) => l.qty === group[0]!.qty)) fold(group, group[0]!.qty);
  }
  return rest;
}

/** אותו פריט באותה כמות במחירים שונים (הדפסה + גימור) מול פחות שורות אצלנו: שורה אחת, כמו שמאחדים בפתיחה */
function foldPairs(base: CmpLine[], incoming: CmpLine[]): CmpLine[] {
  const groups = suggestMergeGroups(incoming.map((l) => ({ itemCode: code(l.itemCode), description: l.description, qty: l.qty, unitPrice: l.unitPrice })));
  let out = incoming;
  for (const group of groups) {
    const lines = group.map((i) => incoming[i]!);
    const have = base.filter((b) => sameLine(b, lines[0]!) && b.qty === lines[0]!.qty).length;
    if (have >= lines.length) continue;
    const total = mergeTotal(lines.map((l) => ({ qty: l.qty, unitPrice: l.unitPrice })));
    const merged: CmpLine = { ...lines[0]!, dues: [latest(lines)].filter(Boolean), unitPrice: mergedUnitPrice(total, lines[0]!.qty) };
    out = [...out.filter((l) => !lines.includes(l)), merged];
  }
  return out;
}

/**
 * פריט שמופיע במסמך בכמה שורות ואצלנו בשורה אחת שהיא הסכום שלהן (אדנים: BXYESH006 7,000 + 7,000 נפתח כ־14,000):
 * אותה שורה, לא "כמות שהשתנתה ושורה חדשה".
 */
function foldSummed(base: CmpLine[], incoming: CmpLine[]): CmpLine[] {
  let out = incoming;
  for (const b of base) {
    if (b.mergedFrom.trim() || base.filter((x) => sameLine(b, x)).length !== 1) continue;
    const group = out.filter((l) => sameLine(b, l));
    if (group.length < 2 || group.reduce((sum, l) => sum + l.qty, 0) !== b.qty) continue;
    out = [...out.filter((l) => !group.includes(l)), { ...group[0]!, qty: b.qty, dues: [latest(group)].filter(Boolean) }];
  }
  return out;
}

/**
 * ההשוואה. base — מה שיש (שורות ההזמנה, או מסמך קודם); incoming — המסמך שהגיע.
 * price / barcode: רק בין שני מסמכים. ריק = זהה.
 */
export function compareLines(baseLines: CmpLine[], incomingLines: CmpLine[], opts: { price?: boolean; barcode?: boolean } = {}): LineDiff[] {
  const diffs: LineDiff[] = [];
  const base = baseLines;
  const incoming = foldSummed(base, foldPairs(base, foldMerged(base, incomingLines, diffs)));
  const pairs: [CmpLine, CmpLine][] = [];
  const left = new Set(base);
  const free = new Set(incoming);
  // מהמדויק לרופף: קודם מק״ט + כמות + תאריך, ורק בסוף תיאור בלבד — כך אותו פריט בכמה תאריכים מוצא את השורה שלו
  const passes: ((b: CmpLine, i: CmpLine) => boolean)[] = [
    (b, i) => sameCode(b, i) && b.qty === i.qty && dateOk(b, i),
    (b, i) => sameCode(b, i) && b.qty === i.qty,
    (b, i) => sameCode(b, i) && dateOk(b, i),
    (b, i) => sameCode(b, i),
    (b, i) => sameText(b, i) && b.qty === i.qty && dateOk(b, i),
    (b, i) => sameText(b, i) && b.qty === i.qty,
    (b, i) => sameText(b, i),
  ];
  for (const fits of passes) {
    for (const b of base) {
      if (!left.has(b)) continue;
      const hit = incoming.find((i) => free.has(i) && fits(b, i));
      if (!hit) continue;
      left.delete(b);
      free.delete(hit);
      pairs.push([b, hit]);
    }
  }
  for (const [b, i] of pairs) {
    const at = { line: label(b), jobNo: b.jobNo, change: "changed" as const };
    if (b.qty !== i.qty) diffs.push({ ...at, field: "qty", old: he(b.qty), new: he(i.qty) });
    if (!dateOk(b, i)) diffs.push({ ...at, field: "due", old: day(b.dues[0] ?? ""), new: day(i.dues[0] ?? "") });
    if (opts.price && b.unitPrice && i.unitPrice && Math.abs(Number(b.unitPrice) - Number(i.unitPrice)) > 1e-6) {
      diffs.push({ ...at, field: "price", old: b.unitPrice, new: i.unitPrice });
    }
    if (opts.barcode && digits(b.barcode) && digits(i.barcode) && digits(b.barcode) !== digits(i.barcode)) {
      diffs.push({ ...at, field: "barcode", old: b.barcode, new: i.barcode });
    }
  }
  const what = (l: CmpLine) => `${label(l)} × ${he(l.qty)}${l.dues[0] ? ` · ${day(l.dues[0])}` : ""}`;
  for (const b of base) if (left.has(b)) diffs.push({ line: label(b), jobNo: b.jobNo, field: "item", change: "removed", old: what(b), new: "" });
  for (const i of incoming) if (free.has(i)) diffs.push({ line: label(i), jobNo: "", field: "item", change: "added", old: "", new: what(i) });
  return diffs;
}

const FIELD: Record<DiffField, string> = { qty: "כמות", due: "תאריך אספקה", item: "פריט", price: "מחיר ליחידה", barcode: "ברקוד", cancel: "ביטול" };

/** ההבדלים במילים: "כמות BOX-1: 3,000 → 5,000; שורה חדשה: BOX-2 × 500" */
export function diffText(diffs: LineDiff[]): string {
  return diffs
    .map((d) =>
      d.field === "cancel"
        ? "הלקוח מבקש לבטל את ההזמנה"
        : d.change === "added"
          ? `שורה חדשה: ${d.new}`
          : d.change === "removed"
            ? `שורה שירדה: ${d.old}${d.jobNo ? ` (פקע ${d.jobNo})` : ""}`
            : `${FIELD[d.field]} ${d.line}${d.jobNo ? ` (פקע ${d.jobNo})` : ""}: ${d.old} → ${d.new}`,
    )
    .join("; ");
}

export type KnownInput = {
  /** המספר השמור אצלנו, הלקוח, הפקעות והשורות החיות (לא מבוטלות, לא חומר עזר) */
  orderNo: string;
  customer: string;
  state: "open" | "finished";
  jobs: KnownJob[];
  lines: CmpLine[];
  /** מסמכים קודמים של אותה הזמנה שכבר התקבלו במייל (החדש ראשון). pendingUpdate: עדכון שעוד מחכה בתור */
  earlier: { lines: CmpLine[]; pendingUpdate: boolean }[];
};

/**
 * ההכרעה. incoming — שורות המסמך שהגיע (בלי חומרי עזר). null — אין מה להשוות (המסמך לא נקרא לשורות):
 * נשאר במסלול הכפילות הרגיל, שחוסם עד החלטה.
 */
export function decideUpdate(known: KnownInput, incoming: CmpLine[], markers: UpdateMarker[]): OrderUpdate | null {
  if (!known.lines.length || !incoming.length) return null;
  // "חוזר" על הזמנה שכל הפקעות שלה הסתיימו: הזמנה חוזרת באותו מספר, לא שליחה חוזרת — נשארת הזמנה חדשה (השמירה תבקש סיומת למספר)
  if (known.state === "finished" && markers.includes("repeat")) return null;
  // אותו מסמך בדיוק כבר התקבל: שליחה חוזרת, גם אם מאז שינו אצלנו תאריך או כמות.
  // מסמך זהה לעדכון שעוד מחכה בתור אינו "כבר נפתחה": העדכון עוד לא נעשה
  const same = known.earlier.some((doc) => !doc.pendingUpdate && compareLines(doc.lines, incoming, { price: true, barcode: true }).length === 0);
  let diffs: LineDiff[] = [];
  let basis: OrderUpdate["basis"] = same ? "document" : "order";
  if (!same) {
    diffs = compareLines(known.lines, incoming);
    // השורות כמו במערכת, אבל מול המסמך הקודם השתנה מחיר או ברקוד
    const last = known.earlier.find((doc) => !doc.pendingUpdate);
    if (!diffs.length && last) {
      diffs = compareLines(last.lines, incoming, { price: true, barcode: true }).filter((d) => d.field === "price" || d.field === "barcode");
      if (diffs.length) basis = "document";
    }
  }
  if (markers.includes("cancel")) {
    diffs = [{ line: known.orderNo, jobNo: "", field: "cancel", change: "changed", old: "", new: "" }, ...diffs];
  }
  const kind: UpdateKind = diffs.length || markers.includes("change") ? "update" : "already_open";
  const jobsText = known.jobs.length ? ` · ${known.jobs.length === 1 ? "פקע" : "פקעות"} ${known.jobs.map((j) => j.jobNo).slice(0, 8).join(", ")}${known.jobs.length > 8 ? "…" : ""}` : "";
  const who = known.customer ? ` של ${known.customer}` : "";
  const said = diffText(diffs);
  const text =
    kind === "already_open"
      ? `אותן שורות${same ? " כמו במסמך שכבר התקבל" : " כמו בהזמנה"}${known.state === "finished" ? " · כל הפקעות הסתיימו" : ""}`
      : said || "הנושא מציין עדכון, ובשורות (מק״ט, כמות, תאריך) לא נמצא הבדל — לבדוק ברקוד, פרטים והערות במסמך";
  const summary =
    kind === "already_open"
      ? `כבר נפתחה: הזמנה ${known.orderNo}${who}${jobsText}`
      : `עדכון להזמנה ${known.orderNo}${who}${jobsText} · ${diffs.length ? `${diffs.length} ${diffs.length === 1 ? "שינוי" : "שינויים"}: ${said}` : text}`;
  return { kind, orderNo: known.orderNo, customer: known.customer, state: known.state, jobs: known.jobs, diffs, markers, basis, summary: summary.slice(0, 600), text: text.slice(0, 900) };
}
