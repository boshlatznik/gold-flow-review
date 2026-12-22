/**
 * אינדקס / אלפון לקוחות מחשבשבת (בעלים, 20.10.2026: "תבדוק לקוחות פעילים בשלוש השנים האחרונות — תעדכן להם פרטים חסרים").
 * הדוח מיוצא כ־RTF: כל שורה היא \pard עם עצירות טאב (\txN) לעמודות שיש בהן ערך בלבד — עמודה ריקה לא מקבלת טאב. לכן
 * העמודה נקבעת לפי מיקום העצירה, ומיקומי העמודות נלקחים משורת הכותרות (עיר, כתובת, מס׳ ע.מורשה, טלפון, קוד, מפתח חשבון,
 * שם החשבון). כרטיסי לקוחות: קוד מיון שמתחיל ב־1 (100 לקוחות, 101/102/110 קבוצות לקוחות); שורות כותרת קבוצה ("* * … * *") —
 * לא כרטיסים.
 */

export type IndexAccount = {
  key: string;
  name: string;
  sort: string;
  city: string;
  address: string;
  taxId: string;
  phone: string;
  /** רק בקובץ שנמשך מחשבשבת (rules/hash-customers.ts) — באלפון RTF אין אימייל, תנאי תשלום וסוכן */
  email?: string;
  paymentTerms?: string;
  /** הסוכן בכרטיס בחשבשבת; 0 = בלי סוכן */
  agentNo?: number;
  agentName?: string;
  agentActive?: boolean;
};

/** עמודות האלפון (RTF) — כולן טקסט */
type RtfCol = "key" | "name" | "sort" | "city" | "address" | "taxId" | "phone";

const HEADERS: [RegExp, RtfCol][] = [
  [/^עיר$/, "city"],
  [/^כתובת$/, "address"],
  [/ע\.?\s*מורשה|ח\.?\s*פ|עוסק/, "taxId"],
  [/^טלפון/, "phone"],
  [/^קוד$|מיון/, "sort"],
  [/^מפתח/, "key"],
  [/^שם/, "name"],
];
/** המיקומים בדוח "אלפון לקוחות" של חשבשבת, כשאין שורת כותרות */
const DEFAULT_COLS: Record<number, RtfCol> = { 1122: "city", 3106: "address", 4466: "taxId", 6110: "phone", 6903: "sort", 8660: "key", 10360: "name" };

/** טקסט של RTF: \uN (עם תו החלופה שאחריו), \'xx, \tab; בלי מילות בקרה */
function rtfText(x: string): string {
  let t = "";
  for (let i = 0; i < x.length; i++) {
    const c = x[i]!;
    if (c === "{" || c === "}" || c === "\r" || c === "\n") continue;
    if (c !== "\\") {
      t += c;
      continue;
    }
    const rest = x.slice(i, i + 40);
    let m = /^\\u(-?\d+)/.exec(rest);
    if (m) {
      let n = Number(m[1]);
      if (n < 0) n += 65536;
      t += String.fromCharCode(n);
      i += m[0].length;
      if (x[i] === " ") i += 1;
      if (x[i] === "\\" && x[i + 1] === "'") i += 4;
      else if (x[i] !== undefined && x[i] !== "\\" && x[i] !== "{" && x[i] !== "}") i += 1;
      i -= 1;
      continue;
    }
    m = /^\\'([0-9a-fA-F]{2})/.exec(rest);
    if (m) {
      const code = parseInt(m[1]!, 16);
      // windows-1255: אותיות עבריות 0xE0–0xFA; אחרות — כמו שהן
      t += code >= 0xe0 && code <= 0xfa ? String.fromCharCode(0x05d0 + code - 0xe0) : String.fromCharCode(code);
      i += 3;
      continue;
    }
    m = /^\\([a-zA-Z]+)(-?\d+)? ?/.exec(rest);
    if (m) {
      if (m[1] === "tab") t += "\t";
      i += m[0].length - 1;
      continue;
    }
    const ch = x[i + 1];
    if (ch === "\\" || ch === "{" || ch === "}") t += ch;
    i += 1;
  }
  return t;
}

/** RTF של האלפון → כרטיסים (כל הכרטיסים; לקוחות — isCustomerAccount) */
export function parseHashIndexRtf(rtf: string): IndexAccount[] {
  const body = rtf.replace(/\{\\fonttbl(?:[^{}]|\{[^{}]*\})*\}/, "");
  const rows = body.split("\\pard").slice(1).map((r) => {
    const stops = [...r.matchAll(/\\tx(\d+)/g)].map((m) => Number(m[1]));
    const text = rtfText(r.replace(/^(\\(?!u\d)[a-zA-Z]+-?\d*\s?)*/, "")).replace(/\s+$/, "");
    const fields = text.split("\t");
    if (fields[0] === "" && fields.length > stops.length) fields.shift();
    return { stops, fields: fields.map((f) => f.trim()) };
  });
  // the header row names the columns by their tab stops
  let cols: Record<number, RtfCol> = DEFAULT_COLS;
  const head = rows.find((r) => r.fields.some((f) => /^מפתח/.test(f)) && r.fields.some((f) => /^שם/.test(f)) && r.fields.length === r.stops.length);
  if (head) {
    const found: Record<number, RtfCol> = {};
    head.stops.forEach((s, i) => {
      const hit = HEADERS.find(([re]) => re.test(head.fields[i] ?? ""));
      if (hit) found[s] = hit[1];
    });
    if (Object.values(found).includes("key") && Object.values(found).includes("name")) cols = found;
  }
  const keyStop = Number(Object.entries(cols).find(([, v]) => v === "key")?.[0]);
  const out: IndexAccount[] = [];
  for (const r of rows) {
    if (r === head || !r.stops.includes(keyStop) || r.fields.length !== r.stops.length) continue;
    const a: IndexAccount = { key: "", name: "", sort: "", city: "", address: "", taxId: "", phone: "" };
    r.stops.forEach((s, i) => {
      const col = cols[s];
      if (col) a[col] = r.fields[i] ?? "";
    });
    if (!/^\d+$/.test(a.key) || !a.name || /\*\s*\*/.test(a.name)) continue;
    out.push(a);
  }
  return out;
}

/** כרטיס לקוח: קוד מיון 1xx (100 לקוחות, 101/102/110 קבוצות לקוחות) */
export const isCustomerAccount = (a: Pick<IndexAccount, "sort">) => /^1\d\d$/.test(a.sort);

/** שם להשוואה: בלי גרשיים, סימנים, "בע״מ" ורווחים (בדוח המיוצא הגרשיים זזים: קטן וטוב" - קרן ששון") */
export function normName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[‎‏]/g, "")
    .replace(/בע["״'׳]?מ|ltd\.?|inc\.?|בעמ/g, "")
    .replace(/["'״׳`.,\-–()/&+:;!?\s]/g, "");
}

const digits = (v: string) => v.replace(/\D/g, "").replace(/^0+/, "");

/** הכרטיס בחשבשבת של לקוח: לפי מספר הלקוח (= מפתח החשבון), אחר כך ח.פ., אחר כך שם זהה */
export function matchAccount(c: { name: string; customerNo: string; taxId: string }, accounts: IndexAccount[]): { account: IndexAccount; how: "key" | "tax" | "name" } | null {
  if (c.customerNo) {
    const a = accounts.find((x) => x.key === c.customerNo.trim());
    if (a) return { account: a, how: "key" };
  }
  const tax = digits(c.taxId);
  if (tax.length >= 7) {
    const a = accounts.filter((x) => digits(x.taxId) === tax);
    if (a.length === 1) return { account: a[0]!, how: "tax" };
  }
  const n = normName(c.name);
  if (n.length >= 2) {
    const a = accounts.filter((x) => normName(x.name) === n);
    if (a.length === 1) return { account: a[0]!, how: "name" };
  }
  return null;
}

/** השדות בכרטיס הלקוח שהאינדקס ממלא — רק ריקים; שדה שכבר יש בו ערך לא נדרס. אימייל ותנאי תשלום — מהקובץ שנמשך מחשבשבת */
export type CustomerFields = { customerNo: string; taxId: string; phone: string; address: string; city: string; email: string; paymentTerms: string };
export const FILL_FIELDS: (keyof CustomerFields)[] = ["customerNo", "taxId", "phone", "address", "city", "email", "paymentTerms"];
const fromAccount = (a: IndexAccount): CustomerFields => ({ customerNo: a.key, taxId: a.taxId, phone: a.phone, address: a.address, city: a.city, email: a.email ?? "", paymentTerms: a.paymentTerms ?? "" });
/** שדות טקסט — משווים בלי סימנים ורווחים; השאר (מספרים) — לפי הספרות */
const TEXT_FIELDS = new Set<keyof CustomerFields>(["address", "city", "email", "paymentTerms"]);

export function fillsFor(c: CustomerFields, a: IndexAccount): { fills: Partial<CustomerFields>; differs: Partial<Record<keyof CustomerFields, [string, string]>> } {
  const src = fromAccount(a);
  const fills: Partial<CustomerFields> = {};
  const differs: Partial<Record<keyof CustomerFields, [string, string]>> = {};
  for (const k of FILL_FIELDS) {
    const ours = (c[k] ?? "").trim();
    const theirs = (src[k] ?? "").trim();
    // the phone column sometimes holds a note or a name, not a number
    if (!theirs || (k === "phone" && theirs.replace(/\D/g, "").length < 7)) continue;
    if (!ours) fills[k] = theirs;
    else if (TEXT_FIELDS.has(k) ? normName(ours) !== normName(theirs) : digits(ours) !== digits(theirs)) differs[k] = [ours, theirs];
  }
  return { fills, differs };
}
