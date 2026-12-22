/**
 * בקשת חומר עזר ← הפריט בחשבשבת (בעלים 3.11.2026: "למצוא את הקשר בין התווית של הדבק לבין הפריט בחשבשבת", "לבדוק רק בין
 * פריטים שהוזמנו בחצי שנה האחרונה", "אם זה בתיאור, אם זה בקוד הפריט", "בכל פעם שנשלח הזמנה כזאת").
 * כאן ההתאמה בלבד: המילים והקודים שנקראו מהתווית מול המפתח, השם והמק״ט החלופי של הפריטים שהוזמנו מספקים. בלי AI ובלי מסד.
 * "בטוח" רק כשקוד או מספר של 4 ספרות ומעלה נמצא (או מספר ועוד מילה), והפריט השני רחוק ממנו. כל השאר נשאר לבדיקה של אדם.
 */
export type MaterialLabel = { product: string; manufacturer: string; codes: string[] };

/** פריט שהוזמן מספק, עם ההזמנה האחרונה שלו */
export type PurchasedItem = {
  itemKey: string;
  itemName: string;
  alterNum: string;
  orders: number;
  /** הפרטים בשורה: "4 גלונים של 31 ק"ג" */
  details: string;
  docId: number;
  number: number;
  date: string | null;
  due: string | null;
  /** כל התאריכים שעל השורה: מהם נבחר "ת. אספקה", וגם תאריך התשלום להזמנה הבאה */
  dates?: Record<string, string | null>;
  accountKey: string;
  accountName: string;
  qty: number;
  price: number;
  currency: string;
};

export type CodeTypo = { labelCode: string; itemKey: string };

/** האזהרה בעברית (מייל הבקשה). במסכים היא עוברת דרך t() */
export const typoText = (x: CodeTypo): string => `הקוד בתווית (${x.labelCode}) שונה בספרה אחת מהמק"ט בחשבשבת (${x.itemKey}). כנראה טעות הקלדה בחשבשבת: לתקן שם.`;

export type MaterialMatch = { item: PurchasedItem; score: number; hits: string[] };

export type MaterialItemResult = {
  /** found: זוהה · maybe: לבדיקה · none: אין פריט מתאים · failed: לא הצלחנו לבדוק */
  status: "found" | "maybe" | "none" | "failed";
  at: string;
  label: MaterialLabel | null;
  item: PurchasedItem | null;
  /** index: מהאינדקס הנעול · text: ממה שהעובד כתב, בלי AI (rules/material-spec) · match: התאמה במילים מהתווית (וננעלה) · ai: בחירה של ה־AI מהרשימה, ולכן תמיד לבדיקה · memory: מקרה שאדם כבר קבע לו מק"ט (rules/material-memory) */
  via: "index" | "text" | "match" | "ai" | "memory" | "";
  hits: string[];
  candidates: PurchasedItem[];
  note: string;
  /** הקוד שבתווית שונה בספרה אחת מהמק"ט בחשבשבת: התווית היא האמת, כנראה טעות הקלדה בחשבשבת (the owner 30.11). נשמר כאן, לא נכתב לחשבשבת */
  typo?: CodeTypo;
  /** בכמה פריטים שהוזמנו בחצי השנה חיפשנו */
  searched: number;
};

/** קוד בלי סימנים וברישיות אחידה: "988-722 212 000" ו־"988722212000" הם אותו קוד */
export const normCode = (text: string): string => String(text ?? "").normalize("NFKC").toUpperCase().replace(/[^\p{L}\p{N}]+/gu, "");

/** מרחק של עריכה אחת: ספרה אחת נוספת, חסרה או שונה (קריאה שגויה של OCR) */
export function oneEdit(a: string, b: string): boolean {
  if (a === b) return false;
  const d = a.length - b.length;
  if (Math.abs(d) > 1) return false;
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  if (d === 0) return a.slice(i + 1) === b.slice(i + 1);
  const [long, short] = d > 0 ? [a, b] : [b, a];
  return long.slice(i + 1) === short.slice(i);
}

/** קוד של 8 ספרות ומעלה: רק עליו מסתמכים על מרחק של עריכה אחת (בקוד קצר זה יוצא פריט אחר) */
const FUZZY_MIN = 8;

/**
 * התאמת קודי התווית מול המק"ט והמק"ט החלופי של הפריטים שהוזמנו, לפני כל AI (the owner 30.11: 9887222212000 נקרא במקום 988722212000).
 * קודם התאמה מדויקת אחרי נרמול; אם אין, עריכה אחת בקוד של 8 ספרות ומעלה. "זוהה" רק כשפריט אחד בדיוק מתאים (בשני השלבים).
 */
export function matchCodes(label: MaterialLabel | null, items: PurchasedItem[]): { item: PurchasedItem; code: string; exact: boolean } | null {
  if (!label) return null;
  const codes = [...new Set(label.codes.flatMap((c) => [normCode(c), ...tokens(c).map(normCode)]).filter((c) => c.length >= 4))];
  if (!codes.length) return null;
  const keysOf = (i: PurchasedItem) => [normCode(i.itemKey), normCode(i.alterNum)].filter((k) => k.length >= 4);
  for (const exact of [true, false]) {
    const hits = new Map<string, { item: PurchasedItem; code: string }>();
    for (const i of items) {
      const keys = keysOf(i);
      const code = codes.find((c) => (exact ? keys.includes(c) : c.length >= FUZZY_MIN && keys.some((k) => k.length >= FUZZY_MIN && oneEdit(c, k))));
      if (code) hits.set(i.itemKey, { item: i, code });
    }
    if (hits.size === 1) return { ...[...hits.values()][0]!, exact };
    if (hits.size > 1) return null;
  }
  return null;
}

const tokens = (text: string): string[] =>
  String(text ?? "")
    .normalize("NFKC")
    .toUpperCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

const compact = (text: string) => tokens(text).join("");
const hasDigit = (t: string) => /\p{N}/u.test(t);
/** קוד: יש בו ספרה ואורכו 3 ומעלה. מילה: אותיות בלבד, 3 ומעלה. השאר (DD) רק מחזק */
const isCode = (t: string) => hasDigit(t) && t.length >= 3;
const isWord = (t: string) => !hasDigit(t) && t.length >= 3;

const WEIGHT = { codeInKey: 10, code: 6, codeInside: 5, shortCode: 2, word: 3, commonWord: 1, weak: 1, name: 1 };
/** מילה שמופיעה ביותר פריטים מזה ("דבק") לא מבדילה ביניהם */
const COMMON = 3;

/**
 * ההתאמה הכי טובה. name: מה שהעובד קרא לחומר ("דבק"): רק מחזק, ולבדו אף פעם לא "בטוח".
 * sure: אפשר לומר "זה הפריט". candidates: עד 5, הטובים קודם, גם כשלא בטוח.
 */
export function matchMaterial(label: MaterialLabel | null, name: string, items: PurchasedItem[]): { best: MaterialMatch | null; sure: boolean; candidates: MaterialMatch[] } {
  const fromLabel = label ? [...tokens(label.product), ...tokens(label.manufacturer)] : [];
  const codes = label ? [...new Set(label.codes.flatMap(tokens).filter(isCode))] : [];
  const said = [...new Set(fromLabel)];
  const named = [...new Set(tokens(name))].filter((t) => !said.includes(t) && !codes.includes(t));
  const rows = items.map((item) => {
    const key = tokens(`${item.itemKey} ${item.alterNum}`);
    const all = new Set([...key, ...tokens(item.itemName)]);
    const keyFlat = compact(`${item.itemKey} ${item.alterNum}`);
    const nameFlat = compact(item.itemName);
    return { item, key, all, keyFlat, nameFlat };
  });
  const countOf = (t: string) => rows.filter((r) => r.all.has(t)).length;
  const scored = rows
    .map((r): MaterialMatch & { strong: boolean } => {
      let score = 0;
      let strong = false;
      const hits: string[] = [];
      const hit = (t: string, weight: number) => {
        score += weight;
        if (!hits.includes(t)) hits.push(t);
      };
      for (const t of [...codes, ...said.filter(isCode)]) {
        const fromCodes = codes.includes(t);
        const value = t.length >= 4 ? WEIGHT.code : WEIGHT.shortCode;
        if (r.key.includes(t)) hit(t, fromCodes ? WEIGHT.codeInKey : value);
        else if (r.all.has(t)) hit(t, value);
        else if (t.length >= 4 && (r.keyFlat.includes(t) || r.nameFlat.includes(t))) hit(t, WEIGHT.codeInside);
        else continue;
        if (t.length >= 4) strong = true;
      }
      for (const t of said.filter((x) => !isCode(x))) {
        if (!r.all.has(t)) continue;
        hit(t, isWord(t) ? (countOf(t) > COMMON ? WEIGHT.commonWord : WEIGHT.word) : WEIGHT.weak);
      }
      // מספר קצר (240) לבדו יכול להיות גם גרמז: צריך לידו מילה מהתווית
      if (!strong && hits.some(isCode) && hits.some((t) => !isCode(t) && isWord(t))) strong = true;
      for (const t of named) if (r.all.has(t)) hit(t, WEIGHT.name);
      return { item: r.item, score, hits, strong };
    })
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score || (b.item.date ?? "").localeCompare(a.item.date ?? "") || a.item.itemKey.localeCompare(b.item.itemKey));
  const first = scored[0] ?? null;
  const second = scored[1] ?? null;
  const sure = Boolean(first?.strong) && (!second || first!.score >= second.score + 2);
  const strip = ({ item, score, hits }: MaterialMatch): MaterialMatch => ({ item, score, hits });
  return { best: first ? strip(first) : null, sure, candidates: scored.slice(0, 5).map(strip) };
}

/**
 * המפתח של האינדקס הנעול: מה שכתוב בתווית, בלי קשר לרישיות ולסימנים, ולכן אותה תווית בתחנה אחרת היא אותו פריט.
 * בלי תווית (הצילום לא נקרא): השם, בתוך התחנה בלבד, כי "דבק" בתחנה אחת הוא לא בהכרח "דבק" באחרת.
 */
export function materialKey(label: MaterialLabel | null, centerId: string, name: string): string {
  const read = label ? tokens(label.product).join(" ") || label.codes.flatMap(tokens).join(" ") : "";
  return read ? `label:${read}` : `name:${centerId}:${tokens(name).join(" ")}`;
}

/** מפתח התחנה לפי השם: "דבק" בתחנה אחת הוא לא בהכרח "דבק" באחרת */
export const nameKey = (centerId: string, name: string): string => `name:${centerId}:${tokens(name).join(" ")}`;

/** מפתח לכל קוד שנקרא מהתווית (ברקוד, קטלוג, מדבקה): אותו קוד בצילום אחר הוא אותו חומר */
export const codeKeys = (label: MaterialLabel | null): string[] => [...new Set((label?.codes ?? []).flatMap((c) => [normCode(c), ...tokens(c).map(normCode)]).filter((c) => c.length >= 4))].map((c) => `code:${c}`);

/** כל המפתחות שבחירה של אדם נשמרת תחתם: מה שכתוב על הבקשה (written), התווית, הקודים והשם. בלי כתוב: התווית והשם בלבד */
export function learnKeys(label: MaterialLabel | null, centerId: string, name: string, specKey: string): string[] {
  if (specKey) return [specKey];
  return [...new Set([materialKey(label, centerId, name), ...codeKeys(label), nameKey(centerId, name)])];
}

/** חיפוש ברשימת הפריטים שהוזמנו: כל מילה בחיפוש בקוד, במק"ט החלופי או בשם, בכל כתיב. עד limit */
export function searchItems(items: PurchasedItem[], query: string, limit = 20): PurchasedItem[] {
  const words = tokens(query);
  if (!words.length) return [];
  const flat = (i: PurchasedItem) => `${compact(`${i.itemKey} ${i.alterNum}`)} ${tokens(i.itemName).join(" ")}`;
  return items
    .filter((i) => {
      const f = flat(i);
      return words.every((w) => f.includes(w) || f.replace(/ /g, "").includes(w));
    })
    .sort((a, b) => (b.date ?? "").localeCompare(a.date ?? "") || a.itemKey.localeCompare(b.itemKey))
    .slice(0, limit);
}

/** מה שכל מכונה בתחנה רואה על הבקשה (בעלים 3.11.2026: "בכל המכונות בשלב הזה"): הפריט והרכש האחרון, בלי ספק ומחיר */
export type StationItem = { itemKey: string; itemName: string; number: number; date: string | null; due: string | null; unsure: boolean; typo?: CodeTypo };

export function stationItem(r: MaterialItemResult | null): StationItem | null {
  if (!r?.item) return null;
  const { itemKey, itemName, number, date, due } = r.item;
  return { itemKey, itemName, number, date, due, unsure: r.status !== "found", ...(r.typo ? { typo: r.typo } : {}) };
}

/** הפרטים: מק"ט, פריט, לפי מה, רכש אחרון, ספק, כמות ומחיר. price: false למשימה, שכל מנהל קורא: מחיר רק לאדמיניסטרציה (priceNote) */
export function itemRows(r: MaterialItemResult, fmtDate: (d: string) => string = (d) => d, opts: { price?: boolean } = {}): [string, string][] {
  const price = opts.price !== false;
  const out: [string, string][] = [];
  const i = r.item;
  if (i) {
    out.push(['מק"ט', i.itemKey]);
    out.push(["פריט", i.itemName]);
    if (r.status === "maybe" || r.via === "ai") out.push(["לפי", r.via === "ai" ? "בחירה של ה־AI מהרשימה: לבדוק לפני הזמנה" : `${r.hits.join(", ")} · לבדוק לפני הזמנה`]);
    else if (r.via === "match" || r.via === "text") out.push(["לפי", r.hits.join(", ")]);
    else if (r.via === "memory") out.push(["לפי", `${r.hits.join(", ")} · כמו שאדם קבע קודם`]);
    out.push(["רכש אחרון", `${i.number}${i.date ? ` מ־${fmtDate(i.date)}` : ""}`]);
    out.push(["ספק", i.accountName || i.accountKey || "—"]);
    out.push(price ? ["כמות ומחיר", `${i.qty.toLocaleString("he-IL")} × ${i.price.toLocaleString("he-IL")}${i.currency ? ` ${i.currency}` : ""}${i.details ? ` · ${i.details}` : ""}`] : ["כמות ברכש", `${i.qty.toLocaleString("he-IL")}${i.details ? ` · ${i.details}` : ""}`]);
    if (i.due) out.push(["תאריך אספקה", fmtDate(i.due)]);
  } else {
    out.push(['מק"ט', r.status === "failed" ? "לא נבדק" : "לא זוהה"]);
    const read = r.label ? [r.label.manufacturer, r.label.product, r.label.codes.join(", ")].filter(Boolean).join(" · ") : "";
    if (read) out.push(["מהתווית", read]);
  }
  const others = r.candidates.filter((c) => c.itemKey !== i?.itemKey);
  if (others.length) out.push([i ? "עוד אפשרויות" : "אפשרויות", others.map((c) => purchasedLine(c, fmtDate, price)).join(" | ")]);
  if (r.typo) out.push(["אזהרה", typoText(r.typo)]);
  if (r.note) out.push(["הערה", r.note]);
  if (r.searched) out.push(["חיפוש", `${r.searched.toLocaleString("he-IL")} פריטים שהוזמנו בחצי השנה האחרונה`]);
  return out;
}

/** מה נוסף לנושא המייל: " · MIT429 · רכש 14403" */
export function itemSubject(r: MaterialItemResult): string {
  if (r.item) return ` · ${r.item.itemKey} · רכש ${r.item.number}${r.status === "maybe" ? " · לבדיקה" : ""}`;
  return r.status === "failed" ? ' · מק"ט לא נבדק' : ' · מק"ט לא זוהה';
}

/** המחיר ברכש האחרון, לאדמיניסטרציה ולבעלים בלבד (בעלים 3.11.2026: "לא מנהלים לא רואים מחיר - רק אדמיניסטרציה") */
export function priceNote(i: PurchasedItem): string {
  return `מחיר ברכש האחרון: ${i.price.toLocaleString("he-IL")}${i.currency ? ` ${i.currency}` : ""}`;
}

/** נושא המייל וכותרת המשימה */
export function requestSubject(center: string, name: string, qty: string, r: MaterialItemResult | null): string {
  return `בקשת חומר עזר · ${center} · ${name} × ${qty}${r ? itemSubject(r) : ""}`;
}

/** מה שורת הזיהוי אומרת במייל ובמסך: "EUKALIN 4197 (130196) · הזמנה 14358 · 16.07.2026 · ספק · 3 × 420 ש״ח" */
export function purchasedLine(item: PurchasedItem, fmtDate: (d: string) => string = (d) => d, price = true): string {
  return [
    `${item.itemName} (${item.itemKey})`,
    `הזמנה ${item.number}${item.date ? ` מ־${fmtDate(item.date)}` : ""}`,
    item.accountName,
    price ? `${item.qty.toLocaleString("he-IL")} × ${item.price.toLocaleString("he-IL")}${item.currency ? ` ${item.currency}` : ""}` : item.qty.toLocaleString("he-IL"),
  ]
    .filter(Boolean)
    .join(" · ");
}
