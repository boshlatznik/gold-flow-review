/**
 * מה מודפס מתחת לכל פריט ב־Packing List באנגלית (בעלים 24.11, צילום מסומן באדום). חישוב בלבד, בלי מסד ובלי React: הקומפוננטה רק מציירת.
 *   • יש פירוט משטחים (המשטחים שנסרקו מסתכמים לשורה): "Pallet #1 25*2000, Pallet #2 25*2000", ולא "2 X 25*2000" ו"50 boxes · Pallet #1".
 *   • אין: פירוט האריזה של השורה כמו שהיה, ומספר המשטח או כמה משטחים — בלי כמות קרטונים לשורה (הקרטונים הם סך אחד לכל התעודה).
 *   • תעודה מלפני 2.11 (packByLine false) נשארת כמו שהודפסה: הפירוט מהכותרת, בכתיב של אז.
 */
import { numberPallets, packBreakdown, packCounts, palletRowsText, parsePalletNos, sharedPalletLines, totalBoxes, type PalletRow } from "./delivery-pack";

export type PackingLineIn = {
  qty: number;
  perCarton: number;
  cartons: number;
  pallets: number;
  palletNo: string;
  packSplit: string;
  packByLine: boolean;
  palletRows: PalletRow[];
};

export type PackingLineView = {
  /** "Pallet #1 25*2000, Pallet #2 25*2000", או "" */
  pallets: string;
  /** שורות הפירוט של השורה ("2 X 25*2000", "1 X (3*320 + 1*100)"), רק כשאין פירוט משטחים */
  rows: string[];
  /** "Pallet #1" / "2 pallets", בלי קרטונים */
  counts: string;
  /** תעודה מלפני 2.11: הפירוט מהכותרת */
  before: string;
};

export function packingLineViews(lines: PackingLineIn[], headerPerCarton: number): PackingLineView[] {
  const nos = numberPallets(lines.map((line) => ({ palletNo: line.palletNo, count: line.packByLine ? line.palletRows.length : 0 })));
  const shared = sharedPalletLines(lines);
  return lines.map((line, index) => {
    const pallets = line.packByLine && line.palletRows.length ? palletRowsText(line.palletRows, nos[index] ?? [], line.perCarton) : "";
    return {
      pallets,
      rows: line.packByLine && !pallets && line.packSplit ? line.packSplit.split("\n") : [],
      counts: line.packByLine && !pallets ? packCounts({ cartons: 0, pallets: line.pallets, palletNo: line.palletNo, shared: shared[index] }, "en") : "",
      before: !line.packByLine && headerPerCarton ? packBreakdown(line.qty, headerPerCarton).replaceAll("*", "x") : "",
    };
  });
}

/**
 * הטקסט שמודפס מתחת לתיאור הפריט ב־Packing List, בשורה אחת: שורות הפירוט, פירוט המשטחים ("Pallet #1 1*3000 + 1*2000") ומספר המשטח — באותו סדר
 * כמו ההדפסה (components/packing-list.tsx), מופרדים ברווח. אותו טקסט עובר לשם השורה בקובץ לחשבשבת בתעודת יצוא (the owner 8.12, חשבונית 10353), כדי
 * שלא יהיה מנסח שני. תעודה מלפני 2.11 (before) לא כאן: הפירוט שלה מהכותרת, ולא נשלח
 */
export function packingLineText(view: Pick<PackingLineView, "rows" | "pallets" | "counts">): string {
  return [...view.rows, view.pallets, view.counts].map((part) => part.replace(/\s+/g, " ").trim()).filter(Boolean).join(" ");
}

/**
 * כמה משטחים פיזיים יש בתעודה (בעלים דרך ה־CTO, 24.11, #s1b58z / #xn21l4; מחליף את כלל הסכום של #s35hbd): שורות עם אותו מספר משטח יושבות על משטח פיזי אחד,
 * כמו "משטח מספר 1" בתעודה העברית (בעלים 5.11). "No. of Pallets" בהדפסה ושורה 49 בקובץ לחשבשבת = כמה מספרים שונים.
 *   • שורה עם פירוט משטחים: המספרים שמודפסים לה ("Pallet #1, Pallet #2"), אותו מספור כמו packingLineViews.
 *   • שורה בלי פירוט שהוקלד לה מספר: המספרים שהוקלדו, ומספר אחד בשורה עם כמה משטחים ממשיך ממנו (כמו numberPallets).
 *   • שורה בלי מספר בכלל: לפי שדה "משטחים" שלה, משטחים משלה.
 * '1' + '1' → 1 · '1-2' + '3' → 3 · '1' בשורה של שני משטחים + '2' → 2. 0 = לא ידוע.
 */
export function physicalPallets(lines: Pick<PackingLineIn, "pallets" | "palletNo" | "packByLine" | "palletRows">[]): number {
  const printed = numberPallets(lines.map((line) => ({ palletNo: line.palletNo, count: line.packByLine ? line.palletRows.length : 0 })));
  const numbers = new Set<number>();
  let own = 0;
  lines.forEach((line, index) => {
    const field = Math.max(0, Math.trunc(Number(line.pallets) || 0));
    const typed = parsePalletNos(line.palletNo);
    if (line.packByLine && line.palletRows.length) for (const no of printed[index] ?? []) numbers.add(no);
    else if (typed.length) for (const no of field > 0 ? numberPallets([{ palletNo: line.palletNo, count: field }])[0]! : typed) numbers.add(no);
    else own += field;
  });
  return numbers.size + own;
}

/** סך המשטחים בתעודה להדפסה: המשטחים הפיזיים (physicalPallets), אותו מספר כמו שורה 49 בקובץ לחשבשבת (noteFooter). 0 = לא מציגים */
export function packingTotalPallets(lines: Pick<PackingLineIn, "pallets" | "palletNo" | "packByLine" | "palletRows">[]): number {
  if (!lines.length || !lines.every((line) => line.packByLine)) return 0;
  return physicalPallets(lines);
}

/** סך הקרטונים של התעודה, כשכל שורה היא בפירוט שורה (לא מלפני 2.11) וידועה. 0 = לא מציגים */
export function packingTotalBoxes(lines: Pick<PackingLineIn, "cartons" | "packByLine">[]): number {
  return lines.length > 0 && lines.every((line) => line.packByLine) ? totalBoxes(lines) : 0;
}

/**
 * הפוטר של התעודה לחשבשבת ולחשבונית שאיש ה־IT לשעבר מפיק ממנה (בעלים 24.11): שלושה נתונים של כל התעודה, לא של שורה.
 *   • boxes — סך הקרטונים של התעודה (כמו "Total Boxes" בהדפסה). 0 = לא ידוע בכל שורה: לא נשלח.
 *   • perBox — יח׳ בקרטון כשהוא זהה בכל השורות, אחרת 0 (בחשבונית 10343 שתי שורות שונות: 0).
 *   • pallets — המשטחים הפיזיים של התעודה (physicalPallets, #s1b58z / #xn21l4): שורות עם אותו מספר משטח = משטח אחד, כמו "No. of Pallets" בהדפסה.
 *     P00005/26 עם "1-2" ו־"3": 3. עם "1" ו־"2" (משטח #2 משותף): 2. 0 = לא ידוע, לא נשלח.
 */
export type NoteFooter = { boxes: number; perBox: number; pallets: number };

export function noteFooter(lines: PackingLineIn[]): NoteFooter {
  const boxes = packingTotalBoxes(lines);
  const per = [...new Set(lines.map((l) => Math.round(l.perCarton)))];
  const perBox = boxes > 0 && per.length === 1 && per[0]! > 0 ? per[0]! : 0;
  return { boxes, perBox, pallets: physicalPallets(lines) };
}

/**
 * משטחי טיוטה בסריקה כמו שורות delivery_pallets, שנכתבות רק בהנפקה (P00005/26, 24.11: הטיוטה הודפסה בלי "Pallet #1 …" כי לא היו לה שורות).
 * בלי קרטונים שנלקחו מתוך משטח: הם לא משטח בתעודה.
 */
export function notePalletsOfScan(pallets: { woNo: string; orderId: string; qty: number; cartons?: number; loose?: boolean }[]): { wo_no: string; order_id: string; qty: number; cartons: number }[] {
  return pallets.filter((p) => !p.loose).map((p) => ({ wo_no: p.woNo, order_id: p.orderId, qty: Number(p.qty), cartons: Number(p.cartons) || 0 }));
}

/**
 * מה לא מודפס בסיכום של תעודת ייצוא (הבעלים 17.12.2026: "אני רוצה שליטה האם יופיע המידע no of pallets כן או לא יסומן V"; migration 0379 note_hide).
 *   • pallets — No. of Pallets. boxes — No of boxes / Quantity per Box / Total Boxes. weight — Total Weight.
 * מה שמוסתר בתעודה גם לא נשלח לחשבונית בחשבשבת (הפוטר והמשקל, hashLinesFor), כדי שהתעודה והחשבונית יתאימו. ריק = הכול, כמו עד היום.
 */
export const NOTE_HIDE = ["pallets", "boxes", "weight"] as const;
export type NoteHideKey = (typeof NOTE_HIDE)[number];

/** ערך מהמסד / מהטופס → רשימה נקייה, בסדר קבוע, בלי כפולים ובלי מה שלא מוכר */
export function cleanNoteHide(v: unknown): NoteHideKey[] {
  const list = Array.isArray(v) ? v.map(String) : typeof v === "string" ? v.replace(/^\{|\}$/g, "").split(",") : [];
  const set = new Set(list.map((s) => s.trim().replace(/^"|"$/g, "")));
  return NOTE_HIDE.filter((key) => set.has(key));
}

export type PackingSummaryIn = {
  lines: (PackingLineIn & { cartons: number })[];
  cartons: number;
  perCarton: number;
  pallets: number;
  weightKg: number;
  hide: readonly string[];
};

const enNum = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 1 });

/**
 * שורות הסיכום מתחת לטבלה ב־Packing List — אותו חישוב להדפסה (components/packing-list.tsx) ול־PDF הטקסט (packing-pdf.server.ts).
 * תעודה מלפני 2.11 (בלי פירוט שורה): No of boxes / Quantity per Box / No. of Pallets מהכותרת. אחרת: Total Boxes ו־No. of Pallets רק כשידועים.
 * ערך ריק מודפס "—". מה שב־hide לא מודפס בכלל.
 */
export function packingSummary(input: PackingSummaryIn): [string, string][] {
  const hide = new Set(input.hide);
  const rows: [string, string, NoteHideKey][] = [];
  if (!input.lines.some((line) => line.packByLine)) {
    rows.push(["No of boxes:", input.cartons ? enNum(input.cartons) : "", "boxes"]);
    rows.push(["Quantity per Box:", input.perCarton ? enNum(input.perCarton) : "", "boxes"]);
    rows.push(["No. of Pallets:", input.pallets ? enNum(input.pallets) : "", "pallets"]);
  }
  const boxes = packingTotalBoxes(input.lines);
  if (boxes > 0) rows.push(["Total Boxes:", enNum(boxes), "boxes"]);
  const pallets = packingTotalPallets(input.lines);
  if (pallets > 0) rows.push(["No. of Pallets:", enNum(pallets), "pallets"]);
  rows.push(["Total Weight (kg):", input.weightKg ? enNum(input.weightKg) : "", "weight"]);
  return rows.filter(([, , key]) => !hide.has(key)).map(([label, value]) => [label, value]);
}

/** הפוטר והמשקל שנשלחים לחשבשבת, בלי מה שהוסתר בתעודה (0 / "" = השדה לא נשלח, כמו ערך לא ידוע) */
export function hashFooterShown<F extends { boxes: number; perBox: number; pallets: number }>(footer: F, weight: string, hide: readonly string[]): { footer: F; weight: string } {
  const h = new Set(hide);
  return {
    footer: { ...footer, ...(h.has("boxes") ? { boxes: 0, perBox: 0 } : {}), ...(h.has("pallets") ? { pallets: 0 } : {}) },
    weight: h.has("weight") ? "" : weight,
  };
}

/** Country of Origin בתעודת ייצוא: מדינת המפעל (plants.country). ריק = אות הזהב, ישראל */
const COUNTRY_NAMES: Record<string, string> = { IL: "Israel", US: "United States", GB: "United Kingdom", DE: "Germany", FR: "France", IT: "Italy", ES: "Spain", NL: "Netherlands", IN: "India", TH: "Thailand", CN: "China" };
export function originCountry(code: string | null | undefined): string {
  const c = String(code ?? "").trim().toUpperCase();
  return c === "" ? "Israel" : (COUNTRY_NAMES[c] ?? c);
}
