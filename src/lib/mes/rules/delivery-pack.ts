/**
 * פירוט האריזה בתעודת משלוח (עברית ואנגלית): משטחים, קרטונים, יח׳ בקרטון ומשקל כללי (משתמש, 14.10.2026).
 *
 * • כל שורה לפי הכמות והיחידות בקרטון שלה (בעלים 2.11: "הפירוט צריך להופיע צמוד לפריט… עם גורמי אירוז שונים").
 *   יח׳ בקרטון מוצע מהפקע (מתוויות המיכל, אחרת מהאריזה); מספר הקרטונים מחושב, לא מוקלד.
 * • "102*320 + 1*230": הכמות המלאה ואז הקרטון החלקי (בעלים 2.11). כולם מלאים "100*320"; פחות מקרטון "1*230".
 * • משקל יחסי (בעלים 2.11: "תעשה באופן יחסי"): קרטון חלקי שוקל את החלק שלו ממשקל קרטון מלא.
 * • משטחים וקרטונים הם של השורה (בעלים 2.11: "כמות המשטחים היא לכל פריט בשורה - לא מסכמים כמות בין שורות - אותו דבר לקרטונים").
 * • תעודה שהונפקה לפני 2.11 לא משתנה (בעלים: "לא לגעת"): delivery_lines.pack_by_line = false שם, וההדפסה נשארת כמו שהייתה.
 * לא עושה: לא ניגש למסד.
 */
import { fmtDateTime } from "./dates";
import { cartonsFor } from "./carton-count";
import { motherNo } from "./pallet-merge";

/**
 * "פרטים" של שורה — בתעודה, בתווית, באישור ההזמנה ובכל מקום (בעלים 3.11, M00011: "הפרטים ריקים"): orders.lot בלבד, מה שבעמודת
 * "פרטים" של השורה בהזמנה. orders.details הוא תקציר המפרט של כל ההזמנה (כותרת · מקור · חומר…), זהה לכל השורות, ולא פרט של שורה:
 * בהזמנה PO26000094 תווית של 1003335 (שורה בלי פרטים) הראתה "קמומיל יש · הזמנת רכש" — שם השורה הראשונה (בעלים 22.11).
 */
export function noteLineDetails(lot: string | null | undefined): string {
  return String(lot ?? "").trim();
}

/** כמה קרטונים, וכמה יחידות בכל אחד */
export type PackPart = { count: number; units: number };

/** הקרטונים לפי הכמות: המלאים, ואחריהם האחרון אם הוא חלקי. [] כשאין יח׳ בקרטון */
export function packParts(qty: number, perCarton: number): PackPart[] {
  const fit = cartonsFor(qty, perCarton);
  if (!fit) return [];
  if (!fit.last) return [{ count: fit.cartons, units: fit.perCarton }];
  return fit.cartons > 1 ? [{ count: fit.cartons - 1, units: fit.perCarton }, { count: 1, units: fit.last }] : [{ count: 1, units: fit.last }];
}

/** חיבור קרטונים של כמה משטחים: לפי מספר היחידות, מהגדול לקטן */
export function addParts(lists: PackPart[][]): PackPart[] {
  const byUnits = new Map<number, number>();
  for (const part of lists.flat()) byUnits.set(part.units, (byUnits.get(part.units) ?? 0) + part.count);
  return [...byUnits].map(([units, count]) => ({ count, units })).sort((a, b) => b.units - a.units);
}

export function partsCartons(parts: PackPart[]): number {
  return parts.reduce((n, p) => n + p.count, 0);
}

export function partsQty(parts: PackPart[]): number {
  return parts.reduce((n, p) => n + p.count * p.units, 0);
}

export function partsText(parts: PackPart[]): string {
  return parts.map((p) => `${p.count}*${p.units}`).join(" + ");
}

/** משקל בק״ג (ספרה אחת אחרי הנקודה): קרטון מלא = משקל הקרטון, חלקי — לפי היחידות שבו. 0 = לא ידוע */
export function partsWeight(parts: PackPart[], perCarton: number, cartonKg: number): number {
  const kg = Number(cartonKg);
  const full = perCarton > 0 ? perCarton : Math.max(0, ...parts.map((p) => p.units));
  if (!(kg > 0) || !(full > 0)) return 0;
  return Math.round(parts.reduce((sum, p) => sum + (p.count * kg * p.units) / full, 0) * 10) / 10;
}

/** "102*320 + 1*230" (או "100*320" כשכולם מלאים, "1*230" כשפחות מקרטון). "" כשאין יח׳ בקרטון */
export function packBreakdown(qty: number, perCarton: number): string {
  return partsText(packParts(qty, perCarton));
}

export type PackedLine = { perCarton: number; cartons: number; split: string; weightKg: number };

/** שורת תעודה מהכמות, יח׳ בקרטון ומשקל קרטון. בלי יח׳ בקרטון — אין קרטונים ואין פירוט, לא חישוב שקרי */
export function packedLine(qty: number, perCarton: number, cartonKg = 0): PackedLine {
  const parts = packParts(qty, perCarton);
  if (!parts.length) return { perCarton: 0, cartons: 0, split: "", weightKg: 0 };
  return { perCarton: Math.round(perCarton), cartons: partsCartons(parts), split: partsText(parts), weightKg: partsWeight(parts, perCarton, cartonKg) };
}

/**
 * כותרת התעודה. משטחים וקרטונים לא מסוכמים בין שורות: בכותרת רק כשיש שורה אחת (ל־C.O.C של אותה שורה).
 * יח׳ בקרטון ומשקל קרטון — רק כשהם זהים בכל השורות. משקל כללי — סכום, ובלי משקל של שורה אין סה״כ (סכום חלקי היה נקרא כמשלוח כולו).
 */
export function packTotals(lines: { pallets?: number; perCarton: number; cartons: number; cartonKg: number; weightKg: number }[]): { pallets: number; cartons: number; perCarton: number; cartonKg: number; weightKg: number } {
  const counted = lines.filter((l) => l.cartons > 0);
  const whole = counted.length > 0 && counted.length === lines.length;
  const one = (values: number[]) => (new Set(values).size === 1 ? values[0]! : 0);
  const single = lines.length === 1 ? lines[0]! : null;
  return {
    pallets: single?.pallets ?? 0,
    cartons: single?.cartons ?? 0,
    perCarton: whole ? one(counted.map((l) => l.perCarton)) : 0,
    cartonKg: one(counted.map((l) => l.cartonKg)),
    weightKg: whole && counted.every((l) => l.weightKg > 0) ? Math.round(counted.reduce((n, l) => n + l.weightKg, 0) * 10) / 10 : 0,
  };
}

/**
 * שורת טיוטה אחרי עריכה (בעלים 5.11). יח׳ בקרטון שהשתנו מחשבים מחדש קרטונים ופירוט, כמו בטופס.
 * לא השתנו — נשאר מה שנספר (בסריקה "4 X 5*320 + …" ותוויות), ומשקל הקרטון נותן רק את המשקל: יחסי, כמו בכל תעודה.
 */
export function lineAfterEdit(line: { qty: number; perCarton: number; cartons: number; split: string }, perCarton: number, cartonKg: number): PackedLine {
  if (perCarton !== line.perCarton) return packedLine(line.qty, perCarton, cartonKg);
  const kg = Number(cartonKg) > 0 ? Number(cartonKg) : 0;
  const weight = line.split && line.perCarton > 0 ? (line.qty * kg) / line.perCarton : line.cartons * kg;
  return { perCarton: line.perCarton, cartons: line.cartons, split: line.split, weightKg: Math.round(weight * 10) / 10 };
}

/** מספר המשטח כמו שהמחסן קורא לו: "1", "1-3", "1,2" (בעלים 5.11: שתי שורות על "משטח מספר 1" הן משטח אחד, לא שניים). רק ספרות, מקף ופסיק */
export function cleanPalletNo(raw: unknown): string {
  return String(raw ?? "").replace(/[^\d,-]/g, "").slice(0, 20);
}

/** "Pallet #1", "Pallets #1-3" · "משטח מספר 1", "משטחים 1-3" */
export function palletNoLabel(no: string, lang: DeliveryLang): string {
  if (!no) return "";
  const many = /[,-]/.test(no);
  if (lang === "en") return `${many ? "Pallets" : "Pallet"} #${no}`;
  return many ? `משטחים ${no}` : `משטח מספר ${no}`;
}

/**
 * "103 קרטונים · 5 משטחים" ליד הפריט; עם מספר משטח: "103 קרטונים · משטח מספר 1". מה שלא ידוע לא מופיע.
 * shared — מספר המשטח של השורה מופיע גם בשורה אחרת (משטח פיזי אחד לשני פריטים, the owner 1.12 M00317/26): "משטח מספר 1 (משותף)", כדי שלא ייקרא כשני משטחים.
 */
export function packCounts(line: { cartons: number; pallets: number; palletNo?: string; shared?: boolean }, lang: DeliveryLang): string {
  const word = (n: number, one: string, many: string) => (n === 1 ? one : `${n.toLocaleString(lang === "en" ? "en-US" : "he-IL")} ${many}`);
  const cartons = lang === "en" ? word(line.cartons, "1 box", "boxes") : word(line.cartons, "קרטון אחד", "קרטונים");
  const pallets = lang === "en" ? word(line.pallets, "1 pallet", "pallets") : word(line.pallets, "משטח אחד", "משטחים");
  const numbered = line.palletNo ? `${palletNoLabel(line.palletNo, lang)}${line.shared ? (lang === "en" ? " (shared)" : " (משותף)") : ""}` : "";
  return [line.cartons > 0 ? cartons : "", numbered || (line.pallets > 0 ? pallets : "")].filter(Boolean).join(" · ");
}

/** עמודת "משטחים" בשורה של התעודה העברית (the owner 1.12: "רשום בשמאל את כמות המשטחים לכל שורה"): כמה משטחים לשורה עצמה, לא מספר המשטח. "" כשלא ידוע או בתעודה מלפני 2.11 */
export function linePalletCell(line: { pallets: number; packByLine?: boolean }): string {
  const n = Math.trunc(Number(line.pallets) || 0);
  return line.packByLine && n > 0 ? n.toLocaleString("he-IL") : "";
}

/** לכל שורה: האם מספר משטח שהוקלד בה מופיע גם בשורה אחרת של התעודה (משטח משותף). שורה בלי מספר — לא משותפת: אין ממה לדעת */
export function sharedPalletLines(lines: { palletNo?: string }[]): boolean[] {
  const nos = lines.map((line) => new Set(parsePalletNos(line.palletNo ?? "")));
  return nos.map((mine, i) => [...mine].some((no) => nos.some((other, j) => j !== i && other.has(no))));
}

/**
 * כמה משטחים נושאים את הסחורה של כל שורה (the owner 1.12, M00317/26: "כמות המשטחים רשומה לא נכונה"): המשטחים השונים שקשורים לתעודה (delivery_pallets)
 * של אותה הזמנה ואותה פקע, בלי קרטונים שנחתכו ממשטח. null = לא ידוע, והשורה נשארת עם מה שנשמר בה:
 *   • אין משטח קשור (סחורה מהמערכת הישנה, או בלי משטחים);
 *   • המשטחים לא מסתכמים לכמות השורה (חלק מהסחורה על משטח שלא נקשר — לא מנחשים);
 *   • שתי שורות של אותה הזמנה ופקע (אי אפשר לדעת איזה משטח של איזו).
 * לא מסכם בין שורות (בעלים 2.11): כל שורה רק את המשטחים שלה.
 */
export function linkedPalletCounts(
  lines: { order_id: string; job_no: string; qty: number | string }[],
  linked: { wo_no: string; order_id: string; qty: number | string }[],
): (number | null)[] {
  const key = (orderId: string, no: string) => `${orderId}|${motherNo(no)}`;
  const sameKey = new Map<string, number>();
  for (const l of lines) sameKey.set(key(l.order_id, l.job_no), (sameKey.get(key(l.order_id, l.job_no)) ?? 0) + 1);
  return lines.map((line) => {
    const k = key(line.order_id, line.job_no);
    if ((sameKey.get(k) ?? 0) !== 1) return null;
    const rows = [...new Map(linked.filter((r) => key(r.order_id, r.wo_no) === k).map((r) => [r.wo_no, r])).values()];
    if (!rows.length) return null;
    if (Math.round(rows.reduce((n, r) => n + Number(r.qty), 0)) !== Math.round(Number(line.qty))) return null;
    return rows.length;
  });
}

/**
 * משטח פיזי בתעודה (Packing List, בעלים 24.11): מה שנסרק לתוכה (delivery_pallets). כל משטח מקבל מספר משלו בתעודה, גם שני משטחים של אותו מק״ט
 * ("Pallet #1 25*2000, Pallet #2 25*2000"). המספר הוא מספר המשטח בתעודה, לא מספר תת־הפק״ע וגם לא shipNo.
 */
export type PalletRow = { woNo: string; qty: number; cartons: number };

/** "1" → [1], "1-3" → [1,2,3], "1,2" → [1,2], "1,3-4" → [1,3,4]. עד 200 מספרים. מה שאינו מספר — נזרק */
export function parsePalletNos(raw: string): number[] {
  const out: number[] = [];
  for (const part of String(raw ?? "").split(",")) {
    const m = /^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(part);
    if (!m) continue;
    const from = Number(m[1]);
    const to = m[2] === undefined ? from : Number(m[2]);
    for (let n = from; n <= Math.max(from, to) && out.length < 200; n++) out.push(n);
  }
  return out;
}

/**
 * מספרי המשטחים של כל שורה בתעודה (בעלים 24.11, דרך ה־CTO #infppd: "אני ממספר איך שאני רוצה, לא לפי סדר מסוים כפי שבתעודה").
 *   • מה שהוקלד הוא חוק: רשימה או טווח ("1,2", "1-2", "7", "3,5") מודפסים בדיוק כמו שהוקלדו ובסדר שהוקלדו. בלי ניקוי כפילויות ובלי דילוג מול שורות
 *     אחרות: חזרה בין שורות מותרת, כי על משטח פיזי אחד יכולים לשבת שני פריטים.
 *   • מספר אחד n בשורה עם כמה משטחים: הראשון n, והבאים ממשיכים ממנו (n+1, …). רשימה קצרה ממספר המשטחים ממשיכה אחרי האחרון שבה.
 *   • רק שורה שלא הוקלד בה כלום מקבלת מספור אוטומטי: מהמספר שאחרי הגבוה ביותר שנמצא בשימוש עד כה בתעודה.
 * count — כמה משטחים יש לשורה; 0 — אין פירוט משטחים (מה שהוקלד עדיין נחשב "בשימוש" לשורות הבאות).
 */
export function numberPallets(lines: { palletNo: string; count: number }[]): number[][] {
  let top = 0;
  return lines.map((line) => {
    const typed = parsePalletNos(line.palletNo);
    const count = Math.max(0, line.count);
    let nos: number[];
    if (!typed.length) nos = Array.from({ length: count }, (_, i) => top + 1 + i);
    else if (typed.length >= count) nos = typed.slice(0, count);
    else nos = [...typed, ...Array.from({ length: count - typed.length }, (_, i) => typed[typed.length - 1]! + 1 + i)];
    top = Math.max(top, ...typed, ...nos);
    return nos;
  });
}

/** [1,2,3,5] → "1-3,5": כמו שמקלידים בשדה מספר המשטח */
export function palletNosText(nos: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < nos.length; ) {
    let j = i;
    while (j + 1 < nos.length && nos[j + 1] === nos[j]! + 1) j++;
    out.push(j > i ? `${nos[i]}-${nos[j]}` : String(nos[i]));
    i = j + 1;
  }
  return out.join(",");
}

/** "Pallet #1 25*2000, Pallet #2 25*2000" (בעלים 24.11, #g8mg39): לכל משטח המספר שלו וקרטוניו. בלי יח׳ בקרטון — כמה קרטונים נספרו; בלי זה גם — רק המספר */
export function palletRowsText(rows: PalletRow[], nos: number[], perCarton: number): string {
  return rows
    .map((row, i) => {
      const detail = perCarton > 0 ? packBreakdown(row.qty, perCarton) : row.cartons > 0 ? `${row.cartons} ${row.cartons === 1 ? "box" : "boxes"}` : "";
      return [`Pallet #${nos[i] ?? i + 1}`, detail].filter(Boolean).join(" ");
    })
    .join(", ");
}

/**
 * סך הקרטונים של כל התעודה (בעלים 24.11: "לא צריך כמות קרטונים כללית לשורה אלא לכל התעודה"). רק כשידוע בכל שורה: סכום חלקי היה נקרא כמשלוח כולו. 0 = לא ידוע
 */
export function totalBoxes(lines: { cartons: number; packByLine?: boolean }[]): number {
  if (!lines.length || lines.some((l) => !(l.cartons > 0))) return 0;
  return lines.reduce((n, l) => n + l.cartons, 0);
}

export type DeliveryLang = "he" | "en";

/** שם המסמך לפי השפה שלו (בעלים 5.11: "בכותרת המסמך רשום בעברית") */
export function noteName(lang: DeliveryLang): string {
  return lang === "en" ? "Packing List" : "תעודת משלוח";
}

/** שורת מקום האספקה בתעודה: שעות קבלה, ואחריהן מה שעוד כתוב על המקום (תיאום מראש, תעודה של הלקוח) */
export function shipInfoLine(hours: string, extra: string, lang: DeliveryLang): string {
  const h = hours.trim();
  return [h ? (lang === "en" ? `Delivery hours ${h}` : `שעות קבלה ${h}`) : "", extra].filter(Boolean).join(" · ");
}

/** ההפך, לעריכה בטיוטה: השעות בשדה שלהן, והשאר נשאר כמו שהוא */
export function splitShipInfo(info: string): { hours: string; extra: string } {
  const m = /^(?:שעות קבלה|Delivery hours) ([^·]*?)(?: · (.*))?$/.exec(info.trim());
  return m ? { hours: m[1]!.trim(), extra: (m[2] ?? "").trim() } : { hours: "", extra: info.trim() };
}

/** סדרת המספור: עברית M (26/M00001), אנגלית P (26/P00001) */
export function shipSeries(lang: DeliveryLang): "M" | "P" {
  return lang === "en" ? "P" : "M";
}

/** HS CODE חובה ללקוח חו״ל. מחזיר את הסיבה לעצירה, או "" */
export function foreignCardProblem(card: { foreign: boolean; hsCode: string }): string {
  if (card.foreign && !card.hsCode.trim()) return "ללקוח חו״ל חובה למלא HS CODE";
  return "";
}

export const INCOTERMS = ["EXW", "FCA", "FAS", "FOB", "CFR", "CIF", "CPT", "CIP", "DAP", "DPU", "DDP"] as const;
export const CURRENCIES = ["USD", "EUR", "GBP"] as const;

/**
 * כתובת אספקה בכמה שורות (בעלים 24.11: "אני צריך מספר שורות לכתובת האספקה", כמו Ship To בחשבונית 10343).
 * נשמרת עם ירידות שורה: עד 6 שורות, בלי שורות ריקות ורווחים כפולים, עד max תווים.
 */
export function cleanAddress(raw: unknown, max = 200): string {
  if (typeof raw !== "string") return "";
  const lines = raw
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .slice(0, 6);
  return lines.join("\n").slice(0, max).trim();
}

/** אותה כתובת בשורה אחת, מופרדת בפסיק: לשורת "פרטי אספקה" בעברית ולגוגל (geocode) */
export function addressOneLine(address: string): string {
  return address.replace(/\s*\n\s*/g, ", ").trim();
}

/**
 * כתובת שנבחרה בתעודה נשארת (בעלים 25.11, P00005/26: "הכתובת השתנתה!! בחרתי כתובת אחרת!").
 * בהנפקה, מקום מסידור המשלוחים מחליף את הכתובת רק כשהיא ריקה או אחת מברירות המחדל שהתעודה נפתחה איתן
 * (המקום הראשון בכרטיס, הכתובת בכרטיס, הכתובת בהזמנה). השוואה בלי רישיות, רווחים, פסיקים וירידות שורה.
 */
export function addressIsDefault(address: string, defaults: string[]): boolean {
  const norm = (text: string) => addressOneLine(text ?? "").replace(/[\s,]+/g, " ").trim().toLowerCase();
  const own = norm(address);
  return !own || defaults.some((d) => norm(d) !== "" && norm(d) === own);
}

/**
 * Two signs on one physical pallet (the owner 2.12, the one app: "סריקת שלט ראשון וסימון באפליקציה של שלט נוסף על אותו משטח"): the number both lines
 * get in the draft's own "pallet number" field — the first line's, when it already has exactly one; otherwise the next number after the highest
 * one typed on the note (an empty line is numbered at print from after the highest, so the two never collide).
 */
export function sharedPalletNo(firstNo: string, allNos: string[]): string {
  const own = parsePalletNos(cleanPalletNo(firstNo));
  if (own.length === 1) return String(own[0]);
  const used = allNos.flatMap((n) => parsePalletNos(cleanPalletNo(n)));
  return String((used.length ? Math.max(...used) : 0) + 1);
}

/* התעודה החתומה עצמה (הבעלים 2.12): החתימה בתחתית התעודה — ראו _test/db/note-signed.test.ts. כאן ולא בקובץ משלו: קובץ נפרד שנטען משני מסכים נהיה chunk חדש */
export type SignedReceipt = { name: string; at: string; image: string };

/** The fields of a delivery document that the signed receipt reads. Written here, not imported from api/delivery: a rules file that imports the api closes an import cycle (hash-bell.test.ts, "no import in a cycle") */
type Signed = { status: string; podPhone: { signer: string; at: string } | null; podUrl: string; podMime: string };

export function signedReceipt(doc: Signed): SignedReceipt | null {
  if (doc.status !== "shipped") return null;
  const pod = doc.podPhone;
  if (!pod || !pod.signer.trim()) return null;
  if (!doc.podUrl || !doc.podMime.startsWith("image/")) return null;
  return { name: pod.signer.trim(), at: pod.at ? fmtDateTime(pod.at) : "", image: doc.podUrl };
}
