/**
 * סריקת משטחים לטיוטת תעודת משלוח (משתמש, 19.10.2026) — החלק שלא ניגש למסד.
 *
 * • המשטח = תת־הפקע שנוצרה כשהמשטח יצא מהתחנה ("245356/3"), והיא שעומדת ב"ממתין למשלוח". זה גם הברקוד שעל השלט.
 * • קוד שנסרק: "245356/3", הכתיב הישן "245356/מ3", או WO|245356|P|3. מספר פקע לבד ("245356") — בוחרים משטח מהרשימה.
 * • שורת תעודה = פקע אם + הזמנה (מק״ט). משטחים של אותה פקע ואותו מק״ט מתקפלים לשורה אחת: כמות, קרטונים
 *   ומשטחים = סכום מה שנסרק. שני מק״טים / שתי פקעות = שתי שורות.
 * • קרטונים במשטח: מה שדווח, אחרת הכמות לחלק ליח׳ בקרטון של האריזה, מעוגל למעלה.
 * • הפירוט בשורה לפי משטחים (בעלים 2.11): "4 X 5*320 + 1 X (3*320 + 1*100)" — המשטחים המלאים, ואחריהם משטח עם קרטון חלקי.
 *   משטח חלקי נוסף בשורת פירוט משלו, באותה שורת תעודה (המלאי וחשבשבת לפי שורה אחת לפקע + מק״ט, כמו קודם).
 */
import { comboMembers, jobFromScan } from "./scan-code";
import { addParts, packParts, partsQty, partsText, type PackPart } from "./delivery-pack";
import { flowFromScan } from "./flow";
import { motherNo, samePalletNo } from "./pallet-merge";

export type ScanCode = { woNo: string } | { jobNo: string } | null;

/** מה נסרק: משטח מסוים (מספר תת־פקע), פקע לבד (בוחרים משטח), או לא מזוהה */
export function parsePalletCode(raw: string): ScanCode {
  const flow = flowFromScan(String(raw ?? ""));
  // ה־QR של השלט (מאז 29.10): כתובת מסלול הפקע — המשטח ב־c
  // ה־QR של שלט בלי לוגו הוא טקסט ("שילוט משטח / יעד: 192380/1/5 / …"): המשטח שהוא הולך אליו, כמו בסריקה בתחנה (jobFromScan)
  const sign = !flow && /^\s*שילוט משטח/.test(String(raw ?? "")) ? jobFromScan(String(raw)) : null;
  const text = flow?.code || (sign && "code" in sign ? sign.code : String(raw ?? "").trim());
  if (!text) return null;
  const wo = /^WO\s*[|:;\s]\s*([A-Z0-9/-]+?)\s*[|:;\s]\s*P\s*[|:;\s]\s*(\d{1,4})$/i.exec(text);
  if (wo) return { woNo: `${samePalletNo(wo[1]!)}/${Number(wo[2])}` };
  // שלט של פקע מאוחדת ("A+B+C+D"): המשטחים של כל הפקעות שבה, לבחירה (כמו מספר פקע לבד)
  const members = comboMembers(text);
  if (members.length) return { jobNo: members.join("+") };
  const clean = samePalletNo(text).replace(/\s+/g, "");
  if (!/^[A-Z0-9/-]+$/.test(clean)) return null;
  // "COMB/0015" הוא שם קומבינציה (פקע), לא משטח 15
  if (/^COMB\/\d+$/.test(clean)) return { jobNo: clean };
  if (/^.+\/\d{1,4}$/.test(clean)) return { woNo: clean };
  return { jobNo: clean };
}

/** מספר המשטח בתוך הפקע: "245356/3" → 3 ("" לפקע עצמה) */
export function palletIndex(woNo: string): string {
  const m = /\/(\d{1,4})$/.exec(samePalletNo(woNo));
  return m && woNo !== motherNo(woNo) ? m[1]! : "";
}

/** קרטונים במשטח: מה שדווח על המשטח, אחרת כמות / יח׳ בקרטון מעוגל למעלה; 0 = לא ידוע */
export function palletCartons(qty: number, perCarton: number, reported = 0): number {
  if (reported > 0) return Math.round(reported);
  if (!(qty > 0) || !(perCarton > 0)) return 0;
  return Math.ceil(qty / perCarton);
}

/** משטח של קרטונים מלאים בלבד: סוג קרטון אחד, ולא קרטון בודד קטן מהרגיל */
function fullPallet(parts: PackPart[], perCarton: number): boolean {
  return parts.length === 1 && (parts[0]!.count > 1 || parts[0]!.units >= perCarton);
}

/**
 * הפירוט של שורה מקופלת. משטח אחד — "3*320 + 1*100". כמה משטחים — "4 X 5*320 + 1 X (3*320 + 1*100)":
 * משטחים מלאים זהים יחד, אחריהם המשטח החלקי הראשון, וכל משטח חלקי נוסף בשורת פירוט נפרדת (מופרדות ב־\n).
 * "" כשלמשטח אחד אין פירוט מדויק: נשארים הקרטונים שנספרו.
 */
export function palletsSplit(pallets: { parts: PackPart[]; perCarton: number }[]): string {
  if (!pallets.length || pallets.some((p) => !p.parts.length)) return "";
  if (pallets.length === 1) return partsText(pallets[0]!.parts);
  const full = new Map<string, number>();
  const partial: string[] = [];
  for (const p of pallets) {
    const text = partsText(p.parts);
    if (fullPallet(p.parts, p.perCarton)) full.set(text, (full.get(text) ?? 0) + 1);
    else partial.push(`1 X (${text})`);
  }
  const first = [...[...full].map(([text, n]) => `${n} X ${text}`), ...partial.slice(0, 1)].join(" + ");
  return [first, ...partial.slice(1)].join("\n");
}

/**
 * מה יש במשטח: תוויות המיכל שהודפסו עליו אם הן מסתכמות לכמות המשטח, אחרת לפי יח׳ בקרטון.
 * מה שקיבל תווית ממשיך עם הפקע (בעלים 3.11), אז תוויות על חלק מהכמות הן מצב רגיל: השאר לפי יח׳ בקרטון.
 * יותר תוויות מהכמות (תויג בשתי תחנות, או שחלק יצא במשטח אחר): הן כבר לא מתארות את המשטח.
 * אין יח׳ בקרטון: [] — אין פירוט מדויק, ונשאר מספר הקרטונים שנספר (palletCartons).
 */
export function palletParts(qty: number, perCarton: number, labels: PackPart[] = []): PackPart[] {
  const whole = Math.round(qty);
  const labelled = partsQty(labels);
  if (labels.length && labelled === whole) return addParts([labels]);
  if (labels.length && !(perCarton > 0)) return [];
  if (labels.length && labelled < whole) return addParts([labels, packParts(whole - labelled, perCarton)]);
  return packParts(qty, perCarton);
}

/** loose — קרטונים שנלקחו מתוך המשטח (סריקת קרטונים, בעלים 16.11), ולא המשטח כולו: לא נספר כמשטח בתעודה */
export type ScanPallet = { woId: string; woNo: string; orderId: string; itemCode: string; description: string; orderNo: string; qty: number; cartons: number; perCarton: number; parts: PackPart[]; split: string; loose?: boolean };
/**
 * sharedNo — the line sits on a physical pallet with another line ("שלט נוסף על אותו משטח", the owner 2.12): that pallet's number, as the note
 * prints it ("משטח מספר N (משותף)"). "" = not shared. Set by loadDraft from the draft note's lines (the owner 13.12: the scan screen didn't show it)
 */
export type FoldedLine = { key: string; jobNo: string; orderId: string; itemCode: string; description: string; orderNo: string; qty: number; cartons: number; perCarton: number; parts: PackPart[]; split: string; pallets: number; woIds: string[]; sharedNo?: string };

/**
 * The physical pallets of a scan draft (the owner 13.12, "לא מציגה גם כמו שצריך"): lines that share a pallet number are one pallet,
 * every other scanned pallet is its own. Loose cartons are no pallet.
 */
export function physicalOfDraft(lines: Pick<FoldedLine, "pallets" | "sharedNo">[]): number {
  const shared = new Set(lines.filter((l) => l.sharedNo).map((l) => l.sharedNo));
  return shared.size + lines.filter((l) => !l.sharedNo).reduce((n, l) => n + l.pallets, 0);
}

/** קיפול לשורות תעודה: פקע אם + הזמנה. סדר — לפי הסריקה הראשונה של כל שורה */
export function foldLines(pallets: ScanPallet[]): FoldedLine[] {
  const out = new Map<string, FoldedLine>();
  const ofLine = new Map<string, ScanPallet[]>();
  for (const p of pallets) {
    const jobNo = motherNo(p.woNo);
    const key = `${jobNo}|${p.orderId}`;
    const line = out.get(key) ?? { key, jobNo, orderId: p.orderId, itemCode: p.itemCode, description: p.description, orderNo: p.orderNo, qty: 0, cartons: 0, perCarton: p.perCarton, parts: [], split: "", pallets: 0, woIds: [] };
    line.qty += p.qty;
    line.cartons += p.cartons;
    ofLine.set(key, [...(ofLine.get(key) ?? []), p]);
    if (!p.loose) line.pallets += 1;
    line.woIds.push(p.woId);
    out.set(key, line);
  }
  return [...out.values()].map((line) => {
    const own = ofLine.get(line.key)!;
    // קרטונים בלי משטח: הפירוט הוא הקרטונים עצמם ("12*320 + 1*100"), גם כשנלקחו משני משטחים
    if (own.every((p) => p.loose)) {
      const parts = own.some((p) => !p.parts.length) ? [] : addParts(own.map((p) => p.parts));
      return { ...line, split: partsText(parts), parts };
    }
    const split = palletsSplit(own);
    // parts — לחישוב המשקל. משטח בלי פירוט מדויק: [] והמשקל לפי הקרטונים שנספרו
    return { ...line, split, parts: split ? addParts(own.map((p) => p.parts)) : [] };
  });
}

/** מקום האספקה של הזמנה — להשוואה בין משטחים ("לא לערבב יעדים"). ריק = כתובת הלקוח */
export function placeKey(place: { name?: string; address?: string; city?: string }): string {
  return [place.name, place.address, place.city].map((s) => String(s ?? "").replace(/\s+/g, " ").trim().toLowerCase()).filter(Boolean).join("|");
}

/** משקל השורה בק״ג (ספרה אחת אחרי הנקודה) */
export function lineWeight(cartons: number, cartonKg: number): number {
  if (!(cartons > 0) || !(cartonKg > 0)) return 0;
  return Math.round(cartons * cartonKg * 10) / 10;
}

/** משקל קרטון שנשקל פעם אחת, ומה שהיה אז: יח׳ בקרטון ומשקל הנייר (0 = לא ידוע) */
export type CartonBase = { kg: number; perCarton: number; gsm: number };

/**
 * משקל הקרטון עכשיו (משתמש, 19.10): יח׳ בקרטון או משקל הנייר בתחנת הנייר השתנו מאז שנשקל — המשקל משתנה באותו יחס.
 * מה שלא ידוע (אז או עכשיו) — לא משנה.
 */
export function scaledCartonKg(base: CartonBase, now: { perCarton: number; gsm: number }): number {
  let kg = base.kg;
  if (!(kg > 0)) return 0;
  if (base.perCarton > 0 && now.perCarton > 0) kg *= now.perCarton / base.perCarton;
  if (base.gsm > 0 && now.gsm > 0) kg *= now.gsm / base.gsm;
  return Math.round(kg * 1000) / 1000;
}

/** משקל הנייר של ההזמנה: תחנת הנייר, אחרת מפרט ההזמנה. "300 גר׳" → 300 */
export function gsmOf(centerTraits: unknown, specGsm: unknown): number {
  let traits: Record<string, Record<string, unknown>> = {};
  try {
    traits = typeof centerTraits === "string" ? JSON.parse(centerTraits || "{}") : ((centerTraits as typeof traits) ?? {});
  } catch {
    traits = {};
  }
  for (const v of [traits.paper?.gsm, specGsm]) {
    const n = Number(String(v ?? "").replace(",", ".").replace(/[^\d.]/g, ""));
    if (n > 0) return n;
  }
  return 0;
}

/**
 * מה נשאר פתוח בפקע אחרי הטיוטה (LOGIX-PARTIAL, הבעלים 30.11: "שליחה חלקית של משטחים"): הוזמן פחות מה שכבר יצא בתעודות שהונפקו פחות מה שבטיוטה,
 * ומשטחים של ההזמנה שעוד בממתין למשלוח ולא בטיוטה (גם בסופרמרקט). partial = נשאר משהו (כמות או משטח), כלומר הטיוטה לא סוגרת את הפקע.
 */
export type DraftRest = { orderId: string; jobNo: string; ordered: number; open: number; waitingPallets: number; waitingQty: number; partial: boolean };

export function draftRest(r: { orderId: string; jobNo: string; ordered: number; issued: number; inDraft: number; waitingPallets: number; waitingQty: number }): DraftRest {
  const open = Math.max(0, Math.round(r.ordered - r.issued - r.inDraft));
  const waitingPallets = Math.max(0, Math.round(r.waitingPallets));
  return { orderId: r.orderId, jobNo: r.jobNo, ordered: r.ordered, open, waitingPallets, waitingQty: Math.max(0, Math.round(r.waitingQty)), partial: open > 0 || waitingPallets > 0 };
}
