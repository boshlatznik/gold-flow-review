/**
 * תעודת התאמה (C.O.C) — הכללים, בלי מסד ובלי ציור (docs/coc.md). הפורמט המפושט (בעלים 26.10.2026: "צריך תיאור חומר
 * גלם כללי, ותיאור האריזה, לא להיכנס עמוק לתוך המפרטים, משקל האריזה הכללי גם חשוב"; "הפורמט שבנית עם החתימה מצוין"):
 * המוצר · חומר הגלם (כללי + שורת FSC אחת) · אריזה ומשלוח (עם המשקל הכולל) · הצהרה · חתימה.
 *
 * • CocData: כל מה שמודפס בדף אחד — מזהים, המוצר, שכבות החומר, FSC של יצרן החומר, האריזה, החותם.
 * • cocSections: אילו סעיפים מופיעים ובאיזה מספר. סעיף בלי נתונים לא מופיע, והמספור נסגר (כלל 3 של הבעלים).
 * • cocDeclaration: ההצהרה לפי הסעיפים שמופיעים ולפי המבלט.
 * • cocIds / productRows / packRows / packText / fscLine: השורות שמודפסות — רק שדה עם ערך (בלי "—", בלי קו ריק).
 * • cocAsks: מה עוד חסר, כדי שהמסך ישאל (מי היצרן, ספק הגלי, FSC, משקל יחידה, אריזה ומשקל כולל).
 * • parseFscRecord: רשומת FSC (search.fsc.org) מטקסט ה־PDF — בלי AI.
 * • dieMaker / gsmFromSheet / blankFromDieSvg: יצרן המבלט לפי המספר, גר׳ למ״ר מחושב מגיליון, מידות הפריסה מהשרטוט.
 *
 * לא עושה: לא קורא מהמסד (api/coc.ts), לא קורא מסמכים ב־AI (coc-read.server.ts) ולא מצייר (components/coc-sheet.tsx).
 */
import { fmtDate, fmtTime } from "@/lib/mes/rules/dates";
import { bareDot } from "@/lib/mes/rules/dies";

export type CocLayer = {
  /** printed = הקרטון המודפס (חוץ), liner = ח״צ / גל מוצמד (פנים) */
  kind: "printed" | "liner";
  material: string;
  detail: string;
  maker: string;
  makerNote: string;
  /** המסמך שממנו הנתונים: "מפרט היצרן, עדכון 07.2025", "תעודת התאמה 07.10.2026" */
  ref: string;
  refNote: string;
};

export type CocProp = { label: string; value: string; unit: string; method: string };

export type CocFsc = { org: string; licence: string; cert: string; standard: string; /** YYYY-MM-DD */ validUntil: string };

export type CocSigner = { name: string; role: string; /** ISO — רגע ההנפקה */ at: string };

/** האריזה של השורה: יח׳ בקרטון, קרטונים, משטחים, משקל כולל (ברוטו, ק״ג). 0 — לא ידוע */
export type CocPack = {
  perCarton: number;
  cartons: number;
  pallets: number;
  grossKg: number;
  /** הודפסו תוויות מיכל לפקע — על כל קרטון מק״ט, כמות ומספר פקע */
  labels: boolean;
  /** היחידות מודבקות (שלב הדבקה) */
  glued: boolean;
  /** הערה לאריזה (נשמרת לפריט): "קרטונים סגורים בסרט, משטח עטוף בניילון נמתח" */
  note: string;
};

export type CocData = {
  /** YYYY-MM-DD */
  date: string;
  edition: number;
  customer: string;
  itemCode: string;
  customerCode: string;
  description: string;
  die: { no: string; maker: string; /** YYYY-MM-DD */ date: string };
  po: string;
  job: string;
  qty: number;
  docNo: string;
  product: {
    type: string;
    typeNote: string;
    /** מידות פנימיות במ״מ */
    l: number;
    w: number;
    h: number;
    /** פריסת יחידה במ״מ */
    blankW: number;
    blankH: number;
    ups: number;
    sheetW: number;
    sheetH: number;
    /** מטר סכין לגיליון: חיתוך, קיפול */
    cutM: number;
    creaseM: number;
    rule: string;
    /** גרם ליחידה */
    unitWeightG: number;
    unitWeightNote: string;
    /** שרטוט קו הסכין של יחידה (SVG שעבר safeSvg) */
    svg: string;
    /** או תמונת שרטוט שהועלתה (data URL של תמונה) */
    drawing: string;
  };
  /** שלבי הייצור במילים: "הדפסה", "הצמדה לגל", "חיתוך בשטאנץ לפי DOT167203", "הדבקה" */
  process: string[];
  layers: CocLayer[];
  pack: CocPack;
  /** כותרת המשנה של סעיף התכונות: "StarBlanc 205 g/m² · manufacturer's specification" */
  propsTitle: string;
  props: CocProp[];
  fsc: CocFsc[];
  /** YYYY-MM-DD — מתי נבדק במאגר FSC */
  fscCheckedOn: string;
  fscOwner: string;
  fscAddress: string;
  signer: CocSigner | null;
  /** תמונת החתימה מכרטיס העובד ותמונת החותמת של המפעל (data URL). "" — אין */
  signature: string;
  stamp: string;
};

export function emptyCoc(): CocData {
  return {
    date: "",
    edition: 1,
    customer: "",
    itemCode: "",
    customerCode: "",
    description: "",
    die: { no: "", maker: "", date: "" },
    po: "",
    job: "",
    qty: 0,
    docNo: "",
    product: { type: "", typeNote: "", l: 0, w: 0, h: 0, blankW: 0, blankH: 0, ups: 0, sheetW: 0, sheetH: 0, cutM: 0, creaseM: 0, rule: "", unitWeightG: 0, unitWeightNote: "", svg: "", drawing: "" },
    process: [],
    layers: [],
    pack: { perCarton: 0, cartons: 0, pallets: 0, grossKg: 0, labels: false, glued: false, note: "" },
    propsTitle: "",
    props: [],
    fsc: [],
    fscCheckedOn: "",
    fscOwner: "",
    fscAddress: "",
    signer: null,
    signature: "",
    stamp: "",
  };
}

/* ── מספרים לתצוגה ── */

/** 364.84 / 37 / 1,015 — עד שתי ספרות אחרי הנקודה, בלי אפסים מיותרים */
export function cocNum(n: number, digits = 2): string {
  if (!Number.isFinite(n)) return "";
  return n.toLocaleString("en-US", { maximumFractionDigits: digits, useGrouping: false });
}

export function dimsText(d: Pick<CocData["product"], "l" | "w" | "h">): string {
  const parts = [d.l, d.w, d.h].filter((n) => n > 0);
  return parts.length === 3 ? parts.map((n) => cocNum(n)).join(" × ") : parts.length === 2 ? parts.map((n) => cocNum(n)).join(" × ") : "";
}

/* ── סעיפים, מספור והצהרה ── */

export type CocSectionKey = "product" | "material" | "pack";
export type CocSection = { key: CocSectionKey; n: number; title: string; en: string };

const SECTION_TITLES: Record<CocSectionKey, { title: string; en: string }> = {
  product: { title: "המוצר", en: "Product" },
  material: { title: "חומר הגלם", en: "Raw material" },
  pack: { title: "אריזה ומשלוח", en: "Packing" },
};

/** תעודת FSC שמודפסת: בתוקף ביום ההנפקה, עם רישיון */
export function liveFsc(d: Pick<CocData, "fsc" | "date">): CocFsc[] {
  return d.fsc.filter((f) => f.licence && (!f.validUntil || !d.date || f.validUntil >= d.date));
}

export function hasProduct(d: CocData): boolean {
  return productRows(d).length > 0;
}

export function hasPack(d: CocData): boolean {
  return packRows(d).length > 0;
}

/** הסעיפים שמופיעים, ממוספרים ברצף. סעיף בלי נתונים לא מופיע והמספר שלו עובר לבא אחריו */
export function cocSections(d: CocData): CocSection[] {
  const shown: CocSectionKey[] = [];
  if (hasProduct(d)) shown.push("product");
  if (d.layers.length) shown.push("material");
  if (hasPack(d)) shown.push("pack");
  return shown.map((key, i) => ({ key, n: i + 1, ...SECTION_TITLES[key] }));
}

/** "המוצר … יוצר מחומר הגלם המפורט בסעיף 2, לפי שרטוט קו הסכין DOT167203 ובהתאם למפרט הלקוח, נבדק ונארז לפני המשלוח." */
export function cocDeclaration(d: CocData, sections: CocSection[] = cocSections(d)): string {
  const material = sections.find((s) => s.key === "material");
  const from = material ? ` מחומר הגלם המפורט בסעיף ${material.n}` : "";
  const die = d.die.no ? `${from ? "," : ""} לפי שרטוט קו הסכין ${d.die.no}` : "";
  const packed = sections.some((s) => s.key === "pack") ? "נבדק ונארז לפני המשלוח" : "ונבדק לפני המשלוח";
  return `אנו מאשרים כי המוצר המתואר בתעודה זו יוצר${from}${die} ${from || die ? "ובהתאם" : "בהתאם"} למפרט הלקוח, ${packed}.`;
}

/** שורת FSC אחת בחומר הגלם: הרישיון של יצרן הקרטון ותוקפו. אף פעם לא "המוצר מוסמך" — האישור של היצרן */
export function fscLine(d: Pick<CocData, "fsc" | "date">): string {
  const live = liveFsc(d);
  if (!live.length) return "";
  const until = live.map((f) => f.validUntil).filter(Boolean).sort().reverse()[0] ?? "";
  return `יצרן הקרטון המודפס מחזיק אישור FSC לשרשרת המשמורת (${live.map((f) => f.licence).join(", ")}${until ? `, בתוקף עד ${fmtDate(until)}` : ""}). האישור שייך ליצרן הקרטון. תעודות ומפרטי הספקים זמינים לפי בקשה.`;
}

/* ── שורות שמודפסות: רק עם ערך ── */

export type CocRow = { label: string; value: string; note?: string };

/** פס הזיהוי: לקוח · פרויקט / מק״ט · מבלט · הזמנת לקוח · פקע · תעודת משלוח. שדה בלי ערך לא מופיע (הכמות — באריזה) */
export function cocIds(d: CocData): CocRow[] {
  const item = [d.customerCode, d.itemCode].filter((v, i, all) => v && all.indexOf(v) === i).join(" · ");
  const rows: CocRow[] = [
    { label: "לקוח", value: d.customer },
    { label: d.customerCode ? "פרויקט / מק״ט לקוח" : "מק״ט", value: item },
    { label: "מבלט (קו סכין)", value: d.die.no, note: d.die.no ? d.die.maker : "" },
    { label: "הזמנת לקוח", value: d.po },
    { label: "פקע", value: d.job },
    { label: "תעודת משלוח", value: d.docNo },
  ];
  return rows.filter((r) => r.value.trim());
}

/** נתוני המוצר שליד ציור הקופסה: סוג, מידות, משקל יחידה, ייצור */
export function productRows(d: CocData): CocRow[] {
  const p = d.product;
  const dims = dimsText(p);
  const rows: CocRow[] = [
    { label: "סוג", value: p.type || d.description, note: p.type ? p.typeNote : "" },
    { label: "מידות", value: dims, note: dims && [p.l, p.w, p.h].filter((n) => n > 0).length === 3 ? "אורך × רוחב × גובה" : "" },
    { label: "משקל יחידה", value: p.unitWeightG > 0 ? `${cocNum(p.unitWeightG, 1)} גר׳` : "", note: p.unitWeightG > 0 ? p.unitWeightNote || "ליחידה" : "" },
    { label: "ייצור", value: d.process.join(", ") },
  ];
  return rows.filter((r) => r.value.trim());
}

/** משקל המוצר בלי אריזה: כמות × משקל יחידה (ק״ג, ספרה אחת אחרי הנקודה). 0 — אין משקל יחידה */
export function netKg(d: Pick<CocData, "qty" | "product">): number {
  return d.qty > 0 && d.product.unitWeightG > 0 ? Math.round((d.qty * d.product.unitWeightG) / 100) / 10 : 0;
}

/** משבצות האריזה: כמות, יח׳ בקרטון, קרטונים, משטחים, משקל כולל. רק מה שידוע */
export function packRows(d: CocData): CocRow[] {
  const k = d.pack;
  const fmt = (n: number) => (n > 0 ? n.toLocaleString("en-US") : "");
  const net = netKg(d);
  const rows: CocRow[] = [
    { label: "כמות שסופקה", value: fmt(d.qty) },
    { label: "יח׳ בקרטון", value: fmt(k.perCarton) },
    { label: "קרטונים", value: fmt(k.cartons) },
    { label: "משטחים", value: fmt(k.pallets) },
    { label: "משקל כולל (ברוטו)", value: k.grossKg > 0 ? cocNum(k.grossKg, 1) : "", note: net > 0 ? `משקל המוצר: ${cocNum(net, 1)} ק״ג (${fmt(d.qty)} × ${cocNum(d.product.unitWeightG, 1)} גר׳)` : "" },
  ];
  return rows.filter((r) => r.value.trim());
}

/** "היחידות מודבקות, ארוזות ב־40 קרטונים של 100 יח׳, על 2 משטחים. על כל קרטון: מק״ט, כמות ומספר פקע." + הערת הפריט */
export function packText(d: CocData): string {
  const k = d.pack;
  const how = [k.cartons > 0 ? `ב־${k.cartons.toLocaleString("en-US")} קרטונים${k.perCarton > 0 ? ` של ${k.perCarton.toLocaleString("en-US")} יח׳` : ""}` : "", k.pallets > 0 ? `על ${k.pallets} ${k.pallets === 1 ? "משטח" : "משטחים"}` : ""].filter(Boolean).join(", ");
  const first = how ? `היחידות${k.glued ? " מודבקות," : ""} ארוזות ${how}.` : "";
  return [first, k.labels ? "על כל קרטון: מק״ט, כמות ומספר פקע." : "", k.note.trim()].filter(Boolean).join(" ");
}

export const LAYER_LABEL: Record<CocLayer["kind"], string> = { printed: "חוץ · מודפס", liner: "פנים · מוצמד" };

/** "מלמעלה: קרטון מודפס · דבק · גל E · ליינר חום" — לפי השכבות שיש */
export function crossSectionCaption(layers: CocLayer[]): string {
  const parts: string[] = [];
  if (layers.some((l) => l.kind === "printed")) parts.push("קרטון מודפס");
  const liner = layers.find((l) => l.kind === "liner");
  if (liner) {
    parts.push("דבק");
    const flute = /גל\s*([EB])/i.exec(`${liner.material} ${liner.detail}`)?.[1];
    if (flute) parts.push(`גל ${flute.toUpperCase()}`);
    parts.push(/לבן/.test(liner.material) ? "ליינר לבן" : "ליינר חום");
  }
  return parts.length ? `מלמעלה: ${parts.join(" · ")}` : "";
}

/* ── חותם ── */

/** "אושר דיגיטלית ע״י <שם> · <תפקיד> · <תאריך שעה>" — כשאין תמונת חתימה */
export function digitalApproval(s: CocSigner): string {
  // טיוטה (לפני ההנפקה): רק התאריך, בלי שעה
  const when = /^\d{4}-\d{2}-\d{2}$/.test(s.at) ? fmtDate(s.at) : `${fmtDate(s.at)} ${fmtTime(s.at)}`.trim();
  return `אושר דיגיטלית ע״י ${[s.name, s.role, when].filter(Boolean).join(" · ")}`;
}

/** תפקיד החותם בתעודה: איכות ← לפי התפקיד בכרטיס */
export const SIGNER_ROLE: Record<string, string> = { owner: "בעלים", production: "מנהל ייצור", admin: "מנהל אדמיניסטרטיבי" };
/** מי רשאי להנפיק C.O.C (docs/coc.md): אדמיניסטרציה, ייצור, בעלים */
export const COC_ROLES = ["admin", "production", "owner"] as const;

export function signerRole(roles: readonly string[]): string {
  for (const r of ["owner", "production", "admin"]) if (roles.includes(r)) return SIGNER_ROLE[r]!;
  return "";
}

/* ── מה חסר: המסך שואל ── */

export type CocAskKey = "boardMaker" | "linerMaker" | "fsc" | "unitWeight" | "pack";
export type CocAsk = { key: CocAskKey; section: CocSectionKey; text: string };

export type CocAskInput = {
  boardMaker: string;
  hasLiner: boolean;
  linerMaker: string;
  fsc: number;
  unitWeightG: number;
  grossKg: number;
};

export function cocAsks(i: CocAskInput): CocAsk[] {
  const asks: CocAsk[] = [];
  if (!i.boardMaker) asks.push({ key: "boardMaker", section: "material", text: "מי יצרן הקרטון המודפס?" });
  if (i.hasLiner && !i.linerMaker) asks.push({ key: "linerMaker", section: "material", text: "מי ספק הקרטון הגלי (ח״צ)?" });
  if (!i.fsc) asks.push({ key: "fsc", section: "material", text: "אישור FSC של יצרן הקרטון (רשומה מ־search.fsc.org) — לא חובה" });
  if (!(i.unitWeightG > 0)) asks.push({ key: "unitWeight", section: "product", text: "משקל יחידה (גרם)" });
  if (!(i.grossKg > 0)) asks.push({ key: "pack", section: "pack", text: "אריזה ומשקל כולל של המשלוח" });
  return asks;
}

/* ── עזרים ── */

/** יצרן המבלט לפי המספר: ספרות / DOT / MTA — עומן לייזר; אות + 4 ספרות (W9206, DGLX2542) — מבלט */
export function dieMaker(dot: string): string {
  const s = bareDot(dot).toUpperCase().replace(/\s+/g, "");
  if (!s) return "";
  if (/^(?:MTA)?\d{5,}[A-Z]?$/.test(s) || /^ק\.?אומן/.test(dot.trim())) return "עומן לייזר";
  if (/^[A-Z]{0,4}[A-Z]\d{4}[A-Z]?$/.test(s)) return "מבלט";
  return "";
}

/** משקל גיליון (ק״ג) ומידותיו (מ״מ) → גר׳ למ״ר, מעוגל. 0.1963 ק״ג על 715×1015 = 270 */
export function gsmFromSheet(kg: number, wMm: number, lMm: number): number {
  if (!(kg > 0 && wMm > 0 && lMm > 0)) return 0;
  return Math.round((kg * 1000) / ((wMm * lMm) / 1_000_000));
}

/**
 * מידות הפריסה מתוך שרטוט היחידה של GOLD-NEST: ה־viewBox הוא התיבה החוסמת במ״מ ועוד 4% מהצלע הארוכה מכל צד
 * (pipeline.mjs typeSvg). שרטוט אחר — 0.
 */
export function blankFromDieSvg(svg: string): { w: number; h: number } {
  const vb = /<svg\b[^>]*\bviewBox\s*=\s*["']\s*([-\d.eE]+)[\s,]+([-\d.eE]+)[\s,]+([\d.eE]+)[\s,]+([\d.eE]+)\s*["']/i.exec(svg);
  if (!vb) return { w: 0, h: 0 };
  const W = Number(vb[3]);
  const H = Number(vb[4]);
  if (!(W > 0 && H > 0)) return { w: 0, h: 0 };
  const pad = (Math.max(W, H) / 1.08) * 0.04;
  return { w: Math.round((W - 2 * pad) * 10) / 10, h: Math.round((H - 2 * pad) * 10) / 10 };
}

const MONTHS: Record<string, string> = { january: "01", february: "02", march: "03", april: "04", may: "05", june: "06", july: "07", august: "08", september: "09", october: "10", november: "11", december: "12" };

/** "August 12, 2029" → 2029-08-12 */
function englishDate(text: string): string {
  const m = /([A-Za-z]+)\s+(\d{1,2}),\s*(\d{4})/.exec(text);
  const month = m ? MONTHS[m[1]!.toLowerCase()] : "";
  return m && month ? `${m[3]}-${month}-${m[2]!.padStart(2, "0")}` : "";
}

export type FscRecord = CocFsc & { status: "valid" | "other"; address: string; checkedOn: string };

/**
 * רשומת תעודה מ־search.fsc.org ("Certificate details", נשמרה כ־PDF). בלי AI: הקוד, התעודה, התוקף, הארגון, הכתובת והתקן.
 * לא רשומת FSC — null.
 */
export function parseFscRecord(text: string): FscRecord | null {
  const t = text.replace(/\r/g, "");
  const licence = /LICEN[CS]E\s+CODE\s*:?\s*(FSC-C\d{5,7})/i.exec(t)?.[1] ?? "";
  if (!licence) return null;
  const cert = /CERTIFICATE\s+CODE\s*:?\s*([A-Z]{2,}[A-Z0-9]*-COC-\d+)/i.exec(t)?.[1] ?? "";
  const statusWord = /\n\s*(VALID|SUSPENDED|TERMINATED|EXPIRED|WITHDRAWN)\s*\n/i.exec(t)?.[1]?.toUpperCase() ?? "";
  const until = /VALID\s*\n?\s*Until\s+([A-Za-z]+\s+\d{1,2},\s*\d{4})/i.exec(t)?.[1] ?? /EXPIRY\s+DATE:[\s\S]{0,400}?([A-Z][a-z]+\s+\d{1,2},\s*\d{4})/.exec(t)?.[1] ?? "";
  const org = /Main\s+Address\s*\n\s*([^\n]+)/i.exec(t)?.[1]?.trim() ?? /ORGANIZATION\s+LOCAL\s+NAME:\s*\n\s*([^\n]+)/i.exec(t)?.[1]?.trim() ?? "";
  const addressBlock = /ADDRESS:\s*\n([\s\S]*?)(?:\n\s*https?:|\n\s*Certificate\s+Data)/i.exec(t)?.[1] ?? "";
  const address = addressBlock
    .split("\n")
    .map((line) => line.replace(/\s*-\s*$/, "").replace(/\s+-\s+/g, " ").trim())
    .filter(Boolean)
    .join(", ")
    .replace(/,\s*,/g, ",");
  const standard = /STANDARDS?\s+ASSESSED:\s*\n?\s*(FSC-STD-[^\n]+)/i.exec(t)?.[1]?.trim() ?? "";
  const seen = /DATA\s+LAST\s+UPDATED\s+(\d{1,2})\/(\d{1,2})\/(\d{4})/i.exec(t);
  const checkedOn = seen ? `${seen[3]}-${seen[1]!.padStart(2, "0")}-${seen[2]!.padStart(2, "0")}` : "";
  return { org, licence, cert, standard, validUntil: englishDate(until), status: statusWord === "VALID" ? "valid" : "other", address, checkedOn };
}

/* ── מה שנשמר (coc_facts) ומה שנקרא ממסמך ── */

/** לפריט (kind item): יצרן הקרטון, ספק הגלי ותעודתו, משקל יחידה, שרטוט שהועלה */
export type CocItemFacts = {
  boardMaker: string;
  boardMakerNote: string;
  linerMaker: string;
  linerMakerNote: string;
  linerMaterial: string;
  linerCode: string;
  linerSheetW: number;
  linerSheetL: number;
  linerSheetKg: number;
  linerGlue: string;
  linerRef: string;
  linerRefNote: string;
  unitWeightG: number;
  drawing: string;
  /** הערה לאריזה, נשמרת לפריט */
  packNote: string;
};
/** מפרט קרטון של יצרן + חומר + גרם (kind spec) */
export type CocSpecFacts = { grade: string; revision: string; makerNote: string; props: CocProp[] };
/** FSC של יצרן (kind fsc) */
export type CocFscFacts = { rows: CocFsc[]; checkedOn: string; address: string };
/** האריזה של משלוח אחד (kind pack, לפי תעודה + פקע) */
export type CocPackFacts = Pick<CocPack, "perCarton" | "cartons" | "pallets" | "grossKg">;
/** מה שנשמר מתשובה במסך / ממסמך שאושר */
export type CocFactsPatch = { item?: Partial<CocItemFacts>; spec?: CocSpecFacts; fsc?: CocFscFacts; pack?: CocPackFacts };

export type CocReadKind = "spec" | "supplierCoc" | "fsc" | "drawing" | "other";

/** מסמך שהועלה, כפי שנקרא (coc-read.server.ts) — הצעה לאישור */
export type CocRead = {
  kind: CocReadKind;
  maker: string;
  makerNote: string;
  grade: string;
  /** תאריך / עדכון המסמך כפי שכתוב: "07.2025", "07.10.2026" */
  revision: string;
  props: CocProp[];
  /** תעודת הספק (גלי): חומר, מק״ט, גיליון, משקל גיליון, דבק, מספר תעודה והזמנה */
  material: string;
  code: string;
  sheetW: number;
  sheetL: number;
  sheetKg: number;
  glue: string;
  docNo: string;
  orderNo: string;
  fsc: (CocFsc & { status?: string })[];
  fscAddress: string;
  fscCheckedOn: string;
  /** שרטוט: תמונה (data URL) */
  drawing: string;
  /** מה נקרא ואיך — לשורה במסך */
  how: string;
};

/** מה שנקרא ואושר → איפה נשמר: מפרט ליצרן, תעודת ספק הגלי לפריט, FSC ליצרן, שרטוט לפריט */
export function factsFromRead(read: CocRead, item: Pick<CocItemFacts, "boardMaker" | "linerMaker" | "linerMakerNote" | "linerMaterial">): CocFactsPatch {
  if (read.kind === "drawing") return read.drawing ? { item: { drawing: read.drawing } } : {};
  if (read.kind === "spec")
    return {
      ...(item.boardMaker || !read.maker ? {} : { item: { boardMaker: read.maker, boardMakerNote: read.makerNote } }),
      ...(read.props.length ? { spec: { grade: read.grade, revision: read.revision, makerNote: read.makerNote, props: read.props } } : {}),
    };
  if (read.kind === "fsc") {
    // תעודה שאינה בתוקף לא נשמרת ולא מודפסת
    const rows = read.fsc.filter((f) => f.status !== "other").map(({ org, licence, cert, standard, validUntil }) => ({ org, licence, cert, standard, validUntil }));
    return rows.length ? { fsc: { rows, checkedOn: read.fscCheckedOn, address: read.fscAddress } } : {};
  }
  if (read.kind === "supplierCoc")
    return {
      item: {
        linerMaker: item.linerMaker || read.maker,
        linerMakerNote: item.linerMakerNote || read.makerNote,
        linerMaterial: read.material || item.linerMaterial,
        linerCode: read.code,
        linerSheetW: read.sheetW,
        linerSheetL: read.sheetL,
        linerSheetKg: read.sheetKg,
        linerGlue: read.glue,
        linerRef: read.revision ? `תעודת התאמה ${read.revision}` : "תעודת התאמה של הספק",
        linerRefNote: [read.docNo ? `ת.מ. ${read.docNo}` : "", read.orderNo ? `הזמנה ${read.orderNo}` : ""].filter(Boolean).join(" · "),
      },
    };
  return {};
}

/** שם ספק כמפתח לשמירה: אותיות וספרות בלבד, קטנות — "IP Sun" = "ip-sun" */
export function makerKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9א-ת]/g, "");
}
