/**
 * המספרים הנוספים שעל הזמנת הלקוח, מעבר למספר ההזמנה עצמו (orders.order_no / spec.poRef):
 *   • customerPo — ההזמנה של הלקוח של הלקוח: לקוח א "הז. של לקוח" (לכל שורה), custr "CUSTOMER PO#".
 *   • reference  — אסמכתה מהמסמך: לקוח ד "מספרכם", לקוח י "משויך להזמנה", לקוח לז הזמנה פנימית, custr "PCX#".
 * עד 18.11.2026 שני השדות נשארו ריקים ב־85 מתוך 85 הזמנות שנבדקו.
 *
 * מספר ההזמנה עצמו לא נכנס לאף אחד מהם: שדה שחוזר על מספר ההזמנה לא אומר כלום, ומסתיר שהמסמך לא נקרא.
 *
 * לא עושה: לא קורא קובץ ולא ניגש למסד. טקסט או פריטי טקסט עם מיקום נכנסים, מספרים יוצאים.
 */
import type { PulledLine, PulledOrder } from "@/lib/mes/po-read";
import { orderNoKey } from "@/lib/mes/rules/order-no-match";

/** פריט טקסט עם מיקום (pdf-layout.ts TextItem) */
export type RefItem = { page: number; x: number; y: number; w: number; s: string };
export type Refs = { customerPo: string; reference: string };

/** מספר להשוואה, כמו מספר הזמנה (rules/order-no-match): PO-0660391 = 660391. מספר קצר מדי למפתח — כמו שהוא, בלי סימנים */
function normRef(value: string): string {
  return orderNoKey(value) || String(value ?? "").toLowerCase().replace(/[^a-z0-9א-ת]/g, "");
}

/** ערך של אסמכתה: אות או ספרה ראשונה, לפחות ספרה אחת, בלי רווחים */
const VALUE = "[A-Za-z0-9][A-Za-z0-9/_.#-]{2,29}";
/** יש ספרה, וזה לא תאריך (15/11/26) */
const hasDigit = (v: string) => /\d/.test(v) && !/^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/.test(v);
const tidy = (v: string) => v.replace(/[.,;:]+$/, "").trim();

/**
 * ערך שליד תווית. שכבת הטקסט של PDF בעברית יוצאת בשני הסדרים: "מספרכם: 0000023472", וגם הפוך ("0000023472 :מספרכם",
 * והמילים של התווית עצמה בסדר הפוך: "2106496 :להזמנה משויך"). not — מה שאסור שיבוא אחרי התווית.
 */
function labelled(text: string, words: string[], not = ""): string {
  // באותה שורה בלבד: מספר בשורה הבאה שייך בדרך כלל לשדה אחר
  const sep = "[ \\t]*[:：#.'׳]?[ \\t]*";
  const forward = words.join("\\s+");
  const backward = [...words].reverse().join("\\s+");
  const after = new RegExp(`(?:^|[^א-ת\\w])${forward}${not ? `(?![ \\t]*${not})` : ""}${sep}(${VALUE})(?![A-Za-z0-9])`, "i").exec(text)?.[1] ?? "";
  if (after && hasDigit(after)) return tidy(after);
  const before = new RegExp(`(?:^|[^A-Za-z0-9/_.#-])(${VALUE})${sep}${backward}(?![א-ת\\w])`, "i").exec(text)?.[1] ?? "";
  return before && hasDigit(before) ? tidy(before) : "";
}

/**
 * האסמכתאות שכתובות ליד תווית בטקסט המסמך. מה ששווה למספר ההזמנה — לא נלקח.
 * עמודה בטבלה (לקוח א "הז. של לקוח") לא כאן: התווית שם היא כותרת עמודה, והערך בשורות (custaCustomerPos).
 */
export function pullRefs(text: string, orderNo = ""): Refs {
  const own = normRef(orderNo);
  const keep = (v: string) => (v && normRef(v) !== own ? v : "");
  const customerPo = keep(labelled(text, ["CUSTOMER", "PO"]));
  const reference = [
    // לקוח ד (NextERP): "מספרכם" — לא "מספרכם אצלנו", שהוא מספר הספק
    labelled(text, ["מספרכם"], "אצלנו"),
    // לקוח י / CUSTJ: "משויך להזמנה"
    labelled(text, ["משויך", "להזמנה"]),
    // לקוח לז: ההזמנה הפנימית שלהם
    labelled(text, ["הזמנה", "פנימית"]) || labelled(text, ["Internal", "order"]),
  ]
    .map(keep)
    .filter((v, i, all) => v && normRef(v) !== normRef(customerPo) && all.findIndex((x) => normRef(x) === normRef(v)) === i)
    .join(" · ");
  return { customerPo, reference };
}

/** כמו pullRefs, אבל רק השדות שנמצאו — כדי לא להוסיף מפתחות ריקים להזמנה שנקראה */
export function foundRefs(text: string, orderNo = ""): Partial<Refs> {
  const refs = pullRefs(text, orderNo);
  return { ...(refs.customerPo ? { customerPo: refs.customerPo } : {}), ...(refs.reference ? { reference: refs.reference } : {}) };
}

/* ───────────── לקוח א: העמודה "הז. של לקוח" ───────────── */

/** מספר הפריט של לקוח א בתחילת שורת הזמנה: 109527-2609#02 */
const CUSTA_ITEM = /^\d{6}-\d{4}#\d{2}$/;

/** תאי הכותרת בשורה אחת: מילים שהרווח ביניהן קטן (עד 5 נק׳) הן תא אחד */
function headerCells(row: RefItem[]): { from: number; to: number; words: string[] }[] {
  const cells: { from: number; to: number; words: string[] }[] = [];
  for (const item of [...row].sort((a, b) => a.x - b.x)) {
    const last = cells[cells.length - 1];
    if (last && item.x - last.to <= 5) {
      last.to = Math.max(last.to, item.x + item.w);
      last.words.push(item.s);
    } else cells.push({ from: item.x, to: item.x + item.w, words: [item.s] });
  }
  return cells;
}

/**
 * לקוח א לפי מיקום: לכל שורת הזמנה — מה שמודפס מתחת לכותרת "הז. של לקוח" (PO26PV001789, P38340, 281026). ריק = אין בשורה.
 * בשכבת הטקסט הערך דבוק למק״ט של הלקוח ("67066002PO2639005900"), ומספר שכולו ספרות אי אפשר להפריד שם — לכן לפי מיקום.
 * null = לא הטבלה הזו.
 */
export function custaCustomerPos(items: RefItem[]): string[] | null {
  const out: string[] = [];
  let seen = false;
  for (const page of [...new Set(items.map((i) => i.page))]) {
    const onPage = items.filter((i) => i.page === page);
    const mark = onPage.find((i) => i.s === "הז" || i.s === "הז." || /^הז\.?\s*(של\s*)?לקוח$/.test(i.s));
    if (!mark) continue;
    const cells = headerCells(onPage.filter((i) => Math.abs(i.y - mark.y) <= 3));
    const own = cells.find((c) => mark.x >= c.from - 1 && mark.x <= c.to + 1 && c.words.some((w) => /לקוח/.test(w)));
    if (!own) continue;
    seen = true;
    const center = (c: { from: number; to: number }) => (c.from + c.to) / 2;
    for (const head of onPage.filter((i) => CUSTA_ITEM.test(i.s) && i.y > mark.y).sort((a, b) => a.y - b.y)) {
      const cell = onPage
        .filter((i) => Math.abs(i.y - head.y) <= 4 && i !== head && /^[A-Za-z0-9][A-Za-z0-9/_.#-]{2,29}$/.test(i.s) && hasDigit(i.s))
        // התא של הפריט: הכותרת הקרובה ביותר למרכז שלו היא "הז. של לקוח", ולא העמודות השכנות (מק״ט של לקוח, ת. אספקה)
        .filter((i) => {
          const mid = i.x + i.w / 2;
          const nearest = cells.reduce((best, c) => (Math.abs(center(c) - mid) < Math.abs(center(best) - mid) ? c : best), cells[0]!);
          return nearest === own;
        })
        .sort((a, b) => a.x - b.x);
      out.push(cell.map((i) => i.s).join(""));
    }
  }
  return seen ? out : null;
}

/** שורת הזמנה של לקוח א בשכבת הטקסט (כמו rules/po-custa.ts ROW), עם מה שדבוק אחרי המק״ט של הלקוח */
const CUSTA_TEXT_ROW = /^\d{1,2}\d{6}-\d{4}#\d{2}\d{2}\/\d{2}\/\d{2}[\d ,]+\.\d{2}[^\d\s]+[\d,]+\.\d{2} \d+\.\d{2,4} \/ \S+ .+?\d+(?:\.\d+)? \d{5,}(\S*)$/;

/**
 * לקוח א משכבת הטקסט בלבד (בלי מיקום): רק ערך שמתחיל באות ("PO2639005900", "P38340") — הוא מופרד מהמק״ט שלפניו.
 * ערך שכולו ספרות דבוק למק״ט ולא ניתן להפרדה: נשאר ריק, לא מנחשים. null = לא הפורמט הזה.
 */
export function custaCustomerPosFromText(body: string): string[] | null {
  if (!/custa/i.test(body)) return null;
  const out: string[] = [];
  for (const row of body.split("\n").map((r) => r.trim())) {
    const m = CUSTA_TEXT_ROW.exec(row);
    if (m) out.push(/^[A-Za-z]/.test(m[1] ?? "") && hasDigit(m[1]!) ? tidy(m[1]!) : "");
  }
  return out.length ? out : null;
}

/** הערכים של העמודה על השורות, לפי הסדר. מספר שורות שונה — לא משייכים (עדיף ריק משיוך לשורה הלא נכונה) */
export function withLineRefs(lines: PulledLine[], refs: string[] | null): PulledLine[] {
  if (!refs || refs.length !== lines.length || !refs.some(Boolean)) return lines;
  return lines.map((line, i) => (refs[i] ? { ...line, customerPo: refs[i] } : line));
}

/** ראש ההזמנה מתוך השורות: הערכים השונים, בסדר שבו הופיעו ("P38340 · 281026"), עד 80 תווים */
export function headCustomerPo(lines: Pick<PulledLine, "customerPo">[]): string {
  const seen: string[] = [];
  for (const line of lines) {
    const v = (line.customerPo ?? "").trim();
    if (v && !seen.some((s) => normRef(s) === normRef(v))) seen.push(v);
  }
  let out = "";
  for (const v of seen) {
    const next = out ? `${out} · ${v}` : v;
    if (next.length > 80) break;
    out = next;
  }
  return out;
}

/**
 * סוף הקריאה, לכל המסלולים (קובץ, AI, מייל): מספר ההזמנה עצמו לא נשאר כ־customerPo / reference (גם לא בשורה),
 * אותו מספר לא מופיע בשניהם, וראש ריק מתמלא מהשורות.
 */
export function settleRefs<T extends Pick<PulledOrder, "orderNo" | "customerPo" | "reference" | "lines">>(order: T): T {
  const own = normRef(order.orderNo);
  const real = (v: string | undefined) => {
    const s = (v ?? "").trim();
    return s && normRef(s) !== own ? s : "";
  };
  const lines: PulledLine[] = order.lines.some((l) => l.customerPo !== undefined)
    ? order.lines.map((line): PulledLine => {
        if (line.customerPo === undefined) return line;
        const { customerPo: _own, ...rest } = line;
        const kept = real(line.customerPo);
        return kept ? { ...rest, customerPo: kept } : rest;
      })
    : order.lines;
  const customerPo = real(order.customerPo) || headCustomerPo(lines);
  const reference = (order.reference ?? "")
    .split(" · ")
    .map((part) => real(part))
    .filter((part) => part && normRef(part) !== normRef(customerPo))
    .join(" · ");
  return {
    ...order,
    lines,
    ...(customerPo || order.customerPo !== undefined ? { customerPo } : {}),
    ...(reference || order.reference !== undefined ? { reference } : {}),
  };
}

/**
 * ה־CUSTOMER PO של שורה בפתיחת ההזמנה: הערך של השורה מהמסמך, כל עוד הוא עדיין מופיע בשדה של ראש ההזמנה
 * (מי שפותח לא מחק ולא תיקן אותו שם). אחרת — מה שכתוב בראש ההזמנה.
 */
export function lineCustomerPo(lineValue: string, headValue: string): string {
  const own = lineValue.trim();
  const head = headValue.trim();
  if (!own) return head;
  return head.split(" · ").some((part) => normRef(part) === normRef(own)) ? own : head;
}
