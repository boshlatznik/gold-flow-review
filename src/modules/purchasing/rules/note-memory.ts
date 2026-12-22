/**
 * תעודת משלוח של ספק מול ההזמנה, עם זיכרון (CTO, הבעלים 30.11.2026: "קליטת תעודות משלוח ספק") — כללים טהורים.
 *
 * • קריאת התעודה: קריאת AI אחת למסמך (המודל הזול של הסריקה, defaultScanModel), כמו בחלק 6.
 * • השיוך של כל שורה בתעודה לשורה בהזמנה — בלי AI: קודם הזיכרון של הספק (המק"ט שלו, ואם אין — השם שלו → המק"ט שלנו),
 *   ורק מה שלא בזיכרון — לפי מק"ט / מילים בשם (matchLines).
 * • כל אישור מלמד: שיוך שנשאר = פגיעה, שיוך שתוקן = מחליף את מה שבזיכרון, "לא בהזמנה" על שורה שהזיכרון שייך = נמחק.
 * • תעודה כפולה: אותו ספק ואותו מספר תעודה (ספרות בלבד, בלי אפסים מובילים — docNo) נחסמת.
 */
import { docNo, matchLines, type DocReadLine } from "./doc-read";

const keyOf = (v: string) => String(v ?? "").toUpperCase().replace(/[^A-Z0-9א-ת]/g, "");

/** המפתח של שורה בתעודה בזיכרון: המק"ט של הספק, ואם אין — השם */
export function docKey(l: Pick<DocReadLine, "code" | "name">): string {
  return keyOf(l.code) || keyOf(l.name).slice(0, 80);
}

export type NoteLine = { code: string; name: string; qty: number; lineId: number | null; by: "memory" | "match" | "" };

/** כל שורה בתעודה → שורה בהזמנה (כל שורה בהזמנה פעם אחת): הזיכרון קודם, אחר כך מק"ט / שם */
export function pairNote<T extends { lineId: number; itemKey: string; itemName: string }>(docLines: DocReadLine[], items: T[], memory: Map<string, string>): NoteLine[] {
  const out: NoteLine[] = docLines.map((d) => ({ code: d.code, name: d.name, qty: d.qty, lineId: null, by: "" }));
  const used = new Set<number>();
  docLines.forEach((d, i) => {
    const want = memory.get(docKey(d));
    if (!want) return;
    const item = items.find((x) => !used.has(x.lineId) && keyOf(x.itemKey) === keyOf(want));
    if (!item) return;
    used.add(item.lineId);
    out[i] = { ...out[i]!, lineId: item.lineId, by: "memory" };
  });
  const restIdx = docLines.map((_, i) => i).filter((i) => out[i]!.lineId === null);
  const { pairs } = matchLines(
    restIdx.map((i) => docLines[i]!),
    items.filter((x) => !used.has(x.lineId)),
  );
  for (const p of pairs) {
    const i = restIdx.find((k) => docLines[k] === p.doc);
    if (i !== undefined) out[i] = { ...out[i]!, lineId: p.item.lineId, by: "match" };
  }
  return out;
}

/** הכמות בתעודה לכל שורה בהזמנה, לפי השיוך */
export function qtyByLine(lines: NoteLine[]): Record<number, number> {
  const q: Record<number, number> = {};
  for (const l of lines) if (l.lineId !== null) q[l.lineId] = (q[l.lineId] ?? 0) + l.qty;
  return q;
}

export type MemoryChange = { docKey: string; docText: string; itemKey: string; itemName: string; kind: "hit" | "set" | "forget" };

/**
 * מה הזיכרון לומד מהשיוך הסופי שאושר (final[i] = השורה בהזמנה של שורה i בתעודה, או null = לא בהזמנה) מול ההצעה (auto).
 */
export function learnFrom(auto: NoteLine[], final: (number | null)[], items: { lineId: number; itemKey: string; itemName: string }[]): MemoryChange[] {
  const out: MemoryChange[] = [];
  auto.forEach((a, i) => {
    const key = docKey(a);
    if (!key) return;
    const text = [a.code, a.name].filter(Boolean).join(" ").slice(0, 200);
    const f = final[i] === undefined ? a.lineId : final[i]!;
    if (f === null) {
      if (a.by === "memory") out.push({ docKey: key, docText: text, itemKey: "", itemName: "", kind: "forget" });
      return;
    }
    const item = items.find((x) => x.lineId === f);
    if (!item || !item.itemKey) return;
    out.push({ docKey: key, docText: text, itemKey: item.itemKey, itemName: item.itemName, kind: f === a.lineId ? "hit" : "set" });
  });
  return out;
}

/** מספר תעודה להשוואת כפילות: הספרות בלי אפסים מובילים; בלי ספרות — הטקסט כמו שהוא */
export function noteKey(v: string): string {
  return docNo(v) || keyOf(v);
}
